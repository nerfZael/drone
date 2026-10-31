import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import type { RecordingSegment, RecordingSource } from '@drone/hub-model';
import { transcribeAudioWithGroq } from '../groq-transcription';

export async function runAudioCommand(args: string[], command = 'ffmpeg'): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 15 * 60_000);
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-64_000); });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', code => {
      clearTimeout(timeout);
      if (code === 0) resolve(output.trim());
      else reject(new Error(`${command} failed: ${errors || `exit ${code}`}`));
    });
  });
}

export async function audioDuration(file: string) {
  const result = Number(await runAudioCommand(['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], 'ffprobe'));
  if (!Number.isFinite(result) || result < 0) throw new Error('Could not determine recording duration.');
  return result;
}

export async function transcribeRecordingChunk(file: string, source: RecordingSource, apiKey: string, offset = 0): Promise<RecordingSegment[]> {
  const bytes = await fs.readFile(file);
  const result = await transcribeAudioWithGroq({ audio: bytes, mimeType: 'audio/flac', apiKey, segmentTimestamps: true, signal: AbortSignal.timeout(180_000) });
  return (result.segments ?? []).map(segment => ({ ...segment, start: segment.start + offset, end: segment.end + offset, source, speakerId: source === 'microphone' ? 'you' : 'system' }));
}

/**
 * Labels speakers in one part of the desktop track. Each reference is a short clip of a voice
 * from an earlier part; the model labels matching speech with its name instead of a new letter.
 */
export async function diarizeRecording(file: string, apiKey: string, references: ReadonlyArray<{ name: string; clip: string }> = []): Promise<Array<{ start: number; end: number; text: string; speaker: string }>> {
  const stat = await fs.stat(file);
  if (stat.size > 24_000_000) throw new Error('The diarization upload exceeds 24 MB. Original audio is retained for retry.');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(await fs.readFile(file))], { type: 'audio/mpeg' }), 'system.mp3');
  form.append('model', 'gpt-4o-transcribe-diarize');
  form.append('response_format', 'diarized_json');
  form.append('chunking_strategy', 'auto');
  for (const reference of references) {
    form.append('known_speaker_names[]', reference.name);
    form.append('known_speaker_references[]', reference.clip);
  }
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(15 * 60_000),
  });
  const result: any = await response.json().catch(() => null);
  if (!response.ok) {
    const requestId = response.headers.get('x-request-id');
    const detail = typeof result?.error?.message === 'string' ? result.error.message.trim() : '';
    throw Object.assign(new Error(`OpenAI transcription failed (HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''})${detail && detail !== response.statusText ? `: ${detail}` : ''}${requestId ? ` [request ID: ${requestId}]` : ''}`), { status: response.status });
  }
  return parseDiarizedSegments(result?.segments);
}

export function parseDiarizedSegments(value: unknown): Array<{ start: number; end: number; text: string; speaker: string }> {
  if (!Array.isArray(value)) throw new SyntaxError('No diarized speaker segments were returned.');
  return value.map((segment: any) => {
    if (!segment || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.start < 0 || segment.end < segment.start || typeof segment.text !== 'string' || typeof segment.speaker !== 'string') {
      throw new SyntaxError('Invalid diarized speaker segment.');
    }
    return { start: segment.start, end: segment.end, text: segment.text.trim(), speaker: segment.speaker };
  }).filter((segment: { text: string }) => segment.text);
}

export function mergeRecordingSegments(microphone: RecordingSegment[], system: RecordingSegment[], echoCancelled = false): RecordingSegment[] {
  // Keep overlap: two people can speak simultaneously. Likely echo is marked by
  // flagMicrophoneEcho for readers to hide, never discarded.
  return flagMicrophoneEcho([...microphone, ...system].sort((a, b) => a.start - b.start || a.end - b.end || a.source.localeCompare(b.source)), echoCancelled);
}

