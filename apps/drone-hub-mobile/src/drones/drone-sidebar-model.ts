import {
  agentRunActivityHasResponse,
  isAgentRunFileChanges,
  isEventNotificationPrompt,
  isStoppedRunError,
  normalizeProviderModelCatalog,
  normalizeAgentPlan,
  normalizeAgentRunActivity,
  settleAgentRunActivity,
  type AgentPlan,
  type AgentRunActivity,
  type AssistantMessage,
  type ProviderModelCatalogModel,
} from '@drone/assistant-chat';
import type { AgentRunFileChanges } from '@blip/protocol';
import {
  buildRepoSidebarModel,
  buildSidebarRepoScopedGroupIndex,
  compareSidebarDronesByNewestFirst,
  orderSidebarEntries,
  sidebarFolderNodeId,
  sidebarGroupOrderToken,
  type SidebarNodeTreeModel,
  type SidebarTreeFolderNode,
} from '@drone/hub-model/sidebar';
import { mobileRunDetails } from '../local-assistant/mobile-transcript-runs';
import { retainSnapshotValue } from './retain-snapshot-value';
import {
  mobileMessageDetailsWithAsapFollowUps,
  type MobileAsapFollowUp,
} from '../local-assistant/mobile-asap-follow-ups';

export type MobileDroneSummary = {
  id: string;
  name: string;
  runtime: string;
  phase: string;
  status: string;
  group: string | null;
  groupId?: string | null;
  repoPath: string;
  repoBranch?: string | null;
  cwd?: string;
  repoAttached?: boolean;
  persistVolume?: boolean;
  fleetParentId: string | null;
  chats: string[];
  draftChats?: Record<string, boolean>;
  busyChats: string[];
  approvalChats?: string[];
  approvalRequired?: boolean;
  unreadChats?: string[];
  chatReadStates?: Record<
    string,
    {
      unread: boolean;
      latestAgentTurnId: string | null;
      latestAgentRevision: number;
    }
  >;
  createdAt?: string;
  lastActivityAt?: string;
  lastMessageAt?: string;
  statusOk?: boolean;
  statusError?: string | null;
  draft?: boolean;
};

export type MobileDroneTurn = {
  id: string;
  turn: number | null;
  at: string;
  promptAt: string;
  startedAt: string;
  completedAt: string;
  prompt: string;
  output: string;
  userOnly?: boolean;
  deliveryMode?: 'queue' | 'asap';
  error: string;
  ok: boolean;
  model: string;
  reasoning: string;
  activity?: AgentRunActivity;
  agentPlan?: AgentPlan;
  fileChanges?: AgentRunFileChanges;
  attachments: Array<{ name: string; mime: string; size: number | null }>;
  promptTruncated?: boolean;
  responseTruncated?: boolean;
  activityMeshTruncated?: boolean;
  meshTruncated?: boolean;
};

export type MobileChatHistoryPage = {
  beforeCursor: number | null;
  hasOlder: boolean;
  responseTruncated: boolean;
  contentTruncated: boolean;
};

export type MobileDroneTreeNode = {
  drone: MobileDroneSummary;
  children: MobileDroneTreeNode[];
};

export type MobileDroneRepoGroup = {
  id: string;
  label: string;
  repoPath: string;
  roots: MobileDroneTreeNode[];
  folders: MobileDroneGroupFolder[];
  entries: MobileDroneSidebarEntry[];
  droneCount: number;
};

export type MobileDroneGroupFolder = {
  id: string;
  muteId: string;
  path: string;
  label: string;
  roots: MobileDroneTreeNode[];
  children: MobileDroneGroupFolder[];
  entries: MobileDroneSidebarEntry[];
  droneCount: number;
};

export type MobileDroneSidebarEntry =
  | { kind: 'drone'; node: MobileDroneTreeNode }
  | { kind: 'folder'; folder: MobileDroneGroupFolder };

export type MobileDroneSidebarOrder = {
  registeredRepoPaths: string[];
  groupCreatedAtByName: Record<string, string | null>;
  groups?: MobileDroneSidebarGroup[];
  sidebarGroupOrder: string[];
  sidebarDroneOrderByGroup: Record<string, string[]>;
  sidebarNodeOrderByParent: Record<string, string[]>;
  sidebarChatOrderByDrone: Record<string, string[]>;
  sidebarChatGroupPathsByDrone: Record<string, string[]>;
  sidebarChatGroupByChat: Record<string, string>;
  sidebarChatNodeOrderByParent: Record<string, string[]>;
  pinnedDroneIds: string[];
  mutedSidebarGroupIds: string[];
  mutedDroneIds: string[];
  mutedChatIds: string[];
};

export type MobileDroneSidebarGroup = {
  id: string;
  name: string;
  repoPath: string;
  parentId: string | null;
  createdAt: string | null;
};

export type MobileDroneSidebarSnapshotStatus = 'complete' | 'legacy' | 'partial' | 'missing';

export type NormalizedMobileDroneListPayload = {
  drones: MobileDroneSummary[];
  schemaVersion: number | null;
  sidebar: MobileDroneSidebarOrder;
  sidebarSnapshotStatus: MobileDroneSidebarSnapshotStatus;
  sidebarPreferenceVersion: number | null;
  createRepos: MobileDroneCreateRepo[];
  deleteMode: 'trash' | 'permanent';
};

