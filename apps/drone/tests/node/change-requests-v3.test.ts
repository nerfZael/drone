import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { RunResult } from '../../src/host/dvm';
import { SqliteChangeRequestRepository } from '../../src/hub/change-requests/change-request-repository';
import { ChangeRequestPolicy } from '../../src/hub/change-requests/change-request-policy';
import { ChangeRequestService } from '../../src/hub/change-requests/change-request-service';
import type { ChangeRequestActor } from '../../src/hub/change-requests/change-request-types';
import { byteRange } from '../../src/hub/routes/change-request-routes';
import { memoryHubDatabase } from './helpers/memory-hub-database';

const user: ChangeRequestActor = { kind: 'user', id: null, label: 'Tester' };
const chatActor: ChangeRequestActor = { kind: 'chat', id: 'chat-alpha', label: 'alpha/default' };

async function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string | Buffer } = {},
): Promise<RunResult> {
  return await new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: [options.input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk.toString()));
    child.stderr?.on('data', (chunk) => (stderr += chunk.toString()));
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: error.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin?.on('error', () => {});
    if (options.input != null) child.stdin?.end(options.input);
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await run('git', ['-C', cwd, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

async function commitFile(cwd: string, file: string, contents: string, message = `edit ${file}`): Promise<string> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), contents);
  await git(cwd, 'add', file);
  await git(cwd, 'commit', '-q', '-m', message);
  return await git(cwd, 'rev-parse', 'HEAD');
}

async function identity(cwd: string, name: string): Promise<void> {
  await git(cwd, 'config', 'user.name', name);
  await git(cwd, 'config', 'user.email', `${name.toLowerCase().replace(/\s+/g, '-')}@example.com`);
}

type Fixture = {
  root: string;
  origin: string;
  host: string;
  alpha: string;
  beta: string;
  service: ChangeRequestService;
  repository: SqliteChangeRequestRepository;
  database: ReturnType<typeof memoryHubDatabase>['database'];
  stopped: Set<string>;
  chatWrites: Set<string>;
  /** How often each drone resolver ran. */
  resolved: { fast: number; withChats: number };
  close: () => Promise<void>;
};

async function fixture(): Promise<Fixture> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cr-v3-')));
  const origin = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  await run('git', ['init', '--bare', '-q', '-b', 'main', origin]);
  await run('git', ['init', '-q', '-b', 'main', seed]);
  await identity(seed, 'Seeder');
  await commitFile(seed, 'README.md', 'hello\n', 'initial');
  await commitFile(seed, 'src/app.txt', 'one\ntwo\nthree\n', 'app');
  await git(seed, 'remote', 'add', 'origin', origin);
  await git(seed, 'push', '-q', 'origin', 'main', 'main:dev');
  const host = path.join(root, 'host');
  const alpha = path.join(root, 'containers', 'alpha');
  const beta = path.join(root, 'containers', 'beta');
  for (const target of [host, alpha, beta]) {
    await run('git', ['clone', '-q', origin, target]);
  }
  await identity(host, 'Host User');
  await identity(alpha, 'Alpha Agent');
  await identity(beta, 'Beta Agent');

  const drones: Record<string, any> = {
    alpha: {
      id: 'alpha',
      name: 'alpha',
      runtime: 'container',
      containerName: 'alpha',
      repoPath: host,
      repo: { dest: alpha, baseRef: 'main' },
      chats: { default: { id: 'chat-alpha' } },
    },
    beta: {
      id: 'beta',
      name: 'beta',
      runtime: 'container',
      containerName: 'beta',
      repoPath: host,
      repo: { dest: beta, baseRef: 'main' },
      chats: { default: { id: 'chat-beta' } },
    },
  };
  const stopped = new Set<string>();
  const chatWrites = new Set<string>();
  const resolved = { fast: 0, withChats: 0 };
  const { database, close } = memoryHubDatabase();
  const repository = new SqliteChangeRequestRepository(database);
  const service = new ChangeRequestService({
    repository,
    runHostCommand: run,
    now: () => new Date().toISOString(),
    storagePath: (...segments) => path.join(root, 'data', ...segments),
    // Like the Hub's lifecycle resolver, the fast one has no chats.
    resolveDrone: async (ref) => {
      resolved.fast += 1;
      const drone = drones[String(ref)];
      if (!drone) return null;
      const { chats: _chats, ...lifecycle } = drone;
      return { kind: 'real', id: drone.id, drone: lifecycle };
    },
    resolveDroneWithChats: async (ref) => {
      resolved.withChats += 1;
      const drone = drones[String(ref)];
      return drone ? { kind: 'real', id: drone.id, drone } : null;
    },
    listDrones: async () => Object.values(drones).map((drone) => ({ id: drone.id, drone })),
    runCommandInDrone: async ({ containerName, command, args }) =>
      stopped.has(containerName)
        ? { code: 1, stdout: '', stderr: `Error response from daemon: container ${containerName} is not running` }
        : await run(command, args),
    copyToContainer: async (_container, source, destination) => {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(source, destination);
    },
    copyFromContainer: async (_container, source, destination) => {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(source, destination);
    },
    canChatAccessCheckout: async (_chat, checkout) =>
      chatWrites.has(checkout.runtime === 'host' ? 'host' : checkout.droneId),
    startDrone: async (droneId) => {
      stopped.delete(droneId);
    },
  });
  return {
    root,
    origin,
    host,
    alpha,
    beta,
    service,
    repository,
    database,
    stopped,
    chatWrites,
    resolved,
    close: async () => {
      close();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

test('listing a drone\'s requests resolves it without its chats; creating one records the chat id', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    const created = await f.service.create({ droneRef: 'alpha', chatName: 'default', title: 'Add feature', actor: user });
    assert.equal(created.chatId, 'chat-alpha');
    assert.ok(f.resolved.withChats > 0);
    const withChatsBefore = f.resolved.withChats;
    const listed = await f.service.list({ droneId: 'alpha' });
    assert.deepEqual(listed.map((request) => request.number), [created.number]);
    assert.equal(f.resolved.withChats, withChatsBefore);
  } finally {
    await f.close();
  }
});

test('the header count is the repository\'s open requests, and counting never registers a repository', async () => {
  const f = await fixture();
  try {
    const repositories = () =>
      f.database.read((connection) => connection.prepare('SELECT COUNT(*) AS n FROM change_request_repositories').get() as { n: number }).n;
    assert.equal(await f.service.countForDrone('alpha', 'open'), 0);
    assert.equal(repositories(), 0);

    await featureInAlpha(f);
    const first = await f.service.create({ droneRef: 'alpha', title: 'First', actor: user });
    await featureInAlpha(f, 'second', 'src/second.txt');
    await f.service.create({ droneRef: 'alpha', title: 'Second', actor: user });
    assert.equal(await f.service.countForDrone('alpha', 'open'), 2);
    await f.service.close(first.number);
    assert.equal(await f.service.countForDrone('alpha', 'open'), 1);
    assert.equal(await f.service.countForDrone('alpha', 'closed'), 1);
  } finally {
    await f.close();
  }
});

