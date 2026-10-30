import React from 'react';
import { profileStorageKey } from '../../profile-storage';
import {
  browserMicrophoneCoordinator,
  type BrowserMicrophoneOwner,
} from '../chat/browser-microphone-coordinator';
import {
  type ContinuousChatVoiceStatus,
  useContinuousChatVoice,
} from '../chat/use-continuous-chat-voice';
import { formatFileDictationLine } from './file-dictation-text';
import { setFileDictationPreview } from './file-dictation-preview';
import { useLiveDictation, type LiveDictationStatus } from '../chat/LiveDictationContext';

const TIMESTAMPS_STORAGE_KEY = profileStorageKey('droneHub.fileDictationTimestamps');

export type FileDictationTarget = {
  droneId: string;
  droneName: string;
  path: string;
  name: string;
  /** Gets the target's file as it is now; an untitled file's target moves to where it is saved. */
  appendLine(input: { droneId: string; path: string; line: string }): Promise<boolean>;
  open(target: { droneId: string; path: string; name: string }): void;
};

type FileDictationContextValue = {
  status: ContinuousChatVoiceStatus;
  pendingCount: number;
  durationMillis: number;
  saving: boolean;
  saved: boolean;
  error: string;
  microphoneOwner: BrowserMicrophoneOwner | null;
  target: FileDictationTarget | null;
  /** True while running live dictation writes into the target instead of a recording of its own. */
  live: boolean;
  /** The file the toggle shortcut resumes into, once a dictation has started. */
  lastTarget: Pick<FileDictationTarget, 'droneId' | 'path' | 'name'> | null;
  timestampsEnabled: boolean;
  start(target: FileDictationTarget): Promise<boolean>;
  toggle(): Promise<boolean>;
  finish(): Promise<void>;
  togglePause(): Promise<void>;
  toggleTimestamps(): void;
  openTarget(): void;
  /** Points dictation into `from` at the file it was saved as, keeping the recording going. */
  retarget(from: Pick<FileDictationTarget, 'droneId' | 'path'>, to: { path: string; name: string }): void;
};

const FileDictationContext = React.createContext<FileDictationContextValue | null>(null);

function storedTimestampsEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(TIMESTAMPS_STORAGE_KEY) === 'true';
}

export function fileDictationTargetKey(target: Pick<FileDictationTarget, 'droneId' | 'path'>): string {
  return `${target.droneId}\0${target.path}`;
}

function liveFileStatus(status: LiveDictationStatus): ContinuousChatVoiceStatus {
  if (status === 'starting' || status === 'paused' || status === 'stopping') return status;
  return 'listening';
}

