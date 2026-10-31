import { workerData } from 'node:worker_threads';
import { ArchiveBackfill } from './archive-backfill';
import { ArchiveStore } from './archive-store';

/** Runs the archive backfill off the Hub's main thread; progress is written to the archive, which the Hub reads. */
const { archiveRoot, droneRoot, hubPath } = workerData as { archiveRoot: string; droneRoot: string; hubPath: string };
const archive = new ArchiveStore(archiveRoot);
void new ArchiveBackfill(() => archive, { droneRoot, hubPath })
  .run()
  .catch((error) => console.warn('[archive] backfill failed', error))
  .finally(() => archive.close());
