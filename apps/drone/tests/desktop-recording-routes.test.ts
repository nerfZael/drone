import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { RecordingStore } from '../src/hub/recordings/RecordingStore';
import { registerRecordingRoutes } from '../src/hub/recordings/registerRecordingRoutes';
import type { DesktopRecording } from '@drone/hub-model';
import type { HubRouter, HubRouteHandler } from '../src/hub/hub-router';

let root: string;
let store: RecordingStore;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'recording-routes-')); store = new RecordingStore(path.join(root, 'home'), path.join(root, 'pending')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

test('stop acknowledges slow preview, remains locked during finalization, and is idempotent', async () => {
  const { recording } = await store.create({});
  const previewStarted = deferred(), previewRelease = deferred(), processStarted = deferred(), processRelease = deferred(), completed = deferred();
  let processes = 0;
  const call = routes({
    preview: async snapshot => { previewStarted.resolve(); await previewRelease.promise; snapshot.previewChunks = 1; await store.save(snapshot); },
    process: async snapshot => { processes++; processStarted.resolve(); await processRelease.promise; snapshot.status = 'complete'; await store.save(snapshot); completed.resolve(); },
  });
  try {
    await call('POST /api/recordings/:id/heartbeat', recording.id);
    await previewStarted.promise;
    expect((await call('POST /api/recordings/:id/finish', recording.id, { durationSeconds: 12 })).status).toBe(202);
    expect((await store.captureFinished(recording.id))?.durationSeconds).toBe(12);
    expect((await call('GET /api/recordings/:id', recording.id)).body.recording.status).toBe('processing');
    expect((await call('POST /api/recordings/:id/finish', recording.id, { durationSeconds: 99 })).status).toBe(202);
    // A completed capture must not prevent starting the next recording while its preview drains.
    expect((await call('POST /api/recordings/create', '', {})).status).toBe(200);
    previewRelease.resolve();
    await processStarted.promise;
    expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'delete' })).status).toBe(400);
    processRelease.resolve();
    await completed.promise;
    expect((await store.read(recording.id)).durationSeconds).toBe(12);
    expect(processes).toBe(1);
  } finally { previewRelease.resolve(); processRelease.resolve(); await completed.promise; }
}, 5000);

test('a restart preserves capture errors and stopped recordings can be retried immediately', async () => {
  const { recording } = await store.create({});
  await store.finishCapture(recording.id, { durationSeconds: 8, error: 'Microphone disconnected' });
  const done = deferred();
  const call = routes({ preview: async () => {}, process: async snapshot => {
    expect(snapshot.captureError).toBe('Microphone disconnected');
    snapshot.status = 'complete'; await store.save(snapshot); done.resolve();
  } });
  expect((await call('GET /api/recordings/:id', recording.id)).body.recording.status).toBe('failed');
  expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'retry' })).status).toBe(200);
  await done.promise;
  expect((await store.read(recording.id)).captureError).toBe('Microphone disconnected');
});

test('replaying finish after deletion succeeds instead of blocking every future desktop recording', async () => {
  const { recording } = await store.create({});
  await store.remove(recording.id);
  const call = routes({ preview: async () => {}, process: async () => {} });
  expect((await call('POST /api/recordings/:id/finish', recording.id, {})).status).toBe(200);
});

test('recovery after a desktop crash keeps an interruption notice in the completed transcript', async () => {
  const { recording, directory } = await store.create({});
  const stale = new Date(Date.now() - 65_000);
  await fs.utimes(path.join(directory, 'capture-heartbeat'), stale, stale);
  const done = deferred();
  const call = routes({ preview: async () => {}, process: async snapshot => {
    snapshot.status = 'complete'; await store.save(snapshot); done.resolve();
  } });
  expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'retry' })).status).toBe(200);
  await done.promise;
  expect((await store.read(recording.id)).captureError).toContain('without a confirmed stop');
  expect(await fs.readFile(path.join(await store.directory(recording.id), 'transcript.md'), 'utf8')).toContain('final audio segment may be missing');
});

