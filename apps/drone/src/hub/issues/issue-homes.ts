import { droneRootPath } from '../../host/paths';
import { NumberedHomes } from '../numbered-homes';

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

export class IssueHomes extends NumberedHomes {
  constructor(
    directory: () => string = () => droneRootPath('issue-homes'),
    archiveDirectory: () => string = () => droneRootPath('archive', 'issue-homes'),
  ) {
    super({ directory, archiveDirectory, folderPrefix: 'I-', workspacePrefix: ISSUE_HOME_WORKSPACE_PREFIX });
  }
}

let shared: IssueHomes | null = null;
export function issueHomes(): IssueHomes {
  shared ??= new IssueHomes();
  return shared;
}
