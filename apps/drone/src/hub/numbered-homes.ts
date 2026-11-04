import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Folders that belong to numbered things (issues, change requests): `<directory>/<folderPrefix><n>`, served as host
 * workspaces `host:<workspacePrefix><n>`. Made the first time something is written or someone is given access; a
 * deleted thing's folder moves into the archive.
 */
export class NumberedHomes {
  constructor(
    private readonly options: {
      directory: () => string;
      archiveDirectory: () => string;
      /** I- or CR-. */
      folderPrefix: string;
      /** issue-home- or change-request-home-. */
      workspacePrefix: string;
    },
  ) {}

  root(number: number): string {
    return path.join(this.options.directory(), `${this.options.folderPrefix}${number}`);
  }

  targetId(number: number): string {
    return `host:${this.options.workspacePrefix}${number}`;
  }

  numberOfTarget(targetId: string): number | null {
    const prefix = `host:${this.options.workspacePrefix}`;
    if (!targetId.startsWith(prefix)) return null;
    const number = Number(targetId.slice(prefix.length));
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  }

  async ensure(number: number): Promise<string> {
    const root = this.root(number);
    await fs.mkdir(root, { recursive: true });
    return root;
  }

  async exists(number: number): Promise<boolean> {
    try {
      return (await fs.stat(this.root(number))).isDirectory();
    } catch {
      return false;
    }
  }

  /** Homes that exist now. */
  async list(): Promise<Array<{ number: number; root: string }>> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.options.directory());
    } catch {
      return [];
    }
    const pattern = new RegExp(`^${this.options.folderPrefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}(\\d+)$`);
    return entries.flatMap((entry) => {
      const match = pattern.exec(entry);
      return match ? [{ number: Number(match[1]), root: path.join(this.options.directory(), entry) }] : [];
    });
  }

  /** Where an archived home went (the latest, if archived more than once), or null. */
  async archivedRoot(number: number): Promise<string | null> {
    const prefix = `${this.options.folderPrefix}${number}-`;
    let entries: string[];
    try {
      entries = await fs.readdir(this.options.archiveDirectory());
    } catch {
      return null;
    }
    const stamps = entries
      .filter((entry) => entry.startsWith(prefix) && /^\d+$/.test(entry.slice(prefix.length)))
      .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));
    return stamps[0] ? path.join(this.options.archiveDirectory(), stamps[0]) : null;
  }

  /** The folder goes into the archive. Answers where it went, or null when there was none. */
  async archive(number: number): Promise<string | null> {
    const root = this.root(number);
    try {
      await fs.access(root);
    } catch {
      return null;
    }
    const target = path.join(this.options.archiveDirectory(), `${this.options.folderPrefix}${number}-${Date.now()}`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.rename(root, target);
    } catch (error: any) {
      if (error?.code !== 'EXDEV') throw error;
      await fs.cp(root, target, { recursive: true });
      await fs.rm(root, { recursive: true, force: true });
    }
    return target;
  }

  /**
   * Where a path inside a home really is, following links; null when that is outside the home (a link out of it, or
   * `..`) or nothing is there.
   */
  async resolveInside(number: number, relativeRaw: string, rootOverride?: string): Promise<string | null> {
    const root = rootOverride ?? this.root(number);
    const target = path.resolve(root, String(relativeRaw ?? '').replace(/^\/+/, ''));
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;
    try {
      const [realRoot, realTarget] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
      return realTarget === realRoot || realTarget.startsWith(`${realRoot}${path.sep}`) ? realTarget : null;
    } catch {
      return null;
    }
  }

  /**
   * A file's text or a folder's entries inside a home, for agents that may read it without a grant. Paths outside
   * the home are refused; big files answer their size only.
   */
  async read(
    number: number,
    relativeRaw: string,
    maxBytes: number,
    /** Read an archived home here instead. */
    rootOverride?: string,
  ): Promise<
    | { kind: 'directory'; path: string; entries: Array<{ name: string; directory: boolean }> }
    | { kind: 'file'; path: string; size: number; content: string | null; truncated?: boolean }
    | { kind: 'outside' }
    | { kind: 'missing'; path: string }
  > {
    const root = rootOverride ?? this.root(number);
    const relative = String(relativeRaw ?? '').replace(/^\/+/, '');
    const target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) return { kind: 'outside' };
    let stat;
    try {
      stat = await fs.stat(target);
    } catch {
      return relative ? { kind: 'missing', path: relative } : { kind: 'directory', path: '', entries: [] };
    }
    // A link inside the home must not reach out of it.
    const real = await this.resolveInside(number, relative, rootOverride);
    if (!real) return { kind: 'outside' };
    if (stat.isDirectory()) {
      const entries = await fs.readdir(real, { withFileTypes: true });
      return { kind: 'directory', path: relative, entries: entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() })) };
    }
    if (stat.size > maxBytes) return { kind: 'file', path: relative, size: stat.size, content: null, truncated: true };
    return { kind: 'file', path: relative, size: stat.size, content: await fs.readFile(real, 'utf8') };
  }
}