test('right after a Hub restart, a recording whose desktop has not reconnected yet stays live; a new one can still start', async () => {
  const { recording, directory } = await store.create({});
  const stale = new Date(Date.now() - 10 * 60_000);
  await fs.utimes(path.join(directory, 'capture-heartbeat'), stale, stale);
  const call = routes({ preview: async () => {}, process: async () => { throw new Error('unexpected processing'); }, startedAt: Date.now() });
  expect((await call('GET /api/recordings/:id', recording.id)).body.recording.status).toBe('recording');
  const retry = await call('POST /api/recordings/:id/action', recording.id, { action: 'retry' });
  expect(retry.status).toBe(400);
  expect(retry.body.error).toContain('may still be capturing');
  // The desktop reconnects and carries on.
  expect((await call('POST /api/recordings/:id/heartbeat', recording.id)).status).toBe(200);
  expect((await store.read(recording.id)).status).toBe('recording');
  // An interrupted recording does not hold up the next one.
  await fs.utimes(path.join(directory, 'capture-heartbeat'), stale, stale);
  const fresh = routes({ preview: async () => {}, process: async () => {}, startedAt: Date.now() });
  expect((await fresh('POST /api/recordings/create', '', {})).status).toBe(200);
});

type Processor = { preview(recording: DesktopRecording): Promise<void>; process(recording: DesktopRecording): Promise<void>; reprocess?(recording: DesktopRecording): Promise<void> };
async function completed(audioFiles = ['microphone.flac', 'system.flac']) {
  const { recording } = await store.create({ keepAudio: true });
  await store.publish(recording.id);
  Object.assign(recording, { status: 'complete', audioFiles, segments: [{ start: 0, end: 1, text: 'first take', source: 'microphone', speakerId: 'you' }] });
  await store.save(recording);
  return recording;
}

test('reprocessing a finished recording replaces its transcript and drops the kept copy', async () => {
  const recording = await completed();
  const done = deferred();
  const call = routes({ preview: async () => {}, process: async () => {}, reprocess: async snapshot => {
    expect((await store.read(snapshot.id)).status).toBe('processing');
    snapshot.status = 'complete'; snapshot.segments = [{ start: 0, end: 1, text: 'second take', source: 'microphone', speakerId: 'you' }];
    await store.save(snapshot); done.resolve();
  } });
  expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'reprocess' })).status).toBe(200);
  await done.promise;
  await settled(recording.id);
  expect((await store.read(recording.id)).segments[0]!.text).toBe('second take');
  expect(await fs.stat(path.join(await store.directory(recording.id), 'transcript.previous.json')).catch(() => null)).toBeNull();
});

test('a failed reprocess restores the earlier transcript with a notice', async () => {
  const recording = await completed();
  const done = deferred();
  const call = routes({ preview: async () => {}, process: async () => {}, reprocess: async snapshot => {
    snapshot.segments = []; await store.save(snapshot); done.resolve(); throw new Error('provider down');
  } });
  expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'reprocess' })).status).toBe(200);
  await done.promise;
  await settled(recording.id);
  const result = await store.read(recording.id);
  expect(result.status).toBe('complete');
  expect(result.segments[0]!.text).toBe('first take');
  expect(result.warnings).toEqual(['Reprocessing failed, so this is the earlier transcript: provider down']);
  expect(await fs.readFile(path.join(await store.directory(recording.id), 'transcript.md'), 'utf8')).toContain('first take');
});

test('a failed retry after an interrupted reprocess restores the kept transcript', async () => {
  const recording = await completed();
  await store.keepPreviousTranscript(recording.id);
  // The Hub stopped mid-reprocess: the live transcript is partial and no job is running.
  Object.assign(recording, { status: 'processing', segments: [] });
  await store.save(recording);
  const done = deferred();
  const call = routes({ preview: async () => {}, process: async () => { done.resolve(); throw new Error('provider down'); } });
  expect((await call('GET /api/recordings/:id', recording.id)).body.recording.status).toBe('failed');
  expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'retry' })).status).toBe(200);
  await done.promise;
  await settled(recording.id);
  const result = await store.read(recording.id);
  expect(result.status).toBe('complete');
  expect(result.segments[0]!.text).toBe('first take');
  expect(result.warnings).toEqual(['Reprocessing failed, so this is the earlier transcript: provider down']);
});

