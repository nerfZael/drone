import path from 'node:path';
import { setIssueMentionForgetHook, setIssueMentionHook } from './issue-hooks';
import { homeTopicId, isFullTopic, type CanvasTopicsState, type IssueScope } from '@drone/hub-model';
import type { HubDatabase } from '../../host/hub-database';
import type { HubRouter } from '../hub-router';
import { canvasTopics } from '../canvas-topics';
import { hubChangeEvents } from '../hub-change-events';
import type { AgentChatWorkspaces } from '../assistant/chat-agent-workspaces';
import { DiscussionStore } from '../discussions/discussion-store';
import { issueHomes } from './issue-homes';
import { IssueRepository } from './issue-repository';
import { IssueService, type IssueChat, type IssueServiceDependencies } from './issue-service';
import { registerIssueRoutes } from './issue-routes';
import { readAgentAttachments } from '../message-files/agent-attachments';
import { saveFilesIntoHome } from '../message-files/home-files';

/** Issues on this Hub: the store, the service, and its API. Null without the Hub database. */
export function setUpIssues(input: {
  router: HubRouter;
  database: HubDatabase | null;
  resolveChat: (chatId: string) => IssueChat | null;
  workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess' | 'readFile'>;
  /** The repository (main checkout) of the drone a chat is in, if any. */
  repoOf: (chat: IssueChat) => string | null;
  /** Event subscriptions hear about issue changes through this. */
  publish?: IssueServiceDependencies['publish'];
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
}): IssueService | null {
  if (!input.database) return null;
  // Topic names and homes, kept current for scope labels and defaults.
  let topics: CanvasTopicsState | null = null;
  let service: IssueService | null = null;
  const loadTopics = () => {
    void canvasTopics().state().then(async (state) => {
      topics = state;
      // A Topic deleted for good leaves its issues in the profile, also one deleted while the Hub was down.
      if (!service) return;
      const now = new Set(state.topics.map((topic) => `topic:${topic.id}`));
      for (const key of service.topicScopeKeys().filter((item) => !now.has(item))) {
        await service.moveScope(key, { kind: 'profile' }).catch(() => undefined);
      }
    }).catch(() => undefined);
  };
  hubChangeEvents.onCanvasTopicsChange(loadTopics);
  const homes = issueHomes();
  service = new IssueService({
    repository: new IssueRepository(input.database),
    discussions: new DiscussionStore(input.database),
    homes,
    resolveChat: input.resolveChat,
    publish: input.publish,
    access: {
      grantWrite: async (chat, targetId) => {
        await input.workspaces.reconcileAccess(chat, targetId, (current) => ({ read: true, write: true, execute: current?.execute ?? false }), { kind: 'hub', reason: 'an issue it created or is assigned' });
      },
      revokeWrite: async (chat, targetId) => {
        await input.workspaces.reconcileAccess(chat, targetId, () => null);
      },
    },
    defaultScopeFor: async (chat): Promise<IssueScope> => {
      const state = topics ?? (await canvasTopics().state());
      const home = homeTopicId(state, chat.chatId);
      const topic = home ? state.topics.find((item) => item.id === home) : undefined;
      if (topic && isFullTopic(topic) && !topic.trashedAt) return { kind: 'topic', topicId: topic.id };
      const repoRoot = input.repoOf(chat);
      return repoRoot ? { kind: 'repo', repoRoot } : { kind: 'profile' };
    },
    scopeLabel: (scope) => {
      if (scope.kind === 'profile') return 'Profile';
      if (scope.kind === 'repo') return path.basename(scope.repoRoot) || scope.repoRoot;
      return topics?.topics.find((topic) => topic.id === scope.topicId)?.name ?? 'a deleted Topic';
    },
    // A Topic's issues are in trash with it.
    hiddenScopes: () => (topics?.topics ?? []).filter((topic) => topic.trashedAt).map((topic) => `topic:${topic.id}`),
    log: input.log,
  });
  loadTopics();
  registerIssueRoutes(input.router, {
    service,
    homes,
    attachFiles: async (chatId, refs, root) => {
      const chat = input.resolveChat(chatId);
      if (!chat) throw new Error('That chat is in the trash or deleted.');
      const files = await readAgentAttachments(refs, (file, maxBytes) => input.workspaces.readFile(chat, file, maxBytes));
      return saveFilesIntoHome(root, files);
    },
  });
  setIssueMentionHook((text, mention) => {
    // A built-in chat's reply names only its chat id: its drone and name open it, and label it.
    const chatId = typeof mention.source.chatId === 'string' ? mention.source.chatId : '';
    if (chatId && !mention.source.droneId) {
      const chat = input.resolveChat(chatId);
      if (!chat) return Promise.resolve([]);
      mention = {
        ...mention,
        sourceLabel: `${chat.chatName} (${mention.sourceLabel})`,
        source: { ...mention.source, droneId: chat.droneId, chatName: chat.chatName },
      };
    }
    return service.recordMentions(text, mention);
  });
  setIssueMentionForgetHook((sourceKind, sourceId) => service.forgetMentions(sourceKind, sourceId));
  return service;
}
