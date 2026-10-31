import { loadRegistryCompatibilityBase } from '../host/registry';
import { listCanonicalDroneLifecycleForRead } from './drone-lifecycle-service';
import { isHiddenDroneEntry } from './hidden-drones';

/** Setup needs a count, not a projection of every active and trashed transcript. */
export async function countSetupDrones(): Promise<number> {
  const records = await listCanonicalDroneLifecycleForRead('real');
  const entries = records
    ? records.map((record) => record.lifecycle)
    : Object.values((await loadRegistryCompatibilityBase()).drones ?? {});
  return entries.filter((entry) => !isHiddenDroneEntry(entry)).length;
}
