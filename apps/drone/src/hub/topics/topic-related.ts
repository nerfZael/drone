import { homeTopicId, topicMemberChatIds } from '@drone/hub-model';
import { getHubDatabase } from '../../host/hub-database';
import type { TopicChannelPort, TopicChatLocation, TopicService, TopicWorkspacePort, TopicAccessPort } from './topic-service';
import type { TopicChangeRequestRecord, TopicMemberBranch } from './topic-views';

/** What points at a chat, for its Related panel. It reads links the Hub already has; it stores nothing. */
export type ChatRelatedView = {
  topics: Array<{ id: string; name: string; home: boolean; owned: boolean }>;
  channels: Array<{ id: string; name: string; subscription: string }>;
  branches: Array<{ branch: string; repoRoot: string; current: boolean }>;
  changeRequests: Array<{ number: number; title: string; status: string; droneId: string | null }>;
  workspaces: Array<{ id: string; name: string; write: boolean }>;
  createdBy: { chatId: string; droneId: string; chatName: string } | null;
  created: Array<{ chatId: string; droneId: string; chatName: string }>;
};

/** Chats whose metadata names `chatId` as their creator, and the creator of `chatId`. */
export function readCreationLinks(chatId: string): { createdBy: ChatRelatedView['createdBy']; created: ChatRelatedView['created'] } {
  const database = getHubDatabase();
  if (!database) return { createdBy: null, created: [] };
  return database.read((connection) => {
    const rows = connection
      .prepare('SELECT drone_id, chat_name, metadata_json FROM canonical_chats WHERE metadata_json LIKE ?')
      .all(`%${chatId}%`) as Array<{ drone_id: string; chat_name: string; metadata_json: string }>;
    let createdBy: ChatRelatedView['createdBy'] = null;
    const created: ChatRelatedView['created'] = [];
    for (const row of rows) {
      let metadata: any;
      try {
        metadata = JSON.parse(row.metadata_json);
      } catch {
        continue;
      }
      if (metadata?.id === chatId && metadata?.createdBy?.kind === 'chat' && typeof metadata.createdBy.chatId === 'string') {
        createdBy = { chatId: metadata.createdBy.chatId, droneId: String(metadata.createdBy.droneId ?? ''), chatName: String(metadata.createdBy.chatName ?? '') };
      }
      if (metadata?.createdBy?.chatId === chatId && typeof metadata?.id === 'string') {
        created.push({ chatId: metadata.id, droneId: row.drone_id, chatName: row.chat_name });
      }
    }
    return { createdBy, created };
  });
}

export async function chatRelated(input: {
  chatId: string;
  service: TopicService;
  channels: TopicChannelPort | null;
  channelsForChat?: (chatId: string) => Array<{ id: string; name: string; subscription: string }>;
  workspaces: TopicWorkspacePort;
  access: TopicAccessPort;
  resolveChats: (chatIds: string[]) => Map<string, TopicChatLocation>;
  changeRequests?: () => TopicChangeRequestRecord[];
  memberBranches?: (chatIds: string[]) => Promise<TopicMemberBranch[]>;
  creationLinks?: (chatId: string) => { createdBy: ChatRelatedView['createdBy']; created: ChatRelatedView['created'] };
}): Promise<ChatRelatedView> {
  const { chatId } = input;
  const state = await input.service.state();
  const home = homeTopicId(state, chatId);
  const topics = state.topics
    .filter((topic) => !topic.trashedAt && topicMemberChatIds(topic).includes(chatId))
    .map((topic) => ({ id: topic.id, name: topic.name, home: topic.id === home, owned: state.owners.chats[chatId] === topic.id }))
    .sort((a, b) => Number(b.home) - Number(a.home) || a.name.localeCompare(b.name));
  const location = input.resolveChats([chatId]).get(chatId);
  const access = location ? await input.access.accessByWorkspace(location).catch(() => new Map()) : new Map();
  const names = new Map((await input.workspaces.list().catch(() => [])).map((workspace) => [workspace.id, workspace.name]));
  const workspaces = [...access.entries()].map(([id, permissions]) => ({ id, name: names.get(id) ?? id, write: Boolean(permissions.write) }));
  const branches = (await input.memberBranches?.([chatId]) ?? []).map((entry) => ({ branch: entry.branch, repoRoot: entry.repoRoot, current: Boolean(entry.current) }));
  const changeRequests = (input.changeRequests?.() ?? [])
    .filter((record) => record.chatId === chatId)
    .map((record) => ({ number: record.number, title: record.title, status: record.status, droneId: record.droneId }));
  const links = input.creationLinks?.(chatId) ?? { createdBy: null, created: [] };
  return {
    topics,
    channels: input.channelsForChat?.(chatId) ?? [],
    branches,
    changeRequests,
    workspaces,
    createdBy: links.createdBy,
    created: links.created,
  };
}

