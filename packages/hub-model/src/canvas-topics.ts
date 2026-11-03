/**
 * Canvas topics, kept on the Hub so every window, device and agent sees the same ones. A topic is a list of
 * references to things that live elsewhere: drones, chats, sidebar groups, workspaces, files and worktrees. References
 * are live: a drone added with its chats shows chats made later, and a group shows whatever the sidebar group holds.
 *
 * Groups hold items too: what is added while inside a group belongs to the group, so it shows inside that group from
 * every topic. Those are kept by the group's key (`canvasGroupKey`).
 */

export type CanvasTopicItem = (
  /** `withChats`: every chat of the drone shows as a card, now and later. Otherwise they are squares on its card. */
  | { kind: 'drone'; droneId: string; withChats: boolean }
  /** Known by name on the canvas; the ID follows the chat through renames made anywhere. */
  | { kind: 'chat'; droneId: string; chatName: string; chatId: string | null }
  /**
   * A sidebar drone group. `repoPath` scopes it to one repository's drones ('' for none); `path` '' is the whole
   * repository. `groupId`, when the sidebar gave one, follows the group through renames.
   */
  | { kind: 'drone-group'; repoPath: string; path: string; label: string; groupId?: string }
  /** A drone's sidebar chat group. */
  | { kind: 'chat-group'; droneId: string; path: string }
  /** A workspace the explorer can browse, by its browse id. */
  | { kind: 'workspace'; browseId: string; name: string }
  /** A file or folder in a workspace, by the workspace's browse id and its absolute path there. */
  | { kind: 'file'; browseId: string; path: string; directory: boolean }
  /** A worktree of a drone's repository. */
  | { kind: 'worktree'; droneId: string; path: string; branch: string | null }
  /**
   * A change request, by its id, with the drone it was opened from (where it opens); `number` and `title` are as they
   * were when it was added, for showing it.
   */
  | { kind: 'change-request'; requestId: string; droneId: string; number: number | null; title: string })
  & {
    /** Who added it: 'user', or the id of the agent chat that did. Unset on items added before Topics. */
    addedBy?: string;
  };

export type CanvasTopicItemKind = CanvasTopicItem['kind'];

export type CanvasTopic = {
  id: string;
  name: string;
  /** Where new drones made on the topic start. */
  repoPath: string;
  /** The drone new chats made on the topic go to, when they go to one rather than to a new drone in `repoPath`. */
  chatDroneId?: string;
  items: CanvasTopicItem[];
  createdAt: string;
  /** A full Topic's default channel: every member is in it. A Topic owning no channel or workspace is plain. */
  defaultChannelId?: string;
  /** A full Topic's default workspace (a user workspace id). */
  defaultWorkspaceId?: string;
  /** A markdown file shown on the Topic page: a workspace link (workspace://…). */
  statusDocLink?: string;
  /** Set while the Topic is in trash. */
  trashedAt?: string;
};

/** Things a Topic owns, by their id: each has at most one owner. Owned things go to trash with their Topic. */
export type TopicOwners = {
  /** Agent chats by chat id. */
  chats: Record<string, string>;
  /** Channels by channel id. */
  channels: Record<string, string>;
  /** User workspaces by workspace id. */
  workspaces: Record<string, string>;
};

export type TopicOwnedKind = keyof TopicOwners;

export type CanvasTopicsState = {
  topics: CanvasTopic[];
  /** Items added inside a group, by the group's key. */
  groupItems: Record<string, CanvasTopicItem[]>;
  /** What each Topic owns. */
  owners: TopicOwners;
  /** Each chat's home Topic, for chats no Topic owns (an owned chat's home is its owner). */
  homes: Record<string, string>;
};

export function emptyTopicOwners(): TopicOwners {
  return { chats: {}, channels: {}, workspaces: {} };
}

/** Where items are added: a topic, or a group entered from one. */
export type CanvasItemContainer = { topicId: string } | { groupKey: string };

const ITEM_KINDS: readonly CanvasTopicItemKind[] = ['drone', 'chat', 'drone-group', 'chat-group', 'workspace', 'file', 'worktree', 'change-request'];
const MAX_NAME_LENGTH = 120;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function cleanPath(value: unknown): string {
  return text(value).replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
}

