import React, { act } from 'react';
import { createRequire } from 'node:module';
import type { ReactTestRenderer } from 'react-test-renderer';
import { expect, mock, test } from 'bun:test';
import { fromByteArray } from 'base64-js';

type Listener = (event: any) => void;
const listeners = new Map<string, Set<Listener>>();
const streams: string[] = [];
const stopped: string[] = [];
let status: any = {
  address: 'F6:79:F5:E3:27:32', name: 'Omi', useForVoice: true, state: 'connected', model: 'Omi CV 1',
  firmware: '3.0.21', battery: 40, batteryAt: null, charging: true, hearing: true, peak: 0.3, lastButton: 'double-tap',
  lastButtonAt: 1_000, error: null,
};
let failStart = false;
const native = {
  status: () => status,
  startStream: async (id: string) => {
    if (failStart) throw new Error('The Omi is not connected.');
    if (releaseStart) await new Promise<void>((resolve) => { releaseStart = resolve; });
    streams.push(id);
  },
  stopStream: async (id: string) => { stopped.push(id); },
  addListener(event: string, listener: Listener) {
    const set = listeners.get(event) ?? new Set();
    set.add(listener);
    listeners.set(event, set);
    return { remove: () => set.delete(listener) };
  },
};
function emit(event: string, payload: any) { for (const listener of listeners.get(event) ?? []) listener(payload); }
function chunk(values: number[]) { return fromByteArray(new Uint8Array(new Int16Array(values).buffer)); }

let phoneStatus: Listener = () => {};
let releaseStart: (() => void) | null = null;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const phone = { uri: 'file:///phone.m4a', prepared: 0, recorded: 0, stoppedCount: 0,
  prepareToRecordAsync: async () => { phone.prepared += 1; }, record() { phone.recorded += 1; }, pause() {},
  stop: async () => { phone.stoppedCount += 1; } };
const written = new Map<string, Uint8Array>();
class FakeFile {
  uri: string;
  constructor(directory: string, name?: string) { this.uri = name ? `file:///cache/${name}` : directory; }
  get exists() { return written.has(this.uri); }
  create() { written.set(this.uri, new Uint8Array()); }
  delete() { written.delete(this.uri); }
  write(bytes: Uint8Array) { written.set(this.uri, bytes); }
}

mock.module('react-native', () => ({ Platform: { OS: 'android' } }));
mock.module('expo-modules-core', () => ({ requireOptionalNativeModule: (name: string) => (name === 'DroneOmi' ? native : null) }));
mock.module('expo-file-system', () => ({ File: FakeFile, Paths: { cache: 'cache' } }));
mock.module('expo-audio', () => ({
  useAudioRecorder: (_options: unknown, listener: Listener) => { phoneStatus = listener; return phone; },
  useAudioRecorderState: () => ({ durationMillis: 1234 }),
}));
const rendererRequire = createRequire(import.meta.resolve('react-test-renderer'));
mock.module(rendererRequire.resolve('react'), () => React);
const { create } = await import('react-test-renderer');
const { MobileOmiPcmStream, isMobileOmiVoiceInput, mobileOmiStatusLines } = await import('../src/local-assistant/mobile-omi');
const { useMobileVoiceRecorder } = await import('../src/local-assistant/use-mobile-voice-recorder');

test('an Omi stream decodes its own chunks only and stops its native stream', async () => {
  const received: number[][] = [];
  const stream = new MobileOmiPcmStream(native as any, (pcm) => received.push([...pcm]));
  await stream.start();
  expect(stream.streaming).toBe(true);
  const id = streams.at(-1)!;
  emit('omiAudio', { id, audio: chunk([1, -2, 300]) });
  emit('omiAudio', { id: 'someone-else', audio: chunk([9]) });
  expect(received).toEqual([[1, -2, 300]]);
  stream.stop();
  emit('omiAudio', { id, audio: chunk([4]) });
  expect(received).toHaveLength(1);
  await tick();
  expect(stopped).toContain(id);

  failStart = true;
  const failing = new MobileOmiPcmStream(native as any, () => {});
  await expect(failing.start()).rejects.toThrow('not connected');
  expect(failing.streaming).toBe(false);
  expect(listeners.get('omiAudio')?.size ?? 0).toBe(0);
  failStart = false;
});

test('the Omi is the voice input only while chosen and connected; status lines follow its state', () => {
  expect(isMobileOmiVoiceInput(native as any)).toBe(true);
  status = { ...status, state: 'disconnected' };
  expect(isMobileOmiVoiceInput(native as any)).toBe(false);
  expect(mobileOmiStatusLines(status)).toEqual(['Out of reach · Omi CV 1 · firmware 3.0.21']);
  const seen = new Date(2026, 11, 13, 11, 15).getTime();
  expect(mobileOmiStatusLines({ ...status, batteryAt: seen }, seen + 3_600_000)[1]).toBe('Last seen with battery 40% at 11:15');
  expect(mobileOmiStatusLines({ ...status, batteryAt: seen }, seen + 2 * 86_400_000)[1]).toMatch(/^Last seen with battery 40% on .+ at 11:15$/);
  status = { ...status, state: 'connected', useForVoice: false };
  expect(isMobileOmiVoiceInput(native as any)).toBe(false);
  expect(mobileOmiStatusLines(status, 4_000)).toEqual([
    'Connected · Omi CV 1 · firmware 3.0.21', 'Battery 40%, charging', 'Hearing sound', 'Button: Double tap, 3 s ago',
  ]);
  expect(isMobileOmiVoiceInput(null)).toBe(false);
});

