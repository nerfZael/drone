import { queuedChatNames } from './queued-chat-names';
import { resolveChatIdInPath } from './chat-path-ref';
import { COMPANION_HOME_TARGET_ID, ensureCompanionHome } from './companion/companion-attachments';
import { ChatReadService } from './chat-read/ChatReadService';
import { registerChatReadRoutes } from './routes/chat-read-routes';
import { registerArchiveRoutes } from './routes/archive-routes';
import { ArchiveRecorder } from './archive/archive-recorder';
import { ArchiveBackfill } from './archive/archive-backfill';
import { getArchiveStore } from './archive/archive-store';
import { captureLegacyTerminalSnapshot } from './terminal-legacy-snapshot';
import { readChatIdleStatus } from './chat-idle-status';
import { getChatQuestionRequestService } from './chat-question-requests';
import { ExpiringMap, issueScopeFromKey } from '@drone/hub-model';
import { getCodexOpenRouterCatalog } from './codex-openrouter-catalog';
import { registerUsageRoutes } from './routes/usage-routes';
import { registerChatStepsRoutes } from './routes/chat-steps-routes';
import { startChatStepService } from './chat-steps/chat-step-service';
import { startChatAskService } from './chat-asks/chat-ask-service';
import { registerChatAsksRoutes } from './chat-asks/chat-asks-routes';
import http from 'node:http';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { withDroneOpLock } from './drone-op-lock';

import { BaseConfigManager } from 'dvm';
import {
  NATIVE_AGENT_PROVIDERS,
  nativeModelRef,
  normalizeAgentPlan,
  parseWorkspaceLink,
  resolveWorkspaceRef,
  type ChatWorkspaceCatalog,
  sameAgentPlan,
} from '@drone/assistant-chat';

import { ensureContainerDroneDaemonSession } from '../host/container-daemon';
import {
  HubOutboxDispatcher,
  HubOutboxDispatchLoop,
  HubOutboxRepository,
} from '../host/hub-outbox';
import { getHubDatabase } from '../host/hub-database';
import { droneRootPath } from '../host/paths';
import { readActiveProfileName } from '../host/profiles';
import {
  createProfile as createManagedProfile,
  deleteProfile as deleteManagedProfile,
  ensureDefaultProfileForFirstRun,
  listProfilesState,
  type HubState as ManagedHubState,
  renameProfile as renameManagedProfile,
  useProfile as useManagedProfile,
} from '../host/profile-manager';
import {
  loadRegistry,
  loadRegistryRawSnapshot,
  updateRegistry as updateHostRegistry,
} from '../host/registry';
import { getCatalogStore } from '../host/catalog-store';
import {
  createRegistryBackup,
  resolveRegistryBackupStatusResponse,
  startRegistryBackupScheduler,
  stopRegistryBackupScheduler,
  upsertStoredRegistryBackupSettings,
} from '../host/registry-backups';
import {
  buildContainerDroneDaemonLaunchScript,
  DRONE_DAEMON_SESSION_NAME,
  installBlipCliScript,
  removeRetiredContainerCliScripts,
  normalizeDroneRuntime,
  type DroneRuntime,
} from '../host/runtime';
import {
  dismissWelcomeForScope,
  ensureHubSetupState,
  resolveHubSetupScopeKey,
} from '../host/setup-state';
import {
  resolveContainerTerminalShellCommand,
  resolveHostTerminalShellCommand,
} from '../host/shell';
import {
  dvmBaseSet,
  dvmCopyFromContainer,
  dvmCopyToContainer,
  dvmExec,
  dvmLs,
  dvmLsRunning,
  dvmPorts,
  dvmRepoHeadSha,
  dvmRepoExport,
  dvmRepoSeed,
  dvmRepoSetBaseSha,
  run as runHostCommand,
  dvmRemove,
  dvmRename,
  dvmStart,
  dvmStop,
  dvmSessionRead,
  dvmSessionStart,
  dvmSessionType,
} from '../host/dvm';
import {
  daemonClientForDrone,
  health as droneHealth,
  managedDroneSync,
  procStart,
  procStop,
  codexPromptApprovalResolve as droneCodexPromptApprovalResolve,
  codexPromptEnqueue as droneCodexPromptEnqueue,
  promptEnqueue as dronePromptEnqueue,
  promptCancel as dronePromptCancel,
  promptGet as dronePromptGet,
  status as droneStatus,
  terminalInput as droneTerminalInput,
  terminalOutput as droneTerminalOutput,
  terminalPrompt as droneTerminalPrompt,
} from '../host/api';
import {
  retryTemporaryNameSuggestion,
  suggestDroneNameFromMessage,
  suggestNoteTitleFromText,
} from './drone-name-from-message';
import { createCompanionNote } from './companion/companion-notes';
import { createSpeechClipService, registerSpeechClipRoutes } from './speech-clips/registerSpeechClipRoutes';
import { buildAutoRenamedChatCandidate, isGeneratedChatName } from './chat-auto-rename';
import type {
  AgentApprovalPolicy,
  AgentPermissionMode,
  BuiltinAgentId,
  ChatAgentConfig,
} from './chat-types';
import { createDeviceMeshService } from './device-mesh';
import { createBackgroundLifecycle, type BackgroundLifecycle } from './background-lifecycle';
import {
  captureHubProcessMemory,
  hubMemoryDiagnosticsEnabled,
  startHubMemoryDiagnostics,
} from './hub-memory-diagnostics';
import {
  canonicalRepositoriesMap,
  ensureCanonicalGroup,
  listCanonicalGroups,
  resolveCanonicalGroupReference,
  listCanonicalRepositories,
  registerCanonicalRepository,
  removeCanonicalRepository,
  updateCanonicalRepositoryAgents,
  updateCanonicalRepositoryEnvironment,
} from './groups-repositories';
import { deleteCanonicalGroupArtifacts } from './group-orchestration';
import { resolveTranscriptPromptAt } from './transcript-order';
import {
  applyChatReconciliationInStore,
  trashChatInStore,
  countTranscriptTurnsFromStore,
  createChatInStore,
  deleteTrashedChatFromStore,
  deleteActiveChatFromStore,
  deleteChatFromStore,
  importTrashedChatsFromRegistry,
  importChatFromRegistry,
  importDroneChatsFromRegistry,
  importTranscriptTurnsFromRegistry,
  listTrashedChatMetadataFromStore,
  listChatReadStatesForDronesFromStore,
  listChatReadStatesFromStore,
  listTrashedChatsFromStore,
  chatNameForIdFromStore,
  listChatsFromStore,
  listExpiredTrashedChatsFromStore,
  markChatReadInStore,
  markChatUnreadInStore,
  patchChatMetadataInStore,
  readChatFromStore,
  readChatMetadataFromStore,
  readDroneChatCleanupProjectionFromStore,
  readChatReadStateFromStore,
  readChatRowsFromStore,
  readChatVersionFromStore,
  readTranscriptTurnsFromStore,
  readTranscriptTurnsByIdsFromStore,
  renameChatInStore,
  resetTranscriptStoreForTests,
  restoreTrashedChatInStore,
  rollbackTranscriptToTurnInStore,
  subscribeChatRemovals,
  transcriptTurnsSourceHash,
  type ChatReadState,
  upsertChatInStore,
  upsertTranscriptTurnInStore,
  updateTranscriptTurnInStore,
  updateChatInStore,
} from './transcript-store';
import { requireWhiteboardStore, type WhiteboardDocument } from './whiteboard-store';
import { renderWhiteboardPng } from './whiteboard-export';
import { cloneChatEntryForDroneClone, maybeBootstrapPromptFromTranscript } from './chat-clone';
import {
  formatTranscriptJobFailure,
  parseBlipJobTranscript,
  parseCodexJobTranscript,
  parseCodexRolloutRuntime,
  parsePiJobTranscript,
  parseStructuredAgentJobTranscript,
  readBuiltinTranscriptSessionId,
  type AgentTurnRuntimeMetadata,
} from './builtin-transcript-sessions';
import { agentModelCatalogAdapter } from './agent-model-catalog/adapters';
import { AgentModelCatalogService } from './agent-model-catalog/service';
import { discoverCodexModels } from './agent-model-catalog/codex-discovery';
import { saveCodexCatalog } from './codex-model-catalog';
import { createAgentModelCatalogStore } from './agent-model-catalog/store';
import type { AgentModelCatalogTarget } from './agent-model-catalog/types';
import { countSetupDrones } from './setup-drone-count';
import { registerAgentModelCatalogRoutes } from './agent-model-catalog/routes';
import {
  createCanonicalAgentsLibraryFile,
  deleteCanonicalAgentsLibraryFile,
  normalizeAgentsMarkdown,
  parseDroneAgentsMdOverride,
  normalizeRepoAgentsMode,
  resolveCanonicalAgentsLibrary,
  resolveCanonicalAgentsLibraryFile,
  resolveCanonicalDefaultAgentsConfig,
  resolveCanonicalRepoAgentsConfig,
  resolveRepoAgentsConfig,
  updateCanonicalAgentsLibraryFile,
  upsertCanonicalDefaultAgentsConfig,
} from './agents-config';
import {
  buildEnvExportLines,
  deriveCanonicalCreatedDroneEnvironmentConfig,
  deriveCreatedDroneEnvironmentConfig,
  normalizeDisabledRepoKeys,
  normalizeEnvVarMap,
  resolveCanonicalDroneEnvironmentConfig,
  resolveCanonicalRepoEnvironmentConfig,
  resolveDroneEnvironmentConfig,
  upsertCanonicalNonRepoEnvironmentConfig,
} from './environment-config';
import {
  buildStoredSyncSet,
  ensureSyncSetSourceIsReadable,
  ensureHubManagedSyncSetSourceDir,
  findStoredSyncSetIndex,
  parseSyncSetMutationInput,
  removeHubManagedSyncSetSourceDir,
  type ParsedSyncSetMutationInput,
} from './sync-sets';
import { createSyncSetService } from './sync-set-service';
import {
  looksLikeTransientPromptEnqueueError,
  shouldRetryFailedPendingPrompt,
  stalePendingPromptState,
} from './pendingPromptEnqueue';
import {
  applyBranchDiffToMainWorkingTree,
  applyBranchMergeNoCommitToMainWorkingTree,
  buildReviewScopeId,
  cleanupQuarantineWorktree,
  createHostAuthoredMirrorCommit,
  deleteHostRefBestEffort,
  gitRepoCommitDetails,
  gitRepoCommitDiffForPath,
  gitRepoCommitList,
  gitCurrentBranchOrSha,
  gitRepoDiffForPath,
  gitResolveCommitSha,
  gitIsClean,
  gitIsAncestor,
  gitMergeBase,
  gitListRemoteBranches,
  gitMergePreviewNameStatusEntries,
  gitRepoChangesSummary,
  gitResolveRemoteBranchForCreate,
  importBundleHeadToHostRef,
  resolveBundleImportSourceRefFromListHeads,
  gitStashPop,
  gitStashPush,
  gitTopLevel,
  isRepoPatchApplyError,
  repoChangeReviewKey,
  quarantineWorktreePath,
  updateHostRef,
} from './repoOps';
import { ShortLivedSingleFlightCache } from './repo-changes-scan-cache';
import {
  bashQuote,
  encodeRemotePath,
  hexEncodeUtf8,
  normalizeContainerPath,
  parseBoolParam,
  shellQuoteIfNeeded,
} from './hub-format';
import { normalizeOrigin, readJsonBody, readRawBody, sendJson as json } from './hub-http';
import {
  handleHubRequestFailure,
  prepareHubHttpRequest,
  rejectUnauthorizedHubApiRequest,
} from './hub-request';
import { HubRouter } from './hub-router';
import { createAssistantRuntime } from './assistant-runtime';
import { createTrashRuntime } from './trash-runtime';
import { createChatPromptRuntime } from './chat-prompt-runtime';
import { createChatSessionRuntime } from './chat-session-runtime';
import { createDroneChatCreator } from './chat-creation-service';
import {
  FS_EDITOR_MAX_BYTES,
  FS_LIST_TIMEOUT_MS,
  FS_MEDIA_MAX_BYTES,
  FS_QUICK_OPEN_MAX_RESULTS,
  FS_TEXT_CHUNK_MAX_BYTES,
  FS_THUMB_MAX_BYTES,
  bufferLooksBinary,
  extensionLower,
  guessImageMimeType,
  guessVideoMimeType,
  isLikelyImagePath,
  isLikelyTextMimeType,
  isLikelyVideoPath,
  parseContainerFsListOutput,
  sortFsEntries,
  type ContainerFsEntry,
} from './filesystem-media';
import { DroneChatBroadcaster } from './drone-chat-broadcaster';
import { DroneRegistryBroadcaster, type DroneRegistrySnapshot } from './drone-registry-broadcaster';
import { createTerminalWebSocketServer } from './terminal-websocket-server';
import {
  createTerminalWebSocketUpgradeHandler,
  resolveDroneOrRejectUpgrade,
} from './terminal-websocket-upgrade';
import { CompanionRuntime } from './companion/companion-runtime';
import { CompanionWorkspaceService } from './companion/companion-workspaces';
import { registerRecordingRoutes } from './recordings/registerRecordingRoutes';
import { registerCompanionRoutes } from './companion/companion-routes';
import { registerReflexRoutes } from './reflex/reflex-routes';
import { registerEntityRoutes } from './entity/entity-routes';
import { AgentChatWorkspaces } from './assistant/chat-agent-workspaces';
import { subscribeDaemonTreeEvents } from './daemon-file-events';
import { watchWorkspaceFiles } from '../workspace-file-watch';
import type { WorkspaceSubscriptionLocation } from './subscriptions/workspace-file-subscription';
import { parseWorkspaceSubscriptionConfig } from './subscriptions/workspace-file-subscription';
import { registerChatWorkspaceRoutes } from './routes/chat-workspace-routes';
import { registerRepoWorktreeRoutes } from './routes/repo-worktree-routes';
import { RepoWorktrees, type DroneRepoGit } from './repo-worktrees';
import { registerUserWorkspaceRoutes } from './routes/user-workspace-routes';
import { registerCanvasTopicRoutes } from './routes/canvas-topic-routes';
import { canvasTopics } from './canvas-topics';
import { userWorkspaces } from './user-workspaces';
import { setUpTopics } from './topics/topic-setup';
import { setUpIssues } from './issues/issue-setup';
import { createChangeRequestHomeKeeper } from './change-requests/change-request-home-access';
import { changeRequestHomes } from './change-requests/change-request-homes';
import type { IssueService } from './issues/issue-service';
import { appendBranchHistory, chatBranches } from './topics/topic-branches';
import { chatHomes } from './chat-homes';
import { registerFolderWorkspace, resolveFolderWorkspace } from './folder-workspaces';
import { createCompanionWebSocketServer } from './companion/companion-websocket-server';
import { createFileRevisionWatcher } from './file-revision-watch';
import { createWorkspaceEventsWebSocketServer } from './workspace-events-websocket-server';
import { CompanionTelemetryService } from './companion/companion-telemetry';
import { createCompanionCapability } from './device-mesh/companion-capability';
import { CompanionMirrorService } from './companion/CompanionMirrorService';
import { registerAssistantRoutes } from './routes/assistant-routes';
import { registerDesktopEventRoutes } from './routes/desktop-event-routes';
import { registerAgentRunDiffRoutes } from './routes/agent-run-diff-routes';
import { NativeChatLifecycle } from './assistant/native-chat-lifecycle';
import { buildNativeModelCatalog } from './assistant/native-model-catalog';
import { registerNativeChatRoutes } from './routes/native-chat-routes';
import { registerChatQuestionRoutes } from './routes/chat-question-routes';
import { registerClaudeBackgroundTaskRoutes } from './routes/claude-background-task-routes';
import { registerCatalogRoutes } from './routes/catalog-routes';
import { createChatRouteHandler } from './routes/chat-routes';
import { createDroneLifecycleRouteHandler } from './routes/drone-lifecycle-routes';
import { createDroneProvisioningRouteHandler } from './routes/drone-provisioning-routes';
import { createEditorRouteHandler } from './routes/editor-routes';
import { createFilesystemRouteHandler } from './routes/filesystem-routes';
import { createLocalCheckoutRouteHandler } from './routes/local-checkout-routes';
import { registerFleetRoutes } from './routes/fleet-routes';
import { registerGroupRoutes } from './routes/group-routes';
import { registerMessageRoutes } from './routes/message-routes';
import { registerNextActionsRoutes } from './next-actions/next-actions-routes';
import { registerOperationalRoutes } from './routes/operational-routes';
import { registerResourceSubscriptionRoutes } from './routes/resource-subscription-routes';
import { registerGlobalShortcutRoutes } from './routes/global-shortcut-routes';
import { createRepositoryRouteHandler } from './routes/repository-operation-routes';
import { registerRepositoryRoutes } from './routes/repository-routes';
import { registerWindowLayoutPresetRoutes } from './routes/window-layout-preset-routes';
import { registerSettingsRoutes } from './routes/settings-routes';
import { registerSidebarRoutes } from './routes/sidebar-routes';
import { registerSystemRoutes } from './routes/system-routes';
import { createTerminalRouteHandler } from './routes/terminal-routes';
import { registerWhiteboardRoutes } from './routes/whiteboard-routes';
import { GlobalShortcutService } from './global-shortcut-service';
import { LocalCheckoutService } from './local-checkout-service';
import { readLocalCheckoutState, writeLocalCheckoutState } from './local-checkout-store';
import {
  createResourceSubscriptionDeliveryAuthorizer,
  createCustomEventHistorySourceReader,
} from './subscriptions/create-resource-subscription-delivery-authorizer';
import { ResourceSubscriptionRepository } from './subscriptions/resource-subscription-repository';
import { ResourceSubscriptionService } from './subscriptions/resource-subscription-service';
import { ChannelRepository } from './channels/channel-repository';
import { channelMessagePreviewText } from './channels/channel-model';
import { UserWorkspaceFiles } from './message-files/user-workspace-files';
import { MessageLinkService, MessageLinkStore } from './message-files/message-link-store';
import { setMessageLinkForgetter, setMessageLinkRecorder } from './message-files/message-link-hooks';
import { setChatMentionHooks } from './mentions/chat-mention-hooks';
import { registerMessageLinkRoutes } from './message-files/message-link-routes';
import { readAgentAttachments } from './message-files/agent-attachments';
import { saveFilesIntoHome } from './message-files/home-files';
import { ChannelService } from './channels/channel-service';
import { registerChannelRoutes } from './channels/channel-routes';
import { registerChangeRequestFeature } from './change-requests/register-change-request-feature';
import { registerChangeRequestAgentFeature } from './change-requests/agents/register-change-request-agent-feature';
import { sweepCodexContainerAuth } from './codex-container-auth';
import {
  CHANGE_REQUEST_AGENT_REPLY_EVENTS,
  CHANGE_REQUEST_AGENT_REPLY_INTENT,
  CHANGE_REQUEST_AUTHOR_EVENTS,
  CHANGE_REQUEST_AUTHOR_SUBSCRIPTION_INTENT,
} from './change-requests/change-request-author-subscription';
import { getChangeRequestRepository } from './change-requests/change-request-repository';
import { partitionWorkflowChatEntries } from './workflows/workflow-chat-metadata';
import { workflowChildDroneMetadata } from './workflows/workflow-child-drone-metadata';
import { changeRequestAgentDroneMetadata } from './change-requests/agents/change-request-agent-drone-metadata';
import { registerWorkflowFeature } from './workflows/workflow-feature';
import { DroneHubMcpHttpTransport } from './mcp-http-transport';
import { createHubApplication } from './application/create-hub-application';
import { isUngroupedGroupName } from './application/group-name';
import type { HubApplicationEvent } from './application/hub-application-events';
import { createSidebarCommandService } from './sidebar-command-service';
import {
  assertContainerDroneRuntimePayloadReady,
  assertDroneDaemonRuntimeReady,
  launchHostDroneDaemon,
  resolveContainerDroneRuntimePayloadDir,
  resolveDroneDaemonRuntimeDir,
} from './drone-daemon-runtime';
import { hubChatSessionName } from './terminal-open';
import {
  buildChatAttachmentsDirectory,
  buildChatImageAttachmentRefs,
  configureChatAttachmentUploads,
  copyChatAttachmentsToContainer,
  inlineChatAttachments,
  normalizeChatImageAttachments,
  promptWithImageAttachments,
  readChatAttachmentsFromRefs,
  type ChatImageAttachment,
  type ChatImageAttachmentRef,
} from './chat-attachments';
import {
  droneRepoBaseSha,
  droneRepoChangesSummary,
  droneRepoCommitDetails,
  droneRepoCommitDiffForPath,
  droneRepoCommitList,
  droneRepoDiffForPath,
  droneRepoPullChangesSummary,
  droneRepoPullDiffForPath,
  createDroneDaemonGitRunner,
  createDroneDaemonWorktreeHasher,
  nameStatusCharToType,
  runGitInDrone,
  runGitInDroneOrThrow,
  type RepoPullChangeEntry,
} from './drone-repo';
import {
  resolveLanguageDefinition,
  resolveLanguageReferences,
  LanguageServiceError,
} from './language-service';
import {
  closeGithubPullRequestForRepoRoot,
  getGithubPullRequestCommitForRepoRoot,
  githubApiRequest,
  resolveGithubToken,
  inspectGithubAuthStatus,
  inspectGithubRepoForRepoRoot,
  isGithubPullRequestError,
  listGithubPullRequestChangesForRepoRoot,
  listGithubPullRequestCommitsForRepoRoot,
  listGithubPullRequestsForRepoRoot,
  mergeGithubPullRequestForRepoRoot,
  normalizeGithubPullRequestListState,
  normalizeGithubPullRequestMergeMethod,
} from './github-pull-requests';
import {
  trashRetentionMs,
  cancelCodexLogin,
  clearStoredProviderApiKey,
  codexLoginStatus,
  collectProviderApiKeyDiagnostics,
  FILESYSTEM_UPLOAD_MAX_BYTES_MAX,
  FILESYSTEM_UPLOAD_MAX_BYTES_MIN,
  UiPreferencesSettingsConflictError,
  UiPreferencesSettingsValidationError,
  hubLog,
  loadHubEnv,
  parseTrashRetentionId,
  parseTrashRuntimePolicy,
  parseFilesystemUploadMaxBytes,
  parseDroneDeleteMode,
  parseLlmProvider,
  providerDisplayName,
  providerKeySettingsResponse,
  resolveDeleteActionSettingsResponse,
  resolveEffectiveFilesystemSettings,
  resolveEffectiveDeleteActionSettings,
  resolveEffectiveLlmProvider,
  resolveFilesystemSettingsResponse,
  resolveEffectiveProviderApiKeySettings,
  resolveNameSuggestionLlmSettings,
  resolveExaApiKeySettings,
  resolveEffectiveSpeechSettings,
  resolveGroqApiKeySettings,
  resolveLlmSettingsResponse,
  resolveSpeechSettingsResponse,
  resolveVoiceInputSettingsResponse,
  resolveUserContextSettingsResponse,
  startCodexLogin,
  upsertStoredDeleteActionSettings,
  upsertStoredFilesystemSettings,
  upsertStoredSpeechSettings,
  upsertStoredVoiceInputSettings,
  upsertStoredLlmProvider,
  upsertStoredProviderApiKey,
  updateStoredUserTimeZone,
  type LlmProviderId,
  type StoredApiKeyProviderId,
  type UiPreferencesSettings,
  resolveEffectiveVoiceInputSettings,
} from './hub-settings';
import {
  createSkill,
  deleteSkillRecord,
  getSkillById,
  listSkills,
  renderSkillProjectionPackages,
  syncSkillLibraryToContainerTargets,
  syncSkillLibraryToHostTargets,
  type SkillProjectionTarget,
  updateSkillRecord,
} from './skills';
import {
  createMcpServer,
  deleteMcpServerRecord,
  getMcpServerById,
  listCanonicalMcpServersForRead,
  listMcpServers,
  renderMcpProjection,
  type McpServerRecord,
  syncMcpServersToContainerTargets,
  syncMcpServersToHostTargets,
  type McpProjectionTarget,
  updateMcpServerRecord,
} from './mcp-servers';
import { createManagedDroneStateSyncService } from './managed-drone-state-sync';
import {
  createChatMcpAccessToken,
  createMcpAccessToken,
  ensureHostMcpAccessToken,
  getMcpAccessTokenById,
  listMcpAccessTokens,
  regenerateMcpAccessToken,
  revokeMcpAccessToken,
  revokeMcpAccessTokensForDrone,
} from './mcp-tokens';
import {
  isDroneHubMcpServer,
  projectMcpServerForManagedChats,
} from './mcp-managed-chat-projection';
import {
  importSkillFromSource,
  listSkillSourceCandidates,
  listSkillSources,
  previewSkillFromSource,
} from './skill-sources';
import {
  fleetActorConfig,
  fleetActorPayload,
  fleetDescendantIdsForActor,
  setFleetActorConfig,
} from './fleet-helpers';
import { pruneMissingRegistryDrones } from './stale-registry-prune';
import {
  applyDroneDisplayNameAcrossLifecycleEntries,
  findDroneEntryByIdentity,
  findDroneIdByRef,
  findDroneLifecycleEntriesByIdentity,
  normalizeDroneIdentity,
  resolveStableDroneOrPendingIdFromRef,
} from './drone-lifecycle-registry';
import {
  deleteCanonicalDroneLifecycleBatch,
  deleteCanonicalDroneLifecycle,
  listCanonicalDroneLifecycleForRead,
  resolveDroneContainerNameByIdentity,
  resolveDroneFromRegistryRef,
  resolveDroneNameByIdentity,
  resolveCanonicalDroneOrPendingForReadRef,
  resolveDroneOrPendingForReadRef,
  setDroneHubMetaByIdentity,
  upsertCanonicalDroneLifecycle,
  upsertCanonicalDroneLifecycleBatch,
  type ResolvedDrone,
  type ResolvedOrPendingDrone,
} from './drone-lifecycle-service';
import { permanentlyDeleteCanonicalDrone } from './drone-deletion-service';
import {
  readCanonicalActiveDroneModel,
  readCanonicalChatActivityModel,
  readCanonicalDroneLifecycleModel,
  readCanonicalDroneSummaryModel,
} from './canonical-drone-read-model';
import { RevisionedSingleFlightCache } from './revisioned-single-flight-cache';
import {
  commitDroneMetadataPatch,
  renameDroneDisplayName,
  setDroneEnvironmentMetadata,
  updateDroneFleetMetadata,
} from './drone-metadata-commands';
import { createRenameDroneCommand } from './drone-rename-command';
import {
  createPendingDroneStateHelpers,
  hasQueuedPromptWithId,
  type PendingPhase,
} from './drone-pending-state';
import { createDronePendingPromptStore, type PendingPrompt } from './drone-pending-prompts';
import { createDroneProvisioningController } from './drone-provisioning';
import { createDroneRuntime, importContainerDroneRuntime } from './drone-runtime-creation-service';
import { createDockerSnapshotRuntime } from './docker-snapshot-runtime';
import { createDroneStatusRuntime } from './drone-status-runtime';
import { startHubHttpTransport } from './hub-http-transport';
import { observeHubHttpRequest, startHubStallMonitor } from './hub-performance-diagnostics';
import { hubChangeEvents } from './hub-change-events';
import { dispatchChatOutboxProjection } from './hub-outbox-projection-dispatch';
import {
  createNativeChatRuntimePort,
  createResourceSubscriptionRuntimePort,
} from './hub-runtime-ports';
import { createDroneLifecycleRuntime } from './drone-lifecycle-runtime';
import { createFilesystemRuntime } from './filesystem-runtime';
import {
  isDraftChatEntry,
  isDraftDroneEntry,
  resolveChatCloneSources,
  resolveChatCreators,
  resolveChatCreatedAt,
  resolveChatIds,
  resolveChatWorktrees,
  summarizeDroneActivity,
} from './drone-summary-helpers';
import { mergeNativeBusyChatNames } from './native-drone-summary';
import { saveAssistantArtifactUploads, validateAssistantPromptImages } from './assistant-artifacts';

const HUB_API_LOADED_AT = new Date().toISOString();
const HUB_API_BUILD_ID = crypto.randomBytes(6).toString('hex');
const requireForHub = createRequire(__filename);

async function updateRegistry<T>(
  mutator: (reg: any) => T | Promise<T>,
  opts?: { timeoutMs?: number; staleAfterMs?: number },
): Promise<T> {
  const result = await updateHostRegistry(mutator as any, opts as any);
  hubChangeEvents.emitRegistryWrite();
  return result as T;
}

const HUB_SETTINGS_LOG_DEFAULT_TAIL_LINES = 600;
const HUB_SETTINGS_LOG_MAX_TAIL_LINES = 5000;
const HUB_SETTINGS_LOG_DEFAULT_MAX_BYTES = 200_000;
const HUB_SETTINGS_LOG_MAX_BYTES = 1_000_000;

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return Math.floor(n);
}

