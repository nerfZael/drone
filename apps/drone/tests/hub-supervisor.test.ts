import { expect, test } from 'bun:test';

import { superviseHub, type HubSupervisorDependencies } from '../src/hub/hub-supervisor';

type Run = { ready: boolean; exit: { code: number | null; signal: NodeJS.Signals | null } };

/** Hubs that each exit as scripted, one per spawn; the clock advances by each sleep. */
function supervisor(runs: Run[], overrides: Partial<HubSupervisorDependencies> = {}) {
  let clock = 0;
  const spawned: number[] = [];
  const cleaned: number[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  let pid = 100;
  const deps: HubSupervisorDependencies = {
    spawnHub: () => {
      const run = runs.shift();
      if (!run) throw new Error('spawned more Hubs than scripted');
      const hub = { pid: ++pid, ready: run.ready, exited: new Promise<Run['exit']>((resolve) => setTimeout(() => resolve(run.exit), 5)) };
      spawned.push(hub.pid);
      readiness.set(hub.pid, run.ready);
      return hub;
    },
    isReady: async (hubPid) => readiness.get(hubPid) ?? false,
    cleanUp: async (hubPid) => { cleaned.push(hubPid); },
    log: (message) => { logs.push(message); },
    stopping: () => false,
    now: () => clock,
    sleep: async (ms) => { if (ms >= 1000) sleeps.push(ms); clock += ms; await new Promise((resolve) => setTimeout(resolve, 0)); },
    readyPollMs: 1,
    ...overrides,
  };
  const readiness = new Map<number, boolean>();
  return { run: () => superviseHub(deps), spawned, cleaned, logs, sleeps };
}

const crash = { ready: true, exit: { code: 1, signal: null } } satisfies Run;

test('a Hub that crashes after becoming ready is cleaned up and started again, backing off', async () => {
  const s = supervisor([crash, { ready: true, exit: { code: null, signal: 'SIGABRT' } }, { ready: true, exit: { code: 0, signal: null } }]);
  expect(await s.run()).toBe(0);
  expect(s.spawned).toEqual([101, 102, 103]);
  expect(s.cleaned).toEqual([101, 102]);
  expect(s.sleeps).toEqual([1000, 2000]);
  expect(s.logs).toEqual(['hub exited unexpectedly; restarting', 'hub exited unexpectedly; restarting']);
});

test('a Hub that fails before becoming ready is not restarted', async () => {
  const s = supervisor([{ ready: false, exit: { code: 1, signal: null } }]);
  expect(await s.run()).toBe(1);
  expect(s.spawned).toHaveLength(1);
  expect(s.logs).toEqual(['hub exited before becoming ready; not restarting']);
});

test('a requested stop is never restarted, even when the Hub had to be killed', async () => {
  const s = supervisor([{ ready: true, exit: { code: null, signal: 'SIGKILL' } }], { stopping: () => true });
  expect(await s.run()).toBe(0);
  expect(s.spawned).toHaveLength(1);
  expect(s.cleaned).toEqual([]);
});

test('a Hub ended by a stop signal from elsewhere is not restarted', async () => {
  const s = supervisor([{ ready: true, exit: { code: null, signal: 'SIGTERM' } }]);
  expect(await s.run()).toBe(0);
  expect(s.spawned).toHaveLength(1);
});

test('a Hub that published itself ready just before crashing still counts as ready', async () => {
  let polls = 0;
  const s = supervisor([crash, { ready: true, exit: { code: 0, signal: null } }], {
    // Not ready while running; the state file names it by the time it has exited.
    isReady: async () => ++polls > 1,
    readyPollMs: 1_000_000,
  });
  expect(await s.run()).toBe(0);
  expect(s.spawned).toHaveLength(2);
});

test('a crash loop is given up on; crashes outside the window do not count', async () => {
  const looping = supervisor(Array.from({ length: 4 }, () => crash), { maxCrashes: 2 });
  expect(await looping.run()).toBe(1);
  expect(looping.spawned).toHaveLength(3);
  expect(looping.logs.at(-1)).toBe('hub keeps crashing; giving up');

  const spaced = supervisor([crash, crash, crash, { ready: true, exit: { code: 0, signal: null } }], { maxCrashes: 1, crashWindowMs: 500 });
  expect(await spaced.run()).toBe(0);
  expect(spaced.spawned).toHaveLength(4);
});
