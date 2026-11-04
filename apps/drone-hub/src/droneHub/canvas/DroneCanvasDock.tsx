import type { ChatModelOverrides } from '../chat/selected-chat-model-overrides';
import { chatPathRef } from '../app/chat-identity';
import type { ChatSendPayload, ChatSendContext } from '../chat/ChatInput';
import { useOptionalActiveComposer } from '../chat/ActiveComposerContext';
import { useLiveDictation } from '../chat/LiveDictationContext';
import type { CanvasSendPrompt, CanvasDraftCreation } from './canvas-messaging';
import React from 'react';
import { createFrameBatch } from './frame-batch';
import { canvasPerf } from './canvas-perf';
import { flushSync } from 'react-dom';
import '@xyflow/react/dist/style.css';
import { useDndMonitor, useDroppable, type DragEndEvent, type DragMoveEvent, type DragOverEvent } from '@dnd-kit/core';
import { useShallow } from 'zustand/react/shallow';
import type { ChatAgentConfig } from '../../domain';
import {
  UiMenuSelect,
  type UiMenuSelectEntry,
  UiPanel,
  UiPanelBody,
  UiPanelToolbar,
  UiToolbarButton,
  UiToolbarIconButton,
  UiToolbarInput,
} from '../../ui/components';
import type { DroneSummary } from '../types';
import { selectSidebarChatNodes } from '../app/sidebar-chat-selection';
import { chatClipboardHasContent, pastableClipboard, useChatClipboardStore } from '../app/chat-clipboard-store';
import { markChatsDeleted, pruneDeletedChatsOfDrone, useChatDeletionStore } from '../app/chat-deletion-store';
import {
  composerReferencesFromNodeIds,
  mergeComposerReferences,
  type ComposerReference,
} from '../chat/composer-references';
import { IconTune } from '../app/icons';
import {
  DETAILED_CARD_HEIGHT_PX,
  DETAILED_CARD_SPREAD,
  DETAILED_CARD_WIDTH_PX,
  detailedCardWidthPx,
  combineDetailedCards,
  costText,
  deriveDetailedCard,
  type DetailedCard,
} from './detailed-card-model';
import { useCanvasChatActivity } from './use-canvas-chat-activity';
import { ChatStepsControl } from './ChatStepsControl';
import { DraftTargetSelect, useCanvasModelPicker, type DraftTargetDrone } from './CanvasDraftControls';
import { canvasSettingsForAgent, type CanvasNewCardSettings } from './canvas-new-card-settings';
import { rememberAgentModelPick, rememberedAgentModelPick } from '../app/agent-model-picks';
import { agentAccessChoiceGroups, agentAccessSupport } from '../app/agent-access-choice-groups';
import { ChatComposerRuntimePicker } from '../chat/ChatComposerRuntimePicker';
import { requestJson } from '../http';
import { chatRuntimeCacheKey, readChatRuntimeSnapshot, writeChatRuntimeCache } from '../app/chat-runtime-cache';
import { newChatConfigurationForAgent } from '../app/new-chat-creation';
import type { DroneDeleteMode } from '../app/settings-types';
import {
  BUILTIN_AGENT_OPTIONS,
  DRONE_CHAT_DND_MIME,
  createCanvasChatNodeId,
  createCanvasDroneNodeId,
  parseCanvasChatNodeId,
  parseCanvasDroneNodeId,
} from '../app/app-config';
import {
  dispatchCanvasAssignmentPreview,
  resolveFleetAssignmentTargetFromPoint,
} from '../app/fleet-assignment-events';
import {
  draggedCanvasNodeIdsFromData,
  parseDroneHubDragData,
  useDroneHubActiveDrag,
} from '../app/drone-hub-dnd';
import { isShortcutMatch } from '../app/shortcuts';
import { repoPathLabel } from '../app/repo-path-label';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { CanvasMessageBar } from './CanvasMessageBar';
import {
  collectUniqueChatTargets,
  parseDraggedChatPayload,
  sortChatNodeIdsForDestructiveDelete,
} from './chat-node-utils';
import {
  collectCloneableChatsFromCanvasSelection,
  collectCloneableDroneIdsFromCanvasSelection,
  collectCloneSourceNodeIdByDroneId,
  planCanvasPastePositions,
  runWithConcurrency,
} from './clone-shortcuts';
import {
  DRAFT_CANVAS_NODE_PREFIX,
  getCanvasBoardActions,
  isCanvasDraftNodeId,
  organizedBoardKey,
  groupBoardKey,
  selectCanvasBoard,
  topicBoardKey,
  useCanvasBoardNodeMeta,
  useDroneCanvasStore,
} from './use-drone-canvas-store';
import { changeCanvasTopics, subscribeCanvasTopics, useCanvasTopicsStore, type CanvasTopic, type CanvasTopicItem } from './canvas-topics-store';
import {
  addItems,
  canvasTopicItemKey,
  groupKeyOf,
  leaveMissingTopic,
  migrateLegacyTopics,
  parseGroupKey,
  pruneMissingTopicBoards,
  parseTopicItemNodeId,
  removeItems,
  setTopicChatDrone,
  setTopicRepoPath,
  topicItemNodeId,
  forgetInTopics,
  changeRequestItemLabel,
  type CanvasGroupRef,
} from './topic-items';
import { buildTopicBoard, planTopicBoardRemoval, topicItemsFromDrag } from './topic-board';
import { CanvasItemCard, type CanvasOtherItem } from './CanvasItemCard';
import { canvasItemsFromDrop, hasCanvasItemDragData } from './canvas-drop-payloads';
import { CanvasTopicBreadcrumbs } from './CanvasTopicBreadcrumbs';
import { currentCanvasPlace, goBackToCanvasPlace, goToCanvasPlace, stepCanvasHistory, type CanvasPlace } from './canvas-history';
import { copiedCanvasItems, copyCanvasItems } from './canvas-item-clipboard';
import {
  baseName,
  checkWorktreeRemoval,
  chatsOutOfGroupIntents,
  createFile,
  createWorktree,
  deleteDroneGroup,
  duplicateFile,
  listFolder,
  listWorktrees,
  moveDroneGroupUp,
  moveDronesToGroup,
  openInWorkspace,
  parentOf,
  removeFiles,
  removeWorktree,
  renameFile,
  renameWorktreeBranch,
  revealInExplorer,
  showWorktreeInChanges,
  workspaceHasTrash,
  workspaceOf,
} from './canvas-item-actions';
import { CanvasCreateDialog, CANVAS_CREATE_LABEL, type CanvasCreateKind, type CanvasCreateValues } from './CanvasCreateDialog';
import { confirmDialog } from '../../ui/AppConfirmDialog';
import { createWorkspace, removeWorkspace } from '../workspaces/workspaces-client';
import { browsableWorkspacesForLinks, ownWorkspaceOf } from '../workspaces/workspace-links';
import type { BrowsableWorkspace } from '../workspaces/workspaces-client';
import { droneHomePath } from '../app/helpers';
import { contextMenuItemBaseClass, contextMenuPanelBaseClass, contextMenuSeparatorClass } from '../../ui/dropdown';
import { createPortal } from 'react-dom';
import { sidebarGroupParentPath } from '@drone/hub-model/sidebar';
import {
  layoutOrganizedBoard,
  organizedCardsWith,
  organizedDropAt,
  organizedDropLine,
  type OrganizedDrop,
  sideChatSquaresWidthPx,
  type OrganizedLayout,
} from './organized-board-layout';
import { buildSidebarChatTree, flattenSidebarChatTreeChatNodeIds, orderSidebarEntries, type SidebarMoveIntent } from '@drone/hub-model/sidebar';
import { organizedChatMoveIntent } from './organized-board-reorder';
import { foldChats, moveFoldedChat, resolveFolds, squaresLeading, unfoldChat, type FoldSquare } from './organized-board-folds';
import { normalizedDroneChats } from '../app/chat-node-helpers';
import {
  OPTIMISTIC_MEMBER_TTL_MS,
  buildDroneBoardMembers,
  planDroneBoardPlacements,
  planTopicBoardPlacements,
  type DroneBoardMember,
} from './drone-board';
import { CanvasTopicSwitcher } from './CanvasTopicSwitcher';
import type { CanvasRect } from './lineage-geometry';
import {
  CHAT_NODE_HEIGHT_PX,
  DRONE_NODE_CHROME_WIDTH_PX,
  NODE_HEIGHT_PX,
  NODE_MIN_WIDTH_PX,
  getNodeHeightPx,
  getNodeWidthPx,
  nodeLabelWidthPx,
} from './node-metrics';
import { CanvasNodeCard, type CanvasNodeActions, type CanvasSideChatSquare, type DroneCanvasIndicatorState } from './CanvasNodeCard';
import { CANVAS_STEPS_PANEL_WIDTH_PX, CanvasStepsPanel } from './CanvasStepsPanel';
import {
  CanvasCardsLayer,
  CanvasEdgesLayer,
  CanvasWorldLayer,
  CanvasZoomLabel,
  NO_CARD_SPREAD,
  setCanvasGesture,
  viewBoundsOf,
  type CanvasNodeSize,
} from './CanvasLayers';
import {
  buildSelectionBox,
  fitViewportToBounds,
  rectIntersects,
  screenToWorldPoint,
  type SelectionBox,
} from './canvas-geometry';
import { useStableRecordValues } from './use-stable-record-values';
import { createCardHover, HoveredCard } from './card-hover';
import { useCanvasWheelZoom } from './use-canvas-wheel-zoom';
import { CanvasEmptyState } from './CanvasEmptyState';
import { CanvasEdgePanControls, CanvasEdgePanOverlay } from './CanvasEdgePan';
import { DOUBLE_MIDDLE_CLICK_MS, isEdgePanLockedEvent, useCanvasEdgePanLock } from './use-canvas-edge-pan-lock';
import { currentChatName } from '../app/chat-identity';
import { closeCanvasChatPanel, leaveCanvasFullView, showCanvasChatPanel, toggleCanvasFullView, useCanvasFullViewStore } from './canvas-full-view';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';

const DROP_STACK_SPACING_Y_PX = 48;

/** The node id a chat card has now, when the chat was renamed since `nodeId` was made; null otherwise. */
function renamedChatNodeId(nodeId: string): string | null {
  const ref = nodeId ? parseCanvasChatNodeId(nodeId) : null;
  if (!ref) return null;
  const name = currentChatName(ref.droneId, ref.chatName);
  return name === ref.chatName ? null : createCanvasChatNodeId(ref.droneId, name);
}
const DRAG_MOVE_THRESHOLD_PX = 3;
const MIN_DRAFT_SPAWN_COUNT = 1;
const MAX_DRAFT_SPAWN_COUNT = 24;
const SPAWN_COLLISION_MARGIN_PX = 12;
const SPAWN_OFFSET_RINGS = 7;
const CLONE_OFFSET_X_PX = 44;
const CLONE_OFFSET_Y_PX = 34;
const CHAT_PASTE_CONCURRENCY = 4;

type NodeDragState = {
  droneIds: string[];
  startClientX: number;
  startClientY: number;
  startPositionsById: Record<string, { x: number; y: number }>;
  scale: number;
  /** The board can pan under a drag (edge panning); the cards stay under the cursor. */
  startPanX: number;
  startPanY: number;
  moved: boolean;
  /** Restored when the cards are dropped on the composer as references rather than moved. */
  selectionBefore: string[];
};

type PanDragState = {
  startClientX: number;
  startClientY: number;
  startPanX: number;
  startPanY: number;
};

type MarqueeDragState = {
  startClientX: number;
  startClientY: number;
  /** The box's first corner stays on the same spot of the board if it pans meanwhile. */
  startPanX: number;
  startPanY: number;
  additive: boolean;
  baseSelectedIds: string[];
  moved: boolean;
};

/** Three cards in a tree: the organized layout. */
function OrganizedLayoutIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
      <rect x="1.75" y="2.5" width="5" height="3" rx="0.8" />
      <rect x="9.25" y="2.5" width="5" height="3" rx="0.8" />
      <rect x="9.25" y="10.5" width="5" height="3" rx="0.8" />
      <path d="M6.75 4h2.5M7.75 4v8h1.5" strokeLinecap="round" />
    </svg>
  );
}

function resolveCanvasAssignmentDropTarget(
  nodeIds: string[],
  pointTarget: { ownerDroneId: string; canvasNodeId: string | null } | null,
): { ownerDroneId: string | null; targetDroneIds: string[]; canvasNodeId: string | null } {
  const ownerDroneId = String(pointTarget?.ownerDroneId ?? '').trim();
  if (!ownerDroneId) return { ownerDroneId: null, targetDroneIds: [], canvasNodeId: null };
  const draggedDroneIds = Array.from(
    new Set(
      nodeIds
        .map((nodeId) => parseCanvasChatNodeId(nodeId)?.droneId ?? parseCanvasDroneNodeId(nodeId) ?? '')
        .filter(Boolean),
    ),
  );
  if (draggedDroneIds.includes(ownerDroneId)) {
    return { ownerDroneId: null, targetDroneIds: [], canvasNodeId: null };
  }
  const targetDroneIds = Array.from(
    new Set(
      draggedDroneIds.filter((droneId) => droneId && droneId !== ownerDroneId),
    ),
  );
  if (targetDroneIds.length === 0) return { ownerDroneId: null, targetDroneIds: [], canvasNodeId: null };
  return {
    ownerDroneId,
    targetDroneIds,
    canvasNodeId: String(pointTarget?.canvasNodeId ?? '').trim() || null,
  };
}

/** A drone's chats, main and side; a drone without any still has its default chat. */
function droneChatNames(drone: { chats?: string[]; sideChats?: Array<{ name: string }> } | null | undefined): string[] {
  const names = [...(drone?.chats ?? []), ...(drone?.sideChats ?? []).map((chat) => chat.name)];
  return names.length ? names : ['default'];
}