/**
 * Marks microphone lines that mostly repeat what the desktop track said at the same time.
 * Speakers playing into an open microphone put the remote side on both tracks; the desktop
 * copy is clean and carries speaker labels, so the microphone copy is the one to hide.
 */
export function flagMicrophoneEcho(segments: RecordingSegment[], echoCancelled = false): RecordingSegment[] {
  const system = segments.filter(segment => segment.source === 'system');
  return segments.map(segment => {
    if (segment.source !== 'microphone') return segment;
    const { echo: _previous, ...plain } = segment;
    const spoken = words(segment.text);
    if (!spoken.length) return plain;
    const heard = system.filter(other => other.end >= segment.start - 3 && other.start <= segment.end + 3).flatMap(other => words(other.text));
    let repeated = 0;
    for (const [, size] of matchingRuns(spoken, heard)) {
      // An ordered run of two or more words is bleed. A one-word line matching counts only for a
      // raw microphone: after echo cancellation, "Exactly." is far likelier to be a real reply.
      if (size >= 2 || (!echoCancelled && spoken.length === 1 && spoken[0]!.length > 2)) repeated += size;
    }
    return repeated / spoken.length >= 0.5 ? { ...plain, echo: true } : plain;
  });
}

function words(text: string) { return text.toLowerCase().split(/\s+/).map(word => word.replace(/[^\p{L}\p{N}']/gu, '')).filter(Boolean); }

/** Longest common runs between the two word lists, found as difflib does: best run first, then each side. */
function matchingRuns(a: string[], b: string[], aLo = 0, aHi = a.length, bLo = 0, bHi = b.length, runs: Array<[number, number]> = []) {
  let size = 0, at = 0, bAt = 0;
  let previous = new Array<number>(bHi - bLo + 1).fill(0);
  for (let i = aLo; i < aHi; i++) {
    const row = new Array<number>(bHi - bLo + 1).fill(0);
    for (let j = bLo; j < bHi; j++) {
      if (a[i] !== b[j]) continue;
      row[j - bLo + 1] = previous[j - bLo]! + 1;
      if (row[j - bLo + 1]! > size) { size = row[j - bLo + 1]!; at = i - size + 1; bAt = j - size + 1; }
    }
    previous = row;
  }
  if (!size) return runs;
  matchingRuns(a, b, aLo, at, bLo, bAt, runs);
  runs.push([at, size]);
  matchingRuns(a, b, at + size, aHi, bAt + size, bHi, runs);
  return runs;
}

/**
 * Per 20 ms frame: whether the audio rises clearly above the file's own noise floor.
 * Relative to the floor, a quiet room with a fan reads as silent while normal speech does not;
 * loud steady sound (music, a tone) always counts, since it cannot be told apart by level.
 */
export async function speechFrames(file: string, range?: { start: number; duration: number }): Promise<boolean[]> {
  const pcm = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn('ffmpeg', ['-nostdin', '-v', 'error', ...range ? ['-ss', String(range.start), '-t', String(range.duration)] : [], '-i', file, '-f', 's16le', '-ac', '1', '-ar', '16000', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let errors = '';
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg failed: ${errors || `exit ${code}`}`)));
  });
  const frame = 320, levels: number[] = [];
  for (let offset = 0; offset + frame * 2 <= pcm.length; offset += frame * 2) {
    let sum = 0;
    for (let i = 0; i < frame; i++) { const sample = pcm.readInt16LE(offset + i * 2) / 32768; sum += sample * sample; }
    levels.push(10 * Math.log10(sum / frame + 1e-12));
  }
  const floor = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.1)] ?? -120;
  return levels.map(level => level > floor + 12 || level > -30);
}

export function voicedFraction(frames: readonly boolean[], start: number, end: number) {
  const from = Math.max(0, Math.floor(start * 50)), to = Math.min(frames.length, Math.max(from + 1, Math.ceil(end * 50)));
  let voiced = 0;
  for (let i = from; i < to; i++) if (frames[i]) voiced++;
  return to > from ? voiced / (to - from) : 0;
}
