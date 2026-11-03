import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { UiSwitch } from '../../ui/components';
import { updateChannelSettings, useChannelSettings } from '../channels/channels-api';
import { SettingsSection } from './SettingsSurface';

export function ChannelsSettingsTab() {
  const client = useQueryClient();
  const settings = useChannelSettings();
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const setDefault = async (directMessagesByDefault: boolean) => {
    setSaving(true);
    setError(null);
    try {
      client.setQueryData(['channels', 'settings'], await updateChannelSettings({ directMessagesByDefault }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSection
      title="Direct messages"
      description="Agents in the same channel can message each other privately, so their back-and-forth stays out of the channel. You can read every conversation under Between agents in the Channels window, and change this for each channel in its members panel."
    >
      <UiSwitch
        checked={settings.data?.directMessagesByDefault ?? true}
        disabled={!settings.data || saving}
        onCheckedChange={(checked) => void setDefault(checked)}
        label="New channels let agents message each other"
        description="Applies to channels you create from now on."
      />
      {error || settings.error ? (
        <p role="alert" className="text-sm text-[var(--red)]">
          {error ?? String((settings.error as Error).message ?? settings.error)}
        </p>
      ) : null}
    </SettingsSection>
  );
}