export function isCanvasTopicItemKind(value: unknown): value is CanvasTopicItemKind {
  return (ITEM_KINDS as readonly unknown[]).includes(value);
}

/** The item in its canonical shape, or null when it does not name anything. */
export function normalizeCanvasTopicItem(value: unknown): CanvasTopicItem | null {
  const item = normalizeItemShape(value);
  if (!item) return null;
  const addedBy = text((value as Record<string, unknown>).addedBy);
  return addedBy ? { ...item, addedBy } : item;
}

function normalizeItemShape(value: unknown): CanvasTopicItem | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  switch (raw.kind) {
    case 'drone': {
      const droneId = text(raw.droneId);
      return droneId ? { kind: 'drone', droneId, withChats: raw.withChats !== false } : null;
    }
    case 'chat': {
      const droneId = text(raw.droneId);
      const chatName = text(raw.chatName);
      return droneId && chatName ? { kind: 'chat', droneId, chatName, chatId: text(raw.chatId) || null } : null;
    }
    case 'drone-group': {
      const repoPath = text(raw.repoPath);
      const path = cleanPath(raw.path);
      if (!repoPath && !path) return null;
      const groupId = text(raw.groupId);
      return {
        kind: 'drone-group', repoPath, path,
        label: text(raw.label) || path.split('/').pop() || repoPath.split(/[\\/]/).pop() || repoPath,
        ...(groupId ? { groupId } : {}),
      };
    }
    case 'chat-group': {
      const droneId = text(raw.droneId);
      const path = cleanPath(raw.path);
      return droneId && path ? { kind: 'chat-group', droneId, path } : null;
    }
    case 'workspace': {
      const browseId = text(raw.browseId);
      return browseId ? { kind: 'workspace', browseId, name: text(raw.name) || browseId } : null;
    }
    case 'file': {
      const browseId = text(raw.browseId);
      const path = text(raw.path);
      return browseId && path ? { kind: 'file', browseId, path, directory: raw.directory === true } : null;
    }
    case 'worktree': {
      const droneId = text(raw.droneId);
      const path = text(raw.path);
      return droneId && path ? { kind: 'worktree', droneId, path, branch: text(raw.branch) || null } : null;
    }
    case 'change-request': {
      const requestId = text(raw.requestId);
      const number = typeof raw.number === 'number' && Number.isInteger(raw.number) && raw.number > 0 ? raw.number : null;
      return requestId ? { kind: 'change-request', requestId, droneId: text(raw.droneId), number, title: text(raw.title) } : null;
    }
    default:
      return null;
  }
}

/**
 * What makes two items the same thing: a drone is one item whether or not its chats come with it, a chat one item
 * under any name. Adding an item that is already there updates it instead.
 */
export function canvasTopicItemKey(item: CanvasTopicItem): string {
  switch (item.kind) {
    case 'drone':
      return `drone\0${item.droneId}`;
    case 'chat':
      return `chat\0${item.droneId}\0${item.chatId ?? `name:${item.chatName}`}`;
    case 'drone-group':
      return canvasGroupKey(item);
    case 'chat-group':
      return canvasGroupKey(item);
    case 'workspace':
      return `workspace\0${item.browseId}`;
    case 'file':
      return `file\0${item.browseId}\0${item.path}`;
    case 'worktree':
      return `worktree\0${item.droneId}\0${item.path}`;
    case 'change-request':
      return `change-request\0${item.requestId}`;
  }
}

/** The key a group's own items are kept under: the same group from any topic. */
export function canvasGroupKey(group: Pick<Extract<CanvasTopicItem, { kind: 'drone-group' }>, 'kind' | 'repoPath' | 'path'> | Pick<Extract<CanvasTopicItem, { kind: 'chat-group' }>, 'kind' | 'droneId' | 'path'>): string {
  return group.kind === 'drone-group'
    ? `drone-group\0${group.repoPath}\0${group.path}`
    : `chat-group\0${group.droneId}\0${group.path}`;
}

