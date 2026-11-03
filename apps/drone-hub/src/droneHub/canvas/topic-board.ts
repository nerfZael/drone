import {
  buildSidebarChatTree,
  normalizeSidebarChatGroupPath,
  normalizeSidebarGroupPath,
  sidebarChatGroupNodeId,
  type SidebarChatGroupLayout,
} from '@drone/hub-model/sidebar';
import type { CanvasTopicItem } from '@drone/hub-model';
import { createCanvasChatNodeId, createCanvasDroneNodeId } from '../app/app-config';
import type { DroneSummary } from '../types';
import { buildDroneBoardMembers, type DroneBoardMember } from './drone-board';
import type { OptimisticBoardMember } from './use-drone-canvas-store';
import type { DroneHubDragData } from '../app/drone-hub-dnd';
import { changeRequestItemLabel, currentChatName, topicItemNodeId, type CanvasGroupRef } from './topic-items';
import { withoutComposerSideChats } from '../app/composer-side-chats';

/**
 * What a topic board shows, worked out from the topic's items, or from what is inside the group entered from it.
 *
 * - A drone added with its chats shows a card for each of them, now and later. Added alone, its chats are squares on
 *   its card, except chats on the board as cards of their own.
 * - A chat added alone is a card; its drone shows only if it was added too.
 * - Inside a drone group: its drones (chats as squares) and its subgroups. Inside a chat group: its chats and its
 *   subgroups. These are the group's own members, which Delete moves out of the group. What was added inside the group
 *   shows beside them.
 */
export type TopicBoardCard = {
  nodeId: string;
  /** The item the card stands for. A chat that came with its drone stands for a chat item it would become. */
  item: CanvasTopicItem;
  /**
   * How the card is on the board: an item of the topic or group (`item`), a chat that came with its drone
   * (`with-drone`), or one of the entered group's own members (`member`).
   */
  via: 'item' | 'with-drone' | 'member';
  label: string;
  /** The item as the topic keeps it, when the card shows it changed (a group renamed since): what Delete takes off. */
  stored?: CanvasTopicItem;
};

export type TopicBoard = {
  cards: TopicBoardCard[];
  cardByNodeId: Record<string, TopicBoardCard>;
  /** Chat cards, for placement and their copy lines. */
  chatMembers: DroneBoardMember[];
  /** Chat names shown as squares on each drone card, by the drone card's node id. */
  squaresByDroneNodeId: Record<string, string[]>;
};

export type TopicBoardInput = {
  /** The topic's items at its top level, or the items added inside the entered group. */
  items: readonly CanvasTopicItem[];
  /** The group entered from the topic, if any. */
  group: CanvasGroupRef | null;
  droneById: Record<string, DroneSummary>;
  optimisticMembersByDroneId?: Record<string, OptimisticBoardMember[]> | null;
  chatLayout?: SidebarChatGroupLayout;
  /** What is in the entered folder, once listed. */
  folderEntries?: ReadonlyArray<{ path: string; directory: boolean }> | null;
  now?: number;
};

function droneLabel(drone: DroneSummary | undefined, droneId: string): string {
  return String(drone?.name ?? '').trim() || droneId;
}

/** Drones in exactly this group, and the paths of the groups right below it. */
export function droneGroupContents(group: Extract<CanvasGroupRef, { kind: 'drone-group' }>, drones: readonly DroneSummary[]) {
  const path = normalizeSidebarGroupPath(group.path);
  const repoPath = String(group.repoPath ?? '').trim();
  const droneIds: string[] = [];
  const subgroups: string[] = [];
  for (const drone of drones) {
    if (repoPath && String(drone.repoPath ?? '').trim() !== repoPath) continue;
    const own = normalizeSidebarGroupPath(drone.group);
    const ungrouped = !own || own.toLowerCase() === 'ungrouped';
    if (path ? own === path : ungrouped) {
      droneIds.push(drone.id);
      continue;
    }
    if (ungrouped) continue;
    const below = path ? (own.startsWith(`${path}/`) ? own.slice(path.length + 1) : null) : own;
    if (below === null) continue;
    const child = path ? `${path}/${below.split('/')[0]}` : below.split('/')[0]!;
    if (!subgroups.includes(child)) subgroups.push(child);
  }
  return { droneIds, subgroups };
}

