import React from 'react';
import { create } from 'zustand';
import type { CanvasTopic } from '@drone/hub-model';
import { UiButton, UiDialog } from '../../ui';
import { requestJson } from '../http';
import { sendDroneChatPrompt } from '../app/chat-api';
import { chatPathRef } from '../app/chat-identity';
import { rememberAgentModelPick, rememberedAgentModelPick } from '../app/agent-model-picks';
import { agentAccessChoiceGroups, agentAccessSupport } from '../app/agent-access-choice-groups';
import { newChatConfigurationForAgent } from '../app/new-chat-creation';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { ChatComposerRuntimePicker } from '../chat/ChatComposerRuntimePicker';
import { useCanvasModelPicker } from '../canvas/CanvasDraftControls';
import { canvasSettingsForAgent, normalizeCanvasNewCardSettings, type CanvasNewCardSettings } from '../canvas/canvas-new-card-settings';
import { setTopicChatDrone, setTopicRepoPath } from '../canvas/topic-items';
import { addChannelMembers } from '../channels/channels-api';
import { announceTopicChanged } from './topics-api';
import { useTopicsContext } from './TopicsContext';
import { RuntimeIcon } from './TopicsSidebarSection';
import { TopicMenuSelect } from './TopicMenuSelect';

/**
 * Where a new agent starts from: a Topic, optionally one of its channels (it joins that too), or a member chat (it is
 * made by that chat, as when an agent creates one).
 */
export type TopicNewAgentRequest = {
  topic: CanvasTopic;
  channelId?: string;
  channelName?: string;
  creator?: { chatId: string; droneId: string; chatName: string };
};

export const useTopicNewAgentStore = create<{
  request: TopicNewAgentRequest | null;
  open: (request: TopicNewAgentRequest) => void;
  close: () => void;
}>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

export function startAgentInTopic(request: TopicNewAgentRequest): void {
  useTopicNewAgentStore.getState().open(request);
}

const SETTINGS_KEY = 'drone-hub:topics:new-agent-settings';

