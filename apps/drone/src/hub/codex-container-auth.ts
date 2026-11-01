import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { dvmCopyToContainer } from '../host/dvm';
import { codexAuthJsonForContainers } from './hub-settings';

/** Where Codex in a container drone keeps its login: the managed home is /root. */
const CONTAINER_CODEX_AUTH_PATH = '/root/.codex/auth.json';

export function createCodexContainerAuth(deps: {
  authJson: () => Promise<string | null>;
  copyToContainer: (containerName: string, sourcePath: string, destinationPath: string) => Promise<void>;
}) {
  // What each container last got, so an unchanged login isn't copied again on every turn.
  const applied = new Map<string, string>();
  return {
    /** Puts the host's current Codex login, unable to refresh, into the container. */
    async ensure(containerName: string): Promise<void> {
      const authJson = await deps.authJson();
      if (!authJson) return;
      const hash = crypto.createHash('sha256').update(authJson).digest('hex');
      if (applied.get(containerName) === hash) return;
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drone-codex-auth-'));
      try {
        const file = path.join(dir, 'auth.json');
        await fs.writeFile(file, authJson, { mode: 0o600 });
        await deps.copyToContainer(containerName, file, CONTAINER_CODEX_AUTH_PATH);
        applied.set(containerName, hash);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

const codexContainerAuth = createCodexContainerAuth({
  authJson: codexAuthJsonForContainers,
  copyToContainer: (containerName, sourcePath, destinationPath) =>
    dvmCopyToContainer(containerName, sourcePath, destinationPath, { timeoutMs: 20_000 }),
});

/**
 * Replaces the login in every running container at once, for containers that got a full copy of the
 * host's login before this existed (or from a sync set). Up to 8 at a time; one line in the log.
 */
export async function sweepCodexContainerAuth(listContainers: () => Promise<string[]>): Promise<void> {
  if (!(await codexAuthJsonForContainers())) return;
  const containers = await listContainers();
  let next = 0;
  let replaced = 0;
  const failed: string[] = [];
  const worker = async () => {
    while (next < containers.length) {
      const containerName = containers[next++]!;
      try {
        await codexContainerAuth.ensure(containerName);
        replaced += 1;
      } catch {
        failed.push(containerName);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, containers.length) }, worker));
  console.info('[codex-container-auth] gave running containers the host Codex login without its refresh token', {
    replaced,
    failed: failed.length,
    ...(failed.length > 0 ? { failedContainers: failed.slice(0, 10) } : {}),
  });
}

/** Never fails a turn: without a copy, Codex uses whatever login the container has. */
export async function ensureCodexContainerAuth(containerName: string): Promise<void> {
  if (!containerName) return;
  try {
    await codexContainerAuth.ensure(containerName);
  } catch (error) {
    console.warn('[codex-container-auth] could not copy the Codex login', {
      containerName,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
