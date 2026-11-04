import type { CanvasSendPrompt, CanvasDraftCreation } from '../canvas/canvas-messaging';
import React from 'react';
import type { DroneChatsPaneOptions } from './DroneChatsDock';
import type { CanvasNewCardSettings } from '../canvas/canvas-new-card-settings';
import type { DroneDeleteMode } from './settings-types';
import type { PaneKey } from './pane-key';
import type { TerminalPaneSessionsState } from '../terminal/terminal-tabs-state';
import type { ChatAgentConfig } from '../../domain';
import {
  UiPaneState,
  UiPanel,
  UiToolbarButton,
  type UiMenuSelectEntry,
} from '../../ui/components';
import type {
  DroneFsEntry,
  DronePortMapping,
  RepoPullRequestSummary,
  DroneSummary,
  PortReachabilityByHostPort,
} from '../types';
import type { DroneOpenedFileState, DroneOpenedFileTabState } from '../files/opened-file-types';
import type { QuickOpenFile, QuickOpenRecentFile } from '../files/quick-open-state';
import {
  RIGHT_PANEL_TAB_LABELS,
  repoUnavailableReasonForRuntime,
  type RightPanelTab,
} from './app-config';
import { AsyncPaneBoundary, type PaneModuleLoader } from './AsyncPaneBoundary';
import { isDroneStartingOrSeeding } from './helpers';
import type { ExplorerRootsProps } from '../files/ExplorerRootsColumn';
import type { SidebarMoveIntent } from '@drone/hub-model/sidebar';
import type { EditorWorkspaceInfo } from './DroneEditorDock';

const loadDroneCanvasDock = async () => (await import('../canvas/DroneCanvasDock')).DroneCanvasDock;
const loadDroneChatsDock = async () => (await import('./DroneChatsDock')).DroneChatsDock;
const loadDroneChangesDock = async () => (await import('../changes/DroneChangesDock')).DroneChangesDock;
const loadDroneChangeRequestsDock = async () =>
  (await import('../changeRequests/DroneChangeRequestsDock')).DroneChangeRequestsDock;
const loadDroneEnvDock = async () => (await import('../env/DroneEnvDock')).DroneEnvDock;
const loadDroneFilesDock = async () => (await import('../files/DroneFilesDock')).DroneFilesDock;
const loadExplorerRootsColumn = async () => (await import('../files/ExplorerRootsColumn')).ExplorerRootsColumn;
const loadDroneLinksDock = async () => (await import('../overview/DroneLinksDock')).DroneLinksDock;
const loadDronePreviewDock = async () => (await import('../overview/DronePreviewDock')).DronePreviewDock;
const loadDronePullRequestsDock = async () =>
  (await import('../pullRequests/DronePullRequestsDock')).DronePullRequestsDock;
const loadDroneTerminalDock = async () => (await import('../terminal/DroneTerminalDock')).DroneTerminalDock;
const loadWhiteboardDock = async () => (await import('../whiteboard/WhiteboardDock')).WhiteboardDock;
const loadDroneWorkflowsDock = async () => (await import('../workflows/DroneWorkflowsDock')).DroneWorkflowsDock;
const loadChannelsDock = async () => (await import('../channels/ChannelsDock')).ChannelsDock;
const loadIssuesDock = async () => (await import('../issues/IssuesDock')).IssuesDock;
const loadDroneEditorDock = async () => (await import('./DroneEditorDock')).DroneEditorDock;
const loadDroneEditorWorkspace = async () => (await import('./DroneEditorWorkspace')).DroneEditorWorkspace;

export function RightPanelPaneLoadingFallback({ tab }: { tab: RightPanelTab }) {
  const label = RIGHT_PANEL_TAB_LABELS[tab] ?? 'Pane';
  const loadingLabel = tab === 'env' ? 'environment' : label.toLowerCase();
  return (
    <UiPanel flush surface="alternate" className="h-full w-full">
      <UiPaneState kind="loading" title={`Loading ${loadingLabel}…`} />
    </UiPanel>
  );
}

