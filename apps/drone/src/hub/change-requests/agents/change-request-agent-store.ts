import crypto from 'node:crypto';

import {
  applyHubDatabaseMigrations,
  type HubDatabase,
  type HubDatabaseMigration,
} from '../../../host/hub-database';
import type {
  ChangeRequestAgentDefinition,
  ChangeRequestAgentRun,
  ChangeRequestAgentRunStatus,
} from '@drone/hub-model';

export const CHANGE_REQUEST_AGENT_MIGRATIONS: readonly HubDatabaseMigration[] = [
  {
    version: 1,
    name: 'change request agents',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE change_request_agent_definitions (
          id TEXT NOT NULL PRIMARY KEY,
          name TEXT NOT NULL,
          initial_message TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          model TEXT,
          position INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE change_request_agent_runs (
          id TEXT NOT NULL PRIMARY KEY,
          request_id TEXT NOT NULL,
          request_number INTEGER NOT NULL,
          definition_id TEXT,
          agent_name TEXT NOT NULL,
          revision INTEGER,
          status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'failed', 'ended')),
          phase TEXT,
          drone_id TEXT,
          chat_id TEXT,
          chat_name TEXT,
          worktree_path TEXT,
          error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX idx_change_request_agent_runs_request ON change_request_agent_runs (request_number, created_at);
      `);
    },
  },
  {
    version: 2,
    name: 'change request agent reasoning',
    migrate(connection) {
      connection.exec('ALTER TABLE change_request_agent_definitions ADD COLUMN reasoning TEXT');
    },
  },
  {
    version: 3,
    name: 'change request agent wake on replies',
    migrate(connection) {
      connection.exec(
        'ALTER TABLE change_request_agent_definitions ADD COLUMN wake_on_replies INTEGER NOT NULL DEFAULT 1',
      );
    },
  },
];

type DefinitionRow = {
  id: string;
  name: string;
  initial_message: string;
  agent_id: string;
  model: string | null;
  reasoning: string | null;
  wake_on_replies?: number;
  position: number;
  created_at: string;
  updated_at: string;
};

type RunRow = {
  id: string;
  request_id: string;
  request_number: number;
  definition_id: string | null;
  agent_name: string;
  revision: number | null;
  status: ChangeRequestAgentRunStatus;
  phase: string | null;
  drone_id: string | null;
  chat_id: string | null;
  chat_name: string | null;
  worktree_path: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type ChangeRequestAgentDefinitionInput = {
  name: string;
  initialMessage: string;
  agentId: string;
  model: string | null;
  reasoning: string | null;
  wakeOnReplies: boolean;
};

export type ChangeRequestAgentRunPatch = Partial<
  Pick<
    ChangeRequestAgentRun,
    'status' | 'phase' | 'revision' | 'droneId' | 'chatId' | 'chatName' | 'worktreePath' | 'error'
  >
>;

export class ChangeRequestAgentStore {
  constructor(
    private readonly database: HubDatabase,
    private readonly now: () => string,
  ) {
    this.database.read((connection) =>
      applyHubDatabaseMigrations(connection, CHANGE_REQUEST_AGENT_MIGRATIONS, 'change-request-agents'),
    );
  }

  listDefinitions(): ChangeRequestAgentDefinition[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare('SELECT * FROM change_request_agent_definitions ORDER BY position, created_at')
          .all() as DefinitionRow[]
      ).map(definitionFromRow),
    );
  }

  getDefinition(id: string): ChangeRequestAgentDefinition | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare('SELECT * FROM change_request_agent_definitions WHERE id = ?')
        .get(id) as DefinitionRow | undefined;
      return row ? definitionFromRow(row) : null;
    });
  }

  async createDefinition(input: ChangeRequestAgentDefinitionInput): Promise<ChangeRequestAgentDefinition> {
    const id = crypto.randomUUID();
    const at = this.now();
    await this.database.writeTransaction('change request agent definition create', (connection) => {
      const { next } = connection
        .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM change_request_agent_definitions')
        .get() as { next: number };
      connection
        .prepare(
          `INSERT INTO change_request_agent_definitions
             (id, name, initial_message, agent_id, model, reasoning, wake_on_replies, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.initialMessage,
          input.agentId,
          input.model,
          input.reasoning,
          input.wakeOnReplies ? 1 : 0,
          next,
          at,
          at,
        );
    });
    return this.getDefinition(id)!;
  }

  async updateDefinition(
    id: string,
    input: ChangeRequestAgentDefinitionInput,
  ): Promise<ChangeRequestAgentDefinition | null> {
    await this.database.writeTransaction('change request agent definition update', (connection) => {
      connection
        .prepare(
          `UPDATE change_request_agent_definitions
           SET name = ?, initial_message = ?, agent_id = ?, model = ?, reasoning = ?, wake_on_replies = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          input.initialMessage,
          input.agentId,
          input.model,
          input.reasoning,
          input.wakeOnReplies ? 1 : 0,
          this.now(),
          id,
        );
    });
    return this.getDefinition(id);
  }

  async deleteDefinition(id: string): Promise<boolean> {
    return await this.database.writeTransaction('change request agent definition delete', (connection) =>
      connection.prepare('DELETE FROM change_request_agent_definitions WHERE id = ?').run(id).changes > 0,
    );
  }

  listRunningRuns(): ChangeRequestAgentRun[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare("SELECT * FROM change_request_agent_runs WHERE status = 'running' ORDER BY created_at, id")
          .all() as RunRow[]
      ).map(runFromRow),
    );
  }

  listRuns(requestNumber: number): ChangeRequestAgentRun[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare('SELECT * FROM change_request_agent_runs WHERE request_number = ? ORDER BY created_at, id')
          .all(requestNumber) as RunRow[]
      ).map(runFromRow),
    );
  }

  /** Runs of several requests at once, for the request list. */
  listRunsForRequests(requestNumbers: readonly number[]): ChangeRequestAgentRun[] {
    if (requestNumbers.length === 0) return [];
    return this.database.read((connection) =>
      (
        connection
          .prepare(
            `SELECT * FROM change_request_agent_runs WHERE request_number IN (${requestNumbers.map(() => '?').join(', ')})
             ORDER BY created_at, id`,
          )
          .all(...requestNumbers) as RunRow[]
      ).map(runFromRow),
    );
  }

  getRun(id: string): ChangeRequestAgentRun | null {
    return this.database.read((connection) => {
      const row = connection.prepare('SELECT * FROM change_request_agent_runs WHERE id = ?').get(id) as
        | RunRow
        | undefined;
      return row ? runFromRow(row) : null;
    });
  }

  async createRun(input: {
    requestId: string;
    requestNumber: number;
    definitionId: string;
    agentName: string;
    phase: string;
  }): Promise<ChangeRequestAgentRun> {
    const id = crypto.randomUUID();
    const at = this.now();
    await this.database.writeTransaction('change request agent run create', (connection) => {
      connection
        .prepare(
          `INSERT INTO change_request_agent_runs
             (id, request_id, request_number, definition_id, agent_name, status, phase, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'starting', ?, ?, ?)`,
        )
        .run(id, input.requestId, input.requestNumber, input.definitionId, input.agentName, input.phase, at, at);
    });
    return this.getRun(id)!;
  }

  /** Updates a run that is still starting; false once it ended, failed or vanished, so a launch never revives it. */
  async updateStartingRun(id: string, patch: ChangeRequestAgentRunPatch): Promise<boolean> {
    return await this.writeRun(id, patch, "AND status = 'starting'");
  }

  async updateRun(id: string, patch: ChangeRequestAgentRunPatch): Promise<ChangeRequestAgentRun | null> {
    await this.writeRun(id, patch, '');
    return this.getRun(id);
  }

  private async writeRun(id: string, patch: ChangeRequestAgentRunPatch, condition: string): Promise<boolean> {
    const columns: Record<keyof ChangeRequestAgentRunPatch, string> = {
      status: 'status',
      phase: 'phase',
      revision: 'revision',
      droneId: 'drone_id',
      chatId: 'chat_id',
      chatName: 'chat_name',
      worktreePath: 'worktree_path',
      error: 'error',
    };
    const entries = (Object.keys(patch) as Array<keyof ChangeRequestAgentRunPatch>).filter(
      (key) => patch[key] !== undefined,
    );
    return await this.database.writeTransaction('change request agent run update', (connection) =>
      connection
        .prepare(
          `UPDATE change_request_agent_runs SET ${[...entries.map((key) => `${columns[key]} = ?`), 'updated_at = ?'].join(', ')} WHERE id = ? ${condition}`,
        )
        .run(...entries.map((key) => patch[key] ?? null), this.now(), id).changes > 0,
    );
  }

  async deleteRun(id: string): Promise<void> {
    await this.database.writeTransaction('change request agent run delete', (connection) => {
      connection.prepare('DELETE FROM change_request_agent_runs WHERE id = ?').run(id);
    });
  }

  /**
   * Fails runs left starting by a Hub that stopped mid-launch: their launch lived in memory and
   * won't finish, and a starting run blocks deleting its agent or container.
   */
  async failInterruptedRuns(error: string): Promise<number> {
    return await this.database.writeTransaction('change request agent runs interrupted', (connection) =>
      connection
        .prepare(
          `UPDATE change_request_agent_runs SET status = 'failed', phase = NULL, error = ?, updated_at = ?
           WHERE status = 'starting'`,
        )
        .run(error, this.now()).changes,
    );
  }

  /** Marks every live run of a request ended; its drone is gone or going. */
  async endRuns(requestNumber: number): Promise<void> {
    await this.database.writeTransaction('change request agent runs end', (connection) => {
      connection
        .prepare(
          `UPDATE change_request_agent_runs
           SET status = 'ended', phase = NULL, updated_at = ?
           WHERE request_number = ? AND status IN ('starting', 'running')`,
        )
        .run(this.now(), requestNumber);
    });
  }
}

function definitionFromRow(row: DefinitionRow): ChangeRequestAgentDefinition {
  return {
    id: row.id,
    name: row.name,
    initialMessage: row.initial_message,
    agentId: row.agent_id,
    model: row.model,
    reasoning: row.reasoning ?? null,
    wakeOnReplies: row.wake_on_replies !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function runFromRow(row: RunRow): ChangeRequestAgentRun {
  return {
    id: row.id,
    requestNumber: Number(row.request_number),
    definitionId: row.definition_id,
    agentName: row.agent_name,
    revision: row.revision === null ? null : Number(row.revision),
    status: row.status,
    phase: row.phase,
    droneId: row.drone_id,
    chatId: row.chat_id,
    chatName: row.chat_name,
    worktreePath: row.worktree_path,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
