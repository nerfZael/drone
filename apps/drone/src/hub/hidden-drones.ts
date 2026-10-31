import { changeRequestAgentDroneMetadata } from './change-requests/agents/change-request-agent-drone-metadata';
import { isWorkflowChildDroneEntry } from './workflows/workflow-child-drone-metadata';

/** Drones the Hub runs for a feature (workflow children, change request agents): never listed, still openable. */
export function isHiddenDroneEntry(entry: unknown): boolean {
  return isWorkflowChildDroneEntry(entry) || changeRequestAgentDroneMetadata(entry) !== null;
}
