import React from 'react';
import type { DesktopRecording, RecordingSegment } from '@drone/hub-model';
import { PLAYBACK_RATES, useRecordingPlayer } from './use-recording-player';

export function RecordingTranscript({ recording, status }: { recording: DesktopRecording | null; status: DesktopRecording['status'] }) {
  const [showEcho, setShowEcho] = React.useState(false);
  const playable = Boolean(recording && status === 'complete' && recording.audioFiles.includes('system.flac'));
  const player = useRecordingPlayer(playable ? `/api/recordings/${encodeURIComponent(recording!.id)}/playback` : null);
  const scroller = React.useRef<HTMLDivElement | null>(null);
  const lines = React.useRef(new Map<number, HTMLParagraphElement>());
  const [following, setFollowing] = React.useState(true);
  const savedPreview = Boolean(recording) && status === 'failed' && recording!.segments.length === 0 && recording!.previewSegments.length > 0;
  const preview = status === 'recording' || savedPreview;
  const all = !recording ? [] : preview ? recording.previewSegments : recording.segments;
  const echoCount = all.filter(segment => segment.echo).length;
  // Mid-processing segments are microphone-only, so everyone would read as "You" until speakers are labeled.
  const segments = React.useMemo(() => status === 'processing' ? [] : showEcho ? all : all.filter(segment => !segment.echo), [all, showEcho, status]);
  const playing = playable && (player.playing || player.time > 0);
  // Lines spoken at the playhead; between lines, the one just finished stays current.
  const active = React.useMemo(() => {
    if (!playing) return new Set<number>();
    const now = new Set<number>();
    let last = -1;
    segments.forEach((segment, index) => {
      if (segment.start <= player.time) last = index;
      if (segment.start <= player.time && player.time < segment.end) now.add(index);
    });
    if (!now.size && last >= 0) now.add(last);
    return now;
  }, [playing, segments, player.time]);
  const current = active.size ? Math.min(...active) : -1;

  React.useEffect(() => {
    const line = lines.current.get(current), container = scroller.current;
    if (!following || !line || !container) return;
    container.scrollTo({ top: line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' });
  }, [current, following]);

  const seekToLine = React.useCallback((segment: RecordingSegment) => { setFollowing(true); player.seek(segment.start, true); }, [player.seek]);
  const lineRef = React.useCallback((index: number, element: HTMLParagraphElement | null) => {
    if (element) lines.current.set(index, element); else lines.current.delete(index);
  }, []);

  // One element for the component's life: Web Audio binds to it once, for muting each track.
  const audio = <audio ref={player.audio} preload="metadata" />;
  if (!recording) return <>{audio}<p role="status">Loading transcript…</p></>;
  return <div className="space-y-2">
    {audio}
    {playable ? <div className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] p-2 text-xs">
      <button type="button" aria-label={player.playing ? 'Pause' : 'Play'} onClick={() => { if (!player.playing) setFollowing(true); player.toggle(); }}
        className="w-16 rounded border border-[var(--border)] px-2 py-1 text-[var(--fg-secondary)] hover:bg-[var(--hover)]">{player.playing ? 'Pause' : 'Play'}</button>
      <span className="font-mono text-[var(--muted)]">{clock(player.time)} / {clock(player.duration)}</span>
      <input type="range" aria-label="Seek" min={0} max={player.duration || 0} step={0.1} value={Math.min(player.time, player.duration || 0)}
        onChange={event => { setFollowing(true); player.seek(Number(event.target.value)); }} className="min-w-32 flex-1" />
      <label className="flex items-center gap-1 text-[var(--fg-secondary)]">Speed
        <select aria-label="Playback speed" value={player.rate} onChange={event => player.setRate(Number(event.target.value))}
          className="rounded border border-[var(--border)] bg-[var(--bg)] px-1 py-0.5">
          {PLAYBACK_RATES.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
      </label>
      {player.canMixTracks ? <>
        <label className="text-[var(--fg-secondary)]"><input type="checkbox" checked={player.tracks.microphone} onChange={event => player.setTrack('microphone', event.target.checked)} /> Microphone</label>
        <label className="text-[var(--fg-secondary)]"><input type="checkbox" checked={player.tracks.desktop} onChange={event => player.setTrack('desktop', event.target.checked)} /> Desktop</label>
      </> : null}
      {!following && current >= 0 ? <button type="button" className="underline text-[var(--fg-secondary)]" onClick={() => setFollowing(true)}>Follow playback</button> : null}
      {player.error ? <span role="alert" className="text-[var(--red)]">{player.error}</span> : null}
    </div> : null}
    <div ref={scroller} className="relative max-h-[45vh] space-y-3 overflow-y-auto text-sm"
      // Reading ahead or back must not be yanked to the playhead; seeking resumes following.
      onWheel={() => setFollowing(false)} onTouchMove={() => setFollowing(false)}>
      {recording.error || recording.captureError || recording.previewError ? <p role="alert" className="text-[var(--red)]">{recording.error || recording.captureError || recording.previewError}</p> : null}
      {recording.warnings.map(warning => <p key={warning} className="text-xs text-[var(--yellow)]">{warning}</p>)}
      {savedPreview ? <p className="text-xs text-[var(--muted)]">Saved live preview from before processing failed. This text is provisional; retry processing for the final transcript and speaker labels.</p> : null}
      {status === 'recording' ? <p className="text-xs text-[var(--muted)]">{recording.liveTranscription ? 'Live preview updates about every 30 seconds. Speaker labels appear after stop.' : 'Live preview is off. The transcript will be created after stop.'}</p> : null}
      {status === 'processing' ? <p role="status" className="text-[var(--muted)]">{recording.processingStage === 'speakers'
        ? 'Step 2 of 2: labeling speakers in the desktop audio. This sends the whole call at once and can take a few minutes. You can close this window.'
        : 'Step 1 of 2: transcribing your microphone. Speaker labels come next. You can close this window.'}</p> : null}
      {echoCount && status !== 'processing' ? <p className="text-xs text-[var(--muted)]">
        {echoCount} microphone {echoCount === 1 ? 'line repeats' : 'lines repeat'} the desktop audio (speaker echo) and {showEcho ? 'are shown dimmed' : 'are hidden'}.{' '}
        <button type="button" className="underline" onClick={() => setShowEcho(value => !value)}>{showEcho ? 'Hide' : 'Show'}</button>
      </p> : null}
      {segments.length === 0 && status === 'complete' ? <p>No speech was detected.</p> : null}
      {segments.map((segment, index) => <TranscriptLine key={`${segment.source}-${segment.start}-${index}`} index={index} segment={segment}
        progress={active.has(index) ? lineProgress(segment, player.time) : null} onSeek={playable ? seekToLine : null} lineRef={lineRef} />)}
    </div>
  </div>;
}

const TranscriptLine = React.memo(function TranscriptLine({ index, segment, progress, onSeek, lineRef }: {
  index: number; segment: RecordingSegment; progress: number | null;
  onSeek: ((segment: RecordingSegment) => void) | null; lineRef: (index: number, element: HTMLParagraphElement | null) => void;
}) {
  const speaker = segment.speakerId === 'you' ? 'You' : segment.speakerId === 'system' ? 'Desktop' : `Speaker ${segment.speakerId.replace('speaker-', '')}`;
  const className = [progress != null ? 'rounded bg-[var(--accent-subtle)]' : '', segment.echo ? 'opacity-50' : '', onSeek ? 'cursor-pointer hover:bg-[var(--hover)]' : ''].filter(Boolean).join(' ') || undefined;
  return <p ref={element => lineRef(index, element)} className={className} data-active={progress != null ? 'true' : undefined}
    onClick={onSeek ? () => onSeek(segment) : undefined} title={onSeek ? 'Play from here' : undefined}>
    <span className="mr-2 font-mono text-xs text-[var(--muted)]">{clock(segment.start)}</span>
    <strong>{speaker}: </strong>
    {progress == null ? segment.text : <SungText text={segment.text} progress={progress} />}
  </p>;
});

/** Words fill in as the line plays, spread over its timing by length, like a lyric line. */
function SungText({ text, progress }: { text: string; progress: number }) {
  const parts = text.split(/(\s+)/);
  const total = text.length || 1;
  let offset = 0;
  return <>{parts.map((part, index) => {
    const sung = offset / total < progress;
    offset += part.length;
    return /^\s+$/.test(part) ? part : <span key={index} className={sung ? 'text-[var(--fg)]' : 'text-[var(--muted)]'}>{part}</span>;
  })}</>;
}

function lineProgress(segment: RecordingSegment, time: number) {
  return segment.end > segment.start ? Math.max(0, Math.min(1, (time - segment.start) / (segment.end - segment.start))) : 1;
}

function clock(seconds: number) {
  const whole = Math.floor(seconds || 0);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
