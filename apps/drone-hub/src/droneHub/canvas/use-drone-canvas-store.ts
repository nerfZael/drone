import React from 'react';
import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import { profileStorageKey } from '../../profile-storage';
import { normalizeCanvasNewCardSettings, type CanvasNewCardSettings } from './canvas-new-card-settings';
import type { DroneChatFolds } from './organized-board-folds';

const MIN_CANVAS_SCALE = 0.35;
const MAX_CANVAS_SCALE = 2.6;
const DRONE_CANVAS_STORAGE_KEY = profileStorageKey('droneHub.canvas');
/**
 * Saved once changes pause for this long. There is no deadline: a pan or drag writes every frame, and saving
 * mid-gesture (every board, stringified, then a synchronous storage write) would stall a frame. Leaving the page
 * saves at once.
 */
const CANVAS_PERSIST_DEBOUNCE_MS = 250;
const DRAFT_CANVAS_NODE_PREFIX = 'draft:';

type Updater<T> = T | ((prev: T) => T);

export type DroneCanvasNode = {
  droneId: string;
  label: string;
  x: number;
  y: number;
};

export type DroneCanvasBoard = {
  nodesByDroneId: Record<string, DroneCanvasNode>;
  nodeOrder: string[];
  selectedDroneIds: string[];
  draftPromptByNodeId: Record<string, string>;
  /** The drone each draft's chat goes to; a draft without one makes a new drone. */
  draftDroneByNodeId: Record<string, string>;
  panX: number;
  panY: number;
  scale: number;
};

type DroneCanvasBoardActions = {
  upsertNodes: (nodes: Array<{ droneId: string; label: string; x: number; y: number }>) => void;
  moveNode: (droneId: string, x: number, y: number) => void;
  moveNodes: (nodes: Array<{ droneId: string; x: number; y: number }>) => void;
  removeNodes: (droneIds: string[]) => void;
  replaceNodeId: (oldDroneId: string, newDroneId: string, label?: string | null) => void;
  setDraftPromptForNode: (droneId: string, prompt: string) => void;
  setDraftDroneForNode: (droneId: string, targetDroneId: string) => void;
  syncNodeLabels: (droneNameById: Record<string, string>) => void;
  setSelectedDroneIds: (droneIds: Updater<string[]>) => void;
  toggleSelectedDroneId: (droneId: string) => void;
  clearSelection: () => void;
  setPan: (panX: number, panY: number) => void;
  setScale: (scale: number) => void;
  setViewport: (panX: number, panY: number, scale: number) => void;
  resetViewport: () => void;
};

/**
 * `drone` shows every chat of the open drone; `global` is the hand-curated board shared across drones;
 * `topic` shows what was added to the active topic (kept on the Hub, see canvas-topics-store.ts), or what is inside
 * the group entered from it.
 */
export type DroneCanvasScope = 'global' | 'drone' | 'topic';

const TOPIC_BOARD_KEY_PREFIX = 'topic:';
const GROUP_BOARD_KEY_PREFIX = 'group:';
const ORGANIZED_BOARD_KEY_PREFIX = 'organized:';

/** A topic's board is kept with the drone boards, under this key. */
export function topicBoardKey(topicId: string): string {
  return `${TOPIC_BOARD_KEY_PREFIX}${topicId}`;
}

/** The inside of a group: one board for the group, whichever topic it is entered from. */
export function groupBoardKey(groupKey: string): string {
  return `${GROUP_BOARD_KEY_PREFIX}${groupKey}`;
}

/** Boards that can hold a chat's card besides the global one and its drone's: topics and groups. */
export function isSharedBoardKey(key: string): boolean {
  return key.startsWith(TOPIC_BOARD_KEY_PREFIX) || key.startsWith(GROUP_BOARD_KEY_PREFIX);
}

/**
 * A drone's organized board: positions worked out from its chats, kept beside the drone's own board so turning the
 * organized layout off brings the free one back as it was. Never saved; it is laid out again when shown.
 */
export function organizedBoardKey(droneId: string): string {
  return `${ORGANIZED_BOARD_KEY_PREFIX}${droneId}`;
}

function isOrganizedBoardKey(key: string): boolean {
  return key.startsWith(ORGANIZED_BOARD_KEY_PREFIX);
}

/**
 * A chat this client just created. It joins its drone's board at once instead
 * of waiting for the next drone summary, and is dropped once the summary has it.
 */
export type OptimisticBoardMember = {
  chatName: string;
  sourceChatName: string;
  sideChat: boolean;
  addedAt: number;
};

type BoardReducer = (board: DroneCanvasBoard) => DroneCanvasBoard;

