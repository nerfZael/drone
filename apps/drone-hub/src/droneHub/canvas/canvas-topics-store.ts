import { create } from 'zustand';
import {
  applyCanvasTopicsChange,
  emptyTopicOwners,
  normalizeCanvasTopicsState,
  type CanvasItemContainer,
  type CanvasTopic,
  type CanvasTopicItem,
  type CanvasTopicsChange,
  type CanvasTopicsState,
} from '@drone/hub-model';
import { requestJson } from '../http';
import { subscribeDesktopEvents } from '../app/desktop-events';

export type { CanvasItemContainer, CanvasTopic, CanvasTopicItem };

/**
 * The canvas's topics as the Hub keeps them (apps/drone/src/hub/canvas-topics.ts). Changes show at once and are sent in
 * order; the Hub's answer replaces what was shown, and a failed change brings back the Hub's state.
 */
type CanvasTopicsStore = CanvasTopicsState & {
  /** The Hub's topics have been read at least once. */
  loaded: boolean;
  error: string | null;
};

const EMPTY: CanvasTopicsState = { topics: [], groupItems: {}, owners: emptyTopicOwners(), homes: {} };

export const useCanvasTopicsStore = create<CanvasTopicsStore>()(() => ({ ...EMPTY, loaded: false, error: null }));

/** Changes sent and not yet answered, applied over each state the Hub sends meanwhile. */
let pending: CanvasTopicsChange[] = [];
let sending: Promise<unknown> = Promise.resolve();
let loadSeq = 0;

function show(state: CanvasTopicsState) {
  let shown = state;
  for (const change of pending) {
    try {
      shown = applyCanvasTopicsChange(shown, change);
    } catch {
      // The Hub will refuse it too; its answer settles what is shown.
    }
  }
  useCanvasTopicsStore.setState({ topics: shown.topics, groupItems: shown.groupItems, owners: shown.owners, homes: shown.homes, loaded: true });
}

export async function loadCanvasTopics(): Promise<void> {
  const seq = ++loadSeq;
  try {
    const state = normalizeCanvasTopicsState(await requestJson<CanvasTopicsState>('/api/canvas/topics'));
    if (seq === loadSeq) show(state);
  } catch (error: any) {
    if (seq === loadSeq) useCanvasTopicsStore.setState({ error: error?.message ?? String(error) });
  }
}

/** Applies the changes here at once and sends them to the Hub, after any sent before. */
export function changeCanvasTopics(changes: CanvasTopicsChange[]): Promise<boolean> {
  if (changes.length === 0) return Promise.resolve(true);
  const current = useCanvasTopicsStore.getState();
  let next: CanvasTopicsState = { topics: current.topics, groupItems: current.groupItems, owners: current.owners, homes: current.homes };
  try {
    for (const change of changes) next = applyCanvasTopicsChange(next, change);
  } catch (error: any) {
    useCanvasTopicsStore.setState({ error: error?.message ?? String(error) });
    return Promise.resolve(false);
  }
  pending.push(...changes);
  useCanvasTopicsStore.setState({ topics: next.topics, groupItems: next.groupItems, owners: next.owners, homes: next.homes, error: null });
  const run = sending.catch(() => {}).then(async () => {
    try {
      const answer = normalizeCanvasTopicsState(await requestJson<CanvasTopicsState>('/api/canvas/topics', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ changes }),
      }));
      pending = pending.filter((change) => !changes.includes(change));
      // A load started before this answer would show the state without it.
      loadSeq += 1;
      show(answer);
      return true;
    } catch (error: any) {
      pending = pending.filter((change) => !changes.includes(change));
      useCanvasTopicsStore.setState({ error: error?.message ?? String(error) });
      await loadCanvasTopics();
      return false;
    }
  });
  sending = run;
  return run;
}

let listeners = 0;
let unsubscribeHub: (() => void) | null = null;

/** Reads the topics and keeps them current while anything shows them. */
export function subscribeCanvasTopics(): () => void {
  listeners += 1;
  if (listeners === 1) {
    void loadCanvasTopics();
    unsubscribeHub = subscribeDesktopEvents({
      handlers: { canvas_topics_changed: () => { void loadCanvasTopics(); } },
      // Changes made while the event stream was down are read once it is back.
      onConnectedChange: (connected) => { if (connected) void loadCanvasTopics(); },
    });
  }
  return () => {
    listeners -= 1;
    if (listeners > 0) return;
    unsubscribeHub?.();
    unsubscribeHub = null;
  };
}

export function createCanvasTopicId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return random;
}

/** Test hook: forget what was loaded and sent. */
export function resetCanvasTopicsForTests(input: Partial<CanvasTopicsState> = EMPTY) {
  const state: CanvasTopicsState = { ...EMPTY, ...input };
  pending = [];
  sending = Promise.resolve();
  loadSeq += 1;
  useCanvasTopicsStore.setState({ ...state, loaded: true, error: null });
}
