import React from 'react';
import { create } from 'zustand';
import type { CanvasTopicItem } from '@drone/hub-model';
import { changeCanvasTopics } from '../canvas/canvas-topics-store';
import { UiButton, UiDialog } from '../../ui';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { topicsApi } from './topics-api';
import { openTopicPage } from './topic-page-store';

/** What the chooser puts in a Topic: chats (as members) or a channel (as one of its channels). */
export type TopicChooserRequest =
  | { kind: 'chats'; chatIds: string[]; label: string }
  | { kind: 'channel'; channelId: string; label: string }
  /** Anything else a Topic links to: drones, workspaces, files, worktrees, change requests. */
  | { kind: 'items'; items: CanvasTopicItem[]; label: string };

export const useTopicChooserStore = create<{ request: TopicChooserRequest | null; open: (request: TopicChooserRequest) => void; close: () => void }>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

export function chooseTopicFor(request: TopicChooserRequest): void {
  useTopicChooserStore.getState().open(request);
}

async function addItems(topicId: string, items: CanvasTopicItem[]): Promise<void> {
  const ok = await changeCanvasTopics([{ type: 'add-items', container: { topicId }, items }]);
  if (!ok) throw new Error(useCanvasTopicsStore.getState().error ?? 'The topic could not take them.');
}

/**
 * Puts chats or a channel in a Topic, an existing one or a new one. Chats can be linked (they stay where they belong)
 * or made to belong to the Topic; a channel always belongs to the Topic it moves to.
 */
export function TopicChooser() {
  const request = useTopicChooserStore((state) => state.request);
  const close = useTopicChooserStore((state) => state.close);
  React.useEffect(() => (request ? subscribeCanvasTopics() : undefined), [request]);
  const allTopics = useCanvasTopicsStore((state) => state.topics);
  const topics = React.useMemo(() => allTopics.filter((topic) => !topic.trashedAt), [allTopics]);
  const owners = useCanvasTopicsStore((state) => state.owners);
  const [choice, setChoice] = React.useState<string>('new');
  const [name, setName] = React.useState('');
  const [owned, setOwned] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    setChoice(topics[0]?.id ?? 'new');
    setName('');
    setOwned(false);
    setError(null);
    setBusy(false);
    // A fresh choice for each request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  if (!request) return null;
  const currentOwner = request.kind === 'channel' ? owners.channels[request.channelId] ?? null : null;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let topicId = choice;
      if (choice === 'new') {
        const topicName = name.trim();
        if (!topicName) throw new Error('Give the new topic a name.');
        const topic = await topicsApi.create(request.kind === 'channel'
          ? { name: topicName, fromChannelId: request.channelId }
          : { name: topicName, chatIds: request.kind === 'chats' && !owned ? request.chatIds : [] });
        topicId = topic.id;
        if (request.kind === 'chats' && owned) await topicsApi.addMembers(topicId, request.chatIds, true);
        if (request.kind === 'items') await addItems(topicId, request.items);
      } else if (request.kind === 'items') {
        await addItems(topicId, request.items);
      } else if (request.kind === 'channel') {
        await topicsApi.move('channels', request.channelId, topicId);
      } else if (owned) {
        for (const chatId of request.chatIds) await topicsApi.move('chats', chatId, topicId);
      } else {
        await topicsApi.addMembers(topicId, request.chatIds, false);
      }
      close();
      openTopicPage(topicId, request.kind === 'channel' ? 'channels' : 'members');
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
      setBusy(false);
    }
  };
  return (
    <UiDialog
      open
      onClose={close}
      title={request.kind === 'channel' ? `Move #${request.label} to a topic` : `Add ${request.label} to a topic`}
      description={request.kind === 'items' ? 'It shows on the topic’s page and board; nobody is given access to anything.' : undefined}
      size="small"
      footer={
        <div className="flex w-full items-center gap-2">
          {error ? <span className="min-w-0 flex-1 truncate text-12 text-[var(--red)]">{error}</span> : <span className="flex-1" />}
          <UiButton variant="ghost" onClick={close}>Cancel</UiButton>
          <UiButton variant="primary" loading={busy} onClick={() => void submit()}>
            {request.kind === 'channel' ? 'Move' : owned ? 'Move' : 'Add'}
          </UiButton>
        </div>
      }
    >
      <div className="flex flex-col gap-1">
        {topics.map((topic) => (
          <label key={topic.id} className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1.5 text-13 hover:bg-[var(--hover)]">
            <input type="radio" name="topic" checked={choice === topic.id} disabled={topic.id === currentOwner} onChange={() => setChoice(topic.id)} />
            <span className="min-w-0 flex-1 truncate text-[var(--fg)]">{topic.name}</span>
            {topic.id === currentOwner ? <span className="text-11 text-[var(--muted-dim)]">here now</span> : null}
          </label>
        ))}
        <label className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1.5 text-13 hover:bg-[var(--hover)]">
          <input type="radio" name="topic" checked={choice === 'new'} onChange={() => setChoice('new')} />
          <span className="text-[var(--fg)]">New topic</span>
          {choice === 'new' ? (
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submit();
              }}
              placeholder={request.kind === 'channel' ? request.label : 'Topic name'}
              aria-label="New topic name"
              className="ml-1 h-7 min-w-0 flex-1 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel)] px-2 text-12 outline-none focus:border-[var(--accent-border)]"
            />
          ) : null}
        </label>
        {request.kind === 'chats' ? (
          <label className="mt-2 flex cursor-pointer items-start gap-2 px-2 text-12 text-[var(--muted)]">
            <input type="checkbox" checked={owned} onChange={(event) => setOwned(event.target.checked)} className="mt-0.5" />
            <span>
              Belongs to this topic: it goes to trash with the topic, and leaves any topic it belonged to (which keeps it as linked).
            </span>
          </label>
        ) : request.kind === 'channel' ? (
          <p className="mt-2 px-2 text-12 text-[var(--muted)]">The channel's members join the topic.</p>
        ) : null}
      </div>
    </UiDialog>
  );
}