// The top-level board is the global canvas. Boards in `droneBoards` belong to
// one drone each; `null` addresses the global board.
type DroneCanvasState = DroneCanvasBoard &
  DroneCanvasBoardActions & {
    droneBoards: Record<string, DroneCanvasBoard>;
    scope: DroneCanvasScope;
    setScope: (scope: DroneCanvasScope) => void;
    optimisticMembersByDroneId: Record<string, OptimisticBoardMember[]>;
    addOptimisticBoardMember: (droneId: string, member: OptimisticBoardMember) => void;
    dropOptimisticBoardMembers: (droneId: string, chatNames: string[]) => void;
    applyToBoard: (boardDroneId: string | null, reducer: BoardReducer) => void;
    removeDroneBoards: (droneIds: string[]) => void;
    activeTopicId: string | null;
    /** Groups entered from the active topic, outermost first, by group key. Empty: the topic itself. */
    enteredGroupKeys: string[];
    /** Opens the topic at its top level. */
    openTopic: (topicId: string) => void;
    setEnteredGroupKeys: (groupKeys: string[]) => void;
    /** A topic gone from the Hub: its layout goes, and the global board shows if it was open. */
    forgetTopic: (topicId: string) => void;
    /** Layouts of topics no longer on the Hub (deleted on another device) go, all but `keepTopicIds`'. */
    pruneTopicBoards: (keepTopicIds: string[]) => void;
    /** Topics kept on this device before topics moved to the Hub, until they have been sent there. */
    legacyTopics: unknown[];
    clearLegacyTopics: () => void;
    /** Null until the canvas first takes the app's defaults; after that only the canvas composer changes it. */
    newCardSettings: CanvasNewCardSettings | null;
    setNewCardSettings: (settings: CanvasNewCardSettings) => void;
    /** The drone new chats on the global board go to; '' makes new drones. (A topic keeps its own on the Hub.) */
    globalChatDroneId: string;
    setGlobalChatDroneId: (droneId: string) => void;
    /** Drone boards lay their chats out themselves instead of keeping them where they were put. One setting for all. */
    organizedDroneBoard: boolean;
    setOrganizedDroneBoard: (organized: boolean) => void;
    /** Chats each drone's organized board shows as squares on another card, and side chats it shows as cards. */
    chatFoldsByDrone: Record<string, DroneChatFolds>;
    setChatFolds: (droneId: string, folds: DroneChatFolds) => void;
  };

type DroneCanvasPersistedBoard = Omit<DroneCanvasBoard, 'selectedDroneIds'>;
type DroneCanvasPersistedState = DroneCanvasPersistedBoard & {
  droneBoards: Record<string, DroneCanvasPersistedBoard>;
  scope: DroneCanvasScope;
  activeTopicId: string | null;
  enteredGroupKeys: string[];
  legacyTopics: unknown[];
  newCardSettings: CanvasNewCardSettings | null;
  globalChatDroneId: string;
  organizedDroneBoard: boolean;
  chatFoldsByDrone: Record<string, DroneChatFolds>;
};

const BOARD_KEYS = [
  'nodesByDroneId',
  'nodeOrder',
  'selectedDroneIds',
  'draftPromptByNodeId',
  'draftDroneByNodeId',
  'panX',
  'panY',
  'scale',
] as const;

export const EMPTY_CANVAS_BOARD: DroneCanvasBoard = Object.freeze({
  nodesByDroneId: {},
  nodeOrder: [],
  selectedDroneIds: [],
  draftPromptByNodeId: {},
  draftDroneByNodeId: {},
  panX: 32,
  panY: 32,
  scale: 1,
});

function pickBoard(source: DroneCanvasBoard): DroneCanvasBoard {
  const out = {} as Record<string, unknown>;
  for (const key of BOARD_KEYS) out[key] = source[key];
  return out as DroneCanvasBoard;
}

export function selectCanvasBoard(state: DroneCanvasState, boardDroneId: string | null): DroneCanvasBoard {
  if (!boardDroneId) return state;
  return state.droneBoards[boardDroneId] ?? EMPTY_CANVAS_BOARD;
}

function roundCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

function clampCanvasScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_CANVAS_SCALE, Math.max(MIN_CANVAS_SCALE, value));
}

function resolveNext<T>(prev: T, next: Updater<T>): T {
  return typeof next === 'function' ? (next as (current: T) => T)(prev) : next;
}

function normalizeSelection(
  ids: string[],
  nodesByDroneId: Record<string, DroneCanvasNode>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!id || seen.has(id)) continue;
    if (!nodesByDroneId[id]) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function isCanvasDraftNodeId(value: string): boolean {
  const id = String(value ?? '').trim();
  return id.startsWith(DRAFT_CANVAS_NODE_PREFIX);
}

