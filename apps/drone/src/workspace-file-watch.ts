import { spawn } from 'node:child_process';
import { promises as fsp, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';

const CHANGE_SETTLE_MS = 300;
// Changes that never stop (a build, a long write) are still reported this often.
const CHANGE_MAX_WAIT_MS = 2_000;
const RESCAN_SETTLE_MS = 500;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** Past this a workspace is not watched, rather than use up the kernel's watches. */
export const MAX_WORKSPACE_WATCHED_DIRECTORIES = 8_192;
/** Paths one report lists; the rest are counted. */
export const MAX_REPORTED_PATHS = 2_000;
/** Folders never watched outside a git repository, where no .gitignore says what to leave out. */
const UNWATCHED_DIRECTORY_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '__pycache__',
  '.venv',
  '.cache',
  '.next',
  '.turbo',
]);

export type WorkspaceFileChange = { path: string; removed?: true };

export type WorkspaceFileWatchListener = {
  /** Paths are relative to the watched root, with forward slashes. `omitted` counts paths left off a large report. */
  onChanges: (changes: WorkspaceFileChange[], omitted: number) => void;
  /** False while changes can go unseen (not watched yet, too large, or out of watches). */
  onLive: (live: boolean) => void;
};

export type WorkspaceFileWatchRuntime = {
  /** Runs git; resolves with stdout, or null when git fails (not a repository). */
  git: (cwd: string, args: string[], input?: string) => Promise<string | null>;
  watch: (directory: string, onEvent: (eventType: string, name: string | null) => void, onError: (error: any) => void) => { close: () => void };
  /** Entries of a directory, or null when it cannot be read. */
  readDirectory: (directory: string) => Promise<Array<{ name: string; directory: boolean }> | null>;
  exists: (target: string) => Promise<boolean>;
  isDirectory: (target: string) => Promise<boolean>;
};

function runGit(cwd: string, args: string[], input?: string): Promise<string | null> {
  return new Promise((resolve) => {
    // Without optional locks git never rewrites the index here, which the watch would see as a change.
    const child = spawn('git', ['--no-optional-locks', '-C', cwd, ...args], {
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), GIT_TIMEOUT_MS);
    timer.unref?.();
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > GIT_MAX_OUTPUT_BYTES) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      // check-ignore exits 1 when nothing is ignored.
      const ok = code === 0 || (code === 1 && args[0] === 'check-ignore');
      resolve(ok && size <= GIT_MAX_OUTPUT_BYTES ? Buffer.concat(chunks).toString('utf8') : null);
    });
    if (input !== undefined) {
      child.stdin!.on('error', () => {});
      child.stdin!.end(input);
    }
  });
}

const nodeRuntime: WorkspaceFileWatchRuntime = {
  git: runGit,
  watch(directory, onEvent, onError) {
    const watcher: FSWatcher = watch(directory, { persistent: false }, (eventType, name) =>
      onEvent(eventType, name == null ? null : String(name)),
    );
    watcher.on('error', onError);
    return watcher;
  },
  async readDirectory(directory) {
    try {
      return (await fsp.readdir(directory, { withFileTypes: true })).map((entry) => ({
        name: entry.name,
        directory: entry.isDirectory(),
      }));
    } catch {
      return null;
    }
  },
  async exists(target) {
    try {
      await fsp.lstat(target);
      return true;
    } catch {
      return false;
    }
  },
  async isDirectory(target) {
    try {
      return (await fsp.stat(target)).isDirectory();
    } catch {
      return false;
    }
  },
};

type Listing = { directories: string[]; files: Set<string>; git: boolean };

/**
 * Watches the files of one folder and reports which ones changed. Inside a git repository it watches what git does
 * not ignore (so `node_modules` and build output cost no watches); elsewhere every folder but a few well-known
 * caches. Like repo-watch, folders are watched one by one: a recursive watch cannot leave ignored folders out, and
 * this also runs inside containers from one bundled file.
 */
class WorkspaceFileWatch {
  private readonly listeners = new Set<WorkspaceFileWatchListener>();
  private readonly watches = new Map<string, { close: () => void }>();
  private files = new Set<string>();
  private git = false;
  private live: boolean | null = null;
  private stopped = false;
  private pending = new Map<string, boolean>();
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private rescanTimer: ReturnType<typeof setTimeout> | null = null;
  private scanning = false;
  private scanAgain = false;
  private retryMs = RETRY_MIN_MS;

  constructor(
    private readonly root: string,
    private readonly runtime: WorkspaceFileWatchRuntime,
  ) {
    this.rescanLater(0);
  }

  add(listener: WorkspaceFileWatchListener): void {
    this.listeners.add(listener);
    if (this.live !== null) listener.onLive(this.live);
  }

  /** True when that was the last listener. */
  remove(listener: WorkspaceFileWatchListener): boolean {
    this.listeners.delete(listener);
    return this.listeners.size === 0;
  }

