import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { UiButton, UiInput, UiSwitch } from '../../ui/components';
import { updateChannelSettings, useChannelFileStorage, useChannelSettings } from '../channels/channels-api';
import { formatBytes } from './selected-drone-workspace-utils';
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
    <>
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
    <ChannelFilesSection />
    </>
  );
}

/** What files sent and linked in channels take, and the most they may: past it, new files are refused. */
function ChannelFilesSection() {
  const client = useQueryClient();
  const storage = useChannelFileStorage();
  const [limit, setLimit] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const quotaGb = storage.data ? storage.data.quotaBytes / 1024 ** 3 : null;
  React.useEffect(() => {
    if (quotaGb !== null) setLimit(String(Number(quotaGb.toFixed(2))));
  }, [quotaGb]);
  const save = async () => {
    const gb = Number(limit);
    if (!Number.isFinite(gb) || gb <= 0) {
      setError('Enter the limit in GB, more than 0.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateChannelSettings({ filesQuotaBytes: Math.round(gb * 1024 ** 3) });
      await client.invalidateQueries({ queryKey: ['channels', 'file-storage'] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };
  const used = storage.data?.usedBytes ?? 0;
  const quota = storage.data?.quotaBytes ?? 0;
  return (
    <SettingsSection
      title="Files"
      description="Files sent in channels and direct messages, and the copies kept of files linked there. A file sent or linked again is kept once. Deleted channels' files move to the archive (Settings → Archive)."
    >
      <div className="flex flex-col gap-2" data-channel-file-storage="">
        <div className="text-sm text-[var(--fg-secondary)] tabular-nums">
          {storage.data ? `${formatBytes(used)} of ${formatBytes(quota)} used` : 'Loading…'}
        </div>
        {storage.data ? (
          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-softest)]" aria-hidden="true">
            <div className="h-full bg-[var(--accent)]" style={{ width: `${Math.min(100, quota ? (used / quota) * 100 : 0)}%` }} />
          </div>
        ) : null}
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="text-sm text-[var(--muted)]" htmlFor="channel-files-limit">Limit (GB)</label>
          <div className="w-24">
            <UiInput id="channel-files-limit" value={limit} onChange={(event) => setLimit(event.target.value)} className="tabular-nums" inputMode="decimal" />
          </div>
          <UiButton size="small" type="submit" disabled={saving || !storage.data} loading={saving}>Save</UiButton>
        </form>
        <p className="text-sm text-[var(--muted)]">Past the limit, new files are refused; links still go, without a copy.</p>
        {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      </div>
    </SettingsSection>
  );
}