async function featureInAlpha(f: Fixture, branch = 'feature', file = 'src/feature.txt'): Promise<string> {
  await git(f.alpha, 'checkout', '-q', '-b', branch, 'origin/main');
  return await commitFile(f.alpha, file, `feature from ${branch}\n`);
}

test('a container branch becomes a CR into origin; protected main blocks direct merge', async () => {
  const f = await fixture();
  try {
    const head = await featureInAlpha(f);
    const request = await f.service.create({
      droneRef: 'alpha',
      title: 'Add feature',
      actor: user,
    });
    assert.equal(request.number, 1);
    assert.deepEqual(request.source, {
      checkout: { runtime: 'container', droneId: 'alpha', path: f.alpha },
      branch: 'feature',
    });
    assert.deepEqual(request.destination, { location: { kind: 'origin' }, branch: 'main', createFrom: null });
    assert.equal(request.sourceHeadSha, head);
    assert.equal(request.lineStats?.files, 1);
    const merge = request.landingOptions.find((option) => option.method === 'merge');
    assert.equal(merge?.allowed, false);
    assert.match(merge?.reason ?? '', /disabled for main/);
    await assert.rejects(
      f.service.land(1, { method: 'merge', actor: user }),
      (error: any) => error.code === 'direct_merge_protected_branch',
    );
    const changes = await f.service.changes(1);
    assert.deepEqual(
      changes.entries.map((entry) => [entry.path, entry.statusType]),
      [['src/feature.txt', 'added']],
    );
  } finally {
    await f.close();
  }
});

test('commit lands into a local-only branch inside another container and merges the CR', async () => {
  const f = await fixture();
  try {
    await git(f.beta, 'checkout', '-q', '-b', 'integration', 'origin/main');
    const integrationBefore = await commitFile(f.beta, 'notes.txt', 'beta notes\n');
    await fs.writeFile(path.join(f.beta, 'scratch.txt'), 'untracked work in progress\n');
    await featureInAlpha(f);
    const created = await f.service.create({
      droneRef: 'alpha',
      title: 'Feature for integration',
      destinationBranch: 'integration',
      destinationLocation: `drone:beta:${f.beta}`,
      actor: user,
    });
    assert.equal(created.destinationSha, integrationBefore);
    const landed = await f.service.land(created.number, { method: 'commit', actor: user, message: 'Feature (CR #1)' });
    assert.equal(landed.request.status, 'merged');
    assert.equal(landed.landing.method, 'commit');
    assert.equal(landed.landing.completesRequest, true);
    const integrationAfter = await git(f.beta, 'rev-parse', 'integration');
    assert.equal(landed.landing.afterSha, integrationAfter);
    assert.equal(await git(f.beta, 'rev-parse', `${integrationAfter}^`), integrationBefore);
    assert.equal(await git(f.beta, 'log', '-1', '--format=%an'), 'Beta Agent');
    assert.equal(await fs.readFile(path.join(f.beta, 'src/feature.txt'), 'utf8'), 'feature from feature\n');
    assert.equal(await fs.readFile(path.join(f.beta, 'scratch.txt'), 'utf8'), 'untracked work in progress\n');
    assert.deepEqual(landed.landing.detail.changedFiles, ['src/feature.txt']);
  } finally {
    await f.close();
  }
});

test('commit into a branch that is not checked out moves only that ref', async () => {
  const f = await fixture();
  try {
    await git(f.beta, 'branch', 'parked', 'origin/main');
    await featureInAlpha(f);
    await f.service.create({
      droneRef: 'alpha',
      title: 'Parked',
      destinationBranch: 'parked',
      destinationLocation: `drone:beta:${f.beta}`,
      actor: user,
    });
    const beforeHead = await git(f.beta, 'rev-parse', 'HEAD');
    const landed = await f.service.land(1, { method: 'commit', actor: user });
    assert.equal(await git(f.beta, 'rev-parse', 'parked'), landed.landing.afterSha);
    assert.equal(await git(f.beta, 'rev-parse', 'HEAD'), beforeHead);
  } finally {
    await f.close();
  }
});

test('stage puts only the CR into a dirty host checkout and leaves the CR open', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Stage me', actor: user });
    await fs.writeFile(path.join(f.host, 'README.md'), 'local edit\n');
    await fs.writeFile(path.join(f.host, 'todo.md'), 'untracked\n');
    const headBefore = await git(f.host, 'rev-parse', 'HEAD');
    const staged = await f.service.land(1, { method: 'stage', checkout: `host:${f.host}`, actor: user });
    assert.equal(staged.request.status, 'open');
    assert.equal(staged.matchesReviewedDestination, true);
    assert.deepEqual(staged.landing.detail.stagedFiles, ['src/feature.txt']);
    assert.equal(await git(f.host, 'rev-parse', 'HEAD'), headBefore);
    assert.equal(await git(f.host, 'diff', '--cached', '--name-only'), 'src/feature.txt');
    assert.equal(await fs.readFile(path.join(f.host, 'README.md'), 'utf8'), 'local edit\n');
    assert.equal(await fs.readFile(path.join(f.host, 'todo.md'), 'utf8'), 'untracked\n');
  } finally {
    await f.close();
  }
});

test('stage refuses local changes on a file the CR touches and changes nothing', async () => {
  const f = await fixture();
  try {
    await git(f.alpha, 'checkout', '-q', '-b', 'feature', 'origin/main');
    await commitFile(f.alpha, 'src/app.txt', 'one\nTWO\nthree\n');
    await f.service.create({ droneRef: 'alpha', title: 'Touch app', actor: user });
    await fs.writeFile(path.join(f.host, 'src/app.txt'), 'one\ntwo\nthree\nlocal\n');
    await assert.rejects(
      f.service.land(1, { method: 'stage', checkout: `host:${f.host}`, actor: user }),
      (error: any) => error.code === 'checkout_conflicts_local_changes',
    );
    assert.equal(await git(f.host, 'diff', '--cached', '--name-only'), '');
    assert.equal(await fs.readFile(path.join(f.host, 'src/app.txt'), 'utf8'), 'one\ntwo\nthree\nlocal\n');
  } finally {
    await f.close();
  }
});

test('merge to an unprotected origin branch needs the gate, then fast-forwards origin', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Dev feature', destinationBranch: 'dev', actor: user });
    const devBefore = await git(f.origin, 'rev-parse', 'dev');
    await assert.rejects(
      f.service.land(1, { method: 'merge', actor: user }),
      (error: any) => error.code === 'direct_merge_gate_closed',
    );
    const policy = await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    assert.equal(policy.gate.state, 'risk-accepted');
    assert.deepEqual(policy.protectedOriginBranches, ['main']);
    const merged = await f.service.land(1, { method: 'merge', actor: user, message: 'Dev feature' });
    assert.equal(merged.request.status, 'merged');
    const devAfter = await git(f.origin, 'rev-parse', 'dev');
    assert.equal(merged.landing.afterSha, devAfter);
    assert.equal(await git(f.origin, 'rev-parse', `${devAfter}^`), devBefore);
    assert.equal(await git(f.origin, 'log', '-1', '--format=%an %s', 'dev'), 'Host User Dev feature');
    // Changing the protected list resets the accepted risk.
    const reset = await f.service.updatePolicy({ droneId: 'alpha' }, { protectedOriginBranches: ['main', 'release'] });
    assert.equal(reset.acceptRisk, false);
    assert.equal(reset.gate.state, 'closed');
  } finally {
    await f.close();
  }
});