function normalizeNodesByDroneId(value: unknown): Record<string, DroneCanvasNode> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, DroneCanvasNode> = {};
  for (const [rawId, candidate] of Object.entries(value as Record<string, unknown>)) {
    const droneId = String(rawId ?? '').trim();
    if (!droneId) continue;
    const item = candidate as Record<string, unknown>;
    const label = String(item?.label ?? '').trim() || droneId;
    out[droneId] = {
      droneId,
      label,
      x: roundCoord(Number(item?.x ?? 0)),
      y: roundCoord(Number(item?.y ?? 0)),
    };
  }
  return out;
}

function normalizeNodeOrder(value: unknown, nodesByDroneId: Record<string, DroneCanvasNode>): string[] {
  const source = Array.isArray(value) ? value : [];
  const out = normalizeSelection(source as string[], nodesByDroneId);
  const seen = new Set(out);
  for (const droneId of Object.keys(nodesByDroneId)) {
    if (!seen.has(droneId)) out.push(droneId);
  }
  return out;
}

function normalizePersistedBoard(value: unknown): DroneCanvasPersistedBoard {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const nodesByDroneId = normalizeNodesByDroneId(raw.nodesByDroneId);
  const rawDraftPromptByNodeId =
    raw.draftPromptByNodeId && typeof raw.draftPromptByNodeId === 'object' && !Array.isArray(raw.draftPromptByNodeId)
      ? (raw.draftPromptByNodeId as Record<string, unknown>)
      : {};
  const draftPromptByNodeId: Record<string, string> = {};
  for (const [rawId, rawPrompt] of Object.entries(rawDraftPromptByNodeId)) {
    const id = String(rawId ?? '').trim();
    if (!id || !nodesByDroneId[id] || !isCanvasDraftNodeId(id)) continue;
    const prompt = String(rawPrompt ?? '');
    if (!prompt) continue;
    draftPromptByNodeId[id] = prompt;
  }
  const rawDraftDroneByNodeId =
    raw.draftDroneByNodeId &&
    typeof raw.draftDroneByNodeId === 'object' &&
    !Array.isArray(raw.draftDroneByNodeId)
      ? (raw.draftDroneByNodeId as Record<string, unknown>)
      : {};
  const draftDroneByNodeId: Record<string, string> = {};
  for (const [rawId, rawTarget] of Object.entries(rawDraftDroneByNodeId)) {
    const id = String(rawId ?? '').trim();
    if (!id || !nodesByDroneId[id] || !isCanvasDraftNodeId(id)) continue;
    const target = String(rawTarget ?? '').trim();
    if (!target) continue;
    draftDroneByNodeId[id] = target;
  }
  return {
    nodesByDroneId,
    nodeOrder: normalizeNodeOrder(raw.nodeOrder, nodesByDroneId),
    draftPromptByNodeId,
    draftDroneByNodeId,
    panX: roundCoord(Number(raw.panX ?? 32)),
    panY: roundCoord(Number(raw.panY ?? 32)),
    scale: clampCanvasScale(Number(raw.scale ?? 1)),
  };
}

function normalizePersistedState(value: unknown): DroneCanvasPersistedState {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const rawDroneBoards =
    raw.droneBoards && typeof raw.droneBoards === 'object' && !Array.isArray(raw.droneBoards)
      ? (raw.droneBoards as Record<string, unknown>)
      : {};
  const droneBoards: Record<string, DroneCanvasPersistedBoard> = {};
  for (const [rawId, rawBoard] of Object.entries(rawDroneBoards)) {
    const droneId = String(rawId ?? '').trim();
    if (droneId && !isOrganizedBoardKey(droneId)) droneBoards[droneId] = normalizePersistedBoard(rawBoard);
  }
  // The Hub has the topics; one this id no longer names is noticed once they load (see forgetTopic).
  const activeTopicId = String(raw.activeTopicId ?? '').trim() || null;
  const scope: DroneCanvasScope = raw.scope === 'global'
    ? 'global'
    : raw.scope === 'topic' && activeTopicId ? 'topic' : 'drone';
  return {
    ...normalizePersistedBoard(raw),
    droneBoards,
    scope,
    activeTopicId,
    enteredGroupKeys: activeTopicId ? uniqueIds(Array.isArray(raw.enteredGroupKeys) ? raw.enteredGroupKeys : []) : [],
    // Topics from before they moved to the Hub, and ones not yet sent there.
    legacyTopics: Array.isArray(raw.legacyTopics) ? raw.legacyTopics : Array.isArray(raw.topics) ? raw.topics : [],
    newCardSettings: normalizeCanvasNewCardSettings(raw.newCardSettings),
    globalChatDroneId: typeof raw.globalChatDroneId === 'string' ? raw.globalChatDroneId.trim() : '',
    organizedDroneBoard: raw.organizedDroneBoard !== false,
    chatFoldsByDrone: normalizeChatFoldsByDrone(raw.chatFoldsByDrone),
  };
}

