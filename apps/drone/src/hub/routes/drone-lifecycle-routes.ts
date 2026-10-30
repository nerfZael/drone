import { DroneLifecycleService } from '../drone-lifecycle-route-service';
import type { LegacyRouteDependencyContract, LegacyRouteHandler } from './legacy-route';

type DroneLifecycleDependencyName =
  | 'trashDroneById'
  | 'trashRetentionMs'
  | 'cleanupExpiredTrashedChats'
  | 'commitDroneMetadataPatch'
  | 'deleteTrashedChatById'
  | 'deleteCanonicalDroneLifecycle'
  | 'deleteNativeChatSessionsForDrone'
  | 'dequeueProvisioning'
  | 'droneEnvironmentPayload'
  | 'droneRuntime'
  | 'dvmBaseSet'
  | 'dvmStop'
  | 'enqueueProvisioning'
  | 'findDroneIdByRef'
  | 'hubLog'
  | 'isDraftDroneEntry'
  | 'listTrashedChatMetadataFromStore'
  | 'listCanonicalDroneLifecycleForRead'
  | 'loadRegistry'
  | 'looksLikeContainerNotRunningError'
  | 'looksLikeMissingContainerError'
  | 'normalizeTrashRetention'
  | 'normalizeTrashRuntimePolicy'
  | 'normalizeChatName'
  | 'normalizeDisabledRepoKeys'
  | 'normalizeDroneIdentity'
  | 'normalizeDroneRuntime'
  | 'normalizeEnvVarMap'
  | 'nowIso'
  | 'parseIsoToMs'
  | 'removeTrashedDroneById'
  | 'removeDroneTreeById'
  | 'readDroneChatCleanupProjectionFromStore'
  | 'renameDrone'
  | 'resolveTrashDeleteAtIso'
  | 'resolveCanonicalDroneOrPendingForReadRef'
  | 'resolveDroneOrPendingForReadRef'
  | 'resolveDroneOrRespond'
  | 'resolveEffectiveDeleteActionSettings'
  | 'restoreTrashedChatById'
  | 'restoreTrashedDroneById'
  | 'revokeMcpAccessTokensForDrone'
  | 'runDroneLifecycleAction'
  | 'setDroneEnvironmentMetadata'
  | 'setDroneGroup'
  | 'stopAllDroneChatActivity'
  | 'triggerTrashCleanup'
  | 'withLockedDroneContainer';

export type DroneLifecycleRouteDependencies =
  LegacyRouteDependencyContract<DroneLifecycleDependencyName>;

export function createDroneLifecycleRouteHandler(
  deps: DroneLifecycleRouteDependencies,
): LegacyRouteHandler {
  return new DroneLifecycleService(deps).handle;
}
