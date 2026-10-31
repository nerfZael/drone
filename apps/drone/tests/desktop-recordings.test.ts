import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { RecordingStore, recordingMarkdown } from '../src/hub/recordings/RecordingStore';
import { RecordingProcessor } from '../src/hub/recordings/RecordingProcessor';
import { flagMicrophoneEcho, mergeRecordingSegments } from '../src/hub/recordings/recording-audio';
import { recordingPlayback } from '../src/hub/recordings/recording-playback';
import { protectCompanionTranscripts } from '../src/hub/companion/protectCompanionTranscripts';
import { captureArgs } from '../desktop/hub-desktop-recordings.cjs';

let root: string;
let store: RecordingStore;
const originalFetch = globalThis.fetch;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-recording-test-')); store = new RecordingStore(path.join(root, 'home'), path.join(root, 'pending')); });
afterEach(async () => { globalThis.fetch = originalFetch; await fs.rm(root, { recursive: true, force: true }); });

describe('recording bundles', () => {
  test('publishes in existing home, preserves identity on rename, and keeps overlap', async () => {
    const { recording } = await store.create({ title: 'Planning', keepAudio: true });
    expect(await fs.stat(path.join(root, 'home')).catch(() => null)).toBeNull();
    recording.segments = mergeRecordingSegments(
      [{ source: 'microphone', speakerId: 'you', start: 3, end: 5, text: 'ship it' }],
      [{ source: 'system', speakerId: 'speaker-1', start: 2, end: 4, text: 'agree' }],
    );
    recording.status = 'complete';
    const directory = await store.publish(recording.id);
    await store.save(recording);
    await store.rename(recording.id, 'Renamed');
    expect(await store.directory(recording.id)).toBe(directory);
    expect(directory).toContain(path.join('home', 'transcripts', recording.id.slice(0, 4), recording.id.slice(5, 7)));
    expect((await store.read(recording.id)).title).toBe('Renamed');
    const markdown = recordingMarkdown(recording);
    expect(markdown).toContain('**You:** ship it');
    expect(markdown).toContain('**Speaker 1:** agree');
    expect(recording.segments).toHaveLength(2);
    expect((await store.list()).map(item => item.id)).toEqual([recording.id]);
    await store.remove(recording.id);
    expect(await store.list()).toEqual([]);
  });

  test('rejects traversal and symlinked provider input', async () => {
    const { recording, directory } = await store.create({});
    await expect(store.read('../outside')).rejects.toThrow('Invalid recording ID');
    await fs.writeFile(path.join(root, 'secret'), 'private');
    await fs.symlink(path.join(root, 'secret'), path.join(directory, 'system.flac'));
    await expect(store.file(directory, 'system.flac')).rejects.toThrow('Invalid recording file');
    await expect(store.file(directory, '../../secret')).rejects.toThrow('Invalid recording file');
    expect((await store.read(recording.id)).segments).toEqual([]);
  });
});