test('review pins reject a merge after the destination moved', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    const request = await f.service.create({ droneRef: 'alpha', title: 'Pinned', destinationBranch: 'dev', actor: user });
    await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    const pins = { revision: 1, destinationSha: request.destinationSha!, candidateTreeSha: '0'.repeat(40) };
    await git(f.host, 'checkout', '-q', '-b', 'dev', 'origin/dev');
    await commitFile(f.host, 'other.txt', 'someone else\n');
    await git(f.host, 'push', '-q', 'origin', 'dev');
    await assert.rejects(
      f.service.land(1, { method: 'merge', actor: user, pins }),
      (error: any) => error.code === 'review_candidate_outdated',
    );
    assert.equal((await f.service.get(1)).status, 'open');
  } finally {
    await f.close();
  }
});

test('a change pushed to the destination outside DroneHub completes the request; unrelated pushes do not', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Pushed by hand', destinationBranch: 'dev', actor: user });
    await git(f.host, 'checkout', '-q', '-b', 'dev', 'origin/dev');
    await commitFile(f.host, 'other.txt', 'someone else\n');
    await git(f.host, 'push', '-q', 'origin', 'dev');
    await f.service.refreshAssessment(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await f.service.get(1)).status, 'open', 'an unrelated push leaves it open');

    // The same change, committed locally and pushed by hand.
    await commitFile(f.host, 'src/feature.txt', 'feature from feature\n', 'Pushed by hand (CR #1)');
    const pushed = await git(f.host, 'rev-parse', 'HEAD');
    await git(f.host, 'push', '-q', 'origin', 'dev');
    await f.service.refreshAssessment(1);
    let view = await f.service.get(1);
    for (let i = 0; i < 50 && view.status === 'open'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      view = await f.service.get(1);
    }
    assert.equal(view.status, 'merged');
    assert.equal(view.mergeCommitSha, pushed.trim());
    const landing = view.landings.at(-1)!;
    assert.equal(landing.detail.outside, 'detected');
    assert.equal(landing.completesRequest, true);
    assert.equal(landing.actor.kind, 'system');
  } finally {
    await f.close();
  }
});

test('the background destination check reads origin again and completes requests already there', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Pushed by hand', destinationBranch: 'dev', actor: user });
    await f.service.checkDestinationsLanded();
    assert.equal((await f.service.get(1)).status, 'open', 'nothing landed yet');
    await git(f.host, 'checkout', '-q', '-b', 'dev', 'origin/dev');
    await commitFile(f.host, 'src/feature.txt', 'feature from feature\n', 'Pushed by hand (CR #1)');
    await git(f.host, 'push', '-q', 'origin', 'dev');
    // No refresh in between: the check reads origin itself.
    await f.service.checkDestinationsLanded();
    const view = await f.service.get(1);
    assert.equal(view.status, 'merged');
    assert.equal(view.landings.at(-1)!.detail.outside, 'detected');
  } finally {
    await f.close();
  }
});

test('mark as merged completes an open request with the destination tip, once', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    const request = await f.service.create({ droneRef: 'alpha', title: 'Landed elsewhere', destinationBranch: 'dev', actor: user });
    const marked = await f.service.markMerged(1, user);
    assert.equal(marked.status, 'merged');
    assert.equal(marked.mergeCommitSha, request.destinationSha);
    assert.equal(marked.landings.at(-1)!.detail.outside, 'marked');
    assert.equal(marked.mergedBy?.kind, user.kind);
    await assert.rejects(f.service.markMerged(1, user), /is merged/);
  } finally {
    await f.close();
  }
});

test('a stopped destination drone keeps the last known tip; agents get checkout_unavailable, users can start it', async () => {
  const f = await fixture();
  try {
    await git(f.beta, 'checkout', '-q', '-b', 'integration', 'origin/main');
    await featureInAlpha(f);
    await f.service.create({
      droneRef: 'alpha',
      title: 'Wait for beta',
      destinationBranch: 'integration',
      destinationLocation: `drone:beta:${f.beta}`,
      actor: user,
    });
    f.stopped.add('beta');
    const view = await f.service.get(1, { refresh: true });
    assert.ok(view.destinationAsOf);
    assert.equal(view.destinationExists, true);
    f.chatWrites.add('beta');
    await assert.rejects(
      f.service.land(1, {
        method: 'commit',
        actor: chatActor,
        chat: { droneId: 'alpha', chatName: 'default' },
        startDrone: true,
      }),
      (error: any) => error.code === 'checkout_unavailable',
    );
    assert.ok(f.stopped.has('beta'));
    const landed = await f.service.land(1, { method: 'commit', actor: user, startDrone: true });
    assert.equal(landed.request.status, 'merged');
  } finally {
    await f.close();
  }
});

test('agents need write access to the checkout they land in', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Agent stage', actor: chatActor });
    const input = {
      method: 'stage' as const,
      checkout: `host:${f.host}`,
      actor: chatActor,
      chat: { droneId: 'alpha', chatName: 'default' },
    };
    await assert.rejects(f.service.land(1, input), (error: any) => error.code === 'checkout_write_denied');
    f.chatWrites.add('host');
    const staged = await f.service.land(1, input);
    assert.deepEqual(staged.landing.detail.stagedFiles, ['src/feature.txt']);
  } finally {
    await f.close();
  }
});

test('edits and the close are kept for the timeline, with who made them; a refresh alone records nothing', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Evolving', actor: user });
    await commitFile(f.alpha, 'src/feature.txt', 'feature v2\n');
    await f.service.update(1, { refreshSnapshot: true, actor: chatActor });
    assert.deepEqual(f.service.activity(1), []);

    await f.service.update(1, { title: 'Evolved', description: 'Now with notes', actor: chatActor });
    await f.service.update(1, { title: 'Evolved', destinationBranch: 'dev', actor: user });
    await f.service.close(1, user);

    const activity = f.service.activity(1);
    assert.deepEqual(
      activity.map((item) => [item.kind, item.actor?.label, item.changes]),
      [
        ['edited', 'alpha/default', { title: { from: 'Evolving', to: 'Evolved' }, description: true }],
        ['edited', 'Tester', { destination: { from: 'main @ origin', to: 'dev @ origin' } }],
        ['closed', 'Tester', {}],
      ],
    );
  } finally {
    await f.close();
  }
});

test('after a refresh the request is not ahead of its source, and refreshing again without new commits adds no revision', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Evolving', actor: user });
    // Reading the source tip remembers it: this is the reading that went stale.
    assert.equal((await f.service.get(1, { refresh: true })).sourceAhead, false);
    await commitFile(f.alpha, 'src/feature.txt', 'feature v2\n');

    const refreshed = await f.service.update(1, { refreshSnapshot: true, actor: user });
    assert.equal(refreshed.revision, 2);
    // The remembered tip is revision 1's head, which revision 2 contains: nothing new.
    assert.equal(refreshed.sourceAhead, false);
    assert.equal((await f.service.get(1)).sourceAhead, false);

    const again = await f.service.update(1, { refreshSnapshot: true, actor: user });
    assert.equal(again.revision, 2);
    assert.equal((await f.service.revisions(1)).length, 2);

    await commitFile(f.alpha, 'src/feature.txt', 'feature v3\n');
    assert.equal((await f.service.get(1, { refresh: true })).sourceAhead, true);
  } finally {
    await f.close();
  }
});

