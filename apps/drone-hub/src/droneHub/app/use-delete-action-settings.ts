import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  TrashRuntimePolicy,
  TrashRetentionId,
  TrashedChatsResponse,
  TrashedDronesResponse,
  DeleteActionSettingsResponse,
  DroneDeleteMode,
} from './settings-types';
import { settingsErrorMessage, settingsQueryError, settingsQueryKey, useSettingsPostMutation, useSettingsQuery } from './settings-query';
import { confirmDeleteDialog } from '../../ui/AppConfirmDialog';

type RequestJsonFn = <T>(url: string, init?: RequestInit) => Promise<T>;

export type UseDeleteActionSettingsResult = ReturnType<typeof useDeleteActionSettings>;

export function useDeleteActionSettings(
  requestJson: RequestJsonFn,
  options: { trashEnabled?: boolean } = {},
) {
  const queryClient = useQueryClient();
  const deleteSettingsKey = settingsQueryKey('delete-action');
  const trashedDronesKey = settingsQueryKey('trash', 'drones');
  const trashedChatsKey = settingsQueryKey('trash', 'chats');
  const deleteSettingsQuery = useSettingsQuery<DeleteActionSettingsResponse>(
    requestJson,
    deleteSettingsKey,
    '/api/settings/delete-action',
  );
  const trashedDronesQuery = useSettingsQuery<TrashedDronesResponse>(requestJson, trashedDronesKey, '/api/trash/drones', options.trashEnabled ?? true);
  const trashedChatsQuery = useSettingsQuery<TrashedChatsResponse>(requestJson, trashedChatsKey, '/api/trash/chats', options.trashEnabled ?? true);
  const [deleteSettingsError, setDeleteSettingsError] = React.useState<string | null>(null);
  const [deleteSettingsNotice, setDeleteSettingsNotice] = React.useState<string | null>(null);
  const [deleteModeDraft, setDeleteModeDraft] = React.useState<DroneDeleteMode>('permanent');
  const [trashRetentionDraft, setTrashRetentionDraft] = React.useState<TrashRetentionId>('1d');
  const [trashRuntimePolicyDraft, setTrashRuntimePolicyDraft] = React.useState<TrashRuntimePolicy>('keep-running');

  const [trashedDronesError, setTrashedDronesError] = React.useState<string | null>(null);
  const [trashedChatsError, setTrashedChatsError] = React.useState<string | null>(null);
  const [trashNotice, setTrashNotice] = React.useState<string | null>(null);
  const [restoringTrashedById, setRestoringTrashedById] = React.useState<Record<string, boolean>>({});
  const [deletingTrashedById, setDeletingTrashedById] = React.useState<Record<string, boolean>>({});
  const [restoringTrashedChatByKey, setRestoringTrashedChatByKey] = React.useState<Record<string, boolean>>({});
  const [deletingTrashedChatByKey, setDeletingTrashedChatByKey] = React.useState<Record<string, boolean>>({});

  const applyDeleteSettings = React.useCallback((data: DeleteActionSettingsResponse) => {
    setDeleteModeDraft(data.deleteAction.mode);
    setTrashRetentionDraft(data.deleteAction.trashRetention);
    setTrashRuntimePolicyDraft(data.deleteAction.trashRuntimePolicy ?? 'keep-running');
  }, []);

  React.useEffect(() => {
    if (deleteSettingsQuery.data) applyDeleteSettings(deleteSettingsQuery.data);
  }, [applyDeleteSettings, deleteSettingsQuery.data]);

  const loadDeleteSettings = React.useCallback(async () => {
    setDeleteSettingsError(null);
    const { data } = await deleteSettingsQuery.refetch();
    if (data) applyDeleteSettings(data);
  }, [applyDeleteSettings, deleteSettingsQuery.refetch]);

  const loadTrashedDrones = React.useCallback(async () => {
    setTrashedDronesError(null);
    await trashedDronesQuery.refetch();
  }, [trashedDronesQuery.refetch]);

  const loadTrashedChats = React.useCallback(async () => {
    setTrashedChatsError(null);
    await trashedChatsQuery.refetch();
  }, [trashedChatsQuery.refetch]);

  const saveMutation = useSettingsPostMutation<
    DeleteActionSettingsResponse,
    { mode: DroneDeleteMode; trashRetention: TrashRetentionId; trashRuntimePolicy: TrashRuntimePolicy }
  >(requestJson, '/api/settings/delete-action');

  const saveDeleteSettings = React.useCallback(async () => {
    setDeleteSettingsError(null);
    setDeleteSettingsNotice(null);
    try {
      const data = await saveMutation.mutateAsync({
        mode: deleteModeDraft,
        trashRetention: trashRetentionDraft,
        trashRuntimePolicy: trashRuntimePolicyDraft,
      });
      queryClient.setQueryData(deleteSettingsKey, data);
      applyDeleteSettings(data);
      setDeleteSettingsNotice(
        data.deleteAction.mode === 'trash'
          ? `Delete now moves drones and chats to the trash (${data.deleteAction.trashRuntimePolicy === 'stop' ? 'trashed drones stop' : 'trashed drones keep running'}). Permanently deleted after ${data.deleteAction.trashRetention}.`
          : 'Delete now permanently deletes drones and chats.',
      );
    } catch (error) {
      setDeleteSettingsError(settingsErrorMessage(error));
    }
  }, [applyDeleteSettings, trashRetentionDraft, trashRuntimePolicyDraft, deleteModeDraft, deleteSettingsKey, queryClient, saveMutation]);

  const restoreTrashedDrone = React.useCallback(
    async (droneIdRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      if (restoringTrashedById[droneId] || deletingTrashedById[droneId]) return;
      setRestoringTrashedById((prev) => ({ ...prev, [droneId]: true }));
      setTrashNotice(null);
      setTrashedDronesError(null);
      try {
        await requestJson(`/api/trash/drones/${encodeURIComponent(droneId)}/restore`, {
          method: 'POST',
        });
        setTrashNotice('Drone restored from trash.');
        await loadTrashedDrones();
        await loadTrashedChats();
      } catch (e: any) {
        setTrashedDronesError(e?.message ?? String(e));
      } finally {
        setRestoringTrashedById((prev) => {
          if (!prev[droneId]) return prev;
          const next = { ...prev };
          delete next[droneId];
          return next;
        });
      }
    },
    [deletingTrashedById, loadTrashedChats, loadTrashedDrones, requestJson, restoringTrashedById],
  );

  const permanentlyDeleteTrashedDrone = React.useCallback(
    async (droneIdRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      if (!droneId) return;
      if (deletingTrashedById[droneId] || restoringTrashedById[droneId]) return;
      const ok = await confirmDeleteDialog('Permanently delete this trashed drone now?', 'This removes the container and cannot be undone.', 'Delete permanently');
      if (!ok) return;
      setDeletingTrashedById((prev) => ({ ...prev, [droneId]: true }));
      setTrashNotice(null);
      setTrashedDronesError(null);
      try {
        await requestJson(`/api/trash/drones/${encodeURIComponent(droneId)}`, {
          method: 'DELETE',
        });
        setTrashNotice('Trashed drone permanently deleted.');
        await loadTrashedDrones();
        await loadTrashedChats();
      } catch (e: any) {
        setTrashedDronesError(e?.message ?? String(e));
      } finally {
        setDeletingTrashedById((prev) => {
          if (!prev[droneId]) return prev;
          const next = { ...prev };
          delete next[droneId];
          return next;
        });
      }
    },
    [deletingTrashedById, loadTrashedChats, loadTrashedDrones, requestJson, restoringTrashedById],
  );

  const trashedChatKey = React.useCallback((droneIdRaw: string, chatNameRaw: string): string => {
    const droneId = String(droneIdRaw ?? '').trim();
    const chatName = String(chatNameRaw ?? '').trim();
    return droneId && chatName ? `${droneId}\u0000${chatName}` : '';
  }, []);

  const restoreTrashedChat = React.useCallback(
    async (droneIdRaw: string, chatNameRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      const chatName = String(chatNameRaw ?? '').trim();
      const key = trashedChatKey(droneId, chatName);
      if (!key) return;
      if (restoringTrashedChatByKey[key] || deletingTrashedChatByKey[key]) return;
      setRestoringTrashedChatByKey((prev) => ({ ...prev, [key]: true }));
      setTrashNotice(null);
      setTrashedChatsError(null);
      try {
        const data = await requestJson<{ chat?: string; renamed?: boolean }>(
          `/api/trash/drones/${encodeURIComponent(droneId)}/chats/${encodeURIComponent(chatName)}/restore`,
          { method: 'POST' },
        );
        const restoredChat = String(data?.chat ?? chatName).trim() || chatName;
        setTrashNotice(
          data?.renamed
            ? `Chat restored as "${restoredChat}" on ${droneId}.`
            : `Chat "${restoredChat}" restored on ${droneId}.`,
        );
        await loadTrashedChats();
      } catch (e: any) {
        setTrashedChatsError(e?.message ?? String(e));
      } finally {
        setRestoringTrashedChatByKey((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [trashedChatKey, deletingTrashedChatByKey, loadTrashedChats, requestJson, restoringTrashedChatByKey],
  );

  const permanentlyDeleteTrashedChat = React.useCallback(
    async (droneIdRaw: string, chatNameRaw: string) => {
      const droneId = String(droneIdRaw ?? '').trim();
      const chatName = String(chatNameRaw ?? '').trim();
      const key = trashedChatKey(droneId, chatName);
      if (!key) return;
      if (deletingTrashedChatByKey[key] || restoringTrashedChatByKey[key]) return;
      const ok = await confirmDeleteDialog(`Permanently delete trashed chat "${chatName}" from "${droneId}" now?`, 'This cannot be undone.', 'Delete permanently');
      if (!ok) return;
      setDeletingTrashedChatByKey((prev) => ({ ...prev, [key]: true }));
      setTrashNotice(null);
      setTrashedChatsError(null);
      try {
        await requestJson(`/api/trash/drones/${encodeURIComponent(droneId)}/chats/${encodeURIComponent(chatName)}`, {
          method: 'DELETE',
        });
        setTrashNotice(`Trashed chat "${chatName}" permanently deleted.`);
        await loadTrashedChats();
      } catch (e: any) {
        setTrashedChatsError(e?.message ?? String(e));
      } finally {
        setDeletingTrashedChatByKey((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [trashedChatKey, deletingTrashedChatByKey, loadTrashedChats, requestJson, restoringTrashedChatByKey],
  );

  return {
    deleteSettings: deleteSettingsQuery.data ?? null,
    deleteSettingsLoading: deleteSettingsQuery.isFetching,
    deleteSettingsError: settingsQueryError(deleteSettingsError, false, deleteSettingsQuery),
    deleteSettingsNotice,
    deleteModeDraft,
    trashRetentionDraft,
    trashRuntimePolicyDraft,
    savingDeleteSettings: saveMutation.isPending,
    trashedDrones: trashedDronesQuery.data ?? null,
    trashedDronesLoading: trashedDronesQuery.isFetching,
    trashedDronesError: settingsQueryError(trashedDronesError, false, trashedDronesQuery),
    trashedChats: trashedChatsQuery.data ?? null,
    trashedChatsLoading: trashedChatsQuery.isFetching,
    trashedChatsError: settingsQueryError(trashedChatsError, false, trashedChatsQuery),
    trashNotice,
    restoringTrashedById,
    deletingTrashedById,
    restoringTrashedChatByKey,
    deletingTrashedChatByKey,
    setDeleteModeDraft,
    setTrashRetentionDraft,
    setTrashRuntimePolicyDraft,
    loadDeleteSettings,
    loadTrashedDrones,
    loadTrashedChats,
    saveDeleteSettings,
    restoreTrashedDrone,
    permanentlyDeleteTrashedDrone,
    restoreTrashedChat,
    permanentlyDeleteTrashedChat,
  };
}
