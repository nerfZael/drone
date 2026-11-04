import { CHANGE_REQUEST_AUTHOR_SUBSCRIPTION_INTENT } from '../change-requests/change-request-author-subscription';
import { subscriptionRunCapacitySql } from './subscription-run-capacity';
import { readPendingSubscriptionDeliveries } from './pending-subscription-deliveries';
import { hubChangeEvents } from '../hub-change-events';
import {
  customEventMatchesSource,
  customEventSearchText,
  type CustomEventInfo,
} from './custom-events';
import { PROMPT_QUEUE_MIGRATIONS } from '../../host/prompt-queue-repository';
import crypto from 'node:crypto';
import { effectiveEventDeliveryModes, resourceSubscriptionDeliveryMode } from './resource-subscription-delivery';
import { channelEventReachesSubscriber, type ChannelEventRouting } from '../channels/channel-model';

import {
  applyHubDatabaseMigrations,
  type HubDatabase,
  type HubDatabaseConnection,
  type HubDatabaseMigration,
} from '../../host/hub-database';
import {
  parseResourceSubscriptionPauseReasons,
  resourceRef,
  type ResourceEvent,
  type ResourceSubscription,
  type ResourceSubscriptionEventType,
  type ResourceSubscriptionProvider,
  type ResourceSubscriptionSettings,
  type ResourceSubscriptionStatus,
  type ResourceSubscriptionSubscriber,
  type ResourceSubscriptionType,
} from './resource-subscription-types';
import { isTerminalResourceSubscriptionEvent } from './resource-subscription-capabilities';
import { deliveryReleasableParams, deliveryReleasableSql } from './subscription-settle';
import { workspaceEventReachesSubscriber } from './workspace-file-subscription';
import {
  failPendingResourceSubscriptionDeliveries,
  ResourceSubscriptionLifecycleRepository,
} from './resource-subscription-lifecycle-repository';

type ResourceSubscriptionUpsertInput = {
  subscriber: ResourceSubscriptionSubscriber;
  provider: ResourceSubscriptionProvider;
  resourceType: ResourceSubscriptionType;
  resourceId: string;
  resourceConfig?: Record<string, unknown>;
  events: ResourceSubscriptionEventType[];
  intent: string;
  cursor?: Record<string, unknown>;
  nextEventAt?: string | null;
  /** Undefined keeps what an existing subscription has; null uses the Hub's batch window. */
  settleMs?: number | null;
  initialPollCursor?: {
    provider: ResourceSubscriptionProvider;
    resourceType: ResourceSubscriptionType;
    resourceId: string;
    cursor: Record<string, unknown>;
  };
  maxActive: number;
};

export type ResourceSubscriptionBatchItem = {
  deliveryId: string;
  subscription: ResourceSubscription;
  event: ResourceEvent;
};

export type ResourceSubscriptionBatch = {
  id: string;
  subscriber: ResourceSubscriptionSubscriber;
  promptId: string;
  items: ResourceSubscriptionBatchItem[];
};

export type ResourceSubscriptionBatchRejection = {
  deliveryId: string;
  error: string;
  permanent: boolean;
};

export type ChatResourceLocation = {
  chatId: string;
  droneId: string;
  chatName: string;
  droneName?: string;
  droneChatCount?: number;
};

export const RESOURCE_SUBSCRIPTION_MIGRATIONS: readonly HubDatabaseMigration[] = [
  {
    version: 1,
    name: 'durable resource subscriptions',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE resource_subscriptions (
          id TEXT NOT NULL PRIMARY KEY,
          subscriber_chat_id TEXT NOT NULL,
          subscriber_drone_id TEXT NOT NULL,
          subscriber_chat_name TEXT NOT NULL,
          provider TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          events_json TEXT NOT NULL,
          intent TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'cancelled', 'paused')),
          cursor_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          last_error TEXT,
          UNIQUE (subscriber_chat_id, provider, resource_type, resource_id)
        );

        CREATE INDEX idx_resource_subscriptions_active_resource
          ON resource_subscriptions (status, provider, resource_type, resource_id);
        CREATE INDEX idx_resource_subscriptions_subscriber
          ON resource_subscriptions (subscriber_chat_id, status, updated_at);

        CREATE TABLE resource_events (
          id TEXT NOT NULL PRIMARY KEY,
          provider_event_id TEXT NOT NULL UNIQUE,
          provider TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          parent_resource_id TEXT,
          event_type TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          summary TEXT NOT NULL,
          provider_content_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX idx_resource_events_resource
          ON resource_events (provider, resource_type, resource_id, occurred_at);
        CREATE INDEX idx_resource_events_created
          ON resource_events (created_at);

        CREATE TABLE subscription_deliveries (
          id TEXT NOT NULL PRIMARY KEY,
          subscription_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('pending', 'processing', 'delivered', 'failed')),
          available_at TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          next_attempt_at TEXT NOT NULL,
          batch_id TEXT,
          delivered_at TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (subscription_id, event_id),
          FOREIGN KEY (subscription_id) REFERENCES resource_subscriptions(id) ON DELETE CASCADE,
          FOREIGN KEY (event_id) REFERENCES resource_events(id) ON DELETE CASCADE
        );

        CREATE INDEX idx_subscription_deliveries_pending
          ON subscription_deliveries (state, available_at, next_attempt_at, created_at);

        CREATE TABLE subscription_batches (
          id TEXT NOT NULL PRIMARY KEY,
          subscriber_chat_id TEXT NOT NULL,
          subscriber_drone_id TEXT NOT NULL,
          subscriber_chat_name TEXT NOT NULL,
          prompt_id TEXT NOT NULL UNIQUE,
          delivery_ids_json TEXT NOT NULL,
          event_count INTEGER NOT NULL CHECK (event_count > 0),
          state TEXT NOT NULL CHECK (state IN ('processing', 'delivered', 'failed')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          delivered_at TEXT,
          last_error TEXT
        );

        CREATE INDEX idx_subscription_batches_subscriber_created
          ON subscription_batches (subscriber_chat_id, created_at);

        CREATE TABLE resource_poll_cursors (
          provider TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          cursor_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_error TEXT,
          PRIMARY KEY (provider, resource_type, resource_id)
        );
      `);
    },
  },
  {
    version: 2,
    name: 'resource subscription pause reasons',
    migrate(connection) {
      connection.exec(`
        ALTER TABLE resource_subscriptions
          ADD COLUMN pause_reasons_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE resource_subscriptions
          ADD COLUMN delivery_after TEXT;
      `);
    },
  },
  {
    version: 3,
    name: 'scheduled resource subscriptions',
    migrate(connection) {
      connection.exec(`
        ALTER TABLE resource_subscriptions
          ADD COLUMN resource_config_json TEXT NOT NULL DEFAULT '{}';
        ALTER TABLE resource_subscriptions
          ADD COLUMN next_event_at TEXT;

        CREATE INDEX idx_resource_subscriptions_due
          ON resource_subscriptions (next_event_at, id)
          WHERE status = 'active' AND provider = 'drone-hub'
            AND resource_type = 'cron' AND next_event_at IS NOT NULL;
      `);
    },
  },
  {
    version: 4,
    name: 'custom event catalog',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE custom_event_catalog (
          name TEXT NOT NULL PRIMARY KEY,
          description TEXT NOT NULL,
          search_text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_emitted_at TEXT
        );
        CREATE INDEX idx_custom_events_source_time
          ON resource_events (json_extract(provider_content_json, '$.source.chatId'), created_at)
          WHERE resource_type = 'custom_event' AND provider = 'drone-hub';
      `);
    },
  },
  {
    version: 5,
    name: 'per-subscription settle time',
    migrate(connection) {
      connection.exec(`
        ALTER TABLE resource_subscriptions ADD COLUMN settle_ms INTEGER;
      `);
    },
  },
  {
    version: 6,
    name: 'rename archived pause reasons to trashed',
    migrate(connection) {
      connection.exec(`
        UPDATE resource_subscriptions
        SET pause_reasons_json = replace(pause_reasons_json, '_archived"', '_trashed"')
        WHERE pause_reasons_json LIKE '%archived%';
      `);
    },
  },  {
    version: 7,
    name: 'change request authors hear about comment edits',
    migrate(connection) {
      // Subscriptions a change request's own chat got: they gain the edit event, and the intent that names it.
      const rows = connection
        .prepare(
          `SELECT id, events_json FROM resource_subscriptions
           WHERE provider = 'drone-hub' AND resource_type = 'change_request' AND intent LIKE 'You created this change request.%'`,
        )
        .all() as Array<{ id: string; events_json: string }>;
      const update = connection.prepare('UPDATE resource_subscriptions SET events_json = ?, intent = ? WHERE id = ?');
      for (const row of rows) {
        const events = parseEvents(row.events_json);
        if (!events.includes('change_request.comment.created') || events.includes('change_request.comment.edited')) continue;
        const next = [...events];
        next.splice(next.indexOf('change_request.comment.created') + 1, 0, 'change_request.comment.edited');
        update.run(JSON.stringify(next), CHANGE_REQUEST_AUTHOR_SUBSCRIPTION_INTENT, row.id);
      }
    },
  },
];