describe('two-track processing with real FFmpeg and mocked providers', () => {
  test('resets timestamps on later chunks before sending them to GROQ', async () => {
    const { recording, directory } = await store.create({ liveTranscription: true });
    await fixtureAudio(directory);
    for (const source of ['microphone', 'system']) {
      const shifted = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
        '-af', 'asetpts=PTS+120/TB', '-ar', '16000', '-ac', '1', '-c:a', 'flac', path.join(directory, source, '000001.flac')]);
      expect(shifted.status).toBe(0);
      await fs.appendFile(path.join(directory, `${source}.csv`), '000001.flac,120.000000,132.000000\n');
    }
    recording.previewChunks = 1;
    globalThis.fetch = (async () => Response.json({ text: 'hello', segments: [{ start: 0, end: 0.5, text: 'hello' }] })) as typeof fetch;
    await new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).preview(recording);
    for (const source of ['microphone', 'system']) {
      const normalized = path.join(directory, 'processing', `${source}-000001.flac.normalized.flac`);
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=start_time', '-of', 'default=noprint_wrappers=1:nokey=1', normalized], { encoding: 'utf8' });
      expect(probe.status).toBe(0);
      expect(Number(probe.stdout.trim())).toBe(0);
    }
  });

  test('identifies the track and audio time when transcription fails', async () => {
    const { recording, directory } = await store.create({ keepAudio: true });
    await fixtureAudio(directory);
    globalThis.fetch = (async () => Response.json({ error: { message: 'Internal Server Error' } }, { status: 500, statusText: 'Internal Server Error' })) as typeof fetch;
    await expect(new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).process(recording))
      .rejects.toThrow(/Microphone transcription failed at 0:00–0:01: GROQ transcription failed \(HTTP 500 Internal Server Error\): The provider returned no further details\. Retry processing; the source audio is saved\./);
  });

  test('rebuilds interrupted caches and supports data directories containing quotes and newlines', async () => {
    store = new RecordingStore(path.join(root, "home's\nfiles"), path.join(root, "pending's\nfiles"));
    const { recording, directory } = await store.create({ keepAudio: true });
    await fixtureAudio(directory);
    await fs.mkdir(path.join(directory, 'processing'));
    await fs.writeFile(path.join(directory, 'processing/microphone-000000.flac.json'), '{}');
    await fs.writeFile(path.join(directory, 'processing/diarized-0.json'), '[{"start":');
    const requests: string[] = [];
    globalThis.fetch = (async url => {
      requests.push(String(url));
      return String(url).includes('groq') ? Response.json({ text: 'hello', segments: [{ start: 0, end: 0.5, text: 'hello' }] }) : Response.json({ segments: [] });
    }) as typeof fetch;
    await new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).process(recording);
    expect((await store.read(recording.id)).status).toBe('complete');
    expect(requests).toHaveLength(2);
  });

  test('uses diarized JSON, preserves speaker overlap, and removes audio only after completion', async () => {
    const { recording, directory } = await store.create({ keepAudio: false });
    await fixtureAudio(directory);
    const requests: string[] = [];
    globalThis.fetch = (async (url, init) => {
      const form = init!.body as FormData;
      requests.push(String(form.get('model')));
      if (String(url).includes('groq')) {
        expect(form.get('response_format')).toBe('verbose_json');
        return Response.json({ text: 'hello', segments: [{ start: 0, end: 0.8, text: 'hello' }] });
      }
      expect(form.get('model')).toBe('gpt-4o-transcribe-diarize');
      expect(form.get('response_format')).toBe('diarized_json');
      expect(form.get('chunking_strategy')).toBe('auto');
      return Response.json({ segments: [{ start: 0.2, end: 0.9, text: 'hi', speaker: 'A' }, { start: 0.9, end: 1, text: 'yes', speaker: 'B' }] });
    }) as typeof fetch;
    recording.status = 'processing';
    await store.save(recording);
    await new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).process(recording);
    const result = await store.read(recording.id);
    expect(result.status).toBe('complete');
    expect(result.segments.map(segment => segment.speakerId)).toEqual(['you', 'speaker-1', 'speaker-2']);
    expect(result.audioFiles).toEqual([]);
    expect(await fs.stat(path.join(await store.directory(recording.id), 'microphone.flac')).catch(() => null)).toBeNull();
    expect(requests).toEqual(['whisper-large-v3-turbo', 'gpt-4o-transcribe-diarize']);
  });

  test('retains audio on provider failure and reuses microphone results on retry', async () => {
    const { recording, directory } = await store.create({ keepAudio: true });
    await fixtureAudio(directory);
    let fail = true, microphoneRequests = 0;
    globalThis.fetch = (async url => {
      if (String(url).includes('groq')) { microphoneRequests++; return Response.json({ text: 'hello', segments: [{ start: 0, end: 0.5, text: 'hello' }] }); }
      if (fail) return Response.json({ error: { message: 'try later' } }, { status: 429, headers: { 'x-request-id': 'openai-456' } });
      return Response.json({ segments: [] });
    }) as typeof fetch;
    const processor = new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' }));
    await expect(processor.process(recording)).rejects.toThrow('Desktop speaker labeling failed for part 1 (0:00–0:01): OpenAI transcription failed (HTTP 429): try later [request ID: openai-456]');
    expect((await fs.stat(path.join(await store.directory(recording.id), 'microphone.flac'))).size).toBeGreaterThan(0);
    fail = false;
    await processor.process(recording);
    expect(microphoneRequests).toBe(1);
    expect((await store.read(recording.id)).audioFiles).toEqual(['microphone.flac', 'system.flac']);
  });
});