export type MobileDroneListSnapshot = {
  targetId: string;
  drones: MobileDroneSummary[];
  sidebar: MobileDroneSidebarOrder;
  sidebarSnapshotStatus: MobileDroneSidebarSnapshotStatus;
  sidebarPreferenceVersion: number | null;
};

export type MobileDroneCreateBranch = {
  name: string;
  remote: string;
  branch: string;
};

export type MobileDroneCreateRepo = {
  path: string;
  hostBranch: string | null;
  remoteBranches: MobileDroneCreateBranch[];
  branchesError: string | null;
  branchesLoaded: boolean;
};

export function normalizeMobileDroneCreateRepo(raw: unknown): MobileDroneCreateRepo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const repo = raw as Record<string, unknown>;
  const path = text(repo.path);
  if (!path) return null;
  const remoteBranches = Array.isArray(repo.remoteBranches)
    ? repo.remoteBranches.flatMap((rawBranch): MobileDroneCreateBranch[] => {
        if (!rawBranch || typeof rawBranch !== 'object' || Array.isArray(rawBranch)) return [];
        const branch = rawBranch as Record<string, unknown>;
        const name = text(branch.name);
        if (!name) return [];
        const slash = name.indexOf('/');
        return [
          {
            name,
            remote: text(branch.remote) || (slash > 0 ? name.slice(0, slash) : ''),
            branch: text(branch.branch) || (slash > 0 ? name.slice(slash + 1) : name),
          },
        ];
      })
    : [];
  const branchesError = text(repo.branchesError) || null;
  return {
    path,
    hostBranch: text(repo.hostBranch) || null,
    remoteBranches,
    branchesError,
    branchesLoaded:
      repo.branchesLoaded === true ||
      (repo.branchesLoaded !== false &&
        (Array.isArray(repo.remoteBranches) || Boolean(branchesError))),
  };
}

export type MobileDroneCreateModel = ProviderModelCatalogModel;

export function normalizeMobileDroneCreateModelCatalog(
  raw: unknown,
  fallbackProvider = '',
): MobileDroneCreateModel[] {
  return normalizeProviderModelCatalog(raw, fallbackProvider);
}

export function normalizeMobileDroneChatModelCatalog(
  raw: unknown,
  fallbackProvider = '',
): ProviderModelCatalogModel[] {
  return normalizeProviderModelCatalog(raw, fallbackProvider);
}

export const EMPTY_MOBILE_DRONE_SIDEBAR_ORDER: MobileDroneSidebarOrder = {
  registeredRepoPaths: [],
  groupCreatedAtByName: {},
  groups: [],
  sidebarGroupOrder: [],
  sidebarDroneOrderByGroup: {},
  sidebarNodeOrderByParent: {},
  sidebarChatOrderByDrone: {},
  sidebarChatGroupPathsByDrone: {},
  sidebarChatGroupByChat: {},
  sidebarChatNodeOrderByParent: {},
  pinnedDroneIds: [],
  mutedSidebarGroupIds: [],
  mutedDroneIds: [],
  mutedChatIds: [],
};

export const EMPTY_MOBILE_DRONE_LIST_SNAPSHOT: MobileDroneListSnapshot = {
  targetId: '',
  drones: [],
  sidebar: EMPTY_MOBILE_DRONE_SIDEBAR_ORDER,
  sidebarSnapshotStatus: 'missing',
  sidebarPreferenceVersion: null,
};

export function suggestNextMobileDroneChatName(
  chats: readonly string[] | null | undefined,
): string {
  const taken = new Set(
    (Array.isArray(chats) ? chats : []).map((chat) => String(chat ?? '').trim()).filter(Boolean),
  );
  let nextIndex = Math.max(1, taken.size + 1);
  for (const chat of taken) {
    const match = chat.match(/^chat-(\d+)$/i);
    if (!match) continue;
    const index = Number(match[1]);
    if (Number.isFinite(index) && index >= 1) nextIndex = Math.max(nextIndex, index + 1);
  }
  while (taken.has(`chat-${nextIndex}`)) nextIndex += 1;
  return `chat-${nextIndex}`;
}

