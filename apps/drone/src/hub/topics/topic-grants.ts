import { getHubSettingsRepository } from '../../host/hub-settings-repository';

export type Permissions = { read: boolean; write: boolean; execute: boolean };

/** What a Topic gives its members on one of its workspaces. */
export type TopicAccessLevel = 'read' | 'write';

/**
 * What Topics have granted one chat on one workspace. A chat's access there is what it had on its own (`base`) together
 * with the highest level any Topic grants. `applied` is what was last set: when the chat's access is found to differ,
 * the user changed it by hand, and that becomes its own access. So taking a Topic's grant away never takes away access
 * the chat had before, or was given since, by hand.
 */
export type TopicGrantEntry = {
  chatId: string;
  /** The user workspace's id. */
  workspaceId: string;
  base: Permissions | null;
  applied: Permissions | null;
  byTopic: Record<string, TopicAccessLevel>;
};

export type TopicGrantStorage = {
  read(): Promise<TopicGrantEntry[]>;
  write(entries: TopicGrantEntry[]): Promise<void>;
};

const SETTING_KEY = 'topics.grants';

const settingsStorage: TopicGrantStorage = {
  async read() {
    return parseEntries((await getHubSettingsRepository()).get<unknown>(SETTING_KEY)?.value);
  },
  async write(entries) {
    await (await getHubSettingsRepository()).put(SETTING_KEY, entries);
  },
};

function parsePermissions(value: unknown): Permissions | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  return { read: raw.read === true, write: raw.write === true, execute: raw.execute === true };
}

function parseEntries(value: unknown): TopicGrantEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: any) => {
    if (!raw || typeof raw.chatId !== 'string' || typeof raw.workspaceId !== 'string') return [];
    const byTopic: Record<string, TopicAccessLevel> = {};
    for (const [topicId, level] of Object.entries(raw.byTopic ?? {})) {
      if (level === 'read' || level === 'write') byTopic[topicId] = level;
    }
    return [{ chatId: raw.chatId, workspaceId: raw.workspaceId, base: parsePermissions(raw.base), applied: parsePermissions(raw.applied), byTopic }];
  });
}

export function samePermissions(a: Permissions | null, b: Permissions | null): boolean {
  if (a === null || b === null) return a === b;
  return a.read === b.read && a.write === b.write && a.execute === b.execute;
}

/** The access a chat has from its own access and the Topics' grants together. */
export function effectivePermissions(base: Permissions | null, byTopic: Record<string, TopicAccessLevel>): Permissions | null {
  const levels = Object.values(byTopic);
  if (levels.length === 0) return base;
  const write = levels.includes('write');
  return {
    read: true,
    write: write || Boolean(base?.write),
    execute: Boolean(base?.execute),
  };
}

/**
 * Decides a chat's access on one workspace from a ledger entry and its access now, and updates the entry: a difference
 * from what was last applied is taken as the user's own choice.
 */
export function reconcileEntry(entry: TopicGrantEntry, current: Permissions | null): Permissions | null {
  if (!samePermissions(current, entry.applied)) entry.base = current;
  const next = effectivePermissions(entry.base, entry.byTopic);
  // A selected workspace always allows Read.
  entry.applied = next ? { ...next, read: true } : null;
  return entry.applied;
}

export function grantKey(chatId: string, workspaceId: string): string {
  return `${chatId}\u0000${workspaceId}`;
}

/** The ledger, read and written whole; the Topic service serializes its changes. */
export class TopicGrants {
  constructor(private readonly storage: TopicGrantStorage = settingsStorage) {}

  read(): Promise<TopicGrantEntry[]> {
    return this.storage.read();
  }

  write(entries: TopicGrantEntry[]): Promise<void> {
    return this.storage.write(entries);
  }
}
