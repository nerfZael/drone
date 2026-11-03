import React from 'react';
import { create } from 'zustand';
import type { CanvasTopic } from '@drone/hub-model';
import { UiButton, UiDialog } from '../../ui';
import { requestJson } from '../http';
import { sendDroneChatPrompt } from '../app/chat-api';
import { setTopicChatDrone, setTopicRepoPath } from '../canvas/topic-items';
import { addChannelMembers } from '../channels/channels-api';
import { announceTopicChanged, topicsApi } from './topics-api';
import { useTopicsContext } from './TopicsContext';
import { RuntimeIcon } from './TopicsSidebarSection';

/** Where a new agent starts from: a Topic, optionally one of its channels it also joins. */
export type TopicNewAgentRequest = { topic: CanvasTopic; channelId?: string; channelName?: string };

export const useTopicNewAgentStore = create<{
  request: TopicNewAgentRequest | null;
  /** Container chats made from a Topic, joined once their drone gives them an id. */
  pending: Array<{ droneId: string; chatName: string; topicId: string; channelId?: string }>;
  open: (request: TopicNewAgentRequest) => void;
  close: () => void;
}>()((set) => ({
  request: null,
  pending: [],
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

export function startAgentInTopic(request: TopicNewAgentRequest): void {
  useTopicNewAgentStore.getState().open(request);
}

/** Joins container chats to their Topic as soon as their drone has made them. */
function usePendingJoins() {
  const { droneById } = useTopicsContext();
  const pending = useTopicNewAgentStore((state) => state.pending);
  React.useEffect(() => {
    for (const entry of pending) {
      const chatId = droneById[entry.droneId]?.chatIds?.[entry.chatName];
      if (!chatId) continue;
      useTopicNewAgentStore.setState((state) => ({ pending: state.pending.filter((item) => item !== entry) }));
      void topicsApi.addMembers(entry.topicId, [chatId], true)
        .then(() => (entry.channelId ? addChannelMembers(entry.channelId, [{ chatId }]) : undefined))
        .catch(() => announceTopicChanged());
    }
  }, [droneById, pending]);
}

/**
 * New agent, started from a Topic: one message, and where it runs. On this computer it is a new chat in the Topic's
 * host drone (asked once, then remembered on the Topic); in a container it is a new drone in the Topic's repository.
 * Either way the chat belongs to the Topic.
 */
export function TopicNewAgentDialog() {
  usePendingJoins();
  const request = useTopicNewAgentStore((state) => state.request);
  const close = useTopicNewAgentStore((state) => state.close);
  const { drones, droneById, openChat } = useTopicsContext();
  const [where, setWhere] = React.useState<'host' | 'container'>('host');
  const [droneId, setDroneId] = React.useState('');
  const [repoPath, setRepoPath] = React.useState('');
  const [name, setName] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const hostDrones = React.useMemo(() => drones.filter((drone) => drone.runtime === 'host'), [drones]);
  const repos = React.useMemo(() => [...new Set(drones.map((drone) => drone.repoPath).filter(Boolean))].sort(), [drones]);

  React.useEffect(() => {
    if (!request) return;
    const topic = request.topic;
    const chosen = topic.chatDroneId && droneById[topic.chatDroneId]?.runtime === 'host' ? topic.chatDroneId : '';
    setDroneId(chosen || hostDrones[0]?.id || '');
    setRepoPath(topic.repoPath || repos[0] || '');
    setWhere(chosen || !topic.repoPath ? 'host' : 'container');
    setName('');
    setMessage('');
    setError(null);
    setBusy(false);
    // A fresh form for each request; the drone list only seeds it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  if (!request) return null;
  const { topic } = request;

  const submit = async () => {
    const prompt = message.trim();
    if (!prompt) {
      setError('Write the first message.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (where === 'host') {
        const drone = droneById[droneId];
        if (!drone) throw new Error('Choose a drone on this computer.');
        if (topic.chatDroneId !== drone.id) setTopicChatDrone(topic.id, drone.id);
        const chatName = uniqueChatName(name.trim() || nextAgentName(drone.chats ?? []), drone.chats ?? []);
        const created = await requestJson<{ chatId: string | null }>(`/api/drones/${encodeURIComponent(drone.id)}/chats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: chatName, topicId: topic.id }),
        });
        if (request.channelId && created.chatId) await addChannelMembers(request.channelId, [{ chatId: created.chatId }]);
        await sendDroneChatPrompt(requestJson, { droneId: drone.id, chatName, prompt });
        announceTopicChanged();
        close();
        openChat(drone.id, chatName);
      } else {
        if (!repoPath) throw new Error('Choose the repository the new drone works in.');
        if (topic.repoPath !== repoPath) setTopicRepoPath(topic.id, repoPath);
        const data = await requestJson<{ id: string; name: string }>('/api/drones', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            repoPath,
            ...(name.trim() ? { name: name.trim() } : {}),
            seedChat: 'default',
            seedPrompt: prompt,
            seedSubmittedAt: new Date().toISOString(),
          }),
        });
        useTopicNewAgentStore.setState((state) => ({
          pending: [...state.pending, { droneId: data.id, chatName: 'default', topicId: topic.id, ...(request.channelId ? { channelId: request.channelId } : {}) }],
        }));
        close();
      }
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
      setBusy(false);
    }
  };

  const choiceClass = (on: boolean) =>
    `inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-medium)] border px-2.5 text-12 ${
      on ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--fg-strong)]' : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--fg-secondary)]'
    }`;
  const fieldClass = 'h-8 min-w-0 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel)] px-2 text-13 text-[var(--fg)] outline-none focus:border-[var(--accent-border)]';
  return (
    <UiDialog
      open
      onClose={close}
      title={`New agent in ${topic.name}`}
      description={request.channelName ? `It joins the topic and #${request.channelName}.` : 'It belongs to the topic: its channel, its workspaces, and the topic as its home.'}
      size="medium"
      footer={
        <div className="flex w-full items-center gap-2">
          {error ? <span className="min-w-0 flex-1 truncate text-12 text-[var(--red)]">{error}</span> : <span className="flex-1" />}
          <UiButton variant="ghost" onClick={close}>Cancel</UiButton>
          <UiButton variant="primary" loading={busy} onClick={() => void submit()}>Start</UiButton>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <textarea
          autoFocus
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit();
          }}
          placeholder="What should it do?"
          aria-label="First message"
          rows={5}
          className="min-h-24 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel)] p-2.5 text-13 text-[var(--fg)] outline-none focus:border-[var(--accent-border)]"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={choiceClass(where === 'host')} onClick={() => setWhere('host')} aria-pressed={where === 'host'}>
            <RuntimeIcon runtime="host" /> Host
          </button>
          <button type="button" className={choiceClass(where === 'container')} onClick={() => setWhere('container')} aria-pressed={where === 'container'}>
            <RuntimeIcon runtime="container" /> Container
          </button>
          {where === 'host' ? (
            <select value={droneId} onChange={(event) => setDroneId(event.target.value)} aria-label="Host drone" className={fieldClass}>
              {hostDrones.length === 0 ? <option value="">No drones on this computer</option> : null}
              {hostDrones.map((drone) => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
            </select>
          ) : (
            <select value={repoPath} onChange={(event) => setRepoPath(event.target.value)} aria-label="Repository" className={fieldClass}>
              {repos.length === 0 ? <option value="">No repositories</option> : null}
              {repos.map((repo) => <option key={repo} value={repo}>{repo}</option>)}
            </select>
          )}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={where === 'host' ? 'Chat name (optional)' : 'Drone name (optional)'}
            aria-label="Name"
            className={`${fieldClass} flex-1`}
          />
        </div>
        <p className="text-11 text-[var(--muted-dim)]">
          {where === 'host'
            ? 'A new chat in this drone; the topic remembers the drone for next time.'
            : 'A new container drone in this repository; it joins the topic once it has started.'}
        </p>
      </div>
    </UiDialog>
  );
}

function nextAgentName(existing: readonly string[]): string {
  for (let n = 1; ; n += 1) if (!existing.includes(`Agent ${n}`)) return `Agent ${n}`;
}

function uniqueChatName(wanted: string, existing: readonly string[]): string {
  if (!existing.includes(wanted)) return wanted;
  for (let n = 2; ; n += 1) if (!existing.includes(`${wanted} ${n}`)) return `${wanted} ${n}`;
}
