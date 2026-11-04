import React from 'react';
import { UiButton, UiSegmentedControl, UiSwitch } from '../../ui/components';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { requestJson } from '../http';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { deleteTopicForever, restoreTopic } from '../topics/topic-actions';
import { SettingsSection } from './SettingsSurface';
import { useAgentOpenStore } from '../topics/topic-context-store';
import { subscribeTopicSettings, topicsApi, useTopicRevision, useTopicSettingsStore, type TopicAccessLevel } from '../topics/topics-api';

const LEVELS = [
  { value: 'read' as const, label: 'Read' },
  { value: 'write' as const, label: 'Read & write' },
];

export function TopicsSettingsTab() {
  React.useEffect(() => subscribeTopicSettings(), []);
  const { settings, loaded } = useTopicSettingsStore();
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const save = async (patch: Partial<typeof settings>) => {
    setSaving(true);
    setError(null);
    try {
      await topicsApi.updateSettings(patch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SettingsSection
        title="Topics"
        description="A topic is one piece of work: its chats, from any drone, with channels and workspaces of its own, and the change requests its chats open. Topics show in the sidebar and open as a page."
      >
        <UiSwitch
          checked={settings.enabled}
          disabled={!loaded || saving}
          onCheckedChange={(checked) => void save({ enabled: checked })}
          label="Show topics"
          description="The Topics section in the sidebar, topic pages, and topics in the Channels window. Turned off, topics stay as they are and the canvas still shows them."
        />
        <AgentOpenRow />
      </SettingsSection>
      <SettingsSection
        title="Workspace access for new members"
        description="A chat joining a topic gets every workspace the topic owns. Chats that belong to the topic (made in it, or moved into it) and linked chats (added from elsewhere) can start with different access. Change a member's access on the topic's Members tab."
      >
        <div className="flex flex-col gap-3">
          <AccessRow
            label="Chats that belong to the topic"
            value={settings.ownedAccess}
            disabled={!loaded || saving}
            onChange={(ownedAccess) => void save({ ownedAccess })}
          />
          <AccessRow
            label="Linked chats"
            value={settings.linkedAccess}
            disabled={!loaded || saving}
            onChange={(linkedAccess) => void save({ linkedAccess })}
          />
          <p className="text-12 text-[var(--muted)]">
            Read only stops the DroneHub file tools from writing. An agent running on this computer (a host drone) can still write with its own shell.
          </p>
        </div>
        {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      </SettingsSection>
      <TopicTrashSection />
    </>
  );
}

/** Topics in trash, to restore or delete for good, and Topics deleted for good, kept in the archive. */
function TopicTrashSection() {
  React.useEffect(() => subscribeCanvasTopics(), []);
  const topics = useCanvasTopicsStore((state) => state.topics);
  const trashed = topics.filter((topic) => topic.trashedAt).sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)));
  const revision = useTopicRevision((state) => state.revision);
  const [archived, setArchived] = React.useState<Array<{ id: string; name: string; deletedAt: string; path: string }>>([]);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const confirm = useAppConfirmDialog();
  React.useEffect(() => {
    let cancelled = false;
    requestJson<{ topics: typeof archived }>('/api/topics/archive')
      .then((result) => {
        if (!cancelled) setArchived(result.topics);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [revision]);
  const run = async (id: string, work: () => Promise<void>) => {
    setBusy(id);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <SettingsSection
      title="Trash"
      description="Topics you deleted, with the channels, workspaces and chats that belong to them. Restoring brings the members back with the channels and access they had. Deleting one for good keeps its record, channel messages and files in the archive."
    >
      {trashed.length === 0 ? <p className="text-12 text-[var(--muted)]">No topics in trash.</p> : null}
      {trashed.map((topic) => (
        <div key={topic.id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-13 text-[var(--fg)]">{topic.name}</span>
          <span className="shrink-0 text-11 text-[var(--muted-dim)]">{new Date(String(topic.trashedAt)).toLocaleString()}</span>
          <UiButton size="small" loading={busy === topic.id} onClick={() => void run(topic.id, () => restoreTopic(topic.id))}>Restore</UiButton>
          <UiButton
            size="small"
            variant="danger"
            disabled={busy === topic.id}
            onClick={() => void run(topic.id, async () => {
              const ok = await confirm({
                title: `Delete “${topic.name}” for good?`,
                message: 'Its channels are deleted. Its record, channel messages and workspace files go to the archive, read-only.',
                confirmLabel: 'Delete for good',
                destructive: true,
              });
              if (ok) await deleteTopicForever(topic.id);
            })}
          >
            Delete for good
          </UiButton>
        </div>
      ))}
      {archived.length ? (
        <div className="mt-3 flex flex-col gap-1">
          <span className="text-11 font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--muted)]">Archive</span>
          {archived.map((topic) => (
            <div key={topic.id} className="flex items-center gap-2 text-12">
              <span className="min-w-0 flex-1 truncate text-[var(--fg-secondary)]">{topic.name}</span>
              <span className="min-w-0 truncate font-mono text-11 text-[var(--muted-dim)]" title={topic.path}>{topic.path}</span>
            </div>
          ))}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
    </SettingsSection>
  );
}

const AGENT_OPEN_OPTIONS = [
  { value: 'chat' as const, label: 'Its chat' },
  { value: 'messages' as const, label: 'Your messages' },
];

/** What clicking an agent in a topic opens, for agents not switched by hand (Chat | Messages in the pane's tab). */
function AgentOpenRow() {
  const value = useAgentOpenStore((state) => state.defaultTarget);
  const setDefault = useAgentOpenStore((state) => state.setDefault);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-13 text-[var(--fg-secondary)]">Clicking an agent opens</span>
        <UiSegmentedControl label="Clicking an agent opens" value={value} options={AGENT_OPEN_OPTIONS} onValueChange={setDefault} />
      </div>
      <p className="text-12 text-[var(--muted)]">
        Its chat, to prompt it, or your direct messages with it, which it reads between turns. An agent you switch with
        Chat | Messages in the chat pane's tab keeps that choice.
      </p>
    </div>
  );
}

function AccessRow({ label, value, disabled, onChange }: { label: string; value: TopicAccessLevel; disabled: boolean; onChange: (value: TopicAccessLevel) => void }) {
  return (
    <div className="flex items-center gap-3">
      <span className="min-w-0 flex-1 text-13 text-[var(--fg-secondary)]">{label}</span>
      <UiSegmentedControl label={label} value={value} options={LEVELS} disabled={disabled} onValueChange={onChange} />
    </div>
  );
}
