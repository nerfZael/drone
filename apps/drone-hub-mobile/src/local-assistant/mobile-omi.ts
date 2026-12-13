import React from 'react';
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { toByteArray } from 'base64-js';

/** What the native Omi connection reports (modules/live-voice OmiMicrophone.kt). */
export type MobileOmiStatus = {
  address: string | null;
  name: string | null;
  useForVoice: boolean;
  state: 'off' | 'connecting' | 'connected' | 'disconnected' | 'needs-permission' | 'bluetooth-off' | 'unsupported' | string;
  model: string | null;
  firmware: string | null;
  battery: number | null;
  /** When the battery was last reported (ms); kept while the Omi is away. */
  batteryAt: number | null;
  charging: boolean | null;
  hearing: boolean;
  peak: number;
  lastButton: string | null;
  lastButtonAt: number | null;
  error: string | null;
};

export type MobileOmiDevice = { address: string; name: string };

type NativeOmi = {
  status(): MobileOmiStatus;
  requestPermissions(): Promise<{ granted?: boolean } | undefined>;
  scan(timeoutMs: number): Promise<MobileOmiDevice[]>;
  choose(address: string, name: string | null): Promise<void>;
  forget(): Promise<void>;
  setUseForVoice(value: boolean): Promise<void>;
  startStream(id: string): Promise<void>;
  stopStream(id: string): Promise<void>;
  addListener(event: 'omiStatus', listener: (status: MobileOmiStatus) => void): { remove(): void };
  addListener(event: 'omiAudio', listener: (event: { id: string; audio: string }) => void): { remove(): void };
};

export const OMI_SAMPLE_RATE = 16_000;

export function mobileOmi(): NativeOmi | null {
  return Platform.OS === 'android' ? requireOptionalNativeModule<NativeOmi>('DroneOmi') : null;
}

/** True while the Omi is chosen for voice and connected; otherwise the phone microphone is used. */
export function isMobileOmiVoiceInput(native: NativeOmi | null = mobileOmi()): boolean {
  if (!native) return false;
  const status = native.status();
  return status.useForVoice && status.state === 'connected';
}

export function useMobileOmiStatus(): MobileOmiStatus | null {
  const native = mobileOmi();
  const [status, setStatus] = React.useState<MobileOmiStatus | null>(() => native?.status() ?? null);
  React.useEffect(() => {
    if (!native) return;
    setStatus(native.status());
    const subscription = native.addListener('omiStatus', setStatus);
    return () => subscription.remove();
  }, [native]);
  return status;
}

const OMI_STATES: Record<string, string> = {
  off: 'Off',
  connecting: 'Connecting…',
  connected: 'Connected',
  disconnected: 'Out of reach',
  'needs-permission': 'Allow Nearby devices for Drone Hub',
  'bluetooth-off': 'Bluetooth is off',
  unsupported: 'Not supported',
};

const OMI_BUTTON_EVENTS: Record<string, string> = {
  tap: 'Tap', 'double-tap': 'Double tap', 'long-press': 'Long press', press: 'Press',
};

/** The settings card's status lines for an Omi. */
export function mobileOmiStatusLines(status: MobileOmiStatus, now = Date.now()): string[] {
  const lines = [[OMI_STATES[status.state] ?? status.state, status.model || status.name, status.firmware && `firmware ${status.firmware}`]
    .filter(Boolean).join(' · ')];
  if (status.state !== 'connected') {
    if (status.battery != null && status.batteryAt) lines.push(`Last seen with battery ${status.battery}% ${seenAt(status.batteryAt, now)}`);
    return lines;
  }
  if (status.battery != null) lines.push(`Battery ${status.battery}%${status.charging ? ', charging' : ''}`);
  lines.push(status.hearing ? 'Hearing sound' : 'Quiet. The Omi sends audio only when it hears something.');
  if (status.lastButton && status.lastButtonAt) {
    const seconds = Math.max(0, Math.round((now - status.lastButtonAt) / 1_000));
    lines.push(`Button: ${OMI_BUTTON_EVENTS[status.lastButton] ?? status.lastButton}, ${seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`} ago`);
  }
  return lines;
}

function seenAt(at: number, now: number): string {
  const time = new Date(at);
  const clock = `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
  if (new Date(now).toDateString() === time.toDateString()) return `at ${clock}`;
  return `on ${time.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${clock}`;
}

let nextStreamId = 1;

/**
 * Streams the Omi's microphone as 16 kHz mono PCM16 in 100 ms chunks. Silence is included,
 * so pause detection works the same as with the phone microphone.
 */
export class MobileOmiPcmStream {
  private readonly id = `omi-${Date.now()}-${nextStreamId++}`;
  private subscription: { remove(): void } | null = null;
  // Native starts and stops run in order, so stopping during a start still ends the stream.
  private pending: Promise<void> = Promise.resolve();
  streaming = false;

  constructor(private readonly native: NativeOmi, private readonly onPcm: (pcm: Int16Array) => void) {}

  async start(): Promise<void> {
    if (this.streaming) return;
    this.streaming = true;
    const subscription = this.native.addListener('omiAudio', (event) => {
      if (event.id !== this.id) return;
      const bytes = toByteArray(event.audio);
      this.onPcm(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1));
    });
    this.subscription = subscription;
    const started = this.pending.then(() => this.native.startStream(this.id));
    this.pending = started.catch(() => undefined);
    try {
      await started;
    } catch (error) {
      subscription.remove();
      if (this.subscription === subscription) {
        this.subscription = null;
        this.streaming = false;
      }
      throw error;
    }
  }

  stop(): void {
    this.subscription?.remove();
    this.subscription = null;
    if (!this.streaming) return;
    this.streaming = false;
    this.pending = this.pending.then(() => this.native.stopStream(this.id)).catch(() => undefined);
  }
}
