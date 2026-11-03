import { droneRootPath } from '../../host/paths';
import { NumberedHomes } from '../numbered-homes';

/**
 * Every change request has a home (`change-request-homes/CR-12`, workspace `host:change-request-home-12`): a place
 * for screenshots and notes that aren't part of the change. Its author chat writes there; everyone reads it.
 * Relative images in the request's description and comments load from the revision's files first, then from here.
 */
export const CHANGE_REQUEST_HOME_WORKSPACE_PREFIX = 'change-request-home-';

export class ChangeRequestHomes extends NumberedHomes {
  constructor(
    directory: () => string = () => droneRootPath('change-request-homes'),
    archiveDirectory: () => string = () => droneRootPath('archive', 'change-request-homes'),
  ) {
    super({ directory, archiveDirectory, folderPrefix: 'CR-', workspacePrefix: CHANGE_REQUEST_HOME_WORKSPACE_PREFIX });
  }
}

export function changeRequestHomeTargetId(number: number): string {
  return `host:${CHANGE_REQUEST_HOME_WORKSPACE_PREFIX}${number}`;
}

let shared: ChangeRequestHomes | null = null;
export function changeRequestHomes(): ChangeRequestHomes {
  shared ??= new ChangeRequestHomes();
  return shared;
}