describe('long desktop tracks', () => {
  test('splits speaker labeling at a quiet moment under the model limit and carries voices across parts', async () => {
    const { recording, directory } = await store.create({ keepAudio: true });
    // Desktop: steady sound with a two-second gap at 19:30, 41:40 in all. Microphone: silence.
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1170', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1328',
      '-filter_complex', '[0][1][2]concat=n=3:v=0:a=1', '-ar', '16000', '-ac', '1', '-c:a', 'flac', path.join(directory, 'system/000000.flac')]);
    await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1', '-c:a', 'flac', path.join(directory, 'microphone/000000.flac')]);
    await fs.writeFile(path.join(directory, 'system.csv'), '000000.flac,0.000000,2500.000000\n');
    await fs.writeFile(path.join(directory, 'microphone.csv'), '000000.flac,0.000000,1.000000\n');
    const parts: Array<{ seconds: number; names: unknown[]; references: unknown[] }> = [];
    let failSecondPart = true;
    globalThis.fetch = (async (_url, init) => {
      const form = init!.body as FormData;
      const upload = path.join(root, `upload-${parts.length}.mp3`);
      await fs.writeFile(upload, new Uint8Array(await (form.get('file') as Blob).arrayBuffer()));
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', upload], { encoding: 'utf8' });
      parts.push({ seconds: Number(probe.stdout.trim()), names: form.getAll('known_speaker_names[]'), references: form.getAll('known_speaker_references[]') });
      if (parts.length === 2 && failSecondPart) return Response.json({ error: { message: 'busy' } }, { status: 503 });
      return Response.json({ segments: parts.length === 1
        ? [{ start: 10, end: 16, text: 'hello', speaker: 'A' }, { start: 20, end: 22, text: 'short', speaker: 'B' }]
        : [{ start: 5, end: 8, text: 'again', speaker: 'speaker-1' }, { start: 9, end: 10, text: 'new', speaker: 'A' }] });
    }) as typeof fetch;
    const processor = new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' }));
    await expect(processor.process(recording)).rejects.toThrow('Desktop speaker labeling failed for part 2 (19:31–41:40)');
    failSecondPart = false;
    // The retry reuses part 1 and sends part 2 again with the same sample.
    await processor.process(recording);
    expect(parts).toHaveLength(3);
    expect(parts[2]!.names).toEqual(parts[1]!.names);
    expect(parts[2]!.references).toEqual(parts[1]!.references);
    parts.splice(1, 1);
    expect(parts[0]!.seconds).toBeCloseTo(1171, 0);
    expect(parts.every(part => part.seconds < 1400)).toBe(true);
    expect(parts[0]!.names).toEqual([]);
    // Only the speaker with a clean line of three seconds or more has a sample.
    expect(parts[1]!.names).toEqual(['speaker-1']);
    expect(String(parts[1]!.references[0])).toStartWith('data:audio/wav;base64,');
    const result = await store.read(recording.id);
    expect(result.segments.map(segment => [segment.text, segment.speakerId, Math.round(segment.start)])).toEqual([
      ['hello', 'speaker-1', 10], ['short', 'speaker-2', 20], ['again', 'speaker-1', 1176], ['new', 'speaker-3', 1180]]);
    expect(result.warnings.some(warning => warning.startsWith('Speakers were labeled in 2 parts'))).toBe(true);
  }, 60_000);
});