function normalizeChatFoldsByDrone(value: unknown): Record<string, DroneChatFolds> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, DroneChatFolds> = {};
  for (const [droneId, rawFolds] of Object.entries(value as Record<string, unknown>)) {
    if (!droneId.trim() || !rawFolds || typeof rawFolds !== 'object') continue;
    const folds: DroneChatFolds = {};
    for (const [chatName, fold] of Object.entries(rawFolds as Record<string, any>)) {
      if (!chatName || !fold || typeof fold !== 'object') continue;
      if (fold.card === true) folds[chatName] = { card: true };
      else if (typeof fold.host === 'string' && fold.host) {
        folds[chatName] = typeof fold.via === 'string' && fold.via ? { host: fold.host, via: fold.via } : { host: fold.host };
      }
    }
    if (Object.keys(folds).length > 0) out[droneId] = folds;
  }
  return out;
}

function uniqueIds(ids: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

const canvasPersistStorage: PersistStorage<DroneCanvasState> = (() => {
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<string, StorageValue<DroneCanvasState>>();

  const flush = () => {
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = null;
    if (pending.size === 0) return;
    const storage = getBrowserLocalStorage();
    if (!storage) {
      pending.clear();
      return;
    }
    for (const [name, value] of pending.entries()) {
      try {
        // Projection and serialization belong inside the debounce too: a pointer
        // event must not walk and stringify every saved board.
        storage.setItem(name, JSON.stringify({ state: toPersistedState(value.state), version: value.version }));
      } catch {
        // Ignore write errors (e.g. quota exceeded/private mode restrictions).
      }
    }
    pending.clear();
  };

  const scheduleFlush = () => {
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      // In idle time where the browser offers it, so even the one write does not land in a busy frame.
      const idle = typeof window !== 'undefined' ? window.requestIdleCallback : undefined;
      if (typeof idle === 'function') idle(() => flush(), { timeout: 1000 });
      else flush();
    }, CANVAS_PERSIST_DEBOUNCE_MS);
  };

  if (typeof window !== 'undefined') {
    const flushOnLifecycle = () => flush();
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flushOnLifecycle);
    window.addEventListener('error', flushOnLifecycle);
    window.addEventListener('unhandledrejection', flushOnLifecycle);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush();
      });
    }
  }

  return {
    getItem: (name) => {
      if (pending.has(name)) return pending.get(name)!;
      const storage = getBrowserLocalStorage();
      if (!storage) return null;
      try {
        const value = storage.getItem(name);
        return value ? JSON.parse(value) : null;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      pending.set(name, value);
      scheduleFlush();
    },
    removeItem: (name) => {
      pending.delete(name);
      if (pending.size === 0) {
        if (flushTimer !== null) clearTimeout(flushTimer);
        flushTimer = null;
      }
      const storage = getBrowserLocalStorage();
      if (!storage) return;
      try {
        storage.removeItem(name);
      } catch {
        // Ignore remove errors.
      }
    },
  };
})();

function toPersistedBoard(board: DroneCanvasBoard): DroneCanvasPersistedBoard {
  const { selectedDroneIds: _selected, ...persisted } = pickBoard(board);
  return persisted;
}

function toPersistedState(state: DroneCanvasState): DroneCanvasPersistedState {
  return {
    ...toPersistedBoard(state),
    scope: state.scope,
    activeTopicId: state.activeTopicId,
    enteredGroupKeys: state.enteredGroupKeys,
    legacyTopics: state.legacyTopics,
    newCardSettings: state.newCardSettings,
    globalChatDroneId: state.globalChatDroneId,
    organizedDroneBoard: state.organizedDroneBoard,
    chatFoldsByDrone: state.chatFoldsByDrone,
    droneBoards: Object.fromEntries(
      Object.entries(state.droneBoards)
        .filter(([droneId]) => !isOrganizedBoardKey(droneId))
        .map(([droneId, board]) => [droneId, toPersistedBoard(board)]),
    ),
  };
}

type BoardReducers = {
  [K in keyof DroneCanvasBoardActions]: (...args: Parameters<DroneCanvasBoardActions[K]>) => BoardReducer;
};

