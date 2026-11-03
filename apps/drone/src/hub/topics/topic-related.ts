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