function normalizeApiKey(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

type RepoBranchSourceMode = 'host' | 'remote';

function parseRepoBranchSourceMode(raw: unknown): RepoBranchSourceMode {
  if (raw == null) return 'host';
  const value = String(raw).trim().toLowerCase();
  if (!value || value === 'host' || value === 'host-branch' || value === 'current-branch')
    return 'host';
  if (value === 'remote' || value === 'remote-branch') return 'remote';
  throw new Error('invalid repoBranchSource (expected host|remote)');
}

function parseRemoteBranchName(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/^refs\/remotes\//, '')
    .replace(/^remotes\//, '');
}

function comparableBranchRefCandidates(raw: unknown): string[] {
  const value = String(raw ?? '').trim();
  if (!value) return [];
  const out = new Set<string>();
  const push = (nextRaw: unknown) => {
    const next = String(nextRaw ?? '').trim();
    if (next) out.add(next);
  };
  push(value);
  const normalized = value
    .replace(/^refs\/heads\//, '')
    .replace(/^refs\/remotes\//, '')
    .replace(/^remotes\//, '');
  push(normalized);
  const firstSlash = normalized.indexOf('/');
  if (firstSlash > 0) push(normalized.slice(firstSlash + 1));
  return Array.from(out);
}

function repoBaseRefMatchesCurrentHostBranch(
  baseRefRaw: unknown,
  currentHostBranchRaw: unknown,
): boolean {
  const baseRefCandidates = comparableBranchRefCandidates(baseRefRaw);
  const currentHostCandidates = comparableBranchRefCandidates(currentHostBranchRaw);
  if (baseRefCandidates.length === 0 || currentHostCandidates.length === 0) return false;
  return currentHostCandidates.some((candidate) => baseRefCandidates.includes(candidate));
}

function parseCreateRuntime(raw: unknown): DroneRuntime {
  if (raw == null) return 'container';
  const value = String(raw).trim().toLowerCase();
  if (!value) return 'container';
  if (value === 'container' || value === 'host') return value;
  throw new Error('invalid runtime (expected container|host)');
}

function parseDraftFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (raw == null) return false;
  const value = String(raw).trim().toLowerCase();
  return (
    value === '1' || value === 'true' || value === 'yes' || value === 'on' || value === 'draft'
  );
}

function parsePersistVolume(raw: unknown): boolean | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'boolean') return raw;
  throw new Error('invalid persistVolume (expected boolean)');
}

async function readLogTail(
  logPath: string,
  opts: {
    tailLines: number;
    maxBytes: number;
  },
): Promise<{
  logPath: string;
  text: string;
  truncated: boolean;
  fileSize: number;
  bytesRead: number;
  updatedAt: string | null;
}> {
  let fileSize = 0;
  let updatedAt: string | null = null;
  try {
    const st = await fs.stat(logPath);
    fileSize = Number.isFinite(st.size) && st.size > 0 ? Math.floor(st.size) : 0;
    updatedAt = st.mtime ? st.mtime.toISOString() : null;
  } catch (error: any) {
    const code = String(error?.code ?? '');
    if (code === 'ENOENT') {
      return { logPath, text: '', truncated: false, fileSize: 0, bytesRead: 0, updatedAt: null };
    }
    throw error;
  }

  if (fileSize <= 0) {
    return { logPath, text: '', truncated: false, fileSize: 0, bytesRead: 0, updatedAt };
  }

  const maxBytes = clampInt(opts.maxBytes, 1, HUB_SETTINGS_LOG_MAX_BYTES);
  const start = Math.max(0, fileSize - maxBytes);
  const readLen = Math.max(1, fileSize - start);
  const fh = await fs.open(logPath, 'r');

  let bytesRead = 0;
  let text = '';
  try {
    const buf = Buffer.alloc(readLen);
    const out = await fh.read(buf, 0, readLen, start);
    bytesRead = out.bytesRead;
    text = buf.subarray(0, bytesRead).toString('utf8').replace(/\r\n/g, '\n');
  } finally {
    await fh.close();
  }

  let truncated = start > 0;
  if (start > 0) {
    // We likely started mid-line; drop the partial first line for cleaner output.
    const nl = text.indexOf('\n');
    if (nl >= 0) text = text.slice(nl + 1);
  }

  const tailLines = clampInt(opts.tailLines, 1, HUB_SETTINGS_LOG_MAX_TAIL_LINES);
  const lines = text.split('\n');
  if (lines.length > tailLines) {
    text = lines.slice(-tailLines).join('\n');
    truncated = true;
  }

  return {
    logPath,
    text,
    truncated,
    fileSize,
    bytesRead,
    updatedAt,
  };
}

async function readHubLogTail(opts: { tailLines: number; maxBytes: number }) {
  return await readLogTail(droneRootPath('hub.log'), opts);
}

function stableResponseFingerprint(value: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(value ?? null), 'utf8')
    .digest('base64url');
}

function jsonWithEtag(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  body: any,
) {
  const data = JSON.stringify(body, null, 2);
  const etag = `"sha256-${crypto.createHash('sha256').update(data).digest('base64url')}"`;
  res.setHeader('etag', etag);
  res.setHeader('cache-control', 'no-store');
  if (status === 200) {
    const ifNoneMatch = String(req.headers['if-none-match'] ?? '');
    const requestedEtags = ifNoneMatch.split(',').map((item) => item.trim());
    if (requestedEtags.includes(etag) || requestedEtags.includes('*')) {
      res.statusCode = 304;
      res.end();
      return;
    }
  }
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(data);
}

function jsonWithKnownEtag(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  body: any,
  etag: string,
) {
  const safeEtag = etag.startsWith('"') ? etag : `"${etag.replace(/"/g, '')}"`;
  res.setHeader('etag', safeEtag);
  res.setHeader('cache-control', 'no-store');
  if (status === 200) {
    const ifNoneMatch = String(req.headers['if-none-match'] ?? '');
    const requestedEtags = ifNoneMatch.split(',').map((item) => item.trim());
    if (requestedEtags.includes(safeEtag) || requestedEtags.includes('*')) {
      res.statusCode = 304;
      res.end();
      return;
    }
  }
  const data = JSON.stringify(body, null, 2);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(data);
}

function createRequestTimer() {
  const start = process.hrtime.bigint();
  let last = start;
  const items: Array<{ name: string; dur: number }> = [];
  return {
    record(name: string, durationMs: number) {
      items.push({ name, dur: Math.max(0, durationMs) });
    },
    mark(name: string) {
      const now = process.hrtime.bigint();
      items.push({ name, dur: Number(now - last) / 1_000_000 });
      last = now;
    },
    total(): number {
      return Number(process.hrtime.bigint() - start) / 1_000_000;
    },
    snapshot() {
      return {
        totalMs: Math.round((Number(process.hrtime.bigint() - start) / 1_000_000) * 10) / 10,
        phases: items.map((item) => ({
          name: item.name,
          durationMs: Math.round(Math.max(0, item.dur) * 10) / 10,
        })),
      };
    },
    setHeader(res: http.ServerResponse) {
      if (res.headersSent || items.length === 0) return;
      const total = Number(process.hrtime.bigint() - start) / 1_000_000;
      const header = [
        ...items.map((item) => `${item.name};dur=${Math.max(0, item.dur).toFixed(1)}`),
        `total;dur=${Math.max(0, total).toFixed(1)}`,
      ].join(', ');
      res.setHeader('server-timing', header);
    },
  };
}

function logSlowHubRequest(
  label: string,
  timer: ReturnType<typeof createRequestTimer>,
  meta?: Record<string, unknown>,
) {
  const totalMs = timer.total();
  if (totalMs < 250) return;
  const timing = timer.snapshot();
  hubLog('warn', `slow ${label} request`, {
    ...(meta ?? {}),
    durationMs: Math.round(totalMs),
    timing,
    phases: timing.phases,
    ...(hubMemoryDiagnosticsEnabled() ? { memory: captureHubProcessMemory() } : {}),
  });
}

async function readManagedHubStateAtRoot(rootDir: string): Promise<ManagedHubState> {
  const statePath = path.join(rootDir, 'hub.json');
  const raw = await fs.readFile(statePath, 'utf8');
  const parsed: any = JSON.parse(raw);
  const pid = Number(parsed?.pid);
  const apiPort = Number(parsed?.apiPort);
  const uiPort = Number(parsed?.uiPort);
  if (!parsed || typeof parsed !== 'object' || Number(parsed.version) !== 1) {
    throw new Error(`invalid hub state at ${statePath}`);
  }
  if (!Number.isFinite(pid) || !Number.isFinite(apiPort) || !Number.isFinite(uiPort)) {
    throw new Error(`invalid hub state at ${statePath}`);
  }
  return {
    version: 1,
    pid,
    apiHost: typeof parsed.apiHost === 'string' ? parsed.apiHost : '127.0.0.1',
    apiPort,
    uiPort,
    containerMcp: parseManagedHubContainerMcpState(parsed.containerMcp),
    startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : new Date().toISOString(),
    logPath: typeof parsed.logPath === 'string' ? parsed.logPath : path.join(rootDir, 'hub.log'),
    buildId:
      typeof parsed.buildId === 'string' && parsed.buildId.trim() ? parsed.buildId.trim() : null,
    launchEnv: parsed.launchEnv ?? null,
  };
}

function parseManagedHubContainerMcpState(raw: unknown): ManagedHubState['containerMcp'] {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as any;
  const host = typeof value.host === 'string' ? value.host.trim() : '';
  const port = Number(value.port);
  const url = typeof value.url === 'string' ? value.url.trim() : '';
  if (!host || !Number.isFinite(port) || port <= 0 || !url) return null;
  return { host, port: Math.floor(port), url };
}

function profileSettingsErrorStatus(error: unknown): number {
  const message = String((error as any)?.message ?? error ?? '').trim();
  if (/invalid profile name/i.test(message)) return 400;
  if (
    /unknown profile/i.test(message) ||
    /cannot delete active profile/i.test(message) ||
    /already exists/i.test(message)
  ) {
    return 409;
  }
  return 500;
}

function shellQuoteForCheck(raw: string): string {
  return `'${String(raw ?? '').replace(/'/g, `'\\''`)}'`;
}

async function checkHostCommand(
  command: string,
): Promise<{ available: boolean; detail: string | null }> {
  const result = await runHostCommand(
    'bash',
    ['-lc', `command -v ${shellQuoteForCheck(command)} >/dev/null 2>&1`],
    { timeoutMs: 3_000 },
  );
  if (result.code === 0) return { available: true, detail: null };
  return { available: false, detail: `${command} is not on PATH` };
}

function githubAuthDetail(auth: Awaited<ReturnType<typeof inspectGithubAuthStatus>>): string {
  if (auth.tokenSource === 'environment') {
    return `GitHub auth is available from ${auth.tokenEnvKey ?? 'environment'}.`;
  }
  if (auth.tokenSource === 'gh') {
    return 'GitHub auth is available from host gh auth.';
  }
  if (auth.ghCliInstalled) {
    return 'Host gh is installed but not authenticated. Run gh auth login or set DRONE_HUB_GITHUB_TOKEN / GITHUB_TOKEN / GH_TOKEN.';
  }
  return 'Set DRONE_HUB_GITHUB_TOKEN / GITHUB_TOKEN / GH_TOKEN, or install and authenticate host gh.';
}

async function resolveGithubSettingsResponse(): Promise<any> {
  const auth = await inspectGithubAuthStatus();
  return {
    ok: true,
    github: {
      pullRequestTransport: 'github-api',
      authReady: auth.tokenAvailable,
      authSource: auth.tokenSource,
      authEnvKey: auth.tokenEnvKey,
      authDetail: githubAuthDetail(auth),
      ghCliInstalled: auth.ghCliInstalled,
      ghCliAuthenticated: auth.ghCliAuthenticated,
      ghCliPath: auth.ghCliPath,
      ghCliVersion: auth.ghCliVersion,
    },
  };
}

async function resolveSetupStatusResponse(): Promise<any> {
  await ensureDefaultProfileForFirstRun();
  const setupState = await ensureHubSetupState();
  const profileState = await listProfilesState();
  const setupScope = resolveHubSetupScopeKey(profileState.activeProfile);
  const welcomeDismissedAt = setupState.welcomeDismissedAtByScope[setupScope] ?? null;
  const droneCount = await countSetupDrones();
  const repoCount = (await listCanonicalRepositories()).length;
  const llmSettings = await resolveLlmSettingsResponse();
  const activeProvider = llmSettings.provider.selected;
  const activeProviderSettings = llmSettings[activeProvider];
  const dockerCommand = await checkHostCommand('docker');
  let dockerStatus: { status: 'ready' | 'missing' | 'warning'; detail: string | null } = {
    status: dockerCommand.available ? 'ready' : 'missing',
    detail: dockerCommand.detail,
  };
  if (dockerCommand.available) {
    const info = await runHostCommand('docker', ['info'], { timeoutMs: 10_000 });
    if (info.code !== 0) {
      const detail = String(
        info.stderr || info.stdout || 'docker is installed but unavailable',
      ).trim();
      dockerStatus = { status: 'warning', detail: detail || 'docker is installed but unavailable' };
    }
  }
  const tmuxCommand = await checkHostCommand('tmux');
  const githubSettings = await resolveGithubSettingsResponse();
  const hasBaseImage = await new BaseConfigManager().hasBase();
  const dependencies = [
    {
      id: 'docker',
      label: 'Docker',
      status: dockerStatus.status,
      blocking: dockerStatus.status !== 'ready',
      requiredFor: 'container drones',
      detail:
        dockerStatus.detail ??
        (dockerStatus.status === 'ready'
          ? 'Docker daemon is reachable.'
          : 'Docker is required for container drones.'),
    },
    {
      id: 'tmux',
      label: 'tmux',
      status: tmuxCommand.available ? 'ready' : 'warning',
      blocking: false,
      requiredFor: 'host-runtime drones',
      detail: tmuxCommand.available
        ? 'Host-runtime drones can launch local daemons.'
        : 'Install tmux if you plan to use host-runtime drones.',
    },
    {
      id: 'github',
      label: 'GitHub auth',
      status: githubSettings.github.authReady ? 'ready' : 'warning',
      blocking: false,
      requiredFor: 'pull request actions',
      detail: githubSettings.github.authDetail,
    },
    {
      id: 'llm',
      label: 'LLM provider',
      status: activeProviderSettings.hasKey ? 'ready' : 'warning',
      blocking: !activeProviderSettings.hasKey,
      requiredFor: 'agent chats',
      detail: activeProviderSettings.hasKey
        ? `${providerDisplayName(activeProvider)} is configured.`
        : activeProvider === 'codex'
          ? 'Run Codex CLI login on the Hub host before sending prompts.'
          : `Configure a ${providerDisplayName(activeProvider)} key before sending prompts.`,
    },
    {
      id: 'base-image',
      label: 'Base image',
      status: hasBaseImage ? 'ready' : 'warning',
      blocking: false,
      requiredFor: 'faster container setup',
      detail: hasBaseImage
        ? 'A DVM base image is configured for this profile.'
        : 'Optional: set a base image to speed up future container creation.',
    },
  ];
  const hasBlockingDependency = dependencies.some(
    (item) => item.blocking && item.status !== 'ready',
  );
  const isFreshProfile = droneCount === 0 && repoCount === 0;
  return {
    ok: true,
    firstHubStartedAt: setupState.firstHubStartedAt,
    welcomeDismissedAt,
    shouldShowWelcome: !welcomeDismissedAt && (hasBlockingDependency || isFreshProfile),
    activeProfile: profileState.activeProfile,
    mode: profileState.mode,
    profile: {
      activeProfile: profileState.activeProfile,
      droneCount,
      repoCount,
      isFresh: isFreshProfile,
      droneDataDir: profileState.droneDataDir,
      dvmDataDir: profileState.dvmDataDir,
    },
    dependencies,
  };
}

type DroneContainerContext = {
  registryDroneName: string;
  containerName: string;
  droneEntry: any;
  droneId: string | null;
};

async function resolveDroneContainerContext(opts: {
  requestedDroneName: string;
  droneEntry: any;
}): Promise<DroneContainerContext> {
  const requestedDroneName = String(opts.requestedDroneName ?? '').trim();
  const seedEntry = opts.droneEntry;
  const seedId = normalizeDroneIdentity(seedEntry?.id) || null;

  let registryDroneName = requestedDroneName;
  let containerName =
    String(seedEntry?.containerName ?? seedEntry?.name ?? requestedDroneName).trim() ||
    requestedDroneName;
  let droneEntry = seedEntry;

  if (seedId) {
    const canonical = !(globalThis as any).Bun
      ? await resolveCanonicalDroneOrPendingForReadRef(seedId)
      : null;
    if (canonical?.kind === 'real') {
      registryDroneName = canonical.id;
      droneEntry = canonical.drone;
      const resolvedContainerName = String(
        canonical.drone?.containerName ?? canonical.drone?.name ?? canonical.id,
      ).trim();
      if (resolvedContainerName) containerName = resolvedContainerName;
    } else if ((globalThis as any).Bun) {
      const regLatest: any = await loadRegistry();
      const found = findDroneEntryByIdentity(regLatest, seedId);
      if (found) {
        registryDroneName = String(found.key ?? requestedDroneName).trim() || requestedDroneName;
        droneEntry = found.entry ?? droneEntry;
        const resolvedContainerName = String(
          (found.entry as any)?.containerName ?? (found.entry as any)?.name ?? found.key ?? '',
        ).trim();
        if (resolvedContainerName) containerName = resolvedContainerName;
      }
    }
  }

  return { registryDroneName, containerName, droneEntry, droneId: seedId };
}

async function withLockedDroneContainer<T>(
  opts: { requestedDroneName: string; droneEntry: any; onTiming?: (phase: string, started: number) => void },
  fn: (ctx: DroneContainerContext) => Promise<T>,
): Promise<T> {
  const requestedDroneName = String(opts.requestedDroneName ?? '').trim();
  const seedEntry = opts.droneEntry;
  const seedId = normalizeDroneIdentity(seedEntry?.id) || null;
  const lockKey = seedId
    ? `drone:${seedId}`
    : `drone-name:${String(seedEntry?.containerName ?? seedEntry?.name ?? requestedDroneName)}`;

  const started = opts.onTiming ? performance.now() : 0;
  return await withDroneOpLock(lockKey, async () => {
    opts.onTiming?.('container-lock-wait', started);
    const resolving = opts.onTiming ? performance.now() : 0;
    let context: DroneContainerContext;
    try { context = await resolveDroneContainerContext(opts); }
    finally { opts.onTiming?.('container-context', resolving); }
    return await fn(context);
  });
}

async function withReadonlyDroneContainer<T>(
  opts: { requestedDroneName: string; droneEntry: any },
  fn: (ctx: DroneContainerContext) => Promise<T>,
): Promise<T> {
  // Read-only Docker exec/copy operations should not wait behind long chat,
  // provisioning, or mutation work. A concurrent rename/delete will surface as
  // a normal Docker missing-container error, which callers already handle.
  return await fn(await resolveDroneContainerContext(opts));
}

function lockedDroneContainerSortKey(opts: {
  requestedDroneName: string;
  droneEntry: any;
}): string {
  const requestedDroneName = String(opts.requestedDroneName ?? '').trim();
  const seedEntry = opts.droneEntry;
  const seedId = normalizeDroneIdentity(seedEntry?.id) || null;
  if (seedId) return `drone:${seedId}`;
  return `drone-name:${String(seedEntry?.containerName ?? seedEntry?.name ?? requestedDroneName).trim() || requestedDroneName}`;
}

async function withLockedDroneContainers<T>(
  sourceOpts: { requestedDroneName: string; droneEntry: any },
  targetOpts: { requestedDroneName: string; droneEntry: any },
  fn: (ctx: {
    source: {
      registryDroneName: string;
      containerName: string;
      droneEntry: any;
      droneId: string | null;
    };
    target: {
      registryDroneName: string;
      containerName: string;
      droneEntry: any;
      droneId: string | null;
    };
  }) => Promise<T>,
): Promise<T> {
  const sourceKey = lockedDroneContainerSortKey(sourceOpts);
  const targetKey = lockedDroneContainerSortKey(targetOpts);

  if (sourceKey === targetKey) {
    return await withLockedDroneContainer(sourceOpts, async (ctx) => {
      return await fn({ source: ctx, target: ctx });
    });
  }

  if (sourceKey.localeCompare(targetKey) <= 0) {
    return await withLockedDroneContainer(sourceOpts, async (source) => {
      return await withLockedDroneContainer(targetOpts, async (target) => {
        return await fn({ source, target });
      });
    });
  }

  return await withLockedDroneContainer(targetOpts, async (target) => {
    return await withLockedDroneContainer(sourceOpts, async (source) => {
      return await fn({ source, target });
    });
  });
}

function normalizeFleetAssignedRefsForSummary(
  regAny: any,
  actorIdRaw: unknown,
  assignedRaw: unknown,
): string[] {
  const actorId = normalizeDroneIdentity(actorIdRaw);
  if (!Array.isArray(assignedRaw)) return [];
  return Array.from(
    new Set(
      assignedRaw
        .map((item) => resolveStableDroneOrPendingIdFromRef(regAny, item))
        .filter((item): item is string => Boolean(item) && item !== actorId),
    ),
  );
}

async function resolveDroneOrRespond(
  res: http.ServerResponse,
  droneRef: string,
): Promise<ResolvedDrone | null> {
  const ref = String(droneRef ?? '').trim();
  if (!(globalThis as any).Bun) {
    const canonical = await resolveCanonicalDroneOrPendingForReadRef(ref);
    if (canonical?.kind === 'pending') {
      json(res, 409, { ok: false, error: `drone "${ref}" is still starting` });
      return null;
    }
    if (canonical?.kind === 'real') return { id: canonical.id, drone: canonical.drone };
    json(res, 404, { ok: false, error: `unknown drone: ${ref}` });
    return null;
  }
  return resolveDroneFromRegistryRef(ref, {
    onStillStarting: () => {
      json(res, 409, { ok: false, error: `drone "${ref}" is still starting` });
    },
    onUnknown: () => {
      json(res, 404, { ok: false, error: `unknown drone: ${ref}` });
    },
  });
}

function sortedEnvEntries(
  varsRaw: unknown,
  source: 'repo' | 'drone',
): Array<{ key: string; value: string; source: 'repo' | 'drone' }> {
  return Object.entries(normalizeEnvVarMap(varsRaw))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value, source }));
}

async function withCanonicalRepositories(registry?: any): Promise<any> {
  const regAny = registry ?? (await loadRegistry());
  return { ...regAny, repos: await canonicalRepositoriesMap() };
}

async function repoEnvironmentPayload(regAny: any, repoPathRaw: unknown) {
  const repo = await resolveCanonicalRepoEnvironmentConfig(regAny, repoPathRaw);
  return {
    ok: true as const,
    repoPath: repo.repoPath,
    label: repo.label,
    registered: repo.registered,
    autoApplyToNewContainerDrones: repo.autoApplyToNewContainerDrones,
    updatedAt: repo.updatedAt,
    vars: repo.vars,
    entries: sortedEnvEntries(repo.vars, 'repo'),
  };
}

async function defaultAgentsPayload(regAny: any) {
  const agents = await resolveCanonicalDefaultAgentsConfig(regAny);
  const files = await resolveCanonicalAgentsLibrary();
  return {
    ok: true as const,
    agents: {
      content: agents.content,
      enabled: agents.enabled,
      updatedAt: agents.updatedAt,
    },
    files: files.map(({ content: _content, ...file }) => file),
  };
}

function repoAgentsPayload(regAny: any, repoPathRaw: unknown) {
  const agents = resolveRepoAgentsConfig(regAny, repoPathRaw);
  return {
    ok: true as const,
    repoPath: agents.repoPath,
    label: agents.label,
    registered: agents.registered,
    mode: agents.mode,
    content: agents.content,
    updatedAt: agents.updatedAt,
    effectiveContent: agents.effectiveContent,
    effectiveSource: agents.effectiveSource,
  };
}

function droneEnvironmentPayload(
  regAny: any,
  opts: {
    id: string;
    kind: 'real' | 'pending';
    entry: any;
  },
) {
  const env = resolveDroneEnvironmentConfig(regAny, opts.entry);
  const disabledRepoKeys = [...env.disabledRepoKeys].sort((a, b) => a.localeCompare(b));
  const disabledSet = new Set(disabledRepoKeys);
  const availableRepoEntries = Object.entries(env.repo.vars)
    .filter(([key]) => disabledSet.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value, source: 'repo' as const }));
  const resolvedEntries = [
    ...Object.entries(env.repoVars)
      .filter(([key]) => !(key in env.vars))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value, source: 'repo' as const })),
    ...Object.entries(env.vars)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value, source: 'drone' as const })),
  ];
  return {
    ok: true as const,
    id: opts.id,
    kind: opts.kind,
    name: String(opts.entry?.name ?? opts.id).trim() || opts.id,
    runtime: normalizeDroneRuntime((opts.entry as any)?.runtime),
    repoPath: String(opts.entry?.repoPath ?? '').trim(),
    repoLabel: env.repo.label,
    repoRegistered: env.repo.registered,
    repoVars: env.repo.vars,
    repoEntries: sortedEnvEntries(env.repo.vars, 'repo'),
    useRepoVars: env.useRepoVars,
    disabledRepoKeys,
    excludedRepoEntries: availableRepoEntries,
    vars: env.vars,
    customEntries: sortedEnvEntries(env.vars, 'drone'),
    resolvedVars: env.resolvedVars,
    resolvedEntries,
    updatedAt: env.updatedAt,
    repoUpdatedAt: env.repo.updatedAt,
    autoApplyToNewContainerDrones: env.repo.autoApplyToNewContainerDrones,
  };
}

function fleetError(message: string, status: number = 400): Error & { status?: number } {
  const error = new Error(message) as Error & { status?: number };
  error.status = status;
  return error;
}

function isRepoAttachedDrone(drone: any): boolean {
  if (!drone || typeof drone !== 'object') return false;
  const explicit = (drone as any).repoAttached;
  if (typeof explicit === 'boolean') return explicit;
  return (
    Boolean(String((drone as any).repoPath ?? '').trim()) ||
    Boolean(String((drone as any).repo?.dest ?? '').trim()) ||
    Boolean(String((drone as any).repo?.seededAt ?? '').trim())
  );
}

function resourceSubscriptionChatIds(droneEntry: any): string[] {
  return [
    ...Object.values<any>(droneEntry?.chats ?? {}),
    ...Object.values<any>(droneEntry?.trashedChats ?? {}),
  ]
    .map((chatEntry) => String(chatEntry?.id ?? '').trim())
    .filter(Boolean);
}

function safeDroneRefSegment(raw: unknown, fallback = 'drone'): string {
  return (
    String(raw ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback
  );
}

function unsupportedHostCustomAgentError(): Error & { statusCode?: number } {
  const err = new Error('custom agents are not yet supported for host runtime') as Error & {
    statusCode?: number;
  };
  err.statusCode = 400;
  return err;
}

function assertChatAgentSupportedForDrone(
  drone: any,
  agent: ChatAgentConfig | null | undefined,
): void {
  if (droneRuntime(drone) === 'host' && agent?.kind === 'custom') {
    throw unsupportedHostCustomAgentError();
  }
}

function looksLikeEmptyBundleExportError(message: string): boolean {
  const raw = String(message ?? '');
  return /refusing to create empty bundle/i.test(raw);
}

function looksLikeBundleMissingPrerequisiteError(message: string): boolean {
  const raw = String(message ?? '');
  return /lacks these prerequisite commits|missing prerequisite commits|repository lacks.*prerequisite/i.test(
    raw,
  );
}

function looksLikeUnrelatedHistoriesError(message: string): boolean {
  const raw = String(message ?? '');
  return /refusing to merge unrelated histories/i.test(raw);
}

function parseShaFromText(raw: string): string | null {
  const m = String(raw ?? '').match(/\b[0-9a-f]{40}\b/i);
  return m ? m[0].toLowerCase() : null;
}

function parseMergeConflictFilesFromText(text: string): string[] {
  const raw = String(text ?? '');
  const out = new Set<string>();
  let m: RegExpExecArray | null = null;

  const patchFailedRe = /patch failed:\s+(.+?):\d+/gi;
  while ((m = patchFailedRe.exec(raw))) {
    const file = String(m[1] ?? '').trim();
    if (file) out.add(file);
  }

  const mergeConflictRe = /CONFLICT\s+\([^)]+\):\s+.*\s+in\s+(.+)$/gim;
  while ((m = mergeConflictRe.exec(raw))) {
    const file = String(m[1] ?? '').trim();
    if (file) out.add(file);
  }

  const doesNotApplyRe = /error:\s+(.+?):\s+patch does not apply$/gim;
  while ((m = doesNotApplyRe.exec(raw))) {
    const file = String(m[1] ?? '').trim();
    if (file) out.add(file);
  }

  return Array.from(out).sort((a, b) => a.localeCompare(b));
}

async function droneUnmergedFiles(opts: {
  containerName: string;
  repoPathInContainer: string;
}): Promise<string[]> {
  const r = await runGitInDrone({
    container: opts.containerName,
    repoPathInContainer: opts.repoPathInContainer,
    args: ['diff', '--name-only', '--diff-filter=U'],
  });
  if (r.code !== 0) return [];
  return String(r.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

async function exportFullHeadBundleFromDrone(opts: {
  containerName: string;
  repoPathInContainer: string;
  outDir: string;
  label?: string;
}): Promise<{ exportedPath: string }> {
  const repoPathInContainer = normalizeContainerPath(opts.repoPathInContainer || '/work/repo');
  const outDir = path.resolve(String(opts.outDir ?? ''));
  const safeLabel =
    String(opts.label || opts.containerName || 'drone')
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'drone';
  const runId = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const containerTmp = normalizeContainerPath(
    `/tmp/drone-hub/full-repo-exports/${safeLabel}-${runId}`,
  );
  const containerBundlePath = normalizeContainerPath(`${containerTmp}/changes.bundle`);
  const exportedPath = path.join(outDir, `bundle-full-${safeLabel}-${runId}.bundle`);

  await fs.mkdir(outDir, { recursive: true });

  const create = await dvmExec(opts.containerName, 'bash', [
    '-lc',
    [
      'set -euo pipefail',
      `rm -rf ${JSON.stringify(containerTmp)}`,
      `mkdir -p ${JSON.stringify(containerTmp)}`,
      `cd ${JSON.stringify(repoPathInContainer)}`,
      `git bundle create ${JSON.stringify(containerBundlePath)} HEAD`,
    ].join('\n'),
  ]);
  if (create.code !== 0) {
    const details = `${String(create.stderr ?? '')}\n${String(create.stdout ?? '')}`.trim();
    throw new Error(`Failed creating full source bundle.${details ? `\n\n${details}` : ''}`);
  }

  try {
    await dvmCopyFromContainer(opts.containerName, containerBundlePath, exportedPath);
  } finally {
    try {
      await dvmExec(opts.containerName, 'bash', [
        '-lc',
        `rm -rf ${JSON.stringify(containerTmp)} || true`,
      ]);
    } catch {
      // ignore cleanup failure
    }
  }

  return { exportedPath };
}

async function importBundleHeadToDroneRef(opts: {
  containerName: string;
  repoPathInContainer: string;
  hostBundlePath: string;
  containerBundlePath: string;
  refName: string;
}): Promise<string> {
  const repoPathInContainer = normalizeContainerPath(opts.repoPathInContainer || '/work/repo');
  const hostBundlePath = String(opts.hostBundlePath ?? '').trim();
  const containerBundlePath = normalizeContainerPath(
    opts.containerBundlePath || '/tmp/drone-hub/repo-import.bundle',
  );
  const refName = String(opts.refName ?? '').trim();
  if (!hostBundlePath) throw new Error('missing host bundle path');
  if (!refName) throw new Error('missing drone import ref');

  const mkOutDir = await dvmExec(opts.containerName, 'bash', [
    '-lc',
    [
      'set -euo pipefail',
      `mkdir -p ${JSON.stringify(path.posix.dirname(containerBundlePath))}`,
    ].join('\n'),
  ]);
  if (mkOutDir.code !== 0) {
    const details = `${String(mkOutDir.stderr ?? '')}\n${String(mkOutDir.stdout ?? '')}`.trim();
    throw new Error(
      `Failed preparing bundle import path in container.${details ? `\n\n${details}` : ''}`,
    );
  }

  await dvmCopyToContainer(opts.containerName, hostBundlePath, containerBundlePath);

  const listHeads = await dvmExec(opts.containerName, 'git', [
    'bundle',
    'list-heads',
    containerBundlePath,
  ]);
  if (listHeads.code !== 0) {
    const details = `${String(listHeads.stderr ?? '')}\n${String(listHeads.stdout ?? '')}`.trim();
    throw new Error(`Failed reading bundle refs in container.${details ? `\n\n${details}` : ''}`);
  }

  const sourceRef = resolveBundleImportSourceRefFromListHeads(String(listHeads.stdout ?? ''));
  const fetch = await dvmExec(opts.containerName, 'git', [
    '-C',
    repoPathInContainer,
    'fetch',
    '--no-tags',
    '--force',
    containerBundlePath,
    `${sourceRef}:${refName}`,
  ]);
  if (fetch.code !== 0) {
    const details = `${String(fetch.stderr ?? '')}\n${String(fetch.stdout ?? '')}`.trim();
    throw new Error(
      `Failed importing host bundle into drone ref ${refName}.${details ? `\n\n${details}` : ''}`,
    );
  }

  const rev = await dvmExec(opts.containerName, 'git', [
    '-C',
    repoPathInContainer,
    'rev-parse',
    refName,
  ]);
  if (rev.code !== 0) {
    const details = `${String(rev.stderr ?? '')}\n${String(rev.stdout ?? '')}`.trim();
    throw new Error(
      `Failed resolving imported drone ref ${refName}.${details ? `\n\n${details}` : ''}`,
    );
  }
  const sha = parseShaFromText(rev.stdout);
  if (!sha) throw new Error(`Failed parsing imported drone ref SHA for ${refName}.`);
  return sha;
}

const NON_REPO_HOME_CWD = '/dvm-data/home';
const CONTAINER_MANAGED_HOME_DIR = '/root';
/** After start-up settles: when running containers get the Codex login without its refresh token. */
const CODEX_AUTH_SWEEP_DELAY_MS = 30_000;

function containerManagedHomeDir(drone: any): string {
  void drone;
  return CONTAINER_MANAGED_HOME_DIR;
}

export function resolveContainerManagedEnvVars(
  drone: any,
  envVars?: Record<string, string> | null,
): Record<string, string> | null {
  const merged = envVars ? { ...envVars } : {};
  if (droneRuntime(drone) !== 'container') {
    return Object.keys(merged).length > 0 ? merged : null;
  }
  const home = containerManagedHomeDir(drone);
  merged.HOME = home;
  merged.XDG_CONFIG_HOME = path.posix.join(home, '.config');
  return merged;
}

function buildContainerManagedEnvLines(drone: any): string[] {
  const env = resolveContainerManagedEnvVars(drone);
  if (!env) return [];
  const home = String(env.HOME ?? '').trim() || CONTAINER_MANAGED_HOME_DIR;
  const xdgConfigHome =
    String(env.XDG_CONFIG_HOME ?? '').trim() ||
    path.posix.join(CONTAINER_MANAGED_HOME_DIR, '.config');
  return [
    ...buildEnvExportLines(env),
    `mkdir -p ${bashQuote(home)} ${bashQuote(xdgConfigHome)} 2>/dev/null || true`,
  ];
}

function droneRuntime(drone: any): DroneRuntime {
  return normalizeDroneRuntime((drone as any)?.runtime);
}

function defaultDroneHomeCwd(drone: any): string {
  if (droneRuntime(drone) === 'host') {
    const cwd = String((drone as any)?.cwd ?? '').trim();
    if (cwd && path.isAbsolute(cwd)) return path.normalize(cwd);
    const repoPath = String((drone as any)?.repoPath ?? '').trim();
    if (repoPath && path.isAbsolute(repoPath)) return path.normalize(repoPath);
    return path.resolve(os.homedir());
  }
  return isRepoAttachedDrone(drone) ? '/work/repo' : NON_REPO_HOME_CWD;
}

function normalizeDroneCwdForRuntime(drone: any, cwdRaw: unknown): string {
  const fallback = defaultDroneHomeCwd(drone);
  const runtime = droneRuntime(drone);
  const raw = typeof cwdRaw === 'string' ? String(cwdRaw).trim() : '';
  if (runtime === 'host') {
    const target = raw || fallback;
    if (!target) return path.resolve(os.homedir());
    return path.isAbsolute(target)
      ? path.normalize(target)
      : path.resolve(fallback || os.homedir(), target);
  }
  return normalizeContainerPath(raw || fallback || NON_REPO_HOME_CWD);
}

function isContainerOnlyCwd(raw: string): boolean {
  const pathText = String(raw ?? '').trim();
  if (!pathText) return false;
  return (
    pathText === '/dvm-data' ||
    pathText.startsWith('/dvm-data/') ||
    pathText === '/work/repo' ||
    pathText.startsWith('/work/repo/')
  );
}

function normalizeDroneUiCwdForRuntime(drone: any, cwdRaw: unknown): string {
  const normalized = normalizeDroneCwdForRuntime(drone, cwdRaw);
  if (droneRuntime(drone) !== 'host') return normalized;
  if (!isContainerOnlyCwd(normalized)) return normalized;
  return normalizeDroneCwdForRuntime(drone, null);
}

function hostChatAttachmentsStorageRoot(): string {
  const xdgStateHome = String(process.env.XDG_STATE_HOME ?? '').trim();
  if (xdgStateHome) return path.resolve(xdgStateHome, 'drone-hub', 'attachments');
  return path.resolve(os.homedir(), '.local', 'state', 'drone-hub', 'attachments');
}

function chatAttachmentsStorageRootForDrone(drone: any): string {
  return droneRuntime(drone) === 'host'
    ? hostChatAttachmentsStorageRoot()
    : '/dvm-data/drone-hub/attachments';
}

async function resolveDroneDaemonClientForEntry(
  drone: any,
): Promise<{ client: ReturnType<typeof makeClient>; hostPort: number; token: string } | null> {
  const token = typeof drone?.token === 'string' ? String(drone.token).trim() : '';
  if (!token) return null;

  const runtime = droneRuntime(drone);
  const storedHostPort = Number(drone?.hostPort ?? NaN);
  if (runtime === 'host') {
    if (!Number.isFinite(storedHostPort) || storedHostPort <= 0) return null;
    const hostPort = Math.floor(storedHostPort);
    return { client: makeClient(hostPort, token), hostPort, token };
  }

  let hostPort =
    Number.isFinite(storedHostPort) && storedHostPort > 0 ? Math.floor(storedHostPort) : 0;
  if (!hostPort) {
    const containerName = String(
      (drone as any)?.containerName ?? (drone as any)?.name ?? '',
    ).trim();
    const containerPort = Number((drone as any)?.containerPort ?? NaN);
    if (containerName && Number.isFinite(containerPort) && containerPort > 0) {
      const resolved = await resolveHostPort(containerName, Math.floor(containerPort));
      hostPort =
        Number.isFinite(resolved as number) && (resolved as number) > 0
          ? Math.floor(resolved as number)
          : 0;
    }
  }
  if (!hostPort) return null;
  const client = makeClient(hostPort, token);
  const containerName = String((drone as any)?.containerName ?? (drone as any)?.name ?? '').trim();
  const containerPort = Number((drone as any)?.containerPort ?? NaN);
  if (containerName && Number.isFinite(containerPort) && containerPort > 0) {
    try {
      await droneStatus(client);
    } catch {
      try {
        await ensureContainerDroneDaemonSession({
          containerName,
          containerPort: Math.floor(containerPort),
        });
      } catch {
        // Ignore best-effort recovery here; callers still perform their own readiness checks.
      }
    }
  }
  return { client, hostPort, token };
}

function droneRepoPathInContainer(drone: any): string {
  const raw = String(drone?.repo?.dest ?? '/work/repo').trim();
  return normalizeContainerPath(raw || '/work/repo');
}

/** Git for each drone's repository where it lives: on this machine for a host drone, through the daemon otherwise. */
const repoWorktrees = new RepoWorktrees((drone): DroneRepoGit => {
  if (droneRuntime(drone) === 'host') {
    return {
      runtime: 'host',
      mainPath: async () => {
        const repoPath = String(drone?.repoPath ?? '').trim();
        if (!repoPath) throw Object.assign(new Error('drone host repo path is not configured'), { status: 400 });
        return await gitTopLevel(repoPath);
      },
      run: async (cwd, args) => await runHostCommand('git', ['-C', cwd, ...args]),
    };
  }
  const container = String(drone?.containerName ?? drone?.name ?? '').trim();
  const runGit = createDroneDaemonGitRunner(drone);
  return {
    runtime: 'container',
    mainPath: async () => droneRepoPathInContainer(drone),
    run: async (cwd, args) => await runGit({ container, repoPathInContainer: cwd, args }),
  };
});

export function buildHostSkillProjectionTargets(drone: any): SkillProjectionTarget[] {
  const repoAttached = isRepoAttachedDrone(drone);
  const repoRootRaw = String((drone as any)?.repoPath ?? '').trim();
  const repoRoot = repoAttached && repoRootRaw ? path.resolve(repoRootRaw) : '';
  const homeRoot = path.resolve(os.homedir());
  const targets: SkillProjectionTarget[] = [
    { agent: 'codex', rootPath: path.join(homeRoot, '.agents', 'skills') },
    { agent: 'claude', rootPath: path.join(homeRoot, '.claude', 'skills') },
    { agent: 'cursor', rootPath: path.join(homeRoot, '.cursor', 'skills') },
    { agent: 'opencode', rootPath: path.join(homeRoot, '.config', 'opencode', 'skills') },
  ];
  if (repoRoot) {
    targets.push({
      agent: 'codex',
      rootPath: path.join(repoRoot, '.agents', 'skills'),
      cleanupOnly: true,
    });
    targets.push({
      agent: 'claude',
      rootPath: path.join(repoRoot, '.claude', 'skills'),
      cleanupOnly: true,
    });
    targets.push({
      agent: 'cursor',
      rootPath: path.join(repoRoot, '.cursor', 'skills'),
      cleanupOnly: true,
    });
    targets.push({
      agent: 'opencode',
      rootPath: path.join(repoRoot, '.opencode', 'skills'),
      cleanupOnly: true,
    });
  }
  return targets;
}

export function buildContainerSkillProjectionTargets(drone: any): SkillProjectionTarget[] {
  const repoAttached = isRepoAttachedDrone(drone);
  const projectRoot = repoAttached ? droneRepoPathInContainer(drone) : '';
  const homeRoot = CONTAINER_MANAGED_HOME_DIR;
  const targets: SkillProjectionTarget[] = [
    { agent: 'codex', rootPath: path.posix.join(homeRoot, '.agents', 'skills') },
    { agent: 'claude', rootPath: path.posix.join(homeRoot, '.claude', 'skills') },
    { agent: 'cursor', rootPath: path.posix.join(homeRoot, '.cursor', 'skills') },
    { agent: 'opencode', rootPath: path.posix.join(homeRoot, '.config', 'opencode', 'skills') },
  ];
  if (projectRoot) {
    targets.push({
      agent: 'codex',
      rootPath: path.posix.join(projectRoot, '.agents', 'skills'),
      cleanupOnly: true,
    });
    targets.push({
      agent: 'claude',
      rootPath: path.posix.join(projectRoot, '.claude', 'skills'),
      cleanupOnly: true,
    });
    targets.push({
      agent: 'cursor',
      rootPath: path.posix.join(projectRoot, '.cursor', 'skills'),
      cleanupOnly: true,
    });
    targets.push({
      agent: 'opencode',
      rootPath: path.posix.join(projectRoot, '.opencode', 'skills'),
      cleanupOnly: true,
    });
  }
  return targets;
}

export function buildHostMcpProjectionTargets(_drone: any): McpProjectionTarget[] {
  const homeRoot = path.resolve(os.homedir());
  return [
    { agent: 'codex', configPath: path.join(homeRoot, '.codex', 'config.toml') },
    { agent: 'cursor', configPath: path.join(homeRoot, '.cursor', 'mcp.json') },
    { agent: 'claude', configPath: path.join(homeRoot, '.claude.json') },
    { agent: 'opencode', configPath: path.join(homeRoot, '.config', 'opencode', 'opencode.json') },
  ];
}

export function buildContainerMcpProjectionTargets(_drone: any): McpProjectionTarget[] {
  const homeRoot = CONTAINER_MANAGED_HOME_DIR;
  return [
    { agent: 'codex', configPath: path.posix.join(homeRoot, '.codex', 'config.toml') },
    { agent: 'cursor', configPath: path.posix.join(homeRoot, '.cursor', 'mcp.json') },
    { agent: 'claude', configPath: path.posix.join(homeRoot, '.claude.json') },
    {
      agent: 'opencode',
      configPath: path.posix.join(homeRoot, '.config', 'opencode', 'opencode.json'),
    },
  ];
}

type ActiveDroneHubMcpProjectionConfig = {
  signingSecret: string;
  hostUrl: string;
  containerUrl: string;
};

async function revokeLegacyProjectedDroneMcpTokens(): Promise<void> {
  const activeDroneTokens = (await listMcpAccessTokens()).filter(
    (token) => token.kind === 'drone' && !token.revokedAt,
  );
  if (activeDroneTokens.length === 0) return;
  await Promise.all(activeDroneTokens.map((token) => revokeMcpAccessToken(token.id)));
  hubLog('info', 'revoked legacy globally projected drone MCP credentials', {
    count: activeDroneTokens.length,
  });
}

function createMcpProjectionFeature() {
  let config: ActiveDroneHubMcpProjectionConfig | null = null;

  function bindConfig(next: ActiveDroneHubMcpProjectionConfig): () => void {
    if (config) throw new Error('MCP projection config is already bound');
    config = next;
    return () => {
      if (config === next) config = null;
    };
  }

  async function isManagedChatMcpAvailable(agentId?: string): Promise<boolean> {
    if (!config?.signingSecret) return false;
    return (await listMcpServers()).some(
      (server) =>
        isDroneHubMcpServer(server) && server.enabled !== false &&
        (!agentId || server.agents.some((agent) => agent === agentId)),
    );
  }

  async function isManagedChatMcpAvailableForRead(): Promise<boolean> {
    if (!config?.signingSecret) return false;
    return (await listCanonicalMcpServersForRead()).some(
      (server) => isDroneHubMcpServer(server) && server.enabled !== false,
    );
  }

  async function mcpServersForProjection(opts: {
    runtime: 'host' | 'container';
    droneId?: string;
    droneEntry?: any;
  }): Promise<McpServerRecord[]> {
    const servers = await listMcpServers();
    if (!config) return servers;
    const out: McpServerRecord[] = [];
    for (const server of servers) {
      if (!isDroneHubMcpServer(server)) {
        out.push(server);
        continue;
      }
      out.push(
        projectMcpServerForManagedChats({
          server,
          runtime: opts.runtime,
          hostBridgePath: path.resolve(__dirname, '..', 'mcp-http-stdio-bridge.js'),
        }),
      );
    }
    return out;
  }

  async function resolveManagedChatMcpEnv(input: {
    runtime: DroneRuntime;
    droneId: string;
    chatName: string;
    chat: any;
    agentId?: string;
  }): Promise<Record<string, string>> {
    if (!config || !(await isManagedChatMcpAvailable(input.agentId))) return {};
    const chatId = String(input.chat?.id ?? '').trim();
    if (!chatId) {
      throw new Error(
        'Drone Hub tools could not be configured: the managed chat is missing its ID. Retry after reopening the chat.',
      );
    }
    return {
      DRONE_HUB_MCP_URL: input.runtime === 'container' ? config.containerUrl : config.hostUrl,
      DRONE_HUB_MCP_TOKEN: createChatMcpAccessToken({
        droneId: input.droneId,
        chatName: input.chatName,
        chatId,
        signingSecret: config.signingSecret,
      }),
    };
  }

  async function syncSkillLibraryForDrone(opts: {
    droneId: string;
    droneEntry: any;
  }): Promise<void> {
    const droneId = normalizeDroneIdentity(opts.droneId);
    const droneEntry = opts.droneEntry;
    if (!droneId || !droneEntry) return;
    const runtime = droneRuntime(droneEntry);
    if (runtime === 'host') {
      await syncSkillLibraryToHostTargets({ targets: buildHostSkillProjectionTargets(droneEntry) });
      return;
    }
    const requestedDroneName = String((droneEntry as any)?.name ?? droneId).trim() || droneId;
    await withLockedDroneContainer(
      { requestedDroneName, droneEntry },
      async ({ containerName }) => {
        await syncSkillLibraryToContainerTargets({
          containerName,
          targets: buildContainerSkillProjectionTargets(droneEntry),
        });
      },
    );
  }

  async function syncMcpServersForDrone(opts: { droneId: string; droneEntry: any }): Promise<void> {
    const droneId = normalizeDroneIdentity(opts.droneId);
    const droneEntry = opts.droneEntry;
    if (!droneId || !droneEntry) return;
    const runtime = droneRuntime(droneEntry);
    if (runtime === 'host') {
      await syncMcpServersToHostTargets({
        targets: buildHostMcpProjectionTargets(droneEntry),
        servers: await mcpServersForProjection({ runtime: 'host', droneId, droneEntry }),
      });
      return;
    }
    const requestedDroneName = String((droneEntry as any)?.name ?? droneId).trim() || droneId;
    await withLockedDroneContainer(
      { requestedDroneName, droneEntry },
      async ({ containerName }) => {
        await syncMcpServersToContainerTargets({
          containerName,
          targets: buildContainerMcpProjectionTargets(droneEntry),
          servers: await mcpServersForProjection({ runtime: 'container', droneId, droneEntry }),
        });
      },
    );
  }

  const { syncManagedFilesForDrone } = createManagedDroneStateSyncService({
    normalizeDroneIdentity,
    droneRuntime,
    syncHostManagedFiles: async (opts) => {
      await syncSkillLibraryForDrone(opts);
      await syncMcpServersForDrone(opts);
      await syncRepoAgentsInstructionsForDrone(opts);
    },
    listSkills,
    mcpServersForProjection,
    resolveAgentsFile: resolveRepoAgentsInstructionsProjection,
    buildSkillTargets: buildContainerSkillProjectionTargets,
    renderSkillPackages: (skills, agent) => renderSkillProjectionPackages(skills, agent),
    buildMcpTargets: buildContainerMcpProjectionTargets,
    renderMcpProjection: (agent, servers) => renderMcpProjection(agent, servers),
    withDroneOpLock,
    daemonClientForDrone,
    daemonHealth: droneHealth,
    managedDroneSync,
    upgradeDaemon: upgradeDroneDaemonInContainer,
    waitForDaemonReady: async (client) => {
      await waitForDroneDaemonReady(client, defaultDaemonReadyTimeoutMs());
    },
    onTiming: (timing) => hubLog('info', 'managed state sync timing', timing),
  });

  return {
    bindConfig,
    isManagedChatMcpAvailable,
    isManagedChatMcpAvailableForRead,
    resolveManagedChatMcpEnv,
    syncMcpServersForDrone,
    syncManagedFilesForDrone,
    syncSkillLibraryForDrone,
  };
}

async function resolveRepoAgentsInstructionsProjection(opts: {
  droneId: string;
  droneEntry: any;
}): Promise<{ path: string; content: string } | null> {
  const droneId = normalizeDroneIdentity(opts.droneId);
  const droneEntry = opts.droneEntry;
  if (!droneId || !droneEntry) return null;
  if (droneRuntime(droneEntry) !== 'container') return null;
  if (!isRepoAttachedDrone(droneEntry)) return null;

  const regAny: any = await loadRegistryRawSnapshot();
  const hasDroneOverride = typeof (droneEntry as any)?.agentsMdOverride === 'string';
  const effectiveContent = hasDroneOverride
    ? parseDroneAgentsMdOverride((droneEntry as any).agentsMdOverride)
    : (await resolveCanonicalRepoAgentsConfig(regAny, (droneEntry as any)?.repoPath))
        .effectiveContent;
  if (effectiveContent == null || (!hasDroneOverride && !effectiveContent)) return null;
  return {
    path: path.posix.join(droneRepoPathInContainer(droneEntry), 'AGENTS.md'),
    content: effectiveContent,
  };
}

async function syncRepoAgentsInstructionsForDrone(opts: {
  droneId: string;
  droneEntry: any;
}): Promise<void> {
  const droneId = normalizeDroneIdentity(opts.droneId);
  const droneEntry = opts.droneEntry;
  if (!droneId || !droneEntry) return;
  if (droneRuntime(droneEntry) !== 'container') return;
  if (!isRepoAttachedDrone(droneEntry)) return;

  const projection = await resolveRepoAgentsInstructionsProjection(opts);
  if (!projection) return;

  const requestedDroneName = String((droneEntry as any)?.name ?? droneId).trim() || droneId;
  const targetPath = projection.path;

  await withLockedDroneContainer({ requestedDroneName, droneEntry }, async ({ containerName }) => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'drone-agents-sync-'));
    try {
      const localPath = path.join(tempRoot, 'AGENTS.md');
      await fs.writeFile(localPath, projection.content, 'utf8');
      await dvmExec(containerName, 'bash', [
        '-lc',
        `mkdir -p ${bashQuote(path.posix.dirname(targetPath))}`,
      ]);
      await dvmCopyToContainer(containerName, localPath, targetPath, { clean: false });
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  });
}

function buildDockerExecShellCommand(containerName: string, cwdRaw: string): string {
  const cwd = normalizeContainerPath(cwdRaw);
  const home = containerManagedHomeDir({ runtime: 'container', cwd });
  const xdgConfigHome = path.posix.join(home, '.config');
  const shellBody = [
    `target=${bashQuote(cwd)}`,
    `export HOME=${bashQuote(home)}`,
    `export XDG_CONFIG_HOME=${bashQuote(xdgConfigHome)}`,
    'mkdir -p "$HOME" "$XDG_CONFIG_HOME" 2>/dev/null || true',
    'mkdir -p "$target" 2>/dev/null || true',
    'cd "$target" 2>/dev/null || cd /',
    // Some images export ENV/BASH_ENV startup files with bashisms (`source`).
    // Clear them so fallback POSIX sh does not error on startup.
    'unset ENV BASH_ENV',
    'if command -v bash >/dev/null 2>&1; then exec bash -i; fi',
    'exec sh -i',
  ].join('; ');
  // Use `sh -c` (not login shell) to avoid profile bashisms like `source`.
  return `docker exec -it ${bashQuote(containerName)} sh -c ${bashQuote(shellBody)}`;
}

function createHubFilesystemFeature(runtimeGraph: any) {
  return createFilesystemRuntime({
    NON_REPO_HOME_CWD,
    bashQuote,
    defaultDroneHomeCwd,
    droneRepoPathInContainer,
    droneRuntime,
    dvmCopyToContainer,
    dvmExec,
    extensionLower,
    isLikelyImagePath,
    isLikelyVideoPath,
    isRepoAttachedDrone,
    json,
    looksLikeMissingContainerError: (...args: any[]) =>
      runtimeGraph.promptRuntime.looksLikeMissingContainerError(...args),
    normalizeContainerPath,
    normalizeDroneCwdForRuntime,
    readJsonBody,
    resolveEffectiveFilesystemSettings,
    runHostCommand,
    sortFsEntries,
    withLockedDroneContainer,
    withReadonlyDroneContainer,
  });
}

function normalizeGroupName(raw: any): string {
  return String(raw ?? '').trim();
}

function isSameOrDescendantGroupPath(pathRaw: any, prefixRaw: any): boolean {
  const path = normalizeGroupName(pathRaw);
  const prefix = normalizeGroupName(prefixRaw);
  if (!path || !prefix) return false;
  return path === prefix || path.startsWith(`${prefix}/`);
}

const DRONE_DISPLAY_NAME_MAX_LEN = 80;
function normalizeDroneDisplayName(raw: any): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > DRONE_DISPLAY_NAME_MAX_LEN)
    throw new Error(`invalid drone name (max ${DRONE_DISPLAY_NAME_MAX_LEN} chars)`);
  if (/[\r\n]/.test(s)) throw new Error('invalid drone name (no newlines)');
  return s;
}
function droneDisplayNameExists(regAny: any, nameRaw: string): boolean {
  const name = String(nameRaw ?? '').trim();
  if (!name) return false;
  for (const d of Object.values(regAny?.drones ?? {}) as any[]) {
    if (String(d?.name ?? '').trim() === name) return true;
  }
  for (const d of Object.values(regAny?.pending ?? {}) as any[]) {
    if (String(d?.name ?? '').trim() === name) return true;
  }
  return false;
}
function allocateUntitledDisplayName(regAny: any): string {
  const usedNums = new Set<number>();
  const consider = (n: any) => {
    const s = String(n?.name ?? '').trim();
    const m = s.match(/^untitled\s+(\d+)$/i);
    if (!m) return;
    const v = Number(m[1]);
    if (Number.isFinite(v) && v >= 1 && Math.floor(v) === v) usedNums.add(v);
  };
  for (const d of Object.values(regAny?.drones ?? {}) as any[]) consider(d);
  for (const d of Object.values(regAny?.pending ?? {}) as any[]) consider(d);
  for (let i = 1; i <= 9999; i += 1) {
    if (!usedNums.has(i)) return `Untitled ${i}`;
  }
  // Fallback (extremely unlikely)
  return `Untitled ${Date.now().toString(36)}`;
}
function normalizeAssistantUiOrderList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = String(item ?? '').trim();
    if (!text || out.includes(text)) continue;
    out.push(text);
  }
  return out;
}

function assistantSidebarGroupToken(group: string): string {
  return `group:${String(group ?? '').trim()}`;
}

function assistantSidebarFolderNodeId(group: string): string {
  return `folder:${String(group ?? '').trim()}`;
}

function assistantSidebarDroneNodeId(droneId: string): string {
  return `drone:${String(droneId ?? '').trim()}`;
}

function assistantSidebarGroupParentPath(value: unknown): string | null {
  const group = normalizeGroupName(value).replace(/^\/+|\/+$/g, '');
  if (!group || !group.includes('/')) return null;
  return group.split('/').slice(0, -1).join('/') || null;
}

function insertAssistantGroupTokenAtParentTop(
  order: unknown,
  visibleGroups: string[],
  groupRaw: string,
): string[] {
  const group = normalizeGroupName(groupRaw);
  if (!group || isUngroupedGroupName(group)) return normalizeAssistantUiOrderList(order);
  const nextToken = assistantSidebarGroupToken(group);
  const normalizedOrder = normalizeAssistantUiOrderList(order);
  if (normalizedOrder.includes(nextToken)) return normalizedOrder;
  const missingAncestorTokens = group
    .split('/')
    .map((_, index, parts) => parts.slice(0, index + 1).join('/'))
    .slice(0, -1)
    .map(assistantSidebarGroupToken)
    .filter((token) => token && !normalizedOrder.includes(token));
  const tokensToInsert = normalizeAssistantUiOrderList([...missingAncestorTokens, nextToken]);
  const visibleTokens = normalizeAssistantUiOrderList(
    visibleGroups.map(assistantSidebarGroupToken),
  );
  const visibleTokenSet = new Set(visibleTokens);
  const hiddenTokens = normalizedOrder.filter((token) => !visibleTokenSet.has(token));
  const visibleOrder = normalizeAssistantUiOrderList([
    ...normalizedOrder.filter((token) => visibleTokenSet.has(token)),
    ...visibleTokens.filter((token) => !normalizedOrder.includes(token)),
  ]);
  const parentPath = assistantSidebarGroupParentPath(group);
  const siblingTokenSet = new Set(
    visibleGroups
      .filter((entry) => assistantSidebarGroupParentPath(entry) === parentPath)
      .map(assistantSidebarGroupToken),
  );
  const siblingIndex = visibleOrder.findIndex((token) => siblingTokenSet.has(token));
  if (siblingIndex >= 0) {
    const nextVisibleOrder = visibleOrder.slice();
    nextVisibleOrder.splice(siblingIndex, 0, ...tokensToInsert);
    return normalizeAssistantUiOrderList([...nextVisibleOrder, ...hiddenTokens]);
  }
  if (parentPath) {
    const parentIndex = visibleOrder.indexOf(assistantSidebarGroupToken(parentPath));
    if (parentIndex >= 0) {
      const nextVisibleOrder = visibleOrder.slice();
      nextVisibleOrder.splice(parentIndex + 1, 0, ...tokensToInsert);
      return normalizeAssistantUiOrderList([...nextVisibleOrder, ...hiddenTokens]);
    }
  }
  return normalizeAssistantUiOrderList([...tokensToInsert, ...visibleOrder, ...hiddenTokens]);
}

function reorderAssistantVisibleEntries(
  existingOrder: unknown,
  visibleEntries: string[],
  movingEntries: string[],
  beforeEntry: string,
  afterEntry: string,
): string[] {
  const visible = normalizeAssistantUiOrderList(visibleEntries);
  const moving = normalizeAssistantUiOrderList(movingEntries).filter((entry) =>
    visible.includes(entry),
  );
  if (moving.length === 0)
    throw new Error('none of the requested drones are in the selected order scope');
  const withoutMoving = visible.filter((entry) => !moving.includes(entry));
  let insertIndex = 0;
  if (afterEntry) {
    const index = withoutMoving.indexOf(afterEntry);
    if (index < 0) throw new Error(`afterDrone is not in the selected order scope: ${afterEntry}`);
    insertIndex = index + 1;
  } else if (beforeEntry) {
    const index = withoutMoving.indexOf(beforeEntry);
    if (index < 0)
      throw new Error(`beforeDrone is not in the selected order scope: ${beforeEntry}`);
    insertIndex = index;
  }
  const nextVisible = withoutMoving.slice();
  nextVisible.splice(insertIndex, 0, ...moving);
  const visibleSet = new Set(visible);
  const hidden = normalizeAssistantUiOrderList(existingOrder).filter(
    (entry) => !visibleSet.has(entry),
  );
  return normalizeAssistantUiOrderList([...nextVisible, ...hidden]);
}

function buildDockerExecTmuxAttachCommand(containerName: string, sessionName: string): string {
  const args = ['docker', 'exec', '-it', containerName, 'tmux', 'attach', '-t', sessionName];
  return args.map(shellQuoteIfNeeded).join(' ');
}

function sanitizeTmuxSessionName(raw: string): string {
  // tmux session names are fairly permissive, but keep it conservative:
  // - no spaces
  // - no slashes
  // - keep it short-ish
  const s = String(raw ?? '').trim();
  const cleaned = s
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'default';
  return cleaned.slice(0, 48);
}

function isSafeTmuxSessionName(raw: string): boolean {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 64) return false;
  return /^[A-Za-z0-9._-]+$/.test(s);
}

async function sleepMs(ms: number, signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason;
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    timer.unref?.();
  });
}

async function dvmContainerExists(name: string): Promise<boolean> {
  const n = String(name ?? '').trim();
  if (!n) return false;
  try {
    const names = await dvmLs();
    return names.includes(n);
  } catch {
    // If `dvm ls` is unavailable, be conservative and assume it exists.
    return true;
  }
}

async function waitForDroneDaemonReady(
  client: ReturnType<typeof makeClient>,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const start = Date.now();
  // Keep retrying briefly; daemon may not be ready immediately after container start.
  // NOTE: droneStatus already has its own per-request timeout.
  while (Date.now() - start < timeoutMs) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await droneStatus(client, { signal });
      return;
    } catch {
      if (signal?.aborted) throw signal.reason;
      // eslint-disable-next-line no-await-in-loop
      await sleepMs(250, signal);
    }
  }
  throw new Error(`drone daemon not ready after ${timeoutMs}ms`);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  const ms = Number.isFinite(timeoutMs) ? Math.max(1, Math.floor(timeoutMs)) : 1;
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${message} (timed out after ${Math.round(ms / 1000)}s)`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const DEFAULT_DAEMON_READY_TIMEOUT_MS = 20_000;
const UPGRADE_DAEMON_READY_TIMEOUT_MS = 30_000;
// A daemon restarted by the status check normally answers within a few seconds.
const DAEMON_REVIVE_READY_TIMEOUT_MS = 20_000;
const DEFAULT_REPO_SEED_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_SEED_BOOTSTRAP_TIMEOUT_MS = 45_000;
const DEFAULT_PROMPT_ENQUEUE_TIMEOUT_MS = 180_000;
const DEFAULT_PENDING_PROMPT_ENQUEUE_RETRY_DELAY_MS = 15_000;
function defaultDaemonReadyTimeoutMs(): number {
  const raw = String(process.env.DRONE_HUB_DAEMON_READY_TIMEOUT_MS ?? '').trim();
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n >= 1_000) return Math.max(1_000, Math.min(120_000, Math.floor(n)));
  return DEFAULT_DAEMON_READY_TIMEOUT_MS;
}

function defaultRepoSeedTimeoutMs(): number {
  const raw = String(process.env.DRONE_HUB_REPO_SEED_TIMEOUT_MS ?? '').trim();
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n >= 10_000)
    return Math.max(10_000, Math.min(60 * 60_000, Math.floor(n)));
  return DEFAULT_REPO_SEED_TIMEOUT_MS;
}