// Board logic is pure so the same actions serve the global board and every drone board.
const boardReducers: BoardReducers = {
  upsertNodes: (nodes) => (state) => {
    if (!Array.isArray(nodes) || nodes.length === 0) return state;
    let nextById: Record<string, DroneCanvasNode> | null = null;
    let nextOrder: string[] | null = null;
    for (const candidate of nodes) {
      const droneId = String(candidate?.droneId ?? '').trim();
      if (!droneId) continue;
      const label = String(candidate?.label ?? '').trim() || droneId;
      const x = roundCoord(candidate?.x ?? 0);
      const y = roundCoord(candidate?.y ?? 0);
      const previous = (nextById ?? state.nodesByDroneId)[droneId];
      if (previous?.label === label && previous.x === x && previous.y === y) continue;
      if (!previous) {
        nextOrder ??= state.nodeOrder.slice();
        nextOrder.push(droneId);
      }
      nextById ??= { ...state.nodesByDroneId };
      nextById[droneId] = { droneId, label, x, y };
    }
    if (!nextById) return state;
    // Updating a label or position does not change membership or selection.
    return { ...state, nodesByDroneId: nextById, nodeOrder: nextOrder ?? state.nodeOrder };
  },
  moveNode: (droneId, x, y) => (state) => {
    const id = String(droneId ?? '').trim();
    if (!id) return state;
    const previous = state.nodesByDroneId[id];
    if (!previous) return state;
    const nextX = roundCoord(x);
    const nextY = roundCoord(y);
    if (previous.x === nextX && previous.y === nextY) return state;
    return {
      ...state,
      nodesByDroneId: {
        ...state.nodesByDroneId,
        [id]: { ...previous, x: nextX, y: nextY },
      },
    };
  },
  moveNodes: (nodes) => (state) => {
    if (!Array.isArray(nodes) || nodes.length === 0) return state;
    let nextById: Record<string, DroneCanvasNode> | null = null;
    const sourceById = state.nodesByDroneId;
    for (const candidate of nodes) {
      const id = String(candidate?.droneId ?? '').trim();
      if (!id) continue;
      const previous = (nextById ?? sourceById)[id];
      if (!previous) continue;
      const nextX = roundCoord(candidate?.x ?? previous.x);
      const nextY = roundCoord(candidate?.y ?? previous.y);
      if (previous.x === nextX && previous.y === nextY) continue;
      if (!nextById) nextById = { ...sourceById };
      nextById[id] = { ...previous, x: nextX, y: nextY };
    }
    if (!nextById) return state;
    return { ...state, nodesByDroneId: nextById };
  },
  removeNodes: (droneIds) => (state) => {
    const removeSet = new Set(normalizeSelection(droneIds, state.nodesByDroneId));
    if (removeSet.size === 0) return state;
    const nextById: Record<string, DroneCanvasNode> = { ...state.nodesByDroneId };
    const nextDraftPromptByNodeId = { ...state.draftPromptByNodeId };
    const nextDraftDroneByNodeId = { ...state.draftDroneByNodeId };
    let draftPromptChanged = false;
    let draftDroneChanged = false;
    for (const droneId of removeSet) {
      delete nextById[droneId];
      if (Object.prototype.hasOwnProperty.call(nextDraftPromptByNodeId, droneId)) {
        delete nextDraftPromptByNodeId[droneId];
        draftPromptChanged = true;
      }
      if (Object.prototype.hasOwnProperty.call(nextDraftDroneByNodeId, droneId)) {
        delete nextDraftDroneByNodeId[droneId];
        draftDroneChanged = true;
      }
    }
    const nextOrder = state.nodeOrder.filter((droneId) => !removeSet.has(droneId));
    const nextSelected = state.selectedDroneIds.filter((droneId) => !removeSet.has(droneId));
    return {
      ...state,
      nodesByDroneId: nextById,
      nodeOrder: nextOrder,
      selectedDroneIds: nextSelected,
      draftPromptByNodeId: draftPromptChanged ? nextDraftPromptByNodeId : state.draftPromptByNodeId,
      draftDroneByNodeId: draftDroneChanged
        ? nextDraftDroneByNodeId
        : state.draftDroneByNodeId,
    };
  },
  replaceNodeId: (oldDroneId, newDroneId, label) => (state) => {
    const oldId = String(oldDroneId ?? '').trim();
    const nextId = String(newDroneId ?? '').trim();
    if (!oldId || !nextId) return state;
    const oldNode = state.nodesByDroneId[oldId];
    if (!oldNode) return state;
    const nextLabel = String(label ?? '').trim() || oldNode.label;
    const nextNode: DroneCanvasNode = {
      droneId: nextId,
      label: nextLabel,
      x: oldNode.x,
      y: oldNode.y,
    };
    const nextById = { ...state.nodesByDroneId };
    delete nextById[oldId];
    nextById[nextId] = nextNode;
    const rawOrder = state.nodeOrder.map((id) => (id === oldId ? nextId : id));
    const nextOrder = normalizeNodeOrder(rawOrder, nextById);
    const rawSelected = state.selectedDroneIds.map((id) => (id === oldId ? nextId : id));
    const nextSelected = normalizeSelection(rawSelected, nextById);
    const nextDraftPromptByNodeId = { ...state.draftPromptByNodeId };
    const nextDraftDroneByNodeId = { ...state.draftDroneByNodeId };
    delete nextDraftPromptByNodeId[oldId];
    delete nextDraftDroneByNodeId[oldId];
    return {
      ...state,
      nodesByDroneId: nextById,
      nodeOrder: nextOrder,
      selectedDroneIds: nextSelected,
      draftPromptByNodeId: nextDraftPromptByNodeId,
      draftDroneByNodeId: nextDraftDroneByNodeId,
    };
  },
  setDraftPromptForNode: (droneId, prompt) => (state) => {
    const id = String(droneId ?? '').trim();
    if (!id || !state.nodesByDroneId[id] || !isCanvasDraftNodeId(id)) return state;
    const nextPrompt = String(prompt ?? '');
    const prevPrompt = String(state.draftPromptByNodeId[id] ?? '');
    if (prevPrompt === nextPrompt) return state;
    const nextDraftPromptByNodeId = { ...state.draftPromptByNodeId };
    if (nextPrompt) nextDraftPromptByNodeId[id] = nextPrompt;
    else delete nextDraftPromptByNodeId[id];
    return {
      ...state,
      draftPromptByNodeId: nextDraftPromptByNodeId,
    };
  },
  setDraftDroneForNode: (droneId, targetDroneId) => (state) => {
    const id = String(droneId ?? '').trim();
    if (!id || !state.nodesByDroneId[id] || !isCanvasDraftNodeId(id)) return state;
    const nextDroneId = String(targetDroneId ?? '').trim();
    const prevDroneId = String(state.draftDroneByNodeId[id] ?? '');
    if (prevDroneId === nextDroneId) return state;
    const nextDraftDroneByNodeId = { ...state.draftDroneByNodeId };
    if (nextDroneId) nextDraftDroneByNodeId[id] = nextDroneId;
    else delete nextDraftDroneByNodeId[id];
    return {
      ...state,
      draftDroneByNodeId: nextDraftDroneByNodeId,
    };
  },
  syncNodeLabels: (droneNameById) => (state) => {
    if (!droneNameById || typeof droneNameById !== 'object') return state;
    let changed = false;
    const nextById = { ...state.nodesByDroneId };
    for (const id of state.nodeOrder) {
      const current = nextById[id];
      if (!current) continue;
      const nextLabel = String(droneNameById[id] ?? '').trim() || current.label;
      if (nextLabel === current.label) continue;
      nextById[id] = { ...current, label: nextLabel };
      changed = true;
    }
    if (!changed) return state;
    return { ...state, nodesByDroneId: nextById };
  },
  setSelectedDroneIds: (next) => (state) => {
    const normalized = normalizeSelection(resolveNext(state.selectedDroneIds, next), state.nodesByDroneId);
    if (areStringArraysEqual(state.selectedDroneIds, normalized)) return state;
    return {
      ...state,
      selectedDroneIds: normalized,
    };
  },
  toggleSelectedDroneId: (droneId) => (state) => {
    const id = String(droneId ?? '').trim();
    if (!id || !state.nodesByDroneId[id]) return state;
    const selected = state.selectedDroneIds;
    return selected.includes(id)
      ? { ...state, selectedDroneIds: selected.filter((x) => x !== id) }
      : { ...state, selectedDroneIds: [...selected, id] };
  },
  clearSelection: () => (state) => {
    if (state.selectedDroneIds.length === 0) return state;
    return { ...state, selectedDroneIds: [] };
  },
  setPan: (panX, panY) => (state) => {
    const nextPanX = roundCoord(panX);
    const nextPanY = roundCoord(panY);
    if (state.panX === nextPanX && state.panY === nextPanY) return state;
    return {
      ...state,
      panX: nextPanX,
      panY: nextPanY,
    };
  },
  setScale: (scale) => (state) => {
    const nextScale = clampCanvasScale(scale);
    if (state.scale === nextScale) return state;
    return {
      ...state,
      scale: nextScale,
    };
  },
  setViewport: (panX, panY, scale) => (state) => {
    const nextPanX = roundCoord(panX);
    const nextPanY = roundCoord(panY);
    const nextScale = clampCanvasScale(scale);
    if (state.panX === nextPanX && state.panY === nextPanY && state.scale === nextScale) return state;
    return {
      ...state,
      panX: nextPanX,
      panY: nextPanY,
      scale: nextScale,
    };
  },
  resetViewport: () => (state) => {
    if (state.panX === 32 && state.panY === 32 && state.scale === 1) return state;
    return {
      ...state,
      panX: 32,
      panY: 32,
      scale: 1,
    };
  },
};