async function recorderHarness() {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  let root!: ReactTestRenderer;
  let value!: ReturnType<typeof useMobileVoiceRecorder>;
  const statuses: any[] = [];
  function Capture() { value = useMobileVoiceRecorder({} as any, (next) => statuses.push(next)); return null; }
  await act(async () => { root = create(<Capture />); });
  return { value: () => value, statuses, async cleanup() {
    await act(async () => root.unmount());
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  } };
}

test('a voice message from a connected Omi is written as a 16 kHz WAV of what it heard', async () => {
  status = { ...status, state: 'connected', useForVoice: true };
  const h = await recorderHarness();
  try {
    const recorder = h.value().recorder;
    await act(async () => { await recorder.prepareToRecordAsync(); });
    expect(phone.prepared).toBe(1); // It keeps the background recording service alive.
    written.set(phone.uri, new Uint8Array([1]));
    expect(recorder.uri).toMatch(/^file:\/\/\/cache\/omi-voice-\d+\.wav$/);
    await act(async () => { recorder.record(); await tick(); });
    const id = streams.at(-1)!;
    emit('omiAudio', { id, audio: chunk(new Array(1600).fill(5)) });
    await act(async () => { recorder.pause(); });
    emit('omiAudio', { id, audio: chunk([99]) }); // Paused: not recorded.
    await act(async () => { recorder.record(); await tick(); });
    emit('omiAudio', { id: streams.at(-1)!, audio: chunk(new Array(1600).fill(-5)) });
    await act(async () => { await recorder.stop(); });
    await act(async () => { await recorder.stop(); }); // A second stop keeps the file.
    expect(written.has(phone.uri)).toBe(false);
    expect(phone.stoppedCount).toBe(1);
    const wave = written.get(recorder.uri!)!;
    const view = new DataView(wave.buffer, wave.byteOffset, wave.byteLength);
    expect(String.fromCharCode(...wave.slice(0, 4))).toBe('RIFF');
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(40, true)).toBe(3_200 * 2);
    expect(view.getInt16(44, true)).toBe(5);
    expect(view.getInt16(44 + 1_600 * 2, true)).toBe(-5);
    expect(h.value().durationMillis).toBe(200);
  } finally { await h.cleanup(); }
});

test('without a connected Omi the phone recorder is used as before', async () => {
  status = { ...status, state: 'disconnected' };
  Object.assign(phone, { prepared: 0, recorded: 0, stoppedCount: 0 });
  const h = await recorderHarness();
  try {
    const recorder = h.value().recorder;
    await act(async () => { await recorder.prepareToRecordAsync(); });
    recorder.record();
    await recorder.stop();
    expect(phone).toMatchObject({ prepared: 1, recorded: 1, stoppedCount: 1 });
    expect(recorder.uri).toBe('file:///phone.m4a');
    expect(h.value().durationMillis).toBe(1234);
  } finally { await h.cleanup(); }
});

test('an Omi that cannot stream reports a failed recording of its file', async () => {
  status = { ...status, state: 'connected', useForVoice: true };
  failStart = true;
  const h = await recorderHarness();
  try {
    const recorder = h.value().recorder;
    await act(async () => { await recorder.prepareToRecordAsync(); });
    await act(async () => { recorder.record(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(h.statuses).toEqual([expect.objectContaining({ hasError: true, url: recorder.uri, error: 'The Omi is not connected.' })]);
  } finally { failStart = false; await h.cleanup(); }
});

test('stopping an Omi stream while it is still starting ends it natively', async () => {
  releaseStart = () => {};
  const stream = new MobileOmiPcmStream(native as any, () => {});
  const starting = stream.start();
  await tick();
  stream.stop();
  const before = stopped.length;
  releaseStart!();
  releaseStart = null;
  await starting;
  await tick();
  expect(stopped.slice(before)).toEqual([streams.at(-1)!]);
  expect(stream.streaming).toBe(false);
});

test('an Omi take stopped from the recording notification is kept, and phone microphone errors are ignored', async () => {
  status = { ...status, state: 'connected', useForVoice: true };
  const h = await recorderHarness();
  try {
    const recorder = h.value().recorder;
    await act(async () => { await recorder.prepareToRecordAsync(); recorder.record(); await tick(); });
    emit('omiAudio', { id: streams.at(-1)!, audio: chunk([7, 8]) });
    await act(async () => { phoneStatus({ isFinished: true, hasError: true, error: 'mic lost', url: phone.uri }); await tick(); });
    expect(h.statuses).toEqual([]);
    await act(async () => { phoneStatus({ isFinished: true, hasError: false, error: null, url: phone.uri }); await tick(); });
    expect(h.statuses).toEqual([expect.objectContaining({ isFinished: true, hasError: false, url: recorder.uri })]);
    expect(written.get(recorder.uri!)!.byteLength).toBe(44 + 4);
  } finally { await h.cleanup(); }
});
