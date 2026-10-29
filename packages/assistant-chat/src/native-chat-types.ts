import type { ChatWorkspaceAccess } from './workspace-access.js';
import type { AssistantMessage } from './assistant-message-types.js';
import type { ChatQueueAction } from './chat-queue-actions.js';
import type { PromptQueueInterruption } from './pending-prompts.js';
import type { ChatQuestionRequest } from './chat-question-request.js';

export type NativeAgentProviderId = 'openai' | 'gemini' | 'codex' | 'openrouter' | 'cerebras';
export type NativeAgentThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type NativeChatStatus =
  | 'idle'
  | 'running'
  | 'waiting_for_approval'
  | 'waiting_for_input'
  | 'error';
export type NativePromptDeliveryMode = 'queue' | 'asap';
export type AgentPermissionMode = 'read' | 'write' | 'execute';
export type AgentApprovalPolicy = 'ask' | 'none';

export type NativeChatAccessScope = {
  readMode: 'all' | 'selected';
  writeMode: 'all' | 'selected';
  executeMode: 'all' | 'selected';
  /** Legacy scopes omit this; omission means enabled. */
  changeRequestCreate?: boolean;
  /** Legacy scopes omit this; omission means disabled. */
  changeRequestMerge?: boolean;
  /** Omission means disabled. */
  changeRequestPublish?: boolean;
  droneIds: string[];
  updatedAt: string;
};

export const DEFAULT_CHANGE_REQUEST_PERMISSIONS = {
  create: true,
  merge: false,
  publish: false,
} as const;

export function normalizeChangeRequestPermissions(input?: {
  changeRequestCreate?: unknown;
  changeRequestMerge?: unknown;
  changeRequestPublish?: unknown;
}): { changeRequestCreate: boolean; changeRequestMerge: boolean; changeRequestPublish: boolean } {
  return {
    changeRequestCreate:
      input?.changeRequestCreate === undefined
        ? DEFAULT_CHANGE_REQUEST_PERMISSIONS.create
        : input.changeRequestCreate !== false,
    changeRequestMerge:
      input?.changeRequestMerge === undefined
        ? DEFAULT_CHANGE_REQUEST_PERMISSIONS.merge
        : input.changeRequestMerge === true,
    changeRequestPublish:
      input?.changeRequestPublish === undefined
        ? DEFAULT_CHANGE_REQUEST_PERMISSIONS.publish
        : input.changeRequestPublish === true,
  };
}

export type NativeAgentWorkspaceSummary = {
  id: string;
  label: string;
  kind: 'drone' | 'host' | 'artifacts' | 'remote';
  description: string;
  capabilities: Array<'read' | 'write' | 'execute'>;
};

export type NativeQueuedPrompt = {
  id: string;
  prompt: string;
  promptImages: Array<{ type: 'image'; data: string; mimeType: string }>;
  imageCount: number;
  createdAt: string;
  deliveryMode?: NativePromptDeliveryMode;
  status: 'queued' | 'running' | 'failed';
  error: string | null;
  queueInterruption?: PromptQueueInterruption;
  action?: ChatQueueAction;
};

export type NativeChatThread = {
  id: string;
  ownerDroneId?: string;
  ownerChatName?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  provider: NativeAgentProviderId;
  thinkingLevel: NativeAgentThinkingLevel;
  systemPrompt: string;
  systemPromptUpdatedAt: string | null;
  enabledTools: string[];
  /** Missing only on chats created before workspace access became configurable. */
  enabledWorkspaceIds?: string[];
  workspaceAccess?: ChatWorkspaceAccess;
  accessScope: NativeChatAccessScope;
  agentPermissionMode: AgentPermissionMode;
  approvalPolicy: AgentApprovalPolicy;
  autoApprove: boolean;
  promptDeliveryMode: NativePromptDeliveryMode;
  queuedPrompts: NativeQueuedPrompt[];
  status: NativeChatStatus;
  error: string | null;
};

export type NativeChatApproval = {
  id: string;
  threadId: string;
  toolCallId: string;
  toolName: string;
  label: string;
  args: any;
  createdAt: string;
  status: 'pending' | 'approved' | 'denied';
};

export type NativeAgentModelOption = {
  provider: NativeAgentProviderId;
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevel: NativeAgentThinkingLevel;
};

export type NativeAgentToolSummary = {
  name: string;
  label: string;
  description: string;
  category: 'context' | 'prompts' | 'files' | 'chats' | 'drones' | 'actions';
  group?: { kind: 'mcp'; id: string; label: string };
};

export type NativeAgentDefaultModel = {
  provider: NativeAgentProviderId;
  model: string;
  thinkingLevel: NativeAgentThinkingLevel;
};

export type NativeChatSnapshot = {
  ok: true;
  chatId: string;
  threads: NativeChatThread[];
  pendingApprovals: NativeChatApproval[];
  pendingQuestionRequests: ChatQuestionRequest[];
  /** Recent pending and resolved questionnaires for durable transcript presentation. */
  questionRequests?: ChatQuestionRequest[];
  models: NativeAgentModelOption[];
  defaultModel: NativeAgentDefaultModel;
  defaultEnabledTools: string[];
  availableTools: NativeAgentToolSummary[];
  availableWorkspaces: NativeAgentWorkspaceSummary[];
  accessScope: NativeChatAccessScope;
  streamingMessage?: AssistantMessage;
  streamingMessages?: AssistantMessage[];
};

export type NativeAgentDefaultSettings = Pick<
  NativeChatSnapshot,
  'ok' | 'models' | 'defaultModel' | 'defaultEnabledTools'
>;
