import React from 'react';

export type RecordingTrack = 'microphone' | 'desktop';
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/**
 * Plays the Hub's stereo playback file (microphone left, desktop right) through Web Audio,
 * so either track can be muted while both stay on the element's single clock.
 */
export function useRecordingPlayer(src: string | null) {
  const audio = React.useRef<HTMLAudioElement | null>(null);
  const graph = React.useRef<{ context: AudioContext; gains: Record<RecordingTrack, GainNode> } | null>(null);
  const [time, setTime] = React.useState(0);
  const [duration, setDuration] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  const [rate, setRateState] = React.useState(1);
  const [tracks, setTracks] = React.useState<Record<RecordingTrack, boolean>>({ microphone: true, desktop: true });
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    const element = audio.current;
    setTime(0); setDuration(0); setPlaying(false); setError('');
    if (!element || !src) return;
    element.src = src;
    element.preservesPitch = true;
    const onMeta = () => setDuration(Number.isFinite(element.duration) ? element.duration : 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => { setPlaying(false); setTime(element.currentTime); };
    const onSeeked = () => setTime(element.currentTime);
    const onError = () => { setPlaying(false); setError('The recording audio could not be loaded.'); };
    element.addEventListener('loadedmetadata', onMeta);
    element.addEventListener('play', onPlay);
    element.addEventListener('pause', onPause);
    element.addEventListener('ended', onPause);
    element.addEventListener('seeked', onSeeked);
    element.addEventListener('error', onError);
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
      for (const [name, listener] of [['loadedmetadata', onMeta], ['play', onPlay], ['pause', onPause], ['ended', onPause], ['seeked', onSeeked], ['error', onError]] as const) {
        element.removeEventListener(name, listener);
      }
    };
  }, [src]);

  // Media timeupdate fires only a few times a second; follow the clock per frame while playing.
  React.useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => { if (audio.current) setTime(audio.current.currentTime); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  React.useEffect(() => () => { void graph.current?.context.close().catch(() => {}); }, []);

  // Stable controls: transcript lines are memoized and re-render only when their own state changes.
  const latest = React.useRef({ src, duration, tracks });
  latest.current = { src, duration, tracks };
  const controls = React.useMemo(() => {
    const connect = () => {
      const element = audio.current;
      if (graph.current || !element || typeof AudioContext === 'undefined') return;
      const context = new AudioContext();
      const splitter = context.createChannelSplitter(2);
      context.createMediaElementSource(element).connect(splitter);
      const gains = { microphone: context.createGain(), desktop: context.createGain() };
      // Each side is mono; the destination plays it in both ears.
      splitter.connect(gains.microphone, 0);
      splitter.connect(gains.desktop, 1);
      for (const track of ['microphone', 'desktop'] as const) {
        gains[track].gain.value = latest.current.tracks[track] ? 1 : 0;
        gains[track].connect(context.destination);
      }
      graph.current = { context, gains };
    };
    const play = async () => {
      const element = audio.current;
      if (!element || !latest.current.src) return;
      connect();
      await graph.current?.context.resume();
      try { await element.play(); } catch (cause) { if ((cause as Error)?.name !== 'AbortError') setError('The recording audio could not be played.'); }
    };
    return {
      toggle() { if (audio.current?.paused) void play(); else audio.current?.pause(); },
      seek(seconds: number, start = false) {
        const element = audio.current;
        if (!element) return;
        element.currentTime = Math.max(0, Math.min(seconds, latest.current.duration || seconds));
        setTime(element.currentTime);
        if (start && element.paused) void play();
      },
      setRate(value: number) {
        setRateState(value);
        // load() on a new source resets playbackRate to the default rate.
        if (audio.current) { audio.current.defaultPlaybackRate = value; audio.current.playbackRate = value; }
      },
      setTrack(track: RecordingTrack, on: boolean) {
        setTracks(current => ({ ...current, [track]: on }));
        const gain = graph.current?.gains[track];
        if (gain) gain.gain.value = on ? 1 : 0;
      },
    };
  }, []);
  return { audio, time, duration, playing, rate, tracks, error, ...controls, canMixTracks: typeof AudioContext !== 'undefined' };
}
