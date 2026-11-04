import { deletableChatNames } from '@drone/hub-model/sidebar';
import { OPEN_DRONE_CHAT_EVENT, type OpenDroneChatRequest } from './droneHub/app/open-drone-chat-request';
import { applyChatModelOverrides } from './droneHub/chat/selected-chat-model-overrides';
import type { CanvasSendPrompt, CanvasDraftCreation } from './droneHub/canvas/canvas-messaging';
import { droneRenameErrorMessage } from './droneHub/app/drone-rename';
import { useDesktopNotifications } from './droneHub/app/use-desktop-notifications';
import { CompanionEditorFiles, type CompanionEditorTarget } from './droneHub/files/CompanionEditorFiles';
import { WorkspaceWindowLayoutController } from './droneHub/workspace-layout/WorkspaceWindowLayoutController';
import { ChatWindowLayoutController } from './droneHub/chat-layout/ChatWindowLayoutController';
import { focusedChatIdentity } from './droneHub/chat/focused-chat-window';
import { prewarmShellTerminal } from './droneHub/terminal/terminal-open-request';
import { useDetachedChatStore } from './droneHub/app/detached-chat-store';
import { useVisitedChatStore } from './droneHub/app/visited-chat-store';
import { recordUiAction } from './ui-diagnostics';
import { beginDesktopWorkspaceLoad, desktopWorkspaceLoads } from './droneHub/files/workspace-load-telemetry';
import { prepareWorkspaceFileOpen } from './droneHub/files/prepare-workspace-file-open';
import { requestFileExplorerOpen } from './droneHub/files/file-explorer-navigation';
import { readDesktopFile } from './droneHub/files/read-desktop-file';
import { workspaceExplorerLocation, normalizeWorkspaceLinkPath, workspaceLinkIsDirectory, workspaceLinkParent } from '@drone/hub-model';
import React from 'react';
import { flushSync } from 'react-dom';
import { CHAT_OPEN_FILE_EVENT, consumeChatFileOpen } from './droneHub/app/chat-file-navigation';
import { saveSideChatWorkspaceState } from './droneHub/app/side-chat-workspace-state';
import { chatPathRef, currentChatName, forgetNewChatId, newChatId, renameChatId, takeSeenChatRenames } from './droneHub/app/chat-identity';
import { moveChatBoardPlaces, moveChatClientState, moveRenamedChatsClientState } from './droneHub/app/follow-chat-rename';
import {
  addPendingComposerSideChat,
  isGeneratedSideChatName,
  newComposerSideChatName,
  removePendingComposerSideChat,
  sideChatDescendantNames,
} from './droneHub/app/composer-side-chats';
import type { SideChatKind } from './droneHub/chat/chat-send-shortcuts';
import { keepFocusOnNextChatActivation } from './droneHub/app/focus-chat-window';
import { createSidebarCommandQueue } from '@drone/hub-model/sidebar';
import {
  chatAgentSupportsReasoning,
  executeCompanionProposal,
  resolveCompanionChatName,
  type CompanionProposalChatOverrides,
  type CompanionOrganizationOperation,
} from '@drone/assistant-chat';
import {
  type AgentApprovalPolicy,
  type AgentPermissionMode,
  type ChatAgentConfig,
  normalizeChatInfoPayload,
} from './domain';
import { requestJson } from './droneHub/http';
import { useAppConfirmDialog } from './ui/AppConfirmDialog';
import { disposeDroneWorkspaceState } from './droneHub/workspace-state-events';
import { activeProfileStorageId, persistProfileStorageIdOverride } from './profile-storage';
import {
  requestGuidedOnboardingReplay,
  resetGuidedOnboardingDismissals,
} from './onboarding/control';
import { copyText } from './droneHub/app/clipboard';
import { clientTimeZone } from './droneHub/app/client-time-zone';
import {
  getCanvasBoardActions,
  isCanvasDraftNodeId,
  selectCanvasBoard,
  useDroneCanvasStore,
} from './droneHub/canvas/use-drone-canvas-store';
import { forgetInTopics } from './droneHub/canvas/topic-items';
import { placeNewChatLastInSidebar } from './droneHub/app/sidebar-new-chat-place';
import { closeGoneChatHomes } from './droneHub/workspaces/chat-home-cleanup';
import { forgetChatFolds, forgetStaleChatCard, placeClonedChatOnDroneBoard, removeClonedChatFromDroneBoard } from './droneHub/canvas/drone-board';
import {
  beginChatDeletion,
  markChatsDeleted,
  pruneDeletedChats,
  unmarkChatsDeleted,
  useChatDeletionStore,
} from './droneHub/app/chat-deletion-store';
import {
  pruneOptimisticChatRenames,
  type OptimisticChatRenames,
} from './droneHub/app/optimistic-chat-renames';
import {
  WHITEBOARD_OPEN_EVENT,
  writeActiveWhiteboardId,
} from './droneHub/whiteboard/whiteboard-events';
import {
  BUILTIN_AGENT_OPTIONS,
  HUB_LOGS_MAX_BYTES,
  HUB_LOGS_TAIL_LINES,
  RIGHT_PANEL_TAB_LABELS,
  rightPanelTabsForRuntime,
  STARTUP_SEED_MISSING_GRACE_MS,
  createCanvasChatNodeId,
  parseCanvasChatNodeId,
  type RightPanelTab,
} from './droneHub/app/app-config';
import type { DroneSidebarProps } from './droneHub/app/DroneSidebar';
import type { DroneDeleteConfirmModalDrone } from './droneHub/app/DroneDeleteConfirmModal';
import type { DroneHubOverlaysProps } from './droneHub/app/DroneHubOverlays';
import type { DroneHubWorkspaceContentProps } from './droneHub/app/DroneHubWorkspaceContent';
import { RightPanelTabContent } from './droneHub/app/RightPanelTabContent';
import { useChatDeleteShortcut } from './droneHub/app/use-chat-delete-shortcut';
import type { DroneChatsPaneOptions } from './droneHub/app/DroneChatsDock';
import type { PaneKey } from './droneHub/app/pane-key';
import { DetachedFileWindow } from './droneHub/files/DetachedFileWindow';
import { focusFilePanel } from './droneHub/app/file-tab-drag';
import type { WorkspaceFileWindows } from './droneHub/app/DockableDroneWorkspace';
import { dispatchFleetAssignmentUpdated } from './droneHub/app/fleet-assignment-events';
import { assignFleetTargets } from './droneHub/fleet/fleet-api';
import {
  applySpeechPlaybackSettings,
  enqueueBase64SpeechAudio,
} from './droneHub/media/speech-playback';
import { useHubLogs } from './droneHub/app/use-hub-logs';
import { useCreateDraftWorkflowState } from './droneHub/app/use-create-draft-workflow-store';
import { useAgentsMdLibraryCatalog } from './droneHub/app/use-agents-md-library-catalog';
import { useDroneCreationActions } from './droneHub/app/use-drone-creation-actions';
import { useCompanionWorkspace } from './droneHub/companion/CompanionWorkspaceContext';
import {
  resolveCompanionDroneCreationPreferences,
} from './droneHub/companion/companion-drone-creation';
import { useChatRuntimeOrchestration } from './droneHub/app/use-chat-runtime-orchestration';
import { useDroneErrorModalActions } from './droneHub/app/use-drone-error-modal-actions';
import { useRepoBranchOptions } from './droneHub/app/use-repo-branch-options';
import { useDroneMutationActions } from './droneHub/app/use-drone-mutation-actions';
import {
  isDroneOperation,
  type DroneOperationsById,
} from './droneHub/app/drone-operation-state';
import { useFilesAndPortsPaneState } from './droneHub/app/use-files-and-ports-pane-state';
import { useFileEditorState } from './droneHub/app/use-file-editor-state';
import { useGroupBroadcast } from './droneHub/app/use-group-broadcast';
import { useGroupManagement } from './droneHub/app/use-group-management';
import { useLlmSettings } from './droneHub/app/use-llm-settings';
import { useUiPreferencesSettings } from './droneHub/app/use-ui-preferences-settings';
import {
  moveSidebarDroneToTopInNodeOrder,
  removeDroneIdsFromSidebarNodeOrderByParent,
} from './droneHub/app/sidebar-node-order';
import type { SidebarNodeTreeModel } from './droneHub/app/sidebar-node-tree';
import { resolveSelectedDronePinMutation } from './droneHub/app/pinned-drone-selection';
import { useDeleteActionSettings } from './droneHub/app/use-delete-action-settings';
import { useSetupStatus } from './droneHub/app/use-setup-status';
import type { DroneDeleteMode, ProfileSettingsResponse } from './droneHub/app/settings-types';
import {
  shellTerminalPrewarmKey,
  shouldPrewarmShellTerminal,
} from './droneHub/app/terminal-prewarm';
import { useQueuedPromptsState } from './droneHub/app/use-queued-prompts-state';
import { selectedChatRespondingStatus } from './droneHub/app/optimistic-pending-prompts';
import { useWorkspaceTools } from './droneHub/app/use-workspace-tools';
import {
  resolveDroneDeleteTargetIds,
  type DroneSelectionClickOptions,
} from './droneHub/app/drone-selection-helpers';
import { useSelectionHistory } from './droneHub/app/use-selection-history';
import { isSelectionHistoryEntryAvailable, type SelectionHistoryEntry } from './droneHub/app/selection-history';
import { useDroneSelectionState } from './droneHub/app/use-drone-selection-state';
import {
  buildCanvasChatDeleteConfirmation,
  chatIsUntouchedDraft,
  type DeleteDroneChatOptions,
} from './droneHub/app/sidebar-chat-delete-confirmation';
import { markChatLoadSelectionCommitted } from './droneHub/app/chat-load-telemetry';
import { subscribeDesktopEvents } from './droneHub/app/desktop-events';
import {
  chatRuntimeCacheKey,
  deleteChatRuntimeCache,
  renameChatRuntimeCache,
} from './droneHub/app/chat-runtime-cache';
import { useSidebarViewModel } from './droneHub/app/use-sidebar-view-model';
import { SIDEBAR_VISIBLE_MULTI_CHAT_GROUP } from './droneHub/app/sidebar-group-multi-chat';
import { useChatConfigState } from './droneHub/app/use-chat-config-state';
import {
  hasSpawnContextPreferencesForRepo,
  resolveSpawnContextPreferencesForRepo,
  useDroneHubAppModelUiState,
  useDroneHubUiStore,
} from './droneHub/app/use-drone-hub-ui-store';
import {
  useDroneHubRuntimeState,
  useLocalChatBusy,
} from './droneHub/app/use-drone-hub-runtime-store';
import { useDroneHubLifecycleEffects } from './droneHub/app/use-drone-hub-lifecycle-effects';
import { useDroneHubRegistryData } from './droneHub/app/use-drone-hub-registry-data';
import { useDroneHubToolbarMenuState } from './droneHub/app/use-drone-hub-toolbar-menu-state';
import { useVoiceClipboardRecorder } from './droneHub/app/use-voice-clipboard-recorder';
import { transcriptMessageId } from './droneHub/app/transcript-message-id';
import { useWorkspaceNavigationActions } from './droneHub/app/use-workspace-navigation-actions';
import { useWorkspaceActions } from './droneHub/app/use-workspace-actions';
import { isHiddenDrone } from './droneHub/workflows/workflow-drone-visibility';
import {
  loadDesktopNewDronePreferences,
  normalizeDesktopNewDronePreferences,
  saveDesktopNewDronePreferences,
} from './droneHub/app/new-drone-preferences';
import {
  buildNewChatConfiguration,
  newChatConfigurationForAgent,
  newChatPreferencesRepoPath,
  buildNewChatCreatePayload,
  type NewChatConfiguration,
} from './droneHub/app/new-chat-creation';
import {
  resolveNewDroneContextFromCurrentSelection,
  shouldInheritNewDroneContextFromCurrentSelection,
} from './droneHub/app/new-drone-context';
import {
  approvalChatNodeIdsForDrone,
  busyChatNodeIdsForDrone,
  droneChatNodeIds,
  nextUnreadChatReadCursor,
  normalizedDroneChats,
  reconcileManualUnreadMarker,
  unreadChatNodeIdsForDrone,
  type ManualUnreadMarker,
} from './droneHub/app/chat-node-helpers';

import { orderSidebarEntries } from './droneHub/app/sidebar-group-order';
import { isSidebarGroupCollapsed } from './droneHub/app/is-sidebar-group-collapsed';
import {
  buildFleetAssignedIdsByDroneId,
  buildFleetParentIdByDroneId,
} from './droneHub/app/fleet-relationship-refs';
import {
  useDroneHubSidebarProps,
  useDroneHubOverlaysProps,
  useDroneHubWorkspaceContentProps,
} from './droneHub/app/use-drone-hub-view-props';
import type { MarkdownFileReference } from './droneHub/chat/MarkdownMessage';
import type {
  ChatInputDraftContent,
  ChatSendContext,
  ChatSendPayload,
} from './droneHub/chat';
import { encodeDraftChatAttachments } from './droneHub/chat/chat-input-attachments';
import {
  ASSISTANT_OPEN_DRONE_CHAT_EVENT,
  type AssistantOpenDroneChatEventDetail,
} from './droneHub/assistant/open-drone-chat-event';
import {
  buildSuggestedChatNameCandidate,
  isGeneratedChatName,
  isSuggestedChatRenameConflict,
  isSuggestedChatRenameRetriable,
} from './droneHub/app/chat-name-suggestions';
import {
  promoteNewDroneChatAction,
  sendDroneChatPrompt,
  sendInNewDroneChatAction,
} from './droneHub/app/chat-api';
import {
  chatInputDraftKeyForDroneChat,
  droneChatQueueKey,
  droneHomePath,
  isDroneStartingOrSeeding,
  makeId,
  normalizeContainerPathInput,
  resolveDroneFileOpenPath,
  resolveChatNameForDrone,
  suggestChatCopyName,
  suggestNextDroneChatName,
} from './droneHub/app/helpers';

import {
  isDraftChatAlreadyPublishedError,
  publishThenSendShortcutDraftChat,
  shouldRetainOptimisticallyHiddenDraftChat,
  shortcutDraftChatDisposition,
} from './droneHub/app/shortcut-draft-chat';
import { allocateUntitledDisplayName } from './droneHub/app/name-helpers';
import { createTerminalPaneSessionsState } from './droneHub/terminal/terminal-tabs-state';
import { useTerminalPaneSessions } from './droneHub/terminal/use-terminal-pane-sessions';
import type { DronePortMapping, DroneSummary, PortReachabilityByHostPort } from './droneHub/types';
import {
  OWN_EXPLORER_ROOT,
  addExplorerRoot,
  isOwnExplorerWorkspace,
  revealInExplorerRoot,
  setExplorerRootOpen,
  useExplorerRoots,
  topicExplorerKey,
} from './droneHub/workspaces/explorer-roots';
import type { ExplorerRootsEditor } from './droneHub/files/ExplorerRootsColumn';
import type { EditorWorkspaceInfo } from './droneHub/app/DroneEditorDock';
import {
  OPEN_WORKSPACE_LINK_EVENT,
  browsableWorkspacesForLinks,
  openWorkspaceLink,
  ownWorkspaceOf,
  resolveWorkspaceLink,
  type OpenWorkspaceLinkDetail,
} from './droneHub/workspaces/workspace-links';
import { ExplorerWorkspaceSwitcher } from './droneHub/workspaces/ExplorerWorkspaceSwitcher';
import type {
  GlobalDictationDroneDestination,
  GlobalDictationSendResult,
  GlobalDictationTarget,
  GlobalDictationTargetResult,
} from './droneHub/dictation/global-dictation-types';
import type { GlobalDictationOverlayProps } from './droneHub/dictation/GlobalDictationOverlay';
import type { TopicsContextValue } from './droneHub/topics/TopicsContext';
import { closeTopicPage } from './droneHub/topics/topic-page-store';
import { closeMainPaneView, useCurrentTopic, useCurrentTopicWorkspaceIds } from './droneHub/topics/topic-context-store';
import { goToCanvasPlace } from './droneHub/canvas/canvas-history';

const EMPTY_VISIBLE_TOOL_TABS: RightPanelTab[] = [];
const NO_HIDDEN_SIDEBAR_GROUPS: string[] = [];

type PreviewPaneKey = PaneKey;
type PreviewPaneSnapshot = {
  drone: DroneSummary;
  currentDroneId: string | null;
  selectedPreviewPort: DronePortMapping | null;
  currentPortReachability: PortReachabilityByHostPort;
  portsLoading: boolean;
  portsError: string | null;
  portsErrorUi: string | null;
  portsPane: { waiting: boolean; timedOut: boolean };
  selectedPreviewDefaultUrl: string | null;
  selectedPreviewUrlOverride: string | null;
  setSelectedPreviewUrlOverride: (nextUrl: string | null) => void;
  portRows: DronePortMapping[];
};

type DroneDropActionModalState = {
  sourceDroneIds: string[];
  targetDroneId: string;
};

type DroneDeleteConfirmState = {
  drones: DroneDeleteConfirmModalDrone[];
};

const DRONE_DELETE_CONCURRENCY = 4;
const OPTIMISTIC_DRONE_RENAME_TIMEOUT_MS = 15_000;
const UNTITLED_CHAT_CLAIM_TTL_MS = 60_000;

export type DroneHubAppModel = {
  topicsContext: TopicsContextValue;
  quickActionDialogProps: import('./droneHub/app/QuickActionDialog').QuickActionDialogProps;
  sidebarProps: DroneSidebarProps;
  overlaysProps: DroneHubOverlaysProps;
  workspaceContentProps: DroneHubWorkspaceContentProps;
  globalDictationProps: GlobalDictationOverlayProps;
};


/** Files a Companion proposal names from Companion home, as chat attachments. The Hub refuses paths outside it. */
async function readCompanionProposalAttachments(paths: string[] | undefined) {
  if (!paths?.length) return [];
  return (await requestJson<{ attachments: import('@drone/assistant-chat').CompanionImageAttachment[] }>('/api/companion/attachments/read', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }),
  })).attachments;
}

/**
 * Saves a new chat as last in its drone's sidebar, before its card first shows, so it stays at the end of the
 * organized board as the summary lists it and as its first message names it. Returns what puts the old places back.
 */
function placeNewChatLast(drone: DroneSummary, chatName: string): () => void {
  const ui = useDroneHubUiStore.getState();
  const before = {
    sidebarChatOrderByDrone: ui.sidebarChatOrderByDrone,
    sidebarChatGroupByChat: ui.sidebarChatGroupByChat,
    sidebarChatNodeOrderByParent: ui.sidebarChatNodeOrderByParent,
  };
  const places = placeNewChatLastInSidebar(before, drone.id, drone.chats ?? [], chatName);
  ui.setSidebarChatOrderByDrone(places.sidebarChatOrderByDrone);
  if (places.sidebarChatGroupByChat !== before.sidebarChatGroupByChat) ui.setSidebarChatGroupByChat(places.sidebarChatGroupByChat);
  if (places.sidebarChatNodeOrderByParent !== before.sidebarChatNodeOrderByParent) ui.setSidebarChatNodeOrderByParent(places.sidebarChatNodeOrderByParent);
  return () => {
    const now = useDroneHubUiStore.getState();
    // Only what this put there: the user may have moved chats since.
    if (now.sidebarChatOrderByDrone === places.sidebarChatOrderByDrone) now.setSidebarChatOrderByDrone(before.sidebarChatOrderByDrone);
    if (now.sidebarChatGroupByChat === places.sidebarChatGroupByChat) now.setSidebarChatGroupByChat(before.sidebarChatGroupByChat);
    if (now.sidebarChatNodeOrderByParent === places.sidebarChatNodeOrderByParent) now.setSidebarChatNodeOrderByParent(before.sidebarChatNodeOrderByParent);
  };
}

function droneHubBusyDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem('droneHub.debugBusy') === '1';
  } catch {
    return false;
  }
}

