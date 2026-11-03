import React from 'react';
import { UiSegmentedControl, UiSwitch } from '../../ui/components';
import { SettingsSection } from './SettingsSurface';
import { subscribeTopicSettings, topicsApi, useTopicSettingsStore, type TopicAccessLevel } from '../topics/topics-api';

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
    </>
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