describe('speaker echo and silence', () => {
  test('marks microphone lines that repeat the desktop transcript, but keeps distinct speech', () => {
    const segments = flagMicrophoneEcho([
      { source: 'system', speakerId: 'speaker-1', start: 0, end: 5, text: 'I could probably remove the video and just keep the audio' },
      { source: 'microphone', speakerId: 'you', start: 0.4, end: 5, text: 'I could probably remove the video, just keep the audio.' },
      { source: 'microphone', speakerId: 'you', start: 5, end: 8, text: 'Well, that is what I was trying to get at.' },
      { source: 'system', speakerId: 'speaker-1', start: 6, end: 7, text: 'Yeah.' },
      { source: 'microphone', speakerId: 'you', start: 6.1, end: 7, text: 'Yeah!', echo: true },
      { source: 'microphone', speakerId: 'you', start: 30, end: 31, text: 'keep the audio' },
    ]);
    expect(segments.filter(segment => segment.source === 'microphone').map(segment => Boolean(segment.echo))).toEqual([true, false, true, false]);
    // After echo cancellation a one-word reply is kept; a repeated phrase is still flagged.
    expect(flagMicrophoneEcho(segments, true).filter(segment => segment.source === 'microphone').map(segment => Boolean(segment.echo))).toEqual([true, false, false, false]);
    const markdown = recordingMarkdown({ ...{} as any, title: 'Call', id: 'x', startedAt: 'x', durationSeconds: 1, status: 'complete', audioFiles: [], warnings: [], error: null, segments });
    expect(markdown).not.toContain('**You:** I could probably');
    expect(markdown).toContain('**You:** Well, that is what');
    expect(markdown).toContain('2 microphone lines repeat the desktop audio');
  });

  test('never sends a silent chunk and drops lines over silence', async () => {
    const { recording, directory } = await store.create({ keepAudio: true });
    // Microphone: a tone for one second, then two seconds of silence. Desktop: silence only.
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-filter_complex', '[0][1]concat=n=2:v=0:a=1,atrim=0:3',
      '-ar', '16000', '-ac', '1', '-c:a', 'flac', path.join(directory, 'microphone/000000.flac')]);
    await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '3', '-c:a', 'flac', path.join(directory, 'system/000000.flac')]);
    for (const source of ['microphone', 'system']) await fs.writeFile(path.join(directory, `${source}.csv`), '000000.flac,0.000000,3.000000\n');
    const uploads: string[] = [];
    globalThis.fetch = (async url => {
      uploads.push(String(url));
      if (String(url).includes('groq')) return Response.json({ text: 'x', segments: [{ start: 0, end: 0.9, text: 'hello' }, { start: 1.5, end: 2.8, text: 'Thank you.' }] });
      return Response.json({ segments: [] });
    }) as typeof fetch;
    recording.liveTranscription = true;
    await new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).preview(recording);
    expect(uploads.filter(url => url.includes('groq'))).toHaveLength(1);
    expect(recording.previewSegments.map(segment => segment.text)).toEqual(['hello']);
  });

  test('transcribes the echo-cancelled microphone when it covers the recording, and the raw one otherwise', async () => {
    for (const complete of [true, false]) {
      const { recording, directory } = await store.create({ keepAudio: true });
      await fixtureAudio(directory, true);
      if (!complete) await fs.writeFile(path.join(directory, 'echo-cancelled.csv'), '000000.flac,0.000000,0.200000\n');
      globalThis.fetch = (async url => String(url).includes('groq')
        ? Response.json({ text: 'hello', segments: [{ start: 0, end: 0.5, text: 'hello' }] }) : Response.json({ segments: [] })) as typeof fetch;
      await new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).process(recording);
      const result = await store.read(recording.id);
      expect(result.echoCancelled).toBe(complete);
      expect(result.processingStage).toBeUndefined();
      expect(result.audioFiles).toEqual(['microphone.flac', 'system.flac', 'echo-cancelled.flac']);
      const caches = await fs.readdir(path.join(await store.directory(recording.id))).then(names => names);
      expect(caches).toContain('echo-cancelled.flac');
      expect(result.warnings.some(warning => warning.startsWith('Echo cancellation stopped early'))).toBe(!complete);
    }
  });
});

