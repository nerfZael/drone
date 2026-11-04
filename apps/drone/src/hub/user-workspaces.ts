import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { droneRootPath } from '../host/paths';
import { DEFAULT_PROFILE_NAME, readActiveProfileNameSync } from '../host/profiles';
import { getHubSettingsRepository } from '../host/hub-settings-repository';
import { hubChangeEvents } from './hub-change-events';

/**
 * Workspaces the user adds on this device: folders agents can be given access to and the explorer can browse, like
 * Companion home. A created workspace is a folder inside the workspaces directory, kept by its folder name, so it
 * moves with the directory or goes missing when the directory changes without it. A linked one is a folder anywhere
 * on disk, kept by its absolute path. Removing either only forgets it; files are never deleted.
 */
export type StoredUserWorkspace = {
  id: string;
  name: string;
  createdAt: string;
  /**
   * Set while the workspace is in trash with its Topic: where its folder is meanwhile. A trashed workspace is offered
   * nowhere; restoring moves the folder back.
   */
  trashedPath?: string;
} & ({ kind: 'created'; folder: string } | { kind: 'linked'; path: string });

export type UserWorkspace = StoredUserWorkspace & {
  /** Where the folder is now (a created workspace resolves inside the current directory). */
  root: string;
  /** The folder is gone, or the directory changed without it. Missing workspaces are not offered anywhere else. */
  missing: boolean;
};

type Stored = {
  directory: string | null;
  workspaces: StoredUserWorkspace[];
  /** Set by the first start that placed Companion home here; the old directory is kept only that once. */
  prepared?: true;
  /** Where Companion home was before it moved, latest last: paths there are still found where the files are now. */
  formerCompanionHomes?: string[];
};

const MAX_FORMER_COMPANION_HOMES = 10;

const SETTING_KEY = 'workspaces.user';
const MAX_WORKSPACES = 200;

export type UserWorkspaceStorage = {
  read(): Promise<Stored>;
  write(value: Stored): Promise<void>;
};

const settingsStorage: UserWorkspaceStorage = {
  async read() {
    return parseStored((await getHubSettingsRepository()).get<Stored>(SETTING_KEY)?.value);
  },
  async write(value) {
    await (await getHubSettingsRepository()).put(SETTING_KEY, value);
  },
};

function parseStored(value: unknown): Stored {
  const raw = (value ?? {}) as Partial<Stored>;
  const directory = typeof raw.directory === 'string' && path.isAbsolute(raw.directory) ? raw.directory : null;
  const workspaces = (Array.isArray(raw.workspaces) ? raw.workspaces : []).filter(
    (item): item is StoredUserWorkspace =>
      Boolean(item) &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      ((item.kind === 'created' && typeof (item as any).folder === 'string') ||
        (item.kind === 'linked' && typeof (item as any).path === 'string' && path.isAbsolute((item as any).path))),
  );
  const former = Array.isArray(raw.formerCompanionHomes)
    ? raw.formerCompanionHomes.filter((item): item is string => typeof item === 'string' && path.isAbsolute(item))
    : [];
  for (const workspace of workspaces) {
    if (workspace.trashedPath !== undefined && !(typeof workspace.trashedPath === 'string' && path.isAbsolute(workspace.trashedPath))) {
      delete workspace.trashedPath;
    }
  }
  return { directory, workspaces, ...(raw.prepared === true ? { prepared: true as const } : {}), ...(former.length ? { formerCompanionHomes: former } : {}) };
}

/** Where created workspaces went before they defaulted to a folder the user can see. */
export function legacyUserWorkspacesDirectory(): string {
  return droneRootPath('workspaces');
}

/**
 * `~/drone`, beside the user's other folders. A Hub with its own data folder (DRONE_DATA_DIR) or another profile keeps
 * its workspaces inside its data folder, so it never shares files with the user's Hub.
 */
export function defaultUserWorkspacesDirectory(): string {
  const isolated = Boolean(process.env.DRONE_DATA_DIR?.trim());
  const profile = readActiveProfileNameSync() ?? DEFAULT_PROFILE_NAME;
  return !isolated && profile === DEFAULT_PROFILE_NAME ? path.join(os.homedir(), 'drone') : legacyUserWorkspacesDirectory();
}

/** Companion home's folder in the workspaces directory; no created workspace may use the name. */
export const COMPANION_HOME_FOLDER = 'companion';

