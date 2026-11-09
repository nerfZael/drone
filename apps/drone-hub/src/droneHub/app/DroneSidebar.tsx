import { DetachedChatIndicator, detachChatMenuItems } from './DetachedChatIndicator';
import { TopicsDronesHeading, TopicsSidebarSection, topicF2Target, useDronesFolded } from '../topics/TopicsSidebarSection';
import { requestComposerSideChatRename } from './composer-side-chats';
import React from 'react';
import { openChatWorkspaces } from './chat-workspaces-store';
import type { SidebarMoveCommandResult } from '@drone/device-protocol';
import { createPortal } from 'react-dom';
import { useDroppable } from '@dnd-kit/core';
import {
  buildSidebarRepoScopedGroupIndex,
  buildSidebarChatTree,
  buildRepoSidebarModel,
  resolveEffectiveSidebarChatMuteSets,
  resolvePinnedSidebarDrones,
  type SidebarChatTreeFolderNode,
  type SidebarChatTreeModel,
  type SidebarChatTreeNode,
  type SidebarMoveIntent,
  type SidebarCommandQueue,
} from '@drone/hub-model/sidebar';
import { isUngroupedGroupName } from '../../domain';
import type { DroneSummary, GroupSummary, RepoSummary } from '../types';
import {
  DroneCard,
  SidebarApprovalStatusIndicator,
  SidebarItemStateIndicator,
  SidebarMutedStatusIndicator,
  SidebarWorkingStatusIndicator,
  sidebarChatDisplayState,
  sidebarDroneDisplayState,
  sidebarDroneStateLabel,
  type DroneInlineRenameResult,
} from '../overview';
import { IconClone, IconPin } from '../overview/icons';
import {
  UiActionMenu,
  type UiActionMenuEntry,
  UiNavigationRow,
  UiPanelStatusStrip,
  UiPanelToolbar,
  UiToolbarButton,
  UiToolbarIconButton,
} from '../../ui/components';
import {
  IconChevron,
  IconChevronDown,
  IconChevronLeft,
  IconColumns,
  IconEye,
  IconEyeOff,
  IconFolder,
  IconFolderGit,
  IconFolderOutline,
  IconMore,
  IconPlus,
  IconSettings,
  IconSharedLayout,
  IconSidebarCollapse,
  IconSidebarExpand,
  IconSpinner,
  SkeletonLine,
} from './icons';
import { DesktopDevicePicker } from './DesktopDevicePicker';
import { useEntityWindow } from '../entity/entity-window-store';
import { IconEntity } from '../entity/IconEntity';
import { GroupedSidebarTree } from './GroupedSidebarTree';
import { SidebarContextMenu } from './SidebarContextMenu';
import { resolveEffectiveSidebarMuteSets } from './sidebar-mute';
import { createCanvasChatNodeId } from './app-config';
import {
  droneChatRequiresApproval,
  normalizedDroneChats,
  resolveAgentChatF2RenameTarget,
} from './chat-node-helpers';
import { useDroneSidebarUiState } from './use-drone-hub-ui-store';
import {
  migrateSidebarGroupEntryOrderMapToIds,
  migrateSidebarGroupOrderToIds,
  orderSidebarEntries,
  orderSidebarGroups,
} from './sidebar-group-order';
import {
  buildSidebarFolderTree,
  sidebarFolderDisplayLabel,
} from './sidebar-folder-tree';
import {
  buildSidebarNodeTree,
  type SidebarNodeTreeModel,
  type SidebarTreeDroneNode,
  type SidebarTreeFolderNode,
  type SidebarTreeNode,
} from './sidebar-node-tree';
import {
  mergeVisibleSidebarNodeOrderByParent,
  removeSidebarRepoScopedNodeOrderByGroupPrefix,
  SIDEBAR_ROOT_PARENT_ID,
  sidebarChatSidebarNodeId,
  sidebarChatRefFromNodeId,
  sidebarDroneIdFromNodeId,
  sidebarDroneNodeId,
  sidebarFolderNodeId,
} from './sidebar-node-order';
import {
  useDroneHubActiveDrag,
} from './drone-hub-dnd';
import type { SidebarGroup } from './use-sidebar-view-model';
import { isModifierRowClick, type DroneSelectionClickOptions } from './drone-selection-helpers';
import { sidebarInlineSectionKey, type SidebarInlineSectionKind } from './sidebar-inline-sections';
import { useSidebarOptimisticGroups } from './use-sidebar-optimistic-groups';
import type {
  DeleteDronesInGroupOptions,
  DeleteGroupOptions,
  GroupMutationScope,
  MoveDronesToGroupResult,
} from './use-group-management';
import type { DroneDeleteMode, SidebarDensityMode, SidebarGroupingMode } from './settings-types';
import { isSidebarGroupCollapsed } from './is-sidebar-group-collapsed';
import { AgentLimitBars } from '../usage/AgentLimitBars';
import type { DeleteDroneChatOptions } from './sidebar-chat-delete-confirmation';
import {
  sidebarChatLabelClass,
  sidebarChatRowTone,
  sidebarChatStateClass,
  sidebarDensityClasses,
  sidebarFolderLabelClass,
  sidebarRepositoryLabelClass,
  sidebarRepositoryRowClass,
  sidebarSelectionEdgeClass,
} from '../sidebar/presentation';
import { useSidebarReadModel } from './use-sidebar-read-model';
import { sidebarRepoGroupPathFromRepoPath } from './sidebar-repository-scope';
import { buildSidebarRepositoryNavigationModel } from './sidebar-repository-navigation';
import {
  droneActionState,
  type DroneOperationsById,
} from './drone-operation-state';
import {
  useSidebarInteractions,
  type ChatEditorState,
  type FolderEditorState,
} from './use-sidebar-interactions';
import { useSidebarUngroupedDrop } from './use-sidebar-ungrouped-drop';
import { useDroneHubRuntimeStore } from './use-drone-hub-runtime-store';
import { isDroneStartingOrSeeding } from './helpers';
import { AddDroneToGroupDialog } from './AddDroneToGroupDialog';
import {
  resolveSidebarFolderDroneSelection,
  sidebarFolderCollapseKey,
  type SidebarFolderSelectionOptions,
} from './sidebar-folder-selection';
import {
  PinnedDroneReorderItem,
  usePinnedDroneReorder,
} from './pinned-drone-reorder';
import { allocateUntitledDisplayName } from './name-helpers';
import {
  markSidebarGroupDraftRequestHandled,
  SIDEBAR_GROUP_DRAFT_REQUEST_EVENT,
} from './sidebar-group-draft-events';
import {
  markSidebarRootDroneDraftRequestHandled,
  SIDEBAR_ROOT_DRONE_DRAFT_REQUEST_EVENT,
} from './sidebar-drone-draft-events';
import {
  resolveSidebarDroneDraftLocation,
  resolveSidebarGroupDraftLocation,
} from './sidebar-group-draft-location';
import { liveDictationStatusLabel, useLiveDictation } from '../chat/LiveDictationContext';
import { useActiveComposer } from '../chat/ActiveComposerContext';
import { browserMicrophoneOwnerLabel } from '../chat/browser-microphone-coordinator';
import {
  FileDictationSidebarIndicator,
  FileDictationSidebarRailButton,
} from '../files/FileDictationSidebarIndicator';
import {
  clampWorkspaceExplorerZoom,
  readWorkspaceExplorerZoom,
  subscribeWorkspaceExplorerZoom,
  WORKSPACE_EXPLORER_ZOOM_STEP,
  writeWorkspaceExplorerZoom,
} from './workspace-explorer-preferences';

const SIDEBAR_EXPANDED_WIDTH_PX = 328;
const SIDEBAR_COLLAPSED_RAIL_WIDTH_PX = 40;
const AUTO_MINIMIZE_COLLAPSE_DELAY_MS = 90;
const AUTO_MINIMIZE_EXPAND_DELAY_MS = 120;
const AUTO_MINIMIZE_REOPEN_GUARD_MS = 220;
const SIDEBAR_DND_IDLE_DISABLE_DELAY_MS = 1500;
const NO_HIDDEN_SIDEBAR_GROUP_TOKENS = new Set<string>();

function LiveDictationIcon({ active }: { active: boolean }) {
  return (
    <span className="relative inline-flex h-4 w-4 items-center justify-center" aria-hidden="true">
      {active ? (
        <span className="absolute inset-0 rounded-full bg-[var(--red)] opacity-20 animate-pulse" />
      ) : null}
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <path d="M4 12h2" />
        <path d="M8 8v8" />
        <path d="M12 5v14" />
        <path d="M16 8v8" />
        <path d="M20 12h0" />
      </svg>
    </span>
  );
}

function PinnedSidebarPlacementSlot({
  placement,
  topTarget,
  bottomTarget,
  children,
}: {
  placement: 'top' | 'bottom';
  topTarget: HTMLDivElement | null;
  bottomTarget: HTMLDivElement | null;
  children: React.ReactNode;
}) {
  if (placement === 'top') return topTarget ? createPortal(children, topTarget) : null;
  return bottomTarget ? createPortal(children, bottomTarget) : null;
}

function pinnedDroneRepoLabel(repoPathRaw: string, navigationLabel?: string): string {
  const navigationName = String(navigationLabel ?? '').trim();
  if (navigationName) return navigationName;
  const repoPath = String(repoPathRaw ?? '').trim();
  if (!repoPath) return 'Ungrouped';
  const parts = repoPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? repoPath;
}

function pinnedChatGroupCollapseKey(droneId: string, path: string): string {
  return `chat-group:${droneId}:${path}`;
}

