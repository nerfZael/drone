const assert = require('node:assert/strict');
const { test } = require('node:test');

const BetterSqlite3 = require('better-sqlite3');
const {
  SqliteChangeRequestRepository,
} = require('../../dist/hub/change-requests/change-request-repository.js');
const {
  HubOutboxRepository,
  appendHubOutboxEvent,
  initializeHubOutbox,
} = require('../../dist/host/hub-outbox.js');

function memoryHubDatabase() {
  const connection = new BetterSqlite3(':memory:');
  let queue = Promise.resolve();
  return {
    connection,
    database: {
      path: ':memory:',
      openedAt: new Date().toISOString(),
      read(operation) {
        return operation(connection);
      },
      writeTransaction(_label, operation) {
        const write = queue.then(() =>
          connection.transaction(() => operation(connection)).immediate(),
        );
        queue = write.then(
          () => undefined,
          () => undefined,
        );
        return write;
      },
      diagnostics() {
        throw new Error('not needed');
      },
    },
    close: () => connection.close(),
  };
}

const actor = { kind: 'user', id: null, label: 'Test user' };

function requestInput(overrides = {}) {
  return {
    id: 'request-1',
    status: 'open',
    repositoryId: 'repo_1',
    repoRoot: '/tmp/repo',
    droneId: 'drone-1',
    droneName: 'Test drone',
    chatId: 'chat-1',
    chatName: 'default',
    source: { checkout: { runtime: 'container', droneId: 'drone-1', path: '/work/repo' }, branch: 'feature' },
    destination: { location: { kind: 'origin' }, branch: 'dev', createFrom: null },
    destinationBranch: 'dev',
    revision: 1,
    title: 'Test request',
    description: '',
    createdBy: actor,
    mergedBy: null,
    mergeCommitSha: null,
    lastError: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    mergedAt: null,
    closedAt: null,
    githubMirror: null,
    ...overrides,
  };
}