/** Items in their canonical shape, the later of two same items winning in the earlier one's place. */
export function normalizeCanvasTopicItems(value: unknown): CanvasTopicItem[] {
  const out: CanvasTopicItem[] = [];
  const indexByKey = new Map<string, number>();
  for (const candidate of Array.isArray(value) ? value : []) {
    const item = normalizeCanvasTopicItem(candidate);
    if (!item) continue;
    const key = canvasTopicItemKey(item);
    const index = indexByKey.get(key);
    if (index === undefined) {
      indexByKey.set(key, out.length);
      out.push(item);
    } else {
      // Added again: updated in place, still credited to whoever added it first.
      const addedBy = out[index]!.addedBy;
      out[index] = addedBy ? { ...item, addedBy } : item;
    }
  }
  // A chat kept by name (added before its ID was known) and the same chat by ID are one chat: the ID wins.
  const named = new Set(out.flatMap((item) => (item.kind === 'chat' && item.chatId ? [`${item.droneId}\0${item.chatName}`] : [])));
  return named.size === 0
    ? out
    : out.filter((item) => item.kind !== 'chat' || item.chatId || !named.has(`${item.droneId}\0${item.chatName}`));
}

export function cleanCanvasTopicName(value: unknown): string {
  return text(value).replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);
}

export function normalizeCanvasTopic(value: unknown): CanvasTopic | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id);
  if (!id) return null;
  // Topics saved before items existed listed their drones, each with all its chats.
  const legacyDrones = Array.isArray(raw.droneIds)
    ? raw.droneIds.map((droneId) => ({ kind: 'drone', droneId, withChats: true }))
    : [];
  return {
    id,
    name: cleanCanvasTopicName(raw.name) || 'Untitled topic',
    repoPath: text(raw.repoPath),
    ...(text(raw.chatDroneId) ? { chatDroneId: text(raw.chatDroneId) } : {}),
    items: normalizeCanvasTopicItems([...legacyDrones, ...(Array.isArray(raw.items) ? raw.items : [])]),
    createdAt: text(raw.createdAt),
    ...(text(raw.defaultChannelId) ? { defaultChannelId: text(raw.defaultChannelId) } : {}),
    ...(text(raw.defaultWorkspaceId) ? { defaultWorkspaceId: text(raw.defaultWorkspaceId) } : {}),
    ...(text(raw.statusDocLink) ? { statusDocLink: text(raw.statusDocLink) } : {}),
    ...(text(raw.trashedAt) ? { trashedAt: text(raw.trashedAt) } : {}),
  };
}

function normalizeIdMap(value: unknown, topicIds: ReadonlySet<string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, topicId] of Object.entries(value as Record<string, unknown>)) {
    const id = text(topicId);
    if (key && id && topicIds.has(id)) out[key] = id;
  }
  return out;
}

/** True when the Topic owns a channel or workspace: its members get the Topic's channels and workspace access. */
export function isFullTopic(topic: Pick<CanvasTopic, 'defaultChannelId' | 'defaultWorkspaceId'>): boolean {
  return Boolean(topic.defaultChannelId || topic.defaultWorkspaceId);
}

/** The ids of what a Topic owns, of one kind, in no particular order. */
export function ownedBy(owners: TopicOwners, kind: TopicOwnedKind, topicId: string): string[] {
  return Object.entries(owners[kind]).flatMap(([id, owner]) => (owner === topicId ? [id] : []));
}

/** A chat's home Topic: the Topic owning it, else the one it chose. */
export function homeTopicId(state: Pick<CanvasTopicsState, 'owners' | 'homes'>, chatId: string): string | null {
  return state.owners.chats[chatId] ?? state.homes[chatId] ?? null;
}

/** A Topic's members: its chat items that have a chat id. */
export function topicMemberChatIds(topic: Pick<CanvasTopic, 'items'>): string[] {
  return topic.items.flatMap((item) => (item.kind === 'chat' && item.chatId ? [item.chatId] : []));
}

