import { commitDroneMetadataPatch } from '../../drone-metadata-commands';

/** Tag on the hidden container that runs every agent chat of one change request. */
export type ChangeRequestAgentDroneMetadata = {
  requestId: string;
  requestNumber: number;
};

export function changeRequestAgentDroneMetadata(entry: unknown): ChangeRequestAgentDroneMetadata | null {
  const metadata = (entry as any)?.changeRequestAgents;
  if (!metadata || typeof metadata !== 'object') return null;
  const requestId = String(metadata.requestId ?? '').trim();
  const requestNumber = Number(metadata.requestNumber);
  if (!requestId || !Number.isSafeInteger(requestNumber) || requestNumber <= 0) return null;
  return { requestId, requestNumber };
}

export async function tagChangeRequestAgentDrone(input: {
  droneId: string;
  state: 'pending' | 'real';
  metadata: ChangeRequestAgentDroneMetadata;
}): Promise<void> {
  await commitDroneMetadataPatch({
    droneId: input.droneId,
    state: input.state,
    eventType: 'drone.change-request-agents.tagged',
    payload: { ...input.metadata },
    transform: (lifecycle) => ({
      ...lifecycle,
      changeRequestAgents: { ...input.metadata },
    }),
  });
}