export function FileDictationProvider({ children }: { children: React.ReactNode }) {
  const liveDictation = useLiveDictation();
  const liveDictationRef = React.useRef(liveDictation);
  liveDictationRef.current = liveDictation;
  const [live, setLive] = React.useState(false);
  const liveRef = React.useRef(false);
  /** Lines live dictation could not save yet: they go with the next one, and are never dropped silently. */
  const unsavedLinesRef = React.useRef<string[]>([]);
  const [liveStartedAt, setLiveStartedAt] = React.useState(0);
  const [liveNow, setLiveNow] = React.useState(0);
  const lineQueueRef = React.useRef<Promise<void>>(Promise.resolve());
  const [target, setTarget] = React.useState<FileDictationTarget | null>(null);
  const [lastTarget, setLastTarget] = React.useState<FileDictationTarget | null>(null);
  const [error, setError] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [timestampsEnabled, setTimestampsEnabled] = React.useState(storedTimestampsEnabled);
  const targetRef = React.useRef<FileDictationTarget | null>(null);
  const lastTargetRef = React.useRef<FileDictationTarget | null>(null);
  // Thoughts heard before a retarget carry the old route; they still belong to this target.
  const previousRoutesRef = React.useRef(new Set<string>());
  const timestampsEnabledRef = React.useRef(timestampsEnabled);
  timestampsEnabledRef.current = timestampsEnabled;
  const microphoneSnapshot = React.useSyncExternalStore(
    browserMicrophoneCoordinator.subscribe,
    browserMicrophoneCoordinator.getSnapshot,
    browserMicrophoneCoordinator.getSnapshot,
  );
  const liveStatus = liveDictation?.status ?? 'idle';
  const liveRunning = liveStatus === 'starting' || liveStatus === 'listening' || liveStatus === 'paused';
  // Running live dictation does not block the file mics: pressing one turns that dictation to the file.
  const microphoneOwner = microphoneSnapshot === 'live-dictation' && liveRunning ? null : microphoneSnapshot;

  const onTranscript = React.useCallback(
    async (text: string, _deliveryId: string, route: string | null): Promise<boolean> => {
      const currentTarget = targetRef.current;
      if (
        !currentTarget ||
        route === null ||
        (route !== fileDictationTargetKey(currentTarget) && !previousRoutesRef.current.has(route))
      ) {
        return false;
      }
      const line = formatFileDictationLine(
        text,
        timestampsEnabledRef.current ? new Date() : null,
      );
      if (!line) return true;
      setSaving(true);
      try {
        const latestTarget = targetRef.current ?? currentTarget;
        const saved = await latestTarget.appendLine({
          droneId: latestTarget.droneId,
          path: latestTarget.path,
          line,
        });
        if (!saved) {
          throw new Error(`The dictated thought could not be saved to ${latestTarget.name}.`);
        }
        setSaved(true);
        return true;
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  const {
    status,
    pendingCount,
    durationMillis,
    getStatus,
    start: startVoice,
    stop: stopVoice,
    togglePause,
  } = useContinuousChatVoice({
    resetKey: 'global-file-dictation',
    onTranscript,
    onError: setError,
    routeKey: () => {
      const currentTarget = targetRef.current;
      return currentTarget ? fileDictationTargetKey(currentTarget) : null;
    },
    shouldCapture: () => targetRef.current !== null,
    microphoneOwner: 'file-dictation',
  });

  /**
   * Saves the lines waiting for the live target, in order. The editor refuses while the file loads, saves or changed
   * on disk, so a refusal is tried again; lines that still fail wait for the next thought.
   */
  const saveUnsavedLines = React.useCallback(() => {
    lineQueueRef.current = lineQueueRef.current.then(async () => {
      const latestTarget = targetRef.current ?? lastTargetRef.current;
      if (!latestTarget || unsavedLinesRef.current.length === 0) return;
      const lines = unsavedLinesRef.current;
      const text = lines.join('\n');
      setSaving(true);
      try {
        for (const delay of [0, 500, 1_000, 2_000]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          const saved = await latestTarget
            .appendLine({ droneId: latestTarget.droneId, path: latestTarget.path, line: text })
            .catch(() => false);
          if (saved) {
            unsavedLinesRef.current = unsavedLinesRef.current.slice(lines.length);
            setSaved(true);
            setError('');
            return;
          }
        }
        setError(
          `Could not save ${lines.length === 1 ? 'a dictated thought' : `${lines.length} dictated thoughts`} to ${latestTarget.name} yet; trying again with the next one.`,
        );
      } finally {
        setSaving(false);
      }
    });
  }, []);

  /** A dictated thought becomes the file's next line, after the ones before it. */
  const appendThought = React.useCallback((text: string) => {
    const line = formatFileDictationLine(text, timestampsEnabledRef.current ? new Date() : null);
    if (!line) return;
    unsavedLinesRef.current = [...unsavedLinesRef.current, line];
    saveUnsavedLines();
  }, [saveUnsavedLines]);

  const endLiveTarget = React.useCallback(() => {
    const currentTarget = targetRef.current;
    if (currentTarget) setFileDictationPreview(fileDictationTargetKey(currentTarget), '');
    liveRef.current = false;
    setLive(false);
    // The last line is still being saved: the target stays known to it until then, unless a new dictation took over.
    void lineQueueRef.current.then(() => {
      const unsaved = unsavedLinesRef.current;
      if (unsaved.length > 0) {
        // Nothing comes after to carry them: show the words, so they can still be copied into the file.
        unsavedLinesRef.current = [];
        setError(`Could not save to ${currentTarget?.name ?? 'the file'}: ${unsaved.join(' / ')}`);
      }
      if (liveRef.current || targetRef.current !== currentTarget) return;
      targetRef.current = null;
      previousRoutesRef.current.clear();
      setTarget(null);
    });
  }, []);

  const start = React.useCallback(
    async (nextTarget: FileDictationTarget): Promise<boolean> => {
      const liveDictationNow = liveDictationRef.current;
      if (getStatus() === 'idle' && !liveRef.current && liveDictationNow?.writingToFile === false) {
        const status = liveDictationNow.status;
        if (status === 'starting' || status === 'listening' || status === 'paused') {
          // Live dictation is running: it writes here now, instead of a recording of this file's own.
          setError('');
          setSaved(false);
          previousRoutesRef.current.clear();
          targetRef.current = nextTarget;
          liveRef.current = true;
          const accepted = liveDictationNow.writeToFile({
            // Through the preview store, not this context: every file mic in the explorer reads the context.
            onPartial: (text) => {
              const currentTarget = targetRef.current;
              if (currentTarget) setFileDictationPreview(fileDictationTargetKey(currentTarget), text);
            },
            onLine: appendThought,
            onEnded: endLiveTarget,
          });
          if (!accepted) {
            liveRef.current = false;
            targetRef.current = null;
            return false;
          }
          setLive(true);
          setLiveStartedAt(Date.now());
          setTarget(nextTarget);
          lastTargetRef.current = nextTarget;
          setLastTarget(nextTarget);
          return true;
        }
      }
      if (getStatus() !== 'idle' || liveRef.current) return false;
      setError('');
      setSaved(false);
      previousRoutesRef.current.clear();
      targetRef.current = nextTarget;
      setTarget(nextTarget);
      const started = await startVoice();
      if (started) {
        lastTargetRef.current = nextTarget;
        setLastTarget(nextTarget);
      }
      return started;
    },
    [getStatus, startVoice],
  );

  const finish = React.useCallback(async () => {
    if (liveRef.current) {
      // Live dictation goes on, back in the chat composer.
      await liveDictationRef.current?.stopWritingToFile();
      return;
    }
    await stopVoice();
    if (getStatus() !== 'idle') return;
    targetRef.current = null;
    previousRoutesRef.current.clear();
    setTarget(null);
    setSaving(false);
  }, [getStatus, stopVoice]);

  const toggleTimestamps = React.useCallback(() => {
    setTimestampsEnabled((current) => {
      const next = !current;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(TIMESTAMPS_STORAGE_KEY, String(next));
      }
      return next;
    });
  }, []);

  const toggle = React.useCallback(async (): Promise<boolean> => {
    if (getStatus() !== 'idle' || liveRef.current) {
      await finish();
      return true;
    }
    const previousTarget = targetRef.current ?? lastTargetRef.current;
    if (!previousTarget) return false;
    return await start(previousTarget);
  }, [finish, getStatus, start]);

  const openTarget = React.useCallback(() => {
    const currentTarget = targetRef.current;
    currentTarget?.open(currentTarget);
  }, []);

  const retarget = React.useCallback(
    (from: Pick<FileDictationTarget, 'droneId' | 'path'>, to: { path: string; name: string }) => {
      const fromKey = fileDictationTargetKey(from);
      const currentTarget = targetRef.current;
      if (currentTarget && fileDictationTargetKey(currentTarget) === fromKey) {
        const nextTarget = { ...currentTarget, path: to.path, name: to.name };
        previousRoutesRef.current.add(fromKey);
        // The thought in progress shows in the saved file's editor from now on.
        setFileDictationPreview(fromKey, '');
        targetRef.current = nextTarget;
        setTarget(nextTarget);
      }
      const lastTarget = lastTargetRef.current;
      if (lastTarget && fileDictationTargetKey(lastTarget) === fromKey) {
        lastTargetRef.current = { ...lastTarget, path: to.path, name: to.name };
        setLastTarget(lastTargetRef.current);
      }
    },
    [],
  );

  // Live dictation has no recording of the file's own: its time counts from when it turned to the file.
  React.useEffect(() => {
    if (!live) return;
    setLiveNow(Date.now());
    const timer = setInterval(() => setLiveNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [live]);
  const togglePauseEither = React.useCallback(async () => {
    if (liveRef.current) {
      liveDictationRef.current?.togglePause();
      return;
    }
    await togglePause();
  }, [togglePause]);

  const value = React.useMemo<FileDictationContextValue>(
    () => ({
      status: live ? liveFileStatus(liveStatus) : status,
      pendingCount: live ? 0 : pendingCount,
      durationMillis: live ? Math.max(0, liveNow - liveStartedAt) : durationMillis,
      live,
      saving,
      saved,
      error,
      microphoneOwner,
      target,
      lastTarget,
      timestampsEnabled,
      start,
      toggle,
      finish,
      togglePause: togglePauseEither,
      toggleTimestamps,
      openTarget,
      retarget,
    }),
    [
      error,
      finish,
      microphoneOwner,
      openTarget,
      retarget,
      saved,
      saving,
      start,
      target,
      lastTarget,
      timestampsEnabled,
      toggle,
      toggleTimestamps,
      durationMillis,
      pendingCount,
      status,
      togglePauseEither,
      live,
      liveNow,
      liveStartedAt,
      liveStatus,
    ],
  );

  return <FileDictationContext.Provider value={value}>{children}</FileDictationContext.Provider>;
}

export function useFileDictation(): FileDictationContextValue | null {
  return React.useContext(FileDictationContext);
}

export function fileDictationStatusLabel(
  status: ContinuousChatVoiceStatus,
  pendingCount: number,
  saving: boolean,
  saved: boolean,
): string {
  if (saving) return 'Saving…';
  if (status === 'starting') return 'Starting…';
  if (status === 'speech') return 'Speech detected';
  if (status === 'thought-pause') return 'Waiting for end of thought';
  if (status === 'paused') return `Paused${pendingCount ? ` · ${pendingCount} pending` : ''}`;
  if (status === 'recovering') return 'Reconnecting…';
  if (status === 'stopping') return `Finishing${pendingCount ? ` · ${pendingCount} pending` : ''}…`;
  if (status === 'error') return 'Needs attention';
  if (pendingCount) return `${pendingCount} pending`;
  if (saved) return 'Saved';
  return 'Listening';
}