test('reprocess re-splits the retained tracks and transcribes them again', async () => {
  const { recording, directory } = await store.create({ keepAudio: true });
  await fixtureAudio(directory, true);
  let transcriptions = 0;
  globalThis.fetch = (async url => {
    if (!String(url).includes('groq')) return Response.json({ segments: [{ start: 0.1, end: 0.9, text: 'hi', speaker: 'A' }] });
    transcriptions++;
    return Response.json({ text: 'hello', segments: [{ start: 0, end: 0.5, text: `take ${transcriptions}` }] });
  }) as typeof fetch;
  const processor = new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' }));
  await processor.process(recording);
  const finished = await store.read(recording.id);
  const published = await store.directory(recording.id);
  expect(await fs.stat(path.join(published, 'microphone')).catch(() => null)).toBeNull();
  await processor.reprocess(finished);
  const result = await store.read(recording.id);
  expect(result.status).toBe('complete');
  expect(result.echoCancelled).toBe(true);
  expect(result.segments.map(segment => segment.text)).toEqual(['take 2', 'hi']);
  expect(result.audioFiles).toEqual(['microphone.flac', 'system.flac', 'echo-cancelled.flac']);
  for (const name of ['microphone', 'system', 'echo-cancelled', 'processing']) expect(await fs.stat(path.join(published, name)).catch(() => null)).toBeNull();
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(published, 'microphone.flac')], { encoding: 'utf8' });
  expect(Number(probe.stdout)).toBeGreaterThan(0.9);
});

test('a failed reprocess keeps the full tracks and leaves no partial chunk list for a retry', async () => {
  const { recording, directory } = await store.create({ keepAudio: true });
  // Three seconds of tone, so a shortened rebuild would be visible in the duration.
  for (const source of ['microphone', 'system']) {
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-ar', '16000', '-ac', '1', '-c:a', 'flac', path.join(directory, source, '000000.flac')]);
    await fs.writeFile(path.join(directory, `${source}.csv`), '000000.flac,0.000000,3.000000\n');
  }
  let failGroq = false;
  globalThis.fetch = (async url => {
    if (String(url).includes('groq')) return failGroq ? Response.json({ error: { message: 'down' } }, { status: 503 }) : Response.json({ text: 'x', segments: [] });
    return Response.json({ segments: [] });
  }) as typeof fetch;
  const processor = new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' }));
  await processor.process(recording);
  const published = await store.directory(recording.id);
  const length = () => Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(published, 'microphone.flac')], { encoding: 'utf8' }).stdout);
  expect(length()).toBeGreaterThan(2.9);
  failGroq = true;
  await expect(processor.reprocess(await store.read(recording.id))).rejects.toThrow('Microphone transcription failed');
  expect(length()).toBeGreaterThan(2.9);
  for (const name of ['microphone.csv', 'microphone.csv.partial', 'microphone']) expect(await fs.stat(path.join(published, name)).catch(() => null)).toBeNull();
  // Even given a short chunk list, processing never rebuilds an existing combined track.
  await fs.mkdir(path.join(published, 'microphone'));
  await fs.mkdir(path.join(published, 'system'));
  for (const source of ['microphone', 'system']) {
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '16000', '-ac', '1', '-c:a', 'flac', path.join(published, source, '000000.flac')]);
    await fs.writeFile(path.join(published, `${source}.csv`), '000000.flac,0.000000,1.000000\n');
  }
  failGroq = false;
  await processor.process(await store.read(recording.id));
  expect(length()).toBeGreaterThan(2.9);
});

