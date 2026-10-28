import fs from 'node:fs/promises';
import path from 'node:path';
import type { RecordingStore } from './RecordingStore';
import type { DesktopRecording, RecordingSegment, RecordingSource } from '@drone/hub-model';
import { audioDuration, diarizeRecording, mergeRecordingSegments, parseDiarizedSegments, runAudioCommand, speechFrames, transcribeRecordingChunk, voicedFraction } from './recording-audio';
import { writeRecordingFile } from './recording-files';

type Keys = { microphone: string; system: string };
type Chunk = { name: string; start: number; end: number };
/** The echo-cancelled track is an alternative recording of the microphone source. */
type Track = RecordingSource | 'echo-cancelled';

export class RecordingProcessor {
  constructor(private readonly store: RecordingStore, private readonly keys: () => Promise<Keys>) {}

  async preview(recording: DesktopRecording) {
    if (!recording.liveTranscription) return;
    const directory = await this.store.directory(recording.id);
    // Once the canceller has written anything, preview it exclusively so cached chunks match.
    const cancelled = await this.chunks(directory, 'echo-cancelled');
    const microphoneTrack: Track = cancelled.length ? 'echo-cancelled' : 'microphone';
    const microphone = cancelled.length ? cancelled : await this.chunks(directory, 'microphone');
    const system = await this.chunks(directory, 'system');
    const count = Math.min(microphone.length, system.length);
    if (count <= recording.previewChunks) return;
    const keys = await this.keys();
    // One chunk per tick bounds work when the provider is slower than real time.
    const index = recording.previewChunks;
    const segments: RecordingSegment[] = [];
    for (const source of ['microphone', 'system'] as const) {
      const chunk = (source === 'microphone' ? microphone : system)[index]!;
      segments.push(...await this.transcribeCached(directory, source === 'microphone' ? microphoneTrack : source, source, chunk, keys.microphone));
    }
    recording.previewSegments = mergeRecordingSegments(recording.previewSegments, segments, cancelled.length > 0);
    recording.previewChunks++;
    recording.previewError = undefined;
    await this.store.save(recording);
  }