test('the view lists the new commits on the source; Follow branch adds a burst of them as one revision, and pauses when it cannot', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Followed', actor: user });
    await commitFile(f.alpha, 'src/feature.txt', 'feature v2\n');
    const ahead = await f.service.get(1, { refresh: true });
    assert.equal(ahead.sourceAhead, true);
    assert.equal(ahead.sourceTipFresh, true);
    assert.equal(ahead.sourceNewCommits.length, 1);

    await f.service.setFollowSource(1, true, user);
    assert.deepEqual((await f.service.get(1)).followSource, { enabled: true, pausedReason: null });
    // The first pass only notes the new tip; another commit before the next pass starts the wait again.
    await f.service.followSources(0);
    await commitFile(f.alpha, 'src/feature.txt', 'feature v3\n');
    await f.service.followSources(0);
    assert.equal((await f.service.get(1)).revision, 1);
    await f.service.followSources(0);
    const followed = await f.service.get(1);
    assert.equal(followed.revision, 2);
    assert.equal(followed.sourceAhead, false);
    const revisions = await f.service.revisions(1);
    assert.equal(revisions[0]!.createdBy.label, 'Follow branch');
    assert.equal(revisions[0]!.commits.length, 3);

    // A source checkout on another branch can't be followed: it pauses with the reason, once.
    await commitFile(f.alpha, 'src/feature.txt', 'feature v4\n');
    await git(f.alpha, 'checkout', '-q', '-b', 'elsewhere');
    await f.service.followSources(0);
    await f.service.followSources(0);
    const paused = await f.service.get(1);
    assert.equal(paused.revision, 2);
    assert.match(paused.followSource.pausedReason ?? '', /switched from feature to elsewhere/);

    assert.deepEqual(
      f.service.activity(1).map((item) => item.changes),
      [{ followSource: true }],
    );
  } finally {
    await f.close();
  }
});

test('refresh, retarget and a switched source', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Evolving', actor: user });
    await commitFile(f.alpha, 'src/feature.txt', 'feature v2\n');
    const refreshed = await f.service.update(1, { refreshSnapshot: true, actor: user });
    assert.equal(refreshed.revision, 2);
    const retargeted = await f.service.update(1, { destinationBranch: 'dev', actor: user });
    assert.equal(retargeted.revision, 3);
    const revisions = await f.service.revisions(1);
    assert.deepEqual(
      revisions.map((revision) => revision.origin.kind),
      ['retarget', 'checkout', 'checkout'],
    );
    assert.equal(revisions[0]!.commits.length, 2);
    await git(f.alpha, 'checkout', '-q', '-b', 'elsewhere', 'origin/main');
    await assert.rejects(
      f.service.update(1, { refreshSnapshot: true, actor: user }),
      (error: any) => error.code === 'source_switched',
    );
    await fs.writeFile(path.join(f.alpha, 'dirty.txt'), 'x');
    await git(f.alpha, 'checkout', '-q', 'feature');
    await assert.rejects(
      f.service.update(1, { refreshSnapshot: true, actor: user }),
      (error: any) => error.code === 'source_dirty',
    );
  } finally {
    await f.close();
  }
});

test('a revert CR undoes a merged CR on top of later work', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'To revert', destinationBranch: 'dev', actor: user });
    await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    await f.service.land(1, { method: 'merge', actor: user });
    await git(f.host, 'fetch', '-q', 'origin');
    await git(f.host, 'checkout', '-q', '-b', 'dev', 'origin/dev');
    await commitFile(f.host, 'later.txt', 'later work\n');
    await git(f.host, 'push', '-q', 'origin', 'dev');
    const revert = await f.service.createRevert(1, user);
    assert.equal(revert.number, 2);
    assert.equal(revert.source, null);
    assert.match(revert.title, /^Revert CR #1/);
    await f.service.land(2, { method: 'merge', actor: user });
    const tree = await git(f.origin, 'ls-tree', '-r', '--name-only', 'dev');
    assert.ok(!tree.split('\n').includes('src/feature.txt'));
    assert.ok(tree.split('\n').includes('later.txt'));
  } finally {
    await f.close();
  }
});

test('lists checkouts of the repository across the host and drones', async () => {
  const f = await fixture();
  try {
    await git(f.host, 'worktree', 'add', '-q', path.join(f.root, 'host-wt'), '-b', 'wt-branch');
    f.stopped.add('beta');
    const checkouts = await f.service.checkoutsForDrone('alpha');
    const byId = new Map(checkouts.map((checkout) => [checkout.id, checkout]));
    assert.equal(byId.get(`host:${f.host}`)?.isMainCheckout, true);
    assert.equal(byId.get(`host:${path.join(f.root, 'host-wt')}`)?.branch, 'wt-branch');
    assert.equal(byId.get(`drone:alpha:${f.alpha}`)?.available, true);
    assert.equal(byId.get(`drone:beta:${f.beta}`)?.available, false);
  } finally {
    await f.close();
  }
});

test('recovery finishes a merge whose push landed before the Hub stopped', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Recover me', destinationBranch: 'dev', actor: user });
    await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    const merged = await f.service.land(1, { method: 'merge', actor: user });
    const record = f.repository.getByNumber(1)!;
    await f.repository.updateLanding(merged.landing.id, { status: 'prepared', updatedAt: new Date().toISOString() }, {
      status: 'open',
      mergedAt: null,
      mergedBy: null,
      mergeCommitSha: null,
      updatedAt: new Date().toISOString(),
    });
    assert.equal(f.repository.get(record.id)!.status, 'open');
    await f.service.recover();
    assert.equal(f.repository.getLanding(merged.landing.id)!.status, 'done');
    assert.equal(f.repository.get(record.id)!.status, 'merged');
  } finally {
    await f.close();
  }
});

test('recovery fails a merge that never reached origin, without pushing', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Not pushed', destinationBranch: 'dev', actor: user });
    const devBefore = await git(f.origin, 'rev-parse', 'dev');
    const record = f.repository.getByNumber(1)!;
    const now = new Date().toISOString();
    await f.repository.insertLanding({
      id: 'landing-unpushed',
      requestId: record.id,
      requestNumber: 1,
      revision: 1,
      method: 'merge',
      location: { kind: 'origin' },
      branch: 'dev',
      beforeSha: devBefore,
      afterSha: (await f.service.get(1)).sourceHeadSha,
      candidateTreeSha: null,
      status: 'prepared',
      completesRequest: true,
      actor: user,
      message: null,
      error: null,
      detail: {},
      createdAt: now,
      updatedAt: now,
    });
    await f.service.recover();
    assert.equal(f.repository.getLanding('landing-unpushed')!.status, 'failed');
    assert.equal(f.repository.get(record.id)!.status, 'open');
    assert.equal(await git(f.origin, 'rev-parse', 'dev'), devBefore);
  } finally {
    await f.close();
  }
});

