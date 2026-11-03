import fs from 'node:fs/promises';
import path from 'node:path';
import { droneRootPath } from '../../host/paths';

/**
 * Every issue has a home: a folder of its own (`issue-homes/I-12`), made the first time something is written to it or
 * someone is given access. It is a workspace like a chat's home (`host:issue-home-12`): images and files in the
 * issue's description and comments load from it. When the issue is deleted, the folder moves into the archive.
 */
export const ISSUE_HOME_WORKSPACE_PREFIX = 'issue-home-';

export type IssueHome = { number: number; root: string };

export function issueHomeTargetId(number: number): string {
  return `host:${ISSUE_HOME_WORKSPACE_PREFIX}${number}`;
}

export function issueNumberOfTarget(targetId: string): number | null {
  const prefix = `host:${ISSUE_HOME_WORKSPACE_PREFIX}`;
  if (!targetId.startsWith(prefix)) return null;
  const number = Number(targetId.slice(prefix.length));
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export class IssueHomes {
  constructor(
    private readonly directory: () => string = () => droneRootPath('issue-homes'),
    private readonly archiveDirectory: () => string = () => droneRootPath('archive', 'issue-homes'),
  ) {}

  root(number: number): string {
    return path.join(this.directory(), `I-${number}`);
  }

  async ensure(number: number): Promise<string> {
    const root = this.root(number);
    await fs.mkdir(root, { recursive: true });
    return root;
  }

  /** Homes that exist now. */
  async list(): Promise<IssueHome[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.directory());
    } catch {
      return [];
    }
    return entries.flatMap((entry) => {
      const match = /^I-(\d+)$/.exec(entry);
      return match ? [{ number: Number(match[1]), root: path.join(this.directory(), entry) }] : [];
    });
  }

  /** A deleted issue's home goes into the archive, beside archived chat homes. Answers where it went, or null. */
  async archive(number: number): Promise<string | null> {
    const root = this.root(number);
    try {
      await fs.access(root);
    } catch {
      return null;
    }
    const target = path.join(this.archiveDirectory(), `I-${number}-${Date.now()}`);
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
}

let shared: IssueHomes | null = null;
export function issueHomes(): IssueHomes {
  shared ??= new IssueHomes();
  return shared;
}
