import React from 'react';
import type { ContinuousVoiceNoiseHandling } from '@drone/assistant-chat';
import {
  browserMicrophoneCoordinator,
  type BrowserMicrophoneLease,
  type BrowserMicrophoneOwner,
} from './browser-microphone-coordinator';
import { useActiveComposer, type DetachedComposerDraft } from './ActiveComposerContext';
import type { ChatMessageDeliveryMode } from './chat-send-shortcuts';
import { LiveDictationConnection } from './live-dictation-connection';
import { LiveDictationTranscript } from './live-dictation-transcript';
import {
  LIVE_DICTATION_SILENCE_MILLIS_MAX,
  LIVE_DICTATION_SILENCE_MILLIS_MIN,
  VOICE_INPUT_SETTINGS_CHANGED_EVENT,
} from './live-dictation-settings';
import { isTextEntryElement } from '../app/lifecycle-effect-helpers';

export type LiveDictationStatus = 'idle' | 'starting' | 'listening' | 'paused' | 'stopping' | 'error';

export type LiveDictationSettings = {
  silenceMillis: number;
  deliveryMode: ChatMessageDeliveryMode;
  noiseHandling: ContinuousVoiceNoiseHandling;
};

/** Dictation taken from a composer you moved on from, sent to its recipients when its countdown ends. */
export type LiveDictationPendingSend = {
  id: number;
  label: string;
  dueAt: number;
  canReturn: boolean;
  /** Failed sends stay, with their text, until the person goes back to them or retries. */
  state: 'waiting' | 'sending' | 'failed';
};

type LiveDictationContextValue = {
  status: LiveDictationStatus;
  error: string;
  microphoneOwner: BrowserMicrophoneOwner | null;
  settings: LiveDictationSettings;
  /** When the composer sends by itself if it stays quiet, or null when nothing waits to be sent. */
  autoSendAt: number | null;
  pendingSends: LiveDictationPendingSend[];
  toggle(): Promise<void>;
  setDeliveryMode(mode: ChatMessageDeliveryMode): void;
  /** Shows a waiting send's recipients again; arriving there puts its text back instead of sending it. */
  returnToPendingSend(id: number): void;
};

const DEFAULT_SETTINGS: LiveDictationSettings = {
  silenceMillis: 10_000,
  deliveryMode: 'queue',
  noiseHandling: 'auto',
};
/** How long a send waits for the words just spoken to finish transcribing. */
const SEND_SETTLE_MILLIS = 1_500;
const STOP_SETTLE_MILLIS = 2_500;

async function loadLiveDictationSettings(): Promise<LiveDictationSettings> {
  const response = await fetch('/api/settings/voice-input');
  if (!response.ok) return DEFAULT_SETTINGS;
  const data = (await response.json()) as {
    voiceInput?: { liveSilenceMillis?: unknown; liveDeliveryMode?: unknown; noiseHandling?: unknown };
  };
  const silence = Number(data.voiceInput?.liveSilenceMillis);
  const noise = data.voiceInput?.noiseHandling;
  return {
    silenceMillis: Number.isFinite(silence) &&
      silence >= LIVE_DICTATION_SILENCE_MILLIS_MIN &&
      silence <= LIVE_DICTATION_SILENCE_MILLIS_MAX
      ? silence : DEFAULT_SETTINGS.silenceMillis,
    deliveryMode: data.voiceInput?.liveDeliveryMode === 'asap' ? 'asap' : 'queue',
    noiseHandling: noise === 'quiet' || noise === 'noisy' ? noise : 'auto',
  };
}

export function liveDictationStatusLabel(status: LiveDictationStatus): string {
  if (status === 'starting') return 'Starting live dictation…';
  if (status === 'listening') return 'Live dictation listening';
  if (status === 'paused') return 'Live dictation paused';
  if (status === 'stopping') return 'Finishing live dictation…';
  if (status === 'error') return 'Live dictation needs attention';
  return 'Start live dictation';
}

const LiveDictationContext = React.createContext<LiveDictationContextValue | null>(null);

type PendingSend = LiveDictationPendingSend & { draft: DetachedComposerDraft };

type Session = {
  connection: LiveDictationConnection;
  transcript: LiveDictationTranscript;
  lease: BrowserMicrophoneLease;
  lastActivityAt: number;
  /** The composer revision after this session's last write; any other revision means the person typed. */
  writtenRevision: string | null;
  /** The composer a waiting send's text was put back into; it counts as dictated there until sent or left. */
  restoredTo: string | null;
  sending: boolean;
};

