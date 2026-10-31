import type { DroneSummary } from '../types';

export function isWorkflowChildDrone(drone: DroneSummary | null | undefined): boolean {
  return Boolean(drone?.workflowChild);
}

/** Drones the Hub runs for a feature (workflow children, change request agents): kept off the sidebar, still openable. */
export function isHiddenDrone(drone: DroneSummary | null | undefined): boolean {
  return Boolean(drone?.workflowChild || drone?.changeRequestAgents);
}