/** Where Companion home was before it lived in the workspaces directory. */
export function legacyCompanionHomeRoot(): string {
  return droneRootPath('companion', 'home');
}

let preparedCompanionHome: { root: string; former: string[] } | null = null;

/** Companion home: the companion folder in the workspaces directory once the Hub has prepared it, else its old place. */
export function currentCompanionHomeRoot(): string {
  return preparedCompanionHome?.root ?? legacyCompanionHomeRoot();
}

/**
 * A path inside a place Companion home has moved away from (its old data folder, or an earlier workspaces directory),
 * as it is now: earlier messages and proposals name files by those absolute paths. Any other path is returned as is.
 */
export function companionHomePathNow(file: string, home = preparedCompanionHome): string {
  if (!home) return file;
  const resolved = path.resolve(file);
  for (const former of [...home.former].reverse()) {
    if (path.resolve(former) === path.resolve(home.root)) continue;
    const relative = path.relative(former, resolved);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return path.join(home.root, relative);
  }
  return file;
}

/** True when `candidate` is `folder` or inside it. */
function within(folder: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(folder), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The id pickers and grants use, stable across renames and directory moves. */
export function userWorkspaceTargetId(id: string): string {
  return `host:workspace-${id}`;
}

function cleanName(value: unknown): string {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw badRequest('Give the workspace a name.');
  if (name.length > 80) throw badRequest('Keep the name under 80 characters.');
  if (/[\0\r\n]/.test(name)) throw badRequest('That name has characters a workspace name cannot have.');
  return name;
}

/** A folder name for a created workspace: the name without path separators or a leading dot. */
export function folderNameFor(name: string): string {
  const folder = name.replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '').trim();
  if (!folder) throw badRequest('Use a name with at least one letter or number.');
  return folder;
}

