import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { watchWorkspaceFiles, type WorkspaceFileChange } from '../../src/workspace-file-watch';
import {
  compileGlob,
  matchingWorkspaceChanges,
  normalizeWorkspacePathPatterns,
} from '../../src/hub/subscriptions/workspace-file-subscription';

function watchFolder(root: string) {
  const reports: WorkspaceFileChange[][] = [];
  let live = false;
  const stop = watchWorkspaceFiles(root, {
    onChanges: (changes) => reports.push(changes),
    onLive: (value) => {
      live = value;
    },
  });
  const until = async (done: () => boolean, what: string) => {
    const deadline = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; reports: ${JSON.stringify(reports)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const reported = () => reports.flat();
  return {
    stop,
    reports,
    reported,
    waitLive: () => until(() => live, 'the watch to be live'),
    waitFor: (wanted: string) => until(() => reported().some((change) => change.path === wanted), wanted),
  };
}

function tempFolder(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'workspace-watch-'));
}

test('reports changed, added and removed files of a plain folder, relative to it', async () => {
  const root = tempFolder();
  mkdirSync(path.join(root, 'docs'));
  writeFileSync(path.join(root, 'docs', 'plan.md'), 'one');
  writeFileSync(path.join(root, 'old.txt'), 'old');
  mkdirSync(path.join(root, 'node_modules'));
  const watch = watchFolder(root);
  try {
    await watch.waitLive();
    writeFileSync(path.join(root, 'docs', 'plan.md'), 'two');
    unlinkSync(path.join(root, 'old.txt'));
    writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'ignored');
    await watch.waitFor('docs/plan.md');
    await watch.waitFor('old.txt');
    assert.deepEqual(watch.reported().find((change) => change.path === 'old.txt'), { path: 'old.txt', removed: true });
    assert.deepEqual(watch.reported().find((change) => change.path === 'docs/plan.md'), { path: 'docs/plan.md' });

    // A new folder's files are found by the rescan that starts watching it.
    mkdirSync(path.join(root, 'notes'));
    writeFileSync(path.join(root, 'notes', 'idea.md'), 'new');
    await watch.waitFor('notes/idea.md');
    assert.equal(watch.reported().some((change) => change.path.startsWith('node_modules')), false);
  } finally {
    watch.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('inside a git repository leaves out what git ignores', async () => {
  const root = tempFolder();
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, '.gitignore'), 'dist/\n*.log\n');
  mkdirSync(path.join(root, 'src'));
  mkdirSync(path.join(root, 'dist'));
  writeFileSync(path.join(root, 'src', 'index.ts'), 'one');
  const watch = watchFolder(root);
  try {
    await watch.waitLive();
    writeFileSync(path.join(root, 'debug.log'), 'ignored');
    writeFileSync(path.join(root, 'dist', 'bundle.js'), 'ignored');
    writeFileSync(path.join(root, 'src', 'index.ts'), 'two');
    await watch.waitFor('src/index.ts');
    await new Promise((resolve) => setTimeout(resolve, 600));
    const paths = watch.reported().map((change) => change.path);
    assert.equal(paths.includes('debug.log'), false);
    assert.equal(paths.some((item) => item.startsWith('dist/') || item.startsWith('.git/')), false);
  } finally {
    watch.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a folder its repository ignores is watched as a plain folder', async () => {
  const repo = tempFolder();
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
  const root = path.join(repo, 'data', 'home');
  mkdirSync(path.join(root, 'notes'), { recursive: true });
  writeFileSync(path.join(root, 'notes', 'thoughts.md'), 'one');
  const watch = watchFolder(root);
  try {
    await watch.waitLive();
    writeFileSync(path.join(root, 'notes', 'thoughts.md'), 'two');
    await watch.waitFor('notes/thoughts.md');
  } finally {
    watch.stop();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('reports a removed folder\'s files once, and files written into a new empty folder later', async () => {
  const root = tempFolder();
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(path.join(root, 'docs', 'deep'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'deep', 'a.md'), 'a');
  writeFileSync(path.join(root, 'keep.md'), 'keep');
  const watch = watchFolder(root);
  try {
    await watch.waitLive();
    rmSync(path.join(root, 'docs'), { recursive: true, force: true });
    await watch.waitFor('docs/deep/a.md');
    assert.deepEqual(watch.reported().find((change) => change.path === 'docs/deep/a.md'), { path: 'docs/deep/a.md', removed: true });

    // An empty folder holds no file git lists, yet what is written into it later is still seen.
    mkdirSync(path.join(root, 'empty', 'inner'), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    writeFileSync(path.join(root, 'empty', 'inner', 'late.md'), 'late');
    await watch.waitFor('empty/inner/late.md');

    // Later rescans (here from a new folder) do not report those changes again.
    mkdirSync(path.join(root, 'other'));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const counts = new Map<string, number>();
    for (const change of watch.reported()) counts.set(change.path, (counts.get(change.path) ?? 0) + 1);
    assert.equal(counts.get('docs/deep/a.md'), 1);
    assert.equal(counts.get('empty/inner/late.md'), 1);
    assert.deepEqual([...counts.keys()].sort(), ['docs/deep/a.md', 'empty/inner/late.md']);
  } finally {
    watch.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('path patterns match files, names at any depth, and whole folders', () => {
  const matches = (pattern: string, file: string) => compileGlob(pattern)(file);
  assert.equal(matches('*.md', 'docs/deep/plan.md'), true);
  assert.equal(matches('*.md', 'docs/plan.mdx'), false);
  assert.equal(matches('docs/*.md', 'docs/plan.md'), true);
  assert.equal(matches('docs/*.md', 'docs/deep/plan.md'), false);
  assert.equal(matches('docs/**/*.md', 'docs/plan.md'), true);
  assert.equal(matches('docs/**/*.md', 'docs/a/b/plan.md'), true);
  assert.equal(matches('src', 'src/a/b.ts'), true);
  assert.equal(matches('src', 'srcs/a.ts'), false);
  assert.equal(matches('src/{a,b}.ts', 'src/b.ts'), true);
  assert.equal(matches('src/?.ts', 'src/ab.ts'), false);
  assert.equal(matches('a.b', 'axb'), false);
  assert.deepEqual(
    matchingWorkspaceChanges([{ path: 'README.md' }, { path: 'src/x.ts', removed: true }], ['src/**']),
    [{ path: 'src/x.ts', removed: true }],
  );
  assert.deepEqual(normalizeWorkspacePathPatterns(['./docs/', '/src/**', 'docs']), ['docs', 'src/**']);
  assert.throws(() => normalizeWorkspacePathPatterns(['../secrets']), /inside the workspace/);
  assert.throws(() => normalizeWorkspacePathPatterns(['{a,b']), /unclosed/);
});
