import type { ChatWorkspaceGrant } from '@drone/assistant-chat';
import { getHubSettingsRepository } from '../../host/hub-settings-repository';

const SETTING_KEY = 'chatWorkspaces.grantLog';
/** The oldest entries go first past this many. */
const MAX_ENTRIES = 2000;

/** One grant of access to a chat: whose chat (by id, else drone and name), which workspace, by whom, what. */
export type WorkspaceGrantEntry = ChatWorkspaceGrant & { chat: string; workspaceId: string };

export type WorkspaceGrantLogStore = {
  read(): Promise<WorkspaceGrantEntry[]>;
  write(entries: WorkspaceGrantEntry[]): Promise<void>;
};

const settingsStore: WorkspaceGrantLogStore = {
  async read() {
    const value = (await getHubSettingsRepository()).get<{ entries?: WorkspaceGrantEntry[] }>(SETTING_KEY)?.value;
    return Array.isArray(value?.entries) ? value!.entries : [];
  },
  async write(entries) {
    await (await getHubSettingsRepository()).put(SETTING_KEY, { entries });
  },
};

/**
 * Grants of workspace access to chats, as the Hub makes them for someone (another chat, the user from a message's
 * link, a Topic, an issue's or change request's home): shown in the chat's Workspaces picker, so access a chat has
 * can be traced. It records only; it never changes access.
 */
export class WorkspaceGrantLog {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: WorkspaceGrantLogStore = settingsStore) {}

  record(entry: WorkspaceGrantEntry): Promise<void> {
    const next = this.writes.catch(() => undefined).then(async () => {
      const entries = await this.store.read();
      entries.push(entry);
      await this.store.write(entries.slice(-MAX_ENTRIES));
    });
    this.writes = next;
    return next;
  }

  /** The latest grant of each workspace to one chat. */
  async latestFor(chat: string): Promise<Record<string, ChatWorkspaceGrant>> {
    await this.writes.catch(() => undefined);
    const out: Record<string, ChatWorkspaceGrant> = {};
    for (const entry of await this.store.read()) {
      if (entry.chat !== chat) continue;
      const { chat: _chat, workspaceId, ...grant } = entry;
      out[workspaceId] = grant;
    }
    return out;
  }
}

/** The Hub's one grant log: every user of it shares its write queue, so no grant overwrites another's record. */
let shared: WorkspaceGrantLog | null = null;
export function workspaceGrantLog(): WorkspaceGrantLog {
  shared ??= new WorkspaceGrantLog();
  return shared;
}