function revisionInput(number, overrides = {}) {
  return {
    number,
    origin: {
      kind: 'checkout',
      checkout: { runtime: 'container', droneId: 'drone-1', path: '/work/repo' },
      branch: 'feature',
    },
    sourceHeadSha: String(number).repeat(40),
    destinationBranch: 'dev',
    destinationSha: '9'.repeat(40),
    baseSha: '8'.repeat(40),
    snapshotSha: String(number + 2).repeat(40),
    snapshotRef: `refs/drone/cr/request-1/rev/${number}`,
    sourceRef: `refs/drone/cr/request-1/source/${number}`,
    createdBy: actor,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('change request repository persists requests, revisions, landings, tracking and policy', async () => {
  const memory = memoryHubDatabase();
  try {
    const repository = new SqliteChangeRequestRepository(memory.database);
    const repositoryId = await repository.repositoryId('/tmp/repo');
    assert.equal(await repository.repositoryId('/tmp/repo'), repositoryId);
    assert.notEqual(await repository.repositoryId('/tmp/other'), repositoryId);

    const inserted = await repository.insert(requestInput({ repositoryId }), revisionInput(1));
    assert.equal(inserted.number, 1);
    assert.deepEqual(inserted.destination, { location: { kind: 'origin' }, branch: 'dev', createFrom: null });
    assert.equal(inserted.source.branch, 'feature');
    assert.equal(repository.list({ repositoryId }).length, 1);
    assert.equal(repository.list({ repositoryId: 'repo_other' }).length, 0);

    const mirrored = await repository.update(inserted.id, {
      githubMirror: {
        owner: 'example',
        repo: 'repo',
        pullNumber: 42,
        htmlUrl: 'https://github.com/example/repo/pull/42',
        headBranch: 'drone/change-requests/1-request',
        headSha: '2'.repeat(40),
        baseBranch: 'dev',
        state: 'open',
        autoUpdate: true,
        branchOwnedByDroneHub: true,
        syncedRevision: 1,
        syncedNativeUpdatedAt: inserted.updatedAt,
        mergeCommitSha: null,
        lastError: null,
        createdAt: '2026-01-02T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    });
    await Promise.all([
      repository.update(inserted.id, (current) => ({
        githubMirror: { ...current.githubMirror, autoUpdate: false },
      })),
      repository.update(inserted.id, (current) => ({
        githubMirror: { ...current.githubMirror, lastError: 'sync failed' },
      })),
    ]);
    const updated = repository.get(inserted.id);
    assert.equal(updated.githubMirror.autoUpdate, false);
    assert.equal(updated.githubMirror.lastError, 'sync failed');
    assert.equal(updated.stateVersion, mirrored.stateVersion + 2);

    await repository.updateWithRevision(
      inserted.id,
      {
        revision: 2,
        destination: { location: { kind: 'origin' }, branch: 'main', createFrom: null },
        updatedAt: '2026-01-03T00:00:00.000Z',
      },
      revisionInput(2, { origin: { kind: 'retarget', fromRevision: 1 }, destinationBranch: 'main' }),
    );
    assert.deepEqual(repository.listRevisions(inserted.id).map((revision) => revision.number), [2, 1]);
    assert.equal(repository.getRevision(inserted.id, 2).origin.kind, 'retarget');
    assert.equal(repository.get(inserted.id).destinationBranch, 'main');

    await repository.insertLanding({
      id: 'landing-1',
      requestId: inserted.id,
      requestNumber: 1,
      revision: 2,
      method: 'merge',
      location: { kind: 'origin' },
      branch: 'main',
      beforeSha: '6'.repeat(40),
      afterSha: '7'.repeat(40),
      candidateTreeSha: 'a'.repeat(40),
      status: 'prepared',
      completesRequest: true,
      actor,
      message: 'Merge it',
      error: null,
      detail: {},
      createdAt: '2026-01-04T00:00:00.000Z',
      updatedAt: '2026-01-04T00:00:00.000Z',
    });
    assert.deepEqual(repository.listPreparedLandings().map((landing) => landing.id), ['landing-1']);
    await repository.updateLanding(
      'landing-1',
      { status: 'done', detail: { changedFiles: ['a.txt'] }, updatedAt: '2026-01-04T00:01:00.000Z' },
      { status: 'merged', mergeCommitSha: '7'.repeat(40), updatedAt: '2026-01-04T00:01:00.000Z' },
    );
    assert.deepEqual(repository.listPreparedLandings(), []);
    assert.deepEqual(repository.getLanding('landing-1').detail, { changedFiles: ['a.txt'] });
    assert.equal(repository.get(inserted.id).status, 'merged');

    await repository.recordTracking(repositoryId, 'origin', 'main', '6'.repeat(40), '2026-01-05T00:00:00.000Z');
    await repository.recordTracking(repositoryId, 'origin', 'main', null, '2026-01-06T00:00:00.000Z');
    assert.deepEqual(repository.tracking(repositoryId, 'origin', 'main'), {
      sha: null,
      fetchedAt: '2026-01-06T00:00:00.000Z',
    });

    assert.deepEqual(repository.getPolicy(repositoryId), {
      protectedOriginBranches: null,
      acceptedRiskFingerprint: null,
      deployKey: null,
    });
    await repository.updatePolicy(repositoryId, { protectedOriginBranches: ['main'] }, '2026-01-07T00:00:00.000Z');
    await repository.updatePolicy(repositoryId, { acceptedRiskFingerprint: 'abc' }, '2026-01-07T00:00:00.000Z');
    assert.deepEqual(repository.getPolicy(repositoryId), {
      protectedOriginBranches: ['main'],
      acceptedRiskFingerprint: 'abc',
      deployKey: null,
    });

    const events = new HubOutboxRepository(memory.database).list({ status: 'pending' });
    assert.equal(events.at(-1).payload.request.status, 'merged');
    assert.ok(events.every((event) => event.topic === 'change-request.events'));
  } finally {
    memory.close();
  }
});

test('the v3 migration wipes v1 change requests and their pending events', async () => {
  const memory = memoryHubDatabase();
  try {
    const { connection, database } = memory;
    initializeHubOutbox(database);
    connection.exec(`
      CREATE TABLE IF NOT EXISTS hub_schema_migrations (
        scope TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL,
        PRIMARY KEY (scope, version), UNIQUE (scope, name)
      );
      CREATE TABLE change_requests (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, title TEXT);
      CREATE TABLE change_request_merge_attempts (id TEXT PRIMARY KEY);
      INSERT INTO change_requests (id, title) VALUES ('old-1', 'old'), ('old-2', 'older');
    `);
    const names = [
      'native change requests',
      'github pull request mirrors',
      'change request state versions and event outbox',
      'move change request events to shared outbox',
      'immutable change request revisions',
      'provider neutral change request publications',
      'recoverable direct merge attempts',
    ];
    names.forEach((name, index) =>
      connection
        .prepare('INSERT INTO hub_schema_migrations VALUES (?, ?, ?, ?)')
        .run('change-requests', index + 1, name, '2026-01-01T00:00:00.000Z'),
    );
    appendHubOutboxEvent(connection, {
      topic: 'change-request.events',
      eventType: 'change_request.created',
      aggregateType: 'change-request',
      aggregateId: '2',
      payload: { requestNumber: 2 },
      occurredAt: '2026-01-01T00:00:00.000Z',
      deduplicationKey: 'change-request:2:v1',
    });

    const repository = new SqliteChangeRequestRepository(database);
    assert.deepEqual(repository.list(), []);
    assert.equal(
      connection.prepare("SELECT COUNT(*) AS count FROM hub_outbox WHERE topic = 'change-request.events'").get()
        .count,
      0,
    );
    assert.equal(
      connection.prepare("SELECT name FROM sqlite_master WHERE name = 'change_request_merge_attempts'").get(),
      undefined,
    );
    const created = await repository.insert(requestInput(), revisionInput(1));
    assert.equal(created.number, 1);
  } finally {
    memory.close();
  }
});