function bindBoardActions(
  applyToBoard: DroneCanvasState['applyToBoard'],
  boardDroneId: string | null,
): DroneCanvasBoardActions {
  const out = {} as Record<string, (...args: unknown[]) => void>;
  for (const [name, reducer] of Object.entries(boardReducers)) {
    out[name] = (...args: unknown[]) =>
      applyToBoard(boardDroneId, (reducer as (...a: unknown[]) => BoardReducer)(...args));
  }
  return out as unknown as DroneCanvasBoardActions;
}

// Bound per-board actions, reused across renders; a board removed with its drone drops its entry.
const boardActionsByDroneId = new Map<string, DroneCanvasBoardActions>();

export const useDroneCanvasStore = create<DroneCanvasState>()(
  persist(
    (set) => {
      const applyToBoard: DroneCanvasState['applyToBoard'] = (boardDroneIdRaw, reducer) =>
        set((state) => {
          const boardDroneId = String(boardDroneIdRaw ?? '').trim();
          if (!boardDroneId) {
            const board = pickBoard(state);
            const next = reducer(board);
            return next === board ? state : { ...state, ...pickBoard(next) };
          }
          const board = state.droneBoards[boardDroneId] ?? EMPTY_CANVAS_BOARD;
          const next = reducer(board);
          if (next === board) return state;
          return { ...state, droneBoards: { ...state.droneBoards, [boardDroneId]: pickBoard(next) } };
        });
      return {
        ...pickBoard(EMPTY_CANVAS_BOARD),
        droneBoards: {},
        scope: 'drone',
        activeTopicId: null,
        enteredGroupKeys: [],
        legacyTopics: [],
        clearLegacyTopics: () => set((state) => (state.legacyTopics.length === 0 ? state : { ...state, legacyTopics: [] })),
        newCardSettings: null,
        setNewCardSettings: (settings) => set((state) => ({ ...state, newCardSettings: settings })),
        globalChatDroneId: '',
        setGlobalChatDroneId: (droneId) => set((state) => (state.globalChatDroneId === droneId ? state : { ...state, globalChatDroneId: droneId })),
        organizedDroneBoard: true,
        setOrganizedDroneBoard: (organized) => set((state) => ({ ...state, organizedDroneBoard: organized })),
        chatFoldsByDrone: {},
        setChatFolds: (droneId, folds) => set((state) => {
          const chatFoldsByDrone = { ...state.chatFoldsByDrone };
          if (Object.keys(folds).length > 0) chatFoldsByDrone[droneId] = folds;
          else delete chatFoldsByDrone[droneId];
          return { ...state, chatFoldsByDrone };
        }),
        openTopic: (topicId) =>
          set((state) => {
            const id = String(topicId ?? '').trim();
            if (!id) return state;
            if (state.activeTopicId === id && state.scope === 'topic' && state.enteredGroupKeys.length === 0) return state;
            return { ...state, activeTopicId: id, scope: 'topic', enteredGroupKeys: [] };
          }),
        pruneTopicBoards: (keepTopicIds) =>
          set((state) => {
            const keep = new Set(keepTopicIds.map(topicBoardKey));
            const gone = Object.keys(state.droneBoards).filter((key) => key.startsWith(TOPIC_BOARD_KEY_PREFIX) && !keep.has(key));
            if (gone.length === 0) return state;
            const droneBoards = { ...state.droneBoards };
            for (const key of gone) {
              delete droneBoards[key];
              boardActionsByDroneId.delete(key);
            }
            return { ...state, droneBoards };
          }),
        setEnteredGroupKeys: (groupKeys) =>
          set((state) => {
            const next = uniqueIds(groupKeys);
            return areStringArraysEqual(next, state.enteredGroupKeys) ? state : { ...state, enteredGroupKeys: next };
          }),
        forgetTopic: (topicId) =>
          set((state) => {
            const key = topicBoardKey(topicId);
            const closing = state.activeTopicId === topicId;
            if (!closing && !state.droneBoards[key]) return state;
            const droneBoards = { ...state.droneBoards };
            delete droneBoards[key];
            boardActionsByDroneId.delete(key);
            return {
              ...state,
              droneBoards,
              activeTopicId: closing ? null : state.activeTopicId,
              enteredGroupKeys: closing ? [] : state.enteredGroupKeys,
              scope: closing && state.scope === 'topic' ? 'global' : state.scope,
            };
          }),
        setScope: (scope) => set((state) => (state.scope === scope ? state : { ...state, scope })),
        optimisticMembersByDroneId: {},
        addOptimisticBoardMember: (droneId, member) =>
          set((state) => ({
            ...state,
            optimisticMembersByDroneId: {
              ...state.optimisticMembersByDroneId,
              [droneId]: [
                ...(state.optimisticMembersByDroneId[droneId] ?? []).filter(
                  (existing) => existing.chatName !== member.chatName,
                ),
                member,
              ],
            },
          })),
        dropOptimisticBoardMembers: (droneId, chatNames) =>
          set((state) => {
            const current = state.optimisticMembersByDroneId[droneId];
            if (!current) return state;
            const remaining = current.filter((member) => !chatNames.includes(member.chatName));
            if (remaining.length === current.length) return state;
            const optimisticMembersByDroneId = { ...state.optimisticMembersByDroneId };
            if (remaining.length > 0) optimisticMembersByDroneId[droneId] = remaining;
            else delete optimisticMembersByDroneId[droneId];
            return { ...state, optimisticMembersByDroneId };
          }),
        applyToBoard,
        ...bindBoardActions(applyToBoard, null),
        removeDroneBoards: (droneIds) =>
          set((state) => {
            // A deleted drone takes its board and any cards still waiting for a summary with it. Topics, on the Hub,
            // are told by whoever deleted it.
            const requested = Array.isArray(droneIds) ? droneIds : [];
            // Its chat groups' inside boards go too.
            const chatGroupBoards = Object.keys(state.droneBoards).filter((key) =>
              requested.some((droneId) => key.startsWith(groupBoardKey(`chat-group\0${droneId}\0`))));
            const ids = [...requested.flatMap((id) => [id, organizedBoardKey(id)]), ...chatGroupBoards].filter(
              (id) => state.droneBoards[id] || state.optimisticMembersByDroneId[id],
            );
            // Its folds go too.
            const folded = requested.filter((id) => state.chatFoldsByDrone[id]);
            const chatFoldsByDrone = folded.length > 0
              ? Object.fromEntries(Object.entries(state.chatFoldsByDrone).filter(([id]) => !folded.includes(id)))
              : state.chatFoldsByDrone;
            if (ids.length === 0) return folded.length > 0 ? { ...state, chatFoldsByDrone } : state;
            const droneBoards = { ...state.droneBoards };
            const optimisticMembersByDroneId = { ...state.optimisticMembersByDroneId };
            for (const id of ids) {
              delete droneBoards[id];
              delete optimisticMembersByDroneId[id];
              boardActionsByDroneId.delete(id);
            }
            return { ...state, droneBoards, optimisticMembersByDroneId, chatFoldsByDrone };
          }),
      };
    },
    {
      name: DRONE_CANVAS_STORAGE_KEY,
      version: 3,
      storage: canvasPersistStorage,
      merge: (persistedState, currentState) => {
        const persisted = normalizePersistedState(persistedState);
        return {
          ...currentState,
          ...persisted,
          selectedDroneIds: [],
          droneBoards: Object.fromEntries(
            Object.entries(persisted.droneBoards).map(([droneId, board]) => [
              droneId,
              { ...board, selectedDroneIds: [] },
            ]),
          ),
        };
      },
    },
  ),
);