function defaultSeedBootstrapTimeoutMs(): number {
  const raw = String(process.env.DRONE_HUB_SEED_BOOTSTRAP_TIMEOUT_MS ?? '').trim();
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n >= 5_000)
    return Math.max(5_000, Math.min(10 * 60_000, Math.floor(n)));
  return DEFAULT_SEED_BOOTSTRAP_TIMEOUT_MS;
}

function defaultPromptEnqueueTimeoutMs(): number {
  const raw = String(process.env.DRONE_HUB_PROMPT_ENQUEUE_TIMEOUT_MS ?? '').trim();
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n >= 30_000)
    return Math.max(30_000, Math.min(30 * 60_000, Math.floor(n)));
  return DEFAULT_PROMPT_ENQUEUE_TIMEOUT_MS;
}

function defaultPendingPromptEnqueueRetryDelayMs(): number {
  const raw = String(process.env.DRONE_HUB_PENDING_PROMPT_ENQUEUE_RETRY_DELAY_MS ?? '').trim();
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n >= 1_000) return Math.max(1_000, Math.min(5 * 60_000, Math.floor(n)));
  return DEFAULT_PENDING_PROMPT_ENQUEUE_RETRY_DELAY_MS;
}

function isValidDroneNameDashCase(raw: string): boolean {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  if (s.length > 48) return false;
  // Conservative: docker-ish, URL-ish, and consistent with the hub UI.
  // - lower-case letters/numbers
  // - single hyphens between segments
  // - no leading/trailing hyphen
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
}

function normalizeAgentPermissionMode(raw: unknown): AgentPermissionMode {
  const value = String(raw ?? '').trim();
  return value === 'read' || value === 'write' ? value : 'execute';
}

function parseAgentPermissionModeForUpdate(raw: unknown): AgentPermissionMode {
  const value = String(raw ?? '').trim();
  if (value === 'execute' || value === 'write' || value === 'read') return value;
  throw new Error('agentPermissionMode must be read, write, or execute');
}

function normalizeAgentApprovalPolicy(raw: unknown): AgentApprovalPolicy {
  const value = String(raw ?? '').trim();
  return value === 'auto' || value === 'none' ? value : 'ask';
}

function parseAgentApprovalPolicyForUpdate(raw: unknown): AgentApprovalPolicy {
  const value = String(raw ?? '').trim();
  if (value === 'ask' || value === 'auto' || value === 'none') return value;
  throw new Error('approvalPolicy must be ask, auto, or none');
}

type TranscriptTurn = {
  at: string;
  id?: string;
  prompt: string;
  model?: string;
  reasoning?: string;
  ok: boolean;
  output: string;
  userOnly?: boolean;
  deliveryMode?: 'queue' | 'asap';
  error?: string;
  promptAt?: string;
  startedAt?: string;
  completedAt?: string;
  attachments?: ChatImageAttachmentRef[];
  inheritedFromClone?: boolean;
  dockerSnapshot?: {
    id: string;
    status: 'creating' | 'ready' | 'failed' | 'restoring';
    imageRef?: string;
    imageId?: string;
    createdAt: string;
    readyAt?: string;
    restoredAt?: string;
    error?: string;
    sizeBytes?: number;
  };
};

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeSubmittedAtIso(raw: unknown, fallback: string = nowIso()): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return fallback;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? text : fallback;
}

async function reconcilePendingHostMirrorApply(opts: {
  droneId: string;
  droneName: string;
  droneEntry: any;
  repoRoot: string;
  repoPathInContainer: string;
}): Promise<{
  promoted: boolean;
  cleanedAbortedCandidate: boolean;
  hostMirrorRef: string | null;
  hostMirrorSha: string | null;
  droneHeadSha: string | null;
  error: string | null;
}> {
  const d = opts.droneEntry;
  const lastPull =
    d?.repo?.lastPull && typeof d.repo.lastPull === 'object' ? d.repo.lastPull : null;
  const mode = String((lastPull as any)?.mode ?? '')
    .trim()
    .toLowerCase();
  const pendingRef = String((lastPull as any)?.hostMirrorCandidateRef ?? '').trim();
  const pendingSha = String((lastPull as any)?.hostMirrorCandidateSha ?? '')
    .trim()
    .toLowerCase();
  const droneHeadSha = String((lastPull as any)?.exportedHeadSha ?? '')
    .trim()
    .toLowerCase();
  const currentMirrorRef = String((lastPull as any)?.hostMirrorRef ?? '').trim() || null;
  const currentMirrorSha =
    String((lastPull as any)?.hostMirrorSha ?? '')
      .trim()
      .toLowerCase() || null;

  if (mode !== 'host-mirror-merge-pending' || !pendingRef || !/^[0-9a-f]{40}$/.test(pendingSha)) {
    return {
      promoted: false,
      cleanedAbortedCandidate: false,
      hostMirrorRef: currentMirrorRef,
      hostMirrorSha: currentMirrorSha,
      droneHeadSha: /^[0-9a-f]{40}$/.test(droneHeadSha) ? droneHeadSha : null,
      error: null,
    };
  }

  const clean = await gitIsClean(opts.repoRoot).catch(() => false);
  if (!clean) {
    return {
      promoted: false,
      cleanedAbortedCandidate: false,
      hostMirrorRef: currentMirrorRef,
      hostMirrorSha: currentMirrorSha,
      droneHeadSha: /^[0-9a-f]{40}$/.test(droneHeadSha) ? droneHeadSha : null,
      error: null,
    };
  }

  const isCommitted =
    /^[0-9a-f]{40}$/.test(droneHeadSha) && (await gitIsAncestor(opts.repoRoot, pendingSha, 'HEAD'));
  if (!isCommitted) {
    await deleteHostRefBestEffort({ repoRoot: opts.repoRoot, refName: pendingRef });
    await commitDroneMetadataPatch({
      droneId: opts.droneId,
      state: 'real',
      eventType: 'drone.repo-mirror.aborted',
      transform: (dd) => {
        dd.repo = dd.repo ?? {};
        const previousLastPull =
          dd.repo.lastPull && typeof dd.repo.lastPull === 'object' ? dd.repo.lastPull : {};
        dd.repo.lastPullAt = nowIso();
        dd.repo.lastPullError = null;
        dd.repo.lastPull = {
          ...previousLastPull,
          mode: 'host-mirror-merge-aborted',
          hostMirrorRef: currentMirrorRef,
          hostMirrorSha: currentMirrorSha,
          hostMirrorCandidateRef: null,
          hostMirrorCandidateSha: null,
          mergeSourceRef: null,
          baseAdvanced: false,
          baseAdvanceError: null,
        };
        return dd;
      },
    });
    return {
      promoted: false,
      cleanedAbortedCandidate: true,
      hostMirrorRef: currentMirrorRef,
      hostMirrorSha: currentMirrorSha,
      droneHeadSha: /^[0-9a-f]{40}$/.test(droneHeadSha) ? droneHeadSha : null,
      error: null,
    };
  }

  const appliedRef = `refs/drone/mirrors/${safeDroneRefSegment(opts.droneName)}/applied`;
  try {
    await withLockedDroneContainer(
      { requestedDroneName: opts.droneName, droneEntry: d },
      async ({ containerName }) => {
        await dvmRepoSetBaseSha({
          container: containerName,
          repoPathInContainer: opts.repoPathInContainer,
          baseSha: droneHeadSha,
        });
      },
    );
    await updateHostRef({ repoRoot: opts.repoRoot, refName: appliedRef, target: pendingSha });
    if (pendingRef !== appliedRef) {
      await deleteHostRefBestEffort({ repoRoot: opts.repoRoot, refName: pendingRef });
    }
    await commitDroneMetadataPatch({
      droneId: opts.droneId,
      state: 'real',
      eventType: 'drone.repo-mirror.committed',
      transform: (dd) => {
        dd.repo = dd.repo ?? {};
        const previousLastPull =
          dd.repo.lastPull && typeof dd.repo.lastPull === 'object' ? dd.repo.lastPull : {};
        dd.repo.lastPull = {
          ...previousLastPull,
          mode: 'host-mirror-merge-committed',
          hostMirrorRef: appliedRef,
          hostMirrorSha: pendingSha,
          hostMirrorCandidateRef: null,
          hostMirrorCandidateSha: null,
          baseAdvanced: true,
          baseAdvanceError: null,
        };
        return dd;
      },
    });
    return {
      promoted: true,
      cleanedAbortedCandidate: false,
      hostMirrorRef: appliedRef,
      hostMirrorSha: pendingSha,
      droneHeadSha,
      error: null,
    };
  } catch (e: any) {
    return {
      promoted: false,
      cleanedAbortedCandidate: false,
      hostMirrorRef: currentMirrorRef,
      hostMirrorSha: currentMirrorSha,
      droneHeadSha,
      error: e?.message ?? String(e),
    };
  }
}

function normalizeChatName(raw: any): string {
  return String(raw ?? 'default').trim() || 'default';
}

const {
  applyPendingDisplayNameToProvisionedDrone,
  normalizePendingPromptText,
  normalizePendingPromptState,
  normalizePendingStartupPrompts,
  resolvePendingDroneDisplayName,
  startupPromptToPendingPrompt,
} = createPendingDroneStateHelpers({
  normalizeChatName,
  normalizeChatImageAttachments,
  nowIso,
});

function makeDroneIdentity(): string {
  return crypto.randomUUID();
}

const CHAT_NAME_MAX_LEN = 64;

function parseChatNameForMutation(raw: any, fieldName = 'chat name'): string {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error(`missing ${fieldName}`);
  if (text.length > CHAT_NAME_MAX_LEN)
    throw new Error(`${fieldName} is too long (max ${CHAT_NAME_MAX_LEN} chars)`);
  if (/[\r\n\t]/.test(text)) throw new Error(`${fieldName} contains invalid whitespace`);
  // Clients key chats by name or by ID; a control character never appears in either.
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(`${fieldName} contains control characters`);
  if (/[\\/]/.test(text)) throw new Error(`${fieldName} cannot include / or \\`);
  return text;
}

function chatNameExists(droneEntry: any, chatNameRaw: unknown): boolean {
  const chatName = normalizeChatName(chatNameRaw);
  if (!chatName) return false;
  const chats = droneEntry?.chats && typeof droneEntry.chats === 'object' ? droneEntry.chats : null;
  return Boolean(chats?.[chatName]);
}

function normalizeBuiltinAgentId(raw: any): BuiltinAgentId | null {
  const id = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (
    id === 'cursor' ||
    id === 'codex' ||
    id === 'claude' ||
    id === 'opencode' ||
    id === 'pi' ||
    id === 'blip'
  )
    return id;
  if (id === 'cloud' || id === 'claude-code' || id === 'claude_code') return 'claude';
  if (id === 'open-code' || id === 'open_code') return 'opencode';
  if (id === 'pi-agent' || id === 'pi_agent') return 'pi';
  return null;
}

function isValidChatAgentConfig(v: any): v is ChatAgentConfig {
  if (!v || typeof v !== 'object') return false;
  if (v.kind === 'native') return true;
  if (v.kind === 'builtin') return normalizeBuiltinAgentId(v.id) !== null;
  if (v.kind === 'custom') {
    return Boolean(
      String(v.id ?? '').trim() && String(v.label ?? '').trim() && String(v.command ?? '').trim(),
    );
  }
  return false;
}

function parseSeedAgent(raw: any): ChatAgentConfig | null {
  if (!raw) return null;
  const kind = String(raw?.kind ?? raw?.type ?? '')
    .trim()
    .toLowerCase();
  const directBuiltin = normalizeBuiltinAgentId(kind);
  if (directBuiltin) return { kind: 'builtin', id: directBuiltin };
  if (kind === 'native') return { kind: 'native' };
  if (kind === 'builtin') {
    const id = normalizeBuiltinAgentId(raw?.id);
    if (id) return { kind: 'builtin', id };
    return null;
  }
  if (kind === 'custom' || raw?.kind === 'custom') {
    const id = String(raw?.id ?? '').trim();
    const label = String(raw?.label ?? '').trim();
    const command = String(raw?.command ?? '').trim();
    if (!id || !label || !command) return null;
    return { kind: 'custom', id, label, command };
  }
  // Also accept already-normalized configs.
  if (isValidChatAgentConfig(raw)) return raw;
  return null;
}