function rememberedSettings(): CanvasNewCardSettings | null {
  try {
    return normalizeCanvasNewCardSettings(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

function rememberSettings(settings: CanvasNewCardSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Remembered only where storage works.
  }
}

/**
 * New agent, started from a Topic: the first message, the agent with its model and access (the composers' own
 * picker), and where it runs. On this computer it is a new chat in the Topic's host drone (kept on the Topic for next
 * time); in a container it is a new drone in the Topic's repository. Either way the chat belongs to the Topic.
 */
export function TopicNewAgentDialog() {
  const request = useTopicNewAgentStore((state) => state.request);
  const close = useTopicNewAgentStore((state) => state.close);
  const { drones, droneById, openChat, agentEntries, resolveAgentKey, spawnAgentKey, spawnModel } = useTopicsContext();
  const [where, setWhere] = React.useState<'host' | 'container'>('host');
  const [droneId, setDroneId] = React.useState('');
  const [repoPath, setRepoPath] = React.useState('');
  const [name, setName] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState(false);
  const [settings, setSettings] = React.useState<CanvasNewCardSettings>(() => defaultSettings());
  const hostDrones = React.useMemo(() => drones.filter((drone) => drone.runtime === 'host'), [drones]);
  const repos = React.useMemo(() => [...new Set(drones.map((drone) => drone.repoPath).filter(Boolean))].sort(), [drones]);

  function defaultSettings(): CanvasNewCardSettings {
    const ui = useDroneHubUiStore.getState();
    return rememberedSettings() ?? {
      agentKey: spawnAgentKey,
      model: spawnModel,
      reasoning: String(ui.spawnReasoning ?? '').trim(),
      permissionMode: ui.spawnAgentPermissionMode,
      approvalPolicy: ui.spawnApprovalPolicy,
    };
  }

  React.useEffect(() => {
    if (!request) return;
    const topic = request.topic;
    const creatorDrone = request.creator ? droneById[request.creator.droneId] : undefined;
    // A chat started from a member chat goes beside it when that is on this computer.
    const chosen = creatorDrone?.runtime === 'host'
      ? creatorDrone.id
      : topic.chatDroneId && droneById[topic.chatDroneId]?.runtime === 'host' ? topic.chatDroneId : '';
    setDroneId(chosen || hostDrones[0]?.id || '');
    setRepoPath(topic.repoPath || creatorDrone?.repoPath || repos[0] || '');
    setWhere(chosen || !(topic.repoPath || creatorDrone?.repoPath) ? 'host' : 'container');
    setName('');
    setMessage('');
    setError(null);
    setBusy(false);
    setCreated(false);
    setSettings(defaultSettings());
    // A fresh form for each request; the drone list only seeds it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const agent = React.useMemo(() => resolveAgentKey(settings.agentKey), [resolveAgentKey, settings.agentKey]);
  const changeSettings = (next: CanvasNewCardSettings) => {
    setSettings(next);
    rememberSettings(next);
  };
  const modelPicker = useCanvasModelPicker({
    agent,
    agentKey: settings.agentKey,
    model: settings.model,
    reasoning: settings.reasoning,
    onChange: (patch) => {
      const next = { ...settings, ...patch };
      rememberAgentModelPick(next.agentKey, { model: next.model, reasoning: next.reasoning });
      changeSettings(next);
    },
    disabled: busy,
  });
  if (!request) return null;
  const { topic } = request;
  const agentLabel = (() => {
    for (const entry of agentEntries) {
      if (entry.kind !== 'separator' && entry.value === settings.agentKey && typeof entry.label === 'string') return entry.label;
    }
    return agent.kind === 'custom' ? agent.label || agent.id : settings.agentKey;
  })();

  const submit = async () => {
    const prompt = message.trim();
    if (!prompt) {
      setError('Write the first message.');
      return;
    }
    setBusy(true);
    setError(null);
    const configuration = newChatConfigurationForAgent(agent, settings);
    try {
      if (where === 'host') {
        const drone = droneById[droneId];
        if (!drone) throw new Error('Choose a drone on this computer.');
        if (topic.chatDroneId !== drone.id) setTopicChatDrone(topic.id, drone.id);
        const chatName = uniqueChatName(name.trim() || nextAgentName(drone.chats ?? []), drone.chats ?? []);
        const created = await requestJson<{ chatId: string | null }>(`/api/drones/${encodeURIComponent(drone.id)}/chats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: chatName,
            topicId: topic.id,
            ...(request.creator ? { createdBy: { kind: 'chat', ...request.creator } } : {}),
          }),
        });
        // The chat exists from here on: a failure below must not lead to a second one.
        const afterCreate = async <T,>(what: string, work: () => Promise<T>): Promise<T> => {
          try {
            return await work();
          } catch (cause: any) {
            throw Object.assign(new Error(`“${chatName}” was created in ${drone.name}, but ${what}: ${String(cause?.message ?? cause)}`), { created: true });
          }
        };
        await afterCreate('its agent settings could not be applied', () => requestJson(`/api/drones/${encodeURIComponent(drone.id)}/chats/${chatPathRef(drone.id, chatName)}/config`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            agent: configuration.agent,
            model: configuration.model ?? null,
            reasoning: configuration.reasoning ?? null,
            agentPermissionMode: configuration.agentPermissionMode,
            ...(configuration.approvalPolicy ? { approvalPolicy: configuration.approvalPolicy } : {}),
          }),
        }));
        if (request.channelId && created.chatId) {
          await afterCreate(`it could not join #${request.channelName ?? 'the channel'}`, () => addChannelMembers(request.channelId!, [{ chatId: created.chatId! }]));
        }
        await afterCreate('its first message could not be sent', () => sendDroneChatPrompt(requestJson, { droneId: drone.id, chatName, prompt }));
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
            seedAgent: configuration.agent,
            ...(configuration.model ? { seedModel: configuration.model } : {}),
            ...(configuration.reasoning ? { seedReasoning: configuration.reasoning } : {}),
            ...(configuration.agentPermissionMode !== 'execute' ? { seedAgentPermissionMode: configuration.agentPermissionMode } : {}),
            ...(configuration.approvalPolicy && configuration.approvalPolicy !== 'ask' ? { seedApprovalPolicy: configuration.approvalPolicy } : {}),
            seedPrompt: prompt,
            seedSubmittedAt: new Date().toISOString(),
          }),
        });
        // The drone makes its chat once it has started; the Hub joins it to the topic then.
        await requestJson(`/api/topics/${encodeURIComponent(topic.id)}/pending-chats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ droneId: data.id, chatName: 'default', ...(request.channelId ? { channelId: request.channelId } : {}) }),
        }).catch((cause: any) => {
          throw Object.assign(new Error(`The drone ${data.name || data.id} is starting, but it will not join the topic: ${String(cause?.message ?? cause)}. Add its chat from the Members tab.`), { created: true });
        });
        close();
      }
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
      setBusy(false);
      // Something was made already: Start must not make it again.
      if (cause?.created) setCreated(true);
    }
  };

  const choiceClass = (on: boolean) =>
    `inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-medium)] border px-2.5 text-12 ${
      on ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--fg-strong)]' : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--fg-secondary)]'
    }`;
  const fieldClass = 'h-8 min-w-0 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel)] px-2 text-13 text-[var(--fg)] outline-none focus:border-[var(--accent-border)]';
  const description = request.creator
    ? `Made by ${request.creator.chatName}; it belongs to the topic.`
    : request.channelName
      ? `It belongs to the topic and joins #${request.channelName}.`
      : 'It belongs to the topic: its channel, its workspaces, and the topic as its home.';
  return (
    <UiDialog
      open
      onClose={close}
      title={`New agent in ${topic.name}`}
      description={description}
      size="medium"
      footer={
        <div className="flex w-full items-center gap-2">
          {error ? <span className="min-w-0 flex-1 truncate text-12 text-[var(--red)]">{error}</span> : <span className="flex-1" />}
          <UiButton variant="ghost" onClick={close}>{created ? 'Close' : 'Cancel'}</UiButton>
          <UiButton variant="primary" loading={busy} disabled={created} onClick={() => void submit()}>Start</UiButton>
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
        <div className="flex flex-wrap items-center gap-2" data-topic-new-agent-picker="">
          <ChatComposerRuntimePicker inDialog config={{
            agent: {
              value: settings.agentKey,
              label: agentLabel,
              entries: agentEntries,
              onChange: (key) => changeSettings(canvasSettingsForAgent(settings, key, resolveAgentKey(key), rememberedAgentModelPick(key))),
              disabled: busy,
            },
            model: modelPicker,
            choiceGroups: agentAccessChoiceGroups({
              permissionMode: settings.permissionMode,
              onPermissionModeChange: (permissionMode) => changeSettings({ ...settings, permissionMode }),
              approvalPolicy: settings.approvalPolicy,
              onApprovalPolicyChange: (approvalPolicy) => changeSettings({ ...settings, approvalPolicy }),
              ...agentAccessSupport(agent),
              disabled: busy,
            }),
          }} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={choiceClass(where === 'host')} onClick={() => setWhere('host')} aria-pressed={where === 'host'}>
            <RuntimeIcon runtime="host" /> Host
          </button>
          <button type="button" className={choiceClass(where === 'container')} onClick={() => setWhere('container')} aria-pressed={where === 'container'}>
            <RuntimeIcon runtime="container" /> Container
          </button>
          {where === 'host' ? (
            <TopicMenuSelect
              label="Host drone"
              value={droneId}
              onChange={setDroneId}
              disabled={hostDrones.length === 0}
              options={hostDrones.length ? hostDrones.map((drone) => ({ value: drone.id, label: drone.name })) : [{ value: '', label: 'No drones on this computer' }]}
            />
          ) : (
            <TopicMenuSelect
              label="Repository"
              value={repoPath}
              onChange={setRepoPath}
              disabled={repos.length === 0}
              options={repos.length ? repos.map((repo) => ({ value: repo, label: repo.split(/[\\/]/).filter(Boolean).pop() ?? repo, hint: repo })) : [{ value: '', label: 'No repositories' }]}
            />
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
