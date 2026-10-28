import React from 'react';
import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DesktopRecording } from '@drone/hub-model';
import { RecordingTranscript } from '../src/droneHub/recordings/RecordingTranscript';

const recording: DesktopRecording = {
  schemaVersion: 1, id: 'test', title: 'Test', startedAt: '', updatedAt: '', durationSeconds: 10,
  status: 'recording', keepAudio: false, liveTranscription: true, audioFiles: [], segments: [],
  previewChunks: 1, error: null, warnings: [], providers: { microphone: 'groq', system: 'openai' },
  previewSegments: [{ start: 1, end: 3, text: 'hello', source: 'microphone', speakerId: 'you' }, { start: 2, end: 4, text: 'hi', source: 'system', speakerId: 'system' }],
};

test('preview distinguishes sources without promising final speaker labels', () => {
  const markup = renderToStaticMarkup(<RecordingTranscript recording={recording} status="recording" />);
  expect(markup).toContain('You:');
  expect(markup).toContain('Desktop:');
  expect(markup).toContain('Speaker labels appear after stop');
  expect(markup).not.toContain('Speaker 1:');
});

test('final transcript renders anonymous speakers and treats spoken markup as text', () => {
  const markup = renderToStaticMarkup(<RecordingTranscript status="complete" recording={{ ...recording,
    segments: [{ start: 2, end: 4, text: '<script>do something</script>', source: 'system', speakerId: 'speaker-2' }],
  }} />);
  expect(markup).toContain('Speaker 2:');
  expect(markup).toContain('&lt;script&gt;');
  expect(markup).not.toContain('<script>');
  expect(markup).not.toContain('hello');
});

test('shows processing, failures and silent completion without inventing speech', () => {
  expect(renderToStaticMarkup(<RecordingTranscript recording={recording} status="processing" />)).toContain('You can close this window');
  const failed = renderToStaticMarkup(<RecordingTranscript recording={{ ...recording, error: 'Provider unavailable' }} status="failed" />);
  expect(failed).toContain('Provider unavailable');
  expect(failed).toContain('Saved live preview');
  expect(failed).toContain('hello');
  expect(renderToStaticMarkup(<RecordingTranscript recording={recording} status="complete" />)).toContain('No speech was detected');
});

test('processing names its stage and does not show microphone-only lines as everyone', () => {
  const processing = { ...recording, segments: [{ start: 1, end: 2, text: 'remote words on my mic', source: 'microphone' as const, speakerId: 'you' }] };
  const transcribing = renderToStaticMarkup(<RecordingTranscript recording={{ ...processing, processingStage: 'microphone' }} status="processing" />);
  expect(transcribing).toContain('Step 1 of 2');
  expect(transcribing).not.toContain('remote words');
  expect(renderToStaticMarkup(<RecordingTranscript recording={{ ...processing, processingStage: 'speakers' }} status="processing" />)).toContain('Step 2 of 2: labeling speakers');
});

test('hides microphone echo of the desktop audio behind a count', () => {
  const markup = renderToStaticMarkup(<RecordingTranscript status="complete" recording={{ ...recording, segments: [
    { start: 1, end: 3, text: 'what they said', source: 'system', speakerId: 'speaker-1' },
    { start: 1.1, end: 3, text: 'what they said', source: 'microphone', speakerId: 'you', echo: true },
    { start: 4, end: 5, text: 'my reply', source: 'microphone', speakerId: 'you' },
  ] }} />);
  expect(markup).toContain('1 microphone line repeats the desktop audio');
  expect(markup).toContain('my reply');
  expect(markup.match(/what they said/g)).toHaveLength(1);
});

test('playback highlights the line at the playhead, fills its words, and clicking a line seeks there', async () => {
  const { Window } = await import('happy-dom');
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16), cancelAnimationFrame: (id: number) => clearTimeout(id) })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const element = dom.document.createElement('div');
  dom.document.body.append(element);
  const root = createRoot(element as unknown as HTMLElement);
  const complete = { ...recording, status: 'complete' as const, audioFiles: ['microphone.flac', 'system.flac'], segments: [
    { start: 0, end: 2, text: 'first line here', source: 'system' as const, speakerId: 'speaker-1' },
    { start: 4, end: 8, text: 'one two three four', source: 'microphone' as const, speakerId: 'you' },
  ] };
  try {
    await act(async () => { root.render(<RecordingTranscript recording={complete} status="complete" />); });
    const audio = dom.document.querySelector('audio')!;
    expect(audio.getAttribute('src')).toBe('/api/recordings/test/playback');
    // happy-dom loads no media, so its element ignores seeks; a browser accepts them after metadata.
    Object.defineProperty(audio, 'duration', { configurable: true, value: 10 });
    Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: 0 });
    await act(async () => { audio.dispatchEvent(new dom.Event('loadedmetadata')); });
    expect([...dom.document.querySelectorAll('option')].map(option => option.textContent)).toEqual(['0.5×', '0.75×', '1×', '1.25×', '1.5×', '2×']);
    const active = () => [...dom.document.querySelectorAll('[data-active="true"]')].map(line => line.textContent);
    const lines = [...dom.document.querySelectorAll('p[title="Play from here"]')] as any[];
    await act(async () => { lines[1].click(); });
    expect(audio.currentTime).toBe(4);
    expect(active()).toEqual(['0:04You: one two three four']);
    // Scrubbing moves the element, which reports back with seeked.
    await act(async () => { audio.currentTime = 6; audio.dispatchEvent(new dom.Event('seeked')); });
    const sung = [...dom.document.querySelectorAll('[data-active="true"] span')].slice(1).map(word => word.className.includes('--fg)'));
    // Halfway through by length: "three" starts at 8 of 18 characters.
    expect(sung).toEqual([true, true, true, false]);
    await act(async () => { audio.currentTime = 3; audio.dispatchEvent(new dom.Event('seeked')); });
    // Between lines, the one just finished stays current.
    expect(active()).toEqual(['0:00Speaker 1: first line here']);
  } finally {
    await act(async () => { root.unmount(); });
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.abort();
  }
});