/** Chats directly in this chat group, and the paths of the chat groups right below it, in the sidebar's order. */
export function chatGroupContents(group: Extract<CanvasGroupRef, { kind: 'chat-group' }>, drone: DroneSummary | undefined, layout: SidebarChatGroupLayout | undefined) {
  if (!drone) return { chatNames: [] as string[], subgroups: [] as string[] };
  const tree = buildSidebarChatTree({
    droneId: drone.id,
    chatNames: drone.chats ?? [],
    groupPaths: layout?.sidebarChatGroupPathsByDrone[drone.id] ?? [],
    groupByChat: layout?.sidebarChatGroupByChat,
    nodeOrderByParent: layout?.sidebarChatNodeOrderByParent,
  });
  const chatNames: string[] = [];
  const subgroups: string[] = [];
  for (const childId of tree.childIdsByParent[sidebarChatGroupNodeId(drone.id, normalizeSidebarChatGroupPath(group.path))] ?? []) {
    const node = tree.nodesById[childId];
    if (node?.kind === 'chat') chatNames.push(node.chatName);
    else if (node?.kind === 'folder') subgroups.push(node.path);
  }
  return { chatNames, subgroups };
}

/** Chat names of a drone, main chats then floating side chats (composer side chats are chips, not chats here). */
function droneChats(drone: DroneSummary | undefined): string[] {
  return [...(drone?.chats ?? []), ...withoutComposerSideChats(drone?.sideChats).map((chat) => chat.name)];
}

