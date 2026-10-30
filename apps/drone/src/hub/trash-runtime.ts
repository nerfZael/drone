import { ManagedLoop } from '../background/managed-loop';
import type { TrashRetentionId, TrashRuntimePolicy } from './hub-settings';

type TrashRuntimeDependencyName =
  | 'CHAT_NAME_MAX_LEN'
  | 'DRONE_DISPLAY_NAME_MAX_LEN'
  | 'allocateUntitledDisplayName'
  | 'trashChatInStore'
  | 'trashRetentionMs'
  | 'buildNewChatEntry'
  | 'collectDockerSnapshotImageRefsFromChatEntry'
  | 'collectDockerSnapshotImageRefsFromDroneEntry'
  | 'deleteTrashedChatFromStore'
  | 'deleteNativeChatSessionsForDrone'
  | 'droneDisplayNameExists'
  | 'droneRuntime'
  | 'dvmContainerExists'
  | 'dvmStart'
  | 'hubLog'
  | 'importTrashedChatsFromRegistry'
  | 'importDroneChatsFromRegistry'
  | 'listExpiredTrashedChatsFromStore'
  | 'listCanonicalDroneLifecycleForRead'
  | 'listChatsFromStore'
  | 'loadRegistry'
  | 'looksLikeContainerAlreadyRunningError'
  | 'normalizeChatName'
  | 'normalizeDroneIdentity'
  | 'nowIso'
  | 'parseTrashRetentionId'
  | 'parseTrashRuntimePolicy'
  | 'pauseResourceSubscriptionsForDrone'
  | 'permanentlyDeleteCanonicalDrone'
  | 'readChatFromStore'
  | 'readDroneChatCleanupProjectionFromStore'
  | 'removeDockerSnapshotImagesBestEffort'
  | 'removeDroneRuntimeArtifacts'
  | 'restoreTrashedChatInStore'
  | 'resumeResourceSubscriptionsForChat'
  | 'resumeResourceSubscriptionsForDrone'
  | 'revokeMcpAccessTokensForDrone'
  | 'updateRegistry'
  | 'upsertCanonicalDroneLifecycle';

export type TrashRuntimeDependencies = {
  [Key in TrashRuntimeDependencyName]: any;
};

