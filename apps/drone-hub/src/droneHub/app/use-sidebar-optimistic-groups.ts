import React from 'react';
import type { SidebarMoveCommandResult } from '@drone/device-protocol';
import {
  type SidebarCommandQueue,
  type SidebarMoveIntent,
} from '@drone/hub-model/sidebar';
import type { DroneSummary } from '../types';
import type { SidebarGroup } from './use-sidebar-view-model';
import type { GroupMutationScope, MoveDronesToGroupResult } from './use-group-management';
import {
  insertSidebarGroupOrderToken,
  removeSidebarGroupOrderToken,
  type SidebarGroupCreatePlacement,
} from './sidebar-group-order';
import { hasSidebarRepoPathScope } from './sidebar-repository-scope';
import {
  applySidebarOptimisticOpsToDrones,
  applySidebarOptimisticOpsToGroups,
  pruneSatisfiedSidebarOptimisticOps,
  sidebarOptimisticOpForMoveIntent,
  type SidebarOptimisticOp,
} from './sidebar-optimistic-ops';
import { isUngroupedGroupName } from '../../domain';
import { isSameOrDescendantSidebarGroupPath } from './sidebar-group-paths';

type CreateGroupResult = {
  ok: boolean;
  error: string | null;
};

type ReparentDronesResult = {
  ok: boolean;
  error?: string | null;
  reparentedIds?: string[];
  rollbackOptimistic?: () => void;
};

type OptimisticReparentOptions = {
  targetGroup?: string | null;
};

type MaybePromise<T> = T | Promise<T>;

export type PendingRepoGroupCreate = { id: string; repoGroupPath: string; group: string; at: number };
const PENDING_REPO_GROUP_CREATE_MAX_MS = 60_000;

type UseSidebarOptimisticGroupsArgs = {
  isRepoGroupingMode: boolean;
  sidebarGroups: SidebarGroup[];
  sidebarDronesFilteredByRepo: DroneSummary[];
  deletingGroups: Record<string, boolean>;
  sidebarGroupOrder: string[];
  setSidebarGroupOrder: React.Dispatch<React.SetStateAction<string[]>>;
  onCreateGroup: (
    group: string,
    scope?: Pick<GroupMutationScope, 'repoPath'>,
  ) => MaybePromise<CreateGroupResult>;
  onCreateGroupAndMove: (group: string, droneIds: string[]) => Promise<MoveDronesToGroupResult>;
  onRenameGroup: (
    group: string,
    nextName?: string,
    scope?: GroupMutationScope,
  ) => MaybePromise<boolean>;
  onMoveDronesToGroup: (group: string, droneIds: string[]) => Promise<MoveDronesToGroupResult>;
  onReparentDronesToParent: (parentDroneId: string | null, droneIds: string[]) => Promise<ReparentDronesResult>;
  onMoveSidebar: (
    intent: SidebarMoveIntent,
  ) => Promise<SidebarMoveCommandResult>;
  sidebarCommandQueue: SidebarCommandQueue;
  onSidebarMutationError: (message: string | null) => void;
};

