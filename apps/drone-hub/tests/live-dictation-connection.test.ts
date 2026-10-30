import { afterEach, beforeEach, expect, test } from 'bun:test';
import { LiveDictationConnection } from '../src/droneHub/chat/live-dictation-connection';

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;
  sent: any[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send(value: string) { this.sent.push(JSON.parse(value)); }
  close() { this.closed = true; }
  open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

const originalWebSocket = globalThis.WebSocket;
const originalWindow = (globalThis as any).window;
beforeEach(() => {
  (globalThis as any).WebSocket = FakeSocket;
  (globalThis as any).window = { location: { origin: 'http://127.0.0.1:5173' } };
});
afterEach(() => {
  (globalThis as any).WebSocket = originalWebSocket;
  (globalThis as any).window = originalWindow;
});

function speech(samples = 2048): Int16Array {
  return Int16Array.from({ length: samples }, (_, index) => (index % 2 ? 9_000 : -9_000));
}

async function harness() {
  const socket = new FakeSocket();
  const events: string[] = [];
  let push!: (pcm: Int16Array) => void;
  let micClosed = false;
  const connection = new LiveDictationConnection({
    noiseHandling: 'auto',
    onReady: () => events.push('ready'),
    onDelta: (id, delta) => events.push(`delta:${id}:${delta}`),
    onCompleted: (id, text) => events.push(`completed:${id}:${text}`),
    onSpeech: () => events.push('speech'),
    onError: (message) => events.push(`error:${message}`),
    openMicrophone: async (onPcm) => {
      push = onPcm;
      return { close: () => { micClosed = true; } };
    },
    openSocket: () => socket as unknown as WebSocket,
  });
  await connection.start();
  return { connection, socket, events, push: (pcm: Int16Array) => push(pcm), micClosed: () => micClosed };
}

test('asks the Hub for transcription only and holds audio in order until it is ready', async () => {
  const h = await harness();
  h.socket.open();
  expect(h.socket.sent[0]).toEqual({ type: 'live_start', mode: 'transcription' });
  h.push(speech());
  h.connection.commit();
  expect(h.socket.sent).toHaveLength(1);
  h.socket.receive({ type: 'live_ready', transport: 'pcm' });
  expect(h.socket.sent.slice(1).map((message) => message.type)).toEqual(['live_event', 'live_commit']);
  expect(h.events).toContain('ready');
  h.connection.close();
});

test('reports deltas and final text by item', async () => {
  const h = await harness();
  h.socket.open();
  h.socket.receive({ type: 'live_ready' });
  h.socket.receive({ type: 'live_event', event: { type: 'conversation.item.input_audio_transcription.delta', item_id: 'i1', delta: ' Hello' } });
  h.socket.receive({ type: 'live_event', event: { type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: 'Hello.' } });
  expect(h.events.filter((event) => !['ready', 'speech'].includes(event))).toEqual(['delta:i1: Hello', 'completed:i1:Hello.']);
  h.connection.close();
});

test('paused audio is not sent, and pausing finishes what was said', async () => {
  const h = await harness();
  h.socket.open();
  h.socket.receive({ type: 'live_ready' });
  h.push(speech());
  h.connection.setPaused(true);
  expect(h.socket.sent.at(-1)).toEqual({ type: 'live_commit' });
  const sent = h.socket.sent.length;
  h.push(speech());
  expect(h.socket.sent).toHaveLength(sent);
  h.connection.setPaused(false);
  h.push(speech());
  expect(h.socket.sent).toHaveLength(sent + 1);
  h.connection.close();
});

test('commits when a phrase ends in quiet', async () => {
  const h = await harness();
  h.socket.open();
  h.socket.receive({ type: 'live_ready' });
  for (let index = 0; index < 12; index += 1) h.push(speech());
  expect(h.events).toContain('speech');
  expect(h.socket.sent.some((message) => message.type === 'live_commit')).toBe(false);
  for (let index = 0; index < 20; index += 1) h.push(new Int16Array(2048));
  expect(h.socket.sent.filter((message) => message.type === 'live_commit')).toHaveLength(1);
  h.connection.close();
});

test('a Hub error ends the connection and the microphone', async () => {
  const h = await harness();
  h.socket.open();
  h.socket.receive({ type: 'live_error', error: 'Live transcription requires an OpenAI key in Settings.' });
  expect(h.events.at(-1)).toBe('error:Live transcription requires an OpenAI key in Settings.');
  expect(h.micClosed()).toBe(true);
  expect(h.socket.closed).toBe(true);
});
