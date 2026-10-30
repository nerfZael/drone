/**
 * Keeps a detached Hub running: when `hub run` exits unexpectedly after it was ready, start it again.
 *
 * A Hub that fails before becoming ready is a configuration problem (a port in use, a bad flag), so the
 * supervisor exits with it rather than retrying. A Hub that keeps crashing is given up on, so a crash loop
 * cannot spin forever.
 */

export type SupervisedHub = {
  pid: number;
  /** Resolves when the Hub process exits. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};

export type HubSupervisorDependencies = {
  spawnHub(): SupervisedHub;
  /** Whether this Hub has published itself as ready (its pid is in the Hub state file). */
  isReady(pid: number): Promise<boolean>;
  /** Ends whatever the crashed Hub left running in its process group, such as its UI dev server. */
  cleanUp(pid: number): Promise<void>;
  log(message: string, details: Record<string, unknown>): void;
  /** True once a stop was requested: the next exit is expected and ends supervision. */
  stopping(): boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  readyPollMs?: number;
  /** Crashes allowed within `crashWindowMs` before giving up. */
  maxCrashes?: number;
  crashWindowMs?: number;
  maxBackoffMs?: number;
};

/** Signals that ask a process to stop. A Hub ended by one was stopped, not crashed; SIGKILL is the OOM killer's too. */
const STOP_SIGNALS: ReadonlySet<string> = new Set(['SIGTERM', 'SIGINT', 'SIGHUP']);

export async function superviseHub(deps: HubSupervisorDependencies): Promise<number> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const readyPollMs = deps.readyPollMs ?? 500;
  const maxCrashes = deps.maxCrashes ?? 5;
  const crashWindowMs = deps.crashWindowMs ?? 10 * 60_000;
  const maxBackoffMs = deps.maxBackoffMs ?? 30_000;
  const crashes: number[] = [];

  for (;;) {
    const hub = deps.spawnHub();
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    void hub.exited.then((result) => { exit = result; });
    let ready = false;
    while (!exit) {
      if (!ready) ready = await deps.isReady(hub.pid).catch(() => false);
      await Promise.race([hub.exited, sleep(readyPollMs)]);
    }
    const { code, signal } = exit as { code: number | null; signal: NodeJS.Signals | null };
    if (deps.stopping() || code === 0 || (signal && STOP_SIGNALS.has(signal))) return code ?? 0;
    // A crash leaves the state file naming the Hub, though it may have been published after the last poll.
    if (!ready) ready = await deps.isReady(hub.pid).catch(() => false);
    if (!ready) {
      deps.log('hub exited before becoming ready; not restarting', { pid: hub.pid, code, signal });
      return code ?? 1;
    }
    const at = now();
    crashes.push(at);
    while (crashes.length && at - crashes[0]! > crashWindowMs) crashes.shift();
    if (crashes.length > maxCrashes) {
      deps.log('hub keeps crashing; giving up', { pid: hub.pid, code, signal, crashes: crashes.length, windowMs: crashWindowMs });
      return code ?? 1;
    }
    const backoffMs = Math.min(maxBackoffMs, 1000 * 2 ** (crashes.length - 1));
    deps.log('hub exited unexpectedly; restarting', { pid: hub.pid, code, signal, backoffMs, recentCrashes: crashes.length });
    await deps.cleanUp(hub.pid);
    await sleep(backoffMs);
    if (deps.stopping()) return code ?? 1;
  }
}