  stop(): void {
    this.stopped = true;
    for (const timer of [this.settleTimer, this.maxWaitTimer, this.rescanTimer]) if (timer) clearTimeout(timer);
    this.closeWatches(() => true);
  }

  private setLive(live: boolean): void {
    if (this.live === live) return;
    this.live = live;
    for (const listener of [...this.listeners]) listener.onLive(live);
  }

  private changed(relativePath: string): void {
    if (this.stopped || !relativePath || relativePath === '..' || relativePath.startsWith('../')) return;
    this.pending.set(relativePath, true);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => void this.report(), CHANGE_SETTLE_MS);
    this.settleTimer.unref?.();
    if (!this.maxWaitTimer) {
      this.maxWaitTimer = setTimeout(() => void this.report(), CHANGE_MAX_WAIT_MS);
      this.maxWaitTimer.unref?.();
    }
  }

  private async report(): Promise<void> {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    if (this.maxWaitTimer) clearTimeout(this.maxWaitTimer);
    this.settleTimer = null;
    this.maxWaitTimer = null;
    let paths = [...this.pending.keys()].sort();
    this.pending = new Map();
    if (this.git && paths.length) {
      const ignored = await this.runtime.git(this.root, ['check-ignore', '-z', '--stdin'], paths.join('\0'));
      if (ignored) {
        const skip = new Set(ignored.split('\0').filter(Boolean));
        paths = paths.filter((item) => !skip.has(item));
      }
    }
    if (this.stopped || !paths.length) return;
    const found = await Promise.all(
      paths.map(async (item): Promise<WorkspaceFileChange | null> => {
        const target = path.join(this.root, item);
        // Gone: worth saying only of a file that was here (not a removed folder, or a file that came and went).
        if (!(await this.runtime.exists(target))) return this.files.has(item) ? { path: item, removed: true } : null;
        // A folder's own entry changes with what is in it; its files are reported themselves.
        return (await this.runtime.isDirectory(target)) ? null : { path: item };
      }),
    );
    if (this.stopped) return;
    const changes = found.filter((change): change is WorkspaceFileChange => change !== null);
    // What a later rescan compares against, so it reports only what the watches missed.
    for (const change of changes) {
      if (change.removed) this.files.delete(change.path);
      else this.files.add(change.path);
    }
    if (!changes.length) return;
    const listed = changes.slice(0, MAX_REPORTED_PATHS);
    for (const listener of [...this.listeners]) listener.onChanges(listed, changes.length - listed.length);
  }

  private rescanLater(delayMs = RESCAN_SETTLE_MS): void {
    if (this.stopped) return;
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = null;
      void this.rescan();
    }, delayMs);
    this.rescanTimer.unref?.();
  }

  private closeWatches(matches: (directory: string) => boolean): void {
    for (const [directory, watcher] of this.watches) {
      if (!matches(directory)) continue;
      watcher.close();
      this.watches.delete(directory);
    }
  }

  private relative(target: string): string {
    return path.relative(this.root, target).split(path.sep).join('/');
  }

  private onEvent(directory: string, eventType: string, name: string | null): void {
    if (this.stopped) return;
    if (name == null) {
      this.rescanLater();
      return;
    }
    if (name === '.git' || (!this.git && UNWATCHED_DIRECTORY_NAMES.has(name))) return;
    const target = path.join(directory, name);
    if (this.watches.has(target)) {
      // Removed or replaced, as a checkout does; the old watch no longer sees anything.
      this.closeWatches((watched) => watched === target || watched.startsWith(`${target}${path.sep}`));
      this.rescanLater();
      return;
    }
    if (name === '.gitignore') this.rescanLater();
    if (eventType === 'rename' && name === path.basename(directory)) {
      // A watched folder that is itself removed reports its own name; the rescan reports the files it held.
      void this.runtime.isDirectory(directory).then((exists) => {
        if (exists) this.onRenamed(target);
        else {
          this.closeWatches((watched) => watched === directory || watched.startsWith(`${directory}${path.sep}`));
          this.rescanLater();
        }
      });
      return;
    }
    if (eventType === 'rename') {
      this.onRenamed(target);
      return;
    }
    this.changed(this.relative(target));
  }

  private onRenamed(target: string): void {
    void this.runtime.isDirectory(target).then((isDirectory) => {
      // A new folder's files are reported by the rescan that starts watching it.
      if (isDirectory) this.rescanLater();
      else this.changed(this.relative(target));
    });
  }

  private async list(): Promise<Listing> {
    // A folder the surrounding repository ignores (a data folder inside a checkout) is one git says nothing about:
    // watched as a plain folder, or none of its files would ever be reported.
    const rootIgnored = Boolean((await this.runtime.git(this.root, ['check-ignore', '.']))?.trim());
    const listed = rootIgnored
      ? null
      : await this.runtime.git(this.root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']);
    if (listed !== null) {
      // --cached keeps listing tracked files deleted from disk until the deletion is staged.
      const deleted = new Set((await this.runtime.git(this.root, ['ls-files', '-z', '--deleted', '--', '.']))?.split('\0') ?? []);
      const files = new Set<string>();
      const directories = new Set<string>([this.root]);
      for (const file of listed.split('\0')) {
        if (!file || deleted.has(file)) continue;
        files.add(file);
        let directory = path.dirname(file);
        while (directory !== '.' && directory !== '/') {
          const absolute = path.join(this.root, directory);
          if (directories.has(absolute)) break;
          directories.add(absolute);
          directory = path.dirname(directory);
        }
      }
      // Folders with no files git lists (new and empty, or holding only ignored files) still need watching, or
      // whatever is written into them later goes unseen. ls-files names each only by its topmost such folder.
      const untracked = await this.runtime.git(this.root, ['ls-files', '-z', '--others', '--exclude-standard', '--directory', '--', '.']);
      const queue = (untracked ?? '')
        .split('\0')
        .filter((entry) => entry.endsWith('/'))
        .map((entry) => path.join(this.root, entry));
      while (queue.length && directories.size <= MAX_WORKSPACE_WATCHED_DIRECTORIES) {
        const directory = queue.shift()!;
        if (directories.has(directory)) continue;
        directories.add(directory);
        for (const entry of (await this.runtime.readDirectory(directory)) ?? []) {
          if (entry.directory && !UNWATCHED_DIRECTORY_NAMES.has(entry.name)) queue.push(path.join(directory, entry.name));
        }
      }
      return { directories: [...directories], files, git: true };
    }
    const files = new Set<string>();
    const directories: string[] = [];
    const queue = [this.root];
    while (queue.length) {
      const directory = queue.shift()!;
      directories.push(directory);
      if (directories.length > MAX_WORKSPACE_WATCHED_DIRECTORIES) break;
      for (const entry of (await this.runtime.readDirectory(directory)) ?? []) {
        const absolute = path.join(directory, entry.name);
        if (entry.directory) {
          if (!UNWATCHED_DIRECTORY_NAMES.has(entry.name)) queue.push(absolute);
        } else files.add(this.relative(absolute));
      }
    }
    return { directories, files, git: false };
  }

  private async rescan(): Promise<void> {
    if (this.stopped) return;
    if (this.scanning) {
      this.scanAgain = true;
      return;
    }
    this.scanning = true;
    try {
      if (!(await this.runtime.isDirectory(this.root))) throw new Error('workspace folder is missing');
      const listing = await this.list();
      if (this.stopped) return;
      if (listing.directories.length > MAX_WORKSPACE_WATCHED_DIRECTORIES) {
        throw new Error('too many directories to watch');
      }
      const wanted = new Set(listing.directories);
      this.closeWatches((directory) => !wanted.has(directory));
      for (const directory of wanted) {
        if (this.watches.has(directory)) continue;
        try {
          this.watches.set(
            directory,
            this.runtime.watch(
              directory,
              (eventType, name) => this.onEvent(directory, eventType, name),
              () => {
                this.closeWatches((watched) => watched === directory);
                this.rescanLater();
              },
            ),
          );
        } catch (error: any) {
          // A directory that went away between the listing and now is simply not there to watch.
          if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue;
          throw error;
        }
      }
      // Files that appeared or went away where nothing watched (a new or removed folder, or the gap before the
      // watches were in place).
      if (this.live === true) {
        for (const file of listing.files) if (!this.files.has(file)) this.changed(file);
        for (const file of this.files) if (!listing.files.has(file)) this.changed(file);
      }
      this.files = listing.files;
      this.git = listing.git;
      this.retryMs = RETRY_MIN_MS;
      this.setLive(true);
    } catch {
      if (this.stopped) return;
      // Watches held back would starve whatever else watches files here, such as a dev server.
      this.closeWatches(() => true);
      this.setLive(false);
      this.rescanLater(this.retryMs);
      this.retryMs = Math.min(RETRY_MAX_MS, this.retryMs * 2);
    } finally {
      this.scanning = false;
      if (this.scanAgain && !this.stopped) {
        this.scanAgain = false;
        this.rescanLater();
      }
    }
  }
}

const watchesByRuntime = new WeakMap<WorkspaceFileWatchRuntime, Map<string, WorkspaceFileWatch>>();

/**
 * Reports the files that change under a folder. Listeners on the same folder share one set of watches, which goes
 * away with the last of them. Changes made while not live (`onLive(false)`) are not reported.
 */
export function watchWorkspaceFiles(
  root: string,
  listener: WorkspaceFileWatchListener,
  runtime: WorkspaceFileWatchRuntime = nodeRuntime,
): () => void {
  const resolved = path.resolve(root);
  let watches = watchesByRuntime.get(runtime);
  if (!watches) watchesByRuntime.set(runtime, (watches = new Map()));
  let current = watches.get(resolved);
  if (!current) watches.set(resolved, (current = new WorkspaceFileWatch(resolved, runtime)));
  const owner = watches;
  const watch = current;
  watch.add(listener);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    if (!watch.remove(listener)) return;
    watch.stop();
    if (owner.get(resolved) === watch) owner.delete(resolved);
  };
}