/** "plan (Alpha)", "plan (Alpha), default (Beta)", or the first two and how many more. */
function formatMessageTargetLabel(labels: string[]): string | null {
  if (labels.length === 0) return null;
  if (labels.length <= 2) return labels.join(', ');
  return `${labels.slice(0, 2).join(', ')} +${labels.length - 2} more`;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();
const NO_ITEMS: readonly CanvasTopicItem[] = Object.freeze([]);

/** A card's name for an item that is not a drone or chat. */
function parseTopicItemLabel(item: CanvasTopicItem): string {
  switch (item.kind) {
    case 'drone-group':
      return item.label;
    case 'chat-group':
      return item.path.split('/').pop() || item.path;
    case 'workspace':
      return item.name;
    case 'file':
      return item.path.split('/').filter(Boolean).pop() || item.path;
    case 'worktree':
      return item.branch || item.path.split('/').filter(Boolean).pop() || item.path;
    case 'change-request':
      return changeRequestItemLabel(item);
    default:
      return '';
  }
}

/** A folder's entries while the canvas is inside it, listed on entering and again when the window comes back. */
function useFolderEntries(folder: Extract<CanvasGroupRef, { kind: 'folder' }> | null, reload: number): Array<{ path: string; directory: boolean }> | null {
  const [listed, setListed] = React.useState<{ key: string; entries: Array<{ path: string; directory: boolean }> } | null>(null);
  const key = folder ? `${folder.browseId}\0${folder.path}` : '';
  React.useEffect(() => {
    if (!folder) return;
    let cancelled = false;
    const load = () => void listFolder(folder.browseId, folder.path)
      .then((entries) => { if (!cancelled) setListed({ key, entries }); })
      .catch(() => { if (!cancelled) setListed({ key, entries: [] }); });
    load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, [key, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return folder && listed?.key === key ? listed.entries : null;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function createDraftNodeId(): string {
  return `${DRAFT_CANVAS_NODE_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function clampDraftSpawnCount(valueRaw: number): number {
  const value = Number.isFinite(valueRaw) ? Math.round(valueRaw) : MIN_DRAFT_SPAWN_COUNT;
  return Math.max(MIN_DRAFT_SPAWN_COUNT, Math.min(MAX_DRAFT_SPAWN_COUNT, value));
}

function parseDraftSpawnCount(valueRaw: string): number | null {
  const text = String(valueRaw ?? '').trim();
  if (!text || !/^\d+$/.test(text)) return null;
  return clampDraftSpawnCount(Number.parseInt(text, 10));
}

function buildSpawnOffsets(maxRings: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let ring = 1; ring <= maxRings; ring += 1) {
    for (let dx = -ring; dx <= ring; dx += 1) {
      out.push({ x: dx, y: -ring });
      out.push({ x: dx, y: ring });
    }
    for (let dy = -ring + 1; dy <= ring - 1; dy += 1) {
      out.push({ x: -ring, y: dy });
      out.push({ x: ring, y: dy });
    }
  }
  return out;
}

const SPAWN_OFFSETS = buildSpawnOffsets(SPAWN_OFFSET_RINGS);

export function DroneCanvasDock({
  boardDrone,
  droneById,
  droneNameById,
  sidebarSelectedChatNodeId,
  droneRepoById,
  fleetParentIdByDroneId,
  fleetAssignedIdsByDroneId,
  chatNodeStateById: chatNodeStateByIdProp,
  onActivateChat,
  onAssignDronesToOwner,
  onMoveSidebar,
  onSendCanvasPrompt,
  onCreateCanvasDroneFromDraft,
  onRenameChat,
  onRenameDrone,
  onDeleteChats,
  onCloneChat,
  onCloneDrone,
  onCreateChat,
  onStartDraftChat,
  spawnAgentMenuEntries,
  spawnAgentKey,
  onOpenCustomAgentModal,
  resolveAgentKey,
  spawnModel,
  createRepoMenuEntries,
  createRepoPath,
  onCreateRepoPathChange,
  createGroup,
  onCreateGroupChange,
  onDeleteDrones,
  droneDeleteMode,
  onDeleteDronesConfirmed,
}: {
  /** The open drone. Its board shows all of its chats without dragging them in. */
  boardDrone?: DroneSummary | null;
  droneById: Record<string, DroneSummary>;
  droneNameById: Record<string, string>;
  sidebarSelectedChatNodeId?: string | null;
  droneRepoById: Record<string, string>;
  fleetParentIdByDroneId: Record<string, string>;
  fleetAssignedIdsByDroneId: Record<string, string[]>;
  chatNodeStateById: Record<string, DroneCanvasIndicatorState>;
  onActivateChat?: (droneId: string, chatName: string) => void;
  onAssignDronesToOwner?: (
    ownerDroneId: string,
    targetDroneIds: string[],
  ) => Promise<{ ok: boolean; error?: string | null }>;
  /** The sidebar's own move: a chat moved on the organized board moves there too. */
  onMoveSidebar?: (intent: SidebarMoveIntent) => Promise<unknown>;
  onSendCanvasPrompt?: CanvasSendPrompt;
  onCreateCanvasDroneFromDraft?: (payload: CanvasDraftCreation) => Promise<{ ok: boolean; droneId?: string; droneName?: string; error?: string | null }>;
  onRenameChat?: (
    droneId: string,
    chatName: string,
    newName: string,
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  onRenameDrone?: (droneId: string, newName: string) => Promise<{ ok: boolean; error?: string | null }>;
  /** Deletes the chats together, behind one confirmation; a result per chat asked about. */
  onDeleteChats?: (
    targets: ReadonlyArray<{ droneId: string; chatName: string }>,
  ) => Promise<Array<{ droneId: string; chatName: string; ok: boolean; deletedDrone?: boolean; error?: string | null }>>;
  onCloneChat?: (
    droneId: string,
    chatName: string,
    opts?: { select?: boolean; boardPosition?: { x: number; y: number }; onPlaced?: (chatName: string) => void },
  ) => Promise<{ ok: boolean; chatName?: string; error?: string | null }>;
  onCloneDrone?: (
    drone: DroneSummary,
  ) => Promise<{ ok: boolean; droneId?: string; droneName?: string }> | { ok: boolean; droneId?: string; droneName?: string };
  /** Makes a new chat on a drone's board, with the canvas's settings. */
  onCreateChat?: (droneId: string, settings: CanvasNewCardSettings) => Promise<boolean>;
  /** Starts a chat in a drone for a draft that goes to one; its first message publishes it. Null when it could not. */
  onStartDraftChat?: (droneId: string, settings: CanvasNewCardSettings) => Promise<{ chatName: string; chatId: string } | null>;
  spawnAgentMenuEntries: UiMenuSelectEntry[];
  /** The app's new-drone agent and model: where the canvas's own settings start, the first time. */
  spawnAgentKey: string;
  onOpenCustomAgentModal: () => void;
  resolveAgentKey: (key: string) => ChatAgentConfig;
  spawnModel: string;
  createRepoMenuEntries: UiMenuSelectEntry[];
  createRepoPath: string;
  onCreateRepoPathChange: (next: string) => void;
  createGroup: string;
  onCreateGroupChange: (next: string) => void;
  /** Deletes drones, behind the app's own confirmation. Shift+Delete on a topic's drone card. */
  onDeleteDrones?: (droneIds: string[]) => void;
  /** Whether deleting drones trashes or deletes them, from the app's delete setting. */
  droneDeleteMode?: DroneDeleteMode;
  /** Deletes drones without asking again, for a question already asked here (deleting a topic with its drones). */
  onDeleteDronesConfirmed?: (droneIds: string[]) => void;
}) {
  const perfStart = canvasPerf.renderStart();
  React.useLayoutEffect(() => canvasPerf.renderEnd('dock', perfStart));
  // Each summary refresh rebuilds every chat's state; keep the objects whose fields did not change,
  // so a refresh re-renders only the cards it changed.
  const chatNodeStateById = useStableRecordValues(chatNodeStateByIdProp);
  const { scope, setScope } = useDroneCanvasStore(
    useShallow((s) => ({ scope: s.scope, setScope: s.setScope })),
  );
  // Topics are on the Hub; this device keeps which one is open and the groups entered from it.
  React.useEffect(() => subscribeCanvasTopics(), []);
  const topicsLoaded = useCanvasTopicsStore((s) => s.loaded);
  const topicsError = useCanvasTopicsStore((s) => s.error);
  const openTopicId = useDroneCanvasStore((s) => (s.scope === 'topic' ? s.activeTopicId : null));
  const enteredGroupKeys = useDroneCanvasStore((s) => s.enteredGroupKeys);
  const hubTopic = useCanvasTopicsStore((s) => (openTopicId ? s.topics.find((topic) => topic.id === openTopicId) ?? null : null));
  // The topic a drone's board was opened from, for the way back.
  const storedTopicId = useDroneCanvasStore((s) => s.activeTopicId);
  const hubTopicForCrumbs = useCanvasTopicsStore((s) => (storedTopicId ? s.topics.find((topic) => topic.id === storedTopicId) ?? null : null));
  // Until the Hub's topics load, the open one shows empty rather than the global board in its place.
  const activeTopic: CanvasTopic | null = React.useMemo(
    () => hubTopic ?? (openTopicId && !topicsLoaded ? { id: openTopicId, name: '', repoPath: '', items: [], createdAt: '' } : null),
    [hubTopic, openTopicId, topicsLoaded],
  );
  React.useEffect(() => {
    if (!topicsLoaded) return;
    void migrateLegacyTopics();
    leaveMissingTopic();
  }, [hubTopic, topicsLoaded]);
  const topicIdsKey = useCanvasTopicsStore((s) => s.topics.map((topic) => topic.id).join('\n'));
  React.useEffect(() => {
    if (topicsLoaded) pruneMissingTopicBoards();
  }, [topicIdsKey, topicsLoaded]);
  const topicScope = Boolean(activeTopic);
  const activeTopicId = activeTopic?.id ?? null;
  // The group entered from the topic, innermost; null at the topic's own level.
  const enteredGroupKey = topicScope ? enteredGroupKeys[enteredGroupKeys.length - 1] ?? null : null;
  const enteredGroup = React.useMemo(() => (enteredGroupKey ? parseGroupKey(enteredGroupKey) : null), [enteredGroupKey]);
  const containerItems = useCanvasTopicsStore((s) =>
    enteredGroupKey ? s.groupItems[enteredGroupKey] ?? NO_ITEMS : activeTopic?.items ?? NO_ITEMS);
  /** Where items dropped or made here are added: the entered group, or the topic. */
  const itemContainer = React.useMemo(
    () => (!activeTopicId ? null : enteredGroupKey ? { groupKey: enteredGroupKey } : { topicId: activeTopicId }),
    [activeTopicId, enteredGroupKey],
  );
  const boardDroneId = scope === 'drone' ? String(boardDrone?.id ?? '').trim() || null : null;
  const droneScope = Boolean(boardDroneId);
  const organizedSetting = useDroneCanvasStore((s) => s.organizedDroneBoard);
  const setOrganizedDroneBoard = useDroneCanvasStore((s) => s.setOrganizedDroneBoard);
  // A drone board laid out for the user: its positions are worked out, not stored, and its cards are not moved.
  const organized = droneScope && organizedSetting;
  // Where this board's cards are stored: a drone's board (or its organized one), the active topic's, or the global one.
  const boardKey = boardDroneId
    ? (organized ? organizedBoardKey(boardDroneId) : boardDroneId)
    : (activeTopicId ? (enteredGroupKey ? groupBoardKey(enteredGroupKey) : topicBoardKey(activeTopicId)) : null);
  const optimisticMembersByDroneId = useDroneCanvasStore((s) => (topicScope ? s.optimisticMembersByDroneId : null));
  const chatGroupLayout = useDroneHubUiStore(useShallow((s) => ({
    sidebarChatGroupPathsByDrone: s.sidebarChatGroupPathsByDrone,
    sidebarChatGroupByChat: s.sidebarChatGroupByChat,
    sidebarChatNodeOrderByParent: s.sidebarChatNodeOrderByParent,
  })));
  // What is in an entered folder, listed when it is entered.
  const [folderListing, reloadFolder] = React.useReducer((count: number) => count + 1, 0);
  const folderEntries = useFolderEntries(enteredGroup?.kind === 'folder' ? enteredGroup : null, folderListing);
  // What the topic or the entered group shows: its items, and a group's own members. Rebuilt with every summary,
  // kept as the same object while what it shows is the same.
  const rawTopicBoard = React.useMemo(() => (topicScope ? buildTopicBoard({
    items: containerItems,
    group: enteredGroup,
    droneById,
    optimisticMembersByDroneId,
    chatLayout: chatGroupLayout,
    folderEntries,
  }) : null), [chatGroupLayout, containerItems, droneById, enteredGroup, folderEntries, optimisticMembersByDroneId, topicScope]);
  const topicBoardSignature = rawTopicBoard ? JSON.stringify([rawTopicBoard.cards, rawTopicBoard.squaresByDroneNodeId, rawTopicBoard.chatMembers]) : '';
  const topicBoard = React.useMemo(() => rawTopicBoard, [topicBoardSignature]); // eslint-disable-line react-hooks/exhaustive-deps
  const topicBoardRef = React.useRef(topicBoard);
  topicBoardRef.current = topicBoard;
  /** Drones with a card or a chat on the topic board. */
  const topicDrones = React.useMemo(() => {
    if (!topicBoard) return [] as DroneSummary[];
    const ids = new Set(topicBoard.cards.flatMap((card) => ('droneId' in card.item ? [card.item.droneId] : [])));
    return [...ids].flatMap((droneId) => (droneById[droneId] ? [droneById[droneId]] : []));
  }, [droneById, topicBoard]);
  const autoMembers = droneScope || topicScope;
  // Positions and zoom are left out: the layers that draw them follow them, and handlers read them
  // from the store when they run, so dragging, panning and zooming do not render the dock.
  const {
    nodeOrder: storedNodeOrder,
    selectedDroneIds: storedSelectedDroneIds,
    draftPromptByNodeId,
    draftDroneByNodeId,
  } = useDroneCanvasStore(
    useShallow((s) => {
      const board = selectCanvasBoard(s, boardKey);
      return {
        nodeOrder: board.nodeOrder,
        selectedDroneIds: board.selectedDroneIds,
        draftPromptByNodeId: board.draftPromptByNodeId,
        draftDroneByNodeId: board.draftDroneByNodeId,
      };
    }),
  );
  const nodeMetaById = useCanvasBoardNodeMeta(boardKey);
  const {
    upsertNodes,
    moveNodes,
    removeNodes,
    replaceNodeId,
    setDraftPromptForNode,
    setDraftDroneForNode,
    setSelectedDroneIds,
    clearSelection,
    setPan,
    setViewport,
    resetViewport,
  } = React.useMemo(() => getCanvasBoardActions(boardKey), [boardKey]);
  const optimisticMembers = useDroneCanvasStore((s) =>
    boardDroneId ? s.optimisticMembersByDroneId[boardDroneId] : undefined,
  );
  const boardChats = boardDrone?.chats;
  const boardSideChats = boardDrone?.sideChats;
  const boardChatCloneSources = boardDrone?.chatCloneSources;
  // The summary object is rebuilt on every refresh; the key tracks only the
  // parts membership depends on, and is not recomputed while dragging.
  const boardMemberKey = React.useMemo(
    () =>
      droneScope
        ? JSON.stringify([
            boardChats ?? [],
            (boardSideChats ?? []).map((chat) => [chat.name, chat.sourceChatName]),
            boardChatCloneSources ?? {},
            optimisticMembers ?? [],
          ])
        : topicBoardSignature,
    [boardChatCloneSources, boardChats, boardSideChats, droneScope, optimisticMembers, topicBoardSignature],
  );
  const summaryBoardMembers = React.useMemo(
    () => droneScope
      ? buildDroneBoardMembers(boardDrone, optimisticMembers)
      : topicBoard?.chatMembers ?? [],
    // The summary is rebuilt on every refresh; only its chat list matters here.
    [boardKey, boardMemberKey],
  );
  // A chat deleted or renamed here keeps its old entry in the summary until the next refresh.
  // Apply the change meanwhile, or placement would take the old name for a new chat and drop
  // a card (and its line) at the view center until the refresh lands.
  // Deletes from any surface (sidebar, Chats window, here) hide the chat until the summary drops it.
  const deletedAtByNodeId = useChatDeletionStore((state) => state.deletedAtByNodeId);
  const [renamedChatNodes, setRenamedChatNodes] = React.useState<Readonly<Record<string, { nodeId: string; chatName: string }>>>({});
  const boardMembers = React.useMemo(() => {
    if (Object.keys(deletedAtByNodeId).length === 0 && Object.keys(renamedChatNodes).length === 0) return summaryBoardMembers;
    const out: DroneBoardMember[] = [];
    const seen = new Set<string>();
    for (const member of summaryBoardMembers) {
      if (member.nodeId in deletedAtByNodeId) continue;
      const renamed = renamedChatNodes[member.nodeId];
      const sourceRenamed = member.sourceNodeId ? renamedChatNodes[member.sourceNodeId] : undefined;
      const next = {
        ...member,
        ...(renamed ?? {}),
        ...(sourceRenamed ? { sourceNodeId: sourceRenamed.nodeId } : {}),
      };
      if (seen.has(next.nodeId)) continue;
      seen.add(next.nodeId);
      out.push(next);
    }
    return out;
  }, [deletedAtByNodeId, renamedChatNodes, summaryBoardMembers]);
  React.useEffect(() => {
    if (boardDrone && droneScope) pruneDeletedChatsOfDrone(boardDrone);
    for (const drone of topicDrones) pruneDeletedChatsOfDrone(drone);
    // Keyed like the members: the summary object is rebuilt on every refresh.
  }, [boardKey, boardMemberKey]);
  React.useEffect(() => {
    const listed = new Set(summaryBoardMembers.map((member) => member.nodeId));
    // Done once the summary no longer lists the old name.
    if (Object.keys(renamedChatNodes).some((nodeId) => !listed.has(nodeId))) {
      setRenamedChatNodes((prev) => Object.fromEntries(Object.entries(prev).filter(([nodeId]) => listed.has(nodeId))));
    }
  }, [renamedChatNodes, summaryBoardMembers]);
  const forkSourceNodeIdByNodeId = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const member of boardMembers) {
      if (member.sourceNodeId) out[member.nodeId] = member.sourceNodeId;
    }
    return out;
  }, [boardMembers]);
  React.useEffect(() => {
    if (!boardDroneId || !optimisticMembers?.length) return;
    const confirmed = new Set([...(boardDrone?.chats ?? []), ...(boardDrone?.sideChats ?? []).map((chat) => chat.name)]);
    const settled = optimisticMembers.filter((member) => confirmed.has(member.chatName)).map((member) => member.chatName);
    if (settled.length > 0) useDroneCanvasStore.getState().dropOptimisticBoardMembers(boardDroneId, settled);
    // A chat that never shows up in a summary leaves the board once its grace period ends.
    const pending = optimisticMembers.filter((member) => !confirmed.has(member.chatName));
    if (pending.length === 0) return;
    const nextExpiry = Math.min(...pending.map((member) => member.addedAt + OPTIMISTIC_MEMBER_TTL_MS));
    const timer = setTimeout(() => {
      const expired = pending
        .filter((member) => member.addedAt + OPTIMISTIC_MEMBER_TTL_MS <= Date.now())
        .map((member) => member.chatName);
      if (expired.length > 0) useDroneCanvasStore.getState().dropOptimisticBoardMembers(boardDroneId, expired);
    }, Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
    // Keyed like boardMembers: the summary object is rebuilt on every refresh.
  }, [boardDroneId, boardMemberKey]);

  const sidebarChatOrder = useDroneHubUiStore(useShallow((s) => ({
    order: boardDroneId ? s.sidebarChatOrderByDrone[boardDroneId] : undefined,
    groupPaths: boardDroneId ? s.sidebarChatGroupPathsByDrone[boardDroneId] : undefined,
    groupByChat: s.sidebarChatGroupByChat,
    nodeOrderByParent: s.sidebarChatNodeOrderByParent,
  })));
  // The drone's chats in the sidebar's order, as the organized board lays them out.
  const sidebarChatNames = React.useMemo(() => {
    if (!organized || !boardDroneId) return [] as string[];
    const tree = buildSidebarChatTree({
      droneId: boardDroneId,
      chatNames: orderSidebarEntries([...new Set(boardChats ?? [])], sidebarChatOrder.order ?? [], (name) => name),
      groupPaths: sidebarChatOrder.groupPaths ?? [],
      groupByChat: sidebarChatOrder.groupByChat,
      nodeOrderByParent: sidebarChatOrder.nodeOrderByParent,
    });
    return flattenSidebarChatTreeChatNodeIds(tree).flatMap((id) => {
      const node = tree.nodesById[id];
      return node?.kind === 'chat' ? [node.chatName] : [];
    });
  }, [boardChats, boardDroneId, organized, sidebarChatOrder]);
  // On the organized board side chats are squares on the card they came from, chats another chat created squares on
  // their creator's card, and chats folded into another card squares on it, until they are dragged out.
  const boardChatCreators = boardDrone?.chatCreators;
  const boardChatCreatorsKey = JSON.stringify(boardChatCreators ?? {});
  /** Each created chat's creator, read when a square drag ends. */
  const boardChatCreatorsRef = React.useRef<Record<string, string>>({});
  boardChatCreatorsRef.current = boardChatCreators ?? {};
  const chatFolds = useDroneCanvasStore((s) => (boardDroneId ? s.chatFoldsByDrone[boardDroneId] : undefined));
  const setChatFolds = useDroneCanvasStore((s) => s.setChatFolds);
  const boardSideChatKey = JSON.stringify((boardSideChats ?? []).map((chat) => [chat.name, chat.sourceChatName, chat.createdAt, chat.presentation]));
  const resolvedFolds = React.useMemo(() => {
    if (!organized || !boardDroneId) return null;
    return resolveFolds({
      chatNames: sidebarChatNames,
      sideChats: (boardSideChats ?? []).map((chat) => ({
        name: chat.name, sourceChatName: chat.sourceChatName, createdAt: chat.createdAt, composer: chat.presentation === 'composer',
      })),
      folds: chatFolds,
      creators: JSON.parse(boardChatCreatorsKey) as Record<string, string>,
    });
    // The summary is rebuilt on every refresh; its side chats are in the key.
  }, [boardChatCreatorsKey, boardDroneId, boardSideChatKey, chatFolds, organized, sidebarChatNames]); // eslint-disable-line react-hooks/exhaustive-deps
  const boardSideChatNameKey = (boardSideChats ?? []).map((chat) => chat.name).join('\u0000');
  const cardMembers = React.useMemo(() => {
    if (!organized || !resolvedFolds) return boardMembers;
    const sideChatNames = new Set(boardSideChatNameKey ? boardSideChatNameKey.split('\u0000') : []);
    for (const member of optimisticMembers ?? []) if (member.sideChat) sideChatNames.add(member.chatName);
    // A chat the Hub has not listed yet is a card.
    return boardMembers.filter((member) => (sideChatNames.has(member.chatName)
      ? resolvedFolds.cards.has(member.chatName)
      : !resolvedFolds.squared.has(member.chatName)));
  }, [boardMembers, boardSideChatNameKey, optimisticMembers, organized, resolvedFolds]);
  // Stored positions outlive a chat briefly (renames land in two steps), so a
  // drone board renders members only instead of pruning the store.
  const boardMemberIds = React.useMemo(() => {
    if (!autoMembers) return null;
    const ids = new Set(cardMembers.map((member) => member.nodeId));
    for (const card of topicBoard?.cards ?? []) ids.add(card.nodeId);
    return ids;
  }, [autoMembers, cardMembers, topicBoard]);
  // Side chats of each card's chat, by its node id; side chats of side chats go on the same card. On a topic, a drone
  // shown without its chats carries them as squares.
  const sideChatSquaresByNodeId = React.useMemo(() => {
    if (topicBoard) {
      return Object.fromEntries(Object.entries(topicBoard.squaresByDroneNodeId).map(([droneNodeId, chatNames]) => {
        const droneId = parseCanvasDroneNodeId(droneNodeId) ?? '';
        return [droneNodeId, chatNames.map((chatName) => ({
          chatName, kind: 'chat' as const, composer: false, nodeId: createCanvasChatNodeId(droneId, chatName),
        }))];
      })) as Record<string, Array<FoldSquare & { nodeId: string }>>;
    }
    if (!resolvedFolds || !boardDroneId) return {} as Record<string, Array<FoldSquare & { nodeId: string }>>;
    return Object.fromEntries(Object.entries(resolvedFolds.squaresByHost).map(([chatName, squares]) => [
      createCanvasChatNodeId(boardDroneId, chatName),
      squares.map((square) => ({ ...square, nodeId: createCanvasChatNodeId(boardDroneId, square.chatName) })),
    ]));
  }, [boardDroneId, resolvedFolds, topicBoard]);
  // A topic also holds drafts: double-click makes a new drone there, as on the global board.
  const isShownNode = React.useCallback(
    (nodeId: string) => !boardMemberIds || boardMemberIds.has(nodeId) || (topicScope && isCanvasDraftNodeId(nodeId)),
    [boardMemberIds, topicScope],
  );
  const nodeOrder = React.useMemo(
    () => (boardMemberIds ? storedNodeOrder.filter(isShownNode) : storedNodeOrder),
    [boardMemberIds, isShownNode, storedNodeOrder],
  );
  // A chat deleted elsewhere (or an optimistic card that expired) must not stay
  // selected: the message bar and prompt sending act on the selection.
  const selectedDroneIds = React.useMemo(() => {
    if (!boardMemberIds) return storedSelectedDroneIds;
    const kept = storedSelectedDroneIds.filter(isShownNode);
    return kept.length === storedSelectedDroneIds.length ? storedSelectedDroneIds : kept;
  }, [boardMemberIds, isShownNode, storedSelectedDroneIds]);
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  /** Whether a client point is over the visible message composer, which takes drops as references. */
  const isOverMessageComposer = React.useCallback((clientX: number, clientY: number) => {
    const composer = viewportRef.current?.querySelector<HTMLElement>('[data-selected-chats-composer]');
    if (!composer || composer.hidden) return false;
    const rect = composer.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }, []);
  const nodeDragRef = React.useRef<NodeDragState | null>(null);
  const panDragRef = React.useRef<PanDragState | null>(null);
  const marqueeDragRef = React.useRef<MarqueeDragState | null>(null);
  const selectionAnchorRef = React.useRef<string | null>(null);
  const nodeElementByDroneIdRef = React.useRef<Record<string, HTMLButtonElement | null>>({});
  const lastSyncedSidebarSelectionRef = React.useRef<string>('');
  const inlineRenameInputRef = React.useRef<HTMLInputElement | null>(null);
  const suppressNodeClickRef = React.useRef(false);
  const cursorClientPointRef = React.useRef<{ x: number; y: number } | null>(null);
  const lastPasteRef = React.useRef<{ x: number; y: number; count: number } | null>(null);
  /** Pasted clones shown before the server has finished copying them; each settles to whether it was created. */
  const pendingClonesRef = React.useRef(new Map<string, Promise<boolean>>());
  const pendingChatPlacementRef = React.useRef<{ x: number; y: number } | null>(null);
  const getView = React.useCallback(() => selectCanvasBoard(useDroneCanvasStore.getState(), boardKey), [boardKey]);
  // The organized board's view is the layout's: no zoom and no pan, so every card and its notes stay in view.
  const organizedRef = React.useRef(organized);
  organizedRef.current = organized;
  const isViewLocked = React.useCallback(() => organizedRef.current, []);
  const setPanUnlessLocked = React.useCallback((panX: number, panY: number) => {
    if (!organizedRef.current) setPan(panX, panY);
  }, [setPan]);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const edgePan = useCanvasEdgePanLock({
    regionRef: panelRef, getView, setPan: setPanUnlessLocked,
    // A double middle-click fills the workspace with the canvas, or leaves that again.
    onDoubleMiddleClick: toggleCanvasFullView,
  });
  const [dragOverCanvas, setDragOverCanvas] = React.useState(false);
  const activeDroneHubDrag = useDroneHubActiveDrag();
  const [draggingNodeId, setDraggingNodeId] = React.useState<string | null>(null);
  // Set once a card drag has moved past the threshold, not on a plain click: promoting cards to layers costs a frame.
  const [movingNodeIds, setMovingNodeIds] = React.useState<ReadonlySet<string>>(EMPTY_ID_SET);
  const [panning, setPanning] = React.useState(false);
  const [selectionBox, setSelectionBox] = React.useState<SelectionBox | null>(null);
  const [inlineRenamingDroneId, setInlineRenamingDroneId] = React.useState<string | null>(null);
  const [inlineRenameDraft, setInlineRenameDraft] = React.useState('');
  const [inlineRenameBusy, setInlineRenameBusy] = React.useState(false);
  // Enter and Escape settle a rename themselves; the blur that follows the field going away must not.
  const inlineRenameSettledRef = React.useRef(false);
  const deletingChatNodeById = useChatDeletionStore((state) => state.deletingByNodeId);
  const [canvasControlsExpanded, setCanvasControlsExpanded] = React.useState(false);
  const [messageDraft, setMessageDraft] = React.useState('');
  const [messageReferences, setMessageReferences] = React.useState<ComposerReference[]>([]);
  const [composerDropHover, setComposerDropHover] = React.useState(false);
  const [draftSpawnCount, setDraftSpawnCount] = React.useState('1');
  const [messageError, setMessageError] = React.useState<string | null>(null);
  const [messagePendingCount, setMessagePendingCount] = React.useState(0);
  const [optimisticDroneNameById, setOptimisticDroneNameById] = React.useState<Record<string, string>>({});
  const [assignmentHoverNodeId, setAssignmentHoverNodeId] = React.useState<string | null>(null);
  const [assignmentHoverTargetCount, setAssignmentHoverTargetCount] = React.useState(0);
  const activeComposer = useOptionalActiveComposer();
  const liveDictation = useLiveDictation();
  const liveDictationStatusRef = React.useRef(liveDictation?.status ?? 'idle');
  liveDictationStatusRef.current = liveDictation?.status ?? 'idle';
  // Live dictation on the canvas writes into the message bar, whichever chats it addresses as the selection changes.
  const followCanvasComposer = React.useCallback(() => {
    activeComposer?.followComposer(() => {
      const viewport = viewportRef.current;
      if (!viewport?.isConnected) return undefined;
      return viewport.querySelector<HTMLElement>('[data-canvas-message-bar] [data-active-composer-id]')?.dataset.activeComposerId ?? null;
    });
  }, [activeComposer]);
  const composerHasAttachmentsRef = React.useRef(false);
  const draftCreateInFlightRef = React.useRef<Set<string>>(new Set());
  const messageSending = messagePendingCount > 0;
  // A drone renamed here shows its new name until the next summary reports it.
  const [renamedDroneNameById, setRenamedDroneNameById] = React.useState<Record<string, string>>({});
  const effectiveDroneNameById = React.useMemo(
    () => ({ ...optimisticDroneNameById, ...droneNameById, ...renamedDroneNameById }),
    [droneNameById, optimisticDroneNameById, renamedDroneNameById],
  );

  const existingDroneNameById = React.useMemo(
    () => Object.fromEntries(Object.keys(droneById).map((droneId) => [droneId, String(effectiveDroneNameById[droneId] ?? '').trim()])),
    [droneById, effectiveDroneNameById],
  );

  // Cards are drawn spread apart from where they are stored: positions are stored, placed and pasted in the compact
  // space of the cards' first, smaller look, so arrangements made then keep their shape.
  const cardSpread = DETAILED_CARD_SPREAD;
  const cardSpreadRef = React.useRef(cardSpread);
  cardSpreadRef.current = cardSpread;
  /**
   * Half a new card as drawn, in the space positions are stored in: a new card is centred on the point it is made
   * at, and it is drawn at its own size, spread out of where it is stored.
   */
  const newCardHalfInStore = React.useCallback((label: string) => ({
    x: detailedCardWidthPx(nodeLabelWidthPx(label), { runtimeIcon: false, stateSlot: true }) / 2 / cardSpreadRef.current.x,
    y: DETAILED_CARD_HEIGHT_PX / 2 / cardSpreadRef.current.y,
  }), []);
  /** A point under the pointer, in the space positions are stored in. */
  const screenToStorePoint = React.useCallback((...args: Parameters<typeof screenToWorldPoint>) => {
    const point = screenToWorldPoint(...args);
    return { x: point.x / cardSpreadRef.current.x, y: point.y / cardSpreadRef.current.y };
  }, []);
  const nodes = React.useMemo(
    () => nodeOrder.map((droneId) => nodeMetaById[droneId]).filter(Boolean),
    [nodeOrder, nodeMetaById],
  );
  const nodeWidthByDroneId = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const node of nodes) {
      if (node.droneId === inlineRenamingDroneId) {
        out[node.droneId] = getNodeWidthPx(inlineRenameDraft, parseCanvasDroneNodeId(node.droneId) ? DRONE_NODE_CHROME_WIDTH_PX : 0);
        continue;
      }
      if (isCanvasDraftNodeId(node.droneId)) {
        out[node.droneId] = getNodeWidthPx(node.label);
        continue;
      }
      const canvasDroneId = parseCanvasDroneNodeId(node.droneId);
      if (canvasDroneId) {
        const droneLabel = String(effectiveDroneNameById[canvasDroneId] ?? '').trim() || canvasDroneId;
        out[node.droneId] = getNodeWidthPx(droneLabel, DRONE_NODE_CHROME_WIDTH_PX);
        continue;
      }
      const chatRef = parseCanvasChatNodeId(node.droneId);
      if (!chatRef) {
        out[node.droneId] = getNodeWidthPx(node.label);
        continue;
      }
      out[node.droneId] = getNodeWidthPx(chatRef.chatName);
    }
    return out;
  }, [effectiveDroneNameById, inlineRenameDraft, inlineRenamingDroneId, nodes]);
  const nodeHeightByDroneId = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const node of nodes) out[node.droneId] = getNodeHeightPx(node.droneId);
    return out;
  }, [nodes]);
  // Where cards are drawn before the zoom boost: stored positions and compact sizes, or detailed cards spread apart.
  // Detailed cards: cost and timing from the Hub, a clock that ticks while anything works.
  const busyChatKey = React.useMemo(
    () => Object.entries(chatNodeStateById).filter(([, state]) => state.busy).map(([nodeId]) => nodeId).sort().join('|'),
    [chatNodeStateById],
  );
  const { activity: chatActivityByNodeId, steps: chatStepsByNodeId } = useCanvasChatActivity(busyChatKey);
  const chatNodesByDroneId = React.useMemo(() => {
    const out: Record<string, Array<(typeof nodes)[number]>> = {};
    for (const node of nodes) {
      const chatRef = parseCanvasChatNodeId(node.droneId);
      if (!chatRef) continue;
      (out[chatRef.droneId] ??= []).push(node);
    }
    return out;
  }, [nodes]);
  // A drone card says its state unless its chats are on the canvas to say their own: a one-chat drone, or one shown
  // without its chats, says it here.
  const droneCardShowsState = React.useCallback((droneId: string) => {
    const drone = droneById[droneId];
    const chatCount = (drone?.chats?.length ?? 0) + (drone?.sideChats?.length ?? 0);
    return chatCount <= 1 || !chatNodesByDroneId[droneId]?.length;
  }, [chatNodesByDroneId, droneById]);
  // A card is as wide as its name, beside its state and a drone's runtime icon.
  const detailedWidthByNodeId = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const node of nodes) {
      const canvasDroneId = parseCanvasDroneNodeId(node.droneId);
      const label = node.droneId === inlineRenamingDroneId
        ? inlineRenameDraft
        : canvasDroneId
          ? String(effectiveDroneNameById[canvasDroneId] ?? '').trim() || canvasDroneId
          : parseCanvasChatNodeId(node.droneId)?.chatName ?? node.label;
      // A group, workspace, file or worktree has an icon where a chat has its state.
      const otherItem = topicBoard?.cardByNodeId[node.droneId]?.item;
      const itemCard = Boolean(otherItem && otherItem.kind !== 'drone' && otherItem.kind !== 'chat');
      out[node.droneId] = detailedCardWidthPx(nodeLabelWidthPx(label), {
        runtimeIcon: Boolean(canvasDroneId) || itemCard,
        stateSlot: !itemCard && (!canvasDroneId || droneCardShowsState(canvasDroneId)),
      }) + sideChatSquaresWidthPx(sideChatSquaresByNodeId[node.droneId]?.length ?? 0);
    }
    return out;
  }, [droneCardShowsState, effectiveDroneNameById, inlineRenameDraft, inlineRenamingDroneId, nodes, sideChatSquaresByNodeId, topicBoard]);
  // What every chat on the canvas has cost, each counted once: a drone card stands for all its chats.
  const canvasCost = React.useMemo(() => {
    const chatIds = new Set<string>();
    for (const node of nodes) {
      const canvasDroneId = parseCanvasDroneNodeId(node.droneId);
      if (canvasDroneId) {
        for (const chatName of droneChatNames(droneById[canvasDroneId])) chatIds.add(createCanvasChatNodeId(canvasDroneId, chatName));
      } else if (parseCanvasChatNodeId(node.droneId)) chatIds.add(node.droneId);
    }
    const total = [...chatIds].reduce((sum, id) => sum + (chatActivityByNodeId[id]?.estimatedCost ?? 0), 0);
    return total > 0 ? costText({ estimatedCost: total }) : null;
  }, [chatActivityByNodeId, droneById, nodes]);
  // Card sizes as drawn.
  const viewSizeById = React.useMemo(() => {
    const out: Record<string, CanvasNodeSize> = {};
    for (const node of nodes) {
      out[node.droneId] = { width: detailedWidthByNodeId[node.droneId] ?? DETAILED_CARD_WIDTH_PX, height: DETAILED_CARD_HEIGHT_PX };
    }
    return out;
  }, [detailedWidthByNodeId, nodes]);
  const viewSizeByIdRef = React.useRef(viewSizeById);
  viewSizeByIdRef.current = viewSizeById;
  const shownNodeIdsRef = React.useRef(nodeOrder);
  shownNodeIdsRef.current = nodeOrder;
  /** Compact bounds at the stored positions, read when needed: positions change without rendering the dock. */
  const readCompactNodeBounds = React.useCallback((): Record<string, CanvasRect> => {
    const sizeById: Record<string, CanvasNodeSize> = {};
    for (const node of nodes) {
      sizeById[node.droneId] = {
        width: nodeWidthByDroneId[node.droneId] ?? NODE_MIN_WIDTH_PX,
        height: nodeHeightByDroneId[node.droneId] ?? NODE_HEIGHT_PX,
      };
    }
    return viewBoundsOf(getView().nodesByDroneId, nodeOrder, sizeById, NO_CARD_SPREAD);
  }, [getView, nodeHeightByDroneId, nodeOrder, nodeWidthByDroneId, nodes]);
  const droneNodeByDroneId = React.useMemo(() => {
    const out: Record<string, (typeof nodes)[number]> = {};
    for (const node of nodes) {
      if (isCanvasDraftNodeId(node.droneId)) continue;
      const canvasDroneId = parseCanvasDroneNodeId(node.droneId);
      if (canvasDroneId && !out[canvasDroneId]) out[canvasDroneId] = node;
    }
    return out;
  }, [nodes]);
  const preferredNodeByDroneId = React.useMemo(() => {
    const out: Record<string, (typeof nodes)[number]> = { ...droneNodeByDroneId };
    for (const node of nodes) {
      if (isCanvasDraftNodeId(node.droneId)) continue;
      const chatRef = parseCanvasChatNodeId(node.droneId);
      if (!chatRef) continue;
      const current = out[chatRef.droneId];
      if (current && parseCanvasDroneNodeId(current.droneId)) continue;
      if (!current) {
        out[chatRef.droneId] = node;
        continue;
      }
      const currentChat = parseCanvasChatNodeId(current.droneId);
      if (currentChat?.chatName !== 'default' && chatRef.chatName === 'default') {
        out[chatRef.droneId] = node;
      }
    }
    return out;
  }, [droneNodeByDroneId, nodes]);
  // The global canvas has no board members: read each chat card's source from its drone's summary.
  const edgeForkSourceNodeIdByNodeId = React.useMemo(() => {
    if (droneScope) return forkSourceNodeIdByNodeId;
    const out: Record<string, string> = {};
    for (const [droneId, chatNodes] of Object.entries(chatNodesByDroneId)) {
      const drone = droneById[droneId];
      if (!drone) continue;
      for (const node of chatNodes) {
        const chatName = parseCanvasChatNodeId(node.droneId)?.chatName;
        if (!chatName) continue;
        const sourceChatName = drone.chatCloneSources?.[chatName]
          ?? drone.sideChats?.find((sideChat) => sideChat.name === chatName)?.sourceChatName;
        if (sourceChatName && sourceChatName !== chatName) out[node.droneId] = createCanvasChatNodeId(droneId, sourceChatName);
      }
    }
    return out;
  }, [chatNodesByDroneId, droneById, droneScope, forkSourceNodeIdByNodeId]);
  // A chat's line to the worktree it works in, when that worktree has a card here.
  const worktreeNodeIdByChatNodeId = React.useMemo(() => {
    const out: Record<string, string> = {};
    if (!topicBoard) return out;
    const worktreeCards = new Set(topicBoard.cards.filter((card) => card.item.kind === 'worktree').map((card) => card.nodeId));
    if (worktreeCards.size === 0) return out;
    for (const node of nodes) {
      const chat = parseCanvasChatNodeId(node.droneId);
      const worktree = chat ? droneById[chat.droneId]?.chatWorktrees?.[chat.chatName] : null;
      if (!chat || !worktree) continue;
      const worktreeNodeId = topicItemNodeId({ kind: 'worktree', droneId: chat.droneId, path: worktree.path, branch: worktree.branch });
      if (worktreeCards.has(worktreeNodeId)) out[node.droneId] = worktreeNodeId;
    }
    return out;
  }, [droneById, nodes, topicBoard]);
  const selectedDroneIdSet = React.useMemo(() => new Set(selectedDroneIds), [selectedDroneIds]);
  // The open chat's accent edge says which chat is in sight. In the full view the main chat shows only in its panel,
  // so with the panel closed no chat is open to show.
  const openChatShown = useCanvasFullViewStore((state) => !state.fullView || state.chatPanelOpen);
  // In the full view, clearing the selection on a board closes the chat panel: nothing is picked to read. A move to
  // another board brings that board's own selection, which says nothing about the chat.
  const previousSelectionRef = React.useRef({ boardKey, count: selectedDroneIds.length });
  React.useEffect(() => {
    const previous = previousSelectionRef.current;
    previousSelectionRef.current = { boardKey, count: selectedDroneIds.length };
    if (previous.boardKey === boardKey && previous.count > 0 && selectedDroneIds.length === 0) closeCanvasChatPanel();
  }, [boardKey, selectedDroneIds.length]);
  const busySeenAtRef = React.useRef<Record<string, number>>({});
  const busySeenAt = React.useMemo(() => {
    const busy = busyChatKey ? busyChatKey.split('|') : [];
    const next: Record<string, number> = {};
    for (const nodeId of busy) next[nodeId] = busySeenAtRef.current[nodeId] ?? Date.now();
    busySeenAtRef.current = next;
    return next;
  }, [busyChatKey]);
  const [cardNowMs, setCardNowMs] = React.useState(() => Date.now());
  React.useEffect(() => {
    setCardNowMs(Date.now());
    const timer = setInterval(() => setCardNowMs(Date.now()), busyChatKey ? 1000 : 30_000);
    return () => clearInterval(timer);
  }, [busyChatKey]);
  const cardHover = React.useMemo(() => createCardHover(), []);
  // The steps panel sits at the bottom left, above the message bar wherever the two would overlap.
  const [stepsPanelBottomPx, setStepsPanelBottomPx] = React.useState(8);
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const bar = viewport?.querySelector<HTMLElement>('[data-canvas-message-bar]');
    if (!viewport || !bar) return;
    const place = () => {
      const area = viewport.getBoundingClientRect();
      const rect = bar.getBoundingClientRect();
      const overlaps = !bar.hidden && rect.height > 0 && rect.left - area.left < 8 + CANVAS_STEPS_PANEL_WIDTH_PX + 8;
      setStepsPanelBottomPx(overlaps ? Math.round(area.bottom - rect.top) + 8 : 8);
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(viewport);
    observer?.observe(bar);
    // Showing or hiding the bar changes no size: watch its hidden attribute too.
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(place);
    mutations?.observe(bar, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    return () => { observer?.disconnect(); mutations?.disconnect(); };
  }, []);
  const detailCacheRef = React.useRef<Record<string, { key: string; card: DetailedCard }>>({});
  const detailByNodeId = React.useMemo(() => {
    const chatInput = (droneId: string, chatName: string) => {
      const nodeId = createCanvasChatNodeId(droneId, chatName);
      const state = chatNodeStateById[nodeId];
      const drone = droneById[droneId];
      const activity = chatActivityByNodeId[nodeId] ?? null;
      return {
        activity,
        card: deriveDetailedCard({
          busy: Boolean(state?.busy),
          unread: Boolean(state?.unreadAgentMessage),
          approval: Boolean(drone?.approvalChats?.includes(chatName)),
          queued: Boolean(drone?.queuedChats?.includes(chatName)),
          statusOk: state?.statusOk ?? true,
          statusError: state?.statusError ?? null,
          hubPhase: state?.hubPhase ?? null,
          hubMessage: state?.hubMessage ?? null,
          lastAgentSnippet: state?.lastAgentSnippet ?? null,
          activity,
          steps: chatStepsByNodeId[nodeId] ?? null,
          busySeenAt: busySeenAt[nodeId] ?? null,
        }, cardNowMs),
      };
    };
    const out: Record<string, DetailedCard> = {};
    const cache = detailCacheRef.current;
    const nextCache: typeof cache = {};
    for (const node of nodes) {
      let card: DetailedCard;
      if (isCanvasDraftNodeId(node.droneId)) {
        const prompt = String(draftPromptByNodeId[node.droneId] ?? '').replace(/\s+/g, ' ').trim();
        card = { state: 'idle', icon: 'idle', label: 'draft', showState: true, unread: false, text: prompt || 'Write a message to start a drone', clock: '', workingSince: null, cost: '', costTitle: '', pips: null, stepsTitle: '', steps: null, stepsStale: false };
      } else {
        const canvasDroneId = parseCanvasDroneNodeId(node.droneId);
        const chatRef = canvasDroneId ? null : parseCanvasChatNodeId(node.droneId);
        if (canvasDroneId) {
          const drone = droneById[canvasDroneId];
          const chatNames = [...(drone?.chats ?? []), ...(drone?.sideChats ?? []).map((chat) => chat.name)];
          const chats = droneChatNames(drone).map((chatName) => chatInput(canvasDroneId, chatName));
          const showState = droneCardShowsState(canvasDroneId);
          card = { ...combineDetailedCards(chats.map((chat) => chat.card), chats.map((chat) => chat.activity), cardNowMs, chatNames.length), showState };
        } else if (chatRef) {
          card = chatInput(chatRef.droneId, chatRef.chatName).card;
        } else continue;
      }
      // Same content, same object: a card re-renders only when what it shows changes.
      const key = JSON.stringify(card);
      const cached = cache[node.droneId];
      nextCache[node.droneId] = cached && cached.key === key ? cached : { key, card };
      out[node.droneId] = nextCache[node.droneId].card;
    }
    // A side chat's square says its state like a card would. Its approval is its own, not the drone's.
    for (const square of Object.values(sideChatSquaresByNodeId).flat()) {
      const chatRef = parseCanvasChatNodeId(square.nodeId);
      if (!chatRef) continue;
      const input = chatInput(chatRef.droneId, chatRef.chatName);
      const sideChat = droneById[chatRef.droneId]?.sideChats?.find((chat) => chat.name === chatRef.chatName);
      const card = sideChat?.approval && input.card.state !== 'need' ? { ...input.card, state: 'need' as const, icon: 'approval' as const } : input.card;
      const key = JSON.stringify(card);
      const cached = cache[square.nodeId];
      nextCache[square.nodeId] = cached && cached.key === key ? cached : { key, card };
      out[square.nodeId] = nextCache[square.nodeId].card;
    }
    detailCacheRef.current = nextCache;
    return out;
  }, [busySeenAt, cardNowMs, chatActivityByNodeId, chatNodeStateById, chatNodesByDroneId, chatStepsByNodeId, draftPromptByNodeId, droneById, droneCardShowsState, nodes, sideChatSquaresByNodeId]);
  const selectedDraftNodeId = React.useMemo(() => {
    if (selectedDroneIds.length !== 1) return null;
    const id = String(selectedDroneIds[0] ?? '').trim();
    if (!id || !isCanvasDraftNodeId(id)) return null;
    return id;
  }, [selectedDroneIds]);
  const selectedDraftPrompt = selectedDraftNodeId
    ? String(draftPromptByNodeId[selectedDraftNodeId] ?? '')
    : '';
  const selectedMessageDraft = selectedDraftNodeId ? selectedDraftPrompt : messageDraft;
  // What the composer edits: the selected draft card's message, or the message for the selected chats. With nothing
  // selected it keeps editing the last one, so its text and attachments stay until something else is selected.
  const composerDraftNodeIdRef = React.useRef<string | null>(null);
  if (selectedDroneIds.length > 0) composerDraftNodeIdRef.current = selectedDraftNodeId;
  else if (composerDraftNodeIdRef.current && !nodeMetaById[composerDraftNodeIdRef.current]) composerDraftNodeIdRef.current = null;
  const composerDraftNodeId = composerDraftNodeIdRef.current;
  const composerDraft = composerDraftNodeId ? String(draftPromptByNodeId[composerDraftNodeId] ?? '') : messageDraft;
  // A drone card sends to one of its chats: resolve it here so the composer names that chat.
  const selectedMessageTargets = React.useMemo(
    () => collectUniqueChatTargets(selectedDroneIds.filter((id) => !isCanvasDraftNodeId(id)), droneById),
    [droneById, selectedDroneIds],
  );
  const selectedMessageLabel = React.useMemo(() => {
    const draftLabels = selectedDroneIds
      .filter(isCanvasDraftNodeId)
      .map((id) => String(nodeMetaById[id]?.label ?? '').trim() || 'Untitled');
    const chatLabels = selectedMessageTargets.map((target) => {
      const droneName = String(effectiveDroneNameById[target.droneId] ?? '').trim() || target.droneId;
      return `${target.chatName} (${droneName})`;
    });
    return formatMessageTargetLabel([...chatLabels, ...draftLabels]);
  }, [effectiveDroneNameById, nodeMetaById, selectedDroneIds, selectedMessageTargets]);
  const controlsDisabled = messageSending;
  // A new drone (a draft card) or a new chat on a drone's canvas is set up from the composer.
  const selectedDraftChat = React.useMemo(() => {
    if (!autoMembers || selectedMessageTargets.length !== 1 || selectedDroneIds.length !== 1) return null;
    const target = selectedMessageTargets[0];
    const drone = droneById[target.droneId];
    return drone?.draftChats?.[target.chatName] === true ? target : null;
  }, [autoMembers, droneById, selectedDroneIds.length, selectedMessageTargets]);
  // The canvas keeps its own settings for new drones and chats. The first time, they start from the app's.
  const storedNewCardSettings = useDroneCanvasStore((s) => s.newCardSettings);
  const newCardSettings = React.useMemo((): CanvasNewCardSettings => {
    if (storedNewCardSettings) return storedNewCardSettings;
    const ui = useDroneHubUiStore.getState();
    return {
      agentKey: String(spawnAgentKey ?? '').trim() || 'builtin:cursor',
      model: String(spawnModel ?? '').trim(),
      reasoning: String(ui.spawnReasoning ?? '').trim(),
      permissionMode: ui.spawnAgentPermissionMode,
      approvalPolicy: ui.spawnApprovalPolicy,
    };
  }, [spawnAgentKey, spawnModel, storedNewCardSettings]);
  React.useEffect(() => {
    if (!storedNewCardSettings) useDroneCanvasStore.getState().setNewCardSettings(newCardSettings);
  }, [newCardSettings, storedNewCardSettings]);
  const newCardAgent = React.useMemo(
    () => resolveAgentKey(newCardSettings.agentKey),
    [newCardSettings.agentKey, resolveAgentKey],
  );
  const newCardConfiguration = React.useMemo(
    () => newChatConfigurationForAgent(newCardAgent, newCardSettings),
    [newCardAgent, newCardSettings],
  );
  const newCardAgentLabel = React.useMemo(() => {
    for (const entry of spawnAgentMenuEntries) {
      if (entry.kind !== 'separator' && entry.value === newCardSettings.agentKey && typeof entry.label === 'string') {
        return entry.label;
      }
    }
    if (newCardAgent.kind === 'custom') return newCardAgent.label || newCardAgent.id;
    return BUILTIN_AGENT_OPTIONS.find((option) => option.key === newCardSettings.agentKey)?.label ?? newCardSettings.agentKey;
  }, [newCardAgent, newCardSettings.agentKey, spawnAgentMenuEntries]);
  // A new chat that has had no message yet follows the settings as they change, as in its own composer.
  const applyNewCardSettings = React.useCallback((next: CanvasNewCardSettings) => {
    useDroneCanvasStore.getState().setNewCardSettings(next);
    if (!selectedDraftChat) return;
    const { droneId, chatName } = selectedDraftChat;
    const configuration = newChatConfigurationForAgent(resolveAgentKey(next.agentKey), next);
    const settings = {
      agent: configuration.agent,
      model: configuration.model ?? null,
      reasoning: configuration.reasoning ?? null,
      agentPermissionMode: configuration.agentPermissionMode,
      ...(configuration.approvalPolicy ? { approvalPolicy: configuration.approvalPolicy } : {}),
    };
    void requestJson(`/api/drones/${encodeURIComponent(droneId)}/chats/${chatPathRef(droneId, chatName)}/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settings),
    }).then(() => {
      // The chat may be open beside the canvas: it takes the new agent too, not only the model.
      const key = chatRuntimeCacheKey(droneId, chatName);
      const info = readChatRuntimeSnapshot(key)?.chatInfo;
      if (info) writeChatRuntimeCache(key, { chatInfo: { ...info, ...settings } });
      window.dispatchEvent(new CustomEvent('drone-hub:chat-model-settings-changed', { detail: { droneId, chatName, settings } }));
    }).catch((error: unknown) => {
      setMessageError(`Could not update "${chatName}": ${error instanceof Error ? error.message : String(error)}`);
    });
  }, [resolveAgentKey, selectedDraftChat]);
  const newCardModelPicker = useCanvasModelPicker({
    agent: newCardAgent,
    agentKey: newCardSettings.agentKey,
    model: newCardSettings.model,
    reasoning: newCardSettings.reasoning,
    onChange: (patch) => {
      const next = { ...newCardSettings, ...patch };
      rememberAgentModelPick(next.agentKey, { model: next.model, reasoning: next.reasoning });
      applyNewCardSettings(next);
    },
    disabled: controlsDisabled,
  });
  // Messages to chats that already exist keep their own settings, with a one-off override instead of this picker.
  const messagingExistingChats = selectedMessageTargets.some(
    (target) => droneById[target.droneId]?.draftChats?.[target.chatName] !== true,
  );
  const newCardRuntimePicker = messagingExistingChats ? null : (
    <ChatComposerRuntimePicker config={{
      agent: {
        value: newCardSettings.agentKey,
        label: newCardAgentLabel,
        entries: spawnAgentMenuEntries,
        onChange: (key) => applyNewCardSettings(
          canvasSettingsForAgent(newCardSettings, key, resolveAgentKey(key), rememberedAgentModelPick(key)),
        ),
        disabled: controlsDisabled,
      },
      model: newCardModelPicker,
      choiceGroups: agentAccessChoiceGroups({
        permissionMode: newCardSettings.permissionMode,
        onPermissionModeChange: (permissionMode) => applyNewCardSettings({ ...newCardSettings, permissionMode }),
        approvalPolicy: newCardSettings.approvalPolicy,
        onApprovalPolicyChange: (approvalPolicy) => applyNewCardSettings({ ...newCardSettings, approvalPolicy }),
        ...agentAccessSupport(newCardAgent),
        disabled: controlsDisabled,
      }),
    }} />
  );
  // A topic keeps its own repository for new drones; the global board uses the app's.
  const normalizedCreateRepoPath = String((activeTopic ? activeTopic.repoPath || createRepoPath : createRepoPath) ?? '').trim();
  const changeCreateRepoPath = React.useCallback((next: string) => {
    if (activeTopicId) setTopicRepoPath(activeTopicId, next);
    else onCreateRepoPathChange(next);
  }, [activeTopicId, onCreateRepoPathChange]);
  const normalizedCreateGroup = String(createGroup ?? '');
  // Where a new drone made here starts: inside a drone group, in that group's repository.
  const draftRepoPath = enteredGroup?.kind === 'drone-group' && enteredGroup.repoPath ? enteredGroup.repoPath : normalizedCreateRepoPath;
  // The drone new chats made here go to ('' for a new drone each): a topic keeps its choice on the Hub, the global
  // board on this device. Inside a chat group they go to its drone; inside other groups, to new drones.
  const globalChatDroneId = useDroneCanvasStore((s) => s.globalChatDroneId);
  const storedBoardChatDroneId = enteredGroup?.kind === 'chat-group'
    ? enteredGroup.droneId
    : enteredGroup ? '' : activeTopic ? activeTopic.chatDroneId ?? '' : globalChatDroneId;
  const boardChatDroneId = storedBoardChatDroneId && droneById[storedBoardChatDroneId] ? storedBoardChatDroneId : '';
  const rememberChatDrone = React.useCallback((droneId: string) => {
    // Inside a group the choice is the draft's own.
    if (enteredGroup) return;
    if (activeTopicId) setTopicChatDrone(activeTopicId, droneId);
    else useDroneCanvasStore.getState().setGlobalChatDroneId(droneId);
  }, [activeTopicId, enteredGroup]);
  // What the draft picker offers. Inside a drone group a new drone goes there, in its repository.
  const draftRepoPaths = React.useMemo(() => {
    if (enteredGroup?.kind === 'drone-group') return [draftRepoPath];
    const paths = createRepoMenuEntries.flatMap((entry) => (entry.kind === 'separator' ? [] : [entry.value]));
    return paths.includes(draftRepoPath) ? paths : [draftRepoPath, ...paths];
  }, [createRepoMenuEntries, draftRepoPath, enteredGroup]);
  // The drones on this board first, then the others by name.
  const draftTargetDrones = React.useMemo((): DraftTargetDrone[] => {
    const describe = (drone: DroneSummary): DraftTargetDrone => ({
      id: drone.id,
      name: String(effectiveDroneNameById[drone.id] ?? '').trim() || drone.id,
      repoPath: String(drone.repoPath ?? '').trim(),
    });
    const here = topicDrones.map(describe);
    const others = Object.values(droneById)
      .filter((drone) => !here.some((shown) => shown.id === drone.id))
      .map(describe)
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...here, ...others];
  }, [droneById, effectiveDroneNameById, topicDrones]);
  const changeDraftTarget = React.useCallback((next: { droneId: string } | { repoPath: string }) => {
    if (!selectedDraftNodeId) return;
    if ('droneId' in next) {
      setDraftDroneForNode(selectedDraftNodeId, next.droneId);
      rememberChatDrone(next.droneId);
      return;
    }
    setDraftDroneForNode(selectedDraftNodeId, '');
    rememberChatDrone('');
    if (enteredGroup?.kind !== 'drone-group') changeCreateRepoPath(next.repoPath);
  }, [changeCreateRepoPath, enteredGroup, rememberChatDrone, selectedDraftNodeId, setDraftDroneForNode]);
  /** The drone a draft's chat goes to, while it is there; '' for a new drone. */
  const draftTargetDroneId = React.useCallback((draftNodeId: string) => {
    const droneId = String(draftDroneByNodeId[draftNodeId] ?? '');
    return droneId && droneById[droneId] ? droneId : '';
  }, [draftDroneByNodeId, droneById]);
  const {
    createDraftShortcutBinding,
    focusPrimaryChatInputShortcutBinding,
    showCanvasLastMessagePreviews,
    setShowCanvasLastMessagePreviews,
    hideSideChatWindowsWithCanvas,
    setHideSideChatWindowsWithCanvas,
  } = useDroneHubUiStore(
    useShallow((s) => ({
      createDraftShortcutBinding: s.shortcutBindings.createDraftDrone,
      focusPrimaryChatInputShortcutBinding: s.shortcutBindings.focusPrimaryChatInput,
      showCanvasLastMessagePreviews: s.showCanvasLastMessagePreviews,
      setShowCanvasLastMessagePreviews: s.setShowCanvasLastMessagePreviews,
      hideSideChatWindowsWithCanvas: s.hideSideChatWindowsWithCanvas,
      setHideSideChatWindowsWithCanvas: s.setHideSideChatWindowsWithCanvas,
    })),
  );

  // The organized board: chats in the sidebar's order, each tree of clones and created chats together, packed to fit
  // the pane. It is laid out again when a chat comes, goes or is renamed, the pane resizes or previews show; nothing
  // else moves it.
  const [organizedViewportSize, setOrganizedViewportSize] = React.useState<{ width: number; height: number } | null>(null);
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!organized || !viewport) return;
    const measure = () => {
      const width = Math.round(viewport.clientWidth);
      const height = Math.round(viewport.clientHeight);
      setOrganizedViewportSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(viewport);
    return () => observer?.disconnect();
  }, [organized]);
  // Canvas node id of a chat -> the chat that created it, when it was not cloned from one: its line on the board.
  const createdSourceNodeIdByNodeId = React.useMemo(() => {
    const out: Record<string, string> = {};
    if (!organized || !boardDroneId) return out;
    const creators = JSON.parse(boardChatCreatorsKey) as Record<string, string>;
    for (const member of cardMembers) {
      const creator = creators[member.chatName];
      if (creator && !member.sourceNodeId) out[member.nodeId] = createCanvasChatNodeId(boardDroneId, creator);
    }
    return out;
  }, [boardChatCreatorsKey, boardDroneId, cardMembers, organized]);
  // Everything the layout depends on, as one string: summaries and widths are rebuilt often without changing.
  const organizedLayoutInput = React.useMemo(() => {
    if (!organized || !boardDroneId || !organizedViewportSize) return '';
    // The Hub lists a drone's chats sorted by name. A chat it has not confirmed yet goes where that will put it, so a
    // new chat does not show at the end and then jump into its place.
    const confirmed = new Set(boardChats ?? []);
    const names: string[] = [];
    for (const member of cardMembers) {
      if (confirmed.has(member.chatName) || names.length === 0) {
        names.push(member.chatName);
        continue;
      }
      const at = names.findIndex((name) => confirmed.has(name) && name > member.chatName);
      names.splice(at < 0 ? names.length : at, 0, member.chatName);
    }
    const tree = buildSidebarChatTree({
      droneId: boardDroneId,
      chatNames: orderSidebarEntries(names, sidebarChatOrder.order ?? [], (name) => name),
      groupPaths: sidebarChatOrder.groupPaths ?? [],
      groupByChat: sidebarChatOrder.groupByChat,
      nodeOrderByParent: sidebarChatOrder.nodeOrderByParent,
    });
    const rank = new Map<string, number>();
    for (const id of flattenSidebarChatTreeChatNodeIds(tree)) {
      const node = tree.nodesById[id];
      if (node?.kind === 'chat') rank.set(node.chatName, rank.size);
    }
    const memberByName = new Map(cardMembers.map((member) => [member.chatName, member]));
    const ordered = [...names].sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity));
    return JSON.stringify({
      cards: ordered.map((chatName) => {
        const member = memberByName.get(chatName)!;
        return {
          nodeId: member.nodeId,
          width: detailedCardWidthPx(nodeLabelWidthPx(chatName), { runtimeIcon: false, stateSlot: true })
            + sideChatSquaresWidthPx(sideChatSquaresByNodeId[member.nodeId]?.length ?? 0),
          parentNodeId: member.sourceNodeId ?? createdSourceNodeIdByNodeId[member.nodeId] ?? null,
        };
      }),
      // A latest reply shows above its card, and a worktree's branch below it: rows make room for them.
      rowGap: showCanvasLastMessagePreviews ? 62 : cardMembers.some((member) => boardDrone?.chatWorktrees?.[member.chatName]) ? 22 : 12,
      ...organizedViewportSize,
    });
  }, [boardChats, boardDroneId, cardMembers, createdSourceNodeIdByNodeId, organized, organizedViewportSize, showCanvasLastMessagePreviews,
    sideChatSquaresByNodeId, sidebarChatOrder, boardDrone?.chatWorktrees]);
  const organizedLayout = React.useMemo((): OrganizedLayout | null => {
    if (!organizedLayoutInput) return null;
    const input = JSON.parse(organizedLayoutInput);
    return layoutOrganizedBoard(input.cards, {
      cardHeight: DETAILED_CARD_HEIGHT_PX,
      rowGap: input.rowGap,
      viewportWidth: input.width,
      viewportHeight: input.height,
      // The canvas composer floats over the bottom of the board.
      bottomInset: 60,
    });
  }, [organizedLayoutInput]);
  const organizedLayoutRef = React.useRef(organizedLayout);
  organizedLayoutRef.current = organizedLayout;
  // Cards dragged on the organized board fold into the card they are dropped on, or one card goes before or after
  // another with the same parent: the card lights up, or a line shows where.
  const [organizedDrop, setOrganizedDrop] = React.useState<OrganizedDrop | null>(null);
  const sidebarChatSet = React.useMemo(() => new Set(boardChats ?? []), [boardChats]);
  const sidebarChatSetRef = React.useRef(sidebarChatSet);
  sidebarChatSetRef.current = sidebarChatSet;
  // Read when a drag ends, so the window listeners need not follow every summary refresh.
  const organizedMoveRef = React.useRef({ boardDrone, boardDroneId, onMoveSidebar, squares: sideChatSquaresByNodeId });
  organizedMoveRef.current = { boardDrone, boardDroneId, onMoveSidebar, squares: sideChatSquaresByNodeId };
  const organizedDropAtPoint = React.useCallback((nodeIds: readonly string[], clientX: number, clientY: number): OrganizedDrop | null => {
    const layout = organizedLayoutRef.current;
    const viewport = viewportRef.current;
    if (!layout || !viewport || nodeIds.length === 0) return null;
    const rect = viewport.getBoundingClientRect();
    const { panX, panY, scale } = getView();
    const drop = organizedDropAt(layout, nodeIds, { x: (clientX - rect.left - panX) / scale, y: (clientY - rect.top - panY) / scale });
    if (drop?.kind !== 'slot') return drop;
    // Only chats the sidebar lists can move there: one still being made has no place there yet.
    const listed = (nodeId: string) => sidebarChatSetRef.current.has(parseCanvasChatNodeId(nodeId)?.chatName ?? '');
    return organizedMoveRef.current.onMoveSidebar && listed(nodeIds[0]!) && listed(drop.slot.targetId) ? drop : null;
  }, [getView]);
  const moveOrganizedChat = React.useCallback((movedId: string, slot: Extract<OrganizedDrop, { kind: 'slot' }>['slot']) => {
    const { boardDrone, boardDroneId, onMoveSidebar } = organizedMoveRef.current;
    const moved = parseCanvasChatNodeId(movedId);
    const over = parseCanvasChatNodeId(slot.targetId);
    if (!moved || !over || !boardDroneId || !onMoveSidebar) return;
    const ui = useDroneHubUiStore.getState();
    const intent = organizedChatMoveIntent({
      droneId: boardDroneId,
      chatNames: orderSidebarEntries(normalizedDroneChats(boardDrone), ui.sidebarChatOrderByDrone[boardDroneId] ?? [], (name) => name),
      groupPaths: ui.sidebarChatGroupPathsByDrone[boardDroneId] ?? [],
      groupByChat: ui.sidebarChatGroupByChat,
      nodeOrderByParent: ui.sidebarChatNodeOrderByParent,
      activeChatName: moved.chatName,
      overChatName: over.chatName,
      placement: slot.placement,
    });
    if (intent) void onMoveSidebar(intent);
  }, []);
  /** Folds cards into another: each, and the cards that came from it, which come back out with it. */
  const foldOrganizedCards = React.useCallback((nodeIds: readonly string[], targetId: string) => {
    const layout = organizedLayoutRef.current;
    const { boardDroneId } = organizedMoveRef.current;
    const host = parseCanvasChatNodeId(targetId)?.chatName;
    if (!layout || !boardDroneId || !host) return;
    const moving = new Set(nodeIds);
    // A card whose parent goes too goes with its parent.
    const leads = nodeIds.filter((id) => {
      for (let at = layout.parentOf[id]; at; at = layout.parentOf[at]) if (moving.has(at)) return false;
      return true;
    });
    const chatOf = (nodeId: string) => parseCanvasChatNodeId(nodeId)?.chatName ?? '';
    const followers = new Map(leads.map((lead) => [
      chatOf(lead), [...organizedCardsWith(layout, [lead])].filter((id) => id !== lead).map(chatOf).filter(Boolean),
    ]));
    const folds = useDroneCanvasStore.getState().chatFoldsByDrone[boardDroneId];
    setChatFolds(boardDroneId, foldChats(folds, leads.map(chatOf), (lead) => followers.get(lead) ?? [], host));
  }, [setChatFolds]);
  // A square dragged off its card comes out as a card, with what was folded with it; onto another card, it moves
  // there. Shift takes every square on the card. A small stack follows the pointer meanwhile.
  const [squareGhost, setSquareGhost] = React.useState<{ x: number; y: number; count: number } | null>(null);
  /** Set once a square drag moves, so the click that ends it on the square does not open its chat. */
  const squareDragMovedRef = React.useRef(false);
  /** Each side chat's source, read when a square drag ends. */
  const boardSideChatSourcesRef = React.useRef(new Map<string, string>());
  boardSideChatSourcesRef.current = new Map((boardSideChats ?? []).map((chat) => [chat.name, String(chat.sourceChatName ?? '').trim()]));
  const startSquareDrag = React.useCallback((hostId: string, square: CanvasSideChatSquare, event: React.MouseEvent) => {
    squareDragMovedRef.current = false;
    if (topicBoardRef.current) {
      startTopicSquareDrag(hostId, square, event);
      return;
    }
    const viewport = viewportRef.current;
    const { boardDroneId, squares } = organizedMoveRef.current;
    if (event.button !== 0 || !organizedLayoutRef.current || !viewport || !boardDroneId) return;
    event.preventDefault();
    const moving = event.shiftKey ? (squares[hostId] ?? []) : [square];
    const startX = event.clientX;
    const startY = event.clientY;
    /** The card under the pointer; undefined outside the board, where a drop does nothing. */
    const cardAt = (clientX: number, clientY: number): string | null | undefined => {
      const layout = organizedLayoutRef.current;
      const rect = viewport.getBoundingClientRect();
      if (!layout || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return undefined;
      const { panX, panY, scale } = getView();
      const x = (clientX - rect.left - panX) / scale;
      const y = (clientY - rect.top - panY) / scale;
      for (const [id, card] of Object.entries(layout.cardRects)) {
        if (x >= card.x && x <= card.x + card.width && y >= card.y && y <= card.y + card.height) return id;
      }
      return null;
    };
    const onMove = (moveEvent: MouseEvent) => {
      if (!squareDragMovedRef.current && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_MOVE_THRESHOLD_PX) return;
      squareDragMovedRef.current = true;
      const rect = viewport.getBoundingClientRect();
      setSquareGhost({ x: moveEvent.clientX - rect.left, y: moveEvent.clientY - rect.top, count: moving.length });
      const target = cardAt(moveEvent.clientX, moveEvent.clientY);
      const next: OrganizedDrop | null = target && target !== hostId ? { kind: 'fold', targetId: target } : null;
      setOrganizedDrop((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    const stop = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('blur', stop);
      setSquareGhost(null);
      setOrganizedDrop(null);
      // The click that ends the drag on the square comes right after this; a later one opens it again.
      if (squareDragMovedRef.current) setTimeout(() => { squareDragMovedRef.current = false; }, 0);
    };
    const onUp = (upEvent: MouseEvent) => {
      stop();
      if (!squareDragMovedRef.current) return;
      const target = cardAt(upEvent.clientX, upEvent.clientY);
      // Back on its own card, or off the board: nothing changes.
      if (target === hostId || target === undefined) return;
      const host = target ? parseCanvasChatNodeId(target)?.chatName ?? null : null;
      const sources = boardSideChatSourcesRef.current;
      const creators = boardChatCreatorsRef.current;
      // Side chats and created chats are squares until dragged out, so out they stay cards.
      const foldsByDefault = (name: string) => sources.has(name) || Boolean(creators[name]);
      let folds = useDroneCanvasStore.getState().chatFoldsByDrone[boardDroneId];
      const composer = new Set(moving.filter((item) => item.composer).map((item) => item.chatName));
      const leading = squaresLeading(folds, moving.map((item) => item.chatName), (name) => sources.get(name) || creators[name] || null);
      for (const chatName of leading) {
        if (host) folds = moveFoldedChat(folds, chatName, host);
        else if (!composer.has(chatName)) folds = unfoldChat(folds, chatName, foldsByDefault);
      }
      setChatFolds(boardDroneId, folds ?? {});
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('blur', stop);
  }, [getView, setChatFolds]);
  /**
   * On a topic, a drone shown without its chats carries them as squares: one dragged off onto the board comes out as a
   * card of its own (Shift: all of them), added to the topic where it is dropped.
   */
  const startTopicSquareDrag = React.useCallback((hostId: string, square: CanvasSideChatSquare, event: React.MouseEvent) => {
    const viewport = viewportRef.current;
    const droneId = parseCanvasDroneNodeId(hostId);
    if (event.button !== 0 || !viewport || !droneId) return;
    event.preventDefault();
    const names = event.shiftKey ? (topicBoardRef.current?.squaresByDroneNodeId[hostId] ?? []) : [square.chatName];
    const startX = event.clientX;
    const startY = event.clientY;
    const onMove = (moveEvent: MouseEvent) => {
      if (!squareDragMovedRef.current && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_MOVE_THRESHOLD_PX) return;
      squareDragMovedRef.current = true;
      const rect = viewport.getBoundingClientRect();
      setSquareGhost({ x: moveEvent.clientX - rect.left, y: moveEvent.clientY - rect.top, count: names.length });
    };
    const stop = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('blur', stop);
      setSquareGhost(null);
      if (squareDragMovedRef.current) setTimeout(() => { squareDragMovedRef.current = false; }, 0);
    };
    const onUp = (upEvent: MouseEvent) => {
      stop();
      if (!squareDragMovedRef.current) return;
      const rect = viewport.getBoundingClientRect();
      if (upEvent.clientX < rect.left || upEvent.clientX > rect.right || upEvent.clientY < rect.top || upEvent.clientY > rect.bottom) return;
      const hit = upEvent.view?.document.elementFromPoint(upEvent.clientX, upEvent.clientY) as HTMLElement | null;
      if (hit?.closest('[data-canvas-node="1"]')?.getAttribute('data-drone-id') === hostId) return;
      const drone = droneByIdRef.current[droneId];
      dropItemsOnTopicRef.current(names.map((chatName) => ({ kind: 'chat' as const, droneId, chatName, chatId: drone?.chatIds?.[chatName] ?? null })),
        pastePointRef.current({ x: upEvent.clientX, y: upEvent.clientY }));
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('blur', stop);
  }, []);
  const droneByIdRef = React.useRef(droneById);
  droneByIdRef.current = droneById;
  // Defined further down; read when a square drag ends.
  const dropItemsOnTopicRef = React.useRef<(items: CanvasTopicItem[], origin: { x: number; y: number }) => void>(() => {});
  const pastePointRef = React.useRef<(at?: { x: number; y: number }) => { x: number; y: number }>(() => ({ x: 0, y: 0 }));

  React.useLayoutEffect(() => {
    if (!organizedLayout) return;
    const view = getView();
    const spread = cardSpreadRef.current;
    const updates: Array<{ droneId: string; label: string; x: number; y: number }> = [];
    for (const member of cardMembers) {
      const position = organizedLayout.positions[member.nodeId];
      if (!position) continue;
      const x = Math.round((position.x / spread.x) * 10) / 10;
      const y = Math.round((position.y / spread.y) * 10) / 10;
      const node = view.nodesByDroneId[member.nodeId];
      if (node && node.label === member.chatName && Math.abs(node.x - x) < 0.05 && Math.abs(node.y - y) < 0.05) continue;
      updates.push({ droneId: member.nodeId, label: member.chatName, x, y });
    }
    const stale = Object.keys(view.nodesByDroneId).filter((nodeId) => !organizedLayout.positions[nodeId]);
    // A renamed chat keeps its card (and its selection) under the new name, rather than a new card replacing it.
    const gone: string[] = [];
    for (const nodeId of stale) {
      const renamedId = renamedChatNodeId(nodeId);
      if (renamedId && organizedLayout.positions[renamedId] && !view.nodesByDroneId[renamedId]) {
        replaceNodeId(nodeId, renamedId, parseCanvasChatNodeId(renamedId)?.chatName ?? null);
      } else gone.push(nodeId);
    }
    if (updates.length > 0) upsertNodes(updates);
    if (gone.length > 0) removeNodes(gone);
    const { panX, panY, scale } = organizedLayout.view;
    if (view.panX !== panX || view.panY !== panY || view.scale !== scale) setViewport(panX, panY, scale);
    // Members follow the layout input; the layout is what changes.
  }, [boardKey, organizedLayout]);

  React.useEffect(() => {
    const known = new Set(nodeOrder);
    for (const key of Object.keys(nodeElementByDroneIdRef.current)) {
      if (known.has(key)) continue;
      delete nodeElementByDroneIdRef.current[key];
    }
  }, [nodeOrder]);

  const focusMessageInput = React.useCallback(() => {
    requestAnimationFrame(() => {
      const input = viewportRef.current?.querySelector<HTMLTextAreaElement>('[data-canvas-message-bar] textarea');
      if (!input) return;
      input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
    });
  }, []);
  const focusViewportElement = React.useCallback(() => {
    viewportRef.current?.focus({ preventScroll: true });
  }, []);
  const focusViewport = React.useCallback(() => {
    requestAnimationFrame(() => {
      focusViewportElement();
    });
  }, [focusViewportElement]);

  const cancelInlineRename = React.useCallback(() => {
    setInlineRenameBusy(false);
    setInlineRenamingDroneId(null);
    setInlineRenameDraft('');
  }, []);

  const beginInlineRename = React.useCallback(
    (droneIdRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      // A file is renamed where it is; a worktree's branch is renamed, its folder stays.
      const topicCard = topicBoardRef.current?.cardByNodeId[droneId];
      if (topicCard && (topicCard.item.kind === 'file' || (topicCard.item.kind === 'worktree' && topicCard.item.branch))) {
        setSelectedDroneIds([droneId]);
        inlineRenameSettledRef.current = false;
        setInlineRenameBusy(false);
        setInlineRenamingDroneId(droneId);
        setInlineRenameDraft(topicCard.item.kind === 'worktree' ? topicCard.item.branch ?? '' : topicCard.label);
        setMessageError(null);
        return;
      }
      const canvasDroneId = parseCanvasDroneNodeId(droneId);
      if (canvasDroneId) {
        if (!onRenameDrone) return;
      } else if (!isCanvasDraftNodeId(droneId)) {
        const chatRef = parseCanvasChatNodeId(droneId);
        if (!chatRef) return;
        if (chatRef.chatName === 'default') return;
      }
      const node = nodeMetaById[droneId];
      if (!node) return;
      setSelectedDroneIds([droneId]);
      inlineRenameSettledRef.current = false;
      setInlineRenameBusy(false);
      setInlineRenamingDroneId(droneId);
      setInlineRenameDraft(canvasDroneId
        ? String(effectiveDroneNameById[canvasDroneId] ?? '').trim() || canvasDroneId
        : String(node.label ?? droneId));
      setMessageError(null);
    },
    [effectiveDroneNameById, nodeMetaById, onRenameDrone, setSelectedDroneIds],
  );

  const submitInlineRename = React.useCallback(async () => {
    const droneId = String(inlineRenamingDroneId ?? '').trim();
    if (!droneId) return;
    const newName = String(inlineRenameDraft ?? '').trim();
    const renamingCard = topicBoardRef.current?.cardByNodeId[droneId];
    const renamingItem = renamingCard?.item;
    if (renamingCard && (renamingItem?.kind === 'file' || renamingItem?.kind === 'worktree')) {
      const current = renamingItem.kind === 'worktree' ? renamingItem.branch ?? '' : renamingCard.label;
      if (!newName || newName === current) {
        cancelInlineRename();
        return;
      }
      setInlineRenameBusy(true);
      try {
        const next = renamingItem.kind === 'file' ? await renameFile(renamingItem, newName) : await renameWorktreeBranch(renamingItem, newName);
        const nextNodeId = topicItemNodeId(next);
        if (nextNodeId !== droneId) replaceNodeId(droneId, nextNodeId, parseTopicItemLabel(next));
        else upsertNodes([{ droneId, label: parseTopicItemLabel(next), x: getView().nodesByDroneId[droneId]?.x ?? 0, y: getView().nodesByDroneId[droneId]?.y ?? 0 }]);
        // An item of the topic or group follows; a folder's own entry is listed again.
        if (renamingCard.via === 'item' && itemContainer) {
          void changeCanvasTopics([
            { type: 'remove-items', container: itemContainer, keys: [canvasTopicItemKey(renamingItem)] },
            { type: 'add-items', container: itemContainer, items: [next] },
          ]);
        }
        if (renamingCard.via === 'member') reloadFolder();
        cancelInlineRename();
      } catch (err: any) {
        setMessageError(err?.message ?? String(err));
        inlineRenameSettledRef.current = false;
      } finally {
        setInlineRenameBusy(false);
      }
      return;
    }
    const renamingDroneId = parseCanvasDroneNodeId(droneId);
    const currentName = renamingDroneId
      ? String(effectiveDroneNameById[renamingDroneId] ?? '').trim() || renamingDroneId
      : String(nodeMetaById[droneId]?.label ?? '').trim();
    if (!newName || newName === currentName) {
      cancelInlineRename();
      return;
    }
    if (renamingDroneId) {
      if (!onRenameDrone) {
        cancelInlineRename();
        return;
      }
      setInlineRenameBusy(true);
      try {
        const result = await onRenameDrone(renamingDroneId, newName);
        if (result.ok) {
          setRenamedDroneNameById((prev) => ({ ...prev, [renamingDroneId]: newName }));
          cancelInlineRename();
          return;
        }
        setMessageError(String(result.error ?? 'Rename failed.'));
        // The field stays open for another try, and clicking away saves again.
        inlineRenameSettledRef.current = false;
      } catch (err: any) {
        setMessageError(err?.message ?? String(err));
        inlineRenameSettledRef.current = false;
      } finally {
        setInlineRenameBusy(false);
      }
      return;
    }
    if (isCanvasDraftNodeId(droneId)) {
      const node = getView().nodesByDroneId[droneId];
      if (!node) {
        cancelInlineRename();
        return;
      }
      upsertNodes([{ droneId, label: newName, x: node.x, y: node.y }]);
      cancelInlineRename();
      return;
    }
    const chatRef = parseCanvasChatNodeId(droneId);
    if (!chatRef) {
      cancelInlineRename();
      return;
    }
    if (!onRenameChat) {
      setMessageError('Chat rename is unavailable.');
      cancelInlineRename();
      return;
    }
    setInlineRenameBusy(true);
    try {
      const result = await onRenameChat(chatRef.droneId, chatRef.chatName, newName);
      if (result.ok) {
        const nextChatName = String(result.chatName ?? newName).trim() || newName;
        const nextNodeId = createCanvasChatNodeId(chatRef.droneId, nextChatName);
        if (nextNodeId && nextNodeId !== droneId) {
          // Publish membership and positions together so placement cannot create
          // either name as a new card between the two updates.
          flushSync(() => {
            setRenamedChatNodes((prev) => ({ ...prev, [droneId]: { nodeId: nextNodeId, chatName: nextChatName } }));
            getCanvasBoardActions(null).replaceNodeId(droneId, nextNodeId, nextChatName);
            getCanvasBoardActions(chatRef.droneId).replaceNodeId(droneId, nextNodeId, nextChatName);
          });
        } else {
          const node = getView().nodesByDroneId[droneId];
          if (node) upsertNodes([{ droneId, label: nextChatName, x: node.x, y: node.y }]);
        }
        cancelInlineRename();
        return;
      }
      setMessageError(String(result.error ?? 'Rename failed.'));
      // The field stays open for another try, and clicking away saves again.
      inlineRenameSettledRef.current = false;
    } catch (err: any) {
      setMessageError(err?.message ?? String(err));
      inlineRenameSettledRef.current = false;
    } finally {
      setInlineRenameBusy(false);
    }
  }, [
    cancelInlineRename,
    effectiveDroneNameById,
    inlineRenameDraft,
    getView,
    inlineRenamingDroneId,
    nodeMetaById,
    onRenameChat,
    onRenameDrone,
    setMessageError,
    upsertNodes,
    itemContainer,
    replaceNodeId,
  ]);

  /** Deletes the chats behind the selected cards, asking once for all of them. */
  const deleteChatNodes = React.useCallback(
    async (nodeIdsRaw: readonly string[]) => {
      const chatNodeIds: string[] = [];
      const cardsOnly: string[] = [];
      for (const raw of nodeIdsRaw) {
        const nodeId = String(raw ?? '').trim();
        if (!nodeId) continue;
        if (!isCanvasDraftNodeId(nodeId) && parseCanvasChatNodeId(nodeId)) chatNodeIds.push(nodeId);
        else cardsOnly.push(nodeId);
      }
      if (cardsOnly.length > 0) removeNodes(cardsOnly);
      if (chatNodeIds.length === 0) return;
      if (!onDeleteChats) {
        setMessageError('Chat deletion is unavailable.');
        return;
      }
      const targets = chatNodeIds.map((nodeId) => parseCanvasChatNodeId(nodeId)!);
      setMessageError(null);
      try {
        const results = await onDeleteChats(targets);
        const errors = results.map((result) => String(result.error ?? '').trim()).filter(Boolean);
        if (errors.length > 0) setMessageError(errors.length === 1 ? errors[0] : `${errors.length} chats could not be deleted: ${errors[0]}`);
        const toRemove = new Set<string>();
        for (const result of results) {
          if (!result.ok) continue;
          useDroneCanvasStore.getState().dropOptimisticBoardMembers(result.droneId, [result.chatName]);
          if (result.deletedDrone) {
            for (const candidateId of nodeOrder) {
              const ref = parseCanvasChatNodeId(candidateId);
              if (ref?.droneId === result.droneId || parseCanvasDroneNodeId(candidateId) === result.droneId) toRemove.add(candidateId);
            }
          } else {
            toRemove.add(createCanvasChatNodeId(result.droneId, result.chatName));
          }
        }
        const deletedChats = results.filter((result) => result.ok && !result.deletedDrone)
          .map((result) => ({ droneId: result.droneId, chatName: result.chatName, chatId: droneById[result.droneId]?.chatIds?.[result.chatName] ?? null }));
        if (deletedChats.length > 0) forgetInTopics({ chats: deletedChats });
        if (toRemove.size > 0) {
          // Hidden before the cards go, so placement never sees a listed chat without a position.
          markChatsDeleted([...toRemove].flatMap((nodeId) => parseCanvasChatNodeId(nodeId) ?? []));
          removeNodes([...toRemove]);
        }
      } catch (err: any) {
        setMessageError(err?.message ?? String(err));
      }
    },
    [droneById, nodeOrder, onDeleteChats, removeNodes],
  );

  /** The entered group's own members, out of it to the level above: as dragging them out in the sidebar. */
  const moveOutOfEnteredGroup = React.useCallback(async (items: CanvasTopicItem[]) => {
    const group = enteredGroup;
    if (!group) return;
    try {
      if (group.kind === 'drone-group') {
        const droneIds = items.flatMap((item) => (item.kind === 'drone' ? [item.droneId] : []));
        if (droneIds.length > 0) await moveDronesToGroup(droneIds, sidebarGroupParentPath(group.path));
        for (const item of items) if (item.kind === 'drone-group') await moveDroneGroupUp(item);
      } else if (group.kind === 'chat-group') {
        if (!onMoveSidebar) throw new Error('Moving chats out of the group is unavailable here.');
        // One move at a time, each worked out from the sidebar as the one before left it.
        const moves = [
          { chatNames: items.flatMap((item) => (item.kind === 'chat' ? [item.chatName] : [])), groupPaths: [] as string[] },
          ...items.flatMap((item) => (item.kind === 'chat-group' ? [{ chatNames: [] as string[], groupPaths: [item.path] }] : [])),
        ];
        for (const move of moves) {
          const [intent] = chatsOutOfGroupIntents({
            droneId: group.droneId,
            drone: droneById[group.droneId],
            layout: useDroneHubUiStore.getState(),
            path: group.path,
            ...move,
          });
          if (intent) await onMoveSidebar(intent);
        }
      } else {
        setMessageError('Files stay in their folder: Shift+Delete moves them to the trash.');
      }
    } catch (error: any) {
      setMessageError(error?.message ?? String(error));
    }
  }, [droneById, enteredGroup, onMoveSidebar]);

  /** Shift+Delete on a topic: deletes what the cards stand for, each kind behind its own question. */
  const deleteTopicCardsForGood = React.useCallback(async (nodeIds: string[]) => {
    const board = topicBoardRef.current;
    if (!board) return;
    const items = nodeIds.flatMap((nodeId) => (board.cardByNodeId[nodeId] ? [board.cardByNodeId[nodeId]!.item] : []));
    const chatNodeIds = nodeIds.filter((nodeId) => board.cardByNodeId[nodeId]?.item.kind === 'chat');
    const droneIds = items.flatMap((item) => (item.kind === 'drone' ? [item.droneId] : []));
    // A drone's chats go with it.
    const chats = chatNodeIds.filter((nodeId) => !droneIds.includes(parseCanvasChatNodeId(nodeId)?.droneId ?? ''));
    setMessageError(null);
    try {
      if (chats.length > 0) await deleteChatNodes(sortChatNodeIdsForDestructiveDelete(chats));
      if (droneIds.length > 0) {
        if (onDeleteDrones) onDeleteDrones(droneIds);
        else setMessageError('Drone deletion is unavailable.');
      }
      const files = items.filter((item): item is Extract<CanvasTopicItem, { kind: 'file' }> => item.kind === 'file');
      if (files.length > 0) {
        const trash = await Promise.all([...new Set(files.map((file) => file.browseId))].map(workspaceHasTrash));
        const forGood = trash.some((has) => !has);
        const names = files.map((file) => baseName(file.path));
        const ok = await confirmDialog({
          title: files.length === 1 ? `Delete “${names[0]}”?` : `Delete ${files.length} files and folders?`,
          message: forGood
            ? `${files.length === 1 ? 'It is' : 'Some are'} in a drone's container, which has no trash: ${files.length === 1 ? 'it is' : 'those are'} deleted for good. ${trash.some(Boolean) ? 'The rest go to the trash.' : ''}`
            : `${files.length === 1 ? 'It goes' : 'They go'} to the trash, where the file manager can restore ${files.length === 1 ? 'it' : 'them'}.`,
          confirmLabel: forGood ? 'Delete' : 'Move to trash',
          destructive: true,
        });
        if (ok) {
          await removeFiles(files);
          if (itemContainer) void removeItems(itemContainer, files);
          if (enteredGroup?.kind === 'folder') reloadFolder();
        }
      }
      for (const item of items) {
        if (item.kind !== 'worktree') continue;
        const check = await checkWorktreeRemoval(item);
        if (check.main) {
          setMessageError(`${check.path} is the drone's own checkout: it cannot be removed.`);
          continue;
        }
        const losses = [
          check.uncommitted > 0 ? `${check.uncommitted} uncommitted change${check.uncommitted === 1 ? '' : 's'}` : '',
          check.unsharedCommits > 0 ? `${check.unsharedCommits} commit${check.unsharedCommits === 1 ? '' : 's'} on no other branch or remote` : '',
        ].filter(Boolean);
        const branch = check.branch ? `the branch “${check.branch}”` : 'its detached checkout';
        const keepsBranch = check.checkedOutElsewhere.length > 0;
        const ok = await confirmDialog({
          title: `Remove the worktree ${check.branch ?? baseName(check.path)}?`,
          message: [
            `Its folder ${check.path} goes${check.branch && !keepsBranch ? `, and ${branch} is deleted` : ''}.`,
            keepsBranch ? `The branch stays: it is checked out in ${check.checkedOutElsewhere.join(', ')}.` : '',
            losses.length > 0 ? `This loses ${losses.join(' and ')}.` : '',
          ].filter(Boolean).join(' '),
          confirmLabel: losses.length > 0 ? 'Remove anyway' : 'Remove',
          destructive: true,
        });
        if (!ok) continue;
        await removeWorktree(item, losses.length > 0);
        if (itemContainer) void removeItems(itemContainer, [item]);
      }
      for (const item of items) {
        if (item.kind === 'workspace') {
          // Only workspaces added in Settings → Workspaces can be removed; repositories and drones are workspaces anyway.
          const prefix = 'host:workspace-';
          if (!item.browseId.startsWith(prefix)) {
            setMessageError(`“${item.name}” is not a workspace you added, so it cannot be removed. Delete takes it off the topic.`);
            continue;
          }
          const ok = await confirmDialog({
            title: `Remove the workspace “${item.name}”?`,
            message: 'It is taken off the Hub. Its folder and files stay where they are.',
            confirmLabel: 'Remove workspace',
            destructive: true,
          });
          if (ok) {
            await removeWorkspace(item.browseId.slice(prefix.length));
            if (itemContainer) void removeItems(itemContainer, [item]);
          }
        } else if (item.kind === 'drone-group') {
          const ok = await confirmDialog({
            title: `Delete the group “${item.label}”?`,
            message: 'Its drones stay: they move to the group above, as when a group is deleted in the sidebar.',
            confirmLabel: 'Delete group',
            destructive: true,
          });
          if (ok) {
            await deleteDroneGroup(item);
            if (itemContainer) void removeItems(itemContainer, [item]);
          }
        } else if (item.kind === 'chat-group') {
          const ok = await confirmDialog({
            title: `Delete the chat group “${baseName(item.path)}”?`,
            message: 'Its chats stay: they move to the group above.',
            confirmLabel: 'Delete group',
            destructive: true,
          });
          if (ok && onMoveSidebar) {
            await onMoveSidebar({ kind: 'chat-group-delete', droneId: item.droneId, path: item.path });
            if (itemContainer) void removeItems(itemContainer, [item]);
          }
        }
      }
    } catch (error: any) {
      setMessageError(error?.message ?? String(error));
    }
  }, [deleteChatNodes, enteredGroup, itemContainer, onDeleteDrones, onMoveSidebar]);

  /**
   * Delete on a topic takes cards off it and deletes nothing: an added item leaves the topic (or the group it was added
   * in), a chat that came with its drone becomes a square on it, and a group's own member moves out of the group to the
   * level above. Shift+Delete deletes what the cards stand for, asking first.
   */
  const deleteTopicSelection = React.useCallback(
    (nodeIds: readonly string[], deleteForGood: boolean) => {
      const board = topicBoardRef.current;
      if (!board || !itemContainer) return;
      const drafts = nodeIds.filter(isCanvasDraftNodeId);
      if (drafts.length > 0) removeNodes(drafts);
      const cards = nodeIds.filter((nodeId) => !isCanvasDraftNodeId(nodeId));
      if (cards.length === 0) return;
      if (deleteForGood) {
        void deleteTopicCardsForGood(cards);
        return;
      }
      const plan = planTopicBoardRemoval(board, cards);
      if (plan.remove.length > 0) void removeItems(itemContainer, plan.remove);
      if (plan.add.length > 0) void addItems(itemContainer, plan.add);
      if (plan.moveOut.length > 0) void moveOutOfEnteredGroup(plan.moveOut);
    },
    [deleteTopicCardsForGood, itemContainer, moveOutOfEnteredGroup, removeNodes],
  );

  const getDraftPlacement = React.useCallback(
    (
      anchorWorldX: number,
      anchorWorldY: number,
      options?: { avoidCollisions?: boolean },
    ): { x: number; y: number } => {
      const draftWidth = getNodeWidthPx('Untitled');
      const half = newCardHalfInStore('Untitled');
      const baseX = anchorWorldX - half.x;
      const baseY = anchorWorldY - half.y;
      const roundedBase = { x: Math.round(baseX * 10) / 10, y: Math.round(baseY * 10) / 10 };
      if (options?.avoidCollisions === false) return roundedBase;
      const stepX = Math.max(38, Math.round(draftWidth * 0.36));
      const stepY = NODE_HEIGHT_PX + 16;
      const offsets: Array<{ x: number; y: number }> = [{ x: 0, y: 0 }];
      for (let ring = 1; ring <= 5; ring += 1) {
        for (let dx = -ring; dx <= ring; dx += 1) {
          offsets.push({ x: dx, y: -ring });
          offsets.push({ x: dx, y: ring });
        }
        for (let dy = -ring + 1; dy <= ring - 1; dy += 1) {
          offsets.push({ x: -ring, y: dy });
          offsets.push({ x: ring, y: dy });
        }
      }

      const positions = getView().nodesByDroneId;
      const collides = (x: number, y: number): boolean => {
        for (const meta of nodes) {
          const node = positions[meta.droneId];
          if (!node) continue;
          const nodeWidth = nodeWidthByDroneId[node.droneId] ?? NODE_MIN_WIDTH_PX;
          if (
            rectIntersects(
              x - 10,
              y - 10,
              draftWidth + 20,
              NODE_HEIGHT_PX + 20,
              node.x,
              node.y,
              nodeWidth,
              NODE_HEIGHT_PX,
            )
          ) {
            return true;
          }
        }
        return false;
      };

      for (const offset of offsets) {
        const x = Math.round((baseX + offset.x * stepX) * 10) / 10;
        const y = Math.round((baseY + offset.y * stepY) * 10) / 10;
        if (!collides(x, y)) return { x, y };
      }
      return roundedBase;
    },
    [getView, newCardHalfInStore, nodeWidthByDroneId, nodes],
  );

  const createDraftAtWorldPoint = React.useCallback(
    /** `focus: 'canvas'` keeps the keyboard on the canvas: Q records, S or Tab sends, Enter starts typing. */
    (anchorWorldX: number, anchorWorldY: number, options?: {
      avoidCollisions?: boolean;
      focus?: 'canvas' | 'composer';
      /** The drone its chat goes to, in place of where this board sends new chats. */
      droneId?: string;
    }) => {
      const draftNodeId = createDraftNodeId();
      const placement = getDraftPlacement(anchorWorldX, anchorWorldY, options);
      upsertNodes([
        {
          droneId: draftNodeId,
          label: 'Untitled',
          x: placement.x,
          y: placement.y,
        },
      ]);
      setDraftPromptForNode(draftNodeId, '');
      setDraftDroneForNode(draftNodeId, options?.droneId ?? boardChatDroneId);
      setSelectedDroneIds([draftNodeId]);
      setMessageDraft('');
      setMessageError(null);
      if (options?.focus === 'canvas') focusViewport();
      else focusMessageInput();
    },
    [
      boardChatDroneId,
      focusMessageInput,
      focusViewport,
      getDraftPlacement,
      setDraftPromptForNode,
      setDraftDroneForNode,
      setSelectedDroneIds,
      upsertNodes,
    ],
  );

  const createDraftNearViewportCenter = React.useCallback(() => {
    const { panX, panY, scale } = getView();
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const centerWorld = screenToStorePoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      rect,
      panX,
      panY,
      scale,
    );
    createDraftAtWorldPoint(centerWorld.x, centerWorld.y);
  }, [createDraftAtWorldPoint, getView]);

  const createChatAtWorldPoint = React.useCallback(
    (worldX: number, worldY: number) => {
      if (!boardDroneId || !onCreateChat) return;
      const half = newCardHalfInStore('Untitled');
      pendingChatPlacementRef.current = { x: Math.round(worldX - half.x), y: Math.round(worldY - half.y) };
      void onCreateChat(boardDroneId, newCardSettings).then((ok) => {
        if (!ok) pendingChatPlacementRef.current = null;
      });
    },
    [boardDroneId, newCardHalfInStore, newCardSettings, onCreateChat],
  );

  const requestNewNodeNearViewportCenter = React.useCallback(() => {
    const { panX, panY, scale } = getView();
    if (!droneScope) {
      createDraftNearViewportCenter();
      return;
    }
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const center = screenToStorePoint(rect.left + rect.width / 2, rect.top + rect.height / 2, rect, panX, panY, scale);
    createChatAtWorldPoint(center.x, center.y);
  }, [createChatAtWorldPoint, createDraftNearViewportCenter, droneScope, getView]);

  const removeDraftNodeIfEmpty = React.useCallback(
    (draftNodeIdRaw: string) => {
      const draftNodeId = String(draftNodeIdRaw ?? '').trim();
      if (!draftNodeId || !isCanvasDraftNodeId(draftNodeId)) return false;
      const text = String(draftPromptByNodeId[draftNodeId] ?? '').trim();
      if (text || (draftNodeId === selectedDraftNodeId && composerHasAttachmentsRef.current)) return false;
      removeNodes([draftNodeId]);
      return true;
    },
    [draftPromptByNodeId, removeNodes, selectedDraftNodeId],
  );

  React.useEffect(() => {
    if (!topicBoard) return;
    const viewport = viewportRef.current;
    const view = getView();
    const rect = viewport?.getBoundingClientRect();
    // A card added without a drop point lands where the user is looking.
    const anchor = rect
      ? screenToStorePoint(rect.left + rect.width / 2, rect.top + rect.height / 2, rect, view.panX, view.panY, view.scale)
      : { x: 0, y: 0 };
    const droneCards = topicBoard.cards.filter((card) => card.item.kind === 'drone');
    const droneIds = new Set(droneCards.map((card) => (card.item as { droneId: string }).droneId));
    const planned = planTopicBoardPlacements({
      drones: droneCards.map((card) => {
        const droneId = (card.item as { droneId: string }).droneId;
        const label = String(effectiveDroneNameById[droneId] ?? '').trim() || droneId;
        return {
          droneId,
          label,
          width: getNodeWidthPx(label, DRONE_NODE_CHROME_WIDTH_PX),
          members: boardMembers.filter((member) => parseCanvasChatNodeId(member.nodeId)?.droneId === droneId),
        };
      }),
      // Chats whose drone has no card here, groups, workspaces, files and worktrees.
      others: [
        ...boardMembers.filter((member) => !droneIds.has(parseCanvasChatNodeId(member.nodeId)?.droneId ?? '')).map((member) => ({
          nodeId: member.nodeId, label: member.chatName, width: getNodeWidthPx(member.chatName),
        })),
        ...topicBoard.cards.filter((card) => card.item.kind !== 'drone' && card.item.kind !== 'chat').map((card) => ({
          nodeId: card.nodeId, label: card.label, width: getNodeWidthPx(card.label, DRONE_NODE_CHROME_WIDTH_PX),
        })),
      ],
      // Positions as they are now; the effect reruns when cards come or go, not when they move.
      nodesById: getView().nodesByDroneId,
      anchor: { x: anchor.x - NODE_MIN_WIDTH_PX / 2, y: anchor.y - CHAT_NODE_HEIGHT_PX / 2 },
      widthOf: (nodeId, label) => getNodeWidthPx(label, parseCanvasChatNodeId(nodeId) ? 0 : DRONE_NODE_CHROME_WIDTH_PX),
    });
    if (planned.length > 0) upsertNodes(planned);
  }, [boardMembers, effectiveDroneNameById, getView, nodeMetaById, topicBoard, upsertNodes]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    // The organized board places its cards itself; the drone's own board takes new chats once it is shown again.
    if (!droneScope || organized) return;
    const anyPlaced = boardMembers.some((member) => nodeMetaById[member.nodeId]);
    let rootAnchor = pendingChatPlacementRef.current;
    const viewport = viewportRef.current;
    if (!rootAnchor && anyPlaced && viewport) {
      // Later arrivals land where the user is looking, not at the board origin.
      const rect = viewport.getBoundingClientRect();
      const view = getView();
      const center = screenToStorePoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        rect,
        view.panX,
        view.panY,
        view.scale,
      );
      rootAnchor = { x: center.x - NODE_MIN_WIDTH_PX / 2, y: center.y - CHAT_NODE_HEIGHT_PX / 2 };
    }
    const planned = planDroneBoardPlacements({ members: boardMembers, nodesById: getView().nodesByDroneId, rootAnchor });
    if (planned.length === 0) return;
    if (planned.some((node) => !forkSourceNodeIdByNodeId[node.droneId])) pendingChatPlacementRef.current = null;
    upsertNodes(planned);
  }, [boardMembers, droneScope, forkSourceNodeIdByNodeId, getView, nodeMetaById, organized, upsertNodes]);

  React.useEffect(() => {
    if (selectedDroneIds.length > 0) return;
    setMessageError(null);
  }, [selectedDroneIds.length]);

  // A change the Hub refused to a topic: what was shown went back, and why is said here.
  React.useEffect(() => {
    if (topicsError) setMessageError(topicsError);
  }, [topicsError]);

  React.useEffect(() => {
    // Cards from before chat cards had their own ids; topic items (groups, files, worktrees) have theirs.
    const legacyNodeIds = nodeOrder.filter(
      (nodeId) =>
        !isCanvasDraftNodeId(nodeId) &&
        !parseTopicItemNodeId(nodeId),
    );
    if (legacyNodeIds.length === 0) return;
    for (const legacyNodeId of legacyNodeIds) {
      const replacementNodeId = createCanvasChatNodeId(legacyNodeId, 'default');
      if (!replacementNodeId) {
        removeNodes([legacyNodeId]);
        continue;
      }
      replaceNodeId(legacyNodeId, replacementNodeId, 'default');
    }
  }, [nodeOrder, removeNodes, replaceNodeId]);

  React.useEffect(() => {
    const updates: Array<{ droneId: string; label: string; x: number; y: number }> = [];
    const positions = getView().nodesByDroneId;
    for (const meta of nodes) {
      const node = positions[meta.droneId];
      if (!node || isCanvasDraftNodeId(node.droneId)) continue;
      const canvasDroneId = parseCanvasDroneNodeId(node.droneId);
      if (canvasDroneId) {
        const label = String(effectiveDroneNameById[canvasDroneId] ?? '').trim() || canvasDroneId;
        if (node.label !== label) {
          updates.push({ droneId: node.droneId, label, x: node.x, y: node.y });
        }
        continue;
      }
      const chatRef = parseCanvasChatNodeId(node.droneId);
      if (!chatRef) continue;
      if (node.label === chatRef.chatName) continue;
      updates.push({ droneId: node.droneId, label: chatRef.chatName, x: node.x, y: node.y });
    }
    if (updates.length === 0) return;
    upsertNodes(updates);
  }, [effectiveDroneNameById, getView, nodes, upsertNodes]);

  React.useEffect(() => {
    setRenamedDroneNameById((prev) => {
      const settled = Object.keys(prev).filter((droneId) => String(droneNameById[droneId] ?? '').trim() === prev[droneId]);
      if (settled.length === 0) return prev;
      const next = { ...prev };
      for (const droneId of settled) delete next[droneId];
      return next;
    });
    setOptimisticDroneNameById((prev) => {
      const next: Record<string, string> = {};
      let changed = false;
      for (const [droneId, droneName] of Object.entries(prev)) {
        if (String(droneNameById[droneId] ?? '').trim()) {
          changed = true;
          continue;
        }
        next[droneId] = droneName;
      }
      return changed ? next : prev;
    });
  }, [droneNameById]);

  React.useEffect(() => {
    const sidebarId = String(sidebarSelectedChatNodeId ?? '').trim();
    if (!sidebarId) {
      lastSyncedSidebarSelectionRef.current = '';
      return;
    }
    // Do not let cross-pane selection sync interrupt an in-progress canvas gesture.
    if (draggingNodeId || panning || nodeDragRef.current || panDragRef.current || marqueeDragRef.current) {
      return;
    }
    if (lastSyncedSidebarSelectionRef.current === sidebarId) return;
    // The open chat was renamed, not changed: whatever is selected on the board stays (renames already moved it).
    if (renamedChatNodeId(lastSyncedSidebarSelectionRef.current) === sidebarId) {
      lastSyncedSidebarSelectionRef.current = sidebarId;
      return;
    }
    if (!nodeMetaById[sidebarId]) return;
    lastSyncedSidebarSelectionRef.current = sidebarId;
    if (selectedDroneIds.length === 1 && selectedDroneIds[0] === sidebarId) return;
    if (selectedDroneIds.length === 1) {
      const selectedCanvasDroneId = parseCanvasDroneNodeId(selectedDroneIds[0]);
      const sidebarChatDroneId = parseCanvasChatNodeId(sidebarId)?.droneId ?? null;
      if (selectedCanvasDroneId && selectedCanvasDroneId === sidebarChatDroneId) return;
    }
    setSelectedDroneIds([sidebarId]);
  }, [
    draggingNodeId,
    nodeMetaById,
    panning,
    selectedDroneIds,
    selectionBox,
    setSelectedDroneIds,
    sidebarSelectedChatNodeId,
  ]);

  React.useEffect(() => {
    if (!inlineRenamingDroneId) return;
    if (selectedDroneIds.length === 1 && selectedDroneIds[0] === inlineRenamingDroneId) return;
    cancelInlineRename();
  }, [cancelInlineRename, inlineRenamingDroneId, selectedDroneIds]);

  React.useEffect(() => {
    if (!inlineRenamingDroneId) return;
    if (nodeMetaById[inlineRenamingDroneId]) return;
    cancelInlineRename();
  }, [cancelInlineRename, inlineRenamingDroneId, nodeMetaById]);

  React.useEffect(() => {
    if (!inlineRenamingDroneId) return;
    requestAnimationFrame(() => {
      const input = inlineRenameInputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
  }, [inlineRenamingDroneId]);

  const activateCanvasNode = React.useCallback((nodeId: string) => {
    if (isCanvasDraftNodeId(nodeId)) return;
    const droneId = parseCanvasDroneNodeId(nodeId);
    if (droneId) {
      onActivateChat?.(droneId, 'default');
      showCanvasChatPanel();
      return;
    }
    const chat = parseCanvasChatNodeId(nodeId);
    // Side chats included: selection opens their chat as the main chat.
    if (!chat) return;
    onActivateChat?.(chat.droneId, chat.chatName);
    // In the full view the main chat is out of sight; it shows in a panel at the canvas's left instead.
    showCanvasChatPanel();
  }, [onActivateChat]);

  React.useEffect(() => {
    const onWindowMouseMove = (event: MouseEvent) => {
      // While the cursor is held, the lock dispatches each event again at its own cursor.
      if (isEdgePanLockedEvent(event)) return;
      // The mouseup can be lost (released over a webview, outside the window, or swallowed by another handler),
      // so a move with the primary button already up ends the drag instead of leaving the node stuck to the cursor.
      // Pans are right-drags (button bit 2); card and marquee drags are left-drags (bit 1).
      const released = panDragRef.current
        ? (event.buttons & 2) === 0
        : (nodeDragRef.current || marqueeDragRef.current) && (event.buttons & 1) === 0;
      if (released) {
        onWindowMouseUp(event);
        return;
      }
      // Preserve the drag threshold even if the pointer returns to its start within one frame.
      const drag = nodeDragRef.current ?? marqueeDragRef.current;
      if (drag && !drag.moved && Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) >= DRAG_MOVE_THRESHOLD_PX) {
        drag.moved = true;
        if (drag === nodeDragRef.current) setMovingNodeIds(new Set(nodeDragRef.current.droneIds));
      }
      if (nodeDragRef.current || panDragRef.current || marqueeDragRef.current) moves.push(event);
    };
    const moves = createFrameBatch((event: MouseEvent) => {
      const nodeDrag = nodeDragRef.current;
      if (nodeDrag) {
        const { panX, panY } = getView();
        const dx = (event.clientX - nodeDrag.startClientX - (panX - nodeDrag.startPanX)) / nodeDrag.scale / cardSpreadRef.current.x;
        const dy = (event.clientY - nodeDrag.startClientY - (panY - nodeDrag.startPanY)) / nodeDrag.scale / cardSpreadRef.current.y;
        const overComposer = nodeDrag.moved && isOverMessageComposer(event.clientX, event.clientY);
        setComposerDropHover(overComposer);
        let overOtherDrone = false;
        if (nodeDrag.moved && !overComposer) {
          const draggedDroneIds = Array.from(
            new Set(
              nodeDrag.droneIds
                .map((nodeId) => parseCanvasChatNodeId(nodeId)?.droneId ?? parseCanvasDroneNodeId(nodeId) ?? '')
                .filter(Boolean),
            ),
          );
          if (draggedDroneIds.length > 0) {
            const pointTarget = resolveFleetAssignmentTargetFromPoint(event.clientX, event.clientY);
            const assignmentTarget = resolveCanvasAssignmentDropTarget(nodeDrag.droneIds, pointTarget);
            overOtherDrone = Boolean(assignmentTarget.ownerDroneId);
            setAssignmentHoverNodeId(assignmentTarget.canvasNodeId);
            setAssignmentHoverTargetCount(assignmentTarget.targetDroneIds.length);
            // Repositioning cards and hovering other canvas nodes are local to
            // the canvas. Only advertise a chat drop when the pointer enters it.
            dispatchCanvasAssignmentPreview(pointTarget?.kind === 'chat-pane' ? {
              droneIds: draggedDroneIds,
              overDroneId: assignmentTarget.ownerDroneId,
            } : null);
          }
        } else {
          setAssignmentHoverNodeId(null);
          setAssignmentHoverTargetCount(0);
          dispatchCanvasAssignmentPreview(null);
        }
        const drop = nodeDrag.moved && !overComposer && !overOtherDrone
          ? organizedDropAtPoint(nodeDrag.droneIds, event.clientX, event.clientY)
          : null;
        setOrganizedDrop((current) => (JSON.stringify(current) === JSON.stringify(drop) ? current : drop));
        moveNodes(
          nodeDrag.droneIds.map((droneId) => {
            const start = nodeDrag.startPositionsById[droneId];
            return { droneId, x: start.x + dx, y: start.y + dy };
          }),
        );
        return;
      }

      const panDrag = panDragRef.current;
      if (panDrag) {
        const dx = event.clientX - panDrag.startClientX;
        const dy = event.clientY - panDrag.startClientY;
        setPan(panDrag.startPanX + dx, panDrag.startPanY + dy);
        return;
      }

      const marqueeDrag = marqueeDragRef.current;
      if (!marqueeDrag) return;
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      const { panX, panY } = getView();
      const box = buildSelectionBox(
        marqueeDrag.startClientX + panX - marqueeDrag.startPanX,
        marqueeDrag.startClientY + panY - marqueeDrag.startPanY,
        event.clientX,
        event.clientY,
        rect,
      );
      setSelectionBox(box);

      if (!marqueeDrag.moved) return;

      const hits: string[] = [];
      const view = getView();
      const viewBounds = viewBoundsOf(view.nodesByDroneId, shownNodeIdsRef.current, viewSizeByIdRef.current, cardSpreadRef.current);
      for (const [droneId, bounds] of Object.entries(viewBounds)) {
        if (rectIntersects(box.left, box.top, box.width, box.height,
          bounds.x * view.scale + view.panX, bounds.y * view.scale + view.panY,
          bounds.width * view.scale, bounds.height * view.scale)) hits.push(droneId);
      }

      if (marqueeDrag.additive) {
        const next = marqueeDrag.baseSelectedIds.slice();
        for (const id of hits) {
          if (!next.includes(id)) next.push(id);
        }
        setSelectedDroneIds(next);
      } else {
        setSelectedDroneIds(hits);
      }
    });

    const onWindowMouseUp = (event: MouseEvent) => {
      if (isEdgePanLockedEvent(event)) return;
      moves.flush();
      if (nodeDragRef.current) canvasPerf.gestureEnd('drag');
      if (panDragRef.current) canvasPerf.gestureEnd('pan');
      if (marqueeDragRef.current) canvasPerf.gestureEnd('marquee');
      if (panDragRef.current || marqueeDragRef.current) setCanvasGesture(viewportRef.current, false);
      const nodeDrag = nodeDragRef.current;
      setComposerDropHover(false);
      if (nodeDrag?.moved && isOverMessageComposer(event.clientX, event.clientY)) {
        // Dropped on the composer: reference the cards in the message, leaving them and the recipients where they were.
        suppressNodeClickRef.current = true;
        moveNodes(nodeDrag.droneIds.flatMap((droneId) => {
          const start = nodeDrag.startPositionsById[droneId];
          return start ? [{ droneId, x: start.x, y: start.y }] : [];
        }));
        if (nodeDrag.selectionBefore.length) setSelectedDroneIds(nodeDrag.selectionBefore);
        const references = composerReferencesFromNodeIds(nodeDrag.droneIds);
        if (references.length) {
          setMessageReferences((current) => mergeComposerReferences(current, references));
        }
      } else if (nodeDrag?.moved) {
        suppressNodeClickRef.current = true;
        const assignmentTarget = resolveCanvasAssignmentDropTarget(
          nodeDrag.droneIds,
          resolveFleetAssignmentTargetFromPoint(event.clientX, event.clientY),
        );
        const ownerDroneId = assignmentTarget.ownerDroneId;
        // Where the pointer is now, not the last highlight drawn: that may not have rendered yet.
        const drop = ownerDroneId ? null : organizedDropAtPoint(nodeDrag.droneIds, event.clientX, event.clientY);
        // The organized board keeps its places: a card goes back to its own, and to a new one once the order or the
        // folds change.
        if (drop?.kind === 'slot') moveOrganizedChat(nodeDrag.droneIds[0]!, drop.slot);
        else if (drop?.kind === 'fold') foldOrganizedCards(nodeDrag.droneIds, drop.targetId);
        if (organizedLayoutRef.current || ownerDroneId) {
          moveNodes(
            nodeDrag.droneIds
              .map((droneId) => {
                const start = nodeDrag.startPositionsById[droneId];
                if (!start) return null;
                return { droneId, x: start.x, y: start.y };
              })
              .filter(Boolean) as Array<{ droneId: string; x: number; y: number }>,
          );
          if (ownerDroneId && onAssignDronesToOwner) {
            const targetDroneIds = assignmentTarget.targetDroneIds;
            if (targetDroneIds.length > 0) {
              setMessageError(null);
              void onAssignDronesToOwner(ownerDroneId, targetDroneIds).then((result) => {
                if (result.ok) {
                  setMessageError(null);
                  return;
                }
                if (result.error) setMessageError(result.error);
              });
            }
          }
        }
      }
      dispatchCanvasAssignmentPreview(null);
      setAssignmentHoverNodeId(null);
      setAssignmentHoverTargetCount(0);
      setOrganizedDrop(null);
      nodeDragRef.current = null;
      setDraggingNodeId(null);
      setMovingNodeIds(EMPTY_ID_SET);

      const panDrag = panDragRef.current;
      if (panDrag && event.button === 2 && Math.hypot(event.clientX - panDrag.startClientX, event.clientY - panDrag.startClientY) < DRAG_MOVE_THRESHOLD_PX) {
        // The shield over the cards is gone again: hit-test now for the card under the pointer.
        const hit = event.view?.document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
        const nodeId = hit?.closest('[data-canvas-node="1"]')?.getAttribute('data-drone-id') ?? null;
        openContextMenuRef.current(event.clientX, event.clientY, nodeId);
      }
      panDragRef.current = null;
      setPanning(false);

      const marqueeDrag = marqueeDragRef.current;
      if (marqueeDrag && !marqueeDrag.moved && !marqueeDrag.additive) {
        clearSelection();
      }
      marqueeDragRef.current = null;
      setSelectionBox(null);
      if (marqueeDrag?.moved) {
        // Read after moves.flush(): React may not have rendered the final
        // rectangle yet. Include existing cards in an additive selection.
        const selected = getView().selectedDroneIds;
        if (selected.length === 1) {
          selectionAnchorRef.current = selected[0];
          activateCanvasNode(selected[0]);
        }
      }
    };

    const onWindowBlur = () => {
      moves.flush();
      if (!nodeDragRef.current && !panDragRef.current && !marqueeDragRef.current) return;
      setCanvasGesture(viewportRef.current, false);
      const nodeDrag = nodeDragRef.current;
      if (nodeDrag?.moved) suppressNodeClickRef.current = true;
      // As on a release: the organized board's cards go back to their places.
      if (nodeDrag?.moved && organizedLayoutRef.current) {
        moveNodes(nodeDrag.droneIds.flatMap((droneId) => {
          const start = nodeDrag.startPositionsById[droneId];
          return start ? [{ droneId, x: start.x, y: start.y }] : [];
        }));
      }
      setComposerDropHover(false);
      dispatchCanvasAssignmentPreview(null);
      setAssignmentHoverNodeId(null);
      setAssignmentHoverTargetCount(0);
      setOrganizedDrop(null);
      nodeDragRef.current = null;
      setDraggingNodeId(null);
      setMovingNodeIds(EMPTY_ID_SET);
      panDragRef.current = null;
      setPanning(false);
      marqueeDragRef.current = null;
      setSelectionBox(null);
    };

    // Capture phase so a child that stops propagation of mouseup cannot leave a drag running.
    window.addEventListener('mousemove', onWindowMouseMove, true);
    window.addEventListener('mouseup', onWindowMouseUp, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      moves.cancel();
      dispatchCanvasAssignmentPreview(null);
      setAssignmentHoverNodeId(null);
      setAssignmentHoverTargetCount(0);
      window.removeEventListener('mousemove', onWindowMouseMove, true);
      window.removeEventListener('mouseup', onWindowMouseUp, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [activateCanvasNode, clearSelection, getView, isOverMessageComposer, foldOrganizedCards, moveNodes, moveOrganizedChat, onAssignDronesToOwner, organizedDropAtPoint, setPan, setSelectedDroneIds]);

  const fitViewportToNodes = React.useCallback(() => {
    const viewport = viewportRef.current;
    const bounds = Object.values(viewBoundsOf(getView().nodesByDroneId, nodeOrder, viewSizeById, cardSpread));
    if (!viewport || bounds.length === 0) {
      resetViewport();
      return;
    }
    const fit = fitViewportToBounds(bounds, viewport.clientWidth, viewport.clientHeight);
    if (fit) setViewport(fit.panX, fit.panY, fit.scale);
  }, [cardSpread, getView, nodeOrder, resetViewport, setViewport, viewSizeById]);

  const openMessageBar = React.useCallback(() => {
    if (selectedDroneIds.length === 0) return;
    setMessageError(null);
    focusMessageInput();
  }, [focusMessageInput, selectedDroneIds.length]);

  const sendCanvasPrompt = React.useCallback(async (payload: ChatSendPayload, context: ChatSendContext, overrides: ChatModelOverrides = {}): Promise<boolean> => {
    if (selectedDroneIds.length === 0) return false;
    const regularNodeIds = selectedDroneIds.filter((id) => !isCanvasDraftNodeId(id));
    const draftNodeIds = selectedDroneIds.filter((id) => isCanvasDraftNodeId(id));
    let regularTargets = collectUniqueChatTargets(regularNodeIds, droneById);
    // Keep regular-message sends single-flight to avoid accidental duplicate broadcasts.
    if (messageSending && draftNodeIds.length === 0) return false;

    const prompt = String(payload.prompt ?? '').trim();
    if (!prompt && payload.attachments.length === 0) {
      if (selectedDraftNodeId) removeDraftNodeIfEmpty(selectedDraftNodeId);
      return false;
    }

    const singleDraftSpawnCount =
      draftNodeIds.length === 1 && selectedDraftNodeId && draftNodeIds[0] === selectedDraftNodeId
        ? parseDraftSpawnCount(draftSpawnCount) ?? MIN_DRAFT_SPAWN_COUNT
        : MIN_DRAFT_SPAWN_COUNT;

    setMessagePendingCount((prev) => prev + 1);
    setMessageError(null);
    try {
      const errors: string[] = [];
      const replacedDraftIds = new Map<string, string>();
      const spawnedAdditionalIds: string[] = [];
      const additionalNodesToUpsert: Array<{ droneId: string; label: string; x: number; y: number }> = [];
      // Chats just made in existing drones for drafts, which the message then goes to.
      const draftChatTargets: Array<{ droneId: string; chatName: string }> = [];
      let regularSendSucceeded = false;
      let regularSendError: string | null = null;
      let draftCreateHadErrors = false;

      const draftNodeIdSet = new Set(draftNodeIds);
      const positions = getView().nodesByDroneId;
      const occupiedRects = nodes
        .flatMap((meta) => positions[meta.droneId] ?? [])
        .filter((node) => !draftNodeIdSet.has(node.droneId))
        .map((node) => ({
          x: node.x,
          y: node.y,
          width: nodeWidthByDroneId[node.droneId] ?? NODE_MIN_WIDTH_PX,
          height: nodeHeightByDroneId[node.droneId] ?? NODE_HEIGHT_PX,
        }));
      const claimPlacement = (
        anchorX: number,
        anchorY: number,
        width: number,
      ): { x: number; y: number } => {
        const stepX = Math.max(48, Math.round(width * 0.72));
        const stepY = CHAT_NODE_HEIGHT_PX + 18;
        for (const offset of SPAWN_OFFSETS) {
          const candidateX = Math.round((anchorX + offset.x * stepX) * 10) / 10;
          const candidateY = Math.round((anchorY + offset.y * stepY) * 10) / 10;
          const collides = occupiedRects.some((rect) =>
            rectIntersects(
              candidateX - SPAWN_COLLISION_MARGIN_PX,
              candidateY - SPAWN_COLLISION_MARGIN_PX,
              width + SPAWN_COLLISION_MARGIN_PX * 2,
              CHAT_NODE_HEIGHT_PX + SPAWN_COLLISION_MARGIN_PX * 2,
              rect.x,
              rect.y,
              rect.width,
              rect.height,
            ),
          );
          if (!collides) return { x: candidateX, y: candidateY };
        }
        return {
          x: Math.round((anchorX + (occupiedRects.length + 1) * 14) * 10) / 10,
          y: Math.round((anchorY + (occupiedRects.length + 1) * 10) * 10) / 10,
        };
      };

      if (draftNodeIds.length > 0) {
        if (!onCreateCanvasDroneFromDraft) {
          errors.push('Draft creation is unavailable.');
          draftCreateHadErrors = true;
        } else {
          for (const draftNodeId of draftNodeIds) {
            const node = getView().nodesByDroneId[draftNodeId];
            if (!node) continue;
            if (draftCreateInFlightRef.current.has(draftNodeId)) {
              errors.push(`"${node.label}" is still being created.`);
              draftCreateHadErrors = true;
              continue;
            }
            const promptForDraft = prompt;
            if (!promptForDraft && payload.attachments.length === 0) {
              removeDraftNodeIfEmpty(draftNodeId);
              continue;
            }

            // Clear immediately so the create shortcut can be used right away for rapid draft spawning/sending.
            setDraftPromptForNode(draftNodeId, '');
            draftCreateInFlightRef.current.add(draftNodeId);
            try {
              const spawnCountForDraft =
                draftNodeIds.length === 1 && draftNodeId === selectedDraftNodeId
                  ? singleDraftSpawnCount
                  : MIN_DRAFT_SPAWN_COUNT;
              const created: Array<{ nodeId: string; droneId: string; droneName: string; chatName: string; chatId?: string }> = [];
              // A draft sent to a drone makes a chat there (one for each it was to spawn), and the message goes to it.
              const targetDroneId = draftTargetDroneId(draftNodeId);
              const targetDroneName = targetDroneId ? String(effectiveDroneNameById[targetDroneId] ?? '').trim() || targetDroneId : '';
              for (let spawnIdx = 0; spawnIdx < spawnCountForDraft; spawnIdx += 1) {
                if (targetDroneId) {
                  const chat = onStartDraftChat ? await onStartDraftChat(targetDroneId, newCardSettings) : null;
                  const nodeId = chat ? createCanvasChatNodeId(targetDroneId, chat.chatName) : '';
                  if (chat && nodeId) {
                    created.push({ nodeId, droneId: targetDroneId, droneName: targetDroneName, chatName: chat.chatName, chatId: chat.chatId });
                    continue;
                  }
                  draftCreateHadErrors = true;
                  errors.push(spawnCountForDraft > 1
                    ? `A chat in "${targetDroneName}" could not be made (${spawnIdx + 1}/${spawnCountForDraft}).`
                    : `A chat in "${targetDroneName}" could not be made.`);
                  continue;
                }
                const result = await onCreateCanvasDroneFromDraft({
                  draftNodeId: spawnIdx === 0 ? draftNodeId : createDraftNodeId(),
                  prompt: promptForDraft,
                  attachments: payload.attachments,
                  label: node.label,
                  overrides: {
                    agentKey: newCardSettings.agentKey,
                    model: overrides.model !== undefined ? overrides.model ?? '' : newCardSettings.model,
                    reasoning: overrides.reasoning !== undefined ? overrides.reasoning ?? '' : newCardSettings.reasoning,
                    // Only what the agent takes: other access or approvals would be refused.
                    permissionMode: newCardConfiguration.agentPermissionMode,
                    approvalPolicy: newCardConfiguration.approvalPolicy ?? 'ask',
                    // Inside a drone group, the new drone is made in that group (and its repository).
                    repoPath: draftRepoPath,
                    group: enteredGroup?.kind === 'drone-group' ? enteredGroup.path : normalizedCreateGroup,
                  },
                });
                if (result.ok && String(result.droneId ?? '').trim()) {
                  const nextDroneId = String(result.droneId ?? '').trim();
                  const nextDroneName = String(result.droneName ?? '').trim() || nextDroneId;
                  const chatName = 'default';
                  const nodeId = createCanvasChatNodeId(nextDroneId, chatName);
                  if (!nodeId) {
                    draftCreateHadErrors = true;
                    errors.push(`Failed to create card for "${nextDroneName}".`);
                    continue;
                  }
                  created.push({ nodeId, droneId: nextDroneId, droneName: nextDroneName, chatName });
                  continue;
                }
                draftCreateHadErrors = true;
                const fallback =
                  spawnCountForDraft > 1
                    ? `Failed to create "${node.label}" (${spawnIdx + 1}/${spawnCountForDraft}).`
                    : `Failed to create "${node.label}".`;
                errors.push(String(result.error ?? '').trim() || fallback);
              }

              // A drone made on a topic joins it (or the group entered from it), with its chats; its card is laid out
              // above its first chat.
              // Inside a drone group it shows as the group's own member.
              if (itemContainer && created.length > 0 && !targetDroneId && enteredGroup?.kind !== 'drone-group') {
                void addItems(itemContainer, created.map((item) => ({ kind: 'drone' as const, droneId: item.droneId, withChats: true })));
              }
              // A chat made in a drone shows with its drone when the drone brings its chats; otherwise it joins as a
              // chat of its own.
              const comesWithDrone = Boolean(targetDroneId) && Boolean(topicBoardRef.current?.cards.some((card) =>
                card.via === 'item' && card.item.kind === 'drone' && card.item.droneId === targetDroneId && card.item.withChats));
              if (itemContainer && created.length > 0 && targetDroneId && !comesWithDrone) {
                void addItems(itemContainer, created.map((item) => ({ kind: 'chat' as const, droneId: item.droneId, chatName: item.chatName, chatId: item.chatId ?? null })));
              }
              if (targetDroneId) draftChatTargets.push(...created.map((item) => ({ droneId: item.droneId, chatName: item.chatName })));
              if (created.length === 0) {
                // Restore the prompt if creation failed and the draft still exists.
                setDraftPromptForNode(draftNodeId, promptForDraft);
                continue;
              }

              const first = created[0];
              const firstLabel = first.chatName;
              replaceNodeId(draftNodeId, first.nodeId, firstLabel);
              replacedDraftIds.set(draftNodeId, first.nodeId);
              occupiedRects.push({
                x: node.x,
                y: node.y,
                width: getNodeWidthPx(firstLabel),
                height: CHAT_NODE_HEIGHT_PX,
              });

              for (let i = 1; i < created.length; i += 1) {
                const spawned = created[i];
                const label = spawned.chatName;
                const width = getNodeWidthPx(label);
                const placement = claimPlacement(node.x, node.y, width);
                additionalNodesToUpsert.push({
                  droneId: spawned.nodeId,
                  label,
                  x: placement.x,
                  y: placement.y,
                });
                occupiedRects.push({
                  x: placement.x,
                  y: placement.y,
                  width,
                  height: CHAT_NODE_HEIGHT_PX,
                });
                spawnedAdditionalIds.push(spawned.nodeId);
              }
            } finally {
              draftCreateInFlightRef.current.delete(draftNodeId);
            }
          }
        }
      }

      if (additionalNodesToUpsert.length > 0) {
        upsertNodes(additionalNodesToUpsert);
      }

      if (draftChatTargets.length > 0) {
        const result = onSendCanvasPrompt
          ? await onSendCanvasPrompt(draftChatTargets, { ...payload, prompt }, context, overrides)
          : { ok: false, error: 'Canvas messaging is unavailable.' };
        if (!result.ok) {
          draftCreateHadErrors = true;
          errors.push(String(result.error ?? '').trim() || 'Failed to send message.');
        } else if (result.error) {
          errors.push(result.error);
        }
      }

      // A just-pasted clone can be messaged (Q right after Ctrl+V) while the server is still copying it:
      // wait for it, and leave out one that was never created.
      const failedCloneTargets = new Set<(typeof regularTargets)[number]>();
      await Promise.all(regularTargets.map(async (target) => {
        const pending = pendingClonesRef.current.get(createCanvasChatNodeId(target.droneId, target.chatName));
        if (pending && !(await pending)) failedCloneTargets.add(target);
      }));
      if (failedCloneTargets.size > 0) {
        errors.push(failedCloneTargets.size === 1 ? 'A pasted chat could not be created.' : `${failedCloneTargets.size} pasted chats could not be created.`);
        regularTargets = regularTargets.filter((target) => !failedCloneTargets.has(target));
      }

      if (regularTargets.length > 0) {
        if (!onSendCanvasPrompt) {
          errors.push('Canvas messaging is unavailable.');
        } else {
          const result = await onSendCanvasPrompt(regularTargets, { ...payload, prompt }, context, overrides);
          regularSendSucceeded = result.ok;
          regularSendError = result.error ?? null;
          if (!result.ok && regularSendError) {
            errors.push(regularSendError);
          } else if (!result.ok) {
            errors.push('Failed to send message.');
          }
        }
      }

      const allDraftCreatesSucceeded =
        draftNodeIds.length > 0 &&
        replacedDraftIds.size === draftNodeIds.length &&
        !draftCreateHadErrors;
      if (replacedDraftIds.size > 0 || spawnedAdditionalIds.length > 0) {
        setSelectedDroneIds((prev) => {
          const remapped = prev.map((id) => replacedDraftIds.get(id) ?? id);
          for (const droneId of spawnedAdditionalIds) {
            if (!remapped.includes(droneId)) remapped.push(droneId);
          }
          return Array.from(new Set(remapped));
        });
      }

      if (regularSendSucceeded && regularSendError) errors.push(regularSendError);
      setMessageError(errors.length > 0 ? errors.join(' ') : null);
      const shouldFocusViewport = regularTargets.length === 0 && allDraftCreatesSucceeded;
      const interactionActive =
        draggingNodeId || panning || nodeDragRef.current || panDragRef.current || marqueeDragRef.current;
      // Regular sends preserve focus so canvas recording shortcuts remain
      // available and an asynchronous send cannot pull focus into the input.
      if (!interactionActive && shouldFocusViewport) {
        focusViewport();
      }
      return (regularTargets.length === 0 || regularSendSucceeded) && (draftNodeIds.length === 0 || allDraftCreatesSucceeded);
    } catch (err: any) {
      setMessageError(err?.message ?? String(err));
      return false;
    } finally {
      setMessagePendingCount((prev) => Math.max(0, prev - 1));
    }
  }, [
    draftPromptByNodeId,
    droneById,
    draftSpawnCount,
    draggingNodeId,
    focusViewport,
    messageSending,
    nodeHeightByDroneId,
    nodeWidthByDroneId,
    nodes,
    setDraftPromptForNode,
    getView,
    normalizedCreateGroup,
    draftRepoPath,
    draftTargetDroneId,
    effectiveDroneNameById,
    itemContainer,
    enteredGroup,
    newCardConfiguration,
    newCardSettings,
    onCreateCanvasDroneFromDraft,
    onSendCanvasPrompt,
    onStartDraftChat,
    panning,
    removeDraftNodeIfEmpty,
    replaceNodeId,
    selectedDraftNodeId,
    selectedDroneIds,
    selectedMessageDraft,
    setSelectedDroneIds,
    upsertNodes,
  ]);

  const onNodeMouseDown = React.useCallback(
    (droneId: string, event: React.MouseEvent<HTMLButtonElement>) => {
      if (inlineRenamingDroneId === droneId) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // A middle click does nothing on a card; keep it from starting autoscroll.
      if (event.button === 1) event.preventDefault();
      if (event.button !== 0) return;
      focusViewportElement();
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();

      const view = getView();
      if (!view.nodesByDroneId[droneId]) return;
      const selectedSet = new Set(selectedDroneIds);
      const dragIds =
        selectedSet.has(droneId) && selectedDroneIds.length > 1
          ? selectedDroneIds.filter((id) => Boolean(view.nodesByDroneId[id]))
          : [droneId];
      const startPositionsById: Record<string, { x: number; y: number }> = {};
      for (const id of dragIds) {
        const dragNode = view.nodesByDroneId[id];
        if (!dragNode) continue;
        startPositionsById[id] = { x: dragNode.x, y: dragNode.y };
      }

      if (!selectedSet.has(droneId) || selectedDroneIds.length === 0) {
        setSelectedDroneIds([droneId]);
      }

      canvasPerf.gestureStart('drag');
      cardHover.clear();
      nodeDragRef.current = {
        droneIds: dragIds,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPositionsById,
        scale: view.scale,
        startPanX: view.panX,
        startPanY: view.panY,
        moved: false,
        selectionBefore: selectedDroneIds,
      };
      setDraggingNodeId(droneId);
      marqueeDragRef.current = null;
      setSelectionBox(null);
    },
    [focusViewportElement, getView, inlineRenamingDroneId, selectedDroneIds, setSelectedDroneIds],
  );

  const onNodeClick = React.useCallback(
    (droneId: string, event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      focusViewportElement();
      if (suppressNodeClickRef.current) {
        suppressNodeClickRef.current = false;
        return;
      }
      const additive = event.ctrlKey || event.metaKey;
      if (additive || event.shiftKey) {
        setSelectedDroneIds(selectSidebarChatNodes({ currentNodeIds: selectedDroneIds, orderedNodeIds: nodeOrder,
          nodeId: droneId, anchorNodeId: selectionAnchorRef.current, additive, range: event.shiftKey }));
        if (!event.shiftKey) selectionAnchorRef.current = droneId;
        return;
      }
      selectionAnchorRef.current = droneId;
      canvasPerf.action('select');
      setSelectedDroneIds([droneId]);
      activateCanvasNode(droneId);
    },
    [activateCanvasNode, focusViewportElement, nodeOrder, selectedDroneIds, setSelectedDroneIds],
  );

  // Like a browser's back and forward: each move between boards, into a group or along the breadcrumbs is
  // remembered, and the mouse's side buttons (and Backspace, Shift+Backspace) step through them.
  const returnScopeRef = React.useRef<'global' | 'topic'>('global');
  const openDroneBoard = React.useCallback(() => {
    returnScopeRef.current = topicScope ? 'topic' : 'global';
    goToCanvasPlace({ ...currentCanvasPlace(), scope: 'drone' });
  }, [topicScope]);
  /** Goes inside a group, a workspace or a folder, as a page of the topic. */
  const enterGroup = React.useCallback((group: CanvasGroupRef) => {
    const here = currentCanvasPlace();
    goToCanvasPlace({ ...here, groupKeys: [...here.groupKeys, groupKeyOf(group)] });
  }, []);
  /** Back out to `depth` groups deep: 0 is the topic itself. */
  const leaveGroupsTo = React.useCallback((depth: number) => {
    const here = currentCanvasPlace();
    goToCanvasPlace({ ...here, scope: 'topic', groupKeys: here.groupKeys.slice(0, Math.max(0, depth)) });
  }, []);
  /** A place to go back or forward to: not a topic deleted since. */
  const isReachablePlace = React.useCallback((place: CanvasPlace) =>
    place.scope !== 'topic' || useCanvasTopicsStore.getState().topics.some((topic) => topic.id === place.topicId), []);
  const canvasBack = React.useCallback((): boolean => {
    if (stepCanvasHistory('back', isReachablePlace)) return true;
    // Nothing remembered (a fresh window): up one group, or from a drone's board to the board it came from.
    const here = currentCanvasPlace();
    if (topicScope && enteredGroupKeys.length > 0) {
      goBackToCanvasPlace({ ...here, groupKeys: here.groupKeys.slice(0, -1) });
      return true;
    }
    if (!droneScope) return false;
    const topicOpen = returnScopeRef.current === 'topic' && isReachablePlace({ ...here, scope: 'topic' });
    goBackToCanvasPlace({ ...here, scope: topicOpen ? 'topic' : 'global' });
    return true;
  }, [droneScope, enteredGroupKeys.length, isReachablePlace, topicScope]);
  const canvasForward = React.useCallback((): boolean => {
    if (stepCanvasHistory('forward', isReachablePlace)) return true;
    // With nothing ahead, the global board's forward still opens the drone's board; a topic's goes nowhere.
    if (droneScope || topicScope || !boardDrone) return false;
    openDroneBoard();
    return true;
  }, [boardDrone, droneScope, isReachablePlace, openDroneBoard, topicScope]);
  const onCanvasMouseUp = React.useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    // The mouse's back and forward side buttons; handled here so the app's window doesn't navigate.
    if (event.button !== 3 && event.button !== 4) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.button === 3) canvasBack();
    else canvasForward();
  }, [canvasBack, canvasForward]);

  const openTopicItem = React.useCallback(async (item: CanvasTopicItem) => {
    try {
      if (item.kind === 'drone-group' || item.kind === 'chat-group') enterGroup(item);
      else if (item.kind === 'workspace') {
        const found = await workspaceOf(item.browseId, droneById);
        if (!found) throw new Error(`“${item.name}” is not on this device any more.`);
        enterGroup({ kind: 'folder', browseId: item.browseId, path: found.root, name: item.name });
      } else if (item.kind === 'file') {
        if (item.directory) enterGroup({ kind: 'folder', browseId: item.browseId, path: item.path, name: baseName(item.path) });
        else await openInWorkspace(item.browseId, item.path, droneById);
      } else if (item.kind === 'worktree') {
        // The Changes explorer shows the open drone: open this one first, at a chat working in the worktree if any.
        if (boardDrone?.id !== item.droneId) {
          const worktrees = droneById[item.droneId]?.chatWorktrees ?? {};
          const chatName = Object.keys(worktrees).find((name) => worktrees[name]?.path === item.path) ?? 'default';
          onActivateChat?.(item.droneId, chatName);
        }
        showWorktreeInChanges(item);
      } else if (item.kind === 'change-request') {
        if (!item.droneId || !item.number) throw new Error('This change request can no longer be opened from here.');
        // The change request view is in its drone's dock: open the drone first.
        if (boardDrone?.id !== item.droneId) {
          const chatName = Object.keys(droneById[item.droneId]?.chatIds ?? {})[0] ?? 'default';
          onActivateChat?.(item.droneId, chatName);
        }
        requestOpenChangeRequest({ droneId: item.droneId, requestNumber: item.number });
      }
    } catch (error: any) {
      setMessageError(error?.message ?? String(error));
    }
  }, [boardDrone?.id, droneById, enterGroup, onActivateChat]);

  const onNodeDoubleClick = React.useCallback(
    (droneId: string, event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (droneScope || isCanvasDraftNodeId(droneId)) return;
      // Double-click opens what a card stands for: a group, workspace or folder is gone into, a file opens in the
      // editor, a worktree in the Changes explorer.
      const item = topicBoardRef.current?.cardByNodeId[droneId]?.item ?? null;
      if (item && item.kind !== 'drone' && item.kind !== 'chat') {
        void openTopicItem(item);
        return;
      }
      // Select the card's chat (a drone card: its default chat), then show that drone's board.
      activateCanvasNode(droneId);
      openDroneBoard();
    },
    [activateCanvasNode, droneScope, openDroneBoard, openTopicItem],
  );


  const openSquare = React.useCallback((nodeId: string) => {
    if (squareDragMovedRef.current) {
      squareDragMovedRef.current = false;
      return;
    }
    activateCanvasNode(nodeId);
  }, [activateCanvasNode]);
  const nodeActions = { onNodeMouseDown, onNodeClick, onNodeDoubleClick, hoverCard: cardHover.hover, openSideChat: openSquare, startSquareDrag, setInlineRenameDraft, submitInlineRename, cancelInlineRename, focusViewportElement };
  const nodeActionsRef = React.useRef(nodeActions);
  React.useLayoutEffect(() => { nodeActionsRef.current = nodeActions; });

  const lastMiddleClickAtRef = React.useRef(-Infinity);
  const onCanvasMouseDown = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const { panX, panY } = getView();
      viewportRef.current?.focus({ preventScroll: true });
      // Middle-click holds the cursor in the canvas for edge panning; while held, the lock itself releases it.
      if (event.button === 1) {
        event.preventDefault();
        if (!organized) {
          edgePan.lock(event.clientX, event.clientY);
          return;
        }
        // Nothing to pan to on the organized board: no cursor hold, but a double middle-click still fills the workspace.
        const now = performance.now();
        if (now - lastMiddleClickAtRef.current <= DOUBLE_MIDDLE_CLICK_MS) {
          lastMiddleClickAtRef.current = -Infinity;
          toggleCanvasFullView();
        } else {
          lastMiddleClickAtRef.current = now;
        }
        return;
      }
      if (event.button === 2) {
        event.preventDefault();
        if (organized) return;
        canvasPerf.gestureStart('pan');
        cardHover.clear();
        setCanvasGesture(viewportRef.current, true);
        panDragRef.current = {
          startClientX: event.clientX,
          startClientY: event.clientY,
          startPanX: panX,
          startPanY: panY,
        };
        setPanning(true);
        marqueeDragRef.current = null;
        setSelectionBox(null);
        return;
      }

      const target = event.target;
      if (target instanceof HTMLElement && target.closest('[data-canvas-node="1"]')) {
        return;
      }
      if (event.button !== 0) return;
      event.preventDefault();
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      const additive = event.ctrlKey || event.metaKey;
      if (!additive && selectedDroneIds.length > 0) {
        setSelectedDroneIds([]);
      }
      canvasPerf.gestureStart('marquee');
      cardHover.clear();
      setCanvasGesture(viewport, true);
      marqueeDragRef.current = {
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPanX: panX,
        startPanY: panY,
        additive,
        baseSelectedIds: selectedDroneIds.slice(),
        moved: false,
      };
      setSelectionBox(buildSelectionBox(event.clientX, event.clientY, event.clientX, event.clientY, rect));
    },
    [edgePan.lock, getView, organized, selectedDroneIds, setSelectedDroneIds],
  );

  // Making a file, worktree or workspace: from the canvas menu, or a double-click with 2, 3 or 4 held.
  const [createRequest, setCreateRequest] = React.useState<{ kind: CanvasCreateKind; at: { x: number; y: number } } | null>(null);
  const heldCreateKindRef = React.useRef<CanvasCreateKind | null>(null);
  React.useEffect(() => {
    const kindOf: Record<string, CanvasCreateKind> = { '2': 'file', '3': 'worktree', '4': 'workspace' };
    const onKey = (event: KeyboardEvent) => {
      const kind = kindOf[event.key];
      if (!kind) return;
      // Typed into a field it is not held for the canvas; let go anywhere, it is let go.
      if (event.type === 'keydown') {
        if (!isEditableElement(event.target)) heldCreateKindRef.current = kind;
      } else if (heldCreateKindRef.current === kind) heldCreateKindRef.current = null;
    };
    const clear = () => { heldCreateKindRef.current = null; };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', clear);
    };
  }, []);

  const onCanvasDoubleClick = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (inlineRenamingDroneId) return;
      const { panX, panY, scale } = getView();
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('[data-canvas-node="1"]')) return;
      for (const nodeEl of Object.values(nodeElementByDroneIdRef.current)) {
        if (!nodeEl) continue;
        const bounds = nodeEl.getBoundingClientRect();
        if (
          event.clientX >= bounds.left &&
          event.clientX <= bounds.right &&
          event.clientY >= bounds.top &&
          event.clientY <= bounds.bottom
        ) {
          return;
        }
      }
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      const worldPoint = screenToStorePoint(event.clientX, event.clientY, rect, panX, panY, scale);
      // 2, 3 or 4 held: a file, a worktree or a workspace instead of a chat.
      // Inside a folder, a double-click makes a file there.
      const held = heldCreateKindRef.current ?? (enteredGroup?.kind === 'folder' ? 'file' : null);
      if (held && itemContainer) {
        setCreateRequest({ kind: held, at: worldPoint });
        return;
      }
      canvasPerf.action('create');
      // The new draft is selected and the keyboard stays on the canvas: Q records into it, S or Tab sends,
      // Enter starts typing.
      if (droneScope) {
        createChatAtWorldPoint(worldPoint.x, worldPoint.y);
        focusViewport();
        return;
      }
      createDraftAtWorldPoint(worldPoint.x, worldPoint.y, { avoidCollisions: false, focus: 'canvas' });
    },
    [createChatAtWorldPoint, createDraftAtWorldPoint, droneScope, enteredGroup, focusViewport, inlineRenamingDroneId, getView, itemContainer],
  );

  // Zooming moves cards under the pointer: the steps panel waits until the pointer rests again.
  useCanvasWheelZoom(viewportRef, getView, setViewport, cardHover.clear, isViewLocked);
  const { setNodeRef: setCanvasDropNodeRef } = useDroppable({
    id: 'canvas-drop',
    data: { type: 'canvas-drop' },
    // A drone board already holds every chat it can show.
    disabled: droneScope,
  });
  const setViewportNodeRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      viewportRef.current = node;
      setCanvasDropNodeRef(node);
    },
    [setCanvasDropNodeRef],
  );

  const updateCanvasDragState = React.useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      const activeData = parseDroneHubDragData(event.active.data.current);
      const overType = String(event.over?.data.current?.type ?? '').trim();
      const acceptsCanvasDrop =
        !droneScope &&
        (activeData?.type === 'sidebar-drone' ||
          activeData?.type === 'sidebar-pinned-drone' ||
          activeData?.type === 'sidebar-chat' ||
          // Groups only go on topics: the global board keeps its drones and chats.
          (topicScope && (activeData?.type === 'sidebar-folder' || activeData?.type === 'sidebar-chat-folder')));
      setDragOverCanvas(Boolean(acceptsCanvasDrop && overType === 'canvas-drop'));
    },
    [droneScope, topicScope],
  );

  // Alt held while a drag ends picks the other option: a drone without its chats, a chat with its drone.
  const altHeldRef = React.useRef(false);
  React.useEffect(() => {
    const track = (event: KeyboardEvent | MouseEvent) => {
      altHeldRef.current = event.altKey;
      // Alt alone would focus a window menu once released; not while something is being dragged.
      if (event.type === 'keydown' && (event as KeyboardEvent).key === 'Alt' && activeDragRef.current) event.preventDefault();
    };
    window.addEventListener('keydown', track, true);
    window.addEventListener('keyup', track, true);
    window.addEventListener('pointermove', track, true);
    window.addEventListener('dragover', track, true);
    return () => {
      window.removeEventListener('keydown', track, true);
      window.removeEventListener('keyup', track, true);
      window.removeEventListener('pointermove', track, true);
      window.removeEventListener('dragover', track, true);
    };
  }, []);
  const activeDragRef = React.useRef(activeDroneHubDrag);
  activeDragRef.current = activeDroneHubDrag;

  /** Items a sidebar drag adds to a topic: Alt brings a drone without its chats, or a chat with its drone. */
  const topicItemsFromSidebarDrag = React.useCallback((data: ReturnType<typeof parseDroneHubDragData>, alt: boolean) =>
    topicItemsFromDrag(data, alt, droneById, (droneId) => Boolean(topicBoardRef.current?.cardByNodeId[createCanvasDroneNodeId(droneId)])),
  [droneById]);

  React.useEffect(() => {
    if (!activeDroneHubDrag) setDragOverCanvas(false);
  }, [activeDroneHubDrag]);

  /**
   * Adds items to the topic (or the group entered from it) with their cards at `origin`, stacked, and selects them.
   * Items already there keep their place; a chat that came with its drone stays where it is.
   */
  const dropItemsOnTopic = React.useCallback((items: CanvasTopicItem[], origin: { x: number; y: number }) => {
    if (!itemContainer || items.length === 0) return;
    const shown = topicBoardRef.current?.cardByNodeId ?? {};
    const nodeIds = items.map((item) => topicItemNodeId(item, droneById));
    const placed = getView().nodesByDroneId;
    upsertNodes(items.flatMap((item, index) => {
      const nodeId = nodeIds[index]!;
      if (shown[nodeId] && placed[nodeId]) return [];
      const label = item.kind === 'drone'
        ? String(effectiveDroneNameById[item.droneId] ?? '').trim() || item.droneId
        : item.kind === 'chat' ? item.chatName : parseTopicItemLabel(item);
      const width = getNodeWidthPx(label, item.kind === 'chat' ? 0 : DRONE_NODE_CHROME_WIDTH_PX);
      return [{ droneId: nodeId, label, x: origin.x - width / 2, y: origin.y - NODE_HEIGHT_PX / 2 + index * DROP_STACK_SPACING_Y_PX }];
    }));
    // Something already in the entered group (a file dropped into its own folder) is not added again.
    const added = items.filter((_, index) => shown[nodeIds[index]!]?.via !== 'member');
    if (added.length > 0) void addItems(itemContainer, added);
    setSelectedDroneIds(nodeIds);
    focusViewportElement();
  }, [droneById, effectiveDroneNameById, focusViewportElement, getView, itemContainer, setSelectedDroneIds, upsertNodes]);
  dropItemsOnTopicRef.current = dropItemsOnTopic;

  const placeSidebarDragOnCanvas = React.useCallback(
    (event: DragEndEvent) => {
      const { panX, panY, scale } = getView();
      const activeData = parseDroneHubDragData(event.active.data.current);
      const overType = String(event.over?.data.current?.type ?? '').trim();
      setDragOverCanvas(false);
      if (droneScope || overType !== 'canvas-drop') return;
      // The composer turns drops on it into references.
      const activator = event.activatorEvent as PointerEvent | null;
      if (activator && isOverMessageComposer(activator.clientX + event.delta.x, activator.clientY + event.delta.y)) return;
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      const activeRect = event.active.rect.current.translated ?? event.active.rect.current.initial;
      if (!activeRect) return;
      const clientX = activeRect.left + activeRect.width / 2;
      const clientY = activeRect.top + activeRect.height / 2;
      const origin = screenToStorePoint(clientX, clientY, rect, panX, panY, scale);
      if (itemContainer) {
        dropItemsOnTopic(topicItemsFromSidebarDrag(activeData, altHeldRef.current), origin);
        return;
      }
      const ids = draggedCanvasNodeIdsFromData(activeData);
      if (ids.length === 0) return;
      upsertNodes(
        ids.map((nodeId, idx) => {
          const chatRef = parseCanvasChatNodeId(nodeId);
          const canvasDroneId = parseCanvasDroneNodeId(nodeId);
          const label = chatRef
            ? chatRef.chatName
            : canvasDroneId
              ? String(effectiveDroneNameById[canvasDroneId] ?? '').trim() || canvasDroneId
              : 'Untitled';
          const width = getNodeWidthPx(label);
          const height = getNodeHeightPx(nodeId);
          return {
            droneId: nodeId,
            label,
            x: origin.x - width / 2,
            y: origin.y - height / 2 + idx * DROP_STACK_SPACING_Y_PX,
          };
        }),
      );
      setSelectedDroneIds(ids);
    },
    [droneScope, dropItemsOnTopic, effectiveDroneNameById, isOverMessageComposer, getView, itemContainer, setSelectedDroneIds, topicItemsFromSidebarDrag, upsertNodes],
  );



  /** Where a paste lands: under the cursor, or mid-view when the cursor is elsewhere. */
  const pastePoint = React.useCallback((at?: { x: number; y: number }) => {
    const viewport = viewportRef.current;
    const view = getView();
    if (!viewport) return { x: 0, y: 0 };
    const rect = viewport.getBoundingClientRect();
    const cursor = at ?? cursorClientPointRef.current;
    return screenToStorePoint(cursor?.x ?? rect.left + rect.width / 2, cursor?.y ?? rect.top + rect.height / 2, rect, view.panX, view.panY, view.scale);
  }, [getView, screenToStorePoint]);
  pastePointRef.current = pastePoint;

  // A chat added before the Hub listed it (a paste) is kept by name until its ID is known, so it follows later renames.
  React.useEffect(() => {
    if (!itemContainer) return;
    const unnamed = containerItems.flatMap((item) => {
      const chatId = item.kind === 'chat' && !item.chatId ? droneById[item.droneId]?.chatIds?.[item.chatName] : null;
      return chatId && item.kind === 'chat' ? [{ item, chatId }] : [];
    });
    if (unnamed.length === 0) return;
    void changeCanvasTopics([
      { type: 'remove-items', container: itemContainer, keys: unnamed.map(({ item }) => canvasTopicItemKey(item)) },
      { type: 'add-items', container: itemContainer, items: unnamed.map(({ item, chatId }) => ({ ...item, chatId })) },
    ]);
  }, [containerItems, droneById, itemContainer]);

  // Native drops: files and folders from the File Explorer, workspaces from its roots, worktrees from the Changes
  // explorer (topics only), and chats from the Chats window.
  const [nativeDragOver, setNativeDragOver] = React.useState(false);
  const acceptsNativeDrop = React.useCallback((types: readonly string[]) =>
    (Boolean(itemContainer) && hasCanvasItemDragData(types)) || (!droneScope && types.includes(DRONE_CHAT_DND_MIME)), [droneScope, itemContainer]);
  const onViewportDragOver = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!acceptsNativeDrop(Array.from(event.dataTransfer.types))) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!nativeDragOver) setNativeDragOver(true);
  }, [acceptsNativeDrop, nativeDragOver]);
  const onViewportDragLeave = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setNativeDragOver(false);
  }, []);
  const onViewportDrop = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    setNativeDragOver(false);
    if (!acceptsNativeDrop(Array.from(event.dataTransfer.types))) return;
    event.preventDefault();
    const origin = pastePoint({ x: event.clientX, y: event.clientY });
    const chatNodeIds = parseDraggedChatPayload(event.dataTransfer.getData(DRONE_CHAT_DND_MIME));
    if (itemContainer) {
      const chats = chatNodeIds.flatMap((nodeId): CanvasTopicItem[] => {
        const ref = parseCanvasChatNodeId(nodeId);
        return ref ? [{ kind: 'chat', droneId: ref.droneId, chatName: ref.chatName, chatId: droneById[ref.droneId]?.chatIds?.[ref.chatName] ?? null }] : [];
      });
      dropItemsOnTopic([...chats, ...canvasItemsFromDrop(event.dataTransfer)], origin);
      return;
    }
    if (chatNodeIds.length === 0) return;
    upsertNodes(chatNodeIds.map((nodeId, index) => {
      const label = parseCanvasChatNodeId(nodeId)?.chatName ?? 'chat';
      const width = getNodeWidthPx(label);
      return { droneId: nodeId, label, x: origin.x - width / 2, y: origin.y - NODE_HEIGHT_PX / 2 + index * DROP_STACK_SPACING_Y_PX };
    }));
    setSelectedDroneIds(chatNodeIds);
  }, [acceptsNativeDrop, droneById, dropItemsOnTopic, itemContainer, pastePoint, setSelectedDroneIds, upsertNodes]);

  useDndMonitor({
    onDragMove: updateCanvasDragState,
    onDragOver: updateCanvasDragState,
    onDragCancel: () => setDragOverCanvas(false),
    onDragEnd: placeSidebarDragOnCanvas,
  });

  const onDraftSpawnCountChange = React.useCallback(
    (nextRaw: string) => {
      const digitsOnly = String(nextRaw ?? '').replace(/\D+/g, '').slice(0, 3);
      setDraftSpawnCount(digitsOnly);
      if (messageError) setMessageError(null);
    },
    [messageError],
  );

  const onDraftSpawnCountBlur = React.useCallback(
    () => {
      const normalized = parseDraftSpawnCount(draftSpawnCount);
      setDraftSpawnCount(String(normalized ?? MIN_DRAFT_SPAWN_COUNT));
    },
    [draftSpawnCount],
  );

  const cancelActivePointerInteractions = React.useCallback(() => {
    setCanvasGesture(viewportRef.current, false);
    nodeDragRef.current = null;
    panDragRef.current = null;
    marqueeDragRef.current = null;
    setDraggingNodeId(null);
    setMovingNodeIds(EMPTY_ID_SET);
    setPanning(false);
    setSelectionBox(null);
  }, []);

  React.useLayoutEffect(() => {
    cancelActivePointerInteractions();
    setComposerDropHover(false);
  }, [boardKey, cancelActivePointerInteractions]);

  const copyCanvasNodesForClone = React.useCallback((nodeIds: string[] = selectedDroneIds): number => {
    const sourceNodeIdByDroneId = collectCloneSourceNodeIdByDroneId(nodeIds);
    const drones = collectCloneableDroneIdsFromCanvasSelection(nodeIds)
      .map((droneId) => ({ droneId, nodeId: sourceNodeIdByDroneId[droneId] ?? '' }));
    const chats = collectCloneableChatsFromCanvasSelection(nodeIds);
    // Files and worktrees on a topic are copied too: a paste duplicates a file and branches off a worktree.
    const items = nodeIds.flatMap((nodeId) => {
      const item = topicBoardRef.current?.cardByNodeId[nodeId]?.item;
      return item && (item.kind === 'file' || item.kind === 'worktree') ? [item] : [];
    });
    const copyChats = () => {
      const droneNames: Record<string, string> = {};
      for (const { droneId } of [...drones, ...chats]) {
        const name = String(effectiveDroneNameById[droneId] ?? '').trim();
        if (name) droneNames[droneId] = name;
      }
      useChatClipboardStore.getState().copy({ chats, drones, droneNames, view: viewportRef.current?.ownerDocument.defaultView });
    };
    if (items.length > 0) copyCanvasItems(items, drones.length + chats.length > 0 ? copyChats : null, viewportRef.current?.ownerDocument.defaultView);
    else if (drones.length + chats.length > 0) copyChats();
    return drones.length + chats.length + items.length;
  }, [effectiveDroneNameById, selectedDroneIds]);

  /** Pastes copied files as copies beside them, and worktrees as new branches off them, at the cursor. */
  const pasteCopiedItems = React.useCallback(async (anchor: { x: number; y: number }) => {
    const items = copiedCanvasItems();
    if (items.length === 0 || !itemContainer) return;
    setMessageError(null);
    const made: CanvasTopicItem[] = [];
    for (const item of items) {
      try {
        if (item.kind === 'file') {
          // Inside a folder of the same workspace, the copy goes there; anywhere else, beside the original.
          const into = enteredGroup?.kind === 'folder' && enteredGroup.browseId === item.browseId ? enteredGroup.path : undefined;
          made.push(await duplicateFile(item, into));
          if (into) reloadFolder();
        }
        else if (item.kind === 'worktree') {
          const base = item.branch ?? baseName(item.path);
          let created: CanvasTopicItem | null = null;
          for (let attempt = 1; !created && attempt <= 20; attempt += 1) {
            try {
              created = await createWorktree(item.droneId, { base: item.path, branch: `${base}-copy${attempt > 1 ? `-${attempt}` : ''}` });
            } catch (error: any) {
              if (!/already exists/i.test(String(error?.message ?? ''))) throw error;
            }
          }
          if (created) made.push(created);
        }
      } catch (error: any) {
        setMessageError(error?.message ?? String(error));
      }
    }
    dropItemsOnTopic(made, anchor);
  }, [dropItemsOnTopic, enteredGroup, itemContainer]);

  /** Clones what was copied here or in the Chats window. `at` is a client point, e.g. where a menu opened. */
  const pasteCopiedCanvasNodesAsClones = React.useCallback((at?: { x: number; y: number }) => {
    const { panX, panY, scale } = getView();
    const clipboard = pastableClipboard(useChatClipboardStore.getState(), boardDroneId);
    const copiedDroneIds = clipboard.drones.map((drone) => drone.droneId);
    const copiedChats = clipboard.chats.map((chat) => ({ ...chat, nodeId: createCanvasChatNodeId(chat.droneId, chat.chatName) }));
    if (copiedDroneIds.length === 0 && copiedChats.length === 0) return;
    const sourceNodeIdByDroneId = Object.fromEntries(clipboard.drones.map((drone) => [drone.droneId, drone.nodeId]));

    // Paste lands under the cursor, or mid-view when the cursor is elsewhere.
    const viewport = viewportRef.current;
    let anchor: { x: number; y: number } | null = null;
    if (viewport) {
      const rect = viewport.getBoundingClientRect();
      const cursor = at ?? cursorClientPointRef.current;
      anchor = screenToStorePoint(
        cursor?.x ?? rect.left + rect.width / 2,
        cursor?.y ?? rect.top + rect.height / 2,
        rect,
        panX,
        panY,
        scale,
      );
    }
    // Pasting again in the same spot steps aside instead of stacking clones exactly on top of each other.
    const lastPaste = lastPasteRef.current;
    const repeat =
      anchor && lastPaste && Math.hypot(anchor.x - lastPaste.x, anchor.y - lastPaste.y) < CLONE_OFFSET_X_PX
        ? lastPaste.count + 1
        : 0;
    if (anchor) lastPasteRef.current = { x: anchor.x, y: anchor.y, count: repeat };
    const sourceNodeIds = [
      ...copiedDroneIds.map((droneId) => sourceNodeIdByDroneId[droneId] ?? ''),
      ...copiedChats.map((source) => source.nodeId),
    ];
    const pasteAnchor = anchor
      ? { x: anchor.x + repeat * CLONE_OFFSET_X_PX, y: anchor.y + repeat * CLONE_OFFSET_Y_PX }
      : null;
    const positionBySourceNodeId = planCanvasPastePositions({
      sourceNodeIds,
      boundsById: readCompactNodeBounds(),
      anchor: pasteAnchor,
      fallbackOffset: { x: CLONE_OFFSET_X_PX * (repeat + 1), y: CLONE_OFFSET_Y_PX * (repeat + 1) },
    });
    // Chats copied in the Chats window may have no card here; cascade them from the paste point.
    if (pasteAnchor) {
      sourceNodeIds.filter((nodeId) => nodeId && !positionBySourceNodeId[nodeId]).forEach((nodeId, index) => {
        positionBySourceNodeId[nodeId] = { x: pasteAnchor.x + index * CLONE_OFFSET_X_PX, y: pasteAnchor.y + index * CLONE_OFFSET_Y_PX };
      });
    }

    void (async () => {
      const pastedNodeIds: string[] = [];
      // Clones are selected the moment their cards appear, so Q records into them without waiting for the copy.
      const shownNodeIds: string[] = [];
      const showPasted = (nodeId: string) => {
        if (shownNodeIds.includes(nodeId)) return;
        shownNodeIds.push(nodeId);
        setSelectedDroneIds(shownNodeIds.slice());
      };
      // Drone clones are heavy (each builds a runtime), so they stay sequential.
      const cloneDrones = async () => {
        if (!onCloneDrone) return;
        for (const sourceDroneId of copiedDroneIds) {
          const drone = droneById[sourceDroneId];
          const position = positionBySourceNodeId[sourceNodeIdByDroneId[sourceDroneId] ?? ''];
          if (!drone || !position) continue;
          const result = await onCloneDrone(drone);
          const cloneDroneId = String(result?.droneId ?? '').trim();
          const nodeId = result?.ok && cloneDroneId ? createCanvasDroneNodeId(cloneDroneId) : '';
          if (!nodeId) continue;
          const label = String(result.droneName ?? '').trim() || cloneDroneId;
          if (result.droneName) setOptimisticDroneNameById((prev) => ({ ...prev, [cloneDroneId]: label }));
          upsertNodes([{ droneId: nodeId, label, ...position }]);
          if (itemContainer) void addItems(itemContainer, [{ kind: 'drone', droneId: cloneDroneId, withChats: true }]);
          pastedNodeIds.push(nodeId);
          showPasted(nodeId);
        }
      };
      const cloneChats = () =>
        runWithConcurrency(copiedChats, CHAT_PASTE_CONCURRENCY, async (source) => {
          const position = positionBySourceNodeId[source.nodeId];
          if (!onCloneChat || !position) return;
          const ownBoard = boardDroneId === source.droneId;
          const placedNodeIds: string[] = [];
          let settle: (created: boolean) => void = () => {};
          const settled = new Promise<boolean>((resolve) => { settle = resolve; });
          const result = await onCloneChat(source.droneId, source.chatName, {
            // Keep keyboard focus on the canvas so another paste works immediately.
            select: false,
            // On a drone board the clone handler owns the card; on the global board it is placed here.
            ...(ownBoard ? { boardPosition: position } : {}),
            onPlaced: (chatName) => {
              const placedNodeId = createCanvasChatNodeId(source.droneId, chatName);
              if (!placedNodeId) return;
              if (!ownBoard) upsertNodes([{ droneId: placedNodeId, label: chatName, ...position }]);
              // A chat cloned on a topic joins it; its ID is filled in once the Hub lists it.
              if (itemContainer) void addItems(itemContainer, [{ kind: 'chat', droneId: source.droneId, chatName, chatId: null }]);
              placedNodeIds.push(placedNodeId);
              pendingClonesRef.current.set(placedNodeId, settled);
              showPasted(placedNodeId);
            },
          }).catch(() => ({ ok: false as const, chatName: undefined }));
          const nodeId = result?.ok && result.chatName ? createCanvasChatNodeId(source.droneId, result.chatName) : '';
          for (const placedNodeId of placedNodeIds) {
            if (pendingClonesRef.current.get(placedNodeId) === settled) pendingClonesRef.current.delete(placedNodeId);
          }
          settle(Boolean(nodeId));
          // A name that was tried but not created leaves the global board and the selection again.
          const abandoned = placedNodeIds.filter((placedNodeId) => placedNodeId !== nodeId);
          if (abandoned.length) {
            if (!ownBoard) removeNodes(abandoned);
            if (itemContainer) {
              void removeItems(itemContainer, abandoned.flatMap((id) => {
                const ref = parseCanvasChatNodeId(id);
                return ref ? [{ kind: 'chat' as const, droneId: ref.droneId, chatName: ref.chatName, chatId: null }] : [];
              }));
            }
            for (const id of abandoned) {
              const index = shownNodeIds.indexOf(id);
              if (index >= 0) shownNodeIds.splice(index, 1);
            }
            setSelectedDroneIds(shownNodeIds.slice());
          }
          if (!nodeId || !result.chatName) return;
          if (!ownBoard && !placedNodeIds.includes(nodeId)) upsertNodes([{ droneId: nodeId, label: result.chatName, ...position }]);
          pastedNodeIds.push(nodeId);
          showPasted(nodeId);
        });
      await Promise.all([cloneDrones(), cloneChats()]);
    })();
  }, [
    itemContainer,
    boardDroneId,
    droneById,
    readCompactNodeBounds,
    onCloneChat,
    onCloneDrone,
    getView,
    removeNodes,
    setSelectedDroneIds,
    upsertNodes,
  ]);


  /**
   * Delete and Shift+Delete. On a topic Delete takes cards off it and Shift+Delete deletes what they stand for. On the
   * global board Delete only takes cards off the board; Shift+Delete deletes the chats themselves. A drone board has no
   * cards to remove, so Delete deletes there too.
   */
  const deleteSelection = React.useCallback((nodeIds: string[], forGood: boolean) => {
    cancelActivePointerInteractions();
    setMessageError(null);
    setMessageDraft('');
    if (topicScope) {
      deleteTopicSelection(nodeIds, forGood);
      return;
    }
    if (droneScope || forGood) {
      void deleteChatNodes(sortChatNodeIdsForDestructiveDelete(nodeIds));
      return;
    }
    removeNodes(nodeIds);
  }, [cancelActivePointerInteractions, deleteChatNodes, deleteTopicSelection, droneScope, removeNodes, topicScope]);

  const onViewportKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      const targetIsEditable = isEditableElement(event.target);
      if (targetIsEditable) return;

      const bindings = useDroneHubUiStore.getState().shortcutBindings;
      const voice = isShortcutMatch(bindings.toggleChatVoiceRecording, event.nativeEvent);
      const send = isShortcutMatch(bindings.sendActiveChatComposer, event.nativeEvent);
      const asap = event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
      if (!event.repeat && (voice || send || asap) && activeComposer?.hasVoiceShortcutOverride()) {
        // Live dictation already has its composer: Q stops it and S sends there, without moving it to the canvas.
        event.preventDefault();
        event.stopPropagation();
        if (voice) activeComposer.toggleVoiceRecording();
        else activeComposer.sendMessage(asap ? 'asap' : undefined);
        return;
      }
      if (
        !event.repeat && liveDictation && selectedDroneIds.length > 0 &&
        isShortcutMatch(bindings.toggleContinuousDictation, event.nativeEvent) &&
        (liveDictation.status === 'idle' || liveDictation.status === 'error')
      ) {
        event.preventDefault();
        event.stopPropagation();
        followCanvasComposer();
        void liveDictation.toggle();
        return;
      }
      if (!event.repeat && (voice || send || asap)) {
        event.preventDefault();
        event.stopPropagation();
        // A canvas with no recipients must not fall through to another chat.
        if (!selectedDroneIds.length || !activeComposer) return;
        requestAnimationFrame(() => {
          const id = viewportRef.current?.querySelector<HTMLElement>('[data-canvas-message-bar] [data-active-composer-id]')?.dataset.activeComposerId;
          if (!id) return;
          activeComposer.focusComposer(id);
          if (activeComposer.ensureTargetId() !== id) return;
          if (voice) activeComposer.toggleVoiceRecording();
          else activeComposer.sendMessage(asap ? 'asap' : 'queue');
        });
        return;
      }

      // Keyboard twins of the mouse back and forward buttons. When there is nowhere to
      // go, the key falls through to whatever else it is bound to.
      if (
        !event.repeat &&
        ((isShortcutMatch(bindings.canvasBack, event.nativeEvent) && canvasBack()) ||
          (isShortcutMatch(bindings.canvasForward, event.nativeEvent) && canvasForward()))
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // On a drone board the create-drone shortcut keeps its app-wide meaning.
      if (!droneScope && isShortcutMatch(createDraftShortcutBinding, event.nativeEvent)) {
        event.preventDefault();
        event.stopPropagation();
        createDraftNearViewportCenter();
        return;
      }

      if (isShortcutMatch(focusPrimaryChatInputShortcutBinding, event.nativeEvent)) {
        if (selectedDroneIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          openMessageBar();
        }
        return;
      }

      const key = event.key.toLowerCase();
      const isPrimaryMod = event.ctrlKey || event.metaKey;

      if (!event.repeat && isPrimaryMod && !event.altKey && !event.shiftKey && key === 'c') {
        canvasPerf.action('copy');
        const copiedNodeCount = copyCanvasNodesForClone();
        if (copiedNodeCount > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      if (!event.repeat && isPrimaryMod && !event.altKey && !event.shiftKey && key === 'v') {
        const items = itemContainer ? copiedCanvasItems() : [];
        if (items.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          void pasteCopiedItems(pastePoint());
        }
        if (chatClipboardHasContent(useChatClipboardStore.getState(), boardDroneId)) {
          event.preventDefault();
          event.stopPropagation();
          canvasPerf.action('paste');
          pasteCopiedCanvasNodesAsClones();
        }
        return;
      }

      if (isPrimaryMod && !event.altKey && !event.shiftKey && key === 'a') {
        event.preventDefault();
        event.stopPropagation();
        canvasPerf.action('select-all');
        setSelectedDroneIds(nodeOrder.slice());
        return;
      }

      if (key === 'escape') {
        event.preventDefault();
        event.stopPropagation();
        // In the full view Escape steps back out of it: first out of the chat panel, then out of the full view. The
        // selection stays, as when the canvas is left any other way.
        const fullView = useCanvasFullViewStore.getState();
        if (fullView.fullView) {
          if (fullView.chatPanelOpen) closeCanvasChatPanel();
          else leaveCanvasFullView();
          return;
        }
        canvasPerf.action('clear-selection');
        clearSelection();
        return;
      }

      if (key === 'f2' && !isPrimaryMod && !event.altKey && !event.shiftKey) {
        if (selectedDroneIds.length !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        beginInlineRename(selectedDroneIds[0]);
        return;
      }

      // Backspace and Alt+Left go back to the global board; Shift+Backspace and Alt+Right come forward to this drone's.
      const plainBackspace = key === 'backspace' && !event.ctrlKey && !event.metaKey && !event.altKey;
      const altArrow = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        (key === 'arrowleft' || key === 'arrowright');
      if (plainBackspace || altArrow) {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey || key === 'arrowright') canvasForward();
        else canvasBack();
        return;
      }

      // Only Delete removes cards: Backspace navigates, as in a browser.
      if (key === 'delete' && selectedDroneIds.length > 0) {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        canvasPerf.action('delete');
        deleteSelection(selectedDroneIds, event.shiftKey);
      }
    },
    [
      canvasBack,
      canvasForward,
      activeComposer,
      beginInlineRename,
      clearSelection,
      copyCanvasNodesForClone,
      createDraftShortcutBinding,
      boardDroneId,
      droneScope,
      nodeOrder,
      openMessageBar,
      deleteSelection,
      createDraftNearViewportCenter,
      focusPrimaryChatInputShortcutBinding,
      pasteCopiedCanvasNodesAsClones,
      pasteCopiedItems,
      itemContainer,
      removeNodes,
      selectedDroneIds,
      setSelectedDroneIds,
      liveDictation,
      followCanvasComposer,
    ],
  );

  // Whether the person's last click or key press was on the canvas. A selection that follows a chat opened elsewhere
  // is not someone choosing recipients here.
  const lastInputOnCanvasRef = React.useRef(false);
  React.useEffect(() => {
    const win = viewportRef.current?.ownerDocument.defaultView ?? window;
    const note = (event: Event) => {
      const viewport = viewportRef.current;
      const target = event.target instanceof Element ? event.target : null;
      // The message bar is not where chats are chosen: its waiting-send chips open other chats, for one.
      lastInputOnCanvasRef.current = Boolean(
        viewport && target && viewport.contains(target) && !target.closest('[data-canvas-message-bar]'),
      );
    };
    // On the window, so this runs before the document's focus routing: React applies that routing (and the selection
    // it may change) before a later listener on the same click would run.
    win.addEventListener('pointerdown', note, true);
    win.addEventListener('keydown', note, true);
    return () => {
      win.removeEventListener('pointerdown', note, true);
      win.removeEventListener('keydown', note, true);
    };
  }, []);

  // Choosing other chats on the canvas during live dictation sends to the chats left behind and dictates to the new ones.
  const selectionSignature = selectedDroneIds.join('|');
  React.useEffect(() => {
    const status = liveDictationStatusRef.current;
    if (!selectionSignature || status === 'idle' || status === 'error' || !lastInputOnCanvasRef.current) return;
    followCanvasComposer();
  }, [followCanvasComposer, selectionSignature]);

  // Each card's squares, the same array while nothing on it changed, so its card does not render again.
  const squaresCacheRef = React.useRef<Record<string, readonly CanvasSideChatSquare[]>>({});
  const squaresByNodeId = React.useMemo(() => {
    const previous = squaresCacheRef.current;
    const out: Record<string, readonly CanvasSideChatSquare[]> = {};
    for (const [nodeId, squares] of Object.entries(sideChatSquaresByNodeId)) {
      const next = squares.flatMap((square) => {
        const detail = detailByNodeId[square.nodeId];
        return detail ? [{
          nodeId: square.nodeId, chatName: square.chatName, kind: square.kind, composer: square.composer, detail,
          open: openChatShown && square.nodeId === sidebarSelectedChatNodeId,
        }] : [];
      });
      const kept = previous[nodeId];
      out[nodeId] = kept && kept.length === next.length && kept.every((square, index) =>
        square.nodeId === next[index]!.nodeId && square.kind === next[index]!.kind && square.composer === next[index]!.composer
        && square.detail === next[index]!.detail && square.open === next[index]!.open)
        ? kept
        : next;
    }
    squaresCacheRef.current = out;
    return out;
  }, [detailByNodeId, openChatShown, sideChatSquaresByNodeId, sidebarSelectedChatNodeId]);

  /** The branch of the worktree a chat said it works in, when it is not the drone's own checkout. */
  const worktreeBranchOf = (droneId: string, chatName: string): string | null => {
    const worktree = droneById[droneId]?.chatWorktrees?.[chatName];
    return worktree ? worktree.branch ?? baseName(worktree.path) : null;
  };
  /** The line under an item's card: where it is. */
  const itemCardDetail = (item: CanvasOtherItem): string => {
    switch (item.kind) {
      case 'drone-group':
        return item.repoPath ? repoPathLabel(item.repoPath) : '';
      case 'chat-group':
        return String(effectiveDroneNameById[item.droneId] ?? '').trim() || item.droneId;
      // A file's or workspace's path is long and says little at a glance; the File Explorer shows it.
      case 'workspace':
      case 'file':
        return '';
      case 'worktree':
        return String(effectiveDroneNameById[item.droneId] ?? '').trim() || item.droneId;
      case 'change-request':
        return String(effectiveDroneNameById[item.droneId] ?? '').trim();
    }
  };
  const cardById: Record<string, React.ReactElement> = {};
  for (const node of nodes) {
    const draftNode = isCanvasDraftNodeId(node.droneId);
    const canvasDroneId = draftNode ? null : parseCanvasDroneNodeId(node.droneId);
    const droneNode = Boolean(canvasDroneId);
    const chatRef = draftNode ? null : parseCanvasChatNodeId(node.droneId);
    const nodeDroneId = canvasDroneId ?? chatRef?.droneId ?? null;
    const selected = selectedDroneIdSet.has(node.droneId);
    const dragging = draggingNodeId === node.droneId;
    const inlineEditing = inlineRenamingDroneId === node.droneId;
    const assignmentHoverTarget = assignmentHoverNodeId === node.droneId && assignmentHoverTargetCount > 0;
    const isActiveSidebarChat = openChatShown && Boolean(chatRef && node.droneId === sidebarSelectedChatNodeId);
    const indicatorState = draftNode
      ? null
      : droneNode && canvasDroneId
        ? chatNodeStateById[createCanvasChatNodeId(canvasDroneId, 'default')] ?? null
        : chatNodeStateById[node.droneId] ?? null;
    const deleting = Boolean(deletingChatNodeById[node.droneId]);
    const topicItem = topicBoard?.cardByNodeId[node.droneId]?.item;
    if (topicItem && topicItem.kind !== 'drone' && topicItem.kind !== 'chat') {
      cardById[node.droneId] = <CanvasItemCard
        nodeId={node.droneId}
        item={topicItem}
        label={topicBoard!.cardByNodeId[node.droneId]!.label}
        detail={itemCardDetail(topicItem)}
        selected={selected}
        dragging={dragging}
        nodeWidth={detailedWidthByNodeId[node.droneId] ?? DETAILED_CARD_WIDTH_PX}
        nodeHeight={DETAILED_CARD_HEIGHT_PX}
        actions={nodeActionsRef}
        nodeElementByDroneIdRef={nodeElementByDroneIdRef}
        rename={inlineRenamingDroneId === node.droneId
          ? { draft: inlineRenameDraft, busy: inlineRenameBusy, inputRef: inlineRenameInputRef, settledRef: inlineRenameSettledRef }
          : null}
      />;
      continue;
    }
    const detail = detailByNodeId[node.droneId];
    if (!detail) continue;
    const nodeWidth = detailedWidthByNodeId[node.droneId] ?? DETAILED_CARD_WIDTH_PX;
    const nodeHeight = DETAILED_CARD_HEIGHT_PX;
    // A drone board is one drone's chats: its repository and branch are the same on every card.
    // A chat linked to its drone's card on this canvas shows neither: the drone card does.
    const repoFromDroneCard = Boolean(chatRef && droneNodeByDroneId[chatRef.droneId]);
    const showRepo = Boolean(nodeDroneId) && !droneScope && !repoFromDroneCard;
    // A draft shows where its chat goes: a drone, as that drone's chats do, or the repository of the drone it makes.
    const draftDroneId = draftNode ? draftTargetDroneId(node.droneId) : '';
    const repoLabel = draftNode
      ? (draftDroneId ? String(droneRepoById[draftDroneId] ?? '').trim() : draftRepoPath ? repoPathLabel(draftRepoPath) : '')
      : showRepo
        ? String(droneRepoById[nodeDroneId!] ?? '').trim()
        : '';
    const repoBranch = !draftNode && showRepo
      ? String(droneById[nodeDroneId!]?.repoBranch ?? '').trim()
      : '';
    const canvasDroneLabel = canvasDroneId
      ? String(effectiveDroneNameById[canvasDroneId] ?? '').trim() || canvasDroneId
      : '';
    // A chat away from its drone's card names its drone; a drone card is its own name.
    const ownerDroneId = draftDroneId || (chatRef && showRepo ? chatRef.droneId : '');
    const ownerLabel = ownerDroneId ? String(effectiveDroneNameById[ownerDroneId] ?? '').trim() || ownerDroneId : '';
    const primaryLabel = inlineEditing ? inlineRenameDraft : droneNode ? canvasDroneLabel : chatRef?.chatName ?? node.label;
    cardById[node.droneId] = <CanvasNodeCard
      nodeId={node.droneId}
      detail={detail}
      draftNode={draftNode}
      droneNode={droneNode}
      canvasDroneId={canvasDroneId}
      nodeDroneId={nodeDroneId}
      selected={selected}
      dragging={dragging}
      inlineEditing={inlineEditing}
      assignmentHoverTarget={assignmentHoverTarget}
      assignmentHoverTargetCount={assignmentHoverTarget ? assignmentHoverTargetCount : 0}
      foldTarget={organizedDrop?.kind === 'fold' && organizedDrop.targetId === node.droneId}
      isActiveSidebarChat={isActiveSidebarChat}
      indicatorState={indicatorState}
      deleting={deleting}
      nodeWidth={nodeWidth}
      nodeHeight={nodeHeight}
      repoLabel={repoLabel}
      ownerLabel={ownerLabel}
      repoTitle={draftNode ? (draftDroneId ? String(droneById[draftDroneId]?.repoPath ?? '').trim() : draftRepoPath) : showRepo ? String(droneById[nodeDroneId!]?.repoPath ?? '').trim() : undefined}
      repoBranch={repoBranch}
      primaryLabel={primaryLabel}
      showCanvasLastMessagePreviews={showCanvasLastMessagePreviews}
      inlineRenameDraft={inlineEditing ? inlineRenameDraft : ''}
      inlineRenameBusy={inlineEditing && inlineRenameBusy}
      runtime={droneById[canvasDroneId ?? '']?.runtime}
      actions={nodeActionsRef}
      nodeElementByDroneIdRef={nodeElementByDroneIdRef}
      inlineRenameInputRef={inlineRenameInputRef}
      inlineRenameSettledRef={inlineRenameSettledRef}
      sideChatSquares={squaresByNodeId[node.droneId]}
      worktreeBranch={chatRef ? worktreeBranchOf(chatRef.droneId, chatRef.chatName) : null}
    />;
  }

  /** What the topic menu's search can add: drones, chats and workspaces. */
  const topicSearchTargets = React.useCallback(() => {
    const out: Array<{ key: string; label: string; detail: string; item: CanvasTopicItem }> = [];
    for (const drone of Object.values(droneById)) {
      const droneName = String(effectiveDroneNameById[drone.id] ?? '').trim() || drone.id;
      out.push({ key: `drone:${drone.id}`, label: droneName, detail: drone.repoPath ? `drone · ${repoPathLabel(drone.repoPath)}` : 'drone', item: { kind: 'drone', droneId: drone.id, withChats: true } });
      for (const chatName of drone.chats ?? []) {
        out.push({ key: `chat:${drone.id}:${chatName}`, label: chatName, detail: `chat · ${droneName}`, item: { kind: 'chat', droneId: drone.id, chatName, chatId: drone.chatIds?.[chatName] ?? null } });
      }
    }
    for (const workspace of searchWorkspacesRef.current) {
      out.push({ key: `ws:${workspace.browseId}`, label: workspace.name, detail: `workspace · ${workspace.category}`, item: { kind: 'workspace', browseId: workspace.browseId, name: workspace.name } });
    }
    return out;
  }, [droneById, effectiveDroneNameById]);
  const searchWorkspacesRef = React.useRef<Array<{ browseId: string; name: string; category: string }>>([]);
  React.useEffect(() => {
    if (!topicScope) return;
    void browsableWorkspacesForLinks().then((workspaces) => { searchWorkspacesRef.current = Array.isArray(workspaces) ? workspaces : []; }).catch(() => {});
  }, [topicScope]);
  const addSearchedItem = React.useCallback((item: CanvasTopicItem) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const view = getView();
    dropItemsOnTopic([item], screenToStorePoint(rect.left + rect.width / 2, rect.top + rect.height / 2, rect, view.panX, view.panY, view.scale));
  }, [dropItemsOnTopic, getView, screenToStorePoint]);
  // Where the canvas is in the topic: the topic, each group gone into, and a drone's board opened from there.
  const breadcrumbs = React.useMemo(() => {
    const topic = activeTopic ?? (droneScope && returnScopeRef.current === 'topic' ? hubTopicForCrumbs : null);
    if (!topic) return [];
    const crumbs: Array<{ key: string; label: string; title?: string }> = [{ key: `topic:${topic.id}`, label: topic.name || 'Topic' }];
    for (const key of enteredGroupKeys) {
      const group = parseGroupKey(key);
      if (!group) continue;
      const label = group.kind === 'drone-group' ? group.label : group.kind === 'folder' ? group.name : baseName(group.path);
      const title = group.kind === 'chat-group' ? `${label} (${String(effectiveDroneNameById[group.droneId] ?? '').trim() || group.droneId})` : group.kind === 'folder' ? group.path : label;
      crumbs.push({ key, label, title });
    }
    if (droneScope && boardDrone) crumbs.push({ key: `drone:${boardDrone.id}`, label: String(effectiveDroneNameById[boardDrone.id] ?? '').trim() || boardDrone.id });
    return crumbs;
  }, [activeTopic, boardDrone, droneScope, effectiveDroneNameById, enteredGroupKeys, hubTopicForCrumbs]);
  const openBreadcrumb = React.useCallback((index: number) => leaveGroupsTo(index), [leaveGroupsTo]);

  // The canvas's own menu: a right-click that does not move. On empty canvas it makes things; on a card it opens,
  // copies, takes off or deletes, as the keys do.
  const [contextMenu, setContextMenu] = React.useState<{ x: number; y: number; nodeId: string | null; at: { x: number; y: number } } | null>(null);
  const openContextMenuRef = React.useRef<(clientX: number, clientY: number, nodeId: string | null) => void>(() => {});
  openContextMenuRef.current = (clientX, clientY, nodeId) => {
    if (nodeId && !selectedDroneIds.includes(nodeId)) setSelectedDroneIds([nodeId]);
    setContextMenu({ x: clientX, y: clientY, nodeId, at: pastePoint({ x: clientX, y: clientY }) });
  };
  React.useEffect(() => {
    if (!contextMenu) return;
    const view = panelRef.current?.ownerDocument.defaultView ?? window;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setContextMenu(null);
    };
    view.addEventListener('keydown', onKey, true);
    return () => view.removeEventListener('keydown', onKey, true);
  }, [contextMenu]);
  React.useEffect(() => setContextMenu(null), [boardKey]);
  const menuNodeIds = contextMenu?.nodeId ? (selectedDroneIds.includes(contextMenu.nodeId) ? selectedDroneIds : [contextMenu.nodeId]) : [];
  const menuItem = contextMenu?.nodeId ? topicBoard?.cardByNodeId[contextMenu.nodeId]?.item ?? null : null;
  const menuCard = contextMenu?.nodeId ? topicBoard?.cardByNodeId[contextMenu.nodeId] ?? null : null;
  const runMenu = (action: () => void) => {
    setContextMenu(null);
    action();
    focusViewportElement();
  };
  // The drone a drone or chat card is of, for a new chat below it.
  const menuDroneId = contextMenu?.nodeId && !droneScope
    ? (() => {
      const droneId = parseCanvasDroneNodeId(contextMenu.nodeId) ?? parseCanvasChatNodeId(contextMenu.nodeId)?.droneId ?? null;
      return droneId && droneById[droneId] ? droneId : null;
    })()
    : null;
  /** A draft below the card that goes to its drone. */
  const createDraftBelowCard = (nodeId: string, droneId: string) => {
    const node = getView().nodesByDroneId[nodeId];
    if (!node) return;
    const width = nodeWidthByDroneId[nodeId] ?? NODE_MIN_WIDTH_PX;
    const height = nodeHeightByDroneId[nodeId] ?? NODE_HEIGHT_PX;
    const half = newCardHalfInStore('Untitled');
    createDraftAtWorldPoint(node.x + width / 2, node.y + height + 24 + half.y, { focus: 'canvas', droneId });
  };
  const boardChatDroneName = boardChatDroneId ? String(effectiveDroneNameById[boardChatDroneId] ?? '').trim() || boardChatDroneId : '';

  // What the create dialog offers, loaded when it opens.
  const [createWorkspaces, setCreateWorkspaces] = React.useState<Array<{ browseId: string; name: string; kind: 'folder' | 'drone'; path?: string; droneId?: string }>>([]);
  React.useEffect(() => {
    if (createRequest?.kind !== 'file') return;
    void browsableWorkspacesForLinks().then(setCreateWorkspaces).catch((error: any) => setMessageError(error?.message ?? String(error)));
  }, [createRequest?.kind]);
  // The open drone's own files first: where a new file most likely belongs.
  const createWorkspaceOptions = React.useMemo(() => {
    const own = boardDrone ? ownWorkspaceOf(boardDrone, createWorkspaces as BrowsableWorkspace[]) : null;
    return [...createWorkspaces]
      .sort((a, b) => Number(b.browseId === own?.browseId) - Number(a.browseId === own?.browseId))
      .map((workspace) => ({ value: workspace.browseId, label: workspace.name, detail: workspace.path }));
  }, [boardDrone, createWorkspaces]);
  const createFolderOf = React.useCallback((browseId: string) => {
    const workspace = createWorkspaces.find((candidate) => candidate.browseId === browseId);
    if (!workspace) return '/';
    if (workspace.kind === 'folder') return workspace.path ?? '/';
    const drone = workspace.droneId ? droneById[workspace.droneId] : undefined;
    return drone ? droneHomePath(drone) : '/';
  }, [createWorkspaces, droneById]);
  const createBranchesOf = React.useCallback(async (droneId: string) => (await listWorktrees(droneId)).map((worktree) => ({
    value: worktree.path,
    label: `${worktree.branch ?? baseName(worktree.path)}${worktree.main ? ' (checkout)' : ''}`,
    detail: worktree.path,
  })), []);
  const createInitial = React.useMemo(() => {
    if (!createRequest) return undefined;
    const selectedItem = selectedDroneIds.length === 1 ? topicBoard?.cardByNodeId[selectedDroneIds[0]!]?.item : undefined;
    if (enteredGroup?.kind === 'folder') return { browseId: enteredGroup.browseId, folder: enteredGroup.path };
    if (selectedItem?.kind === 'file') return { browseId: selectedItem.browseId, folder: selectedItem.directory ? selectedItem.path : parentOf(selectedItem.path) };
    if (selectedItem && 'droneId' in selectedItem) return { droneId: selectedItem.droneId, ...(selectedItem.kind === 'worktree' ? { base: selectedItem.path } : {}) };
    return undefined;
  }, [createRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  const repoDroneOptions = React.useMemo(() => {
    const onTopic = new Set(topicDrones.map((drone) => drone.id));
    return Object.values(droneById)
      .filter((drone) => String(drone.repoPath ?? '').trim())
      .sort((a, b) => Number(onTopic.has(b.id)) - Number(onTopic.has(a.id)))
      .map((drone) => ({ value: drone.id, label: String(effectiveDroneNameById[drone.id] ?? '').trim() || drone.id, detail: repoPathLabel(drone.repoPath) }));
  }, [droneById, effectiveDroneNameById, topicDrones]);
  const createFromDialog = React.useCallback(async (values: CanvasCreateValues) => {
    const at = createRequest?.at ?? pastePoint();
    let item: CanvasTopicItem;
    if (values.kind === 'file') item = await createFile(values.browseId, values.folder, values.name, values.directory);
    else if (values.kind === 'worktree') item = await createWorktree(values.droneId, { branch: values.branch, base: values.base || undefined });
    else {
      const workspace = await createWorkspace(values.name);
      item = { kind: 'workspace', browseId: `host:workspace-${workspace.id}`, name: workspace.name };
    }
    setCreateRequest(null);
    dropItemsOnTopic([item], at);
  }, [createRequest, dropItemsOnTopic, pastePoint]);

  const cursorClassName = panning
    ? 'cursor-grabbing'
    : draggingNodeId
      ? 'cursor-grabbing'
      : selectionBox
        ? 'cursor-crosshair'
        : 'cursor-default';

  return (
    <UiPanel
      ref={panelRef}
      surface="alternate"
      flush
      className="relative h-full w-full"
    >
        <UiPanelToolbar aria-label="Canvas controls" className="min-h-0 gap-1.5 px-2 py-1">
          <div className="flex flex-shrink-0 items-center gap-1" role="group" aria-label="Canvas board">
            {boardDrone ? (
              <UiToolbarButton size="xsmall"
                pressed={droneScope}
                onClick={() => (droneScope ? undefined : openDroneBoard())}
                title="Every chat of this drone, laid out for you. New, cloned and side chats appear on their own."
              >
                This drone
              </UiToolbarButton>
            ) : null}
            {droneScope ? (
              <UiToolbarIconButton size="xsmall"
                onClick={() => setOrganizedDroneBoard(!organizedSetting)}
                label="Organized layout"
                icon={<OrganizedLayoutIcon />}
                tone="accent"
                active={organizedSetting}
                aria-pressed={organizedSetting}
                title={organizedSetting
                  ? 'Organized: chats are laid out for you, copies and created chats beside the chat they came from, side chats as squares on it. Click to place cards yourself again.'
                  : 'Lay the chats out for you: everything fits, copies and created chats beside the chat they came from, side chats as squares on it. Your own layout stays for when you turn it off.'}
              />
            ) : null}
            <UiToolbarButton size="xsmall"
              pressed={!droneScope && !topicScope}
              onClick={() => goToCanvasPlace({ ...currentCanvasPlace(), scope: 'global' })}
              title="One board shared across drones. Drag drones and chats in from the sidebar."
            >
              Global
            </UiToolbarButton>
            <CanvasTopicSwitcher defaultRepoPath={String(createRepoPath ?? '').trim()} onOpened={focusViewportElement}
              droneNameById={existingDroneNameById} deleteMode={droneDeleteMode} onDeleteDrones={onDeleteDronesConfirmed}
              searchTargets={topicSearchTargets} onAddItem={addSearchedItem} />
          </div>
          {droneScope ? null : (
            <UiToolbarIconButton size="xsmall"
              onClick={() => setCanvasControlsExpanded((expanded) => !expanded)}
              label={canvasControlsExpanded ? 'Hide canvas creation controls' : 'Show canvas creation controls'}
              icon={<IconTune className="h-3.5 w-3.5" />}
              tone="accent"
              active={canvasControlsExpanded}
              title={canvasControlsExpanded ? 'Hide canvas creation controls' : 'Show canvas creation controls'}
              aria-expanded={canvasControlsExpanded}
            />
          )}
          {/* Clipped rather than run under the controls on the right when the pane is narrow. */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            <UiToolbarButton size="xsmall"
              pressed={showCanvasLastMessagePreviews}
              onClick={() =>
                setShowCanvasLastMessagePreviews(!showCanvasLastMessagePreviews)
              }
              title="Show the latest agent reply above canvas nodes."
            >
              Last msgs
            </UiToolbarButton>
            <ChatStepsControl />
            {canvasCost ? (
              <span className="px-1 font-mono text-[11px] tabular-nums text-[var(--muted)]" data-canvas-cost-total
                title="What the chats on this canvas have cost in all. Hover a card for its own.">
                {canvasCost}
              </span>
            ) : null}
            <UiToolbarButton size="xsmall"
              pressed={!hideSideChatWindowsWithCanvas}
              onClick={() => setHideSideChatWindowsWithCanvas(!hideSideChatWindowsWithCanvas)}
              title="Keep floating side chat windows visible while the canvas is open. Off, they stay hidden until the canvas is closed."
            >
              Side chat windows
            </UiToolbarButton>
          </div>
          {/* The organized board always shows all of itself: nothing here to pan or zoom. */}
          {organized ? null : (
            <div className="ml-auto flex flex-shrink-0 items-center gap-1">
              <CanvasEdgePanControls lock={edgePan} />
              <span className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
              <UiToolbarButton size="xsmall" onClick={fitViewportToNodes} disabled={nodes.length === 0} title="Zoom and pan so every node is in view">
                Fit
              </UiToolbarButton>
              <UiToolbarButton size="xsmall" onClick={resetViewport} title="Reset canvas view">
                Reset
              </UiToolbarButton>
              <CanvasZoomLabel boardKey={boardKey} />
            </div>
          )}
        </UiPanelToolbar>
        {breadcrumbs.length > 1 ? (
          <UiPanelToolbar aria-label="Where you are in the topic" className="min-h-0 px-2 py-0.5">
            <CanvasTopicBreadcrumbs crumbs={breadcrumbs} onOpen={openBreadcrumb} />
          </UiPanelToolbar>
        ) : null}
        {canvasControlsExpanded && !droneScope ? (
          <UiPanelToolbar
            aria-label="Canvas creation defaults"
            className="flex-wrap overflow-visible px-3 py-2"
          >
            {/* The agent, model, and access for new drones are in the composer's picker. */}
            <UiToolbarButton
              onClick={onOpenCustomAgentModal}
              disabled={controlsDisabled}
              title="Manage custom agents"
            >
              Custom agents
            </UiToolbarButton>
            <div className="flex items-center gap-1.5">
              <span className="text-10 font-[var(--weight-semibold)] text-[var(--muted-dim)] tracking-wide uppercase" style={{ fontFamily: 'var(--display)' }}>
                Repo
              </span>
              <UiMenuSelect
                variant="toolbar"
                value={normalizedCreateRepoPath}
                onValueChange={changeCreateRepoPath}
                entries={createRepoMenuEntries}
                disabled={controlsDisabled}
                triggerClassName="min-w-[170px] max-w-[280px]"
                panelClassName="w-[380px] max-w-[calc(100vw-3rem)]"
                menuClassName="max-h-[220px] overflow-y-auto"
                title={normalizedCreateRepoPath || 'No repo'}
                triggerLabel={normalizedCreateRepoPath ? repoPathLabel(normalizedCreateRepoPath) : 'No repo'}
                triggerLabelClassName={normalizedCreateRepoPath ? 'font-mono text-11' : undefined}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-10 font-[var(--weight-semibold)] text-[var(--muted-dim)] tracking-wide uppercase" style={{ fontFamily: 'var(--display)' }}>
                Group
              </span>
              <UiToolbarInput
                value={normalizedCreateGroup}
                onChange={(event) => onCreateGroupChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') event.currentTarget.blur();
                }}
                disabled={controlsDisabled}
                placeholder="Optional group"
                className="w-[150px]"
                title="Set group for canvas-created drones."
              />
              <UiToolbarButton
                onClick={() => onCreateGroupChange('')}
                disabled={controlsDisabled || !normalizedCreateGroup.trim()}
                title="Clear group"
              >
                Clear
              </UiToolbarButton>
            </div>
          </UiPanelToolbar>
        ) : null}

      <UiPanelBody
        ref={setViewportNodeRef}
        tabIndex={0}
        data-shortcut-capture="true"
        data-drone-canvas-viewport="1"
        className={`relative flex-1 min-h-0 overflow-hidden select-none outline-none dh-canvas-work-ground ${cursorClassName} ${dragOverCanvas ? 'ring-1 ring-inset ring-[var(--accent-muted)]' : ''}`}
        onKeyDown={onViewportKeyDown}
        onMouseDown={onCanvasMouseDown}
        onMouseUp={onCanvasMouseUp}
        onMouseMove={(event) => {
          cursorClientPointRef.current = { x: event.clientX, y: event.clientY };
        }}
        onMouseLeave={() => {
          cursorClientPointRef.current = null;
        }}
        onDoubleClick={onCanvasDoubleClick}
        onDragOver={onViewportDragOver}
        onDragLeave={onViewportDragLeave}
        onDrop={onViewportDrop}
        // Right-drag pans the canvas; a right-click that does not move opens the canvas's own menu instead.
        onContextMenu={(event) => event.preventDefault()}
      >
        <CanvasWorldLayer boardDroneId={boardKey}>
          <CanvasEdgesLayer
            boardKey={boardKey}
            nodeIds={nodeOrder}
            sizeById={viewSizeById}
            cardSpread={cardSpread}
            preferredNodeByDroneId={preferredNodeByDroneId}
            droneNodeByDroneId={droneNodeByDroneId}
            chatNodesByDroneId={chatNodesByDroneId}
            fleetParentIdByDroneId={fleetParentIdByDroneId}
            fleetAssignedIdsByDroneId={fleetAssignedIdsByDroneId}
            forkSourceNodeIdByNodeId={edgeForkSourceNodeIdByNodeId}
            createdSourceNodeIdByNodeId={createdSourceNodeIdByNodeId}
            worktreeNodeIdByChatNodeId={worktreeNodeIdByChatNodeId}
          />
          <CanvasCardsLayer
            boardKey={boardKey}
            nodeIds={nodeOrder}
            cardById={cardById}
            cardSpread={cardSpread}
            movingNodeIds={movingNodeIds}
          />
        </CanvasWorldLayer>
        <div data-canvas-gesture-shield="" className="absolute inset-0 hidden" aria-hidden="true" />

        <HoveredCard hover={cardHover}>{(focusId) => {
          // Only the card the pointer rests on: its steps in full, off the cards. A selected card shows nothing here,
          // and neither does a draft, which has no steps yet.
          const focus = detailByNodeId[focusId];
          if (!focus || isCanvasDraftNodeId(focusId)) return null;
          const focusChat = parseCanvasChatNodeId(focusId);
          if (focusChat && droneById[focusChat.droneId]?.draftChats?.[focusChat.chatName] === true) return null;
          const focusDroneId = parseCanvasDroneNodeId(focusId);
          const title = focusDroneId
            ? String(effectiveDroneNameById[focusDroneId] ?? '').trim() || focusDroneId
            : parseCanvasChatNodeId(focusId)?.chatName ?? nodeMetaById[focusId]?.label ?? '';
          return <CanvasStepsPanel title={title} card={focus} bottomPx={stepsPanelBottomPx} />;
        }}</HoveredCard>

        {(() => {
          const slot = organizedDrop?.kind === 'slot' ? organizedDrop.slot : null;
          const line = slot && organizedLayout ? organizedDropLine(organizedLayout, slot) : null;
          if (!line) return null;
          const { panX, panY, scale } = getView();
          return (
            <div
              className="absolute pointer-events-none h-[2px] bg-[var(--accent)]"
              data-organized-drop-line={slot!.placement}
              style={{ left: panX + line.x * scale, top: panY + line.y * scale - 1, width: line.width * scale }}
            />
          );
        })()}

        {squareGhost ? (
          <div
            className="pointer-events-none absolute flex items-center gap-1"
            data-canvas-square-ghost={squareGhost.count}
            style={{ left: squareGhost.x + 8, top: squareGhost.y + 8 }}
          >
            <span className="h-2.5 w-2.5 rounded-[2px] bg-[var(--accent)]" />
            {squareGhost.count > 1 ? <span className="font-mono text-10 text-[var(--fg-secondary)]">×{squareGhost.count}</span> : null}
          </div>
        ) : null}

        {selectionBox ? (
          <div
            className="absolute pointer-events-none border border-dashed border-[var(--accent)] bg-[var(--accent-subtle)]"
            style={{
              left: selectionBox.left,
              top: selectionBox.top,
              width: selectionBox.width,
              height: selectionBox.height,
            }}
          />
        ) : null}

        <CanvasMessageBar
          selectionKey={`canvas:${boardKey ?? 'global'}:${composerDraftNodeId ?? 'messages'}`}
          targets={selectedMessageTargets}
          droneById={droneById}
          hasDrafts={selectedDroneIds.some(isCanvasDraftNodeId)}
          spawnAgentKey={newCardSettings.agentKey}
          onDraftContentChange={(content) => { composerHasAttachmentsRef.current = content.attachments.length > 0; }}
          selectedCount={selectedDroneIds.length}
          selectedLabel={selectedMessageLabel}
          sending={messageSending}
          draft={composerDraft}
          spawnCountEnabled={Boolean(selectedDraftNodeId)}
          spawnCount={draftSpawnCount}
          error={messageError}
          onSpawnCountChange={onDraftSpawnCountChange}
          onSpawnCountBlur={onDraftSpawnCountBlur}
          onDraftChange={(next) => {
            if (composerDraftNodeId) {
              setDraftPromptForNode(composerDraftNodeId, next);
            } else {
              setMessageDraft(next);
            }
            if (messageError) setMessageError(null);
          }}
          onSend={sendCanvasPrompt}
          returnHere={selectedDroneIds.length ? () => setSelectedDroneIds(selectedDroneIds) : undefined}
          draftControls={selectedDraftNodeId ? {
            // Above the input, so it can be set before typing or recording.
            meta: <DraftTargetSelect droneId={draftTargetDroneId(selectedDraftNodeId)} repoPath={draftRepoPath}
              repoPaths={draftRepoPaths} drones={draftTargetDrones} onChange={changeDraftTarget} disabled={controlsDisabled} />,
          } : null}
          runtimePicker={newCardRuntimePicker}
          references={messageReferences}
          onReferencesChange={setMessageReferences}
          referenceDropActive={composerDropHover}
        />

        {nodes.length === 0 ? (
          <CanvasEmptyState droneScope={droneScope} topicName={activeTopic ? activeTopic.name || 'Topic' : null}
            groupName={enteredGroup ? (enteredGroup.kind === 'drone-group' ? enteredGroup.label : enteredGroup.kind === 'folder' ? enteredGroup.name : baseName(enteredGroup.path)) : null} />
        ) : null}

        {dragOverCanvas || nativeDragOver ? (
          <div className="absolute inset-0 pointer-events-none border-2 border-dashed border-[var(--accent-muted)] bg-[var(--accent-subtle)]" />
        ) : null}
      </UiPanelBody>
      <CanvasEdgePanOverlay lock={edgePan} />
      {contextMenu && panelRef.current ? createPortal(
        <>
          <div className="fixed inset-0 z-[60]" aria-hidden="true" onMouseDown={() => setContextMenu(null)} onContextMenu={(event) => { event.preventDefault(); setContextMenu(null); }} />
          {/* Portaled, but React still bubbles its events to the canvas: keys and clicks stay here. */}
          <div role="menu" aria-label="Canvas" data-canvas-context-menu=""
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') setContextMenu(null); }}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            style={{ left: Math.min(contextMenu.x, (panelRef.current.ownerDocument.defaultView?.innerWidth ?? 9999) - 280), top: contextMenu.y }}
            className={`${contextMenuPanelBaseClass} fixed z-[61] w-[270px] [&_button>span:last-child]:whitespace-nowrap`}>
            {contextMenu.nodeId ? (
              <>
                {menuItem && menuItem.kind !== 'drone' && menuItem.kind !== 'chat' ? (
                  <button type="button" role="menuitem" className={contextMenuItemBaseClass} onClick={() => runMenu(() => void openTopicItem(menuItem))}>
                    {menuItem.kind === 'worktree' ? 'Show in Changes' : menuItem.kind === 'file' && !menuItem.directory ? 'Open in editor' : 'Go inside'}
                  </button>
                ) : (
                  <button type="button" role="menuitem" className={contextMenuItemBaseClass}
                    onClick={() => runMenu(() => { activateCanvasNode(contextMenu.nodeId!); if (!droneScope) openDroneBoard(); })}>
                    {droneScope ? 'Open chat' : 'Open drone board'}
                  </button>
                )}
                {menuDroneId ? (
                  <button type="button" role="menuitem" className={contextMenuItemBaseClass} data-canvas-new-chat-in={menuDroneId}
                    onClick={() => runMenu(() => createDraftBelowCard(contextMenu.nodeId!, menuDroneId))}>
                    New chat
                  </button>
                ) : null}
                {menuItem?.kind === 'file' ? (
                  <button type="button" role="menuitem" className={contextMenuItemBaseClass}
                    onClick={() => runMenu(() => void revealInExplorer(menuItem, droneById).catch((error: any) => setMessageError(error?.message ?? String(error))))}>
                    Show in File Explorer
                  </button>
                ) : null}
                <button type="button" role="menuitem" className={contextMenuItemBaseClass} onClick={() => runMenu(() => { copyCanvasNodesForClone(menuNodeIds); })}>
                  Copy
                  <span className="ml-auto pl-3 text-[11px] text-[var(--muted)]">Ctrl+C</span>
                </button>
                <div className={contextMenuSeparatorClass} />
                {/* A folder's own files only leave it by being deleted. */}
                {!droneScope && !(menuCard?.via === 'member' && enteredGroup?.kind === 'folder') ? (
                  <button type="button" role="menuitem" className={contextMenuItemBaseClass} onClick={() => runMenu(() => deleteSelection(menuNodeIds, false))}>
                    {menuCard?.via === 'member' ? 'Move out of the group' : topicScope ? 'Take off the topic' : 'Take off the board'}
                    <span className="ml-auto pl-3 text-[11px] text-[var(--muted)]">Del</span>
                  </button>
                ) : null}
                <button type="button" role="menuitem" className={`${contextMenuItemBaseClass} text-[var(--red)]`} onClick={() => runMenu(() => deleteSelection(menuNodeIds, true))}>
                  {menuItem?.kind === 'file' ? 'Delete file…' : menuItem?.kind === 'worktree' ? 'Remove worktree and branch…' : menuItem?.kind === 'drone-group' || menuItem?.kind === 'chat-group' ? 'Delete group…' : 'Delete…'}
                  <span className="ml-auto pl-3 text-[11px] text-[var(--muted)]">Shift+Del</span>
                </button>
              </>
            ) : (
              <>
                <button type="button" role="menuitem" className={contextMenuItemBaseClass}
                  onClick={() => runMenu(() => {
                    if (droneScope) createChatAtWorldPoint(contextMenu.at.x, contextMenu.at.y);
                    else createDraftAtWorldPoint(contextMenu.at.x, contextMenu.at.y, { avoidCollisions: false, focus: 'canvas' });
                  })}>
                  <span className="min-w-0 truncate">{droneScope ? 'New chat' : boardChatDroneName ? `New chat in ${boardChatDroneName}` : 'New drone'}</span>
                  <span className="ml-auto pl-3 text-[11px] text-[var(--muted)]">Double-click</span>
                </button>
                {itemContainer ? (['file', 'worktree', 'workspace'] as const).map((kind, index) => (
                  <button key={kind} type="button" role="menuitem" className={contextMenuItemBaseClass} data-canvas-create={kind}
                    onClick={() => runMenu(() => setCreateRequest({ kind, at: contextMenu.at }))}>
                    {CANVAS_CREATE_LABEL[kind]}…
                    <span className="ml-auto pl-3 text-[11px] text-[var(--muted)]" title={`Hold ${index + 2} and double-click`}>{index + 2} + double-click</span>
                  </button>
                )) : null}
                {chatClipboardHasContent(useChatClipboardStore.getState(), boardDroneId) || (itemContainer && copiedCanvasItems().length > 0) ? (
                  <>
                    <div className={contextMenuSeparatorClass} />
                    <button type="button" role="menuitem" className={contextMenuItemBaseClass}
                      onClick={() => runMenu(() => {
                        if (itemContainer && copiedCanvasItems().length > 0) void pasteCopiedItems(contextMenu.at);
                        if (chatClipboardHasContent(useChatClipboardStore.getState(), boardDroneId)) pasteCopiedCanvasNodesAsClones({ x: contextMenu.x, y: contextMenu.y });
                      })}>
                      Paste
                      <span className="ml-auto pl-3 text-[11px] text-[var(--muted)]">Ctrl+V</span>
                    </button>
                  </>
                ) : null}
              </>
            )}
          </div>
        </>,
        panelRef.current.ownerDocument.body,
      ) : null}
      {createRequest ? (
        <CanvasCreateDialog
          kind={createRequest.kind}
          workspaces={createWorkspaceOptions}
          folderOf={createFolderOf}
          drones={repoDroneOptions}
          branchesOf={createBranchesOf}
          initial={createInitial}
          onCancel={() => { setCreateRequest(null); focusViewportElement(); }}
          onCreate={createFromDialog}
        />
      ) : null}
    </UiPanel>
  );
}