test('a review workspace in a container can publish fixes as a new revision', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Reviewed', actor: user });
    const workspace = await f.service.prepareReviewWorkspace({ requestNumber: 1, reviewerDroneRef: 'beta' });
    assert.equal(await fs.readFile(path.join(workspace.path, 'src/feature.txt'), 'utf8'), 'feature from feature\n');
    const again = await f.service.prepareReviewWorkspace({ requestNumber: 1, reviewerDroneRef: 'beta' });
    assert.equal(again.reused, true);
    await identity(workspace.path, 'Reviewer');
    await commitFile(workspace.path, 'src/feature.txt', 'reviewed feature\n', 'review fix');
    const updated = await f.service.updateFromReviewWorkspace({
      requestNumber: 1,
      workspaceId: workspace.workspaceId,
      reviewerDroneRef: 'beta',
      actor: user,
    });
    assert.equal(updated.revision, 2);
    const diff = await f.service.diff(1, 'src/feature.txt');
    assert.match(diff.diff, /\+reviewed feature/);
    const [latest] = await f.service.revisions(1);
    assert.equal(latest!.origin.kind, 'review');
  } finally {
    await f.close();
  }
});

test('an agent drone gets the destination, source and merged branches, and a worktree per chat', async () => {
  const f = await fixture();
  try {
    const sourceHead = await featureInAlpha(f);
    await commitFile(f.alpha, 'src/second.txt', 'second\n', 'second commit');
    await f.service.create({ droneRef: 'alpha', title: 'Agent reviewed', actor: user });
    // The destination moves after the request was made; the agent sees where it is now.
    const destinationNow = await commitFile(f.host, 'docs/later.txt', 'later\n', 'later on main');
    await git(f.host, 'push', '-q', 'origin', 'main');
    const beta = { id: 'beta', runtime: 'container', containerName: 'beta', repo: { dest: f.beta } };

    const first = await f.service.prepareAgentCheckout({
      requestNumber: 1,
      droneId: 'beta',
      drone: beta,
      worktreeName: 'security-1',
    });
    assert.equal(first.path, path.join(path.dirname(f.beta), 'cr-1', 'security-1'));
    assert.equal(first.checkedOut, 'merged');
    assert.equal(await git(f.beta, 'rev-parse', 'cr/1/destination'), destinationNow);
    assert.equal(await git(f.beta, 'rev-parse', 'cr/1/source'), await git(f.alpha, 'rev-parse', 'HEAD'));
    // The source keeps the author's own commits.
    assert.equal(await git(f.beta, 'rev-parse', 'cr/1/source~1'), sourceHead);
    // Merged = the destination with the request squashed on top: one commit, both sides' files.
    assert.equal(await git(f.beta, 'rev-parse', 'cr/1/merged^'), destinationNow);
    assert.equal(await git(first.path, 'rev-parse', 'HEAD'), await git(f.beta, 'rev-parse', 'cr/1/merged'));
    assert.equal(await fs.readFile(path.join(first.path, 'src/second.txt'), 'utf8'), 'second\n');
    assert.equal(await fs.readFile(path.join(first.path, 'docs/later.txt'), 'utf8'), 'later\n');
    assert.equal(await git(f.beta, 'branch', '--show-current'), 'main');

    const second = await f.service.prepareAgentCheckout({
      requestNumber: 1,
      droneId: 'beta',
      drone: beta,
      worktreeName: 'security-2',
    });
    assert.notEqual(second.path, first.path);
    assert.equal(await git(second.path, 'rev-parse', 'HEAD'), await git(first.path, 'rev-parse', 'HEAD'));
  } finally {
    await f.close();
  }
});

test('a conflicting request puts the agent on its source and drops a stale merged branch', async () => {
  const f = await fixture();
  try {
    await git(f.alpha, 'checkout', '-q', '-b', 'feature', 'origin/main');
    await commitFile(f.alpha, 'src/app.txt', 'one\nTWO from alpha\nthree\n');
    await f.service.create({ droneRef: 'alpha', title: 'Conflicts', actor: user });
    const beta = { id: 'beta', runtime: 'container', containerName: 'beta', repo: { dest: f.beta } };
    await f.service.prepareAgentCheckout({ requestNumber: 1, droneId: 'beta', drone: beta, worktreeName: 'before' });
    assert.ok(await git(f.beta, 'rev-parse', 'cr/1/merged'));

    await commitFile(f.host, 'src/app.txt', 'one\nTWO from main\nthree\n');
    await git(f.host, 'push', '-q', 'origin', 'main');
    const conflicted = await f.service.prepareAgentCheckout({
      requestNumber: 1,
      droneId: 'beta',
      drone: beta,
      worktreeName: 'after',
    });
    assert.equal(conflicted.checkedOut, 'source');
    assert.deepEqual(conflicted.conflictFiles, ['src/app.txt']);
    assert.equal(conflicted.branches.merged, null);
    assert.equal((await run('git', ['-C', f.beta, 'rev-parse', '--verify', '-q', 'cr/1/merged'])).code, 1);
    assert.equal(await git(conflicted.path, 'rev-parse', 'HEAD'), await git(f.beta, 'rev-parse', 'cr/1/source'));
  } finally {
    await f.close();
  }
});

test('the gate opens only when GitHub rules bind the identity DroneHub pushes with', async () => {
  const { database, close } = memoryHubDatabase();
  try {
    const repository = new SqliteChangeRequestRepository(database);
    let currentUserCanBypass = 'always';
    let bypassActors: Array<{ actor_type: string }> = [{ actor_type: 'User' }];
    const policy = new ChangeRequestPolicy({
      repository,
      runHostCommand: run,
      storagePath: (...segments) => path.join(os.tmpdir(), 'unused', ...segments),
      now: () => new Date().toISOString(),
      githubApi: async (apiPath) => {
        if (apiPath.endsWith('/rules/branches/main')) {
          return [
            { type: 'deletion', ruleset_id: 7 },
            { type: 'non_fast_forward', ruleset_id: 7 },
          ];
        }
        if (apiPath.endsWith('/rulesets/7')) {
          return { enforcement: 'active', current_user_can_bypass: currentUserCanBypass, bypass_actors: bypassActors };
        }
        throw new Error(`unexpected ${apiPath}`);
      },
    });
    await repository.updatePolicy('repo-1', { protectedOriginBranches: ['main'] }, new Date().toISOString());
    const store = { repositoryId: 'repo-1', repoRoot: '/repo', path: '/store', originUrl: 'git@github.com:me/app.git' };
    const closed = await policy.gate(store);
    assert.equal(closed.state, 'closed');
    assert.match((closed as any).reasons[0], /DroneHub pushes as you/);
    currentUserCanBypass = 'never';
    await policy.setProtectedBranches(store, ['main']);
    assert.equal((await policy.gate(store)).state, 'verified');
    // With a deploy key, a ruleset that lets deploy keys bypass does not count.
    await repository.updatePolicy(
      'repo-1',
      { deployKey: { privateKeyPath: '/nonexistent', publicKey: 'ssh-ed25519 AAAA test', createdAt: 'now' } },
      new Date().toISOString(),
    );
    bypassActors = [{ actor_type: 'DeployKey' }];
    await policy.setProtectedBranches(store, ['main']);
    assert.equal((await policy.gate(store)).state, 'closed');
    bypassActors = undefined as unknown as Array<{ actor_type: string }>;
    await policy.setProtectedBranches(store, ['main']);
    assert.equal((await policy.gate(store)).state, 'closed', 'a hidden bypass list is not an empty one');
    bypassActors = [];
    await policy.setProtectedBranches(store, ['main']);
    assert.equal((await policy.gate(store)).state, 'verified');
    assert.match((await policy.pushEnv(store)).GIT_SSH_COMMAND ?? '', /IdentitiesOnly=yes/);
  } finally {
    close();
  }
});

