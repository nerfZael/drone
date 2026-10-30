import { describe, expect, test } from 'bun:test';

import {
  ActiveComposerRegistry,
  type ActiveComposer,
} from '../src/droneHub/chat/ActiveComposerContext';

function composer(
  id: string,
  state: { eligible: boolean; readable?: boolean; content?: string },
): ActiveComposer {
  return {
    id,
    isEligible: () => state.eligible,
    isReadable: () => state.readable ?? state.eligible,
    appendTranscript: (text) => {
      state.content = `${state.content ?? ''}${text}`;
    },
    readSnapshot: () => ({
      targetId: id,
      path: '',
      content: state.content ?? '',
      revision: `revision:${state.content ?? ''}`,
      mode: 'edit',
    }),
    applyContent: (_baseRevision, content) => {
      state.content = content;
      return { ok: true, revision: `revision:${content}` };
    },
  };
}

describe('ActiveComposerRegistry', () => {
  test('ASAP sends follow the focused window and preserve the delivery mode', () => {
    const registry = new ActiveComposerRegistry();
    const sends: string[] = [];
    for (const id of ['main', 'floating']) {
      registry.register({
        ...composer(id, { eligible: true }),
        requiresExplicitFocus: id === 'floating',
        sendMessage: (mode) => { sends.push(`${id}:${mode}`); return true; },
      });
    }
    registry.focusWithin(() => 'floating');
    expect(registry.sendMessage('asap')).toBe(true);
    registry.focusDefault();
    expect(registry.sendMessage('asap')).toBe(true);
    expect(sends).toEqual(['floating:asap', 'main:asap']);

    // A loading floating chat must never send another chat's draft.
    registry.focusWithin(() => null);
    expect(registry.sendMessage('asap')).toBe(false);
    expect(sends).toHaveLength(2);
  });

  test('an empty focused composer does not fall through to another chat', () => {
    const registry = new ActiveComposerRegistry();
    let mainSends = 0;
    registry.register({
      ...composer('main', { eligible: true }),
      sendMessage: () => { mainSends++; return true; },
    });
    registry.register({
      ...composer('floating', { eligible: true }),
      requiresExplicitFocus: true,
      sendMessage: () => false,
    });
    registry.focusWithin(() => 'floating');
    expect(registry.sendMessage('asap')).toBe(false);
    expect(mainSends).toBe(0);
  });

  test('side chats never become fallback targets, even when the main composer is disabled', () => {
    const registry = new ActiveComposerRegistry();
    const main = { eligible: false, readable: true };
    registry.register(composer('main', main));
    registry.register({ ...composer('side', { eligible: true }), requiresExplicitFocus: true });
    expect(registry.ensureTargetId()).toBeNull();
    registry.focus('side');
    expect(registry.ensureTargetId()).toBe('side');
    registry.focus('main');
    expect(registry.ensureTargetId()).toBeNull();
    expect(registry.readActiveComposer().targetId).toBe('main');
    main.eligible = true;
    expect(registry.ensureTargetId()).toBe('main');
  });
  test('tracks focus and keeps transcript routing on the captured target', () => {
    const registry = new ActiveComposerRegistry();
    const firstState = { eligible: true, content: '' };
    const secondState = { eligible: true, content: '' };
    registry.register(composer('first', firstState));
    registry.register(composer('second', secondState));

    expect(registry.ensureTargetId()).toBe('first');
    registry.focus('second');
    expect(registry.getSnapshot()).toBe('second');
    expect(registry.appendTranscript('second', 'hello')).toBe(true);
    expect(secondState.content).toBe('hello');
    expect(firstState.content).toBe('');
  });

  test('falls back when the active composer becomes ineligible', () => {
    const registry = new ActiveComposerRegistry();
    const firstState = { eligible: true };
    const secondState = { eligible: true };
    registry.register(composer('first', firstState));
    registry.register(composer('second', secondState));
    registry.focus('second');

    secondState.eligible = false;
    expect(registry.ensureTargetId()).toBe('first');
    expect(registry.appendTranscript('second', 'ignored')).toBe(false);
  });

  test('rejects patches aimed at a stale composer target', () => {
    const registry = new ActiveComposerRegistry();
    const firstState = { eligible: true, content: 'one' };
    const secondState = { eligible: true, content: 'two' };
    registry.register(composer('first', firstState));
    registry.register(composer('second', secondState));
    registry.focus('second');

    expect(() => registry.applyComposer('first', 'revision:one', 'changed')).toThrow(
      'STALE_COMPOSER_TARGET',
    );
    expect(registry.applyComposer('second', 'revision:two', 'changed')).toEqual({
      ok: true,
      revision: 'revision:changed',
    });
    expect(registry.readActiveComposer().content).toBe('changed');
  });

  test('routes composer shortcuts to the active eligible composer', () => {
    const registry = new ActiveComposerRegistry();
    const actions: string[] = [];
    registry.register({
      ...composer('first', { eligible: true }),
      toggleVoiceRecording: () => {
        actions.push('first:record');
        return true;
      },
    });
    registry.register({
      ...composer('second', { eligible: true }),
      voiceRecordingStatus: () => 'recording',
      sendMessage: () => {
        actions.push('second:send');
        return true;
      },
      toggleVoiceRecording: () => {
        actions.push('second:record');
        return true;
      },
      toggleVoiceRecordingPause: () => {
        actions.push('second:pause');
        return true;
      },
      discardVoiceRecording: () => {
        actions.push('second:discard');
        return true;
      },
      clearComposer: () => {
        actions.push('second:clear');
        return true;
      },
    });
    registry.focus('second');

    expect(registry.sendMessage()).toBe(true);
    expect(registry.toggleVoiceRecording()).toBe(true);
    expect(registry.toggleVoiceRecordingPause()).toBe(true);
    expect(registry.discardVoiceRecording()).toBe(true);
    expect(registry.clearComposer()).toBe(true);
    expect(actions).toEqual([
      'second:send',
      'second:record',
      'second:pause',
      'second:discard',
      'second:clear',
    ]);
  });

  test('Q and S follow focus while W and E follow the recording even when its chat is hidden', () => {
    const registry = new ActiveComposerRegistry();
    const actions: string[] = [];
    const state = { eligible: true };
    let status: 'idle' | 'recording' | 'paused' = 'idle';
    registry.register({
      ...composer('recording-chat', state),
      voiceRecordingStatus: () => status,
      toggleVoiceRecording: () => { status = 'recording'; actions.push('recording-chat:q'); return true; },
      toggleVoiceRecordingPause: () => { status = status === 'paused' ? 'recording' : 'paused'; actions.push('recording-chat:w'); return true; },
      discardVoiceRecording: () => { status = 'idle'; actions.push('recording-chat:e'); return true; },
    });
    registry.register({
      ...composer('focused-chat', { eligible: true }),
      sendMessage: () => { actions.push('focused-chat:s'); return true; },
      toggleVoiceRecording: () => { actions.push('focused-chat:q'); return true; },
    });
    registry.focus('recording-chat');
    registry.toggleVoiceRecording();
    registry.focus('focused-chat');
    state.eligible = false;
    expect(registry.toggleVoiceRecordingPause()).toBe(true);
    expect(status).toBe('paused');
    expect(registry.toggleVoiceRecordingPause()).toBe(true);
    expect(status).toBe('recording');
    registry.sendMessage();
    registry.discardVoiceRecording();
    expect(registry.toggleVoiceRecordingPause()).toBe(false);
    expect(registry.discardVoiceRecording()).toBe(false);
    registry.toggleVoiceRecording();
    expect(registry.getSnapshot()).toBe('focused-chat');
    expect(actions).toEqual(['recording-chat:q', 'recording-chat:w', 'recording-chat:w', 'focused-chat:s', 'recording-chat:e', 'focused-chat:q']);
  });

  test('prefers a live recording over another chat still transcribing and forgets unmounted owners', () => {
    const registry = new ActiveComposerRegistry();
    const actions: string[] = [];
    registry.register({ ...composer('old', { eligible: true }), voiceRecordingStatus: () => 'transcribing', discardVoiceRecording: () => { actions.push('old'); return true; } });
    const unregister = registry.register({ ...composer('live', { eligible: false }), voiceRecordingStatus: () => 'recording', discardVoiceRecording: () => { actions.push('live'); return true; } });
    registry.focus('old');
    registry.discardVoiceRecording();
    unregister();
    registry.discardVoiceRecording();
    expect(actions).toEqual(['live', 'old']);
  });
  test('clone-and-send follows the recording owner through pause and transcription, not focus', () => {
    const registry = new ActiveComposerRegistry();
    const calls: string[] = [];
    let status: 'idle' | 'recording' | 'paused' | 'transcribing' = 'idle';
    registry.register({
      ...composer('recording', { eligible: false }),
      voiceRecordingStatus: () => status,
      sendRecordingInClonedChat: () => { calls.push('clone recording'); return true; },
    });
    registry.register({
      ...composer('focused', { eligible: true }),
      sendRecordingInClonedChat: () => { calls.push('wrong chat'); return true; },
    });
    registry.focus('focused');
    expect(registry.sendRecordingInClonedChat()).toBe(false);
    for (const next of ['recording', 'paused', 'transcribing'] as const) {
      status = next;
      expect(registry.sendRecordingInClonedChat()).toBe(true);
    }
    expect(calls).toEqual(['clone recording', 'clone recording', 'clone recording']);
  });

  test('live dictation takes the voice shortcuts while it runs and hears composers leave', () => {
    const registry = new ActiveComposerRegistry();
    const calls: string[] = [];
    registry.register({
      ...composer('main', { eligible: true }),
      toggleVoiceRecording: () => { calls.push('record'); return true; },
      sendMessage: (mode) => { calls.push(`send main ${mode}`); return true; },
    });
    registry.register({
      ...composer('other', { eligible: true }),
      sendMessage: (mode) => { calls.push(`send other ${mode}`); return true; },
    });
    registry.composerLeaving('main', () => null, false);
    registry.setVoiceShortcutOverride({
      toggleVoiceRecording: () => { calls.push('live stop'); return true; },
      sendMessage: (mode) => { calls.push(`live send ${mode}`); return true; },
      toggleVoiceRecordingPause: () => { calls.push('live pause'); return true; },
      discardVoiceRecording: () => { calls.push('live discard'); return true; },
      composerLeaving: (id, detach, keepsId) => { calls.push(`left ${id} ${keepsId}`); void detach()?.send('queue'); },
    });
    expect(registry.hasVoiceShortcutOverride()).toBe(true);
    registry.toggleVoiceRecording();
    registry.sendMessage('asap');
    registry.toggleVoiceRecordingPause();
    registry.discardVoiceRecording();
    registry.composerLeaving('main', () => ({
      key: 'main|', label: 'main', prompt: 'hi', payload: null,
      send: async (mode) => { calls.push(`old send ${mode}`); return true; },
    }), false);
    // A composer that is not the active one can still be sent, e.g. the one live dictation just left.
    expect(registry.sendComposer('other', 'queue')).toBe(true);
    expect(registry.sendComposer('missing', 'queue')).toBe(false);
    registry.setVoiceShortcutOverride(null);
    registry.toggleVoiceRecording();
    expect(calls).toEqual([
      'live stop', 'live send asap', 'live pause', 'live discard', 'left main false', 'old send queue',
      'send other queue', 'record',
    ]);
  });

  test('detaches and restores a composer by id, and reports who it sends to', () => {
    const registry = new ActiveComposerRegistry();
    const restored: string[] = [];
    registry.register({
      ...composer('canvas', { eligible: true }),
      sendKey: () => 'canvas|a,b',
      detachDraft: () => ({ key: 'canvas|a,b', label: '2 chats', prompt: 'later', payload: null, send: async () => true }),
      restoreDraft: (draft) => { restored.push(draft.prompt); return true; },
    });
    expect(registry.composerSendKey('canvas')).toBe('canvas|a,b');
    const draft = registry.detachComposer('canvas')!;
    expect(draft.prompt).toBe('later');
    expect(registry.restoreComposer('canvas', draft)).toBe(true);
    expect(restored).toEqual(['later']);
    expect(registry.composerSendKey('missing')).toBeNull();
    registry.register(composer('main', { eligible: true }));
    registry.focus('main');
    expect(registry.focusComposerBySendKey('canvas|a,b')).toBe(true);
    expect(registry.ensureTargetId()).toBe('canvas');
    expect(registry.focusComposerBySendKey('nobody')).toBe(false);
    expect(registry.detachComposer('missing')).toBeNull();
  });

  test('a followed composer stays the target as its id changes', () => {
    const registry = new ActiveComposerRegistry();
    registry.register(composer('main', { eligible: true }));
    let canvasId: string | null | undefined = 'canvas:a';
    registry.register({ ...composer('canvas:a', { eligible: true }), requiresExplicitFocus: true });
    registry.focusWithin(() => canvasId);
    expect(registry.ensureTargetId()).toBe('canvas:a');
    canvasId = 'canvas:b';
    registry.register({ ...composer('canvas:b', { eligible: true }), requiresExplicitFocus: true });
    expect(registry.ensureTargetId()).toBe('canvas:b');
    canvasId = undefined;
    expect(registry.ensureTargetId()).toBe('main');
  });

});