/** A card without its position: what membership, labels and sizes depend on. */
export type DroneCanvasNodeMeta = { droneId: string; label: string };

/**
 * The board's cards by id, without positions: the same object while cards only move, so a
 * component that lays cards out by name and size does not render on every drag frame.
 */
export function useCanvasBoardNodeMeta(boardKey: string | null): Record<string, DroneCanvasNodeMeta> {
  const cacheRef = React.useRef<{ byId: Record<string, DroneCanvasNode> | null; meta: Record<string, DroneCanvasNodeMeta> }>({
    byId: null,
    meta: {},
  });
  return useDroneCanvasStore((state) => {
    const byId = selectCanvasBoard(state, boardKey).nodesByDroneId;
    const cache = cacheRef.current;
    if (cache.byId === byId) return cache.meta;
    const ids = Object.keys(byId);
    let same = ids.length === Object.keys(cache.meta).length;
    for (let i = 0; same && i < ids.length; i += 1) {
      if (cache.meta[ids[i]]?.label !== byId[ids[i]].label) same = false;
    }
    cache.byId = byId;
    if (!same) {
      const meta: Record<string, DroneCanvasNodeMeta> = {};
      for (const id of ids) meta[id] = { droneId: id, label: byId[id].label };
      cache.meta = meta;
    }
    return cache.meta;
  });
}

export function getCanvasBoardActions(boardDroneIdRaw: string | null): DroneCanvasBoardActions {
  const boardDroneId = String(boardDroneIdRaw ?? '').trim();
  if (!boardDroneId) return useDroneCanvasStore.getState();
  let actions = boardActionsByDroneId.get(boardDroneId);
  if (!actions) {
    actions = bindBoardActions(
      (id, reducer) => useDroneCanvasStore.getState().applyToBoard(id, reducer),
      boardDroneId,
    );
    boardActionsByDroneId.set(boardDroneId, actions);
  }
  return actions;
}

export { MIN_CANVAS_SCALE, MAX_CANVAS_SCALE, clampCanvasScale };
export { DRAFT_CANVAS_NODE_PREFIX, isCanvasDraftNodeId };