test('the landing service has no force-capable push', async () => {
  const source = await fs.readFile(
    path.join(__dirname, '../../src/hub/change-requests/change-request-landing-service.ts'),
    'utf8',
  );
  assert.doesNotMatch(source, /--force|force-with-lease|'\+refs|--delete|--mirror/);
});

test('agents can only capture a source checkout they can read', async () => {
  const f = await fixture();
  try {
    await git(f.beta, 'checkout', '-q', '-b', 'beta-work', 'origin/main');
    await commitFile(f.beta, 'beta.txt', 'beta\n');
    const input = {
      droneRef: 'alpha',
      chatName: 'default',
      title: 'From beta',
      source: `drone:beta:${f.beta}`,
      actor: chatActor,
    };
    await assert.rejects(f.service.create(input), (error: any) => error.code === 'checkout_read_denied');
    f.chatWrites.add('beta');
    const created = await f.service.create(input);
    assert.equal(created.source?.branch, 'beta-work');
  } finally {
    await f.close();
  }
});

test('a container path outside the drone repository is not a checkout of it', async () => {
  const f = await fixture();
  try {
    const other = path.join(f.root, 'containers', 'other');
    await run('git', ['clone', '-q', f.origin, other]);
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Elsewhere', actor: user });
    await assert.rejects(
      f.service.land(1, { method: 'stage', checkout: `drone:alpha:${other}`, actor: user }),
      (error: any) => error.code === 'checkout_repository_mismatch',
    );
  } finally {
    await f.close();
  }
});

test('protected branches default to origin default branch even without origin/HEAD', async () => {
  const f = await fixture();
  try {
    await git(f.host, 'remote', 'set-head', 'origin', '-d');
    const policy = await f.service.policyFor({ droneId: 'alpha' });
    assert.deepEqual(policy.protectedOriginBranches, ['main']);
  } finally {
    await f.close();
  }
});

test('a host checkout named through a symlink still works', async () => {
  const f = await fixture();
  try {
    await featureInAlpha(f);
    await f.service.create({ droneRef: 'alpha', title: 'Symlinked', actor: user });
    const link = path.join(f.root, 'host-link');
    await fs.symlink(f.host, link);
    const staged = await f.service.land(1, { method: 'stage', checkout: `host:${link}`, actor: user });
    assert.deepEqual(staged.landing.detail.stagedFiles, ['src/feature.txt']);
  } finally {
    await f.close();
  }
});

test('comments: anchors, threads that move or go outdated across revisions, and author-only edits', async () => {
  const f = await fixture();
  try {
    await git(f.alpha, 'checkout', '-q', '-b', 'feature', 'origin/main');
    const lines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`);
    await commitFile(f.alpha, 'src/notes.txt', `${lines.join('\n')}\n`);
    await commitFile(f.alpha, 'src/app.txt', 'one\nTWO\nthree\n');
    await f.service.create({ droneRef: 'alpha', title: 'Commented', actor: chatActor });
    const reviewer: ChangeRequestActor = { kind: 'chat', id: 'chat-reviewer', label: 'beta/default' };

    const requestThread = await f.service.addComment(1, { body: 'Looks good overall.' }, reviewer);
    assert.deepEqual(requestThread.thread.anchor, { kind: 'request' });
    const fileThread = await f.service.addComment(1, { body: 'Why this file?', path: 'src/app.txt' }, reviewer);
    assert.equal(fileThread.thread.position.status, 'current');
    const moving = await f.service.addComment(
      1,
      { body: 'Rename line 8.', path: 'src/notes.txt', startLine: 8, endLine: 8 },
      reviewer,
    );
    assert.equal((moving.thread.anchor as any).excerpt, 'line 8');
    const touched = await f.service.addComment(
      1,
      { body: 'Lines 2-3 need work.', path: 'src/notes.txt', startLine: 2, endLine: 3 },
      reviewer,
    );
    await assert.rejects(
      f.service.addComment(1, { body: 'x', path: 'README.md' }, reviewer),
      (error: any) => error.code === 'comment_path_unchanged',
    );
    await assert.rejects(
      f.service.addComment(1, { body: 'x', path: 'src/notes.txt', startLine: 40 }, reviewer),
      (error: any) => error.code === 'comment_line_out_of_range',
    );
    await assert.rejects(
      f.service.addComment(1, { body: 'x', path: 'src/notes.txt', side: 'old', startLine: 1 }, reviewer),
      (error: any) => error.code === 'comment_side_missing',
    );

    const reply = await f.service.addComment(1, { body: 'Done.', replyTo: touched.thread.threadId }, chatActor);
    assert.equal(reply.thread.comments.length, 2);
    // A change request agent's edit is refused once someone answered; anyone else can still edit, and the old text is kept.
    await assert.rejects(
      f.service.editComment(1, touched.thread.threadId, 'Lines 2-4 need work.', reviewer, { refuseAfterReplies: true }),
      (error: any) => error.code === 'comment_has_replies' && /replyTo/.test(error.message),
    );
    await f.service.editComment(1, reply.thread.comments[1]!.id, 'Done, in a later commit.', chatActor, {
      refuseAfterReplies: true,
    });
    await f.service.editComment(1, touched.thread.threadId, 'Lines 2-4 need work.', reviewer);
    assert.deepEqual(
      f.service.commentVersions(1, touched.thread.threadId).map((version) => version.body),
      ['Lines 2-3 need work.', 'Lines 2-4 need work.'],
    );
    await f.service.resolveThread(1, touched.thread.threadId, true, chatActor);
    let view = await f.service.get(1);
    assert.equal(view.openThreadCount, 3);
    assert.equal(view.commentCount, 5);

    // Revision 2 edits line 2 and inserts a line at the top: the 2-3 thread is outdated, line 8 moves to 9.
    const changed = ['inserted', ...lines];
    changed[2] = 'line 2 changed';
    await commitFile(f.alpha, 'src/notes.txt', `${changed.join('\n')}\n`);
    await f.service.update(1, { refreshSnapshot: true, actor: chatActor });
    const threads = await f.service.listComments(1);
    const byId = new Map(threads.map((thread) => [thread.threadId, thread]));
    assert.deepEqual(byId.get(moving.thread.threadId)!.position, { status: 'current', startLine: 9, endLine: 9 });
    assert.deepEqual(byId.get(touched.thread.threadId)!.position, { status: 'outdated', reason: 'lines_changed' });
    assert.equal(byId.get(touched.thread.threadId)!.resolved, true);
    assert.equal(byId.get(fileThread.thread.threadId)!.position.status, 'current');
    // Viewed on revision 1, the thread is where it was written.
    const onFirst = await f.service.listComments(1, { revision: 1 });
    assert.deepEqual(onFirst.find((thread) => thread.threadId === moving.thread.threadId)!.position, {
      status: 'current',
      startLine: 8,
      endLine: 8,
    });
    assert.equal((await f.service.listComments(1, { includeOutdated: false })).length, 3);

    await assert.rejects(
      f.service.editComment(1, moving.thread.threadId, 'hijacked', chatActor),
      (error: any) => error.code === 'comment_not_author',
    );
    await f.service.editComment(1, moving.thread.threadId, 'Rename line 9.', reviewer);
    await f.service.deleteComment(1, requestThread.thread.threadId, reviewer);
    const after = (await f.service.listComments(1)).find((thread) => thread.threadId === requestThread.thread.threadId)!;
    assert.equal(after.comments[0]!.deleted, true);
    assert.equal(after.comments[0]!.body, '');
    view = await f.service.get(1);
    assert.equal(view.commentCount, 4);

    // Closed requests still take comments.
    await f.service.close(1);
    await f.service.addComment(1, { body: 'Post-mortem note.' }, reviewer);
  } finally {
    await f.close();
  }
});

test('images and videos in a revision are served byte for byte for Markdown, and only media', async () => {
  const f = await fixture();
  try {
    await git(f.alpha, 'checkout', '-q', '-b', 'feature', 'origin/main');
    // A PNG signature plus bytes that aren't valid UTF-8, so a text round trip would corrupt them.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
    const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0xff, 0x80]);
    await fs.mkdir(path.join(f.alpha, 'docs'), { recursive: true });
    await fs.writeFile(path.join(f.alpha, 'docs/shot.png'), png);
    await fs.writeFile(path.join(f.alpha, 'docs/demo.mp4'), mp4);
    await git(f.alpha, 'add', 'docs');
    await git(f.alpha, 'commit', '-q', '-m', 'add screenshot and demo');
    await f.service.create({ droneRef: 'alpha', title: 'With media', actor: chatActor });

    const image = await f.service.revisionMedia(1, undefined, './docs/shot.png');
    assert.equal(image.contentType, 'image/png');
    assert.deepEqual(image.bytes, png);
    const video = await f.service.revisionMedia(1, 1, 'docs/demo.mp4');
    assert.equal(video.contentType, 'video/mp4');
    assert.deepEqual(video.bytes, mp4);
    assert.deepEqual((await f.service.revisionMedia(1, 1, 'docs/demo.mp4')).bytes, mp4, 'served again from the cache');
    await assert.rejects(f.service.revisionMedia(1, 1, 'docs/missing.png'), (error: any) => error.code === 'file_not_found');
    await assert.rejects(f.service.revisionMedia(1, 1, 'README.md'), (error: any) => error.code === 'not_media');
    await assert.rejects(f.service.revisionMedia(1, 1, '../secret.png'), /repository-relative path/);
  } finally {
    await f.close();
  }
});

test('byte ranges for video seeking', () => {
  assert.deepEqual(byteRange('bytes=0-', 10), { start: 0, end: 9 });
  assert.deepEqual(byteRange('bytes=2-4', 10), { start: 2, end: 4 });
  assert.deepEqual(byteRange('bytes=5-99', 10), { start: 5, end: 9 });
  assert.deepEqual(byteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.equal(byteRange('bytes=10-', 10), 'unsatisfiable');
  assert.equal(byteRange(undefined, 10), null);
  assert.equal(byteRange('bytes=0-1,4-5', 10), null);
});

/** Stack events queued for a request, as `reason:otherRequest:revision`. */
function stackEvents(f: Fixture, requestNumber: number): string[] {
  return f.database.read((connection) =>
    (
      connection
        .prepare(
          "SELECT payload_json AS payload FROM hub_outbox WHERE topic = 'change-request.events' AND event_type = 'change_request.stack_updated' AND aggregate_id = ? ORDER BY id",
        )
        .all(String(requestNumber)) as Array<{ payload: string }>
    ).map(({ payload }) => {
      const stack = JSON.parse(payload).stack;
      return `${stack.reason}:${stack.otherRequest}:${stack.revision}`;
    }),
  );
}

/**
 * #1 proposes alpha's branch A into dev on origin. #2 proposes beta's branch B,
 * built on A, into A in alpha's checkout.
 */
async function stackOfTwo(f: Fixture): Promise<void> {
  await git(f.alpha, 'checkout', '-q', '-b', 'A', 'origin/dev');
  await commitFile(f.alpha, 'src/a.txt', 'from A\n');
  await f.service.create({ droneRef: 'alpha', title: 'A', destinationBranch: 'dev', actor: user });
  await git(f.beta, 'fetch', '-q', f.alpha, 'A:A');
  await git(f.beta, 'checkout', '-q', '-b', 'B', 'A');
  await commitFile(f.beta, 'src/b.txt', 'from B\n');
  await f.service.create({
    droneRef: 'beta',
    title: 'B',
    destinationBranch: 'A',
    destinationLocation: `drone:alpha:${f.alpha}`,
    actor: user,
  });
}

async function changedPaths(f: Fixture, requestNumber: number): Promise<string[]> {
  return (await f.service.changes(requestNumber)).entries.map((entry) => entry.path);
}

test('stacks: a child shows only its changes, and landing it gives the parent a revision', async () => {
  const f = await fixture();
  try {
    await stackOfTwo(f);
    const parent = await f.service.get(1);
    const child = await f.service.get(2);
    assert.equal(child.stackedOn, 1);
    assert.deepEqual(parent.stackedBelow, [2]);
    assert.equal(parent.stackedOn, null);
    assert.match(parent.landingNotes[0] ?? '', /#2 is stacked on this request/);
    assert.deepEqual(await changedPaths(f, 2), ['src/b.txt']);

    const landed = await f.service.land(2, { method: 'commit', actor: user, message: 'B (CR #2)' });
    assert.equal(landed.request.status, 'merged');
    const refreshed = await f.service.get(1);
    assert.equal(refreshed.revision, 2);
    assert.equal(refreshed.sourceHeadSha, landed.landing.afterSha);
    assert.deepEqual(refreshed.stackedBelow, []);
    assert.equal(refreshed.sourceAhead, false);
    const revisions = await f.service.revisions(1);
    assert.deepEqual(revisions[0]?.origin, { kind: 'stacked_landing', request: 2 });
    assert.deepEqual(await changedPaths(f, 1), ['src/a.txt', 'src/b.txt']);
    assert.deepEqual(stackEvents(f, 1), ['parent_refreshed:2:2']);
    assert.deepEqual(stackEvents(f, 2), []);

    // An ordinary edit is not a stack event.
    await f.service.update(1, { title: 'A and B', actor: user });
    assert.deepEqual(stackEvents(f, 1), ['parent_refreshed:2:2']);
  } finally {
    await f.close();
  }
});

test('stacks: when the parent lands first, the child moves onto its destination and still shows only its changes', async () => {
  const f = await fixture();
  try {
    await stackOfTwo(f);
    await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    const parentLanded = await f.service.land(1, { method: 'merge', actor: user, message: 'A (CR #1)' });
    assert.equal(parentLanded.request.status, 'merged');

    const child = await f.service.get(2, { refresh: true });
    assert.deepEqual(child.destination, { location: { kind: 'origin' }, branch: 'dev', createFrom: null });
    assert.equal(child.revision, 2);
    assert.equal(child.stackedOn, null);
    assert.equal(child.conflicted, false);
    assert.deepEqual(await changedPaths(f, 2), ['src/b.txt']);
    const revisions = await f.service.revisions(2);
    assert.deepEqual(revisions[0]?.origin, { kind: 'restacked', onto: 1 });
    assert.deepEqual(revisions[0]?.commits.map((commit) => commit.subject), ['edit src/b.txt']);
    assert.deepEqual(stackEvents(f, 2), ['restacked:1:2']);

    const childLanded = await f.service.land(2, { method: 'merge', actor: user, message: 'B (CR #2)' });
    assert.equal(childLanded.request.status, 'merged');
    const dev = childLanded.landing.afterSha!;
    assert.equal(await git(f.origin, 'show', `${dev}:src/a.txt`), 'from A');
    assert.equal(await git(f.origin, 'show', `${dev}:src/b.txt`), 'from B');
    assert.equal(await git(f.origin, 'rev-parse', `${dev}^`), parentLanded.landing.afterSha);
  } finally {
    await f.close();
  }
});

test('stacks: a restacked child that conflicts with the new destination shows as conflicted', async () => {
  const f = await fixture();
  try {
    await stackOfTwo(f);
    await git(f.host, 'checkout', '-q', '-b', 'dev', 'origin/dev');
    await commitFile(f.host, 'src/b.txt', 'someone else\n');
    await git(f.host, 'push', '-q', 'origin', 'dev');
    await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    await f.service.land(1, { method: 'merge', actor: user });
    const child = await f.service.get(2, { refresh: true });
    assert.equal(child.destination.branch, 'dev');
    assert.equal(child.conflicted, true);
    assert.deepEqual(child.conflictFiles, ['src/b.txt']);
    assert.deepEqual(await changedPaths(f, 2), ['src/b.txt']);
  } finally {
    await f.close();
  }
});

test('stacks: three levels; landing the middle one updates the bottom and moves the top', async () => {
  const f = await fixture();
  try {
    await stackOfTwo(f);
    await git(f.host, 'fetch', '-q', f.beta, 'B:B');
    await git(f.host, 'checkout', '-q', '-b', 'C', 'B');
    await commitFile(f.host, 'src/c.txt', 'from C\n');
    const root = await f.service.create({
      droneRef: 'alpha',
      title: 'C',
      source: `host:${f.host}`,
      destinationBranch: 'B',
      destinationLocation: `drone:beta:${f.beta}`,
      actor: user,
    });
    assert.equal(root.number, 3);
    assert.equal(root.stackedOn, 2);
    assert.deepEqual((await f.service.get(2)).stackedBelow, [3]);

    await f.service.land(2, { method: 'commit', actor: user });
    assert.equal((await f.service.get(1)).revision, 2);
    const top = await f.service.get(3);
    assert.deepEqual(top.destination, {
      location: { kind: 'checkout', checkout: { runtime: 'container', droneId: 'alpha', path: f.alpha } },
      branch: 'A',
      createFrom: null,
    });
    assert.equal(top.stackedOn, 1);
    assert.deepEqual(await changedPaths(f, 3), ['src/c.txt']);
    assert.deepEqual((await f.service.get(1)).stackedBelow, [3]);
  } finally {
    await f.close();
  }
});

test('stacks: a child on the origin branch the parent tracks is stacked, and only marks the parent ahead', async () => {
  const f = await fixture();
  try {
    await git(f.alpha, 'checkout', '-q', '-b', 'A', 'origin/dev');
    await commitFile(f.alpha, 'src/a.txt', 'from A\n');
    await git(f.alpha, 'push', '-q', '-u', 'origin', 'A');
    await f.service.create({ droneRef: 'alpha', title: 'A', destinationBranch: 'dev', actor: user });
    await git(f.beta, 'fetch', '-q', 'origin');
    await git(f.beta, 'checkout', '-q', '-b', 'B', 'origin/A');
    await commitFile(f.beta, 'src/b.txt', 'from B\n');
    await f.service.create({ droneRef: 'beta', title: 'B', destinationBranch: 'A', actor: user });
    assert.equal((await f.service.get(2)).stackedOn, 1);
    assert.deepEqual((await f.service.get(1)).stackedBelow, [2]);

    await f.service.updatePolicy({ droneId: 'alpha' }, { acceptRisk: true });
    await f.service.land(2, { method: 'merge', actor: user });
    const parent = await f.service.get(1, { refresh: true });
    assert.equal(parent.revision, 1);
    assert.equal(parent.sourceAhead, false, 'the checkout has not pulled yet');
    assert.deepEqual(stackEvents(f, 1), []);
    await git(f.alpha, 'pull', '-q', '--ff-only');
    assert.equal((await f.service.get(1, { refresh: true })).sourceAhead, true);
  } finally {
    await f.close();
  }
});

test('stacks: a branch that does not track origin is not stacked under a request targeting that origin branch', async () => {
  const f = await fixture();
  try {
    await git(f.alpha, 'checkout', '-q', '-b', 'A', 'origin/dev');
    await commitFile(f.alpha, 'src/a.txt', 'from A\n');
    await git(f.alpha, 'push', '-q', 'origin', 'A');
    await f.service.create({ droneRef: 'alpha', title: 'A', destinationBranch: 'dev', actor: user });
    await git(f.beta, 'fetch', '-q', 'origin');
    await git(f.beta, 'checkout', '-q', '-b', 'B', 'origin/A');
    await commitFile(f.beta, 'src/b.txt', 'from B\n');
    await f.service.create({ droneRef: 'beta', title: 'B', destinationBranch: 'A', actor: user });
    assert.equal((await f.service.get(2)).stackedOn, null);
  } finally {
    await f.close();
  }
});

test('stacks: commits made outside the Hub only mark the source ahead; closing a parent leaves the child a notice', async () => {
  const f = await fixture();
  try {
    await stackOfTwo(f);
    await commitFile(f.alpha, 'src/a.txt', 'from A, edited by hand\n');
    const parent = await f.service.get(1, { refresh: true });
    assert.equal(parent.sourceAhead, true);
    assert.equal(parent.revision, 1);
    await f.service.update(1, { refreshSnapshot: true, actor: user });
    assert.equal((await f.service.get(1)).sourceAhead, false);

    await f.service.close(1);
    const child = await f.service.get(2);
    assert.equal(child.stackedOn, null);
    assert.equal(child.stackedOnClosed, 1);
    assert.equal(child.destination.branch, 'A');
  } finally {
    await f.close();
  }
});