const CHAT_MODEL_MAX_LEN = 160;
const CLI_MODEL_FLAG_CACHE_TTL_MS = 5 * 60 * 1000;
const cliModelFlagSupportCache = new Map<string, { atMs: number; supported: boolean }>();
const PULL_PREVIEW_HOST_MERGE_CACHE_TTL_MS = 25_000;
const pullPreviewHostMergeCache = new ExpiringMap<
  string,
  { atMs: number; entries: RepoPullChangeEntry[] }
>((entry) => entry.atMs + PULL_PREVIEW_HOST_MERGE_CACHE_TTL_MS);
const GITHUB_PULL_REQUEST_LIST_CACHE_TTL_MS = 12_000;
const repoChangesScanCache = new ShortLivedSingleFlightCache<any>(2_000);
const githubPullRequestListCache = new ExpiringMap<
  string,
  {
    atMs: number;
    payload: {
      repoRoot: string;
      state: 'open' | 'closed' | 'all';
      github: { owner: string; repo: string };
      count: number;
      pullRequests: any[];
    };
  }
>((entry) => entry.atMs + GITHUB_PULL_REQUEST_LIST_CACHE_TTL_MS);

function attachReviewMetadataToPullEntries<T extends { path: string; originalPath: string | null }>(
  entries: T[],
): Array<T & { reviewKey: string; reviewToken: string }> {
  return entries.map((entry) => {
    const reviewKey = repoChangeReviewKey(entry.path, entry.originalPath);
    return {
      ...entry,
      reviewKey,
      reviewToken: reviewKey,
    };
  });
}
function clearGithubPullRequestListCache(repoRootRaw: string): void {
  const repoRoot = String(repoRootRaw ?? '').trim();
  if (!repoRoot) return;
  for (const [key, entry] of githubPullRequestListCache) {
    if (key.startsWith(`${repoRoot}\u0000`) || entry?.payload?.repoRoot === repoRoot) githubPullRequestListCache.delete(key);
  }
}

function normalizeChatModel(raw: any): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.length > CHAT_MODEL_MAX_LEN) return null;
  if (/[\r\n\t]/.test(s)) return null;
  return s;
}

function normalizeChatReasoning(raw: any): string | null {
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!text || text.length > 32 || !/^[a-z0-9._-]+$/.test(text)) return null;
  return text;
}

function parseChatModelForUpdate(raw: any): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.length > CHAT_MODEL_MAX_LEN)
    throw new Error(`model is too long (max ${CHAT_MODEL_MAX_LEN} chars)`);
  if (/[\r\n\t]/.test(s)) throw new Error('model contains invalid whitespace');
  return s;
}

function parseChatReasoningForUpdate(raw: unknown): string | null {
  if (raw == null || String(raw).trim() === '') return null;
  const reasoning = normalizeChatReasoning(raw);
  if (!reasoning) throw new Error('reasoning contains invalid characters');
  return reasoning;
}

function stripAnsiFromCliOutput(text: string): string {
  // eslint-disable-next-line no-control-regex
  return String(text ?? '')
    .replace(
      /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[A-Z@-_]/g,
      '',
    )
    .replace(/\r/g, '');
}

function createHubAgentModelCatalogService(): AgentModelCatalogService {
  return new AgentModelCatalogService(
    {
      discoverCodexModels: async () => {
        const models = await discoverCodexModels();
        await saveCodexCatalog(models);
        return models;
      },
      runContainer: async (containerName, command, timeoutMs) =>
        dvmExec(containerName, 'bash', ['-lc', command], { timeoutMs }),
      runHost: async (command, timeoutMs) =>
        runHostCommand('bash', ['-lc', command], { timeoutMs }),
      hostModelListCommand: (agentId) =>
        agentId === 'blip' ? `${resolveBlipPromptCommand('host')} --list-models` : null,
      ensureContainerAgent: async (agentId, target) => {
        if (agentId !== 'blip' || !target.containerName) return;
        await upgradeDroneDaemonInContainer({
          containerName: target.containerName,
          containerPort: Number(target.containerPort ?? 7777),
        });
      },
      timeoutMs: defaultSeedBootstrapTimeoutMs,
    },
    createAgentModelCatalogStore(),
  );
}

function sharedAgentCatalogTarget(opts: {
  runtime?: DroneRuntime;
  containerName?: string;
  containerPort?: number;
}): AgentModelCatalogTarget {
  const runtime = opts.runtime ?? 'container';
  return {
    runtime,
    ...(opts.containerName ? { containerName: opts.containerName } : {}),
    ...(opts.containerPort ? { containerPort: opts.containerPort } : {}),
  };
}

async function isHostBuiltinAgentInstalled(agentId: BuiltinAgentId): Promise<boolean> {
  if (agentId === 'blip') return true;
  return (await checkHostCommand(agentModelCatalogAdapter(agentId).binary)).available;
}

async function readCodexLastTurnRuntime(opts: {
  runtime: DroneRuntime;
  containerName: string;
  threadId: string;
}): Promise<AgentTurnRuntimeMetadata> {
  const threadId = String(opts.threadId ?? '').trim();
  if (!/^[0-9a-f-]{20,64}$/i.test(threadId)) return {};
  const script = [
    'set -euo pipefail',
    'roots=("${CODEX_HOME:-$HOME/.codex}/sessions" "$HOME/.codex/sessions" "/root/.codex/sessions" "/dvm-data/home/.codex/sessions")',
    'files=()',
    'for root in "${roots[@]}"; do',
    '  [ -d "$root" ] || continue',
    `  while IFS= read -r file; do files+=("$file"); done < <(find "$root" -type f -name ${bashQuote(`*${threadId}*.jsonl`)} -print 2>/dev/null)`,
    'done',
    '[ "${#files[@]}" -gt 0 ] || exit 1',
    'file=$(printf "%s\\n" "${files[@]}" | sort | tail -n 1)',
    `grep '"type":"turn_context"' -- "$file" | tail -n 1`,
  ].join('\n');
  const result =
    opts.runtime === 'host'
      ? await runHostCommand('bash', ['-lc', script], {
          timeoutMs: defaultSeedBootstrapTimeoutMs(),
        })
      : await dvmExec(opts.containerName, 'bash', ['-lc', script], {
          timeoutMs: defaultSeedBootstrapTimeoutMs(),
        });
  if (result.code !== 0) return {};
  const parsed = parseCodexRolloutRuntime(result.stdout);
  const model = normalizeChatModel(parsed.model);
  const reasoning = normalizeChatReasoning(parsed.reasoning);
  return {
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
  };
}

async function resolveCodexTurnRuntime(opts: {
  parsed: { model?: string; reasoning?: string; threadId: string | null };
  pendingModel: string | null;
  runtime: DroneRuntime;
  containerName: string;
  fallbackThreadId?: string | null;
}): Promise<AgentTurnRuntimeMetadata> {
  const parsedModel = normalizeChatModel(opts.parsed.model);
  const parsedReasoning = normalizeChatReasoning(opts.parsed.reasoning);
  const knownModel = parsedModel ?? opts.pendingModel;
  const rollout =
    knownModel && parsedReasoning
      ? {}
      : await readCodexLastTurnRuntime({
          runtime: opts.runtime,
          containerName: opts.containerName,
          threadId: String(opts.parsed.threadId ?? opts.fallbackThreadId ?? ''),
        }).catch(() => ({}));
  const model = knownModel ?? rollout.model;
  const reasoning = parsedReasoning ?? rollout.reasoning;
  return {
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
  };
}

async function cliSupportsModelFlag(opts: {
  bin: string;
  runtime: DroneRuntime;
  containerName?: string;
  cwd?: string | null;
  /** Defaults to `model`; older CLIs lack newer flags such as Claude's `effort`. */
  flag?: string;
}): Promise<boolean> {
  const flag = opts.flag ?? 'model';
  const keyBase =
    opts.runtime === 'host'
      ? String(opts.cwd ?? '').trim() || 'host'
      : String(opts.containerName ?? '').trim() || 'container';
  const key = `${opts.runtime}:${keyBase}::${opts.bin}${flag === 'model' ? '' : `::${flag}`}`;
  const now = Date.now();
  const cached = cliModelFlagSupportCache.get(key);
  if (cached && now - cached.atMs < CLI_MODEL_FLAG_CACHE_TTL_MS) return cached.supported;
  const r =
    opts.runtime === 'host'
      ? await runHostCommand('bash', ['-lc', `${opts.bin} --help`], {
          cwd: String(opts.cwd ?? '').trim() || undefined,
          timeoutMs: defaultSeedBootstrapTimeoutMs(),
        })
      : await dvmExec(String(opts.containerName ?? ''), 'bash', ['-lc', `${opts.bin} --help`], {
          timeoutMs: defaultSeedBootstrapTimeoutMs(),
        });
  const text = stripAnsiFromCliOutput(`${r.stdout || ''}\n${r.stderr || ''}`);
  const supported = new RegExp(`\\B--${flag}\\b`, 'i').test(text);
  cliModelFlagSupportCache.set(key, { atMs: now, supported });
  return supported;
}

function createHubRuntimeGraph(
  nativeChatRuntimePort: ReturnType<typeof createNativeChatRuntimePort>,
  mcpProjectionFeature: ReturnType<typeof createMcpProjectionFeature>,
) {
  let promptRuntime: any;
  let dockerSnapshotRuntime: any;
  const promptSkillSyncWarnings = new Set<string>();
  const syncSetService = createSyncSetService({
    loadRegistry,
    updateRegistry,
    normalizeDroneIdentity,
    droneRuntime,
    withLockedDroneContainer,
    nowIso,
    logWarn: (message, meta) => {
      hubLog('warn', message, meta);
    },
    logInfo: (message, meta) => {
      hubLog('info', message, meta);
    },
  });
  const { resolveManagedChatMcpEnv, syncManagedFilesForDrone } = mcpProjectionFeature;

  const chatSessionRuntime = createChatSessionRuntime({
    applyChatReconciliationInStore,
    assertChatAgentSupportedForDrone,
    bashQuote,
    buildAutoRenamedChatCandidate,
    buildContainerManagedEnvLines,
    buildEnvExportLines,
    chatHasActiveDockerSnapshot: (...args: any[]) =>
      dockerSnapshotRuntime.chatHasActiveDockerSnapshot(...args),
    chatHasReconcilablePendingPrompts: (...args: any[]) =>
      promptRuntime.chatHasReconcilablePendingPrompts(...args),
    countTranscriptTurnsFromStore,
    defaultChatAgentConfigForDrone,
    defaultSeedBootstrapTimeoutMs,
    dockerSnapshotAfterAgentMessageEnabledForChat: (...args: any[]) =>
      dockerSnapshotRuntime.dockerSnapshotAfterAgentMessageEnabledForChat(...args),
    droneRuntime,
    dvmExec,
    dvmSessionStart,
    enqueueReconcile: (...args: any[]) => promptRuntime.enqueueReconcile(...args),
    ensureDaemonPromptEventSubscription: (...args: any[]) =>
      promptRuntime.ensureDaemonPromptEventSubscription(...args),
    failStaleDockerSnapshotsForChat: (...args: any[]) =>
      dockerSnapshotRuntime.failStaleDockerSnapshotsForChat(...args),
    hubChatSessionName,
    hubLog,
    importChatFromRegistry,
    importDroneChatsFromRegistry,
    importTranscriptTurnsFromRegistry,
    isGeneratedChatName,
    listChatsFromStore,
    loadRegistry,
    migrateInMemoryChatStateForRename: (...args: any[]) =>
      promptRuntime.migrateInMemoryChatStateForRename(...args),
    normalizeAgentPermissionMode,
    normalizeAgentPlan,
    normalizeBuiltinAgentId,
    normalizeChatImageAttachmentRefs: (...args: any[]) =>
      promptRuntime.normalizeChatImageAttachmentRefs(...args),
    normalizeChatModel,
    normalizeChatName,
    normalizeChatReasoning,
    normalizeContainerPath,
    normalizeDockerSnapshot: (...args: any[]) =>
      dockerSnapshotRuntime.normalizeDockerSnapshot(...args),
    normalizeDroneIdentity,
    normalizePendingStartupPrompts,
    nativeChatHasHistory: (chatId: string) => nativeChatRuntimePort.hasHistory(chatId),
    nowIso,
    parseChatNameForMutation,
    patchChatMetadataInStore,
    pruneCompletedPendingPrompts: (...args: any[]) =>
      promptRuntime.pruneCompletedPendingPrompts(...args),
    readChatFromStore,
    readChatMetadataFromStore,
    readChatRowsFromStore,
    readChatVersionFromStore,
    readPendingPrompts: (...args: any[]) => promptRuntime.readPendingPrompts(...args),
    readPendingStartupPrompts: (...args: any[]) => promptRuntime.readPendingStartupPrompts(...args),
    readTranscriptTurnsFromStore,
    renameChatInStore,
    resolveBuiltinTmuxCommand,
    resolveCanonicalDroneOrPendingForReadRef,
    resolveContainerTerminalShellCommand,
    resolveDroneOrPendingForReadRef,
    resolveHubAgentCommand,
    resolveNameSuggestionLlmSettings,
    resolvePendingCodexApprovalsForNeverAsk: (...args: any[]) =>
      promptRuntime.resolvePendingCodexApprovalsForNeverAsk(...args),
    runHostCommand,
    sanitizeTmuxSessionName,
    stableResponseFingerprint,
    startupPromptToPendingPrompt,
    suggestDroneNameFromMessage,
    transcriptTurnsSourceHash,
    updateChatInStore,
    updateRegistry,
    updateTranscriptTurnInStore,
    upsertChatInStore,
  });

  const {
    HUB_WEB_TERMINAL_DEFAULT_TAIL_LINES,
    HUB_WEB_TERMINAL_MAX_BYTES,
    HUB_WEB_TERMINAL_MAX_TAIL_LINES,
    assertReadOnlySupportedForAgent,
    autoRenameGeneratedChatFromFirstPrompt,
    buildNewChatEntry,
    chatSnapshotResponseBody,
    claimChatAutoRenameFromFirstPrompt,
    clampInt,
    clampIntParam,
    copyChatAttachmentsToHost,
    ensureChatEntry,
    ensureChatEntryCopiedFromChat,
    ensureClaudeSessionId,
    ensureCursorChatId,
    ensureHubChatSessionRunning,
    ensureHubSessionRunning,
    ensureOpenCodeSessionId,
    getChatEntry,
    importResolvedChatToStore,
    importResolvedDroneChatsToStore,
    inferChatAgent,
    openCodeSessionTitle,
    parseOptionalNonNegativeInt,
    projectCanonicalChatToRegistry,
    projectCanonicalChatsToRegistry,
    readChatSnapshot,
    resolveChatTmuxCommand,
    setChatAgentConfig,
    shouldAutoRenameChatOnPrompt,
    updateTranscriptTurnById,
  } = chatSessionRuntime;

  const createDroneChat = createDroneChatCreator({
    captureNativeChatCheckpoint: nativeChatRuntimePort.captureCheckpoint,
    buildNewChatEntry,
    cloneNativeChatSession: nativeChatRuntimePort.cloneSession,
    copyNativeChatConfiguration: nativeChatRuntimePort.copyConfiguration,
    createChatInStore,
    deleteChatFromStore,
    getChatEntry,
    importDroneChatsFromRegistry,
    inferChatAgent,
    listChatsFromStore,
    nowIso,
    projectCanonicalChatsToRegistry,
    readChatFromStore,
  });

  dockerSnapshotRuntime = createDockerSnapshotRuntime({
    chatHasActivePendingPromptsForSummary: (...args: any[]) =>
      promptRuntime.chatHasActivePendingPromptsForSummary(...args),
    droneRuntime,
    droneStatus,
    enqueuePendingPromptPump: (...args: any[]) => promptRuntime.enqueuePendingPromptPump(...args),
    hubLog,
    inferChatAgent,
    makeClient,
    normalizeChatName,
    normalizeDroneIdentity,
    nowIso,
    projectCanonicalChatToRegistry,
    readChatFromStore,
    resolveDroneOrPendingForReadRef: resolveCanonicalDroneOrPendingForReadRef,
    resolveHostPort,
    rollbackTranscriptToTurnInStore,
    runHostCommand,
    stopAllDroneChatActivity: (...args: any[]) => promptRuntime.stopAllDroneChatActivity(...args),
    updateTranscriptTurnById,
    updateTranscriptTurnInStore,
    upsertTranscriptTurnInStore,
  });

  const {
    chatHasActiveDockerSnapshot,
    collectDockerSnapshotImageRefsFromChatEntry,
    collectDockerSnapshotImageRefsFromDroneEntry,
    collectDroneRuntimeDiagnostics,
    compactDiagnosticError,
    dockerContainerId,
    dockerContainerSizeBytes,
    dockerSnapshotAfterAgentMessageEnabledForChat,
    dockerSnapshotTotalsForDroneEntry,
    failStaleDockerSnapshotsForChat,
    isStaleDockerExecErrorMessage,
    maybeStartDockerSnapshotForTranscriptTurn,
    normalizeDockerSnapshot,
    removeDockerSnapshotImagesBestEffort,
    restoreDockerSnapshotForTranscriptTurn,
  } = dockerSnapshotRuntime;

  promptRuntime = createChatPromptRuntime({
    NON_REPO_HOME_CWD,
    PROMPT_SKILL_SYNC_WARNINGS: promptSkillSyncWarnings,
    UPGRADE_DAEMON_READY_TIMEOUT_MS,
    applyChatReconciliationInStore,
    applyPendingDisplayNameToProvisionedDrone,
    autoRenameGeneratedChatFromFirstPrompt,
    assertReadOnlySupportedForAgent,
    bashQuote,
    buildChatAttachmentsDirectory,
    buildChatImageAttachmentRefs,
    buildContainerManagedEnvLines,
    buildEnvExportLines,
    chatAttachmentsStorageRootForDrone,
    chatHasActiveDockerSnapshot,
    chatNameExists,
    cliSupportsModelFlag,
    cloneChatEntryForDroneClone,
    collectDroneRuntimeDiagnostics,
    compactDiagnosticError,
    commitDroneMetadataPatch,
    copyChatAttachmentsToContainer,
    copyChatAttachmentsToHost,
    createDronePendingPromptStore,
    createDroneChat,
    createDroneProvisioningController,
    createDroneRuntime,
    defaultDaemonReadyTimeoutMs,
    defaultPendingPromptEnqueueRetryDelayMs,
    defaultPromptEnqueueTimeoutMs,
    defaultRepoSeedTimeoutMs,
    droneCodexPromptApprovalResolve,
    dronePromptCancel,
    dronePromptEnqueue,
    droneCodexPromptEnqueue,
    dronePromptGet,
    droneHealth,
    droneStatus,
    droneRuntime,
    dvmExec,
    dvmSessionType,
    dvmStart,
    dvmStop,
    ensureChatEntry,
    ensureClaudeSessionId,
    ensureContainerDroneDaemonSession,
    ensureCursorChatId,
    ensureHubChatSessionRunning,
    ensureOpenCodeSessionId,
    failStaleDockerSnapshotsForChat,
    formatTranscriptJobFailure,
    getChatEntry,
    hubChatSessionName,
    hubLog,
    importChatFromRegistry,
    importContainerDroneRuntime,
    inferChatAgent,
    isDraftChatEntry,
    isNotFoundErrorMessage,
    listChatsFromStore,
    loadRegistry,
    looksLikeTransientPromptEnqueueError,
    launchHostDroneDaemon,
    makeClient,
    maybeBootstrapPromptFromTranscript,
    maybeStartDockerSnapshotForTranscriptTurn,
    normalizeAgentPermissionMode,
    normalizeAgentApprovalPolicy,
    normalizeBuiltinAgentId,
    normalizeChatModel,
    normalizeChatName,
    normalizeChatReasoning,
    normalizeContainerPath,
    normalizeDroneCwdForRuntime,
    normalizeDroneIdentity,
    normalizePendingPromptState,
    normalizePendingPromptText,
    normalizePendingStartupPrompts,
    normalizeSubmittedAtIso,
    notifyDroneChatWrite: (droneId: string, chatName: string) =>
      hubChangeEvents.emitChatWrite(droneId, chatName),
    nowIso,
    openCodeSessionTitle,
    parseBlipJobTranscript,
    parseCodexJobTranscript,
    parsePiJobTranscript,
    parseSeedAgent,
    parseStructuredAgentJobTranscript,
    promptNativeChat: nativeChatRuntimePort.prompt,
    stopNativeChat: nativeChatRuntimePort.stop,
    nativeChatIsBusy: nativeChatRuntimePort.isBusy,
    nativeChatError: nativeChatRuntimePort.error,
    nativeChatLatestAssistantText: nativeChatRuntimePort.latestAssistantText,
    projectCanonicalChatToRegistry,
    promptWithImageAttachments,
    readBuiltinTranscriptSessionId,
    readChatAttachmentsFromRefs,
    readChatFromStore,
    readChatMetadataFromStore,
    readChatRowsFromStore,
    readTranscriptTurnsByIdsFromStore,
    resetTranscriptStoreForTests,
    resolveBlipPromptCommand,
    resolveCanonicalDroneEnvironmentConfig,
    resolveCanonicalDroneOrPendingForReadRef,
    resolveChatTmuxCommand,
    resolveCodexTurnRuntime,
    resolveDroneDaemonClientForEntry,
    resolveEffectiveLlmProvider,
    resolveEffectiveProviderApiKeySettings,
    resolveHostPort,
    resolveManagedChatMcpEnv,
    resolvePendingDroneDisplayName,
    resolveTranscriptPromptAt,
    sameAgentPlan,
    setChatAgentConfig,
    setDroneHubMetaByIdentity,
    shouldRetryFailedPendingPrompt,
    sleepMs,
    stalePendingPromptState,
    startupPromptToPendingPrompt,
    syncManagedFilesForDrone,
    syncSetService,
    unsupportedHostCustomAgentError,
    updateTranscriptTurnById,
    upgradeDroneDaemonInContainer,
    waitForDroneDaemonReady,
    withDroneOpLock,
    withLockedDroneContainer,
    withTimeout,
  });

  const {
    attachmentOnlyPromptLabel,
    busyChatNamesForDrone,
    cancelQueuedPendingPrompt,
    chatHasActivePendingPromptsForSummary,
    chatHasReconcilablePendingPrompts,
    chatRequiresCodexApprovalForSummary,
    chatReconciliationQueue,
    createOrEnqueueNewChatAction,
    createOrEnqueuePromptUnified,
    daemonPromptEventMonitor,
    dequeueProvisioning,
    enqueuePendingPromptPump,
    enqueueProvisioning,
    enqueueProvisioningForAllPending,
    enqueueReconcile,
    ensureDaemonPromptEventSubscription,
    isSafePromptId,
    looksLikeContainerAlreadyRunningError,
    looksLikeContainerNotRunningError,
    looksLikeMissingContainerError,
    looksLikeRepoUnavailableError,
    migrateInMemoryChatStateForRename,
    normalizeChatImageAttachmentRefs,
    pendingPromptsFromChatEntry,
    promoteQueuedNewChatAction,
    resolveInterruptedPendingPrompt,
    pruneCompletedPendingPrompts,
    pushPendingPrompt,
    pushPendingStartupPrompt,
    readPendingPrompts,
    readPendingStartupPrompts,
    resumePendingPromptChats,
    runDroneLifecycleAction,
    stopAllDroneChatActivity,
    stopChatResponse,
    startPromptRuntimeBackgroundWork,
    stopPromptRuntimeBackgroundWork,
    stopSingleDroneChatActivity,
    stopTranscriptPendingPrompts,
    transcriptTurnIdsFromEntry,
  } = promptRuntime;

  return {
    chatSessionRuntime,
    createDroneChat,
    dockerSnapshotRuntime,
    promptRuntime,
    syncSetService,
  };
}

function isNotFoundErrorMessage(msg: string): boolean {
  const s = String(msg ?? '')
    .trim()
    .toLowerCase();
  return s.startsWith('404') || s === 'not found' || s.includes('not found');
}

