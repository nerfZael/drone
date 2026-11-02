import React from 'react';
import type { StartupSeedState } from './app-types';
import type { DroneSummary } from '../types';
import { isDroneContainerStopped, isDroneStartingOrSeeding } from './helpers';
import { parseCanvasChatNodeId } from './app-config';
import type { DroneDeleteMode } from './settings-types';
import { useDroneCanvasStore } from '../canvas/use-drone-canvas-store';
import { forgetInTopics } from '../canvas/topic-items';
import { droneRenameErrorMessage, type DroneRenameTarget } from './drone-rename';
import { alertDialog, confirmDialog, useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import {
  claimDroneOperation,
  droneActionState,
  releaseDroneOperation,
  type DroneOperationKind,
  type DroneOperationsById,
} from './drone-operation-state';

type RequestJsonFn = <T>(url: string, init?: RequestInit) => Promise<T>;

type UseDroneMutationActionsArgs = {
  drones: DroneSummary[];
  deleteMode: DroneDeleteMode;
  requestJson: RequestJsonFn;
  optimisticallyDeletedDrones: Record<string, boolean>;
  setOptimisticallyDeletedDrones: React.Dispatch<
    React.SetStateAction<Record<string, boolean>>
  >;
  setStartupSeedByDrone: React.Dispatch<
    React.SetStateAction<Record<string, StartupSeedState>>
  >;
  setOptimisticallyRenamedDrones: React.Dispatch<
    React.SetStateAction<Record<string, string>>
  >;
  onNameSuggestionFailure: (error: unknown) => void;
};

export function useDroneMutationActions({
  drones,
  deleteMode,
  requestJson,
  optimisticallyDeletedDrones,
  setOptimisticallyDeletedDrones,
  setStartupSeedByDrone,
  setOptimisticallyRenamedDrones,
  onNameSuggestionFailure,
}: UseDroneMutationActionsArgs) {
  const confirm = useAppConfirmDialog();
  const [droneOperations, setDroneOperations] = React.useState<DroneOperationsById>({});
  const droneOperationsRef = React.useRef<DroneOperationsById>({});
  const [renameDroneTarget, setRenameDroneTarget] = React.useState<DroneRenameTarget | null>(
    null,
  );
  const renameDroneLaunchRef = React.useRef(false);
  const dronesRef = React.useRef(drones);
  React.useEffect(() => {
    dronesRef.current = drones;
  }, [drones]);

  // `transition`: the ref changes now; the shown state follows as a low-priority render, so a batch
  // of deletes finishing one after another does not re-render the whole sidebar urgently each time.
  const beginDroneOperation = React.useCallback(
    (droneId: string, operation: DroneOperationKind, transition = false): boolean => {
      const next = claimDroneOperation(droneOperationsRef.current, droneId, operation);
      if (!next) return false;
      droneOperationsRef.current = next;
      if (transition) React.startTransition(() => setDroneOperations(droneOperationsRef.current));
      else setDroneOperations(next);
      return true;
    },
    [],
  );

  const finishDroneOperation = React.useCallback(
    (droneId: string, operation: DroneOperationKind, transition = false): void => {
      const next = releaseDroneOperation(droneOperationsRef.current, droneId, operation);
      if (next === droneOperationsRef.current) return;
      droneOperationsRef.current = next;
      if (transition) React.startTransition(() => setDroneOperations(droneOperationsRef.current));
      else setDroneOperations(next);
    },
    [],
  );

  const renameDroneTo = React.useCallback(
    async (
      droneIdRaw: string,
      newNameRaw: string,
      opts?: {
        showAlert?: boolean;
        migrateVolumeName?: boolean;
        expectedName?: string;
        source?: string;
        attempt?: number;
        suggestedBase?: string;
      },
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      const droneId = String(droneIdRaw ?? '').trim();
      const newName = String(newNameRaw ?? '').trim();
      const currentDrones = dronesRef.current;
      const current = currentDrones.find((d) => d.id === droneId) ?? null;
      const currentName = String(current?.name ?? '').trim() || droneId;
      if (!droneId || !newName || newName === currentName) {
        return { ok: false, error: 'no-op rename' };
      }
      if (droneOperationsRef.current[droneId]) {
        return { ok: false, error: 'rename busy' };
      }
      if (newName.length > 80 || /[\r\n]/.test(newName)) {
        if (opts?.showAlert) {
          await alertDialog({ title: 'Invalid drone name', message: 'It must be 1-80 characters and cannot contain newlines.' });
        }
        return { ok: false, error: 'invalid new name' };
      }
      if (currentDrones.some((d) => d.name === newName && d.id !== droneId)) {
        if (opts?.showAlert) await alertDialog({ title: `A drone named "${newName}" already exists.` });
        return { ok: false, error: 'name already exists' };
      }

      if (!beginDroneOperation(droneId, 'rename')) {
        return { ok: false, error: 'rename busy' };
      }
      try {
        const renamed = await requestJson<{ ok: true; id: string; oldName: string; newName: string }>(
          `/api/drones/${encodeURIComponent(droneId)}/rename`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              newName,
              ...(opts?.migrateVolumeName ? { migrateVolumeName: true } : {}),
              ...(typeof opts?.expectedName === 'string' && opts.expectedName.trim()
                ? { expectedName: opts.expectedName.trim() }
                : {}),
              ...(typeof opts?.source === 'string' && opts.source.trim()
                ? { source: opts.source.trim().slice(0, 64) }
                : {}),
              ...(typeof opts?.attempt === 'number' && Number.isFinite(opts.attempt) && opts.attempt > 0
                ? { attempt: Math.floor(opts.attempt) }
                : {}),
              ...(typeof opts?.suggestedBase === 'string' && opts.suggestedBase.trim()
                ? { suggestedBase: opts.suggestedBase.trim().slice(0, 80) }
                : {}),
            }),
          },
        );
        const confirmedName = String(renamed?.newName ?? newName).trim() || newName;
        setOptimisticallyRenamedDrones((prev) => ({
          ...prev,
          [droneId]: confirmedName,
        }));
        setStartupSeedByDrone((prev) => {
          const existing = prev[droneId];
          if (!existing) return prev;
          if (existing.droneName === newName) return prev;
          return { ...prev, [droneId]: { ...existing, droneName: newName } };
        });
        return { ok: true };
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        if (!/still starting|rename precondition failed/i.test(msg)) {
          console.error('[DroneHub] rename drone failed', { id: droneId, newName, error: e });
        }
        if (opts?.showAlert) {
          await alertDialog({ title: 'Rename failed', message: msg });
        }
        return { ok: false, error: msg };
      } finally {
        finishDroneOperation(droneId, 'rename');
      }
    },
    [
      beginDroneOperation,
      finishDroneOperation,
      requestJson,
      setOptimisticallyRenamedDrones,
      setStartupSeedByDrone,
    ],
  );

  const deleteDrone = React.useCallback(
    async (droneIdRaw: string, opts?: { confirmed?: boolean; showAlert?: boolean; batched?: boolean }): Promise<boolean> => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return false;
      const droneName = String(drones.find((d) => d.id === droneId)?.name ?? '').trim() || droneId;
      const operationState = droneActionState(droneOperationsRef.current, droneId);
      const guardState = {
        operation: operationState.operation,
        optimisticallyDeleted: Boolean(optimisticallyDeletedDrones[droneId]),
      };
      if (operationState.busy || guardState.optimisticallyDeleted) {
        console.warn('[DroneHub] delete drone request ignored because the drone is busy', {
          id: droneId,
          name: droneName,
          ...guardState,
        });
        return false;
      }
      if (opts?.confirmed !== true) {
        const ok = await confirmDialog(deleteMode === 'trash'
          ? {
              title: `Trash drone "${droneName}"?`,
              message: 'This removes it from the active list now. You can restore it from Settings > Trash before it auto-deletes.',
              confirmLabel: 'Trash',
            }
          : {
              title: `Delete drone "${droneName}"?`,
              message: 'This will remove the container and remove it from your registry.',
              confirmLabel: 'Delete',
              destructive: true,
            });
        if (!ok) return false;
      }
      if (
        optimisticallyDeletedDrones[droneId] ||
        !beginDroneOperation(droneId, 'delete', opts?.batched === true)
      ) {
        return false;
      }
      try {
        if (deleteMode === 'trash') {
          await requestJson(`/api/drones/${encodeURIComponent(droneId)}/trash`, { method: 'POST' });
        } else {
          await requestJson(`/api/drones/${encodeURIComponent(droneId)}`, { method: 'DELETE' });
        }
        if (opts?.batched) React.startTransition(() => setOptimisticallyDeletedDrones((prev) => ({ ...prev, [droneId]: true })));
        else setOptimisticallyDeletedDrones((prev) => ({ ...prev, [droneId]: true }));
        // Keep canvas consistent with sidebar deletion/trash actions.
        const canvasState = useDroneCanvasStore.getState();
        const canvasNodeIds = Object.keys(canvasState.nodesByDroneId ?? {});
        const nodeIdsToRemove = canvasNodeIds.filter((nodeId) => {
          if (nodeId === droneId) return true;
          const ref = parseCanvasChatNodeId(nodeId);
          return Boolean(ref && ref.droneId === droneId);
        });
        if (nodeIdsToRemove.length > 0) {
          canvasState.removeNodes(nodeIdsToRemove);
        }
        canvasState.removeDroneBoards([droneId]);
        forgetInTopics({ droneIds: [droneId] });
        return true;
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        console.error('[DroneHub] delete drone failed', { id: droneId, error: e });
        setOptimisticallyDeletedDrones((prev) => {
          if (!prev[droneId]) return prev;
          const next = { ...prev };
          delete next[droneId];
          return next;
        });
        if (opts?.showAlert !== false) {
          await alertDialog({ title: `${deleteMode === 'trash' ? 'Trash' : 'Delete'} failed`, message: msg });
        }
        return false;
      } finally {
        finishDroneOperation(droneId, 'delete', opts?.batched === true);
      }
    },
    [
      beginDroneOperation,
      finishDroneOperation,
      drones,
      optimisticallyDeletedDrones,
      requestJson,
      setOptimisticallyDeletedDrones,
      deleteMode,
    ],
  );

  const renameDrone = React.useCallback(
    (droneIdRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      if (renameDroneLaunchRef.current) return;
      if (droneOperationsRef.current[droneId]) return;
      const currentName = String(drones.find((d) => d.id === droneId)?.name ?? '').trim() || droneId;
      renameDroneLaunchRef.current = false;
      setRenameDroneTarget({ id: droneId, currentName, error: null });
    },
    [drones],
  );

  const closeRenameDrone = React.useCallback(() => {
    if (renameDroneLaunchRef.current) return;
    setRenameDroneTarget((current) => {
      if (current && droneActionState(droneOperationsRef.current, current.id).renaming) {
        return current;
      }
      return null;
    });
  }, []);

  const clearRenameDroneError = React.useCallback(() => {
    setRenameDroneTarget((current) =>
      current?.error ? { ...current, error: null } : current,
    );
  }, []);

  const confirmRenameDrone = React.useCallback(
    async (newNameRaw: string): Promise<boolean> => {
      const target = renameDroneTarget;
      if (!target || renameDroneLaunchRef.current) return false;
      renameDroneLaunchRef.current = true;
      setRenameDroneTarget((current) =>
        current?.id === target.id ? { ...current, error: null } : current,
      );
      try {
        const renamed = await renameDroneTo(target.id, newNameRaw, { showAlert: false });
        if (renamed.ok) {
          setRenameDroneTarget((current) => (current?.id === target.id ? null : current));
          return true;
        }
        setRenameDroneTarget((current) =>
          current?.id === target.id
            ? { ...current, error: droneRenameErrorMessage(renamed.error) }
            : current,
        );
        return false;
      } finally {
        renameDroneLaunchRef.current = false;
      }
    },
    [renameDroneTarget, renameDroneTo],
  );

  const setDroneBaseImage = React.useCallback(
    async (droneIdRaw: string): Promise<void> => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      const current = drones.find((d) => d.id === droneId) ?? null;
      const droneName = String(current?.name ?? '').trim() || droneId;
      if (!current || isDroneStartingOrSeeding(current.hubPhase)) {
        await alertDialog({ title: `Drone "${droneName}" is still starting.` });
        return;
      }
      if (droneOperationsRef.current[droneId] || optimisticallyDeletedDrones[droneId]) {
        return;
      }
      const ok = await confirm({
        title: `Set "${droneName}" as the base image?`,
        message:
          'This will commit the current drone container into a new Docker image and update your DVM base config (same as: dvm base set).',
        confirmLabel: 'Set as base image',
      });
      if (!ok) return;

      if (
        optimisticallyDeletedDrones[droneId] ||
        !beginDroneOperation(droneId, 'set-base-image')
      ) {
        return;
      }
      try {
        const r = await requestJson<{ ok: true; id: string; name: string; containerName: string; baseImage?: string | null }>(
          `/api/drones/${encodeURIComponent(droneId)}/base-image`,
          { method: 'POST' },
        );
        const img = String((r as any)?.baseImage ?? '').trim();
        await alertDialog({ title: 'Base image set', message: img || undefined });
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        console.error('[DroneHub] set base image failed', { id: droneId, error: e });
        await alertDialog({ title: 'Set base image failed', message: msg });
      } finally {
        finishDroneOperation(droneId, 'set-base-image');
      }
    },
    [beginDroneOperation, confirm, drones, finishDroneOperation, optimisticallyDeletedDrones, requestJson],
  );

  const startDroneContainer = React.useCallback(
    async (droneIdRaw: string): Promise<boolean> => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return false;
      const current = dronesRef.current.find((drone) => drone.id === droneId) ?? null;
      if (!current || !isDroneContainerStopped(current)) return false;
      if (
        optimisticallyDeletedDrones[droneId] ||
        !beginDroneOperation(droneId, 'start-container')
      ) {
        return false;
      }

      try {
        await requestJson(`/api/drones/${encodeURIComponent(droneId)}/lifecycle/start`, {
          method: 'POST',
        });
        return true;
      } catch (error: any) {
        const message = error?.message ?? String(error);
        console.error('[DroneHub] start drone container failed', { id: droneId, error });
        await alertDialog({ title: 'Start container failed', message });
        return false;
      } finally {
        finishDroneOperation(droneId, 'start-container');
      }
    },
    [
      beginDroneOperation,
      finishDroneOperation,
      optimisticallyDeletedDrones,
      requestJson,
    ],
  );

  const reparentDronesToParent = React.useCallback(
    async (
      parentDroneIdRaw: string | null,
      droneIdsRaw: string[],
    ): Promise<{ ok: boolean; error?: string | null; reparentedIds?: string[] }> => {
      const parentDroneId = String(parentDroneIdRaw ?? '').trim() || null;
      const dedupedDroneIds = Array.from(
        new Set(droneIdsRaw.map((item) => String(item ?? '').trim()).filter(Boolean)),
      ).filter((droneId) => !parentDroneId || droneId !== parentDroneId);
      if (dedupedDroneIds.length === 0) {
        return { ok: false, error: 'No drones selected to reparent.', reparentedIds: [] };
      }

      const currentDrones = dronesRef.current;
      const parentDrone = parentDroneId
        ? currentDrones.find((drone) => drone.id === parentDroneId) ?? null
        : null;
      if (parentDroneId && !parentDrone) {
        return { ok: false, error: `unknown drone: ${parentDroneId}`, reparentedIds: [] };
      }
      // Polling can still expose the pre-move parent while a queued follow-up
      // drag is starting. Submit every known drone so a quick move back to its
      // apparent original parent is not incorrectly treated as a no-op.
      const requestedDroneIds = dedupedDroneIds.filter((droneId) =>
        currentDrones.some((drone) => drone.id === droneId),
      );
      if (requestedDroneIds.length === 0) {
        return { ok: true, error: null, reparentedIds: [] };
      }

      const reparentedIds: string[] = [];
      const claimedDroneIds: string[] = [];
      const errors: string[] = [];
      try {
        for (const droneId of requestedDroneIds) {
          if (!beginDroneOperation(droneId, 'reparent')) {
            errors.push(`Drone "${droneId}" is busy.`);
            continue;
          }
          claimedDroneIds.push(droneId);
          try {
            await requestJson<{ ok: true; id: string; parentId: string | null }>(
              `/api/fleet/actors/${encodeURIComponent(droneId)}/parent`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ parent: parentDroneId }),
              },
            );
            reparentedIds.push(droneId);
          } catch (error: any) {
            const message = String(error?.message ?? error ?? '').trim() || `Failed to reparent ${droneId}.`;
            errors.push(message);
          }
        }

        const targetGroupRaw = String(parentDrone?.group ?? '').trim();
        const targetGroup = targetGroupRaw || null;
        // The same stale-snapshot rule applies to inherited group membership.
        // Reassert the target parent's group after every successful reparent.
        const droneIdsNeedingGroupMove = parentDrone ? reparentedIds : [];
        if (droneIdsNeedingGroupMove.length > 0) {
          try {
            const response = await requestJson<{
              ok: true;
              moved: Array<{ id: string; name: string; previousGroup: string | null; group: string | null }>;
              rejected: Array<{ id: string; name: string; error: string }>;
            }>(`/api/drones/group-set`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ droneIds: droneIdsNeedingGroupMove, group: targetGroup }),
            });
            const rejected = Array.isArray(response?.rejected) ? response.rejected : [];
            if (rejected.length > 0) {
              errors.push(
                rejected
                  .slice(0, 3)
                  .map((item) => {
                    const label = String(item?.name ?? item?.id ?? 'unknown').trim() || 'unknown';
                    const message = String(item?.error ?? 'move failed').trim() || 'move failed';
                    return `${label}: ${message}`;
                  })
                  .join(', '),
              );
            }
          } catch (error: any) {
            const message = String(error?.message ?? error ?? '').trim() || 'Failed to move reparented drones into the target group.';
            errors.push(message);
          }
        }

        return {
          ok: errors.length === 0,
          error: errors.length > 0 ? errors.join(' ') : null,
          reparentedIds,
        };
      } finally {
        for (const droneId of claimedDroneIds) {
          finishDroneOperation(droneId, 'reparent');
        }
      }
    },
    [beginDroneOperation, finishDroneOperation, requestJson],
  );

  const suggestAndRenameDraftDrone = React.useCallback(
    async (
      droneIdRaw: string,
      promptRaw: string,
      expectedNameRaw?: string,
    ): Promise<void> => {
      const droneId = String(droneIdRaw ?? '').trim();
      const prompt = String(promptRaw ?? '').trim();
      const expectedName =
        String(expectedNameRaw ?? '').trim() ||
        String(dronesRef.current.find((d) => d.id === droneId)?.name ?? '').trim();
      if (!droneId || !prompt) return;
      try {
        const data = await requestJson<{ ok: true; name: string }>(
          '/api/drones/name-from-message',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              message: prompt,
              source: 'draft-auto-rename',
              droneId,
            }),
          },
        );
        const base = String((data as any)?.name ?? '').trim();
        if (!base) {
          onNameSuggestionFailure(new Error('Name suggestion returned an empty draft name.'));
          return;
        }

        const currentName = String(dronesRef.current.find((d) => d.id === droneId)?.name ?? '').trim();
        if (expectedName && currentName && currentName !== expectedName) return;
        if (currentName && base === currentName) return;

        const makeCandidate = (n: number) => {
          const suffix = n <= 1 ? '' : ` (${n})`;
          const raw = `${base}${suffix}`.trim();
          if (!raw) return '';
          if (raw.length > 80) return raw.slice(0, 80).trim();
          return raw;
        };

        const startedAtMs = Date.now();
        const maxRetryMs = 5 * 60 * 1000;
        let conflictSuffix = 1;
        let lastError = '';
        for (let attempt = 1; attempt <= 240; attempt += 1) {
          const candidate = makeCandidate(conflictSuffix);
          if (!candidate) {
            onNameSuggestionFailure(new Error('Name suggestion produced an empty drone name candidate.'));
            return;
          }
          if (candidate.length > 80 || /[\r\n]/.test(candidate)) {
            onNameSuggestionFailure(new Error(`Name suggestion produced an invalid drone name: "${candidate}"`));
            return;
          }
          const renamed = await renameDroneTo(droneId, candidate, {
            ...(expectedName ? { expectedName } : {}),
            source: 'draft-auto-rename',
            attempt,
            suggestedBase: base,
          });
          if (renamed.ok) return;
          const errorMessage = String(('error' in renamed ? renamed.error : '') ?? '').trim();
          if (/rename precondition failed/i.test(errorMessage)) return;
          lastError = errorMessage || 'rename failed';
          const msg = errorMessage.toLowerCase();
          const nameConflict =
            msg.includes('already exists') ||
            msg.includes('pending') ||
            msg.includes('cannot rename');
          if (nameConflict) {
            conflictSuffix += 1;
            continue;
          }
          const retriable =
            msg.includes('rename busy') ||
            msg.includes('still starting') ||
            msg.includes('unknown drone');
          if (!retriable) {
            onNameSuggestionFailure(new Error(`Draft auto-rename failed: ${errorMessage || 'unknown error'}`));
            return;
          }
          const delayMs = Math.min(3000, 250 + attempt * 250);
          if (Date.now() - startedAtMs + delayMs > maxRetryMs) break;
          await new Promise<void>((resolve) => window.setTimeout(resolve, delayMs));
        }
        const waitedMs = Date.now() - startedAtMs;
        const timeoutMessage = lastError
          ? `Draft auto-rename timed out after ${Math.round(waitedMs / 1000)}s (last error: ${lastError}).`
          : `Draft auto-rename timed out after ${Math.round(waitedMs / 1000)}s.`;
        console.warn('[DroneHub] draft auto-rename exhausted retries', {
          id: droneId,
          waitedMs,
          lastError: lastError || null,
        });
        onNameSuggestionFailure(new Error(timeoutMessage));
      } catch (e: any) {
        console.error('[DroneHub] draft auto-rename skipped', {
          id: droneId,
          error: e?.message ?? String(e),
        });
        onNameSuggestionFailure(e);
      }
    },
    [onNameSuggestionFailure, renameDroneTo, requestJson],
  );

  return {
    droneOperations,
    renameDroneTarget,
    deleteDrone,
    renameDrone,
    closeRenameDrone,
    clearRenameDroneError,
    confirmRenameDrone,
    setDroneBaseImage,
    startDroneContainer,
    reparentDronesToParent,
    renameDroneTo,
    suggestAndRenameDraftDrone,
  };
}