export function RightPanelPaneLoadError({
  tab,
  message,
  onRetry,
}: {
  tab: RightPanelTab;
  message: string;
  onRetry: () => void;
}) {
  const label = RIGHT_PANEL_TAB_LABELS[tab] ?? 'Pane';
  return (
    <UiPanel flush surface="alternate" className="h-full w-full">
      <UiPaneState
        kind="error"
        title={`${label} failed to load`}
        description={message}
        action={
          <UiToolbarButton tone="danger" onClick={onRetry}>
            Retry
          </UiToolbarButton>
        }
      />
    </UiPanel>
  );
}

function PaneModule<T extends React.ComponentType<any>>({
  tab,
  load,
  children,
}: {
  tab: RightPanelTab;
  load: PaneModuleLoader<T>;
  children: (Component: T) => React.ReactNode;
}) {
  const label = RIGHT_PANEL_TAB_LABELS[tab] ?? 'Pane';
  return (
    <AsyncPaneBoundary
      tab={tab}
      label={label}
      load={load}
      loadingFallback={<RightPanelPaneLoadingFallback tab={tab} />}
      errorFallback={(message, retry) => <RightPanelPaneLoadError tab={tab} message={message} onRetry={retry} />}
    >
      {children}
    </AsyncPaneBoundary>
  );
}

type PaneReadinessState = {
  waiting: boolean;
  timedOut: boolean;
};

