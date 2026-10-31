import type { ServerResponse } from 'node:http';

import { getHubDatabase } from '../../host/hub-database';
import type { HubOutboxEvent } from '../../host/hub-outbox';
import type { HubRouter } from '../hub-router';
import { registerChangeRequestRoutes } from '../routes/change-request-routes';
import type { ChangeRequestDomainEvent } from './change-request-events';
import type { ChangeRequestService } from './change-request-service';
import { changeRequestEventFromOutbox } from './change-request-outbox';
import { getChangeRequestRepository } from './change-request-repository';
import {
  createChangeRequestFeature,
  type ChangeRequestFeatureDependencies,
} from './create-change-request-feature';

export type RegisterChangeRequestFeatureDependencies = Omit<
  ChangeRequestFeatureDependencies,
  'repository'
> & {
  writeSseEvent: (res: ServerResponse, event: string, data: unknown) => void;
  nowIso: () => string;
  deliverEvent?: (event: ChangeRequestDomainEvent) => Promise<void>;
  log: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
};

export type RegisteredChangeRequestFeature = {
  handleOutboxEvent: (event: HubOutboxEvent) => Promise<boolean>;
  /** Null when the Hub database is unavailable. */
  service: ChangeRequestService | null;
  subscribeToChanges: ((observer: (event: ChangeRequestDomainEvent) => void) => () => void) | null;
  stop: () => Promise<void>;
};

export function registerChangeRequestFeature(
  apiRouter: HubRouter,
  dependencies: RegisterChangeRequestFeatureDependencies,
): RegisteredChangeRequestFeature {
  const database = getHubDatabase();
  if (!database) {
    registerChangeRequestRoutes(apiRouter, {
      service: null,
      githubMirrorService: null,
      writeSseEvent: dependencies.writeSseEvent,
      nowIso: dependencies.nowIso,
    });
    return {
      handleOutboxEvent: async () => false,
      service: null,
      subscribeToChanges: null,
      stop: async () => {},
    };
  }

  const observers = new Set<(event: ChangeRequestDomainEvent) => void>();
  const repository = getChangeRequestRepository();
  const feature = createChangeRequestFeature({
    ...dependencies,
    repository,
  });
  void feature.service.recover().catch((error: unknown) => {
    dependencies.log('warn', 'change request landing recovery failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  const handleOutboxEvent = async (outboxEvent: HubOutboxEvent): Promise<boolean> => {
    const event = changeRequestEventFromOutbox(outboxEvent);
    if (!event) return false;
    let hydratedEvent = event;
    try {
      const view = await feature.service.get(event.requestNumber);
      if (view.stateVersion === event.stateVersion) {
        hydratedEvent = { ...event, request: { ...event.request, ...view } };
      }
    } catch (error) {
      dependencies.log('warn', 'change request event hydration failed', {
        eventId: event.id,
        requestNumber: event.requestNumber,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await dependencies.deliverEvent?.(hydratedEvent);
    for (const observer of observers) {
      try {
        observer(hydratedEvent);
      } catch (error) {
        dependencies.log('warn', 'change request event observer failed', {
          eventId: event.id,
          requestNumber: event.requestNumber,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return true;
  };
  const subscribeToChanges = (observer: (event: ChangeRequestDomainEvent) => void) => {
    observers.add(observer);
    return () => {
      observers.delete(observer);
    };
  };
  registerChangeRequestRoutes(apiRouter, {
    service: feature.service,
    githubMirrorService: feature.githubMirrorService,
    writeSseEvent: dependencies.writeSseEvent,
    nowIso: dependencies.nowIso,
    subscribeToChanges,
  });
  return {
    handleOutboxEvent,
    service: feature.service,
    subscribeToChanges,
    stop: async () => observers.clear(),
  };
}
