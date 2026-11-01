import React from 'react';
import { formatReasoningLabel } from '@drone/assistant-chat';
import {
  CHANGE_REQUEST_AGENT_KINDS,
  type ChangeRequestAgentDefinition,
  type ChangeRequestAgentKind,
} from '@drone/hub-model/change-requests';

import { UiBadge, UiButton, UiField, UiInput, UiSwitch, UiTextarea } from '../../ui/components';
import { confirmDialog } from '../../ui/AppConfirmDialog';
import { SettingsSection } from '../app/SettingsSurface';
import { useCanvasModelPicker } from '../canvas/CanvasDraftControls';
import { ChatComposerRuntimePicker } from '../chat/ChatComposerRuntimePicker';
import {
  createChangeRequestAgent,
  deleteChangeRequestAgent,
  listChangeRequestAgents,
  updateChangeRequestAgent,
  type ChangeRequestAgentInput,
} from './change-request-agents-api';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const EMPTY_AGENT: ChangeRequestAgentInput = {
  name: '',
  initialMessage: '',
  agentId: 'claude',
  model: null,
  reasoning: null,
  wakeOnReplies: true,
};

/** The composer's agent keys for the agents a change request agent can be. */
const AGENT_ENTRIES = CHANGE_REQUEST_AGENT_KINDS.map((kind) => ({ value: `builtin:${kind.id}`, label: kind.label }));

export function agentKindLabel(agentId: string): string {
  return CHANGE_REQUEST_AGENT_KINDS.find((kind) => kind.id === agentId)?.label ?? agentId;
}