type SubscriptionRow = {
  id: string;
  subscriber_chat_id: string;
  subscriber_drone_id: string;
  subscriber_chat_name: string;
  provider: ResourceSubscriptionProvider;
  resource_type: ResourceSubscriptionType;
  resource_id: string;
  resource_config_json: string;
  events_json: string;
  intent: string;
  status: ResourceSubscriptionStatus;
  pause_reasons_json: string;
  delivery_after: string | null;
  cursor_json: string;
  next_event_at: string | null;
  settle_ms: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  last_error: string | null;
};

type EventRow = {
  id: string;
  provider_event_id: string;
  provider: ResourceSubscriptionProvider;
  resource_type: ResourceSubscriptionType;
  resource_id: string;
  parent_resource_id: string | null;
  event_type: ResourceSubscriptionEventType;
  occurred_at: string;
  summary: string;
  provider_content_json: string;
};

type DeliveryJoinRow = EventRow & {
  delivery_id: string;
  subscription_id: string;
  subscriber_chat_id: string;
  subscriber_drone_id: string;
  subscriber_chat_name: string;
  subscription_provider: ResourceSubscriptionProvider;
  subscription_resource_type: ResourceSubscriptionType;
  subscription_resource_id: string;
  resource_config_json: string;
  events_json: string;
  intent: string;
  status: ResourceSubscriptionStatus;
  pause_reasons_json: string;
  delivery_after: string | null;
  cursor_json: string;
  next_event_at: string | null;
  settle_ms: number | null;
  subscription_created_at: string;
  subscription_updated_at: string;
  completed_at: string | null;
  last_error: string | null;
};

export class ResourceSubscriptionRepository {
  private readonly lifecycleRepository: ResourceSubscriptionLifecycleRepository;

  constructor(private readonly database: HubDatabase) {
    // Batch recovery and run accounting use durable prompt submission receipts.
    this.database.read((connection) =>
      applyHubDatabaseMigrations(connection, PROMPT_QUEUE_MIGRATIONS, 'prompts'),
    );
    this.database.read((connection) =>
      applyHubDatabaseMigrations(
        connection,
        RESOURCE_SUBSCRIPTION_MIGRATIONS,
        'resource-subscriptions',
      ),
    );
    this.lifecycleRepository = new ResourceSubscriptionLifecycleRepository(database);
  }

  resolveChatResource(resourceIdRaw: string): ChatResourceLocation | null {
    const resourceId = cleanString(resourceIdRaw);
    if (!resourceId) return null;
    return this.resolveChatResources([resourceId]).get(resourceId) ?? null;
  }

  resolveChatResources(resourceIdsRaw: string[]): Map<string, ChatResourceLocation> {
    const resourceIds = [
      ...new Set(resourceIdsRaw.map((resourceId) => cleanString(resourceId)).filter(Boolean)),
    ];
    if (resourceIds.length === 0) return new Map();
    return this.database.read((connection) => {
      type ResourceLocationRow = {
        drone_id: string;
        chat_name: string;
        chat_id: string;
        drone_name?: string | null;
        drone_chat_count: number;
      };
      const placeholders = resourceIds.map(() => '?').join(', ');
      let rows: ResourceLocationRow[];
      try {
        rows = connection
          .prepare(
            `
            WITH chat_counts AS (
              SELECT drone_id, COUNT(*) AS count
              FROM canonical_chats
              GROUP BY drone_id
            )
            SELECT c.drone_id, c.chat_name,
              json_extract(c.metadata_json, '$.id') AS chat_id,
              d.name AS drone_name,
              counts.count AS drone_chat_count
            FROM canonical_chats c
            INNER JOIN chat_counts counts ON counts.drone_id = c.drone_id
            LEFT JOIN hub_canonical_drones d ON d.drone_id = c.drone_id
            WHERE json_extract(c.metadata_json, '$.id') IN (${placeholders})
          `,
          )
          .all(...resourceIds) as ResourceLocationRow[];
      } catch {
        // Older or partially initialized stores may not have the lifecycle read model yet.
        rows = connection
          .prepare(
            `
            WITH chat_counts AS (
              SELECT drone_id, COUNT(*) AS count
              FROM canonical_chats
              GROUP BY drone_id
            )
            SELECT c.drone_id, c.chat_name,
              json_extract(c.metadata_json, '$.id') AS chat_id,
              counts.count AS drone_chat_count
            FROM canonical_chats c
            INNER JOIN chat_counts counts ON counts.drone_id = c.drone_id
            WHERE json_extract(c.metadata_json, '$.id') IN (${placeholders})
          `,
          )
          .all(...resourceIds) as ResourceLocationRow[];
      }
      return new Map(
        rows.map((row) => [
          row.chat_id,
          {
            chatId: row.chat_id,
            droneId: row.drone_id,
            chatName: row.chat_name,
            ...(cleanString(row.drone_name) ? { droneName: cleanString(row.drone_name) } : {}),
            ...(row.drone_chat_count > 0 ? { droneChatCount: row.drone_chat_count } : {}),
          },
        ]),
      );
    });
  }

