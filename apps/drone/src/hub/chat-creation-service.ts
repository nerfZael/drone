import { hasBlockingPendingPrompt } from '@drone/assistant-chat';
import { cloneTranscriptTurnsForChatFork, createChatForkOrigin } from './chat-fork';
import type { BuiltinTranscriptAgentId } from './pendingPromptEnqueue';
import { completedChatCheckpoint } from './side-chat-checkpoint';

export type QueuedChatOrigin = {
  sourceChatName: string;
  sourceChatId?: string;
  actionId: string;
};

export type DroneChatCreationMode = 'empty' | 'clone-history' | 'copy-config';

/** The chat that created this chat through a Drone Hub MCP tool. */
export type ChatCreator = {
  kind: 'chat';
  chatId: string;
  droneId: string;
  chatName: string;
};

export type CreateDroneChatInput = {
  droneId: string;
  droneEntry: any;
  chatName: string;
  creationMode: DroneChatCreationMode;
  sourceChatName?: string;
  draft?: boolean;
  queuedOrigin?: QueuedChatOrigin;
  sideChat?: boolean;
  /** Show the side chat as a chip beside its source's composer instead of a floating window. */
  sideChatPresentation?: 'composer';
  checkpointId?: string;
  /** The ID the client chose; a create retried with it returns the chat it made. */
  chatId?: string;
  createdBy?: ChatCreator;
};

export type CreateDroneChatResult = {
  chat: any;
  chats: string[];
  created: boolean;
};

export type DroneChatCreationDependencies = {
  captureNativeChatCheckpoint?: (threadId: string) => Promise<string>;
  buildNewChatEntry: (input: { droneEntry: any; createdAt: string; sourceChatEntry?: any }) => any;
  cloneNativeChatSession: (input: {
    sourceId: string;
    sourceChatName: string;
    sourceProvider?: string;
    sourceModel?: string;
    sourceThinkingLevel?: string;
    targetId: string;
    checkpointId?: string;
    droneId: string;
    chatName: string;
  }) => Promise<void>;
  copyNativeChatConfiguration: (input: {
    sourceId: string;
    sourceChatName: string;
    sourceProvider?: string;
    sourceModel?: string;
    sourceThinkingLevel?: string;
    targetId: string;
    droneId: string;
    chatName: string;
  }) => Promise<void>;
  createChatInStore: (input: {
    droneId: string;
    chatName: string;
    chatId?: string;
    copyFromChatName?: string;
    implicitDefaultEntry?: unknown;
    createEntry: (source: any | null) => unknown;
  }) => Promise<{ chat: any; chats: string[] }>;
  deleteChatFromStore: (input: { droneId: string; chatName: string; archive?: boolean }) => Promise<boolean>;
  getChatEntry: (input: { droneId: string; chatName: string }) => Promise<{ chat: any }>;
  importDroneChatsFromRegistry: (input: { droneId: string; chats: any }) => Promise<unknown>;
  inferChatAgent: (chat: any, drone: any) => { kind: string; id?: string };
  listChatsFromStore: (input: { droneId: string }) => { chats: string[] };
  nowIso: () => string;
  projectCanonicalChatsToRegistry: (droneId: string) => Promise<unknown>;
  readChatFromStore: (input: { droneId: string; chatName: string }) => {
    available: boolean;
    chat: any | null;
  };
};

const CHECKPOINT_UNAVAILABLE_PATTERN =
  /no completed assistant answer|currently supported for|no provider checkpoint id|codex session is not available|native checkpoint cloning is not available/i;

function isCheckpointUnavailableError(error: unknown): boolean {
  return CHECKPOINT_UNAVAILABLE_PATTERN.test(String((error as any)?.message ?? error ?? ''));
}

function queuedOriginMatches(chat: any, origin: QueuedChatOrigin | undefined): boolean {
  if (!origin) return false;
  const actionId = String(origin.actionId ?? '').trim();
  if (!actionId || String(chat?.queuedChatOrigin?.actionId ?? '') !== actionId) return false;
  const sourceChatId = String(origin.sourceChatId ?? '').trim();
  const storedSourceChatId = String(chat?.queuedChatOrigin?.sourceChatId ?? '').trim();
  if (sourceChatId || storedSourceChatId) {
    return Boolean(sourceChatId) && storedSourceChatId === sourceChatId;
  }
  return (
    String(chat?.queuedChatOrigin?.sourceChatName ?? '') === String(origin.sourceChatName ?? '')
  );
}