export function buildTopicBoard(input: TopicBoardInput): TopicBoard {
  const { droneById } = input;
  const cards: TopicBoardCard[] = [];
  const cardByNodeId: Record<string, TopicBoardCard> = {};
  const chatMembers: DroneBoardMember[] = [];
  const add = (card: TopicBoardCard) => {
    if (!card.nodeId || cardByNodeId[card.nodeId]) return;
    cardByNodeId[card.nodeId] = card;
    cards.push(card);
  };
  const sourceNodeIdOf = (droneId: string, chatName: string) => {
    const drone = droneById[droneId];
    const source = drone?.chatCloneSources?.[chatName] ?? drone?.sideChats?.find((chat) => chat.name === chatName)?.sourceChatName;
    return source && source !== chatName ? createCanvasChatNodeId(droneId, source) : null;
  };
  const addChat = (droneId: string, chatName: string, via: TopicBoardCard['via'], sourceNodeId?: string | null) => {
    const nodeId = createCanvasChatNodeId(droneId, chatName);
    if (!nodeId || cardByNodeId[nodeId]) return;
    const chatId = droneById[droneId]?.chatIds?.[chatName] ?? null;
    add({ nodeId, item: { kind: 'chat', droneId, chatName, chatId }, via, label: chatName });
    chatMembers.push({ nodeId, chatName, sourceNodeId: sourceNodeId === undefined ? sourceNodeIdOf(droneId, chatName) : sourceNodeId });
  };
  const addDrone = (droneId: string, withChats: boolean, via: TopicBoardCard['via']) => {
    const drone = droneById[droneId];
    if (!drone) return;
    add({ nodeId: createCanvasDroneNodeId(droneId), item: { kind: 'drone', droneId, withChats }, via, label: droneLabel(drone, droneId) });
    if (!withChats) return;
    for (const member of buildDroneBoardMembers(drone, input.optimisticMembersByDroneId?.[droneId], input.now)) {
      addChat(droneId, member.chatName, via === 'item' ? 'with-drone' : via, member.sourceNodeId);
    }
  };

  // The entered group's own members come first, then what was added inside it.
  const group = input.group;
  if (group?.kind === 'drone-group') {
    const contents = droneGroupContents(group, Object.values(droneById));
    for (const droneId of contents.droneIds) addDrone(droneId, false, 'member');
    for (const path of contents.subgroups) {
      const item: CanvasTopicItem = { kind: 'drone-group', repoPath: group.repoPath, path, label: path.split('/').pop() || path };
      add({ nodeId: topicItemNodeId(item), item, via: 'member', label: item.label });
    }
  } else if (group?.kind === 'folder') {
    for (const entry of input.folderEntries ?? []) {
      const item: CanvasTopicItem = { kind: 'file', browseId: group.browseId, path: entry.path, directory: entry.directory };
      add({ nodeId: topicItemNodeId(item), item, via: 'member', label: entry.path.split('/').filter(Boolean).pop() || entry.path });
    }
  } else if (group?.kind === 'chat-group') {
    const contents = chatGroupContents(group, droneById[group.droneId], input.chatLayout);
    for (const chatName of contents.chatNames) addChat(group.droneId, chatName, 'member');
    for (const path of contents.subgroups) {
      const item: CanvasTopicItem = { kind: 'chat-group', droneId: group.droneId, path };
      add({ nodeId: topicItemNodeId(item), item, via: 'member', label: path.split('/').pop() || path });
    }
  }

  // Chats added on their own claim their cards before a drone that came with its chats does.
  for (const item of input.items) {
    if (item.kind !== 'chat' || !droneById[item.droneId]) continue;
    const chatName = currentChatName(item, droneById[item.droneId]);
    if (!droneChats(droneById[item.droneId]).includes(chatName)) continue;
    addChat(item.droneId, chatName, 'item');
    // The card stands for the item as stored, so Delete finds it.
    cardByNodeId[createCanvasChatNodeId(item.droneId, chatName)]!.item = item;
  }
  for (const item of input.items) {
    switch (item.kind) {
      case 'drone':
        addDrone(item.droneId, item.withChats, 'item');
        // As stored: a drone already shown as a group's member stays one.
        if (cardByNodeId[createCanvasDroneNodeId(item.droneId)]?.via === 'item') cardByNodeId[createCanvasDroneNodeId(item.droneId)]!.item = item;
        break;
      case 'chat':
        break;
      case 'drone-group': {
        // Renamed in the sidebar since: its drones say where it is now.
        const renamed = item.groupId ? Object.values(droneById).find((drone) => drone.groupId === item.groupId && drone.group) : undefined;
        const path = renamed ? normalizeSidebarGroupPath(renamed.group) : item.path;
        const current = path === item.path ? item : { ...item, path, label: path.split('/').pop() || path };
        add({ nodeId: topicItemNodeId(current), item: current, via: 'item', label: current.label, ...(current === item ? {} : { stored: item }) });
        break;
      }
      case 'chat-group': {
        if (!droneById[item.droneId]) break;
        add({ nodeId: topicItemNodeId(item), item, via: 'item', label: item.path.split('/').pop() || item.path });
        break;
      }
      case 'workspace':
        add({ nodeId: topicItemNodeId(item), item, via: 'item', label: item.name });
        break;
      case 'file':
        add({ nodeId: topicItemNodeId(item), item, via: 'item', label: item.path.split('/').filter(Boolean).pop() || item.path });
        break;
      case 'worktree':
        if (!droneById[item.droneId]) break;
        add({ nodeId: topicItemNodeId(item), item, via: 'item', label: item.branch || item.path.split('/').filter(Boolean).pop() || item.path });
        break;
      case 'change-request':
        add({ nodeId: topicItemNodeId(item), item, via: 'item', label: changeRequestItemLabel(item) });
        break;
    }
  }

  // A drone without its chats carries them as squares, except those on the board as cards.
  const squaresByDroneNodeId: Record<string, string[]> = {};
  for (const card of cards) {
    if (card.item.kind !== 'drone' || card.item.withChats) continue;
    const droneId = card.item.droneId;
    const squares = droneChats(droneById[droneId]).filter((chatName) => !cardByNodeId[createCanvasChatNodeId(droneId, chatName)]);
    if (squares.length > 0) squaresByDroneNodeId[card.nodeId] = squares;
  }
  return { cards, cardByNodeId, chatMembers, squaresByDroneNodeId };
}

/**
 * What Delete does to cards on a topic board, without deleting anything from the Hub:
 * - `remove`: items to take off the topic or group.
 * - `add`: items to add instead. A chat that came with its drone leaves by its drone no longer bringing its chats:
 *   the other chats stay as cards of their own, and it becomes a square on its drone.
 * - `moveOut`: the entered group's own members, which leave the group for the level above.
 */