export function createTrashRuntime(deps: TrashRuntimeDependencies) {
  const {
    CHAT_NAME_MAX_LEN,
    DRONE_DISPLAY_NAME_MAX_LEN,
    allocateUntitledDisplayName,
    trashChatInStore,
    trashRetentionMs,
    buildNewChatEntry,
    collectDockerSnapshotImageRefsFromChatEntry,
    collectDockerSnapshotImageRefsFromDroneEntry,
    deleteTrashedChatFromStore,
    deleteNativeChatSessionsForDrone,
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
    looksLikeContainerAlreadyRunningError,
    normalizeChatName,
    normalizeDroneIdentity,
    nowIso,
    parseTrashRetentionId,
    parseTrashRuntimePolicy,
    pauseResourceSubscriptionsForDrone,
    permanentlyDeleteCanonicalDrone,
    readChatFromStore,
    readDroneChatCleanupProjectionFromStore,
    removeDockerSnapshotImagesBestEffort,
    removeDroneRuntimeArtifacts,
    restoreTrashedChatInStore,
    resumeResourceSubscriptionsForChat,
    resumeResourceSubscriptionsForDrone,
    revokeMcpAccessTokensForDrone,
    updateRegistry,
    upsertCanonicalDroneLifecycle,
  } = deps;

  const DEFAULT_TRASH_RETENTION: TrashRetentionId = '1d';
  const DEFAULT_TRASH_RUNTIME_POLICY: TrashRuntimePolicy = 'keep-running';

  function normalizeTrashRetention(raw: unknown): TrashRetentionId {
    return parseTrashRetentionId(raw) ?? DEFAULT_TRASH_RETENTION;
  }

  function normalizeTrashRuntimePolicy(raw: unknown): TrashRuntimePolicy {
    return parseTrashRuntimePolicy(raw) ?? DEFAULT_TRASH_RUNTIME_POLICY;
  }

  function parseIsoToMs(raw: unknown): number | null {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return null;
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) return null;
    return ms;
  }

  function resolveTrashDeleteAtIso(trashedEntry: any): string {
    const explicit = String(trashedEntry?.deleteAt ?? '').trim();
    if (explicit && Number.isFinite(Date.parse(explicit))) return explicit;
    const trashedAtMs = parseIsoToMs(trashedEntry?.trashedAt) ?? Date.now();
    const retention = normalizeTrashRetention(trashedEntry?.trashRetention);
    return new Date(trashedAtMs + trashRetentionMs(retention)).toISOString();
  }

  function allocateRestoredDroneName(regAny: any, preferredRaw: unknown): string {
    const preferred = String(preferredRaw ?? '').trim();
    const fallback = preferred || allocateUntitledDisplayName(regAny);
    if (!droneDisplayNameExists(regAny, fallback)) return fallback;

    const maxBaseLen = Math.max(8, DRONE_DISPLAY_NAME_MAX_LEN - 8);
    const base = fallback.length > maxBaseLen ? fallback.slice(0, maxBaseLen).trim() : fallback;
    for (let i = 2; i <= 999; i += 1) {
      const candidate = `${base} (${i})`;
      if (candidate.length > DRONE_DISPLAY_NAME_MAX_LEN) continue;
      if (!droneDisplayNameExists(regAny, candidate)) return candidate;
    }
    return allocateUntitledDisplayName(regAny);
  }

  function lifecycleEntryFromRecord(record: any): any {
    const entry = {
      ...(record?.lifecycle && typeof record.lifecycle === 'object' ? record.lifecycle : {}),
      id: record.id,
      name: record.name,
      runtime: record.runtimeKind,
    };
    if (record.containerName) entry.containerName = record.containerName;
    else delete entry.containerName;
    if (record.phase) entry.phase = record.phase;
    else delete entry.phase;
    if (record.state === 'trashed') {
      entry.trashedAt = record.trashedAt;
      entry.deleteAt = record.deleteAt;
      entry.trashRetention = record.trashRetention;
      if (record.trashRuntimePolicy) entry.trashRuntimePolicy = record.trashRuntimePolicy;
      else delete entry.trashRuntimePolicy;
    }
    return entry;
  }

  function storedChatBuckets(droneId: string): { chats: Record<string, any>; trashedChats: Record<string, any> } | null {
    const projected = readDroneChatCleanupProjectionFromStore({ droneId });
    return projected.available
      ? { chats: projected.chats, trashedChats: projected.trashedChats }
      : null;
  }

  async function resolveLifecycleEntry(
    state: 'real' | 'pending' | 'trashed',
    droneId: string,
    opts: { includeChats?: boolean } = {},
  ): Promise<any | null> {
    const records = await listCanonicalDroneLifecycleForRead(state);
    if (records) {
      const record = records.find((candidate: any) => candidate.id === droneId) ?? null;
      if (!record) return null;
      const entry = lifecycleEntryFromRecord(record);
      if (opts.includeChats !== false) {
        const buckets = storedChatBuckets(droneId);
        if (!buckets) {
          // A lifecycle database can exist before the transcript schema is
          // available during recovery. Preserve correctness with the legacy
          // projection in that exceptional state instead of silently dropping
          // chat/session references from trash cleanup.
          const registry: any = await loadRegistry();
          const bucket = state === 'real' ? registry?.drones : state === 'pending' ? registry?.pending : registry?.trashed;
          return bucket?.[droneId] ?? entry;
        }
        if (Object.keys(buckets.chats).length > 0) entry.chats = buckets.chats;
        else delete entry.chats;
        if (Object.keys(buckets.trashedChats).length > 0) entry.trashedChats = buckets.trashedChats;
        else delete entry.trashedChats;
      }
      return entry;
    }
    const registry: any = await loadRegistry();
    const bucket = state === 'real' ? registry?.drones : state === 'pending' ? registry?.pending : registry?.trashed;
    return bucket?.[droneId] ?? null;
  }

  async function trashChatById(opts: {
    droneId: string;
    chatName: string;
    trashRetention: TrashRetentionId;
  }): Promise<{
    hadDrone: boolean;
    hadChat: boolean;
    trashed: boolean;
    droneId: string;
    chatName: string;
    trashRetention: TrashRetentionId;
    trashedAt: string | null;
    deleteAt: string | null;
    chats: string[];
  }> {
    const droneId = normalizeDroneIdentity(opts.droneId);
    const chatName = normalizeChatName(opts.chatName);
    const retention = normalizeTrashRetention(opts.trashRetention);
    if (!droneId || !chatName) {
      return {
        hadDrone: false,
        hadChat: false,
        trashed: false,
        droneId: String(opts.droneId ?? ''),
        chatName,
        trashRetention: retention,
        trashedAt: null,
        deleteAt: null,
        chats: [],
      };
    }

    const droneEntry = await resolveLifecycleEntry('real', droneId, { includeChats: false });
    if (!droneEntry) {
      return {
        hadDrone: false,
        hadChat: false,
        trashed: false,
        droneId,
        chatName,
        trashRetention: retention,
        trashedAt: null,
        deleteAt: null,
        chats: [] as string[],
      };
    }
    if ((globalThis as any).Bun) {
      await importDroneChatsFromRegistry({ droneId, chats: droneEntry.chats });
      await importTrashedChatsFromRegistry({ droneId, trashedChats: droneEntry.trashedChats });
    }
    if (!readChatFromStore({ droneId, chatName }).chat) {
      return {
        hadDrone: true,
        hadChat: false,
        trashed: false,
        droneId,
        chatName,
        trashRetention: retention,
        trashedAt: null,
        deleteAt: null,
        chats: listChatsFromStore({ droneId }).chats,
      };
    }

    const trashedAt = nowIso();
    const deleteAt = new Date(Date.now() + trashRetentionMs(retention)).toISOString();
    const fallbackChat = {
      chatName: 'default',
      chatEntry: buildNewChatEntry({
        droneEntry,
        createdAt: nowIso(),
      }),
    };
    const stored = await trashChatInStore({
      droneId,
      chatName,
      trashedAt,
      deleteAt,
      trashRetention: retention,
      fallbackChat,
    });
    if (stored.trashed && (globalThis as any).Bun) {
      await updateRegistry((regAny: any) => {
        const entry = regAny?.drones?.[droneId];
        if (!entry) return;
        entry.chats = entry.chats ?? {};
        delete entry.chats[chatName];
        entry.trashedChats = entry.trashedChats ?? {};
        entry.trashedChats[chatName] = {
          ...(stored.trashedChat?.chat ?? {}),
          trashedAt,
          deleteAt,
          trashRetention: retention,
        };
        if (Object.keys(entry.chats).length === 0) entry.chats.default = fallbackChat.chatEntry;
      });
    }
    return {
      hadDrone: true,
      hadChat: stored.trashed,
      trashed: stored.trashed,
      droneId,
      chatName,
      trashRetention: retention,
      trashedAt: stored.trashed ? trashedAt : null,
      deleteAt: stored.trashed ? deleteAt : null,
      chats: stored.chats,
    };
  }

  async function restoreTrashedChatById(opts: {
    droneId: string;
    trashedChatName: string;
  }): Promise<{
    hadDrone: boolean;
    hadChat: boolean;
    restored: boolean;
    droneId: string;
    chatName: string;
    renamed: boolean;
    chats: string[];
  }> {
    const droneId = normalizeDroneIdentity(opts.droneId);
    const trashedChatName = normalizeChatName(opts.trashedChatName);
    if (!droneId || !trashedChatName) {
      return {
        hadDrone: false,
        hadChat: false,
        restored: false,
        droneId: String(opts.droneId ?? ''),
        chatName: trashedChatName,
        renamed: false,
        chats: [],
      };
    }

    const droneEntry = await resolveLifecycleEntry('real', droneId, { includeChats: false });
    if (!droneEntry) {
      return {
        hadDrone: false,
        hadChat: false,
        restored: false,
        droneId,
        chatName: trashedChatName,
        renamed: false,
        chats: [] as string[],
      };
    }
    if ((globalThis as any).Bun) {
      await importDroneChatsFromRegistry({ droneId, chats: droneEntry.chats });
      await importTrashedChatsFromRegistry({ droneId, trashedChats: droneEntry.trashedChats });
    }
    const stored = await restoreTrashedChatInStore({
      droneId,
      trashedChatName,
      maxChatNameLength: CHAT_NAME_MAX_LEN,
    });
    if (stored.restored && (globalThis as any).Bun) {
      await updateRegistry((regAny: any) => {
        const entry = regAny?.drones?.[droneId];
        if (!entry) return;
        entry.chats = entry.chats ?? {};
        entry.chats[stored.chatName] = stored.chat ?? {};
        if (entry.trashedChats?.[trashedChatName]) delete entry.trashedChats[trashedChatName];
        if (entry.trashedChats && Object.keys(entry.trashedChats).length === 0)
          delete entry.trashedChats;
      });
    }
    const restoredChatId = String(stored.chat?.id ?? '').trim();
    if (stored.restored && restoredChatId) {
      await resumeResourceSubscriptionsForChat(restoredChatId);
    }
    return {
      hadDrone: true,
      hadChat: stored.restored,
      restored: stored.restored,
      droneId,
      chatName: stored.chatName,
      renamed: stored.renamed,
      chats: stored.chats,
    };
  }

  async function deleteTrashedChatById(opts: {
    droneId: string;
    trashedChatName: string;
  }): Promise<{
    hadDrone: boolean;
    hadChat: boolean;
    deleted: boolean;
    droneId: string;
    chatName: string;
  }> {
    const droneId = normalizeDroneIdentity(opts.droneId);
    const trashedChatName = normalizeChatName(opts.trashedChatName);
    if (!droneId || !trashedChatName) {
      return {
        hadDrone: false,
        hadChat: false,
        deleted: false,
        droneId: String(opts.droneId ?? ''),
        chatName: trashedChatName,
      };
    }

    const canonicalReal = await listCanonicalDroneLifecycleForRead('real');
    let hadDrone: boolean;
    if (canonicalReal) {
      hadDrone = canonicalReal.some((record: any) => record.id === droneId);
    } else {
      const registry: any = await loadRegistry();
      const droneEntry = registry?.drones?.[droneId] ?? null;
      hadDrone = Boolean(droneEntry);
      if (droneEntry) {
        await importTrashedChatsFromRegistry({
          droneId,
          trashedChats: droneEntry.trashedChats,
        });
      }
    }
    if (!hadDrone) {
      return {
        hadDrone: false,
        hadChat: false,
        deleted: false,
        droneId,
        chatName: trashedChatName,
      };
    }
    const stored = await deleteTrashedChatFromStore({ droneId, trashedChatName });
    if (stored.deleted && (globalThis as any).Bun) {
      await updateRegistry((regAny: any) => {
        const entry = regAny?.drones?.[droneId];
        if (entry?.trashedChats?.[trashedChatName]) delete entry.trashedChats[trashedChatName];
        if (entry?.trashedChats && Object.keys(entry.trashedChats).length === 0)
          delete entry.trashedChats;
      });
    }
    if (stored.deleted) {
      const snapshotImageRefs = collectDockerSnapshotImageRefsFromChatEntry(
        stored.trashedChat?.chat,
      );
      await removeDockerSnapshotImagesBestEffort(snapshotImageRefs, {
        droneId,
        chatName: trashedChatName,
        reason: 'delete-trashed-chat',
      });
      if (stored.trashedChat?.chat) {
        await deleteNativeChatSessionsForDrone({
          chats: { [trashedChatName]: stored.trashedChat.chat },
        });
      }
    }
    return {
      hadDrone: true,
      hadChat: stored.deleted,
      deleted: stored.deleted,
      droneId,
      chatName: trashedChatName,
    };
  }

  async function cleanupExpiredTrashedChats(opts?: { reason?: string }): Promise<void> {
    const nowMs = Date.now();
    let expired: Array<{ droneId: string; chatName: string }> | null = null;
    const scanStartedAt = performance.now();
    const listed = listExpiredTrashedChatsFromStore({
      deleteAtOrBefore: new Date(nowMs).toISOString(),
    });
    if (listed.available) expired = listed.trashedChats;
    hubLog('info', 'trash TTL chat scan completed', {
      reason: opts?.reason ?? null,
      durationMs: Math.round((performance.now() - scanStartedAt) * 10) / 10,
      expiredCount: expired?.length ?? null,
      readModel: listed.available ? 'targeted-expiry-keys' : 'compatibility-projection',
    });
    if (!expired) {
      const regSnapshot: any = await loadRegistry();
      expired = (Object.entries(regSnapshot?.drones ?? {}) as Array<[string, any]>).flatMap(
        ([droneIdRaw, droneEntry]) => {
          const droneId = normalizeDroneIdentity(droneIdRaw);
          if (!droneId) return [];
          return (Object.entries(droneEntry?.trashedChats ?? {}) as Array<[string, any]>)
            .map(([chatNameRaw, entry]) => {
              const chatName = normalizeChatName(chatNameRaw);
              const deleteAtMs = parseIsoToMs(resolveTrashDeleteAtIso(entry));
              if (!chatName || deleteAtMs == null || deleteAtMs > nowMs) return null;
              return { droneId, chatName };
            })
            .filter((item): item is { droneId: string; chatName: string } => Boolean(item));
        },
      );
    }

    for (const item of expired) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await deleteTrashedChatById({ droneId: item.droneId, trashedChatName: item.chatName });
        hubLog('info', 'trash TTL deleted chat', {
          droneId: item.droneId,
          chat: item.chatName,
          reason: opts?.reason ?? null,
        });
      } catch (e: any) {
        hubLog('warn', 'trash TTL delete chat failed', {
          droneId: item.droneId,
          chat: item.chatName,
          reason: opts?.reason ?? null,
          error: e?.message ?? String(e),
        });
      }
    }
  }

  async function trashDroneById(opts: {
    id: string;
    trashRetention: TrashRetentionId;
    trashRuntimePolicy: TrashRuntimePolicy;
  }): Promise<{
    hadEntry: boolean;
    trashed: boolean;
    id: string;
    name: string;
    trashRetention: TrashRetentionId;
    trashRuntimePolicy: TrashRuntimePolicy;
    trashedAt: string | null;
    deleteAt: string | null;
  }> {
    const droneId = normalizeDroneIdentity(opts.id);
    if (!droneId) {
      return {
        hadEntry: false,
        trashed: false,
        id: String(opts.id ?? ''),
        name: String(opts.id ?? ''),
        trashRetention: normalizeTrashRetention(opts.trashRetention),
        trashRuntimePolicy: normalizeTrashRuntimePolicy(opts.trashRuntimePolicy),
        trashedAt: null,
        deleteAt: null,
      };
    }
    const retention = normalizeTrashRetention(opts.trashRetention);
    const runtimePolicy = normalizeTrashRuntimePolicy(opts.trashRuntimePolicy);
    const droneEntry = await resolveLifecycleEntry('real', droneId);
    if (!droneEntry) {
      return {
        hadEntry: false,
        trashed: false,
        id: droneId,
        name: droneId,
        trashRetention: retention,
        trashRuntimePolicy: runtimePolicy,
        trashedAt: null,
        deleteAt: null,
      };
    }
    const trashedAt = nowIso();
    const deleteAt = new Date(Date.now() + trashRetentionMs(retention)).toISOString();
    const name = String(droneEntry?.name ?? '').trim() || droneId;
    const containerName =
      String(droneEntry?.containerName ?? droneEntry?.name ?? `drone-${droneId}`).trim() ||
      `drone-${droneId}`;
    await upsertCanonicalDroneLifecycle('trashed', droneId, {
      ...droneEntry,
      id: droneId,
      name,
      containerName,
      trashedAt,
      deleteAt,
      trashRetention: retention,
      trashRuntimePolicy: runtimePolicy,
    });
    await pauseResourceSubscriptionsForDrone(droneId, droneEntry);
    return {
      hadEntry: true,
      trashed: true,
      id: droneId,
      name,
      trashRetention: retention,
      trashRuntimePolicy: runtimePolicy,
      trashedAt,
      deleteAt,
    };
  }

  async function restoreTrashedDroneById(opts: { id: string }): Promise<{
    hadEntry: boolean;
    restored: boolean;
    id: string;
    name: string;
    renamed: boolean;
    error: string | null;
  }> {
    const droneId = normalizeDroneIdentity(opts.id);
    if (!droneId) {
      return {
        hadEntry: false,
        restored: false,
        id: String(opts.id ?? ''),
        name: String(opts.id ?? ''),
        renamed: false,
        error: `invalid drone id: ${String(opts.id ?? '')}`,
      };
    }

    const trashedEntry = await resolveLifecycleEntry('trashed', droneId);
    if (!trashedEntry) {
      return {
        hadEntry: false,
        restored: false,
        id: droneId,
        name: droneId,
        renamed: false,
        error: `unknown trashed drone: ${droneId}`,
      };
    }

    const containerName =
      String(trashedEntry?.containerName ?? trashedEntry?.name ?? `drone-${droneId}`).trim() ||
      `drone-${droneId}`;
    const runtime = droneRuntime(trashedEntry);
    const trashRuntimePolicy = normalizeTrashRuntimePolicy(trashedEntry?.trashRuntimePolicy);
    if (runtime !== 'host') {
      const containerExists = await dvmContainerExists(containerName);
      if (!containerExists) {
        return {
          hadEntry: true,
          restored: false,
          id: droneId,
          name: String(trashedEntry?.name ?? '').trim() || droneId,
          renamed: false,
          error: `container "${containerName}" no longer exists`,
        };
      }

      if (trashRuntimePolicy === 'stop') {
        try {
          await dvmStart(containerName);
        } catch (e: any) {
          const msg = e?.message ?? String(e);
          if (!looksLikeContainerAlreadyRunningError(msg)) {
            return {
              hadEntry: true,
              restored: false,
              id: droneId,
              name: String(trashedEntry?.name ?? '').trim() || droneId,
              renamed: false,
              error: `failed to start trashed drone container "${containerName}": ${msg}`,
            };
          }
        }
      }
    }

    const previousName = String(trashedEntry?.name ?? '').trim() || droneId;
    const canonicalReal = await listCanonicalDroneLifecycleForRead('real');
    const canonicalPending = await listCanonicalDroneLifecycleForRead('pending');
    const namingRegistry = canonicalReal && canonicalPending
      ? {
          drones: Object.fromEntries(canonicalReal.map((record: any) => [record.id, lifecycleEntryFromRecord(record)])),
          pending: Object.fromEntries(canonicalPending.map((record: any) => [record.id, lifecycleEntryFromRecord(record)])),
        }
      : await loadRegistry();
    const restoredName = allocateRestoredDroneName(namingRegistry, previousName);
    const restoredEntry: any = {
      ...trashedEntry,
      id: droneId,
      name: restoredName,
      containerName,
    };
    delete restoredEntry.trashedAt;
    delete restoredEntry.deleteAt;
    delete restoredEntry.trashRetention;
    delete restoredEntry.trashRuntimePolicy;
    await upsertCanonicalDroneLifecycle('real', droneId, restoredEntry);
    await resumeResourceSubscriptionsForDrone(droneId, trashedEntry);
    return {
      hadEntry: true,
      restored: true,
      id: droneId,
      name: restoredName,
      renamed: restoredName !== previousName,
      error: null,
    };
  }

  async function removeTrashedDroneById(opts: { id: string; keepVolume: boolean }): Promise<{
    hadEntry: boolean;
    removedTrash: boolean;
    id: string;
    name: string;
    removeErr: string | null;
  }> {
    const droneId = normalizeDroneIdentity(opts.id);
    if (!droneId) {
      return {
        hadEntry: false,
        removedTrash: false,
        id: String(opts.id ?? ''),
        name: String(opts.id ?? ''),
        removeErr: `invalid drone id: ${String(opts.id ?? '')}`,
      };
    }

    const trashedEntry = await resolveLifecycleEntry('trashed', droneId);
    const hadEntry = Boolean(trashedEntry);
    const name = String(trashedEntry?.name ?? '').trim() || droneId;
    if (!trashedEntry) {
      return {
        hadEntry: false,
        removedTrash: false,
        id: droneId,
        name,
        removeErr: `unknown trashed drone: ${droneId}`,
      };
    }

    const { containerGone, removeErr } = await removeDroneRuntimeArtifacts({
      droneId,
      droneEntry: trashedEntry,
      keepVolume: opts.keepVolume,
      updateLiveRegistry: false,
    });

    let removedTrash = false;
    if (containerGone) {
      const snapshotImageRefs = collectDockerSnapshotImageRefsFromDroneEntry(trashedEntry);
      removedTrash = (
        await permanentlyDeleteCanonicalDrone({ droneId, lifecycleState: 'trashed' })
      ).removedLifecycle;
      if (removedTrash) {
        await revokeMcpAccessTokensForDrone(droneId);
        await removeDockerSnapshotImagesBestEffort(snapshotImageRefs, {
          droneId,
          reason: 'delete-trashed-drone',
        });
        await deleteNativeChatSessionsForDrone(trashedEntry);
      }
    }

    return { hadEntry, removedTrash, id: droneId, name, removeErr };
  }

  let TRASH_CLEANUP_TASK: Promise<void> | null = null;
  const TRASH_CLEANUP_INTERVAL_MS = 5 * 60_000;
  const TRASH_CLEANUP_MAX_DELETES_PER_RUN = 25;
  let trashCleanupLoop: ManagedLoop | null = null;
  let trashCleanupReason = 'interval';
  let trashCleanupStopped = false;

  function triggerTrashCleanup(reason: string) {
    if (trashCleanupStopped) return;
    trashCleanupReason = reason;
    if (trashCleanupLoop) {
      trashCleanupLoop.wake();
      return;
    }
    void cleanupExpiredTrashedDrones({ reason }).catch((e: any) => {
      hubLog('warn', 'trash cleanup failed', {
        reason,
        error: e?.message ?? String(e),
      });
    });
  }

  async function cleanupExpiredTrashedDrones(opts?: {
    maxDeletes?: number;
    reason?: string;
  }): Promise<void> {
    if (TRASH_CLEANUP_TASK) {
      await TRASH_CLEANUP_TASK;
      return;
    }
    const maxDeletes =
      typeof opts?.maxDeletes === 'number' && Number.isFinite(opts.maxDeletes)
        ? Math.max(1, Math.floor(opts.maxDeletes))
        : TRASH_CLEANUP_MAX_DELETES_PER_RUN;

    TRASH_CLEANUP_TASK = (async () => {
      const canonicalTrashed = await listCanonicalDroneLifecycleForRead('trashed');
      const nowMs = Date.now();
      let trashEntries: Array<[string, any]>;
      if (canonicalTrashed) {
        trashEntries = canonicalTrashed.map((record: any) => [record.id, lifecycleEntryFromRecord(record)]);
      } else {
        const regAny: any = await loadRegistry();
        trashEntries = Object.entries(regAny?.trashed ?? {}) as Array<[string, any]>;
      }
      const expiredIds = trashEntries
        .map(([id, entry]) => {
          const parsedId = normalizeDroneIdentity(id);
          if (!parsedId) return null;
          const deleteAtIso = resolveTrashDeleteAtIso(entry);
          const deleteAtMs = parseIsoToMs(deleteAtIso);
          if (deleteAtMs == null || deleteAtMs > nowMs) return null;
          return parsedId;
        })
        .filter((id): id is string => Boolean(id))
        .slice(0, maxDeletes);

      for (const droneId of expiredIds) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const r = await removeTrashedDroneById({ id: droneId, keepVolume: false });
          if (r.removeErr) {
            hubLog('warn', 'trash TTL delete failed', {
              id: droneId,
              error: r.removeErr,
              reason: opts?.reason ?? null,
            });
          } else {
            hubLog('info', 'trash TTL deleted drone', {
              id: droneId,
              reason: opts?.reason ?? null,
            });
          }
        } catch (e: any) {
          hubLog('warn', 'trash TTL delete failed (exception)', {
            id: droneId,
            error: e?.message ?? String(e),
            reason: opts?.reason ?? null,
          });
        }
      }
    })().finally(() => {
      TRASH_CLEANUP_TASK = null;
    });

    await TRASH_CLEANUP_TASK;
  }

  function startTrashCleanupScheduler(): void {
    if (trashCleanupLoop) return;
    trashCleanupStopped = false;
    trashCleanupReason = 'startup';
    trashCleanupLoop = new ManagedLoop({
      intervalMs: TRASH_CLEANUP_INTERVAL_MS,
      run: async () => {
        const reason = trashCleanupReason;
        trashCleanupReason = 'interval';
        await cleanupExpiredTrashedDrones({ reason }).catch((error) => {
          hubLog('warn', 'trash cleanup failed', {
            reason,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      },
    });
    trashCleanupLoop.start();
  }

  async function stopTrashCleanupScheduler(): Promise<void> {
    trashCleanupStopped = true;
    const loop = trashCleanupLoop;
    trashCleanupLoop = null;
    await loop?.stop();
    await TRASH_CLEANUP_TASK?.catch(() => {});
  }

  return {
    trashChatById,
    trashDroneById,
    cleanupExpiredTrashedChats,
    cleanupExpiredTrashedDrones,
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
  };
}