function badRequest(message: string, status = 400) {
  return Object.assign(new Error(message), { status });
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function moveFolder(from: string, to: string): Promise<void> {
  // A Topic's workspaces sit in folders of their own inside the directory.
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (error: any) {
    if (error?.code !== 'EXDEV') throw error;
    // Another filesystem: copy, then remove the original only once the copy is complete.
    try {
      await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    } catch (copyError) {
      // A partial copy is not a workspace; the original is untouched.
      await fs.rm(to, { recursive: true, force: true }).catch(() => undefined);
      throw copyError;
    }
    await fs.rm(from, { recursive: true, force: true });
  }
}

export class UserWorkspaces {
  private writes: Promise<unknown> = Promise.resolve();
  /** Where Companion home is, once prepare() placed it; it then moves with the directory. */
  private companionHome: string | null = null;
  private formerCompanionHomes: string[] = [];

  constructor(
    private readonly storage: UserWorkspaceStorage = settingsStorage,
    private readonly defaultDirectory: () => string = defaultUserWorkspacesDirectory,
    private readonly legacy: {
      directory: () => string;
      companionHome: () => string;
      onCompanionHome?: (home: { root: string; former: string[] }) => void;
    } = {
      directory: legacyUserWorkspacesDirectory,
      companionHome: legacyCompanionHomeRoot,
      onCompanionHome: (home) => {
        preparedCompanionHome = home;
      },
    },
  ) {}

  /** Where Companion home is now (null before prepare()). */
  companionHomeRoot(): string | null {
    return this.companionHome;
  }

  /** A path from before Companion home moved, as it is now (see companionHomePathNow). */
  companionHomePathNow(file: string): string {
    return this.companionHome ? companionHomePathNow(file, { root: this.companionHome, former: this.formerCompanionHomes }) : file;
  }

  /**
   * Run as the Hub starts. On the first start only, workspaces created where the old default kept them stay there (that
   * folder becomes the chosen directory; Settings → Workspaces moves them). Companion home moves from its old place in
   * the data folder into the directory. Nothing is overwritten: if the directory already has a companion folder,
   * Companion home stays where it was and the next start tries again.
   */
  prepare(log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void): Promise<string> {
    return this.change(async (stored) => {
      let next: Stored = stored.prepared ? stored : { ...stored, prepared: true };
      const legacyDirectory = this.legacy.directory();
      // Only once: a later start must not take back a directory the user changed, moved workspaces or not.
      if (!stored.prepared && stored.directory === null && path.resolve(legacyDirectory) !== path.resolve(this.defaultDirectory())) {
        const created = stored.workspaces.filter((item) => item.kind === 'created');
        const held = await Promise.all(created.map((item) => isDirectory(path.join(legacyDirectory, item.folder))));
        if (held.some(Boolean)) {
          next = { ...next, directory: legacyDirectory };
          log?.('info', 'workspaces stay in their old directory until moved in Settings', { directory: legacyDirectory });
        }
      }
      const target = path.join(this.directoryOf(next), COMPANION_HOME_FOLDER);
      const old = this.legacy.companionHome();
      let root = target;
      if (path.resolve(old) !== path.resolve(target) && (await isDirectory(old))) {
        try {
          if (await exists(target)) throw new Error(`${target} already exists`);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await moveFolder(old, target);
          next = { ...next, formerCompanionHomes: rememberFormer(next.formerCompanionHomes, old) };
          log?.('info', 'moved Companion home', { from: old, to: target });
        } catch (error) {
          root = old;
          log?.('warn', 'Companion home stays in its old folder', { from: old, to: target, error: error instanceof Error ? error.message : String(error) });
        }
      }
      // The old data folder is always a former place: a Hub that never moved it still names files there.
      this.placeCompanionHome(root, rememberFormer(next.formerCompanionHomes, old, true));
      return { stored: next === stored ? undefined : next, result: root };
    });
  }

  private placeCompanionHome(root: string, former: string[]): void {
    this.companionHome = root;
    this.formerCompanionHomes = former;
    this.legacy.onCompanionHome?.({ root, former });
  }

  private directoryOf(stored: Stored): string {
    return stored.directory ?? this.defaultDirectory();
  }

  private rootOf(stored: Stored, workspace: StoredUserWorkspace): string {
    return workspace.kind === 'created' ? path.join(this.directoryOf(stored), workspace.folder) : workspace.path;
  }

  private async resolve(stored: Stored): Promise<UserWorkspace[]> {
    return await Promise.all(
      stored.workspaces.filter((workspace) => !workspace.trashedPath).map(async (workspace) => {
        const root = this.rootOf(stored, workspace);
        return { ...workspace, root, missing: !(await isDirectory(root)) };
      }),
    );
  }

  /** Serializes changes so two quick edits never overwrite each other. */
  private change<T>(operation: (stored: Stored) => Promise<{ stored?: Stored; result: T }>): Promise<T> {
    const run = this.writes
      .catch(() => {})
      .then(async () => {
        const current = await this.storage.read();
        const { stored, result } = await operation(current);
        if (stored) {
          await this.storage.write(stored);
          // Pickers and switchers in every open Hub window and tab refresh their lists.
          hubChangeEvents.emitUserWorkspacesChange();
        }
        return result;
      });
    this.writes = run;
    return run;
  }

  async state(): Promise<{ directory: string; defaultDirectory: string; customDirectory: boolean; workspaces: UserWorkspace[] }> {
    const stored = await this.storage.read();
    return {
      directory: this.directoryOf(stored),
      defaultDirectory: this.defaultDirectory(),
      customDirectory: stored.directory !== null,
      workspaces: await this.resolve(stored),
    };
  }

  /** Workspaces whose folder is there now: the ones offered to pickers, agents and the explorer. */
  async available(): Promise<UserWorkspace[]> {
    return (await this.resolve(await this.storage.read())).filter((workspace) => !workspace.missing);
  }

  create(nameRaw: unknown): Promise<UserWorkspace> {
    return this.createIn(nameRaw, null);
  }

  /**
   * A created workspace in a folder of the workspaces directory (`parentFolders`, e.g. ['topics', 'Timeline Editor'] for
   * a Topic's workspaces), or at its top with null. The folder is made if it is not there.
   */
  createIn(nameRaw: unknown, parentFolders: string[] | null): Promise<UserWorkspace> {
    return this.change(async (stored) => {
      const name = cleanName(nameRaw);
      if (stored.workspaces.length >= MAX_WORKSPACES) throw badRequest(`You can have at most ${MAX_WORKSPACES} workspaces.`);
      const parents = (parentFolders ?? []).map((part) => folderNameFor(part));
      const folder = [...parents, folderNameFor(name)].join('/');
      if (folder.toLowerCase() === COMPANION_HOME_FOLDER)
        throw badRequest(`“${folder}” is the folder of Companion home. Choose another name.`, 409);
      const directory = this.directoryOf(stored);
      const root = path.join(directory, folder);
      const taken = stored.workspaces.find((item) => item.kind === 'created' && item.folder === folder);
      // Even one missing from this folder: it comes back here if its folder is moved back.
      if (taken) throw badRequest(`The workspace “${taken.name}” already uses the folder name “${folder}”. Choose another name.`, 409);
      if (await exists(root)) throw badRequest(`${root} already exists. Use Add folder to make it a workspace.`, 409);
      await fs.mkdir(root, { recursive: true });
      const workspace: StoredUserWorkspace = {
        id: crypto.randomUUID().replace(/-/g, ''),
        name,
        kind: 'created',
        folder,
        createdAt: new Date().toISOString(),
      };
      return { stored: { ...stored, workspaces: [...stored.workspaces, workspace] }, result: { ...workspace, root, missing: false } };
    });
  }

  link(pathRaw: unknown, nameRaw?: unknown): Promise<UserWorkspace> {
    return this.change(async (stored) => {
      const text = String(pathRaw ?? '').trim();
      if (!text || !path.isAbsolute(text)) throw badRequest('Enter the full path of a folder, like /home/you/notes.');
      const root = path.resolve(text);
      if (!(await isDirectory(root))) throw badRequest(`${root} is not a folder on this device.`);
      // Companion's own files (its read-only transcripts among them) are reached through Companion home only.
      if (this.companionHome && within(this.companionHome, root))
        throw badRequest(`${root} is Companion home${root === this.companionHome ? '' : ' or inside it'}, which cannot be added as a workspace.`, 409);
      if (stored.workspaces.length >= MAX_WORKSPACES) throw badRequest(`You can have at most ${MAX_WORKSPACES} workspaces.`);
      const same = stored.workspaces.find((item) => this.rootOf(stored, item) === root);
      if (same) throw badRequest(`${root} is already the workspace “${same.name}”.`, 409);
      const name = nameRaw === undefined || String(nameRaw).trim() === '' ? cleanName(path.basename(root) || root) : cleanName(nameRaw);
      const workspace: StoredUserWorkspace = {
        id: crypto.randomUUID().replace(/-/g, ''),
        name,
        kind: 'linked',
        path: root,
        createdAt: new Date().toISOString(),
      };
      return { stored: { ...stored, workspaces: [...stored.workspaces, workspace] }, result: { ...workspace, root, missing: false } };
    });
  }

  /** Moves a workspace's folder into `trashDirectory` (a Topic going to trash); it is offered nowhere until restored. */
  trash(id: string, trashDirectory: string): Promise<{ trashedPath: string }> {
    return this.change(async (stored) => {
      const workspace = stored.workspaces.find((item) => item.id === id);
      if (!workspace) throw badRequest('That workspace no longer exists.', 404);
      if (workspace.trashedPath) return { result: { trashedPath: workspace.trashedPath } };
      const root = this.rootOf(stored, workspace);
      const trashedPath = path.join(trashDirectory, id);
      if (await exists(trashedPath)) throw badRequest(`${trashedPath} is in the way.`, 409);
      if (await isDirectory(root)) await moveFolder(root, trashedPath);
      else await fs.mkdir(trashedPath, { recursive: true });
      return {
        stored: { ...stored, workspaces: stored.workspaces.map((item) => (item.id === id ? { ...item, trashedPath } : item)) },
        result: { trashedPath },
      };
    });
  }

  /** Brings a trashed workspace's folder back to where it was. */
  restore(id: string): Promise<void> {
    return this.change(async (stored) => {
      const workspace = stored.workspaces.find((item) => item.id === id);
      if (!workspace) throw badRequest('That workspace no longer exists.', 404);
      if (!workspace.trashedPath) return { result: undefined };
      const root = this.rootOf(stored, workspace);
      if (await exists(root)) throw badRequest(`${root} exists again; move it away to restore the workspace.`, 409);
      if (await isDirectory(workspace.trashedPath)) await moveFolder(workspace.trashedPath, root);
      else await fs.mkdir(root, { recursive: true });
      const { trashedPath: _gone, ...rest } = workspace;
      return { stored: { ...stored, workspaces: stored.workspaces.map((item) => (item.id === id ? rest as StoredUserWorkspace : item)) }, result: undefined };
    });
  }

  /** Forgets a trashed workspace for good; answers where its folder is, for the caller to keep or remove. */
  purge(id: string): Promise<{ trashedPath: string | null }> {
    return this.change(async (stored) => {
      const workspace = stored.workspaces.find((item) => item.id === id);
      if (!workspace) return { result: { trashedPath: null } };
      return {
        stored: { ...stored, workspaces: stored.workspaces.filter((item) => item.id !== id) },
        result: { trashedPath: workspace.trashedPath ?? null },
      };
    });
  }

  /** Renames the workspace as it is shown; the folder keeps its name so paths agents use stay valid. */
  rename(id: string, nameRaw: unknown): Promise<void> {
    return this.change(async (stored) => {
      const name = cleanName(nameRaw);
      if (!stored.workspaces.some((item) => item.id === id)) throw badRequest('That workspace no longer exists.', 404);
      return { stored: { ...stored, workspaces: stored.workspaces.map((item) => (item.id === id ? { ...item, name } : item)) }, result: undefined };
    });
  }

  remove(id: string): Promise<void> {
    return this.change(async (stored) => {
      if (!stored.workspaces.some((item) => item.id === id)) throw badRequest('That workspace no longer exists.', 404);
      return { stored: { ...stored, workspaces: stored.workspaces.filter((item) => item.id !== id) }, result: undefined };
    });
  }

  /**
   * Points created workspaces at another directory (null: the default). With `migrate`, each created workspace's
   * folder moves there; one that cannot move (its name is taken there, or the move fails) stays where it was and is
   * reported, and will show as missing. Without it, nothing moves. Companion home moves either way, since Companion
   * always uses it; when the new directory already has a companion folder, nothing changes.
   */
  setDirectory(directoryRaw: unknown, migrate: boolean): Promise<{ moved: string[]; failed: Array<{ name: string; error: string }> }> {
    return this.change(async (stored) => {
      const text = directoryRaw === null || directoryRaw === undefined ? '' : String(directoryRaw).trim();
      if (text && !path.isAbsolute(text)) throw badRequest('Enter the full path of a folder, like /home/you/workspaces.');
      const next = text ? path.resolve(text) : null;
      const from = this.directoryOf(stored);
      const to = next ?? this.defaultDirectory();
      const updated: Stored = { ...stored, directory: next && next !== this.defaultDirectory() ? next : null };
      const moved: string[] = [];
      const failed: Array<{ name: string; error: string }> = [];
      if (path.resolve(from) === path.resolve(to)) return { stored: updated, result: { moved, failed } };
      const inside = path.relative(from, to);
      if (migrate && inside && !inside.startsWith('..') && !path.isAbsolute(inside))
        throw badRequest('The new folder cannot be inside the current one when moving workspaces.');
      const home = this.companionHome;
      const homeTarget = path.join(to, COMPANION_HOME_FOLDER);
      const homeMoves = Boolean(home) && path.resolve(home!) !== path.resolve(homeTarget);
      if (homeMoves && within(home!, to)) throw badRequest('The workspaces folder cannot be inside Companion home.');
      if (homeMoves && (await exists(homeTarget)))
        throw badRequest(`${homeTarget} already exists. Companion home moves with the workspaces, so choose another folder.`, 409);
      await fs.mkdir(to, { recursive: true });
      if (homeMoves) {
        if (await isDirectory(home!)) await moveFolder(home!, homeTarget);
        updated.formerCompanionHomes = rememberFormer(stored.formerCompanionHomes, home!);
        this.placeCompanionHome(homeTarget, rememberFormer(updated.formerCompanionHomes, this.legacy.companionHome(), true));
      }
      if (migrate) {
        for (const workspace of stored.workspaces) {
          if (workspace.kind !== 'created') continue;
          const source = path.join(from, workspace.folder);
          const target = path.join(to, workspace.folder);
          if (!(await isDirectory(source))) continue;
          if (await exists(target)) {
            failed.push({ name: workspace.name, error: `${target} already exists` });
            continue;
          }
          try {
            await moveFolder(source, target);
            moved.push(workspace.name);
          } catch (error) {
            failed.push({ name: workspace.name, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }
      return { stored: updated, result: { moved, failed } };
    });
  }
}

/** The former places of Companion home with `place` as the latest (or, `oldest`, kept first when absent). */
function rememberFormer(former: readonly string[] | undefined, place: string, oldest = false): string[] {
  const others = (former ?? []).filter((item) => path.resolve(item) !== path.resolve(place));
  if (oldest && others.length !== (former ?? []).length) return [...(former ?? [])];
  return (oldest ? [place, ...others] : [...others, place]).slice(-MAX_FORMER_COMPANION_HOMES);
}

let shared: UserWorkspaces | null = null;
export function userWorkspaces(): UserWorkspaces {
  shared ??= new UserWorkspaces();
  return shared;
}