async function upgradeDroneDaemonInContainer(opts: {
  containerName: string;
  containerPort: number;
}) {
  // Stage the built daemon runtime first. Do not remove the active runtime until
  // the replacement has a runnable daemon.js.
  const runtimeDir = resolveDroneDaemonRuntimeDir();
  await assertDroneDaemonRuntimeReady(runtimeDir);
  await assertContainerDroneRuntimePayloadReady(runtimeDir);

  const clearStagedDaemonRuntime = await dvmExec(opts.containerName, 'bash', [
    '-lc',
    'mkdir -p /dvm-data/drone && rm -rf /dvm-data/drone/dist.next',
  ]);
  if (clearStagedDaemonRuntime.code !== 0) {
    throw new Error(
      clearStagedDaemonRuntime.stderr ||
        clearStagedDaemonRuntime.stdout ||
        'failed clearing staged daemon runtime in container',
    );
  }
  await dvmCopyToContainer(
    opts.containerName,
    resolveContainerDroneRuntimePayloadDir(runtimeDir),
    '/dvm-data/drone/dist.next',
    { clean: false },
  );
  const verifyStagedDaemonRuntime = await dvmExec(opts.containerName, 'bash', [
    '-lc',
    'test -f /dvm-data/drone/dist.next/daemon.bundle.js -o -f /dvm-data/drone/dist.next/daemon.js || { echo "staged daemon runtime is missing a daemon entry" 1>&2; exit 1; }',
  ]);
  if (verifyStagedDaemonRuntime.code !== 0) {
    throw new Error(
      verifyStagedDaemonRuntime.stderr ||
        verifyStagedDaemonRuntime.stdout ||
        'staged daemon runtime verification failed',
    );
  }
  const activateStagedDaemonRuntime = await dvmExec(opts.containerName, 'bash', [
    '-lc',
    [
      'set -euo pipefail',
      'cd /dvm-data/drone',
      'rm -rf dist.prev',
      'if [ -d dist ]; then mv dist dist.prev; fi',
      'if ! mv dist.next dist; then',
      '  if [ -d dist.prev ] && [ ! -d dist ]; then mv dist.prev dist; fi',
      '  exit 1',
      'fi',
      'rm -rf dist.prev',
    ].join('\n'),
  ]);
  if (activateStagedDaemonRuntime.code !== 0) {
    throw new Error(
      activateStagedDaemonRuntime.stderr ||
        activateStagedDaemonRuntime.stdout ||
        'failed activating staged daemon runtime in container',
    );
  }
  const removeRetiredClis = await dvmExec(opts.containerName, 'bash', [
    '-lc',
    removeRetiredContainerCliScripts(),
  ]);
  if (removeRetiredClis.code !== 0) {
    throw new Error(
      removeRetiredClis.stderr ||
        removeRetiredClis.stdout ||
        'failed removing retired CLIs from container',
    );
  }
  const installBlipCli = await dvmExec(opts.containerName, 'bash', ['-lc', installBlipCliScript()]);
  if (installBlipCli.code !== 0) {
    throw new Error(
      installBlipCli.stderr || installBlipCli.stdout || 'failed installing blip CLI in container',
    );
  }

  // Restart daemon session so new code is loaded.
  await dvmExec(opts.containerName, 'bash', [
    '-lc',
    `tmux kill-session -t ${DRONE_DAEMON_SESSION_NAME} 2>/dev/null || true`,
  ]);
  await dvmSessionStart(
    opts.containerName,
    DRONE_DAEMON_SESSION_NAME,
    'bash',
    ['-lc', buildContainerDroneDaemonLaunchScript(opts.containerPort)],
    true,
  );
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function waitForFile(p: string, timeoutMs: number, cancelled = () => false): Promise<boolean> {
  const start = Date.now();
  while (!cancelled() && Date.now() - start < timeoutMs) {
    if (await fileExists(p)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !cancelled() && await fileExists(p);
}

function appleScriptQuote(s: string): string {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function spawnTerminalWithBash(
  script: string,
  opts?: { terminal?: string | null; markerPath?: string | null },
): Promise<{ ok: true; launcher: string } | { ok: false; error: string }> {
  const platform = process.platform;
  const requestedRaw = String(opts?.terminal ?? '').trim();
  const requested = requestedRaw === 'terminal' ? 'osascript' : requestedRaw;
  const candidates: Array<{ cmd: string; args: string[] }> = (() => {
    if (platform === 'linux') {
      const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
      if (!hasDisplay) return [];
      return [
        // Prefer terminals that don't depend on a desktop DBus service.
        { cmd: 'kitty', args: ['bash', '-lc', script] },
        { cmd: 'xterm', args: ['-e', 'bash', '-lc', script] },
        // Then system/default emulator choices.
        //
        // NOTE: on Ubuntu/Debian, x-terminal-emulator is often gnome-terminal.wrapper, which does NOT support `-e`.
        // So we try the modern `-- COMMAND...` form first, then fall back to `-e` for emulators that still use it.
        { cmd: 'x-terminal-emulator', args: ['--window', '--', 'bash', '-lc', script] },
        { cmd: 'x-terminal-emulator', args: ['--', 'bash', '-lc', script] },
        { cmd: 'x-terminal-emulator', args: ['-e', 'bash', '-lc', script] },
        // gnome-terminal: try to avoid factory/server handoff issues.
        // Some environments "launch" gnome-terminal but drop the requested command.
        {
          cmd: 'gnome-terminal',
          args: ['--disable-factory', '--wait', '--window', '--', 'bash', '-lc', script],
        },
        { cmd: 'gnome-terminal', args: ['--wait', '--window', '--', 'bash', '-lc', script] },
        { cmd: 'gnome-terminal', args: ['--wait', '--', 'bash', '-lc', script] },
        { cmd: 'konsole', args: ['-e', 'bash', '-lc', script] },
        { cmd: 'alacritty', args: ['-e', 'bash', '-lc', script] },
      ];
    }

    if (platform === 'darwin') {
      const shellCmd = `bash -lc ${bashQuote(script)}`;
      return [
        {
          cmd: 'osascript',
          args: [
            '-e',
            `tell application "Terminal" to do script "${appleScriptQuote(shellCmd)}"`,
            '-e',
            'tell application "Terminal" to activate',
          ],
        },
      ];
    }

    if (platform === 'win32') {
      const psScript = `bash -lc '${String(script).replace(/'/g, "''")}'`;
      return [
        { cmd: 'wt', args: ['bash', '-lc', script] },
        { cmd: 'powershell.exe', args: ['-NoExit', '-Command', psScript] },
        { cmd: 'pwsh', args: ['-NoExit', '-Command', psScript] },
      ];
    }

    return [];
  })();

  if (platform === 'linux' && candidates.length === 0) {
    return { ok: false, error: 'No DISPLAY/WAYLAND_DISPLAY set; cannot spawn a GUI terminal.' };
  }
  if (candidates.length === 0) {
    return { ok: false, error: `Terminal launching is not supported on platform: ${platform}` };
  }

  const primary =
    requested && requested !== 'auto' ? candidates.filter((c) => c.cmd === requested) : candidates;

  if (requested && requested !== 'auto' && primary.length === 0) {
    return { ok: false, error: `Unknown terminal: ${requested}` };
  }

  // Marker file is used to confirm the terminal actually started `bash -lc <script>`.
  // Some terminals (notably gnome-terminal wrappers) can "spawn" successfully but fail to
  // launch a window/command due to DBus/session issues, while still returning 0.
  const markerPath = opts?.markerPath ? String(opts.markerPath) : null;

  const errors: string[] = [];
  const tryList = async (
    list: Array<{ cmd: string; args: string[] }>,
  ): Promise<{ ok: true; launcher: string } | null> => {
    for (const c of list) {
      // Remove any prior marker.
      if (markerPath) {
        try {
          await fs.rm(markerPath, { force: true });
        } catch {
          // ignore
        }
      }

      const result = await new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
        let settled = false;
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        const done = (v: { ok: true } | { ok: false; error: string }) => {
          if (settled) return;
          settled = true;
          clearTimeout(graceTimer);
          if (v.ok) child.unref();
          resolve(v);
        };

        const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', env: process.env });
        let exited = false;
        let exitCode: number | null = null;
        let exitSignal: NodeJS.Signals | null = null;

        child.once('exit', (code, signal) => {
          exited = true;
          exitCode = typeof code === 'number' ? code : null;
          exitSignal = signal ?? null;
        });

        child.once('spawn', () => {
          // A confirmed wrapper launch can complete immediately; keep the
          // grace period only for launchers without a marker yet.
          if (markerPath) void waitForFile(markerPath, 800, () => settled).then((started) => {
            if (started) done({ ok: true });
          });
          // Some terminal emulators will spawn then immediately exit non-zero if they can't
          // connect to the GUI session (DBus/DISPLAY/etc). Give it a brief window to fail,
          // otherwise treat as success and detach.
          graceTimer = setTimeout(() => {
            if (exited) {
              if (exitCode != null && exitCode !== 0) {
                done({
                  ok: false,
                  error: `exited with code ${exitCode}${exitSignal ? ` (signal ${exitSignal})` : ''}`,
                });
                return;
              }
              if (exitCode == null && exitSignal) {
                done({ ok: false, error: `exited by signal ${exitSignal}` });
                return;
              }
            }
            if (exited && exitCode == null && !exitSignal) {
              done({ ok: false, error: 'exited immediately' });
              return;
            }
            try {
              child.unref();
            } catch {
              // ignore
            }
            done({ ok: true });
          }, 800);
        });
        child.once('error', (err: any) => {
          done({ ok: false, error: err?.message ?? String(err) });
        });
      });

      if (result.ok) {
        if (markerPath) {
          const markerTimeoutMs =
            c.cmd === 'gnome-terminal' || c.cmd === 'x-terminal-emulator'
              ? 15000
              : c.cmd === 'osascript'
                ? 12000
                : 6000;
          const started = await waitForFile(markerPath, markerTimeoutMs);
          if (!started) {
            errors.push(`${c.cmd}: launched but did not start command (no marker)`);
            // Avoid launching additional windows when one terminal already opened but dropped
            // the command. Return a failure so the UI can offer manual fallback instead.
            return null;
          }
          try {
            await fs.rm(markerPath, { force: true });
          } catch {
            // ignore
          }
        }
        return { ok: true, launcher: `${c.cmd} ${c.args.join(' ')}` };
      }

      errors.push(`${c.cmd}: ${result.error}`);
    }

    return null;
  };

  const primaryOk = await tryList(primary);
  if (primaryOk) return primaryOk;

  return {
    ok: false,
    error:
      `Failed to launch a terminal emulator.${requested && requested !== 'auto' ? ` Requested: ${requested}.` : ''}\n\n` +
      errors.join('\n'),
  };
}

function createHubLifecycleFeatures(
  runtimeGraph: any,
  nativeChatRuntimePort: ReturnType<typeof createNativeChatRuntimePort>,
  resourceSubscriptionRuntimePort: ReturnType<typeof createResourceSubscriptionRuntimePort>,
) {
  const droneLifecycleRuntime = createDroneLifecycleRuntime({
    cleanupQuarantineWorktree,
    collectDockerSnapshotImageRefsFromDroneEntry: (...args: any[]) =>
      runtimeGraph.dockerSnapshotRuntime.collectDockerSnapshotImageRefsFromDroneEntry(...args),
    deleteCanonicalDroneLifecycle,
    dequeueProvisioning: (...args: any[]) =>
      runtimeGraph.promptRuntime.dequeueProvisioning(...args),
    droneRuntime,
    dvmContainerExists,
    dvmRemove,
    fleetDescendantIdsForActor,
    gitTopLevel,
    // Bun has no SQLite adapter; there the registry is the cheap compatibility base.
    loadDroneLifecycleIndex: async () => readCanonicalDroneLifecycleModel() ?? (await loadRegistry()),
    loadDroneEntryForRemoval: async (droneId: string, lifecycleEntry: any) => {
      const projected = readDroneChatCleanupProjectionFromStore({ droneId });
      if (!projected.available) {
        const registry: any = await loadRegistry();
        return registry?.drones?.[droneId] ?? registry?.pending?.[droneId] ?? lifecycleEntry;
      }
      return { ...lifecycleEntry, chats: projected.chats, trashedChats: projected.trashedChats };
    },
    looksLikeMissingContainerError: (...args: any[]) =>
      runtimeGraph.promptRuntime.looksLikeMissingContainerError(...args),
    normalizeDroneIdentity,
    permanentlyDeleteCanonicalDrone,
    quarantineWorktreePath,
    removeDockerSnapshotImagesBestEffort: (...args: any[]) =>
      runtimeGraph.dockerSnapshotRuntime.removeDockerSnapshotImagesBestEffort(...args),
    revokeMcpAccessTokensForDrone,
    sleepMs,
    stopAllDroneChatActivity: (...args: any[]) =>
      runtimeGraph.promptRuntime.stopAllDroneChatActivity(...args),
  });

  const trashRuntime = createTrashRuntime({
    CHAT_NAME_MAX_LEN,
    DRONE_DISPLAY_NAME_MAX_LEN,
    allocateUntitledDisplayName,
    trashChatInStore,
    trashRetentionMs,
    buildNewChatEntry: (...args: any[]) =>
      runtimeGraph.chatSessionRuntime.buildNewChatEntry(...args),
    collectDockerSnapshotImageRefsFromChatEntry: (...args: any[]) =>
      runtimeGraph.dockerSnapshotRuntime.collectDockerSnapshotImageRefsFromChatEntry(...args),
    collectDockerSnapshotImageRefsFromDroneEntry: (...args: any[]) =>
      runtimeGraph.dockerSnapshotRuntime.collectDockerSnapshotImageRefsFromDroneEntry(...args),
    deleteTrashedChatFromStore,
    deleteNativeChatSessionsForDrone: (droneEntry: any) =>
      nativeChatRuntimePort.deleteSessions(droneEntry),
    droneDisplayNameExists,
    droneRuntime,
    dvmContainerExists,
    dvmStart,
    hubLog,
    importTrashedChatsFromRegistry,
    importDroneChatsFromRegistry,
    listExpiredTrashedChatsFromStore,
    listCanonicalDroneLifecycleForRead,
    listChatsFromStore,
    loadRegistry,
    looksLikeContainerAlreadyRunningError: (...args: any[]) =>
      runtimeGraph.promptRuntime.looksLikeContainerAlreadyRunningError(...args),
    normalizeChatName,
    normalizeDroneIdentity,
    nowIso,
    parseTrashRetentionId,
    parseTrashRuntimePolicy,
    pauseResourceSubscriptionsForDrone: (droneId: string, droneEntry: any) =>
      resourceSubscriptionRuntimePort.pauseForDrone(
        droneId,
        resourceSubscriptionChatIds(droneEntry),
      ),
    permanentlyDeleteCanonicalDrone,
    readChatFromStore,
    readDroneChatCleanupProjectionFromStore,
    removeDockerSnapshotImagesBestEffort: (...args: any[]) =>
      runtimeGraph.dockerSnapshotRuntime.removeDockerSnapshotImagesBestEffort(...args),
    removeDroneRuntimeArtifacts: droneLifecycleRuntime.removeDroneRuntimeArtifacts,
    restoreTrashedChatInStore,
    resumeResourceSubscriptionsForChat: (chatId: string) =>
      resourceSubscriptionRuntimePort.resumeForChat(chatId),
    resumeResourceSubscriptionsForDrone: (droneId: string, droneEntry: any) =>
      resourceSubscriptionRuntimePort.resumeForDrone(
        droneId,
        resourceSubscriptionChatIds(droneEntry),
      ),
    revokeMcpAccessTokensForDrone,
    updateRegistry,
    upsertCanonicalDroneLifecycle,
  });

  return { trashRuntime, droneLifecycleRuntime };
}

async function resolveHostPort(container: string, containerPort: number): Promise<number | null> {
  try {
    const ports = await dvmPorts(container);
    const match = ports.find((p) => p.containerPort === containerPort);
    return match ? match.hostPort : null;
  } catch {
    return null;
  }
}

function makeClient(hostPort: number, token: string) {
  return { baseUrl: `http://127.0.0.1:${hostPort}`, token };
}

function resolveHubAgentCommand(): string {
  // CLI-agnostic by design: this is just a command run inside tmux.
  // Override via env for other CLIs (e.g. "my-agent --foo").
  return String(process.env.DRONE_HUB_AGENT_CMD ?? '').trim() || 'agent --approve-mcps';
}

function resolveBuiltinTmuxCommand(agent: BuiltinAgentId): string {
  if (agent === 'cursor') {
    return String(process.env.DRONE_HUB_CURSOR_CMD ?? '').trim() || 'agent --approve-mcps';
  }
  if (agent === 'codex') {
    return String(process.env.DRONE_HUB_CODEX_CMD ?? '').trim() || 'codex';
  }
  if (agent === 'claude') {
    return String(process.env.DRONE_HUB_CLAUDE_CMD ?? '').trim() || 'claude';
  }
  if (agent === 'opencode') {
    return String(process.env.DRONE_HUB_OPENCODE_CMD ?? '').trim() || 'opencode';
  }
  if (agent === 'pi') {
    return String(process.env.DRONE_HUB_PI_CMD ?? '').trim() || 'pi';
  }
  if (agent === 'blip') {
    return String(process.env.DRONE_HUB_BLIP_CMD ?? '').trim() || 'blip';
  }
  return resolveHubAgentCommand();
}

function resolveBlipPromptCommand(runtime: DroneRuntime): string {
  if (runtime === 'host') {
    return `node ${bashQuote(path.join(resolveDroneDaemonRuntimeDir(), 'blip.js'))}`;
  }
  return 'blip';
}

function resolveHubTerminalShellCommand(): string {
  return resolveContainerTerminalShellCommand(process.env);
}

function defaultBuiltinChatAgentIdForDrone(droneEntry: any): BuiltinAgentId {
  return String(droneEntry?.fleet?.createdBy ?? '').trim() ? 'codex' : 'cursor';
}

function defaultChatAgentConfigForDrone(droneEntry: any): ChatAgentConfig {
  return { kind: 'builtin', id: defaultBuiltinChatAgentIdForDrone(droneEntry) };
}

function llmProviderEnvLogMeta() {
  const raw = String(process.env.DRONE_HUB_LLM_PROVIDER ?? '').trim();
  return {
    pid: process.pid,
    llmProviderEnv: parseLlmProvider(raw),
    llmProviderEnvRaw: raw || null,
  };
}

async function logProviderApiKeyResolution(
  level: 'info' | 'warn' | 'error',
  message: string,
  provider: LlmProviderId,
  meta?: Record<string, unknown>,
) {
  hubLog(level, message, {
    ...llmProviderEnvLogMeta(),
    provider,
    keyDiagnostics: await collectProviderApiKeyDiagnostics(provider),
    ...(meta ?? {}),
  });
}

async function logHubLlmStartupSnapshot() {
  const [openai, gemini, codex, openrouter, cerebras] = await Promise.all([
    collectProviderApiKeyDiagnostics('openai'),
    collectProviderApiKeyDiagnostics('gemini'),
    collectProviderApiKeyDiagnostics('codex'),
    collectProviderApiKeyDiagnostics('openrouter'),
    collectProviderApiKeyDiagnostics('cerebras'),
  ]);
  hubLog('info', 'hub llm configuration snapshot', {
    ...llmProviderEnvLogMeta(),
    cwd: process.cwd(),
    openai,
    gemini,
    codex,
    openrouter,
    cerebras,
  });
}

async function suggestCreatedDroneNameDirect(input: {
  droneId: string;
  prompt: string;
}): Promise<string> {
  const source = 'mobile-create-auto-rename';
  const { provider, ...resolved } = await resolveNameSuggestionLlmSettings();
  if (!resolved.apiKey) {
    await logProviderApiKeyResolution(
      'warn',
      'name-from-message rejected: missing naming provider credentials',
      provider,
      {
        source,
        requestedDroneId: input.droneId,
        messageLength: input.prompt.length,
      },
    );
    throw new Error(`Configure credentials for the automatic naming provider (${provider}) in Settings.`);
  }
  const name = await retryTemporaryNameSuggestion(
    () =>
      suggestDroneNameFromMessage(input.prompt, {
        provider,
        apiKey: resolved.apiKey!,
        style: 'display',
      }),
    {
      onRetry: ({ attempt, delayMs, error }) => {
        hubLog('warn', 'name-from-message temporary failure; retrying', {
          provider,
          source,
          requestedDroneId: input.droneId,
          attempt,
          delayMs,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
  hubLog('info', 'name-from-message suggested', {
    provider,
    source,
    requestedDroneId: input.droneId,
    suggestedName: name,
    messageLength: input.prompt.length,
  });
  return name;
}

async function createDictatedCompanionNote(text: unknown) {
  return await createCompanionNote(text, {
    suggestTitle: async (noteText) => {
      const { provider, ...resolved } = await resolveNameSuggestionLlmSettings();
      if (!resolved.apiKey) {
        throw new Error(`Configure credentials for the automatic naming provider (${provider}) in Settings.`);
      }
      return await suggestNoteTitleFromText(noteText, { provider, apiKey: resolved.apiKey });
    },
    log: hubLog,
  });
}

function normalizeContainerMcpUrl(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  const normalized = value.replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('invalid container MCP URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('container MCP URL must be an http(s) URL');
  }
  if (parsed.pathname !== '/mcp') {
    throw new Error('container MCP URL must point to /mcp');
  }
  if (parsed.hash) {
    throw new Error('container MCP URL must not include a URL fragment');
  }
  return parsed.toString().replace(/\/+$/, '');
}

type DroneHubApiServerOptions = {
  port: number;
  host?: string;
  containerMcpHost?: string;
  containerMcpPort?: number;
  containerMcpUrl?: string;
  apiToken: string;
  deviceMeshIngressPort?: number;
  mcpToken?: string;
  allowedOrigins?: string[];
  onListening?: (state: {
    host: string;
    port: number;
    containerMcp: { host: string; port: number; url: string } | null;
  }) => void | Promise<void>;
};

export async function startDroneHubApiServer(opts: DroneHubApiServerOptions) {
  const lifecycle = createBackgroundLifecycle((resource, error) => {
    hubLog('warn', 'background resource stop failed', {
      resource,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  try {
    return await startDroneHubApiServerWithLifecycle(opts, lifecycle);
  } catch (error) {
    await lifecycle.stop();
    throw error;
  }
}

async function startDroneHubApiServerWithLifecycle(
  opts: DroneHubApiServerOptions,
  lifecycle: BackgroundLifecycle,
) {
  const { register: registerBackgroundResource, stop: stopBackgroundResources } = lifecycle;
  const stopMemoryDiagnostics = startHubMemoryDiagnostics({ log: hubLog });
  if (stopMemoryDiagnostics) {
    registerBackgroundResource('memory diagnostics', async () => stopMemoryDiagnostics());
  }
  const nativeChatRuntimePort = createNativeChatRuntimePort();
  const resourceSubscriptionRuntimePort = createResourceSubscriptionRuntimePort();
  const mcpProjectionFeature = createMcpProjectionFeature();
  const {
    bindConfig: bindMcpProjectionConfig,
    isManagedChatMcpAvailable,
    isManagedChatMcpAvailableForRead,
    syncMcpServersForDrone,
    syncSkillLibraryForDrone,
  } = mcpProjectionFeature;
  const runtimeGraph = createHubRuntimeGraph(nativeChatRuntimePort, mcpProjectionFeature);
  const {
    chatSessionRuntime,
    createDroneChat,
    dockerSnapshotRuntime,
    promptRuntime,
    syncSetService,
  } = runtimeGraph;
  const { trashRuntime, droneLifecycleRuntime } = createHubLifecycleFeatures(
    runtimeGraph,
    nativeChatRuntimePort,
    resourceSubscriptionRuntimePort,
  );
  const filesystemRuntime = createHubFilesystemFeature(runtimeGraph);
  const {
    assistantFilesystemService,
    buildFsSearchScript,
    handleFsActionRoute,
    handleFsUploadRoute,
    hostFsErrorStatus,
    hostMimeType,
    listHostFsDirectory,
    normalizeFsPathForRuntime,
    parseFsSearchOutput,
    readHostFileBytes,
  } = filesystemRuntime;
  const { removeDroneById, removeDroneTreeById } = droneLifecycleRuntime;
  const {
    trashChatById,
    trashDroneById,
    cleanupExpiredTrashedChats,
    deleteTrashedChatById,
    normalizeTrashRetention,
    normalizeTrashRuntimePolicy,
    parseIsoToMs,
    removeTrashedDroneById,
    resolveTrashDeleteAtIso,
    restoreTrashedChatById,
    restoreTrashedDroneById,
    startTrashCleanupScheduler,
    stopTrashCleanupScheduler,
    triggerTrashCleanup,
  } = trashRuntime;
  const {
    HUB_WEB_TERMINAL_DEFAULT_TAIL_LINES,
    HUB_WEB_TERMINAL_MAX_BYTES,
    HUB_WEB_TERMINAL_MAX_TAIL_LINES,
    assertReadOnlySupportedForAgent,
    autoRenameGeneratedChatFromFirstPrompt,
    buildNewChatEntry,
    chatSnapshotResponseBody,
    claimChatAutoRenameFromFirstPrompt,
    clampIntParam,
    ensureChatEntry,
    ensureHubChatSessionRunning,
    ensureHubSessionRunning,
    getChatEntry,
    importResolvedChatToStore,
    importResolvedDroneChatsToStore,
    inferChatAgent,
    parseOptionalNonNegativeInt,
    projectCanonicalChatToRegistry,
    projectCanonicalChatsToRegistry,
    readChatSnapshot,
    resolveChatTmuxCommand,
    setChatAgentConfig,
    shouldAutoRenameChatOnPrompt,
  } = chatSessionRuntime;
  const {
    chatHasActiveDockerSnapshot,
    collectDockerSnapshotImageRefsFromChatEntry,
    collectDockerSnapshotImageRefsFromDroneEntry,
    collectDroneRuntimeDiagnostics,
    dockerContainerId,
    dockerContainerSizeBytes,
    dockerSnapshotAfterAgentMessageEnabledForChat,
    dockerSnapshotTotalsForDroneEntry,
    isStaleDockerExecErrorMessage,
    removeDockerSnapshotImagesBestEffort,
    restoreDockerSnapshotForTranscriptTurn,
  } = dockerSnapshotRuntime;
  const {
    attachmentOnlyPromptLabel,
    busyChatNamesForDrone,
    cancelQueuedPendingPrompt,
    chatHasReconcilablePendingPrompts,
    chatRequiresCodexApprovalForSummary,
    chatReconciliationQueue,
    claudeBackgroundTasksForChat,
    createOrEnqueueNewChatAction,
    createOrEnqueuePromptUnified,
    dequeueProvisioning,
    editQueuedPendingPrompt,
    enqueuePendingPromptPump,
    enqueueProvisioning,
    enqueueProvisioningForAllPending,
    enqueueReconcile,
    ensureDaemonPromptEventSubscription,
    isSafePromptId,
    looksLikeContainerNotRunningError,
    looksLikeMissingContainerError,
    looksLikeRepoUnavailableError,
    migrateInMemoryChatStateForRename,
    promoteQueuedNewChatAction,
    resolveInterruptedPendingPrompt,
    pushPendingPrompt,
    pushPendingStartupPrompt,
    resumePendingPromptChats,
    runDroneLifecycleAction,
    startPromptRuntimeBackgroundWork,
    stopAllDroneChatActivity,
    stopChatResponse,
    stopPromptRuntimeBackgroundWork,
    stopSingleDroneChatActivity,
    stampPendingPromptSender,
  } = promptRuntime;
  let releaseMcpProjectionConfig = () => {};
  let releaseNativeChatRuntimePort = () => {};
  let releaseResourceSubscriptionRuntimePort = () => {};
  registerBackgroundResource('runtime ports', async () => {
    releaseMcpProjectionConfig();
    releaseNativeChatRuntimePort();
    releaseResourceSubscriptionRuntimePort();
  });
  startPromptRuntimeBackgroundWork();
  registerBackgroundResource('prompt runtime', stopPromptRuntimeBackgroundWork);
  chatSessionRuntime.start();
  registerBackgroundResource('chat state maintenance', async () => chatSessionRuntime.close());
  chatReconciliationQueue.clearRetries();
  loadHubEnv();
  await logHubLlmStartupSnapshot();
  const agentModelCatalogService = createHubAgentModelCatalogService();
  const discoverAndRememberModelsForBuiltinAgent = (input: {
    containerName?: string;
    containerPort?: number;
    runtime?: DroneRuntime;
    agentId: BuiltinAgentId;
    forceRefresh?: boolean;
  }) => {
    const standard = agentModelCatalogService.get({
      agentId: input.agentId,
      target: sharedAgentCatalogTarget(input),
      forceRefresh: input.forceRefresh,
    });
    if (input.agentId !== 'codex') return standard;
    return Promise.all([standard, getCodexOpenRouterCatalog(input.forceRefresh)]).then(([catalog, openrouter]) => ({
      ...catalog,
      models: [...catalog.models, ...openrouter.models],
      ...('stale' in openrouter && openrouter.stale ? { stale: true } : {}),
      ...('error' in openrouter ? { error: [catalog.error, openrouter.error].filter(Boolean).join(' ') } : {}),
    }));
  };
  const host = opts.host ?? '127.0.0.1';
  const containerMcpHost = String(opts.containerMcpHost ?? '').trim();
  const containerMcpPort = Number(opts.containerMcpPort ?? NaN);
  const containerMcpRequestedUrl = normalizeContainerMcpUrl(opts.containerMcpUrl);
  const apiToken = String(opts.apiToken ?? '').trim();
  if (!apiToken) throw new Error('missing hub API token');
  const mcpToken = String(opts.mcpToken ?? '').trim();
  if (mcpToken) {
    await revokeLegacyProjectedDroneMcpTokens();
    // Complete the one-time catalog migration before the request listener starts.
    // Latency-sensitive MCP access reads can then stay canonical and read-only.
    await listMcpServers();
  }
  const renameDroneCommand = createRenameDroneCommand({
    displayNameMaxLength: DRONE_DISPLAY_NAME_MAX_LEN,
    findDroneIdByRef,
    loadRegistry,
    log: hubLog,
    normalizeDisplayName: normalizeDroneDisplayName,
    normalizeDroneIdentity,
    notifyRegistryWrite: () => hubChangeEvents.emitRegistryWrite(),
    persistDisplayName: renameDroneDisplayName,
  });
  const hubApplication = createHubApplication({
    renameDrone: renameDroneCommand,
    deleteGroupDependencies: {
      listCanonicalGroups,
      // Targets need lifecycle fields only; the full projection holds every transcript.
      loadRegistry: async () => readCanonicalDroneLifecycleModel() ?? (await loadRegistry()),
      normalizeDroneIdentity,
      deleteCanonicalGroupArtifacts,
      dequeueProvisioning,
      removeDroneById,
      deleteCanonicalDroneLifecycleBatch,
    },
    fleetActorDependencies: {
      resolveDrone: async (ref) =>
        (globalThis as any).Bun
          ? await resolveDroneOrPendingForReadRef(ref)
          : await resolveCanonicalDroneOrPendingForReadRef(ref),
    },
  });
  const pendingHubApplicationEvents: HubApplicationEvent[] = [];
  let handleHubApplicationEvent = (event: HubApplicationEvent) => {
    pendingHubApplicationEvents.push(event);
  };
  const unsubscribeHubApplicationEvents = hubApplication.events.subscribe((event) => {
    handleHubApplicationEvent(event);
  });
  registerBackgroundResource('Hub application events', async () => {
    unsubscribeHubApplicationEvents();
  });
  configureChatAttachmentUploads(droneRootPath('chat-attachment-uploads'));
  const globalShortcutService = new GlobalShortcutService();
  await globalShortcutService.start();
  registerBackgroundResource('global shortcuts', async () => globalShortcutService.close());
  const sidebarCommands = createSidebarCommandService(hubApplication);
  let actualPort = opts.port;
  const speechClips = createSpeechClipService({
    resolveGroqApiKey: async () => (await resolveGroqApiKeySettings()).apiKey,
    resolveLanguage: async () => (await resolveEffectiveVoiceInputSettings()).language,
    log: hubLog,
  });
  const deviceMesh = await createDeviceMeshService({
    rootDir: droneRootPath('device-mesh'),
    recordSpeechClip: (input) => speechClips.record(input),
    apiToken,
    sidebarCommands,
    hubServices: hubApplication,
    localHubBaseUrl: () => `http://127.0.0.1:${actualPort}`,
    ingressPort: opts.deviceMeshIngressPort,
    createdDroneAutoRename: {
      suggestName: suggestCreatedDroneNameDirect,
      renameDrone: async ({ droneId, ...input }) => {
        await renameDroneCommand({ droneRef: droneId, ...input });
      },
    },
  });

  const allowedOrigins = new Set<string>();
  for (const o of opts.allowedOrigins ?? []) {
    const n = normalizeOrigin(o);
    if (n) allowedOrigins.add(n);
  }

  const resolveCurrentHubStateFallback = (
    rootDir: string,
    req: http.IncomingMessage,
  ): ManagedHubState => {
    const apiPort = actualPort;
    let uiPort = 0;
    const candidateUrl =
      typeof req.headers.origin === 'string'
        ? req.headers.origin
        : typeof req.headers.referer === 'string'
          ? req.headers.referer
          : '';
    if (candidateUrl) {
      try {
        const parsed = new URL(candidateUrl);
        const parsedPort = Number(parsed.port);
        if (Number.isFinite(parsedPort) && parsedPort > 0) uiPort = parsedPort;
      } catch {
        // ignore
      }
    }
    return {
      version: 1,
      pid: process.pid,
      apiHost: host,
      apiPort,
      uiPort,
      containerMcp:
        containerMcpHost && Number.isFinite(containerMcpPort) && containerMcpPort > 0
          ? {
              host: containerMcpHost,
              port: Math.floor(containerMcpPort),
              url:
                containerMcpRequestedUrl ||
                `http://host.docker.internal:${Math.floor(containerMcpPort)}/mcp`,
            }
          : null,
      startedAt: new Date().toISOString(),
      logPath: path.join(rootDir, 'hub.log'),
      buildId: null,
      launchEnv: null,
    };
  };

  const readManagedHubStateAtRootOrFallback = async (
    rootDir: string,
    req: http.IncomingMessage,
  ): Promise<ManagedHubState> => {
    try {
      return await readManagedHubStateAtRoot(rootDir);
    } catch (error: any) {
      const message = String(error?.message ?? error ?? '');
      if (/no such file/i.test(message) || /invalid hub state/i.test(message)) {
        return resolveCurrentHubStateFallback(rootDir, req);
      }
      throw error;
    }
  };

  // Best-effort: resume any pending provisioning after hub restarts.
  // (Pending entries are persisted in the registry, but the in-memory queue is not.)
  try {
    // Ensure a legacy-only installation has completed its lightweight
    // lifecycle import before the synchronous canonical read model is used.
    await listCanonicalDroneLifecycleForRead('real');
    const regAny: any = readCanonicalActiveDroneModel() ?? (await loadRegistry());
    enqueueProvisioningForAllPending(regAny);
    // Best-effort: resume only unfinished durable prompts after hub restarts.
    // Daemons for idle drones are recovered lazily when their next prompt is delivered.
    try {
      const drones =
        regAny?.drones && typeof regAny.drones === 'object' ? Object.entries(regAny.drones) : [];
      const activeDroneIds = new Set(drones.map(([droneId]) => String(droneId)));
      for (const pendingChat of await resumePendingPromptChats()) {
        if (!activeDroneIds.has(pendingChat.droneId)) continue;
        const nextAttemptMs = Date.parse(pendingChat.nextAttemptAt);
        const delayMs = Number.isFinite(nextAttemptMs)
          ? Math.max(0, nextAttemptMs - Date.now())
          : 0;
        if (delayMs > 0) {
          promptRuntime.schedulePendingPromptPumpRetry(
            pendingChat.droneId,
            pendingChat.chatName,
            delayMs,
          );
        } else {
          enqueuePendingPromptPump(pendingChat.droneId, pendingChat.chatName);
        }
      }
    } catch {
      // ignore (best-effort)
    }
  } catch {
    // ignore (best-effort)
  }

  startTrashCleanupScheduler();
  registerBackgroundResource('trash cleanup', stopTrashCleanupScheduler);
  startRegistryBackupScheduler();
  registerBackgroundResource('registry backups', stopRegistryBackupScheduler);

  const wss = createTerminalWebSocketServer({
    isStaleSessionError: isStaleDockerExecErrorMessage,
    captureLegacySnapshot: (context) => captureLegacyTerminalSnapshot(context, (command, args) =>
      context.runtime === 'host'
        ? runHostCommand(command, args, { timeoutMs: 2500 })
        : dvmExec(context.containerName!, command, args, { timeoutMs: 2500 })),
  });

  const callLocalHubApi = async (
    method: 'POST' | 'DELETE',
    pathname: string,
    body?: unknown,
  ): Promise<any> => {
    const response = await fetch(`http://127.0.0.1:${actualPort}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${apiToken}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data: any = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: text };
      }
    }
    if (!response.ok) {
      throw Object.assign(new Error(data?.error ?? `${response.status} ${response.statusText}`), {
        status: response.status,
      });
    }
    return data;
  };

  const {
    assistantPromptDrains,
    assistantService,
    blipAssistantHost,
    buildAssistantDroneSummariesFromRegistry,
    emitWhiteboardChange,
    submitAssistantPrompt,
    subscribeWhiteboardChanges,
    unsubscribeDeviceMeshAssistantChanges,
    writeAssistantSseEvent,
  } = createAssistantRuntime({
    assistantFilesystemService,
    busyChatNamesForDrone,
    deviceMesh,
    normalizeDroneIdentity,
    normalizePendingStartupPrompts,
    nowIso,
    hubServices: hubApplication,
    onNativePromptQueueChanged: ({ droneId, chatName }) => {
      hubChangeEvents.emitChatWrite(droneId, chatName);
      promptRuntime.enqueuePendingPromptPump(droneId, chatName);
    },
    onNativeThreadStateChanged: () => {
      hubChangeEvents.emitSummaryChange();
    },
    summarizeDroneActivity,
  });
  const companionTelemetry = new CompanionTelemetryService({
    database: getHubDatabase(),
    log: hubLog,
  });
  const companionWorkspaces = new CompanionWorkspaceService(assistantService, deviceMesh);
  const companionRuntime = new CompanionRuntime({
    resourceSubscriptions: () => resourceSubscriptionService,
    workspaces: companionWorkspaces,
    hubServices: hubApplication,
    buildDroneSummaries: buildAssistantDroneSummariesFromRegistry,
    telemetry: companionTelemetry,
    // Defined with the subscription service below; only called once a Companion session subscribes.
    resolveSubscriptionWorkspace: (ref) => resolveCompanionSubscriptionWorkspace(ref),
  });
  const companionMirrors = new CompanionMirrorService((event, payload, operation, deviceId) =>
    deviceMesh.broadcastCapabilityEvent('companion', event, payload, operation, deviceId ? [deviceId] : undefined));
  const companionWss = createCompanionWebSocketServer(companionRuntime, companionMirrors);
  deviceMesh.registerCapability(
    createCompanionCapability(companionRuntime, deviceMesh.broadcastCapabilityEvent, companionWorkspaces, companionMirrors, createDictatedCompanionNote, {
      isDeviceConnected: deviceMesh.isDeviceConnected,
    }),
  );
  registerBackgroundResource('Companion runtime', () => companionRuntime.close());
  registerBackgroundResource('Companion mirrors', async () => companionMirrors.close());
  registerBackgroundResource('device mesh assistant changes', async () => {
    unsubscribeDeviceMeshAssistantChanges();
  });
  const nativeChatLifecycle = new NativeChatLifecycle(assistantService, blipAssistantHost);
  const cloneNativeChatSession = (input: any) =>
    nativeChatLifecycle.clone({ ...input, id: input.targetId });
  const copyNativeChatConfiguration = async (input: any) => {
    await nativeChatLifecycle.ensure({
      id: input.sourceId,
      droneId: input.droneId,
      chatName: input.sourceChatName,
      provider: input.sourceProvider,
      model: input.sourceModel,
      thinkingLevel: input.sourceThinkingLevel,
    });
    await assistantService.cloneNativeThread({
      sourceId: input.sourceId,
      id: input.targetId,
      droneId: input.droneId,
      chatName: input.chatName,
    });
  };
  const nativeChatIsBusy = async (nativeChatId: string) =>
    assistantPromptDrains.has(nativeChatId) ||
    blipAssistantHost.isThreadRunning(nativeChatId) ||
    (await assistantService.nativeThreadIsBusy(nativeChatId));
  const nativeChatError = (nativeChatId: string) =>
    assistantService.nativeThreadError(nativeChatId);
  const nativeChatLatestAssistantText = (nativeChatId: string) =>
    blipAssistantHost.latestAssistantText(nativeChatId);
  const nativeChatHasHistory = async (nativeChatId: string) => {
    if (await assistantService.nativeThreadHasHistory(nativeChatId)) return true;
    try {
      const history = await blipAssistantHost.historyPage(nativeChatId, { limit: 1 });
      return history.entries.length > 0;
    } catch {
      return false;
    }
  };
  const deleteNativeChatSessions = async (droneEntry: any) => {
    const chatEntries = [
      ...Object.values<any>(droneEntry?.chats ?? {}),
      ...Object.values<any>(droneEntry?.trashedChats ?? {}),
    ];
    const nativeChatIds = chatEntries
      .filter((chatEntry) => inferChatAgent(chatEntry, droneEntry).kind === 'native')
      .map((chatEntry) => String(chatEntry?.id ?? '').trim())
      .filter(Boolean);
    await nativeChatLifecycle.deleteMany(nativeChatIds);
  };
  const promptNativeChat = async ({
    repo,
    droneId,
    chatName,
    chatId,
    promptId,
    provider,
    model,
    thinkingLevel,
    agentPermissionMode,
    approvalPolicy,
    deliveryMode,
    submissionSource,
    prompt,
    attachments,
  }: {
    repo?: string;
    droneId: string;
    chatName: string;
    chatId: string;
    promptId?: string;
    provider?: string;
    model?: string;
    thinkingLevel?: string;
    agentPermissionMode?: AgentPermissionMode;
    approvalPolicy?: AgentApprovalPolicy;
    deliveryMode?: 'queue' | 'asap';
    submissionSource?: import('../host/prompt-queue-repository').PromptSubmissionSource;
    prompt: string;
    attachments?: ChatImageAttachment[];
  }) => {
    if (!chatId) throw new Error('native chat has no stable identity');
    const activeNativeTurn = blipAssistantHost.isThreadRunning(chatId);
    if (!activeNativeTurn) {
      await nativeChatLifecycle.ensureForPrompt({
        repo,
        id: chatId,
        droneId,
        chatName,
        provider,
        model,
        thinkingLevel,
        agentPermissionMode,
        approvalPolicy,
      });
    }
    // A native chat hands attachments to the model or its artifacts store as bytes.
    const nativeAttachments = await inlineChatAttachments(Array.isArray(attachments) ? attachments : []);
    const promptImages = validateAssistantPromptImages(
      nativeAttachments
        .filter((attachment) => String(attachment?.mime ?? '').startsWith('image/'))
        .map((attachment) => ({
          mime: attachment.mime,
          dataBase64: attachment.dataBase64,
        })),
    );
    const uploaded = await saveAssistantArtifactUploads(
      chatId,
      nativeAttachments.filter(
        (attachment) => !String(attachment?.mime ?? '').startsWith('image/'),
      ),
    );
    if (uploaded.length > 0 && (await assistantService.ensureArtifactsWorkspaceEnabled(chatId))) {
      blipAssistantHost.invalidateThread(chatId);
    }
    const references = uploaded.map((file: any) => `- ${file.path}`).join('\n');
    const promptWithFiles = references
      ? `${prompt}${prompt ? '\n\n' : ''}Attached files:\n${references}`
      : prompt;
    await submitAssistantPrompt({
      threadId: chatId,
      promptId,
      prompt: promptWithFiles,
      promptImages,
      deliveryMode,
      submissionSource,
    });
  };
  const stopNativeChat = async (nativeChatId: string) => {
    blipAssistantHost.stopThread(nativeChatId);
    await assistantService.stopThread(nativeChatId);
  };
  releaseNativeChatRuntimePort = nativeChatRuntimePort.bind({
    captureCheckpoint: (threadId) => blipAssistantHost.captureThreadCheckpoint(threadId),
    cloneSession: cloneNativeChatSession,
    copyConfiguration: copyNativeChatConfiguration,
    deleteSessions: deleteNativeChatSessions,
    error: nativeChatError,
    hasHistory: nativeChatHasHistory,
    isBusy: nativeChatIsBusy,
    latestAssistantText: nativeChatLatestAssistantText,
    prompt: promptNativeChat,
    stop: stopNativeChat,
  });

  function writeHubSseEvent(res: http.ServerResponse, event: string, data: any): void {
    if (res.destroyed || res.writableEnded) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  const DRONE_STATUS_SUMMARY_CONCURRENCY = 16;
  const DRONE_SUMMARY_REGISTRY_CACHE_TTL_MS = 1_000;
  const DRONE_SUMMARY_MAINTENANCE_MIN_INTERVAL_MS = 5_000;
  let droneSummaryRegistryCache: { loadedAtMs: number; registry: any } | null = null;
  let droneSummaryRegistryCacheLoad: Promise<any> | null = null;
  let droneSummaryRegistryCacheEpoch = 0;
  let droneSummaryMaintenanceTimeout: ReturnType<typeof setTimeout> | null = null;
  let droneSummaryMaintenanceTask: Promise<void> | null = null;
  let droneSummaryMaintenanceLastStartedAt = 0;
  let droneSummaryMaintenanceStopped = false;
  const canonicalModelCache = new RevisionedSingleFlightCache<'active' | 'summary', any>();

  function hubPerformanceDebugEnabled(): boolean {
    return String(process.env.DRONE_HUB_PERF_DEBUG ?? '').trim() === '1';
  }

  function logSynchronousHubWork(
    label: string,
    durationMs: number,
    meta: Record<string, unknown>,
  ): void {
    if (durationMs < 100 && !hubPerformanceDebugEnabled()) return;
    hubLog(durationMs >= 100 ? 'warn' : 'info', 'hub synchronous work timing', {
      label,
      durationMs: Math.round(durationMs * 10) / 10,
      eventLoopBlockedMs: Math.round(durationMs * 10) / 10,
      ...meta,
    });
  }

  async function loadCanonicalActiveModel(): Promise<any> {
    if ((globalThis as any).Bun) return await loadRegistry();
    return await canonicalModelCache.getOrLoad('active', async () => {
      const phases: Array<{ name: string; durationMs: number; rowCount: number }> = [];
      const readStartedAt = performance.now();
      const activeModel = readCanonicalActiveDroneModel((phase) => phases.push(phase));
      const readDurationMs = performance.now() - readStartedAt;
      if (activeModel) {
        logSynchronousHubWork('canonical active drone read', readDurationMs, { phases });
      }
      return activeModel ?? (await loadRegistry());
    });
  }

  async function loadCanonicalLifecycleModel(): Promise<any> {
    if ((globalThis as any).Bun) return await loadRegistry();
    return readCanonicalDroneLifecycleModel() ?? (await loadRegistry());
  }

  async function loadCanonicalSummaryModel(timing?: {
    record: (name: string, durationMs: number) => void;
  }): Promise<any> {
    if ((globalThis as any).Bun) return await loadRegistry();
    return await canonicalModelCache.getOrLoad('summary', async () => {
      const phases: Array<{ name: string; durationMs: number; rowCount: number }> = [];
      const readStartedAt = performance.now();
      const summaryModel = readCanonicalDroneSummaryModel((phase) => {
        phases.push(phase);
        const timingName = `sqlite${phase.name[0].toUpperCase()}${phase.name.slice(1)}`;
        timing?.record(timingName, phase.durationMs);
      });
      const readDurationMs = performance.now() - readStartedAt;
      if (summaryModel) {
        logSynchronousHubWork('canonical drone summary read', readDurationMs, { phases });
      }
      const projectionStartedAt = performance.now();
      const model = summaryModel ?? (await loadRegistry());
      if (!summaryModel) {
        timing?.record('compatibilityProjection', performance.now() - projectionStartedAt);
      }
      return model;
    });
  }

  async function mapDroneRegistrySummaryConcurrent<T, R>(
    items: T[],
    limitRaw: number,
    fn: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const limit = Math.max(1, Math.floor(limitRaw || 1));
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await fn(items[index], index);
      }
    });
    await Promise.all(workers);
    return results;
  }

  const droneStatusRuntime = createDroneStatusRuntime({
    loadModel: loadCanonicalLifecycleModel,
    log: hubLog,
    makeClient,
    normalizeDroneId: normalizeDroneIdentity,
    normalizeRuntime: normalizeDroneRuntime,
    onChanged: (source) => scheduleDroneRegistryBroadcasterRefresh(source === 'startup' ? 0 : 50),
    onTiming: (timing) => {
      if (timing.totalMs < 250 && !hubPerformanceDebugEnabled()) return;
      hubLog(timing.totalMs >= 250 ? 'warn' : 'info', 'drone status refresh timing', {
        ...timing,
        totalMs: Math.round(timing.totalMs * 10) / 10,
        phases: timing.phases.map((phase) => ({
          ...phase,
          durationMs: Math.round(phase.durationMs * 10) / 10,
        })),
      });
    },
    readStatus: droneStatus,
    resolveHostPort,
    reviveDaemon: async (drone) =>
      await runtimeGraph.promptRuntime.reviveDroneDaemon(drone, DAEMON_REVIVE_READY_TIMEOUT_MS),
  });
  const cachedDroneStatusSummaryForEntry = droneStatusRuntime.cachedForEntry;

  function invalidateDroneSummaryRegistryCache(): void {
    droneSummaryRegistryCacheEpoch += 1;
    droneSummaryRegistryCache = null;
    droneSummaryRegistryCacheLoad = null;
  }

  async function loadDroneRegistryForSummary(timing?: {
    record: (name: string, durationMs: number) => void;
  }): Promise<any> {
    if (
      droneSummaryRegistryCache &&
      Date.now() - droneSummaryRegistryCache.loadedAtMs < DRONE_SUMMARY_REGISTRY_CACHE_TTL_MS
    ) {
      return droneSummaryRegistryCache.registry;
    }
    if (!droneSummaryRegistryCacheLoad) {
      const loadEpoch = droneSummaryRegistryCacheEpoch;
      const loadPromise = loadCanonicalSummaryModel(timing)
        .then((registry) => {
          if (loadEpoch === droneSummaryRegistryCacheEpoch) {
            droneSummaryRegistryCache = { loadedAtMs: Date.now(), registry };
          }
          return registry;
        })
        .finally(() => {
          if (droneSummaryRegistryCacheLoad === loadPromise) {
            droneSummaryRegistryCacheLoad = null;
          }
        });
      droneSummaryRegistryCacheLoad = loadPromise;
    }
    return await droneSummaryRegistryCacheLoad;
  }

  const scheduleDroneStatusRefresh = droneStatusRuntime.schedule;

  async function auditStartupRegistryPresence(): Promise<void> {
    try {
      // The first call may perform the one-time migration. Keep it ordered so
      // concurrent readers do not each parse and attempt the same legacy seed.
      const real = await listCanonicalDroneLifecycleForRead('real');
      const remaining = await Promise.all([
        listCanonicalDroneLifecycleForRead('pending'),
        listCanonicalDroneLifecycleForRead('trashed'),
      ]);
      const canonical = [real, ...remaining];
      let drones: number;
      let pending: number;
      let trashed: number;
      if (canonical.every((records) => records != null)) {
        [drones, pending, trashed] = canonical.map((records) => records?.length ?? 0);
      } else {
        const regAny: any = await loadRegistry();
        drones = Object.keys(regAny?.drones ?? {}).length;
        pending = Object.keys(regAny?.pending ?? {}).length;
        trashed = Object.keys(regAny?.trashed ?? {}).length;
      }
      if (drones + pending + trashed > 0) return;

      let containerNames: string[] = [];
      try {
        containerNames = await dvmLs();
      } catch (error: any) {
        hubLog('warn', 'registry startup empty and container audit unavailable', {
          drones,
          pending,
          trashed,
          error: error?.message ?? String(error),
        });
        return;
      }

      const droneContainers = containerNames
        .map((name) => String(name ?? '').trim())
        .filter((name) =>
          /^drone-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name),
        );
      if (droneContainers.length === 0) return;

      hubLog('error', 'registry startup empty while containers exist', {
        drones,
        pending,
        trashed,
        containerCount: droneContainers.length,
        sampleContainers: droneContainers.slice(0, 20),
      });
    } catch (error: any) {
      hubLog('warn', 'registry startup audit failed', { error: error?.message ?? String(error) });
    }
  }

  function enqueueDroneRegistryReconcilers(regAny: any): void {
    enqueueProvisioningForAllPending(regAny);
    try {
      for (const [droneId, d] of Object.entries(regAny.drones ?? {})) {
        const id = normalizeDroneIdentity(droneId);
        if (!id) continue;
        if (!d || typeof d !== 'object') continue;
        if (!(d as any)?.chats || typeof (d as any).chats !== 'object') continue;
        for (const [chatName, entry] of Object.entries((d as any).chats)) {
          if (chatHasReconcilablePendingPrompts(entry)) {
            ensureDaemonPromptEventSubscription(id);
            enqueueReconcile(id, String(chatName));
          }
        }
      }
    } catch {
      // ignore
    }
  }

  async function reconcileSeedingPromptCompletion(regAny: any): Promise<void> {
    const hubPatches: Array<{ id: string; hub: any | null }> = [];
    for (const [droneId, d] of Object.entries(regAny.drones ?? {}) as any[]) {
      const hub = d?.hub;
      if (!hub || String(hub?.phase ?? '') !== 'seeding') continue;
      const id = normalizeDroneIdentity(droneId);
      if (!id) continue;
      let changedForDrone = false;
      let nextHub: any = hub;
      let promptId = String(nextHub?.promptId ?? '').trim();

      if (!promptId) {
        const chats = d?.chats && typeof d.chats === 'object' ? Object.values(d.chats) : [];
        for (const entry of chats as any[]) {
          const pending = Array.isArray(entry?.pendingPrompts) ? entry.pendingPrompts : [];
          const candidate = pending.find((p: any) => {
            const pendingId = String(p?.id ?? '').trim();
            const st = String(p?.state ?? '').trim();
            return Boolean(pendingId) && st !== 'failed';
          });
          const candidateId = String(candidate?.id ?? '').trim();
          if (!candidateId) continue;
          promptId = candidateId;
          nextHub = { ...nextHub, promptId };
          changedForDrone = true;
          break;
        }
      }

      // Current provisioning treats the initial prompt as durable queue work,
      // not as part of runtime startup. Older records can still carry a
      // `seeding` marker for that queued prompt. There is no daemon job to poll
      // yet, so polling it only produces a swallowed 404 and leaves the UI
      // permanently gated behind the stale phase.
      if (nextHub && promptId && hasQueuedPromptWithId(d, promptId)) {
        nextHub = null;
        changedForDrone = true;
      }

      if (nextHub && promptId) {
        const token = typeof d.token === 'string' ? d.token : '';
        const containerName = String(d?.containerName ?? d?.name ?? '').trim();
        const hostPort =
          typeof d.hostPort === 'number' && Number.isFinite(d.hostPort)
            ? d.hostPort
            : await resolveHostPort(containerName || String(d.name ?? ''), d.containerPort);
        if (hostPort && token) {
          try {
            const r: any = await dronePromptGet(makeClient(hostPort, token), promptId);
            const job = r?.job ?? null;
            const st = String(job?.state ?? '').trim();
            if (st === 'done') {
              nextHub = null;
              changedForDrone = true;
            } else if (st === 'failed') {
              nextHub = {
                phase: 'error',
                message: String(job?.error ?? 'Seed failed'),
                updatedAt: nowIso(),
              };
              changedForDrone = true;
            }
          } catch {
            // ignore; keep seeding
          }
        }
      }

      if (changedForDrone) {
        if (nextHub == null) {
          delete d.hub;
        } else {
          d.hub = nextHub;
        }
        hubPatches.push({ id, hub: nextHub ?? null });
      }
    }
    if (hubPatches.length === 0) return;
    try {
      for (const p of hubPatches) {
        const id = normalizeDroneIdentity(p?.id);
        if (!id) continue;
        await commitDroneMetadataPatch({
          droneId: id,
          state: 'real',
          eventType: 'drone.seeding-status.reconciled',
          transform: (d) => {
            if (p.hub == null) {
              delete d.hub;
            } else {
              d.hub = p.hub;
            }
            return d;
          },
        });
      }
    } catch {
      // ignore
    }
  }

  async function autoClearStaleRepoConflictHubErrors(regAny: any): Promise<void> {
    const autoClearedConflictErrors = new Map<string, 'pull' | 'push'>();
    for (const [droneIdRaw, d] of Object.entries(regAny.drones ?? {}) as any[]) {
      const droneId = normalizeDroneIdentity(droneIdRaw);
      if (!droneId) continue;
      if (
        String(d?.hub?.phase ?? '')
          .trim()
          .toLowerCase() !== 'error'
      )
        continue;
      const lastPullMode = String(d?.repo?.lastPull?.mode ?? '')
        .trim()
        .toLowerCase();
      const lastPushMode = String(d?.repo?.lastPush?.mode ?? '')
        .trim()
        .toLowerCase();
      const conflictMode: 'pull' | 'push' | null =
        lastPushMode === 'drone-conflicts-ready'
          ? 'push'
          : lastPullMode === 'host-conflicts-ready'
            ? 'pull'
            : null;
      if (!conflictMode) continue;

      try {
        let resolved = false;
        if (conflictMode === 'pull') {
          const repoPathRaw = String(d?.repoPath ?? '').trim();
          if (!repoPathRaw) continue;
          const repoRoot = await gitTopLevel(repoPathRaw);
          const changes = await gitRepoChangesSummary(repoRoot);
          resolved = Number(changes?.counts?.conflicted ?? 0) === 0;
        } else {
          const name = String(d?.name ?? '').trim() || droneId;
          const repoPathInContainer = droneRepoPathInContainer(d);
          const unmerged = await withLockedDroneContainer(
            { requestedDroneName: name, droneEntry: d },
            async ({ containerName }) => {
              return await droneUnmergedFiles({ containerName, repoPathInContainer });
            },
          );
          resolved = unmerged.length === 0;
        }

        if (resolved) {
          delete d.hub;
          d.repo = d.repo ?? {};
          if (conflictMode === 'pull') d.repo.lastPullError = null;
          else d.repo.lastPushError = null;
          autoClearedConflictErrors.set(droneId, conflictMode);
        }
      } catch {
        // ignore; keep current hub error until we can verify repo state
      }
    }
    if (autoClearedConflictErrors.size === 0) return;
    try {
      const cleared = Array.from(autoClearedConflictErrors.entries());
      for (const [rawDroneId, conflictMode] of cleared) {
        const droneId = normalizeDroneIdentity(rawDroneId);
        if (!droneId) continue;
        await commitDroneMetadataPatch({
          droneId,
          state: 'real',
          eventType: 'drone.repo-conflict.cleared',
          transform: (d) => {
            if (
              String(d?.hub?.phase ?? '')
                .trim()
                .toLowerCase() === 'error'
            )
              delete d.hub;
            d.repo = d.repo ?? {};
            if (conflictMode === 'pull' && typeof d.repo.lastPullError === 'string')
              d.repo.lastPullError = null;
            if (conflictMode === 'push' && typeof d.repo.lastPushError === 'string')
              d.repo.lastPushError = null;
            return d;
          },
        });
      }
    } catch {
      // ignore
    }
  }

  function runDroneSummaryMaintenance(source: string): Promise<void> {
    if (droneSummaryMaintenanceTask) return droneSummaryMaintenanceTask;
    droneSummaryMaintenanceLastStartedAt = Date.now();
    const task = (async () => {
      const startedAt = performance.now();
      const phases: Array<{ name: string; durationMs: number }> = [];
      const record = (name: string, phaseStartedAt: number) => {
        phases.push({ name, durationMs: performance.now() - phaseStartedAt });
      };
      try {
        let phaseStartedAt = performance.now();
        const regAny: any = await loadCanonicalSummaryModel();
        record('loadModel', phaseStartedAt);
        phaseStartedAt = performance.now();
        enqueueDroneRegistryReconcilers(regAny);
        record('enqueueReconcilers', phaseStartedAt);
        phaseStartedAt = performance.now();
        await reconcileSeedingPromptCompletion(regAny);
        record('reconcileSeeding', phaseStartedAt);
        phaseStartedAt = performance.now();
        await autoClearStaleRepoConflictHubErrors(regAny);
        record('clearRepoConflicts', phaseStartedAt);
      } catch (e: any) {
        hubLog('warn', 'drone summary maintenance failed', {
          source,
          error: e?.message ?? String(e),
        });
      } finally {
        const totalMs = performance.now() - startedAt;
        if (totalMs >= 250 || hubPerformanceDebugEnabled()) {
          hubLog(totalMs >= 250 ? 'warn' : 'info', 'drone summary maintenance timing', {
            source,
            totalMs: Math.round(totalMs * 10) / 10,
            phases: phases.map((phase) => ({
              ...phase,
              durationMs: Math.round(phase.durationMs * 10) / 10,
            })),
          });
        }
      }
    })().finally(() => {
      if (droneSummaryMaintenanceTask === task) {
        droneSummaryMaintenanceTask = null;
      }
    });
    droneSummaryMaintenanceTask = task;
    return task;
  }

  function registryNeedsDroneSummaryMaintenance(regAny: any): boolean {
    if (Object.keys(regAny?.pending ?? {}).length > 0) return true;
    for (const d of Object.values(regAny?.drones ?? {}) as any[]) {
      if (String(d?.hub?.phase ?? '') === 'seeding') return true;
      if (
        String(d?.hub?.phase ?? '')
          .trim()
          .toLowerCase() === 'error'
      ) {
        const lastPullMode = String(d?.repo?.lastPull?.mode ?? '')
          .trim()
          .toLowerCase();
        const lastPushMode = String(d?.repo?.lastPush?.mode ?? '')
          .trim()
          .toLowerCase();
        if (lastPushMode === 'drone-conflicts-ready' || lastPullMode === 'host-conflicts-ready')
          return true;
      }
      for (const entry of Object.values(d?.chats ?? {}) as any[]) {
        if (chatHasReconcilablePendingPrompts(entry)) return true;
      }
    }
    return false;
  }

  function scheduleDroneSummaryMaintenance(source: string, delayMs = 0): void {
    if (droneSummaryMaintenanceStopped) return;
    if (droneSummaryMaintenanceTimeout) return;
    const sinceLastStartMs = Date.now() - droneSummaryMaintenanceLastStartedAt;
    const throttleMs = Math.max(0, DRONE_SUMMARY_MAINTENANCE_MIN_INTERVAL_MS - sinceLastStartMs);
    droneSummaryMaintenanceTimeout = setTimeout(
      () => {
        droneSummaryMaintenanceTimeout = null;
        void runDroneSummaryMaintenance(source);
      },
      Math.max(0, delayMs, throttleMs),
    );
    (droneSummaryMaintenanceTimeout as any).unref?.();
  }

  async function loadPreparedDroneRegistryForSummary(
    source: string,
    timing?: { record: (name: string, durationMs: number) => void },
  ): Promise<any> {
    const regAny = await loadDroneRegistryForSummary(timing);
    if (registryNeedsDroneSummaryMaintenance(regAny)) {
      scheduleDroneSummaryMaintenance(source, 0);
    }
    return regAny;
  }

  function buildPendingDroneSummary(regAny: any, p: any): any {
    const runtime = normalizeDroneRuntime(p?.runtime);
    const repoAttached = Boolean(String(p?.repoPath ?? '').trim());
    const phase = String(p?.phase ?? 'starting') as PendingPhase;
    const seed = p?.seed;
    const activity = summarizeDroneActivity(p);
    const hasSeed =
      seed &&
      typeof seed === 'object' &&
      (Boolean((seed as any)?.agent) ||
        Boolean(String((seed as any)?.prompt ?? '').trim()) ||
        Boolean(String((seed as any)?.chatName ?? '').trim()) ||
        Boolean(String((seed as any)?.cwd ?? '').trim()));
    const message =
      typeof p?.message === 'string'
        ? p.message
        : phase === 'draft'
          ? 'Draft'
          : phase === 'error'
            ? 'Failed'
            : hasSeed
              ? 'Seeding…'
              : 'Starting…';
    const err = typeof p?.error === 'string' ? p.error : null;
    const hubPhase: any =
      phase === 'draft'
        ? 'draft'
        : phase === 'error'
          ? 'error'
          : phase === 'seeding'
            ? 'seeding'
            : 'starting';
    const startupChats = [
      ...new Set(
        normalizePendingStartupPrompts((p as any)?.startupQueuedPrompts).map(
          (item) => item.chatName,
        ),
      ),
    ].filter(Boolean);
    const chats = startupChats.length > 0 ? startupChats : ['default'];
    const workflowChild = workflowChildDroneMetadata(p);
    const changeRequestAgents = changeRequestAgentDroneMetadata(p);
    return {
      id: normalizeDroneIdentity(p?.id) || null,
      name: String(p?.name ?? ''),
      group: typeof p?.group === 'string' && p.group.trim() ? p.group.trim() : null,
      groupId: typeof p?.groupId === 'string' && p.groupId.trim() ? p.groupId.trim() : null,
      draft: isDraftDroneEntry(p),
      createdAt: String(p?.createdAt ?? nowIso()),
      lastActivityAt: activity.lastActivityAt,
      lastMessageAt: activity.lastMessageAt,
      lastActivityChat: activity.lastActivityChat,
      fleetParentId: resolveStableDroneOrPendingIdFromRef(regAny, fleetActorConfig(p).createdBy),
      fleetAssignedIds: normalizeFleetAssignedRefsForSummary(
        regAny,
        p?.id,
        fleetActorConfig(p).assigned,
      ),
      ...(workflowChild ? { workflowChild } : {}),
      ...(changeRequestAgents ? { changeRequestAgents } : {}),
      runtime,
      repoAttached,
      repoPath: repoAttached ? String(p?.repoPath ?? '') : '',
      repoBranch: String(p?.repo?.branch ?? '').trim() || null,
      cwd: normalizeDroneCwdForRuntime(p, null),
      ...(runtime === 'container' ? { persistVolume: p?.persistVolume !== false } : {}),
      containerPort:
        typeof p?.containerPort === 'number' && Number.isFinite(p.containerPort)
          ? p.containerPort
          : 7777,
      hostPort: null,
      statusOk: false,
      status: null,
      statusError: phase === 'error' ? (err ?? message ?? 'failed') : null,
      statusChecking: false,
      chats,
      busyChats: [],
      hubPhase,
      hubMessage: phase === 'error' ? (err ?? message ?? null) : message,
      busy: false,
    };
  }

  async function buildDroneDockerSizeSummary(d: any): Promise<{
    totalBytes: number;
    containerWritableBytes: number | null;
    snapshotBytes: number;
    snapshotVirtualBytes: number | null;
    snapshotCount: number;
  }> {
    const runtime = normalizeDroneRuntime(d?.runtime);
    const containerName = String(d?.containerName ?? d?.name ?? '').trim();
    const snapshotTotals = await dockerSnapshotTotalsForDroneEntry(d);
    const containerWritableBytes =
      runtime === 'container' && containerName
        ? await dockerContainerSizeBytes(containerName)
        : null;
    return {
      totalBytes: (containerWritableBytes ?? 0) + snapshotTotals.sizeBytes,
      containerWritableBytes,
      snapshotBytes: snapshotTotals.sizeBytes,
      snapshotVirtualBytes: snapshotTotals.virtualSizeBytes,
      snapshotCount: snapshotTotals.count,
    };
  }

  async function buildRealDroneSummary(
    regAny: any,
    d: any,
    storedReadStates: Record<string, ChatReadState>,
    canonicalMessageAtByChatId: ReadonlyMap<string, string>,
  ): Promise<any> {
    const runtime = normalizeDroneRuntime(d?.runtime);
    const activity = summarizeDroneActivity(d, canonicalMessageAtByChatId);
    const hubPhase = typeof d?.hub?.phase === 'string' ? String(d.hub.phase) : null;
    const hubMessage = typeof d?.hub?.message === 'string' ? String(d.hub.message) : null;
    const repoPath = String(d?.repoPath ?? '').trim();
    const repoBranch = String(d?.repo?.branch ?? '').trim() || null;
    const repoAttached =
      Boolean(repoPath) ||
      Boolean(String(d?.repo?.dest ?? '').trim()) ||
      Boolean(String(d?.repo?.seededAt ?? '').trim());
    const droneId = normalizeDroneIdentity(d?.id);
    const { chats, workflowChats } = partitionWorkflowChatEntries(d.chats);
    const chatCloneSources = resolveChatCloneSources(d.chats);
    const sideChatEntries = Object.entries(d.chats ?? {}).filter(
      ([, entry]: [string, any]) => entry?.visibility === 'side-chat',
    );
    const sideChatNames = sideChatEntries.map(([name]) => name);
    const workflowChatSet = new Set([...workflowChats, ...sideChatNames]);
    const allBusyChats = droneId ? busyChatNamesForDrone(d, droneId) : [];
    // A side chat's work is its own: it does not make the drone busy, but its card shows it.
    const pendingBusyChats = allBusyChats.filter((chatName: string) => !workflowChatSet.has(chatName));
    const isNativeChat = (chatEntry: any, droneEntry: any) =>
      inferChatAgent(chatEntry, droneEntry).kind === 'native';
    const isThreadBusy = async (threadId: string) =>
      assistantPromptDrains.has(threadId) ||
      blipAssistantHost.isThreadRunning(threadId) ||
      (await assistantService.nativeThreadHasActiveRun(threadId));
    const [busyChats, busySideChats] = await Promise.all([
      mergeNativeBusyChatNames({
        busyChatNames: pendingBusyChats,
        chatNames: chats,
        droneEntry: d,
        isNativeChat,
        isThreadBusy,
      }),
      mergeNativeBusyChatNames({
        busyChatNames: allBusyChats.filter((chatName: string) => sideChatNames.includes(chatName)),
        chatNames: sideChatNames,
        droneEntry: d,
        isNativeChat,
        isThreadBusy,
      }),
    ]);
    const chatRequiresApproval = (chatName: string): boolean => {
      const chatEntry = d.chats?.[chatName];
      const agent = inferChatAgent(chatEntry, d);
      if (agent.kind === 'native') {
        const threadId = String(chatEntry?.id ?? '').trim();
        return Boolean(threadId && assistantService.threadRequiresApproval(threadId));
      }
      return (
        agent.kind === 'builtin' &&
        agent.id === 'codex' &&
        chatRequiresCodexApprovalForSummary({
          droneId,
          chatName,
          entry: chatEntry,
          preferEntry: true,
        })
      );
    };
    const sideChats = sideChatEntries.map(([name, entry]: [string, any]) => ({
      name,
      ...entry.sideChatOrigin,
      ...(chatCloneSources[name] ? { sourceChatName: chatCloneSources[name] } : {}),
      ...(entry?.createdAt ? { createdAt: String(entry.createdAt) } : {}),
      agent: inferChatAgent(entry, d),
      busy: busySideChats.includes(name),
      // Its own unread and approval state: a side chat does not mark the drone in the sidebar.
      unread: storedReadStates[name]?.unread === true,
      approval: chatRequiresApproval(name),
    }));
    const approvalChats = chats.filter(chatRequiresApproval);
    // Side chats have read states of their own (opening one marks it read) but
    // stay out of `unreadChats`, which describes the drone.
    const chatReadStates = Object.fromEntries(
      [...chats, ...sideChatNames].map((chatName) => {
        const state = storedReadStates[chatName];
        return [
          chatName,
          {
            unread: state?.unread === true,
            latestAgentTurnId: state?.latestAgentTurnId ?? null,
            latestAgentRevision: state?.latestAgentRevision ?? 0,
          },
        ];
      }),
    );
    const unreadChats = chats.filter((chatName) => chatReadStates[chatName]?.unread === true);
    const draftChats = Object.fromEntries(
      chats
        .filter((chatName) => isDraftChatEntry((d.chats ?? {})[chatName]))
        .map((chatName) => [chatName, true]),
    );
    const { hostPort, statusOk, status, statusError, statusChecking } =
      cachedDroneStatusSummaryForEntry(d);
    const workflowChild = workflowChildDroneMetadata(d);
    const changeRequestAgents = changeRequestAgentDroneMetadata(d);

    return {
      id: normalizeDroneIdentity(d?.id) || null,
      name: d.name,
      group: d.group ?? null,
      groupId: typeof d?.groupId === 'string' && d.groupId.trim() ? d.groupId.trim() : null,
      createdAt: d.createdAt,
      lastActivityAt: activity.lastActivityAt,
      lastMessageAt: activity.lastMessageAt,
      lastActivityChat: activity.lastActivityChat,
      fleetParentId: resolveStableDroneOrPendingIdFromRef(regAny, fleetActorConfig(d).createdBy),
      fleetAssignedIds: normalizeFleetAssignedRefsForSummary(
        regAny,
        d?.id,
        fleetActorConfig(d).assigned,
      ),
      ...(workflowChild ? { workflowChild } : {}),
      ...(changeRequestAgents ? { changeRequestAgents } : {}),
      runtime,
      repoAttached,
      repoPath: repoAttached ? repoPath : '',
      repoBranch,
      cwd: normalizeDroneCwdForRuntime(d, null),
      ...(runtime === 'container' ? { persistVolume: d?.persistVolume !== false } : {}),
      containerPort: d.containerPort,
      hostPort: hostPort ?? null,
      statusOk,
      status,
      statusError,
      statusChecking: Boolean(statusChecking),
      chats,
      workflowChats,
      sideChats,
      chatCloneSources,
      chatCreators: resolveChatCreators(d.chats, droneId),
      chatCreatedAt: resolveChatCreatedAt(d.chats),
      chatIds: resolveChatIds(d.chats),
      chatWorktrees: resolveChatWorktrees(d.chats),
      unreadChats,
      chatReadStates,
      draftChats,
      busyChats,
      queuedChats: queuedChatNames(d.chats).filter((name) => !workflowChatSet.has(name)),
      approvalChats,
      approvalRequired: approvalChats.length > 0,
      hubPhase,
      hubMessage,
      busy: busyChats.length > 0,
    };
  }

  async function buildDroneRegistrySnapshot(
    source: string,
    timing?: { record: (name: string, durationMs: number) => void },
  ): Promise<DroneRegistrySnapshot> {
    const snapshotStartedAt = performance.now();
    const phases: Array<{ name: string; durationMs: number }> = [];
    const record = (name: string, startedAt: number) => {
      const durationMs = performance.now() - startedAt;
      phases.push({ name, durationMs });
      timing?.record(name, durationMs);
    };
    const measureSource = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      try {
        return await operation();
      } finally {
        record(name, startedAt);
      }
    };
    const eventLoopStartedAt = performance.now();
    await new Promise<void>((resolve) => setImmediate(resolve));
    record('snapshotEventLoopDelay', eventLoopStartedAt);
    const sourcesStartedAt = performance.now();
    const [regAny, canonicalGroups, preferences] = await Promise.all([
      measureSource(
        'snapshotRegistry',
        async () => await loadPreparedDroneRegistryForSummary(source, timing),
      ),
      measureSource('snapshotGroups', async () => await listCanonicalGroups()),
      measureSource(
        'snapshotPreferences',
        async () => await hubApplication.settings.uiPreferences.read(),
      ),
    ]);
    record('snapshotSources', sourcesStartedAt);
    const groupIdByScopeAndName = new Map(
      canonicalGroups.map((group) => [`${group.repoPath}\0${group.name}`, group.id]),
    );
    const groupById = new Map(canonicalGroups.map((group) => [group.id, group]));
    const pendingSummaries = Object.values(regAny?.pending ?? {}).map((p) =>
      buildPendingDroneSummary(regAny, p),
    );
    const realDrones = Object.values(regAny.drones ?? {});
    const nativeChatIds = realDrones.flatMap((drone: any) =>
      Object.values(drone?.chats ?? {}).flatMap((chatEntry: any) => {
        if (inferChatAgent(chatEntry, drone).kind !== 'native') return [];
        const chatId = String(chatEntry?.id ?? '').trim();
        return chatId ? [chatId] : [];
      }),
    );
    const nativeActivityStartedAt = performance.now();
    const canonicalMessageAtByChatId =
      await blipAssistantHost.latestMessageTimestamps(nativeChatIds);
    record('nativeActivity', nativeActivityStartedAt);
    const readStatesStartedAt = performance.now();
    const readStatesByDroneId = listChatReadStatesForDronesFromStore({
      droneIds: realDrones.map((drone: any) => normalizeDroneIdentity(drone?.id)).filter(Boolean),
    });
    record('readStates', readStatesStartedAt);
    const summariesStartedAt = performance.now();
    const realSummaries = await mapDroneRegistrySummaryConcurrent(
      realDrones,
      DRONE_STATUS_SUMMARY_CONCURRENCY,
      async (d) => {
        const droneId = normalizeDroneIdentity((d as any)?.id);
        return buildRealDroneSummary(
          regAny,
          d,
          readStatesByDroneId.get(droneId) ?? {},
          canonicalMessageAtByChatId,
        );
      },
    );
    record('summaries', summariesStartedAt);

    const formattingStartedAt = performance.now();
    const byId = new Map<string, any>();
    for (const p of pendingSummaries) {
      const id = String(p?.id ?? '').trim();
      if (id) byId.set(id, p);
    }
    for (const d of realSummaries) {
      const id = String(d?.id ?? '').trim();
      if (id) byId.set(id, d);
    }
    const drones = Array.from(byId.values())
      .filter((x) => x?.id && x?.name)
      .map((drone) => {
        const group = String(drone?.group ?? '').trim();
        const repoPath = String(drone?.repoPath ?? '').trim();
        const existingGroupId = String(drone?.groupId ?? '').trim();
        const existingGroup = groupById.get(existingGroupId);
        return group
          ? {
              ...drone,
              groupId:
                existingGroup?.repoPath === repoPath
                  ? existingGroupId
                  : groupIdByScopeAndName.get(`${repoPath}\0${group}`) || null,
            }
          : drone;
      });
    const snapshot: DroneRegistrySnapshot = {
      ok: true,
      drones,
      groups: canonicalGroups,
      uiPreferences: preferences.uiPreferences,
      preferenceUpdatedAt: preferences.updatedAt,
      preferenceVersion: preferences.version,
    };
    record('snapshotFormat', formattingStartedAt);
    const totalMs = performance.now() - snapshotStartedAt;
    timing?.record('snapshotTotal', totalMs);
    if (totalMs >= 250 || hubPerformanceDebugEnabled()) {
      hubLog(totalMs >= 250 ? 'warn' : 'info', 'drone registry snapshot timing', {
        source,
        count: drones.length,
        durationMs: Math.round(totalMs * 10) / 10,
        phases: phases.map((phase) => ({
          name: phase.name,
          durationMs: Math.round(phase.durationMs * 10) / 10,
        })),
      });
    }
    return snapshot;
  }

  const droneChatBroadcaster = new DroneChatBroadcaster({
    // Stream fingerprints only need chat membership, pending state, and the
    // latest turn. Loading every historical turn made the initial global chat
    // stream scan the entire fleet before an interactive chat request could run.
    loadModel: loadCanonicalSummaryModel,
    normalizeDroneId: normalizeDroneIdentity,
    normalizeChatName,
    nowIso,
    writeSseEvent: writeHubSseEvent,
  });
  const droneRegistryBroadcaster = new DroneRegistryBroadcaster({
    buildSnapshot: async () => await buildDroneRegistrySnapshot('api:drones-events'),
    onTiming: (timing) => {
      const synchronousMs = timing.phases
        .filter((phase) => phase.name !== 'buildSnapshot')
        .reduce((total, phase) => total + phase.durationMs, 0);
      logSynchronousHubWork('drone registry broadcaster formatting', synchronousMs, {
        event: timing.event,
        droneCount: timing.droneCount,
        phases: timing.phases,
      });
      if (timing.totalMs < 250 && !hubPerformanceDebugEnabled()) return;
      hubLog(timing.totalMs >= 250 ? 'warn' : 'info', 'drone registry broadcaster timing', {
        ...timing,
        totalMs: Math.round(timing.totalMs * 10) / 10,
        phases: timing.phases.map((phase) => ({
          ...phase,
          durationMs: Math.round(phase.durationMs * 10) / 10,
        })),
      });
    },
    writeSseEvent: writeHubSseEvent,
  });
  registerBackgroundResource('drone projection broadcasters', async () => {
    droneChatBroadcaster.stop();
    droneRegistryBroadcaster.stop();
  });
  const droneChatSseClients = droneChatBroadcaster.clients;
  const droneChatSseLastByKey = droneChatBroadcaster.lastByKey;
  const droneRegistrySseClients = droneRegistryBroadcaster.clients;
  const refreshDroneChatEventSnapshot = (opts?: { broadcastSnapshot?: boolean }) =>
    droneChatBroadcaster.refresh(opts);
  const refreshDroneRegistryBroadcasterSnapshot = (opts?: { broadcastSnapshot?: boolean }) =>
    droneRegistryBroadcaster.refresh(opts);
  const scheduleDroneChatEventRefresh = (
    delayMs = 100,
    change?: { droneId: string; chatName: string },
  ) => droneChatBroadcaster.schedule(delayMs, change);
  const scheduleDroneRegistryBroadcasterRefresh = (delayMs = 150, restart = false) =>
    droneRegistryBroadcaster.schedule(delayMs, restart);
  const startDroneChatBroadcaster = () => droneChatBroadcaster.start();
  const startDroneRegistryBroadcaster = () => droneRegistryBroadcaster.start();
  const stopDroneChatBroadcasterIfIdle = () => droneChatBroadcaster.stopIfIdle();
  const stopDroneRegistryBroadcasterIfIdle = () => droneRegistryBroadcaster.stopIfIdle();

  const notifyCanonicalDroneRegistryWrite = () => {
    canonicalModelCache.invalidate();
    invalidateDroneSummaryRegistryCache();
    scheduleDroneSummaryMaintenance('registry-write', 0);
    scheduleDroneStatusRefresh('registry-write', 0);
    scheduleDroneRegistryBroadcasterRefresh();
    scheduleDroneChatEventRefresh();
    void deviceMesh.broadcastDroneListChange({ reason: 'registry_write', at: nowIso() });
    void deviceMesh.broadcastDroneChatChange({ reason: 'registry_write', at: nowIso() });
  };
  const unsubscribeRegistryWrites = hubChangeEvents.onRegistryWrite(
    notifyCanonicalDroneRegistryWrite,
  );
  const notifyCanonicalDroneSummaryChange = () => {
    canonicalModelCache.invalidate();
    invalidateDroneSummaryRegistryCache();
    scheduleDroneRegistryBroadcasterRefresh();
  };
  const unsubscribeSummaryChanges = hubChangeEvents.onSummaryChange(
    notifyCanonicalDroneSummaryChange,
  );
  const notifyHubApplicationEvent = (event: HubApplicationEvent) => {
    if (event.type !== 'ui-preferences.changed') return;
    const at = nowIso();
    if (event.notificationMode === 'sidebar-snapshot') {
      scheduleDroneRegistryBroadcasterRefresh(150, true);
    } else {
      assistantService.emitExternalUiAction({ type: 'reload_ui_preferences', at });
    }
    void deviceMesh.broadcastDroneListChange({ reason: 'ui_preferences_write', at });
  };
  handleHubApplicationEvent = notifyHubApplicationEvent;
  for (const event of pendingHubApplicationEvents.splice(0)) notifyHubApplicationEvent(event);
  const notifyCanonicalPromptQueueChatWrite = (droneId: string, chatName: string) => {
    // Prompt delivery state is canonical SQLite state and does not rewrite the
    // registry. Invalidate the projection and wake chat and sidebar SSE clients
    // explicitly so live state and native-message timestamps are not delayed
    // until the fallback poll.
    notifyCanonicalDroneSummaryChange();
    scheduleDroneChatEventRefresh(100, { droneId, chatName });
    void deviceMesh.broadcastDroneChatChange({
      reason: 'chat_write',
      droneId,
      chatName,
      at: nowIso(),
    });
  };
  const unsubscribeChatWrites = hubChangeEvents.onChatWrite(({ droneId, chatName }) =>
    notifyCanonicalPromptQueueChatWrite(droneId, chatName),
  );
  registerBackgroundResource('Hub change subscriptions', async () => {
    unsubscribeChatWrites();
    unsubscribeRegistryWrites();
    unsubscribeSummaryChanges();
  });
  const initialSpeechSettings = await resolveEffectiveSpeechSettings();
  assistantService.setSpeechToolEnabled(initialSpeechSettings.enabled);
  const mcpHttpTransport = new DroneHubMcpHttpTransport({
    signingSecret: mcpToken,
    log: hubLog,
    speechEnabled: initialSpeechSettings.enabled,
    hubServices: hubApplication,
  });
  registerBackgroundResource('MCP HTTP transport', async () => {
    await mcpHttpTransport.close();
  });
  const handleDroneHubMcpRequest = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: string,
  ) => mcpHttpTransport.handle(req, res, method);

  const upsertDroneHubMcpServerPreset = async () => {
    if (!mcpToken) throw new Error('MCP endpoint is not enabled');
    const hostToken = await ensureHostMcpAccessToken({
      name: 'Drone Hub host token',
      signingSecret: mcpToken,
    });
    const payload = {
      name: 'drone-hub',
      description: 'Drone Hub MCP over HTTP for Hub agents.',
      enabled: true,
      transport: 'http',
      url: `http://127.0.0.1:${actualPort}/mcp`,
      headers: { Authorization: `Bearer ${hostToken.tokenValue}` },
      agents: ['codex', 'cursor', 'claude', 'opencode'],
    };
    const existing = (await listMcpServers()).find((server) => server.name === payload.name);
    return existing
      ? await updateMcpServerRecord(existing.id, payload)
      : await createMcpServer(payload);
  };

  const readIdleStatus = async (target: { droneId: string; chatName: string }) => {
    const registry = readCanonicalChatActivityModel(target.droneId, target.chatName) ??
      await loadCanonicalActiveModel();
    const status = await readChatIdleStatus(registry, target, nativeChatIsBusy);
    const pendingQuestions = getChatQuestionRequestService()
      .listPending(target.droneId, target.chatName)
      .map((request) => ({
        requestId: request.id,
        createdAt: request.createdAt,
        questions: request.questions.map(({ id, question }) => ({ id, question })),
      }));
    return pendingQuestions.length > 0 ? { ...status, pendingQuestions } : status;
  };
  const resourceSubscriptionDatabase = getHubDatabase();
  const resourceSubscriptionRepository = resourceSubscriptionDatabase
    ? new ResourceSubscriptionRepository(resourceSubscriptionDatabase)
    : null;
  // Channels share the Hub database with subscriptions: a message and its events commit together.
  const channelRepository =
    resourceSubscriptionDatabase && resourceSubscriptionRepository
      ? new ChannelRepository(resourceSubscriptionDatabase)
      : null;
  const userWorkspaceFiles = new UserWorkspaceFiles(assistantService, deviceMesh);
  const agentChatWorkspaces = new AgentChatWorkspaces(assistantService, deviceMesh, {
    read: async (chat) => readChatMetadataFromStore(chat).chat?.workspaceAccess,
    write: async (chat, access) => {
      await updateChatInStore({ ...chat, update: (current: any) => ({ ...current, workspaceAccess: access }) });
      await projectCanonicalChatToRegistry(chat.droneId, chat.chatName);
    },
    id: async (chat) => {
      const id = readChatMetadataFromStore(chat).chat?.id;
      return typeof id === 'string' && id.trim() ? id.trim() : undefined;
    },
    native: async (chat) => (readChatMetadataFromStore(chat).chat?.agent as { kind?: unknown } | undefined)?.kind === 'native',
  });
  /** A workspace an agent chat may read, as file subscriptions watch it: a folder here, or one in a container. */
  const resolveSubscriptionWorkspace = async (
    subscriber: { droneId: string; chatName: string },
    ref: string,
  ): Promise<WorkspaceSubscriptionLocation> => {
    const chat = { droneId: subscriber.droneId, chatName: subscriber.chatName };
    // Its workspaces are its assistant thread's; reading the catalog here would also make it a home it cannot use.
    if (await agentChatWorkspaces.isNative(chat)) throw new Error("DroneHub's own agent cannot watch workspace files yet.");
    return locateSubscriptionWorkspace(await agentChatWorkspaces.catalog(chat), ref, 'This chat');
  };
  /** A workspace Companion may read, as its file subscriptions watch it: its home, or one the user granted it. */
  const resolveCompanionSubscriptionWorkspace = async (ref: string): Promise<WorkspaceSubscriptionLocation> => {
    const named = parseWorkspaceLink(ref)?.workspace ?? ref;
    const home = { id: COMPANION_HOME_TARGET_ID, name: 'Companion home' };
    if (resolveWorkspaceRef(named, [home])) return { ...home, runtime: 'host', root: await ensureCompanionHome() };
    return locateSubscriptionWorkspace(await companionWorkspaces.catalog(), ref, 'Companion');
  };
  /** Where a workspace in a reader's catalog is watched from: a folder here, or one in a container. */
  const locateSubscriptionWorkspace = async (
    catalog: Pick<ChatWorkspaceCatalog, 'access' | 'workspaces'>,
    ref: string,
    reader: string,
  ): Promise<WorkspaceSubscriptionLocation> => {
    const named = parseWorkspaceLink(ref)?.workspace ?? ref;
    const target = resolveWorkspaceRef(named, catalog.access.targets);
    if (!target?.read) throw new Error(`${reader} cannot read a workspace "${ref}". See list_workspaces.`);
    const option = catalog.workspaces.find((item) => item.id === target.id);
    if (target.kind === 'remote' || !option) {
      throw new Error(`Workspace ${target.name} is not on this device; only workspaces here can be watched.`);
    }
    if (option.kind === 'drone' && option.runtime !== 'host') {
      const resolved = option.droneId ? await resolveCanonicalDroneOrPendingForReadRef(option.droneId) : null;
      if (!resolved || resolved.kind === 'pending') throw new Error(`Drone ${target.name} is not running yet.`);
      const root = isRepoAttachedDrone(resolved.drone)
        ? droneRepoPathInContainer(resolved.drone)
        : String(resolved.drone?.cwd ?? '').trim();
      if (!root) throw new Error(`Drone ${target.name} has no folder to watch.`);
      return { id: target.id, name: option.name, runtime: 'container', root, droneId: resolved.id };
    }
    if (!option.path) throw new Error(`Workspace ${target.name} has no folder to watch.`);
    return { id: target.id, name: option.name, runtime: 'host', root: option.path };
  };
  // Set once issues are up (further down); subscriptions read issue titles and scope names through it.
  let issueServiceForSubscriptions: IssueService | null = null;
  const resourceSubscriptionService = resourceSubscriptionRepository
    ? new ResourceSubscriptionService({
        repository: resourceSubscriptionRepository,
        readChatStatus: readIdleStatus,
        wakePromptQueue: (droneId, chatName) => {
          enqueuePendingPromptPump(droneId, chatName);
          notifyCanonicalPromptQueueChatWrite(droneId, chatName);
        },
        resolveChangeRequest: (requestNumber) =>
          getChangeRequestRepository().getByNumber(requestNumber),
        resolveChangeRequests: (requestNumbers) =>
          getChangeRequestRepository().getByNumbers(requestNumbers),
        readCustomEventHistorySourceIds:
          createCustomEventHistorySourceReader(loadCanonicalActiveModel),
        resolveChannelName: (channelId) => channelRepository?.getChannel(channelId)?.name ?? null,
        resolveIssue: (issueNumber) => {
          const issue = issueServiceForSubscriptions?.find(issueNumber);
          return issue ? { number: issue.number, title: issue.title } : null;
        },
        issueScopeLabel: (scopeKey) => {
          const scope = issueScopeFromKey(scopeKey);
          return scope && issueServiceForSubscriptions ? issueServiceForSubscriptions.scopeLabel(scope) : null;
        },
        authorizeDelivery: createResourceSubscriptionDeliveryAuthorizer({
          resolveChatResource: (resourceId) =>
            resourceSubscriptionRepository.resolveChatResource(resourceId),
          resolveChangeRequest: (requestNumber) =>
            getChangeRequestRepository().getByNumber(requestNumber),
          canReadChannel: (channelId, chatId) =>
            Boolean(channelRepository?.getMember(channelId, chatId)?.canRead),
          // The chat still has the workspace, readable, at the place it was watched from.
          canReadWorkspace: async (subscription, subscriber) => {
            const config = parseWorkspaceSubscriptionConfig(subscription.resourceConfig);
            if (!config) return false;
            try {
              const current = await resolveSubscriptionWorkspace(subscriber, subscription.resourceId);
              return current.root === config.workspace.root && current.runtime === config.workspace.runtime;
            } catch {
              return false;
            }
          },
          loadRegistry: loadCanonicalActiveModel,
        }),
        resolveWorkspace: resolveSubscriptionWorkspace,
        watchWorkspace: (location, listener) => {
          if (location.runtime === 'host') return watchWorkspaceFiles(location.root, listener);
          return subscribeDaemonTreeEvents(
            {
              resolveClient: async () => {
                const resolved = location.droneId
                  ? await resolveCanonicalDroneOrPendingForReadRef(location.droneId)
                  : null;
                if (!resolved || resolved.kind === 'pending') return null;
                return (await resolveDroneDaemonClientForEntry(resolved.drone))?.client ?? null;
              },
            },
            location.root,
            listener,
          );
        },
        log: hubLog,
      })
    : null;
  if (resourceSubscriptionService) {
    releaseResourceSubscriptionRuntimePort = resourceSubscriptionRuntimePort.bind({
      pauseForDrone: async (droneId, chatIds) => {
        await resourceSubscriptionService.pauseForDrone(droneId, chatIds);
      },
      resumeForChat: async (chatId) => {
        await resourceSubscriptionService.resumeForChat(chatId);
      },
      resumeForDrone: async (droneId, chatIds) => {
        await resourceSubscriptionService.resumeForDrone(droneId, chatIds);
      },
    });
  }

  const apiRouter = new HubRouter(json, readJsonBody);
  registerRecordingRoutes(apiRouter);
  registerSpeechClipRoutes(apiRouter, speechClips);
  apiRouter.post('/api/companion/notes', async ({ readJson, json, fail }) => {
    try { json(200, { ok: true, ...await createDictatedCompanionNote((await readJson<any>())?.text) }); }
    catch (error: any) { fail(error?.code === 'INVALID_REQUEST' ? 400 : 500, error instanceof Error ? error.message : String(error)); }
  });
  registerCompanionRoutes(apiRouter, companionTelemetry, companionWorkspaces, { services: hubApplication, sidebar: sidebarCommands }, companionRuntime, companionMirrors);
  registerReflexRoutes(apiRouter);
  // Before Companion home is offered anywhere: on first start it moves into the workspaces directory.
  await userWorkspaces().prepare(hubLog).catch((error) =>
    hubLog('warn', 'workspaces were not prepared', { error: error instanceof Error ? error.message : String(error) }),
  );
  registerFolderWorkspace({ id: COMPANION_HOME_TARGET_ID, name: 'Companion home', root: ensureCompanionHome, listed: true });
  // The entity's sessions use the Companion's workspace service, each with its own selection.
  registerEntityRoutes(apiRouter, { createWorkspaceService: store => new CompanionWorkspaceService(assistantService, deviceMesh, store) });
  // Workspaces the user adds (Settings → Workspaces), and every local workspace the explorer can switch to.
  registerUserWorkspaceRoutes(apiRouter, { workspaces: userWorkspaces(), inventory: () => assistantService.workspaceInventory() });
  registerCanvasTopicRoutes(apiRouter, {
    topics: canvasTopics(),
    resolveChat: (chatId) => resourceSubscriptionRepository?.resolveChatResource(chatId) ?? null,
  });
  // Agent chats choose their workspaces with the same service; the selection lives on the chat entry.
  registerChatWorkspaceRoutes(apiRouter, agentChatWorkspaces);
  // A chat's home goes with the chat: swept after chats are removed, and every few minutes for removals made elsewhere.
  const stopChatHomeRemovals = subscribeChatRemovals(() => chatHomes().scheduleSweep());
  const stopChatHomeSweeps = chatHomes().startSweeping();
  registerBackgroundResource('chat home sweeps', async () => {
    stopChatHomeRemovals();
    stopChatHomeSweeps();
  });
  // Chats and drones deleted for good move into the archive; the first start also recovers older ones from backups.
  const stopArchiveRecorder = new ArchiveRecorder().start();
  const archiveBackfill = new ArchiveBackfill(getArchiveStore, { inWorker: true });
  registerArchiveRoutes(apiRouter, { archive: getArchiveStore, backfill: archiveBackfill });
  const firstBackfill = setTimeout(() => {
    try {
      if (archiveBackfill.status().state === 'idle') void archiveBackfill.start();
    } catch (error) {
      console.warn('[archive] could not start the backfill', error);
    }
  }, 60_000);
  firstBackfill.unref?.();
  registerBackgroundResource('archive', async () => {
    stopArchiveRecorder();
    clearTimeout(firstBackfill);
  });
  // Worktrees of a drone's repository: the Changes explorer can show one, and agent chats report the one they work in.
  registerRepoWorktreeRoutes(apiRouter, {
    worktrees: repoWorktrees,
    resolveRepoDrone: async (ref) => {
      const resolved = await resolveCanonicalDroneOrPendingForReadRef(ref);
      if (!resolved) throw Object.assign(new Error(`unknown drone: ${ref}`), { status: 404 });
      if (resolved.kind === 'pending') throw Object.assign(new Error(`drone "${ref}" is still starting`), { status: 409 });
      if (!isRepoAttachedDrone(resolved.drone)) throw Object.assign(new Error('drone has no repo attached'), { status: 400 });
      return { id: resolved.id, drone: resolved.drone, runtime: droneRuntime(resolved.drone) === 'host' ? 'host' : 'container' };
    },
    readChatWorktree: async (chat) => readChatMetadataFromStore(chat).chat?.currentWorktree,
    writeChatWorktree: async (chat, worktree) => {
      if (!readChatMetadataFromStore(chat).chat) throw Object.assign(new Error(`unknown chat: ${chat.chatName}`), { status: 404 });
      await updateChatInStore({
        ...chat,
        update: (current: any) => {
          const { currentWorktree: _previous, ...rest } = current ?? {};
          if (!worktree) return rest;
          // Branches a chat worked in stay on its Topics after it moves on (topics/topic-views.ts).
          return { ...rest, currentWorktree: worktree, branchHistory: appendBranchHistory(current?.branchHistory, worktree) };
        },
      });
      await projectCanonicalChatToRegistry(chat.droneId, chat.chatName);
    },
  });
  registerDesktopEventRoutes(apiRouter, {
    readNotificationStatus: async (target) => {
      const registry = readCanonicalChatActivityModel(target.droneId, target.chatName) ?? await loadCanonicalActiveModel();
      const status = await readChatIdleStatus(registry, target, nativeChatIsBusy);
      return { ...status, droneName: registry.drones[target.droneId]?.name || target.droneId };
    },
    assistantService,
    droneChatBroadcaster,
    droneRegistryBroadcaster,
    nowIso,
    writeSseEvent: writeHubSseEvent,
  });

  registerSystemRoutes(apiRouter, {
    buildId: HUB_API_BUILD_ID,
    loadedAt: HUB_API_LOADED_AT,
    serverFilename: __filename,
    resolveSetupStatusResponse,
    readActiveProfileName,
    resolveHubSetupScopeKey,
    dismissWelcomeForScope,
  });

  registerWindowLayoutPresetRoutes(apiRouter);
  registerSettingsRoutes(apiRouter, {
    resolveGroqApiKeySettings,
    resolveExaApiKeySettings,
    resolveEffectiveProviderApiKeySettings,
    logProviderApiKeyResolution,
    providerKeySettingsResponse,
    normalizeApiKey,
    upsertStoredProviderApiKey,
    clearStoredProviderApiKey,
    startCodexLogin,
    codexLoginStatus,
    cancelCodexLogin,
    resolveLlmSettingsResponse,
    parseLlmProvider,
    upsertStoredLlmProvider,
    resolveGithubSettingsResponse,
    hubSettings: hubApplication.settings,
    readManagedHubStateAtRootOrFallback,
    parseDroneDeleteMode,
    parseTrashRetentionId,
    parseTrashRuntimePolicy,
    upsertStoredDeleteActionSettings,
    resolveFilesystemSettingsResponse,
    parseFilesystemUploadMaxBytes,
    upsertStoredFilesystemSettings,
    resolveSpeechSettingsResponse,
    upsertStoredSpeechSettings,
    notifySpeechSettingsChanged: (speechSettings) => {
      assistantService.setSpeechToolEnabled(speechSettings.enabled);
      mcpHttpTransport.setSpeechEnabled(speechSettings.enabled);
      assistantService.emitExternalUiAction({
        type: 'speech_settings_changed',
        enabled: speechSettings.enabled,
        muted: speechSettings.muted,
        volume: speechSettings.volume,
        at: nowIso(),
      });
    },
    resolveVoiceInputSettingsResponse,
    upsertStoredVoiceInputSettings,
    FILESYSTEM_UPLOAD_MAX_BYTES_MIN,
    FILESYSTEM_UPLOAD_MAX_BYTES_MAX,
    resolveRegistryBackupStatusResponse,
    upsertStoredRegistryBackupSettings,
    createRegistryBackup,
    defaultAgentsPayload,
    normalizeAgentsMarkdown,
    upsertCanonicalDefaultAgentsConfig,
    resolveCanonicalAgentsLibraryFile,
    createCanonicalAgentsLibraryFile,
    updateCanonicalAgentsLibraryFile,
    deleteCanonicalAgentsLibraryFile,
    loadRegistry,
    syncSetService,
    parseSyncSetMutationInput,
    buildStoredSyncSet,
    ensureSyncSetSourceIsReadable,
    ensureHubManagedSyncSetSourceDir,
    removeHubManagedSyncSetSourceDir,
    nowIso,
    listProfilesState,
    createManagedProfile,
    useManagedProfile,
    renameManagedProfile,
    deleteManagedProfile,
    profileSettingsErrorStatus,
    apiToken,
    droneRootPath,
    resolveUserContextSettingsResponse,
    clampIntParam,
    readHubLogTail,
    HUB_SETTINGS_LOG_DEFAULT_MAX_BYTES,
    HUB_SETTINGS_LOG_MAX_BYTES,
    HUB_SETTINGS_LOG_DEFAULT_TAIL_LINES,
    HUB_SETTINGS_LOG_MAX_TAIL_LINES,
  });

  registerGlobalShortcutRoutes(apiRouter, globalShortcutService);

  registerSidebarRoutes(apiRouter, sidebarCommands);

  registerUsageRoutes(apiRouter);
  registerChatStepsRoutes(apiRouter);
  // Summarizes running agent chats into steps while step tracking is on; a new summary refreshes that chat's views.
  startChatStepService({
    onChange: (steps) => scheduleDroneChatEventRefresh(0, { droneId: steps.droneId, chatName: steps.chatName }),
    log: (message) => hubLog('warn', 'chat steps', { message }),
  });
  startChatAskService({ log: (message) => hubLog('warn', 'chat asks', { message }) });
  registerChatAsksRoutes(apiRouter);
  registerCatalogRoutes(apiRouter, {
    mcpToken,
    upsertDroneHubMcpServerPreset,
  });

  registerMessageRoutes(apiRouter, {
    resolveNameSuggestionLlmSettings,
    logProviderApiKeyResolution,
    llmProviderEnvLogMeta,
    normalizeDroneIdentity,
    hubLog,
  });
  registerNextActionsRoutes(apiRouter, { hubLog });

  registerAssistantRoutes(apiRouter, {
    assistantService,
    deviceMesh,
    blipAssistantHost,
    nowIso,
    writeAssistantSseEvent,
    resolveDroneOrPendingForReadRef,
    requireWhiteboardStore,
    submitAssistantPrompt,
    validateAssistantPromptImages,
    saveAssistantArtifactUploads,
    updateStoredUserTimeZone,
  });
  registerChatQuestionRoutes(apiRouter, hubApplication.questions);
  registerClaudeBackgroundTaskRoutes(apiRouter, claudeBackgroundTasksForChat);
  registerAgentRunDiffRoutes(apiRouter);
  const changeRequestHomeKeeper = createChangeRequestHomeKeeper({
    homes: changeRequestHomes(),
    workspaces: agentChatWorkspaces,
    log: hubLog,
  });
  const changeRequestFeature = registerChangeRequestFeature(apiRouter, {
    writeSseEvent: writeHubSseEvent,
    nowIso,
    subscribeAuthorChat: async (request) => {
      if (!resourceSubscriptionService) throw new Error('resource subscriptions are unavailable');
      // Requests made outside a chat (no chat id) have no chat to tell.
      if (!request.chatId || !request.droneId) return;
      await resourceSubscriptionService.subscribe({
        subscriber: { chatId: request.chatId, droneId: request.droneId, chatName: request.chatName },
        provider: 'drone-hub',
        resourceType: 'change_request',
        resourceId: String(request.number),
        events: [...CHANGE_REQUEST_AUTHOR_EVENTS],
        intent: CHANGE_REQUEST_AUTHOR_SUBSCRIPTION_INTENT,
      });
    },
    // Change request pages poll per drone; the compatibility resolver rebuilt the whole registry each time (~6 s).
    resolveDrone: resolveCanonicalDroneOrPendingForReadRef,
    resolveDroneWithChats: resolveDroneOrPendingForReadRef,
    listDrones: async () => {
      // Checkouts need each drone's runtime, paths and container, not its chats: the full registry took seconds.
      const registry: any = readCanonicalDroneLifecycleModel() ?? await loadRegistry();
      return Object.entries(registry?.drones ?? {}).map(([id, drone]) => ({ id, drone }));
    },
    copyToContainer: (containerName, sourcePath, destinationPath, options) =>
      dvmCopyToContainer(containerName, sourcePath, destinationPath, options),
    copyFromContainer: (containerName, sourcePath, destinationPath, options) =>
      dvmCopyFromContainer(containerName, sourcePath, destinationPath, options),
    runCommandInDrone: ({ containerName, command, args, timeoutMs }) =>
      dvmExec(containerName, command, args, {
        timeoutMs,
        containerAlreadyReady: true,
      }),
    runHostCommand,
    storagePath: droneRootPath,
    githubApi: async (apiPath) =>
      await githubApiRequest({ path: apiPath, token: await resolveGithubToken() }),
    canChatAccessCheckout: async (chat, checkout, access) => {
      const catalog = await agentChatWorkspaces.catalog(chat).catch(() => null);
      if (!catalog) return false;
      return catalog.access.targets.some((target) => {
        if (!(access === 'write' ? target.write : target.read)) return false;
        const option = catalog.workspaces.find((item) => item.id === target.id);
        if (!option) return false;
        if (checkout.runtime === 'container') {
          return option.kind === 'drone' && option.runtime !== 'host' && option.droneId === checkout.droneId;
        }
        if (!option.path) return false;
        const relative = path.relative(path.resolve(option.path), path.resolve(checkout.path));
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
      });
    },
    startDrone: async (droneId) => {
      const resolved = await resolveDroneOrPendingForReadRef(droneId);
      if (resolved?.kind !== 'real') throw new Error(`unknown drone: ${droneId}`);
      await runDroneLifecycleAction({
        droneId: resolved.id,
        droneEntry: resolved.drone,
        action: 'start',
        source: { reason: 'change-request-landing' },
      });
    },
    now: nowIso,
    onGithubChanged: clearGithubPullRequestListCache,
    deliverEvent: async (event) => {
      hubChangeEvents.emitChangeRequestChange({
        requestNumber: event.requestNumber,
        repoRoot: event.request.repoRoot,
        droneId: event.request.droneId ?? null,
        status: event.request.status,
      });
      await resourceSubscriptionService?.publishChangeRequest(event);
      await changeRequestHomeKeeper.follow({ ...event.request, number: event.requestNumber });
    },
    grantAuthorHome: (request) => changeRequestHomeKeeper.follow(request),
    attachFiles: async (chatId, refs, root) => {
      const chat = resourceSubscriptionRepository?.resolveChatResource(chatId);
      if (!chat) throw new Error('That chat is in the trash or deleted.');
      const files = await readAgentAttachments(refs, (file, maxBytes) => agentChatWorkspaces.readFile(chat, file, maxBytes));
      return saveFilesIntoHome(root, files);
    },
    log: hubLog,
  });
  registerBackgroundResource('change request events', changeRequestFeature.stop);
  // Homes of requests that landed or closed a month ago go to the archive: soon after start, then every six hours.
  const sweepChangeRequestHomes = () => {
    void changeRequestHomeKeeper
      .sweep((requestNumber) => getChangeRequestRepository().getByNumber(requestNumber))
      .then((archived) => {
        if (archived.length) hubLog('info', 'archived change request homes', { requestNumbers: archived });
      })
      .catch((error: unknown) => hubLog('warn', 'change request home sweep failed', { error: error instanceof Error ? error.message : String(error) }));
  };
  const changeRequestHomeSweepStart = setTimeout(sweepChangeRequestHomes, 5 * 60_000);
  changeRequestHomeSweepStart.unref?.();
  const changeRequestHomeSweep = setInterval(sweepChangeRequestHomes, 6 * 60 * 60_000);
  changeRequestHomeSweep.unref?.();
  registerBackgroundResource('change request home sweep', async () => {
    clearTimeout(changeRequestHomeSweepStart);
    clearInterval(changeRequestHomeSweep);
  });
  const changeRequestService = changeRequestFeature.service;
  const changeRequestAgentFeature = registerChangeRequestAgentFeature(apiRouter, {
    changeRequests: changeRequestService
      ? {
          record: (requestNumber) => changeRequestService.record(requestNumber),
          prepareAgentCheckout: (input) => changeRequestService.prepareAgentCheckout(input),
          commentChatIds: (requestNumber) => changeRequestService.commentChatIds(requestNumber),
        }
      : null,
    subscribeToChanges: changeRequestFeature.subscribeToChanges,
    listDrones: async () => {
      const registry: any = readCanonicalDroneLifecycleModel() ?? await loadRegistry();
      return [
        ...Object.entries(registry?.drones ?? {}).map(([id, drone]) => ({ id, drone, state: 'real' as const })),
        ...Object.entries(registry?.pending ?? {}).map(([id, drone]) => ({ id, drone, state: 'pending' as const })),
      ];
    },
    resolveDrone: resolveDroneOrPendingForReadRef,
    resolveDroneLifecycle: resolveCanonicalDroneOrPendingForReadRef,
    localApiRequest: callLocalHubApi,
    importDroneChats: importDroneChatsFromRegistry,
    listChats: listChatsFromStore,
    createChat: createChatInStore,
    buildChatEntry: buildNewChatEntry,
    projectChats: projectCanonicalChatsToRegistry,
    enqueuePrompt: createOrEnqueuePromptUnified,
    notifyChatWrite: notifyCanonicalPromptQueueChatWrite,
    notifyDroneWrite: notifyCanonicalDroneRegistryWrite,
    subscribeToReplies: async ({ chatId, droneId, chatName, requestNumber }) => {
      if (!resourceSubscriptionService) throw new Error('resource subscriptions are unavailable');
      await resourceSubscriptionService.subscribe({
        subscriber: { chatId, droneId, chatName },
        provider: 'drone-hub',
        resourceType: 'change_request',
        resourceId: String(requestNumber),
        events: [...CHANGE_REQUEST_AGENT_REPLY_EVENTS],
        intent: CHANGE_REQUEST_AGENT_REPLY_INTENT,
        changeRequestRepliesOnly: true,
      });
    },
    unsubscribeFromReplies: async ({ chatId, requestNumber }) => {
      if (!resourceSubscriptionService) return;
      const subscription = resourceSubscriptionService
        .list(chatId)
        .find(
          (item) =>
            item.provider === 'drone-hub' &&
            item.resourceType === 'change_request' &&
            item.resourceId === String(requestNumber),
        );
      if (subscription) await resourceSubscriptionService.cancel(subscription.id, chatId);
    },
    now: nowIso,
    log: hubLog,
  });
  registerBackgroundResource('change request agents', changeRequestAgentFeature.stop);
  // Containers made before Codex logins were copied without their refresh token still hold one.
  const codexAuthSweep = setTimeout(() => {
    void sweepCodexContainerAuth(dvmLsRunning).catch((error: unknown) => {
      hubLog('warn', 'codex container login sweep failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, CODEX_AUTH_SWEEP_DELAY_MS);
  codexAuthSweep.unref?.();
  registerChatReadRoutes(
    apiRouter,
    new ChatReadService(readChatSnapshot, (droneId, chatName) =>
      getChatQuestionRequestService().listPending(droneId, chatName),
    ),
  );
  registerNativeChatRoutes(apiRouter, {
    nativeChatLifecycle,
    nativeChatHistoryPage: (threadId, input) => blipAssistantHost.historyPage(threadId, input),
    getChatEntry,
    inferChatAgent,
    resolveDroneOrPendingForReadRef: resolveCanonicalDroneOrPendingForReadRef,
    createRequestTimer,
    logSlowHubRequest,
  });

  registerWhiteboardRoutes(apiRouter, {
    nowIso,
    writeHubSseEvent,
    subscribeWhiteboardChanges,
    emitWhiteboardChange,
  });
  const stopWorkflowFeature = await registerWorkflowFeature(apiRouter, {
    nowIso,
    resolveDrone: resolveDroneOrPendingForReadRef,
    resolveDroneLifecycle: resolveCanonicalDroneOrPendingForReadRef,
    importDroneChats: importDroneChatsFromRegistry,
    createChat: createChatInStore,
    updateChat: updateChatInStore,
    readChat: readChatFromStore,
    listChats: listChatsFromStore,
    deleteChat: deleteChatFromStore,
    listTrashedChats: listTrashedChatsFromStore,
    deleteTrashedChat: deleteTrashedChatFromStore,
    projectChats: projectCanonicalChatsToRegistry,
    buildChatEntry: buildNewChatEntry,
    enqueuePrompt: createOrEnqueuePromptUnified,
    stopChatActivity: stopSingleDroneChatActivity,
    localApiRequest: callLocalHubApi,
    notifyChatWrite: notifyCanonicalPromptQueueChatWrite,
    notifyDroneWrite: notifyCanonicalDroneRegistryWrite,
    droneExists: async (droneId) => {
      const resolved = await resolveDroneOrPendingForReadRef(droneId);
      return resolved?.kind === 'real';
    },
    writeSseEvent: writeHubSseEvent,
  });
  registerBackgroundResource('workflows', async () => await stopWorkflowFeature?.());

  registerAgentModelCatalogRoutes(apiRouter, {
    normalizeBuiltinAgentId,
    nativeModelCatalog: async (requestedProvider?: LlmProviderId | 'all') => {
      const [snapshot, effectiveProvider] = await Promise.all([
        assistantService.defaultSettings(),
        resolveEffectiveLlmProvider(),
      ]);
      if (requestedProvider === 'all') {
        // Every configured provider's models, each named `provider:model` so a picker's one string carries both.
        const defaultRef = nativeModelRef(snapshot.defaultModel.provider, snapshot.defaultModel.model);
        const models = buildNativeModelCatalog(snapshot.models, snapshot.defaultModel).map((model) => {
          const id = nativeModelRef(model.provider, model.id);
          return { ...model, id, isDefault: id === defaultRef };
        });
        const present = new Set(models.map((model) => model.provider));
        return {
          provider: snapshot.defaultModel.provider || effectiveProvider.provider,
          providers: NATIVE_AGENT_PROVIDERS.filter((provider) => present.has(provider.id)),
          defaultModel: { ...snapshot.defaultModel, model: defaultRef },
          models,
        };
      }
      const provider = requestedProvider ?? effectiveProvider.provider;
      const models = buildNativeModelCatalog(snapshot.models, snapshot.defaultModel, provider);
      const configuredDefault =
        snapshot.defaultModel.provider === provider
          ? snapshot.defaultModel
          : {
              provider,
              model: models[0]?.id ?? '',
              thinkingLevel: models[0]?.defaultReasoningLevel ?? '',
            };
      return {
        provider,
        defaultModel: configuredDefault,
        models,
      };
    },
    loadLifecycleRegistry: loadCanonicalLifecycleModel,
    droneRuntime,
    discoverModels: discoverAndRememberModelsForBuiltinAgent,
    hostAgentInstalled: isHostBuiltinAgentInstalled,
  });

  registerRepositoryRoutes(apiRouter, {
    loadRegistry,
    repositories: hubApplication.repositories,
    gitListRemoteBranches,
    removeCanonicalRepository,
    withCanonicalRepositories,
    repoEnvironmentPayload,
    normalizeEnvVarMap,
    nowIso,
    upsertCanonicalNonRepoEnvironmentConfig,
    updateCanonicalRepositoryEnvironment,
    repoAgentsPayload,
    normalizeRepoAgentsMode,
    normalizeAgentsMarkdown,
    updateCanonicalRepositoryAgents,
  });

  registerGroupRoutes(apiRouter, {
    groups: hubApplication.groups,
    nowIso,
  });

  registerOperationalRoutes(apiRouter, {
    resolveDroneOrPendingForReadRef,
    readChatIdleStatus: readIdleStatus,
    resolveGroqApiKeySettings,
    resolveOpenAiApiKeySettings: () => resolveEffectiveProviderApiKeySettings('openai'),
    resolveSpeechSettings: resolveEffectiveSpeechSettings,
    emitAssistantUiAction: (uiAction, threadId) =>
      assistantService.emitExternalUiAction(uiAction, threadId),
    hubLog,
    companionTelemetry,
    speechClips,
  });

  registerResourceSubscriptionRoutes(apiRouter, resourceSubscriptionService);
  const channelService =
    channelRepository && resourceSubscriptionRepository
      ? new ChannelService({
          repository: channelRepository,
          subscriptions: resourceSubscriptionService,
          // What an agent attaches comes from its own workspaces, read with its access as its file tools do.
          readChatFile: (chat, file, maxBytes) => agentChatWorkspaces.readFile(chat, file, maxBytes),
          // Links in messages: an agent's read with its access; the user's against every workspace on this device.
          readLinkedFile: (reader, link, maxBytes) =>
            reader.kind === 'chat'
              ? agentChatWorkspaces.readWorkspaceFile(reader, { path: link }, maxBytes)
              : userWorkspaceFiles.readLinked(link, maxBytes),
          readableWorkspaces: (chat) => agentChatWorkspaces.readableWorkspaces(chat),
          writeChatFile: (chat, file, bytes, overwrite) => agentChatWorkspaces.writeWorkspaceFile(chat, file, bytes, overwrite),
          // A deleted channel's messages and files go to the archive, as deleted chats do.
          archiveChannel: async (input, folder) => {
            await getArchiveStore().archiveChannel(input, folder);
          },
          grantWorkspaceRead: async (chat, workspaceId) => {
            await agentChatWorkspaces.reconcileAccess(chat, workspaceId, (current) => ({
              read: true,
              write: Boolean(current?.write),
              execute: Boolean(current?.execute),
            }), { kind: 'user', reason: 'a file linked in a message' });
          },
          appendEventInTransaction: (connection, event) =>
            resourceSubscriptionRepository.appendEventInTransaction(connection, event),
          withdrawMessageEventsInTransaction: (connection, messageId) => {
            resourceSubscriptionRepository.withdrawChannelMessageEventsInTransaction(connection, messageId);
          },
          resolveChats: (chatIds) => resourceSubscriptionRepository.resolveChatResources(chatIds),
          notifyUserMention: ({ channel, message, author }) =>
            hubChangeEvents.emitDesktopNotification({
              id: `channel:${message.id}`,
              kind: 'channel_mention',
              droneId: author.droneId,
              droneName: author.droneName || author.droneId,
              chatName: author.chatName,
              channelId: channel.id,
              channelName: channel.name,
              channelKind: channel.directWithUser ? 'user_direct' : channel.kind,
              body: channelMessagePreviewText(message).slice(0, 500),
            }),
          deliveryStates: (eventIds) => resourceSubscriptionRepository.eventDeliveryStates(eventIds),
          readChatStatus: (location) => readIdleStatus(location),
          promptsAfter: (location, sinceIso) =>
            resourceSubscriptionRepository.countPromptsAfter(location.droneId, location.chatName, sinceIso),
          log: hubLog,
        })
      : null;
  registerChannelRoutes(
    apiRouter,
    channelService,
    (chatId) => resourceSubscriptionRepository?.resolveChatResource(chatId) ?? null,
  );
  // Workspace files linked from issue and change request comments and descriptions: kept with a copy each.
  if (resourceSubscriptionDatabase) {
    const messageLinkStore = new MessageLinkStore(resourceSubscriptionDatabase);
    const messageLinks = new MessageLinkService({
      store: messageLinkStore,
      readLinkedFile: (reader, link, maxBytes) =>
        reader.kind === 'chat'
          ? agentChatWorkspaces.readWorkspaceFile(reader, { path: link }, maxBytes)
          : userWorkspaceFiles.readLinked(link, maxBytes),
      readableWorkspaces: (chat) => agentChatWorkspaces.readableWorkspaces(chat),
    });
    const chatById = (chatId: string) => resourceSubscriptionRepository?.resolveChatResource(chatId) ?? null;
    setMessageLinkRecorder(async (source, messageId, authorChatId, text) => {
      const chat = authorChatId ? chatById(authorChatId) : null;
      return messageLinks.record(source, messageId, chat ? { kind: 'chat', droneId: chat.droneId, chatName: chat.chatName } : { kind: 'user' }, text);
    });
    registerMessageLinkRoutes(apiRouter, { service: messageLinks, resolveChat: chatById });
    setMessageLinkForgetter((source) => messageLinkStore.forgetSource(source));
    // Copies no message keeps any more (deleted chats' and comments', edited away) and channel files no message keeps
    // (a message refused after its files were written) are removed: soon after start, then every six hours.
    const sweepMessageFiles = () => {
      void (async () => {
        const links = await messageLinkStore.sweep((source) => source.startsWith('chat:') && !chatById(source.slice('chat:'.length)));
        const channelFiles = channelService ? await channelService.sweepFiles() : { channels: 0, files: 0, bytes: 0 };
        if (links.files || links.rows || channelFiles.files || channelFiles.channels) {
          hubLog('info', 'swept message files', { links, channelFiles });
        }
      })().catch((error: unknown) => hubLog('warn', 'message files sweep failed', { error: error instanceof Error ? error.message : String(error) }));
    };
    const messageFilesSweepStart = setTimeout(sweepMessageFiles, 10 * 60_000);
    messageFilesSweepStart.unref?.();
    const messageFilesSweep = setInterval(sweepMessageFiles, 6 * 60 * 60_000);
    messageFilesSweep.unref?.();
    registerBackgroundResource('message files sweep', async () => {
      clearTimeout(messageFilesSweepStart);
      clearInterval(messageFilesSweep);
    });
  }
  // Mentions of chats in issue and change request comments: `@drone/chat` becomes a link to the chat, and a mentioned
  // chat hears about mentions there (subscribed to them unless it already follows that issue or request).
  setChatMentionHooks({
    resolve: async (droneRef, chatName) => {
      const resolved = await resolveCanonicalDroneOrPendingForReadRef(droneRef);
      if (!resolved || resolved.kind !== 'real') return null;
      const chatId = String(readChatMetadataFromStore({ droneId: resolved.id, chatName }).chat?.id ?? '').trim();
      return chatId ? { chatId, chatName } : null;
    },
    mayNotify: async (authorChatId) => {
      const chat = resourceSubscriptionRepository?.resolveChatResource(authorChatId);
      if (!chat) return false;
      const resolved = await resolveCanonicalDroneOrPendingForReadRef(chat.droneId);
      return !(resolved?.kind === 'real' && changeRequestAgentDroneMetadata(resolved.drone) !== null);
    },
    subscribeMentioned: async (target, chatId) => {
      const chat = resourceSubscriptionRepository?.resolveChatResource(chatId);
      if (!chat || !resourceSubscriptionService) return;
      await resourceSubscriptionService.subscribeToMentions({
        subscriber: { chatId, droneId: chat.droneId, chatName: chat.chatName },
        resourceType: target.kind === 'issue' ? 'issue' : 'change_request',
        resourceId: String(target.number),
      });
    },
  });
  const issueService = setUpIssues({
    router: apiRouter,
    database: resourceSubscriptionDatabase ?? null,
    resolveChat: (chatId) => resourceSubscriptionRepository?.resolveChatResource(chatId) ?? null,
    workspaces: agentChatWorkspaces,
    repoOf: (chat) => {
      const model: any = readCanonicalChatActivityModel(chat.droneId, chat.chatName);
      const drone = model?.drones?.[chat.droneId];
      return String(drone?.repoPath ?? '').trim() || null;
    },
    publish: (event) => resourceSubscriptionService?.publishIssue(event),
    log: hubLog,
  });
  issueServiceForSubscriptions = issueService;
  setUpTopics({
    router: apiRouter,
    channels: channelService,
    workspaces: agentChatWorkspaces,
    resolveChats: (chatIds) => resourceSubscriptionRepository?.resolveChatResources(chatIds) ?? new Map(),
    changeRequests: () => changeRequestService?.listRecords() ?? [],
    readStoredAccess: (chat) => readChatMetadataFromStore(chat).chat?.workspaceAccess,
    chatIdOf: (droneId, chatName) => {
      const model: any = readCanonicalChatActivityModel(droneId, chatName);
      const id = model?.drones?.[droneId]?.chats?.[chatName]?.id;
      return typeof id === 'string' && id.trim() ? id.trim() : null;
    },
    memberBranches: async (chatIds) => {
      const locations = resourceSubscriptionRepository?.resolveChatResources(chatIds) ?? new Map();
      const out: Array<{ repoRoot: string; branch: string; path: string; chatId: string; droneId: string; current: boolean }> = [];
      for (const location of locations.values()) {
        const model: any = readCanonicalChatActivityModel(location.droneId, location.chatName);
        const drone = model?.drones?.[location.droneId];
        const repoRoot = String(drone?.repoPath ?? drone?.repo?.path ?? '').trim();
        if (!repoRoot) continue;
        out.push(...chatBranches(drone?.chats?.[location.chatName]).map((entry) => ({ ...entry, repoRoot, chatId: location.chatId, droneId: location.droneId })));
      }
      return out;
    },
    chats: {
      trash: async (chat) => {
        const registry: any = await loadRegistry();
        const droneEntry = registry?.drones?.[chat.droneId];
        if (!droneEntry) return;
        await stopSingleDroneChatActivity({ droneId: chat.droneId, chatName: chat.chatName, droneEntry }).catch(() => undefined);
        const { trashRetention } = await resolveEffectiveDeleteActionSettings();
        await trashChatById({ droneId: chat.droneId, chatName: chat.chatName, trashRetention });
      },
      restore: async (chat) => {
        await restoreTrashedChatById({ droneId: chat.droneId, trashedChatName: chat.chatName });
      },
    },
    log: hubLog,
  });
  // An agent that answers the user's direct message in its chat gets that answer copied over.
  if (channelService && channelRepository) {
    // The idle state can settle after the last chat write, so an unfinished check retries a few times.
    const replyChecks = new Map<string, ReturnType<typeof setTimeout>>();
    const scheduleReplyCheck = (droneId: string, chatName: string, delayMs: number, retriesLeft: number) => {
      const key = `${droneId}\u0000${chatName}`;
      const pending = replyChecks.get(key);
      if (pending) clearTimeout(pending);
      const timer = setTimeout(() => {
        replyChecks.delete(key);
        // Member names can lag a rename; then the chat is looked up by where it is now.
        const chatId =
          channelRepository.awaitingReplyChatId(droneId, chatName) ??
          (channelRepository.hasAwaitingReplyOnDrone(droneId) ? channelRepository.findChat(droneId, chatName)?.chatId : null);
        if (!chatId) return;
        void channelService
          .copyReplyFromChat(chatId)
          .then((result) => {
            if (result === 'pending' && retriesLeft > 0) scheduleReplyCheck(droneId, chatName, 5_000, retriesLeft - 1);
          })
          .catch((error) =>
            hubLog('warn', 'could not copy a chat reply into its direct messages', {
              droneId,
              chatName,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      }, delayMs);
      timer.unref?.();
      replyChecks.set(key, timer);
    };
    hubChangeEvents.onChatWrite(({ droneId, chatName }) => scheduleReplyCheck(droneId, chatName, 750, 6));
  }

  registerFleetRoutes(apiRouter, {
    fleet: hubApplication.fleet,
  });

  const handleDroneLifecycleRoute = createDroneLifecycleRouteHandler({
    trashDroneById,
    trashRetentionMs,
    cleanupExpiredTrashedChats,
    commitDroneMetadataPatch,
    deleteTrashedChatById,
    deleteCanonicalDroneLifecycle,
    deleteNativeChatSessionsForDrone: nativeChatRuntimePort.deleteSessions,
    dequeueProvisioning,
    droneEnvironmentPayload,
    droneRuntime,
    dvmBaseSet,
    dvmStop,
    enqueueProvisioning,
    findDroneIdByRef,
    hubLog,
    isDraftDroneEntry,
    listTrashedChatMetadataFromStore,
    listCanonicalDroneLifecycleForRead,
    loadRegistry,
    looksLikeContainerNotRunningError,
    looksLikeMissingContainerError,
    normalizeTrashRetention,
    normalizeTrashRuntimePolicy,
    normalizeChatName,
    normalizeDisabledRepoKeys,
    normalizeDroneIdentity,
    normalizeDroneRuntime,
    normalizeEnvVarMap,
    nowIso,
    parseIsoToMs,
    readDroneChatCleanupProjectionFromStore,
    removeTrashedDroneById,
    removeDroneTreeById,
    renameDrone: renameDroneCommand,
    resolveTrashDeleteAtIso,
    resolveCanonicalDroneOrPendingForReadRef,
    resolveDroneOrPendingForReadRef,
    resolveDroneOrRespond,
    resolveEffectiveDeleteActionSettings,
    restoreTrashedChatById,
    restoreTrashedDroneById,
    revokeMcpAccessTokensForDrone,
    runDroneLifecycleAction,
    setDroneEnvironmentMetadata,
    setDroneGroup: hubApplication.groups.setDroneGroup,
    stopAllDroneChatActivity,
    triggerTrashCleanup,
    withLockedDroneContainer,
  });

  const handleFilesystemRoute = createFilesystemRouteHandler({
    FS_EDITOR_MAX_BYTES,
    FS_LIST_TIMEOUT_MS,
    FS_MEDIA_MAX_BYTES,
    FS_QUICK_OPEN_MAX_RESULTS,
    FS_TEXT_CHUNK_MAX_BYTES,
    FS_THUMB_MAX_BYTES,
    NON_REPO_HOME_CWD,
    bufferLooksBinary,
    buildFsSearchScript,
    clampIntParam,
    defaultDroneHomeCwd,
    droneRuntime,
    dvmCopyFromContainer,
    dvmExec,
    dvmPorts,
    guessImageMimeType,
    guessVideoMimeType,
    handleFsActionRoute,
    handleFsUploadRoute,
    hostFsErrorStatus,
    hostMimeType,
    isLikelyImagePath,
    isLikelyTextMimeType,
    isLikelyVideoPath,
    listHostFsDirectory,
    looksLikeMissingContainerError,
    normalizeFsPathForRuntime,
    parseContainerFsListOutput,
    parseFsSearchOutput,
    readHostFileBytes,
    // Folder workspaces (Companion home, the entity workspace) are not drones, but the explorer and editor can browse them like a host drone's folder.
    resolveDroneOrRespond: async (res: http.ServerResponse, droneRef: string) =>
      (await resolveFolderWorkspace(droneRef)) ?? resolveDroneOrRespond(res, droneRef),
    runHostCommand,
    withLockedDroneContainer,
    withReadonlyDroneContainer,
  });

  const localCheckoutService = new LocalCheckoutService({
    readState: readLocalCheckoutState,
    writeState: async (state) => {
      await writeLocalCheckoutState(state);
      hubChangeEvents.emitRegistryWrite();
    },
    resolveDroneRef: resolveCanonicalDroneOrPendingForReadRef,
    droneRuntime,
    droneRootPath,
    gitTopLevel,
    gitIsClean,
    gitResolveCommitSha,
    updateHostRef,
    importBundleHeadToHostRef,
    dvmExec,
    dvmRepoExport,
    runHostCommand,
    nowIso,
  });
  const handleLocalCheckoutRoute = createLocalCheckoutRouteHandler(localCheckoutService);

  const handleRepositoryRoute = createRepositoryRouteHandler({
    repoWorktrees,
    GITHUB_PULL_REQUEST_LIST_CACHE_TTL_MS,
    PULL_PREVIEW_HOST_MERGE_CACHE_TTL_MS,
    applyBranchMergeNoCommitToMainWorkingTree,
    attachReviewMetadataToPullEntries,
    buildReviewScopeId,
    clearGithubPullRequestListCache,
    closeGithubPullRequestForRepoRoot,
    commitDroneMetadataPatch,
    createHostAuthoredMirrorCommit,
    defaultRepoSeedTimeoutMs,
    deleteHostRefBestEffort,
    droneRepoBaseSha,
    droneRepoChangesSummary,
    droneRepoCommitDetails,
    droneRepoCommitDiffForPath,
    droneRepoCommitList,
    droneRepoDiffForPath,
    droneRepoPathInContainer,
    droneRepoPullChangesSummary,
    droneRepoPullDiffForPath,
    droneRootPath,
    droneRuntime,
    droneUnmergedFiles,
    dvmExec,
    dvmRepoExport,
    dvmRepoHeadSha,
    dvmRepoSeed,
    dvmRepoSetBaseSha,
    exportFullHeadBundleFromDrone,
    findDroneIdByRef,
    getGithubPullRequestCommitForRepoRoot,
    gitCurrentBranchOrSha,
    gitIsAncestor,
    gitIsClean,
    gitMergeBase,
    gitMergePreviewNameStatusEntries,
    gitRepoChangesSummary,
    gitRepoCommitDetails,
    gitRepoCommitDiffForPath,
    gitRepoCommitList,
    gitRepoDiffForPath,
    gitResolveCommitSha,
    gitTopLevel,
    githubPullRequestListCache,
    hubLog,
    importBundleHeadToDroneRef,
    importBundleHeadToHostRef,
    inspectGithubRepoForRepoRoot,
    isGithubPullRequestError,
    isRepoAttachedDrone,
    isRepoPatchApplyError,
    listGithubPullRequestChangesForRepoRoot,
    listGithubPullRequestCommitsForRepoRoot,
    listGithubPullRequestsForRepoRoot,
    loadRegistry,
    looksLikeBundleMissingPrerequisiteError,
    looksLikeEmptyBundleExportError,
    looksLikeMissingContainerError,
    looksLikeRepoUnavailableError,
    looksLikeUnrelatedHistoriesError,
    mergeGithubPullRequestForRepoRoot,
    nameStatusCharToType,
    normalizeGithubPullRequestListState,
    normalizeGithubPullRequestMergeMethod,
    nowIso,
    parseMergeConflictFilesFromText,
    parseShaFromText,
    pullPreviewHostMergeCache,
    reconcilePendingHostMirrorApply,
    repoBaseRefMatchesCurrentHostBranch,
    repoChangesScanCache,
    resolveDroneOrRespond,
    resolveLanguageDefinition,
    resolveLanguageReferences,
    createDroneDaemonGitRunner,
    createDroneDaemonWorktreeHasher,
    runGitInDrone,
    runGitInDroneOrThrow,
    runHostCommand,
    safeDroneRefSegment,
    setDroneHubMetaByIdentity,
    syncRepoAgentsInstructionsForDrone,
    updateHostRef,
    withLockedDroneContainer,
    withLockedDroneContainers,
  });

  const handleChatRoute = createChatRouteHandler({
    trashChatById,
    attachmentOnlyPromptLabel,
    autoRenameGeneratedChatFromFirstPrompt,
    buildNewChatEntry,
    cancelQueuedPendingPrompt,
    chatSnapshotResponseBody,
    claimChatAutoRenameFromFirstPrompt,
    cloneNativeChatSession: (input: {
      sourceId: string;
      sourceChatName: string;
      sourceProvider?: string;
      sourceModel?: string;
      sourceThinkingLevel?: string;
      targetId: string;
      droneId: string;
      chatName: string;
    }) => nativeChatLifecycle.clone({ ...input, id: input.targetId }),
    collectDockerSnapshotImageRefsFromChatEntry,
    createChatInStore,
    createDroneChat,
    createOrEnqueueNewChatAction,
    createOrEnqueuePromptUnified,
    createRequestTimer,
    defaultDaemonReadyTimeoutMs,
    deleteActiveChatFromStore,
    editQueuedPendingPrompt,
    deleteNativeChatSession: (nativeChatId: string) => nativeChatLifecycle.delete(nativeChatId),
    discoverAndRememberModelsForBuiltinAgent,
    dockerSnapshotAfterAgentMessageEnabledForChat,
    droneRuntime,
    droneTerminalOutput,
    droneTerminalPrompt,
    dvmExec,
    dvmSessionRead,
    enqueuePendingPromptPump,
    ensureChatEntry,
    ensureHubChatSessionRunning,
    getChatEntry,
    hubChatSessionName,
    importDroneChatsFromRegistry,
    importResolvedChatToStore,
    importResolvedDroneChatsToStore,
    inferChatAgent,
    isManagedChatMcpAvailable,
    isManagedChatMcpAvailableForRead,
    isDraftChatEntry,
    isSafePromptId,
    isStaleDockerExecErrorMessage,
    jsonWithEtag,
    jsonWithKnownEtag,
    listChatReadStatesFromStore,
    listChatsFromStore,
    listResourceSubscriptionsForChatId: (chatId: string) =>
      resourceSubscriptionService?.list(chatId, false) ?? [],
    logSlowHubRequest,
    markChatReadInStore,
    markChatUnreadInStore,
    migrateInMemoryChatStateForRename,
    nativeChatHasHistory,
    normalizeAgentPermissionMode,
    normalizeAgentApprovalPolicy,
    normalizeBuiltinAgentId,
    normalizeChatImageAttachments,
    normalizeChatModel,
    normalizeChatName,
    normalizeChatReasoning,
    normalizeDroneIdentity,
    normalizePendingStartupPrompts,
    normalizeSubmittedAtIso,
    nowIso,
    parseAgentPermissionModeForUpdate,
    parseAgentApprovalPolicyForUpdate,
    parseChatModelForUpdate,
    parseChatReasoningForUpdate,
    parseChatNameForMutation,
    parseDraftFlag,
    projectCanonicalChatToRegistry,
    projectCanonicalChatsToRegistry,
    promoteQueuedNewChatAction,
    pushPendingPrompt,
    pushPendingStartupPrompt,
    readChatFromStore,
    readChatMetadataFromStore,
    readChatReadStateFromStore,
    readChatSnapshot,
    readTranscriptTurnsByIdsFromStore,
    resolveInterruptedPendingPrompt,
    removeDockerSnapshotImagesBestEffort,
    renameNativeChatSession: (input: { id: string; droneId: string; chatName: string }) =>
      nativeChatLifecycle.rename(input),
    renameChatInStore,
    resolveCanonicalDroneOrPendingForReadRef,
    resolveChatTmuxCommand,
    resolveCodexPromptApproval: (...args: any[]) =>
      promptRuntime.resolveCodexPromptApproval(...args),
    resolveDroneDaemonClientForEntry,
    resolveDroneOrPendingForReadRef,
    resolveDroneOrRespond,
    resolveEffectiveDeleteActionSettings,
    restoreDockerSnapshotForTranscriptTurn,
    setChatAgentConfig,
    shouldAutoRenameChatOnPrompt,
    stampPendingPromptSender,
    stopChatResponse,
    stopSingleDroneChatActivity,
    updateStoredUserTimeZone,
    updateChatInStore,
    waitForDroneDaemonReady,
    withLockedDroneContainer,
  });

  const handleDroneProvisioningRoute = createDroneProvisioningRouteHandler({
    allocateUntitledDisplayName,
    assertReadOnlySupportedForAgent,
    buildAssistantDroneSummariesFromRegistry,
    buildDroneDockerSizeSummary,
    buildDroneRegistrySnapshot,
    canonicalRepositoriesMap,
    commitDroneMetadataPatch,
    createRequestTimer,
    deriveCanonicalCreatedDroneEnvironmentConfig,
    deriveCreatedDroneEnvironmentConfig,
    droneChatSseClients,
    droneChatSseLastByKey,
    droneDisplayNameExists,
    droneRegistrySseClients,
    enqueueProvisioning,
    ensureCanonicalGroup,
    resolveCanonicalGroupReference,
    findDroneEntryByIdentity,
    findDroneIdByRef,
    getDroneRegistrySseFreshSnapshot: () => droneRegistryBroadcaster.freshSnapshot,
    hasDroneRegistrySseConsumers: () => droneRegistryBroadcaster.hasConsumers,
    gitResolveRemoteBranchForCreate,
    isSafePromptId,
    loadCanonicalActiveModel,
    loadCanonicalLifecycleModel,
    loadCanonicalSummaryModel,
    loadRegistry,
    logSlowHubRequest,
    makeDroneIdentity,
    normalizeChatImageAttachments,
    normalizeChatName,
    normalizeChatReasoning,
    normalizeDroneDisplayName,
    normalizeDroneRuntime,
    normalizeSubmittedAtIso,
    notifyCanonicalDroneRegistryWrite,
    nowIso,
    parseAgentPermissionModeForUpdate,
    parseAgentApprovalPolicyForUpdate,
    parseChatModelForUpdate,
    parseCreateRuntime,
    parseDraftFlag,
    parsePersistVolume,
    parseRemoteBranchName,
    parseRepoBranchSourceMode,
    parseSeedAgent,
    refreshDroneChatEventSnapshot,
    refreshDroneRegistryBroadcasterSnapshot,
    resolveDroneOrRespond,
    resolveEffectiveLlmProvider,
    resolveStableDroneOrPendingIdFromRef,
    scheduleDroneRegistryBroadcasterRefresh,
    setFleetActorConfig,
    startDroneChatBroadcaster,
    startDroneRegistryBroadcaster,
    stopDroneChatBroadcasterIfIdle,
    stopDroneRegistryBroadcasterIfIdle,
    upsertCanonicalDroneLifecycle,
    upsertCanonicalDroneLifecycleBatch,
    writeHubSseEvent,
  });

  const handleTerminalRoute = createTerminalRouteHandler({
    HUB_WEB_TERMINAL_DEFAULT_TAIL_LINES,
    HUB_WEB_TERMINAL_MAX_BYTES,
    HUB_WEB_TERMINAL_MAX_TAIL_LINES,
    buildContainerManagedEnvLines,
    buildDockerExecShellCommand,
    buildDockerExecTmuxAttachCommand,
    buildEnvExportLines,
    clampIntParam,
    defaultDaemonReadyTimeoutMs,
    droneRuntime,
    droneTerminalInput,
    droneTerminalOutput,
    dvmExec,
    dvmSessionRead,
    dvmSessionStart,
    dvmSessionType,
    ensureChatEntry,
    ensureHubChatSessionRunning,
    ensureHubSessionRunning,
    isSafeTmuxSessionName,
    isStaleDockerExecErrorMessage,
    normalizeChatName,
    normalizeDroneIdentity,
    normalizeDroneUiCwdForRuntime,
    parseOptionalNonNegativeInt,
    procStart,
    procStop,
    resolveChatTmuxCommand,
    resolveContainerManagedEnvVars,
    resolveDroneDaemonClientForEntry,
    resolveCanonicalDroneEnvironmentConfig,
    resolveDroneOrRespond,
    resolveHostTerminalShellCommand,
    resolveHubAgentCommand,
    resolveHubTerminalShellCommand,
    spawnTerminalWithBash,
    syncMcpServersForDrone,
    syncRepoAgentsInstructionsForDrone,
    syncSkillLibraryForDrone,
    upgradeDroneDaemonInContainer,
    waitForDroneDaemonReady,
    withLockedDroneContainer,
  });

  const handleEditorRoute = createEditorRouteHandler({
    dockerContainerId,
    droneRuntime,
    normalizeDroneUiCwdForRuntime,
    resolveDroneOrRespond,
  });

  const handleHubHttpRequest: http.RequestListener = async (req, res) => {
    observeHubHttpRequest(req, res, hubLog);
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      if (prepareHubHttpRequest(req, res, allowedOrigins, json)) return;

      const u = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      resolveChatIdInPath(u, chatNameForIdFromStore);
      const pathname = u.pathname;
      if (await deviceMesh.handleHttp(req, res, u)) return;
      if (pathname === '/mcp') {
        await handleDroneHubMcpRequest(req, res, method);
        return;
      }

      if (
        rejectUnauthorizedHubApiRequest({ req, res, url: u, apiToken, log: hubLog, respond: json })
      )
        return;

      if (await apiRouter.handle(req, res, u)) return;

      const parts = pathname.split('/').filter(Boolean);

      if (await handleDroneProvisioningRoute({ req, res, url: u, method, parts })) return;

      if (await handleFilesystemRoute({ req, res, url: u, method, parts })) return;

      if (await handleLocalCheckoutRoute({ req, res, url: u, method, parts })) return;

      if (await handleRepositoryRoute({ req, res, url: u, method, parts })) return;

      if (await handleDroneLifecycleRoute({ req, res, url: u, method, parts })) return;

      if (await handleTerminalRoute({ req, res, url: u, method, parts })) return;

      if (await handleEditorRoute({ req, res, url: u, method, parts })) return;

      if (await handleChatRoute({ req, res, url: u, method, parts })) return;

      if (pathname.startsWith('/api/')) {
        hubLog('warn', 'api route not found', {
          method,
          path: pathname,
          query: u.search || '',
        });
      }
      json(res, 404, { ok: false, error: 'not found' });
    } catch (error) {
      handleHubRequestFailure({ req, res, error, log: hubLog, respond: json });
    }
  };
  const resolveDaemonClient = async (drone: any) =>
    (await resolveDroneDaemonClientForEntry(drone))?.client ?? null;
  const workspaceEventsWss = createWorkspaceEventsWebSocketServer({
    droneRuntime,
    normalizeFsPathForRuntime,
    resolveDaemonClient,
    watchFileRevision: createFileRevisionWatcher({
      FS_EDITOR_MAX_BYTES,
      droneRuntime,
      withReadonlyDroneContainer,
      dvmExec,
      resolveDaemonClient,
    }),
    // The same folders, and the same cache keys, as GET /api/drones/:name/repo/changes.
    resolveRepoPath: async (drone) => {
      if (!isRepoAttachedDrone(drone)) return null;
      if (droneRuntime(drone) !== 'host') return droneRepoPathInContainer(drone);
      const repoPath = String(drone?.repoPath ?? '').trim();
      return repoPath ? await gitTopLevel(repoPath) : null;
    },
    onRepoChanged: (context, repoPath) =>
      repoChangesScanCache.invalidate(
        droneRuntime(context.drone) === 'host'
          ? `host\0${repoPath}`
          : `container\0${context.id}\0${repoPath}`,
      ),
  });
  const handleHubUpgrade = createTerminalWebSocketUpgradeHandler({
    apiToken,
    allowedOrigins,
    webSocketServer: wss,
    companionWebSocketServer: companionWss,
    workspaceEvents: {
      webSocketServer: workspaceEventsWss,
      // Folder workspaces are browsed like a host drone's folder, as in the filesystem routes.
      resolveWorkspace: async (socket, droneRef) =>
        (await resolveFolderWorkspace(droneRef)) ?? resolveDroneOrRejectUpgrade(socket, droneRef),
    },
    handleDeviceMeshUpgrade: deviceMesh.handleLiveAudioUpgrade,
    isSafeSessionName: isSafeTmuxSessionName,
    parseSince: parseOptionalNonNegativeInt,
    parseMaxBytes: (raw) =>
      clampIntParam(raw, HUB_WEB_TERMINAL_MAX_BYTES, 1, HUB_WEB_TERMINAL_MAX_BYTES),
    resolveDrone: resolveDroneOrRejectUpgrade,
    resolveHostPort,
  });

  const handleContainerMcpRequest: http.RequestListener = async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== '/mcp') {
        json(res, 404, { ok: false, error: 'not found' });
        return;
      }
      await handleDroneHubMcpRequest(req, res, method);
    } catch (error: any) {
      hubLog('warn', 'container mcp request failed', {
        error: String(error?.message ?? error ?? ''),
      });
      if (!res.headersSent && !res.writableEnded) {
        json(res, 500, { ok: false, error: error?.message ?? String(error) });
      }
    }
  };

  const httpTransport = await startHubHttpTransport({
    host,
    port: opts.port,
    requestListener: handleHubHttpRequest,
    upgradeListener: handleHubUpgrade,
    webSocketServer: wss,
    additionalWebSocketServers: [companionWss, workspaceEventsWss],
    ...(mcpToken && containerMcpHost && containerMcpPort > 0
      ? {
          containerMcp: {
            host: containerMcpHost,
            port: Math.floor(containerMcpPort),
            requestedUrl: containerMcpRequestedUrl,
            requestListener: handleContainerMcpRequest,
          },
        }
      : {}),
  });
  actualPort = httpTransport.port;
  const stopStallMonitor = startHubStallMonitor(hubLog);
  registerBackgroundResource('performance diagnostics', async () => stopStallMonitor());
  registerBackgroundResource('HTTP transport', httpTransport.close);
  releaseMcpProjectionConfig = bindMcpProjectionConfig({
    signingSecret: mcpToken,
    hostUrl: `http://127.0.0.1:${actualPort}/mcp`,
    containerUrl:
      httpTransport.containerMcp?.url || `http://host.docker.internal:${actualPort}/mcp`,
  });
  // The API is ready to serve at this point. Publish readiness before starting
  // background recovery and fleet probes, which can take tens of seconds on a
  // large installation and must not make a healthy listener look failed.
  await opts.onListening?.({
    host,
    port: actualPort,
    containerMcp: httpTransport.containerMcp,
  });
  const outboxDatabase = getHubDatabase();
  const hubOutboxDispatchLoop = outboxDatabase
    ? new HubOutboxDispatchLoop(
        new HubOutboxDispatcher(new HubOutboxRepository(outboxDatabase), async (event) => {
          if (await changeRequestFeature.handleOutboxEvent(event)) return;
          if (
            dispatchChatOutboxProjection(event, {
              notifyChatWrite: (droneId, chatName) =>
                hubChangeEvents.emitChatWrite(droneId, chatName),
              notifyRegistryWrite: () => hubChangeEvents.emitRegistryWrite(),
            })
          ) {
            return;
          }
          // Canonical transactions only enqueue. Projection/SSE effects happen here,
          // after claim commit, and are coalesced by the existing refresh scheduler.
          hubChangeEvents.emitRegistryWrite();
        }),
        {
          intervalMs: 500,
          batchSize: 25,
          onError: (error) =>
            hubLog('warn', 'hub outbox dispatch failed', {
              error: error instanceof Error ? error.message : String(error),
            }),
        },
      )
    : null;
  hubOutboxDispatchLoop?.start();
  registerBackgroundResource('hub outbox', async () => await hubOutboxDispatchLoop?.stop());
  await resourceSubscriptionService?.start();
  registerBackgroundResource(
    'resource subscriptions',
    async () => await resourceSubscriptionService?.stop(),
  );
  void auditStartupRegistryPresence();
  droneStatusRuntime.start();
  droneSummaryMaintenanceStopped = false;
  scheduleDroneSummaryMaintenance('startup', 0);
  registerBackgroundResource('drone status refresh', async () => {
    droneSummaryMaintenanceStopped = true;
    await droneStatusRuntime.stop();
    if (droneSummaryMaintenanceTimeout) clearTimeout(droneSummaryMaintenanceTimeout);
    droneSummaryMaintenanceTimeout = null;
    await droneSummaryMaintenanceTask?.catch(() => {});
  });
  registerBackgroundResource('device mesh', async () => await deviceMesh.close());
  await deviceMesh.start();
  registerBackgroundResource('HTTP ingress', async () => httpTransport.stopAccepting());
  if (httpTransport.containerMcp) {
    hubLog('info', 'container mcp listener started', {
      host: httpTransport.containerMcp.host,
      port: httpTransport.containerMcp.port,
      url: httpTransport.containerMcp.url,
    });
  }
  return {
    host,
    port: actualPort,
    containerMcp: httpTransport.containerMcp,
    close: async () => {
      httpTransport.stopAccepting();
      cancelCodexLogin();
      await stopBackgroundResources();
    },
  };
}