export function suggestMobileDroneCloneName(
  sourceName: string,
  drones: readonly Pick<MobileDroneSummary, 'name'>[],
): string {
  const base = `${sourceName.trim()}-copy`;
  const taken = new Set(drones.map((drone) => drone.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`.toLowerCase())) index += 1;
  return `${base}-${index}`;
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function stringList(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return fallback;
  const result = value.map(text).filter(Boolean);
  return result.length > 0 ? [...new Set(result)] : fallback;
}

function stringListMap(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, items]) => [text(key), stringList(items)] as const)
      .filter(([key, items]) => Boolean(key && items.length)),
  );
}

function nullableStringMap(value: unknown): Record<string, string | null> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, item]) => [text(key), text(item) || null] as const)
      .filter(([key]) => Boolean(key)),
  );
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, item]) => [text(key), text(item)] as const)
      .filter(([key, item]) => Boolean(key && item)),
  );
}

function mobileSidebarGroups(value: unknown): MobileDroneSidebarGroup[] {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set<string>();
  return value.flatMap((raw): MobileDroneSidebarGroup[] => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const group = raw as Record<string, unknown>;
    const id = text(group.id);
    const name = text(group.name);
    if (!id || !name || seenIds.has(id)) return [];
    seenIds.add(id);
    return [
      {
        id,
        name,
        repoPath: text(group.repoPath),
        parentId: text(group.parentId) || null,
        createdAt: text(group.createdAt) || null,
      },
    ];
  });
}

function trueBooleanMap(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, item]) => [text(key), item === true] as const)
      .filter(([key, item]) => Boolean(key && item)),
  );
}

function chatReadStateMap(value: unknown): NonNullable<MobileDroneSummary['chatReadStates']> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([chatNameRaw, stateRaw]) => {
      const chatName = text(chatNameRaw);
      if (!chatName || !stateRaw || typeof stateRaw !== 'object' || Array.isArray(stateRaw)) {
        return [];
      }
      const state = stateRaw as Record<string, unknown>;
      return [
        [
          chatName,
          {
            unread: state.unread === true,
            latestAgentTurnId: text(state.latestAgentTurnId) || null,
            latestAgentRevision:
              Number.isSafeInteger(state.latestAgentRevision) &&
              Number(state.latestAgentRevision) >= 0
                ? Number(state.latestAgentRevision)
                : 0,
          },
        ] as const,
      ];
    }),
  );
}

export function normalizeMobileDrone(raw: unknown): MobileDroneSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const repo =
    value.repo && typeof value.repo === 'object' && !Array.isArray(value.repo)
      ? (value.repo as Record<string, unknown>)
      : {};
  const id = text(value.id || value.name);
  if (!id) return null;
  const chats = stringList(value.chats, ['default']);
  const chatReadStates = chatReadStateMap(value.chatReadStates);
  const unreadChats =
    Object.keys(chatReadStates).length > 0
      ? chats.filter((chatName) => chatReadStates[chatName]?.unread === true)
      : stringList(value.unreadChats).filter((chatName) => chats.includes(chatName));
  const approvalChats = stringList(value.approvalChats).filter((chatName) =>
    chats.includes(chatName),
  );
  const draftChats = Object.fromEntries(
    Object.entries(trueBooleanMap(value.draftChats)).filter(([chatName]) =>
      chats.includes(chatName),
    ),
  );
  return {
    id,
    name: text(value.name || value.id) || id,
    runtime: text(value.runtime) || 'container',
    phase: text(value.phase),
    status: text(value.status),
    group: text(value.group) || null,
    groupId: text(value.groupId) || null,
    repoPath:
      text(value.repoPath) ||
      text(value.repositoryPath) ||
      text(repo.path) ||
      text(repo.hostPath) ||
      text(repo.dest),
    repoBranch: text(value.repoBranch) || text(repo.branch) || null,
    cwd: text(value.cwd || value.workingDirectory),
    repoAttached:
      typeof value.repoAttached === 'boolean'
        ? value.repoAttached
        : Boolean(
            text(value.repoPath) ||
            text(value.repositoryPath) ||
            text(repo.path) ||
            text(repo.hostPath) ||
            text(repo.dest),
          ),
    persistVolume: typeof value.persistVolume === 'boolean' ? value.persistVolume : undefined,
    fleetParentId: text(value.fleetParentId) || null,
    chats,
    draftChats,
    busyChats: stringList(value.busyChats),
    approvalChats,
    approvalRequired:
      value.approvalRequired === true ||
      value.requiresApproval === true ||
      approvalChats.length > 0 ||
      /approval/.test(`${text(value.phase)} ${text(value.status)}`.toLowerCase()),
    unreadChats,
    chatReadStates,
    createdAt: text(value.createdAt) || undefined,
    lastActivityAt: text(value.lastActivityAt) || undefined,
    lastMessageAt: text(value.lastMessageAt) || undefined,
    statusOk: value.statusOk !== false,
    statusError: text(value.statusError) || null,
    draft: value.draft === true || text(value.phase).toLowerCase() === 'draft',
  };
}

export function normalizeMobileDrones(raw: unknown): MobileDroneSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const drone = normalizeMobileDrone(item);
    return drone ? [drone] : [];
  });
}

export function normalizeMobileDroneListPayload(raw: unknown): NormalizedMobileDroneListPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      drones: [],
      schemaVersion: null,
      sidebar: EMPTY_MOBILE_DRONE_SIDEBAR_ORDER,
      sidebarSnapshotStatus: 'missing',
      sidebarPreferenceVersion: null,
      createRepos: [],
      deleteMode: 'permanent',
    };
  }
  const value = raw as Record<string, unknown>;
  const hasSidebar =
    value.sidebar != null && typeof value.sidebar === 'object' && !Array.isArray(value.sidebar);
  const sidebar = hasSidebar ? (value.sidebar as Record<string, unknown>) : {};
  const schemaVersion =
    typeof value.schemaVersion === 'number' && Number.isFinite(value.schemaVersion)
      ? value.schemaVersion
      : null;
  const sidebarSnapshotStatus: MobileDroneSidebarSnapshotStatus =
    schemaVersion != null && schemaVersion >= 7
      ? sidebar.snapshotComplete === true
        ? 'complete'
        : 'partial'
      : hasSidebar
        ? 'legacy'
        : 'missing';
  const repoPathByDroneId =
    value.repoPathByDroneId &&
    typeof value.repoPathByDroneId === 'object' &&
    !Array.isArray(value.repoPathByDroneId)
      ? (value.repoPathByDroneId as Record<string, unknown>)
      : {};
  const drones = normalizeMobileDrones(value.drones).map((drone) => ({
    ...drone,
    repoPath: drone.repoPath || text(repoPathByDroneId[drone.id]),
  }));
  const createOptions =
    value.createOptions &&
    typeof value.createOptions === 'object' &&
    !Array.isArray(value.createOptions)
      ? (value.createOptions as Record<string, unknown>)
      : {};
  const optionRepos = Array.isArray(createOptions.repos)
    ? createOptions.repos.flatMap((rawRepo): MobileDroneCreateRepo[] => {
        const repo = normalizeMobileDroneCreateRepo(rawRepo);
        return repo ? [repo] : [];
      })
    : [];
  const registeredRepoPaths = stringList(sidebar.registeredRepoPaths);
  const createRepoByPath = new Map(optionRepos.map((repo) => [repo.path, repo]));
  for (const path of registeredRepoPaths) {
    if (createRepoByPath.has(path)) continue;
    createRepoByPath.set(path, {
      path,
      hostBranch: null,
      remoteBranches: [],
      branchesError: null,
      branchesLoaded: false,
    });
  }
  const createRepos = [...createRepoByPath.values()];
  return {
    drones,
    schemaVersion,
    sidebar: {
      registeredRepoPaths,
      groupCreatedAtByName: nullableStringMap(sidebar.groupCreatedAtByName),
      groups: mobileSidebarGroups(sidebar.groups),
      sidebarGroupOrder: stringList(sidebar.sidebarGroupOrder),
      sidebarDroneOrderByGroup: stringListMap(sidebar.sidebarDroneOrderByGroup),
      sidebarNodeOrderByParent: stringListMap(sidebar.sidebarNodeOrderByParent),
      sidebarChatOrderByDrone: stringListMap(sidebar.sidebarChatOrderByDrone),
      sidebarChatGroupPathsByDrone: stringListMap(sidebar.sidebarChatGroupPathsByDrone),
      sidebarChatGroupByChat: stringMap(sidebar.sidebarChatGroupByChat),
      sidebarChatNodeOrderByParent: stringListMap(sidebar.sidebarChatNodeOrderByParent),
      pinnedDroneIds: stringList(sidebar.pinnedDroneIds),
      mutedSidebarGroupIds: stringList(sidebar.mutedSidebarGroupIds),
      mutedDroneIds: stringList(sidebar.mutedDroneIds),
      mutedChatIds: stringList(sidebar.mutedChatIds),
    },
    sidebarSnapshotStatus,
    sidebarPreferenceVersion:
      Number.isSafeInteger(sidebar.preferenceVersion) && Number(sidebar.preferenceVersion) >= 0
        ? Number(sidebar.preferenceVersion)
        : null,
    createRepos,
    // Hubs from before the archive was renamed to trash still report 'archive'.
    deleteMode: value.deleteMode === 'trash' || value.deleteMode === 'archive' ? 'trash' : 'permanent',
  };
}

export function resolveMobileDroneListSnapshot({
  current,
  targetId,
  payload,
  keepCurrentSidebar = false,
}: {
  current: MobileDroneListSnapshot;
  targetId: string;
  payload: NormalizedMobileDroneListPayload;
  keepCurrentSidebar?: boolean;
}): MobileDroneListSnapshot {
  const payloadHasUsableSidebar =
    payload.sidebarSnapshotStatus === 'complete' || payload.sidebarSnapshotStatus === 'legacy';
  const currentHasUsableSidebar =
    current.sidebarSnapshotStatus === 'complete' || current.sidebarSnapshotStatus === 'legacy';
  const payloadHasOlderPreferenceVersion =
    current.targetId === targetId &&
    current.sidebarSnapshotStatus === 'complete' &&
    payload.sidebarSnapshotStatus === 'complete' &&
    current.sidebarPreferenceVersion != null &&
    payload.sidebarPreferenceVersion != null &&
    payload.sidebarPreferenceVersion < current.sidebarPreferenceVersion;
  const usePayloadSidebar =
    payloadHasUsableSidebar && !payloadHasOlderPreferenceVersion && !keepCurrentSidebar;
  const preserveCurrentSidebar =
    current.targetId === targetId &&
    currentHasUsableSidebar &&
    (!payloadHasUsableSidebar || payloadHasOlderPreferenceVersion || keepCurrentSidebar);

  const sameTarget = current.targetId === targetId;
  const previousById = new Map(sameTarget ? current.drones.map((drone) => [drone.id, drone]) : []);
  const drones = payload.drones.map((drone) => {
    const previous = previousById.get(drone.id);
    return previous ? retainSnapshotValue(previous, drone) : drone;
  });

  return {
    targetId,
    drones:
      sameTarget &&
      drones.length === current.drones.length &&
      drones.every((drone, index) => drone === current.drones[index])
        ? current.drones
        : drones,
    sidebar: usePayloadSidebar
      ? sameTarget
        ? retainSnapshotValue(current.sidebar, payload.sidebar)
        : payload.sidebar
      : preserveCurrentSidebar
        ? current.sidebar
        : EMPTY_MOBILE_DRONE_SIDEBAR_ORDER,
    sidebarSnapshotStatus: usePayloadSidebar
      ? payload.sidebarSnapshotStatus
      : preserveCurrentSidebar
        ? current.sidebarSnapshotStatus
        : payload.sidebarSnapshotStatus,
    sidebarPreferenceVersion: usePayloadSidebar
      ? payload.sidebarPreferenceVersion
      : preserveCurrentSidebar
        ? current.sidebarPreferenceVersion
        : null,
  };
}

export function mobileRepoLabel(repoPath: string): string {
  const path = text(repoPath);
  if (!path) return 'Ungrouped';
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path;
}

export function compareMobileDronesByNewestFirst(
  left: MobileDroneSummary,
  right: MobileDroneSummary,
): number {
  return compareSidebarDronesByNewestFirst(left, right);
}

export function orderedMobileDroneChats(
  drone: Pick<MobileDroneSummary, 'id' | 'chats'>,
  preferredOrder: readonly string[] = [],
): string[] {
  const chats = drone.chats.length > 0 ? drone.chats : ['default'];
  return orderSidebarEntries(chats, [...preferredOrder], (chatName) => chatName);
}

function mobileDroneTreeNode(
  tree: SidebarNodeTreeModel,
  dronesById: Map<string, MobileDroneSummary>,
  nodeId: string,
): MobileDroneTreeNode | null {
  const node = tree.nodesById[nodeId];
  if (!node || node.kind !== 'drone') return null;
  const drone = dronesById.get(node.droneId);
  if (!drone) return null;
  return {
    drone,
    children: (tree.childIdsByParent[node.id] ?? []).flatMap((childId) => {
      const child = mobileDroneTreeNode(tree, dronesById, childId);
      return child ? [child] : [];
    }),
  };
}

function mobileDroneGroupFolder(
  tree: SidebarNodeTreeModel,
  dronesById: Map<string, MobileDroneSummary>,
  node: SidebarTreeFolderNode,
): MobileDroneGroupFolder {
  const entries = (tree.childIdsByParent[node.id] ?? []).flatMap(
    (childId): MobileDroneSidebarEntry[] => {
      const child = tree.nodesById[childId];
      if (!child) return [];
      if (child.kind === 'drone') {
        const droneNode = mobileDroneTreeNode(tree, dronesById, childId);
        return droneNode ? [{ kind: 'drone', node: droneNode }] : [];
      }
      return [{ kind: 'folder', folder: mobileDroneGroupFolder(tree, dronesById, child) }];
    },
  );
  return {
    id: node.path,
    muteId: sidebarGroupOrderToken({
      groupId: node.groupId,
      group: node.groupPath ?? node.path,
      kind: node.groupKind,
    }),
    path: node.groupPath ?? node.path,
    label: node.label,
    roots: entries.flatMap((entry) => (entry.kind === 'drone' ? [entry.node] : [])),
    children: entries.flatMap((entry) => (entry.kind === 'folder' ? [entry.folder] : [])),
    entries,
    droneCount: node.totalDroneCount,
  };
}

export function buildMobileDroneRepoGroups(
  drones: MobileDroneSummary[],
  order: MobileDroneSidebarOrder = EMPTY_MOBILE_DRONE_SIDEBAR_ORDER,
): MobileDroneRepoGroup[] {
  const canonicalGroupIndex = buildSidebarRepoScopedGroupIndex(order.groups ?? []);
  const { groups, nodeTree: tree } = buildRepoSidebarModel({
    drones,
    registeredRepoPaths: order.registeredRepoPaths,
    sidebarDroneOrderByGroup: order.sidebarDroneOrderByGroup,
    sidebarGroupOrder: order.sidebarGroupOrder,
    sidebarNodeOrderByParent: order.sidebarNodeOrderByParent,
    sidebarGroupCreatedAtByName: order.groupCreatedAtByName,
    repoScopedGroupPathsByRepoGroup: canonicalGroupIndex.pathsByRepoGroup,
    repoScopedGroupIdByPathByRepoGroup: canonicalGroupIndex.idsByPathByRepoGroup,
    repoScopedGroupCreatedAtByPathByRepoGroup: canonicalGroupIndex.createdAtByPathByRepoGroup,
  });
  const dronesById = new Map(drones.map((drone) => [String(drone.id ?? '').trim(), drone]));

  return groups.flatMap((group): MobileDroneRepoGroup[] => {
    const repoRoot = tree.nodesById[sidebarFolderNodeId(group.group)];
    if (!repoRoot || repoRoot.kind !== 'folder') return [];
    const entries = (tree.childIdsByParent[repoRoot.id] ?? []).flatMap(
      (childId): MobileDroneSidebarEntry[] => {
        const child = tree.nodesById[childId];
        if (!child) return [];
        if (child.kind === 'drone') {
          const node = mobileDroneTreeNode(tree, dronesById, childId);
          return node ? [{ kind: 'drone', node }] : [];
        }
        return [{ kind: 'folder', folder: mobileDroneGroupFolder(tree, dronesById, child) }];
      },
    );
    const repoPath = group.group === 'repo:ungrouped' ? '' : group.group.slice('repo:'.length);
    return [
      {
        id: group.group,
        label: group.label,
        repoPath,
        roots: entries.flatMap((entry) => (entry.kind === 'drone' ? [entry.node] : [])),
        folders: entries.flatMap((entry) => (entry.kind === 'folder' ? [entry.folder] : [])),
        entries,
        droneCount: group.items.length,
      },
    ];
  });
}

function mobileActivityMessages(input: {
  activity: AgentRunActivity;
  turnId: string;
  createdAt: string;
  runDetails?: Record<string, unknown>;
  meshTruncated?: boolean;
  fullLoadAvailable?: boolean;
}): AssistantMessage[] {
  let latestAssistantIndex = -1;
  for (let index = input.activity.messages.length - 1; index >= 0; index -= 1) {
    if (input.activity.messages[index]?.role === 'assistant') {
      latestAssistantIndex = index;
      break;
    }
  }
  const messages = input.activity.messages.map((message, index) => ({
    ...message,
    ...(message.createdAt ? {} : { createdAt: input.createdAt }),
    ...(input.runDetails
      ? {
          details: {
            ...(message.details &&
            typeof message.details === 'object' &&
            !Array.isArray(message.details)
              ? (message.details as Record<string, unknown>)
              : {}),
            ...input.runDetails,
          },
        }
      : {}),
    ...(input.meshTruncated && input.fullLoadAvailable !== false && index === latestAssistantIndex
      ? { id: `${input.turnId}:assistant`, meshTruncated: true }
      : {}),
  }));
  if (input.activity.truncated) {
    messages.unshift({
      id: `${input.turnId}:activity-truncated`,
      role: 'assistant',
      content: 'Earlier or oversized activity details were trimmed.',
      createdAt: input.createdAt,
      ...(input.runDetails ? { details: input.runDetails } : {}),
    });
  }
  return messages;
}

export function mobileDroneTurnsToAssistantMessages(
  raw: unknown,
  pendingRaw: unknown = [],
): AssistantMessage[] {
  const turns = normalizeMobileDroneTurns(raw);
  const completedIds = new Set(turns.map((turn) => turn.id));
  const orderedTurns = turns
    .map((turn, order) => ({ turn, order, atMs: Date.parse(turn.promptAt || turn.at) }))
    .sort((left, right) => {
      const leftTimed = Number.isFinite(left.atMs);
      const rightTimed = Number.isFinite(right.atMs);
      if (leftTimed && rightTimed && left.atMs !== right.atMs) return left.atMs - right.atMs;
      if (leftTimed !== rightTimed) return leftTimed ? -1 : 1;
      return left.order - right.order;
    })
    .map(({ turn }) => turn);
  const completedGroups: Array<{ primary: MobileDroneTurn; followUps: MobileDroneTurn[] }> = [];
  for (const turn of orderedTurns) {
    let owner: (typeof completedGroups)[number] | undefined;
    if (turn.userOnly === true && turn.deliveryMode !== 'queue') {
      const followUpAt = Date.parse(turn.promptAt || turn.at);
      for (let index = completedGroups.length - 1; index >= 0; index -= 1) {
        const candidate = completedGroups[index]!;
        if (
          candidate.primary.userOnly !== true &&
          !isEventNotificationPrompt(candidate.primary.prompt) &&
          Number.isFinite(followUpAt) &&
          Date.parse(candidate.primary.completedAt) >= followUpAt
        ) {
          owner = candidate;
          break;
        }
      }
    }
    if (owner) owner.followUps.push(turn);
    else completedGroups.push({ primary: turn, followUps: [] });
  }
  const completedMessageGroups = completedGroups.map((group, order) => {
    const turn = group.primary;
    const { prompt, output, error, attachments } = turn;
    const asapFollowUps: MobileAsapFollowUp[] = group.followUps.map((followUp) => ({
      id: followUp.id,
      prompt: followUp.prompt,
      ...(followUp.promptAt || followUp.at ? { at: followUp.promptAt || followUp.at } : {}),
      ...(followUp.attachments.length > 0
        ? {
            attachmentCount: followUp.attachments.length,
            attachments: followUp.attachments,
          }
        : {}),
    }));
    const promptTruncated = turn.promptTruncated === true || turn.meshTruncated === true;
    const responseTruncated = turn.responseTruncated === true || turn.meshTruncated === true;
    const messages: AssistantMessage[] = [];
    if (prompt || attachments.length > 0 || asapFollowUps.length > 0) {
      const details = mobileMessageDetailsWithAsapFollowUps(
        attachments.length > 0 ? { attachments } : undefined,
        asapFollowUps,
      );
      messages.push({
        ...(promptTruncated ? { id: `${turn.id}:user` } : {}),
        role: 'user',
        ...(prompt ? { content: prompt } : {}),
        ...(turn.promptAt || turn.at ? { createdAt: turn.promptAt || turn.at } : {}),
        ...(details ? { details } : {}),
        ...(promptTruncated ? { meshTruncated: true } : {}),
      });
    }
    const activity = turn.activity;
    const activityHasResponse = agentRunActivityHasResponse(activity);
    const fallbackResponseTruncated =
      responseTruncated || (turn.activityMeshTruncated === true && !activityHasResponse);
    if (activity) {
      const runDetails = mobileRunDetails({
        id: turn.id,
        startedAt: turn.startedAt,
        completedAt: turn.completedAt || turn.at,
        plan: turn.agentPlan,
      });
      messages.push(
        ...mobileActivityMessages({
          activity,
          turnId: turn.id,
          createdAt: turn.completedAt || turn.at,
          runDetails,
          meshTruncated: turn.activityMeshTruncated === true,
        }),
      );
    }
    if (
      !turn.userOnly &&
      ((!activityHasResponse && output) ||
        (!turn.ok && error) ||
        (!activity && (turn.completedAt || turn.agentPlan)))
    ) {
      const hasPreRunTiming = Boolean(
        turn.promptAt && turn.startedAt && turn.startedAt !== turn.promptAt,
      );
      const runDetails =
        turn.agentPlan || hasPreRunTiming
          ? mobileRunDetails({
              id: turn.id,
              ...(hasPreRunTiming
                ? {
                    startedAt: turn.startedAt,
                    completedAt: turn.completedAt || turn.at,
                  }
                : {}),
              plan: turn.agentPlan,
            })
          : undefined;
      messages.push(
        !turn.ok && error
          ? {
              ...(fallbackResponseTruncated ? { id: `${turn.id}:assistant` } : {}),
              role: 'assistant',
              ...(output ? { content: output } : {}),
              ...(turn.completedAt || turn.at ? { createdAt: turn.completedAt || turn.at } : {}),
              ...(runDetails ? { details: runDetails } : {}),
              isError: true,
              errorMessage: error,
              ...(fallbackResponseTruncated ? { meshTruncated: true } : {}),
            }
          : {
              ...(fallbackResponseTruncated ? { id: `${turn.id}:assistant` } : {}),
              role: 'assistant',
              content: output || error,
              ...(turn.completedAt || turn.at ? { createdAt: turn.completedAt || turn.at } : {}),
              ...(runDetails ? { details: runDetails } : {}),
              ...(fallbackResponseTruncated ? { meshTruncated: true } : {}),
            },
      );
    }
    if (isAgentRunFileChanges(turn.fileChanges)) {
      messages.push({
        id: `${turn.id}:run-summary`,
        role: 'runSummary',
        content: '',
        createdAt: turn.completedAt || turn.at,
        details: { fileChanges: turn.fileChanges },
      });
    }
    return {
      messages,
      atMs: Date.parse(turn.promptAt || turn.at),
      order,
    };
  });
  const pendingGroups: Array<{ primary: any; followUps: any[] }> = [];
  const orderedPending = (Array.isArray(pendingRaw) ? pendingRaw : [])
    .map((item, order) => ({
      item,
      order,
      atMs: Date.parse(String(item?.at ?? item?.createdAt ?? '')),
    }))
    .sort((left, right) => {
      const leftTimed = Number.isFinite(left.atMs);
      const rightTimed = Number.isFinite(right.atMs);
      if (leftTimed && rightTimed && left.atMs !== right.atMs) return left.atMs - right.atMs;
      if (leftTimed !== rightTimed) return leftTimed ? -1 : 1;
      return left.order - right.order;
    })
    .map(({ item }) => item);
  for (const item of orderedPending) {
    const id = String(item?.id ?? '').trim();
    const state = String(item?.state ?? '').trim();
    if (!id || completedIds.has(id) || !['sending', 'sent', 'failed'].includes(state)) continue;
    let owner: (typeof pendingGroups)[number] | undefined;
    if (item?.deliveryMode === 'asap' && state !== 'failed' && !item?.action) {
      for (let index = pendingGroups.length - 1; index >= 0; index -= 1) {
        const candidate = pendingGroups[index]!.primary;
        if (
          candidate?.deliveryMode !== 'asap' &&
          ['sending', 'sent'].includes(String(candidate?.state ?? '')) &&
          !candidate?.action &&
          !isEventNotificationPrompt(String(candidate?.prompt ?? ''))
        ) {
          owner = pendingGroups[index];
          break;
        }
      }
    }
    if (owner) owner.followUps.push(item);
    else pendingGroups.push({ primary: item, followUps: [] });
  }
  const pendingMessageGroups = pendingGroups.flatMap((group, index) => {
    const item = group.primary;
    const id = String(item?.id ?? '').trim();
    const state = String(item?.state ?? '').trim();
    let presentation = item;
    let activity = normalizeAgentRunActivity(item?.activity);
    let activityCount = activity?.messages.length ?? -1;
    let plan = normalizeAgentPlan(item?.agentPlan);
    let fileChanges = item?.fileChanges;
    for (const followUp of group.followUps) {
      const followUpActivity = normalizeAgentRunActivity(followUp?.activity);
      const followUpCount = followUpActivity?.messages.length ?? -1;
      if (followUpCount >= 0 && followUpCount >= activityCount) {
        presentation = followUp;
        activity = followUpActivity;
        activityCount = followUpCount;
      }
      plan = normalizeAgentPlan(followUp?.agentPlan) ?? plan;
      fileChanges = followUp?.fileChanges ?? fileChanges;
    }
    if (!activity || !['sending', 'sent', 'failed'].includes(state)) {
      return [];
    }
    const at = String(item?.at ?? item?.createdAt ?? '').trim();
    const startedAt = String(item?.startedAt ?? '').trim();
    const updatedAt = String(presentation?.updatedAt ?? item?.updatedAt ?? at);
    const stopped = state === 'failed' && isStoppedRunError(item?.error);
    const displayedActivity =
      state === 'failed' ? (settleAgentRunActivity(activity) ?? activity) : activity;
    const runDetails = mobileRunDetails({
      id,
      ...(startedAt ? { startedAt } : {}),
      ...(state === 'failed' ? { completedAt: updatedAt } : {}),
      plan,
    });
    const asapFollowUps: MobileAsapFollowUp[] = group.followUps.map((followUp) => {
      const attachmentCount = Math.max(
        0,
        Number(
          followUp?.attachmentCount ??
            followUp?.imageCount ??
            (Array.isArray(followUp?.attachments) ? followUp.attachments.length : 0),
        ) || 0,
      );
      return {
        id: String(followUp?.id ?? '').trim(),
        prompt: String(followUp?.prompt ?? ''),
        ...(String(followUp?.at ?? followUp?.createdAt ?? '').trim()
          ? { at: String(followUp?.at ?? followUp?.createdAt).trim() }
          : {}),
        ...(attachmentCount > 0 ? { attachmentCount } : {}),
      };
    });
    const messages: AssistantMessage[] = [
      {
        id: `${id}:user`,
        role: 'user',
        content: String(item?.prompt ?? ''),
        createdAt: at,
        details: mobileMessageDetailsWithAsapFollowUps(runDetails, asapFollowUps),
      },
      ...mobileActivityMessages({
        activity: displayedActivity,
        turnId: id,
        createdAt: updatedAt,
        runDetails,
        meshTruncated: presentation?.activityMeshTruncated === true,
        fullLoadAvailable: false,
      }),
    ];
    if (state === 'failed' && !stopped) {
      messages.push({
        id: `${id}:assistant`,
        role: 'assistant',
        content: '',
        createdAt: updatedAt,
        details: runDetails,
        isError: true,
        errorMessage: String(item?.error ?? '').trim() || 'failed to send',
      });
    }
    if (isAgentRunFileChanges(fileChanges)) {
      messages.push({
        id: `${id}:run-summary`,
        role: 'runSummary',
        content: '',
        createdAt: updatedAt,
        details: { fileChanges },
      });
    }
    return [
      {
        messages,
        atMs: Date.parse(at),
        order: completedGroups.length + index,
      },
    ];
  });
  return [...completedMessageGroups, ...pendingMessageGroups]
    .sort((left, right) => {
      const leftTimed = Number.isFinite(left.atMs);
      const rightTimed = Number.isFinite(right.atMs);
      if (leftTimed && rightTimed && left.atMs !== right.atMs) return left.atMs - right.atMs;
      if (leftTimed !== rightTimed) return leftTimed ? -1 : 1;
      return left.order - right.order;
    })
    .flatMap((group) => group.messages);
}

export function normalizeMobileNativeChatHistory(raw: unknown): {
  messages: AssistantMessage[];
  page: MobileChatHistoryPage;
} {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {};
  const entries = Array.isArray(raw) ? raw : Array.isArray(source.entries) ? source.entries : [];
  const messages = entries.flatMap((entry): AssistantMessage[] => {
    const message = entry?.message && typeof entry.message === 'object' ? entry.message : entry;
    if (!message || typeof message !== 'object' || !String(message.role ?? '').trim()) return [];
    return [
      {
        ...message,
        id: String(entry?.id ?? message.id ?? '').trim() || undefined,
        ...(entry?.meshTruncated === true || message.meshTruncated === true
          ? { meshTruncated: true }
          : {}),
      } as AssistantMessage,
    ];
  });
  const page = source.page && typeof source.page === 'object' ? source.page : {};
  const beforeCursor = Number(page.beforeCursor);
  return {
    messages,
    page: {
      beforeCursor: Number.isSafeInteger(beforeCursor) && beforeCursor > 0 ? beforeCursor : null,
      hasOlder: page.hasOlder === true,
      responseTruncated: page.responseTruncated === true,
      contentTruncated: page.contentTruncated === true,
    },
  };
}

function normalizeTurnAttachments(value: unknown): MobileDroneTurn['attachments'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const attachment = item as Record<string, unknown>;
    const name = text(attachment.name || attachment.fileName);
    if (!name) return [];
    const size = Number(attachment.size);
    return [
      {
        name,
        mime: text(attachment.mime || attachment.mimeType) || 'file',
        size: Number.isFinite(size) && size >= 0 ? size : null,
      },
    ];
  });
}

export function normalizeMobileDroneTurns(raw: unknown): MobileDroneTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const turn = item as Record<string, unknown>;
    const turnNumber = Number(turn.turn);
    const at = text(turn.at);
    const promptAt = text(turn.promptAt) || at;
    const agentPlan = normalizeAgentPlan(turn.agentPlan);
    const activity = settleAgentRunActivity(turn.activity);
    const fileChanges =
      turn.fileChanges && typeof turn.fileChanges === 'object' && !Array.isArray(turn.fileChanges)
        ? (turn.fileChanges as AgentRunFileChanges)
        : undefined;
    const hasPreciseTruncation =
      Object.prototype.hasOwnProperty.call(turn, 'promptTruncated') ||
      Object.prototype.hasOwnProperty.call(turn, 'responseTruncated') ||
      Object.prototype.hasOwnProperty.call(turn, 'activityMeshTruncated');
    const promptTruncated =
      turn.promptTruncated === true || (!hasPreciseTruncation && turn.meshTruncated === true);
    const responseTruncated =
      turn.responseTruncated === true || (!hasPreciseTruncation && turn.meshTruncated === true);
    return [
      {
        id: text(turn.id) || `turn-${Number.isFinite(turnNumber) ? turnNumber : index}`,
        turn: Number.isFinite(turnNumber) ? turnNumber : null,
        at,
        promptAt,
        startedAt: text(turn.startedAt) || promptAt,
        completedAt: text(turn.completedAt) || at,
        prompt: text(turn.prompt),
        output: text(turn.output),
        ...(turn.userOnly === true ? { userOnly: true } : {}),
        ...(turn.deliveryMode === 'asap' || turn.deliveryMode === 'queue'
          ? { deliveryMode: turn.deliveryMode }
          : {}),
        error: text(turn.error),
        ok: turn.ok !== false,
        model: text(turn.model),
        reasoning: text(turn.reasoning),
        ...(activity ? { activity } : {}),
        ...(agentPlan ? { agentPlan } : {}),
        ...(isAgentRunFileChanges(fileChanges) ? { fileChanges } : {}),
        attachments: normalizeTurnAttachments(turn.attachments),
        ...(promptTruncated ? { promptTruncated: true } : {}),
        ...(responseTruncated ? { responseTruncated: true } : {}),
        ...(turn.activityMeshTruncated === true ? { activityMeshTruncated: true } : {}),
      },
    ];
  });
}
