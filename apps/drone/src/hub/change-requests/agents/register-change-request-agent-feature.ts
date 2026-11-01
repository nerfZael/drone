import { getHubDatabase } from '../../../host/hub-database';
import type { HubRouter } from '../../hub-router';
import { changeRequestRouter } from '../../routes/change-request-routes';
import { ChangeRequestError } from '../change-request-error';
import type { ChangeRequestDomainEvent } from '../change-request-events';
import {
  ChangeRequestAgentService,
  type ChangeRequestAgentServiceDependencies,
} from './change-request-agent-service';
import { ChangeRequestAgentStore } from './change-request-agent-store';

export type RegisterChangeRequestAgentFeatureDependencies = Omit<
  ChangeRequestAgentServiceDependencies,
  'store' | 'changeRequests'
> & {
  changeRequests: ChangeRequestAgentServiceDependencies['changeRequests'] | null;
  /** Subscribes to change request events; returns the unsubscribe. */
  subscribeToChanges: ((observer: (event: ChangeRequestDomainEvent) => void) => () => void) | null;
};

export type RegisteredChangeRequestAgentFeature = {
  stop: () => Promise<void>;
};

const SWEEP_DELAY_MS = 60_000;

/** Settings → Change requests agents, their runs on a request, and their containers' cleanup. */
export function registerChangeRequestAgentFeature(
  apiRouter: HubRouter,
  dependencies: RegisterChangeRequestAgentFeatureDependencies,
): RegisteredChangeRequestAgentFeature {
  const database = getHubDatabase();
  const changeRequests = dependencies.changeRequests;
  const store = database && changeRequests ? new ChangeRequestAgentStore(database, dependencies.now) : null;
  const service =
    store && changeRequests
      ? new ChangeRequestAgentService({
          ...dependencies,
          changeRequests,
          store,
        })
      : null;
  const required = () => {
    if (!service) {
      throw new ChangeRequestError(
        'Change request agents are unavailable because the Hub database is unavailable.',
        503,
      );
    }
    return service;
  };
  const route = changeRequestRouter(apiRouter);

  route.get('/api/change-request-agents', async ({ json }) => {
    json(200, { ok: true, agents: required().listDefinitions() });
  });
  route.post('/api/change-request-agents', async ({ readJson, json }) => {
    json(201, { ok: true, agent: await required().createDefinition(await readJson()) });
  });
  route.patch('/api/change-request-agents/:agentId', async ({ params, readJson, json }) => {
    json(200, { ok: true, agent: await required().updateDefinition(params.agentId, await readJson()) });
  });
  route.delete('/api/change-request-agents/:agentId', async ({ params, json }) => {
    await required().deleteDefinition(params.agentId);
    json(200, { ok: true });
  });
  route.get('/api/change-request-agent-runs', async ({ url, json }) => {
    const numbers = [
      ...new Set(
        String(url.searchParams.get('requests') ?? '')
          .split(',')
          .filter((value) => value.trim())
          .map(requestNumber),
      ),
    ];
    if (numbers.length > 500) throw new ChangeRequestError('too many change requests');
    json(200, { ok: true, runs: await required().listRunsForRequests(numbers) });
  });
  route.get('/api/change-requests/:requestNumber/agent-runs', async ({ params, json }) => {
    json(200, { ok: true, runs: await required().listRuns(requestNumber(params.requestNumber)) });
  });
  route.delete('/api/change-requests/:requestNumber/agent-container', async ({ params, json }) => {
    json(200, { ok: true, ...(await required().deleteContainer(requestNumber(params.requestNumber))) });
  });
  route.delete('/api/change-requests/:requestNumber/agent-runs/:runId', async ({ params, json }) => {
    await required().deleteRun(requestNumber(params.requestNumber), params.runId);
    json(200, { ok: true });
  });
  route.post('/api/change-requests/:requestNumber/agent-runs', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const run = await required().start(requestNumber(params.requestNumber), String(body?.agentId ?? ''));
    json(202, { ok: true, run });
  });

  if (!service || !store) return { stop: async () => {} };
  void store
    .failInterruptedRuns('Interrupted by a Hub restart before it started. Start the agent again.')
    .catch((error: unknown) => {
      dependencies.log('warn', 'change request agent interrupted runs cleanup failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });

  const unsubscribe = dependencies.subscribeToChanges?.((event) => {
    if (event.eventType === 'change_request.comment.created') {
      void service.commented(event).catch((error: unknown) => {
        dependencies.log('warn', 'change request agent reply subscription failed', {
          requestNumber: event.requestNumber,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    if (event.eventType !== 'change_request.merged' && event.eventType !== 'change_request.closed') return;
    void service.requestCompleted(event.requestNumber).catch((error: unknown) => {
      dependencies.log('warn', 'change request agent cleanup failed', {
        requestNumber: event.requestNumber,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
  // After start-up settles: requests may have completed while the Hub was down.
  const sweepTimer = setTimeout(() => {
    void service.sweep().catch((error: unknown) => {
      dependencies.log('warn', 'change request agent sweep failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    void service.subscribeCommentedRuns().catch((error: unknown) => {
      dependencies.log('warn', 'change request agent reply subscriptions failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, SWEEP_DELAY_MS);
  sweepTimer.unref?.();

  return {
    stop: async () => {
      clearTimeout(sweepTimer);
      unsubscribe?.();
      await service.stop();
    },
  };
}

function requestNumber(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new ChangeRequestError('invalid change request number');
  return number;
}
