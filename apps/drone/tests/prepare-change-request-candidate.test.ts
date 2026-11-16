import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { prepareChangeRequestCandidate } from '../src/hub/change-requests/prepare-change-request-candidate';
import { git, runCommand as run } from './helpers/change-request-test-support';

describe('prepareChangeRequestCandidate', () => {
  test('computes an exact tree without creating a worktree', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'drone-cr-candidate-test-'));
    try {
      await run('git', ['init', '-b', 'main', tempRoot]);
      await git(tempRoot, ['config', 'user.name', 'Test User']);
      await git(tempRoot, ['config', 'user.email', 'test@example.test']);
      await fs.writeFile(path.join(tempRoot, 'README.md'), 'base\n');
      await git(tempRoot, ['add', 'README.md']);
      await git(tempRoot, ['commit', '-m', 'base']);
      const baseSha = await git(tempRoot, ['rev-parse', 'HEAD']);

      await git(tempRoot, ['checkout', '-b', 'feature']);
      await fs.writeFile(path.join(tempRoot, 'feature.txt'), 'candidate\n');
      await git(tempRoot, ['add', 'feature.txt']);
      await git(tempRoot, ['commit', '-m', 'feature']);
      const snapshotSha = await git(tempRoot, ['rev-parse', 'HEAD']);
      await git(tempRoot, ['checkout', 'main']);

      const candidate = await prepareChangeRequestCandidate(run, {
        gitRoot: tempRoot,
        baseSha,
        revisionBaseSha: baseSha,
        snapshotRef: snapshotSha,
      });

      expect(candidate).toMatchObject({ status: 'ready', baseSha, changed: true });
      if (candidate.status !== 'ready') throw new Error('expected a ready candidate');
      expect(await git(tempRoot, ['show', `${candidate.candidateTreeSha}:feature.txt`])).toBe(
        'candidate',
      );

      await fs.writeFile(path.join(tempRoot, 'feature.txt'), 'candidate\n');
      await git(tempRoot, ['add', 'feature.txt']);
      await git(tempRoot, ['commit', '-m', 'equivalent destination change']);
      const destinationSha = await git(tempRoot, ['rev-parse', 'HEAD']);
      await expect(
        prepareChangeRequestCandidate(run, {
          gitRoot: tempRoot,
          baseSha: destinationSha,
          revisionBaseSha: baseSha,
          snapshotRef: snapshotSha,
        }),
      ).resolves.toMatchObject({ status: 'ready', baseSha: destinationSha, changed: false });
      expect(
        (await git(tempRoot, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm),
      ).toHaveLength(1);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  test('separates merge conflicts from operational Git failures', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'drone-cr-conflict-test-'));
    const conflictPath = 'shared file.txt';
    try {
      await run('git', ['init', '-b', 'main', tempRoot]);
      await git(tempRoot, ['config', 'user.name', 'Test User']);
      await git(tempRoot, ['config', 'user.email', 'test@example.test']);
      await fs.writeFile(path.join(tempRoot, conflictPath), 'base\n');
      await git(tempRoot, ['add', conflictPath]);
      await git(tempRoot, ['commit', '-m', 'base']);
      const baseSha = await git(tempRoot, ['rev-parse', 'HEAD']);

      await git(tempRoot, ['checkout', '-b', 'feature']);
      await fs.writeFile(path.join(tempRoot, conflictPath), 'feature\n');
      await git(tempRoot, ['commit', '-am', 'feature']);
      const snapshotSha = await git(tempRoot, ['rev-parse', 'HEAD']);
      await git(tempRoot, ['checkout', 'main']);
      await fs.writeFile(path.join(tempRoot, conflictPath), 'destination\n');
      await git(tempRoot, ['commit', '-am', 'destination']);
      const destinationSha = await git(tempRoot, ['rev-parse', 'HEAD']);

      await expect(
        prepareChangeRequestCandidate(run, {
          gitRoot: tempRoot,
          baseSha: destinationSha,
          revisionBaseSha: baseSha,
          snapshotRef: snapshotSha,
        }),
      ).resolves.toEqual({
        status: 'conflicted',
        baseSha: destinationSha,
        conflictFiles: [conflictPath],
      });
      await expect(
        prepareChangeRequestCandidate(run, {
          gitRoot: tempRoot,
          baseSha,
          revisionBaseSha: baseSha,
          snapshotRef: 'refs/does-not-exist',
        }),
      ).rejects.toMatchObject({ code: 'git_failed' });
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  test('applies only the reviewed diff after the destination dropped the revision base', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'drone-cr-reset-test-'));
    try {
      await run('git', ['init', '-b', 'main', tempRoot]);
      await git(tempRoot, ['config', 'user.name', 'Test User']);
      await git(tempRoot, ['config', 'user.email', 'test@example.test']);
      await fs.writeFile(path.join(tempRoot, 'app.txt'), 'app\n');
      await git(tempRoot, ['add', 'app.txt']);
      await git(tempRoot, ['commit', '-m', 'base']);
      const beforeOtherSha = await git(tempRoot, ['rev-parse', 'HEAD']);

      // Another request lands on main, and this request is built on top of it.
      await fs.writeFile(path.join(tempRoot, 'other.txt'), 'other request\n');
      await git(tempRoot, ['add', 'other.txt']);
      await git(tempRoot, ['commit', '-m', 'other request']);
      const revisionBaseSha = await git(tempRoot, ['rev-parse', 'HEAD']);
      await fs.writeFile(path.join(tempRoot, 'app.txt'), 'app, reviewed change\n');
      await git(tempRoot, ['commit', '-am', 'reviewed change']);
      const snapshotSha = await git(tempRoot, ['rev-parse', 'HEAD']);

      // main is reset to before the other request and moves on.
      await git(tempRoot, ['reset', '--hard', beforeOtherSha]);
      await fs.writeFile(path.join(tempRoot, 'later.txt'), 'later\n');
      await git(tempRoot, ['add', 'later.txt']);
      await git(tempRoot, ['commit', '-m', 'later']);
      const destinationSha = await git(tempRoot, ['rev-parse', 'HEAD']);

      const candidate = await prepareChangeRequestCandidate(run, {
        gitRoot: tempRoot,
        baseSha: destinationSha,
        revisionBaseSha,
        snapshotRef: snapshotSha,
      });
      if (candidate.status !== 'ready') throw new Error('expected a ready candidate');
      const changed = (
        await git(tempRoot, ['diff', '--name-only', destinationSha, candidate.candidateTreeSha])
      ).split('\n');
      expect(changed).toEqual(['app.txt']);
      expect(await git(tempRoot, ['show', `${candidate.candidateTreeSha}:app.txt`])).toBe(
        'app, reviewed change',
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
