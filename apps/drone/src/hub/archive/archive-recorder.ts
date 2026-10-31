import { getHubSettingRecordSync, getHubSettingsRepository } from '../../host/hub-settings-repository';
import {
  listArchiveOutboxFromStore,
  removeArchiveOutboxEntriesFromStore,
  subscribeChatRemovals,
  type ArchiveOutboxEntry,
} from '../transcript-store';
import { getArchiveStore, type ArchiveStore } from './archive-store';

const ARCHIVE_SETTINGS_KEY = 'archive';
const DRAIN_DELAY_MS = 500;
const DRAIN_INTERVAL_MS = 10 * 60_000;
const DRAIN_BATCH = 10;

export type ArchiveSettings = { keepChatHomes: boolean };

const DEFAULT_ARCHIVE_SETTINGS: ArchiveSettings = { keepChatHomes: true };

export function readArchiveSettings(): ArchiveSettings {
  const value = getHubSettingRecordSync<Partial<ArchiveSettings>>(ARCHIVE_SETTINGS_KEY)?.value;
  return {
    keepChatHomes: typeof value?.keepChatHomes === 'boolean' ? value.keepChatHomes : DEFAULT_ARCHIVE_SETTINGS.keepChatHomes,
  };
}

export async function updateArchiveSettings(patch: Partial<ArchiveSettings>): Promise<ArchiveSettings> {
  await (await getHubSettingsRepository()).update<ArchiveSettings>(ARCHIVE_SETTINGS_KEY, (current) => ({
    ...DEFAULT_ARCHIVE_SETTINGS,
    ...(current?.value ?? {}),
    ...(typeof patch.keepChatHomes === 'boolean' ? { keepChatHomes: patch.keepChatHomes } : {}),
  }));
  return readArchiveSettings();
}

/** Moves one queued deletion into the archive. */
export function recordArchiveOutboxEntry(archive: ArchiveStore, entry: ArchiveOutboxEntry): void {
  if (entry.kind === 'drone') {
    archive.addDrone({ ...entry.drone, deletedAt: entry.deletedAt, lastSeenAt: null, source: 'deleted' });
    return;
  }
  const chat = entry.chat ?? {};
  archive.addChat({
    chatId: typeof chat.id === 'string' && chat.id.trim() ? chat.id.trim() : null,
    droneId: entry.droneId,
    chatName: entry.chatName,
    droneName: entry.drone?.name ?? null,
    repoPath: entry.drone?.repoPath ?? null,
    createdAt: typeof chat.createdAt === 'string' ? chat.createdAt : null,
    deletedAt: entry.deletedAt,
    lastSeenAt: null,
    source: entry.reason,
    metadata: chat,
    turns: Array.isArray(chat.turns) ? chat.turns : [],
  });
}

/**
 * Deleting a chat or drone queues it in hub.sqlite in the same transaction; this moves the queue into the archive soon
 * after, and again on start and every few minutes in case the Hub stopped in between.
 */
export class ArchiveRecorder {
  private draining: Promise<number> | null = null;
  private drainAgain = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly archive: () => ArchiveStore = getArchiveStore,
    private readonly outbox = { list: listArchiveOutboxFromStore, remove: removeArchiveOutboxEntriesFromStore },
  ) {}

  /** Returns how many queued deletions were archived. */
  drain(): Promise<number> {
    if (this.draining) {
      this.drainAgain = true;
      return this.draining;
    }
    const run = (async () => {
      let archived = 0;
      try {
        do {
          this.drainAgain = false;
          // Entries that fail stay queued for the next drain; this one moves past them so they cannot hold up the rest.
          let afterId = 0;
          for (;;) {
            const entries = this.outbox.list(DRAIN_BATCH, afterId);
            if (!entries.length) break;
            afterId = entries.at(-1)!.id;
            const archive = this.archive();
            let recorded: ArchiveOutboxEntry[] = entries;
            try {
              archive.transaction(() => {
                for (const entry of entries) recordArchiveOutboxEntry(archive, entry);
              });
            } catch {
              recorded = entries.filter((entry) => {
                try {
                  archive.transaction(() => recordArchiveOutboxEntry(archive, entry));
                  return true;
                } catch (error) {
                  console.warn('[archive] could not archive a deleted', entry.kind, entry.id, error);
                  return false;
                }
              });
            }
            await this.outbox.remove(recorded.map((entry) => entry.id));
            archived += recorded.length;
            // Long queues (a drone with many chats) yield between batches.
            await new Promise((resolve) => setImmediate(resolve));
          }
        } while (this.drainAgain);
        return archived;
      } finally {
        this.draining = null;
      }
    })();
    this.draining = run;
    return run;
  }

  scheduleDrain(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain().catch((error) => console.warn('[archive] could not archive deleted chats', error));
    }, DRAIN_DELAY_MS);
    this.timer.unref?.();
  }

  /** Returns a stop function. */
  start(): () => void {
    const unsubscribe = subscribeChatRemovals(() => this.scheduleDrain());
    this.scheduleDrain();
    const interval = setInterval(() => this.scheduleDrain(), DRAIN_INTERVAL_MS);
    interval.unref?.();
    return () => {
      unsubscribe();
      clearInterval(interval);
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    };
  }
}
