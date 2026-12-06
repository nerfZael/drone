import React from 'react';
import { pcm16ToWaveBytes } from '@drone/assistant-chat';
import { File, Paths } from 'expo-file-system';
import {
  useAudioRecorder,
  useAudioRecorderState,
  type RecordingOptions,
  type RecordingStatus,
} from 'expo-audio';
import { isMobileOmiVoiceInput, mobileOmi, MobileOmiPcmStream, OMI_SAMPLE_RATE } from './mobile-omi';
import { MOBILE_GROQ_TRANSCRIPTION_MAX_BYTES } from './mobile-voice-transcription-model';

/** A WAV file of this many samples still fits the transcription upload (about 13 minutes). */
const MAX_OMI_SAMPLES = Math.floor((MOBILE_GROQ_TRANSCRIPTION_MAX_BYTES - 44) / 2);

type OmiTake = {
  file: File;
  chunks: Int16Array[];
  samples: number;
  stream: MobileOmiPcmStream;
  finished: Promise<void> | null;
};

/** The recorder members the chat voice recorder uses, from either microphone. */
export type MobileVoiceRecorder = {
  readonly uri: string | null;
  prepareToRecordAsync(): Promise<void>;
  record(): void;
  pause(): void;
  stop(): Promise<void>;
};

/**
 * expo-audio's recorder, or the Omi wearable while it is chosen for voice and connected.
 * The choice is made when a take is prepared; an Omi take is written as a 16 kHz WAV file.
 * The phone recorder runs alongside an Omi take because it owns the background recording
 * service and its notification; its own file is thrown away.
 */
export function useMobileVoiceRecorder(
  options: RecordingOptions,
  onStatus: (status: RecordingStatus) => void,
): { recorder: MobileVoiceRecorder; durationMillis: number } {
  const takeRef = React.useRef<OmiTake | null>(null);
  const onStatusRef = React.useRef(onStatus);
  onStatusRef.current = onStatus;
  const completeRef = React.useRef<(take: OmiTake) => void>(() => {});
  const handlePhoneStatus = React.useCallback((status: RecordingStatus) => {
    const take = takeRef.current;
    if (!take) onStatusRef.current(status);
    // Stopped from its notification. The phone microphone failing does not affect the Omi.
    else if (status.isFinished && !status.hasError && !take.finished) completeRef.current(take);
  }, []);
  const phone = useAudioRecorder(options, handlePhoneStatus);
  const phoneState = useAudioRecorderState(phone, 250);
  const [omiMillis, setOmiMillis] = React.useState(0);
  const [omiRecording, setOmiRecording] = React.useState(false);

  React.useEffect(() => {
    if (!omiRecording) return;
    const timer = setInterval(() => {
      const take = takeRef.current;
      if (take) setOmiMillis(Math.round((take.samples / OMI_SAMPLE_RATE) * 1_000));
    }, 250);
    return () => clearInterval(timer);
  }, [omiRecording]);

  React.useEffect(() => () => takeRef.current?.stream.stop(), []);

  const recorder = React.useMemo<MobileVoiceRecorder>(() => {
    const finish = (take: OmiTake): Promise<void> => {
      take.finished ??= (async () => {
        take.stream.stop();
        setOmiRecording(false);
        setOmiMillis(Math.round((take.samples / OMI_SAMPLE_RATE) * 1_000));
        await phone.stop().catch(() => undefined);
        deleteFile(phone.uri);
        const pcm = new Int16Array(take.samples);
        let offset = 0;
        for (const chunk of take.chunks) {
          pcm.set(chunk, offset);
          offset += chunk.length;
        }
        take.chunks = [];
        if (!take.file.exists) take.file.create();
        take.file.write(pcm16ToWaveBytes(pcm, OMI_SAMPLE_RATE, 1));
      })();
      return take.finished;
    };
    const report = (take: OmiTake, error: string | null) => {
      if (takeRef.current !== take) return;
      onStatusRef.current({ id: 'omi', isFinished: true, hasError: error !== null, error, url: take.file.uri });
    };
    // Ends a take nobody stopped in the app; the recording is kept, ready to send.
    completeRef.current = (take) => {
      void finish(take).then(
        () => report(take, null),
        (error: any) => report(take, error?.message ?? 'The voice recording could not be saved.'),
      );
    };
    return {
      get uri() {
        return takeRef.current?.file.uri ?? phone.uri;
      },
      async prepareToRecordAsync() {
        takeRef.current?.stream.stop();
        takeRef.current = null;
        setOmiMillis(0);
        await phone.prepareToRecordAsync();
        const omi = mobileOmi();
        if (!omi || !isMobileOmiVoiceInput(omi)) return;
        const take: OmiTake = {
          file: new File(Paths.cache, `omi-voice-${Date.now()}.wav`),
          chunks: [],
          samples: 0,
          finished: null,
          stream: new MobileOmiPcmStream(omi, (pcm) => {
            if (take.finished) return;
            const kept = pcm.slice(0, MAX_OMI_SAMPLES - take.samples);
            take.chunks.push(kept);
            take.samples += kept.length;
            if (take.samples >= MAX_OMI_SAMPLES) completeRef.current(take);
          }),
        };
        takeRef.current = take;
      },
      record() {
        phone.record();
        const take = takeRef.current;
        if (!take) return;
        setOmiRecording(true);
        void take.stream.start().catch((error: any) => {
          if (takeRef.current !== take || take.finished) return;
          setOmiRecording(false);
          report(take, error?.message ?? 'The Omi stopped recording.');
        });
      },
      pause() {
        phone.pause();
        const take = takeRef.current;
        if (!take) return;
        take.stream.stop();
        setOmiRecording(false);
      },
      async stop() {
        const take = takeRef.current;
        await (take ? finish(take) : phone.stop());
      },
    };
  }, [phone]);

  return {
    recorder,
    durationMillis: takeRef.current ? omiMillis : Math.max(0, Number(phoneState.durationMillis) || 0),
  };
}

function deleteFile(uri: string | null): void {
  if (!uri) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The cache may already have removed it.
  }
}