export function useDroneHubAppModel(): DroneHubAppModel {
  const companionWorkspace = useCompanionWorkspace();
  const companionEditorTarget = React.useRef<CompanionEditorTarget | null>(null);
  const [workspaceWindowLayout] = React.useState(() => new WorkspaceWindowLayoutController());
  const [companionEditorFiles] = React.useState(() => new CompanionEditorFiles(() => companionEditorTarget.current, requestJson, () => workspaceWindowLayout.read(companionEditorTarget.current?.droneId ?? '')));
  const [chatWindowLayout] = React.useState(() => new ChatWindowLayoutController());
  const confirmDelete = useAppConfirmDialog();
  const sidebarCommandQueueRef = React.useRef<ReturnType<typeof createSidebarCommandQueue> | null>(null);
  if (!sidebarCommandQueueRef.current) sidebarCommandQueueRef.current = createSidebarCommandQueue();
  const sidebarCommandQueue = sidebarCommandQueueRef.current;
  const {
    optimisticallyDeletedDrones,
    startupSeedByDrone,
    localBusyChatCountByNodeId,
    unreadAgentMessageByChatNodeId,
    lastAgentSnippetByChatNodeId,
    transcripts: runtimeTranscripts,
    transcriptError: runtimeTranscriptError,
    loadingTranscript: runtimeLoadingTranscript,
    optimisticPendingPrompts,
    sessionText: runtimeSessionText,
    sessionError: runtimeSessionError,
    loadingSession: runtimeLoadingSession,
    pinnedToBottom,
    setOptimisticallyDeletedDrones,
    setStartupSeedByDrone,
    setApprovalRequiredByChatNodeId,
    setUnreadAgentMessageByChatNodeId,
    setLastAgentSnippetByChatNodeId,
    setTranscripts,
    setTranscriptError,
    setLoadingTranscript,
    setOptimisticPendingPrompts,
    setSessionText,
    setSessionError,
    setLoadingSession,
    setPinnedToBottom,
  } = useDroneHubRuntimeState();
  const {
    activeRepoPath,
    settingsActiveTab,
    chatHeaderRepoPath,
    appView,
    sidebarGroupingMode,
    showRecentDronesOnly,
    collapsedGroups,
    sidebarGroupOrder,
    sidebarDroneOrderByGroup,
    sidebarNodeOrderByParent,
    sidebarChatOrderByDrone,
    pinnedDroneIds,
    terminalEmulator,
    homeOpen,
    selectedDrone,
    selectedDroneIds,
    selectedGroupMultiChat,
    selectedChat: storedSelectedChat,
    draftChat,
    reposModalOpen,
    droneErrorModal,
    clearingDroneError,
    headerOverflowOpen,
    outputView,
    spawnContextRepoPath,
    spawnAgentKey,
    spawnModel,
    spawnReasoning,
    spawnAgentPermissionMode,
    spawnApprovalPolicy,
    repoBranchSource,
    repoCreateRemoteBranch,
    customAgents,
    customAgentModalOpen,
    newCustomAgentLabel,
    newCustomAgentCommand,
    customAgentError,
    nameSuggestToast,
    terminalMenuOpen,
    shortcutBindings,
    setActiveRepoPath,
    setSettingsActiveTab,
    setChatHeaderRepoPath,
    setAppView,
    setCollapsedGroups,
    setSidebarGroupOrder,
    setSidebarDroneOrderByGroup,
    setSidebarNodeOrderByParent,
    setSidebarChatOrderByDrone,
    setHiddenSidebarGroups,
    setHomeOpen,
    setSelectedDrone,
    setSelectedDroneIds,
    setSelectedGroupMultiChat,
    setGroupBroadcastExpanded,
    setSelectedChat,
    rememberRepoChatSelection,
    setDraftChat,
    setSidebarCollapsed,
    toggleSidebarCollapsedManually,
    setReposModalOpen,
    setDroneErrorModal,
    setClearingDroneError,
    setHeaderOverflowOpen,
    setSpawnContextRepoPath,
    updateSpawnContextForRepo,
    setSpawnAgentKey,
    setSpawnModel,
    setSpawnAgentPermissionMode,
    setSpawnApprovalPolicy,
    rememberSeenModels,
    setRepoBranchSource,
    setRepoCreateRemoteBranch,
    setCustomAgents,
    setCustomAgentModalOpen,
    setNewCustomAgentLabel,
    setNewCustomAgentCommand,
    setCustomAgentError,
    setNameSuggestToast,
    setTerminalMenuOpen,
  } = useDroneHubAppModelUiState();
  const newDroneDraftContentByFocusKeyRef = React.useRef(
    new Map<string, ChatInputDraftContent>(),
  );
  const activeNewDroneSurfaceKeyRef = React.useRef(
    appView === 'workspace' && draftChat && !draftChat.prompt
      ? String(draftChat.focusKey ?? '').trim()
      : '',
  );
  const rememberNewDroneDraftContent = React.useCallback(
    (focusKeyRaw: string, content: ChatInputDraftContent) => {
      const focusKey = String(focusKeyRaw ?? '').trim();
      if (!focusKey) return;
      if (!content.prompt.trim() && content.attachments.length === 0) {
        newDroneDraftContentByFocusKeyRef.current.delete(focusKey);
        return;
      }
      newDroneDraftContentByFocusKeyRef.current.set(focusKey, {
        prompt: content.prompt,
        attachments: [...content.attachments],
      });
    },
    [],
  );
  const [optimisticallyRenamedDrones, setOptimisticallyRenamedDrones] = React.useState<
    Record<string, string>
  >({});
  const [optimisticChatRenames, setOptimisticChatRenames] = React.useState<OptimisticChatRenames>({});
  /** Shows a renamed chat under its new name at once, so the open chat keeps its transcript instead of reloading. */
  const rememberOptimisticChatRename = React.useCallback((droneId: string, oldName: string, newName: string) => {
    if (!droneId || !oldName || !newName || oldName === newName) return;
    // Publish the new name and both boards' positions in one render. Otherwise
    // placement can recreate the old name while the summary still lists it.
    flushSync(() => {
      moveChatBoardPlaces(droneId, oldName, newName);
      setOptimisticChatRenames((current) => {
        // A chat renamed again before the summary caught up goes straight to its latest name.
        const renames = Object.fromEntries(
          Object.entries(current[droneId] ?? {}).map(([from, to]) => [from, to === oldName ? newName : to]),
        );
        if (!Object.values(renames).includes(newName)) renames[oldName] = newName;
        return { ...current, [droneId]: renames };
      });
    });
  }, []);
  /** Moves everything this client keeps under a chat's name, so open views stay warm across a rename. */
  const followChatRename = React.useCallback((droneId: string, oldName: string, newName: string) => {
    // First, so state keyed by the chat's ID is found under either name.
    renameChatId(droneId, oldName, newName);
    renameChatRuntimeCache(droneId, oldName, newName);
    rememberOptimisticChatRename(droneId, oldName, newName);
    moveChatClientState(droneId, oldName, newName);
  }, [rememberOptimisticChatRename]);
  const [highlightedDroneIds, setHighlightedDroneIds] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [optimisticDraftChatNamesByDrone, setOptimisticDraftChatNamesByDrone] =
    React.useState<Record<string, string[]>>({});
  const [optimisticallyHiddenDraftChatNamesByDrone, setOptimisticallyHiddenDraftChatNamesByDrone] =
    React.useState<Record<string, string[]>>({});
  const newDraftChatsRef = React.useRef(
    new Map<
      string,
      {
        droneId: string;
        chatName: string;
        wasActivated: boolean;
        submissionInFlight: boolean;
        /** Placed on the canvas: its card keeps it when left empty. */
        keepWhenLeft: boolean;
        /** A first message failed to publish and must not be lost. */
        publishFailed: boolean;
        serverCreated: boolean;
        abandoned: boolean;
        cleanupInFlight: boolean;
        cleanupComplete: boolean;
        creationPromise: Promise<boolean> | null;
      }
    >(),
  );
  const waitForDraftChatCreation = React.useCallback(
    async (droneId: string, chatName: string): Promise<boolean> => {
      const tracked = newDraftChatsRef.current.get(droneChatQueueKey(droneId, chatName));
      if (!tracked) return true;
      if (tracked.abandoned) return false;
      const created = tracked.creationPromise ? await tracked.creationPromise : true;
      return created && !tracked.abandoned;
    },
    [],
  );
  const highlightClearTimerRef = React.useRef<number | null>(null);
  const droneByIdRef = React.useRef<Record<string, DroneSummary>>({});
  const {
    polledDrones,
    drones,
    droneById,
    dronesError,
    dronesLoading,
    repos,
    reposError,
    reposLoading,
    registeredRepoPaths,
    registeredRepoPathSet,
    registryGroups,
    registryGroupNames,
    registryGroupCreatedAtByName,
    registryGroupIdByName,
    dronesFilteredByRepo,
    dronesFilteredByRepoIdSet,
    droneCountByRepoPath,
    groups,
  } = useDroneHubRegistryData({
    activeRepoPath,
    optimisticallyDeletedDrones,
    setOptimisticallyDeletedDrones,
    optimisticChatRenames,
    setActiveRepoPath,
    setChatHeaderRepoPath,
  });
  // A selected chat renamed anywhere stays selected under its new name.
  const selectedChat = currentChatName(selectedDrone, storedSelectedChat);
  React.useEffect(() => {
    if (selectedChat !== storedSelectedChat) setSelectedChat(selectedChat);
  }, [selectedChat, setSelectedChat, storedSelectedChat]);
  React.useLayoutEffect(() => {
    // Renamed anywhere (another device, an agent): what this client keeps under the old name follows.
    // A layout effect, so it lands before the panes' own effects see the new chat list (the canvas would
    // otherwise drop the old card, and its selection, before the rename reaches it).
    for (const batch of takeSeenChatRenames()) moveRenamedChatsClientState(batch);
  }, [drones]);
  React.useEffect(() => {
    // Deleted or trashed anywhere: the chat's home leaves the File Explorers and its files close.
    if (dronesLoading || drones.length === 0) return;
    closeGoneChatHomes(new Set(drones.flatMap((drone) => Object.values(drone.chatIds ?? {}))));
  }, [drones, dronesLoading]);
  React.useEffect(() => {
    setOptimisticChatRenames((current) => pruneOptimisticChatRenames(current, polledDrones));
  }, [polledDrones]);
  React.useEffect(() => {
    if (Object.keys(optimisticChatRenames).length === 0) return;
    // Like drone renames: never mask the hub's own view for long if its summary does not update.
    const timeoutId = window.setTimeout(() => setOptimisticChatRenames({}), OPTIMISTIC_DRONE_RENAME_TIMEOUT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [optimisticChatRenames]);
  React.useEffect(() => {
    setOptimisticallyRenamedDrones((current) => {
      let changed = false;
      const next = { ...current };
      for (const drone of polledDrones) {
        if (next[drone.id] && next[drone.id] === String(drone.name ?? '').trim()) {
          delete next[drone.id];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [polledDrones]);
  React.useEffect(() => {
    if (Object.keys(optimisticallyRenamedDrones).length === 0) return;
    // Avoid masking a later rename forever if registry updates are unavailable.
    const timeoutId = window.setTimeout(
      () => setOptimisticallyRenamedDrones({}),
      OPTIMISTIC_DRONE_RENAME_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timeoutId);
  }, [optimisticallyRenamedDrones]);
  // A deleted chat leaves the sidebar as soon as the Hub confirms, not when the next summary
  // stops listing it (until then its row shows the deleting spinner).
  const deletedChatAtByNodeId = useChatDeletionStore((state) => state.deletedAtByNodeId);
  const deletedChatNamesByDrone = React.useMemo(() => {
    const byDrone: Record<string, string[]> = {};
    for (const nodeId of Object.keys(deletedChatAtByNodeId)) {
      const ref = parseCanvasChatNodeId(nodeId);
      if (ref) (byDrone[ref.droneId] ??= []).push(ref.chatName);
    }
    return byDrone;
  }, [deletedChatAtByNodeId]);
  const sidebarDisplayDrones = React.useMemo(
    () =>
      drones.map((drone) => {
        const optimisticName = String(optimisticallyRenamedDrones[drone.id] ?? '').trim();
        const optimisticChatNames = optimisticDraftChatNamesByDrone[drone.id] ?? [];
        const hiddenChatNameSet = new Set([
          ...(optimisticallyHiddenDraftChatNamesByDrone[drone.id] ?? []),
          ...(deletedChatNamesByDrone[drone.id] ?? []),
        ]);
        if (!optimisticName && optimisticChatNames.length === 0 && hiddenChatNameSet.size === 0) {
          return drone;
        }
        const chats = Array.from(
          new Set([
            ...(drone.chats ?? []).filter((chatName) => !hiddenChatNameSet.has(chatName)),
            ...optimisticChatNames.filter((chatName) => !hiddenChatNameSet.has(chatName)),
          ]),
        );
        const draftChats = Object.fromEntries(
          Object.entries({
            ...(drone.draftChats ?? {}),
            ...Object.fromEntries(optimisticChatNames.map((chatName) => [chatName, true])),
          }).filter(([chatName]) => !hiddenChatNameSet.has(chatName)),
        );
        return {
          ...drone,
          ...(optimisticName && optimisticName !== drone.name ? { name: optimisticName } : {}),
          chats,
          draftChats,
        };
      }),
    [
      deletedChatNamesByDrone,
      drones,
      optimisticDraftChatNamesByDrone,
      optimisticallyHiddenDraftChatNamesByDrone,
      optimisticallyRenamedDrones,
    ],
  );
  const sidebarDisplayDroneById = React.useMemo(
    () => Object.fromEntries(sidebarDisplayDrones.map((drone) => [drone.id, drone])),
    [sidebarDisplayDrones],
  );
  React.useEffect(() => {
    droneByIdRef.current = sidebarDisplayDroneById;
  }, [sidebarDisplayDroneById]);
  // Selection also keeps hidden drones (workflow children, change request agents) that a link opened.
  const selectableDroneById = React.useMemo(
    () => ({ ...droneById, ...sidebarDisplayDroneById }),
    [droneById, sidebarDisplayDroneById],
  );
  React.useEffect(() => {
    setOptimisticDraftChatNamesByDrone((current) => {
      let changed = false;
      const next: Record<string, string[]> = {};
      for (const [droneId, chatNames] of Object.entries(current)) {
        const authoritativeChatNames = new Set(droneById[droneId]?.chats ?? []);
        const pending = chatNames.filter((chatName) => !authoritativeChatNames.has(chatName));
        if (pending.length !== chatNames.length) changed = true;
        if (pending.length > 0) next[droneId] = pending;
      }
      return changed ? next : current;
    });
  }, [droneById]);
  React.useEffect(() => {
    for (const [key, tracked] of newDraftChatsRef.current) {
      if (!tracked.abandoned || !tracked.cleanupComplete) continue;
      const authoritativeChatNames = droneById[tracked.droneId]?.chats ?? [];
      if (!authoritativeChatNames.includes(tracked.chatName)) {
        newDraftChatsRef.current.delete(key);
      }
    }
    setOptimisticallyHiddenDraftChatNamesByDrone((current) => {
      let changed = false;
      const next: Record<string, string[]> = {};
      for (const [droneId, chatNames] of Object.entries(current)) {
        const authoritativeChatNames = new Set(droneById[droneId]?.chats ?? []);
        const stillPresent = chatNames.filter((chatName) => {
          const tracked = newDraftChatsRef.current.get(droneChatQueueKey(droneId, chatName));
          return shouldRetainOptimisticallyHiddenDraftChat({
            abandoned: tracked?.abandoned === true,
            cleanupComplete: tracked?.cleanupComplete === true,
            authoritativeChatPresent: authoritativeChatNames.has(chatName),
          });
        });
        if (stillPresent.length !== chatNames.length) changed = true;
        if (stillPresent.length > 0) next[droneId] = stillPresent;
      }
      return changed ? next : current;
    });
  }, [droneById]);
  React.useEffect(() => {
    const authoritativeApprovals: Record<string, boolean> = {};
    for (const drone of drones) {
      for (const nodeId of approvalChatNodeIdsForDrone(drone)) {
        authoritativeApprovals[nodeId] = true;
      }
    }
    setApprovalRequiredByChatNodeId((current) => {
      const currentIds = Object.keys(current)
        .filter((nodeId) => current[nodeId])
        .sort();
      const authoritativeIds = Object.keys(authoritativeApprovals).sort();
      if (
        currentIds.length === authoritativeIds.length &&
        currentIds.every((nodeId, index) => nodeId === authoritativeIds[index])
      ) {
        return current;
      }
      return authoritativeApprovals;
    });
  }, [drones, setApprovalRequiredByChatNodeId]);
  const {
    creating,
    createRuntime,
    createPersistVolume,
    draftCreateOpen,
    draftCreateMode,
    draftCreateName,
    draftCreateGroup,
    draftCreateParentDroneId,
    draftAgentsMdLibraryFileId,
    draftAgentsMdOverrideEnabled,
    draftAgentsMdOverride,
    draftCreateError,
    draftCreating,
    draftAutoRenaming,
    draftNameSuggesting,
    draftSuggestedName,
    draftNameSuggestionError,
    setCreating,
    setCreateRuntime,
    setCreatePersistVolume,
    setDraftCreateOpen,
    setDraftCreateMode,
    setDraftCreateName,
    setDraftCreateGroup,
    setDraftCreateParentDroneId,
    setDraftAgentsMdLibraryFileId,
    setDraftAgentsMdOverrideEnabled,
    setDraftAgentsMdOverride,
    setDraftCreateError,
    setDraftCreating,
    setDraftAutoRenaming,
    setDraftNameSuggesting,
    setDraftSuggestedName,
    setDraftNameSuggestionError,
  } = useCreateDraftWorkflowState();
  const {
    files: agentsMdLibraryFiles,
    loading: agentsMdLibraryLoading,
    error: agentsMdLibraryError,
  } = useAgentsMdLibraryCatalog(requestJson, Boolean(draftChat));
  React.useEffect(() => {
    if (agentsMdLibraryLoading || agentsMdLibraryError) return;
    const availableIds = new Set(agentsMdLibraryFiles.map((file) => file.id));
    if (draftAgentsMdLibraryFileId && !availableIds.has(draftAgentsMdLibraryFileId)) {
      setDraftAgentsMdLibraryFileId('');
    }
  }, [
    agentsMdLibraryError,
    agentsMdLibraryFiles,
    agentsMdLibraryLoading,
    draftAgentsMdLibraryFileId,
    setDraftAgentsMdLibraryFileId,
  ]);
  const repoBranchOptionsByPath = useRepoBranchOptions({
    requestJson,
    repoPaths: [chatHeaderRepoPath],
  });
  const removeDeletedDronesFromClientState = React.useCallback(
    (droneIdsRaw: string[]) => {
      const droneIds = Array.from(
        new Set(droneIdsRaw.map((id) => String(id ?? '').trim()).filter(Boolean)),
      );
      if (droneIds.length === 0) return;
      const droneIdSet = new Set(droneIds);
      for (const droneId of droneIds) disposeDroneWorkspaceState(droneId);
      setSidebarChatOrderByDrone((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const droneId of droneIds) {
          if (!(droneId in next)) continue;
          delete next[droneId];
          changed = true;
        }
        return changed ? next : prev;
      });
      setSidebarDroneOrderByGroup((prev) => {
        let changed = false;
        const next: Record<string, string[]> = {};
        for (const [key, entries] of Object.entries(prev)) {
          const filtered = entries.filter((entry) => !droneIdSet.has(entry));
          if (filtered.length !== entries.length) changed = true;
          if (filtered.length > 0) next[key] = filtered;
        }
        return changed ? next : prev;
      });
      setSidebarNodeOrderByParent((prev) =>
        removeDroneIdsFromSidebarNodeOrderByParent(prev, droneIds),
      );

      const canvasState = useDroneCanvasStore.getState();
      const nodeIdsToRemove = Object.keys(canvasState.nodesByDroneId ?? {}).filter((nodeId) => {
        if (droneIdSet.has(nodeId)) return true;
        const ref = parseCanvasChatNodeId(nodeId);
        return Boolean(ref && droneIdSet.has(ref.droneId));
      });
      if (nodeIdsToRemove.length > 0) canvasState.removeNodes(nodeIdsToRemove);
      canvasState.removeDroneBoards(droneIds);
      forgetInTopics({ droneIds });
    },
    [setSidebarChatOrderByDrone, setSidebarDroneOrderByGroup, setSidebarNodeOrderByParent],
  );
  const {
    groupMoveError,
    setGroupMoveError,
    movingDroneGroups,
    deletingGroups,
    renamingGroups,
    createGroup: createSidebarGroup,
    renameGroup,
    deleteGroup,
    deleteDronesInGroup,
    moveDronesToGroup,
    createGroupAndMove,
  } = useGroupManagement({
    sidebarCommandQueue,
    activeRepoPath,
    groupIdByName: registryGroupIdByName,
    drones,
    polledDrones,
    optimisticallyDeletedDrones,
    setOptimisticallyDeletedDrones,
    setCollapsedGroups,
    setSidebarGroupOrder,
    setSidebarDroneOrderByGroup,
    setSidebarNodeOrderByParent,
    setHiddenSidebarGroups,
    selectedGroupMultiChat,
    setSelectedGroupMultiChat,
    onDronesDeleted: removeDeletedDronesFromClientState,
  });
  const {
    queuedPromptsByDroneChat,
    flushingQueuedKeysRef,
    enqueueQueuedPrompt,
    patchQueuedPrompt,
    removeQueuedPrompt,
    getQueuedPromptsForKey,
  } = useQueuedPromptsState();
  const draftNameSuggestSeqRef = React.useRef(0);
  const draftCreateNameRef = React.useRef<HTMLInputElement | null>(null);
  const selectionAnchorRef = React.useRef<string | null>(null);
  const {
    selectedDroneSet,
    orderedDroneIds,
    sidebarOptimisticDroneIdSet,
    sidebarDrones,
    uiDroneName,
    sidebarDronesFilteredByRepo,
    sidebarVisibleDrones,
    sidebarGroups,
    sidebarHiddenGroupCount,
    sidebarHasUngroupedGroup,
  } = useSidebarViewModel({
    selectedDroneIds,
    sidebarGroupingMode,
    collapsedGroups,
    deletingGroups,
    sidebarGroupOrder,
    sidebarDroneOrderByGroup,
    hiddenSidebarGroups: NO_HIDDEN_SIDEBAR_GROUPS,
    showHiddenSidebarGroups: true,
    drones: sidebarDisplayDrones,
    startupSeedByDrone,
    optimisticallyDeletedDrones,
    activeRepoPath,
    showRecentDronesOnly,
    registryGroupNames,
    registryGroupCreatedAtByName,
    registryGroupIdByName,
    registeredRepoPaths,
  });
  const draftSidebarPlaceholder = React.useMemo(() => {
    if (!draftChat) return null;
    if (String(draftChat.droneId ?? '').trim()) return null;
    return {
      name:
        String(draftChat.droneName ?? '').trim() ||
        allocateUntitledDisplayName(sidebarDrones.map((drone) => String(drone?.name ?? '').trim())),
      repoPath: String(chatHeaderRepoPath ?? '').trim(),
      group: String(draftCreateGroup ?? '').trim() || null,
      starting: Boolean(draftChat.prompt),
    };
  }, [chatHeaderRepoPath, draftChat, draftCreateGroup, sidebarDrones]);
  const droneNameById = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const drone of drones) {
      const id = String(drone?.id ?? '').trim();
      if (!id) continue;
      out[id] = uiDroneName(drone.name);
    }
    return out;
  }, [drones, uiDroneName]);
  const droneRepoById = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const drone of drones) {
      const id = String(drone?.id ?? '').trim();
      if (!id) continue;
      const repoPath = String(drone?.repoPath ?? '').trim();
      if (!repoPath) continue;
      const repoLabel = repoPath.split(/[\\/]/).filter(Boolean).pop() || repoPath;
      out[id] = repoLabel;
    }
    return out;
  }, [drones]);
  const fleetParentIdByDroneId = React.useMemo(() => {
    return buildFleetParentIdByDroneId(drones);
  }, [drones]);
  const fleetAssignedIdsByDroneId = React.useMemo(() => {
    return buildFleetAssignedIdsByDroneId(drones);
  }, [drones]);
  const validChatNodeIdSet = React.useMemo(() => {
    const out = new Set<string>();
    for (const drone of drones) {
      for (const nodeId of droneChatNodeIds(drone)) out.add(nodeId);
    }
    return out;
  }, [drones]);
  const sideChatNodeIdSet = React.useMemo(() => {
    const out = new Set<string>();
    for (const drone of drones) {
      for (const sideChat of drone.sideChats ?? []) {
        if (sideChat.presentation !== 'composer') continue;
        const nodeId = createCanvasChatNodeId(drone.id, sideChat.name);
        if (nodeId) out.add(nodeId);
      }
    }
    return out;
  }, [drones]);
  const markChatsUnread = React.useMemo(
    () =>
      (chatNodeIdsRaw: string[]): number => {
        const targetNodeIds: string[] = [];
        for (const raw of Array.isArray(chatNodeIdsRaw) ? chatNodeIdsRaw : []) {
          const nodeId = String(raw ?? '').trim();
          if (!nodeId || targetNodeIds.includes(nodeId) || !validChatNodeIdSet.has(nodeId))
            continue;
          targetNodeIds.push(nodeId);
        }
        if (targetNodeIds.length === 0) return 0;
        setUnreadAgentMessageByChatNodeId((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const nodeId of targetNodeIds) {
            if (next[nodeId]) continue;
            next[nodeId] = true;
            changed = true;
          }
          return changed ? next : prev;
        });
        return targetNodeIds.length;
      },
    [setUnreadAgentMessageByChatNodeId, validChatNodeIdSet],
  );
  const clearChatsUnread = React.useCallback(
    (chatNodeIdsRaw: string[]): number => {
      const targetNodeIds: string[] = [];
      for (const raw of Array.isArray(chatNodeIdsRaw) ? chatNodeIdsRaw : []) {
        const nodeId = String(raw ?? '').trim();
        if (!nodeId || targetNodeIds.includes(nodeId)) continue;
        targetNodeIds.push(nodeId);
      }
      if (targetNodeIds.length === 0) return 0;
      setUnreadAgentMessageByChatNodeId((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const nodeId of targetNodeIds) {
          if (!next[nodeId]) continue;
          delete next[nodeId];
          changed = true;
        }
        return changed ? next : prev;
      });
      return targetNodeIds.length;
    },
    [setUnreadAgentMessageByChatNodeId],
  );
  React.useEffect(() => {
    if (dronesLoading || dronesError) return;
    const next: Record<string, boolean> = {};
    for (const drone of drones) {
      for (const nodeId of unreadChatNodeIdsForDrone(drone)) {
        if (nodeId && (validChatNodeIdSet.has(nodeId) || sideChatNodeIdSet.has(nodeId))) next[nodeId] = true;
      }
    }
    for (const [nodeId, marker] of manuallyMarkedUnreadChatsRef.current) {
      if (marker.latestAgentRevision == null) continue;
      const chatRef = parseCanvasChatNodeId(nodeId);
      const readState = chatRef
        ? droneById[chatRef.droneId]?.chatReadStates?.[chatRef.chatName]
        : null;
      const reconciled = reconcileManualUnreadMarker(marker, readState);
      if (!reconciled) {
        manuallyMarkedUnreadChatsRef.current.delete(nodeId);
      } else if (reconciled !== marker) {
        manuallyMarkedUnreadChatsRef.current.set(nodeId, reconciled);
      }
    }
    setUnreadAgentMessageByChatNodeId((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((nodeId) => prev[nodeId] === true)
      ) {
        return prev;
      }
      return next;
    });
  }, [
    droneById,
    drones,
    dronesError,
    dronesLoading,
    setUnreadAgentMessageByChatNodeId,
    sideChatNodeIdSet,
    validChatNodeIdSet,
  ]);
  React.useEffect(() => {
    if (dronesLoading || dronesError) return;
    setLastAgentSnippetByChatNodeId((prev) => {
      const prevEntries = Object.entries(prev);
      if (prevEntries.length === 0) return prev;
      const next: Record<string, string> = {};
      let changed = false;
      for (const [nodeId, snippet] of prevEntries) {
        if (!snippet || !validChatNodeIdSet.has(nodeId)) {
          changed = true;
          continue;
        }
        next[nodeId] = snippet;
      }
      return changed ? next : prev;
    });
  }, [dronesError, dronesLoading, setLastAgentSnippetByChatNodeId, validChatNodeIdSet]);
  const sidebarSelectableDroneIdSet = React.useMemo(() => {
    const selectableIds = new Set(sidebarDronesFilteredByRepo.map((drone) => drone.id));
    const availableDroneIds = new Set(drones.map((drone) => drone.id));
    for (const droneId of pinnedDroneIds) {
      if (availableDroneIds.has(droneId)) selectableIds.add(droneId);
    }
    return selectableIds;
  }, [drones, pinnedDroneIds, sidebarDronesFilteredByRepo]);

  /* ── Layout state ── */
  const {
    requestRightPanelTab,
    rightPanelTab,
    setRightPanelTab,
    rightPanelOpenRequestSeq,
    visibleToolTabsByDrone,
    setVisibleToolTabsForDrone,
  } = useWorkspaceTools();
  const headerOverflowRef = React.useRef<HTMLDivElement | null>(null);
  const preferredSelectedDroneRef = React.useRef<string | null>(null);
  const preferredSelectedDroneHoldUntilRef = React.useRef<number>(0);
  const shellTerminalPrewarmReadyRef = React.useRef<Set<string>>(new Set());
  const shellTerminalPrewarmInFlightRef = React.useRef<Set<string>>(new Set());
  const lastSyncedCanvasRepoContextRef = React.useRef<string>('');
  const previousUnreadChatNodeIdSetRef = React.useRef<Set<string>>(new Set());
  const manuallyMarkedUnreadChatsRef = React.useRef<Map<string, ManualUnreadMarker>>(new Map());
  const readAcknowledgementsInFlightRef = React.useRef<Set<string>>(new Set());
  const [chatOpenRequestRevision, setChatOpenRequestRevision] = React.useState(0);
  const droneIdentityByNameRef = React.useRef<Record<string, string>>({});
  const llmSettingsState = useLlmSettings(requestJson);
  const {
    uiPreferencesReady,
    reloadUiPreferences,
    reloadPinnedDrones,
    setDronePinned,
    setDronesPinned,
    moveSidebar,
  } = useUiPreferencesSettings({ requestJson, sidebarCommandQueue });
  const selectedDronePinShortcutBusyRef = React.useRef(false);
  const renderedSidebarNodeTreeRef = React.useRef<SidebarNodeTreeModel | null>(null);
  const setRenderedSidebarNodeTree = React.useCallback((nodeTree: SidebarNodeTreeModel | null) => {
    renderedSidebarNodeTreeRef.current = nodeTree;
  }, []);
  const deleteActionSettingsState = useDeleteActionSettings(requestJson, {
    trashEnabled: appView === 'settings' && settingsActiveTab === 'trash',
  });
  const setupStatusState = useSetupStatus(requestJson);
  const { llmSettings } = llmSettingsState;

  React.useEffect(() => {
    let cancelled = false;
    void requestJson<ProfileSettingsResponse>('/api/settings/profiles')
      .then((data) => {
        if (cancelled) return;
        const serverProfile = data.activeProfile ?? null;
        if (serverProfile === activeProfileStorageId()) return;
        persistProfileStorageIdOverride(serverProfile);
        if (typeof window !== 'undefined') window.location.reload();
      })
      .catch(() => {
        // ignore; the settings hook surfaces fetch errors when needed
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const hubLogsState = useHubLogs({
    enabled: appView === 'settings' && settingsActiveTab === 'system',
    requestJson,
    copyText,
    tailLines: HUB_LOGS_TAIL_LINES,
    maxBytes: HUB_LOGS_MAX_BYTES,
  });
  const {
    chatInfo,
    chatInfoError,
    setChatInfoError,
    loadingChatInfo,
    chatModels,
    chatModelsError,
    loadingChatModels,
    chatModelsStale,
    setChatAgent,
    setChatModelSettings,
    setChatAgentPermissionMode,
    setChatApprovalPolicy,
    setDockerSnapshotAfterAgentMessageEnabled,
    setChatSubagentsEnabled,
    handleSetAgentFailure,
    resolveChatInfoFromState,
    rejectChatInfoFromState,
  } = useChatConfigState({
    selectedDrone,
    selectedChat,
    droneById,
    requestJson,
    beforeConfigMutation: waitForDraftChatCreation,
  });
  const chatUiModeRef = React.useRef<'transcript' | 'cli'>('transcript');

  React.useEffect(() => {
    const ids = droneIdentityByNameRef.current;
    for (const d of drones) {
      const name = String(d?.name ?? '').trim();
      if (!name) continue;
      if (!ids[name]) ids[name] = makeId();
    }
  }, [drones]);

  React.useEffect(() => {
    const valid = new Set<string>([
      ...BUILTIN_AGENT_OPTIONS.map((o) => o.key),
      ...customAgents.map((a) => `custom:${a.id}`),
    ]);
    if (!valid.has(spawnAgentKey)) setSpawnAgentKey('builtin:cursor');
  }, [customAgents, spawnAgentKey]);

  React.useEffect(() => {
    if (createRuntime === 'host' && spawnAgentKey.startsWith('custom:')) {
      setSpawnAgentKey('builtin:cursor');
    }
  }, [createRuntime, spawnAgentKey, setSpawnAgentKey]);

  const resolveAgentKeyToConfig = React.useCallback(
    (key: string): ChatAgentConfig => {
      const k = String(key ?? '').trim();
      const builtin = BUILTIN_AGENT_OPTIONS.find((o) => o.key === k);
      if (builtin) return builtin.agent;
      if (k.startsWith('custom:')) {
        const id = k.slice('custom:'.length);
        const local = customAgents.find((a) => a.id === id) ?? null;
        if (local)
          return { kind: 'custom', id: local.id, label: local.label, command: local.command };
      }
      // Fallback if a saved custom agent no longer exists locally.
      return { kind: 'builtin', id: 'cursor' };
    },
    [customAgents],
  );

  const spawnAgentConfig = React.useMemo(
    () => resolveAgentKeyToConfig(spawnAgentKey),
    [resolveAgentKeyToConfig, spawnAgentKey],
  );
  const spawnAgentIsCodex = spawnAgentConfig.kind === 'builtin' && spawnAgentConfig.id === 'codex';
  const spawnModelValue = React.useMemo(() => {
    const value = String(spawnModel ?? '').trim();
    return value || null;
  }, [spawnModel]);
  const spawnModelForSeed = spawnAgentConfig.kind !== 'custom' ? spawnModelValue : null;
  const spawnReasoningForSeed = chatAgentSupportsReasoning(spawnAgentConfig)
    ? String(spawnReasoning ?? '').trim() || null
    : null;
  const spawnAgentReadOnlySupported =
    spawnAgentConfig.kind === 'native' ||
    (spawnAgentConfig.kind === 'builtin' &&
      (spawnAgentConfig.id === 'codex' || spawnAgentConfig.id === 'blip'));
  const spawnAgentApprovalSupported =
    spawnAgentConfig.kind === 'native' ||
    (spawnAgentConfig.kind === 'builtin' && spawnAgentConfig.id === 'codex');
  React.useEffect(() => {
    if (!spawnAgentReadOnlySupported && spawnAgentPermissionMode !== 'execute') {
      setSpawnAgentPermissionMode('execute');
    }
  }, [spawnAgentPermissionMode, spawnAgentReadOnlySupported]);
  React.useEffect(() => {
    if (!spawnAgentApprovalSupported) setSpawnApprovalPolicy('ask');
    else if (!spawnAgentIsCodex && spawnApprovalPolicy === 'auto')
      setSpawnApprovalPolicy('ask');
  }, [spawnAgentApprovalSupported, spawnAgentIsCodex, spawnApprovalPolicy]);

  const rememberStartupSeed = React.useCallback(
    (
      drones: Array<{ id: string; name: string }>,
      opts: {
        runtime?: 'container' | 'host';
        draft?: boolean;
        agent: ChatAgentConfig | null;
        model?: string | null;
        reasoning?: string | null;
        agentPermissionMode?: AgentPermissionMode;
        approvalPolicy?: AgentApprovalPolicy;
        prompt: string;
        chatName?: string;
        group?: string | null;
        repoPath?: string | null;
        at?: string | null;
      },
    ) => {
      const unique = new Map<string, string>();
      for (const d of drones) {
        const id = String(d?.id ?? '').trim();
        const name = String(d?.name ?? '').trim();
        if (!id) continue;
        if (!unique.has(id)) unique.set(id, name || id);
      }
      if (unique.size === 0) return;
      const prompt = String(opts.prompt ?? '').trim();
      const chatName = String(opts.chatName ?? 'default').trim() || 'default';
      const runtime = opts.runtime === 'host' ? 'host' : 'container';
      const model = String(opts.model ?? '').trim() || null;
      const reasoning =
        String(opts.reasoning ?? '')
          .trim()
          .toLowerCase() || null;
      const agentPermissionMode: AgentPermissionMode =
        opts.agentPermissionMode === 'read' || opts.agentPermissionMode === 'write'
          ? opts.agentPermissionMode
          : 'execute';
      const approvalPolicy: AgentApprovalPolicy =
        opts.approvalPolicy === 'auto' || opts.approvalPolicy === 'none'
          ? opts.approvalPolicy
          : 'ask';
      const group = String(opts.group ?? '').trim() || null;
      const repoPath = String(opts.repoPath ?? '').trim() || null;
      if (
        !prompt &&
        !opts.agent &&
        !model &&
        agentPermissionMode === 'execute' &&
        approvalPolicy === 'ask'
      )
        return;
      const submittedAt = String(opts.at ?? '').trim();
      const at = Number.isFinite(Date.parse(submittedAt)) ? submittedAt : new Date().toISOString();
      setStartupSeedByDrone((prev) => {
        const next = { ...prev };
        for (const [id, droneName] of unique.entries()) {
          next[id] = {
            droneName,
            runtime,
            draft: opts.draft === true,
            chatName,
            agent: opts.agent ?? null,
            model,
            reasoning,
            agentPermissionMode,
            approvalPolicy,
            prompt,
            group,
            repoPath,
            at,
          };
        }
        return next;
      });
    },
    [],
  );

  const terminalMenuRef = React.useRef<HTMLDivElement | null>(null);

  const showNameSuggestionFailureToast = React.useCallback((error: unknown) => {
    const msg = String(error instanceof Error ? error.message : (error ?? '')).trim();
    const id = makeId();
    setNameSuggestToast({
      id,
      title: 'Name suggestion failed',
      message: msg || 'Name suggestion failed.',
    });
    window.setTimeout(() => {
      setNameSuggestToast((cur) => (cur?.id === id ? null : cur));
    }, 6000);
  }, []);

  const showShortcutToast = React.useCallback(
    (
      message: string,
      title: string,
      tone: 'success' | 'error' = 'error',
      opts: { voiceActive?: boolean; voiceLevel?: number; autoDismissMs?: number | null } = {},
    ) => {
      const text = String(message ?? '').trim();
      if (!text) return null;
      const id = makeId();
      setNameSuggestToast({
        id,
        title,
        message: text,
        tone,
        voiceActive: opts.voiceActive,
        voiceLevel: opts.voiceLevel,
      });
      if (opts.autoDismissMs !== null) {
        window.setTimeout(() => {
          setNameSuggestToast((current) => (current?.id === id ? null : current));
        }, opts.autoDismissMs ?? 5000);
      }
      return id;
    },
    [setNameSuggestToast],
  );
  const { toggleVoiceClipboardRecording } = useVoiceClipboardRecorder({
    showToast: showShortcutToast,
  });
  const {
    droneOperations,
    renameDroneTarget,
    deleteDrone: deleteDroneBase,
    closeRenameDrone,
    clearRenameDroneError,
    confirmRenameDrone,
    setDroneBaseImage,
    startDroneContainer,
    reparentDronesToParent,
    renameDroneTo,
    suggestAndRenameDraftDrone,
  } = useDroneMutationActions({
    drones,
    deleteMode: deleteActionSettingsState.deleteSettings?.deleteAction.mode ?? 'permanent',
    requestJson,
    optimisticallyDeletedDrones,
    setOptimisticallyDeletedDrones,
    setStartupSeedByDrone,
    setOptimisticallyRenamedDrones,
    onNameSuggestionFailure: showNameSuggestionFailureToast,
  });
  const deleteDrone = React.useCallback(
    async (
      droneIdRaw: string,
      opts?: { confirmed?: boolean; showAlert?: boolean; batched?: boolean },
    ): Promise<boolean> => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return false;
      const deleted = await deleteDroneBase(droneId, opts);
      if (!deleted) return false;
      // A batch cleans up once, for all of its drones, when it is done.
      if (!opts?.batched) removeDeletedDronesFromClientState([droneId]);
      return true;
    },
    [deleteDroneBase, removeDeletedDronesFromClientState],
  );
  const [droneDeleteConfirm, setDroneDeleteConfirmState] =
    React.useState<DroneDeleteConfirmState | null>(null);
  const [droneDeleteConfirmError, setDroneDeleteConfirmError] = React.useState<string | null>(null);
  const [droneDeleteOperationModeById, setDroneDeleteOperationModeById] = React.useState<
    Record<string, DroneDeleteMode>
  >({});
  const droneDeleteOperationModeByIdRef = React.useRef<Record<string, DroneDeleteMode>>({});
  const droneDeleteConfirmRef = React.useRef<DroneDeleteConfirmState | null>(null);
  const droneDeleteConfirmLaunchRef = React.useRef(false);
  const setDroneDeleteConfirm = React.useCallback((next: DroneDeleteConfirmState | null) => {
    droneDeleteConfirmRef.current = next;
    if (next) droneDeleteConfirmLaunchRef.current = false;
    setDroneDeleteConfirmState(next);
  }, []);
  const markDroneDeleteOperations = React.useCallback(
    (droneIds: string[], mode: DroneDeleteMode) => {
      const next = { ...droneDeleteOperationModeByIdRef.current };
      let changed = false;
      for (const droneId of droneIds) {
        if (!droneId || next[droneId] === mode) continue;
        next[droneId] = mode;
        changed = true;
      }
      if (!changed) return;
      droneDeleteOperationModeByIdRef.current = next;
      setDroneDeleteOperationModeById(next);
    },
    [],
  );
  const clearDroneDeleteOperations = React.useCallback((droneIds: string[]) => {
    const next = { ...droneDeleteOperationModeByIdRef.current };
    let changed = false;
    for (const droneId of droneIds) {
      if (!(droneId in next)) continue;
      delete next[droneId];
      changed = true;
    }
    if (!changed) return;
    droneDeleteOperationModeByIdRef.current = next;
    setDroneDeleteOperationModeById(next);
  }, []);
  React.useEffect(() => {
    const ids = Object.keys(droneDeleteOperationModeById);
    if (ids.length === 0) return;
    if (ids.some((id) => isDroneOperation(droneOperations, id, 'delete'))) return;
    droneDeleteOperationModeByIdRef.current = {};
    setDroneDeleteOperationModeById({});
  }, [droneDeleteOperationModeById, droneOperations]);
  const resolveDeleteDroneRows = React.useCallback(
    (droneIdsRaw: string[]): DroneDeleteConfirmModalDrone[] => {
      const seen = new Set<string>();
      const rows: DroneDeleteConfirmModalDrone[] = [];
      for (const rawId of droneIdsRaw) {
        const id = String(rawId ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const drone = droneById[id] ?? null;
        if (!drone) continue;
        if (
          isDroneOperation(droneOperations, id, 'delete') ||
          droneDeleteOperationModeById[id] ||
          droneDeleteOperationModeByIdRef.current[id] ||
          optimisticallyDeletedDrones[id]
        ) {
          continue;
        }
        rows.push({
          id,
          label: uiDroneName(drone.name) || id,
        });
      }
      return rows;
    },
    [
      droneOperations,
      droneById,
      droneDeleteOperationModeById,
      optimisticallyDeletedDrones,
      uiDroneName,
    ],
  );
  const runConfirmedDroneDelete = React.useCallback(
    async (rows: DroneDeleteConfirmModalDrone[]): Promise<boolean> => {
      const targets = rows.filter((row) => String(row.id ?? '').trim());
      if (targets.length === 0) return false;
      const targetIds = targets.map((row) => String(row.id ?? '').trim()).filter(Boolean);
      const operationMode =
        deleteActionSettingsState.deleteSettings?.deleteAction.mode === 'trash'
          ? 'trash'
          : 'permanent';
      markDroneDeleteOperations(targetIds, operationMode);
      const results: Array<{ row: DroneDeleteConfirmModalDrone; deleted: boolean }> = new Array(
        targets.length,
      );
      let nextIndex = 0;
      const workerCount = Math.min(DRONE_DELETE_CONCURRENCY, targets.length);
      const runWorker = async (): Promise<void> => {
        while (nextIndex < targets.length) {
          const index = nextIndex;
          nextIndex += 1;
          const row = targets[index]!;
          let deleted = false;
          try {
            deleted = await deleteDrone(row.id, { confirmed: true, showAlert: false, batched: targets.length > 1 });
          } catch (error) {
            console.error('[DroneHub] confirmed drone delete failed unexpectedly', {
              id: row.id,
              error,
            });
          }
          results[index] = {
            row,
            deleted,
          };
        }
      };
      try {
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
      } finally {
        clearDroneDeleteOperations(targetIds);
        if (targets.length > 1) {
          removeDeletedDronesFromClientState(results.filter((result) => result?.deleted).map((result) => result.row.id));
        }
      }
      const completedResults = results.filter(
        (result): result is { row: DroneDeleteConfirmModalDrone; deleted: boolean } =>
          Boolean(result),
      );
      const deletedAny = completedResults.some((result) => result.deleted);
      const failedRows = completedResults
        .filter((result) => !result.deleted)
        .map((result) => result.row);
      if (failedRows.length > 0) {
        const failedLabels = failedRows.map((row) => row.label || row.id);
        const preview = failedLabels.slice(0, 4).join(', ');
        const suffix = failedLabels.length > 4 ? `, and ${failedLabels.length - 4} more` : '';
        const action =
          deleteActionSettingsState.deleteSettings?.deleteAction.mode === 'trash'
            ? 'trash'
            : 'delete';
        const message = `Could not ${action} ${preview}${suffix}.`;
        if (droneDeleteConfirmRef.current && droneDeleteConfirmRef.current.drones.length > 0) {
          showShortcutToast(
            message,
            action === 'trash' ? 'Trash failed' : 'Delete failed',
            'error',
          );
        } else {
          setDroneDeleteConfirmError(message);
          setDroneDeleteConfirm({ drones: failedRows });
        }
        return false;
      }
      return deletedAny;
    },
    [
      clearDroneDeleteOperations,
      deleteActionSettingsState.deleteSettings?.deleteAction.mode,
      deleteDrone,
      markDroneDeleteOperations,
      removeDeletedDronesFromClientState,
      setDroneDeleteConfirm,
      showShortcutToast,
    ],
  );
  const requestDeleteDrones = React.useCallback(
    (droneIdsRaw: string[]): boolean => {
      const requestedIds = Array.from(
        new Set(droneIdsRaw.map((id) => String(id ?? '').trim()).filter(Boolean)),
      );
      const rows = resolveDeleteDroneRows(droneIdsRaw);
      if (rows.length === 0) {
        if (requestedIds.length > 0) {
          console.warn('[DroneHub] sidebar drone delete request ignored', {
            requestedIds,
            selectedDrone,
            selectedDroneIds,
            reasonsByDroneId: Object.fromEntries(
              requestedIds.map((id) => [
                id,
                {
                  exists: Boolean(droneById[id]),
                  deleting: isDroneOperation(droneOperations, id, 'delete'),
                  deleteOperationMode:
                    droneDeleteOperationModeById[id] ??
                    droneDeleteOperationModeByIdRef.current[id] ??
                    null,
                  optimisticallyDeleted: Boolean(optimisticallyDeletedDrones[id]),
                },
              ]),
            ),
          });
          showShortcutToast(
            requestedIds.length === 1
              ? 'That drone is already being removed or is no longer available.'
              : 'Those drones are already being removed or are no longer available.',
            'Nothing to delete',
            'error',
          );
        }
        return false;
      }
      setDroneDeleteConfirmError(null);
      setDroneDeleteConfirm({ drones: rows });
      return true;
    },
    [
      droneOperations,
      droneById,
      droneDeleteOperationModeById,
      resolveDeleteDroneRows,
      setDroneDeleteConfirm,
      showShortcutToast,
      selectedDrone,
      selectedDroneIds,
      optimisticallyDeletedDrones,
    ],
  );
  const requestDeleteDrone = React.useCallback(
    (droneId: string): void => {
      requestDeleteDrones(
        resolveDroneDeleteTargetIds({ droneId, selectedDrone, selectedDroneIds }),
      );
    },
    [requestDeleteDrones, selectedDrone, selectedDroneIds],
  );
  const requestDeleteSelectedDrones = React.useCallback((): boolean => {
    return requestDeleteDrones(resolveDroneDeleteTargetIds({ selectedDrone, selectedDroneIds }));
  }, [requestDeleteDrones, selectedDrone, selectedDroneIds]);
  const closeDroneDeleteConfirm = React.useCallback(() => {
    setDroneDeleteConfirm(null);
    setDroneDeleteConfirmError(null);
  }, [setDroneDeleteConfirm]);
  const confirmDroneDelete = React.useCallback(() => {
    if (!droneDeleteConfirm || droneDeleteConfirmLaunchRef.current) return;
    const rows = droneDeleteConfirm.drones;
    droneDeleteConfirmLaunchRef.current = true;
    setDroneDeleteConfirmError(null);
    setDroneDeleteConfirm(null);
    void runConfirmedDroneDelete(rows);
  }, [droneDeleteConfirm, runConfirmedDroneDelete, setDroneDeleteConfirm]);

  const normalizeCreateRepoPath = React.useCallback(
    (candidate: string): string => {
      const p = String(candidate ?? '').trim();
      if (!p) return '';
      return registeredRepoPathSet.has(p) ? p : '';
    },
    [registeredRepoPathSet],
  );
  const activeSpawnContextRepoPath = React.useMemo(
    () => normalizeCreateRepoPath(chatHeaderRepoPath),
    [chatHeaderRepoPath, normalizeCreateRepoPath],
  );
  React.useEffect(() => {
    if (spawnContextRepoPath === activeSpawnContextRepoPath) return;
    setSpawnContextRepoPath(activeSpawnContextRepoPath);
  }, [activeSpawnContextRepoPath, setSpawnContextRepoPath, spawnContextRepoPath]);

  const suggestCloneName = React.useCallback(
    (sourceName: string) => {
      const base = `${sourceName}-copy`;
      const taken = new Set(drones.map((d) => d.name.toLowerCase()));
      if (!taken.has(base.toLowerCase())) return base;
      let i = 2;
      while (taken.has(`${base}-${i}`.toLowerCase())) i += 1;
      return `${base}-${i}`;
    },
    [drones],
  );

  const { openDraftChatComposer: openDraftChatComposerBase } = useWorkspaceNavigationActions({
    activeRepoPath,
    normalizeCreateRepoPath,
    selectionAnchorRef,
    preferredSelectedDroneRef,
    preferredSelectedDroneHoldUntilRef,
    setAppView,
    setDraftChat,
    setDraftCreateOpen,
    setDraftCreateMode,
    setDraftCreateName,
    setDraftCreateGroup,
    setDraftCreateParentDroneId,
    setDraftAgentsMdLibraryFileId,
    setDraftAgentsMdOverrideEnabled,
    setDraftAgentsMdOverride,
    setDraftCreateError,
    setDraftCreating,
    setDraftAutoRenaming,
    setDraftNameSuggestionError,
    setDraftNameSuggesting,
    setCreateRuntime,
    setCreatePersistVolume,
    setChatHeaderRepoPath,
    setHomeOpen,
    setSelectedDrone,
    setSelectedDroneIds,
    setSelectedChat,
    resetDraftNameSuggestSeq: () => {
      draftNameSuggestSeqRef.current = 0;
    },
  });

  const closeDraftCreateSurface = React.useCallback(() => {
    setDraftChat(null);
    setDraftCreateOpen(false);
    setDraftAgentsMdLibraryFileId('');
    setDraftAgentsMdOverrideEnabled(false);
    setDraftAgentsMdOverride('');
    setDraftCreateError(null);
  }, [
    setDraftAgentsMdOverride,
    setDraftAgentsMdOverrideEnabled,
    setDraftAgentsMdLibraryFileId,
    setDraftChat,
    setDraftCreateError,
    setDraftCreateOpen,
  ]);
  const resetSidebarDroneSelection = React.useCallback(() => {
    setSelectedDrone(null);
    setSelectedDroneIds([]);
    selectionAnchorRef.current = null;
    preferredSelectedDroneRef.current = null;
    preferredSelectedDroneHoldUntilRef.current = 0;
    setSelectedChat('default');
  }, [
    preferredSelectedDroneHoldUntilRef,
    preferredSelectedDroneRef,
    selectionAnchorRef,
    setSelectedChat,
    setSelectedDrone,
    setSelectedDroneIds,
  ]);
  const openHome = React.useCallback(() => {
    setAppView('workspace');
    closeDraftCreateSurface();
    setHomeOpen(true);
    setSelectedGroupMultiChat(null);
    resetSidebarDroneSelection();
  }, [
    closeDraftCreateSurface,
    preferredSelectedDroneHoldUntilRef,
    preferredSelectedDroneRef,
    resetSidebarDroneSelection,
    selectionAnchorRef,
    setAppView,
    setDraftChat,
    setDraftCreateError,
    setDraftCreateOpen,
    setHomeOpen,
    setSelectedChat,
    setSelectedDrone,
    setSelectedDroneIds,
    setSelectedGroupMultiChat,
  ]);

  const openGroupMultiChat = React.useCallback(
    (groupRaw: string) => {
      const group = String(groupRaw ?? '').trim();
      if (!group) return;
      setAppView('workspace');
      setDraftChat(null);
      setDraftCreateOpen(false);
      setDraftCreateError(null);
      setHomeOpen(false);
      setSelectedGroupMultiChat(group);
    },
    [
      setAppView,
      setDraftChat,
      setDraftCreateError,
      setDraftCreateOpen,
      setHomeOpen,
      setSelectedGroupMultiChat,
    ],
  );
  const openSidebarVisibleMultiChat = React.useCallback(() => {
    if (sidebarVisibleDrones.length === 0) return;
    setAppView('workspace');
    setDraftChat(null);
    setDraftCreateOpen(false);
    setDraftCreateError(null);
    setHomeOpen(false);
    setSelectedGroupMultiChat(SIDEBAR_VISIBLE_MULTI_CHAT_GROUP);
  }, [
    setAppView,
    setDraftChat,
    setDraftCreateError,
    setDraftCreateOpen,
    setHomeOpen,
    setSelectedGroupMultiChat,
    sidebarVisibleDrones.length,
  ]);

  const terminalOptions = React.useMemo(
    () => [
      { id: 'auto', label: 'Auto' },
      { id: 'osascript', label: 'Terminal.app (macOS)' },
      { id: 'wt', label: 'Windows Terminal' },
      { id: 'powershell.exe', label: 'PowerShell (Windows)' },
      { id: 'pwsh', label: 'PowerShell Core' },
      { id: 'kitty', label: 'kitty' },
      { id: 'gnome-terminal', label: 'gnome-terminal' },
      { id: 'x-terminal-emulator', label: 'system default' },
      { id: 'xterm', label: 'xterm' },
      { id: 'konsole', label: 'konsole' },
      { id: 'alacritty', label: 'alacritty' },
    ],
    [],
  );

  const terminalLabel =
    terminalOptions.find((o) => o.id === terminalEmulator)?.label ??
    (terminalEmulator === 'auto' ? 'Auto' : terminalEmulator);

  const outputScrollRef = React.useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = React.useRef(true);
  const prevOutputLenRef = React.useRef(0);

  const updatePinned = React.useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    const pinned = gap < 80;
    pinnedToBottomRef.current = pinned;
    setPinnedToBottom(pinned);
  }, []);

  const scrollChatToBottom = React.useCallback(() => {
    // Force-follow on selection change so newly loaded content lands at the bottom.
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    prevOutputLenRef.current = -1;
    let triesRemaining = 4;
    const attempt = () => {
      requestAnimationFrame(() => {
        let didScroll = false;
        const el = outputScrollRef.current;
        if (el) {
          el.scrollTop = el.scrollHeight;
          updatePinned(el);
          didScroll = true;
        }
        if (!didScroll && triesRemaining > 0) {
          triesRemaining -= 1;
          attempt();
        }
      });
    };
    attempt();
  }, [updatePinned]);

  const resetGroupDndState = React.useCallback(() => {}, []);
  const prepareSidebarDroneDragStart = React.useCallback(
    (droneIdRaw: string, draggedDroneIdsRaw?: readonly string[]) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      setGroupMoveError(null);
      if (!draggedDroneIdsRaw) {
        if (!selectedDroneSet.has(droneId)) {
          setSelectedDroneIds([droneId]);
          selectionAnchorRef.current = droneId;
        }
        return;
      }
      const draggedDroneIds = Array.from(
        new Set(draggedDroneIdsRaw.map((id) => String(id ?? '').trim()).filter(Boolean)),
      );
      setSelectedDroneIds((current) =>
        current.length === draggedDroneIds.length &&
        current.every((id, index) => id === draggedDroneIds[index])
          ? current
          : draggedDroneIds,
      );
      if (!selectedDroneSet.has(droneId) || draggedDroneIds.length === 1) {
        selectionAnchorRef.current = droneId;
      }
    },
    [selectedDroneSet, selectionAnchorRef, setGroupMoveError, setSelectedDroneIds],
  );
  // A chat opened explicitly (a Topic's agent, a channel author) stays open even when its drone is in another repo
  // than the sidebar shows, as a pinned drone does; the repo view is left as it is.
  const [explicitlyOpenedDroneId, setExplicitlyOpenedDroneId] = React.useState<string | null>(null);
  const retainedSelectionDroneIds = React.useMemo(
    () => (explicitlyOpenedDroneId && !pinnedDroneIds.includes(explicitlyOpenedDroneId) ? [...pinnedDroneIds, explicitlyOpenedDroneId] : pinnedDroneIds),
    [explicitlyOpenedDroneId, pinnedDroneIds],
  );
  const {
    selectDroneCard: selectDroneCardBase,
    selectDroneChat: selectDroneChatBase,
    setDroneSelectionFromSidebarFolder,
  } = useDroneSelectionState({
    orderedDroneIds,
    selectedDrone,
    selectedDroneIds,
    selectedChat,
    activeRepoPath,
    homeOpen,
    draftChat,
    droneById: selectableDroneById,
    dronesReady: !dronesLoading && !dronesError,
    dronesFilteredByRepoIdSet,
    visibleDronesFilteredByRepo: sidebarDronesFilteredByRepo,
    retainedDroneIds: retainedSelectionDroneIds,
    startupSeedByDrone,
    selectionAnchorRef,
    preferredSelectedDroneRef,
    preferredSelectedDroneHoldUntilRef,
    scrollChatToBottom,
    resetGroupDndState,
    setGroupMoveError,
    setAppView,
    setHomeOpen,
    setDraftChat,
    setDraftCreateOpen,
    setDraftCreateError,
    setSelectedDrone,
    setSelectedDroneIds,
    setSelectedGroupMultiChat,
    setSelectedChat,
  });
  const selectDroneCard = React.useCallback(
    (droneIdRaw: string, opts?: DroneSelectionClickOptions) => {
      if (!opts?.toggle && !opts?.range) {
        setSelectedGroupMultiChat(null);
        // Opening a drone shows its chat, not a channel or messages left over from before.
        closeMainPaneView();
      }
      selectDroneCardBase(droneIdRaw, opts);
      if (!opts?.toggle && !opts?.range) {
        setChatOpenRequestRevision((revision) => revision + 1);
      }
    },
    [selectDroneCardBase, setSelectedGroupMultiChat],
  );
  const selectDroneChat = React.useCallback(
    (droneIdRaw: string, chatNameRaw: string) => {
      // A chat opens where the Topic page (or a channel opened in the chat's place) was.
      closeTopicPage();
      closeMainPaneView();
      setExplicitlyOpenedDroneId(String(droneIdRaw ?? '').trim() || null);
      selectDroneChatBase(droneIdRaw, chatNameRaw);
      setChatOpenRequestRevision((revision) => revision + 1);
    },
    [selectDroneChatBase],
  );
  React.useEffect(() => {
    if (!selectedDrone) return;
    markChatLoadSelectionCommitted({
      droneId: selectedDrone,
      chatName: selectedChat || 'default',
    });
  }, [selectedChat, selectedDrone]);
  const {
    cloneDrone,
    cloneDroneWithoutSelection,
    createDroneFromDraft,
    queueDraftPromptDuringCreate,
    startDraftPrompt,
  } = useDroneCreationActions({
    drones,
    creating,
    repoBranchSource,
    repoCreateRemoteBranch,
    createRuntime,
    createPersistVolume,
    spawnAgentKey,
    spawnModelForSeed,
    spawnReasoningForSeed,
    spawnAgentPermissionMode,
    spawnApprovalPolicy,
    draftChat,
    draftCreateMode,
    draftCreateName,
    draftCreateGroup,
    draftCreateParentDroneId,
    draftAgentsMdLibraryFileId,
    draftAgentsMdOverrideEnabled,
    draftAgentsMdOverride,
    draftCreateRepoPath: chatHeaderRepoPath,
    startupSeedMissingGraceMs: STARTUP_SEED_MISSING_GRACE_MS,
    suggestCloneName,
    resolveAgentKeyToConfig,
    enqueueQueuedPrompt,
    requestJson,
    suggestAndRenameDraftDrone,
    rememberStartupSeed,
    rememberSeenModels,
    rememberNewDronePreferences: saveDesktopNewDronePreferences,
    setStartupSeedByDrone,
    setCreating,
    setCreateRuntime,
    setCreatePersistVolume,
    setDraftChat,
    setDraftCreateError,
    setDraftCreateName,
    setDraftCreateGroup,
    setDraftCreateParentDroneId,
    setDraftAgentsMdLibraryFileId,
    setDraftAgentsMdOverrideEnabled,
    setDraftAgentsMdOverride,
    setDraftSuggestedName,
    setDraftNameSuggesting,
    setDraftNameSuggestionError,
    setDraftAutoRenaming,
    setDraftCreateOpen,
    setDraftCreating,
    setNameSuggestToast,
    setSelectedDrone,
    setSelectedDroneIds,
    setSelectedChat,
    selectionAnchorRef,
    preferredSelectedDroneRef,
    preferredSelectedDroneHoldUntilRef,
  });
  React.useEffect(() => {
    const currentSurfaceKey =
      appView === 'workspace' && draftChat && !draftChat.prompt
        ? String(draftChat.focusKey ?? '').trim()
        : '';
    const previousSurfaceKey = activeNewDroneSurfaceKeyRef.current;
    activeNewDroneSurfaceKeyRef.current = currentSurfaceKey;
    if (appView !== 'workspace' && draftChat && !draftChat.prompt) {
      setDraftChat(null);
    }
    if (!previousSurfaceKey || previousSurfaceKey === currentSurfaceKey) return;

    const content = newDroneDraftContentByFocusKeyRef.current.get(previousSurfaceKey);
    newDroneDraftContentByFocusKeyRef.current.delete(previousSurfaceKey);
    if (!content || (!content.prompt.trim() && content.attachments.length === 0)) return;

    void encodeDraftChatAttachments(content.attachments)
      .then((attachments) =>
        createDroneFromDraft({
          prompt: content.prompt,
          attachments,
          createAsDraft: true,
          selectOnSuccess: false,
        }),
      )
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        showShortcutToast(message, 'Draft could not be saved');
      });
  }, [
    appView,
    createDroneFromDraft,
    draftChat,
    setDraftChat,
    showShortcutToast,
  ]);
  const cloneDroneFromSidebar = React.useCallback(
    (source: DroneSummary) => {
      void cloneDrone(source);
    },
    [cloneDrone],
  );

  // Hidden drones (workflow children, change request agents) are never in the sidebar but can still be open.
  const currentDrone = selectedDrone ? (sidebarDisplayDroneById[selectedDrone] ?? droneById[selectedDrone] ?? null) : null;
  const currentDroneId = currentDrone?.id ?? '';
  // The selected drone's File Explorer shows the workspaces added to it as roots below its own files, whichever of its
  // chats is open. Their files open in the drone's editor, beside its own.
  // In a Topic, the explorer's roots are the Topic's (starting with its workspaces), whichever drone of it is open.
  // By id: the Topic object changes with every Topic edit, the explorer's owner does not.
  const currentTopicId = useCurrentTopic()?.id ?? null;
  const currentTopicWorkspaceIds = useCurrentTopicWorkspaceIds();
  const explorerKey = currentTopicId ? topicExplorerKey(currentTopicId) : currentDroneId;
  const { roots: explorerRoots, ownOpen: explorerOwnOpen, workspaces: explorerWorkspaces } = useExplorerRoots({
    drone: currentDrone,
    droneById,
    key: explorerKey,
    seed: currentTopicWorkspaceIds,
  });
  const explorerRootsRef = React.useRef(explorerRoots);
  explorerRootsRef.current = explorerRoots;
  const showOwnDroneFiles = React.useCallback(() => {
    if (explorerKey) setExplorerRootOpen(explorerKey, OWN_EXPLORER_ROOT, true);
  }, [explorerKey]);
  /** Shows a file of another workspace under its root, when the explorer has one for it (by file route id). */
  const revealInRootOf = React.useCallback((routeId: string, path: string) => {
    const root = explorerRootsRef.current.find((item) => item.drone.id === routeId);
    if (root && explorerKey) revealInExplorerRoot(explorerKey, root.workspace.id, path);
  }, [explorerKey]);
  const editorWorkspaceOf = React.useCallback((routeId: string): EditorWorkspaceInfo | null => {
    const root = explorerRoots.find((item) => item.drone.id === routeId);
    if (root) return { name: root.workspace.name, homePath: droneHomePath(root.drone) };
    // A tab whose root was removed since it opened.
    const workspace = explorerWorkspaces?.find((item) => (item.kind === 'folder' ? item.browseId : item.droneId) === routeId);
    if (workspace?.kind === 'folder' && workspace.path) return { name: workspace.name, homePath: workspace.path };
    const other = droneById[routeId];
    return other ? { name: other.name, homePath: droneHomePath(other) } : null;
  }, [droneById, explorerRoots, explorerWorkspaces]);
  const visibleToolTabs =
    visibleToolTabsByDrone[currentDroneId] ?? EMPTY_VISIBLE_TOOL_TABS;
  const handleVisibleToolTabsChange = React.useCallback(
    (tabs: RightPanelTab[]) => {
      if (!currentDroneId) return;
      setVisibleToolTabsForDrone(currentDroneId, tabs);
    },
    [currentDroneId, setVisibleToolTabsForDrone],
  );
  React.useEffect(() => {
    if (!currentDrone) return;
    const repoPath = String(currentDrone.repoPath ?? '').trim();
    const droneId = String(currentDrone.id ?? '').trim();
    if (!repoPath || !droneId) return;
    rememberRepoChatSelection(repoPath, droneId, selectedChat);
  }, [currentDrone, rememberRepoChatSelection, selectedChat]);
  const currentDroneLabel = currentDrone ? uiDroneName(currentDrone.name) : '';
  const [droneDropActionModal, setDroneDropActionModal] =
    React.useState<DroneDropActionModalState | null>(null);
  const openDroneDropActionModal = React.useCallback(
    (
      targetDroneIdRaw: string,
      sourceDroneIdsRaw: string[],
    ): { ok: boolean; error?: string | null } => {
      const targetDroneId = String(targetDroneIdRaw ?? '').trim();
      if (!targetDroneId || !droneById[targetDroneId]) {
        return { ok: false, error: 'Target drone is unavailable.' };
      }
      const sourceDroneIds = Array.from(
        new Set(
          (Array.isArray(sourceDroneIdsRaw) ? sourceDroneIdsRaw : [])
            .map((item) => String(item ?? '').trim())
            .filter(
              (droneId) => droneId && droneId !== targetDroneId && Boolean(droneById[droneId]),
            ),
        ),
      );
      if (sourceDroneIds.length === 0) {
        return { ok: false, error: 'No drones were dropped.' };
      }
      setDroneDropActionModal({ targetDroneId, sourceDroneIds });
      return { ok: true, error: null };
    },
    [droneById],
  );
  const closeDroneDropActionModal = React.useCallback(() => {
    setDroneDropActionModal(null);
  }, []);
  const expandGroupsForDroneIds = React.useCallback(
    (droneIds: string[]) => {
      const groups = new Set<string>();
      for (const droneId of droneIds) {
        const drone = droneByIdRef.current[droneId];
        if (!drone) continue;
        const group = String(drone.group ?? '').trim() || 'Ungrouped';
        const parts = group
          .split('/')
          .map((part) => part.trim())
          .filter(Boolean);
        for (let index = 0; index < parts.length; index += 1) {
          const groupPath = parts.slice(0, index + 1).join('/');
          groups.add(groupPath);
          const repoGroupPath = String(drone.repoPath ?? '').trim()
            ? `repo:${String(drone.repoPath ?? '').trim()}`
            : 'repo:ungrouped';
          groups.add(`repo-scope:${repoGroupPath}:${groupPath}`);
        }
        const repoPath = String(drone.repoPath ?? '').trim();
        groups.add(repoPath ? `repo:${repoPath}` : 'repo:ungrouped');
      }
      if (groups.size === 0) return;
      setCollapsedGroups((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const group of groups) {
          if (!isSidebarGroupCollapsed(next, group)) continue;
          next[group] = false;
          changed = true;
        }
        return changed ? next : prev;
      });
    },
    [setCollapsedGroups],
  );
  const historyEntryAvailable = React.useCallback(({ droneId, chatName }: SelectionHistoryEntry) => {
    const drone = sidebarDisplayDroneById[droneId];
    return isSelectionHistoryEntryAvailable({ droneId, chatName }, drone);
  }, [sidebarDisplayDroneById]);
  const selectHistoryEntry = React.useCallback(({ droneId, chatName }: SelectionHistoryEntry) => {
    const ownerRepoPath = String(sidebarDisplayDroneById[droneId]?.repoPath ?? '').trim();
    if (activeRepoPath && ownerRepoPath !== activeRepoPath) setActiveRepoPath(ownerRepoPath);
    expandGroupsForDroneIds([droneId]);
    // Reopening the same selected chat can short-circuit the selection hook.
    setAppView('workspace');
    setSelectedGroupMultiChat(null);
    selectDroneChat(droneId, chatName);
  }, [activeRepoPath, setActiveRepoPath, sidebarDisplayDroneById, expandGroupsForDroneIds, setAppView, setSelectedGroupMultiChat, selectDroneChat]);
  const { navigateBack, navigateForward } = useSelectionHistory({
    droneId: appView !== 'workspace' || homeOpen || draftChat || selectedGroupMultiChat ? null : selectedDrone,
    chatName: selectedChat,
    ready: !dronesLoading && !dronesError,
    available: historyEntryAvailable,
    select: selectHistoryEntry,
  });
  useDesktopNotifications();
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleAssistantOpenDroneChat = (event: Event) => {
      const detail = (event as CustomEvent<AssistantOpenDroneChatEventDetail>).detail;
      const requestedDroneId = String(detail?.droneId ?? '').trim();
      let droneId = droneByIdRef.current[requestedDroneId] ? requestedDroneId : '';
      if (!droneId) {
        const requestedDroneName = String(detail?.droneName ?? '').trim();
        const matchingDrones = Object.values(droneByIdRef.current).filter(
          (drone) => String(drone?.name ?? '').trim() === requestedDroneName,
        );
        if (matchingDrones.length !== 1) return;
        droneId = matchingDrones[0]!.id;
      }
      const ownerRepoPath = String(droneByIdRef.current[droneId]?.repoPath ?? '').trim();
      if (activeRepoPath && ownerRepoPath !== activeRepoPath) setActiveRepoPath(ownerRepoPath);
      expandGroupsForDroneIds([droneId]);
      const chatName = String(detail?.chatName ?? '').trim();
      if (chatName) selectDroneChat(droneId, chatName);
      else selectDroneCard(droneId);
    };
    window.addEventListener(ASSISTANT_OPEN_DRONE_CHAT_EVENT, handleAssistantOpenDroneChat);
    return () =>
      window.removeEventListener(ASSISTANT_OPEN_DRONE_CHAT_EVENT, handleAssistantOpenDroneChat);
  }, [activeRepoPath, setActiveRepoPath, expandGroupsForDroneIds, selectDroneCard, selectDroneChat]);
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.EventSource === 'undefined') return;
    let closed = false;
    const handleAssistantChange = (event: MessageEvent) => {
      if (closed) return;
      let data: any = null;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      const action = data?.uiAction && typeof data.uiAction === 'object' ? data.uiAction : null;
      if (!action) return;
      if (action.type === 'play_audio') {
        void enqueueBase64SpeechAudio({
          data: action.data,
          mimeType: action.mimeType,
          volume: action.volume,
        }).catch((error) => {
          showShortcutToast(
            String(
              error instanceof Error ? error.message : (error ?? 'Audio playback was blocked.'),
            ),
            'Speech playback failed',
          );
        });
        return;
      }
      if (action.type === 'speech_error') {
        showShortcutToast(
          String(action.message ?? '').trim() || 'The speech provider could not synthesize the requested audio.',
          'Speech synthesis failed',
        );
        return;
      }
      if (action.type === 'speech_settings_changed') {
        applySpeechPlaybackSettings({
          enabled: action.enabled,
          muted: action.muted,
          volume: action.volume,
        });
        return;
      }
      if (action.type === 'reload_ui_preferences') {
        void reloadUiPreferences();
        return;
      }
      if (action.type === 'reload_pinned_drones') {
        void reloadPinnedDrones();
        return;
      }
      if (action.type === 'open_whiteboard') {
        const whiteboardId = String(action.whiteboardId ?? '').trim() || 'main';
        const droneId = String(selectedDrone ?? '').trim();
        if (droneId) writeActiveWhiteboardId(droneId, whiteboardId);
        requestRightPanelTab('whiteboard');
        window.dispatchEvent(
          new CustomEvent(WHITEBOARD_OPEN_EVENT, { detail: { droneId, whiteboardId } }),
        );
        return;
      }
      if (action.type === 'close_whiteboard') {
        if (visibleToolTabs.includes('whiteboard')) {
          requestRightPanelTab('editor');
        }
        return;
      }
      const droneIds: string[] = Array.from(
        new Set(
          (Array.isArray(action.droneIds) ? action.droneIds : [action.droneId])
            .map((item: unknown) => String(item ?? '').trim())
            .filter((droneId: string): droneId is string =>
              Boolean(droneId && droneByIdRef.current[droneId]),
            ),
        ),
      );
      if (droneIds.length === 0) return;
      expandGroupsForDroneIds(droneIds);
      if (action.type === 'open_drone_chat') {
        const droneId = droneIds[0];
        const chatName = String(action.chatName ?? '').trim() || 'default';
        selectDroneChat(droneId, chatName);
      } else if (action.type === 'highlight_drones') {
        setHighlightedDroneIds(new Set(droneIds));
        if (highlightClearTimerRef.current != null)
          window.clearTimeout(highlightClearTimerRef.current);
        const durationMsRaw = Number(action.durationMs);
        const durationMs = Number.isFinite(durationMsRaw)
          ? Math.max(1000, Math.min(60_000, Math.floor(durationMsRaw)))
          : 10_000;
        highlightClearTimerRef.current = window.setTimeout(() => {
          highlightClearTimerRef.current = null;
          setHighlightedDroneIds(new Set());
        }, durationMs);
      }
    };
    const unsubscribe = subscribeDesktopEvents({
      handlers: { assistant_change: handleAssistantChange },
    });
    return () => {
      closed = true;
      unsubscribe();
    };
  }, [
    expandGroupsForDroneIds,
    reloadPinnedDrones,
    reloadUiPreferences,
    requestRightPanelTab,
    selectDroneChat,
    showShortcutToast,
    visibleToolTabs,
  ]);
  const currentDroneIdRef = React.useRef(currentDroneId);
  currentDroneIdRef.current = currentDroneId;
  React.useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<OpenDroneChatRequest>).detail;
      if (!detail?.droneId) return;
      const chatName = detail.chatName || 'default';
      if (detail.keepWorkspace && currentDroneIdRef.current && detail.droneId !== currentDroneIdRef.current) {
        // Switching drones would replace the workspace the link sits in: show the chat in the main chat's place.
        useVisitedChatStore.getState().open({
          hostDroneId: currentDroneIdRef.current,
          hostChatName: null,
          droneId: detail.droneId,
          chatName,
        });
        return;
      }
      expandGroupsForDroneIds([detail.droneId]);
      selectDroneChat(detail.droneId, chatName);
    };
    window.addEventListener(OPEN_DRONE_CHAT_EVENT, open);
    return () => window.removeEventListener(OPEN_DRONE_CHAT_EVENT, open);
  }, [expandGroupsForDroneIds, selectDroneChat]);
  React.useEffect(
    () => () => {
      if (typeof window === 'undefined') return;
      if (highlightClearTimerRef.current != null) {
        window.clearTimeout(highlightClearTimerRef.current);
        highlightClearTimerRef.current = null;
      }
    },
    [],
  );
  React.useEffect(() => {
    const droneId = String(selectedDrone ?? '').trim();
    const chatName = String(selectedChat ?? '').trim() || 'default';
    const selectedNodeId = createCanvasChatNodeId(droneId, chatName);
    if (!selectedNodeId) return;
    for (const nodeId of manuallyMarkedUnreadChatsRef.current.keys()) {
      if (nodeId !== selectedNodeId) manuallyMarkedUnreadChatsRef.current.delete(nodeId);
    }
    if (unreadAgentMessageByChatNodeId[selectedNodeId] !== true) return;
    if (manuallyMarkedUnreadChatsRef.current.has(selectedNodeId)) return;
    if (readAcknowledgementsInFlightRef.current.has(selectedNodeId)) return;
    const initialReadState = currentDrone?.chatReadStates?.[chatName];
    if (!initialReadState) return;
    readAcknowledgementsInFlightRef.current.add(selectedNodeId);
    void (async () => {
      let cursor = initialReadState;
      try {
        while (cursor.unread) {
          const result = await requestJson<{
            readState?: {
              unread?: boolean;
              latestAgentTurnId?: string | null;
              latestAgentRevision?: number;
            };
          }>(
            `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/read`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                latestAgentTurnId: cursor.latestAgentTurnId,
                latestAgentRevision: cursor.latestAgentRevision,
                updatedByDeviceId: 'web',
              }),
            },
          );
          if (result?.readState?.unread === false) {
            clearChatsUnread([selectedNodeId]);
            return;
          }
          const nextCursor = nextUnreadChatReadCursor(
            cursor,
            result?.readState,
            droneByIdRef.current[droneId]?.chatReadStates?.[chatName],
          );
          if (!nextCursor) return;
          cursor = nextCursor;
        }
      } catch {
        // Keep the authoritative unread dot visible when acknowledgement fails.
      } finally {
        readAcknowledgementsInFlightRef.current.delete(selectedNodeId);
      }
    })();
  }, [
    clearChatsUnread,
    chatOpenRequestRevision,
    currentDrone,
    requestJson,
    selectedChat,
    selectedDrone,
    unreadAgentMessageByChatNodeId,
  ]);
  React.useEffect(() => {
    const previousUnreadChatNodeIdSet = previousUnreadChatNodeIdSetRef.current;
    const nextUnreadChatNodeIdSet = new Set<string>();
    for (const drone of drones) {
      for (const nodeId of unreadChatNodeIdsForDrone(drone)) {
        nextUnreadChatNodeIdSet.add(nodeId);
      }
    }
    previousUnreadChatNodeIdSetRef.current = nextUnreadChatNodeIdSet;
    const newlyUnreadChatNodeIds = [...nextUnreadChatNodeIdSet].filter(
      (nodeId) => !previousUnreadChatNodeIdSet.has(nodeId),
    );
    if (newlyUnreadChatNodeIds.length > 0) {
      for (const nodeId of newlyUnreadChatNodeIds) {
        const chatRef = parseCanvasChatNodeId(nodeId);
        if (!chatRef) continue;
        void (async () => {
          try {
            const data = await requestJson<{ ok: true; transcripts: Array<{ output?: string }> }>(
              `/api/drones/${encodeURIComponent(chatRef.droneId)}/chats/${chatPathRef(chatRef.droneId, chatRef.chatName)}/state?turn=last&transcript=selected&pending=none`,
            );
            const output = String(data?.transcripts?.[0]?.output ?? '').trim();
            if (!output) return;
            const snippet = output.length > 200 ? `${output.slice(0, 197)}…` : output;
            setLastAgentSnippetByChatNodeId((prev) =>
              prev[nodeId] === snippet ? prev : { ...prev, [nodeId]: snippet },
            );
          } catch {
            // Ignore fetch errors for snippet preview.
          }
        })();
      }
    }
  }, [drones, requestJson, setLastAgentSnippetByChatNodeId]);

  const selectedDroneIdentity = React.useMemo(() => {
    if (!selectedDrone) return '';
    const ids = droneIdentityByNameRef.current;
    if (!ids[selectedDrone]) ids[selectedDrone] = makeId();
    return ids[selectedDrone];
  }, [selectedDrone]);
  const addOptimisticDraftChat = React.useCallback((droneId: string, chatName: string) => {
    setOptimisticallyHiddenDraftChatNamesByDrone((current) => {
      const currentNames = current[droneId] ?? [];
      if (!currentNames.includes(chatName)) return current;
      const nextNames = currentNames.filter((name) => name !== chatName);
      const next = { ...current };
      if (nextNames.length > 0) next[droneId] = nextNames;
      else delete next[droneId];
      return next;
    });
    setOptimisticDraftChatNamesByDrone((current) => {
      const currentNames = current[droneId] ?? [];
      if (currentNames.includes(chatName)) return current;
      return { ...current, [droneId]: [...currentNames, chatName] };
    });
  }, []);
  const removeOptimisticDraftChat = React.useCallback((droneId: string, chatName: string) => {
    setOptimisticDraftChatNamesByDrone((current) => {
      const currentNames = current[droneId] ?? [];
      if (!currentNames.includes(chatName)) return current;
      const nextNames = currentNames.filter((name) => name !== chatName);
      const next = { ...current };
      if (nextNames.length > 0) next[droneId] = nextNames;
      else delete next[droneId];
      return next;
    });
  }, []);
  const hideOptimisticallyRemovedDraftChat = React.useCallback(
    (droneId: string, chatName: string) => {
      setOptimisticallyHiddenDraftChatNamesByDrone((current) => {
        const currentNames = current[droneId] ?? [];
        if (currentNames.includes(chatName)) return current;
        return { ...current, [droneId]: [...currentNames, chatName] };
      });
    },
    [],
  );
  const unhideOptimisticallyRemovedDraftChat = React.useCallback(
    (droneId: string, chatName: string) => {
      setOptimisticallyHiddenDraftChatNamesByDrone((current) => {
        const currentNames = current[droneId] ?? [];
        if (!currentNames.includes(chatName)) return current;
        const nextNames = currentNames.filter((name) => name !== chatName);
        const next = { ...current };
        if (nextNames.length > 0) next[droneId] = nextNames;
        else delete next[droneId];
        return next;
      });
    },
    [],
  );
  const clearStartupSeedForChat = React.useCallback((droneId: string, chatName: string) => {
    setStartupSeedByDrone((current) => {
      if (current[droneId]?.chatName !== chatName) return current;
      const next = { ...current };
      delete next[droneId];
      return next;
    });
  }, [setStartupSeedByDrone]);
  /**
   * A deleted chat stays hidden until the summaries stop listing it, and its canvas cards go,
   * so a later chat reusing the name does not inherit a left-over position.
   */
  const forgetDeletedChat = React.useCallback((droneId: string, chatName: string) => {
    markChatsDeleted([{ droneId, chatName }]);
    const nodeId = createCanvasChatNodeId(droneId, chatName);
    if (!nodeId) return;
    getCanvasBoardActions(droneId).removeNodes([nodeId]);
    getCanvasBoardActions(null).removeNodes([nodeId]);
  }, []);
  React.useEffect(() => {
    pruneDeletedChats(polledDrones);
  }, [polledDrones]);
  const deleteAbandonedDraftChat = React.useCallback(
    (
      key: string,
      tracked: {
        droneId: string;
        chatName: string;
        abandoned: boolean;
        cleanupInFlight: boolean;
      },
    ) => {
      if (tracked.cleanupInFlight) return;
      tracked.abandoned = true;
      tracked.cleanupInFlight = true;
      clearStartupSeedForChat(tracked.droneId, tracked.chatName);
      forgetDeletedChat(tracked.droneId, tracked.chatName);
      const url = `/api/drones/${encodeURIComponent(tracked.droneId)}/chats/${chatPathRef(tracked.droneId, tracked.chatName)}`;
      void requestJson<{ ok: true }>(url, { method: 'DELETE' })
        .then(() => {
          tracked.cleanupInFlight = false;
          const current = newDraftChatsRef.current.get(key);
          if (current) current.cleanupComplete = true;
        })
        .catch((error: unknown) => {
          newDraftChatsRef.current.delete(key);
          unmarkChatsDeleted([tracked]);
          unhideOptimisticallyRemovedDraftChat(tracked.droneId, tracked.chatName);
          console.warn('[DroneHub] abandoned new draft chat cleanup failed', {
            droneId: tracked.droneId,
            chatName: tracked.chatName,
            error,
          });
        });
    },
    [
      clearStartupSeedForChat,
      forgetDeletedChat,
      requestJson,
      unhideOptimisticallyRemovedDraftChat,
    ],
  );
  const autoRenameChatFromFirstPromptRef = React.useRef<
    (droneId: string, chatName: string, prompt: string) => void
  >(() => {});
  const handleAutoRenameChatFromFirstPrompt = React.useCallback(
    (droneId: string, chatName: string, prompt: string) =>
      autoRenameChatFromFirstPromptRef.current(droneId, chatName, prompt),
    [],
  );

  const {
    cancelPendingPromptErrorById,
    cancellingPendingPromptById,
    canStopResponse,
    chatUiMode,
    loadingSession,
    loadingTranscript,
    refreshingTranscript,
    promptError,
    requestCancelPendingPrompt,
    requestResolvePendingPromptInterruption,
    resolvingInterruptionById,
    interruptionResolutionErrorById,
    requestStopResponse,
    selectedIsResponding,
    sessionError,
    sessionText,
    sendPromptText: sendPromptTextBase,
    sendingPrompt,
    stopResponseError,
    stoppingResponse,
    transcriptError,
    transcripts,
    visiblePendingPromptsWithStartup,
  } = useChatRuntimeOrchestration({
    chatInfo,
    currentDrone,
    droneById,
    outputView,
    optimisticPendingPrompts,
    queuedPromptsByDroneChat,
    getQueuedPromptsForKey,
    flushingQueuedKeysRef,
    loadingSession: runtimeLoadingSession,
    loadingTranscript: runtimeLoadingTranscript,
    selectedChat,
    selectedDrone,
    selectedDroneIdentity,
    sessionError: runtimeSessionError,
    sessionText: runtimeSessionText,
    startupSeedByDrone,
    transcriptError: runtimeTranscriptError,
    transcripts: runtimeTranscripts,
    setLoadingSession,
    setLoadingTranscript,
    setOptimisticPendingPrompts,
    setSessionError,
    setSessionText,
    setTranscriptError,
    setTranscripts,
    enqueueQueuedPrompt,
    patchQueuedPrompt,
    removeQueuedPrompt,
    requestJson,
    waitForChatCreation: waitForDraftChatCreation,
    onChatInfoResolvedFromState: resolveChatInfoFromState,
    onChatInfoRejectedFromState: rejectChatInfoFromState,
    onAutoRenameChatFromFirstPrompt: handleAutoRenameChatFromFirstPrompt,
  });
  const sendPromptText = React.useCallback(
    async (payload: ChatSendPayload, context: ChatSendContext): Promise<boolean> => {
      const droneId = String(selectedDrone ?? '').trim();
      const chatName = String(selectedChat ?? '').trim() || 'default';
      const key = droneChatQueueKey(droneId, chatName);
      const tracked = newDraftChatsRef.current.get(key);
      // A draft the app no longer tracks (left with typed text, or kept across a reload) is still published by its
      // first message: the Hub holds prompts sent to a draft until it is published.
      const untrackedDraft = !tracked && droneByIdRef.current[droneId]?.draftChats?.[chatName] === true;
      if (!tracked && !untrackedDraft) return await sendPromptTextBase(payload, context);
      if (tracked) {
        tracked.submissionInFlight = true;
        if (tracked.creationPromise && !(await tracked.creationPromise)) {
          tracked.submissionInFlight = false;
          return false;
        }
      }

      const url = `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/publish`;
      return await publishThenSendShortcutDraftChat({
        publish: async () => {
          await requestJson<{ ok: true }>(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
        },
        send: async () => {
          newDraftChatsRef.current.delete(key);
          return await sendPromptTextBase(payload, context);
        },
        onPublishError: (error) => {
          if (tracked) {
            tracked.submissionInFlight = false;
            tracked.publishFailed = true;
          }
          const message = String(error instanceof Error ? error.message : error ?? '').trim();
          showShortcutToast(
            message || 'The draft chat could not be published, so the message was not sent.',
            'Draft chat could not be published',
          );
        },
      });
    },
    [requestJson, selectedChat, selectedDrone, sendPromptTextBase, showShortcutToast],
  );
  React.useEffect(() => {
    if (!selectedDrone) return;
    scrollChatToBottom();
  }, [scrollChatToBottom, selectedChat, selectedDrone]);

  const {
    deletingRepos,
    openingTerminal,
    openingEditor,
    launchHint,
    repoOp,
    repoOpError,
    repoOpErrorMeta,
    dirtyDroneApplyModal,
    clearRepoOperationError,
    setRepoOperationError,
    closeDirtyDroneApplyModal,
    continueDirtyDroneApply,
    githubUrlForRepo,
    deleteRepo,
    openDroneTerminal,
    openDroneEditor,
    pullRepoChanges,
    pushRepoChanges,
    localCheckout,
    localCheckoutLoading,
    localCheckoutBusy,
    useRepoLocally,
    updateRepoLocally,
    setLocalAutoUpdates,
    returnRepoLocalCheckout,
    applyRepoLocalCheckout,
    reseedRepo,
  } = useWorkspaceActions({
    currentDrone,
    drones,
    selectedChat,
    terminalEmulator,
    activeRepoPath,
    setActiveRepoPath,
    setNameSuggestToast,
    requestJson,
  });
  const { closeDroneErrorModal, openDroneErrorModal, clearDroneHubError } =
    useDroneErrorModalActions({
      currentDroneId: currentDrone?.id ?? null,
      requestJson,
      clearRepoOperationError,
      setRepoOperationError,
      setDroneErrorModal,
      setClearingDroneError,
    });
  const droppedDroneTarget = React.useMemo(
    () => (droneDropActionModal ? (droneById[droneDropActionModal.targetDroneId] ?? null) : null),
    [droneById, droneDropActionModal],
  );
  const droppedDroneRows = React.useMemo(() => {
    if (!droneDropActionModal) return [];
    return droneDropActionModal.sourceDroneIds
      .map((droneId) => droneById[droneId] ?? null)
      .filter(Boolean)
      .map((drone) => ({
        id: String(drone!.id ?? '').trim(),
        label: uiDroneName(drone!.name),
        group: typeof drone!.group === 'string' && drone!.group.trim() ? drone!.group.trim() : null,
      }));
  }, [droneById, droneDropActionModal, uiDroneName]);
  const droppedDroneTargetLabel = React.useMemo(
    () => (droppedDroneTarget ? uiDroneName(droppedDroneTarget.name) : ''),
    [droppedDroneTarget, uiDroneName],
  );
  React.useEffect(() => {
    if (!droneDropActionModal) return;
    if (!droppedDroneTarget || droppedDroneRows.length === 0) {
      setDroneDropActionModal(null);
    }
  }, [droppedDroneRows.length, droppedDroneTarget, droneDropActionModal]);
  const {
    selectedGroupMultiChatData,
    groupBroadcastPromptError,
    sendGroupBroadcastPrompt,
  } = useGroupBroadcast({
    selectedGroupMultiChat,
    sidebarGroups,
    sidebarVisibleDrones,
    selectedChat,
    requestJson,
    onAutoRenameChatFromFirstPrompt: handleAutoRenameChatFromFirstPrompt,
    setSelectedGroupMultiChat,
    setGroupBroadcastExpanded,
  });
  const currentDroneRepoAttached = Boolean(
    currentDrone?.repoAttached ?? Boolean(String(currentDrone?.repoPath ?? '').trim()),
  );
  const currentDroneRepoPath = String(currentDrone?.repoPath ?? '').trim();
  const rightPanelTabs = React.useMemo(
    () => rightPanelTabsForRuntime(currentDrone?.runtime),
    [currentDrone?.runtime],
  );
  React.useEffect(() => {
    if (rightPanelTabs.length === 0) return;
    if (!rightPanelTabs.includes(rightPanelTab)) {
      setRightPanelTab(rightPanelTabs[0]);
    }
  }, [rightPanelTab, rightPanelTabs, setRightPanelTab]);
  const deleteSelectedDroneFromInputShortcut = React.useCallback((): boolean => {
    return requestDeleteSelectedDrones();
  }, [requestDeleteSelectedDrones]);
  const markSelectedDronesUnreadShortcut = React.useCallback((): boolean => {
    const targetChatNodeIds: string[] = [];
    const activeElement = document.activeElement;
    const canvasFocused =
      activeElement instanceof HTMLElement &&
      Boolean(activeElement.closest('[data-drone-canvas-viewport="1"]'));
    if (canvasFocused) {
      const canvasSelectedNodeIds = useDroneCanvasStore
        .getState()
        .selectedDroneIds.filter((id) => !isCanvasDraftNodeId(id));
      for (const nodeId of canvasSelectedNodeIds) {
        if (!parseCanvasChatNodeId(nodeId)) continue;
        targetChatNodeIds.push(nodeId);
      }
    }
    if (targetChatNodeIds.length === 0 && selectedDroneIds.length > 0) {
      for (const droneId of selectedDroneIds) {
        const nodeId = createCanvasChatNodeId(
          droneId,
          droneId === selectedDrone ? selectedChat : 'default',
        );
        if (!nodeId) continue;
        targetChatNodeIds.push(nodeId);
      }
    }
    if (targetChatNodeIds.length === 0) {
      const droneId = String(selectedDrone ?? '').trim();
      const nodeId = createCanvasChatNodeId(
        droneId,
        String(selectedChat ?? '').trim() || 'default',
      );
      if (nodeId) targetChatNodeIds.push(nodeId);
    }
    const changed = markChatsUnread(targetChatNodeIds) > 0;
    if (changed) {
      const activeNodeId = createCanvasChatNodeId(
        String(selectedDrone ?? '').trim(),
        String(selectedChat ?? '').trim() || 'default',
      );
      for (const nodeId of targetChatNodeIds) {
        const chatRef = parseCanvasChatNodeId(nodeId);
        if (!chatRef) continue;
        if (nodeId === activeNodeId) {
          manuallyMarkedUnreadChatsRef.current.set(nodeId, {
            latestAgentRevision: null,
            observedInSummary: false,
          });
        }
        void requestJson<{
          readState?: { unread?: boolean; latestAgentRevision?: number };
        }>(
          `/api/drones/${encodeURIComponent(chatRef.droneId)}/chats/${chatPathRef(chatRef.droneId, chatRef.chatName)}/read`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ unread: true, updatedByDeviceId: 'web' }),
          },
        )
          .then((result) => {
            if (result?.readState?.unread !== true) {
              manuallyMarkedUnreadChatsRef.current.delete(nodeId);
              clearChatsUnread([nodeId]);
              return;
            }
            const marker = manuallyMarkedUnreadChatsRef.current.get(nodeId);
            if (!marker) return;
            if (Number.isSafeInteger(result.readState.latestAgentRevision)) {
              marker.latestAgentRevision = Number(result.readState.latestAgentRevision);
            } else {
              manuallyMarkedUnreadChatsRef.current.delete(nodeId);
            }
          })
          .catch(() => {
            manuallyMarkedUnreadChatsRef.current.delete(nodeId);
            clearChatsUnread([nodeId]);
          });
      }
    }
    return changed;
  }, [
    clearChatsUnread,
    markChatsUnread,
    requestJson,
    selectedChat,
    selectedDrone,
    selectedDroneIds,
  ]);
  const currentGroup = currentDrone?.group
    ? (groups.find((g) => g.group === currentDrone.group) ?? null)
    : null;
  const filesPaneActive = Boolean(
    currentDrone &&
    visibleToolTabs.includes('editor'),
  );
  const portsPaneActive = Boolean(
    currentDrone &&
    (visibleToolTabs.includes('preview') || visibleToolTabs.includes('links')),
  );
  const {
    defaultFsPathForCurrentDrone,
    currentFsPath,
    setFsPathForDrone,
    setCurrentFsPath,
    refreshFsList,
    fsEntries,
    fsLoading,
    fsError,
    fsErrorUi,
    filesPane,
    selectedPreviewPort,
    currentPortReachability,
    portsLoading,
    portsError,
    portsErrorUi,
    portsPane,
    selectedPreviewDefaultUrl,
    selectedPreviewUrlOverride,
    setSelectedPreviewUrlOverride,
    portRows,
  } = useFilesAndPortsPaneState({
    currentDrone,
    requestJson,
    filesEnabled: filesPaneActive,
    portsEnabled: portsPaneActive,
  });
  React.useEffect(() => {
    if (
      !shouldPrewarmShellTerminal({
        drone: currentDrone,
        cwd: defaultFsPathForCurrentDrone,
        visibleToolTabs,
      })
    ) {
      return;
    }

    const droneId = String(currentDrone?.id ?? '').trim();
    const cwd = String(defaultFsPathForCurrentDrone ?? '').trim();
    const key = shellTerminalPrewarmKey({ droneId, cwd });
    if (!key) return;
    if (
      shellTerminalPrewarmReadyRef.current.has(key) ||
      shellTerminalPrewarmInFlightRef.current.has(key)
    )
      return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      shellTerminalPrewarmInFlightRef.current.add(key);
      void prewarmShellTerminal(droneId, cwd)
        .then(() => {
          if (!cancelled) shellTerminalPrewarmReadyRef.current.add(key);
        })
        .catch(() => {
          // Best-effort prewarm only.
        })
        .finally(() => {
          shellTerminalPrewarmInFlightRef.current.delete(key);
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    currentDrone,
    defaultFsPathForCurrentDrone,
    requestJson,
    selectedChat,
    visibleToolTabs,
  ]);
  const {
    terminalSessionsByPane,
    terminalPaneStateKey,
    ensureTerminalPaneSessions,
    createTerminalPaneTab,
    setActiveTerminalPaneTab,
    setTerminalPaneTabSessionName,
    closeTerminalPaneTab,
  } = useTerminalPaneSessions();
  const [lockedPreviewByDrone, setLockedPreviewByDrone] = React.useState<
    Record<string, PreviewPaneSnapshot>
  >({});
  const setPreviewLockedForDrone = React.useCallback(
    (droneIdRaw: string, nextLocked: boolean, snapshot?: PreviewPaneSnapshot) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      setLockedPreviewByDrone((prev) => {
        const current = prev[droneId];
        if (nextLocked) {
          if (!snapshot) return prev;
          return {
            ...prev,
            [droneId]: snapshot,
          };
        }
        if (!current) return prev;
        const next = { ...prev };
        delete next[droneId];
        return next;
      });
    },
    [],
  );
  // Tabs dragged out of the editor into their own workspace windows.
  const [detachedFileTabIds, setDetachedFileTabIds] = React.useState<string[]>([]);
  const focusDetachedFileWindow = React.useCallback(
    (tabId: string) => { focusFilePanel(String(currentDrone?.id ?? '').trim(), tabId); },
    [currentDrone?.id],
  );
  // Set once the explorer's reveal is defined below.
  const revealSavedUntitledFileRef = React.useRef<(path: string) => void>(() => {});
  const {
    openedFile: openedEditorFile,
    loading: openedEditorFileLoading,
    saving: openedEditorFileSaving,
    error: openedEditorFileError,
    openFailure: openedEditorFileOpenFailure,
    kind: openedEditorFileKind,
    mime: openedEditorFileMime,
    size: openedEditorFileSize,
    content: openedEditorFileContent,
    dirty: openedEditorFileDirty,
    mtimeMs: openedEditorFileMtimeMs,
    revision: openedEditorFileRevision,
    externallyChanged: openedEditorFileExternallyChanged,
    canOverwriteExternalChange: openedEditorFileCanOverwriteExternalChange,
    recentFiles: openedEditorRecentFiles,
    quickOpenOpen,
    quickOpenQuery,
    quickOpenFiles,
    quickOpenLoading,
    quickOpenError,
    canGoBackLocation,
    canGoForwardLocation,
    openedFileTabs: openedEditorFileTabs,
    activeOpenedFileTabId,
    openEditorFile,
    acceptCompanionFile,
    openEditorLocation,
    createUntitledFile,
    closeEditorFile,
    closeEditorFiles,
    confirmCloseOpenedFileTabsForPaths,
    closeOpenedFileTabsForPaths,
    remapOpenedFileTabsForPathChange,
    openQuickOpen,
    closeQuickOpen,
    setQuickOpenQuery,
    goBackLocation,
    goForwardLocation,
    setActiveOpenedFileTab,
    reorderOpenedFileTabs,
    setOpenedFileContent,
    refreshOpenedFile,
    reloadOpenedFileFromDisk,
    overwriteOpenedFile,
    saveOpenedFile,
    setFileTabContent,
    reloadFileTabFromDisk,
    overwriteFileTab,
    saveFileTab,
    appendAndSaveFileDictationLine,
  } = useFileEditorState({
    currentDrone,
    requestJson,
    onRefreshFsList: refreshFsList,
    hostedTabIds: detachedFileTabIds,
    onHostedTabActivated: focusDetachedFileWindow,
    saveAsDirectory: currentFsPath || defaultFsPathForCurrentDrone,
    onUntitledFileSaved: (path) => revealSavedUntitledFileRef.current(path),
  });
  const editorStripFileTabs = React.useMemo(() => {
    if (detachedFileTabIds.length === 0) return openedEditorFileTabs;
    const detached = new Set(detachedFileTabIds);
    return openedEditorFileTabs.filter((tab) => !detached.has(tab.tabId));
  }, [detachedFileTabIds, openedEditorFileTabs]);
  const startupSeedForCurrentDrone = currentDrone
    ? (startupSeedByDrone[currentDrone.id] ?? null)
    : null;
  const clearStartupSeedForDrone = React.useCallback(
    (droneIdRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      setStartupSeedByDrone((prev) => {
        if (!prev[droneId]) return prev;
        const next = { ...prev };
        delete next[droneId];
        return next;
      });
    },
    [setStartupSeedByDrone],
  );
  const effectiveChatInfo = chatInfo
    ? chatInfo
    : currentDrone && startupSeedForCurrentDrone?.agent
      ? {
          name: currentDrone.name,
          chat: startupSeedForCurrentDrone.chatName || selectedChat || 'default',
          chatId: null,
          subscriptions: [],
          agent: startupSeedForCurrentDrone.agent,
          agentLocked: false,
          model: startupSeedForCurrentDrone.model ?? null,
          reasoning: startupSeedForCurrentDrone.reasoning ?? null,
          agentPermissionMode: startupSeedForCurrentDrone.agentPermissionMode ?? 'execute',
          approvalPolicy: startupSeedForCurrentDrone.approvalPolicy ?? 'ask',
          dockerSnapshotAfterAgentMessageEnabled: false,
          subagentsEnabled: false,
          sessionName: `drone-hub-chat-${startupSeedForCurrentDrone.chatName || selectedChat || 'default'}`,
          createdAt: startupSeedForCurrentDrone.at || new Date().toISOString(),
        }
      : null;
  const chatRuntimeMetadataAvailable = Boolean(
    effectiveChatInfo && currentDrone && effectiveChatInfo.chat === (selectedChat || 'default'),
  );
  const builtinAgentOptions: Array<{ key: string; label: string; agent: ChatAgentConfig }> =
    BUILTIN_AGENT_OPTIONS;
  const currentAgent =
    effectiveChatInfo?.agent ?? ({ kind: 'builtin', id: 'cursor' } as ChatAgentConfig);
  const currentModel = String(chatInfo?.model ?? effectiveChatInfo?.model ?? '').trim() || null;
  const currentReasoning =
    String(chatInfo?.reasoning ?? effectiveChatInfo?.reasoning ?? '')
      .trim()
      .toLowerCase() || null;
  const currentAgentKey =
    currentAgent.kind === 'native'
      ? 'native'
      : currentAgent.kind === 'builtin'
        ? `builtin:${currentAgent.id}`
        : `custom:${currentAgent.id}`;
  const currentSelectionCreateSeed = React.useMemo(
    () => resolveNewDroneContextFromCurrentSelection(currentDrone),
    [currentDrone],
  );
  const currentSelectionSpawnModel =
    currentAgent.kind !== 'custom' ? String(currentModel ?? '') : '';
  const resolveCurrentSelectionDraftContext = React.useCallback(
    (inheritSpawnContext = false) => {
      if (!selectedDrone || !currentDrone) return null;
      const nextRepoPath = normalizeCreateRepoPath(currentSelectionCreateSeed.repoPath);
      setSpawnContextRepoPath(nextRepoPath);
      if (inheritSpawnContext && effectiveChatInfo) {
        updateSpawnContextForRepo(nextRepoPath, {
          spawnAgentKey: currentAgentKey,
          spawnModel: currentSelectionSpawnModel,
        });
      }
      return {
        repoPath: nextRepoPath,
        group: currentSelectionCreateSeed.group,
      };
    },
    [
      currentAgentKey,
      currentDrone,
      currentSelectionCreateSeed.group,
      currentSelectionCreateSeed.repoPath,
      currentSelectionSpawnModel,
      effectiveChatInfo,
      normalizeCreateRepoPath,
      selectedDrone,
      setSpawnContextRepoPath,
      updateSpawnContextForRepo,
    ],
  );
  const applyRememberedNewDronePreferences = React.useCallback(
    (repoPathRaw: string) => {
      const repoPath = normalizeCreateRepoPath(repoPathRaw);
      const rememberedPreferences = loadDesktopNewDronePreferences(repoPath);
      const preferences = rememberedPreferences ?? normalizeDesktopNewDronePreferences({});
      if (!preferences) return;
      setDraftCreateMode(preferences.mode);
      setCreateRuntime(preferences.runtime);
      setCreatePersistVolume(preferences.persistVolume);
      setSpawnContextRepoPath(repoPath);
      const syncedSpawnContexts = useDroneHubUiStore.getState().spawnContextByRepoKey;
      if (
        rememberedPreferences &&
        !hasSpawnContextPreferencesForRepo(syncedSpawnContexts, repoPath)
      ) {
        updateSpawnContextForRepo(repoPath, {
          spawnAgentKey: rememberedPreferences.spawnAgentKey,
          spawnModel: rememberedPreferences.spawnModel,
          spawnReasoning: rememberedPreferences.spawnReasoning,
          spawnAgentPermissionMode: rememberedPreferences.spawnAgentPermissionMode,
          spawnApprovalPolicy: rememberedPreferences.spawnApprovalPolicy,
          repoBranchSource: rememberedPreferences.repoBranchSource,
          repoCreateRemoteBranch: rememberedPreferences.repoCreateRemoteBranch,
        });
      }
    },
    [
      normalizeCreateRepoPath,
      setCreatePersistVolume,
      setCreateRuntime,
      setDraftCreateMode,
      setSpawnContextRepoPath,
      updateSpawnContextForRepo,
    ],
  );
  const openDraftChatComposer = React.useCallback(
    (opts?: { repoPath?: string | null; group?: string | null }) => {
      if (!shouldInheritNewDroneContextFromCurrentSelection(opts)) {
        openDraftChatComposerBase(opts);
        const hasRepoOverride = Object.prototype.hasOwnProperty.call(opts ?? {}, 'repoPath');
        applyRememberedNewDronePreferences(
          hasRepoOverride ? String(opts?.repoPath ?? '') : activeRepoPath,
        );
        return;
      }
      const selectionDraftContext = resolveCurrentSelectionDraftContext();
      if (!selectionDraftContext) {
        openDraftChatComposerBase(opts);
        applyRememberedNewDronePreferences(activeRepoPath);
        return;
      }
      openDraftChatComposerBase({
        repoPath: selectionDraftContext.repoPath,
        group: selectionDraftContext.group,
      });
      applyRememberedNewDronePreferences(selectionDraftContext.repoPath);
    },
    [
      activeRepoPath,
      applyRememberedNewDronePreferences,
      openDraftChatComposerBase,
      resolveCurrentSelectionDraftContext,
    ],
  );
  const openCurrentGroupDraftChatComposer = React.useCallback(
    (): boolean => {
      if (selectedGroupMultiChat) return false;
      const selectionDraftContext = resolveCurrentSelectionDraftContext();
      if (!selectionDraftContext) return false;
      openDraftChatComposerBase({
        repoPath: selectionDraftContext.repoPath,
        group: selectionDraftContext.group,
      });
      applyRememberedNewDronePreferences(selectionDraftContext.repoPath);
      return true;
    },
    [
      applyRememberedNewDronePreferences,
      openDraftChatComposerBase,
      resolveCurrentSelectionDraftContext,
      selectedGroupMultiChat,
    ],
  );
  React.useEffect(() => {
    if (!companionWorkspace) return;
    const resolveProposalAgent = (agentKeyRaw: string): ChatAgentConfig => {
      const agentKey = String(agentKeyRaw ?? '').trim();
      const builtin = BUILTIN_AGENT_OPTIONS.find((option) => option.key === agentKey);
      if (builtin) return builtin.agent;
      if (agentKey.startsWith('custom:')) {
        const customId = agentKey.slice('custom:'.length);
        const custom = customAgents.find((agent) => agent.id === customId);
        if (custom) {
          return { kind: 'custom', id: custom.id, label: custom.label, command: custom.command };
        }
      }
      throw new Error(`unknown agent: ${agentKey || '(empty)'}`);
    };
    const configureProposedChat = async (
      droneId: string,
      chatName: string,
      overrides: CompanionProposalChatOverrides,
    ): Promise<void> => {
      const hasOverrides = Boolean(
        overrides.agent ||
        overrides.provider ||
        overrides.model ||
        overrides.reasoning ||
        overrides.agentPermissionMode ||
        overrides.approvalPolicy,
      );
      if (!hasOverrides) return;
      const agent = overrides.agent ? resolveProposalAgent(overrides.agent) : undefined;
      const chatPath = `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}`;
      await requestJson(`${chatPath}/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(agent ? { agent } : {}),
          ...(overrides.provider ? { provider: overrides.provider } : {}),
          ...(overrides.model ? { model: overrides.model } : {}),
          ...(overrides.reasoning ? { reasoning: overrides.reasoning } : {}),
          ...(overrides.agentPermissionMode
            ? { agentPermissionMode: overrides.agentPermissionMode }
            : {}),
          ...(overrides.approvalPolicy
            ? { approvalPolicy: overrides.approvalPolicy }
            : {}),
        }),
      });
      if (!overrides.provider && !overrides.model && !overrides.reasoning) return;
      const metadata = await requestJson<{
        chatId?: string | null;
        agent?: ChatAgentConfig;
      }>(chatPath);
      const chatId = String(metadata.chatId ?? '').trim();
      if (!chatId || metadata.agent?.kind !== 'native') return;
      try {
        await requestJson(`/api/assistant/threads/${encodeURIComponent(chatId)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...(overrides.provider ? { provider: overrides.provider } : {}),
            ...(overrides.model ? { model: overrides.model } : {}),
            ...(overrides.reasoning ? { thinkingLevel: overrides.reasoning } : {}),
          }),
        });
      } catch (error: any) {
        // A brand-new native chat has no assistant thread until its first prompt.
        // Its stored configuration above will be used when that thread is created.
        if (Number(error?.status ?? 0) !== 404) throw error;
      }
    };
    const resolveDroneCreationDefaults = (repoPath: string) => {
      const rememberedPreferences = loadDesktopNewDronePreferences(repoPath);
      const basePreferences =
        rememberedPreferences ?? normalizeDesktopNewDronePreferences({});
      if (!basePreferences) return null;
      const spawnContexts = useDroneHubUiStore.getState().spawnContextByRepoKey;
      return resolveCompanionDroneCreationPreferences({
        remembered: rememberedPreferences,
        defaults: basePreferences,
        spawnContext: resolveSpawnContextPreferencesForRepo(spawnContexts, repoPath),
        hasSpawnContext: hasSpawnContextPreferencesForRepo(spawnContexts, repoPath),
      });
    };
    const organize = async (operation: CompanionOrganizationOperation) =>
      await requestJson<Record<string, unknown>>('/api/companion/organization', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(operation),
      });
    return companionWorkspace.registerWorkspaceTarget({
      openWorkspaceFiles: (args) => companionEditorFiles.open(args),
      setEditorFilePresentation: (args) => companionEditorFiles.present(args),
      getWorkspaceWindowLayout: () => companionEditorFiles.readLayout(),
      arrangeWorkspaceWindows: (args) => workspaceWindowLayout.arrange(currentDrone?.id ?? '', args),
      getChatWindowLayout: () => chatWindowLayout.read(currentDrone?.id ?? ''),
      arrangeChatWindows: (args) => chatWindowLayout.arrange(currentDrone?.id ?? '', args),
      resolveDroneName: (droneId) => {
        const drone = droneByIdRef.current[String(droneId ?? '').trim()];
        return drone ? String(drone.name ?? '').trim() || drone.id : null;
      },
      resolveDroneCreationDefaults,
      getAppContext: () => {
        const focused = focusedChatIdentity(
          document,
          currentDrone ? { droneId: currentDrone.id, chatName: selectedChat || 'default' } : null,
        );
        const focusedDrone = focused
          ? droneByIdRef.current[focused.droneId] ?? (currentDrone?.id === focused.droneId ? currentDrone : null)
          : null;
        return {
          appView,
          activeRepoPath: focusedDrone ? focusedDrone.repoPath || null : activeRepoPath || null,
          selectedDrone: focusedDrone
            ? {
                id: focusedDrone.id,
                name: focusedDrone.name,
                repoPath: focusedDrone.repoPath || null,
                chatCount: focusedDrone.chats?.length ?? 1,
              }
            : null,
          selectedChat: focused?.chatName ?? null,
          mainChat: currentDrone ? selectedChat || 'default' : null,
          mainDroneId: currentDrone?.id ?? null,
          selectedDroneIds: [...selectedDroneIds],
          activePane: rightPanelTab,
          visiblePanes: visibleToolTabs,
          openFile: openedEditorFile?.path
            ? {
                path: openedEditorFile.path,
                // A file of another workspace shown in this drone's editor.
                ...(currentDrone && openedEditorFile.droneId !== currentDrone.id
                  ? { workspace: editorWorkspaceOf(openedEditorFile.droneId)?.name ?? openedEditorFile.droneId }
                  : {}),
              }
            : null,
        };
      },
      executeProposal: async (proposal, executionContext, onProgress) =>
        await executeCompanionProposal(proposal, {
          createChatGroup: organize,
          renameChatGroup: organize,
          deleteChatGroup: organize,
          setDroneGroup: organize,
          moveChats: organize,
          createGroup: async (operation) => {
            const repoPath = operation.repoPath ?? executionContext.defaultRepoPath;
            await requestJson('/api/groups', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ name: operation.name, repoPath }),
            });
            return { name: operation.name, repoPath: repoPath || null };
          },
          deleteGroup: async (operation) => {
            const repoPath = operation.repoPath ?? executionContext.defaultRepoPath;
            const groupRef = repoPath === activeRepoPath
              ? registryGroupIdByName[operation.name] ?? operation.name
              : operation.name;
            await requestJson(
              `/api/groups/${encodeURIComponent(groupRef)}?repoPath=${encodeURIComponent(repoPath)}`,
              { method: 'DELETE' },
            );
            return { name: operation.name, repoPath: repoPath || null };
          },
          renameGroup: async (operation) => {
            const repoPath = operation.repoPath ?? executionContext.defaultRepoPath;
            const groupRef = repoPath === activeRepoPath
              ? registryGroupIdByName[operation.name] ?? operation.name
              : operation.name;
            await requestJson(`/api/groups/${encodeURIComponent(groupRef)}/rename`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ newName: operation.newName, repoPath }),
            });
            return { oldName: operation.name, newName: operation.newName, repoPath: repoPath || null };
          },
          createDrone: async (operation) => {
            const repoPath = operation.repoPath ?? executionContext.defaultRepoPath;
            const creationPreferences = resolveDroneCreationDefaults(repoPath);
            if (!creationPreferences) throw new Error('could not resolve new-drone preferences');
            const effectiveCreationPreferences = {
              ...creationPreferences,
              ...(operation.runtime ? { runtime: operation.runtime } : {}),
              ...(operation.persistVolume === undefined
                ? {}
                : { persistVolume: operation.persistVolume }),
              ...(operation.agent ? { spawnAgentKey: operation.agent } : {}),
              ...(operation.model ? { spawnModel: operation.model } : {}),
              ...(operation.reasoning ? { spawnReasoning: operation.reasoning } : {}),
              ...(operation.agentPermissionMode
                ? { spawnAgentPermissionMode: operation.agentPermissionMode }
                : {}),
              ...(operation.approvalPolicy
                ? { spawnApprovalPolicy: operation.approvalPolicy }
                : {}),
              ...(operation.repoBranchSource || operation.remoteBranch
                ? { repoBranchSource: operation.repoBranchSource ?? 'remote' }
                : {}),
              ...(operation.remoteBranch
                ? { repoCreateRemoteBranch: operation.remoteBranch }
                : {}),
            };
            const effectiveAgent = resolveProposalAgent(effectiveCreationPreferences.spawnAgentKey);
            if (operation.provider && effectiveAgent.kind !== 'native') {
              throw new Error('provider overrides require the native agent');
            }
            if (
              effectiveCreationPreferences.runtime === 'host' &&
              effectiveAgent.kind === 'custom'
            ) {
              throw new Error('Host runtime currently supports builtin agents only.');
            }
            if (
              effectiveCreationPreferences.runtime === 'host' &&
              (operation.persistVolume !== undefined ||
                operation.repoBranchSource === 'remote' ||
                operation.remoteBranch)
            ) {
              throw new Error('Volume and remote branch overrides require a container drone.');
            }
            let creationError = '';
            let created: { droneId: string; droneName: string } | null = null;
            // Read before creating anything: a bad path must fail the operation, not leave a drone without its files.
            const attachments = await readCompanionProposalAttachments(operation.attachmentPaths);
            const ok = await createDroneFromDraft({
              name: operation.name,
              prompt: operation.prompt,
              attachments,
              repoPath,
              group: operation.group,
              creationPreferences: effectiveCreationPreferences,
              seedProvider: operation.provider,
              rememberPreferences: false,
              isolatedContext: true,
              createMode: 'with-chat',
              createAsDraft: operation.draft === true,
              selectOnSuccess: false,
              autoRename: !operation.name,
              autoRenamePrompt: operation.prompt,
              onCreated: (result) => {
                created = result;
              },
              onError: (message) => {
                creationError = message;
              },
            });
            if (!ok && creationError) throw new Error(creationError);
            if (!ok || !created) throw new Error('Drone creation finished without reporting a drone id.');
            return created;
          },
          cloneDrone: async (operation) => {
            const source = droneByIdRef.current[operation.sourceDroneId];
            if (!source) throw new Error(`unknown source drone: ${operation.sourceDroneId}`);
            if (String(source.runtime ?? 'container').trim().toLowerCase() === 'host') {
              throw new Error('Host runtime drones cannot be cloned.');
            }
            const sourceRepoPath =
              source.repoAttached === false ? '' : String(source.repoPath ?? '').trim();
            const repoPath = operation.repoPath ?? sourceRepoPath;
            const group = operation.group === undefined
              ? String(source.group ?? '').trim()
              : operation.group;
            const response = await requestJson<{ id?: string; name?: string; droneId?: string }>(
              '/api/drones',
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  name: operation.name,
                  runtime: 'container',
                  group,
                  repoPath,
                  persistVolume: source.persistVolume !== false,
                  cloneFrom: source.id,
                  cloneChats: operation.cloneChats !== false,
                }),
              },
            );
            const droneId = String(response.id ?? response.droneId ?? '').trim();
            if (!droneId) throw new Error('clone drone did not return an id');
            return { droneId, droneName: String(response.name ?? operation.name).trim() };
          },
          deleteDrone: async (operation) => {
            const deleted = await deleteDrone(operation.droneId, {
              confirmed: true,
              showAlert: false,
            });
            if (!deleted) throw new Error(`could not delete drone: ${operation.droneId}`);
            return { droneId: operation.droneId };
          },
          renameDrone: async (operation) => {
            const renamed = await renameDroneTo(operation.droneId, operation.newName, {
              showAlert: false,
              source: 'companion-proposal',
            });
            if (!renamed.ok) throw new Error(renamed.error);
            return { droneId: operation.droneId, name: operation.newName };
          },
          createChat: async (operation) => {
            const chatId = newChatId(operation.droneId, operation.chatName);
            try {
              await requestJson(`/api/drones/${encodeURIComponent(operation.droneId)}/chats`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  name: operation.chatName,
                  chatId,
                  ...(operation.copyFromChat ? { copyFromChat: operation.copyFromChat } : {}),
                  ...(operation.copyFromChat ? { mode: 'copy-config' } : {}),
                  ...(operation.draft ? { draft: true } : {}),
                }),
              });
            } catch (error) {
              forgetNewChatId(operation.droneId, operation.chatName, chatId);
              throw error;
            }
            await configureProposedChat(operation.droneId, operation.chatName, operation);
            return { droneId: operation.droneId, chatName: operation.chatName };
          },
          cloneChat: async (operation) => {
            const chatId = newChatId(operation.droneId, operation.chatName);
            try {
              await requestJson(`/api/drones/${encodeURIComponent(operation.droneId)}/chats`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  name: operation.chatName,
                  chatId,
                  copyFromChat: operation.sourceChat,
                  mode: 'fork',
                  ...(operation.sideChat === true ? { sideChat: true } : {}),
                  ...(operation.draft ? { draft: true } : {}),
                }),
              });
            } catch (error) {
              forgetNewChatId(operation.droneId, operation.chatName, chatId);
              throw error;
            }
            return {
              droneId: operation.droneId,
              sourceChat: operation.sourceChat,
              chatName: operation.chatName,
            };
          },
          deleteChat: async (operation) => {
            await requestJson(
              `/api/drones/${encodeURIComponent(operation.droneId)}/chats/${chatPathRef(operation.droneId, operation.chatName)}`,
              { method: 'DELETE' },
            );
            deleteChatRuntimeCache(
              chatRuntimeCacheKey(operation.droneId, operation.chatName),
            );
            useDetachedChatStore.getState().forgetChat(operation.droneId, operation.chatName);
            return { droneId: operation.droneId, chatName: operation.chatName };
          },
          renameChat: async (operation) => {
            await requestJson(
              `/api/drones/${encodeURIComponent(operation.droneId)}/chats/${chatPathRef(operation.droneId, operation.chatName)}/rename`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ newName: operation.newName }),
              },
            );
            followChatRename(operation.droneId, operation.chatName, operation.newName);
            return {
              droneId: operation.droneId,
              oldName: operation.chatName,
              chatName: operation.newName,
            };
          },
          sendMessage: async (operation) => {
            const listed = operation.chatName ? null : await requestJson<{ chats: string[] }>(
              `/api/drones/${encodeURIComponent(operation.droneId)}/chats`,
            );
            const chatName = operation.chatName ?? (listed?.chats.includes('default') ? 'default' : [...(listed?.chats ?? [])].sort()[0] ?? 'default');
            const attachments = await readCompanionProposalAttachments(operation.attachmentPaths);
            const userTimeZone = clientTimeZone();
            const response = await requestJson<{
              ok: true;
              promptId: string;
              pendingState?: string;
            }>(
              `/api/drones/${encodeURIComponent(operation.droneId)}/chats/${chatPathRef(operation.droneId, chatName)}/prompt`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  prompt: operation.message,
                  attachments,
                  deliveryMode: operation.delivery ?? 'queue',
                  submittedAt: new Date().toISOString(),
                  submissionSource: 'assistant-tool',
                  ...(userTimeZone ? { userTimeZone } : {}),
                }),
              },
            );
            return {
              droneId: operation.droneId,
              chatName,
              promptId: response.promptId,
              status: response.pendingState ?? 'queued',
            };
          },
        }, { onProgress }),
      openDroneChat: (args) => {
        const droneId = String(args.droneId ?? '').trim();
        const drone = droneByIdRef.current[droneId];
        if (!drone) throw new Error(`unknown drone: ${droneId || '(empty)'}`);
        const requestedChatName = String(args.chatName ?? '').trim();
        const chats = [
          ...normalizedDroneChats(drone, { includeDefaultWhenEmpty: true }),
          ...(drone.workflowChats ?? []),
        ];
        const chatName = resolveCompanionChatName(chats, requestedChatName);
        if (!chatName) throw new Error(`unknown chat: ${droneId}/${requestedChatName || '(none)'}`);
        const repoPath = String(drone.repoPath ?? '').trim();
        const droneName = String(drone.name ?? '').trim() || droneId;
        setActiveRepoPath(repoPath);
        expandGroupsForDroneIds([droneId]);
        selectDroneChat(droneId, chatName);
        return { ok: true, droneId, droneName, repoPath: repoPath || null, chatName };
      },
      highlightDrones: (args) => {
        const droneIds = Array.from(new Set(
          (Array.isArray(args.droneIds) ? args.droneIds : [])
            .map((value) => String(value ?? '').trim())
            .filter((droneId) => Boolean(droneId && droneByIdRef.current[droneId])),
        ));
        if (droneIds.length === 0) throw new Error('No matching drones are available to highlight.');
        expandGroupsForDroneIds(droneIds);
        setHighlightedDroneIds(new Set(droneIds));
        if (highlightClearTimerRef.current != null) window.clearTimeout(highlightClearTimerRef.current);
        const requestedDuration = Number(args.durationMs);
        const durationMs = Number.isFinite(requestedDuration)
          ? Math.max(1_000, Math.min(60_000, Math.floor(requestedDuration)))
          : 10_000;
        highlightClearTimerRef.current = window.setTimeout(() => {
          highlightClearTimerRef.current = null;
          setHighlightedDroneIds(new Set());
        }, durationMs);
        return { ok: true, droneIds, durationMs };
      },
    });
  }, [
    activeRepoPath,
    appView,
    createDroneFromDraft,
    currentDrone,
    customAgents,
    companionWorkspace,
    deleteDrone,
    editorWorkspaceOf,
    expandGroupsForDroneIds,
    openedEditorFile,
    rightPanelTab,
    registryGroupIdByName,
    renameDroneTo,
    selectedChat,
    selectedDroneIds,
    selectDroneChat,
    setActiveRepoPath,
    visibleToolTabs,
  ]);
  React.useEffect(() => {
    rememberSeenModels([currentModel, ...chatModels.map((model) => model.id)]);
  }, [chatModels, currentModel, rememberSeenModels]);
  React.useEffect(() => {
    // Creation selects the new drone before the draft workspace closes. Keep
    // the draft's repository (and its model preferences) until that handoff.
    if (draftChat) return;
    const droneId = String(selectedDrone ?? '').trim();
    const chatName = String(selectedChat ?? '').trim() || 'default';
    if (!droneId) {
      lastSyncedCanvasRepoContextRef.current = '';
      return;
    }
    const contextKey = `${droneId}\u0000${chatName}`;
    if (lastSyncedCanvasRepoContextRef.current === contextKey) return;
    const nextRepoPath = normalizeCreateRepoPath(
      currentDroneRepoAttached ? currentDroneRepoPath : '',
    );
    setChatHeaderRepoPath((prev) => (prev === nextRepoPath ? prev : nextRepoPath));
    lastSyncedCanvasRepoContextRef.current = contextKey;
  }, [
    currentDroneRepoAttached,
    currentDroneRepoPath,
    draftChat,
    normalizeCreateRepoPath,
    selectedChat,
    selectedDrone,
    setChatHeaderRepoPath,
  ]);
  React.useEffect(() => {
    const droneId = String(selectedDrone ?? '').trim();
    const chatName = String(selectedChat ?? '').trim() || 'default';
    if (!droneId) return;
    const selectedDroneName = String(currentDrone?.name ?? '').trim();
    const chatInfoDroneName = String(effectiveChatInfo?.name ?? '').trim();
    const chatInfoChatName = String(effectiveChatInfo?.chat ?? '').trim() || 'default';
    if (
      !effectiveChatInfo ||
      !selectedDroneName ||
      chatInfoDroneName !== selectedDroneName ||
      chatInfoChatName !== chatName
    ) {
      return;
    }
    const nextAgentKey =
      effectiveChatInfo.agent.kind === 'builtin'
        ? `builtin:${effectiveChatInfo.agent.id}`
        : effectiveChatInfo.agent.kind === 'custom'
          ? `custom:${effectiveChatInfo.agent.id}`
          : 'native';
    const nextModel =
      effectiveChatInfo.agent.kind !== 'custom' ? String(effectiveChatInfo.model ?? '') : '';
    updateSpawnContextForRepo(currentDroneRepoAttached ? currentDroneRepoPath : '', {
      spawnAgentKey: nextAgentKey,
      spawnModel: nextModel,
      spawnReasoning: String(effectiveChatInfo.reasoning ?? '').trim(),
      spawnAgentPermissionMode: effectiveChatInfo.agentPermissionMode ?? 'execute',
      spawnApprovalPolicy: effectiveChatInfo.approvalPolicy ?? 'ask',
    });
  }, [
    currentDroneRepoAttached,
    currentDroneRepoPath,
    currentDrone?.name,
    effectiveChatInfo,
    selectedChat,
    selectedDrone,
    updateSpawnContextForRepo,
  ]);
  const selectedChatUsesDroneBusyStatus =
    chatUiMode === 'cli' ||
    (currentAgent.kind === 'native' &&
      currentDrone?.draft !== true &&
      currentDrone?.hubPhase !== 'draft' &&
      currentDrone?.draftChats?.[String(selectedChat ?? '').trim() || 'default'] !== true);
  const currentDroneBusy =
    currentDrone && !isDroneStartingOrSeeding(currentDrone.hubPhase)
      ? selectedChatRespondingStatus({
          includeDroneBusy: selectedChatUsesDroneBusyStatus,
          droneBusy: Boolean(currentDrone.busy),
          selectedIsResponding,
        })
      : false;
  const selectedChatNodeId = createCanvasChatNodeId(
    String(selectedDrone ?? '').trim(),
    String(selectedChat ?? '').trim() || 'default',
  );
  useLocalChatBusy(selectedChatNodeId, selectedIsResponding);
  const busyChatNodeIdSet = React.useMemo(() => {
    const out = new Set<string>();
    for (const drone of drones) {
      for (const nodeId of busyChatNodeIdsForDrone(drone)) out.add(nodeId);
    }
    if (selectedChatNodeId && selectedIsResponding) out.add(selectedChatNodeId);
    for (const [nodeId, count] of Object.entries(localBusyChatCountByNodeId)) {
      if (count > 0) out.add(nodeId);
    }
    return out;
  }, [drones, localBusyChatCountByNodeId, selectedChatNodeId, selectedIsResponding]);
  const busyDebugLastSidebarSignatureRef = React.useRef('');
  React.useEffect(() => {
    if (!droneHubBusyDebugEnabled()) return;
    const busyChatNodeIds = Array.from(busyChatNodeIdSet).sort();
    const signature = JSON.stringify({
      busyChatNodeIds,
      selectedDrone: String(selectedDrone ?? '').trim(),
      selectedChat: String(selectedChat ?? '').trim() || 'default',
      selectedIsResponding,
    });
    if (busyDebugLastSidebarSignatureRef.current === signature) return;
    busyDebugLastSidebarSignatureRef.current = signature;
    console.debug('[DroneHub][busy-debug] sidebar busy state', {
      busyChatNodeIds,
      selectedDrone,
      selectedChat: String(selectedChat ?? '').trim() || 'default',
      selectedIsResponding,
    });
  }, [busyChatNodeIdSet, selectedChat, selectedDrone, selectedIsResponding]);
  const chatNodeStateById = React.useMemo(() => {
    const out: Record<
      string,
      {
        statusOk: boolean;
        statusError: string | null;
        statusChecking?: boolean;
        hubPhase?: DroneSummary['hubPhase'];
        hubMessage?: DroneSummary['hubMessage'];
        busy: boolean;
        unreadAgentMessage: boolean;
        lastAgentSnippet: string | null;
      }
    > = {};
    for (const drone of drones) {
      const droneId = String(drone?.id ?? '').trim();
      if (!droneId) continue;
      // Side chats have cards on the canvas too.
      for (const chatName of normalizedDroneChats(drone, { includeDefaultWhenEmpty: true, includeSideChats: true })) {
        const nodeId = createCanvasChatNodeId(droneId, chatName);
        if (!nodeId) continue;
        out[nodeId] = {
          statusOk: Boolean(drone.statusOk),
          statusError: drone.statusError ?? null,
          statusChecking: drone.statusChecking,
          hubPhase: drone.hubPhase,
          hubMessage: drone.hubMessage,
          busy: busyChatNodeIdSet.has(nodeId),
          unreadAgentMessage: unreadAgentMessageByChatNodeId[nodeId] === true,
          lastAgentSnippet: lastAgentSnippetByChatNodeId[nodeId] ?? null,
        };
      }
    }
    return out;
  }, [busyChatNodeIdSet, drones, lastAgentSnippetByChatNodeId, unreadAgentMessageByChatNodeId]);
  const showRespondingAsStatusInHeader =
    Boolean(currentDroneBusy) &&
    Boolean(currentDrone?.statusOk) &&
    currentDrone?.hubPhase !== 'error';
  const currentCustomAgentMissing =
    currentAgent.kind === 'custom' && !customAgents.some((a) => a.id === currentAgent.id);
  const currentDroneAllowsCustomAgents =
    String(currentDrone?.runtime ?? '')
      .trim()
      .toLowerCase() !== 'host';
  const agentControlBusy =
    loadingChatInfo ||
    Boolean(openingTerminal) ||
    Boolean(openingEditor) ||
    isDroneStartingOrSeeding(currentDrone?.hubPhase);
  const agentLocked =
    effectiveChatInfo?.agentLocked === true ||
    Boolean(transcripts?.length) ||
    visiblePendingPromptsWithStartup.length > 0;
  const agentDisabled = agentControlBusy || agentLocked;
  const modelControlEnabled = currentAgent.kind === 'builtin';
  const modelDisabled = agentControlBusy || !modelControlEnabled;
  const {
    availableChatModels,
    createRepoMenuEntries,
    spawnAgentMenuEntries,
    toolbarAgentMenuEntries,
    agentLabel,
    pickAgentValue,
  } = useDroneHubToolbarMenuState({
    chatModels,
    currentModel,
    registeredRepoPaths,
    customAgents,
    allowCustomAgents: currentDroneAllowsCustomAgents,
    builtinAgentOptions,
    currentAgent,
    currentCustomAgentMissing,
    currentAgentKey,
    agentLocked,
    setChatAgent,
    handleSetAgentFailure,
    setCustomAgentError,
    setNewCustomAgentLabel,
    setNewCustomAgentCommand,
    setCustomAgentModalOpen,
  });
  const focusEditorPane = React.useCallback(() => {
    requestRightPanelTab('editor');
  }, [requestRightPanelTab]);
  const pathNavigationVersion = React.useRef(0);
  const [explorerReveal, setExplorerReveal] = React.useState<{ path: string; sequence: number; kind?: 'file' | 'directory' } | null>(null);
  // Everything that reveals or opens one of the drone's files brings its explorer back to the drone's own files.
  const revealFileInExplorer = React.useCallback((path: string) => {
    showOwnDroneFiles();
    setCurrentFsPath(workspaceExplorerLocation(defaultFsPathForCurrentDrone, path).root);
    setExplorerReveal({ path, sequence: ++pathNavigationVersion.current, kind: 'file' });
  }, [defaultFsPathForCurrentDrone, setCurrentFsPath, showOwnDroneFiles]);
  revealSavedUntitledFileRef.current = revealFileInExplorer;
  const [pendingFileOpen, setPendingFileOpen] = React.useState<{ droneId: string; path: string } | null>(null);
  const activateOpenedEditorFileTab = React.useCallback(
    (tabId: string) => {
      pathNavigationVersion.current += 1;
      setPendingFileOpen(null);
      const tab = openedEditorFileTabs.find((entry) => entry.tabId === tabId);
      if (tab && !tab.untitled) {
        if (tab.droneId && tab.droneId !== currentDroneId) revealInRootOf(tab.droneId, tab.path);
        else revealFileInExplorer(tab.path);
      }
      setActiveOpenedFileTab(tabId);
    },
    [currentDroneId, openedEditorFileTabs, revealFileInExplorer, revealInRootOf, setActiveOpenedFileTab],
  );
  /**
   * Opens a file of another workspace (`droneId` as the file routes name it) in the drone's editor and shows it
   * under its root; `rootId` names a root just added, which the roots do not list yet.
   */
  const openRootFileInEditor = React.useCallback(
    (target: { droneId: string; path: string; name?: string; line?: number | null; column?: number | null }, rootId?: string) => {
      if (!currentDroneId) return;
      pathNavigationVersion.current += 1;
      setPendingFileOpen(null);
      const name = String(target.name ?? '').trim() || target.path.split('/').filter(Boolean).pop() || target.path;
      if (rootId) revealInExplorerRoot(explorerKey, rootId, target.path);
      else revealInRootOf(target.droneId, target.path);
      openEditorFile({ path: target.path, name, line: target.line, column: target.column, droneId: target.droneId });
      focusEditorPane();
    },
    [currentDroneId, explorerKey, focusEditorPane, openEditorFile, revealInRootOf],
  );
  const explorerRootsEditor = React.useMemo<ExplorerRootsEditor>(() => ({
    activeFile: openedEditorFile && !openedEditorFile.untitled ? { droneId: openedEditorFile.droneId, path: openedEditorFile.path } : null,
    onOpenFile: (root, entry) => openRootFileInEditor({ droneId: root.drone.id, path: entry.path, name: entry.name }),
    onConfirmCloseOpenedFilesForPaths: (droneId, paths, actionLabel) => confirmCloseOpenedFileTabsForPaths(paths, actionLabel, droneId),
    onCloseOpenedFilesForPaths: (droneId, paths) => closeOpenedFileTabsForPaths(paths, droneId),
    onRemapOpenedFilesForPathChange: (droneId, sourcePath, targetPath) => remapOpenedFileTabsForPathChange(sourcePath, targetPath, droneId),
    fileDictation: { appendLine: appendAndSaveFileDictationLine, open: openRootFileInEditor },
  }), [
    appendAndSaveFileDictationLine, closeOpenedFileTabsForPaths, confirmCloseOpenedFileTabsForPaths, openRootFileInEditor, remapOpenedFileTabsForPathChange,
    openedEditorFile?.droneId, openedEditorFile?.path, openedEditorFile?.untitled, // eslint-disable-line react-hooks/exhaustive-deps
  ]);
  React.useEffect(() => {
    pathNavigationVersion.current += 1;
    setExplorerReveal(null);
    setPendingFileOpen(null);
    return () => { pathNavigationVersion.current += 1; };
  }, [currentDrone?.id]);
  const companionEditorSession = React.useMemo(() => Symbol(), [currentDrone?.id, currentDrone?.cwd, currentDrone?.repoPath, appView]);
  companionEditorTarget.current = currentDrone ? {
    droneId: currentDrone.id, session: companionEditorSession, tabs: openedEditorFileTabs,
    accept: (data) => { showOwnDroneFiles(); return acceptCompanionFile(currentDrone.id, data); },
    activate: (tabId) => setActiveOpenedFileTab(tabId),
  } : null;
  const openFileInFilesPane = React.useCallback(
    (next: { path: string; name: string; line?: number | null; column?: number | null }) => {
      const resolvedPath = normalizeWorkspaceLinkPath(resolveDroneFileOpenPath(currentDrone, next.path));
      if (!resolvedPath) return;
      const name =
        String(next.name ?? '').trim() ||
        resolvedPath.split('/').filter(Boolean).pop() ||
        resolvedPath;
      const version = ++pathNavigationVersion.current;
      const droneId = currentDrone?.id;
      if (!droneId) return;
      showOwnDroneFiles();
      const diagnosticId = beginDesktopWorkspaceLoad('file-open', droneId, resolvedPath);
      const knownFile = Boolean(next.line) || openedEditorFileTabs.some((tab) => tab.droneId === droneId && tab.path === resolvedPath) ||
        fsEntries.some((entry) => entry.kind === 'file' && normalizeWorkspaceLinkPath(entry.path) === resolvedPath);
      if (knownFile) {
        focusEditorPane();
        const cached = openedEditorFileTabs.some((tab) => tab.droneId === droneId && tab.path === resolvedPath);
        desktopWorkspaceLoads.mark(diagnosticId, 'openTabHit', cached ? 1 : 0);
        setPendingFileOpen(null);
        revealFileInExplorer(resolvedPath);
        openEditorFile({ ...next, path: resolvedPath, name });
        return;
      }
      setPendingFileOpen({ droneId, path: resolvedPath });
      void (async () => {
        const { directory, initialRead } = await prepareWorkspaceFileOpen(
          () => readDesktopFile(requestJson, droneId, resolvedPath),
          () => workspaceLinkIsDirectory(resolvedPath, (parent) =>
            requestJson(`/api/drones/${encodeURIComponent(droneId)}/fs/list?path=${encodeURIComponent(parent)}`),
          ),
        );
        if (version !== pathNavigationVersion.current) return;
        desktopWorkspaceLoads.mark(diagnosticId, 'pathResolved');
        setPendingFileOpen(null);
        if (directory) {
          requestFileExplorerOpen(droneId);
          desktopWorkspaceLoads.mark(diagnosticId, 'directoryLink', 1);
          const root = normalizeWorkspaceLinkPath(defaultFsPathForCurrentDrone);
          setCurrentFsPath(root && resolvedPath !== root && (root === '/' || resolvedPath.startsWith(`${root}/`))
            ? root : workspaceLinkParent(resolvedPath));
          setExplorerReveal({ path: resolvedPath, sequence: version, kind: 'directory' });
          desktopWorkspaceLoads.committed(diagnosticId);
        } else {
          focusEditorPane();
          revealFileInExplorer(resolvedPath);
          openEditorFile({ ...next, path: resolvedPath, name, initialRead });
        }
      })();
    },
    [currentDrone, defaultFsPathForCurrentDrone, focusEditorPane, fsEntries, openedEditorFileTabs, openEditorFile, revealFileInExplorer, setCurrentFsPath, showOwnDroneFiles],
  );

  // Brings the Hub to one drone's workspace, leaving any home, draft, or group view.
  const showDroneWorkspace = React.useCallback(
    (droneIdRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      const targetDrone = droneByIdRef.current[droneId];
      if (targetDrone) setActiveRepoPath(String(targetDrone.repoPath ?? '').trim());
      setAppView('workspace');
      setHomeOpen(false);
      setSelectedGroupMultiChat(null);
      setDraftChat(null);
      setDraftCreateOpen(false);
      setDraftCreateError(null);
      setSelectedDrone(droneId);
      setSelectedDroneIds([droneId]);
    },
    [
      setActiveRepoPath,
      setAppView,
      setDraftChat,
      setDraftCreateError,
      setDraftCreateOpen,
      setHomeOpen,
      setSelectedDrone,
      setSelectedDroneIds,
      setSelectedGroupMultiChat,
    ],
  );
  const openFileDictationTarget = React.useCallback(
    (target: { droneId: string; path: string; name: string }) => {
      const droneId = String(target.droneId ?? '').trim();
      const path = String(target.path ?? '').trim();
      if (!droneId || !path) return;
      pathNavigationVersion.current += 1;
      setPendingFileOpen(null);
      const name =
        String(target.name ?? '').trim() || path.split('/').filter(Boolean).pop() || path;
      // A file of another workspace this drone's editor shows (a folder workspace is no drone to go to).
      const targetDrone = droneByIdRef.current[droneId];
      const inThisEditor = droneId !== currentDroneId && openedEditorFileTabs.some((tab) => tab.droneId === droneId && tab.path === path);
      if (inThisEditor || !targetDrone) {
        openRootFileInEditor({ droneId, path, name });
        return;
      }
      setFsPathForDrone(targetDrone, droneHomePath(targetDrone));
      setExplorerRootOpen(currentTopicId ? topicExplorerKey(currentTopicId) : droneId, OWN_EXPLORER_ROOT, true);
      showDroneWorkspace(droneId);
      openEditorLocation({ droneId, path, name });
      requestRightPanelTab('editor');
    },
    [currentDroneId, currentTopicId, openEditorLocation, openRootFileInEditor, openedEditorFileTabs, requestRightPanelTab, setFsPathForDrone, showDroneWorkspace],
  );
  const openFileInPanelFromFilesPane = React.useCallback(
    (next: {
      path: string;
      name: string;
      line?: number | null;
      column?: number | null;
    }): boolean => {
      const droneId = String(currentDrone?.id ?? '').trim();
      const resolvedPath = resolveDroneFileOpenPath(currentDrone, next.path);
      if (!droneId || !resolvedPath) return false;
      const name =
        String(next.name ?? '').trim() ||
        resolvedPath.split('/').filter(Boolean).pop() ||
        resolvedPath;
      pathNavigationVersion.current += 1;
      setPendingFileOpen(null);
      revealFileInExplorer(resolvedPath);
      openEditorFile({ ...next, path: resolvedPath, name });
      focusEditorPane();
      return true;
    },
    [currentDrone, focusEditorPane, openEditorFile, revealFileInExplorer],
  );

  const createUntitledFileFromShortcut = React.useCallback(() => {
    if (!currentDrone?.id) return false;
    focusEditorPane();
    return createUntitledFile() != null;
  }, [currentDrone?.id, createUntitledFile, focusEditorPane]);

  const openQuickOpenFromShortcut = React.useCallback(() => {
    if (!currentDrone?.id) return false;
    focusEditorPane();
    openQuickOpen();
    return true;
  }, [currentDrone?.id, focusEditorPane, openQuickOpen]);

  const revealEditorLocationFromRoot = React.useCallback(
    (pathRaw: string) => {
      const resolvedPath = resolveDroneFileOpenPath(currentDrone, pathRaw);
      if (!resolvedPath) return;
      pathNavigationVersion.current += 1;
      setPendingFileOpen(null);
      revealFileInExplorer(resolvedPath);
      focusEditorPane();
    },
    [currentDrone, focusEditorPane, revealFileInExplorer],
  );
  /** Shows where Back or Forward went: under the drone's own files, or under the root of the workspace it is in. */
  const revealEditorLocation = React.useCallback(
    (location: { droneId: string; path: string }) => {
      if (location.droneId && location.droneId !== currentDrone?.id) {
        revealInRootOf(location.droneId, location.path);
        focusEditorPane();
      } else {
        revealEditorLocationFromRoot(location.path);
      }
    },
    [currentDrone?.id, focusEditorPane, revealEditorLocationFromRoot, revealInRootOf],
  );

  const goBackEditorLocationFromShortcut = React.useCallback(() => {
    const location = goBackLocation();
    if (!location) return false;
    revealEditorLocation(location);
    return true;
  }, [goBackLocation, revealEditorLocation]);

  const goForwardEditorLocationFromShortcut = React.useCallback(() => {
    const location = goForwardLocation();
    if (!location) return false;
    revealEditorLocation(location);
    return true;
  }, [goForwardLocation, revealEditorLocation]);
  const anyQuickOpenOpen = quickOpenOpen;

  React.useEffect(() => {
    const isBackShortcut = (event: KeyboardEvent): boolean =>
      event.key === 'ArrowLeft' &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey;
    const isForwardShortcut = (event: KeyboardEvent): boolean =>
      event.key === 'ArrowRight' &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (anyQuickOpenOpen) return;
      if (isBackShortcut(event)) {
        if (!goBackEditorLocationFromShortcut()) return;
        event.preventDefault();
        return;
      }
      if (isForwardShortcut(event)) {
        if (!goForwardEditorLocationFromShortcut()) return;
        event.preventDefault();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [anyQuickOpenOpen, goBackEditorLocationFromShortcut, goForwardEditorLocationFromShortcut]);

  const openMarkdownFileReference = React.useCallback(
    (ref: MarkdownFileReference) => {
      recordUiAction({ action: 'chat-file-link', droneId: currentDrone?.id, path: ref.path, line: ref.line, column: ref.column });
      if (ref.link) {
        openWorkspaceLink(ref.link);
        return;
      }
      const containerPath = resolveDroneFileOpenPath(currentDrone, ref.path);
      if (!containerPath) return;
      const name = containerPath.split('/').filter(Boolean).pop() || containerPath;
      openFileInFilesPane({
        path: containerPath,
        name,
        line: ref.line,
        column: ref.column,
      });
    },
    [currentDrone, openFileInFilesPane],
  );
  // Consume navigation requests here, after this model's editor restoration
  // and path-navigation reset effects. Child workspace effects run too early
  // and their file reads would be invalidated by the parent reset.
  React.useEffect(() => {
    if (!currentDrone) return;
    const openFile = () => {
      const request = consumeChatFileOpen(currentDrone.id);
      if (request) openMarkdownFileReference(request.ref);
    };
    openFile();
    window.addEventListener(CHAT_OPEN_FILE_EVENT, openFile);
    return () => window.removeEventListener(CHAT_OPEN_FILE_EVENT, openFile);
  }, [currentDrone?.id, openMarkdownFileReference]);
  // Workspace links (`workspace://Guides/notes.md#L4`) from chats, previews and windows: a file of the drone's own
  // workspace opens as any of its files; another workspace's opens in the drone's editor and under that workspace's
  // root in the File Explorer, which is added when the explorer does not show it yet.
  React.useEffect(() => {
    if (!currentDrone) {
      // Files open in a drone's editor; with none shown there is nowhere to open one.
      const onOpenWithoutDrone = () => showShortcutToast('Open a drone to follow workspace links.', 'Workspace link');
      window.addEventListener(OPEN_WORKSPACE_LINK_EVENT, onOpenWithoutDrone);
      return () => window.removeEventListener(OPEN_WORKSPACE_LINK_EVENT, onOpenWithoutDrone);
    }
    const drone = currentDrone;
    const onOpen = (event: Event) => {
      const raw = (event as CustomEvent<OpenWorkspaceLinkDetail>).detail?.link ?? '';
      void (async () => {
        try {
          const resolved = await resolveWorkspaceLink(raw, droneByIdRef.current);
          if (!resolved.ok) {
            showShortcutToast(resolved.error, 'Workspace link');
            return;
          }
          const { workspace, path, root, link } = resolved.target;
          const name = path.split('/').filter(Boolean).pop() || path;
          const own = ownWorkspaceOf(drone, await browsableWorkspacesForLinks());
          recordUiAction({ action: 'workspace-link', droneId: drone.id, path: `${workspace.id}:${path}`, line: link.line });
          if (own?.id === workspace.id || isOwnExplorerWorkspace(drone, workspace)) {
            if (root) {
              showOwnDroneFiles();
              requestRightPanelTab('editor');
            } else {
              openFileInFilesPane({ path, name, line: link.line, column: link.column });
            }
            return;
          }
          if (!explorerRootsRef.current.some((item) => item.workspace.id === workspace.id)) addExplorerRoot(explorerKey, workspace);
          if (root) {
            setExplorerRootOpen(explorerKey, workspace.id, true);
            requestRightPanelTab('editor');
            return;
          }
          const routeId = workspace.kind === 'folder' ? workspace.browseId : workspace.droneId;
          if (!routeId) return;
          // A folder is shown under the root; only a file opens in the editor.
          const directory = await workspaceLinkIsDirectory(path, (parent) =>
            requestJson(`/api/drones/${encodeURIComponent(routeId)}/fs/list?path=${encodeURIComponent(parent)}`),
          ).catch(() => false);
          if (directory) {
            revealInExplorerRoot(explorerKey, workspace.id, path, 'directory');
            requestRightPanelTab('editor');
            return;
          }
          openRootFileInEditor({ droneId: routeId, path, name, line: link.line, column: link.column }, workspace.id);
        } catch (error: any) {
          showShortcutToast(error?.message ?? String(error), 'Workspace link');
        }
      })();
    };
    window.addEventListener(OPEN_WORKSPACE_LINK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WORKSPACE_LINK_EVENT, onOpen);
  }, [currentDrone, explorerKey, openFileInFilesPane, openRootFileInEditor, requestRightPanelTab, showOwnDroneFiles, showShortcutToast]);
  const resolveDroneRepoFilePath = React.useCallback(
    (drone: DroneSummary | null, repoRelativePathRaw: string, repoRoot?: string): string | null => {
      const relativePath = String(repoRelativePathRaw ?? '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (!relativePath) return null;
      // A file in another worktree (the Changes explorer can show one) is under that worktree, not the drone's checkout.
      const basePath = repoRoot?.trim()
        ? repoRoot.trim()
        : drone && drone.id === currentDrone?.id
        ? String(defaultFsPathForCurrentDrone ?? '').trim() || droneHomePath(drone)
        : droneHomePath(drone);
      return normalizeContainerPathInput(`${basePath.replace(/\/+$/g, '')}/${relativePath}`);
    },
    [currentDrone, defaultFsPathForCurrentDrone],
  );
  const resolveCurrentDroneRepoFilePath = React.useCallback(
    (repoRelativePath: string, repoRoot?: string) => resolveDroneRepoFilePath(currentDrone, repoRelativePath, repoRoot),
    [currentDrone, resolveDroneRepoFilePath],
  );
  const openChangesFileInEditor = React.useCallback(
    (repoRelativePath: string, repoRoot?: string) => {
      const containerPath = resolveCurrentDroneRepoFilePath(repoRelativePath, repoRoot);
      if (!containerPath) return;
      const name = containerPath.split('/').filter(Boolean).pop() || containerPath;
      openFileInFilesPane({ path: containerPath, name });
    },
    [openFileInFilesPane, resolveCurrentDroneRepoFilePath],
  );
  const revealChangesFileInFiles = React.useCallback(
    (_pane: PaneKey, repoRelativePath: string, repoRoot?: string) => {
      const containerPath = resolveCurrentDroneRepoFilePath(repoRelativePath, repoRoot);
      if (!containerPath) return;
      const slash = containerPath.lastIndexOf('/');
      const parentPath = slash > 0 ? containerPath.slice(0, slash) : '/';
      showOwnDroneFiles();
      setCurrentFsPath(parentPath);
      requestRightPanelTab('editor');
    },
    [requestRightPanelTab, resolveCurrentDroneRepoFilePath, setCurrentFsPath, showOwnDroneFiles],
  );
  const onActivateChatFromCanvas = React.useCallback(
    (droneIdRaw: string, chatNameRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (
        !droneId ||
        (!sidebarSelectableDroneIdSet.has(droneId) &&
          !isHiddenDrone(droneById[droneId]))
      )
        return;
      const chatName = String(chatNameRaw ?? '').trim() || 'default';
      // A side chat opened as the main chat remembers which chat it displaced, so the
      // workspace can put it back (see openSideChatAsMain in SelectedDroneWorkspace).
      const drone = droneByIdRef.current[droneId];
      const sideChatNames = new Set((drone?.sideChats ?? []).map((chat) => chat.name));
      const currentChat = selectedDrone === droneId ? String(selectedChat ?? '').trim() || 'default' : '';
      if (sideChatNames.has(chatName) && currentChat && !sideChatNames.has(currentChat)) {
        saveSideChatWorkspaceState(droneId, { previousMainChat: currentChat });
      }
      keepFocusOnNextChatActivation();
      selectDroneChat(droneId, chatName);
    },
    [droneById, selectDroneChat, selectedChat, selectedDrone, sidebarSelectableDroneIdSet],
  );
  const assignCanvasDronesToOwner = React.useCallback(
    async (
      ownerDroneIdRaw: string,
      targetDroneIdsRaw: string[],
    ): Promise<{ ok: boolean; error?: string | null }> => {
      const ownerDroneId = String(ownerDroneIdRaw ?? '').trim();
      if (!ownerDroneId) return { ok: false, error: 'Missing relationship owner.' };
      try {
        const latest = await assignFleetTargets(ownerDroneId, targetDroneIdsRaw);
        if (latest) dispatchFleetAssignmentUpdated({ ownerDroneId, actor: latest });
        return { ok: true, error: null };
      } catch (error: any) {
        return {
          ok: false,
          error: String(error?.message ?? error ?? '').trim() || 'Failed to assign drones.',
        };
      }
    },
    [],
  );
  const assignDroppedDronesToTarget = React.useCallback(async () => {
    const targetDroneId = String(droneDropActionModal?.targetDroneId ?? '').trim();
    const sourceDroneIds = droneDropActionModal?.sourceDroneIds ?? [];
    if (!targetDroneId || sourceDroneIds.length === 0) {
      return { ok: false, error: 'No dropped drones selected.', meta: null };
    }
    const result = await assignCanvasDronesToOwner(targetDroneId, sourceDroneIds);
    if (!result.ok && result.error && droppedDroneTarget) {
      openDroneErrorModal(droppedDroneTarget, result.error, null);
    }
    return { ok: result.ok, error: result.error ?? null, meta: null };
  }, [assignCanvasDronesToOwner, droneDropActionModal, droppedDroneTarget, openDroneErrorModal]);
  const sendCanvasPrompt = React.useCallback<CanvasSendPrompt>(
    async (targetsRaw, payload, context, overrides) => {
      const prompt = String(payload.prompt ?? '').trim();
      if (!prompt && payload.attachments.length === 0) return { ok: false, error: 'Message is empty.' };

      const targets: Array<{ droneId: string; chatName: string }> = [];
      for (const raw of Array.isArray(targetsRaw) ? targetsRaw : []) {
        const droneId = String(raw?.droneId ?? '').trim();
        if (!droneId) continue;
        const chatName = String(raw?.chatName ?? '').trim() || 'default';
        if (targets.some((x) => x.droneId === droneId && x.chatName === chatName)) continue;
        targets.push({ droneId, chatName });
      }
      if (targets.length === 0) return { ok: false, error: 'No chats selected.' };

      const droneById = new Map<string, DroneSummary>();
      for (const drone of drones) {
        const id = String(drone?.id ?? '').trim();
        if (!id) continue;
        droneById.set(id, drone);
      }
      const targetNames = targets.map(({ droneId, chatName }) => {
        const drone = droneById.get(droneId);
        const droneLabel = drone ? uiDroneName(drone.name) : droneId;
        return `${droneLabel} / ${chatName}`;
      });

      const results = await Promise.allSettled(
        targets.map(async ({ droneId, chatName }) => {
          const drone = droneById.get(droneId);
          if (!drone) throw new Error(`Drone "${droneId}" is unavailable.`);
          if (isDroneStartingOrSeeding(drone.hubPhase)) {
            throw new Error(`"${uiDroneName(drone.name)}" is still starting.`);
          }
          // A draft chat just started for this message (a draft card sent to a drone) is not listed yet: it is
          // known by its name.
          const startedNow = newDraftChatsRef.current.get(droneChatQueueKey(drone.id, chatName));
          const resolvedChat = startedNow ? chatName : resolveChatNameForDrone(drone, chatName);
          // A draft chat (a double-click on a drone's canvas) is published by its first message, as from its own
          // composer. That holds for a draft the app no longer tracks too, such as one kept on the canvas after
          // another chat was opened: the canvas has no Publish button of its own.
          const draftKey = droneChatQueueKey(drone.id, resolvedChat);
          const tracked = newDraftChatsRef.current.get(draftKey);
          if (tracked) tracked.submissionInFlight = true;
          if (!(await waitForDraftChatCreation(drone.id, resolvedChat))) {
            if (tracked) tracked.submissionInFlight = false;
            throw new Error('Chat creation failed.');
          }
          if (tracked || drone.draftChats?.[resolvedChat] === true) {
            try {
              await requestJson<{ ok: true }>(
                `/api/drones/${encodeURIComponent(drone.id)}/chats/${chatPathRef(drone.id, resolvedChat)}/publish`,
                { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) },
              );
              newDraftChatsRef.current.delete(draftKey);
            } catch (error) {
              if (tracked) {
                tracked.submissionInFlight = false;
                tracked.publishFailed = true;
              }
              throw error;
            }
          }
          await applyChatModelOverrides(requestJson, { droneId: drone.id, chatName: resolvedChat }, overrides);
          const data = await sendDroneChatPrompt(requestJson, {
            droneId: drone.id, chatName: resolvedChat, prompt,
            attachments: payload.attachments, promptId: payload.promptId,
            deliveryMode: context.deliveryMode, autoRenameHandledByClient: Boolean(prompt),
          });
          if (data.autoRenameChat) {
            autoRenameChatFromFirstPromptRef.current(drone.id, resolvedChat, prompt);
          }
        }),
      );

      const failed: string[] = [];
      for (let i = 0; i < results.length; i += 1) {
        if (results[i].status === 'rejected')
          failed.push(targetNames[i] ?? targets[i]?.droneId ?? 'unknown');
      }
      if (failed.length === 0) return { ok: true, error: null };
      if (failed.length === targets.length) {
        return { ok: false, error: `Failed to send to all ${targets.length} chats.` };
      }
      const preview = failed.slice(0, 3).join(', ');
      const more = failed.length > 3 ? ` +${failed.length - 3} more` : '';
      return {
        ok: true,
        error: `Sent to ${targets.length - failed.length}/${targets.length}. Failed: ${preview}${more}.`,
      };
    },
    [drones, requestJson, uiDroneName, waitForDraftChatCreation],
  );
  const [publishingDraft, setPublishingDraft] = React.useState(false);
  const publishSelectedDraft = React.useCallback(async (): Promise<boolean> => {
    if (!currentDrone || publishingDraft) return false;
    const droneId = String(currentDrone.id ?? '').trim();
    const chatName = String(selectedChat ?? '').trim() || 'default';
    if (!droneId) return false;
    setPublishingDraft(true);
    try {
      const isDraftDrone = currentDrone.draft === true || currentDrone.hubPhase === 'draft';
      await requestJson<{ ok: true }>(
        isDraftDrone
          ? `/api/drones/${encodeURIComponent(droneId)}/publish`
          : `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/publish`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      return true;
    } catch (error: any) {
      console.error('[DroneHub] publish draft failed', { droneId, chatName, error });
      return false;
    } finally {
      setPublishingDraft(false);
    }
  }, [currentDrone, publishingDraft, requestJson, selectedChat]);
  const createCanvasDroneFromDraft = React.useCallback(
    async (payload: CanvasDraftCreation): Promise<{ ok: boolean; droneId?: string; droneName?: string; error?: string | null }> => {
      const prompt = String(payload?.prompt ?? '').trim();
      if (!prompt && !payload.attachments?.length) return { ok: false, error: 'Message is empty.' };

      const overrides = payload?.overrides ?? {
        agentKey: '',
        model: '',
        repoPath: '',
        group: '',
      };
      const seedAgentKey =
        String(overrides.agentKey ?? spawnAgentKey ?? '').trim() || 'builtin:cursor';
      const seedAgent = resolveAgentKeyToConfig(seedAgentKey);
      const seedModel =
        seedAgent.kind !== 'custom'
          ? String(overrides.model ?? spawnModel ?? '').trim() || null
          : null;
      const seedAgentPermissionMode: AgentPermissionMode = overrides.permissionMode ?? spawnAgentPermissionMode;
      const seedApprovalPolicy: AgentApprovalPolicy = overrides.approvalPolicy ?? spawnApprovalPolicy;
      if (
        seedAgentPermissionMode !== 'execute' &&
        !(
          seedAgent.kind === 'native' ||
          (seedAgent.kind === 'builtin' && (seedAgent.id === 'codex' || seedAgent.id === 'blip'))
        )
      ) {
        return {
          ok: false,
          error: 'Agent access controls are available for native, Codex, and Blip chats.',
        };
      }
      const repoPath = String(overrides.repoPath ?? chatHeaderRepoPath ?? '').trim();
      const group = String(overrides.group ?? draftCreateGroup ?? '').trim();
      const remoteBranch = String(repoCreateRemoteBranch ?? '').trim();

      try {
        const seedSubmittedAt = new Date().toISOString();
        const body: any = {
          ...(group ? { group } : {}),
          ...(repoPath ? { repoPath } : {}),
          repoBranchSource,
          ...(repoBranchSource === 'remote' && remoteBranch ? { remoteBranch } : {}),
          seedChat: 'default',
          ...(seedAgent ? { seedAgent } : {}),
          ...(seedModel ? { seedModel } : {}),
          ...(seedAgentPermissionMode !== 'execute' ? { seedAgentPermissionMode } : {}),
          ...(seedApprovalPolicy !== 'ask' ? { seedApprovalPolicy } : {}),
          seedPrompt: prompt,
          seedAttachments: payload.attachments ?? [],
          ...(overrides.reasoning ? { seedReasoning: overrides.reasoning } : {}),
          seedSubmittedAt,
        };
        const data = await requestJson<{ ok: true; id: string; name: string; phase: 'starting' }>(
          '/api/drones',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
        );
        const droneId = String((data as any)?.id ?? '').trim();
        const droneName = String((data as any)?.name ?? '').trim() || droneId;
        if (!droneId) return { ok: false, error: 'Failed creating drone: missing id.' };

        if (seedModel) rememberSeenModels([seedModel]);
        rememberStartupSeed([{ id: droneId, name: droneName }], {
          runtime: 'container',
          agent: seedAgent,
          model: seedModel,
          reasoning: overrides.reasoning ?? null,
          agentPermissionMode: seedAgentPermissionMode,
          approvalPolicy: seedApprovalPolicy,
          prompt,
          chatName: 'default',
          group,
          repoPath,
        });
        preferredSelectedDroneRef.current = droneId;
        preferredSelectedDroneHoldUntilRef.current = Date.now() + STARTUP_SEED_MISSING_GRACE_MS;
        void suggestAndRenameDraftDrone(droneId, prompt, droneName);
        return { ok: true, droneId, droneName, error: null };
      } catch (err: any) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
    [
      chatHeaderRepoPath,
      draftCreateGroup,
      repoBranchSource,
      repoCreateRemoteBranch,
      resolveAgentKeyToConfig,
      spawnAgentKey,
      spawnAgentPermissionMode,
      spawnApprovalPolicy,
      spawnModel,
      preferredSelectedDroneHoldUntilRef,
      preferredSelectedDroneRef,
      rememberSeenModels,
      rememberStartupSeed,
      requestJson,
      suggestAndRenameDraftDrone,
    ],
  );
  const renameCanvasDrone = React.useCallback(
    async (droneId: string, newName: string) => {
      const result = await renameDroneTo(droneId, newName, { showAlert: false, source: 'canvas' });
      return result.ok ? { ok: true } : { ok: false, error: droneRenameErrorMessage(result.error) };
    },
    [renameDroneTo],
  );
  const renameCanvasChat = React.useCallback(
    async (
      droneIdRaw: string,
      chatNameRaw: string,
      newNameRaw: string,
    ): Promise<{ ok: boolean; chatName?: string; error?: string | null }> => {
      const droneId = String(droneIdRaw ?? '').trim();
      const chatName = String(chatNameRaw ?? '').trim() || 'default';
      const newName = String(newNameRaw ?? '').trim();
      if (!droneId) return { ok: false, error: 'Missing drone id.' };
      if (!chatName) return { ok: false, error: 'Missing chat name.' };
      if (!sidebarSelectableDroneIdSet.has(droneId))
        return { ok: false, error: 'Drone is unavailable.' };

      const drone = drones.find((item) => item.id === droneId) ?? null;
      const chats =
        Array.isArray(drone?.chats) && drone!.chats.length > 0 ? drone!.chats : ['default'];
      // Forked chats live in floating windows and are listed separately.
      const sideChats = (drone?.sideChats ?? []).map((chat) => chat.name);
      if (!chats.includes(chatName) && !sideChats.includes(chatName))
        return { ok: false, error: `Chat "${chatName}" is unavailable.` };
      if (chatName === 'default') return { ok: false, error: 'Default chat cannot be renamed.' };
      if (!newName) return { ok: false, error: 'New chat name is required.' };
      if (newName === chatName) return { ok: true, chatName, error: null };

      try {
        await requestJson<{ ok: true; chat: string }>(
          `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/rename`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ newName }),
          },
        );
        followChatRename(droneId, chatName, newName);
        if (selectedDrone === droneId && selectedChat === chatName) {
          setSelectedChat(newName);
        }
        return { ok: true, chatName: newName, error: null };
      } catch (err: any) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
    [
      drones,
      requestJson,
      selectedChat,
      selectedDrone,
      setSelectedChat,
      sidebarSelectableDroneIdSet,
    ],
  );
  const suggestAndRenameDroneChatFromMessage = React.useCallback(
    async (droneIdRaw: string, chatNameRaw: string, promptRaw: string): Promise<void> => {
      const droneId = String(droneIdRaw ?? '').trim();
      const chatName = String(chatNameRaw ?? '').trim();
      const prompt = String(promptRaw ?? '').trim();
      if (!droneId || !(isGeneratedChatName(chatName) || isGeneratedSideChatName(chatName)) || !prompt) return;
      const listsChat = (drone: DroneSummary | undefined) =>
        Boolean(drone?.chats?.includes(chatName) || drone?.sideChats?.some((chat) => chat.name === chatName));
      let originalChatSeen = listsChat(droneByIdRef.current[droneId]);
      try {
        const data = await requestJson<{ ok: true; name: string }>(
          '/api/drones/name-from-message',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              message: prompt,
              source: 'chat-auto-rename',
              droneId,
            }),
          },
        );
        const base = String((data as any)?.name ?? '').trim();
        if (!base) {
          showNameSuggestionFailureToast(
            new Error('Chat name suggestion returned an empty value.'),
          );
          return;
        }
        if (base === chatName) return;

        const startedAtMs = Date.now();
        const maxRetryMs = 2 * 60 * 1000;
        let candidateIndex = 1;
        let lastError = '';
        for (let attempt = 1; attempt <= 180; attempt += 1) {
          if (listsChat(droneByIdRef.current[droneId])) originalChatSeen = true;
          else if (originalChatSeen) return;
          const candidate = buildSuggestedChatNameCandidate(base, candidateIndex);
          if (!candidate) {
            showNameSuggestionFailureToast(
              new Error('Chat name suggestion produced an empty candidate.'),
            );
            return;
          }
          try {
            await requestJson<{ ok: true; chat: string }>(
              `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/rename`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ newName: candidate }),
              },
            );
            followChatRename(droneId, chatName, candidate);
            removePendingComposerSideChat(droneId, chatName);
            const { selectedDrone: activeDroneId, selectedChat: activeChatName } =
              useDroneHubUiStore.getState();
            if (activeDroneId === droneId && activeChatName === chatName) {
              setSelectedChat(candidate);
            }
            return;
          } catch (error: any) {
            const message = String(error?.message ?? error ?? '').trim();
            lastError = message || 'rename failed';
            if (isSuggestedChatRenameConflict(message)) {
              candidateIndex += 1;
              continue;
            }
            if (!isSuggestedChatRenameRetriable(message)) {
              showNameSuggestionFailureToast(new Error(`Chat auto-rename failed: ${lastError}`));
              return;
            }
            const delayMs = Math.min(3000, 250 + attempt * 250);
            if (Date.now() - startedAtMs + delayMs > maxRetryMs) break;
            await new Promise<void>((resolve) => window.setTimeout(resolve, delayMs));
          }
        }
        const waitedMs = Date.now() - startedAtMs;
        const timeoutMessage = lastError
          ? `Chat auto-rename timed out after ${Math.round(waitedMs / 1000)}s (last error: ${lastError}).`
          : `Chat auto-rename timed out after ${Math.round(waitedMs / 1000)}s.`;
        showNameSuggestionFailureToast(new Error(timeoutMessage));
      } catch (error: any) {
        console.error('[DroneHub] chat auto-rename skipped', {
          id: droneId,
          chat: chatName,
          error: error?.message ?? String(error),
        });
        showNameSuggestionFailureToast(error);
      }
    },
    [followChatRename, requestJson, setSelectedChat, showNameSuggestionFailureToast],
  );
  autoRenameChatFromFirstPromptRef.current = suggestAndRenameDroneChatFromMessage;
  const resolveNewChatConfiguration = React.useCallback(
    (drone: DroneSummary): NewChatConfiguration => {
      const repoPath = newChatPreferencesRepoPath(drone);
      const rememberedPreferences = loadDesktopNewDronePreferences(repoPath);
      const basePreferences =
        rememberedPreferences ?? normalizeDesktopNewDronePreferences({});
      if (!basePreferences) throw new Error('Could not resolve new-chat preferences.');
      const spawnContexts = useDroneHubUiStore.getState().spawnContextByRepoKey;
      const creationPreferences = resolveCompanionDroneCreationPreferences({
        remembered: rememberedPreferences,
        defaults: basePreferences,
        spawnContext: resolveSpawnContextPreferencesForRepo(spawnContexts, repoPath),
        hasSpawnContext: hasSpawnContextPreferencesForRepo(spawnContexts, repoPath),
      });
      return buildNewChatConfiguration(creationPreferences, resolveAgentKeyToConfig);
    },
    [resolveAgentKeyToConfig],
  );
  const createDroneChat = React.useCallback(
    async (
      drone: DroneSummary,
      chatNameRaw: string,
      opts?: {
        draft?: boolean;
        select?: boolean;
        copyFromChat?: string;
        mode?: 'copy-config' | 'fork';
        configuration?: NewChatConfiguration;
      },
    ): Promise<{ ok: boolean; chatName?: string; error?: string | null }> => {
      const droneId = String(drone?.id ?? '').trim();
      if (!droneId) return { ok: false, error: 'Missing drone id.' };
      const chatName = String(chatNameRaw ?? '').trim();
      if (!chatName) {
        return { ok: false, error: 'Chat name is required.' };
      }
      const requestedCopyFromChat = String(opts?.copyFromChat ?? '').trim();
      const copyFromChat = requestedCopyFromChat;
      const configuration = !copyFromChat
        ? (opts?.configuration ?? resolveNewChatConfiguration(drone))
        : null;
      let createdChat = false;
      const chatId = newChatId(droneId, chatName);
      try {
        await requestJson<{ ok: true }>(`/api/drones/${encodeURIComponent(droneId)}/chats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(buildNewChatCreatePayload({
            name: chatName,
            chatId,
            copyFromChat,
            mode: opts?.mode,
            draft: opts?.draft,
          })),
        });
        createdChat = true;
        if (configuration) {
          await requestJson(
            `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/config`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(configuration),
            },
          );
          if (configuration.model) rememberSeenModels([configuration.model]);
          rememberStartupSeed([{ id: droneId, name: drone.name }], {
            runtime: drone.runtime === 'host' ? 'host' : 'container',
            draft: opts?.draft === true,
            agent: configuration.agent,
            model: configuration.model ?? null,
            reasoning: configuration.reasoning ?? null,
            agentPermissionMode: configuration.agentPermissionMode,
            approvalPolicy: configuration.approvalPolicy,
            prompt: '',
            chatName,
            group: drone.group ?? null,
            repoPath: drone.repoPath ?? null,
          });
        }
        if (opts?.select !== false) {
          setSelectedDrone(droneId);
          setSelectedChat(chatName);
        }
        return { ok: true, chatName, error: null };
      } catch (err: any) {
        if (createdChat) {
          try {
            await requestJson(
              `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}`,
              { method: 'DELETE' },
            );
            deleteChatRuntimeCache(chatRuntimeCacheKey(droneId, chatName));
            useDetachedChatStore.getState().forgetChat(droneId, chatName);
          } catch {
            // Preserve the configuration error; rollback is best-effort.
          }
        }
        forgetNewChatId(droneId, chatName, chatId);
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
    [
      rememberStartupSeed,
      rememberSeenModels,
      requestJson,
      resolveNewChatConfiguration,
      setSelectedChat,
      setSelectedDrone,
    ],
  );
  // name -> when it was claimed. A claim normally ends when the drone summary
  // lists the chat; one renamed or deleted before that would otherwise hold its
  // name for the whole session, so claims also expire on their own.
  const claimedUntitledChatNamesRef = React.useRef(new Map<string, Map<string, number>>());
  // Names the drone summary does not list yet but are already spoken for: chats
  // this client is creating (a canvas group paste) and drafts it has opened.
  // Both creation paths pick "Untitled N" from the same pool, so both consult this.
  const reserveUntitledChatNames = React.useCallback((latestDrone: DroneSummary): { claimed: Map<string, number>; unavailable: string[] } => {
    const claimed = claimedUntitledChatNamesRef.current.get(latestDrone.id) ?? new Map<string, number>();
    claimedUntitledChatNamesRef.current.set(latestDrone.id, claimed);
    for (const name of latestDrone.chats ?? []) claimed.delete(name);
    const now = Date.now();
    for (const [name, at] of claimed) {
      if (now - at > UNTITLED_CHAT_CLAIM_TTL_MS) claimed.delete(name);
    }
    const draftNames = [...newDraftChatsRef.current.values()]
      .filter((tracked) => tracked.droneId === latestDrone.id)
      .map((tracked) => tracked.chatName);
    // Side chats share the drone's namespace even though the sidebar does not list them.
    const sideChatNames = (latestDrone.sideChats ?? []).map((chat) => chat.name);
    return { claimed, unavailable: [...(latestDrone.chats ?? []), ...sideChatNames, ...claimed.keys(), ...draftNames] };
  }, []);
  const createUntitledDroneChat = React.useCallback(
    async (
      drone: DroneSummary,
      opts?: {
        select?: boolean;
        copyFromChat?: string;
        mode?: 'copy-config' | 'fork';
        draft?: boolean;
        /** Picks the name given the names already in use; "Untitled N" when left out. */
        suggestName?: (unavailable: readonly string[]) => string;
        /** Called with each name tried, before the request, so callers can show the chat at once. */
        onNameChosen?: (chatName: string) => void;
        /** Called when a tried name did not become a chat. */
        onNameReleased?: (chatName: string) => void;
      },
    ): Promise<{ ok: boolean; chatName?: string; error?: string | null }> => {
      const latestDrone = droneByIdRef.current[drone.id] ?? drone;
      // Several chats can be created in one drone at once (a canvas group paste).
      // Claiming a name before the request keeps them from all asking for the same one.
      const { claimed, unavailable: unavailableChatNames } = reserveUntitledChatNames(latestDrone);
      const suggestName = opts?.suggestName ?? suggestNextDroneChatName;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const candidate = suggestName(unavailableChatNames);
        claimed.set(candidate, Date.now());
        // A clone placed by the caller (onNameChosen) replaces the stored card itself.
        if (!opts?.onNameChosen) forgetStaleChatCard(latestDrone.id, candidate);
        else forgetChatFolds(latestDrone.id, candidate);
        opts?.onNameChosen?.(candidate);
        // A clone is not named again by its first message, so the place its name gives it holds.
        const unplaceChat = opts?.copyFromChat ? null : placeNewChatLast(latestDrone, candidate);
        const created = await createDroneChat(latestDrone, candidate, opts);
        // A created chat stays claimed until the drone summary lists it.
        if (created.ok) return { ok: true, chatName: candidate, error: null };
        unplaceChat?.();
        claimed.delete(candidate);
        opts?.onNameReleased?.(candidate);
        const createError = String(created.error ?? '').trim();
        if (!/already exists/i.test(createError)) {
          return { ok: false, error: createError || 'The new chat could not be created.' };
        }
        unavailableChatNames.push(candidate);
      }
      return { ok: false, error: 'Could not find an available untitled chat name.' };
    },
    [createDroneChat, reserveUntitledChatNames],
  );
  const cloningChatKeysRef = React.useRef(new Set<string>());
  const [cloningChatKeys, setCloningChatKeys] = React.useState<Record<string, true>>({});
  const cloneDroneChat = React.useCallback(
    async (
      droneIdRaw: string,
      sourceChatNameRaw: string,
      opts?: {
        select?: boolean;
        boardPosition?: { x: number; y: number };
        /** The clone's card is on its drone's board, before the server has finished copying the chat. */
        onPlaced?: (chatName: string) => void;
      },
    ): Promise<{ ok: boolean; chatName?: string; error?: string | null }> => {
      const droneId = String(droneIdRaw ?? '').trim();
      const sourceChatName = String(sourceChatNameRaw ?? '').trim() || 'default';
      const drone = droneByIdRef.current[droneId];
      if (!drone) return { ok: false, error: 'Unknown drone.' };
      const cloneKey = `${droneId}:${sourceChatName}`;
      if (cloningChatKeysRef.current.has(cloneKey)) {
        return { ok: false, error: 'This chat is already being cloned.' };
      }
      cloningChatKeysRef.current.add(cloneKey);
      setCloningChatKeys((current) => ({ ...current, [cloneKey]: true }));
      try {
        // The card goes on the board as soon as its name is known, so a paste shows (and can
        // select) the clone at once; forking the transcript on the server can take a while.
        const previousCardByName = new Map<string, { x: number; y: number; label: string } | null>();
        const result = await createUntitledDroneChat(drone, {
          copyFromChat: sourceChatName,
          mode: 'fork',
          suggestName: (unavailable) => suggestChatCopyName(sourceChatName, unavailable),
          ...(opts?.select === false ? { select: false } : {}),
          onNameChosen: (chatName) => {
            const stored = selectCanvasBoard(useDroneCanvasStore.getState(), droneId)
              .nodesByDroneId[createCanvasChatNodeId(droneId, chatName)];
            previousCardByName.set(chatName, stored ? { x: stored.x, y: stored.y, label: stored.label } : null);
            // Without a paste position the clone goes beside its source, not onto a left-over card.
            if (!opts?.boardPosition) forgetStaleChatCard(droneId, chatName);
            placeClonedChatOnDroneBoard(droneId, sourceChatName, chatName, { position: opts?.boardPosition });
            opts?.onPlaced?.(chatName);
          },
          onNameReleased: (chatName) => removeClonedChatFromDroneBoard(droneId, chatName, previousCardByName.get(chatName)),
        });
        if (!result.ok) {
          showShortcutToast(result.error || 'The chat could not be cloned.', 'Clone chat failed');
        }
        return result;
      } finally {
        cloningChatKeysRef.current.delete(cloneKey);
        setCloningChatKeys((current) => {
          const next = { ...current };
          delete next[cloneKey];
          return next;
        });
      }
    },
    [createUntitledDroneChat, showShortcutToast],
  );
  const [focusedNewChatActionId, setFocusedNewChatActionId] = React.useState('');
  const consumeNewChatActionAutoFocus = React.useCallback((actionIdRaw: string) => {
    const actionId = String(actionIdRaw ?? '').trim();
    if (!actionId) return;
    setFocusedNewChatActionId((current) => (current === actionId ? '' : current));
  }, []);
  const [promotingNewChatActionById, setPromotingNewChatActionById] = React.useState<
    Record<string, true>
  >({});
  const [promoteNewChatActionErrorById, setPromoteNewChatActionErrorById] = React.useState<
    Record<string, string>
  >({});
  const sendPromptInNewDroneChat = React.useCallback(
    async (
      drone: DroneSummary,
      payload: ChatSendPayload,
      context: ChatSendContext,
      sourceChatNameRaw?: string,
    ): Promise<boolean> => {
      const droneId = String(drone?.id ?? '').trim();
      const prompt = String(payload?.prompt ?? '').trim();
      const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
      if (!droneId || (!prompt && attachments.length === 0)) return false;

      const requestedSourceChatName = String(sourceChatNameRaw ?? '').trim();
      const sourceChatName = requestedSourceChatName || resolveChatNameForDrone(
        droneByIdRef.current[droneId] ?? drone,
        selectedChat,
      );
      try {
        const actionId = makeId();
        const submittedAt = new Date().toISOString();
        if (context.cloneImmediately) {
          const cloned = await cloneDroneChat(droneId, sourceChatName, { select: false });
          if (!cloned.ok || !cloned.chatName) return false;
          await sendDroneChatPrompt(requestJson, {
            droneId,
            chatName: cloned.chatName,
            prompt,
            attachments,
            promptId: payload.promptId || actionId,
            submittedAt,
            deliveryMode: context.deliveryMode,
          });
          selectDroneChat(droneId, cloned.chatName);
          return true;
        }
        const result = await sendInNewDroneChatAction(requestJson, {
          droneId,
          chatName: sourceChatName,
          prompt,
          actionId,
          attachments,
          submittedAt,
        });
        const targetChatName = String(result.targetChatName ?? '').trim();
        if (targetChatName) {
          selectDroneChat(droneId, targetChatName);
        } else {
          setFocusedNewChatActionId(String(result.actionId ?? actionId).trim());
        }
        return true;
      } catch (error: any) {
        showShortcutToast(error?.message ?? String(error), 'New chat action failed');
        return false;
      }
    },
    [cloneDroneChat, requestJson, selectDroneChat, selectedChat, selectedDrone, showShortcutToast],
  );
  /**
   * Sends to a new side chat of the source: a fork at its last completed answer,
   * or a new chat with its agent, model, and reasoning. The side chat appears as a
   * chip beside the source's composer and is not opened.
   */
  const sendPromptInSideChat = React.useCallback(
    async (
      drone: DroneSummary,
      payload: ChatSendPayload,
      context: ChatSendContext,
      kind: SideChatKind,
      sourceChatNameRaw?: string,
    ): Promise<boolean> => {
      const droneId = String(drone?.id ?? '').trim();
      const prompt = String(payload?.prompt ?? '').trim();
      const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
      if (!droneId || (!prompt && attachments.length === 0)) return false;
      const sourceChatName = String(sourceChatNameRaw ?? '').trim() || resolveChatNameForDrone(
        droneByIdRef.current[droneId] ?? drone,
        selectedChat,
      );
      const chatName = newComposerSideChatName();
      const createdAt = new Date().toISOString();
      // Before its chip shows, so it is known by the ID it will be created with from its first render.
      const chatId = newChatId(droneId, chatName);
      addPendingComposerSideChat(droneId, { name: chatName, sourceChatName, kind, createdAt });
      let created = false;
      try {
        await requestJson(`/api/drones/${encodeURIComponent(droneId)}/chats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: chatName,
            chatId,
            copyFrom: sourceChatName,
            mode: kind === 'fork' ? 'fork' : 'copy-config',
            sideChat: true,
            sideChatPresentation: 'composer',
          }),
        });
        created = true;
        const data = await sendDroneChatPrompt(requestJson, {
          droneId,
          chatName,
          prompt,
          attachments,
          promptId: payload.promptId || makeId(),
          submittedAt: createdAt,
          deliveryMode: context.deliveryMode,
          // Renamed here, like a new chat, so an open side chat stays open under its new name.
          autoRenameHandledByClient: Boolean(prompt),
        });
        if (data.autoRenameChat) autoRenameChatFromFirstPromptRef.current(droneId, chatName, prompt);
        return true;
      } catch (error: any) {
        // A created chat stays: its chip shows it, empty, and it can be trashed from there.
        if (!created) {
          removePendingComposerSideChat(droneId, chatName);
          forgetNewChatId(droneId, chatName, chatId);
        }
        showShortcutToast(
          error?.message ?? String(error),
          kind === 'fork' ? 'Fork to side chat failed' : 'New side chat failed',
        );
        return false;
      }
    },
    [requestJson, selectedChat, showShortcutToast],
  );
  const createQueuedNewChatNow = React.useCallback(
    async (actionIdRaw: string, source?: { droneId: string; chatName: string }): Promise<void> => {
      const actionId = String(actionIdRaw ?? '').trim();
      const droneId = String(source?.droneId ?? selectedDrone ?? '').trim();
      const chatName = String(source?.chatName ?? selectedChat ?? '').trim() || 'default';
      if (!actionId || !droneId || promotingNewChatActionById[actionId]) return;
      setPromotingNewChatActionById((current) => ({ ...current, [actionId]: true }));
      setPromoteNewChatActionErrorById((current) => {
        const next = { ...current };
        delete next[actionId];
        return next;
      });
      try {
        const result = await promoteNewDroneChatAction(requestJson, {
          droneId,
          chatName,
          actionId,
        });
        const targetChatName = String(result.targetChatName ?? '').trim();
        if (targetChatName) selectDroneChat(droneId, targetChatName);
      } catch (error: any) {
        setPromoteNewChatActionErrorById((current) => ({
          ...current,
          [actionId]: error?.message ?? String(error),
        }));
      } finally {
        setPromotingNewChatActionById((current) => {
          const next = { ...current };
          delete next[actionId];
          return next;
        });
      }
    },
    [promotingNewChatActionById, requestJson, selectDroneChat, selectedChat, selectedDrone],
  );
  /** Starts a draft chat in the drone, published by its first message: its name and ID, or null when it could not be. */
  const startDraftDroneChat = React.useCallback(async (
    drone: DroneSummary,
    requestedConfiguration?: NewChatConfiguration,
    opts?: {
      /** Keep the chat when it is left without a message, as a card placed on the canvas is kept. */
      keepWhenLeft?: boolean;
      /** Open it; false leaves the open chat (and so the drone's workspace) as it is. */
      select?: boolean;
      /** Its first message is on its way already (a canvas draft card's), so it is not tidied away before it lands. */
      sending?: boolean;
    },
  ): Promise<{ chatName: string; chatId: string } | null> => {
    const latestDrone = droneByIdRef.current[drone.id] ?? drone;
    const chatName = suggestNextDroneChatName(reserveUntitledChatNames(latestDrone).unavailable);
    // Before the chat is listed, so the canvas places it fresh (where it was double-clicked).
    forgetStaleChatCard(latestDrone.id, chatName);
    let configuration: NewChatConfiguration;
    try {
      configuration = requestedConfiguration ?? resolveNewChatConfiguration(latestDrone);
    } catch (error: unknown) {
      showShortcutToast(
        error instanceof Error ? error.message : String(error),
        'Draft chat could not be created',
      );
      return null;
    }
    const key = droneChatQueueKey(latestDrone.id, chatName);
    const previousSelection = {
      droneId: String(useDroneHubUiStore.getState().selectedDrone ?? '').trim(),
      chatName: String(useDroneHubUiStore.getState().selectedChat ?? '').trim() || 'default',
    };
    const tracked = {
      droneId: latestDrone.id,
      chatName,
      wasActivated: opts?.select !== false,
      submissionInFlight: opts?.sending === true,
      keepWhenLeft: opts?.keepWhenLeft === true,
      publishFailed: false,
      serverCreated: false,
      abandoned: false,
      cleanupInFlight: false,
      cleanupComplete: false,
      creationPromise: null as Promise<boolean> | null,
    };
    newDraftChatsRef.current.set(key, tracked);
    // Before the chat shows, so it is known by the ID it will be created with from its first render.
    const chatId = newChatId(latestDrone.id, chatName);
    const unplaceChat = placeNewChatLast(latestDrone, chatName);
    addOptimisticDraftChat(latestDrone.id, chatName);
    rememberStartupSeed([{ id: latestDrone.id, name: latestDrone.name }], {
      runtime: latestDrone.runtime === 'host' ? 'host' : 'container',
      draft: true,
      agent: configuration.agent,
      model: configuration.model ?? null,
      reasoning: configuration.reasoning ?? null,
      agentPermissionMode: configuration.agentPermissionMode,
      approvalPolicy: configuration.approvalPolicy,
      prompt: '',
      chatName,
      group: latestDrone.group ?? null,
      repoPath: latestDrone.repoPath ?? null,
    });
    if (opts?.select !== false) selectDroneChat(latestDrone.id, chatName);

    const creationPromise = (async (): Promise<boolean> => {
      const result = await createDroneChat(latestDrone, chatName, {
        draft: true,
        select: false,
        configuration,
      });
      tracked.serverCreated = result.ok === true;
      if (!result.ok) {
        newDraftChatsRef.current.delete(key);
        unplaceChat();
        removeOptimisticDraftChat(latestDrone.id, chatName);
        unhideOptimisticallyRemovedDraftChat(latestDrone.id, chatName);
        clearStartupSeedForChat(latestDrone.id, chatName);
        const uiState = useDroneHubUiStore.getState();
        if (
          uiState.selectedDrone === latestDrone.id &&
          (String(uiState.selectedChat ?? '').trim() || 'default') === chatName
        ) {
          selectDroneChat(previousSelection.droneId || latestDrone.id, previousSelection.chatName);
        }
        if (result.error) showShortcutToast(result.error, 'Draft chat could not be created');
        return false;
      }
      if (tracked.abandoned) {
        deleteAbandonedDraftChat(key, tracked);
      }
      return true;
    })();
    tracked.creationPromise = creationPromise;
    void creationPromise;
    return { chatName, chatId };
  }, [
    addOptimisticDraftChat,
    clearStartupSeedForChat,
    createDroneChat,
    deleteAbandonedDraftChat,
    rememberStartupSeed,
    removeOptimisticDraftChat,
    reserveUntitledChatNames,
    resolveNewChatConfiguration,
    selectDroneChat,
    showShortcutToast,
    unhideOptimisticallyRemovedDraftChat,
  ]);
  const createDraftDroneChat = React.useCallback(async (
    drone: DroneSummary,
    requestedConfiguration?: NewChatConfiguration,
    opts?: { keepWhenLeft?: boolean },
  ): Promise<boolean> => Boolean(await startDraftDroneChat(drone, requestedConfiguration, opts)), [startDraftDroneChat]);
  const createChatForTarget = React.useCallback(async ({ droneId, configuration, keepWhenLeft }: {
    droneId: string;
    /** Settings the new chat starts with in place of the drone's repository defaults, as the canvas has its own. */
    configuration?: NewChatConfiguration;
    keepWhenLeft?: boolean;
  }): Promise<boolean> => {
    const drone = droneByIdRef.current[droneId];
    return drone ? createDraftDroneChat(drone, configuration, { keepWhenLeft }) : false;
  }, [createDraftDroneChat]);
  const cloneChatForTarget = React.useCallback(async ({ droneId, chatName }: { droneId: string; chatName: string }): Promise<boolean> => {
    const result = await cloneDroneChat(droneId, chatName);
    if (result.ok && result.chatName) selectDroneChat(droneId, result.chatName);
    return result.ok === true;
  }, [cloneDroneChat, selectDroneChat]);
  const resolveShortcutChat = React.useCallback(() => focusedChatIdentity(document,
    currentDrone && !selectedGroupMultiChat
      ? { droneId: currentDrone.id, chatName: resolveChatNameForDrone(currentDrone, selectedChat) }
      : null), [currentDrone, selectedChat, selectedGroupMultiChat]);
  const createDroneChatFromShortcut = React.useCallback(async (): Promise<boolean> => {
    const target = resolveShortcutChat();
    return target ? createChatForTarget(target) : false;
  }, [resolveShortcutChat, createChatForTarget]);
  const cloneDroneChatFromShortcut = React.useCallback(async (): Promise<boolean> => {
    const target = resolveShortcutChat();
    return target ? cloneChatForTarget(target) : false;
  }, [resolveShortcutChat, cloneChatForTarget]);
  const resolveGlobalDictationTarget = React.useCallback(
    (destination: GlobalDictationDroneDestination): GlobalDictationTargetResult => {
      if (destination === 'root-drone') {
        const selectionContext = resolveCurrentSelectionDraftContext();
        const repoPath = normalizeCreateRepoPath(selectionContext?.repoPath ?? activeRepoPath);
        const repoLabel = repoPath.split(/[\\/]/).filter(Boolean).pop() || 'no repository';
        return {
          ok: true,
          target: {
            destination,
            repoPath,
            group: '',
            label: `root drone in ${repoLabel}`,
          },
        };
      }

      if (!currentDrone || selectedGroupMultiChat) {
        return { ok: false, error: 'Open a drone chat before using this destination.' };
      }
      const chatName = resolveChatNameForDrone(currentDrone, selectedChat);
      const droneLabel = uiDroneName(currentDrone.name);

      if (destination === 'group-drone') {
        const selectionContext = resolveCurrentSelectionDraftContext();
        if (!selectionContext) {
          return { ok: false, error: 'The current drone group could not be resolved.' };
        }
        return {
          ok: true,
          target: {
            destination,
            repoPath: normalizeCreateRepoPath(selectionContext.repoPath),
            group: selectionContext.group,
            label: selectionContext.group
              ? `new drone in ${selectionContext.group}`
              : 'new ungrouped drone',
          },
        };
      }

      const actionLabel =
        destination === 'current-chat'
          ? `${droneLabel} / ${chatName}`
          : destination === 'new-chat'
            ? `new chat in ${droneLabel}`
            : `clone of ${droneLabel} / ${chatName}`;
      return {
        ok: true,
        target: {
          destination,
          droneId: currentDrone.id,
          chatName,
          label: actionLabel,
        },
      };
    },
    [
      activeRepoPath,
      currentDrone,
      normalizeCreateRepoPath,
      resolveCurrentSelectionDraftContext,
      selectedChat,
      selectedGroupMultiChat,
      uiDroneName,
    ],
  );

  const sendGlobalDictationToChat = React.useCallback(
    async (
      droneId: string,
      chatName: string,
      prompt: string,
    ): Promise<GlobalDictationSendResult> => {
      const drone = droneByIdRef.current[droneId];
      if (!drone) return { ok: false, error: 'The destination drone is no longer available.' };
      const key = droneChatQueueKey(droneId, chatName);
      const tracked = newDraftChatsRef.current.get(key);
      if (tracked || drone.draftChats?.[chatName] === true) {
        if (tracked) {
          tracked.submissionInFlight = true;
          if (tracked.creationPromise && !(await tracked.creationPromise)) {
            tracked.submissionInFlight = false;
            return { ok: false, error: 'The destination draft chat could not be created.' };
          }
        }
        try {
          await requestJson<{ ok: true }>(
            `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/publish`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({}),
            },
          );
          newDraftChatsRef.current.delete(key);
        } catch (publishError: unknown) {
          if (!isDraftChatAlreadyPublishedError(publishError)) {
            if (tracked) {
              tracked.submissionInFlight = false;
              tracked.publishFailed = true;
            }
            return {
              ok: false,
              error:
                publishError instanceof Error
                  ? publishError.message
                  : 'The destination draft chat could not be published.',
            };
          }
          newDraftChatsRef.current.delete(key);
        }
      }

      selectDroneChat(droneId, chatName);
      if (isDroneStartingOrSeeding(drone.hubPhase)) {
        enqueueQueuedPrompt(droneId, chatName, prompt, []);
        return { ok: true };
      }

      try {
        const data = await sendDroneChatPrompt(requestJson, {
          droneId,
          chatName,
          prompt,
          promptId: makeId(),
          deliveryMode: 'queue',
          autoRenameHandledByClient: Boolean(prompt),
        });
        if (data.autoRenameChat && prompt) {
          handleAutoRenameChatFromFirstPrompt(droneId, chatName, prompt);
        }
        return { ok: true };
      } catch (sendError: unknown) {
        return {
          ok: false,
          error: sendError instanceof Error ? sendError.message : String(sendError),
        };
      }
    },
    [enqueueQueuedPrompt, handleAutoRenameChatFromFirstPrompt, requestJson, selectDroneChat],
  );

  const sendGlobalDictation = React.useCallback(
    async (target: GlobalDictationTarget, text: string): Promise<GlobalDictationSendResult> => {
      const prompt = String(text ?? '').trim();
      if (!prompt) return { ok: false, error: 'There is no dictated text to send.' };

      if (target.destination === 'root-drone' || target.destination === 'group-drone') {
        try {
          const remembered = loadDesktopNewDronePreferences(target.repoPath);
          const defaults = remembered ?? normalizeDesktopNewDronePreferences({});
          if (!defaults) {
            return { ok: false, error: 'The new-drone settings could not be loaded.' };
          }
          const spawnContexts = useDroneHubUiStore.getState().spawnContextByRepoKey;
          const creationPreferences = resolveCompanionDroneCreationPreferences({
            remembered,
            defaults,
            spawnContext: resolveSpawnContextPreferencesForRepo(spawnContexts, target.repoPath),
            hasSpawnContext: hasSpawnContextPreferencesForRepo(spawnContexts, target.repoPath),
          });
          let createdDroneId = '';
          let createFailure = '';
          const created = await createDroneFromDraft({
            prompt,
            name: '',
            group: target.group,
            repoPath: target.repoPath,
            creationPreferences,
            rememberPreferences: false,
            isolatedContext: true,
            createMode: 'with-chat',
            autoRename: true,
            selectOnSuccess: false,
            deliveryMode: 'queue',
            onCreated: (createdDrone) => {
              createdDroneId = createdDrone.droneId;
            },
            onError: (message) => {
              createFailure = message;
            },
          });
          if (!created || !createdDroneId) {
            return {
              ok: false,
              error: createFailure || 'The new drone could not be created.',
            };
          }
          selectDroneChat(createdDroneId, 'default');
          preferredSelectedDroneRef.current = createdDroneId;
          preferredSelectedDroneHoldUntilRef.current =
            Date.now() + STARTUP_SEED_MISSING_GRACE_MS;
          return { ok: true };
        } catch (createError: unknown) {
          return {
            ok: false,
            error: createError instanceof Error ? createError.message : String(createError),
          };
        }
      }

      if (!('droneId' in target)) {
        return { ok: false, error: 'The dictation destination is invalid.' };
      }
      const drone = droneByIdRef.current[target.droneId];
      if (!drone) return { ok: false, error: 'The destination drone is no longer available.' };
      if (target.destination === 'current-chat') {
        return await sendGlobalDictationToChat(target.droneId, target.chatName, prompt);
      }

      if (target.destination === 'new-chat') {
        const created = await createUntitledDroneChat(drone, { select: false });
        const chatName = String(created.chatName ?? '').trim();
        if (!created.ok || !chatName) {
          return { ok: false, error: created.error || 'The new chat could not be created.' };
        }
        return await sendGlobalDictationToChat(drone.id, chatName, prompt);
      }

      const cloned = await cloneDroneChat(target.droneId, target.chatName);
      const clonedChatName = String(cloned.chatName ?? '').trim();
      if (!cloned.ok || !clonedChatName) {
        return { ok: false, error: cloned.error || 'The chat could not be cloned.' };
      }
      return await sendGlobalDictationToChat(target.droneId, clonedChatName, prompt);
    },
    [
      cloneDroneChat,
      createDroneFromDraft,
      createUntitledDroneChat,
      preferredSelectedDroneHoldUntilRef,
      preferredSelectedDroneRef,
      selectDroneChat,
      sendGlobalDictationToChat,
    ],
  );

  const globalDictationActiveChatLabel =
    currentDrone && !selectedGroupMultiChat
      ? `${uiDroneName(currentDrone.name)} / ${resolveChatNameForDrone(currentDrone, selectedChat)}`
      : '';

  React.useEffect(() => {
    if (newDraftChatsRef.current.size === 0) return;
    for (const [key, tracked] of newDraftChatsRef.current) {
      const active =
        String(selectedDrone ?? '').trim() === tracked.droneId &&
        (String(selectedChat ?? '').trim() || 'default') === tracked.chatName;
      if (active) tracked.wasActivated = true;
      const drone = droneByIdRef.current[tracked.droneId];
      const chatKnown = Boolean(drone?.chats?.includes(tracked.chatName));
      const stillDraft = !chatKnown || drone?.draftChats?.[tracked.chatName] === true;
      const draftKey = chatInputDraftKeyForDroneChat(tracked.droneId, tracked.chatName);
      const hasDraftContent = Boolean(
        String(useDroneHubUiStore.getState().chatInputDrafts[draftKey] ?? '').trim(),
      ) || tracked.keepWhenLeft || tracked.publishFailed;
      const disposition = shortcutDraftChatDisposition({
        active,
        wasActivated: tracked.wasActivated,
        stillDraft,
        hasDraftContent,
        submissionInFlight: tracked.submissionInFlight,
      });
      if (disposition === 'wait') continue;

      if (disposition === 'retain' && !tracked.serverCreated) continue;
      if (disposition === 'retain') {
        newDraftChatsRef.current.delete(key);
        continue;
      }
      removeOptimisticDraftChat(tracked.droneId, tracked.chatName);
      hideOptimisticallyRemovedDraftChat(tracked.droneId, tracked.chatName);
      clearStartupSeedForChat(tracked.droneId, tracked.chatName);
      if (!tracked.serverCreated) {
        tracked.abandoned = true;
        continue;
      }
      deleteAbandonedDraftChat(key, tracked);
    }
  }, [
    drones,
    clearStartupSeedForChat,
    deleteAbandonedDraftChat,
    hideOptimisticallyRemovedDraftChat,
    removeOptimisticDraftChat,
    selectedChat,
    selectedDrone,
  ]);
  const toggleSelectedDronePinnedFromShortcut = React.useCallback((): boolean => {
    if (selectedDronePinShortcutBusyRef.current) return true;
    const mutation = resolveSelectedDronePinMutation({
      selectedDroneIds,
      activeDroneId: currentDrone?.id,
      availableDroneIds: new Set(
        [...drones, ...sidebarDrones]
          .map((drone) => String(drone?.id ?? '').trim())
          .filter(Boolean),
      ),
      pinnedDroneIds: useDroneHubUiStore.getState().pinnedDroneIds,
    });
    if (!mutation) return false;
    selectedDronePinShortcutBusyRef.current = true;
    void setDronesPinned(mutation.droneIds, mutation.pinned)
      .then((saved) => {
        if (saved) return;
        showShortcutToast(
          `Could not ${mutation.pinned ? 'pin' : 'unpin'} the selected ${mutation.droneIds.length === 1 ? 'drone' : 'drones'}.`,
          mutation.pinned ? 'Pin failed' : 'Unpin failed',
          'error',
        );
      })
      .finally(() => {
        selectedDronePinShortcutBusyRef.current = false;
      });
    return true;
  }, [
    currentDrone?.id,
    drones,
    selectedDroneIds,
    setDronesPinned,
    showShortcutToast,
    sidebarDrones,
  ]);
  const moveSelectedDroneToTopFromShortcut = React.useCallback((): boolean => {
    const droneId = String(selectedDrone ?? selectedDroneIds[0] ?? '').trim();
    if (!droneId) return false;
    const uiState = useDroneHubUiStore.getState();
    const pinnedIndex = uiState.pinnedDroneIds.indexOf(droneId);
    if (pinnedIndex >= 0) {
      if (pinnedIndex > 0) {
        uiState.setPinnedDroneIds([
          droneId,
          ...uiState.pinnedDroneIds.filter((pinnedDroneId) => pinnedDroneId !== droneId),
        ]);
      }
      return true;
    }
    const nodeTree = renderedSidebarNodeTreeRef.current;
    if (!nodeTree) return false;
    const nextNodeOrder = moveSidebarDroneToTopInNodeOrder(
      uiState.sidebarNodeOrderByParent,
      nodeTree,
      droneId,
    );
    if (!nextNodeOrder) return false;
    if (nextNodeOrder !== uiState.sidebarNodeOrderByParent) {
      uiState.setSidebarNodeOrderByParent(nextNodeOrder);
    }
    return true;
  }, [selectedDrone, selectedDroneIds]);
  const toggleSelectedDronesToDoFromShortcut = React.useCallback((): boolean => {
    const availableDroneIds = new Set(
      [...drones, ...sidebarDrones].map((drone) => String(drone?.id ?? '').trim()).filter(Boolean),
    );
    const selectedIds = Array.from(
      new Set(
        selectedDroneIds
          .map((droneId) => String(droneId ?? '').trim())
          .filter((droneId) => droneId && availableDroneIds.has(droneId)),
      ),
    );
    const activeDroneId = String(currentDrone?.id ?? selectedDrone ?? '').trim();
    const targetIds =
      selectedIds.length > 0
        ? selectedIds
        : activeDroneId && availableDroneIds.has(activeDroneId)
          ? [activeDroneId]
          : [];
    if (targetIds.length === 0) return false;

    const uiState = useDroneHubUiStore.getState();
    const currentToDoIds = new Set(uiState.toDoDroneIds);
    const removeTag = targetIds.every((droneId) => currentToDoIds.has(droneId));
    if (removeTag) {
      uiState.setToDoDroneIds(
        uiState.toDoDroneIds.filter((droneId) => !targetIds.includes(droneId)),
      );
    } else {
      uiState.setToDoDroneIds([...uiState.toDoDroneIds, ...targetIds]);
    }
    return true;
  }, [currentDrone?.id, drones, selectedDrone, selectedDroneIds, sidebarDrones]);
  const quickActionDialogProps = useDroneHubLifecycleEffects({
    quickActionUnavailable: {
      ...(!currentDrone || selectedGroupMultiChat ? Object.fromEntries([
        'createDroneChat', 'cloneDroneChat', 'createSideChat', 'createChatGroup', 'alignFloatingChats', 'openTerminalTab',
        'openPullRequestsTab', 'openFilesTab', 'openCanvasTab', 'openChangesTab',
      ].map((id) => [id, 'Select a drone chat'])) : {}),
      ...(selectedGroupMultiChat || !selectedDrone || !currentDrone
        ? { createDraftDroneInCurrentGroup: 'Select a drone or group' } : {}),
      ...(!currentDrone && selectedDroneIds.length === 0 ? Object.fromEntries([
        'toggleSelectedDronePinned', 'moveSelectedDroneToTop', 'toggleSelectedDronesToDo', 'markSelectedDronesUnread',
      ].map((id) => [id, 'Select a drone'])) : {}),
    },
    terminalMenuRef,
    terminalMenuOpen,
    setTerminalMenuOpen,
    headerOverflowRef,
    headerOverflowOpen,
    setHeaderOverflowOpen,
    droneErrorModal,
    setDroneErrorModal,
    openHome,
    navigateBack,
    navigateForward,
    openDraftChatComposer,
    openCurrentGroupDraftChatComposer,
    createDroneChatFromShortcut,
    cloneDroneChatFromShortcut,
    toggleSelectedDronePinnedFromShortcut,
    moveSelectedDroneToTopFromShortcut,
    toggleSelectedDronesToDoFromShortcut,
    openGroupMultiChat,
    openSidebarVisibleMultiChat,
    openQuickOpenFromShortcut,
    createUntitledFileFromShortcut,
    toggleVoiceClipboardRecording,
    draftCreateOpen,
    draftCreateNameRef,
    draftChat,
    setDraftCreateOpen,
    setDraftCreateError,
    setDraftCreating,
    setDraftCreateName,
    setDraftCreateGroup,
    setDraftCreateParentDroneId,
    setDraftNameSuggesting,
    setDraftSuggestedName,
    setDraftNameSuggestionError,
    draftNameSuggestSeqRef,
    rightPanelTab,
    requestRightPanelTab,
    setSidebarCollapsed,
    toggleSidebarCollapsedManually,
    shortcutBindings,
    llmSettings,
    requestJson,
    showNameSuggestionFailureToast,
    chatUiMode,
    chatUiModeRef,
    setStartupSeedByDrone,
    drones,
    transcripts,
    visiblePendingPromptsWithStartup,
    sessionText,
    prevOutputLenRef,
    pinnedToBottomRef,
    outputScrollRef,
    updatePinned,
    currentDrone,
    selectedDrone,
    selectedChat,
    draftCreating,
    draftAutoRenaming,
    setDraftChat,
    onDeleteSelectedDroneFromInputShortcut: deleteSelectedDroneFromInputShortcut,
    onMarkSelectedDronesUnreadShortcut: markSelectedDronesUnreadShortcut,
  });
  type CanvasChatDeleteResult = {
    droneId: string;
    chatName: string;
    ok: boolean;
    deletedDrone?: boolean;
    error?: string | null;
  };
  const deleteCanvasChats = React.useCallback(
    async (
      targetsRaw: ReadonlyArray<{ droneId: string; chatName: string }>,
      opts?: DeleteDroneChatOptions,
    ): Promise<CanvasChatDeleteResult[]> => {
      const deleteMode = deleteActionSettingsState.deleteSettings?.deleteAction.mode ?? 'permanent';
      const results: CanvasChatDeleteResult[] = [];
      const deletable: Array<{ droneId: string; chatName: string; drone: DroneSummary | null; chats: string[] }> = [];
      const seen = new Set<string>();
      // A draft chat nothing was sent to and nothing is typed in loses nothing when it goes: no question.
      const untouchedDraft = (droneId: string, chatName: string, drone: DroneSummary | null): boolean => {
        const key = droneChatQueueKey(droneId, chatName);
        const tracked = newDraftChatsRef.current.get(key);
        return chatIsUntouchedDraft({
          draft: Boolean(tracked) || drone?.draftChats?.[chatName] === true,
          sending: tracked?.submissionInFlight || tracked?.publishFailed,
          queuedOrBusy: Boolean(drone?.queuedChats?.includes(chatName) || drone?.busyChats?.includes(chatName)),
          localQueuedCount: getQueuedPromptsForKey(key).length,
          composerText: useDroneHubUiStore.getState().chatInputDrafts[chatInputDraftKeyForDroneChat(droneId, chatName)],
        });
      };
      const untouched = new Set<string>();
      for (const raw of targetsRaw) {
        const droneId = String(raw?.droneId ?? '').trim();
        const chatName = String(raw?.chatName ?? '').trim() || 'default';
        const key = `${droneId}\u0000${chatName}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const fail = (error: string) => results.push({ droneId, chatName, ok: false, error });
        if (!droneId) {
          fail('Missing drone id.');
          continue;
        }
        if (!sidebarSelectableDroneIdSet.has(droneId)) {
          fail('Drone is unavailable.');
          continue;
        }
        const drone = drones.find((item) => item.id === droneId) ?? null;
        const chats =
          Array.isArray(drone?.chats) && drone!.chats.length > 0 ? drone!.chats : ['default'];
        const sideChat = (drone?.sideChats ?? []).some((chat) => chat.name === chatName);
        const queueKey = droneChatQueueKey(droneId, chatName);
        const tracked = newDraftChatsRef.current.get(queueKey);
        if (!chats.includes(chatName) && !sideChat && tracked && untouchedDraft(droneId, chatName, drone)) {
          // Just created and not listed yet: drop it the way an abandoned new chat is dropped.
          removeOptimisticDraftChat(droneId, chatName);
          hideOptimisticallyRemovedDraftChat(droneId, chatName);
          clearStartupSeedForChat(droneId, chatName);
          if (tracked.serverCreated) deleteAbandonedDraftChat(queueKey, tracked);
          else tracked.abandoned = true;
          if (selectedDrone === droneId && selectedChat === chatName) setSelectedChat('default');
          results.push({ droneId, chatName, ok: true, deletedDrone: false, error: null });
          continue;
        }
        if (!chats.includes(chatName) && !sideChat) {
          fail(`Chat "${chatName}" is unavailable.`);
          continue;
        }
        if (untouchedDraft(droneId, chatName, drone)) untouched.add(queueKey);
        deletable.push({ droneId, chatName, drone, chats: sideChat ? [] : chats });
      }

      // The last chat of a drone is the drone: deleting it asks about the drone instead.
      if (deletable.length === 1 && deletable[0].chats.length > 0 && deletable[0].chats.length <= 1) {
        const { droneId, chatName } = deletable[0];
        const opened = requestDeleteDrones([droneId]);
        results.push({
          droneId,
          chatName,
          ok: false,
          deletedDrone: false,
          error: opened ? '' : 'Failed to open delete confirmation.',
        });
        return results;
      }
      const kept: Array<(typeof deletable)[number]> = [];
      for (const target of deletable) {
        // A side chat is not one of the drone's chats, so it never stands in for the drone.
        if (target.chats.length > 0 && !deletableChatNames(
          target.chats,
          deletable.filter((item) => item.droneId === target.droneId).map((item) => item.chatName),
        ).includes(target.chatName)) continue;
        kept.push(target);
      }
      if (kept.length === 0) return results;

      const allUntouched = kept.every((target) => untouched.has(droneChatQueueKey(target.droneId, target.chatName)));
      if (opts?.confirmed !== true && !allUntouched) {
        const defaultChatKept = deletable.some((target) => target.chatName === 'default' && !kept.includes(target));
        const targetNames = new Set(kept.map((target) => `${target.droneId}\u0000${target.chatName}`));
        const sideChatCount = [...new Set(kept.map((target) => target.droneId))].reduce((count, droneId) => {
          const drone = drones.find((item) => item.id === droneId) ?? null;
          const sources = kept.filter((target) => target.droneId === droneId).map((target) => target.chatName);
          return count + sideChatDescendantNames(drone?.sideChats, sources)
            .filter((chatName) => !targetNames.has(`${droneId}\u0000${chatName}`)).length;
        }, 0);
        const question = buildCanvasChatDeleteConfirmation({
          targets: kept,
          droneLabelById: (droneId) => {
            const drone = drones.find((item) => item.id === droneId) ?? null;
            return drone ? uiDroneName(drone.name) : droneId;
          },
          deleteMode,
          isDraft: (droneId, chatName) =>
            drones.find((item) => item.id === droneId)?.draftChats?.[chatName] === true,
          sideChatCount,
        });
        const confirmed = await confirmDelete(
          defaultChatKept
            ? { ...question, message: `${question.message ?? ''} The default chat will be kept.`.trim() }
            : question,
        );
        if (!confirmed) {
          for (const target of kept) results.push({ droneId: target.droneId, chatName: target.chatName, ok: false, error: '' });
          return results;
        }
      }

      // Every surface showing one of these chats (its card, the open chat) shows it going away.
      const endChatDeletion = beginChatDeletion(kept);
      for (const { droneId, chatName, chats } of kept) {
        // Deleted here, so the cleanup of abandoned new chats must not delete it a second time.
        newDraftChatsRef.current.delete(droneChatQueueKey(droneId, chatName));
        try {
          const deletion = await requestJson<{ ok: true; deletedChat: string; chats: string[] }>(
            `/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}`,
            { method: 'DELETE' },
          );
          deleteChatRuntimeCache(chatRuntimeCacheKey(droneId, chatName));
          forgetDeletedChat(droneId, chatName);
          useDetachedChatStore.getState().forgetChat(droneId, chatName);
          setSidebarChatOrderByDrone((prev) => {
            const currentOrder = prev[droneId];
            if (!currentOrder || !currentOrder.includes(chatName)) return prev;
            const next = { ...prev };
            const filtered = currentOrder.filter((entry) => entry !== chatName);
            if (filtered.length === 0) {
              delete next[droneId];
              return next;
            }
            next[droneId] = filtered;
            return next;
          });
          if (selectedDrone === droneId && selectedChat === chatName) {
            const remaining = deletion.chats ?? chats.filter((chat) => chat !== chatName);
            const fallbackChat = remaining.includes('default')
              ? 'default'
              : (remaining[0] ?? 'default');
            setSelectedChat(fallbackChat);
          }
          results.push({ droneId, chatName, ok: true, deletedDrone: false, error: null });
        } catch (err: any) {
          results.push({ droneId, chatName, ok: false, deletedDrone: false, error: err?.message ?? String(err) });
          endChatDeletion({ droneId, chatName });
        }
      }
      // Deleted ones stay marked until the whole batch is done: callers drop them together.
      for (const target of kept) endChatDeletion(target);
      return results;
    },
    [
      deleteActionSettingsState.deleteSettings,
      clearStartupSeedForChat,
      confirmDelete,
      deleteAbandonedDraftChat,
      drones,
      forgetDeletedChat,
      getQueuedPromptsForKey,
      hideOptimisticallyRemovedDraftChat,
      removeOptimisticDraftChat,
      requestDeleteDrones,
      requestJson,
      selectedChat,
      selectedDrone,
      setSelectedChat,
      setSidebarChatOrderByDrone,
      sidebarSelectableDroneIdSet,
      uiDroneName,
    ],
  );
  /** One chat, as the sidebar asks; the same question and the same rules as a canvas selection. */
  const deleteCanvasChat = React.useCallback(
    async (
      droneId: string,
      chatName: string,
      opts?: DeleteDroneChatOptions,
    ): Promise<{ ok: boolean; deletedDrone?: boolean; error?: string | null }> => {
      const [result] = await deleteCanvasChats([{ droneId, chatName }], opts);
      return result ?? { ok: false, error: 'Missing drone id.' };
    },
    [deleteCanvasChats],
  );
  useChatDeleteShortcut(deleteCanvasChat);
  const selectedCanvasChatNodeId = React.useMemo(() => {
    const droneId = String(selectedDrone ?? '').trim();
    if (!droneId) return null;
    const chatName = String(selectedChat ?? '').trim() || 'default';
    return createCanvasChatNodeId(droneId, chatName);
  }, [selectedChat, selectedDrone]);

  const openedEditorFileTabsRef = React.useRef(openedEditorFileTabs);
  openedEditorFileTabsRef.current = openedEditorFileTabs;
  const handleDetachedFileTabsChange = React.useCallback((tabIds: string[]) => {
    setDetachedFileTabIds((current) =>
      current.length === tabIds.length && current.every((id, index) => id === tabIds[index]) ? current : tabIds,
    );
  }, []);
  const handleFileWindowClosed = React.useCallback((tabId: string) => {
    const tab = openedEditorFileTabsRef.current.find((entry) => entry.tabId === tabId);
    // Unsaved work goes back to the editor's tab strip instead of being lost.
    if (tab && !tab.dirty) closeEditorFile(tabId);
  }, [closeEditorFile]);
  const renderFileWindow = React.useCallback(
    (file: { tabId: string; path: string; name: string }): React.ReactNode => {
      const tab = openedEditorFileTabs.find((entry) => entry.tabId === file.tabId);
      if (!tab || !currentDrone) return null;
      return (
        <DetachedFileWindow
          droneId={tab.droneId}
          droneName={currentDrone.name}
          file={tab}
          onFileContentChange={(next) => setFileTabContent(tab.tabId, next)}
          onSaveFile={(content) => saveFileTab(tab.tabId, content)}
          onReloadFromDisk={() => reloadFileTabFromDisk(tab.tabId)}
          onOverwriteFile={() => overwriteFileTab(tab.tabId)}
          onCloseFile={() => closeEditorFile(tab.tabId)}
          onOpenResolvedFile={(next) => {
            if (tab.droneId !== currentDrone.id) openRootFileInEditor({ ...next, droneId: tab.droneId });
            else openFileInFilesPane(next);
          }}
          onAppendFileDictationLine={appendAndSaveFileDictationLine}
          onOpenFileDictationTarget={openFileDictationTarget}
        />
      );
    },
    [
      appendAndSaveFileDictationLine,
      closeEditorFile,
      currentDrone,
      openFileDictationTarget,
      openFileInFilesPane,
      openRootFileInEditor,
      openedEditorFileTabs,
      overwriteFileTab,
      reloadFileTabFromDisk,
      saveFileTab,
      setFileTabContent,
    ],
  );
  const fileWindows = React.useMemo<WorkspaceFileWindows>(() => ({
    presetRootPath: defaultFsPathForCurrentDrone,
    restorePresetFiles: (files) => { for (const file of files) openEditorFile({ path: file.path, name: file.name, droneId: file.droneId }); },
    render: renderFileWindow,
    openTabIds: openedEditorFileTabs.map((tab) => tab.tabId),
    dirtyTabIds: openedEditorFileTabs.filter((tab) => tab.dirty).map((tab) => tab.tabId),
    onDetachedTabsChange: handleDetachedFileTabsChange,
    onClosed: handleFileWindowClosed,
  }), [defaultFsPathForCurrentDrone, openEditorFile, handleDetachedFileTabsChange, handleFileWindowClosed, openedEditorFileTabs, renderFileWindow]);

  const renderRightPanelTabContent = React.useCallback(
    (drone: DroneSummary, tab: RightPanelTab, paneKey: PreviewPaneKey, chatsPaneOptions?: DroneChatsPaneOptions): React.ReactNode => {
      const terminalKey = terminalPaneStateKey(drone.id, paneKey);
      const terminalSessionsState = terminalKey
        ? (terminalSessionsByPane[terminalKey] ?? createTerminalPaneSessionsState())
        : createTerminalPaneSessionsState();
      const lockedPreview = tab === 'preview' ? (lockedPreviewByDrone[drone.id] ?? null) : null;
      const previewDrone = lockedPreview?.drone ?? drone;
      const previewCurrentDroneId = lockedPreview?.currentDroneId ?? currentDrone?.id ?? null;
      const previewSelectedPort = lockedPreview?.selectedPreviewPort ?? selectedPreviewPort;
      const previewPortReachability =
        lockedPreview?.currentPortReachability ?? currentPortReachability;
      const previewPortsLoading = lockedPreview?.portsLoading ?? portsLoading;
      const previewPortsError = lockedPreview?.portsError ?? portsError;
      const previewPortsErrorUi = lockedPreview?.portsErrorUi ?? portsErrorUi;
      const previewPortsPane = lockedPreview?.portsPane ?? portsPane;
      const previewDefaultUrl =
        lockedPreview?.selectedPreviewDefaultUrl ?? selectedPreviewDefaultUrl;
      const previewUrlOverride =
        lockedPreview?.selectedPreviewUrlOverride ?? selectedPreviewUrlOverride;
      const previewSetUrlOverride =
        lockedPreview?.setSelectedPreviewUrlOverride ?? setSelectedPreviewUrlOverride;
      const previewPortRows = lockedPreview?.portRows ?? portRows;

      // A pane can show a drone other than the selected one (a pinned desktop
      // window); the selected chat and Explorer home belong to the selected drone.
      const isSelectedDrone = drone.id === currentDrone?.id;
      return (
        <RightPanelTabContent
          chatsPaneOptions={chatsPaneOptions}
          drone={previewDrone}
          tab={tab}
          paneKey={paneKey}
          selectedChat={isSelectedDrone ? selectedChat : ''}
          droneById={droneById}
          droneNameById={droneNameById}
          droneRepoById={droneRepoById}
          fleetParentIdByDroneId={fleetParentIdByDroneId}
          fleetAssignedIdsByDroneId={fleetAssignedIdsByDroneId}
          chatNodeStateById={chatNodeStateById}
          onActivateChatFromCanvas={onActivateChatFromCanvas}
          onMoveSidebar={moveSidebar}
          onAssignCanvasDronesToOwner={async (ownerDroneId, targetDroneIds) =>
            openDroneDropActionModal(ownerDroneId, targetDroneIds)
          }
          onSendCanvasPrompt={sendCanvasPrompt}
          onCreateCanvasDroneFromDraft={createCanvasDroneFromDraft}
          onRenameCanvasChat={renameCanvasChat}
          onRenameCanvasDrone={renameCanvasDrone}
          onDeleteCanvasChats={deleteCanvasChats}
          onCloneCanvasChat={cloneDroneChat}
          onCloneCanvasDrone={cloneDroneWithoutSelection}
          onCreateCanvasChat={(droneId, settings) => createChatForTarget({
            droneId,
            // A card made on the canvas stays there until it is deleted, message or not.
            keepWhenLeft: true,
            configuration: newChatConfigurationForAgent(resolveAgentKeyToConfig(settings.agentKey), settings),
          })}
          onStartCanvasDraftChat={async (droneId, settings) => {
            const drone = droneByIdRef.current[droneId];
            if (!drone) return null;
            return startDraftDroneChat(drone, newChatConfigurationForAgent(resolveAgentKeyToConfig(settings.agentKey), settings), {
              keepWhenLeft: true,
              sending: true,
              // Opened only in the drone already open: another drone's chat would swap the workspace under the canvas.
              select: String(useDroneHubUiStore.getState().selectedDrone ?? '').trim() === droneId,
            });
          }}
          canvasSpawnAgentMenuEntries={spawnAgentMenuEntries}
          canvasSpawnAgentKey={spawnAgentKey}
          onOpenCanvasCustomAgentModal={() => setCustomAgentModalOpen(true)}
          resolveAgentKey={resolveAgentKeyToConfig}
          canvasSpawnModel={spawnModel}
          canvasCreateRepoMenuEntries={createRepoMenuEntries}
          canvasCreateRepoPath={chatHeaderRepoPath}
          onCanvasCreateRepoPathChange={setChatHeaderRepoPath}
          canvasCreateGroup={draftCreateGroup}
          onCanvasCreateGroupChange={setDraftCreateGroup}
          onDeleteCanvasDrones={(droneIds) => { requestDeleteDrones(droneIds); }}
          canvasDroneDeleteMode={deleteActionSettingsState.deleteSettings?.deleteAction.mode ?? 'permanent'}
          onDeleteCanvasDronesConfirmed={(droneIds) => {
            const rows = resolveDeleteDroneRows(droneIds);
            if (rows.length > 0) void runConfirmedDroneDelete(rows);
          }}
          currentDroneId={previewCurrentDroneId}
          currentCanvasChatNodeId={selectedCanvasChatNodeId}
          defaultFsPathForCurrentDrone={isSelectedDrone ? defaultFsPathForCurrentDrone : droneHomePath(drone) || '/'}
          terminalSessionsState={terminalSessionsState}
          onEnsureTerminalSessions={ensureTerminalPaneSessions}
          onCreateTerminalSession={createTerminalPaneTab}
          onActivateTerminalSession={setActiveTerminalPaneTab}
          onResolveTerminalSessionName={setTerminalPaneTabSessionName}
          onCloseTerminalSession={closeTerminalPaneTab}
          uiDroneName={uiDroneName}
          currentFsPath={currentFsPath}
          explorerReveal={explorerReveal}
          fsEntries={fsEntries}
          fsLoading={fsLoading}
          fsError={fsError}
          fsErrorUi={fsErrorUi}
          filesPane={filesPane}
          setCurrentFsPath={setCurrentFsPath}
          refreshFsList={refreshFsList}
          selectedPreviewPort={previewSelectedPort}
          currentPortReachability={previewPortReachability}
          portsLoading={previewPortsLoading}
          portsError={previewPortsError}
          portsErrorUi={previewPortsErrorUi}
          portsPane={previewPortsPane}
          selectedPreviewDefaultUrl={previewDefaultUrl}
          selectedPreviewUrlOverride={previewUrlOverride}
          setSelectedPreviewUrlOverride={previewSetUrlOverride}
          previewLocked={Boolean(lockedPreview)}
          onTogglePreviewLocked={() => {
            if (lockedPreview) {
              setPreviewLockedForDrone(drone.id, false);
              return;
            }
            setPreviewLockedForDrone(drone.id, true, {
              drone,
              currentDroneId: currentDrone?.id ?? null,
              selectedPreviewPort,
              currentPortReachability,
              portsLoading,
              portsError,
              portsErrorUi,
              portsPane: { waiting: portsPane.waiting, timedOut: portsPane.timedOut },
              selectedPreviewDefaultUrl,
              selectedPreviewUrlOverride,
              setSelectedPreviewUrlOverride,
              portRows,
            });
          }}
          agentLabel={agentLabel}
          portRows={previewPortRows}
          onRefreshOpenedEditorFile={refreshOpenedFile}
          onReloadOpenedEditorFileFromDisk={reloadOpenedFileFromDisk}
          onOverwriteOpenedEditorFile={overwriteOpenedFile}
          onOpenFileInEditor={(entry) => {
            if (entry.kind !== 'file') return;
            openFileInFilesPane({ path: entry.path, name: entry.name });
          }}
          onOpenFileInPanel={(entry) => {
            if (entry.kind !== 'file') return false;
            return openFileInPanelFromFilesPane({ path: entry.path, name: entry.name });
          }}
          onOpenFileTargetInEditor={(target) => {
            if (target.droneId && target.droneId !== currentDrone?.id) openRootFileInEditor({ ...target, droneId: target.droneId });
            else openFileInFilesPane(target);
          }}
          pendingFileOpenPath={pendingFileOpen && pendingFileOpen.droneId === currentDrone?.id ? pendingFileOpen.path : null}
          openedFile={{
            path: openedEditorFile?.path ?? null,
            name: openedEditorFile?.name ?? null,
            loading: openedEditorFileLoading,
            saving: openedEditorFileSaving,
            error: openedEditorFileError,
            kind: openedEditorFileKind,
            mime: openedEditorFileMime,
            size: openedEditorFileSize,
            content: openedEditorFileContent,
            dirty: openedEditorFileDirty,
            mtimeMs: openedEditorFileMtimeMs,
            revision: openedEditorFileRevision,
            externallyChanged: openedEditorFileExternallyChanged,
            canOverwriteExternalChange: openedEditorFileCanOverwriteExternalChange,
            targetLine: openedEditorFile?.targetLine ?? null,
            targetColumn: openedEditorFile?.targetColumn ?? null,
            navigationSeq: openedEditorFile?.navigationSeq ?? 0,
          }}
          quickOpen={{
            open: quickOpenOpen,
            query: quickOpenQuery,
            files: quickOpenFiles,
            recentFiles: openedEditorRecentFiles,
            loading: quickOpenLoading,
            error: quickOpenError,
            canGoBack: canGoBackLocation,
            canGoForward: canGoForwardLocation,
            onQueryChange: setQuickOpenQuery,
            onClose: closeQuickOpen,
            onOpenFile: (next) => {
              openFileInFilesPane(next);
              closeQuickOpen();
            },
            onGoBack: () => {
              const location = goBackLocation();
              if (location) revealEditorLocation(location);
            },
            onGoForward: () => {
              const location = goForwardLocation();
              if (location) revealEditorLocation(location);
            },
          }}
          openedFileTabs={editorStripFileTabs}
          activeOpenedFileTabId={activeOpenedFileTabId}
          onOpenedEditorFileContentChange={setOpenedFileContent}
          onSaveOpenedEditorFile={saveOpenedFile}
          onAppendFileDictationLine={appendAndSaveFileDictationLine}
          onOpenFileDictationTarget={openFileDictationTarget}
          onCloseOpenedEditorFile={closeEditorFile}
          onCloseOpenedEditorFiles={closeEditorFiles}
          onConfirmCloseOpenedEditorFilesForPaths={confirmCloseOpenedFileTabsForPaths}
          onCloseOpenedEditorFilesForPaths={closeOpenedFileTabsForPaths}
          onRemapOpenedEditorFilesForPathChange={remapOpenedFileTabsForPathChange}
          onActivateOpenedEditorFileTab={activateOpenedEditorFileTab}
          onReorderOpenedEditorFileTabs={reorderOpenedFileTabs}
          onRevealChangesFileInFiles={isSelectedDrone ? revealChangesFileInFiles : (_pane, repoRelativePath, repoRoot) => {
            const containerPath = resolveDroneRepoFilePath(drone, repoRelativePath, repoRoot);
            if (!containerPath) return;
            const slash = containerPath.lastIndexOf('/');
            setFsPathForDrone(drone, slash > 0 ? containerPath.slice(0, slash) : '/');
            setExplorerRootOpen(currentTopicId ? topicExplorerKey(currentTopicId) : drone.id, OWN_EXPLORER_ROOT, true);
            showDroneWorkspace(drone.id);
            requestRightPanelTab('editor');
          }}
          onOpenChangesFileInEditor={isSelectedDrone ? openChangesFileInEditor : (repoRelativePath, repoRoot) => {
            const containerPath = resolveDroneRepoFilePath(drone, repoRelativePath, repoRoot);
            if (!containerPath) return;
            openFileDictationTarget({ droneId: drone.id, path: containerPath, name: containerPath.split('/').filter(Boolean).pop() || containerPath });
          }}
          onOpenPullRequest={() => {
            if (!isSelectedDrone) showDroneWorkspace(drone.id);
            requestRightPanelTab('prs');
          }}
          onShowChanges={() => {
            if (!isSelectedDrone) showDroneWorkspace(drone.id);
            requestRightPanelTab('changes');
          }}
          explorerSwitcher={isSelectedDrone && tab === 'editor' ? (placement) => (
            <ExplorerWorkspaceSwitcher
              placement={placement}
              droneId={drone.id}
              droneName={uiDroneName(drone.name)}
              ownPath={droneHomePath(drone)}
              chatName={selectedChat || 'default'}
              current={null}
              ownIsLocal={drone.runtime === 'host'}
              roots={{
                shownIds: new Set(explorerRoots.map((root) => root.workspace.id)),
                onPick: (workspace) => {
                  if (!workspace) setExplorerRootOpen(explorerKey, OWN_EXPLORER_ROOT, true);
                  else if (explorerRoots.some((root) => root.workspace.id === workspace.id)) setExplorerRootOpen(explorerKey, workspace.id, true);
                  else addExplorerRoot(explorerKey, workspace);
                },
              }}
            />
          ) : undefined}
          explorerRoots={isSelectedDrone ? {
            droneId: explorerKey,
            ownName: uiDroneName(drone.name),
            ownOpen: explorerOwnOpen,
            roots: explorerRoots,
            editor: explorerRootsEditor,
          } : null}
          editorWorkspaceOf={editorWorkspaceOf}
        />
      );
    },
    [
      explorerKey,
      currentTopicId,
      explorerRoots,
      explorerOwnOpen,
      explorerRootsEditor,
      editorWorkspaceOf,
      openRootFileInEditor,
      revealEditorLocation,
      resolveDroneRepoFilePath,
      setFsPathForDrone,
      showDroneWorkspace,
      requestRightPanelTab,
      agentLabel,
      currentDrone?.id,
      currentFsPath,
      currentPortReachability,
      createCanvasDroneFromDraft,
      renameCanvasChat,
      renameCanvasDrone,
      deleteCanvasChat,
      cloneDroneChat,
      cloneDroneWithoutSelection,
      createChatForTarget,
      startDraftDroneChat,
      defaultFsPathForCurrentDrone,
      droneById,
      droneNameById,
      droneRepoById,
      fleetParentIdByDroneId,
      fleetAssignedIdsByDroneId,
      chatNodeStateById,
      onActivateChatFromCanvas,
      openDroneDropActionModal,
      filesPane,
      explorerReveal,
      pendingFileOpen,
      fsEntries,
      fsError,
      fsErrorUi,
      fsLoading,
      lockedPreviewByDrone,
      terminalSessionsByPane,
      portRows,
      portsError,
      portsErrorUi,
      portsLoading,
      portsPane,
      revealChangesFileInFiles,
      refreshFsList,
      sendCanvasPrompt,
      createRepoMenuEntries,
      chatHeaderRepoPath,
      draftCreateGroup,
      setChatHeaderRepoPath,
      setCustomAgentModalOpen,
      setDraftCreateGroup,
      ensureTerminalPaneSessions,
      createTerminalPaneTab,
      setActiveTerminalPaneTab,
      setTerminalPaneTabSessionName,
      closeTerminalPaneTab,
      setSpawnAgentKey,
      setSpawnModel,
      selectedChat,
      selectedCanvasChatNodeId,
      selectedPreviewDefaultUrl,
      selectedPreviewPort,
      selectedPreviewUrlOverride,
      setPreviewLockedForDrone,
      spawnAgentConfig,
      spawnAgentKey,
      spawnAgentMenuEntries,
      spawnModel,
      setCurrentFsPath,
      setRightPanelTab,
      setSelectedPreviewUrlOverride,
      uiDroneName,
      openChangesFileInEditor,
      openFileInFilesPane,
      openFileInPanelFromFilesPane,
      openFileDictationTarget,
      openedEditorRecentFiles,
      openedEditorFile,
      openedEditorFileContent,
      openedEditorFileDirty,
      openedEditorFileError,
      openedEditorFileKind,
      openedEditorFileLoading,
      openedEditorFileMime,
      openedEditorFileMtimeMs,
      openedEditorFileSaving,
      openedEditorFileSize,
      openedEditorFileTabs,
      activeOpenedFileTabId,
      activateOpenedEditorFileTab,
      quickOpenOpen,
      quickOpenQuery,
      quickOpenFiles,
      quickOpenLoading,
      quickOpenError,
      canGoBackLocation,
      canGoForwardLocation,
      closeQuickOpen,
      setQuickOpenQuery,
      goBackLocation,
      goForwardLocation,
      revealEditorLocationFromRoot,
      setOpenedFileContent,
      refreshOpenedFile,
      saveOpenedFile,
      appendAndSaveFileDictationLine,
      closeEditorFile,
      closeEditorFiles,
      confirmCloseOpenedFileTabsForPaths,
      closeOpenedFileTabsForPaths,
      remapOpenedFileTabsForPathChange,
      reorderOpenedFileTabs,
    ],
  );

  const renderPersistentPreviewContent = React.useCallback(
    (activeDroneId: string | null, previewVisible: boolean): React.ReactNode => {
      const sessionIds = new Set<string>();
      const sessionDrones: DroneSummary[] = [];
      if (previewVisible && currentDrone) {
        sessionIds.add(currentDrone.id);
        sessionDrones.push(currentDrone);
      }
      for (const snapshot of Object.values(lockedPreviewByDrone) as PreviewPaneSnapshot[]) {
        if (sessionIds.has(snapshot.drone.id)) continue;
        sessionIds.add(snapshot.drone.id);
        sessionDrones.push(snapshot.drone);
      }
      if (sessionDrones.length === 0) return null;
      return sessionDrones.map((sessionDrone) => {
        const visible = previewVisible && sessionDrone.id === activeDroneId;
        return (
          <div
            key={`preview-session:${sessionDrone.id}`}
            className={`absolute inset-0 min-h-0 overflow-hidden ${visible ? '' : 'opacity-0 pointer-events-none'}`}
            aria-hidden={!visible}
          >
            {renderRightPanelTabContent(sessionDrone, 'preview', 'single')}
          </div>
        );
      });
    },
    [currentDrone, lockedPreviewByDrone, renderRightPanelTabContent],
  );

  const handleAddCustomAgent = React.useCallback(() => {
    const label = newCustomAgentLabel.trim();
    const command = newCustomAgentCommand.trim();
    if (!label) {
      setCustomAgentError('Name is required.');
      return;
    }
    if (!command) {
      setCustomAgentError('Command is required.');
      return;
    }
    const base =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'custom';
    const rand = Math.random().toString(16).slice(2, 8);
    const id = `${base}-${rand}`;
    setCustomAgents((prev) => [{ id, label, command }, ...prev]);
    setCustomAgentError(null);
    setNewCustomAgentLabel('');
    setNewCustomAgentCommand('');
    setCustomAgentModalOpen(false);
  }, [newCustomAgentCommand, newCustomAgentLabel]);

  const sidebarDroneOperations = React.useMemo<DroneOperationsById>(() => {
    const operationIds = Object.keys(droneDeleteOperationModeById);
    if (operationIds.length === 0) return droneOperations;
    const next = { ...droneOperations };
    for (const id of operationIds) next[id] ??= 'delete';
    return next;
  }, [droneDeleteOperationModeById, droneOperations]);

  const topicsContext = React.useMemo<TopicsContextValue>(() => ({
    drones,
    droneById: Object.fromEntries(drones.map((drone) => [drone.id, drone])),
    openChat: selectDroneChat,
    openCanvas: (droneId: string, chatName: string, topicId: string) => {
      selectDroneChat(droneId, chatName);
      goToCanvasPlace({ scope: 'topic', topicId, groupKeys: [] });
      // The drone's workspace takes the request once it shows.
      window.setTimeout(() => requestRightPanelTab('canvas'), 0);
    },
    busyChatNodeIds: busyChatNodeIdSet,
    unreadByChatNodeId: unreadAgentMessageByChatNodeId,
    selectedChat: selectedDrone ? { droneId: String(selectedDrone), chatName: String(selectedChat ?? '').trim() || 'default' } : null,
    agentEntries: spawnAgentMenuEntries,
    resolveAgentKey: resolveAgentKeyToConfig,
    spawnAgentKey: String(spawnAgentKey ?? '').trim() || 'builtin:cursor',
    spawnModel: String(spawnModel ?? '').trim(),
  }), [busyChatNodeIdSet, drones, requestRightPanelTab, resolveAgentKeyToConfig, selectDroneChat, selectedChat, selectedDrone, spawnAgentKey, spawnAgentMenuEntries, spawnModel, unreadAgentMessageByChatNodeId]);

  const sidebarProps: DroneSidebarProps = useDroneHubSidebarProps({
    dronesError,
    groupMoveError,
    dronesLoading,
    sidebarDronesFilteredByRepo,
    sidebarVisibleDrones,
    sidebarDrones,
    pinnedDroneIds,
    sidebarOptimisticDroneIdSet,
    selectedDroneSet,
    highlightedDroneIds,
    busyChatNodeIdSet,
    unreadAgentMessageByChatNodeId,
    droneOperations: sidebarDroneOperations,
    deleteOperationModeById: droneDeleteOperationModeById,
    deleteMode: deleteActionSettingsState.deleteSettings?.deleteAction.mode ?? 'permanent',
    movingDroneGroups,
    sidebarGroups,
    canonicalGroups: registryGroups,
    sidebarGroupCreatedAtByName: registryGroupCreatedAtByName,
    sidebarGroupIdByName: registryGroupIdByName,
    sidebarHiddenGroupCount,
    collapsedGroups,
    deletingGroups,
    renamingGroups,
    sidebarHasUngroupedGroup,
    repos,
    reposLoading,
    reposError,
    drones: sidebarDisplayDrones,
    droneCountByRepoPath,
    uiDroneName,
    draftSidebarPlaceholder,
    openDraftChatComposer,
    selectDroneCard,
    selectDroneChat,
    createDroneChat,
    createDraftDroneChat,
    cloneDroneChat,
    cloningChatKeys,
    renameCanvasChat,
    deleteCanvasChat,
    cloneDroneFromSidebar,
    renameDroneTo,
    setDroneBaseImage,
    startDroneContainer,
    setDronePinned,
    moveSidebar,
    sidebarCommandQueue,
    uiPreferencesReady,
    deleteDrone: requestDeleteDrone,
    reparentDronesToParent,
    openDroneErrorModal,
    moveDronesToGroup,
    createGroup: createSidebarGroup,
    createGroupAndMove,
    setCollapsedGroups,
    renameGroup,
    openGroupMultiChat,
    openSidebarVisibleMultiChat,
    deleteGroup,
    deleteDronesInGroup,
    prepareSidebarDroneDragStart,
    setReposModalOpen,
    setRenderedSidebarNodeTree,
    setDroneSelectionFromSidebarFolder,
  });

  const overlaysProps: DroneHubOverlaysProps = useDroneHubOverlaysProps({
    activeRepoPath,
    setCustomAgentModalOpen,
    draftCreateOpen,
    draftCreateMode,
    setDraftCreateOpen,
    setDraftCreateMode,
    draftCreating,
    draftCreateError,
    draftCreateName,
    setDraftCreateName,
    draftCreateNameRef,
    draftNameSuggesting,
    draftSuggestedName,
    draftNameSuggestionError,
    draftCreateGroup,
    setDraftCreateGroup,
    createDroneFromDraft,
    customAgentModalOpen,
    customAgentError,
    customAgents,
    newCustomAgentLabel,
    setNewCustomAgentLabel,
    newCustomAgentCommand,
    setNewCustomAgentCommand,
    setCustomAgents,
    handleAddCustomAgent,
    nameSuggestToast,
    reposModalOpen,
    repos,
    reposError,
    reposLoading,
    deletingRepos,
    setReposModalOpen,
    setActiveRepoPath,
    deleteRepo,
    githubUrlForRepo,
    deleteMode: deleteActionSettingsState.deleteSettings?.deleteAction.mode ?? 'permanent',
    dirtyDroneApplyModal,
    closeDirtyDroneApplyModal,
    continueDirtyDroneApply,
    droneErrorModal,
    clearingDroneError,
    closeDroneErrorModal,
    clearDroneHubError,
    droneDeleteConfirm,
    droneDeleteConfirmError,
    closeDroneDeleteConfirm,
    confirmDroneDelete,
    renameDroneTarget,
    closeRenameDrone,
    clearRenameDroneError,
    confirmRenameDrone,
    droneOperations,
    droneDropActionModal,
    closeDroneDropActionModal,
    droppedDroneTarget,
    droppedDroneTargetLabel,
    droppedDroneRows,
    assignDroppedDronesToTarget,
    setNameSuggestToast,
  });

  const workspaceContentProps: DroneHubWorkspaceContentProps = useDroneHubWorkspaceContentProps({
    droneById,
    chatContextActions: {
      createChat: createChatForTarget,
      cloneChat: cloneChatForTarget,
    },
    renameCanvasChat,
    detachedChatAgent: currentDrone && effectiveChatInfo
      ? { droneId: currentDrone.id, chatName: selectedChat || 'default', agent: effectiveChatInfo.agent }
      : null,
    appView,
    llmSettingsState,
    deleteActionSettingsState,
    setupStatusState,
    requestJson,
    hubLogsState,
    hubLogsTailLines: HUB_LOGS_TAIL_LINES,
    hubLogsMaxBytes: HUB_LOGS_MAX_BYTES,
    setAppView,
    onReplayOnboarding: requestGuidedOnboardingReplay,
    onResetOnboarding: resetGuidedOnboardingDismissals,
    draftChat,
    createRuntime,
    repoBranchSource,
    setRepoBranchSource,
    repoCreateRemoteBranch,
    setRepoCreateRemoteBranch,
    setCreateRuntime,
    rememberNewDroneDraftContent,
    draftCreateMode,
    setDraftCreateMode,
    spawnAgentPermissionMode,
    setSpawnAgentPermissionMode,
    spawnApprovalPolicy,
    setSpawnApprovalPolicy,
    spawnAgentApprovalSupported,
    spawnAgentReadOnlySupported,
    spawnAgentMenuEntries,
    draftCreating,
    draftAutoRenaming,
    spawnAgentConfig,
    createRepoMenuEntries,
    draftCreateRepoPath: chatHeaderRepoPath,
    agentsMdLibraryFiles,
    agentsMdLibraryLoading,
    agentsMdLibraryError,
    draftAgentsMdLibraryFileId,
    setDraftAgentsMdLibraryFileId,
    draftAgentsMdOverrideEnabled,
    setDraftAgentsMdOverrideEnabled,
    draftAgentsMdOverride,
    setDraftAgentsMdOverride,
    draftRepoBranchOptions:
      repoBranchOptionsByPath[String(chatHeaderRepoPath ?? '').trim()] ?? null,
    setCustomAgentModalOpen,
    draftCreateName,
    draftCreateGroup,
    draftCreateParentDroneId,
    draftCreateError,
    queuedPromptsByDroneChat,
    setDraftChat,
    setDraftCreateOpen,
    setDraftCreateName,
    setDraftCreateGroup,
    setDraftCreateParentDroneId,
    setDraftAutoRenaming,
    startDraftPrompt,
    queueDraftPromptDuringCreate,
    createDroneFromDraft,
    enqueueQueuedPrompt,
    removeQueuedPrompt,
    setDraftCreateError,
    selectedGroupMultiChatData,
    groupBroadcastPromptError,
    sendGroupBroadcastPrompt,
    sendPromptInNewDroneChat,
    sendPromptInSideChat,
    deleteCanvasChat,
    createQueuedNewChatNow,
    focusedNewChatActionId,
    consumeNewChatActionAutoFocus,
    promotingNewChatActionById,
    promoteNewChatActionErrorById,
    handleAutoRenameChatFromFirstPrompt,
    publishSelectedDraft,
    publishingDraft,
    uiDroneName,
    selectDroneCard,
    selectDroneChat,
    deleteDrone: requestDeleteDrone,
    droneOperations,
    optimisticallyDeletedDrones,
    drones,
    dronesLoading,
    sidebarDrones,
    dronesError,
    unreadAgentMessageByChatNodeId,
    openDraftChatComposer,
    activeRepoPath,
    settingsActiveTab,
    registeredRepoPaths,
    registryGroupNames,
    setActiveRepoPath,
    setSettingsActiveTab,
    currentDrone,
    deleteMode: deleteActionSettingsState.deleteSettings?.deleteAction.mode ?? 'permanent',
    currentDroneLabel,
    showRespondingAsStatusInHeader,
    chatUiMode,
    loadingSession,
    sessionError,
    loadingTranscript,
    refreshingTranscript,
    transcriptError,
    chatInfoError,
    loadingChatInfo,
    repoOpError,
    repoOpErrorMeta,
    openDroneErrorModal,
    launchHint,
    currentAgentKey,
    pickAgentValue,
    toolbarAgentMenuEntries,
    agentLocked,
    agentDisabled,
    agentLabel,
    chatRuntimeMetadataAvailable,
    chatId: chatInfo?.chatId ?? null,
    chatSubscriptions: chatInfo?.subscriptions ?? [],
    modelControlEnabled,
    availableChatModels,
    currentModel,
    currentReasoning,
    setChatModelSettings,
    agentPermissionMode: effectiveChatInfo?.agentPermissionMode ?? 'execute',
    setChatAgentPermissionMode,
    approvalPolicy: effectiveChatInfo?.approvalPolicy ?? 'ask',
    setChatApprovalPolicy,
    dockerSnapshotAfterAgentMessageEnabled:
      effectiveChatInfo?.dockerSnapshotAfterAgentMessageEnabled === true,
    setDockerSnapshotAfterAgentMessageEnabled,
    subagentsEnabled: effectiveChatInfo?.subagentsEnabled === true,
    setChatSubagentsEnabled,
    setChatInfoError,
    modelDisabled,
    loadingChatModels,
    chatModelsError,
    chatModelsStale,
    currentDroneRepoAttached,
    currentDroneRepoPath,
    openDroneTerminal,
    openingTerminal,
    openDroneEditor,
    openingEditor,
    pullRepoChanges,
    pushRepoChanges,
    localCheckout,
    localCheckoutLoading,
    localCheckoutBusy,
    useRepoLocally,
    updateRepoLocally,
    setLocalAutoUpdates,
    returnRepoLocalCheckout,
    applyRepoLocalCheckout,
    openDroneDropActionModal,
    repoOp,
    headerOverflowRef,
    reseedRepo,
    terminalMenuRef,
    terminalLabel,
    terminalOptions,
    requestRightPanelTab,
    rightPanelTabs,
    rightPanelTab,
    setRightPanelTab,
    rightPanelTabLabels: RIGHT_PANEL_TAB_LABELS,
    transcripts,
    visiblePendingPromptsWithStartup,
    transcriptMessageId,
    outputScrollRef,
    updatePinned,
    startupSeedForCurrentDrone,
    clearStartupSeedForDrone,
    sessionText,
    pinnedToBottom,
    selectedDroneIdentity,
    promptError,
    sendingPrompt,
    sendPromptText,
    canStopResponse,
    requestStopResponse,
    stoppingResponse,
    stopResponseError,
    requestCancelPendingPrompt,
    cancellingPendingPromptById,
    cancelPendingPromptErrorById,
    requestResolvePendingPromptInterruption,
    resolvingInterruptionById,
    interruptionResolutionErrorById,
    onOpenMarkdownFileReference: openMarkdownFileReference,
    openedEditorFilePath: openedEditorFile?.path ?? null,
    openedEditorFileName: openedEditorFile?.name ?? null,
    openedEditorFileLoading,
    openedEditorFileSaving,
    openedEditorFileError,
    openedEditorFileOpenFailureMessage: openedEditorFileOpenFailure?.message ?? null,
    openedEditorFileOpenFailureAt: openedEditorFileOpenFailure?.at ?? null,
    openedEditorFileKind,
    openedEditorFileMime,
    openedEditorFileSize,
    openedEditorFileContent,
    openedEditorFileDirty,
    openedEditorFileMtimeMs,
    openedEditorFileTargetLine: openedEditorFile?.targetLine ?? null,
    openedEditorFileTargetColumn: openedEditorFile?.targetColumn ?? null,
    openedEditorFileNavigationSeq: openedEditorFile?.navigationSeq ?? 0,
    onOpenedEditorFileContentChange: setOpenedFileContent,
    onSaveOpenedEditorFile: saveOpenedFile,
    onCloseOpenedEditorFile: closeEditorFile,
    rightPanelOpenRequestSeq,
    visibleToolTabs,
    onVisibleToolTabsChange: handleVisibleToolTabsChange,
    renderRightPanelTabContent,
    fileWindows,
    renderPersistentPreviewContent,
  });

  return {
    topicsContext,
    quickActionDialogProps,
    sidebarProps,
    overlaysProps,
    workspaceContentProps,
    globalDictationProps: {
      activeChatLabel: globalDictationActiveChatLabel,
      resolveTarget: resolveGlobalDictationTarget,
      send: sendGlobalDictation,
    },
  };
}