test('playback is one stereo file of both tracks, cached until reprocessing rewrites them', async () => {
  const { recording, directory } = await store.create({ keepAudio: true });
  await fixtureAudio(directory);
  globalThis.fetch = (async url => String(url).includes('groq')
    ? Response.json({ text: 'hello', segments: [] }) : Response.json({ segments: [] })) as typeof fetch;
  await expect(recordingPlayback(store, recording.id)).rejects.toThrow('no saved audio');
  await new RecordingProcessor(store, async () => ({ microphone: 'test', system: 'test' })).process(recording);
  const file = await recordingPlayback(store, recording.id);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=channels,codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  expect(probe.stdout.trim()).toBe('opus,2');
  const built = (await fs.stat(file)).mtimeMs;
  expect((await fs.stat(await recordingPlayback(store, recording.id))).mtimeMs).toBe(built);
  const later = new Date(Date.now() + 5000);
  await fs.utimes(path.join(await store.directory(recording.id), 'system.flac'), later, later);
  expect((await fs.stat(await recordingPlayback(store, recording.id))).mtimeMs).toBeGreaterThan(built);
  await store.removeAudio(await store.read(recording.id));
  expect(await fs.stat(file).catch(() => null)).toBeNull();
});

test('Companion can read transcripts but cannot patch, move, delete, or transfer into them', async () => {
  const { directory, recording } = await store.create({});
  const home = store.homeRoot;
  await store.publish(recording.id);
  let calls = 0;
  const target = protectCompanionTranscripts({ descriptor: { id: 'home', kind: 'local', rootLabel: home, label: 'home', capabilities: [] },
    execute: async () => { calls++; return { content: [{ type: 'text', text: 'ok' }] }; },
    transfer: { destination: { createDirectory: async () => {}, prepareFile: async () => ({ offset: 0 }), writeChunk: async () => ({ offset: 0 }), commitFile: async () => {} } },
  }, home);
  await target.execute({ callId: 'read', tool: 'read_file', args: { path: 'transcripts/test/transcript.md' } });
  await target.execute({ callId: 'write', tool: 'write_file', args: { path: 'uploads/notes.txt' } });
  for (const call of [
    { tool: 'write_file', args: { path: 'uploads/../transcripts/test' } },
    { tool: 'delete_directory', args: { path: '.' } },
    { tool: 'move_path', args: { from: 'transcripts', to: 'uploads/moved' } },
    { tool: 'apply_patch', args: { patch: '*** Begin Patch\n*** Update File: uploads/note\n*** Move to: transcripts/test\n*** End Patch' } },
  ]) await expect(target.execute({ callId: 'blocked', ...call })).rejects.toThrow('read-only');
  await fs.symlink(path.join(home, 'transcripts'), path.join(home, 'alias'));
  await expect(target.execute({ callId: 'alias', tool: 'write_file', args: { path: 'alias/new.md' } })).rejects.toThrow('read-only');
  await expect(target.transfer!.destination!.prepareFile({ path: 'transcripts/new', transferId: 'a', size: 0, overwrite: true })).rejects.toThrow('read-only');
  expect(calls).toBe(2);
});

async function fixtureAudio(directory: string, echoCancelled = false) {
  const args = echoCancelled ? captureArgs('microphone', 'monitor', 'cancelled') : captureArgs('microphone', 'monitor');
  const inputs = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1'];
  if (echoCancelled) inputs.push('-f', 'lavfi', '-i', 'sine=frequency=660:duration=1');
  await ffmpeg([...inputs, ...args.slice(args.indexOf('-map'))], directory);
}

async function ffmpeg(args: string[], cwd?: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', ['-v', 'error', ...args], { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', chunk => { error += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(error)));
  });
}
