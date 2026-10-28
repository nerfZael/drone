import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RecordingStore } from './RecordingStore';
import { runAudioCommand } from './recording-audio';

export const PLAYBACK_FILE = 'playback.ogg';
const building = new Map<string, Promise<string>>();

/**
 * One stereo file for the transcript player: microphone on the left, desktop on the right.
 * A single media element keeps both tracks on one clock, and the player splits the
 * channels to mute either side. Rebuilt whenever reprocessing rewrites the source tracks.
 */
export async function recordingPlayback(store: RecordingStore, id: string): Promise<string> {
  const pending = building.get(id);
  if (pending) return pending;
  const job = build(store, id).finally(() => building.delete(id));
  building.set(id, job);
  return job;
}

async function build(store: RecordingStore, id: string) {
  const recording = await store.read(id);
  const directory = await store.directory(id);
  // Listen to what was transcribed: the echo-cancelled microphone when there is one.
  const microphone = recording.audioFiles.includes('echo-cancelled.flac') ? 'echo-cancelled.flac' : 'microphone.flac';
  if (recording.status !== 'complete' || !recording.audioFiles.includes(microphone) || !recording.audioFiles.includes('system.flac')) {
    throw Object.assign(new Error('This recording has no saved audio to play.'), { statusCode: 404 });
  }
  const sources = [await store.file(directory, microphone), await store.file(directory, 'system.flac')];
  const output = path.join(directory, PLAYBACK_FILE);
  const built = await fs.stat(output).catch(() => null);
  const newest = Math.max(...await Promise.all(sources.map(async source => (await fs.stat(source)).mtimeMs)));
  if (built && built.mtimeMs >= newest) return store.file(directory, PLAYBACK_FILE);
  const temporary = path.join(directory, `${PLAYBACK_FILE}.${randomUUID()}.tmp.ogg`);
  try {
    await runAudioCommand(['-nostdin', '-v', 'error', '-n', '-i', sources[0]!, '-i', sources[1]!,
      '-filter_complex', '[0:a][1:a]join=inputs=2:channel_layout=stereo[a]', '-map', '[a]', '-c:a', 'libopus', '-b:a', '48k', temporary]);
    await fs.rename(temporary, output);
  } finally { await fs.rm(temporary, { force: true }); }
  return store.file(directory, PLAYBACK_FILE);
}