export function planTopicBoardRemoval(board: TopicBoard, nodeIds: readonly string[]): {
  remove: CanvasTopicItem[];
  add: CanvasTopicItem[];
  moveOut: CanvasTopicItem[];
} {
  const remove: CanvasTopicItem[] = [];
  const add: CanvasTopicItem[] = [];
  const moveOut: CanvasTopicItem[] = [];
  const selected = new Set(nodeIds);
  const leavingChats = new Map<string, Set<string>>();
  for (const nodeId of nodeIds) {
    const card = board.cardByNodeId[nodeId];
    if (!card) continue;
    if (card.via === 'member') moveOut.push(card.item);
    else if (card.via === 'item') remove.push(card.stored ?? card.item);
    // A chat added on its own whose drone brings its chats anyway leaves the way those do.
    const broughtByDrone = card.item.kind === 'chat' && card.via === 'item' && (() => {
      const drone = board.cardByNodeId[createCanvasDroneNodeId((card.item as { droneId: string }).droneId)];
      return drone?.item.kind === 'drone' && drone.item.withChats;
    })();
    if (card.item.kind === 'chat' && (card.via === 'with-drone' || broughtByDrone)) {
      const names = leavingChats.get(card.item.droneId) ?? new Set<string>();
      names.add(card.item.chatName);
      leavingChats.set(card.item.droneId, names);
    }
  }
  for (const [droneId, leaving] of leavingChats) {
    const droneNodeId = createCanvasDroneNodeId(droneId);
    // The drone is going too: its chats go with it.
    if (selected.has(droneNodeId)) continue;
    add.push({ kind: 'drone', droneId, withChats: false });
    for (const card of board.cards) {
      if (card.via !== 'with-drone' || card.item.kind !== 'chat' || card.item.droneId !== droneId) continue;
      if (!leaving.has(card.item.chatName)) add.push(card.item);
    }
  }
  return { remove, add, moveOut };
}

/**
 * What a sidebar drag adds to a topic. A drone comes with its chats, or alone with Alt held (its chats are squares on
 * it). A chat comes alone, or with Alt held with its drone too but not the drone's other chats, unless the drone is on
 * the board already. A group comes as its group.
 */
export function topicItemsFromDrag(
  data: DroneHubDragData | null,
  alt: boolean,
  droneById: Record<string, Pick<DroneSummary, 'id' | 'chatIds'>>,
  droneOnBoard: (droneId: string) => boolean,
): CanvasTopicItem[] {
  if (!data) return [];
  // A folder dragged by its header comes as its group, even when the sidebar moves it as its drones.
  if (data.type === 'sidebar-drone' && data.fromFolder) return topicItemsFromDrag(data.fromFolder, alt, droneById, droneOnBoard);
  if (data.type === 'sidebar-drone' || data.type === 'sidebar-pinned-drone') {
    const ids = data.type === 'sidebar-drone' ? data.droneIds : [data.droneId];
    return ids.filter((droneId) => droneById[droneId]).map((droneId) => ({ kind: 'drone' as const, droneId, withChats: !alt }));
  }
  if (data.type === 'sidebar-chat') {
    const drone = droneById[data.droneId];
    const chats: CanvasTopicItem[] = (data.chatNames?.length ? data.chatNames : [data.chatName]).map((chatName) => ({
      kind: 'chat' as const, droneId: data.droneId, chatName, chatId: drone?.chatIds?.[chatName] ?? null,
    }));
    return alt && drone && !droneOnBoard(data.droneId) ? [...chats, { kind: 'drone', droneId: data.droneId, withChats: false }] : chats;
  }
  if (data.type === 'sidebar-folder') {
    const repoFolder = data.groupKind === 'repo';
    const repoPath = String(data.repoPath ?? (repoFolder && data.folderPath.startsWith('repo:') ? data.folderPath.slice('repo:'.length) : '')).trim();
    return [{
      kind: 'drone-group', repoPath, path: repoFolder ? '' : data.folderPath, label: data.label,
      ...(data.groupId ? { groupId: data.groupId } : {}),
    }];
  }
  if (data.type === 'sidebar-chat-folder') return [{ kind: 'chat-group', droneId: data.droneId, path: data.path }];
  return [];
}