/** Settings → Change requests: agents you can start on any change request. */
export function ChangeRequestAgentsSettingsTab() {
  const [agents, setAgents] = React.useState<ChangeRequestAgentDefinition[] | null>(null);
  const [error, setError] = React.useState('');
  const [editingId, setEditingId] = React.useState<string | 'new' | null>(null);

  const refresh = React.useCallback(async () => {
    try {
      setAgents(await listChangeRequestAgents());
      setError('');
    } catch (cause) {
      setError(errorText(cause));
    }
  }, []);
  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const remove = async (agent: ChangeRequestAgentDefinition) => {
    const confirmed = await confirmDialog({
      title: `Delete “${agent.name}”?`,
      message: 'It disappears from change requests. Chats it already started stay until their request completes.',
      confirmLabel: 'Delete agent',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await deleteChangeRequestAgent(agent.id);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  return (
    <SettingsSection
      title="Agents"
      description="Agents you can start on any change request from its page. All agents of one request run as chats in one container, which is not shown in the sidebar and is deleted when the request is merged or closed. Each starts in its own worktree with the request's destination, source and merged result as branches. They can read the request and comment on it, but not change, land or close it, message other chats, or create chats and drones."
      actions={
        editingId === null ? (
          <UiButton size="small" variant="primary" onClick={() => setEditingId('new')}>
            Add agent
          </UiButton>
        ) : null
      }
    >
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      {editingId === 'new' ? (
        <AgentForm
          initial={EMPTY_AGENT}
          submitLabel="Add agent"
          onCancel={() => setEditingId(null)}
          onSubmit={async (input) => {
            await createChangeRequestAgent(input);
            setEditingId(null);
            await refresh();
          }}
        />
      ) : null}
      {agents === null ? (
        <p role="status" className="text-sm text-[var(--muted)]">Loading agents…</p>
      ) : agents.length === 0 && editingId !== 'new' ? (
        <p className="text-sm text-[var(--muted)]">No agents yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--border-subtle)]">
          {agents.map((agent) =>
            editingId === agent.id ? (
              <li key={agent.id} className="py-2.5">
                <AgentForm
                  initial={agent}
                  submitLabel="Save"
                  onCancel={() => setEditingId(null)}
                  onSubmit={async (input) => {
                    await updateChangeRequestAgent(agent.id, input);
                    setEditingId(null);
                    await refresh();
                  }}
                />
              </li>
            ) : (
              <li key={agent.id} className="flex items-start gap-3 py-2.5" data-change-request-agent={agent.id}>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm text-[var(--fg)]">{agent.name}</span>
                    <UiBadge tone="neutral">{agentKindLabel(agent.agentId)}</UiBadge>
                    <span className="truncate font-mono text-xs text-[var(--muted)]">
                      {agent.model ?? 'Default model'}
                      {agent.reasoning ? ` (${formatReasoningLabel(agent.reasoning)})` : ''}
                    </span>
                    {agent.wakeOnReplies === false ? <UiBadge tone="neutral">Reports once</UiBadge> : null}
                  </div>
                  <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-xs text-[var(--muted)]">{agent.initialMessage}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <UiButton size="small" disabled={editingId !== null} onClick={() => setEditingId(agent.id)}>
                    Edit
                  </UiButton>
                  <UiButton size="small" disabled={editingId !== null} onClick={() => void remove(agent)}>
                    Delete
                  </UiButton>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </SettingsSection>
  );
}

function AgentForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: ChangeRequestAgentInput;
  submitLabel: string;
  onSubmit: (input: ChangeRequestAgentInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = React.useState(initial.name);
  const [initialMessage, setInitialMessage] = React.useState(initial.initialMessage);
  const [agentId, setAgentId] = React.useState(initial.agentId);
  const [model, setModel] = React.useState(initial.model ?? '');
  const [reasoning, setReasoning] = React.useState(initial.reasoning ?? '');
  const [wakeOnReplies, setWakeOnReplies] = React.useState(initial.wakeOnReplies !== false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  // The same model picker as the chat composer, from the agent's model catalog for containers.
  const modelPicker = useCanvasModelPicker({
    agent: { kind: 'builtin', id: agentId as ChangeRequestAgentKind },
    agentKey: `builtin:${agentId}`,
    model,
    reasoning,
    onChange: (next) => {
      if (next.model !== undefined) setModel(next.model);
      if (next.reasoning !== undefined) setReasoning(next.reasoning);
    },
    disabled: busy,
  });
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await onSubmit({
        name,
        initialMessage,
        agentId,
        model: model.trim() || null,
        reasoning: reasoning.trim() || null,
        wakeOnReplies,
      });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] p-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <UiField label="Name" htmlFor="change-request-agent-name" required>
          <UiInput
            id="change-request-agent-name"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Security review"
            disabled={busy}
          />
        </UiField>
        <UiField label="Agent and model">
          <div className="flex h-9 items-center rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)]">
            <ChatComposerRuntimePicker
              config={{
                agent: {
                  value: `builtin:${agentId}`,
                  label: agentKindLabel(agentId),
                  entries: AGENT_ENTRIES,
                  // Another agent has its own models: start from its default.
                  onChange: (key) => {
                    const next = key.replace(/^builtin:/, '');
                    if (next === agentId) return;
                    setAgentId(next);
                    setModel('');
                    setReasoning('');
                  },
                  disabled: busy,
                },
                model: modelPicker,
              }}
            />
          </div>
        </UiField>
      </div>
      <UiField
        label="Initial message"
        htmlFor="change-request-agent-message"
        description="The agent's first message. DroneHub adds the request's number, branches and worktree after it."
        required
      >
        <UiTextarea
          id="change-request-agent-message"
          value={initialMessage}
          onChange={(event) => setInitialMessage(event.target.value)}
          rows={6}
          placeholder="Review this change request for correctness bugs. Leave a line comment for each problem you find."
          disabled={busy}
        />
      </UiField>
      <UiSwitch
        checked={wakeOnReplies}
        onCheckedChange={setWakeOnReplies}
        disabled={busy}
        label="Wake on replies"
        description="After its first comment, the agent hears replies and edits from the request's author chat or you in threads it wrote in, and follows up. Other agents' comments never wake it."
      />
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      <div className="flex justify-end gap-1.5">
        <UiButton type="button" size="small" onClick={onCancel} disabled={busy}>
          Cancel
        </UiButton>
        <UiButton
          type="submit"
          size="small"
          variant="primary"
          loading={busy}
          disabled={!name.trim() || !initialMessage.trim()}
        >
          {submitLabel}
        </UiButton>
      </div>
    </form>
  );
}