/** Chats whose Workspaces selection includes a workspace (by its target id), with what each may do there. */
export function readWorkspaceUsers(targetId: string): Array<{ chatId: string; droneId: string; chatName: string; write: boolean }> {
  const database = getHubDatabase();
  if (!database) return [];
  return database.read((connection) => {
    const rows = connection
      .prepare('SELECT drone_id, chat_name, metadata_json FROM canonical_chats WHERE metadata_json LIKE ?')
      .all(`%${targetId}%`) as Array<{ drone_id: string; chat_name: string; metadata_json: string }>;
    return rows.flatMap((row) => {
      let metadata: any;
      try {
        metadata = JSON.parse(row.metadata_json);
      } catch {
        return [];
      }
      const target = (metadata?.workspaceAccess?.targets ?? []).find((item: any) => item?.id === targetId);
      if (!target || typeof metadata?.id !== 'string') return [];
      return [{ chatId: metadata.id, droneId: row.drone_id, chatName: row.chat_name, write: target.write === true }];
    });
  });
}

/** What points at a workspace, a channel or a change request: the Related panels beside them. */
export type ThingRelatedView = {
  topics: Array<{ id: string; name: string; owned: boolean }>;
  chats: Array<{ chatId: string; droneId: string; chatName: string; note: string }>;
  details: Array<{ label: string; value: string }>;
};

export async function thingRelated(input: {
  kind: 'workspace' | 'channel' | 'change-request';
  id: string;
  service: TopicService;
  channels: TopicChannelPort | null;
  resolveChats: (chatIds: string[]) => Map<string, TopicChatLocation>;
  changeRequests?: () => TopicChangeRequestRecord[];
  topicChangeRequests?: (topicId: string) => Promise<Array<{ number: number }>>;
  workspaceUsers?: (targetId: string) => Array<{ chatId: string; droneId: string; chatName: string; write: boolean }>;
}): Promise<ThingRelatedView> {
  const state = await input.service.state();
  const live = state.topics.filter((topic) => !topic.trashedAt);
  if (input.kind === 'workspace') {
    // A user workspace by its id, or any workspace by its browse id.
    const targetId = input.id.startsWith('host:') || input.id.startsWith('drone:') ? input.id : `host:workspace-${input.id}`;
    const workspaceId = targetId.startsWith('host:workspace-') ? targetId.slice('host:workspace-'.length) : null;
    const topics = live
      .filter((topic) => topic.items.some((item) => item.kind === 'workspace' && item.browseId === targetId))
      .map((topic) => ({ id: topic.id, name: topic.name, owned: Boolean(workspaceId && state.owners.workspaces[workspaceId] === topic.id) }));
    const chats = (input.workspaceUsers?.(targetId) ?? [])
      .map((chat) => ({ ...chat, note: chat.write ? 'read & write' : 'read' }))
      .sort((a, b) => Number(b.note === 'read & write') - Number(a.note === 'read & write') || a.chatName.localeCompare(b.chatName));
    return { topics, chats, details: [] };
  }
  if (input.kind === 'channel') {
    const owner = state.owners.channels[input.id];
    const topics = live.filter((topic) => topic.id === owner).map((topic) => ({ id: topic.id, name: topic.name, owned: true }));
    const members = input.channels?.exists(input.id) ? input.channels.members(input.id) : [];
    const locations = input.resolveChats(members.map((member) => member.chatId));
    const chats = members.flatMap((member) => {
      const location = locations.get(member.chatId);
      return location ? [{ chatId: member.chatId, droneId: location.droneId, chatName: location.chatName, note: member.subscription }] : [];
    });
    return { topics, chats, details: [] };
  }
  const number = Number(input.id);
  const record = (input.changeRequests?.() ?? []).find((item) => item.number === number);
  if (!record) return { topics: [], chats: [], details: [] };
  const topics: ThingRelatedView['topics'] = [];
  for (const topic of live) {
    const requests = await input.topicChangeRequests?.(topic.id).catch(() => []) ?? [];
    if (requests.some((request) => request.number === number)) topics.push({ id: topic.id, name: topic.name, owned: false });
  }
  const author = record.chatId ? input.resolveChats([record.chatId]).get(record.chatId) : undefined;
  return {
    topics,
    chats: author ? [{ chatId: author.chatId, droneId: author.droneId, chatName: author.chatName, note: 'opened it' }] : [],
    details: [
      ...(record.source ? [{ label: 'Branch', value: record.source.branch }] : []),
      { label: 'Into', value: record.destinationBranch },
    ],
  };
}