test('reprocess needs a finished recording that still has its audio', async () => {
  const call = routes({ preview: async () => {}, process: async () => {} });
  expect((await call('POST /api/recordings/:id/action', (await completed([])).id, { action: 'reprocess' })).body.error).toContain('no longer has its audio');
  const { recording } = await store.create({});
  expect((await call('POST /api/recordings/:id/action', recording.id, { action: 'reprocess' })).status).toBe(400);
});

test('playback serves byte ranges so the player can seek', async () => {
  const recording = await completed();
  const directory = await store.directory(recording.id);
  for (const name of ['microphone.flac', 'system.flac']) {
    expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2', '-ar', '16000', '-ac', '1', path.join(directory, name)]).status).toBe(0);
  }
  const call = routes({ preview: async () => {}, process: async () => {} });
  const full = await call('GET /api/recordings/:id/playback', recording.id, {}, {});
  expect(full.status).toBe(200);
  const size = full.bytes.length;
  expect(size).toBeGreaterThan(100);
  const partial = await call('GET /api/recordings/:id/playback', recording.id, {}, { range: 'bytes=10-19' });
  expect(partial.status).toBe(206);
  expect(partial.headers['content-range']).toBe(`bytes 10-19/${size}`);
  expect(partial.bytes).toEqual(full.bytes.subarray(10, 20));
  expect((await call('GET /api/recordings/:id/playback', recording.id, {}, { range: `bytes=${size}-` })).status).toBe(416);
  expect((await call('GET /api/recordings/:id/playback', (await completed([])).id, {}, {})).status).toBe(404);
});

function routes({ reprocess = async () => { throw new Error('unexpected reprocess'); }, startedAt = Date.now() - 3_600_000, ...processor }: Processor & { startedAt?: number }) {
  const handlers = new Map<string, HubRouteHandler>();
  const router = { get: (route: string, handler: HubRouteHandler) => handlers.set(`GET ${route}`, handler), post: (route: string, handler: HubRouteHandler) => handlers.set(`POST ${route}`, handler) };
  registerRecordingRoutes(router as unknown as HubRouter, { store, processor: { ...processor, reprocess }, keys: async () => ({ microphone: 'test', system: 'test' }), startedAt });
  return async (route: string, id: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    let result: { status: number; body: any; headers: Record<string, any>; bytes: Buffer } = { status: 0, body: null, headers: {}, bytes: Buffer.alloc(0) };
    const res = Object.assign(new PassThrough(), { headersSent: false, writeHead(status: number, written: Record<string, any> = {}) {
      result.status = status; result.headers = written; return res;
    } });
    const chunks: Buffer[] = [];
    const ended = new Promise<void>(resolve => { res.on('data', chunk => chunks.push(chunk)); res.on('end', resolve); });
    try {
      await handlers.get(route)!({ params: { id }, req: { headers }, res, readJson: async () => body,
        json: (status: number, data: unknown) => { result = { ...result, status, body: data }; },
        fail: (status: number, message: string) => { throw { status, body: { error: message } }; },
      } as any);
    } catch (error: any) { if (error.status) return { ...result, ...error }; else throw error; }
    if (result.headers['content-type']) { await ended; result.bytes = Buffer.concat(chunks); }
    return result;
  };
}
/** Waits for the background job to finish persisting after the stubbed processor returns. */
async function settled(id: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const recording = await store.read(id);
    if (recording.status === 'complete' && !await fs.stat(path.join(await store.directory(id), 'transcript.previous.json')).catch(() => null)) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('The recording job did not settle.');
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
