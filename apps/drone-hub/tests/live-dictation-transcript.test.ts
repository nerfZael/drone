import { describe, expect, test } from 'bun:test';
import { LiveDictationTranscript } from '../src/droneHub/chat/live-dictation-transcript';

/** Applies the transcript to a composer the way the provider does, and returns the composer's new content. */
function apply(transcript: LiveDictationTranscript, content: string): string {
  const next = transcript.write(content);
  if (!next) return content;
  transcript.committed(next.written);
  return next.content;
}

describe('LiveDictationTranscript', () => {
  test('streams words into an empty composer and replaces them with the final text', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    let composer = '';
    transcript.delta('1', ' Please');
    composer = apply(transcript, composer);
    expect(composer).toBe('Please');
    transcript.delta('1', ' open setings');
    composer = apply(transcript, composer);
    expect(composer).toBe('Please open setings');
    transcript.completed('1', 'Please open settings.');
    composer = apply(transcript, composer);
    expect(composer).toBe('Please open settings.');
  });

  test('keeps phrases apart and puts dictation on a new line after typed text', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.completed('1', 'First phrase.');
    transcript.delta('2', ' Second');
    expect(apply(transcript, 'Typed note')).toBe('Typed note\nFirst phrase. Second');
  });

  test('an edit to dictated text is kept, and new speech continues after it', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.completed('1', 'Fix the bug.');
    let composer = apply(transcript, '');
    composer = 'Fix the login bug.';
    transcript.delta('2', ' Then test it');
    composer = apply(transcript, composer);
    expect(composer).toBe('Fix the login bug.\nThen test it');
  });

  test('after a send, the words of a phrase still arriving start the next message', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.completed('1', 'Send this.');
    transcript.delta('2', ' And');
    expect(apply(transcript, '')).toBe('Send this. And');
    expect(transcript.hasOpenItems()).toBe(true);
    // The composer was sent and cleared.
    transcript.restartSegment('a');
    expect(transcript.hasOpenItems()).toBe(true);
    transcript.delta('2', ' then this');
    expect(apply(transcript, '')).toBe('then this');
  });

  test('removes only what it wrote', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.delta('1', ' scratch that');
    const composer = apply(transcript, 'Keep me');
    expect(transcript.removeWritten(composer)).toBe('Keep me');
    expect(transcript.removeWritten('Keep me, edited')).toBeNull();
  });

  test('text spoken before any composer was available goes to the first one', () => {
    const transcript = new LiveDictationTranscript();
    transcript.delta('1', ' early words');
    expect(transcript.current.targetId).toBeNull();
    transcript.retarget('b');
    expect(apply(transcript, '')).toBe('early words');
  });

  test('a message does not start with the punctuation that closed the previous one', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.delta('1', ' Check the mode');
    apply(transcript, '');
    transcript.restartSegment('b');
    transcript.delta('1', '.');
    transcript.delta('1', ' Then send it');
    expect(apply(transcript, '')).toBe('Then send it');
  });

  test('joins a phrase still streaming and the next one with a single space', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.delta('1', ' open the settings ');
    transcript.delta('2', ' Page and check');
    expect(apply(transcript, '')).toBe('open the settings Page and check');
  });

  test('discarding drops the current text and the rest of its phrase, then takes new speech', () => {
    const transcript = new LiveDictationTranscript();
    transcript.retarget('a');
    transcript.delta('1', ' scratch');
    const composer = apply(transcript, 'Typed');
    expect(transcript.removeWritten(composer)).toBe('Typed');
    transcript.discardSegment();
    transcript.delta('1', ' that');
    transcript.completed('1', 'scratch that');
    expect(transcript.text()).toBe('');
    transcript.delta('2', ' Keep this');
    expect(apply(transcript, 'Typed')).toBe('Typed\nKeep this');
  });
});