  get(idRaw: string, subscriberChatId?: string): ResourceSubscription | null {
    const id = cleanString(idRaw);
    if (!id) return null;
    return this.database.read((connection) => {
      const row = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE id = ? ${subscriberChatId ? 'AND subscriber_chat_id = ?' : ''}
        `,
        )
        .get(...(subscriberChatId ? [id, subscriberChatId] : [id])) as SubscriptionRow | undefined;
      return subscriptionFromRow(row);
    });
  }

  list(subscriberChatId: string, includeInactive = false): ResourceSubscription[] {
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE subscriber_chat_id = ? ${includeInactive ? '' : "AND status IN ('active', 'paused')"}
          ORDER BY updated_at DESC, id DESC
        `,
        )
        .all(subscriberChatId) as SubscriptionRow[];
      return rows.map(subscriptionFromRow).filter(isPresent);
    });
  }

  /** Active and paused subscriptions to one resource, from any subscriber. */
  listForResource(
    provider: ResourceSubscriptionProvider,
    resourceType: ResourceSubscriptionType,
    resourceId: string,
  ): ResourceSubscription[] {
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE provider = ? AND resource_type = ? AND resource_id = ? AND status IN ('active', 'paused')
          ORDER BY created_at, id
        `,
        )
        .all(provider, resourceType, resourceId) as SubscriptionRow[];
      return rows.map(subscriptionFromRow).filter(isPresent);
    });
  }

  listActiveOfType(
    provider: ResourceSubscriptionProvider,
    resourceType: ResourceSubscriptionType,
  ): ResourceSubscription[] {
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE status = 'active' AND provider = ? AND resource_type = ?
          ORDER BY created_at, id
        `,
        )
        .all(provider, resourceType) as SubscriptionRow[];
      return rows.map(subscriptionFromRow).filter(isPresent);
    });
  }

  /**
   * Says on every active subscription to a resource why it is not being followed now. Null clears only errors that
   * start with `ownPrefix` (ones set here), leaving any other error in place.
   */
  async setResourceError(
    provider: ResourceSubscriptionProvider,
    resourceType: ResourceSubscriptionType,
    resourceId: string,
    error: string | null,
    ownPrefix: string,
  ): Promise<void> {
    await this.database.writeTransaction('set resource subscription error', (connection) => {
      connection
        .prepare(
          `
          UPDATE resource_subscriptions SET last_error = ?
          WHERE provider = ? AND resource_type = ? AND resource_id = ? AND status = 'active'
            AND last_error IS NOT ?
            AND (? IS NOT NULL OR substr(last_error, 1, length(?)) = ?)
        `,
        )
        .run(error, provider, resourceType, resourceId, error, error, ownPrefix, ownPrefix);
    });
  }

  listActive(provider?: ResourceSubscriptionProvider): ResourceSubscription[] {
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE status = 'active' ${provider ? 'AND provider = ?' : ''}
          ORDER BY created_at, id
        `,
        )
        .all(...(provider ? [provider] : [])) as SubscriptionRow[];
      return rows.map(subscriptionFromRow).filter(isPresent);
    });
  }

  listDueCron(now = new Date()): ResourceSubscription[] {
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE status = 'active' AND provider = 'drone-hub' AND resource_type = 'cron'
            AND next_event_at IS NOT NULL AND next_event_at <= ?
            AND (delivery_after IS NULL OR next_event_at >= delivery_after)
          ORDER BY next_event_at, id
        `,
        )
        .all(now.toISOString()) as SubscriptionRow[];
      return rows.map(subscriptionFromRow).filter(isPresent);
    });
  }

  listCustomEvents(input: { query?: string; after?: string; limit: number }): CustomEventInfo[] {
    const words = customEventSearchText(input.query ?? '')
      .split(' ')
      .filter(Boolean);
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
        SELECT * FROM custom_event_catalog
        WHERE name > ? ${words.map(() => 'AND instr(search_text, ?) > 0').join(' ')}
        ORDER BY name LIMIT ?
      `,
        )
        .all(input.after ?? '', ...words, input.limit) as Array<{
        name: string;
        description: string;
        created_at: string;
        last_emitted_at: string | null;
      }>;
      return rows.map((row) => ({
        name: row.name,
        description: row.description,
        createdAt: row.created_at,
        lastEmittedAt: row.last_emitted_at,
      }));
    });
  }

  getCustomEventHistory(input: {
    name: string;
    readableDroneIds: string[] | null;
    sourceDroneId?: string;
    sourceChatId?: string;
    since?: string;
    until?: string;
    after?: { occurredAt: string; eventId: string };
    limit: number;
  }): ResourceEvent[] {
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
        SELECT * FROM resource_events
        WHERE provider = 'drone-hub' AND resource_type = 'custom_event'
          AND resource_id = ?
          AND (? IS NULL OR json_extract(provider_content_json, '$.source.droneId') IN (SELECT value FROM json_each(?)))
          AND (? IS NULL OR json_extract(provider_content_json, '$.source.droneId') = ?)
          AND (? IS NULL OR json_extract(provider_content_json, '$.source.chatId') = ?)
          AND (? IS NULL OR occurred_at >= ?)
          AND (? IS NULL OR occurred_at <= ?)
          AND (? IS NULL OR (occurred_at, id) < (?, ?))
        ORDER BY occurred_at DESC, id DESC LIMIT ?
      `,
        )
        .all(
          input.name,
          input.readableDroneIds === null ? null : JSON.stringify(input.readableDroneIds),
          JSON.stringify(input.readableDroneIds),
          input.sourceDroneId ?? null,
          input.sourceDroneId ?? null,
          input.sourceChatId ?? null,
          input.sourceChatId ?? null,
          input.since ?? null,
          input.since ?? null,
          input.until ?? null,
          input.until ?? null,
          input.after?.occurredAt ?? null,
          input.after?.occurredAt ?? null,
          input.after?.eventId ?? null,
          input.limit,
        ) as EventRow[];
      return rows.map(eventFromRow);
    });
  }

  private registerCustomEvent(
    connection: HubDatabaseConnection,
    name: string,
    description: string,
  ): void {
    // Names/descriptions are shared Hub catalog metadata. The first nonempty description wins.
    connection
      .prepare(
        `
      INSERT INTO custom_event_catalog (name, description, search_text, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET description = CASE
        WHEN custom_event_catalog.description = '' THEN excluded.description
        ELSE custom_event_catalog.description END,
        search_text = CASE WHEN custom_event_catalog.description = '' THEN excluded.search_text
        ELSE custom_event_catalog.search_text END
    `,
      )
      .run(
        name,
        description,
        customEventSearchText(`${name} ${description}`),
        new Date().toISOString(),
      );
  }

  async subscribeCustomEvent(input: ResourceSubscriptionUpsertInput, description: string) {
    return await this.database.writeTransaction('subscribe to custom event', (connection) => {
      const result = this.upsertInTransaction(connection, input);
      this.registerCustomEvent(connection, input.resourceId, description);
      return result;
    });
  }

  async emitCustomEvent(
    event: ResourceEvent,
    description: string,
  ): Promise<{ emitted: boolean; event: ResourceEvent }> {
    return await this.database.writeTransaction('emit custom event', (connection) => {
      const existing = connection
        .prepare('SELECT * FROM resource_events WHERE provider_event_id = ?')
        .get(event.providerEventId) as EventRow | undefined;
      if (existing) {
        const previous = eventFromRow(existing);
        if (
          JSON.stringify(previous.providerContent.data) !==
          JSON.stringify(event.providerContent.data)
        ) {
          throw new Error('idempotencyKey was already used with different custom event data');
        }
        return { emitted: false, event: previous };
      }
      const source = event.providerContent.source as ResourceSubscriptionSubscriber;
      const count = connection
        .prepare(
          `
        SELECT COUNT(*) AS count FROM resource_events
        WHERE resource_type = 'custom_event' AND provider = 'drone-hub'
          AND json_extract(provider_content_json, '$.source.chatId') = ? AND created_at >= ?
      `,
        )
        .get(source.chatId, new Date(Date.now() - 60 * 60_000).toISOString()) as { count: number };
      if (count.count >= 1000)
        throw new Error('custom event emission limit reached (1000 per conversation per hour)');
      this.registerCustomEvent(connection, event.resourceId, description);
      this.appendEventInTransaction(connection, event);
      connection
        .prepare('UPDATE custom_event_catalog SET last_emitted_at = ? WHERE name = ?')
        .run(event.occurredAt, event.resourceId);
      return { emitted: true, event };
    });
  }

  async upsert(
    input: ResourceSubscriptionUpsertInput,
  ): Promise<{ created: boolean; subscription: ResourceSubscription }> {
    return await this.database.writeTransaction('upsert resource subscription', (connection) =>
      this.upsertInTransaction(connection, input),
    );
  }

  upsertInTransaction(
    connection: HubDatabaseConnection,
    input: ResourceSubscriptionUpsertInput,
  ): { created: boolean; subscription: ResourceSubscription } {
    const now = new Date().toISOString();
    const current = connection
      .prepare(
        `
          SELECT * FROM resource_subscriptions
          WHERE subscriber_chat_id = ? AND provider = ? AND resource_type = ? AND resource_id = ?
        `,
      )
      .get(input.subscriber.chatId, input.provider, input.resourceType, input.resourceId) as
      | SubscriptionRow
      | undefined;
    if (!current || (current.status !== 'active' && current.status !== 'paused')) {
      const count = connection
        .prepare(
          `
            SELECT COUNT(*) AS count FROM resource_subscriptions
            WHERE subscriber_chat_id = ? AND status IN ('active', 'paused')
          `,
        )
        .get(input.subscriber.chatId) as { count: number };
      if (Number(count.count) >= input.maxActive) {
        throw new Error(`active subscription limit reached (max ${input.maxActive})`);
      }
    }
    const id = current?.id ?? crypto.randomUUID();
    const createdAt = current?.created_at ?? now;
    const resetPollCursor = input.initialPollCursor
      ? !connection
          .prepare(
            `
              SELECT 1 FROM resource_subscriptions
              WHERE status = 'active' AND provider = 'github'
                AND (
                  (resource_type = 'repository' AND resource_id = ?)
                  OR (
                    resource_type = 'pull_request'
                    AND instr(resource_id, ? || '#') = 1
                  )
                )
              LIMIT 1
            `,
          )
          .get(input.initialPollCursor.resourceId, input.initialPollCursor.resourceId)
      : false;
    const nextStatus = current?.status === 'paused' ? 'paused' : 'active';
    const pauseReasons =
      current?.status === 'paused'
        ? parseResourceSubscriptionPauseReasons(current.pause_reasons_json)
        : [];
    connection
      .prepare(
        `
          INSERT INTO resource_subscriptions (
            id, subscriber_chat_id, subscriber_drone_id, subscriber_chat_name,
            provider, resource_type, resource_id, resource_config_json, events_json,
            intent, status, pause_reasons_json, delivery_after, cursor_json,
            next_event_at, settle_ms, created_at, updated_at, completed_at, last_error
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL)
          ON CONFLICT (subscriber_chat_id, provider, resource_type, resource_id)
          DO UPDATE SET
            subscriber_drone_id = excluded.subscriber_drone_id,
            subscriber_chat_name = excluded.subscriber_chat_name,
            resource_config_json = excluded.resource_config_json,
            events_json = excluded.events_json,
            intent = excluded.intent,
            status = excluded.status,
            pause_reasons_json = excluded.pause_reasons_json,
            delivery_after = CASE
              WHEN resource_subscriptions.status = 'paused'
                THEN resource_subscriptions.delivery_after
              ELSE excluded.delivery_after
            END,
            cursor_json = excluded.cursor_json,
            next_event_at = excluded.next_event_at,
            settle_ms = excluded.settle_ms,
            updated_at = excluded.updated_at,
            completed_at = NULL,
            last_error = NULL
        `,
      )
      .run(
        id,
        input.subscriber.chatId,
        input.subscriber.droneId,
        input.subscriber.chatName,
        input.provider,
        input.resourceType,
        input.resourceId,
        JSON.stringify(input.resourceConfig ?? {}),
        JSON.stringify(input.events),
        input.intent,
        nextStatus,
        JSON.stringify(pauseReasons),
        JSON.stringify(input.cursor ?? parseObject(current?.cursor_json)),
        input.nextEventAt ?? null,
        input.settleMs !== undefined ? input.settleMs : (current?.settle_ms ?? null),
        createdAt,
        now,
      );
    if (input.initialPollCursor) {
      connection
        .prepare(
          resetPollCursor
            ? `
            INSERT INTO resource_poll_cursors (
              provider, resource_type, resource_id, cursor_json, updated_at, last_error
            ) VALUES (?, ?, ?, ?, ?, NULL)
            ON CONFLICT (provider, resource_type, resource_id)
            DO UPDATE SET cursor_json = excluded.cursor_json,
              updated_at = excluded.updated_at, last_error = NULL
          `
            : `
            INSERT OR IGNORE INTO resource_poll_cursors (
              provider, resource_type, resource_id, cursor_json, updated_at, last_error
            ) VALUES (?, ?, ?, ?, ?, NULL)
          `,
        )
        .run(
          input.initialPollCursor.provider,
          input.initialPollCursor.resourceType,
          input.initialPollCursor.resourceId,
          JSON.stringify(input.initialPollCursor.cursor),
          now,
        );
    }
    const stored = connection
      .prepare('SELECT * FROM resource_subscriptions WHERE id = ?')
      .get(id) as SubscriptionRow;
    return { created: !current, subscription: subscriptionFromRow(stored)! };
  }

  async update(input: {
    id: string;
    subscriberChatId: string;
    events?: ResourceSubscriptionEventType[];
    intent?: string;
    resourceConfig?: Record<string, unknown>;
    /** Null goes back to the Hub's batch window. */
    settleMs?: number | null;
  }): Promise<ResourceSubscription | null> {
    const now = new Date().toISOString();
    return await this.database.writeTransaction('update resource subscription', (connection) => {
      const row = connection
        .prepare('SELECT * FROM resource_subscriptions WHERE id = ? AND subscriber_chat_id = ?')
        .get(input.id, input.subscriberChatId) as SubscriptionRow | undefined;
      if (!row) return null;
      connection
        .prepare(
          `
          UPDATE resource_subscriptions
          SET events_json = ?, intent = ?, resource_config_json = ?, settle_ms = ?, updated_at = ?
          WHERE id = ?
        `,
        )
        .run(
          JSON.stringify(input.events ?? parseEvents(row.events_json)),
          input.intent ?? row.intent,
          input.resourceConfig ? JSON.stringify(input.resourceConfig) : row.resource_config_json,
          input.settleMs !== undefined ? input.settleMs : row.settle_ms,
          now,
          row.id,
        );
      return subscriptionFromRow(
        connection.prepare('SELECT * FROM resource_subscriptions WHERE id = ?').get(row.id) as
          | SubscriptionRow
          | undefined,
      );
    });
  }

  async cancel(id: string, subscriberChatId: string): Promise<ResourceSubscription | null> {
    return await this.cancelWithStatusGuard(id, subscriberChatId, false);
  }

  async cancelActive(id: string, subscriberChatId: string): Promise<ResourceSubscription | null> {
    return await this.cancelWithStatusGuard(id, subscriberChatId, true);
  }

  private async cancelWithStatusGuard(
    id: string,
    subscriberChatId: string,
    activeOnly: boolean,
  ): Promise<ResourceSubscription | null> {
    const now = new Date().toISOString();
    return await this.database.writeTransaction('cancel resource subscription', (connection) => {
      const updated = connection
        .prepare(
          `
          UPDATE resource_subscriptions
          SET status = 'cancelled', pause_reasons_json = '[]', completed_at = ?, updated_at = ?
          WHERE id = ? AND subscriber_chat_id = ?
            ${activeOnly ? "AND status = 'active'" : "AND status != 'cancelled'"}
        `,
        )
        .run(now, now, id, subscriberChatId);
      const row = connection
        .prepare('SELECT * FROM resource_subscriptions WHERE id = ? AND subscriber_chat_id = ?')
        .get(id, subscriberChatId) as SubscriptionRow | undefined;
      if (Number(updated.changes ?? 0) === 1 || (!activeOnly && row?.status === 'cancelled')) {
        failPendingResourceSubscriptionDeliveries(connection, id, 'subscription cancelled', now);
      }
      return subscriptionFromRow(row);
    });
  }

  async pauseForChat(chatIdRaw: string): Promise<ResourceSubscription[]> {
    return this.subscriptionsForIds(await this.lifecycleRepository.pauseForChat(chatIdRaw));
  }

  async pauseForDrone(droneIdRaw: string, chatIdsRaw: string[]): Promise<ResourceSubscription[]> {
    return this.subscriptionsForIds(
      await this.lifecycleRepository.pauseForDrone(droneIdRaw, chatIdsRaw),
    );
  }

  resumeCandidatesForChat(chatIdRaw: string): ResourceSubscription[] {
    return this.subscriptionsForIds(this.lifecycleRepository.resumeCandidatesForChat(chatIdRaw));
  }

  resumeCandidatesForDrone(droneIdRaw: string, chatIdsRaw: string[]): ResourceSubscription[] {
    return this.subscriptionsForIds(
      this.lifecycleRepository.resumeCandidatesForDrone(droneIdRaw, chatIdsRaw),
    );
  }

  async resumeForChat(chatIdRaw: string): Promise<ResourceSubscription[]> {
    return this.subscriptionsForIds(await this.lifecycleRepository.resumeForChat(chatIdRaw));
  }

  async resumeForDrone(droneIdRaw: string, chatIdsRaw: string[]): Promise<ResourceSubscription[]> {
    return this.subscriptionsForIds(
      await this.lifecycleRepository.resumeForDrone(droneIdRaw, chatIdsRaw),
    );
  }

  async cancelForChat(chatIdRaw: string): Promise<ResourceSubscription[]> {
    return this.subscriptionsForIds(await this.lifecycleRepository.cancelForChat(chatIdRaw));
  }

  async cancelForDrone(droneIdRaw: string, chatIdsRaw: string[]): Promise<ResourceSubscription[]> {
    return this.subscriptionsForIds(
      await this.lifecycleRepository.cancelForDrone(droneIdRaw, chatIdsRaw),
    );
  }

  private subscriptionsForIds(ids: string[]): ResourceSubscription[] {
    return ids.map((id) => this.get(id)).filter(isPresent);
  }

  async updateSubscriptionCursor(id: string, cursor: Record<string, unknown>): Promise<void> {
    await this.database.writeTransaction('update subscription cursor', (connection) => {
      connection
        .prepare(
          `
          UPDATE resource_subscriptions SET cursor_json = ?, updated_at = ? WHERE id = ?
        `,
        )
        .run(JSON.stringify(cursor), new Date().toISOString(), id);
    });
  }

  async updateNextEventAt(id: string, nextEventAt: string): Promise<void> {
    const parsed = Date.parse(nextEventAt);
    if (!Number.isFinite(parsed)) throw new Error('next event timestamp must be a valid date');
    await this.database.writeTransaction('update subscription next event', (connection) => {
      connection
        .prepare(
          `
          UPDATE resource_subscriptions
          SET next_event_at = ?, updated_at = ?
          WHERE id = ? AND provider = 'drone-hub' AND resource_type = 'cron'
        `,
        )
        .run(new Date(parsed).toISOString(), new Date().toISOString(), id);
    });
  }

  pollCursor(
    provider: ResourceSubscriptionProvider,
    resourceType: ResourceSubscriptionType,
    resourceId: string,
  ): Record<string, unknown> | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare(
          `
          SELECT cursor_json FROM resource_poll_cursors
          WHERE provider = ? AND resource_type = ? AND resource_id = ?
        `,
        )
        .get(provider, resourceType, resourceId) as { cursor_json: string } | undefined;
      return row ? parseObject(row.cursor_json) : null;
    });
  }

  async setPollCursor(input: {
    provider: ResourceSubscriptionProvider;
    resourceType: ResourceSubscriptionType;
    resourceId: string;
    cursor: Record<string, unknown>;
    error?: string | null;
  }): Promise<void> {
    await this.database.writeTransaction('update resource poll cursor', (connection) => {
      connection
        .prepare(
          `
          INSERT INTO resource_poll_cursors (
            provider, resource_type, resource_id, cursor_json, updated_at, last_error
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (provider, resource_type, resource_id)
          DO UPDATE SET cursor_json = excluded.cursor_json, updated_at = excluded.updated_at,
            last_error = excluded.last_error
        `,
        )
        .run(
          input.provider,
          input.resourceType,
          input.resourceId,
          JSON.stringify(input.cursor),
          new Date().toISOString(),
          input.error ?? null,
        );
    });
  }

  /**
   * A deleted channel message's events (`channel:<id>:…`) that are still waiting go nowhere: their deliveries fail as
   * withdrawn. Ones already given to an agent stay as they were.
   */
  withdrawChannelMessageEventsInTransaction(connection: HubDatabaseConnection, messageId: string): number {
    const id = String(messageId ?? '').trim();
    if (!id) return 0;
    const result = connection
      .prepare(`
        UPDATE subscription_deliveries
        SET state = 'failed', batch_id = NULL, last_error = 'message deleted', updated_at = ?
        WHERE state = 'pending' AND event_id IN (
          SELECT id FROM resource_events
          WHERE provider = 'drone-hub' AND resource_type = 'channel' AND provider_event_id LIKE ? ESCAPE '\\'
        )
      `)
      .run(new Date().toISOString(), `channel:${id.replace(/[\\%_]/g, (character) => `\\${character}`)}:%`);
    if (result.changes) queueMicrotask(() => hubChangeEvents.emitResourceDeliveryChange());
    return result.changes;
  }

  async appendEvent(event: ResourceEvent): Promise<boolean> {
    return await this.database.writeTransaction('append resource event', (connection) =>
      this.appendEventInTransaction(connection, event),
    );
  }

  appendEventInTransaction(connection: HubDatabaseConnection, event: ResourceEvent): boolean {
    if (event.resourceType === 'cron') {
      throw new Error('cron events must be appended with appendCronOccurrence');
    }
    queueMicrotask(() => hubChangeEvents.emitResourceDeliveryChange());
    const now = new Date().toISOString();
    const inserted = connection
      .prepare(
        `
          INSERT OR IGNORE INTO resource_events (
            id, provider_event_id, provider, resource_type, resource_id,
            parent_resource_id, event_type, occurred_at, summary,
            provider_content_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        event.id,
        event.providerEventId,
        event.provider,
        event.resourceType,
        event.resourceId,
        event.parentResourceId,
        event.eventType,
        event.occurredAt,
        event.summary,
        JSON.stringify(event.providerContent),
        now,
      );
    if (Number(inserted.changes ?? 0) !== 1) return false;

    const subscriptions = connection
      .prepare(
        `
          SELECT * FROM resource_subscriptions
          WHERE status = 'active' AND provider = ?
            AND (delivery_after IS NULL OR ? >= delivery_after)
            AND (
              (resource_type = ? AND resource_id = ?)
              OR (resource_type = 'repository' AND resource_id = ?)
            )
        `,
      )
      .all(
        event.provider,
        event.occurredAt,
        event.resourceType,
        event.resourceId,
        event.parentResourceId ?? '',
      ) as SubscriptionRow[];
    const insertDelivery = connection.prepare(`
        INSERT OR IGNORE INTO subscription_deliveries (
          id, subscription_id, event_id, state, available_at, attempt_count,
          next_attempt_at, batch_id, delivered_at, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, 'pending', ?, 0, ?, NULL, NULL, NULL, ?, ?)
      `);
    let delivered = 0;
    for (const row of subscriptions) {
      if (!parseEvents(row.events_json).includes(event.eventType)) continue;
      if (isChangeRequestEventAtOrBeforeBaseline(row, event)) continue;
      if (isOwnChangeRequestComment(row, event)) continue;
      if (isOwnIssueChange(row, event)) continue;
      if (!changeRequestReplyReachesSubscriber(row, event)) continue;
      if (!mentionReachesSubscriber(row, event)) continue;
      if (
        event.resourceType === 'custom_event' &&
        !customEventMatchesSource(parseObject(row.resource_config_json), event)
      )
        continue;
      if (
        event.resourceType === 'channel' &&
        !channelEventReachesSubscriber(
          event.eventType,
          event.providerContent.routing as Partial<ChannelEventRouting> | undefined,
          row.subscriber_chat_id,
          parseEvents(row.events_json),
        )
      )
        continue;
      if (
        event.resourceType === 'workspace' &&
        !workspaceEventReachesSubscriber(event.providerContent, parseObject(row.resource_config_json))
      )
        continue;
      insertDelivery.run(crypto.randomUUID(), row.id, event.id, now, now, now, now);
      delivered += 1;
    }
    // A busy workspace changes files all day; only changes some subscription asked for are worth keeping.
    if (event.resourceType === 'workspace' && delivered === 0) {
      connection.prepare('DELETE FROM resource_events WHERE id = ?').run(event.id);
      return false;
    }

    if (isTerminalResourceSubscriptionEvent(event)) {
      connection
        .prepare(
          `
            UPDATE resource_subscriptions
            SET status = 'completed', pause_reasons_json = '[]', completed_at = ?, updated_at = ?
            WHERE provider = ? AND resource_type = ?
              AND resource_id = ? AND status IN ('active', 'paused')
          `,
        )
        .run(now, now, event.provider, event.resourceType, event.resourceId);
    }
    return true;
  }

  async appendCronOccurrence(event: ResourceEvent, nextEventAt: string): Promise<number> {
    if (
      event.provider !== 'drone-hub' ||
      event.resourceType !== 'cron' ||
      event.eventType !== 'cron.triggered'
    ) {
      throw new Error('appendCronOccurrence requires a DroneHub cron event');
    }
    const occurredAtMs = Date.parse(event.occurredAt);
    const nextEventAtMs = Date.parse(nextEventAt);
    if (!Number.isFinite(occurredAtMs) || !Number.isFinite(nextEventAtMs)) {
      throw new Error('cron occurrence timestamps must be valid dates');
    }
    if (nextEventAtMs <= occurredAtMs) {
      throw new Error('cron next event must be after the current occurrence');
    }
    const now = new Date().toISOString();
    return await this.database.writeTransaction('append cron occurrence', (connection) => {
      connection
        .prepare(
          `
          INSERT OR IGNORE INTO resource_events (
            id, provider_event_id, provider, resource_type, resource_id,
            parent_resource_id, event_type, occurred_at, summary,
            provider_content_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          event.id,
          event.providerEventId,
          event.provider,
          event.resourceType,
          event.resourceId,
          event.parentResourceId,
          event.eventType,
          event.occurredAt,
          event.summary,
          JSON.stringify(event.providerContent),
          now,
        );
      const storedEvent = connection
        .prepare('SELECT id FROM resource_events WHERE provider_event_id = ?')
        .get(event.providerEventId) as { id: string } | undefined;
      if (!storedEvent) throw new Error('cron occurrence was not stored');

      const subscriptions = connection
        .prepare(
          `
          SELECT * FROM resource_subscriptions
          WHERE status = 'active' AND provider = 'drone-hub' AND resource_type = 'cron'
            AND resource_id = ? AND next_event_at IS NOT NULL AND next_event_at <= ?
            AND (delivery_after IS NULL OR ? >= delivery_after)
          ORDER BY id
        `,
        )
        .all(event.resourceId, event.occurredAt, event.occurredAt) as SubscriptionRow[];
      const supersedePending = connection.prepare(`
        UPDATE subscription_deliveries
        SET state = 'failed', batch_id = NULL, last_error = 'superseded by newer cron occurrence',
          updated_at = ?
        WHERE subscription_id = ? AND state = 'pending' AND event_id != ?
          AND event_id IN (
            SELECT id FROM resource_events
            WHERE provider = 'drone-hub' AND resource_type = 'cron'
          )
      `);
      const insertDelivery = connection.prepare(`
        INSERT OR IGNORE INTO subscription_deliveries (
          id, subscription_id, event_id, state, available_at, attempt_count,
          next_attempt_at, batch_id, delivered_at, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, 'pending', ?, 0, ?, NULL, NULL, NULL, ?, ?)
      `);
      const advanceSubscription = connection.prepare(`
        UPDATE resource_subscriptions
        SET next_event_at = ?, updated_at = ?, last_error = NULL
        WHERE id = ? AND status = 'active' AND next_event_at <= ?
      `);
      let deliveryCount = 0;
      for (const row of subscriptions) {
        if (parseEvents(row.events_json).includes(event.eventType)) {
          supersedePending.run(now, row.id, storedEvent.id);
          const inserted = insertDelivery.run(
            crypto.randomUUID(),
            row.id,
            storedEvent.id,
            now,
            now,
            now,
            now,
          );
          deliveryCount += Number(inserted.changes ?? 0);
        }
        advanceSubscription.run(nextEventAt, now, row.id, event.occurredAt);
      }
      if (deliveryCount) queueMicrotask(() => hubChangeEvents.emitResourceDeliveryChange());
      return deliveryCount;
    });
  }

  async recoverInterruptedBatches(): Promise<void> {
    const now = new Date().toISOString();
    await this.database.writeTransaction(
      'recover interrupted subscription batches',
      (connection) => {
        // A prompt may have been committed just before the process stopped. Treat
        // that batch as delivered before re-queuing anything, otherwise restart
        // recovery could enqueue the same event a second time under a new batch.
        connection
          .prepare(
            `
        UPDATE subscription_deliveries
        SET state = 'delivered', delivered_at = COALESCE(delivered_at, ?), updated_at = ?,
          last_error = NULL
        WHERE state = 'processing' AND batch_id IN (
          SELECT b.id
          FROM subscription_batches b
          JOIN prompts p
            ON p.drone_id = b.subscriber_drone_id
           AND (p.prompt_id = b.prompt_id OR p.prompt_id = (
             SELECT canonical_prompt_id FROM prompt_submission_receipts r
             WHERE r.drone_id = b.subscriber_drone_id
               AND r.idempotency_key = 'subscription-batch:' || b.id
           ))
          WHERE b.state = 'processing'
        )
      `,
          )
          .run(now, now);
        connection
          .prepare(
            `
        UPDATE subscription_batches
        SET state = 'delivered', delivered_at = COALESCE(delivered_at, ?), updated_at = ?,
          last_error = NULL
        WHERE state = 'processing' AND EXISTS (
          SELECT 1 FROM prompts p
          WHERE p.drone_id = subscription_batches.subscriber_drone_id
            AND (p.prompt_id = subscription_batches.prompt_id OR p.prompt_id = (
              SELECT canonical_prompt_id FROM prompt_submission_receipts r
              WHERE r.drone_id = subscription_batches.subscriber_drone_id
                AND r.idempotency_key = 'subscription-batch:' || subscription_batches.id
            ))
        )
      `,
          )
          .run(now, now);
        connection.exec(`
        UPDATE subscription_deliveries
        SET state = 'pending', batch_id = NULL, updated_at = '${now}'
        WHERE state = 'processing';
        UPDATE subscription_batches
        SET state = 'failed', updated_at = '${now}', last_error = 'Hub restarted during delivery'
        WHERE state = 'processing';
      `);
      },
    );
  }

  async updateSubscriberLocation(batchId: string, location: ChatResourceLocation): Promise<void> {
    const now = new Date().toISOString();
    await this.database.writeTransaction(
      'update subscription subscriber location',
      (connection) => {
        connection
          .prepare(
            `
          UPDATE subscription_batches
          SET subscriber_drone_id = ?, subscriber_chat_name = ?, updated_at = ?
          WHERE id = ? AND state = 'processing'
        `,
          )
          .run(location.droneId, location.chatName, now, batchId);
        connection
          .prepare(
            `
          UPDATE resource_subscriptions
          SET subscriber_drone_id = ?, subscriber_chat_name = ?, updated_at = ?
          WHERE subscriber_chat_id = ?
        `,
          )
          .run(location.droneId, location.chatName, now, location.chatId);
      },
    );
  }

  isBatchProcessing(batchId: string): boolean {
    return this.database.read((connection) =>
      Boolean(
        connection
          .prepare("SELECT 1 FROM subscription_batches WHERE id = ? AND state = 'processing'")
          .get(batchId),
      ),
    );
  }

  async releaseRejectedBatchItems(input: {
    batchId: string;
    rejected: ResourceSubscriptionBatchRejection[];
    remainingDeliveryIds: string[];
    retryLimit: number;
  }): Promise<void> {
    if (input.rejected.length === 0) return;
    const now = new Date();
    await this.database.writeTransaction(
      'release rejected subscription deliveries',
      (connection) => {
        const select = connection.prepare(`
        SELECT attempt_count FROM subscription_deliveries
        WHERE id = ? AND batch_id = ? AND state = 'processing'
      `);
        const update = connection.prepare(`
        UPDATE subscription_deliveries
        SET state = ?, attempt_count = ?, next_attempt_at = ?, batch_id = NULL,
          last_error = ?, updated_at = ?
        WHERE id = ? AND batch_id = ? AND state = 'processing'
      `);
        for (const rejection of input.rejected) {
          const row = select.get(rejection.deliveryId, input.batchId) as
            | { attempt_count: number }
            | undefined;
          if (!row) continue;
          const attempts = Number(row.attempt_count) + 1;
          const failed = rejection.permanent || attempts >= input.retryLimit;
          const nextAttemptAt = new Date(
            now.getTime() + Math.min(60 * 60_000, 1_000 * 2 ** Math.min(attempts, 10)),
          ).toISOString();
          update.run(
            failed ? 'failed' : 'pending',
            attempts,
            nextAttemptAt,
            cleanString(rejection.error, 'subscription delivery rejected').slice(0, 1_000),
            now.toISOString(),
            rejection.deliveryId,
            input.batchId,
          );
        }

        if (input.remainingDeliveryIds.length > 0) {
          connection
            .prepare(
              `
            UPDATE subscription_batches
            SET delivery_ids_json = ?, event_count = ?, updated_at = ?
            WHERE id = ? AND state = 'processing'
          `,
            )
            .run(
              JSON.stringify(input.remainingDeliveryIds),
              input.remainingDeliveryIds.length,
              now.toISOString(),
              input.batchId,
            );
        } else {
          connection
            .prepare(
              `
            UPDATE subscription_batches
            SET state = 'failed', updated_at = ?, last_error = ?
            WHERE id = ? AND state = 'processing'
          `,
            )
            .run(
              now.toISOString(),
              cleanString(input.rejected[0]?.error, 'subscription delivery rejected').slice(
                0,
                1_000,
              ),
              input.batchId,
            );
        }
      },
    );
  }

  pendingDeliveries(
    droneId: string,
    chatName: string,
    settings: ResourceSubscriptionSettings,
    now = new Date(),
  ) {
    return readPendingSubscriptionDeliveries(this.database, droneId, chatName, settings, now);
  }

  async claimBatch(
    settings: ResourceSubscriptionSettings,
    now = new Date(),
    options: { subscriberChatId?: string; deliveryIds?: string[]; bypassBatchWindow?: boolean } = {},
  ): Promise<ResourceSubscriptionBatch | null> {
    const nowIso = now.toISOString();
    const releasable = deliveryReleasableParams({
      now,
      batchWindowMs: settings.batchWindowMs,
      bypass: options.bypassBatchWindow,
    });
    const scope = options.subscriberChatId ?? null;
    const selectedIds = options.deliveryIds ? JSON.stringify(options.deliveryIds) : null;
    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    return await this.database.writeTransaction('claim subscription batch', (connection) => {
      const subscribers = connection
        .prepare(
          `
          SELECT s.subscriber_chat_id, s.subscriber_drone_id, s.subscriber_chat_name,
            MIN(d.created_at) AS oldest_delivery_at
          FROM subscription_deliveries d
          JOIN resource_subscriptions s ON s.id = d.subscription_id
          WHERE d.state = 'pending' AND ${deliveryReleasableSql} AND d.next_attempt_at <= ?
            AND s.status IN ('active', 'completed')
            AND ${subscriptionRunCapacitySql}
            AND (? IS NULL OR s.subscriber_chat_id = ?)
            AND (? IS NULL OR d.id IN (SELECT value FROM json_each(?)))
          GROUP BY s.subscriber_chat_id, s.subscriber_drone_id, s.subscriber_chat_name
          ORDER BY oldest_delivery_at
          LIMIT 20
        `,
        )
        .all(
          ...releasable,
          nowIso,
          hourAgo,
          settings.maxAutomatedRunsPerConversationPerHour,
          settings.maxEventsPerPrompt,
          JSON.stringify(effectiveEventDeliveryModes(settings)),
          settings.deliveryMode,
          scope,
          scope,
          selectedIds,
          selectedIds,
        ) as Array<{
        subscriber_chat_id: string;
        subscriber_drone_id: string;
        subscriber_chat_name: string;
      }>;
      for (const subscriber of subscribers) {
        const candidates = connection
          .prepare(
            `
            SELECT
              d.id AS delivery_id,
              s.id AS subscription_id,
              s.subscriber_chat_id,
              s.subscriber_drone_id,
              s.subscriber_chat_name,
              s.provider AS subscription_provider,
              s.resource_type AS subscription_resource_type,
              s.resource_id AS subscription_resource_id,
              s.resource_config_json,
              s.events_json,
              s.intent,
              s.status,
              s.pause_reasons_json,
              s.delivery_after,
              s.cursor_json,
              s.next_event_at,
              s.settle_ms,
              s.created_at AS subscription_created_at,
              s.updated_at AS subscription_updated_at,
              s.completed_at,
              s.last_error,
              e.*
            FROM subscription_deliveries d
            JOIN resource_subscriptions s ON s.id = d.subscription_id
            JOIN resource_events e ON e.id = d.event_id
            WHERE d.state = 'pending' AND ${deliveryReleasableSql} AND d.next_attempt_at <= ?
              AND s.subscriber_chat_id = ? AND s.status IN ('active', 'completed')
              AND (? IS NULL OR d.id IN (SELECT value FROM json_each(?)))
            ORDER BY
              CASE WHEN COALESCE(
                (SELECT value FROM json_each(?) WHERE key = e.event_type), ?
              ) = 'asap' THEN 0 ELSE 1 END,
              e.occurred_at, d.created_at
            LIMIT ?
          `,
          )
          .all(
            ...releasable,
            nowIso,
            subscriber.subscriber_chat_id,
            selectedIds,
            selectedIds,
            JSON.stringify(effectiveEventDeliveryModes(settings)),
            settings.deliveryMode,
            settings.maxEventsPerPrompt,
          ) as DeliveryJoinRow[];
        if (candidates.length === 0) continue;
        // A queued override must never be promoted by sharing a prompt with ASAP events.
        const deliveryMode = resourceSubscriptionDeliveryMode(settings, candidates[0]!.event_type);
        const rows = candidates.filter(
          (row) => resourceSubscriptionDeliveryMode(settings, row.event_type) === deliveryMode,
        );
        const batchId = crypto.randomUUID();
        const promptId = `subscription-${batchId}`;
        const deliveryIds = rows.map((row) => row.delivery_id);
        connection
          .prepare(
            `
            INSERT INTO subscription_batches (
              id, subscriber_chat_id, subscriber_drone_id, subscriber_chat_name,
              prompt_id, delivery_ids_json, event_count, state, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)
          `,
          )
          .run(
            batchId,
            subscriber.subscriber_chat_id,
            subscriber.subscriber_drone_id,
            subscriber.subscriber_chat_name,
            promptId,
            JSON.stringify(deliveryIds),
            rows.length,
            nowIso,
            nowIso,
          );
        const mark = connection.prepare(`
          UPDATE subscription_deliveries
          SET state = 'processing', batch_id = ?, updated_at = ?
          WHERE id = ? AND state = 'pending'
        `);
        for (const id of deliveryIds) mark.run(batchId, nowIso, id);
        queueMicrotask(() => hubChangeEvents.emitResourceDeliveryChange());
        return {
          id: batchId,
          subscriber: {
            chatId: subscriber.subscriber_chat_id,
            droneId: subscriber.subscriber_drone_id,
            chatName: subscriber.subscriber_chat_name,
          },
          promptId,
          items: rows.map((row) => ({
            deliveryId: row.delivery_id,
            subscription: subscriptionFromRow({
              id: row.subscription_id,
              subscriber_chat_id: row.subscriber_chat_id,
              subscriber_drone_id: row.subscriber_drone_id,
              subscriber_chat_name: row.subscriber_chat_name,
              provider: row.subscription_provider,
              resource_type: row.subscription_resource_type,
              resource_id: row.subscription_resource_id,
              resource_config_json: row.resource_config_json,
              events_json: row.events_json,
              intent: row.intent,
              status: row.status,
              pause_reasons_json: row.pause_reasons_json,
              delivery_after: row.delivery_after,
              cursor_json: row.cursor_json,
              next_event_at: row.next_event_at,
              settle_ms: row.settle_ms,
              created_at: row.subscription_created_at,
              updated_at: row.subscription_updated_at,
              completed_at: row.completed_at,
              last_error: row.last_error,
            })!,
            event: eventFromRow(row),
          })),
        };
      }
      return null;
    });
  }

  /**
   * How far each event got toward its subscribers: still waiting (not yet handed to the agent),
   * delivered, or failed. Events without a delivery are left out.
   */
  eventDeliveryStates(
    eventIds: readonly string[],
  ): Map<string, { state: 'waiting' | 'delivered' | 'failed'; deliveredAt: string | null }> {
    if (!eventIds.length) return new Map();
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `
          SELECT d.event_id, d.state, d.delivered_at,
            (SELECT p.state FROM prompts p
              WHERE p.drone_id = b.subscriber_drone_id
                AND p.prompt_id = COALESCE((SELECT canonical_prompt_id FROM prompt_submission_receipts r
                  WHERE r.drone_id = b.subscriber_drone_id
                    AND r.idempotency_key = 'subscription-batch:' || b.id), b.prompt_id)
              LIMIT 1) AS prompt_state
          FROM subscription_deliveries d
          LEFT JOIN subscription_batches b ON b.id = d.batch_id
          WHERE d.event_id IN (${eventIds.map(() => '?').join(', ')})
        `,
        )
        .all(...eventIds) as Array<{ event_id: string; state: string; delivered_at: string | null; prompt_state: string | null }>;
      const states = new Map<string, { state: 'waiting' | 'delivered' | 'failed'; deliveredAt: string | null }>();
      for (const row of rows) {
        const state =
          row.state === 'failed' || row.prompt_state === 'failed' || row.prompt_state === 'cancelled'
            ? 'failed'
            : row.state !== 'delivered' || row.prompt_state === 'queued' || row.prompt_state === 'sending'
              ? 'waiting'
              : 'delivered';
        states.set(row.event_id, { state, deliveredAt: row.delivered_at });
      }
      return states;
    });
  }

  /** Prompts a chat was given after a time, whoever sent them (the user, an event, another chat). */
  countPromptsAfter(droneId: string, chatName: string, sinceIso: string): number {
    return this.database.read((connection) =>
      Number(
        (connection
          .prepare('SELECT COUNT(*) AS count FROM prompts WHERE drone_id = ? AND chat_name = ? AND created_at > ?')
          .get(droneId, chatName, sinceIso) as { count: number }).count,
      ),
    );
  }

  async completeBatch(batchId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.database.writeTransaction('complete subscription batch', (connection) => {
      connection
        .prepare(
          `
          UPDATE subscription_deliveries
          SET state = 'delivered', delivered_at = ?, updated_at = ?, last_error = NULL
          WHERE batch_id = ? AND state = 'processing'
        `,
        )
        .run(now, now, batchId);
      connection
        .prepare(
          `
          UPDATE subscription_batches
          SET state = 'delivered', delivered_at = ?, updated_at = ?, last_error = NULL
          WHERE id = ? AND state = 'processing'
        `,
        )
        .run(now, now, batchId);
    });
  }

  async deferRateLimitedBatch(batchId: string): Promise<void> {
    const now = new Date().toISOString();
    const retryAt = new Date(Date.now() + 60_000).toISOString();
    await this.database.writeTransaction('defer rate limited subscription batch', (connection) => {
      connection
        .prepare(
          `UPDATE subscription_deliveries
        SET state = 'pending', batch_id = NULL, next_attempt_at = ?, updated_at = ?
        WHERE batch_id = ? AND state = 'processing'`,
        )
        .run(retryAt, now, batchId);
      connection
        .prepare(
          `UPDATE subscription_batches SET state = 'failed', updated_at = ?,
        last_error = 'Waiting for the hourly event run budget' WHERE id = ? AND state = 'processing'`,
        )
        .run(now, batchId);
    });
  }

  async failBatch(batchId: string, errorRaw: string, retryLimit: number): Promise<void> {
    const now = new Date();
    const error = cleanString(errorRaw, 'subscription delivery failed').slice(0, 1_000);
    await this.database.writeTransaction('fail subscription batch', (connection) => {
      const alreadyQueued = connection
        .prepare(
          `
          SELECT 1
          FROM subscription_batches b
          JOIN prompts p
            ON p.drone_id = b.subscriber_drone_id
           AND (p.prompt_id = b.prompt_id OR p.prompt_id = (
             SELECT canonical_prompt_id FROM prompt_submission_receipts r
             WHERE r.drone_id = b.subscriber_drone_id
               AND r.idempotency_key = 'subscription-batch:' || b.id
           ))
          WHERE b.id = ?
        `,
        )
        .get(batchId);
      if (alreadyQueued) {
        connection
          .prepare(
            `
            UPDATE subscription_deliveries
            SET state = 'delivered', delivered_at = COALESCE(delivered_at, ?), updated_at = ?,
              last_error = NULL
            WHERE batch_id = ? AND state = 'processing'
          `,
          )
          .run(now.toISOString(), now.toISOString(), batchId);
        connection
          .prepare(
            `
            UPDATE subscription_batches
            SET state = 'delivered', delivered_at = COALESCE(delivered_at, ?), updated_at = ?,
              last_error = NULL
            WHERE id = ?
          `,
          )
          .run(now.toISOString(), now.toISOString(), batchId);
        return;
      }
      const rows = connection
        .prepare(
          `
          SELECT id, attempt_count FROM subscription_deliveries
          WHERE batch_id = ? AND state = 'processing'
        `,
        )
        .all(batchId) as Array<{ id: string; attempt_count: number }>;
      const update = connection.prepare(`
        UPDATE subscription_deliveries
        SET state = ?, attempt_count = ?, next_attempt_at = ?, batch_id = NULL,
          last_error = ?, updated_at = ?
        WHERE id = ?
      `);
      for (const row of rows) {
        const attempts = Number(row.attempt_count) + 1;
        const failed = attempts >= retryLimit;
        const nextAttemptAt = new Date(
          now.getTime() + Math.min(60 * 60_000, 1_000 * 2 ** Math.min(attempts, 10)),
        ).toISOString();
        update.run(
          failed ? 'failed' : 'pending',
          attempts,
          nextAttemptAt,
          error,
          now.toISOString(),
          row.id,
        );
      }
      connection
        .prepare(
          `
          UPDATE subscription_batches SET state = 'failed', updated_at = ?, last_error = ?
          WHERE id = ?
        `,
        )
        .run(now.toISOString(), error, batchId);
    });
  }

  async cleanup(settings: ResourceSubscriptionSettings): Promise<void> {
    const now = Date.now();
    const eventCutoff = new Date(
      now - settings.terminalEventRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    const deliveryCutoff = new Date(
      now - settings.deliveryRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    await this.database.writeTransaction('clean resource subscription history', (connection) => {
      connection
        .prepare(
          `
          DELETE FROM subscription_batches
          WHERE state IN ('delivered', 'failed') AND updated_at < ?
        `,
        )
        .run(deliveryCutoff);
      connection
        .prepare(
          `
          DELETE FROM subscription_deliveries
          WHERE state IN ('delivered', 'failed') AND updated_at < ?
        `,
        )
        .run(deliveryCutoff);
      connection
        .prepare(
          `
          DELETE FROM resource_events
          WHERE created_at < ?
            AND NOT EXISTS (
              SELECT 1 FROM subscription_deliveries d WHERE d.event_id = resource_events.id
            )
        `,
        )
        .run(eventCutoff);
    });
  }
}

/** A chat is never told about issue changes, issues or comments it made itself. */
function isOwnIssueChange(row: SubscriptionRow, event: ResourceEvent): boolean {
  return (
    (event.resourceType === 'issue' || event.resourceType === 'issues') &&
    typeof event.providerContent.actorChatId === 'string' &&
    event.providerContent.actorChatId === row.subscriber_chat_id
  );
}

/** A chat is never told about comments it wrote or edited itself. */
function isOwnChangeRequestComment(row: SubscriptionRow, event: ResourceEvent): boolean {
  return (
    (event.eventType === 'change_request.comment.created' || event.eventType === 'change_request.comment.edited') &&
    typeof event.providerContent.authorChatId === 'string' &&
    event.providerContent.authorChatId === row.subscriber_chat_id
  );
}

/**
 * A reply subscription (a change request agent's) hears only comments and edits in threads it
 * wrote in, by the request's own chat or a person, while the request is open: other agents never wake it.
 */
function changeRequestReplyReachesSubscriber(row: SubscriptionRow, event: ResourceEvent): boolean {
  if (event.resourceType !== 'change_request' || parseObject(row.resource_config_json).repliesOnly !== true) return true;
  if (event.eventType !== 'change_request.comment.created' && event.eventType !== 'change_request.comment.edited') {
    return false;
  }
  if (event.providerContent.status !== 'open') return false;
  const comment = plainObject(event.providerContent.comment);
  // A mention reaches it in any thread, from anyone.
  if (mentionedInComment(row, event)) return true;
  const threadChatIds = Array.isArray(comment.threadChatIds) ? comment.threadChatIds : [];
  if (!threadChatIds.includes(row.subscriber_chat_id)) return false;
  const author = plainObject(comment.author);
  if (author.kind === 'user') return true;
  return author.kind === 'chat' && typeof author.id === 'string' && author.id === event.providerContent.requestChatId;
}

/** The comment in an issue's or change request's event mentions the subscriber. */
function mentionedInComment(row: SubscriptionRow, event: ResourceEvent): boolean {
  const comment = plainObject(event.providerContent.comment);
  return Array.isArray(comment.mentionedChatIds) && comment.mentionedChatIds.includes(row.subscriber_chat_id);
}

/**
 * A mentions subscription (made when a chat is first mentioned in an issue or a change request) hears only comments
 * and edits that mention it.
 */
function mentionReachesSubscriber(row: SubscriptionRow, event: ResourceEvent): boolean {
  if (parseObject(row.resource_config_json).mentionsOnly !== true) return true;
  if (event.resourceType !== 'change_request' && event.resourceType !== 'issue') return true;
  return mentionedInComment(row, event);
}

function plainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isChangeRequestEventAtOrBeforeBaseline(
  row: SubscriptionRow,
  event: ResourceEvent,
): boolean {
  if (event.provider !== 'drone-hub' || event.resourceType !== 'change_request') return false;
  // Comments and their edits don't advance the request's state version; each one is new.
  if (event.eventType === 'change_request.comment.created' || event.eventType === 'change_request.comment.edited') return false;
  const baseline = Number(parseObject(row.resource_config_json).stateVersion);
  const eventVersion = Number(event.providerContent.stateVersion);
  return (
    Number.isSafeInteger(baseline) &&
    baseline > 0 &&
    Number.isSafeInteger(eventVersion) &&
    eventVersion <= baseline
  );
}

function parseJson(raw: unknown): unknown {
  try {
    return JSON.parse(String(raw ?? ''));
  } catch {
    return null;
  }
}

function parseObject(raw: unknown): Record<string, unknown> {
  const value = parseJson(raw);
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseEvents(raw: unknown): ResourceSubscriptionEventType[] {
  const value = parseJson(raw);
  return Array.isArray(value)
    ? (value.map((item) => cleanString(item)).filter(Boolean) as ResourceSubscriptionEventType[])
    : [];
}

function cleanString(raw: unknown, fallback = ''): string {
  const value = String(raw ?? '').trim();
  return value || fallback;
}

function subscriptionFromRow(row: SubscriptionRow | undefined): ResourceSubscription | null {
  if (!row) return null;
  return {
    id: row.id,
    subscriber: {
      chatId: row.subscriber_chat_id,
      droneId: row.subscriber_drone_id,
      chatName: row.subscriber_chat_name,
    },
    provider: row.provider,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    resourceRef: resourceRef(row.provider, row.resource_type, row.resource_id),
    resourceConfig: parseObject(row.resource_config_json),
    events: parseEvents(row.events_json),
    intent: row.intent,
    status: row.status,
    pauseReasons: parseResourceSubscriptionPauseReasons(row.pause_reasons_json),
    cursor: parseObject(row.cursor_json),
    nextEventAt: row.next_event_at,
    settleMs: row.settle_ms ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    lastError: row.last_error,
  };
}

function eventFromRow(row: EventRow): ResourceEvent {
  return {
    id: row.id,
    providerEventId: row.provider_event_id,
    provider: row.provider,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    parentResourceId: row.parent_resource_id,
    eventType: row.event_type,
    occurredAt: row.occurred_at,
    summary: row.summary,
    providerContent: parseObject(row.provider_content_json),
  };
}

function isPresent<T>(value: T | null): value is T {
  return value != null;
}