function PinnedChatTreeEntries({
  tree,
  nodeIds,
  depth,
  collapsedSections,
  setCollapsedSections,
  mutedGroupIds,
  renderChat,
}: {
  tree: SidebarChatTreeModel;
  nodeIds: readonly string[];
  depth: number;
  collapsedSections: Record<string, boolean>;
  setCollapsedSections: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  mutedGroupIds: ReadonlySet<string>;
  renderChat(node: Extract<SidebarChatTreeNode, { kind: 'chat' }>): React.ReactNode;
}) {
  return nodeIds.map((nodeId) => {
    const node = tree.nodesById[nodeId];
    if (!node) return null;
    if (node.kind === 'chat') return renderChat(node);
    const folder = node as SidebarChatTreeFolderNode;
    const collapseKey = pinnedChatGroupCollapseKey(tree.droneId, folder.path);
    const collapsed = collapsedSections[collapseKey] === true;
    const muted = mutedGroupIds.has(folder.id);
    return (
      <div key={folder.id} className="flex flex-col gap-0" style={depth ? { paddingLeft: 10 } : undefined}>
        <button
          type="button"
          onClick={() => setCollapsedSections((current) => ({
            ...current,
            [collapseKey]: !collapsed,
          }))}
          className="flex min-h-7 min-w-0 items-center gap-1 rounded px-1 text-left text-11 text-[var(--sidebar-subitem-fg)] hover:bg-[var(--surface-hover)]"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${folder.label} group${muted ? ', muted' : ''}`}
        >
          <IconChevron down={!collapsed} strokeWidth={1.25} className="h-3.5 w-3.5 flex-shrink-0 text-[var(--muted-dim)] opacity-72" />
          <span className="min-w-0 flex-1 truncate font-mono">{folder.label}</span>
          {muted ? <SidebarMutedStatusIndicator /> : null}
        </button>
        {!collapsed ? (
          <div className="border-l border-[var(--border-subtle)]">
            <PinnedChatTreeEntries
              tree={tree}
              nodeIds={tree.childIdsByParent[folder.id] ?? []}
              depth={depth + 1}
              collapsedSections={collapsedSections}
              setCollapsedSections={setCollapsedSections}
              mutedGroupIds={mutedGroupIds}
              renderChat={renderChat}
            />
          </div>
        ) : null}
      </div>
    );
  });
}

export type DroneSidebarCapabilities = {
  actions: boolean;
  createDrones: boolean;
  dragAndDrop: boolean;
  headerActions: boolean;
  repoFooter: boolean;
  sidebarOptions: boolean;
  collapseControl: boolean;
  collapsedRailActions: boolean;
};
export type DroneSidebarReadOnlyMode =
  | 'read-only'
  | 'read-only-chats'
  | 'static-tree'
  | 'grouped-tree';
const DEFAULT_DRONE_SIDEBAR_CAPABILITIES: DroneSidebarCapabilities = {
  actions: true,
  createDrones: true,
  dragAndDrop: true,
  headerActions: true,
  repoFooter: true,
  sidebarOptions: true,
  collapseControl: true,
  collapsedRailActions: true,
};

function resolveDroneSidebarCapabilities(
  capabilities: Partial<DroneSidebarCapabilities> | undefined,
): DroneSidebarCapabilities {
  return {
    ...DEFAULT_DRONE_SIDEBAR_CAPABILITIES,
    ...(capabilities ?? {}),
  };
}

function SidebarRepositoryStateCount({
  count,
  indicator,
  label,
  toneClassName,
}: {
  count: number;
  indicator: React.ReactNode;
  label: string;
  toneClassName: string;
}) {
  return (
    <span
      className={`inline-flex h-3 items-center gap-1 ${toneClassName}`}
      title={`${count} ${label}`}
      aria-label={`${count} ${label}`}
    >
      <span className="inline-flex h-3 w-3 flex-shrink-0 items-center justify-center leading-none">
        {indicator}
      </span>
      <span className="relative top-px inline-flex h-3 min-w-[2ch] items-center leading-none tabular-nums">
        {count}
      </span>
    </span>
  );
}

type DraftSidebarPlaceholder = {
  name: string;
  repoPath: string;
  group: string | null;
  starting: boolean;
};

const DRAFT_SIDEBAR_PLACEHOLDER_ID = '__draft-sidebar-placeholder__';

function readOnlyDroneChats(drone: DroneSummary): string[] {
  return normalizedDroneChats(drone, { includeDefaultWhenEmpty: true });
}

function ReadOnlySidebarGroups({
  sidebarGroups,
  sidebarDensityMode,
  selectedDrone,
  selectedDroneSet,
  highlightedDroneIds,
  activeChatName,
  selectedSidebarNodeId,
  collapsedDroneSections,
  collapsedGroups,
  uiDroneName,
  onSelectDroneCard,
  onSelectDroneContainer,
  onSelectDroneChat,
  onToggleDroneSection,
  onToggleGroupCollapsed,
}: {
  sidebarGroups: SidebarGroup[];
  sidebarDensityMode: SidebarDensityMode;
  selectedDrone: string | null;
  selectedDroneSet: Set<string>;
  highlightedDroneIds: Set<string>;
  activeChatName: string;
  selectedSidebarNodeId: string | null;
  collapsedDroneSections: Record<string, boolean>;
  collapsedGroups: Record<string, boolean>;
  uiDroneName: (nameRaw: string) => string;
  onSelectDroneCard: (droneId: string, opts?: DroneSelectionClickOptions) => void;
  onSelectDroneContainer: (droneId: string) => void;
  onSelectDroneChat: (droneId: string, chatName: string) => void;
  onToggleDroneSection: (droneId: string, kind: SidebarInlineSectionKind) => void;
  onToggleGroupCollapsed: (group: string) => void;
}) {
  const lastToggleRef = React.useRef<{ groupKey: string; timestamp: number } | null>(null);
  const densityClasses = sidebarDensityClasses(sidebarDensityMode);
  const approvalRequiredByChatNodeId = useDroneHubRuntimeStore(
    (state) => state.approvalRequiredByChatNodeId,
  );
  const visibleDroneOrder = React.useMemo(
    () =>
      sidebarGroups.flatMap((group) => {
        const groupKey = String(group.group ?? '').trim();
        if (isSidebarGroupCollapsed(collapsedGroups, groupKey)) return [];
        return group.items.map((drone) => String(drone?.id ?? '').trim()).filter(Boolean);
      }),
    [collapsedGroups, sidebarGroups],
  );
  const toggleGroupCollapsed = React.useCallback(
    (groupKey: string) => {
      const now = window.performance.now();
      const lastToggle = lastToggleRef.current;
      if (lastToggle?.groupKey === groupKey && now - lastToggle.timestamp < 350) return;
      lastToggleRef.current = { groupKey, timestamp: now };
      onToggleGroupCollapsed(groupKey);
    },
    [onToggleGroupCollapsed],
  );

  return (
    <div className="flex flex-col gap-1.5">
      {sidebarGroups.map((group) => {
        const groupKey = String(group.group ?? '').trim();
        const collapsed = isSidebarGroupCollapsed(collapsedGroups, groupKey);
        return (
          <section key={`${group.kind}:${group.group}`} className="flex flex-col gap-0.5">
            <UiNavigationRow
              density="compact"
              className={`${densityClasses.folderRow} ${group.kind === 'repo' ? sidebarRepositoryRowClass : ''}`}
              label={
                <span
                  className={`${group.kind === 'repo' ? sidebarRepositoryLabelClass : sidebarFolderLabelClass} ${densityClasses.folderLabel}`}
                >
                  {group.label}
                </span>
              }
              expandable={Boolean(groupKey)}
              open={!collapsed}
              onOpenChange={() => {
                if (groupKey) toggleGroupCollapsed(groupKey);
              }}
              title={group.group}
            />
            {!collapsed ? (
              <div className="flex flex-col gap-0">
                {group.items.map((drone) => {
                  const droneId = String(drone?.id ?? '').trim();
                  const chats = readOnlyDroneChats(drone);
                  const busy =
                    Boolean(drone?.busy) ||
                    (Array.isArray(drone?.busyChats) && drone.busyChats.length > 0);
                  const displayName = uiDroneName(drone.name) || drone.name || droneId;
                  const hasOnlyDefaultChat = chats.length === 1 && chats[0] === 'default';
                  const hasChatSection = chats.length > 1;
                  const selected = hasChatSection
                    ? selectedSidebarNodeId === sidebarDroneNodeId(droneId)
                    : selectedDroneSet.has(droneId);
                  const chatSectionExpanded = collapsedDroneSections[sidebarInlineSectionKey(droneId, 'chats')] !== true;
                  const hasActiveChildChat = selectedDrone === droneId && !hasOnlyDefaultChat;
                  const defaultChatNodeId = createCanvasChatNodeId(droneId, 'default');
                  const showChatRows = hasChatSection && chatSectionExpanded;
                  return (
                    <div key={droneId || displayName} data-sidebar-drone-unit="true" className="flex flex-col gap-0.5">
                      <DroneCard
                        drone={drone}
                        density={sidebarDensityMode}
                        displayName={displayName}
                        selected={selected}
                        highlighted={highlightedDroneIds.has(droneId)}
                        active={
                          selectedDrone === droneId &&
                          ((hasOnlyDefaultChat && activeChatName === 'default') ||
                            (hasActiveChildChat && !chatSectionExpanded))
                        }
                        activeIndicatorStyle="edge"
                        disclosureExpanded={hasChatSection ? chatSectionExpanded : undefined}
                        disclosureLabel={
                          hasChatSection
                            ? `${chatSectionExpanded ? 'Collapse' : 'Expand'} chats for ${displayName}`
                            : undefined
                        }
                        busy={busy && hasOnlyDefaultChat}
                        approvalRequired={
                          hasOnlyDefaultChat &&
                          (droneChatRequiresApproval(drone, 'default') ||
                            Boolean(approvalRequiredByChatNodeId[defaultChatNodeId]))
                        }
                        unreadAgentMessage={false}
                        onClick={(rowOpts) => {
                          if (hasChatSection) {
                            onSelectDroneContainer(droneId);
                            onSelectDroneCard(droneId, {
                              ...rowOpts,
                              orderedDroneIds: visibleDroneOrder,
                            });
                            if (!isModifierRowClick(rowOpts)) onToggleDroneSection(droneId, 'chats');
                            return;
                          }
                          if (droneId)
                            onSelectDroneCard(droneId, {
                              ...rowOpts,
                              orderedDroneIds: visibleDroneOrder,
                            });
                        }}
                        draggable={false}
                        dragging={false}
                      />
                      {showChatRows ? (
                        <div
                          data-sidebar-guide-selected={hasActiveChildChat ? 'true' : undefined}
                          className={`${densityClasses.chatIndent} dh-sidebar-drone-chat-body flex flex-col gap-0.5 border-l`}
                        >
                          {chats.map((chatName) => {
                            const active = selectedDrone === droneId && activeChatName === chatName;
                            const chatNodeId = createCanvasChatNodeId(droneId, chatName);
                            const chatBusy =
                              Array.isArray(drone?.busyChats) && drone.busyChats.includes(chatName);
                            const chatUnread =
                              !active &&
                              (drone?.unreadChats ?? []).includes(chatName);
                            const chatState = sidebarChatDisplayState(
                              drone,
                              chatBusy,
                              droneChatRequiresApproval(drone, chatName) ||
                                Boolean(approvalRequiredByChatNodeId[chatNodeId]),
                              (drone.queuedChats ?? []).includes(chatName),
                            );
                            const chatStateLabel = sidebarDroneStateLabel(chatState, chatUnread);
                            return (
                              <UiNavigationRow
                                key={chatName}
                                density="compact"
                                className={`${densityClasses.chatRow} ${
                                  active
                                    ? 'text-[var(--sidebar-drone-fg)]'
                                    : 'text-[var(--sidebar-subitem-fg)]'
                                }`}
                                style={{ paddingLeft: 4 }}
                                label={<><span className={sidebarChatLabelClass}>{chatName}</span><DetachedChatIndicator droneId={drone.id} chatName={chatName} /></>}
                                status={
                                  <span
                                    className={sidebarChatStateClass}
                                    title={chatStateLabel}
                                    role="img"
                                    aria-label={chatStateLabel}
                                  >
                                    <SidebarItemStateIndicator
                                      state={chatState}
                                      unread={chatUnread}
                                      showReadyAnchor
                                      emphasized={active}
                                    />
                                  </span>
                                }
                                current={active}
                                onClick={() => {
                                  if (droneId) onSelectDroneChat(droneId, chatName);
                                }}
                                aria-label={`${displayName} / ${chatName}`}
                              />
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function staticTreeFolderPath(node: SidebarTreeFolderNode): string {
  return String(node.groupPath ?? node.path ?? '').trim();
}

function flattenReadOnlyTreeDroneOrder(
  nodeTree: SidebarNodeTreeModel,
  collapsedGroups: Record<string, boolean>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (nodeId: string) => {
    const node = nodeTree.nodesById[nodeId];
    if (!node) return;
    if (node.kind === 'drone') {
      if (!seen.has(node.droneId)) {
        seen.add(node.droneId);
        out.push(node.droneId);
      }
      for (const childId of nodeTree.childIdsByParent[node.id] ?? []) visit(childId);
      return;
    }
    const folderPath = staticTreeFolderPath(node);
    if (isSidebarGroupCollapsed(collapsedGroups, folderPath)) return;
    for (const childId of nodeTree.childIdsByParent[node.id] ?? []) visit(childId);
  };
  for (const nodeId of nodeTree.rootChildIds) visit(nodeId);
  return out;
}

function collectSidebarFolderDroneIds(
  nodeTree: SidebarNodeTreeModel,
  folderPathRaw: string,
  folderNodeIdRaw?: string,
): string[] {
  const folderPath = String(folderPathRaw ?? '').trim();
  const folderNodeId = String(folderNodeIdRaw ?? '').trim();
  const directNode = folderNodeId ? nodeTree.nodesById[folderNodeId] : null;
  const folderNode = directNode?.kind === 'folder'
    ? directNode
    : Object.values(nodeTree.nodesById).find(
        (node): node is SidebarTreeFolderNode =>
          node.kind === 'folder' && node.path === folderPath,
      );
  if (!folderNode) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (nodeId: string) => {
    const node = nodeTree.nodesById[nodeId];
    if (!node) return;
    if (node.kind === 'drone' && !seen.has(node.droneId)) {
      seen.add(node.droneId);
      out.push(node.droneId);
    }
    for (const childId of nodeTree.childIdsByParent[nodeId] ?? []) visit(childId);
  };
  visit(folderNode.id);
  return out;
}

function StaticReadOnlySidebarTree({
  nodeTree,
  sidebarDensityMode,
  droneById,
  sidebarChatOrderByDrone,
  selectedDrone,
  selectedDroneSet,
  highlightedDroneIds,
  activeChatName,
  selectedSidebarNodeId,
  busyChatNodeIdSet,
  unreadAgentMessageByChatNodeId,
  disabledDroneReasonById,
  droneStatusHintById,
  collapsedDroneSections,
  collapsedGroups,
  uiDroneName,
  onSelectDroneCard,
  onSelectDroneContainer,
  onSelectDroneChat,
  onToggleDroneSection,
  onToggleGroupCollapsed,
}: {
  nodeTree: SidebarNodeTreeModel;
  sidebarDensityMode: SidebarDensityMode;
  droneById: Record<string, DroneSummary>;
  sidebarChatOrderByDrone: Record<string, string[]>;
  selectedDrone: string | null;
  selectedDroneSet: Set<string>;
  highlightedDroneIds: Set<string>;
  activeChatName: string;
  selectedSidebarNodeId: string | null;
  busyChatNodeIdSet: Set<string>;
  unreadAgentMessageByChatNodeId: Record<string, boolean>;
  disabledDroneReasonById: Record<string, string>;
  droneStatusHintById: Record<string, string>;
  collapsedDroneSections: Record<string, boolean>;
  collapsedGroups: Record<string, boolean>;
  uiDroneName: (nameRaw: string) => string;
  onSelectDroneCard: (droneId: string, opts?: DroneSelectionClickOptions) => void;
  onSelectDroneContainer: (droneId: string) => void;
  onSelectDroneChat: (droneId: string, chatName: string) => void;
  onToggleDroneSection: (droneId: string, kind: SidebarInlineSectionKind) => void;
  onToggleGroupCollapsed: (group: string) => void;
}) {
  const densityClasses = sidebarDensityClasses(sidebarDensityMode);
  const approvalRequiredByChatNodeId = useDroneHubRuntimeStore(
    (state) => state.approvalRequiredByChatNodeId,
  );
  const visibleDroneOrder = React.useMemo(
    () => flattenReadOnlyTreeDroneOrder(nodeTree, collapsedGroups),
    [collapsedGroups, nodeTree],
  );

  const renderDrone = (
    node: SidebarTreeDroneNode,
    ancestorNodeIds: Set<string>,
  ): React.ReactNode => {
    const drone = droneById[node.droneId];
    if (!drone) return null;
    const chats = orderSidebarEntries(
      readOnlyDroneChats(drone),
      sidebarChatOrderByDrone[drone.id] ?? [],
      (chat) => chat,
    );
    const hasOnlyDefaultChat = chats.length === 1 && chats[0] === 'default';
    const hasChatSection = chats.length > 1;
    const chatSectionExpanded = collapsedDroneSections[sidebarInlineSectionKey(drone.id, 'chats')] !== true;
    const hasActiveChildChat = selectedDrone === drone.id && !hasOnlyDefaultChat;
    const selected = hasChatSection
      ? selectedSidebarNodeId === node.id
      : selectedDroneSet.has(drone.id);
    const disabledReason = String(disabledDroneReasonById[drone.id] ?? '').trim();
    const defaultChatNodeId = createCanvasChatNodeId(drone.id, 'default');
    const defaultChatBusy =
      (Array.isArray(drone.busyChats) && drone.busyChats.includes('default')) ||
      busyChatNodeIdSet.has(defaultChatNodeId);
    const busy = Boolean(drone.busy) || defaultChatBusy;
    const childIds = nodeTree.childIdsByParent[node.id] ?? [];
    return (
      <div key={node.id} data-sidebar-drone-unit="true" className="flex flex-col gap-0.5">
        <DroneCard
          drone={drone}
          density={sidebarDensityMode}
          displayName={uiDroneName(drone.name)}
          selected={selected}
          disabled={Boolean(disabledReason) && !hasChatSection}
          disabledReason={disabledReason || undefined}
          highlighted={highlightedDroneIds.has(drone.id)}
          active={
            selectedDrone === drone.id &&
            ((hasOnlyDefaultChat && activeChatName === 'default') ||
              (hasActiveChildChat && !chatSectionExpanded))
          }
          activeIndicatorStyle="edge"
          disclosureExpanded={hasChatSection ? chatSectionExpanded : undefined}
          disclosureLabel={
            hasChatSection
              ? `${chatSectionExpanded ? 'Collapse' : 'Expand'} chats for ${uiDroneName(drone.name)}`
              : undefined
          }
          busy={busy && hasOnlyDefaultChat}
          approvalRequired={
            hasOnlyDefaultChat &&
            (droneChatRequiresApproval(drone, 'default') ||
              Boolean(approvalRequiredByChatNodeId[defaultChatNodeId]))
          }
          statusHint={droneStatusHintById[drone.id]}
          unreadAgentMessage={
            hasOnlyDefaultChat && unreadAgentMessageByChatNodeId[defaultChatNodeId] === true
          }
          onClick={(rowOpts) => {
            if (hasChatSection) {
              onSelectDroneContainer(drone.id);
              onSelectDroneCard(drone.id, { ...rowOpts, orderedDroneIds: visibleDroneOrder });
              if (!isModifierRowClick(rowOpts)) onToggleDroneSection(drone.id, 'chats');
              return;
            }
            onSelectDroneCard(drone.id, { ...rowOpts, orderedDroneIds: visibleDroneOrder });
          }}
          draggable={false}
          dragging={false}
        />
        {hasChatSection && chatSectionExpanded ? (
          <div
            data-sidebar-guide-selected={hasActiveChildChat ? 'true' : undefined}
            className={`${densityClasses.chatIndent} dh-sidebar-drone-chat-body flex flex-col gap-0.5 border-l`}
          >
            {chats.map((chatName) => {
              const active = selectedDrone === drone.id && activeChatName === chatName;
              const chatNodeId = createCanvasChatNodeId(drone.id, chatName);
              const chatBusy =
                (Array.isArray(drone.busyChats) && drone.busyChats.includes(chatName)) ||
                busyChatNodeIdSet.has(chatNodeId);
              const chatUnread =
                !active &&
                ((drone.unreadChats ?? []).includes(chatName) ||
                  unreadAgentMessageByChatNodeId[chatNodeId] === true);
              const chatState = sidebarChatDisplayState(
                drone,
                chatBusy,
                droneChatRequiresApproval(drone, chatName) ||
                  Boolean(approvalRequiredByChatNodeId[chatNodeId]),
                (drone.queuedChats ?? []).includes(chatName),
              );
              const chatStateLabel = sidebarDroneStateLabel(chatState, chatUnread);
              return (
                <button
                  key={chatName}
                  type="button"
                  disabled={Boolean(disabledReason)}
                  className={`relative flex items-center gap-1 rounded border text-left transition-colors ${densityClasses.chatRow} ${sidebarChatRowTone({ active, disabled: Boolean(disabledReason) })}`}
                  onClick={() => {
                    if (!disabledReason) onSelectDroneChat(drone.id, chatName);
                  }}
                  title={disabledReason || undefined}
                  aria-label={`${uiDroneName(drone.name)} / ${chatName}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <span
                    className={sidebarChatStateClass}
                    title={chatStateLabel}
                    role="img"
                    aria-label={chatStateLabel}
                  >
                    <SidebarItemStateIndicator
                      state={chatState}
                      unread={chatUnread}
                      showReadyAnchor
                      emphasized={active}
                    />
                  </span>
                  <span className={sidebarChatLabelClass}>{chatName}</span>
                                      <DetachedChatIndicator droneId={drone.id} chatName={chatName} />
                </button>
              );
            })}
          </div>
        ) : null}
        {childIds.length > 0 ? (
          <div className="ml-2.5 flex flex-col gap-0.5 border-l border-[var(--tree-guide)] pl-1.5">
            {childIds.map((childId) => renderNode(childId, ancestorNodeIds))}
          </div>
        ) : null}
      </div>
    );
  };

  const renderFolder = (
    node: SidebarTreeFolderNode,
    ancestorNodeIds: Set<string>,
  ): React.ReactNode => {
    const folderPath = staticTreeFolderPath(node);
    const collapsed = isSidebarGroupCollapsed(collapsedGroups, folderPath);
    const childIds = nodeTree.childIdsByParent[node.id] ?? [];
    return (
      <div key={node.id} className="flex flex-col gap-0.5">
        <button
          type="button"
          className={`relative flex items-center gap-1 rounded-[var(--radius-medium)] border border-transparent pr-2 text-left hover:border-[var(--border-subtle)] hover:bg-[var(--surface-soft)] ${densityClasses.folderRow} ${node.groupKind === 'repo' && !node.groupPath ? sidebarRepositoryRowClass : ''}`}
          style={{
            paddingLeft: `${Math.max(0, node.depth) * densityClasses.folderDepthPaddingPx + 4}px`,
          }}
          onClick={() => {
            if (folderPath) onToggleGroupCollapsed(folderPath);
          }}
          title={folderPath || node.label}
        >
          <IconChevron
            down={!collapsed}
            className={`${densityClasses.icon} flex-shrink-0 text-[var(--muted-dim)]`}
          />
          <span
            className={`${node.groupKind === 'repo' && !node.groupPath ? sidebarRepositoryLabelClass : sidebarFolderLabelClass} ${densityClasses.folderLabel}`}
          >
            {node.label}
          </span>
        </button>
        {!collapsed && childIds.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {childIds.map((childId) => renderNode(childId, ancestorNodeIds))}
          </div>
        ) : null}
      </div>
    );
  };

  const renderNode = (nodeId: string, ancestorNodeIds: Set<string>): React.ReactNode => {
    if (ancestorNodeIds.has(nodeId)) return null;
    const node: SidebarTreeNode | undefined = nodeTree.nodesById[nodeId];
    if (!node) return null;
    const nextAncestorNodeIds = new Set(ancestorNodeIds);
    nextAncestorNodeIds.add(nodeId);
    return node.kind === 'folder'
      ? renderFolder(node, nextAncestorNodeIds)
      : renderDrone(node, nextAncestorNodeIds);
  };

  return (
    <div className="flex flex-col gap-0">
      {nodeTree.rootChildIds.map((nodeId) => renderNode(nodeId, new Set()))}
    </div>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return target.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select';
}

function isWithinElement(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && Boolean(target.closest(selector));
}

function isHeaderActionTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button,a,input,textarea,select,[role="button"],[role="menuitem"]'),
  );
}
export type DroneSidebarProps = {
  dronesError: string | null | undefined;
  groupMoveError: string | null;
  dronesLoading: boolean;
  allDrones: DroneSummary[];
  sidebarDronesFilteredByRepo: DroneSummary[];
  sidebarDrones: DroneSummary[];
  pinnedDroneIds: string[];
  sidebarOptimisticDroneIdSet: Set<string>;
  selectedDroneSet: Set<string>;
  highlightedDroneIds: Set<string>;
  busyChatNodeIdSet: Set<string>;
  unreadAgentMessageByChatNodeId: Record<string, boolean>;
  droneOperations: DroneOperationsById;
  deleteOperationModeById: Record<string, DroneDeleteMode>;
  deleteMode: DroneDeleteMode;
  movingDroneGroups: boolean;
  sidebarGroups: SidebarGroup[];
  canonicalGroups: GroupSummary[];
  sidebarGroupCreatedAtByName: Record<string, string | null>;
  sidebarGroupIdByName: Record<string, string>;
  sidebarHiddenGroupCount: number;
  collapsedGroups: Record<string, boolean>;
  deletingGroups: Record<string, boolean>;
  renamingGroups: Record<string, boolean>;
  sidebarHasUngroupedGroup: boolean;
  repos: RepoSummary[];
  reposLoading: boolean;
  reposError: string | null | undefined;
  dronesCount: number;
  droneCountByRepoPath: Map<string, number>;
  uiDroneName: (nameRaw: string) => string;
  draftSidebarPlaceholder: DraftSidebarPlaceholder | null;
  onOpenDraftChatComposer: (opts?: { repoPath?: string | null; group?: string | null }) => void;
  onSelectDroneCard: (droneId: string, opts?: DroneSelectionClickOptions) => void;
  onSelectDroneChat: (droneId: string, chatName: string) => void;
  onDeleteDroneChat: (
    droneId: string,
    chatName: string,
    opts?: DeleteDroneChatOptions,
  ) => Promise<{ ok: boolean; deletedDrone?: boolean; error?: string | null }>;
  onCloneDrone: (drone: DroneSummary) => void;
  onCreateDroneChat: (
    drone: DroneSummary,
    chatName: string,
    opts?: { draft?: boolean },
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  onCreateDraftDroneChat: (drone: DroneSummary) => Promise<boolean>;
  onCloneDroneChat: (
    droneId: string,
    chatName: string,
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  cloningChatKeys: Record<string, true>;
  onRenameDroneChat: (
    droneId: string,
    chatName: string,
    newName: string,
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  onRenameDrone: (
    droneId: string,
    newName: string,
  ) => Promise<DroneInlineRenameResult> | DroneInlineRenameResult;
  onSetDroneBaseImage: (droneId: string) => void;
  onStartDroneContainer: (droneId: string) => void;
  onSetDronePinned: (droneId: string, pinned: boolean) => Promise<boolean>;
  onMoveSidebar: (
    intent: SidebarMoveIntent,
  ) => Promise<SidebarMoveCommandResult>;
  sidebarCommandQueue: SidebarCommandQueue;
  uiPreferencesReady: boolean;
  onDeleteDrone: (droneId: string) => void;
  onOpenDroneErrorModal: (drone: DroneSummary, message: string) => void;
  onReparentDronesToParent: (
    parentDroneId: string | null,
    droneIds: string[],
  ) => Promise<{ ok: boolean; error?: string | null; reparentedIds?: string[] }>;
  onMoveDronesToGroup: (group: string, droneIds: string[]) => Promise<MoveDronesToGroupResult>;
  onCreateGroup: (
    group: string,
    scope?: Pick<GroupMutationScope, 'repoPath'>,
  ) => Promise<{ ok: boolean; error: string | null }> | { ok: boolean; error: string | null };
  onCreateGroupAndMove: (
    group: string,
    droneIds: string[],
  ) => Promise<{ ok: boolean; error: string | null }>;
  onToggleGroupCollapsed: (group: string) => void;
  onRenameGroup: (
    group: string,
    nextName?: string,
    scope?: GroupMutationScope,
  ) => Promise<boolean> | boolean;
  onOpenGroupMultiChat: (group: string) => void;
  onDeleteGroup: (
    group: string,
    count: number,
    opts?: DeleteGroupOptions,
  ) => Promise<boolean> | boolean;
  onDeleteDronesInGroup: (
    group: string,
    opts?: DeleteDronesInGroupOptions,
  ) => Promise<boolean> | boolean;
  onPrepareDroneDragStart: (droneId: string, draggedDroneIds?: readonly string[]) => void;
  onOpenReposModal: () => void;
  onSetDroneSelectionFromFolder: (
    droneIds: readonly string[],
    opts?: { preserveActive?: boolean },
  ) => void;
  onRenderedNodeTreeChange?: (nodeTree: SidebarNodeTreeModel | null) => void;
  capabilities?: Partial<DroneSidebarCapabilities>;
  sidebarGroupingModeOverride?: SidebarGroupingMode;
  fillContainer?: boolean;
  readOnlyMode?: DroneSidebarReadOnlyMode;
  headerAccessory?: React.ReactNode;
  readOnlyDisabledDroneReasonById?: Record<string, string>;
  readOnlyDroneStatusHintById?: Record<string, string>;
};

export function DroneSidebar({
  dronesError,
  groupMoveError,
  dronesLoading,
  allDrones,
  sidebarDronesFilteredByRepo,
  sidebarDrones,
  pinnedDroneIds,
  sidebarOptimisticDroneIdSet,
  selectedDroneSet,
  highlightedDroneIds,
  busyChatNodeIdSet,
  unreadAgentMessageByChatNodeId,
  droneOperations,
  deleteOperationModeById,
  deleteMode,
  movingDroneGroups,
  sidebarGroups,
  canonicalGroups,
  sidebarGroupCreatedAtByName,
  sidebarGroupIdByName,
  collapsedGroups,
  deletingGroups,
  renamingGroups,
  sidebarHasUngroupedGroup,
  repos,
  reposLoading,
  dronesCount,
  droneCountByRepoPath,
  uiDroneName,
  draftSidebarPlaceholder,
  onOpenDraftChatComposer,
  onSelectDroneCard,
  onSelectDroneChat,
  onDeleteDroneChat,
  onCloneDrone,
  onCreateDroneChat,
  onCreateDraftDroneChat,
  onCloneDroneChat,
  cloningChatKeys,
  onRenameDroneChat,
  onRenameDrone,
  onSetDroneBaseImage,
  onStartDroneContainer,
  onSetDronePinned,
  onMoveSidebar,
  sidebarCommandQueue,
  uiPreferencesReady,
  onDeleteDrone,
  onOpenDroneErrorModal,
  onReparentDronesToParent,
  onMoveDronesToGroup,
  onCreateGroup,
  onCreateGroupAndMove,
  onToggleGroupCollapsed,
  onRenameGroup,
  onOpenGroupMultiChat,
  onDeleteGroup,
  onDeleteDronesInGroup,
  onPrepareDroneDragStart,
  onOpenReposModal,
  onSetDroneSelectionFromFolder,
  onRenderedNodeTreeChange,
  capabilities,
  sidebarGroupingModeOverride,
  fillContainer,
  readOnlyMode = 'read-only',
  headerAccessory,
  readOnlyDisabledDroneReasonById = {},
  readOnlyDroneStatusHintById = {},
}: DroneSidebarProps) {
  const liveDictation = useLiveDictation();
  const activeComposer = useActiveComposer();
  const [pinnedSidebarTopTarget, setPinnedSidebarTopTarget] =
    React.useState<HTMLDivElement | null>(null);
  const [pinnedSidebarBottomTarget, setPinnedSidebarBottomTarget] =
    React.useState<HTMLDivElement | null>(null);
  const [navigationItemZoom, setNavigationItemZoom] =
    React.useState(readWorkspaceExplorerZoom);
  React.useEffect(
    () =>
      subscribeWorkspaceExplorerZoom(() =>
        setNavigationItemZoom(readWorkspaceExplorerZoom()),
      ),
    [],
  );
  const dronesFolded = useDronesFolded();
  const navigationItemScaleStyle = React.useMemo<React.CSSProperties>(
    () => ({ zoom: navigationItemZoom }),
    [navigationItemZoom],
  );
  const approvalRequiredByChatNodeId = useDroneHubRuntimeStore(
    (state) => state.approvalRequiredByChatNodeId,
  );
  const sidebarCapabilities = React.useMemo(
    () => resolveDroneSidebarCapabilities(capabilities),
    [capabilities],
  );
  const liveDictationActive = Boolean(
    liveDictation && liveDictation.status !== 'idle',
  );
  const liveDictationBlocked = Boolean(
    liveDictation &&
    !liveDictationActive &&
    liveDictation.microphoneOwner !== null,
  );
  const liveDictationActionDisabled = Boolean(
    liveDictationBlocked,
  );
  const liveDictationLabel = liveDictation
    ? liveDictation.error ||
      (liveDictationBlocked && liveDictation.microphoneOwner
        ? `${browserMicrophoneOwnerLabel(liveDictation.microphoneOwner)} is using the microphone.`
        : liveDictationActive && !activeComposer.activeComposerId
          ? 'Live dictation is listening · open a chat to receive text.'
          : liveDictationStatusLabel(liveDictation.status))
    : '';
  const {
    sidebarCollapsed,
    selectedDroneIds,
    appView,
    sidebarGroupingMode,
    sidebarDensityMode,
    activeRepoPath,
    pinnedSidebarPlacement,
    pinnedSidebarCollapsed,
    selectedDrone,
    selectedChat,
    lastChatSelectionByRepoPath,
    selectedGroupMultiChat,
    sidebarReposCollapsed,
    sidebarAutoMinimize,
    sharedWorkspaceLayout,
    showRecentDronesOnly,
    sidebarDockSide,
    sidebarGroupOrder,
    sidebarDroneOrderByGroup,
    sidebarNodeOrderByParent,
    sidebarChatOrderByDrone,
    sidebarChatGroupPathsByDrone,
    sidebarChatGroupByChat,
    sidebarChatNodeOrderByParent,
    mutedSidebarGroupIds,
    mutedDroneIds,
    mutedChatIds,
    setAppView,
    setSidebarGroupingMode,
    setSidebarDockSide,
    setPinnedSidebarPlacement,
    setPinnedSidebarCollapsed,
    setCollapsedGroups,
    setSidebarGroupOrder,
    setSidebarDroneOrderByGroup,
    setSidebarNodeOrderByParent,
    setSidebarChatOrderByDrone,
    setPinnedDroneIds,
    setSelectedDrone,
    setSelectedDroneIds,
    setSelectedChat,
    setSelectedGroupMultiChat,
    setDraftChat,
    setHomeOpen,
    setSidebarAutoMinimize,
    setSharedWorkspaceLayout,
    setShowRecentDronesOnly,
    setActiveRepoPath,
    setSidebarCollapsed,
    setSettingsActiveTab,
  } = useDroneSidebarUiState();
  React.useEffect(() => {
    if (Object.keys(sidebarGroupIdByName).length === 0) return;
    setSidebarGroupOrder((current) => migrateSidebarGroupOrderToIds(current, sidebarGroupIdByName));
    setSidebarDroneOrderByGroup((current) =>
      migrateSidebarGroupEntryOrderMapToIds(current, sidebarGroupIdByName),
    );
  }, [
    setSidebarDroneOrderByGroup,
    setSidebarGroupOrder,
    sidebarGroupIdByName,
  ]);
  const activeDrag = useDroneHubActiveDrag();
  const collapseTimerRef = React.useRef<number | null>(null);
  const expandTimerRef = React.useRef<number | null>(null);
  const sidebarDndIdleTimerRef = React.useRef<number | null>(null);
  const lastAutoCollapsedAtRef = React.useRef<number>(0);
  const sidebarDockDragStartXRef = React.useRef<number | null>(null);
  const [addToGroupTarget, setAddToGroupTarget] = React.useState<{
    droneId: string;
    droneName: string;
    currentGroup: string | null;
  } | null>(null);
  const [repositoryOverviewOpen, setRepositoryOverviewOpen] = React.useState(
    () => !String(activeRepoPath ?? '').trim(),
  );
  const [activeSidebarRepoId, setActiveSidebarRepoId] = React.useState<string | null>(() => {
    const repoPath = String(activeRepoPath ?? '').trim();
    return repoPath ? `repo:${repoPath}` : null;
  });
  const [sidebarInteractionDndEnabled, setSidebarInteractionDndEnabled] = React.useState(false);
  const sidebarDndEnabled =
    sidebarCapabilities.dragAndDrop && (sidebarInteractionDndEnabled || Boolean(activeDrag));
  const [sidebarDockDragActive, setSidebarDockDragActive] = React.useState(false);
  const [pinningDroneIds, setPinningDroneIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const [pinError, setPinError] = React.useState<string | null>(null);
  const [pinnedChatContextMenu, setPinnedChatContextMenu] = React.useState<{
    droneId: string;
    chatName: string;
    x: number;
    y: number;
  } | null>(null);
  const [sidebarDockDragPreviewSide, setSidebarDockDragPreviewSide] = React.useState<
    'left' | 'right' | null
  >(null);
  const hiddenSidebarGroupTokenSet = NO_HIDDEN_SIDEBAR_GROUP_TOKENS;
  const effectiveSidebarGroupingMode =
    sidebarGroupingModeOverride ?? sidebarGroupingMode;
  const isRepoGroupingMode = effectiveSidebarGroupingMode === 'repos';
  const pinnedDroneIdSet = React.useMemo(() => new Set(pinnedDroneIds), [pinnedDroneIds]);
  const mutedSidebarGroupIdSet = React.useMemo(
    () => new Set(mutedSidebarGroupIds),
    [mutedSidebarGroupIds],
  );
  const mutedDroneIdSet = React.useMemo(() => new Set(mutedDroneIds), [mutedDroneIds]);
  const mutedChatIdSet = React.useMemo(() => new Set(mutedChatIds), [mutedChatIds]);
  const setPinned = React.useCallback(
    async (droneId: string, pinned: boolean) => {
      setPinError(null);
      setPinningDroneIds((current) => new Set(current).add(droneId));
      try {
        const saved = await onSetDronePinned(droneId, pinned);
        if (!saved) {
          setPinError(`Could not ${pinned ? 'pin' : 'unpin'} the drone. Please try again.`);
        }
      } catch {
        setPinError(`Could not ${pinned ? 'pin' : 'unpin'} the drone. Please try again.`);
      } finally {
        setPinningDroneIds((current) => {
          const next = new Set(current);
          next.delete(droneId);
          return next;
        });
      }
    },
    [onSetDronePinned],
  );
  const canonicalGroupIndex = React.useMemo(
    () => buildSidebarRepoScopedGroupIndex(canonicalGroups),
    [canonicalGroups],
  );
  const canonicalRepoScopedGroupPathsByRepoGroup = canonicalGroupIndex.pathsByRepoGroup;
  const visibleFolderNodeOrderByParent = React.useMemo(() => {
    const baseSidebarFolderTree = buildSidebarFolderTree(
      sidebarGroups,
      sidebarGroupOrder,
      sidebarGroupCreatedAtByName,
    );
    const nodeTree = buildSidebarNodeTree({
      sidebarFolderTree: baseSidebarFolderTree,
      sidebarGroups,
      sidebarGroupOrder,
      repoScopedGroupPathsByRepoGroup: canonicalRepoScopedGroupPathsByRepoGroup,
      sidebarDroneOrderByGroup,
      sidebarNodeOrderByParent,
      sidebarGroupCreatedAtByName,
      sidebarGroupIdByName,
    });
    return Object.fromEntries(
      Object.entries(nodeTree.childIdsByParent).map(([parentId, childIds]) => [
        parentId,
        childIds.filter((childId) => nodeTree.nodesById[childId]?.kind === 'folder'),
      ]),
    );
  }, [
    canonicalRepoScopedGroupPathsByRepoGroup,
    sidebarDroneOrderByGroup,
    sidebarGroupOrder,
    sidebarGroups,
    sidebarGroupCreatedAtByName,
    sidebarGroupIdByName,
    sidebarNodeOrderByParent,
  ]);
  const desktopSourceNodeOrderByParent = React.useMemo(() => {
    const folderTree = buildSidebarFolderTree(
      sidebarGroups,
      sidebarGroupOrder,
      sidebarGroupCreatedAtByName,
    );
    return buildSidebarNodeTree({
      sidebarFolderTree: folderTree,
      sidebarGroups,
      sidebarGroupOrder,
      repoScopedGroupPathsByRepoGroup: canonicalRepoScopedGroupPathsByRepoGroup,
      sidebarDroneOrderByGroup,
      sidebarNodeOrderByParent,
      sidebarGroupCreatedAtByName,
      sidebarGroupIdByName,
    }).childIdsByParent;
  }, [
    canonicalRepoScopedGroupPathsByRepoGroup,
    sidebarDroneOrderByGroup,
    sidebarGroupOrder,
    sidebarGroups,
    sidebarGroupCreatedAtByName,
    sidebarGroupIdByName,
    sidebarNodeOrderByParent,
  ]);
  const desktopOrderMigrationCompletedRef = React.useRef(false);
  React.useEffect(() => {
    if (
      desktopOrderMigrationCompletedRef.current ||
      !uiPreferencesReady ||
      dronesLoading ||
      reposLoading
    ) {
      return;
    }
    setSidebarNodeOrderByParent((current) => {
      const migrated = mergeVisibleSidebarNodeOrderByParent(
        current,
        desktopSourceNodeOrderByParent,
      );
      return JSON.stringify(migrated) === JSON.stringify(current) ? current : migrated;
    });
    desktopOrderMigrationCompletedRef.current = true;
  }, [
    desktopSourceNodeOrderByParent,
    dronesLoading,
    reposLoading,
    setSidebarNodeOrderByParent,
    uiPreferencesReady,
  ]);
  const handleDeleteGroup = React.useCallback(
    async (
      group: string,
      count: number,
      opts?: DeleteGroupOptions,
    ) => {
      const ok = await onDeleteGroup(group, count, opts);
      const scopedRepoPath =
        opts?.kind === 'group' || !opts?.kind
          ? String(opts?.repoPath ?? activeRepoPath ?? '').trim()
          : '';
      const hasRepoScope =
        (opts?.kind === 'group' || !opts?.kind) &&
        Object.prototype.hasOwnProperty.call(opts ?? {}, 'repoPath');
      if (!ok || opts?.kind === 'repo') return ok;
      if (hasRepoScope) {
        const repoGroupPath = sidebarRepoGroupPathFromRepoPath(scopedRepoPath);
        setSidebarNodeOrderByParent((prev) =>
          removeSidebarRepoScopedNodeOrderByGroupPrefix(prev, repoGroupPath, group),
        );
      }
      return ok;
    },
    [activeRepoPath, onDeleteGroup, setSidebarNodeOrderByParent],
  );
  const {
    optimisticSidebarGroups,
    optimisticSidebarDronesFilteredByRepo,
    pendingRepoGroupCreates,
    prunePendingRepoGroupCreates,
    runOptimisticCreateGroup,
    runOptimisticCreateGroupAndMove,
    runOptimisticRenameGroup,
    runOptimisticMoveDronesToGroup,
    runOptimisticMoveSidebar,
    runOptimisticReparentDronesToParent,
  } = useSidebarOptimisticGroups({
    isRepoGroupingMode,
    sidebarGroups,
    sidebarDronesFilteredByRepo,
    deletingGroups,
    sidebarGroupOrder,
    setSidebarGroupOrder,
    onCreateGroup,
    onCreateGroupAndMove,
    onRenameGroup,
    onMoveDronesToGroup,
    onReparentDronesToParent,
    onMoveSidebar,
    sidebarCommandQueue,
    onSidebarMutationError: setPinError,
  });
  const repoScopedGroupPathsByRepoGroup = React.useMemo(
    () => {
      const repoGroupId = activeRepoPath ? `repo:${activeRepoPath}` : 'repo:ungrouped';
      const canonicalGroupIds = new Set(
        Object.values(canonicalGroupIndex.idsByPathByRepoGroup[repoGroupId] ?? {}),
      );
      const activeGroupPaths = optimisticSidebarGroups
        .filter((group) => {
          if (group.kind !== 'group' || isUngroupedGroupName(group.group)) return false;
          if (activeRepoPath) return true;
          if (group.groupId && canonicalGroupIds.has(group.groupId)) return true;
          return group.items.some((drone) => !String(drone.repoPath ?? '').trim());
        })
        .map((group) => group.group);
      const paths: Record<string, string[]> = {
        ...canonicalRepoScopedGroupPathsByRepoGroup,
        [repoGroupId]: activeGroupPaths,
      };
      // Groups just created in a repository show at once, before the registry lists them.
      for (const pending of pendingRepoGroupCreates) {
        const listed = paths[pending.repoGroupPath] ?? [];
        if (!listed.includes(pending.group)) paths[pending.repoGroupPath] = [...listed, pending.group];
      }
      return paths;
    },
    [
      activeRepoPath,
      canonicalGroupIndex.idsByPathByRepoGroup,
      canonicalRepoScopedGroupPathsByRepoGroup,
      optimisticSidebarGroups,
      pendingRepoGroupCreates,
    ],
  );
  React.useEffect(() => {
    prunePendingRepoGroupCreates(canonicalRepoScopedGroupPathsByRepoGroup);
  }, [canonicalRepoScopedGroupPathsByRepoGroup, prunePendingRepoGroupCreates]);
  const activeChatName = String(selectedChat ?? '').trim() || 'default';
  const pinnedDensityClasses = sidebarDensityClasses(sidebarDensityMode);
  const visibleDraftSidebarPlaceholder = React.useMemo(() => {
    if (!draftSidebarPlaceholder) return null;
    const repoPath = String(draftSidebarPlaceholder.repoPath ?? '').trim();
    const activeRepo = String(activeRepoPath ?? '').trim();
    if (activeRepo && activeRepo !== repoPath) return null;
    return {
      ...draftSidebarPlaceholder,
      repoPath,
      group: String(draftSidebarPlaceholder.group ?? '').trim() || null,
    };
  }, [activeRepoPath, draftSidebarPlaceholder]);
  const draftSidebarPlaceholderDrone = React.useMemo<DroneSummary | null>(() => {
    if (!visibleDraftSidebarPlaceholder) return null;
    return {
      id: DRAFT_SIDEBAR_PLACEHOLDER_ID,
      name: visibleDraftSidebarPlaceholder.name,
      group: visibleDraftSidebarPlaceholder.group,
      createdAt: new Date().toISOString(),
      repoAttached: Boolean(visibleDraftSidebarPlaceholder.repoPath),
      repoPath: visibleDraftSidebarPlaceholder.repoPath,
      containerPort: 0,
      hostPort: null,
      statusOk: true,
      statusError: null,
      chats: ['default'],
      draft: !visibleDraftSidebarPlaceholder.starting,
      hubPhase: visibleDraftSidebarPlaceholder.starting ? 'starting' : 'draft',
      hubMessage: visibleDraftSidebarPlaceholder.starting ? 'Starting' : 'Draft',
      busy: false,
    };
  }, [visibleDraftSidebarPlaceholder]);
  const draftSidebarPlaceholderNodeId = draftSidebarPlaceholderDrone
    ? sidebarDroneNodeId(DRAFT_SIDEBAR_PLACEHOLDER_ID)
    : null;
  const {
    renderSidebarGroups,
    sidebarFolderTree,
    sidebarDroneById,
    visibleRepoScopedGroupPathsByRepoGroup,
    visibleSidebarFolderPathSet,
  } = useSidebarReadModel({
    draftSidebarPlaceholderDrone,
    hiddenSidebarGroupTokenSet,
    isRepoGroupingMode,
    optimisticSidebarDronesFilteredByRepo,
    optimisticSidebarGroups,
    repoScopedGroupPathsByRepoGroup,
    repoScopedGroupIdByPathByRepoGroup: canonicalGroupIndex.idsByPathByRepoGroup,
    showHiddenSidebarGroups: true,
    sidebarGroupIdByName,
    sidebarGroupOrder,
    sidebarGroupingMode: effectiveSidebarGroupingMode,
    sidebarGroupCreatedAtByName,
  });
  const addToGroupOptions = React.useMemo(
    () =>
      optimisticSidebarGroups
        .filter((group) => group.kind === 'group' && !isUngroupedGroupName(group.group))
        .map((group) => String(group.group ?? '').trim())
        .filter(Boolean),
    [optimisticSidebarGroups],
  );
  const openAddDroneToGroup = React.useCallback(
    (drone: DroneSummary) => {
      const droneId = String(drone.id ?? '').trim();
      if (!droneId) return;
      setAddToGroupTarget({
        droneId,
        droneName: uiDroneName(drone.name) || drone.name || droneId,
        currentGroup: String(drone.group ?? '').trim() || null,
      });
    },
    [uiDroneName],
  );
  const staticReadOnlyNodeTree = React.useMemo(
    () =>
      buildSidebarNodeTree({
        sidebarFolderTree,
        sidebarGroups: renderSidebarGroups,
        sidebarGroupOrder,
        repoScopedGroupPathsByRepoGroup: visibleRepoScopedGroupPathsByRepoGroup,
        repoScopedGroupCreatedAtByPathByRepoGroup:
          canonicalGroupIndex.createdAtByPathByRepoGroup,
        repoScopedGroupIdByPathByRepoGroup: canonicalGroupIndex.idsByPathByRepoGroup,
        sidebarDroneOrderByGroup,
        sidebarNodeOrderByParent,
        sidebarGroupCreatedAtByName,
        sidebarGroupIdByName,
      }),
    [
      renderSidebarGroups,
      canonicalGroupIndex.createdAtByPathByRepoGroup,
      canonicalGroupIndex.idsByPathByRepoGroup,
      sidebarDroneOrderByGroup,
      sidebarFolderTree,
      sidebarGroupOrder,
      sidebarNodeOrderByParent,
      sidebarGroupCreatedAtByName,
      sidebarGroupIdByName,
      visibleRepoScopedGroupPathsByRepoGroup,
    ],
  );
  const renderedSidebarNodeTreeRef = React.useRef<SidebarNodeTreeModel | null>(null);
  const getRenderedSidebarNodeTree = React.useCallback(
    () => renderedSidebarNodeTreeRef.current,
    [],
  );
  const inlineRenameRequestSequenceRef = React.useRef(0);
  const [inlineRenameDroneRequest, setInlineRenameDroneRequest] = React.useState<{
    droneId: string;
    key: number;
  } | null>(null);
  const requestInlineDroneRename = React.useCallback(
    (droneIdRaw: string): boolean => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId || !sidebarDroneById[droneId]) return false;
      inlineRenameRequestSequenceRef.current += 1;
      setInlineRenameDroneRequest({
        droneId,
        key: inlineRenameRequestSequenceRef.current,
      });
      return true;
    },
    [sidebarDroneById],
  );
  React.useEffect(() => {
    if (!inlineRenameDroneRequest) return;
    const requestKey = inlineRenameDroneRequest.key;
    const id = window.setTimeout(() => {
      setInlineRenameDroneRequest((current) =>
        current?.key === requestKey ? null : current,
      );
    }, 0);
    return () => window.clearTimeout(id);
  }, [inlineRenameDroneRequest]);
  const {
    blurChatEditor,
    blurFolderEditor,
    chatEditor,
    chatEditorInputRef,
    closeChatEditor,
    closeFolderEditor,
    collapsedDroneSections,
    folderEditor,
    folderEditorInputRef,
    clearGroupedFolderSelection,
    handleGroupedSelectDroneCard,
    handleGroupedSelectDroneContainer,
    handleGroupedSelectDroneChat,
    handleGroupedSelectFolder,
    moveFolderIntoGroup,
    openDroneChatCreate,
    openFolderCreate,
    selectedFolderPath,
    selectedSidebarNodeId,
    setCollapsedDroneSections,
    setSelectedSidebarNodeId,
    startRenameDroneChat,
    startRenameFolder,
    submitChatEditor,
    submitFolderEditor,
    toggleDroneSection,
    updateChatEditorCreateAsDraft,
    updateChatEditorValue,
    updateFolderEditorValue,
  } = useSidebarInteractions({
    activeChatName,
    collapsedGroups,
    draftSidebarPlaceholderNodeId,
    draftSidebarPlaceholderDroneId: DRAFT_SIDEBAR_PLACEHOLDER_ID,
    isRepoGroupingMode,
    onCreateDroneChat,
    onCreateDraftDroneChat,
    onRenameDroneChat,
    onMoveSidebar: runOptimisticMoveSidebar,
    onSelectDroneCard,
    onSelectDroneChat,
    onToggleGroupCollapsed,
    optimisticSidebarDronesFilteredByRepo,
    runOptimisticCreateGroup,
    runOptimisticRenameGroup,
    selectedDrone,
    setSidebarNodeOrderByParent,
    getRenderedSidebarNodeTree,
    sidebarDroneById,
    visibleSidebarFolderPathSet,
  });
  const handleGroupedSelectFolderWithDrones = React.useCallback(
    (path: string, opts?: SidebarFolderSelectionOptions) => {
      if (!opts?.selectDrones) {
        // A plain click selects (and folds) the group only; the open drone and chat stay.
        handleGroupedSelectFolder(path, opts?.folderNodeId);
        return;
      }
      const folderDroneIds = collectSidebarFolderDroneIds(
        staticReadOnlyNodeTree,
        path,
        opts?.folderNodeId,
      );
      const next = resolveSidebarFolderDroneSelection({
        selectedDroneIds,
        folderDroneIds,
        options: opts,
      });
      const toggledOff =
        Boolean(opts?.toggle) &&
        folderDroneIds.length > 0 &&
        folderDroneIds.every((droneId) => selectedDroneIds.includes(droneId));
      if (toggledOff) {
        clearGroupedFolderSelection(path, opts?.folderNodeId);
      } else {
        handleGroupedSelectFolder(path, opts?.folderNodeId);
      }
      onSetDroneSelectionFromFolder(next, { preserveActive: Boolean(opts?.toggle) });
    },
    [
      clearGroupedFolderSelection,
      handleGroupedSelectFolder,
      selectedDroneIds,
      onSetDroneSelectionFromFolder,
      staticReadOnlyNodeTree,
    ],
  );
  const selectGroupedDroneContainer = React.useCallback(
    (droneId: string) => {
      handleGroupedSelectDroneContainer(droneId);
    },
    [handleGroupedSelectDroneContainer],
  );
  const handleGroupedPrepareDroneDragStart = React.useCallback(
    (droneId: string, draggedDroneIds?: readonly string[]) => {
      clearGroupedFolderSelection();
      setSelectedSidebarNodeId(sidebarDroneNodeId(droneId));
      onPrepareDroneDragStart(droneId, draggedDroneIds);
    },
    [clearGroupedFolderSelection, onPrepareDroneDragStart, setSelectedSidebarNodeId],
  );
  const { activeDraggedDroneIds, dragOverUngrouped } = useSidebarUngroupedDrop({
    activeDrag,
    isRepoGroupingMode,
    runOptimisticMoveDronesToGroup,
    sidebarHasUngroupedGroup,
  });

  const clearCollapseTimer = React.useCallback(() => {
    if (collapseTimerRef.current === null) return;
    window.clearTimeout(collapseTimerRef.current);
    collapseTimerRef.current = null;
  }, []);

  const clearExpandTimer = React.useCallback(() => {
    if (expandTimerRef.current === null) return;
    window.clearTimeout(expandTimerRef.current);
    expandTimerRef.current = null;
  }, []);

  React.useEffect(
    () => () => {
      clearCollapseTimer();
      clearExpandTimer();
    },
    [clearCollapseTimer, clearExpandTimer],
  );
  React.useEffect(() => {
    if (sidebarAutoMinimize) return;
    clearCollapseTimer();
    clearExpandTimer();
    lastAutoCollapsedAtRef.current = 0;
  }, [clearCollapseTimer, clearExpandTimer, sidebarAutoMinimize]);

  const collapseSidebarWithGuard = React.useCallback(() => {
    clearCollapseTimer();
    clearExpandTimer();
    lastAutoCollapsedAtRef.current = Date.now();
    setSidebarCollapsed(true);
  }, [clearCollapseTimer, clearExpandTimer, setSidebarCollapsed]);

  const queueAutoCollapse = React.useCallback(() => {
    if (!sidebarAutoMinimize || sidebarCollapsed) return;
    clearCollapseTimer();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      collapseSidebarWithGuard();
    }, AUTO_MINIMIZE_COLLAPSE_DELAY_MS);
  }, [clearCollapseTimer, collapseSidebarWithGuard, sidebarAutoMinimize, sidebarCollapsed]);

  const queueAutoExpand = React.useCallback(() => {
    if (!sidebarAutoMinimize || !sidebarCollapsed) return;
    if (Date.now() - lastAutoCollapsedAtRef.current < AUTO_MINIMIZE_REOPEN_GUARD_MS) return;
    clearExpandTimer();
    expandTimerRef.current = window.setTimeout(() => {
      expandTimerRef.current = null;
      setSidebarCollapsed(false);
    }, AUTO_MINIMIZE_EXPAND_DELAY_MS);
  }, [clearExpandTimer, setSidebarCollapsed, sidebarAutoMinimize, sidebarCollapsed]);

  const clearSidebarDndIdleTimer = React.useCallback(() => {
    if (sidebarDndIdleTimerRef.current == null) return;
    window.clearTimeout(sidebarDndIdleTimerRef.current);
    sidebarDndIdleTimerRef.current = null;
  }, []);

  const enableSidebarDndForInteraction = React.useCallback(() => {
    clearSidebarDndIdleTimer();
    setSidebarInteractionDndEnabled(true);
  }, [clearSidebarDndIdleTimer]);

  const queueSidebarDndIdleDisable = React.useCallback(() => {
    clearSidebarDndIdleTimer();
    if (activeDrag) return;
    sidebarDndIdleTimerRef.current = window.setTimeout(() => {
      sidebarDndIdleTimerRef.current = null;
      setSidebarInteractionDndEnabled(false);
    }, SIDEBAR_DND_IDLE_DISABLE_DELAY_MS);
  }, [activeDrag, clearSidebarDndIdleTimer]);

  React.useEffect(
    () => () => {
      clearSidebarDndIdleTimer();
    },
    [clearSidebarDndIdleTimer],
  );

  React.useEffect(() => {
    if (!sidebarCapabilities.dragAndDrop) return;
    if (activeDrag) {
      enableSidebarDndForInteraction();
      return;
    }
    const sidebar = document.querySelector('[data-drone-sidebar-root="true"]');
    const sidebarActive =
      sidebar instanceof HTMLElement &&
      (sidebar.matches(':hover') || sidebar.contains(document.activeElement));
    if (!sidebarActive) queueSidebarDndIdleDisable();
  }, [
    activeDrag,
    enableSidebarDndForInteraction,
    queueSidebarDndIdleDisable,
    sidebarCapabilities.dragAndDrop,
  ]);

  const onSidebarPointerEnter = React.useCallback(() => {
    clearCollapseTimer();
    clearExpandTimer();
    enableSidebarDndForInteraction();
  }, [clearCollapseTimer, clearExpandTimer, enableSidebarDndForInteraction]);

  const onSidebarPointerLeave = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const related = event.relatedTarget;
      if (related instanceof Node && event.currentTarget.contains(related)) return;
      queueAutoCollapse();
      queueSidebarDndIdleDisable();
    },
    [queueAutoCollapse, queueSidebarDndIdleDisable],
  );

  const onSidebarBlurCapture = React.useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      const related = event.relatedTarget;
      if (related instanceof Node && event.currentTarget.contains(related)) return;
      queueSidebarDndIdleDisable();
    },
    [queueSidebarDndIdleDisable],
  );

  const onCollapsedRailPointerEnter = React.useCallback(() => {
    clearCollapseTimer();
    queueAutoExpand();
  }, [clearCollapseTimer, queueAutoExpand]);

  const onCollapsedRailPointerLeave = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const related = event.relatedTarget;
      if (related instanceof Node && event.currentTarget.contains(related)) return;
      clearExpandTimer();
    },
    [clearExpandTimer],
  );

  const collapsedRailInteractive = sidebarCollapsed;
  const showExternalMoveTargets = !isRepoGroupingMode && activeDraggedDroneIds.length > 0;
  const { setNodeRef: setUngroupedDropNodeRef } = useDroppable({
    id: 'sidebar-ungrouped-drop',
    data: { type: 'sidebar-ungrouped-drop' },
    disabled: !sidebarDndEnabled || !showExternalMoveTargets || sidebarHasUngroupedGroup,
  });
  const settingsViewActive = appView === 'settings';
  const summarizeSidebarFleet = React.useCallback((
    drones: readonly DroneSummary[],
    effectiveMutedDroneIds: ReadonlySet<string> = mutedDroneIdSet,
  ) => {
    let working = 0;
    let approval = 0;
    let unread = 0;
    for (const drone of drones) {
      if (effectiveMutedDroneIds.has(drone.id)) continue;
      const orderedChats = orderSidebarEntries(
        normalizedDroneChats(drone, { includeDefaultWhenEmpty: true }),
        sidebarChatOrderByDrone[drone.id] ?? [],
        (chatName) => chatName,
      );
      const chatTree = buildSidebarChatTree({
        droneId: drone.id,
        chatNames: orderedChats,
        groupPaths: sidebarChatGroupPathsByDrone[drone.id] ?? [],
        groupByChat: sidebarChatGroupByChat,
        nodeOrderByParent: sidebarChatNodeOrderByParent,
      });
      const effectiveMutedChatIds = resolveEffectiveSidebarChatMuteSets(
        chatTree,
        mutedChatIdSet,
      ).effectiveMutedChatIdSet;
      const chats = orderedChats.filter(
        (chatName) => !effectiveMutedChatIds.has(sidebarChatSidebarNodeId(drone.id, chatName)),
      );
      if (chats.length === 0) continue;
      const droneApprovalRequired = chats.some((chatName) =>
        droneChatRequiresApproval(drone, chatName) ||
        Boolean(approvalRequiredByChatNodeId[createCanvasChatNodeId(drone.id, chatName)]),
      );
      const knownBusyChats = drone.busyChats ?? [];
      const droneWorking =
        !droneApprovalRequired &&
        ((Boolean(drone.busy) && knownBusyChats.length === 0) ||
          knownBusyChats.some((chatName) => chats.includes(chatName)) ||
          chats.some((chatName) => busyChatNodeIdSet.has(sidebarChatSidebarNodeId(drone.id, chatName))) ||
          drone.hubPhase === 'creating' ||
          drone.hubPhase === 'starting' ||
          drone.hubPhase === 'seeding' ||
          droneActionState(droneOperations, drone.id).deleting);
      const inactiveDisplayState = sidebarDroneDisplayState(drone, false, '', false, false);
      const droneUnread =
        !droneWorking &&
        inactiveDisplayState !== 'blocked' &&
        inactiveDisplayState !== 'offline' &&
        ((drone.unreadChats ?? []).some((chatName) => chats.includes(chatName)) ||
          chats.some((chatName) =>
            Boolean(unreadAgentMessageByChatNodeId[sidebarChatSidebarNodeId(drone.id, chatName)]),
          ));
      if (droneWorking) working += 1;
      if (droneApprovalRequired) approval += 1;
      if (droneUnread) unread += 1;
    }
    return { working, approval, unread };
  }, [
    approvalRequiredByChatNodeId,
    busyChatNodeIdSet,
    droneOperations,
    mutedChatIdSet,
    mutedDroneIdSet,
    sidebarChatGroupByChat,
    sidebarChatGroupPathsByDrone,
    sidebarChatNodeOrderByParent,
    sidebarChatOrderByDrone,
    unreadAgentMessageByChatNodeId,
  ]);
  const repositoryNavigationModel = React.useMemo(() => {
    const model = buildSidebarRepositoryNavigationModel({
      repos,
      drones: sidebarDrones,
      summarize: summarizeSidebarFleet,
      sidebarGroupOrder,
      sidebarDroneOrderByGroup,
      sidebarNodeOrderByParent,
      sidebarGroupCreatedAtByName,
      sidebarGroupIdByName,
      repoScopedGroupPathsByRepoGroup,
      repoScopedGroupCreatedAtByPathByRepoGroup:
        canonicalGroupIndex.createdAtByPathByRepoGroup,
      repoScopedGroupIdByPathByRepoGroup: canonicalGroupIndex.idsByPathByRepoGroup,
    });
    const { effectiveMutedDroneIdSet } = resolveEffectiveSidebarMuteSets(
      model.nodeTree,
      mutedSidebarGroupIdSet,
      mutedDroneIdSet,
    );
    const dronesByRepositoryGroup = new Map(
      model.groups.map((group) => [group.group, group.items] as const),
    );
    return {
      ...model,
      items: model.items.map((item) => ({
        ...item,
        stateSummary: summarizeSidebarFleet(
          dronesByRepositoryGroup.get(item.id) ?? [],
          effectiveMutedDroneIdSet,
        ),
      })),
    };
  }, [
    mutedDroneIdSet,
    mutedSidebarGroupIdSet,
    repoScopedGroupPathsByRepoGroup,
    canonicalGroupIndex.createdAtByPathByRepoGroup,
    canonicalGroupIndex.idsByPathByRepoGroup,
    repos,
    sidebarDroneOrderByGroup,
    sidebarDrones,
    sidebarGroupCreatedAtByName,
    sidebarGroupIdByName,
    sidebarGroupOrder,
    sidebarNodeOrderByParent,
    summarizeSidebarFleet,
  ]);
  const repositoryNavigationItems = repositoryNavigationModel.items;
  const selectedDroneRepoPath = React.useMemo(
    () => String(sidebarDrones.find((drone) => drone.id === selectedDrone)?.repoPath ?? '').trim(),
    [selectedDrone, sidebarDrones],
  );
  const activeRepositoryNavigationItem = React.useMemo(
    () => repositoryNavigationItems.find((item) => item.id === activeSidebarRepoId) ?? null,
    [activeSidebarRepoId, repositoryNavigationItems],
  );
  const globalPinnedDrones = React.useMemo(
    () => resolvePinnedSidebarDrones(allDrones, pinnedDroneIds),
    [allDrones, pinnedDroneIds],
  );
  const globalPinnedDroneIds = React.useMemo(
    () => globalPinnedDrones.map((drone) => drone.id),
    [globalPinnedDrones],
  );
  const pinnedDroneReorderEnabled =
    sidebarDndEnabled &&
    globalPinnedDroneIds.length > 1 &&
    pinningDroneIds.size === 0;
  const pinnedDroneDropTarget = usePinnedDroneReorder({
    enabled: pinnedDroneReorderEnabled,
    onReorder: (activeDroneId, overDroneId, placement) => {
      void onMoveSidebar({
        kind: 'pinned-drone',
        visibleDroneIds: globalPinnedDroneIds,
        activeDroneId,
        overDroneId,
        placement,
      }).then((result) => {
        if (!result.ok) setPinError(`Could not update the sidebar: ${result.error}`);
      });
    },
    onPrepareDroneDragStart,
  });
  const openRepositoryOverview = React.useCallback(() => {
    setRepositoryOverviewOpen(true);
    setActiveSidebarRepoId(null);
    setActiveRepoPath('');
  }, [setActiveRepoPath]);
  React.useEffect(() => {
    if (!sidebarCapabilities.headerActions || !isRepoGroupingMode) return;
    if (repositoryOverviewOpen && !activeRepoPath && !activeSidebarRepoId) return;
    openRepositoryOverview();
  }, [
    activeRepoPath,
    activeSidebarRepoId,
    isRepoGroupingMode,
    openRepositoryOverview,
    repositoryOverviewOpen,
    sidebarCapabilities.headerActions,
  ]);
  const openRepositoryNavigationItem = React.useCallback(
    (item: (typeof repositoryNavigationItems)[number]) => {
      setRepositoryOverviewOpen(false);
      setActiveSidebarRepoId(item.id);
      setAppView('workspace');
      setHomeOpen(false);
      setDraftChat(null);
      setSelectedGroupMultiChat(null);
      setActiveRepoPath(item.repoPath);
    },
    [
      setActiveRepoPath,
      setAppView,
      setDraftChat,
      setHomeOpen,
      setSelectedGroupMultiChat,
    ],
  );
  const openPinnedDroneRepository = React.useCallback(
    (drone: DroneSummary): boolean => {
      if (isRepoGroupingMode) {
        openRepositoryOverview();
        return true;
      }
      const repoPath = String(drone.repoPath ?? '').trim();
      const repositoryItem = repositoryNavigationItems.find(
        (item) => item.repoPath === repoPath,
      );
      if (!repositoryItem) return false;
      openRepositoryNavigationItem(repositoryItem);
      return true;
    },
    [
      isRepoGroupingMode,
      openRepositoryNavigationItem,
      openRepositoryOverview,
      repositoryNavigationItems,
    ],
  );
  const selectPinnedDroneCard = React.useCallback(
    (drone: DroneSummary, opts?: DroneSelectionClickOptions) => {
      openPinnedDroneRepository(drone);
      const repoPath = String(drone.repoPath ?? '').trim();
      const remembered = lastChatSelectionByRepoPath[repoPath];
      const rememberedChat =
        remembered?.droneId === drone.id &&
        normalizedDroneChats(drone, { includeDefaultWhenEmpty: true }).includes(
          remembered.chatName,
        )
          ? remembered.chatName
          : null;
      if (!opts?.toggle && !opts?.range && rememberedChat) {
        onSelectDroneChat(drone.id, rememberedChat);
        return;
      }
      onSelectDroneCard(drone.id, { ...opts, orderedDroneIds: globalPinnedDroneIds });
    },
    [
      globalPinnedDroneIds,
      lastChatSelectionByRepoPath,
      onSelectDroneCard,
      onSelectDroneChat,
      openPinnedDroneRepository,
    ],
  );
  const selectPinnedDroneContainer = React.useCallback(
    (drone: DroneSummary, opts?: DroneSelectionClickOptions) => {
      handleGroupedSelectDroneContainer(drone.id);
      selectPinnedDroneCard(drone, opts);
      if (!isModifierRowClick(opts)) toggleDroneSection(drone.id, 'chats');
    },
    [handleGroupedSelectDroneContainer, selectPinnedDroneCard, toggleDroneSection],
  );
  const selectPinnedDroneChat = React.useCallback(
    (drone: DroneSummary, chatName: string) => {
      openPinnedDroneRepository(drone);
      handleGroupedSelectDroneChat(drone.id, chatName);
    },
    [handleGroupedSelectDroneChat, openPinnedDroneRepository],
  );
  const restoredSelectionRepoAlignedRef = React.useRef(false);
  React.useEffect(() => {
    if (restoredSelectionRepoAlignedRef.current || dronesLoading) return;
    const selectedDroneId = String(selectedDrone ?? '').trim();
    if (!selectedDroneId) {
      restoredSelectionRepoAlignedRef.current = true;
      return;
    }
    const restoredDrone = allDrones.find((drone) => drone.id === selectedDroneId);
    if (!restoredDrone) return;
    const restoredRepoPath = String(restoredDrone.repoPath ?? '').trim();
    if (restoredRepoPath === String(activeRepoPath ?? '').trim()) {
      restoredSelectionRepoAlignedRef.current = true;
      return;
    }
    if (!openPinnedDroneRepository(restoredDrone)) return;
    restoredSelectionRepoAlignedRef.current = true;
    onSelectDroneChat(selectedDroneId, activeChatName);
  }, [
    activeChatName,
    activeRepoPath,
    allDrones,
    dronesLoading,
    onSelectDroneChat,
    openPinnedDroneRepository,
    selectedDrone,
  ]);
  const createDroneInRepository = React.useCallback(
    (item: (typeof repositoryNavigationItems)[number]) => {
      openRepositoryNavigationItem(item);
      onOpenDraftChatComposer({ repoPath: item.repoPath, group: '' });
    },
    [onOpenDraftChatComposer, openRepositoryNavigationItem],
  );
  const selectedCreateContextDrone = React.useMemo(() => {
    const selectedNodeDroneId =
      sidebarDroneIdFromNodeId(selectedSidebarNodeId ?? '') ??
      String(selectedDrone ?? '').trim();
    return selectedNodeDroneId ? sidebarDroneById[selectedNodeDroneId] ?? null : null;
  }, [selectedDrone, selectedSidebarNodeId, sidebarDroneById]);
  const selectedDroneDraftLocation = React.useMemo(
    () =>
      resolveSidebarDroneDraftLocation({
        selectedSidebarNodeId,
        nodeTree: staticReadOnlyNodeTree,
        selectedFolderPath,
        visibleFolderPaths: visibleSidebarFolderPathSet,
        selectedDrone: selectedCreateContextDrone,
        fallbackRepoPath:
          activeRepositoryNavigationItem?.repoPath ?? activeRepoPath,
      }),
    [
      activeRepoPath,
      activeRepositoryNavigationItem,
      selectedCreateContextDrone,
      selectedFolderPath,
      selectedSidebarNodeId,
      staticReadOnlyNodeTree,
      visibleSidebarFolderPathSet,
    ],
  );
  const openDraftDroneFromSidebarSelection = React.useCallback(() => {
    onOpenDraftChatComposer(selectedDroneDraftLocation);
  }, [onOpenDraftChatComposer, selectedDroneDraftLocation]);
  React.useEffect(() => {
    const onRequest = (event: Event) => {
      if (event.defaultPrevented) return;
      onOpenDraftChatComposer({ ...selectedDroneDraftLocation, group: '' });
      markSidebarRootDroneDraftRequestHandled(event);
    };
    window.addEventListener(SIDEBAR_ROOT_DRONE_DRAFT_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(SIDEBAR_ROOT_DRONE_DRAFT_REQUEST_EVENT, onRequest);
  }, [onOpenDraftChatComposer, selectedDroneDraftLocation]);
  const openGroupDraftAtNode = React.useCallback((anchorNodeId: string | null): boolean => {
    if (!sidebarCapabilities.actions || isRepoGroupingMode) return false;
    if (sidebarCapabilities.headerActions && (repositoryOverviewOpen || !activeRepositoryNavigationItem)) {
      return false;
    }
    const draftLocation = resolveSidebarGroupDraftLocation({
      selectedSidebarNodeId: anchorNodeId,
      selectedDroneId: selectedCreateContextDrone?.id ?? null,
      nodeTree: getRenderedSidebarNodeTree(),
      visibleFolderPaths: visibleSidebarFolderPathSet,
    });
    openFolderCreate(draftLocation.parentPath, {
      beforeNodeId: draftLocation.beforeNodeId,
      repoGroupPath: activeRepositoryNavigationItem?.id ?? null,
      initialValue: allocateUntitledDisplayName(draftLocation.siblingNames),
      dismissOnBlur: true,
    });
    setSidebarCollapsed(false);
    return true;
  }, [
    activeRepositoryNavigationItem,
    getRenderedSidebarNodeTree,
    isRepoGroupingMode,
    openFolderCreate,
    repositoryOverviewOpen,
    sidebarCapabilities.actions,
    selectedCreateContextDrone,
    sidebarCapabilities.headerActions,
    setSidebarCollapsed,
    visibleSidebarFolderPathSet,
  ]);
  const openGroupDraft = React.useCallback(
    (): boolean => openGroupDraftAtNode(selectedSidebarNodeId),
    [openGroupDraftAtNode, selectedSidebarNodeId],
  );
  const openGroupDraftBeforeDrone = React.useCallback(
    (drone: DroneSummary): void => {
      if (isRepoGroupingMode && sidebarCapabilities.actions) {
        const tree = getRenderedSidebarNodeTree();
        let anchor = tree?.nodesById[sidebarDroneNodeId(drone.id)];
        let parent = anchor ? tree?.nodesById[anchor.parentId] : null;
        while (parent?.kind === 'drone') {
          anchor = parent;
          parent = tree?.nodesById[parent.parentId];
        }
        if (!anchor || parent?.kind !== 'folder') return;
        openFolderCreate(parent.groupPath || null, {
          anchorPath: parent.groupPath || parent.path,
          beforeNodeId: anchor.id,
          repoGroupPath: parent.repoGroupPath,
          initialValue: allocateUntitledDisplayName(
            (tree?.childIdsByParent[parent.id] ?? [])
              .map((id) => tree?.nodesById[id])
              .flatMap((node) => node?.kind === 'folder' ? [node.label] : []),
          ),
          dismissOnBlur: true,
        });
        setSidebarCollapsed(false);
        return;
      }
      openGroupDraftAtNode(sidebarDroneNodeId(drone.id));
    },
    [getRenderedSidebarNodeTree, isRepoGroupingMode, openFolderCreate, openGroupDraftAtNode, setSidebarCollapsed, sidebarCapabilities.actions],
  );
  React.useEffect(() => {
    const onRequest = (event: Event) => {
      if (event.defaultPrevented) return;
      if (!openGroupDraft()) return;
      markSidebarGroupDraftRequestHandled(event);
    };
    window.addEventListener(SIDEBAR_GROUP_DRAFT_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(SIDEBAR_GROUP_DRAFT_REQUEST_EVENT, onRequest);
  }, [openGroupDraft]);
  React.useEffect(() => {
    if (
      !activeSidebarRepoId ||
      repositoryNavigationItems.some((item) => item.id === activeSidebarRepoId)
    ) return;
    openRepositoryOverview();
  }, [activeSidebarRepoId, openRepositoryOverview, repositoryNavigationItems]);
  const activeRepositoryModel = React.useMemo(() => {
    if (!activeRepositoryNavigationItem) return null;
    const repoPath = activeRepositoryNavigationItem.repoPath;
    const activeDrones = Object.values(sidebarDroneById).filter(
      (drone) => String(drone.repoPath ?? '').trim() === repoPath,
    );
    return buildRepoSidebarModel({
      drones: activeDrones,
      registeredRepoPaths: repoPath ? [repoPath] : [],
      sidebarGroupOrder,
      sidebarDroneOrderByGroup,
      sidebarNodeOrderByParent,
      sidebarGroupCreatedAtByName,
      sidebarGroupIdByName,
      repoScopedGroupPathsByRepoGroup,
    });
  }, [
    activeRepositoryNavigationItem,
    repoScopedGroupPathsByRepoGroup,
    sidebarDroneById,
    sidebarDroneOrderByGroup,
    sidebarGroupCreatedAtByName,
    sidebarGroupIdByName,
    sidebarGroupOrder,
    sidebarNodeOrderByParent,
  ]);
  const activeRepositoryRootNodeId = activeRepositoryNavigationItem
    ? sidebarFolderNodeId(activeRepositoryNavigationItem.id)
    : null;
  const renderedSidebarNodeTree = sidebarCapabilities.headerActions
    ? isRepoGroupingMode
      ? staticReadOnlyNodeTree
      : repositoryOverviewOpen
        ? null
        : activeRepositoryModel?.nodeTree ?? null
    : staticReadOnlyNodeTree;
  React.useLayoutEffect(() => {
    renderedSidebarNodeTreeRef.current = renderedSidebarNodeTree;
    onRenderedNodeTreeChange?.(renderedSidebarNodeTree);
    return () => {
      if (renderedSidebarNodeTreeRef.current === renderedSidebarNodeTree) {
        renderedSidebarNodeTreeRef.current = null;
      }
      onRenderedNodeTreeChange?.(null);
    };
  }, [onRenderedNodeTreeChange, renderedSidebarNodeTree]);
  const activeRepositoryFolderTree = React.useMemo(
    () =>
      activeRepositoryModel
        ? buildSidebarFolderTree(
            activeRepositoryModel.groups,
            sidebarGroupOrder,
            sidebarGroupCreatedAtByName,
          )
        : null,
    [activeRepositoryModel, sidebarGroupCreatedAtByName, sidebarGroupOrder],
  );
  const onSidebarWheel = React.useCallback(
    (event: React.WheelEvent<HTMLElement>) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const direction = event.deltaY < 0 ? 1 : event.deltaY > 0 ? -1 : 0;
      if (!direction) return;
      event.preventDefault();
      writeWorkspaceExplorerZoom(
        clampWorkspaceExplorerZoom(
          readWorkspaceExplorerZoom() + direction * WORKSPACE_EXPLORER_ZOOM_STEP,
        ),
      );
    },
    [],
  );
  const toggleSidebarDockSide = React.useCallback(() => {
    setSidebarDockSide((current) => (current === 'right' ? 'left' : 'right'));
  }, [setSidebarDockSide]);
  const resolveSidebarDockSideFromPointerX = React.useCallback(
    (clientX: number): 'left' | 'right' => {
      if (typeof window === 'undefined') return sidebarDockSide;
      return clientX > window.innerWidth / 2 ? 'right' : 'left';
    },
    [sidebarDockSide],
  );
  const onSidebarDockHeaderPointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (isHeaderActionTarget(event.target)) return;
      sidebarDockDragStartXRef.current = event.clientX;
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [],
  );
  const onSidebarDockHeaderPointerMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const startX = sidebarDockDragStartXRef.current;
      if (startX == null) return;
      if (!sidebarDockDragActive && Math.abs(event.clientX - startX) < 8) return;
      setSidebarDockDragActive(true);
      setSidebarDockDragPreviewSide(resolveSidebarDockSideFromPointerX(event.clientX));
    },
    [resolveSidebarDockSideFromPointerX, sidebarDockDragActive],
  );
  const onSidebarDockHeaderPointerUp = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (sidebarDockDragActive) {
        setSidebarDockSide(resolveSidebarDockSideFromPointerX(event.clientX));
      }
      sidebarDockDragStartXRef.current = null;
      setSidebarDockDragActive(false);
      setSidebarDockDragPreviewSide(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [resolveSidebarDockSideFromPointerX, setSidebarDockSide, sidebarDockDragActive],
  );
  const onSidebarDockHeaderPointerCancel = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      sidebarDockDragStartXRef.current = null;
      setSidebarDockDragActive(false);
      setSidebarDockDragPreviewSide(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [],
  );

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      // A Topic's F2 (its row, or its open page) is the Topics section's to handle.
      if (topicF2Target(event)) return;

      const unmodifiedF2 =
        !event.repeat &&
        !event.isComposing &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === 'F2';
      const editableTarget = isEditableTarget(event.target);
      if (!unmodifiedF2 && editableTarget) return;

      if (
        !folderEditor &&
        !event.repeat &&
        sidebarCapabilities.actions &&
        !isRepoGroupingMode &&
        event.key === 'Delete'
      ) {
        if (
          event.target instanceof Element &&
          event.target.closest('[role="dialog"], [role="menu"]')
        ) return;
        if (!selectedFolderPath || !visibleSidebarFolderPathSet.has(selectedFolderPath)) return;
        if (deletingGroups[selectedFolderPath] || renamingGroups[selectedFolderPath]) return;
        const nodeTree = getRenderedSidebarNodeTree() ?? staticReadOnlyNodeTree;
        const selectedFolder = nodeTree.folderNodeByPath[selectedFolderPath];
        if (!selectedFolder) return;
        if (
          selectedFolder.groupKind === 'group' &&
          isUngroupedGroupName(selectedFolder.groupPath ?? selectedFolderPath)
        ) return;

        event.preventDefault();
        const repoPath = selectedFolder.groupKind === 'repo'
          ? selectedFolder.path.startsWith('repo:') && selectedFolder.path !== 'repo:ungrouped'
            ? selectedFolder.path.slice('repo:'.length)
            : null
          : activeRepoPath;
        const folderPath = selectedFolderPath;
        void handleDeleteGroup(folderPath, selectedFolder.totalDroneCount, {
          kind: selectedFolder.groupKind,
          label: selectedFolder.label,
          repoPath,
        }).then((deleted) => {
          if (deleted) clearGroupedFolderSelection(folderPath);
        });
        return;
      }

      const sidebarHovered = Boolean(
        document.querySelector('[data-drone-sidebar-root="true"]:hover'),
      );
      const chatHovered = Boolean(
        document.querySelector('[data-chat-surface="true"]:hover'),
      );
      const sidebarTargeted = isWithinElement(
        event.target,
        '[data-drone-sidebar-root="true"]',
      );
      const chatTargeted = isWithinElement(event.target, '[data-chat-surface="true"]');
      const chatContext = chatTargeted || (!sidebarTargeted && chatHovered);

      if (
        unmodifiedF2 &&
        sidebarCapabilities.actions &&
        event.key === 'F2'
      ) {
        if (
          folderEditor ||
          chatEditor ||
          (editableTarget && !chatContext) ||
          Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')) ||
          isWithinElement(event.target, '[role="dialog"], [role="menu"]') ||
          isWithinElement(event.target, '[role="tree"][aria-label="File Explorer"]') ||
          // A side chat chip renames itself.
          isWithinElement(event.target, '[data-composer-side-chats]')
        ) return;

        if (sidebarTargeted || (!chatContext && sidebarHovered)) {
          const selectedChatRef = sidebarChatRefFromNodeId(selectedSidebarNodeId ?? '');
          if (selectedChatRef) {
            event.preventDefault();
            event.stopPropagation();
            if (selectedChatRef.chatName !== 'default') {
              setSidebarCollapsed(false);
              startRenameDroneChat(selectedChatRef.droneId, selectedChatRef.chatName);
            }
            return;
          }
          if (
            !isRepoGroupingMode &&
            selectedFolderPath &&
            visibleSidebarFolderPathSet.has(selectedFolderPath)
          ) {
            event.preventDefault();
            event.stopPropagation();
            setSidebarCollapsed(false);
            startRenameFolder(selectedFolderPath);
            return;
          }
          const selectedDroneId =
            sidebarDroneIdFromNodeId(selectedSidebarNodeId ?? '') ??
            (!selectedFolderPath ? String(selectedDrone ?? '').trim() : '');
          if (selectedDroneId && requestInlineDroneRename(selectedDroneId)) {
            event.preventDefault();
            event.stopPropagation();
            setSidebarCollapsed(false);
          }
          return;
        }

        if (!chatContext) return;
        // An open side chat has no sidebar row: its chip beside the composer takes the new name.
        const openDroneId = String(selectedDrone ?? '').trim();
        const openSideChat = sidebarDroneById[openDroneId]?.sideChats?.find(
          (chat) => chat.name === activeChatName && chat.presentation === 'composer',
        );
        if (openSideChat && selectedDroneIds.length <= 1) {
          event.preventDefault();
          event.stopPropagation();
          requestComposerSideChatRename(openDroneId, openSideChat.name);
          return;
        }
        const renameTarget = resolveAgentChatF2RenameTarget({
          selectedDroneIds,
          selectedDroneId: selectedDrone,
          activeChatName,
          drone: sidebarDroneById[String(selectedDrone ?? '').trim()],
        });
        if (!renameTarget) return;
        event.preventDefault();
        event.stopPropagation();
        setSidebarCollapsed(false);
        if (renameTarget.kind === 'chat') {
          startRenameDroneChat(renameTarget.droneId, renameTarget.chatName);
          return;
        }
        requestInlineDroneRename(renameTarget.droneId);
        return;
      }

      if (!sidebarHovered) return;

      if (event.key === 'Escape' && folderEditor) {
        event.preventDefault();
        closeFolderEditor();
        return;
      }

      if (folderEditor) return;

      if (!selectedFolderPath || !visibleSidebarFolderPathSet.has(selectedFolderPath)) return;
      const currentNodeTree = getRenderedSidebarNodeTree() ?? staticReadOnlyNodeTree;
      const selectedFolderNode = selectedSidebarNodeId
        ? currentNodeTree.nodesById[selectedSidebarNodeId]
        : null;
      const selectedFolderCollapseKey =
        selectedFolderNode?.kind === 'folder'
          ? sidebarFolderCollapseKey(selectedFolderNode, isRepoGroupingMode)
          : selectedFolderPath;

      if (
        event.key === 'ArrowLeft' &&
        !isSidebarGroupCollapsed(collapsedGroups, selectedFolderCollapseKey)
      ) {
        event.preventDefault();
        onToggleGroupCollapsed(selectedFolderCollapseKey);
        return;
      }

      if (
        event.key === 'ArrowRight' &&
        isSidebarGroupCollapsed(collapsedGroups, selectedFolderCollapseKey)
      ) {
        event.preventDefault();
        onToggleGroupCollapsed(selectedFolderCollapseKey);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    activeRepoPath,
    activeChatName,
    chatEditor,
    clearGroupedFolderSelection,
    closeFolderEditor,
    collapsedGroups,
    deletingGroups,
    folderEditor,
    getRenderedSidebarNodeTree,
    handleDeleteGroup,
    isRepoGroupingMode,
    onToggleGroupCollapsed,
    requestInlineDroneRename,
    renamingGroups,
    sidebarCapabilities.actions,
    sidebarDroneById,
    selectedDrone,
    selectedDroneIds,
    selectedSidebarNodeId,
    selectedFolderPath,
    setSidebarCollapsed,
    staticReadOnlyNodeTree,
    startRenameFolder,
    startRenameDroneChat,
    visibleSidebarFolderPathSet,
  ]);
  const sidebarBorderClass = sidebarDockSide === 'right' ? 'border-l' : 'border-r';
  const collapsedRailBorderClass = sidebarDockSide === 'right' ? 'border-l' : 'border-r';
  const sidebarDockDragEnabled = sidebarCapabilities.collapseControl;
  const sidebarPointerInteractionsEnabled =
    sidebarCapabilities.collapseControl || sidebarCapabilities.dragAndDrop;
  const sidebarWidthTransitionClass = sidebarCapabilities.collapseControl
    ? 'transition-[width] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] [will-change:width]'
    : '';
  const sidebarListSelectClass =
    sidebarCapabilities.dragAndDrop || sidebarCapabilities.actions ? 'select-none' : '';
  const readOnlySidebar =
    !sidebarCapabilities.actions &&
    !sidebarCapabilities.createDrones &&
    !sidebarCapabilities.dragAndDrop &&
    !sidebarCapabilities.headerActions;
  const useReadOnlySidebarBranch = readOnlySidebar && readOnlyMode !== 'grouped-tree';
  const sidebarDockTargetLabel = sidebarDockSide === 'right' ? 'left' : 'right';
  const sidebarDockActionLabel = `Move sidebar to ${sidebarDockTargetLabel}`;
  const sidebarHeaderTitle = `Drag header to dock sidebar left or right.`;
  const sidebarDirectionalIconClass = sidebarDockSide === 'right' ? 'rotate-180' : '';
  const sidebarDockPreviewSide = sidebarDockDragPreviewSide ?? sidebarDockSide;
  const activeRepoDroneCount = activeRepoPath
    ? (droneCountByRepoPath.get(activeRepoPath) ?? 0)
    : dronesCount;
  const selectedRepoHasNoDrones = Boolean(activeRepoPath) && activeRepoDroneCount === 0;
  const recentFilterHidAllDrones =
    showRecentDronesOnly && dronesCount > 0 && sidebarDrones.length === 0;
  const recentFilterHidAllSelectedRepoDrones =
    recentFilterHidAllDrones && Boolean(activeRepoPath) && activeRepoDroneCount > 0;
  const recentFilterHidRepoDrones =
    showRecentDronesOnly &&
    activeRepoDroneCount > 0 &&
    sidebarDronesFilteredByRepo.length === 0 &&
    Boolean(activeRepoPath);
  const sidebarOptionsEntries: UiActionMenuEntry[] = [];
  if (sidebarCapabilities.collapseControl) {
    sidebarOptionsEntries.push({
      id: 'dock-side',
      label: sidebarDockActionLabel,
      icon: (
        <IconSidebarExpand
          className={`opacity-65 ${sidebarDockSide === 'right' ? 'rotate-180' : ''}`}
        />
      ),
    });
    sidebarOptionsEntries.push({ kind: 'separator', id: 'dock-separator' });
  }
  sidebarOptionsEntries.push({
    id: 'recent',
    label: 'Recent drones only',
    selectionRole: 'checkbox',
    checked: showRecentDronesOnly,
  });
  if (sidebarCapabilities.headerActions) {
    sidebarOptionsEntries.push({
      id: 'repository-groups',
      label: 'Show repositories as groups',
      selectionRole: 'checkbox',
      checked: isRepoGroupingMode,
    });
  }
  if (sidebarCapabilities.collapseControl) {
    sidebarOptionsEntries.push({
      id: 'auto-minimize',
      label: 'Auto-minimize sidebar',
      selectionRole: 'checkbox',
      checked: sidebarAutoMinimize,
    });
  }
  return (
    <>
      {sidebarDockDragActive ? (
        <div className="pointer-events-none fixed inset-0 z-[10000]" aria-hidden="true">
          <div
            className={`absolute top-0 h-full border bg-[var(--user-subtle)] border-[var(--user-border)] shadow-[inset_0_0_0_1px_var(--border-subtle)] ${
              sidebarDockPreviewSide === 'right' ? 'right-0' : 'left-0'
            }`}
            style={{ width: SIDEBAR_EXPANDED_WIDTH_PX }}
          />
        </div>
      ) : null}
      <aside
        data-drone-sidebar-root="true"
        data-drone-sidebar-shell="expanded"
        data-sidebar-dock-side={sidebarDockSide}
        data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
        className={`bg-[var(--sidebar-bg)] [font-family:var(--sidebar-font)] ${sidebarBorderClass} border-[var(--border)] flex flex-col min-h-0 relative flex-shrink-0 overflow-hidden ${sidebarWidthTransitionClass}`}
        style={{
          width: sidebarCollapsed
            ? 0
            : fillContainer
              ? '100%'
              : `min(${SIDEBAR_EXPANDED_WIDTH_PX}px, 100vw)`,
        }}
        onPointerEnter={sidebarPointerInteractionsEnabled ? onSidebarPointerEnter : undefined}
        onPointerLeave={sidebarPointerInteractionsEnabled ? onSidebarPointerLeave : undefined}
        onPointerDownCapture={
          sidebarCapabilities.dragAndDrop ? enableSidebarDndForInteraction : undefined
        }
        onFocusCapture={
          sidebarCapabilities.dragAndDrop ? enableSidebarDndForInteraction : undefined
        }
        onBlurCapture={sidebarCapabilities.dragAndDrop ? onSidebarBlurCapture : undefined}
        onWheel={sidebarCapabilities.sidebarOptions ? onSidebarWheel : undefined}
      >
        <div
          className={`relative flex h-11 flex-shrink-0 select-none items-center border-b border-[var(--app-header-border)] bg-[var(--app-header-bg)] pl-3 pr-2 ${
            sidebarDockDragEnabled
              ? `touch-none ${sidebarDockDragActive ? 'cursor-grabbing' : 'cursor-grab'}`
              : ''
          }`}
          title={sidebarDockDragEnabled ? sidebarHeaderTitle : undefined}
          onPointerDown={sidebarDockDragEnabled ? onSidebarDockHeaderPointerDown : undefined}
          onPointerMove={sidebarDockDragEnabled ? onSidebarDockHeaderPointerMove : undefined}
          onPointerUp={sidebarDockDragEnabled ? onSidebarDockHeaderPointerUp : undefined}
          onPointerCancel={sidebarDockDragEnabled ? onSidebarDockHeaderPointerCancel : undefined}
        >
          <div className="flex w-full items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setAppView('workspace');
                openRepositoryOverview();
              }}
              className="flex-shrink-0 text-left dh-type-sidebar-brand"
              title="Open project list"
              aria-label="Open project list"
            >
              Drone Hub
            </button>
            {sidebarCapabilities.headerActions ? (
              <DesktopDevicePicker
                onOpenDeviceSettings={() => {
                  setSettingsActiveTab('devices');
                  setAppView('settings');
                }}
              />
            ) : null}
            {headerAccessory ? (
              <div className="flex items-center gap-1 flex-shrink-0">{headerAccessory}</div>
            ) : null}
          </div>
        </div>

        {pinnedSidebarPlacement === 'top' && globalPinnedDrones.length > 0 ? (
          <div
            ref={setPinnedSidebarTopTarget}
            data-sidebar-pinned-top-slot="true"
            style={navigationItemScaleStyle}
            className={`flex-shrink-0 px-2 [--sidebar-selection-edge-offset:-0.5rem] ${
              repositoryOverviewOpen || !activeRepositoryNavigationItem
                ? 'border-b border-[var(--border-subtle)]'
                : ''
            }`}
          />
        ) : null}

        <div
          className="dh-sidebar-scrollbar flex-1 min-h-0 overflow-x-hidden overflow-y-auto px-1 pt-1 pb-1.5 [--sidebar-selection-edge-offset:-0.25rem]"
          style={{
            WebkitOverflowScrolling: 'touch',
            overscrollBehaviorY: 'contain',
            touchAction: 'pan-y',
          }}
        >
          {/* Clip wide rows before they enlarge the scrollable area that dnd-kit auto-scrolls. */}
          <div
            data-sidebar-navigation-items="true"
            className="-mx-1 overflow-x-clip px-1"
            style={navigationItemScaleStyle}
          >
          <TopicsSidebarSection />
          <TopicsDronesHeading />
          <div className={dronesFolded ? 'hidden' : 'contents'} data-sidebar-drones-list="">
          {dronesError && (
            <UiPanelStatusStrip tone="danger" className="mx-2 mb-2 rounded border">
              Failed to load drones: {dronesError}
            </UiPanelStatusStrip>
          )}
          {groupMoveError && (
            <UiPanelStatusStrip tone="danger" className="mx-2 mb-2 rounded border">
              Group move failed: {groupMoveError}
            </UiPanelStatusStrip>
          )}
          {pinError && (
            <UiPanelStatusStrip tone="danger" className="mx-2 mb-2 rounded border">
              {pinError}
            </UiPanelStatusStrip>
          )}
          {dronesLoading && sidebarDronesFilteredByRepo.length === 0 && !dronesError && (
            <div
              role="status"
              aria-live="polite"
              aria-label="Loading projects and drones"
              className="px-3 py-3 flex flex-col gap-3"
            >
              <span className="text-10 text-[var(--sidebar-meta-fg)]">
                Loading projects and drones…
              </span>
              {[1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-2 opacity-30">
                  <SkeletonLine w="65%" />
                  <SkeletonLine w="40%" />
                </div>
              ))}
            </div>
          )}
          {!dronesLoading &&
            sidebarDrones.length === 0 &&
            !visibleDraftSidebarPlaceholder &&
            !dronesError && (
              <div className="px-3 py-10 text-center">
                <div
                  className="text-[var(--muted-dim)] text-11 tracking-wide uppercase"
                  style={{ fontFamily: 'var(--display)' }}
                >
                  {selectedRepoHasNoDrones
                    ? 'No drones for selected repo'
                    : recentFilterHidAllSelectedRepoDrones
                      ? 'No recent drones for selected repo'
                      : recentFilterHidAllDrones
                        ? 'No recent drones'
                        : 'No drones registered'}
                </div>
                {activeRepoPath ? (
                  <div
                    className="text-[var(--muted-dim)] text-10 mt-2 font-mono truncate"
                    title={activeRepoPath}
                  >
                    {activeRepoPath}
                  </div>
                ) : null}
                {recentFilterHidAllDrones && !selectedRepoHasNoDrones ? (
                  <div className="mt-2 text-10 text-[var(--muted-dim)]">
                    Turn off Recent drones only to show older drones.
                  </div>
                ) : null}
                {!recentFilterHidAllDrones &&
                !selectedRepoHasNoDrones &&
                !sidebarCapabilities.headerActions &&
                (sidebarCapabilities.createDrones || sidebarCapabilities.headerActions) ? (
                  <div className="mx-auto mt-4 flex max-w-[240px] flex-col gap-2">
                    {sidebarCapabilities.createDrones ? (
                      <>
                        <button
                          type="button"
                          onClick={openDraftDroneFromSidebarSelection}
                          className="inline-flex h-[30px] w-full items-center gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-softest)] px-3 text-11 text-[var(--muted)] transition-all hover:border-[var(--accent-muted)] hover:bg-[var(--accent-subtle)] hover:text-[var(--accent)]"
                          title="Create new drone"
                          aria-label="Create new drone"
                        >
                          <IconPlus className="opacity-80" />
                          <span
                            className="font-[var(--weight-semibold)] uppercase tracking-wide"
                            style={{ fontFamily: 'var(--display)' }}
                          >
                            Create new drone
                          </span>
                        </button>
                      </>
                    ) : null}
                  </div>
                ) : null}
                {!recentFilterHidAllDrones &&
                !selectedRepoHasNoDrones &&
                !sidebarCapabilities.headerActions &&
                sidebarCapabilities.createDrones ? (
                  <div className="mt-4 text-10 text-[var(--muted-dim)]">
                    Or run{' '}
                    <code className="rounded border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-1.5 py-0.5 text-10 text-[var(--code-fg)]">
                      drone create &lt;name&gt;
                    </code>{' '}
                    in your terminal.
                  </div>
                ) : null}
              </div>
            )}
          {!dronesLoading &&
            sidebarDrones.length > 0 &&
            sidebarDronesFilteredByRepo.length === 0 &&
            activeRepoPath &&
            !visibleDraftSidebarPlaceholder &&
            !dronesError && (
              <div className="px-3 py-10 text-center">
                <div
                  className="text-[var(--muted-dim)] text-11 tracking-wide uppercase"
                  style={{ fontFamily: 'var(--display)' }}
                >
                  {recentFilterHidRepoDrones
                    ? 'No recent drones for selected repo'
                    : 'No drones for selected repo'}
                </div>
                {recentFilterHidRepoDrones ? (
                  <div className="mt-2 text-10 text-[var(--muted-dim)]">
                    Recent drones only is on.
                  </div>
                ) : null}
                <div
                  className="text-[var(--muted-dim)] text-10 mt-2 font-mono truncate"
                  title={activeRepoPath}
                >
                  {activeRepoPath}
                </div>
              </div>
            )}
          {sidebarCapabilities.createDrones &&
            !sidebarCapabilities.headerActions &&
            (dronesLoading ||
              sidebarDrones.length > 0 ||
              Boolean(visibleDraftSidebarPlaceholder) ||
              Boolean(activeRepoPath)) && (
              <div className="mb-1.5 flex items-center gap-2 px-1">
                <button
                  type="button"
                  onClick={openDraftDroneFromSidebarSelection}
                  className="inline-flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--surface-softest)] px-3 dh-type-sidebar-action dh-type-sidebar-action--accent transition-all hover:border-[var(--accent-muted)] hover:bg-[var(--accent-subtle)]"
                  title="Create drone"
                  aria-label="Create drone"
                >
                  <IconPlus className="opacity-90" />
                  <span className="min-w-0 truncate">New drone</span>
                </button>
                {sidebarCapabilities.actions && !isRepoGroupingMode ? (
                  <button
                    type="button"
                    onClick={openGroupDraft}
                    data-sidebar-create-group="true"
                    className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--surface-softest)] text-[var(--muted)] transition-all hover:border-[var(--accent-muted)] hover:bg-[var(--accent-subtle)] hover:text-[var(--accent)]"
                    title="Create group (E)"
                    aria-label="Create group"
                  >
                    <IconFolder className="opacity-90" />
                  </button>
                ) : null}
              </div>
            )}
          <div className={`flex flex-col gap-0 ${sidebarListSelectClass}`}>
            <PinnedSidebarPlacementSlot
              placement={pinnedSidebarPlacement}
              topTarget={pinnedSidebarTopTarget}
              bottomTarget={pinnedSidebarBottomTarget}
            >
              {globalPinnedDrones.length > 0 ? (
                <section
                  data-sidebar-pinned-section="true"
                  data-sidebar-pinned-placement={pinnedSidebarPlacement}
                  data-sidebar-pinned-collapsed={pinnedSidebarCollapsed ? 'true' : 'false'}
                  className={
                    pinnedSidebarPlacement === 'bottom'
                      ? 'border-t border-[var(--border-subtle)]'
                      : undefined
                  }
                  aria-label="Pinned drones"
                >
                <div className="flex min-h-8 cursor-pointer items-center gap-1.5 border-b border-[var(--border-subtle)] px-1">
                  <button
                    type="button"
                    data-sidebar-pinned-collapse-toggle="true"
                    onClick={() => setPinnedSidebarCollapsed((current) => !current)}
                    className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-muted)]"
                    title={pinnedSidebarCollapsed ? 'Expand pinned drones' : 'Collapse pinned drones'}
                    aria-label={pinnedSidebarCollapsed ? 'Expand pinned drones' : 'Collapse pinned drones'}
                    aria-expanded={!pinnedSidebarCollapsed}
                  >
                    <IconPin className="h-3.5 w-3.5 flex-shrink-0 text-[var(--muted-dim)] opacity-72" />
                    <span className="min-w-0 flex-1 truncate text-10-5 font-normal text-[color:var(--muted-dim)] [font-family:var(--sidebar-font)]">
                      Pinned
                    </span>
                  </button>
                  <button
                    type="button"
                    data-sidebar-pinned-placement-toggle="true"
                    onClick={() =>
                      setPinnedSidebarPlacement((current) =>
                        current === 'top' ? 'bottom' : 'top',
                      )
                    }
                    className="inline-flex h-5 w-5 flex-shrink-0 cursor-pointer items-center justify-center rounded-[.25rem] text-[var(--muted-dim)] transition-colors hover:bg-[var(--sidebar-create-hover-bg)] hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-muted)]"
                    title={
                      pinnedSidebarPlacement === 'top'
                        ? 'Move pinned drones to bottom'
                        : 'Move pinned drones to top'
                    }
                    aria-label={
                      pinnedSidebarPlacement === 'top'
                        ? 'Move pinned drones to bottom'
                        : 'Move pinned drones to top'
                    }
                    aria-pressed={pinnedSidebarPlacement === 'bottom'}
                  >
                    <IconChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${
                        pinnedSidebarPlacement === 'bottom' ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>
                {!pinnedSidebarCollapsed ? (
                <div className="flex flex-col gap-0.5 pb-1">
                  {globalPinnedDrones.map((drone) => {
                    const droneId = String(drone.id ?? '').trim();
                    const pinnedRepoPath = String(drone.repoPath ?? '').trim();
                    const pinnedRepositoryItem = repositoryNavigationItems.find(
                      (item) => item.repoPath === pinnedRepoPath,
                    );
                    const pinnedDroneIsInActiveRepository =
                      !repositoryOverviewOpen &&
                      activeRepositoryNavigationItem?.repoPath === pinnedRepoPath;
                    const chats = orderSidebarEntries(
                      normalizedDroneChats(drone, { includeDefaultWhenEmpty: true }),
                      sidebarChatOrderByDrone[droneId] ?? [],
                      (chatName) => chatName,
                    );
                    const pinnedChatTree = buildSidebarChatTree({
                      droneId,
                      chatNames: chats,
                      groupPaths: sidebarChatGroupPathsByDrone[droneId] ?? [],
                      groupByChat: sidebarChatGroupByChat,
                      nodeOrderByParent: sidebarChatNodeOrderByParent,
                    });
                    const pinnedChatMuteSets = resolveEffectiveSidebarChatMuteSets(
                      pinnedChatTree,
                      mutedChatIdSet,
                    );
                    const hasChatGroups = pinnedChatTree.rootChildIds.some(
                      (nodeId) => pinnedChatTree.nodesById[nodeId]?.kind === 'folder',
                    );
                    const hasOnlyDefaultChat =
                      chats.length === 1 && chats[0] === 'default' && !hasChatGroups;
                    const collapsedChatMuteId = sidebarChatSidebarNodeId(droneId, 'default');
                    const collapsedChatDirectlyMuted =
                      hasOnlyDefaultChat && mutedChatIdSet.has(collapsedChatMuteId);
                    const collapsedChatMuted =
                      hasOnlyDefaultChat &&
                      pinnedChatMuteSets.effectiveMutedChatIdSet.has(collapsedChatMuteId);
                    const hasChatSection = chats.length > 1 || hasChatGroups;
                    const chatSectionExpanded =
                      collapsedDroneSections[sidebarInlineSectionKey(droneId, 'chats')] !== true;
                    const hasActiveChildChat = selectedDrone === droneId && hasChatSection;
                    const defaultChatNodeId = createCanvasChatNodeId(droneId, 'default');
                    const isOptimistic = sidebarOptimisticDroneIdSet.has(droneId);
                    const actionState = droneActionState(droneOperations, droneId);
                    const droneMutationBusy = actionState.busy;
                    const droneProvisioning = isDroneStartingOrSeeding(drone.hubPhase);
                    const pinnedDragDisabled =
                      !pinnedDroneReorderEnabled || isOptimistic;
                    return (
                      <PinnedDroneReorderItem
                        key={`pinned:${droneId}`}
                        droneId={droneId}
                        label={uiDroneName(drone.name)}
                        disabled={pinnedDragDisabled}
                        dropTarget={pinnedDroneDropTarget}
                      >
                        {(dragProps) => (
                          <div data-sidebar-drone-unit="true" className="flex flex-col gap-0.5">
                            <DroneCard
                              drone={drone}
                              density={sidebarDensityMode}
                              displayName={uiDroneName(drone.name)}
                              selected={
                                hasChatSection
                                  ? selectedSidebarNodeId === sidebarDroneNodeId(droneId)
                                  : selectedDroneSet.has(droneId)
                              }
                              highlighted={highlightedDroneIds.has(droneId)}
                              active={
                                selectedDrone === droneId &&
                                ((hasOnlyDefaultChat && activeChatName === 'default') ||
                                  (hasActiveChildChat && !chatSectionExpanded))
                              }
                              activeIndicatorStyle="edge"
                              disclosureExpanded={hasChatSection ? chatSectionExpanded : undefined}
                              disclosureLabel={
                                hasChatSection
                                  ? `${chatSectionExpanded ? 'Collapse' : 'Expand'} chats for ${uiDroneName(drone.name)}`
                                  : undefined
                              }
                              busy={hasOnlyDefaultChat && busyChatNodeIdSet.has(defaultChatNodeId)}
                              approvalRequired={
                                hasOnlyDefaultChat &&
                                (droneChatRequiresApproval(drone, 'default') ||
                                  Boolean(approvalRequiredByChatNodeId[defaultChatNodeId]))
                              }
                              operationLabel={
                                actionState.startingContainer
                                  ? 'Starting'
                                  : actionState.deleting || deleteOperationModeById[droneId]
                                  ? ((deleteOperationModeById[droneId] ?? deleteMode) === 'trash' ? 'Trashing' : 'Deleting')
                                  : undefined
                              }
                              unreadAgentMessage={hasOnlyDefaultChat && unreadAgentMessageByChatNodeId[defaultChatNodeId] === true}
                              statusHint={pinnedDroneRepoLabel(pinnedRepoPath, pinnedRepositoryItem?.label)}
                              pinned
                              muted={collapsedChatMuted}
                              pinBusy={pinningDroneIds.has(droneId)}
                              onTogglePinned={sidebarCapabilities.actions ? () => void setPinned(droneId, false) : undefined}
                              onToggleMuted={
                                sidebarCapabilities.actions
                                  ? (nextMuted) => void runOptimisticMoveSidebar({
                                      kind: 'set-muted',
                                      targetKind: 'drone',
                                      targetId: droneId,
                                      muted: nextMuted,
                                    })
                                  : undefined
                              }
                              collapsedChatMuted={collapsedChatMuted}
                              onUnmuteCollapsedChat={
                                collapsedChatDirectlyMuted
                                  ? () => void runOptimisticMoveSidebar({
                                      kind: 'set-muted',
                                      targetKind: 'chat',
                                      targetId: collapsedChatMuteId,
                                      muted: false,
                                    })
                                  : undefined
                              }
                              onCreateChat={sidebarCapabilities.actions ? () => openDroneChatCreate(drone) : undefined}
                              onCloneChat={
                                sidebarCapabilities.actions && hasOnlyDefaultChat
                                  ? () => void onCloneDroneChat(droneId, 'default')
                                  : undefined
                              }
                              onClone={sidebarCapabilities.actions ? () => onCloneDrone(drone) : undefined}
                              onAddToGroup={
                                sidebarCapabilities.actions && pinnedDroneIsInActiveRepository
                                  ? () => openAddDroneToGroup(drone)
                                  : undefined
                              }
                              onCreateGroup={
                                sidebarCapabilities.actions &&
                                pinnedDroneIsInActiveRepository &&
                                Boolean(sidebarDroneById[droneId])
                                  ? () => openGroupDraftBeforeDrone(drone)
                                  : undefined
                              }
                              onRename={
                                sidebarCapabilities.actions
                                  ? (newName) => onRenameDrone(droneId, newName)
                                  : undefined
                              }
                              inlineRenameRequestKey={
                                inlineRenameDroneRequest?.droneId === droneId
                                  ? inlineRenameDroneRequest.key
                                  : 0
                              }
                              onSetBaseImage={sidebarCapabilities.actions ? () => onSetDroneBaseImage(droneId) : undefined}
                              onDelete={sidebarCapabilities.actions ? () => onDeleteDrone(droneId) : undefined}
                              onErrorClick={onOpenDroneErrorModal}
                              cloneDisabled={
                                isOptimistic ||
                                droneMutationBusy ||
                                String(drone.runtime ?? 'container').trim().toLowerCase() === 'host'
                              }
                              cloneChatBusy={Boolean(cloningChatKeys[`${droneId}:default`])}
                              cloneChatDisabled={
                                isOptimistic ||
                                droneMutationBusy ||
                                droneProvisioning ||
                                (drone.busyChats ?? []).includes('default') ||
                                busyChatNodeIdSet.has(defaultChatNodeId) ||
                                Boolean(cloningChatKeys[`${droneId}:default`])
                              }
                              createChatDisabled={isOptimistic || droneMutationBusy || droneProvisioning}
                              addToGroupDisabled={isOptimistic || movingDroneGroups || droneMutationBusy || droneProvisioning}
                              renameDisabled={droneMutationBusy}
                              renameBusy={actionState.renaming}
                              setBaseImageDisabled={isOptimistic || droneMutationBusy || droneProvisioning}
                              setBaseImageBusy={actionState.settingBaseImage}
                              deleteDisabled={isOptimistic || droneMutationBusy}
                              deleteBusy={actionState.deleting}
                              onClick={(rowOpts) =>
                                hasChatSection
                                  ? selectPinnedDroneContainer(drone, rowOpts)
                                  : selectPinnedDroneCard(drone, rowOpts)
                              }
                              dragNodeRef={dragProps.dragNodeRef}
                              dragAttributes={dragProps.dragAttributes}
                              dragListeners={dragProps.dragListeners}
                              draggable={dragProps.draggable}
                              dragging={dragProps.dragging}
                            />
                            {hasChatSection && chatSectionExpanded ? (
                              <div
                                data-sidebar-guide-selected={hasActiveChildChat ? 'true' : undefined}
                                className={`${pinnedDensityClasses.chatIndent} dh-sidebar-drone-chat-body flex flex-col gap-0.5 border-l`}
                              >
                                <PinnedChatTreeEntries
                                  tree={pinnedChatTree}
                                  nodeIds={pinnedChatTree.rootChildIds}
                                  depth={0}
                                  collapsedSections={collapsedDroneSections}
                                  setCollapsedSections={setCollapsedDroneSections}
                                  mutedGroupIds={pinnedChatMuteSets.effectiveMutedChatGroupIdSet}
                                  renderChat={(chatNode) => {
                                  const chatName = chatNode.chatName;
                                  const active = selectedDrone === droneId && activeChatName === chatName;
                                  const chatNodeId = createCanvasChatNodeId(droneId, chatName);
                                  const chatSidebarId = sidebarChatSidebarNodeId(droneId, chatName);
                                  const chatMuted =
                                    mutedDroneIdSet.has(droneId) ||
                                    pinnedChatMuteSets.effectiveMutedChatIdSet.has(chatSidebarId);
                                  const chatBusy =
                                    (drone.busyChats ?? []).includes(chatName) ||
                                    busyChatNodeIdSet.has(chatNodeId);
                                  const chatUnread =
                                    !active &&
                                    ((drone.unreadChats ?? []).includes(chatName) ||
                                      unreadAgentMessageByChatNodeId[chatNodeId] === true);
                                  const chatState = sidebarChatDisplayState(
                                    drone,
                                    chatBusy,
                                    droneChatRequiresApproval(drone, chatName) ||
                                      Boolean(approvalRequiredByChatNodeId[chatNodeId]),
                                    (drone.queuedChats ?? []).includes(chatName),
                                  );
                                  const chatStateLabel = sidebarDroneStateLabel(chatState, chatUnread);
                                  return (
                                    <button
                                      key={`${droneId}:${chatName}`}
                                      type="button"
                                      className={`relative flex items-center gap-1 rounded border text-left transition-colors ${pinnedDensityClasses.chatRow} ${sidebarChatRowTone({ active })}`}
                                      onClick={() => selectPinnedDroneChat(drone, chatName)}
                                      onContextMenu={(event) => {
                                        if (!sidebarCapabilities.actions) return;
                                        event.preventDefault();
                                        setPinnedChatContextMenu({
                                          droneId,
                                          chatName,
                                          x: event.clientX,
                                          y: event.clientY,
                                        });
                                      }}
                                      aria-label={`${uiDroneName(drone.name)} / ${chatName}`}
                                      aria-current={active ? 'page' : undefined}
                                    >
                                      <span
                                        className={sidebarChatStateClass}
                                        title={chatMuted ? 'Muted' : chatStateLabel}
                                        role="img"
                                        aria-label={chatMuted ? 'Muted' : chatStateLabel}
                                      >
                                        {chatMuted ? (
                                          <SidebarMutedStatusIndicator />
                                        ) : (
                                          <SidebarItemStateIndicator
                                            state={chatState}
                                            unread={chatUnread}
                                            showReadyAnchor
                                            emphasized={active}
                                          />
                                        )}
                                      </span>
                                      <span className={sidebarChatLabelClass}>{chatName}</span>
                                      <DetachedChatIndicator droneId={drone.id} chatName={chatName} />
                                      {drone.draftChats?.[chatName] === true ? (
                                        <span className="ml-auto flex-shrink-0 text-8 font-[var(--weight-semibold)] uppercase text-[var(--accent)]">
                                          Draft
                                        </span>
                                      ) : null}
                                    </button>
                                  );
                                  }}
                                />
                              </div>
                            ) : null}
                          </div>
                        )}
                      </PinnedDroneReorderItem>
                    );
                  })}
                </div>
                ) : null}
                </section>
              ) : null}
            </PinnedSidebarPlacementSlot>
            {sidebarCapabilities.headerActions &&
            !isRepoGroupingMode &&
            !repositoryOverviewOpen &&
            activeRepositoryNavigationItem ? (
              <div
                data-sidebar-active-repository-header="true"
                className={`group/active-repository sticky top-0 z-20 -mx-1 mb-2 flex h-10 w-[calc(100%+0.5rem)] flex-shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--sidebar-bg)] pr-1.5 transition-colors ${
                  pinnedSidebarPlacement === 'top' && globalPinnedDrones.length > 0
                    ? 'border-t'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={openRepositoryOverview}
                  className="flex h-10 min-w-0 flex-1 items-center gap-1.5 px-2 text-left"
                  title="Back to repositories"
                  aria-label="Back to repositories"
                >
                  <span className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center text-[var(--sidebar-action-fg)] transition-colors group-hover/active-repository:text-[var(--fg)] group-focus-within/active-repository:text-[var(--fg)]">
                    <IconChevronLeft className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui font-[var(--weight-strong)] text-[var(--fg)]">
                      {activeRepositoryNavigationItem.label}
                    </span>
                  </span>
                  <span className="inline-flex flex-shrink-0 items-center gap-1.5 text-caption leading-none tabular-nums">
                    {activeRepositoryNavigationItem.stateSummary.approval > 0 ? (
                      <SidebarRepositoryStateCount
                        count={activeRepositoryNavigationItem.stateSummary.approval}
                        indicator={<SidebarApprovalStatusIndicator />}
                        label="awaiting approval"
                        toneClassName="text-[var(--yellow)]"
                      />
                    ) : null}
                    {activeRepositoryNavigationItem.stateSummary.unread > 0 ? (
                      <SidebarRepositoryStateCount
                        count={activeRepositoryNavigationItem.stateSummary.unread}
                        indicator={<SidebarItemStateIndicator state="idle" unread />}
                        label="unread"
                        toneClassName="text-[var(--green)]"
                      />
                    ) : null}
                    {activeRepositoryNavigationItem.stateSummary.working > 0 ? (
                      <SidebarRepositoryStateCount
                        count={activeRepositoryNavigationItem.stateSummary.working}
                        indicator={<SidebarWorkingStatusIndicator />}
                        label="working"
                        toneClassName="text-[var(--yellow)]"
                      />
                    ) : null}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={openGroupDraft}
                  disabled={!sidebarCapabilities.actions}
                  data-sidebar-create-group="true"
                  className="group/create-group inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[.25rem] text-[var(--muted)] transition-colors hover:bg-[var(--sidebar-create-hover-bg)] hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-muted)] disabled:cursor-not-allowed disabled:opacity-40"
                  title="Create group (E)"
                  aria-label="Create group"
                >
                  <span className="relative inline-flex h-4 w-4 items-center justify-center opacity-70 transition-opacity group-hover/create-group:opacity-100 group-focus-visible/create-group:opacity-100">
                    <IconFolderOutline className="h-4 w-4" />
                    <IconPlus className="absolute -bottom-1 -right-1 h-2.5 w-2.5 rounded-full bg-[var(--sidebar-bg)]" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={openDraftDroneFromSidebarSelection}
                  disabled={!sidebarCapabilities.createDrones}
                  className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[.25rem] text-[var(--muted)] transition-colors hover:bg-[var(--sidebar-create-hover-bg)] hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-muted)] disabled:cursor-not-allowed disabled:opacity-40"
                  title={`Create drone in ${activeRepositoryNavigationItem.label}`}
                  aria-label={`Create drone in ${activeRepositoryNavigationItem.label}`}
                >
                  <IconPlus className="h-4 w-4" />
                </button>
              </div>
            ) : null}
            {sidebarCapabilities.headerActions && repositoryOverviewOpen && !isRepoGroupingMode ? (
              <div className="flex flex-col py-1 pb-6">
                {repositoryNavigationItems.map((item) => {
                  const containsSelectedDrone = Boolean(selectedDrone) && item.repoPath === selectedDroneRepoPath;
                  const isUngrouped = !item.repoPath;
                  return (
                    <React.Fragment key={item.id}>
                      <div
                        className={`dh-sidebar-row-interactive group/repository-row relative flex min-h-12 w-full items-center rounded-[var(--sidebar-row-radius)] transition-colors ${
                          containsSelectedDrone ? 'dh-sidebar-row-selected' : ''
                        }`}
                      >
                        {containsSelectedDrone ? <span className={sidebarSelectionEdgeClass} /> : null}
                        <button
                          type="button"
                          onClick={() => openRepositoryNavigationItem(item)}
                          className="flex min-h-12 min-w-0 flex-1 items-start gap-2 px-1.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]"
                          title={item.repoPath || item.label}
                          aria-label={`Open ${item.label} repository`}
                        >
                          <span
                            className={`inline-flex h-5 w-5 flex-shrink-0 items-center justify-center ${
                              containsSelectedDrone
                                ? 'text-[var(--accent)]'
                                : isUngrouped
                                  ? 'text-[var(--sidebar-meta-fg)]'
                                  : 'text-[var(--sidebar-action-fg)]'
                            }`}
                          >
                            {isUngrouped ? (
                              <IconFolderOutline className="h-3.5 w-3.5" />
                            ) : (
                              <IconFolderGit className="h-3.5 w-3.5" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={`block truncate text-13 group-hover/repository-row:text-[var(--fg)] ${
                              containsSelectedDrone
                                ? 'font-semibold text-[var(--fg)]'
                                : isUngrouped
                                  ? 'font-medium text-[var(--fg-secondary)]'
                                  : 'font-semibold text-[var(--sidebar-heading-fg)]'
                            }`}>
                              {item.label}
                            </span>
                            <span
                              className="mt-0.5 block truncate text-caption font-normal text-[var(--sidebar-meta-fg)] opacity-70"
                              title={item.repoPath || 'Drones without a repository'}
                            >
                              {item.repoPath || 'Drones without a repository'}
                            </span>
                          </span>
                        </button>
                        <div className="relative mr-0.5 h-7 w-7 flex-shrink-0">
                          <span className="pointer-events-none absolute inset-0 inline-flex items-center justify-end gap-1.5 whitespace-nowrap pr-2 text-caption leading-none tabular-nums transition-opacity duration-150 group-hover/repository-row:opacity-0 group-focus-within/repository-row:opacity-0">
                            {item.stateSummary.approval > 0 ? (
                              <SidebarRepositoryStateCount
                                count={item.stateSummary.approval}
                                indicator={<SidebarApprovalStatusIndicator />}
                                label="awaiting approval"
                                toneClassName="text-[var(--yellow)]"
                              />
                            ) : null}
                            {item.stateSummary.unread > 0 ? (
                              <SidebarRepositoryStateCount
                                count={item.stateSummary.unread}
                                indicator={<SidebarItemStateIndicator state="idle" unread />}
                                label="unread"
                                toneClassName="text-[var(--green)]"
                              />
                            ) : null}
                            {item.stateSummary.working > 0 ? (
                              <SidebarRepositoryStateCount
                                count={item.stateSummary.working}
                                indicator={<SidebarWorkingStatusIndicator />}
                                label="working"
                                toneClassName="text-[var(--yellow)]"
                              />
                            ) : null}
                          </span>
                          <button
                            type="button"
                            onClick={() => createDroneInRepository(item)}
                            disabled={!sidebarCapabilities.createDrones}
                            className="absolute inset-0 inline-flex items-center justify-center rounded-[.25rem] text-[var(--muted)] opacity-0 transition-[color,background-color,opacity] duration-150 hover:bg-[var(--sidebar-create-hover-bg)] hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-muted)] group-hover/repository-row:opacity-100 group-focus-within/repository-row:opacity-100 disabled:cursor-not-allowed disabled:opacity-0"
                            title={`Create drone in ${item.label}`}
                            aria-label={`Create drone in ${item.label}`}
                          >
                            <IconPlus className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                      {isUngrouped ? (
                        <div aria-hidden="true" className="mx-1.5 h-px bg-[var(--border-subtle)]" />
                      ) : null}
                    </React.Fragment>
                  );
                })}
              </div>
            ) : useReadOnlySidebarBranch && readOnlyMode === 'static-tree' ? (
              <StaticReadOnlySidebarTree
                nodeTree={staticReadOnlyNodeTree}
                sidebarDensityMode={sidebarDensityMode}
                droneById={sidebarDroneById}
                sidebarChatOrderByDrone={sidebarChatOrderByDrone}
                selectedDrone={selectedDrone}
                selectedDroneSet={selectedDroneSet}
                highlightedDroneIds={highlightedDroneIds}
                activeChatName={activeChatName}
                selectedSidebarNodeId={selectedSidebarNodeId}
                busyChatNodeIdSet={busyChatNodeIdSet}
                unreadAgentMessageByChatNodeId={unreadAgentMessageByChatNodeId}
                disabledDroneReasonById={readOnlyDisabledDroneReasonById}
                droneStatusHintById={readOnlyDroneStatusHintById}
                collapsedDroneSections={collapsedDroneSections}
                collapsedGroups={collapsedGroups}
                uiDroneName={uiDroneName}
                onSelectDroneCard={onSelectDroneCard}
                onSelectDroneContainer={selectGroupedDroneContainer}
                onSelectDroneChat={onSelectDroneChat}
                onToggleDroneSection={toggleDroneSection}
                onToggleGroupCollapsed={onToggleGroupCollapsed}
              />
            ) : useReadOnlySidebarBranch ? (
              <ReadOnlySidebarGroups
                sidebarGroups={renderSidebarGroups}
                sidebarDensityMode={sidebarDensityMode}
                selectedDrone={selectedDrone}
                selectedDroneSet={selectedDroneSet}
                highlightedDroneIds={highlightedDroneIds}
                activeChatName={activeChatName}
                selectedSidebarNodeId={selectedSidebarNodeId}
                collapsedDroneSections={collapsedDroneSections}
                collapsedGroups={collapsedGroups}
                uiDroneName={uiDroneName}
                onSelectDroneCard={onSelectDroneCard}
                onSelectDroneContainer={selectGroupedDroneContainer}
                onSelectDroneChat={onSelectDroneChat}
                onToggleDroneSection={toggleDroneSection}
                onToggleGroupCollapsed={onToggleGroupCollapsed}
              />
            ) : (
              <>
                <div className="flex flex-col gap-0">
                  <>
                    <GroupedSidebarTree
                      sidebarGroups={
                        sidebarCapabilities.headerActions && !isRepoGroupingMode && activeRepositoryModel
                          ? activeRepositoryModel.groups
                          : renderSidebarGroups
                      }
                      nodeTreeOverride={
                        sidebarCapabilities.headerActions
                          ? isRepoGroupingMode
                            ? staticReadOnlyNodeTree
                            : activeRepositoryModel?.nodeTree
                          : null
                      }
                      displayRootNodeId={
                        sidebarCapabilities.headerActions && !isRepoGroupingMode
                          ? activeRepositoryRootNodeId
                          : null
                      }
                      sidebarGroupCreatedAtByName={sidebarGroupCreatedAtByName}
                      sidebarDensityMode={sidebarDensityMode}
                      sidebarFolderTree={
                        sidebarCapabilities.headerActions && !isRepoGroupingMode && activeRepositoryFolderTree
                          ? activeRepositoryFolderTree
                          : sidebarFolderTree
                      }
                      sidebarGroupOrder={sidebarGroupOrder}
                      sidebarDndEnabled={sidebarDndEnabled}
                      repoScopedGroupPathsByRepoGroup={visibleRepoScopedGroupPathsByRepoGroup}
                      sidebarDroneOrderByGroup={sidebarDroneOrderByGroup}
                      sidebarNodeOrderByParent={sidebarNodeOrderByParent}
                      sidebarChatOrderByDrone={sidebarChatOrderByDrone}
                      onMoveSidebar={runOptimisticMoveSidebar}
                      droneById={sidebarDroneById}
                      selectedDroneIds={selectedDroneIds}
                      selectedDroneSet={selectedDroneSet}
                      highlightedDroneIds={highlightedDroneIds}
                      selectedDrone={selectedDrone}
                      activeChatName={activeChatName}
                      selectedSidebarNodeId={selectedSidebarNodeId}
                      selectedFolderPath={selectedFolderPath}
                      setSelectedSidebarNodeId={setSelectedSidebarNodeId}
                      onSelectFolder={handleGroupedSelectFolderWithDrones}
                      onSelectDroneCard={handleGroupedSelectDroneCard}
                      onSelectDroneContainer={selectGroupedDroneContainer}
                      onSelectDroneChat={handleGroupedSelectDroneChat}
                      onMoveDronesToGroup={runOptimisticMoveDronesToGroup}
                      onRenameGroup={runOptimisticRenameGroup}
                      onToggleGroupCollapsed={onToggleGroupCollapsed}
                      collapsedDroneSections={collapsedDroneSections}
                      setCollapsedDroneSections={setCollapsedDroneSections}
                      onToggleDroneSection={toggleDroneSection}
                      collapsedGroups={collapsedGroups}
                      setCollapsedGroups={setCollapsedGroups}
                      deletingGroups={deletingGroups}
                      renamingGroups={renamingGroups}
                      hiddenSidebarGroupTokenSet={hiddenSidebarGroupTokenSet}
                      selectedGroupMultiChat={selectedGroupMultiChat}
                      onOpenFolderCreate={openFolderCreate}
                      onOpenDraftDrone={onOpenDraftChatComposer}
                      onStartRenameFolder={startRenameFolder}
                      onFolderEditorValueChange={updateFolderEditorValue}
                      onSubmitFolderEditor={submitFolderEditor}
                      onBlurFolderEditor={blurFolderEditor}
                      onCancelFolderEditor={closeFolderEditor}
                      folderEditor={folderEditor}
                      folderEditorInputRef={folderEditorInputRef}
                      onOpenGroupMultiChat={onOpenGroupMultiChat}
                      onDeleteGroup={handleDeleteGroup}
                      onDeleteDronesInGroup={onDeleteDronesInGroup}
                      busyChatNodeIdSet={busyChatNodeIdSet}
                      approvalRequiredByChatNodeId={approvalRequiredByChatNodeId}
                      unreadAgentMessageByChatNodeId={unreadAgentMessageByChatNodeId}
                      droneOperations={droneOperations}
                      deleteOperationModeById={deleteOperationModeById}
                      deleteMode={deleteMode}
                      movingDroneGroups={movingDroneGroups}
                      sidebarOptimisticDroneIdSet={sidebarOptimisticDroneIdSet}
                      uiDroneName={uiDroneName}
                      onDeleteDroneChat={onDeleteDroneChat}
                      onCloneDrone={onCloneDrone}
                      onAddDroneToGroup={openAddDroneToGroup}
                      onCreateGroupBeforeDrone={openGroupDraftBeforeDrone}
                      onCreateDroneChat={onCreateDroneChat}
                      onCloneDroneChat={onCloneDroneChat}
                      cloningChatKeys={cloningChatKeys}
                      onRenameDroneChat={onRenameDroneChat}
                      chatEditor={chatEditor}
                      chatEditorInputRef={chatEditorInputRef}
                      onOpenCreateDroneChat={openDroneChatCreate}
                      onStartRenameDroneChat={startRenameDroneChat}
                      onChatEditorValueChange={updateChatEditorValue}
                      onChatEditorCreateAsDraftChange={updateChatEditorCreateAsDraft}
                      onSubmitChatEditor={submitChatEditor}
                      onBlurChatEditor={blurChatEditor}
                      onCancelChatEditor={closeChatEditor}
                      onRenameDrone={onRenameDrone}
                      inlineRenameDroneRequest={inlineRenameDroneRequest}
                      onSetDroneBaseImage={onSetDroneBaseImage}
                      onStartDroneContainer={onStartDroneContainer}
                      pinnedDroneIdSet={pinnedDroneIdSet}
                      pinningDroneIds={pinningDroneIds}
                      onSetDronePinned={setPinned}
                      onDeleteDrone={onDeleteDrone}
                      onOpenDroneErrorModal={onOpenDroneErrorModal}
                      onPrepareDroneDragStart={handleGroupedPrepareDroneDragStart}
                      onReparentDronesToParent={runOptimisticReparentDronesToParent}
                      actionsEnabled={sidebarCapabilities.actions}
                      repositoryRootView={sidebarCapabilities.headerActions && isRepoGroupingMode}
                    />
                  </>
                  {sidebarCapabilities.dragAndDrop &&
                    !isRepoGroupingMode &&
                    !sidebarHasUngroupedGroup &&
                    showExternalMoveTargets && (
                      <div
                        ref={setUngroupedDropNodeRef}
                        className={`rounded-[var(--radius-medium)] border border-dashed px-3 py-2 text-10 font-[var(--weight-semibold)] tracking-wide uppercase transition-colors ${
                          dragOverUngrouped
                            ? 'border-[var(--accent-muted)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] text-[var(--muted-dim)]'
                        }`}
                        style={{ fontFamily: 'var(--display)' }}
                      >
                        Drop here to move to Ungrouped
                      </div>
                    )}
                </div>
              </>
            )}
          </div>
          </div>
          </div>
        </div>

        {pinnedSidebarPlacement === 'bottom' ? (
          <div
            ref={setPinnedSidebarBottomTarget}
            data-sidebar-pinned-bottom-slot="true"
            style={navigationItemScaleStyle}
            className="flex-shrink-0 px-2 [--sidebar-selection-edge-offset:-0.5rem]"
          />
        ) : null}

        <FileDictationSidebarIndicator />

        {liveDictation?.error ? (
          <UiPanelStatusStrip tone="danger" className="mx-2 mb-2 rounded border">
            {liveDictation.error}
          </UiPanelStatusStrip>
        ) : null}

        {sidebarCapabilities.repoFooter ? <AgentLimitBars /> : null}

        {liveDictation ||
        sidebarCapabilities.repoFooter ||
        sidebarCapabilities.sidebarOptions ||
        sidebarCapabilities.collapseControl ? (
          <UiPanelToolbar
            aria-label="Sidebar footer"
            className="border-b-0 border-t border-[var(--border)] bg-[var(--surface-inset)] px-2.5 py-1.5"
          >
            {sidebarCapabilities.repoFooter ? (
              <UiToolbarButton
                onClick={onOpenReposModal}
                leadingIcon={<IconFolderGit className="h-3 w-3 text-[var(--accent)] opacity-80" />}
                className="min-w-0 flex-1 justify-start"
                title={`Manage repositories (${repos.length})`}
                aria-label="Manage repositories"
              >
                Repositories {repositoryNavigationItems.length || ''}
              </UiToolbarButton>
            ) : null}
            {liveDictation ? (
              <UiToolbarIconButton
                onClick={() => void liveDictation.toggle()}
                label={liveDictationLabel}
                title={liveDictationLabel}
                icon={<LiveDictationIcon active={liveDictationActive} />}
                tone={liveDictationActive ? 'danger' : 'accent'}
                pressed={liveDictationActive}
                disabled={liveDictationActionDisabled}
              />
            ) : null}
            {sidebarCapabilities.sidebarOptions ? (
              <UiActionMenu
                label="Sidebar options"
                icon={<IconMore className="opacity-85" />}
                entries={sidebarOptionsEntries}
                portal={false}
                onSelect={(id) => {
                  if (id === 'dock-side') toggleSidebarDockSide();
                  else if (id === 'recent') setShowRecentDronesOnly((prev) => !prev);
                  else if (id === 'repository-groups') {
                    closeFolderEditor();
                    setSidebarGroupingMode(isRepoGroupingMode ? 'groups' : 'repos');
                    openRepositoryOverview();
                  }
                  else if (id === 'auto-minimize') setSidebarAutoMinimize((prev) => !prev);
                }}
                panelClassName="w-[240px]"
              />
            ) : null}
            {sidebarCapabilities.repoFooter ? (
              <UiToolbarIconButton
                onClick={() => useEntityWindow.getState().show()}
                label="Open the entity test bench"
                icon={<IconEntity className="opacity-70" />}
              />
            ) : null}
            {sidebarCapabilities.repoFooter ? (
              <UiToolbarIconButton
                onClick={() => setSharedWorkspaceLayout((prev) => !prev)}
                label={sharedWorkspaceLayout
                  ? 'Using one layout for every drone. Click to give each drone its own layout again'
                  : 'Use one layout for every drone'}
                icon={<IconSharedLayout className="opacity-70" />}
                tone="accent"
                pressed={sharedWorkspaceLayout}
              />
            ) : null}
            {sidebarCapabilities.repoFooter ? (
              <UiToolbarIconButton
                onClick={() => setAppView('settings')}
                label="Open settings"
                icon={<IconSettings className="opacity-70" />}
                tone="accent"
                pressed={settingsViewActive}
              />
            ) : null}
            {sidebarCapabilities.collapseControl ? (
              <UiToolbarIconButton
                onClick={collapseSidebarWithGuard}
                label="Collapse sidebar"
                icon={<IconSidebarCollapse className={sidebarDirectionalIconClass} />}
              />
            ) : null}
          </UiPanelToolbar>
        ) : null}
      </aside>

      {addToGroupTarget ? (
        <AddDroneToGroupDialog
          target={addToGroupTarget}
          groups={addToGroupOptions}
          onCreateGroupAndMove={runOptimisticCreateGroupAndMove}
          onMoveToGroup={runOptimisticMoveDronesToGroup}
          onClose={() => setAddToGroupTarget(null)}
        />
      ) : null}

      {pinnedChatContextMenu ? (
        <SidebarContextMenu
          x={pinnedChatContextMenu.x}
          y={pinnedChatContextMenu.y}
          label={`Actions for ${pinnedChatContextMenu.chatName}`}
          items={[
            ...detachChatMenuItems(pinnedChatContextMenu.droneId, pinnedChatContextMenu.chatName),
            {
              id: 'mute',
              label: mutedChatIdSet.has(
                sidebarChatSidebarNodeId(
                  pinnedChatContextMenu.droneId,
                  pinnedChatContextMenu.chatName,
                ),
              )
                ? 'Unmute chat'
                : 'Mute chat',
              icon: <SidebarMutedStatusIndicator className="h-3.5 w-3.5" />,
              onSelect: () => {
                const targetId = sidebarChatSidebarNodeId(
                  pinnedChatContextMenu.droneId,
                  pinnedChatContextMenu.chatName,
                );
                void runOptimisticMoveSidebar({
                  kind: 'set-muted',
                  targetKind: 'chat',
                  targetId,
                  muted: !mutedChatIdSet.has(targetId),
                });
              },
            },
            {
              id: 'clone-chat',
              label: 'Clone chat',
              separatorBefore: true,
              icon: cloningChatKeys[
                `${pinnedChatContextMenu.droneId}:${pinnedChatContextMenu.chatName}`
              ] ? (
                <IconSpinner className="h-3.5 w-3.5" />
              ) : (
                <IconClone className="h-3.5 w-3.5 text-[var(--accent)]" />
              ),
              disabled: (() => {
                const drone = sidebarDroneById[pinnedChatContextMenu.droneId];
                const chatNodeId = createCanvasChatNodeId(
                  pinnedChatContextMenu.droneId,
                  pinnedChatContextMenu.chatName,
                );
                return (
                  !drone ||
                  Boolean(
                    cloningChatKeys[
                      `${pinnedChatContextMenu.droneId}:${pinnedChatContextMenu.chatName}`
                    ],
                  ) ||
                  (drone.busyChats ?? []).includes(pinnedChatContextMenu.chatName) ||
                  busyChatNodeIdSet.has(chatNodeId) ||
                  droneActionState(droneOperations, pinnedChatContextMenu.droneId).busy ||
                  isDroneStartingOrSeeding(drone.hubPhase)
                );
              })(),
              onSelect: () =>
                void onCloneDroneChat(
                  pinnedChatContextMenu.droneId,
                  pinnedChatContextMenu.chatName,
                ),
            },
            {
              id: 'chat-workspaces',
              label: 'Workspaces',
              icon: <IconFolderOutline className="h-3.5 w-3.5 text-[var(--muted)]" />,
              onSelect: () =>
                openChatWorkspaces({
                  droneId: pinnedChatContextMenu.droneId,
                  chatName: pinnedChatContextMenu.chatName,
                  ...(sidebarDroneById[pinnedChatContextMenu.droneId]
                    ? { droneLabel: uiDroneName(sidebarDroneById[pinnedChatContextMenu.droneId].name) }
                    : {}),
                }),
            },
          ]}
          onClose={() => setPinnedChatContextMenu(null)}
        />
      ) : null}

      <div
        data-drone-sidebar-root="true"
        data-drone-sidebar-shell="rail"
        data-sidebar-dock-side={sidebarDockSide}
        data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
        className={`flex-shrink-0 bg-[var(--panel-alt)] ${collapsedRailBorderClass} flex flex-col items-center pt-3 gap-2 overflow-hidden transition-[width,opacity,border-color] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          sidebarCollapsed
            ? 'opacity-100 border-[var(--border)]'
            : 'opacity-0 border-transparent pointer-events-none'
        }`}
        style={{ width: sidebarCollapsed ? SIDEBAR_COLLAPSED_RAIL_WIDTH_PX : 0 }}
        onPointerEnter={onCollapsedRailPointerEnter}
        onPointerLeave={onCollapsedRailPointerLeave}
        aria-hidden={!sidebarCollapsed}
      >
        <UiToolbarIconButton
          onClick={() => setSidebarCollapsed(false)}
          label="Expand sidebar"
          icon={<IconSidebarExpand className={sidebarDirectionalIconClass} />}
          tone="accent"
          disabled={!collapsedRailInteractive}
          tabIndex={collapsedRailInteractive ? 0 : -1}
        />
        <FileDictationSidebarRailButton
          onExpand={() => setSidebarCollapsed(false)}
          disabled={!collapsedRailInteractive}
          tabIndex={collapsedRailInteractive ? 0 : -1}
        />
        {liveDictation ? (
          <UiToolbarIconButton
            onClick={() => void liveDictation.toggle()}
            label={liveDictationLabel}
            title={liveDictationLabel}
            icon={<LiveDictationIcon active={liveDictationActive} />}
            tone={liveDictationActive ? 'danger' : 'accent'}
            pressed={liveDictationActive}
            disabled={!collapsedRailInteractive || liveDictationActionDisabled}
            tabIndex={collapsedRailInteractive ? 0 : -1}
          />
        ) : null}
        {sidebarCapabilities.collapsedRailActions && sidebarCapabilities.createDrones ? (
          <UiToolbarIconButton
            onClick={() => {
              setSidebarCollapsed(false);
              openDraftDroneFromSidebarSelection();
            }}
            label="Create drone"
            icon={<IconPlus className="opacity-80" />}
            tone="accent"
            disabled={!collapsedRailInteractive}
            tabIndex={collapsedRailInteractive ? 0 : -1}
          />
        ) : null}
        {sidebarCapabilities.collapsedRailActions &&
        sidebarCapabilities.actions &&
        !repositoryOverviewOpen &&
        !isRepoGroupingMode ? (
          <UiToolbarIconButton
            onClick={() => {
              setSidebarCollapsed(false);
              openGroupDraft();
            }}
            label="Create group"
            icon={<IconFolder className="opacity-80" />}
            tone="accent"
            title="Create group (E)"
            disabled={!collapsedRailInteractive}
            tabIndex={collapsedRailInteractive ? 0 : -1}
          />
        ) : null}
        {sidebarCapabilities.collapsedRailActions && sidebarCapabilities.headerActions ? (
          <UiToolbarIconButton
            onClick={() => {
              setAppView('settings');
            }}
            label="Open settings"
            icon={<IconSettings className="opacity-80" />}
            tone="accent"
            pressed={settingsViewActive}
            disabled={!collapsedRailInteractive}
            tabIndex={collapsedRailInteractive ? 0 : -1}
          />
        ) : null}
      </div>
    </>
  );
}
