import React from 'react';

/** What the desktop app reports about its Omi bridge (apps/drone/desktop/hub-omi-microphone.cjs). */
export type OmiMicrophoneStatus = {
  supported: boolean;
  enabled: boolean;
  useAsDefault: boolean;
  running: boolean;
  source: string;
  deviceState: 'off' | 'starting' | 'not-found' | 'connecting' | 'connected' | 'disconnected' | 'no-bluetooth' | 'unsupported' | string;
  device: {
    address: string;
    name: string;
    paired?: boolean;
    model?: string | null;
    firmware?: string | null;
    codec?: number;
    battery?: number | null;
    charging?: boolean | null;
  } | null;
  level: { hearing: boolean; rms: number; peak: number } | null;
  lastButton: { event: string; at: number } | null;
  /** A tap on the Omi's button, or the Pause button, silences it until resumed. */
  paused: boolean;
  defaultSource: string;
  isDefault: boolean;
  error: string;
};

export type OmiMicrophoneAction = 'status' | 'enable' | 'disable' | 'use-default' | 'restore-default' | 'pause' | 'resume';

export function useOmiMicrophone() {
  const desktop = window.droneHubDesktop;
  const available = typeof desktop?.omiMicrophone === 'function';
  const [status, setStatus] = React.useState<OmiMicrophoneStatus | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!available) return;
    let disposed = false;
    const unsubscribe = desktop?.onOmiMicrophoneStatus?.((next) => { if (!disposed) setStatus(next); });
    void desktop!.omiMicrophone!('status').then(
      (next) => { if (!disposed) setStatus(next); },
      (cause) => { if (!disposed) setError(String(cause?.message || cause)); },
    );
    return () => { disposed = true; unsubscribe?.(); };
  }, [available, desktop]);

  const act = React.useCallback(async (action: OmiMicrophoneAction) => {
    if (!desktop?.omiMicrophone) return;
    setBusy(true);
    setError(null);
    try { setStatus(await desktop.omiMicrophone(action)); }
    catch (cause: any) { setError(String(cause?.message || cause)); }
    finally { setBusy(false); }
  }, [desktop]);

  return { available, status, busy, error, act };
}