/** Whether the session has text of its own in its composer: dictated there, or put back there. */
function holdsText(session: Session): boolean {
  const { targetId, written } = session.transcript.current;
  return Boolean(written) || (targetId !== null && session.restoredTo === targetId);
}

export function LiveDictationProvider({ children }: { children: React.ReactNode }) {
  const activeComposer = useActiveComposer();
  const activeComposerRef = React.useRef(activeComposer);
  activeComposerRef.current = activeComposer;
  const [status, setStatusState] = React.useState<LiveDictationStatus>('idle');
  const statusRef = React.useRef<LiveDictationStatus>('idle');
  const [error, setError] = React.useState('');
  const [settings, setSettings] = React.useState<LiveDictationSettings>(DEFAULT_SETTINGS);
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  const [autoSendAt, setAutoSendAt] = React.useState<number | null>(null);
  const sessionRef = React.useRef<Session | null>(null);
  const [pendingSends, setPendingSendsState] = React.useState<PendingSend[]>([]);
  const pendingSendsRef = React.useRef<PendingSend[]>([]);
  const nextPendingIdRef = React.useRef(1);
  const setPendingSends = React.useCallback((next: PendingSend[]) => {
    pendingSendsRef.current = next;
    setPendingSendsState(next);
  }, []);
  const microphoneOwner = React.useSyncExternalStore(
    browserMicrophoneCoordinator.subscribe,
    browserMicrophoneCoordinator.getSnapshot,
    browserMicrophoneCoordinator.getSnapshot,
  );

  const setStatus = React.useCallback((next: LiveDictationStatus) => {
    statusRef.current = next;
    setStatusState(next);
  }, []);

  React.useEffect(() => {
    const reload = () => void loadLiveDictationSettings().then(setSettings, () => undefined);
    reload();
    window.addEventListener(VOICE_INPUT_SETTINGS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(VOICE_INPUT_SETTINGS_CHANGED_EVENT, reload);
  }, []);

  /** Puts the latest transcript into the composer, replacing what this session wrote there last. */
  const writeComposer = React.useCallback((session: Session) => {
    const targetId = session.transcript.current.targetId;
    if (!targetId) return;
    const composer = activeComposerRef.current;
    try {
      const snapshot = composer.readComposer(targetId);
      const next = session.transcript.write(snapshot.content);
      if (!next) return;
      session.writtenRevision = composer.applyCapturedComposer(targetId, snapshot.revision, next.content).revision;
      session.transcript.committed(next.written);
    } catch {
      // The composer is hidden or busy; the next transcript update tries again.
    }
  }, []);

  const deliveryModeFor = React.useCallback(
    (requested?: ChatMessageDeliveryMode): ChatMessageDeliveryMode =>
      // Tab asks for ASAP explicitly; everything else follows the setting.
      requested === 'asap' ? 'asap' : settingsRef.current.deliveryMode,
    [],
  );

  /** Sends what this session dictated into its composer, along with anything typed there. */
  const sendSegment = React.useCallback(
    (session: Session, send: (mode: ChatMessageDeliveryMode) => boolean, requested?: ChatMessageDeliveryMode) => {
      writeComposer(session);
      if (!holdsText(session)) return false;
      if (!send(deliveryModeFor(requested))) return false;
      session.restoredTo = null;
      session.transcript.restartSegment(session.transcript.current.targetId);
      setAutoSendAt(null);
      return true;
    },
    [deliveryModeFor, writeComposer],
  );

  const sendActiveSegment = React.useCallback(
    (session: Session, requested?: ChatMessageDeliveryMode) => {
      const targetId = session.transcript.current.targetId;
      if (!targetId) return false;
      return sendSegment(
        session,
        (mode) => activeComposerRef.current.sendComposer(targetId, mode),
        requested,
      );
    },
    [sendSegment],
  );

  /**
   * Moving on from a composer: what this session dictated there (and anything typed with it) waits as a pending send
   * for the recipients it had, so the person can still come back to it.
   */
  const parkSegment = React.useCallback(
    (session: Session, detach: () => DetachedComposerDraft | null) => {
      writeComposer(session);
      if (!holdsText(session)) return;
      session.restoredTo = null;
      const draft = detach();
      if (!draft) return;
      setPendingSends([
        // Never replace one waiting for the same chats: it may not have come back (its composer was busy), and its
        // text is nowhere else.
        ...pendingSendsRef.current,
        {
          id: nextPendingIdRef.current++,
          label: draft.label,
          dueAt: Date.now() + settingsRef.current.silenceMillis,
          canReturn: Boolean(draft.returnHere),
          state: 'waiting',
          draft,
        },
      ]);
      setAutoSendAt(null);
    },
    [setPendingSends, writeComposer],
  );

  /** Back at a waiting send's recipients: its text goes back into their composer instead of being sent. */
  const restorePendingSend = React.useCallback(() => {
    const composer = activeComposerRef.current;
    // Read only: this runs on a timer, which must not move the target itself.
    const targetId = composer.activeComposerId;
    if (!targetId || pendingSendsRef.current.length === 0) return;
    const key = composer.composerSendKey(targetId);
    if (!key) return;
    // One already on its way cannot come back.
    const matching = pendingSendsRef.current.filter((candidate) => candidate.draft.key === key && candidate.state !== 'sending');
    const restored = matching.filter((pending) => composer.restoreComposer(targetId, pending.draft));
    if (restored.length === 0) return;
    setPendingSends(pendingSendsRef.current.filter((candidate) => !restored.includes(candidate)));
    const session = sessionRef.current;
    if (session && session.transcript.current.targetId === targetId) {
      // New speech continues after the restored text, which is the session's again: it is sent or left with it.
      session.transcript.restartSegment(targetId);
      session.restoredTo = targetId;
      session.lastActivityAt = Date.now();
    }
  }, [setPendingSends]);

  /** Waits briefly for words already spoken to finish transcribing, so a send does not cut a phrase off. */
  const settle = React.useCallback(async (session: Session, millis: number) => {
    session.connection.commit();
    const deadline = Date.now() + millis;
    while (sessionRef.current === session && session.transcript.hasOpenItems() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }, []);

  const endSession = React.useCallback(
    (session: Session) => {
      if (sessionRef.current !== session) return;
      sessionRef.current = null;
      session.connection.close();
      session.lease.release();
      activeComposerRef.current.setVoiceShortcutOverride(null);
      setAutoSendAt(null);
    },
    [],
  );

  const stop = React.useCallback(async () => {
    const session = sessionRef.current;
    if (!session || statusRef.current === 'stopping') return;
    if (statusRef.current === 'starting' || statusRef.current === 'error') {
      endSession(session);
      setStatus('idle');
      return;
    }
    setStatus('stopping');
    session.connection.stopListening();
    // Stopping leaves the text in the composer, unsent.
    await settle(session, STOP_SETTLE_MILLIS);
    // E while finishing already removed the text and ended the session.
    if (sessionRef.current !== session) return;
    writeComposer(session);
    endSession(session);
    setStatus('idle');
  }, [endSession, setStatus, settle, writeComposer]);

  /** E: takes back what was dictated since the last send, and keeps listening. */
  const discard = React.useCallback(() => {
    const session = sessionRef.current;
    if (!session) return false;
    const targetId = session.transcript.current.targetId;
    if (targetId) {
      const composer = activeComposerRef.current;
      try {
        const snapshot = composer.readComposer(targetId);
        const content = session.transcript.removeWritten(snapshot.content);
        if (content !== null) {
          session.writtenRevision = composer.applyCapturedComposer(targetId, snapshot.revision, content).revision;
        }
      } catch {
        // The composer is gone; nothing of this session is left to remove.
      }
    }
    session.transcript.discardSegment();
    setAutoSendAt(null);
    return true;
  }, []);

  const togglePause = React.useCallback(() => {
    const session = sessionRef.current;
    if (!session) return false;
    if (statusRef.current === 'listening') {
      session.connection.setPaused(true);
      setStatus('paused');
      setAutoSendAt(null);
      return true;
    }
    if (statusRef.current === 'paused') {
      session.connection.setPaused(false);
      session.lastActivityAt = Date.now();
      setStatus('listening');
      return true;
    }
    return false;
  }, [setStatus]);

  const sendNow = React.useCallback(
    (requested?: ChatMessageDeliveryMode) => {
      const session = sessionRef.current;
      if (!session || session.sending) return Boolean(session);
      session.sending = true;
      void settle(session, SEND_SETTLE_MILLIS).finally(() => {
        session.sending = false;
        if (sessionRef.current === session) sendActiveSegment(session, requested);
      });
      return true;
    },
    [sendActiveSegment, settle],
  );

  const start = React.useCallback(async () => {
    if (sessionRef.current) return;
    setError('');
    const lease = browserMicrophoneCoordinator.acquire('live-dictation');
    if (!lease) {
      setError('Another recording is using the microphone. Stop it before starting live dictation.');
      return;
    }
    setStatus('starting');
    // Settings were loaded on mount and reload when saved; waiting here would leave a starting session nobody can stop.
    const loaded = settingsRef.current;
    const transcript = new LiveDictationTranscript();
    transcript.retarget(activeComposerRef.current.ensureTargetId());
    let session!: Session;
    const onText = () => {
      if (sessionRef.current !== session) return;
      session.lastActivityAt = Date.now();
      writeComposer(session);
    };
    const connection = new LiveDictationConnection({
      noiseHandling: loaded.noiseHandling,
      onReady: () => {
        if (sessionRef.current !== session) return;
        session.lastActivityAt = Date.now();
        setStatus('listening');
      },
      onDelta: (itemId, delta) => {
        transcript.delta(itemId, delta);
        onText();
      },
      onCompleted: (itemId, text) => {
        transcript.completed(itemId, text);
        onText();
      },
      onSpeech: () => {
        if (sessionRef.current === session) session.lastActivityAt = Date.now();
      },
      onError: (message) => {
        if (sessionRef.current !== session) return;
        endSession(session);
        setError(message);
        setStatus('error');
      },
    });
    session = { connection, transcript, lease, lastActivityAt: Date.now(), writtenRevision: null, restoredTo: null, sending: false };
    sessionRef.current = session;
    activeComposerRef.current.setVoiceShortcutOverride({
      // Q stops live dictation instead of starting a voice message.
      toggleVoiceRecording: () => {
        void stop();
        return true;
      },
      sendMessage: (mode) => sendNow(mode),
      // W and E stay letters while a text field has focus: live dictation runs for a long time, typing included.
      toggleVoiceRecordingPause: () =>
        isTextEntryElement(document.activeElement) ? false : togglePause(),
      discardVoiceRecording: () => (isTextEntryElement(document.activeElement) ? false : discard()),
      composerLeaving: (id, detach, keepsId) => {
        if (sessionRef.current !== session || session.transcript.current.targetId !== id) return;
        parkSegment(session, detach);
        // Still this id: a composer that keeps its id for new recipients (the canvas's) goes on receiving text.
        session.transcript.restartSegment(id);
        // Same composer, other recipients (the canvas's): if a send waits for them, its text returns before any new
        // words land. A composer that shows another chat gets a new id; the active composer's change restores there.
        if (keepsId) restorePendingSend();
      },
    });
    await connection.start();
  }, [discard, endSession, parkSegment, restorePendingSend, sendNow, setStatus, stop, togglePause, writeComposer]);

  // The active composer changed: what was dictated into the one left behind waits to be sent, and dictation goes on
  // in the new one, which gets back what was waiting for it.
  React.useEffect(() => {
    const session = sessionRef.current;
    const nextId = activeComposer.activeComposerId;
    if (session) {
      const previousId = session.transcript.current.targetId;
      if (previousId !== nextId) {
        if (!previousId || !holdsText(session)) {
          // Nothing reached a composer yet: what was said goes to the new one.
          session.transcript.retarget(nextId);
        } else {
          if (activeComposer.hasComposer(previousId)) {
            parkSegment(session, () => activeComposerRef.current.detachComposer(previousId));
          }
          session.transcript.restartSegment(nextId);
        }
      }
    }
    restorePendingSend();
    if (session) writeComposer(session);
  }, [activeComposer.activeComposerId, activeComposer.hasComposer, parkSegment, restorePendingSend, writeComposer]);

  const deliverPendingSend = React.useCallback((pending: PendingSend) => {
    const updateState = (state: PendingSend['state']) =>
      setPendingSends(pendingSendsRef.current.map((candidate) => (candidate.id === pending.id ? { ...candidate, state } : candidate)));
    updateState('sending');
    void pending.draft.send(settingsRef.current.deliveryMode).then(
      (sent) => {
        if (sent) setPendingSends(pendingSendsRef.current.filter((candidate) => candidate.id !== pending.id));
        else updateState('failed');
      },
      () => updateState('failed'),
    );
  }, [setPendingSends]);

  // Waiting sends go when their countdown ends, also after live dictation stopped. Coming back cancels them; the
  // canvas's composer keeps its id while its recipients change, so that is checked here too.
  const waitingCount = pendingSends.filter((pending) => pending.state === 'waiting').length;
  React.useEffect(() => {
    if (pendingSends.length === 0) return;
    const timer = setInterval(() => {
      restorePendingSend();
      const now = Date.now();
      for (const pending of pendingSendsRef.current) {
        if (pending.state === 'waiting' && pending.dueAt <= now) deliverPendingSend(pending);
      }
    }, 100);
    return () => clearInterval(timer);
    // Failed ones only need the restore check, which the same timer does.
  }, [deliverPendingSend, pendingSends.length, restorePendingSend, waitingCount]);

  // Closing the Hub does not take back what was said: waiting sends go now. (A failed one has nowhere to go.)
  React.useEffect(() => {
    const flush = () => {
      const pending = pendingSendsRef.current.filter((candidate) => candidate.state === 'waiting');
      pendingSendsRef.current = pendingSendsRef.current.filter((candidate) => candidate.state !== 'waiting');
      for (const send of pending) void send.draft.send(settingsRef.current.deliveryMode);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  // Sends after the configured quiet. Paused dictation waits for the person to come back.
  React.useEffect(() => {
    if (status !== 'listening') return;
    const timer = setInterval(() => {
      const session = sessionRef.current;
      if (!session || session.sending) return;
      const targetId = session.transcript.current.targetId;
      if (!targetId || !holdsText(session)) {
        setAutoSendAt(null);
        return;
      }
      const now = Date.now();
      try {
        // Typing in the composer is activity too: never send under someone's fingers.
        const revision = activeComposerRef.current.readComposer(targetId).revision;
        if (revision !== session.writtenRevision) {
          session.writtenRevision = revision;
          session.lastActivityAt = now;
        }
      } catch {
        // Hidden for now; the quiet still counts.
      }
      const dueAt = session.lastActivityAt + settingsRef.current.silenceMillis;
      // The countdown shows once it is quiet. While someone speaks it would change, and re-render, every tick.
      const quiet = now - session.lastActivityAt >= 1_000;
      setAutoSendAt(quiet ? dueAt : null);
      // A phrase still finishing gets a little longer, so its last words go with it.
      if (now < dueAt || (session.transcript.hasOpenItems() && now < dueAt + SEND_SETTLE_MILLIS)) return;
      sendActiveSegment(session);
    }, 100);
    return () => clearInterval(timer);
  }, [sendActiveSegment, status]);

  React.useEffect(() => () => {
    const session = sessionRef.current;
    if (session) endSession(session);
  }, [endSession]);

  const toggle = React.useCallback(async () => {
    if (sessionRef.current) {
      await stop();
      return;
    }
    if (statusRef.current === 'error') setStatus('idle');
    await start();
  }, [setStatus, start, stop]);

  const setDeliveryMode = React.useCallback((mode: ChatMessageDeliveryMode) => {
    setSettings((current) => ({ ...current, deliveryMode: mode }));
    settingsRef.current = { ...settingsRef.current, deliveryMode: mode };
    void fetch('/api/settings/voice-input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ liveDeliveryMode: mode }),
    })
      .then(() => window.dispatchEvent(new Event(VOICE_INPUT_SETTINGS_CHANGED_EVENT)))
      .catch(() => undefined);
  }, []);

  const returnToPendingSend = React.useCallback((id: number) => {
    const pending = pendingSendsRef.current.find((candidate) => candidate.id === id);
    if (!pending) return;
    if (pending.draft.returnHere) pending.draft.returnHere();
    // Nowhere to go back to: a failed one can only be tried again.
    else if (pending.state === 'failed') deliverPendingSend(pending);
  }, [deliverPendingSend]);

  const publicPendingSends = React.useMemo<LiveDictationPendingSend[]>(
    () => pendingSends.map(({ id, label, dueAt, canReturn, state }) => ({ id, label, dueAt, canReturn, state })),
    [pendingSends],
  );

  const value = React.useMemo<LiveDictationContextValue>(
    () => ({
      status,
      error,
      microphoneOwner,
      settings,
      autoSendAt,
      pendingSends: publicPendingSends,
      toggle,
      setDeliveryMode,
      returnToPendingSend,
    }),
    [autoSendAt, error, microphoneOwner, publicPendingSends, returnToPendingSend, settings, setDeliveryMode, status, toggle],
  );

  return <LiveDictationContext.Provider value={value}>{children}</LiveDictationContext.Provider>;
}

export function useLiveDictation(): LiveDictationContextValue | null {
  return React.useContext(LiveDictationContext);
}