export function useSidebarOptimisticGroups({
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
  onSidebarMutationError,
}: UseSidebarOptimisticGroupsArgs) {
  const [pendingSidebarOps, setPendingSidebarOps] = React.useState<SidebarOptimisticOp[]>([]);
  /** Groups created inside a repository, shown until the registry lists them (repository view). */
  const [pendingRepoGroupCreates, setPendingRepoGroupCreates] = React.useState<PendingRepoGroupCreate[]>([]);
  const optimisticSidebarOpIdRef = React.useRef(0);

  const createOptimisticSidebarOpId = React.useCallback(() => {
    optimisticSidebarOpIdRef.current += 1;
    return `sidebar-op-${optimisticSidebarOpIdRef.current}`;
  }, []);

  React.useEffect(() => {
    setPendingSidebarOps((prev) => pruneSatisfiedSidebarOptimisticOps(prev, sidebarGroups, sidebarDronesFilteredByRepo));
  }, [sidebarDronesFilteredByRepo, sidebarGroups]);

  const runOptimisticCreateGroup = React.useCallback(
    async (
      groupRaw: string,
      opts?: { placement?: SidebarGroupCreatePlacement; repoPath?: string | null },
    ) => {
      const group = String(groupRaw ?? '').trim();
      if (!group) return { ok: false, error: 'Group name is required.' };
      const placement = opts?.placement ?? 'start';
      const repoScoped = hasSidebarRepoPathScope(opts);
      const opId = repoScoped ? null : createOptimisticSidebarOpId();
      const repoCreateId = repoScoped ? createOptimisticSidebarOpId() : null;
      if (repoCreateId) {
        const repoPath = String(opts?.repoPath ?? '').trim();
        setPendingRepoGroupCreates((prev) => [
          ...prev,
          { id: repoCreateId, repoGroupPath: repoPath ? `repo:${repoPath}` : 'repo:ungrouped', group, at: Date.now() },
        ]);
      }
      if (opId) {
        setSidebarGroupOrder((prev) =>
          insertSidebarGroupOrderToken(prev, sidebarGroups, { group, kind: 'group' }, placement),
        );
        setPendingSidebarOps((prev) => [...prev, { id: opId, kind: 'create_group', group }]);
      }
      const result = await sidebarCommandQueue.enqueue(
        async () => await onCreateGroup(
          group,
          repoScoped
            ? { repoPath: opts?.repoPath }
            : undefined,
        ),
      );
      if (!result.ok && opId) {
        setPendingSidebarOps((prev) => prev.filter((op) => op.id !== opId));
        setSidebarGroupOrder((prev) => removeSidebarGroupOrderToken(prev, { group, kind: 'group' }));
      }
      if (!result.ok && repoCreateId) {
        setPendingRepoGroupCreates((prev) => prev.filter((pending) => pending.id !== repoCreateId));
      }
      return result;
    },
    [createOptimisticSidebarOpId, onCreateGroup, setSidebarGroupOrder, sidebarCommandQueue, sidebarGroups],
  );

  const runOptimisticRenameGroup = React.useCallback(
    async (
      groupRaw: string,
      nextNameRaw?: string,
      opts?: GroupMutationScope & { skipNodeOrderUpdate?: boolean },
    ) => {
      const group = String(groupRaw ?? '').trim();
      const nextName = String(nextNameRaw ?? '').trim();
      if (!group || !nextName || group === nextName) return false;

      const opId = hasSidebarRepoPathScope(opts) ? null : createOptimisticSidebarOpId();
      if (opId) {
        setPendingSidebarOps((prev) => [...prev, { id: opId, kind: 'rename_group', sourceGroup: group, targetGroup: nextName }]);
      }
      const ok = await sidebarCommandQueue.enqueue(
        async () => await onRenameGroup(group, nextName, opts),
      );
      if (!ok && opId) {
        setPendingSidebarOps((prev) => prev.filter((op) => op.id !== opId));
      }
      return ok;
    },
    [
      createOptimisticSidebarOpId,
      onRenameGroup,
      sidebarCommandQueue,
    ],
  );

  const runOptimisticMoveDronesToGroup = React.useCallback(
    async (groupRaw: string, droneIdsRaw: string[]) => {
      const droneIds = Array.from(new Set(droneIdsRaw.map((droneId) => String(droneId ?? '').trim()).filter(Boolean)));
      const targetGroup = String(groupRaw ?? '').trim();
      if (droneIds.length === 0) return { ok: false, error: 'No drones selected.' } satisfies MoveDronesToGroupResult;
      const opId = createOptimisticSidebarOpId();
      setPendingSidebarOps((prev) => [
        ...prev,
        {
          id: opId,
          kind: 'move_drones',
          droneIds,
          targetGroup: isUngroupedGroupName(targetGroup) ? null : targetGroup,
        },
      ]);
      const result = await sidebarCommandQueue.enqueue(
        () => onMoveDronesToGroup(groupRaw, droneIds),
      );
      if (!result.ok) {
        setPendingSidebarOps((prev) => prev.filter((op) => op.id !== opId));
      }
      return result;
    },
    [createOptimisticSidebarOpId, onMoveDronesToGroup, sidebarCommandQueue],
  );

  const runOptimisticMoveSidebar = React.useCallback(
    async (intent: SidebarMoveIntent): Promise<boolean> => {
      onSidebarMutationError(null);
      const op = sidebarOptimisticOpForMoveIntent(
        intent,
        createOptimisticSidebarOpId(),
      );
      if (op) setPendingSidebarOps((prev) => [...prev, op]);
      try {
        const result = await onMoveSidebar(intent);
        const ok = result.ok;
        const membershipApplied = result.stages.membership.status === 'applied';
        if (!ok && op) {
          if (!membershipApplied) {
            setPendingSidebarOps((prev) => prev.filter((pending) => pending.id !== op.id));
          }
        }
        if (!ok) {
          onSidebarMutationError(
            membershipApplied
              ? `The item moved, but its sidebar ordering was not saved: ${result.error}`
              : `Could not update the sidebar: ${result.error}`,
          );
        }
        return ok;
      } catch (error) {
        if (op) {
          setPendingSidebarOps((prev) => prev.filter((pending) => pending.id !== op.id));
        }
        onSidebarMutationError('Could not update the sidebar. Your latest change was not saved.');
        throw error;
      }
    },
    [createOptimisticSidebarOpId, onMoveSidebar, onSidebarMutationError],
  );

  const runOptimisticReparentDronesToParent = React.useCallback(
    async (parentDroneIdRaw: string | null, droneIdsRaw: string[], opts?: OptimisticReparentOptions) => {
      const droneIds = Array.from(new Set(droneIdsRaw.map((droneId) => String(droneId ?? '').trim()).filter(Boolean)));
      const targetParentDroneId = String(parentDroneIdRaw ?? '').trim() || null;
      if (droneIds.length === 0) {
        return { ok: false, error: 'No drones selected to reparent.', reparentedIds: [] } satisfies ReparentDronesResult;
      }

      const optimisticDrones = isRepoGroupingMode
        ? sidebarDronesFilteredByRepo
        : applySidebarOptimisticOpsToDrones(sidebarDronesFilteredByRepo, pendingSidebarOps);
      const targetParentDrone = targetParentDroneId
        ? optimisticDrones.find((drone) => drone.id === targetParentDroneId) ?? null
        : null;
      const targetGroup = targetParentDrone
        ? (String(targetParentDrone.group ?? '').trim() || null)
        : opts?.targetGroup !== undefined
          ? String(opts.targetGroup ?? '').trim() || null
          : undefined;
      const opId = createOptimisticSidebarOpId();
      const rollbackOptimistic = () => {
        setPendingSidebarOps((prev) => prev.filter((op) => op.id !== opId));
      };
      setPendingSidebarOps((prev) => [
        ...prev,
        {
          id: opId,
          kind: 'reparent_drones',
          droneIds,
          targetParentDroneId,
          targetGroup,
        },
      ]);

      const result = await sidebarCommandQueue.enqueue(
        () => onReparentDronesToParent(targetParentDroneId, droneIds),
      );
      if (!result.ok) {
        rollbackOptimistic();
      }
      return result.ok ? { ...result, rollbackOptimistic } : result;
    },
    [createOptimisticSidebarOpId, isRepoGroupingMode, onReparentDronesToParent, pendingSidebarOps, sidebarCommandQueue, sidebarDronesFilteredByRepo],
  );

  const runOptimisticCreateGroupAndMove = React.useCallback(
    async (groupRaw: string, droneIdsRaw: string[]) => {
      const group = String(groupRaw ?? '').trim();
      const droneIds = Array.from(new Set(droneIdsRaw.map((droneId) => String(droneId ?? '').trim()).filter(Boolean)));
      if (!group) return { ok: false, error: 'Group name is required.' } satisfies MoveDronesToGroupResult;
      if (droneIds.length === 0) return { ok: false, error: 'No drones selected.' } satisfies MoveDronesToGroupResult;
      const createOpId = createOptimisticSidebarOpId();
      const moveOpId = createOptimisticSidebarOpId();
      setSidebarGroupOrder((prev) =>
        insertSidebarGroupOrderToken(prev, sidebarGroups, { group, kind: 'group' }, 'start'),
      );
      setPendingSidebarOps((prev) => [
        ...prev,
        { id: createOpId, kind: 'create_group', group },
        { id: moveOpId, kind: 'move_drones', droneIds, targetGroup: isUngroupedGroupName(group) ? null : group },
      ]);
      const result = await sidebarCommandQueue.enqueue(
        () => onCreateGroupAndMove(group, droneIds),
      );
      if (!result.ok) {
        setPendingSidebarOps((prev) => prev.filter((op) => op.id !== createOpId && op.id !== moveOpId));
        if (!result.groupCreated) {
          setSidebarGroupOrder((prev) => removeSidebarGroupOrderToken(prev, { group, kind: 'group' }));
        }
      }
      return result;
    },
    [createOptimisticSidebarOpId, onCreateGroupAndMove, setSidebarGroupOrder, sidebarCommandQueue, sidebarGroups],
  );

  // In the repository view groups belong to a repository, so only moves of drones apply there
  // (a group rename or create op names a group without its repository).
  const pendingDroneOps = React.useMemo(
    () => pendingSidebarOps.filter((op) => op.kind === 'move_drones' || op.kind === 'reparent_drones'),
    [pendingSidebarOps],
  );
  const optimisticSidebarDronesFilteredByRepo = React.useMemo(
    () =>
      isRepoGroupingMode
        ? applySidebarOptimisticOpsToDrones(sidebarDronesFilteredByRepo, pendingDroneOps)
        : applySidebarOptimisticOpsToDrones(sidebarDronesFilteredByRepo, pendingSidebarOps),
    [isRepoGroupingMode, pendingDroneOps, pendingSidebarOps, sidebarDronesFilteredByRepo],
  );

  const optimisticSidebarGroups = React.useMemo(() => {
    if (isRepoGroupingMode) {
      if (pendingDroneOps.length === 0) return sidebarGroups;
      return sidebarGroups.map((group) => {
        const items = applySidebarOptimisticOpsToDrones(group.items, pendingDroneOps);
        return items === group.items ? group : { ...group, items };
      });
    }
    const pendingDeletedGroupNames = Object.entries(deletingGroups)
      .filter(([, deleting]) => deleting)
      .map(([group]) => group);
    return applySidebarOptimisticOpsToGroups(
      sidebarGroups,
      optimisticSidebarDronesFilteredByRepo,
      pendingSidebarOps,
    ).filter(
      (group) =>
        !pendingDeletedGroupNames.some((deletedGroup) =>
          isSameOrDescendantSidebarGroupPath(group.group, deletedGroup),
        ),
    );
  }, [
    deletingGroups,
    isRepoGroupingMode,
    optimisticSidebarDronesFilteredByRepo,
    pendingDroneOps,
    pendingSidebarOps,
    sidebarGroups,
  ]);

  /** Drops repository group creates the registry lists now, and ones it never listed after a minute. */
  const prunePendingRepoGroupCreates = React.useCallback(
    (listedPathsByRepoGroup: Record<string, readonly string[]>) => {
      setPendingRepoGroupCreates((prev) => {
        if (prev.length === 0) return prev;
        const now = Date.now();
        const next = prev.filter((pending) =>
          now - pending.at < PENDING_REPO_GROUP_CREATE_MAX_MS &&
          !(listedPathsByRepoGroup[pending.repoGroupPath] ?? []).includes(pending.group));
        return next.length === prev.length ? prev : next;
      });
    },
    [],
  );

  return {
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
  };
}
