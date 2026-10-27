import crypto from 'node:crypto';
import {
  applyCanvasTopicsChange,
  normalizeCanvasTopicItems,
  normalizeCanvasTopicsState,
  type CanvasTopicsChange,
  type CanvasTopicsState,
} from '@drone/hub-model';
import { getHubSettingsRepository } from '../host/hub-settings-repository';
import { hubChangeEvents } from './hub-change-events';

const SETTING_KEY = 'canvas.topics';
const MAX_TOPICS = 500;

export type CanvasTopicsStorage = {
  read(): Promise<CanvasTopicsState>;
  write(value: CanvasTopicsState): Promise<void>;
};

const settingsStorage: CanvasTopicsStorage = {
  async read() {
    return normalizeCanvasTopicsState((await getHubSettingsRepository()).get<CanvasTopicsState>(SETTING_KEY)?.value);
  },
  async write(value) {
    await (await getHubSettingsRepository()).put(SETTING_KEY, value);
  },
};

function badRequest(message: string, status = 400) {
  return Object.assign(new Error(message), { status });
}

/**
 * The canvas's topics and the items added inside groups (packages/hub-model/src/canvas-topics.ts), shared by every
 * window, device and agent. Changes are applied one at a time, so two quick edits never overwrite each other.
 */
export class CanvasTopics {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: CanvasTopicsStorage = settingsStorage) {}

  state(): Promise<CanvasTopicsState> {
    return this.storage.read();
  }

  /** Applies the changes in order, all or none, and returns the state after them. */
  apply(changes: readonly unknown[]): Promise<CanvasTopicsState> {
    const run = this.writes
      .catch(() => {})
      .then(async () => {
        const current = await this.storage.read();
        let next = current;
        for (const change of changes) next = applyCanvasTopicsChange(next, parseChange(change));
        if (next.topics.length > MAX_TOPICS && next.topics.length > current.topics.length) {
          throw badRequest(`You can have at most ${MAX_TOPICS} topics.`);
        }
        if (next !== current) {
          await this.storage.write(next);
          // Every open canvas, on any device, reads them again.
          hubChangeEvents.emitCanvasTopicsChange();
        }
        return next;
      });
    this.writes = run;
    return run;
  }
}

function parseChange(value: unknown): CanvasTopicsChange {
  const raw = value && typeof value === 'object' ? (value as Record<string, any>) : {};
  const text = (field: unknown) => (typeof field === 'string' ? field.trim() : '');
  const container = () => {
    const box = raw.container && typeof raw.container === 'object' ? raw.container : {};
    if (text(box.topicId)) return { topicId: text(box.topicId) };
    if (text(box.groupKey)) return { groupKey: text(box.groupKey) };
    throw badRequest('Say which topic or group the items are in.');
  };
  switch (raw.type) {
    case 'create':
      return {
        type: 'create',
        id: text(raw.id) || crypto.randomUUID(),
        name: text(raw.name),
        repoPath: text(raw.repoPath),
        items: normalizeCanvasTopicItems(raw.items),
        createdAt: new Date().toISOString(),
      };
    case 'rename':
      return { type: 'rename', topicId: text(raw.topicId), name: text(raw.name) };
    case 'delete':
      return { type: 'delete', topicId: text(raw.topicId) };
    case 'set-repo':
      return { type: 'set-repo', topicId: text(raw.topicId), repoPath: text(raw.repoPath) };
    case 'set-chat-drone':
      return { type: 'set-chat-drone', topicId: text(raw.topicId), droneId: text(raw.droneId) };
    case 'add-items':
      return { type: 'add-items', container: container(), items: normalizeCanvasTopicItems(raw.items) };
    case 'remove-items':
      return { type: 'remove-items', container: container(), keys: Array.isArray(raw.keys) ? raw.keys.filter((key: unknown) => typeof key === 'string') : [] };
    case 'forget':
      return {
        type: 'forget',
        droneIds: Array.isArray(raw.droneIds) ? raw.droneIds.map(text).filter(Boolean) : [],
        chats: Array.isArray(raw.chats)
          ? raw.chats.flatMap((chat: any) => (text(chat?.droneId) && text(chat?.chatName)
            ? [{ droneId: text(chat.droneId), chatName: text(chat.chatName), chatId: text(chat.chatId) || null }]
            : []))
          : [],
      };
    default:
      throw badRequest(`Unknown topic change: ${String(raw.type)}`);
  }
}

let shared: CanvasTopics | null = null;
export function canvasTopics(): CanvasTopics {
  shared ??= new CanvasTopics();
  return shared;
}
