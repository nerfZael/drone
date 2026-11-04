import {
  canvasGroupKey,
  canvasTopicItemKey,
  normalizeCanvasTopic,
  type CanvasItemContainer,
  type CanvasTopicItem,
} from '@drone/hub-model';
import { createCanvasChatNodeId, createCanvasDroneNodeId, parseCanvasChatNodeId, parseCanvasDroneNodeId } from '../app/app-config';
import type { DroneSummary } from '../types';
import { changeCanvasTopics, createCanvasTopicId, useCanvasTopicsStore } from './canvas-topics-store';
import { useDroneCanvasStore } from './use-drone-canvas-store';
import { goToCanvasPlace } from './canvas-history';

/**
 * Cards for topic items. Drones and chats keep the ids every board uses; the other kinds get their own prefix. Each
 * part is URI-encoded, so `::` never appears inside one.
 */
const NODE_PREFIX = {
  'drone-group': 'dgroup:',
  'chat-group': 'cgroup:',
  workspace: 'ws:',
  file: 'file:',
  worktree: 'wt:',
  'change-request': 'cr:',
} as const;

const enc = encodeURIComponent;
const SEP = '::';

function decodeParts(body: string, count: number): string[] | null {
  const parts = body.split(SEP);
  if (parts.length !== count) return null;
  try {
    return parts.map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
}

/**
 * What the canvas can be inside of: a drone group, a chat group, or a folder of a workspace (a workspace's card, or a
 * folder's, enters it).
 */
export type CanvasGroupRef =
  | Extract<CanvasTopicItem, { kind: 'drone-group' | 'chat-group' }>
  | { kind: 'folder'; browseId: string; path: string; name: string };

/** The key a group's own items and inside layout are kept under: the same group from any topic. */
export function groupKeyOf(group: CanvasGroupRef): string {
  return group.kind === 'folder' ? `folder\0${group.browseId}\0${group.path}` : canvasGroupKey(group);
}

/** The group a key names. */
export function parseGroupKey(key: string): CanvasGroupRef | null {
  const [kind, a, b] = String(key ?? '').split('\0');
  if (kind === 'drone-group' && a !== undefined && b !== undefined) {
    return { kind, repoPath: a, path: b, label: b.split('/').pop() || a.split(/[\\/]/).pop() || a };
  }
  if (kind === 'chat-group' && a && b) return { kind, droneId: a, path: b };
  if (kind === 'folder' && a && b) return { kind, browseId: a, path: b, name: b.split('/').filter(Boolean).pop() || b };
  return null;
}

/** The chat's name now: an item keeps its chat's ID, so a rename made anywhere is followed. */
export function currentChatName(item: Extract<CanvasTopicItem, { kind: 'chat' }>, drone: Pick<DroneSummary, 'chatIds'> | null | undefined): string {
  if (item.chatId && drone?.chatIds) {
    for (const [name, id] of Object.entries(drone.chatIds)) if (id === item.chatId) return name;
  }
  return item.chatName;
}

export function topicItemNodeId(item: CanvasTopicItem, droneById?: Record<string, Pick<DroneSummary, 'chatIds'> | undefined>): string {
  switch (item.kind) {
    case 'drone':
      return createCanvasDroneNodeId(item.droneId);
    case 'chat':
      return createCanvasChatNodeId(item.droneId, currentChatName(item, droneById?.[item.droneId]));
    case 'drone-group':
      return `${NODE_PREFIX['drone-group']}${enc(item.repoPath)}${SEP}${enc(item.path)}`;
    case 'chat-group':
      return `${NODE_PREFIX['chat-group']}${enc(item.droneId)}${SEP}${enc(item.path)}`;
    case 'workspace':
      return `${NODE_PREFIX.workspace}${enc(item.browseId)}`;
    case 'file':
      return `${NODE_PREFIX.file}${enc(item.browseId)}${SEP}${enc(item.path)}`;
    case 'worktree':
      return `${NODE_PREFIX.worktree}${enc(item.droneId)}${SEP}${enc(item.path)}`;
    case 'change-request':
      return `${NODE_PREFIX['change-request']}${enc(item.requestId)}`;
  }
}

/**
 * The item a card stands for, as far as its id says: a chat's ID, a group's label, a workspace's name and a worktree's
 * branch are not in it. Null for drafts and anything else.
 */
export function parseTopicItemNodeId(nodeIdRaw: string): CanvasTopicItem | null {
  const nodeId = String(nodeIdRaw ?? '').trim();
  const droneId = parseCanvasDroneNodeId(nodeId);
  if (droneId) return { kind: 'drone', droneId, withChats: true };
  const chat = parseCanvasChatNodeId(nodeId);
  if (chat) return { kind: 'chat', droneId: chat.droneId, chatName: chat.chatName, chatId: null };
  for (const [kind, prefix] of Object.entries(NODE_PREFIX) as Array<[keyof typeof NODE_PREFIX, string]>) {
    if (!nodeId.startsWith(prefix)) continue;
    const body = nodeId.slice(prefix.length);
    if (kind === 'workspace' || kind === 'change-request') {
      let id: string;
      try {
        id = decodeURIComponent(body);
      } catch {
        return null;
      }
      if (!id) return null;
      return kind === 'workspace'
        ? { kind, browseId: id, name: id }
        : { kind, requestId: id, droneId: '', number: null, title: '' };
    }
    const parts = decodeParts(body, 2);
    if (!parts) return null;
    const [a, b] = parts;
    if (kind === 'drone-group') return { kind, repoPath: a, path: b, label: b.split('/').pop() || a };
    if (kind === 'chat-group') return a && b ? { kind, droneId: a, path: b } : null;
    if (kind === 'file') return a && b ? { kind, browseId: a, path: b, directory: false } : null;
    return a && b ? { kind, droneId: a, path: b, branch: null } : null;
  }
  return null;
}

/** A change request's name on a card: its number and title. */
export function changeRequestItemLabel(item: Extract<CanvasTopicItem, { kind: 'change-request' }>): string {
  const number = item.number ? `#${item.number}` : 'Change request';
  return item.title ? `${number} ${item.title}` : number;
}

export { canvasGroupKey, canvasTopicItemKey };

/** Makes a topic, opens it and returns its id. */
export function createTopic(input?: { name?: string; repoPath?: string; items?: CanvasTopicItem[] }): string {
  const id = createCanvasTopicId();
  void changeCanvasTopics([{
    type: 'create',
    id,
    name: input?.name,
    repoPath: input?.repoPath,
    items: input?.items ?? [],
    createdAt: new Date().toISOString(),
  }]);
  goToCanvasPlace({ scope: 'topic', topicId: id, groupKeys: [] });
  return id;
}

export function renameTopic(topicId: string, name: string): void {
  if (!String(name ?? '').trim()) return;
  void changeCanvasTopics([{ type: 'rename', topicId, name }]);
}

/** Forgets the topic and its layout; its drones and chats are untouched. */
export function deleteTopic(topicId: string): void {
  void changeCanvasTopics([{ type: 'delete', topicId }]);
  useDroneCanvasStore.getState().forgetTopic(topicId);
}

export function setTopicRepoPath(topicId: string, repoPath: string): void {
  void changeCanvasTopics([{ type: 'set-repo', topicId, repoPath }]);
}

/** Sends the topic's new chats to `droneId`, or ('') to new drones again. */
export function setTopicChatDrone(topicId: string, droneId: string): void {
  void changeCanvasTopics([{ type: 'set-chat-drone', topicId, droneId }]);
}

export function addItems(container: CanvasItemContainer, items: CanvasTopicItem[]): Promise<boolean> {
  return changeCanvasTopics([{ type: 'add-items', container, items }]);
}

export function removeItems(container: CanvasItemContainer, items: CanvasTopicItem[]): Promise<boolean> {
  return changeCanvasTopics([{ type: 'remove-items', container, keys: items.map(canvasTopicItemKey) }]);
}

/** Drones or chats deleted from the Hub: no topic or group refers to them any more. */
export function forgetInTopics(input: { droneIds?: string[]; chats?: Array<{ droneId: string; chatName: string; chatId?: string | null }> }): void {
  const { topics, groupItems } = useCanvasTopicsStore.getState();
  const refers = [...topics.flatMap((topic) => topic.items), ...Object.values(groupItems).flat()].some((item) =>
    'droneId' in item && ((input.droneIds ?? []).includes(item.droneId) ||
      (item.kind === 'chat' && (input.chats ?? []).some((chat) => chat.droneId === item.droneId))));
  if (refers) void changeCanvasTopics([{ type: 'forget', droneIds: input.droneIds, chats: input.chats }]);
}

/**
 * Sends the topics this device kept before topics moved to the Hub, once the Hub's have loaded. One already on the
 * Hub (sent from here before) is left as it is; the layouts stay, kept under the same ids.
 */
export async function migrateLegacyTopics(): Promise<void> {
  const canvas = useDroneCanvasStore.getState();
  const hub = useCanvasTopicsStore.getState();
  if (!hub.loaded || canvas.legacyTopics.length === 0) return;
  const missing = canvas.legacyTopics.flatMap((raw) => {
    const topic = normalizeCanvasTopic(raw);
    return topic && !hub.topics.some((existing) => existing.id === topic.id) ? [topic] : [];
  });
  const ok = await changeCanvasTopics(missing.map((topic) => ({
    type: 'create' as const,
    id: topic.id,
    name: topic.name,
    repoPath: topic.repoPath,
    items: topic.items,
    createdAt: topic.createdAt || new Date().toISOString(),
  })));
  if (ok) useDroneCanvasStore.getState().clearLegacyTopics();
}

/** The open topic is gone from the Hub (deleted elsewhere): leave it. */
export function leaveMissingTopic(): void {
  const canvas = useDroneCanvasStore.getState();
  const hub = useCanvasTopicsStore.getState();
  if (!hub.loaded || !canvas.activeTopicId) return;
  if (hub.topics.some((topic) => topic.id === canvas.activeTopicId)) return;
  // Not yet sent from this device: it is still on its way to the Hub.
  if (canvas.legacyTopics.some((raw) => normalizeCanvasTopic(raw)?.id === canvas.activeTopicId)) return;
  canvas.forgetTopic(canvas.activeTopicId);
}

/** Drops this device's layouts of topics the Hub no longer has (deleted on another device). */
export function pruneMissingTopicBoards(): void {
  const hub = useCanvasTopicsStore.getState();
  const canvas = useDroneCanvasStore.getState();
  if (!hub.loaded) return;
  const legacyIds = canvas.legacyTopics.flatMap((raw) => normalizeCanvasTopic(raw)?.id ?? []);
  canvas.pruneTopicBoards([...hub.topics.map((topic) => topic.id), ...legacyIds]);
}