  async process(recording: DesktopRecording) {
    const directory = await this.store.publish(recording.id);
    const keys = await this.keys();
    const microphone = await this.chunks(directory, 'microphone');
    const system = await this.chunks(directory, 'system');
    if (!microphone.length || !system.length) throw new Error('No finalized audio was captured from both sources.');
    const cancelled = await this.chunks(directory, 'echo-cancelled');
    // A canceller that stopped early would drop the end of the meeting; the raw track is complete.
    const useCancelled = cancelled.length > 0 && cancelled.at(-1)!.end >= microphone.at(-1)!.end - 0.5;
    recording.echoCancelled = useCancelled;
    const warnings = recording.warnings.filter(warning => !warning.startsWith('Echo cancellation '));
    if (cancelled.length && !useCancelled) warnings.push('Echo cancellation stopped early, so the raw microphone was transcribed. Lines that repeat the desktop audio are hidden.');
    else if (!cancelled.length) warnings.push('Echo cancellation was not recorded for this call. If you used speakers, lines that repeat the desktop audio are hidden.');
    recording.warnings = warnings;
    recording.processingStage = 'microphone';
    await this.store.save(recording);
    const micSegments: RecordingSegment[] = [];
    for (const chunk of useCancelled ? cancelled : microphone) {
      micSegments.push(...await this.transcribeCached(directory, useCancelled ? 'echo-cancelled' : 'microphone', 'microphone', chunk, keys.microphone));
    }
    recording.segments = mergeRecordingSegments(micSegments, [], useCancelled);
    recording.processingStage = 'speakers';
    await this.store.save(recording);
    const tracks: Array<[Track, Chunk[]]> = [['microphone', microphone], ['system', system]];
    if (cancelled.length) tracks.push(['echo-cancelled', cancelled]);
    for (const [track, chunks] of tracks) await this.combine(directory, track, chunks);
    const duration = await audioDuration(await this.store.file(directory, 'system.flac'));
    recording.durationSeconds = Math.max(duration, microphone.at(-1)!.end);
    const systemSegments: RecordingSegment[] = [];
    let speakerNumber = 0;
    // A 32 kb/s, 90-minute MP3 stays under 24 MB. Normal meetings use one request, so
    // anonymous speaker IDs are consistent across the whole system track.
    const partSeconds = 90 * 60;
    if (duration > partSeconds) recording.warnings = [...new Set([...recording.warnings,
      'This recording exceeds 90 minutes. Speaker numbers are assigned separately in each 90-minute part; the same person may receive another number.'])];
    for (let offset = 0, part = 0; offset < duration; offset += partSeconds, part++) {
      const mp3 = path.join(directory, 'processing', `system-${part}.mp3`);
      await fs.rm(mp3, { force: true });
      await runAudioCommand(['-nostdin', '-v', 'error', '-n', '-ss', String(offset), '-i', path.join(directory, 'system.flac'), '-t', String(partSeconds), '-ar', '16000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '32k', mp3]);
      const cache = path.join(directory, 'processing', `diarized-${part}.json`);
      let diarized;
      try { diarized = parseDiarizedSegments(JSON.parse(await fs.readFile(await this.store.file(directory, path.relative(directory, cache)), 'utf8'))); }
      catch (error: any) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        try { diarized = await diarizeRecording(mp3, keys.system); }
        catch (cause) { throw new Error(`Desktop speaker labeling failed for part ${part + 1}: ${errorMessage(cause)}${retryAdvice(cause)}`, { cause }); }
        await writeRecordingFile(cache, JSON.stringify(diarized));
      }
      const speakers = new Map<string, string>();
      for (const segment of diarized) {
        if (!speakers.has(segment.speaker)) speakers.set(segment.speaker, `speaker-${++speakerNumber}`);
        systemSegments.push({ start: segment.start + offset, end: segment.end + offset, text: segment.text, source: 'system', speakerId: speakers.get(segment.speaker)! });
      }
      recording.segments = mergeRecordingSegments(micSegments, systemSegments, useCancelled);
      await this.store.save(recording);
    }
    recording.status = 'complete';
    recording.error = null;
    recording.previewSegments = [];
    recording.processingStage = undefined;
    recording.audioFiles = ['microphone.flac', 'system.flac', ...cancelled.length ? ['echo-cancelled.flac'] : []];
    // Commit a usable transcript before applying retention. A crash during cleanup must
    // never leave a failed job whose only source audio has already been deleted.
    await this.store.save(recording);
    if (!recording.keepAudio) await this.store.removeAudio(recording);
    else {
      for (const name of ['microphone', 'system', 'echo-cancelled', 'processing']) await fs.rm(path.join(directory, name), { recursive: true, force: true });
    }
  }

  /**
   * Runs a completed recording through processing again from its retained audio. The
   * capture chunks are gone by then, so the combined tracks are split the same way first.
   */
  async reprocess(recording: DesktopRecording) {
    const directory = await this.store.directory(recording.id);
    const tracks: Track[] = ['microphone', 'system'];
    if (recording.audioFiles.includes('echo-cancelled.flac')) tracks.push('echo-cancelled');
    const clearChunks = async () => {
      for (const name of ['microphone', 'system', 'echo-cancelled', 'processing']) await fs.rm(path.join(directory, name), { recursive: true, force: true });
      for (const track of ['microphone', 'system', 'echo-cancelled']) {
        for (const suffix of ['.csv', '.csv.partial']) await fs.rm(path.join(directory, `${track}${suffix}`), { force: true });
      }
    };
    await clearChunks();
    try {
      for (const track of tracks) {
        await fs.mkdir(path.join(directory, track), { mode: 0o700 });
        const partial = path.join(directory, `${track}.csv.partial`);
        await runAudioCommand(['-nostdin', '-v', 'error', '-n', '-i', await this.store.file(directory, `${track}.flac`), '-c:a', 'flac',
          '-f', 'segment', '-segment_time', '30', '-reset_timestamps', '1', '-segment_list', partial,
          '-segment_list_type', 'csv', path.join(directory, track, '%06d.flac')]);
        // Publish the manifest only once complete: a retry after a crash mid-split must find
        // no chunks rather than transcribe the first part as if it were the whole call.
        await fs.rename(partial, path.join(directory, `${track}.csv`));
      }
      // The combined tracks already exist, so processing transcribes without rewriting them.
      await this.process(recording);
    } catch (error) {
      await clearChunks();
      throw error;
    }
  }

  private async chunks(directory: string, track: Track): Promise<Chunk[]> {
    let csv: string;
    try { csv = await fs.readFile(await this.store.file(directory, `${track}.csv`), 'utf8'); }
    catch (error: any) { if (error.code === 'ENOENT') return []; throw error; }
    // The segment muxer appends a CSV row only after closing that FLAC file.
    return csv.split('\n').filter(Boolean).map(line => {
      const match = /^(?:microphone\/|system\/|echo-cancelled\/)?(\d{6}\.flac),(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(line.trim());
      if (!match || Number(match[3]) < Number(match[2])) throw new Error('Invalid recording segment manifest.');
      return { name: `${track}/${match[1]}`, start: Number(match[2]), end: Number(match[3]) };
    });
  }

  private async transcribeCached(directory: string, track: Track, source: RecordingSource, chunk: Chunk, key: string): Promise<RecordingSegment[]> {
    const cacheName = `processing/${track}-${path.basename(chunk.name)}.json`;
    await fs.mkdir(path.join(directory, 'processing'), { recursive: true, mode: 0o700 });
    await this.store.file(directory, 'processing');
    try {
      const segments = JSON.parse(await fs.readFile(await this.store.file(directory, cacheName), 'utf8'));
      if (!Array.isArray(segments) || segments.some(segment => !segment || segment.source !== source || typeof segment.text !== 'string' ||
          segment.speakerId !== (source === 'microphone' ? 'you' : 'system') || !Number.isFinite(segment.start) ||
          !Number.isFinite(segment.end) || segment.start < chunk.start || segment.end < segment.start)) throw new SyntaxError('Invalid cached transcript.');
      return segments;
    }
    catch (error: any) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const label = source === 'microphone' ? 'Microphone' : 'Desktop';
    const audio = await this.store.file(directory, chunk.name);
    let upload = audio;
    // The segment muxer can leave absolute FLAC timestamps despite
    // -reset_timestamps 1. Give the provider a zero-based file for every later
    // chunk while retaining the original for retry and final combination.
    if (chunk.start > 0) {
      upload = path.join(directory, 'processing', `${track}-${path.basename(chunk.name)}.normalized.flac`);
      try {
        await fs.rm(upload, { force: true });
        await runAudioCommand(['-nostdin', '-v', 'error', '-n', '-i', audio, '-af', 'asetpts=PTS-STARTPTS', '-ar', '16000', '-ac', '1', '-c:a', 'flac', upload]);
      } catch (cause) {
        throw new Error(`${label} audio preparation failed at ${formatTime(chunk.start)}–${formatTime(chunk.end)}: ${errorMessage(cause)}`, { cause });
      }
    }
    let segments: RecordingSegment[] = [];
    // Whisper invents text ("Thank you.", other languages) for silence, e.g. a room left
    // recording after the call. Skip silent chunks and drop lines over no audible sound.
    let frames: boolean[];
    try { frames = await speechFrames(upload); }
    catch (cause) { throw new Error(`${label} audio preparation failed at ${formatTime(chunk.start)}–${formatTime(chunk.end)}: ${errorMessage(cause)}`, { cause }); }
    if (voicedFraction(frames, 0, frames.length / 50) >= 0.01) {
      try { segments = await transcribeRecordingChunk(upload, source, key, chunk.start); }
      catch (cause) {
        throw new Error(`${label} transcription failed at ${formatTime(chunk.start)}–${formatTime(chunk.end)}: ${errorMessage(cause)}${retryAdvice(cause)}`, { cause });
      }
      segments = segments.filter(segment => voicedFraction(frames, segment.start - chunk.start, segment.end - chunk.start) >= 0.08);
    }
    await writeRecordingFile(path.join(directory, cacheName), JSON.stringify(segments));
    return segments;
  }

  private async combine(directory: string, track: Track, chunks: readonly Chunk[]) {
    const list = path.join(directory, 'processing', `${track}.txt`);
    const lines = [];
    for (const chunk of chunks) {
      await this.store.file(directory, chunk.name);
      // Generated relative names keep quotes and newlines in the user's data directory
      // out of the concat manifest's syntax.
      lines.push(`file '../${chunk.name}'`);
    }
    const output = path.join(directory, `${track}.flac`);
    // A combined track is written whole or not at all, so an existing one is complete. Never
    // rebuild it: after a reprocess split the chunks may not cover the whole recording.
    if (await fs.stat(output).then(() => true, () => false)) return;
    await fs.rm(list, { force: true });
    await fs.writeFile(list, lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    const partial = path.join(directory, 'processing', `${track}.partial.flac`);
    await fs.rm(partial, { force: true });
    await runAudioCommand(['-nostdin', '-v', 'error', '-n', '-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'flac', partial]);
    await fs.rename(partial, output);
  }
}

function formatTime(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function errorMessage(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause); }
function retryAdvice(cause: unknown): string {
  const status = typeof cause === 'object' && cause !== null && 'status' in cause ? cause.status : null;
  return typeof status === 'number' && status >= 500 ? ' Retry processing; the source audio is saved.' : '';
}