export function normalizeCanvasTopicsState(value: unknown): CanvasTopicsState {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const topics: CanvasTopic[] = [];
  for (const candidate of Array.isArray(raw.topics) ? raw.topics : []) {
    const topic = normalizeCanvasTopic(candidate);
    if (topic && !topics.some((existing) => existing.id === topic.id)) topics.push(topic);
  }
  const groupItems: Record<string, CanvasTopicItem[]> = {};
  if (raw.groupItems && typeof raw.groupItems === 'object' && !Array.isArray(raw.groupItems)) {
    for (const [key, items] of Object.entries(raw.groupItems as Record<string, unknown>)) {
      const normalized = normalizeCanvasTopicItems(items);
      if (key && normalized.length > 0) groupItems[key] = normalized;
    }
  }
  const topicIds = new Set(topics.map((topic) => topic.id));
  const rawOwners = raw.owners && typeof raw.owners === 'object' ? (raw.owners as Record<string, unknown>) : {};
  const owners: TopicOwners = {
    chats: normalizeIdMap(rawOwners.chats, topicIds),
    channels: normalizeIdMap(rawOwners.channels, topicIds),
    workspaces: normalizeIdMap(rawOwners.workspaces, topicIds),
  };
  return { topics, groupItems, owners, homes: normalizeIdMap(raw.homes, topicIds) };
}

/** "Topic 3" for the third, skipping names already taken. */
export function nextCanvasTopicName(topics: readonly Pick<CanvasTopic, 'name'>[]): string {
  const taken = new Set(topics.map((topic) => topic.name));
  for (let n = topics.length + 1; ; n += 1) {
    if (!taken.has(`Topic ${n}`)) return `Topic ${n}`;
  }
}

/** The items with `added` merged in: new ones at the end, ones already there updated where they are. */
export function addCanvasTopicItems(items: readonly CanvasTopicItem[], added: readonly CanvasTopicItem[]): CanvasTopicItem[] {
  return normalizeCanvasTopicItems([...items, ...added]);
}

/** The items without the ones whose keys are given. */
export function removeCanvasTopicItems(items: readonly CanvasTopicItem[], keys: readonly string[]): CanvasTopicItem[] {
  const removed = new Set(keys);
  return items.filter((item) => !removed.has(canvasTopicItemKey(item)));
}

/** Changes to topics, applied the same way by the Hub and, optimistically, by the app. */
export type CanvasTopicsChange =
  | { type: 'create'; id: string; name?: string; repoPath?: string; items?: CanvasTopicItem[]; createdAt: string }
  | { type: 'rename'; topicId: string; name: string }
  | { type: 'delete'; topicId: string }
  | { type: 'set-repo'; topicId: string; repoPath: string }
  /** `droneId` '' sends the topic's new chats to new drones again. */
  | { type: 'set-chat-drone'; topicId: string; droneId: string }
  | { type: 'add-items'; container: CanvasItemContainer; items: CanvasTopicItem[] }
  | { type: 'remove-items'; container: CanvasItemContainer; keys: string[] }
  /** A drone or chat deleted from the Hub: no topic or group refers to it any more. */
  | { type: 'forget'; droneIds?: string[]; chats?: Array<{ droneId: string; chatName: string; chatId?: string | null }> }
  /**
   * The Hub's own changes, made by its Topic service and never accepted from a client as they are: a Topic's default
   * channel and workspace ('' clears one), what it owns, chats' home Topics, the status document, trash.
   */
  | { type: 'set-defaults'; topicId: string; defaultChannelId?: string; defaultWorkspaceId?: string }
  | { type: 'set-owner'; kind: TopicOwnedKind; id: string; topicId: string | null }
  | { type: 'set-home'; chatId: string; topicId: string | null }
  | { type: 'set-status-doc'; topicId: string; link: string }
  | { type: 'trash'; topicId: string; at: string }
  | { type: 'restore'; topicId: string };

/** Change types a client may send to the Hub as they are; the others come from the Hub's Topic service. */
export const CLIENT_CANVAS_TOPICS_CHANGE_TYPES = ['create', 'rename', 'delete', 'set-repo', 'set-chat-drone', 'add-items', 'remove-items', 'forget'] as const;