type RightPanelTabContentProps = {
  chatsPaneOptions?: DroneChatsPaneOptions;
  drone: DroneSummary;
  tab: RightPanelTab;
  paneKey: PaneKey;
  selectedChat: string;
  droneById: Record<string, DroneSummary>;
  droneNameById: Record<string, string>;
  droneRepoById: Record<string, string>;
  fleetParentIdByDroneId: Record<string, string>;
  fleetAssignedIdsByDroneId: Record<string, string[]>;
  chatNodeStateById: Record<
    string,
    {
      statusOk: boolean;
      statusError: string | null;
      hubPhase?: DroneSummary['hubPhase'];
      hubMessage?: DroneSummary['hubMessage'];
      busy: boolean;
      unreadAgentMessage: boolean;
      lastAgentSnippet: string | null;
    }
  >;
  onActivateChatFromCanvas: (droneId: string, chatName: string) => void;
  /** The sidebar's own move, for chats moved on the organized canvas board. */
  onMoveSidebar?: (intent: SidebarMoveIntent) => Promise<unknown>;
  onAssignCanvasDronesToOwner: (
    ownerDroneId: string,
    targetDroneIds: string[],
  ) => Promise<{ ok: boolean; error?: string | null }>;
  onSendCanvasPrompt: CanvasSendPrompt;
  onCreateCanvasDroneFromDraft: (payload: CanvasDraftCreation) => Promise<{ ok: boolean; droneId?: string; droneName?: string; error?: string | null }>;
  onRenameCanvasChat: (
    droneId: string,
    chatName: string,
    newName: string,
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  onRenameCanvasDrone: (droneId: string, newName: string) => Promise<{ ok: boolean; error?: string | null }>;
  onDeleteCanvasChats: (
    targets: ReadonlyArray<{ droneId: string; chatName: string }>,
  ) => Promise<Array<{ droneId: string; chatName: string; ok: boolean; deletedDrone?: boolean; error?: string | null }>>;
  onCloneCanvasDrone: (
    drone: DroneSummary,
  ) => Promise<{ ok: boolean; droneId?: string; droneName?: string }> | { ok: boolean; droneId?: string; droneName?: string };
  onCloneCanvasChat: (
    droneId: string,
    chatName: string,
    opts?: { select?: boolean; boardPosition?: { x: number; y: number } },
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  onCreateCanvasChat: (droneId: string, settings: CanvasNewCardSettings) => Promise<boolean>;
  onStartCanvasDraftChat: (droneId: string, settings: CanvasNewCardSettings) => Promise<{ chatName: string; chatId: string } | null>;
  canvasSpawnAgentMenuEntries: UiMenuSelectEntry[];
  canvasSpawnAgentKey: string;
  onOpenCanvasCustomAgentModal: () => void;
  resolveAgentKey: (key: string) => ChatAgentConfig;
  canvasSpawnModel: string;
  canvasCreateRepoMenuEntries: UiMenuSelectEntry[];
  canvasCreateRepoPath: string;
  onCanvasCreateRepoPathChange: (next: string) => void;
  canvasCreateGroup: string;
  onCanvasCreateGroupChange: (next: string) => void;
  onDeleteCanvasDrones?: (droneIds: string[]) => void;
  canvasDroneDeleteMode?: DroneDeleteMode;
  onDeleteCanvasDronesConfirmed?: (droneIds: string[]) => void;
  currentDroneId: string | null;
  currentCanvasChatNodeId: string | null;
  defaultFsPathForCurrentDrone: string;
  terminalSessionsState: TerminalPaneSessionsState;
  onEnsureTerminalSessions: (droneId: string, paneKey: PaneKey, cwd: string) => void;
  onCreateTerminalSession: (droneId: string, paneKey: PaneKey, cwd: string) => void;
  onActivateTerminalSession: (droneId: string, paneKey: PaneKey, sessionId: string) => void;
  onResolveTerminalSessionName: (
    droneId: string,
    paneKey: PaneKey,
    sessionId: string,
    sessionName: string,
  ) => void;
  onCloseTerminalSession: (droneId: string, paneKey: PaneKey, sessionId: string) => void;
  uiDroneName: (nameRaw: string) => string;
  currentFsPath: string;
  explorerReveal?: { path: string; sequence: number; kind?: 'file' | 'directory' } | null;
  fsEntries: DroneFsEntry[];
  fsLoading: boolean;
  fsError: string | null;
  fsErrorUi: string | null;
  filesPane: PaneReadinessState;
  setCurrentFsPath: (nextPath: string) => void;
  refreshFsList: () => void;
  onRefreshOpenedEditorFile: () => void;
  onReloadOpenedEditorFileFromDisk: () => void;
  onOverwriteOpenedEditorFile: () => Promise<boolean>;
  selectedPreviewPort: DronePortMapping | null;
  currentPortReachability: PortReachabilityByHostPort;
  portsLoading: boolean;
  portsError: string | null;
  portsErrorUi: string | null;
  portsPane: PaneReadinessState;
  selectedPreviewDefaultUrl: string | null;
  selectedPreviewUrlOverride: string | null;
  setSelectedPreviewUrlOverride: (nextUrl: string | null) => void;
  previewLocked: boolean;
  onTogglePreviewLocked: () => void;
  agentLabel: string;
  portRows: DronePortMapping[];
  onOpenFileInEditor: (entry: DroneFsEntry) => void;
  onOpenFileInPanel: (entry: DroneFsEntry) => boolean;
  /** `droneId` names another workspace's file (as the file routes take it), opened in this drone's editor. */
  onOpenFileTargetInEditor: (next: { path: string; name: string; line?: number | null; column?: number | null; droneId?: string }) => void;
  pendingFileOpenPath?: string | null;
  openedFile: DroneOpenedFileState;
  quickOpen: {
    open: boolean;
    query: string;
    files: QuickOpenFile[];
    recentFiles: QuickOpenRecentFile[];
    loading: boolean;
    error: string | null;
    canGoBack: boolean;
    canGoForward: boolean;
    onQueryChange: (next: string) => void;
    onClose: () => void;
    onOpenFile: (next: { path: string; name: string; line?: number | null; column?: number | null }) => void;
    onGoBack: () => void;
    onGoForward: () => void;
  };
  openedFileTabs: DroneOpenedFileTabState[];
  activeOpenedFileTabId: string | null;
  onOpenedEditorFileContentChange: (next: string) => void;
  onSaveOpenedEditorFile: (contentOverride?: string) => Promise<boolean>;
  onAppendFileDictationLine: (input: {
    droneId: string;
    path: string;
    line: string;
  }) => Promise<boolean>;
  onOpenFileDictationTarget: (target: {
    droneId: string;
    path: string;
    name: string;
  }) => void;
  onCloseOpenedEditorFile: (tabId?: string | null) => void;
  onCloseOpenedEditorFiles: (tabIds: string[], keepActiveTabId: string) => void;
  onConfirmCloseOpenedEditorFilesForPaths: (paths: string[], actionLabel?: string) => boolean | Promise<boolean>;
  onCloseOpenedEditorFilesForPaths: (paths: string[]) => void;
  onRemapOpenedEditorFilesForPathChange: (sourcePath: string, targetPath: string) => void;
  onActivateOpenedEditorFileTab: (tabId: string) => void;
  onReorderOpenedEditorFileTabs: (fromTabId: string, toTabId: string) => void;
  onOpenPullRequest: (paneKey: PaneKey, pullRequest: RepoPullRequestSummary) => void;
  /** `repoRoot` is given for a file in another worktree than the drone's main checkout. */
  onRevealChangesFileInFiles: (paneKey: PaneKey, repoRelativePath: string, repoRoot?: string) => void;
  onOpenChangesFileInEditor: (repoRelativePath: string, repoRoot?: string) => void;
  onShowChanges: () => void;
  /**
   * Chooses which workspace the Editor's File Explorer shows, or adds one as a root: in the explorer's header row, or
   * in its dock tab when it has one.
   */
  explorerSwitcher?: (placement: 'header' | 'tab') => React.ReactNode;
  /** Other workspaces the File Explorer shows as roots below the drone's own files, with tabs in the drone's editor. */
  explorerRoots?: ExplorerRootsProps | null;
  /** What the other workspaces of the editor's tabs are, by file route id. */
  editorWorkspaceOf?: (droneId: string) => EditorWorkspaceInfo | null;
};

export function RightPanelTabContent(props: RightPanelTabContentProps) {
  const {
  chatsPaneOptions,
  drone,
  tab,
  paneKey,
  selectedChat,
  droneById,
  droneNameById,
  droneRepoById,
  fleetParentIdByDroneId,
  fleetAssignedIdsByDroneId,
  chatNodeStateById,
  onActivateChatFromCanvas,
  onAssignCanvasDronesToOwner,
  onMoveSidebar,
  onSendCanvasPrompt,
  onCreateCanvasDroneFromDraft,
  onRenameCanvasChat,
  onRenameCanvasDrone,
  onDeleteCanvasChats,
  onCloneCanvasDrone,
  onCloneCanvasChat,
  onCreateCanvasChat,
  onStartCanvasDraftChat,
  canvasSpawnAgentMenuEntries,
  canvasSpawnAgentKey,
  onOpenCanvasCustomAgentModal,
  resolveAgentKey,
  canvasSpawnModel,
  canvasCreateRepoMenuEntries,
  canvasCreateRepoPath,
  onCanvasCreateRepoPathChange,
  canvasCreateGroup,
  onCanvasCreateGroupChange,
  onDeleteCanvasDrones,
  canvasDroneDeleteMode,
  onDeleteCanvasDronesConfirmed,
  currentDroneId,
  currentCanvasChatNodeId,
  defaultFsPathForCurrentDrone,
  terminalSessionsState,
  onEnsureTerminalSessions,
  onCreateTerminalSession,
  onActivateTerminalSession,
  onResolveTerminalSessionName,
  onCloseTerminalSession,
  uiDroneName,
  currentFsPath,
  explorerReveal,
  fsEntries,
  fsLoading,
  fsError,
  fsErrorUi,
  filesPane,
  setCurrentFsPath,
  refreshFsList,
  onRefreshOpenedEditorFile,
  onReloadOpenedEditorFileFromDisk,
  onOverwriteOpenedEditorFile,
  selectedPreviewPort,
  currentPortReachability,
  portsLoading,
  portsError,
  portsErrorUi,
  portsPane,
  selectedPreviewDefaultUrl,
  selectedPreviewUrlOverride,
  setSelectedPreviewUrlOverride,
  previewLocked,
  onTogglePreviewLocked,
  agentLabel,
  portRows,
  onOpenFileInEditor,
  onOpenFileInPanel,
  onOpenFileTargetInEditor,
  pendingFileOpenPath,
  openedFile,
  quickOpen,
  openedFileTabs,
  activeOpenedFileTabId,
  onOpenedEditorFileContentChange,
  onSaveOpenedEditorFile,
  onAppendFileDictationLine,
  onOpenFileDictationTarget,
  onCloseOpenedEditorFile,
  onConfirmCloseOpenedEditorFilesForPaths,
  onCloseOpenedEditorFilesForPaths,
  onRemapOpenedEditorFilesForPathChange,
  onActivateOpenedEditorFileTab,
  onReorderOpenedEditorFileTabs,
  onOpenPullRequest,
  onRevealChangesFileInFiles,
  onOpenChangesFileInEditor,
  onShowChanges,
  } = props;
  const disabled = isDroneStartingOrSeeding(drone.hubPhase);
  const repoFeaturesEnabled = Boolean(drone.repoAttached ?? Boolean(String(drone.repoPath ?? '').trim()));
  const repoUnavailableReason = repoUnavailableReasonForRuntime(drone.runtime);
  const chatName = selectedChat || 'default';
  const isCurrent = Boolean(currentDroneId && String(currentDroneId) === String(drone.id));
  switch (tab) {
    case 'chats':
      return (
        <PaneModule tab={tab} load={loadDroneChatsDock}>
          {(DroneChatsDock) => chatsPaneOptions ? (
            <DroneChatsDock drone={drone} selectedChat={selectedChat} options={chatsPaneOptions} onDeleteChats={onDeleteCanvasChats} onSendToChats={onSendCanvasPrompt}
              onCloneChat={onCloneCanvasChat} droneById={droneById} />
          ) : <UiPaneState kind="empty" title="Select a drone to view its chats." />}
        </PaneModule>
      );
    case 'channels':
      return (
        <PaneModule tab={tab} load={loadChannelsDock}>
          {(ChannelsDock) => <ChannelsDock droneById={droneById} onOpenChat={onActivateChatFromCanvas} followCurrentTopic />}
        </PaneModule>
      );
    case 'issues':
      return (
        <PaneModule tab={tab} load={loadIssuesDock}>
          {(IssuesDock) => <IssuesDock />}
        </PaneModule>
      );
    case 'workflows':
      return (
        <PaneModule tab={tab} load={loadDroneWorkflowsDock}>
          {(DroneWorkflowsDock) => (
            <DroneWorkflowsDock
              droneId={drone.id}
              disabled={disabled}
              onOpenChat={onActivateChatFromCanvas}
            />
          )}
        </PaneModule>
      );

    case 'canvas':
      return (
        <PaneModule tab={tab} load={loadDroneCanvasDock}>
          {(DroneCanvasDock) => (
            <DroneCanvasDock
              boardDrone={drone}
              droneById={droneById}
              droneNameById={droneNameById}
              sidebarSelectedChatNodeId={currentCanvasChatNodeId}
              droneRepoById={droneRepoById}
              fleetParentIdByDroneId={fleetParentIdByDroneId}
              fleetAssignedIdsByDroneId={fleetAssignedIdsByDroneId}
              chatNodeStateById={chatNodeStateById}
              onActivateChat={onActivateChatFromCanvas}
              onAssignDronesToOwner={onAssignCanvasDronesToOwner}
              onMoveSidebar={onMoveSidebar}
              onSendCanvasPrompt={onSendCanvasPrompt}
              onCreateCanvasDroneFromDraft={onCreateCanvasDroneFromDraft}
              onRenameChat={onRenameCanvasChat}
              onRenameDrone={onRenameCanvasDrone}
              onDeleteChats={onDeleteCanvasChats}
              onCloneChat={onCloneCanvasChat}
              onCloneDrone={onCloneCanvasDrone}
              onCreateChat={onCreateCanvasChat}
              onStartDraftChat={onStartCanvasDraftChat}
              spawnAgentMenuEntries={canvasSpawnAgentMenuEntries}
              spawnAgentKey={canvasSpawnAgentKey}
              onOpenCustomAgentModal={onOpenCanvasCustomAgentModal}
              resolveAgentKey={resolveAgentKey}
              spawnModel={canvasSpawnModel}
              createRepoMenuEntries={canvasCreateRepoMenuEntries}
              createRepoPath={canvasCreateRepoPath}
              onCreateRepoPathChange={onCanvasCreateRepoPathChange}
              createGroup={canvasCreateGroup}
              onCreateGroupChange={onCanvasCreateGroupChange}
              onDeleteDrones={onDeleteCanvasDrones}
              droneDeleteMode={canvasDroneDeleteMode}
              onDeleteDronesConfirmed={onDeleteCanvasDronesConfirmed}
            />
          )}
        </PaneModule>
      );

    case 'whiteboard':
      return (
        <PaneModule tab={tab} load={loadWhiteboardDock}>
          {(WhiteboardDock) => <WhiteboardDock droneId={drone.id} />}
        </PaneModule>
      );

    case 'terminal':
      return (
        <PaneModule tab={tab} load={loadDroneTerminalDock}>
          {(DroneTerminalDock) => (
            <DroneTerminalDock
              key={`${paneKey}-terminal`}
              droneId={drone.id}
              droneName={drone.name}
              chatName={chatName}
              defaultCwd={defaultFsPathForCurrentDrone}
              paneKey={paneKey}
              sessionsState={terminalSessionsState}
              onEnsureSessions={onEnsureTerminalSessions}
              onCreateSession={onCreateTerminalSession}
              onActivateSession={onActivateTerminalSession}
              onResolveSessionName={onResolveTerminalSessionName}
              onCloseSession={onCloseTerminalSession}
              disabled={disabled}
              hubPhase={drone.hubPhase}
              hubMessage={drone.hubMessage}
            />
          )}
        </PaneModule>
      );

    case 'env':
      return (
        <PaneModule tab={tab} load={loadDroneEnvDock}>
          {(DroneEnvDock) => (
            <DroneEnvDock
              droneId={drone.id}
              droneName={drone.name}
              disabled={disabled}
              hubPhase={drone.hubPhase}
              hubMessage={drone.hubMessage}
            />
          )}
        </PaneModule>
      );

    case 'editor':
      return <EditorWorkspacePane {...props} />;

    case 'preview':
      return (
        <PaneModule tab={tab} load={loadDronePreviewDock}>
          {(DronePreviewDock) => (
            <DronePreviewDock
              key={`${paneKey}-preview`}
              droneId={drone.id}
              selectedPort={selectedPreviewPort}
              portRows={portRows}
              portReachabilityByHostPort={currentPortReachability}
              portsLoading={portsLoading}
              portsError={isCurrent ? portsErrorUi : portsError}
              startup={
                isCurrent
                  ? {
                      waiting: portsPane.waiting,
                      timedOut: portsPane.timedOut,
                      hubPhase: drone.hubPhase,
                      hubMessage: drone.hubMessage,
                    }
                  : null
              }
              defaultPreviewUrl={selectedPreviewDefaultUrl}
              previewUrlOverride={selectedPreviewUrlOverride}
              onSetPreviewUrlOverride={setSelectedPreviewUrlOverride}
              locked={previewLocked}
              onToggleLocked={onTogglePreviewLocked}
              agentLabel={agentLabel}
              chatName={chatName}
            />
          )}
        </PaneModule>
      );

    case 'links':
      return (
        <PaneModule tab={tab} load={loadDroneLinksDock}>
          {(DroneLinksDock) => (
            <DroneLinksDock
              key={`${paneKey}-links`}
              droneId={drone.id}
              droneName={drone.name}
              agentLabel={agentLabel}
              chatName={chatName}
              portRows={portRows}
              portReachabilityByHostPort={currentPortReachability}
              portsLoading={portsLoading}
              portsError={isCurrent ? portsErrorUi : portsError}
            />
          )}
        </PaneModule>
      );

    case 'changes':
      return (
        <PaneModule tab={tab} load={loadDroneChangesDock}>
          {(DroneChangesDock) => (
            <DroneChangesDock
              key={`${paneKey}-${drone.id}-changes`}
              droneId={drone.id}
              repoAttached={repoFeaturesEnabled}
              repoPath={drone.repoPath}
              repoUnavailableReason={repoUnavailableReason}
              fixedContextMode="branch"
              acceptHistoricalRunChanges
              chatName={chatName}
              disabled={disabled}
              hubPhase={drone.hubPhase}
              hubMessage={drone.hubMessage}
              onRevealFileInFiles={(repoRelativePath, repoRoot) => onRevealChangesFileInFiles(paneKey, repoRelativePath, repoRoot)}
              onOpenFileInEditor={onOpenChangesFileInEditor}
              onShowChanges={onShowChanges}
            />
          )}
        </PaneModule>
      );

    case 'requests':
      return (
        <PaneModule tab={tab} load={loadDroneChangeRequestsDock}>
          {(DroneChangeRequestsDock) => (
            <DroneChangeRequestsDock
              key={`${paneKey}-${drone.id}-requests`}
              droneId={drone.id}
              chatName={chatName}
              chatNames={drone.chats}
              repoAttached={repoFeaturesEnabled}
              repoPath={drone.repoPath}
              disabled={disabled}
              onRevealFileInFiles={(repoRelativePath) => onRevealChangesFileInFiles(paneKey, repoRelativePath)}
              onOpenFileInEditor={onOpenChangesFileInEditor}
            />
          )}
        </PaneModule>
      );

    case 'prs':
      return (
        <PaneModule tab={tab} load={loadDronePullRequestsDock}>
          {(DronePullRequestsDock) => (
            <DronePullRequestsDock
              key={`${paneKey}-${drone.id}-prs`}
              droneId={drone.id}
              droneName={drone.name}
              repoAttached={repoFeaturesEnabled}
              repoPath={drone.repoPath}
              repoUnavailableReason={repoUnavailableReason}
              disabled={disabled}
              hubPhase={drone.hubPhase}
              hubMessage={drone.hubMessage}
              onOpenPullRequest={(pullRequest) => onOpenPullRequest(paneKey, pullRequest)}
              onRevealFileInFiles={(repoRelativePath) => onRevealChangesFileInFiles(paneKey, repoRelativePath)}
              onOpenFileInEditor={onOpenChangesFileInEditor}
            />
          )}
        </PaneModule>
      );

    default:
      return null;
  }
}

export type EditorWorkspacePaneProps = Pick<RightPanelTabContentProps,
  | 'drone' | 'paneKey' | 'currentDroneId' | 'defaultFsPathForCurrentDrone' | 'uiDroneName'
  | 'currentFsPath' | 'explorerReveal' | 'fsEntries' | 'fsLoading' | 'fsError' | 'fsErrorUi' | 'filesPane'
  | 'setCurrentFsPath' | 'refreshFsList' | 'onRefreshOpenedEditorFile' | 'onReloadOpenedEditorFileFromDisk'
  | 'onOverwriteOpenedEditorFile' | 'onOpenFileInEditor' | 'onOpenFileInPanel' | 'onOpenFileTargetInEditor'
  | 'pendingFileOpenPath' | 'openedFile' | 'quickOpen' | 'openedFileTabs' | 'activeOpenedFileTabId'
  | 'onOpenedEditorFileContentChange' | 'onSaveOpenedEditorFile' | 'onAppendFileDictationLine'
  | 'onOpenFileDictationTarget' | 'onCloseOpenedEditorFile' | 'onCloseOpenedEditorFiles' | 'onConfirmCloseOpenedEditorFilesForPaths'
  | 'onCloseOpenedEditorFilesForPaths' | 'onRemapOpenedEditorFilesForPathChange'
  | 'onActivateOpenedEditorFileTab' | 'onReorderOpenedEditorFileTabs' | 'explorerSwitcher' | 'explorerRoots'
  | 'editorWorkspaceOf'>;

/** The Editor tool: file explorer beside the editor, both bound to one drone's editor state. */
export function EditorWorkspacePane({
  drone,
  paneKey,
  currentDroneId,
  defaultFsPathForCurrentDrone,
  uiDroneName,
  currentFsPath,
  explorerReveal,
  fsEntries,
  fsLoading,
  fsError,
  fsErrorUi,
  filesPane,
  setCurrentFsPath,
  refreshFsList,
  onRefreshOpenedEditorFile,
  onReloadOpenedEditorFileFromDisk,
  onOverwriteOpenedEditorFile,
  onOpenFileInEditor,
  onOpenFileInPanel,
  onOpenFileTargetInEditor,
  pendingFileOpenPath,
  openedFile,
  quickOpen,
  openedFileTabs,
  activeOpenedFileTabId,
  onOpenedEditorFileContentChange,
  onSaveOpenedEditorFile,
  onAppendFileDictationLine,
  onOpenFileDictationTarget,
  onCloseOpenedEditorFile,
  onCloseOpenedEditorFiles,
  onConfirmCloseOpenedEditorFilesForPaths,
  onCloseOpenedEditorFilesForPaths,
  onRemapOpenedEditorFilesForPathChange,
  onActivateOpenedEditorFileTab,
  onReorderOpenedEditorFileTabs,
  explorerSwitcher,
  explorerRoots,
  editorWorkspaceOf,
}: EditorWorkspacePaneProps) {
  const isCurrent = Boolean(currentDroneId && String(currentDroneId) === String(drone.id));
  // A file of another workspace is active: the drone's own explorer has none of its files open.
  const activeTabDroneId = openedFileTabs.find((entry) => entry.tabId === activeOpenedFileTabId)?.droneId;
  const ownOpenedFile = activeTabDroneId && activeTabDroneId !== drone.id ? { ...openedFile, path: null, name: null } : openedFile;
  const renderOwnExplorer = (explorerZoom: number) => (
    <PaneModule tab="editor" load={loadDroneFilesDock}>
      {(DroneFilesDock) => (
        <DroneFilesDock
          key={`${paneKey}-file-explorer`}
          droneId={drone.id}
          droneName={drone.name}
          droneLabel={uiDroneName(drone.name)}
          path={currentFsPath}
          homePath={defaultFsPathForCurrentDrone}
          reveal={explorerReveal}
          entries={fsEntries}
          loading={fsLoading}
          error={isCurrent ? fsErrorUi : fsError}
          startup={isCurrent ? {
            waiting: filesPane.waiting,
            timedOut: filesPane.timedOut,
            hubPhase: drone.hubPhase,
            hubMessage: drone.hubMessage,
          } : null}
          onOpenPath={setCurrentFsPath}
          onRefresh={refreshFsList}
          onRefreshOpenedFile={onRefreshOpenedEditorFile}
          onOpenFile={onOpenFileInEditor}
          onOpenFileInPanel={onOpenFileInPanel}
          onCloseOpenedFile={onCloseOpenedEditorFile}
          onConfirmCloseOpenedFilesForPaths={onConfirmCloseOpenedEditorFilesForPaths}
          onCloseOpenedFilesForPaths={onCloseOpenedEditorFilesForPaths}
          onRemapOpenedFilesForPathChange={onRemapOpenedEditorFilesForPathChange}
          openedFile={ownOpenedFile}
          fileDictation={{ appendLine: onAppendFileDictationLine, open: onOpenFileDictationTarget }}
          zoom={explorerZoom}
        />
      )}
    </PaneModule>
  );
  const renderFileExplorer = (explorerZoom: number) => explorerRoots && explorerRoots.roots.length > 0 ? (
    <PaneModule tab="editor" load={loadExplorerRootsColumn}>
      {(ExplorerRootsColumn) => (
        <ExplorerRootsColumn {...explorerRoots} own={renderOwnExplorer(explorerZoom)} zoom={explorerZoom} />
      )}
    </PaneModule>
  ) : renderOwnExplorer(explorerZoom);
  const fileEditorContent = (
    <PaneModule tab="editor" load={loadDroneEditorDock}>
      {(DroneEditorDock) => (
        <DroneEditorDock
          droneId={drone.id}
          droneName={drone.name}
          homePath={defaultFsPathForCurrentDrone}
          openedFile={openedFile}
          quickOpen={quickOpen}
          openedFileTabs={openedFileTabs}
          activeOpenedFileTabId={activeOpenedFileTabId}
          onOpenedEditorFileContentChange={onOpenedEditorFileContentChange}
          onSaveOpenedEditorFile={onSaveOpenedEditorFile}
          onAppendFileDictationLine={onAppendFileDictationLine}
          onOpenFileDictationTarget={onOpenFileDictationTarget}
          onReloadOpenedEditorFileFromDisk={onReloadOpenedEditorFileFromDisk}
          onOverwriteOpenedEditorFile={onOverwriteOpenedEditorFile}
          onCloseOpenedEditorFile={onCloseOpenedEditorFile}
          onCloseOpenedEditorFiles={onCloseOpenedEditorFiles}
          onActivateOpenedEditorFileTab={onActivateOpenedEditorFileTab}
          onReorderOpenedEditorFileTabs={onReorderOpenedEditorFileTabs}
          onOpenFileTargetInEditor={onOpenFileTargetInEditor}
          workspaceOf={editorWorkspaceOf}
        />
      )}
    </PaneModule>
  );

  const fileEditor = (
    <div className="relative h-full min-h-0">
      <div className="h-full" style={{ visibility: pendingFileOpenPath ? 'hidden' : undefined }}>
        {fileEditorContent}
      </div>
      {pendingFileOpenPath ? (
        <div className="absolute inset-0">
          <UiPaneState kind="loading" title="Loading file…" description={pendingFileOpenPath} />
        </div>
      ) : null}
    </div>
  );

  return (
    <PaneModule tab="editor" load={loadDroneEditorWorkspace}>
      {(DroneEditorWorkspace) => (
        <DroneEditorWorkspace explorer={renderFileExplorer} editor={fileEditor} switcher={explorerSwitcher} />
      )}
    </PaneModule>
  );
}
