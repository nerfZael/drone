import type { ChangeRequestAgentDefinition, ChangeRequestAgentRun } from '@drone/hub-model/change-requests';

import { requestJson } from '../http';

export type ChangeRequestAgentInput = Pick<ChangeRequestAgentDefinition, 'name' | 'initialMessage' | 'agentId' | 'model' | 'reasoning' | 'wakeOnReplies'>;

const JSON_HEADERS = { 'content-type': 'application/json' };

export function listChangeRequestAgents(): Promise<ChangeRequestAgentDefinition[]> {
  return requestJson<{ ok: true; agents: ChangeRequestAgentDefinition[] }>('/api/change-request-agents').then(
    (payload) => payload.agents,
  );
}

export function createChangeRequestAgent(input: ChangeRequestAgentInput): Promise<ChangeRequestAgentDefinition> {
  return requestJson<{ ok: true; agent: ChangeRequestAgentDefinition }>('/api/change-request-agents', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  }).then((payload) => payload.agent);
}

export function updateChangeRequestAgent(
  id: string,
  input: ChangeRequestAgentInput,
): Promise<ChangeRequestAgentDefinition> {
  return requestJson<{ ok: true; agent: ChangeRequestAgentDefinition }>(
    `/api/change-request-agents/${encodeURIComponent(id)}`,
    { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(input) },
  ).then((payload) => payload.agent);
}

export async function deleteChangeRequestAgent(id: string): Promise<void> {
  await requestJson(`/api/change-request-agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function listChangeRequestAgentRuns(requestNumber: number): Promise<ChangeRequestAgentRun[]> {
  return requestJson<{ ok: true; runs: ChangeRequestAgentRun[] }>(
    `/api/change-requests/${requestNumber}/agent-runs`,
  ).then((payload) => payload.runs);
}

/** Deletes the request's agent container and every agent chat in it; the next start makes a new one. */
export async function deleteChangeRequestAgentContainer(requestNumber: number): Promise<void> {
  await requestJson(`/api/change-requests/${requestNumber}/agent-container`, { method: 'DELETE' });
}

/** Deletes one agent's chat and drops it from the request's list. */
export async function deleteChangeRequestAgentRun(requestNumber: number, runId: string): Promise<void> {
  await requestJson(`/api/change-requests/${requestNumber}/agent-runs/${encodeURIComponent(runId)}`, { method: 'DELETE' });
}

/** Agent runs of several requests, by request number; requests without runs are left out. */
export function listChangeRequestAgentRunsFor(requestNumbers: readonly number[]): Promise<Record<number, ChangeRequestAgentRun[]>> {
  if (requestNumbers.length === 0) return Promise.resolve({});
  return requestJson<{ ok: true; runs: Record<number, ChangeRequestAgentRun[]> }>(
    `/api/change-request-agent-runs?requests=${requestNumbers.join(',')}`,
  ).then((payload) => payload.runs);
}

export function startChangeRequestAgent(requestNumber: number, agentId: string): Promise<ChangeRequestAgentRun> {
  return requestJson<{ ok: true; run: ChangeRequestAgentRun }>(`/api/change-requests/${requestNumber}/agent-runs`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ agentId }),
  }).then((payload) => payload.run);
}