function updateContainer(
  state: CanvasTopicsState,
  container: CanvasItemContainer,
  update: (items: CanvasTopicItem[]) => CanvasTopicItem[],
): CanvasTopicsState {
  if ('topicId' in container) {
    let changed = false;
    const topics = state.topics.map((topic) => {
      if (topic.id !== container.topicId) return topic;
      const items = update(topic.items);
      if (items === topic.items) return topic;
      changed = true;
      return { ...topic, items };
    });
    return changed ? { ...state, topics } : state;
  }
  const current = state.groupItems[container.groupKey] ?? [];
  const items = update(current);
  if (items === current) return state;
  const groupItems = { ...state.groupItems };
  if (items.length > 0) groupItems[container.groupKey] = items;
  else delete groupItems[container.groupKey];
  return { ...state, groupItems };
}

function withChatDrone(topic: CanvasTopic, droneId: string): CanvasTopic {
  const { chatDroneId: _previous, ...rest } = topic;
  return droneId ? { ...rest, chatDroneId: droneId } : rest;
}

function sameItems(a: readonly CanvasTopicItem[], b: readonly CanvasTopicItem[]): boolean {
  return a.length === b.length && a.every((item, index) => JSON.stringify(item) === JSON.stringify(b[index]));
}

/** The state after a change; the same object when nothing changed. Throws on a change that names no topic. */
export function applyCanvasTopicsChange(state: CanvasTopicsState, change: CanvasTopicsChange): CanvasTopicsState {
  const requireTopic = (topicId: string) => {
    if (!state.topics.some((topic) => topic.id === topicId)) throw Object.assign(new Error('That topic no longer exists.'), { status: 404 });
  };
  switch (change.type) {
    case 'create': {
      const id = text(change.id);
      if (!id) throw Object.assign(new Error('A topic needs an id.'), { status: 400 });
      if (state.topics.some((topic) => topic.id === id)) return state;
      return {
        ...state,
        topics: [...state.topics, {
          id,
          name: cleanCanvasTopicName(change.name) || nextCanvasTopicName(state.topics),
          repoPath: text(change.repoPath),
          items: normalizeCanvasTopicItems(change.items ?? []),
          createdAt: change.createdAt,
        }],
      };
    }
    case 'rename': {
      requireTopic(change.topicId);
      const name = cleanCanvasTopicName(change.name);
      if (!name) return state;
      return { ...state, topics: state.topics.map((topic) => (topic.id === change.topicId && topic.name !== name ? { ...topic, name } : topic)) };
    }
    case 'delete': {
      if (!state.topics.some((topic) => topic.id === change.topicId)) return state;
      const keep = (map: Record<string, string>) =>
        Object.fromEntries(Object.entries(map).filter(([, topicId]) => topicId !== change.topicId));
      return {
        ...state,
        topics: state.topics.filter((topic) => topic.id !== change.topicId),
        owners: { chats: keep(state.owners.chats), channels: keep(state.owners.channels), workspaces: keep(state.owners.workspaces) },
        homes: keep(state.homes),
      };
    }
    case 'set-defaults': {
      requireTopic(change.topicId);
      return {
        ...state,
        topics: state.topics.map((topic) => {
          if (topic.id !== change.topicId) return topic;
          let next: CanvasTopic = topic;
          for (const field of ['defaultChannelId', 'defaultWorkspaceId'] as const) {
            if (change[field] === undefined) continue;
            const value = text(change[field]);
            const { [field]: _previous, ...rest } = next;
            next = value ? { ...rest, [field]: value } : rest;
          }
          return next;
        }),
      };
    }
    case 'set-owner': {
      const id = text(change.id);
      if (!id) return state;
      if (change.topicId) requireTopic(change.topicId);
      const current = state.owners[change.kind][id] ?? null;
      if (current === (change.topicId || null)) return state;
      const map = { ...state.owners[change.kind] };
      if (change.topicId) map[id] = change.topicId;
      else delete map[id];
      return { ...state, owners: { ...state.owners, [change.kind]: map } };
    }
    case 'set-home': {
      const chatId = text(change.chatId);
      if (!chatId) return state;
      if (change.topicId) requireTopic(change.topicId);
      if ((state.homes[chatId] ?? null) === (change.topicId || null)) return state;
      const homes = { ...state.homes };
      if (change.topicId) homes[chatId] = change.topicId;
      else delete homes[chatId];
      return { ...state, homes };
    }
    case 'set-status-doc': {
      requireTopic(change.topicId);
      const link = text(change.link);
      return {
        ...state,
        topics: state.topics.map((topic) => {
          if (topic.id !== change.topicId) return topic;
          const { statusDocLink: _previous, ...rest } = topic;
          return link ? { ...rest, statusDocLink: link } : rest;
        }),
      };
    }
    case 'trash': {
      requireTopic(change.topicId);
      return { ...state, topics: state.topics.map((topic) => (topic.id === change.topicId ? { ...topic, trashedAt: change.at } : topic)) };
    }
    case 'restore': {
      requireTopic(change.topicId);
      return {
        ...state,
        topics: state.topics.map((topic) => {
          if (topic.id !== change.topicId) return topic;
          const { trashedAt: _trashed, ...rest } = topic;
          return rest;
        }),
      };
    }
    case 'set-repo': {
      requireTopic(change.topicId);
      const repoPath = text(change.repoPath);
      return { ...state, topics: state.topics.map((topic) => (topic.id === change.topicId && topic.repoPath !== repoPath ? { ...topic, repoPath } : topic)) };
    }
    case 'set-chat-drone': {
      requireTopic(change.topicId);
      const droneId = text(change.droneId);
      if (state.topics.every((topic) => topic.id !== change.topicId || (topic.chatDroneId ?? '') === droneId)) return state;
      return { ...state, topics: state.topics.map((topic) => (topic.id === change.topicId ? withChatDrone(topic, droneId) : topic)) };
    }
    case 'add-items': {
      if ('topicId' in change.container) requireTopic(change.container.topicId);
      const added = normalizeCanvasTopicItems(change.items);
      if (added.length === 0) return state;
      return updateContainer(state, change.container, (items) => {
        const next = addCanvasTopicItems(items, added);
        return sameItems(items, next) ? items : next;
      });
    }
    case 'remove-items': {
      return updateContainer(state, change.container, (items) => {
        const next = removeCanvasTopicItems(items, change.keys);
        return next.length === items.length ? items : next;
      });
    }
    case 'forget': {
      const droneIds = new Set(change.droneIds ?? []);
      const chats = change.chats ?? [];
      const forgotten = (item: CanvasTopicItem) => {
        if ('droneId' in item && droneIds.has(item.droneId)) return true;
        if (item.kind !== 'chat') return false;
        return chats.some((chat) => chat.droneId === item.droneId &&
          (item.chatId && chat.chatId ? item.chatId === chat.chatId : item.chatName === chat.chatName));
      };
      const prune = (items: CanvasTopicItem[]) => (items.some(forgotten) ? items.filter((item) => !forgotten(item)) : items);
      let changed = false;
      const topics = state.topics.map((topic) => {
        const items = prune(topic.items);
        const chatDroneGone = Boolean(topic.chatDroneId && droneIds.has(topic.chatDroneId));
        if (items === topic.items && !chatDroneGone) return topic;
        changed = true;
        return chatDroneGone ? withChatDrone({ ...topic, items }, '') : { ...topic, items };
      });
      const groupItems: Record<string, CanvasTopicItem[]> = {};
      for (const [key, items] of Object.entries(state.groupItems)) {
        // A deleted drone's chat groups go with it.
        if (key.startsWith('chat-group\0') && droneIds.has(key.split('\0')[1] ?? '')) {
          changed = true;
          continue;
        }
        const pruned = prune(items);
        if (pruned !== items) changed = true;
        if (pruned.length > 0) groupItems[key] = pruned;
      }
      // A deleted chat is owned by no Topic and has no home: named, or on a deleted drone.
      const chatIds = new Set(chats.flatMap((chat) => (chat.chatId ? [chat.chatId] : [])));
      for (const topic of state.topics) {
        for (const item of topic.items) if (item.kind === 'chat' && item.chatId && forgotten(item)) chatIds.add(item.chatId);
      }
      const without = (map: Record<string, string>) => {
        if (!Object.keys(map).some((id) => chatIds.has(id))) return map;
        changed = true;
        return Object.fromEntries(Object.entries(map).filter(([id]) => !chatIds.has(id)));
      };
      const owners = { ...state.owners, chats: without(state.owners.chats) };
      const homes = without(state.homes);
      return changed ? { topics, groupItems, owners, homes } : state;
    }
  }
}
