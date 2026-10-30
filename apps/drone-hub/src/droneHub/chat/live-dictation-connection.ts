import { ContinuousVoiceSegmenter, type ContinuousVoiceNoiseHandling } from '@drone/assistant-chat';
import { buildDirectApiWebSocketUrl } from '../app/direct-api-fetch';

const SAMPLE_RATE = 24_000;
/** Quiet that ends a phrase: its transcript is finished then instead of at the Hub's ten-second bound. */
const PHRASE_END_MILLIS = 700;
/** Audio held while the transcription session connects. Past this, startup has failed anyway. */
const MAX_PENDING_MESSAGES = 600;

export type LiveDictationMicrophone = { close(): void };

type Options = {
  noiseHandling: ContinuousVoiceNoiseHandling;
  onReady(): void;
  onDelta(itemId: string, delta: string): void;
  onCompleted(itemId: string, transcript: string): void;
  /** The microphone hears speech, before any text arrives. */
  onSpeech(): void;
  onError(message: string): void;
  openMicrophone?(onPcm: (pcm: Int16Array) => void, onEnded: () => void): Promise<LiveDictationMicrophone>;
  openSocket?(url: string): WebSocket;
};

function pcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

async function openBrowserMicrophone(
  onPcm: (pcm: Int16Array) => void,
  onEnded: () => void,
): Promise<LiveDictationMicrophone> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
    throw new Error('Browser microphone recording is not available here.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  if (context.state === 'suspended') await context.resume().catch(() => undefined);
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(2048, 1, 1);
  const output = context.createGain();
  output.gain.value = 0;
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const pcm = new Int16Array(input.length);
    for (let index = 0; index < input.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, input[index] ?? 0));
      pcm[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    onPcm(pcm);
  };
  for (const track of stream.getTracks()) track.addEventListener('ended', onEnded);
  source.connect(processor);
  processor.connect(output);
  output.connect(context.destination);
  return {
    close: () => {
      processor.onaudioprocess = null;
      for (const track of stream.getTracks()) {
        track.removeEventListener('ended', onEnded);
        track.stop();
      }
      for (const node of [processor, source, output]) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      void context.close().catch(() => undefined);
    },
  };
}

/** Streams the microphone to the Hub's gpt-live-transcribe relay and reports transcript text as it arrives. */
export class LiveDictationConnection {
  private socket: WebSocket | null = null;
  private microphone: LiveDictationMicrophone | null = null;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;
  private paused = false;
  private ready = false;
  private uncommittedAudio = false;
  /** Audio and commits in order, until the transcription session is ready. */
  private pending: Record<string, unknown>[] = [];
  private readonly segmenter: ContinuousVoiceSegmenter;

  constructor(private readonly options: Options) {
    this.segmenter = new ContinuousVoiceSegmenter({
      sampleRate: SAMPLE_RATE,
      silenceMillis: PHRASE_END_MILLIS,
      noiseHandling: options.noiseHandling,
    });
  }

  async start(): Promise<void> {
    try {
      this.microphone = await (this.options.openMicrophone ?? openBrowserMicrophone)(
        (pcm) => this.capture(pcm),
        () => this.fail('The microphone stopped unexpectedly. Start live dictation again.'),
      );
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'Could not open the microphone.');
      return;
    }
    if (this.closed) {
      this.microphone.close();
      return;
    }
    const url = buildDirectApiWebSocketUrl('/api/companion/stream');
    const socket = this.options.openSocket?.(url) ?? new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      if (this.closed) return;
      this.sendMessage({ type: 'live_start', mode: 'transcription' });
      this.heartbeat = setInterval(() => this.sendMessage({ type: 'live_ping' }), 10_000);
    };
    socket.onmessage = ({ data }) => {
      if (this.closed) return;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message.type === 'live_ready' && !this.ready) {
        this.ready = true;
        const pending = this.pending;
        this.pending = [];
        for (const queued of pending) this.sendMessage(queued);
        this.options.onReady();
      } else if (message.type === 'live_error') {
        this.fail(String(message.error ?? 'Live dictation failed.'));
      } else if (message.type === 'live_closed') {
        this.fail('Live dictation disconnected. Start it again.');
      } else if (message.type === 'live_event') {
        const event = message.event as Record<string, unknown> | undefined;
        const itemId = typeof event?.item_id === 'string' ? event.item_id : '';
        if (!itemId) return;
        if (event?.type === 'conversation.item.input_audio_transcription.delta' && typeof event.delta === 'string') {
          this.options.onDelta(itemId, event.delta);
        } else if (event?.type === 'conversation.item.input_audio_transcription.completed') {
          this.options.onCompleted(itemId, typeof event.transcript === 'string' ? event.transcript : '');
        }
      }
    };
    socket.onerror = () => this.fail('Live dictation could not connect to Drone Hub.');
    socket.onclose = () => this.fail('Live dictation disconnected from Drone Hub.');
  }

  /** Paused audio is not sent at all, so nothing is transcribed or billed. What was said before is finished. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.segmenter.discard();
      this.commit();
    }
  }

  /** Finishes the transcript of everything said so far. */
  commit(): void {
    if (!this.uncommittedAudio) return;
    this.uncommittedAudio = false;
    this.sendInOrder({ type: 'live_commit' });
  }

  /** Stops listening but keeps the connection, so text for what was already said can still arrive. */
  stopListening(): void {
    this.microphone?.close();
    this.microphone = null;
    this.commit();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.pending = [];
    this.microphone?.close();
    this.microphone = null;
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onclose = null;
    socket.onerror = null;
    socket.onmessage = null;
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: 'live_close' }));
      } catch {
        // Closing anyway.
      }
    }
    socket.close();
  }

  private capture(pcm: Int16Array): void {
    if (this.closed || this.paused) return;
    const result = this.segmenter.push(pcm);
    if (result.activity === 'speech') this.options.onSpeech();
    this.sendInOrder({ type: 'live_event', event: { type: 'session.input_audio.append', audio: pcmToBase64(pcm) } });
    this.uncommittedAudio = true;
    // The segmenter keeps the phrase's audio; only the moment it ends matters here.
    if (result.segments.length > 0) this.commit();
  }

  private sendInOrder(message: Record<string, unknown>): void {
    if (this.ready) {
      this.sendMessage(message);
      return;
    }
    if (this.pending.length >= MAX_PENDING_MESSAGES) {
      this.fail('Live dictation took too long to connect. Start it again.');
      return;
    }
    this.pending.push(message);
  }

  private sendMessage(message: Record<string, unknown>): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 2_000_000) {
      this.fail('Live dictation connection is too slow.');
      return;
    }
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      this.fail('Live dictation lost its connection to Drone Hub.');
    }
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.close();
    this.options.onError(message);
  }
}