export function createDroneChatCreator(deps: DroneChatCreationDependencies) {
  return async function createDroneChat(
    input: CreateDroneChatInput,
  ): Promise<CreateDroneChatResult> {
    if (
      input.creationMode !== 'empty' &&
      input.creationMode !== 'clone-history' &&
      input.creationMode !== 'copy-config'
    ) {
      throw new Error(`unsupported chat creation mode: ${String(input.creationMode ?? '')}`);
    }
    const sourceChatName = String(input.sourceChatName ?? '').trim();
    if (input.checkpointId && input.creationMode !== 'clone-history')
      throw new Error('A checkpoint requires cloning a source chat');
    if (input.creationMode === 'empty' && sourceChatName) {
      throw new Error('empty chat creation cannot specify a source chat');
    }
    if (input.creationMode !== 'empty' && !sourceChatName) {
      throw new Error(`${input.creationMode} chat creation requires a source chat`);
    }
    await deps.importDroneChatsFromRegistry({
      droneId: input.droneId,
      chats: input.droneEntry?.chats,
    });

    const sourceBeforeCreate = sourceChatName
      ? deps.readChatFromStore({ droneId: input.droneId, chatName: sourceChatName }).chat
      : null;
    let checkpoint: ReturnType<typeof completedChatCheckpoint> | undefined;
    // A side chat is a fork of its source, or (copy-config) a new chat with its agent configuration.
    if (input.sideChat && (input.creationMode === 'empty' || !sourceBeforeCreate)) {
      throw new Error('Side chat creation requires an existing source chat');
    }
    if (input.sideChat && input.draft) throw new Error('Side chats cannot be drafts');
    if (input.sideChatPresentation && !input.sideChat) {
      throw new Error('A side chat presentation requires a side chat');
    }
    // A floating side chat opens at its fork point; only a composer side chat starts new.
    if (input.sideChat && input.creationMode === 'copy-config' && !input.sideChatPresentation) {
      throw new Error('A new side chat requires a side chat presentation');
    }
    const sourceRunning =
      input.creationMode === 'clone-history' &&
      Boolean(sourceBeforeCreate) &&
      ((input.droneEntry?.busyChats ?? []).includes(sourceChatName) ||
        hasBlockingPendingPrompt(sourceBeforeCreate.pendingPrompts, sourceBeforeCreate.turns));
    // A clone is one operation whether it lands in the sidebar or a side chat:
    // it ends at the source's last completed answer, so an unfinished or failed
    // tail is never carried over. Side chats, message clones and running sources
    // depend on that cut. An idle sidebar clone prefers it too, but falls back to
    // copying the whole chat when no checkpoint exists (no completed answer yet,
    // an agent without checkpoint support, answers older than checkpoint IDs).
    const resolveCheckpoint = async (): Promise<NonNullable<typeof checkpoint>> => {
      const agent = deps.inferChatAgent(sourceBeforeCreate, input.droneEntry);
      if (agent.kind === 'native') {
        if (!deps.captureNativeChatCheckpoint)
          throw new Error('Native checkpoint cloning is not available');
        return {
          turns: [],
          checkpointId:
            input.checkpointId ?? (await deps.captureNativeChatCheckpoint(sourceBeforeCreate.id)),
        };
      }
      if (agent.kind === 'builtin' && ['codex', 'claude', 'opencode'].includes(agent.id ?? '')) {
        const resolved = completedChatCheckpoint(sourceBeforeCreate, input.checkpointId);
        if (agent.id === 'codex') {
          if (!createChatForkOrigin(sourceBeforeCreate, sourceChatName, 'codex')) {
            throw new Error('The source Codex session is not available for checkpoint cloning');
          }
        } else if (resolved.providerCheckpoint?.agentId !== agent.id) {
          throw new Error(
            'This answer has no provider checkpoint ID. Complete a new answer in the source chat after updating, then open a side chat.',
          );
        }
        return resolved;
      }
      throw new Error(
        sourceRunning && !input.sideChat && !input.checkpointId
          ? 'Stop this chat before cloning it: cloning a running chat is currently supported for the built-in agent, Codex, Claude Code, and OpenCode'
          : 'Checkpoint side chats are currently supported for the built-in agent, Codex, Claude Code, and OpenCode',
      );
    };
    if (input.creationMode === 'clone-history' && sourceBeforeCreate) {
      const checkpointRequired = Boolean(input.sideChat || input.checkpointId || sourceRunning);
      try {
        checkpoint = await resolveCheckpoint();
      } catch (error) {
        // Only "this chat has no usable checkpoint" degrades to a whole copy;
        // a failing runtime or store must not quietly change what the clone is.
        if (checkpointRequired || !isCheckpointUnavailableError(error)) throw error;
      }
    }

    const existing = deps.readChatFromStore({ droneId: input.droneId, chatName: input.chatName });
    let created: { chat: any; chats: string[] };
    let wasCreated = false;
    if (existing.chat) {
      const sameChatId = Boolean(input.chatId) && String(existing.chat.id ?? '') === input.chatId;
      if (!sameChatId && !queuedOriginMatches(existing.chat, input.queuedOrigin)) {
        throw new Error(`chat already exists: ${input.chatName}`);
      }
      created = {
        chat: existing.chat,
        chats: deps.listChatsFromStore({ droneId: input.droneId }).chats,
      };
    } else {
      const createdAt = deps.nowIso();
      const defaultEntry = deps.buildNewChatEntry({ droneEntry: input.droneEntry, createdAt });
      created = await deps.createChatInStore({
        droneId: input.droneId,
        chatName: input.chatName,
        ...(input.chatId ? { chatId: input.chatId } : {}),
        ...(sourceChatName
          ? { copyFromChatName: sourceChatName, implicitDefaultEntry: defaultEntry }
          : {}),
        createEntry: (source: any) => {
          if (checkpoint) source = sourceBeforeCreate;
          const entry: any = deps.buildNewChatEntry({
            droneEntry: input.droneEntry,
            createdAt,
            ...(source ? { sourceChatEntry: source } : {}),
          });
          if (input.creationMode === 'clone-history' && source) {
            const sourceAgent = deps.inferChatAgent(source, input.droneEntry);
            if (sourceAgent.kind === 'custom') {
              throw new Error('Chat cloning is not supported for custom agents');
            }
            entry.turns = cloneTranscriptTurnsForChatFork(
              checkpoint ? checkpoint.turns : source.turns,
            );
            if (sourceAgent.kind === 'builtin' && sourceAgent.id) {
              const providerCheckpoint = checkpoint?.providerCheckpoint;
              const forkOrigin = providerCheckpoint
                ? {
                    version: 1 as const,
                    state: 'pending' as const,
                    agentId: providerCheckpoint.agentId,
                    sourceChatName,
                    sourceSessionId: providerCheckpoint.sessionId,
                  }
                : createChatForkOrigin(
                    checkpoint ? sourceBeforeCreate : source,
                    sourceChatName,
                    sourceAgent.id as BuiltinTranscriptAgentId,
                  );
              if (forkOrigin)
                entry.chatForkOrigin = {
                  ...forkOrigin,
                  ...(checkpoint
                    ? {
                        lastMessageId: providerCheckpoint?.messageId ?? checkpoint.checkpointId,
                        ...(checkpoint.codexTurnId ? { lastTurnId: checkpoint.codexTurnId } : {}),
                      }
                    : {}),
                };
            }
          }
          if (input.chatId) entry.id = input.chatId;
          if (input.draft) entry.draft = true;
          if (input.queuedOrigin) entry.queuedChatOrigin = input.queuedOrigin;
          if (input.createdBy) entry.createdBy = input.createdBy;
          const startsNew = input.creationMode === 'copy-config';
          if (input.sideChat && (checkpoint || startsNew)) {
            const sourceChatId = String(source?.id ?? '').trim();
            entry.visibility = 'side-chat';
            entry.sideChatOrigin = {
              sourceChatName,
              ...(sourceChatId ? { sourceChatId } : {}),
              ...(checkpoint ? { checkpointId: checkpoint.checkpointId } : {}),
              ...(input.sideChatPresentation
                ? { kind: startsNew ? 'new' : 'fork', presentation: input.sideChatPresentation }
                : {}),
            };
            // A side chat works where its source works: same drone, so the grants stay valid.
            if (input.sideChatPresentation && source?.workspaceAccess) {
              entry.workspaceAccess = structuredClone(source.workspaceAccess);
            }
          }
          if (input.creationMode === 'clone-history' && source) {
            const sourceChatId = String(source.id ?? '').trim();
            entry.cloneOrigin = {
              sourceChatName,
              ...(sourceChatId ? { sourceChatId } : {}),
              ...(checkpoint ? { checkpointId: checkpoint.checkpointId } : {}),
            };
          }
          return entry;
        },
      });
      wasCreated = true;
    }
    try {
      // Projection is also a repair step for a retry that observes the owned
      // canonical chat after a previous attempt was interrupted.
      await deps.projectCanonicalChatsToRegistry(input.droneId);
      if (sourceChatName) {
        const [{ chat: sourceChat }, { chat: targetChat }] = await Promise.all([
          checkpoint
            ? Promise.resolve({ chat: sourceBeforeCreate })
            : deps.getChatEntry({ droneId: input.droneId, chatName: sourceChatName }),
          deps.getChatEntry({ droneId: input.droneId, chatName: input.chatName }),
        ]);
        if (deps.inferChatAgent(sourceChat, input.droneEntry).kind === 'native') {
          const sourceId = String(sourceChat?.id ?? '').trim();
          const targetId = String(targetChat?.id ?? '').trim();
          if (sourceId && targetId) {
            const createNativeSession =
              input.creationMode === 'copy-config'
                ? deps.copyNativeChatConfiguration
                : deps.cloneNativeChatSession;
            await createNativeSession({
              sourceId,
              sourceChatName,
              sourceProvider: String(sourceChat?.nativeProvider ?? '').trim(),
              sourceModel: String(sourceChat?.model ?? '').trim(),
              sourceThinkingLevel: String(sourceChat?.reasoning ?? '').trim(),
              targetId,
              ...(checkpoint ? { checkpointId: checkpoint.checkpointId } : {}),
              droneId: input.droneId,
              chatName: input.chatName,
            });
          }
        }
      }
    } catch (error) {
      if (wasCreated) {
        await deps
          .deleteChatFromStore({ droneId: input.droneId, chatName: input.chatName, archive: false })
          .catch(() => false);
        await deps.projectCanonicalChatsToRegistry(input.droneId).catch(() => undefined);
      }
      throw error;
    }

    return { chat: created.chat, chats: created.chats, created: wasCreated };
  };
}
