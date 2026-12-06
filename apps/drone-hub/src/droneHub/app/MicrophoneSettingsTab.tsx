import React from 'react';
import { UiButton, UiStatusChip, UiSwitch, type UiStatusTone } from '../../ui/components';
import { SettingsSection } from './SettingsSurface';
import { useOmiMicrophone, type OmiMicrophoneStatus } from './omi-microphone';

const DEVICE_STATES: Record<string, { label: string; tone: UiStatusTone }> = {
  off: { label: 'Off', tone: 'neutral' },
  starting: { label: 'Starting', tone: 'info' },
  'not-found': { label: 'No paired Omi found', tone: 'warning' },
  connecting: { label: 'Connecting', tone: 'info' },
  connected: { label: 'Connected', tone: 'success' },
  disconnected: { label: 'Out of reach', tone: 'warning' },
  'no-bluetooth': { label: 'Bluetooth unavailable', tone: 'danger' },
  unsupported: { label: 'Not supported', tone: 'danger' },
};

const BUTTON_EVENTS: Record<string, string> = {
  tap: 'Tap', 'double-tap': 'Double tap', 'long-press': 'Long press', press: 'Press', release: 'Release',
};

function secondsAgo(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  return `${Math.round(seconds / 60)} min ago`;
}

export function OmiDeviceDetails({ status, onTogglePause }: { status: OmiMicrophoneStatus; onTogglePause?: () => void }) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const state = DEVICE_STATES[status.deviceState] ?? { label: status.deviceState, tone: 'neutral' as const };
  const device = status.device;
  const connected = status.deviceState === 'connected';
  const peak = Math.min(1, status.level?.peak ?? 0);
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
      <dt className="text-[var(--muted)]">Omi</dt>
      <dd className="flex flex-wrap items-center gap-2">
        <UiStatusChip tone={state.tone} dot>{state.label}</UiStatusChip>
        {device && <span className="text-[var(--muted)]">{[device.model || device.name, device.firmware && `firmware ${device.firmware}`, device.address].filter(Boolean).join(' · ')}</span>}
      </dd>
      {connected && device?.battery != null && (
        <>
          <dt className="text-[var(--muted)]">Battery</dt>
          <dd>{device.battery}%{device.charging ? ', charging' : ''}</dd>
        </>
      )}
      {connected && (
        <>
          <dt className="text-[var(--muted)]">Sound</dt>
          <dd className="flex flex-wrap items-center gap-3">
            {status.paused ? (
              <UiStatusChip tone="warning" dot>Paused</UiStatusChip>
            ) : (
              <>
                <span className="h-1.5 w-40 overflow-hidden rounded-full bg-[var(--surface-inset-strong)]" aria-hidden="true">
                  <span className="block h-full bg-[var(--accent)]" style={{ width: `${Math.round(peak * 100)}%` }} />
                </span>
                <span>{status.level?.hearing ? 'Hearing sound' : 'Quiet. The Omi sends audio only when it hears something.'}</span>
              </>
            )}
            {onTogglePause && <UiButton size="small" onClick={onTogglePause}>{status.paused ? 'Resume' : 'Pause'}</UiButton>}
          </dd>
          <dt className="text-[var(--muted)]">Button</dt>
          <dd>
            {status.lastButton ? `${BUTTON_EVENTS[status.lastButton.event] ?? status.lastButton.event}, ${secondsAgo(status.lastButton.at, now)}` : 'No presses yet'}
            <span className="block text-[var(--muted)]">Tap to pause or resume; the Omi buzzes once when it pauses and twice when it resumes. Holding it for 3 seconds turns the Omi off.</span>
          </dd>
        </>
      )}
      <dt className="text-[var(--muted)]">Default microphone</dt>
      <dd>{status.isDefault ? 'Omi' : status.defaultSource || 'Unknown'}</dd>
    </dl>
  );
}

export function MicrophoneSettingsTab() {
  const omi = useOmiMicrophone();
  const status = omi.status;
  const disabled = !omi.available || omi.busy || !status?.supported;
  return (
    <SettingsSection
      title="Omi wearable"
      description="Use an Omi pendant as a microphone on this computer. Drone Hub connects to it over Bluetooth and adds a microphone named “Omi” that any app can choose. Pair the Omi in your system Bluetooth settings first."
    >
      {!omi.available && (
        <p role="status">
          {window.droneHubDesktop
            ? 'The Omi microphone needs the updated desktop app. Fully quit and reopen Drone Hub; reloading the UI is not enough.'
            : 'The Omi microphone needs the Drone Hub desktop app.'}
        </p>
      )}
      {status && !status.supported && <p role="status">The Omi microphone works on Linux with PipeWire.</p>}
      <UiSwitch
        checked={status?.enabled ?? false}
        disabled={disabled}
        onCheckedChange={(checked) => void omi.act(checked ? 'enable' : 'disable')}
        label="Make the Omi available as a microphone"
        description="Stays on across restarts, and reconnects by itself when the Omi comes back in reach."
      />
      <UiSwitch
        checked={status?.useAsDefault ?? false}
        disabled={disabled || !status?.enabled}
        onCheckedChange={(checked) => void omi.act(checked ? 'use-default' : 'restore-default')}
        label="Use the Omi as the default microphone"
        description="Dictation, the Companion and desktop recordings use the default microphone. While the Omi is out of reach, your previous microphone is used instead."
      />
      {status?.supported && <OmiDeviceDetails status={status} onTogglePause={() => void omi.act(status.paused ? 'resume' : 'pause')} />}
      {(omi.error || status?.error) && <p role="alert" className="text-sm text-[var(--red)]">{omi.error || status?.error}</p>}
    </SettingsSection>
  );
}
