import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { expect, test } from 'bun:test';
import { mockModuleForFile } from './support/mock-module-for-file';
import { CompanionMirrorProvider } from '../src/droneHub/companion/CompanionMirrorContext';
import { CompanionMirrorSettings } from '../src/droneHub/companion/CompanionMirrorSettings';
import { CompanionMirrorOverlay, clampMirrorPosition } from '../src/droneHub/companion/CompanionMirrorOverlay';

await mockModuleForFile(import.meta.url, '../src/droneHub/chat/ChatMessageBody', (real) => ({ ...real, ChatMessageBody: ({ text }: { text: string }) => <div>{text}</div> }));

test('desktop mirrors proposals, routes clicks, synchronizes auto-approve, and keeps disconnected controls disabled', async () => {
  const dom = new Window({ url: 'http://localhost' });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const set = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  let socket!: FakeSocket;
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onclose?: () => void;
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    sent: any[] = [];
    constructor() { socket = this; }
    send(value: string) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.onclose?.(); }
    receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  }
  set('window', dom); set('document', dom.document); set('navigator', dom.navigator);
  set('HTMLElement', dom.HTMLElement); set('Element', dom.Element); set('Node', dom.Node);
  set('MutationObserver', dom.MutationObserver); set('getComputedStyle', dom.getComputedStyle.bind(dom));
  set('WebSocket', FakeSocket); set('IS_REACT_ACT_ENVIRONMENT', true);
  const writes: any[] = [];
  let finishAutoApprove: (() => void) | undefined;
  set('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') writes.push({ url, body: JSON.parse(String(init.body)) });
    if (init?.method === 'PUT' && url.endsWith('/auto-approve')) await new Promise<void>((resolve) => { finishAutoApprove = resolve; });
    return Response.json({ enabled: init?.method === 'PUT' ? JSON.parse(String(init.body)).enabled : false });
  });
  const element = dom.document.createElement('div'); dom.document.body.append(element);
  const root = createRoot(element as unknown as HTMLElement);
  const session = {
    deviceId: 'phone', deviceName: 'My phone', sessionId: 'session', connected: true, pending: false,
    status: 'completed', liveStatus: 'listening', captions: 'You: create a group', reply: 'Ready to apply', error: '',
    proposal: { version: 1, title: 'Review group', operations: [{ id: 'one', type: 'create_group', name: 'Review' }] },
    proposalRevision: 4, proposalExecuting: false, proposalExecution: null, proposalDefaultRepoPath: '/repo', lastExecution: null,
  };
  const button = (label: string) => [...element.querySelectorAll('button')].find((node) => node.textContent?.trim() === label)!;
  const expand = async () => { const chip = element.querySelector('button[aria-expanded="false"]') as HTMLButtonElement | null; if (chip) await act(async () => chip.click()); };
  try {
    await act(async () => root.render(<CompanionMirrorProvider><CompanionMirrorSettings /><CompanionMirrorOverlay /></CompanionMirrorProvider>));
    expect(element.querySelector('input')!.disabled).toBe(true);
    await act(async () => {
      socket.onopen?.();
      socket.receive({ type: 'mirror_state', enabled: true, sessions: [session] });
      socket.receive({ type: 'mirror_auto_approve', enabled: false });
    });
    expect(socket.sent[0]).toEqual({ type: 'mirror_subscribe' });
    expect(element.textContent).toContain('Live on My phone · Proposal waiting');
    expect(element.textContent).not.toContain('Review group'); // Collapsed to the chip.
    await expand();
    expect(element.textContent).toContain('Review group');
    await act(async () => { button('Apply proposal').click(); button('Apply proposal').click(); });
    const commands = socket.sent.filter((message) => message.type === 'mirror_command');
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ deviceId: 'phone', sessionId: 'session', proposalRevision: 4, action: 'approve' });
    await act(async () => { socket.receive({ type: 'mirror_result', requestId: commands[0].requestId, ok: false, error: 'Proposal changed' }); });
    expect(element.textContent).toContain('Proposal changed');
    await act(async () => { socket.receive({ type: 'mirror_auto_approve', enabled: true }); });
    expect([...element.querySelectorAll('input')][1]!.checked).toBe(true);
    await act(async () => { [...element.querySelectorAll('input')][1]!.click(); });
    await act(async () => { socket.receive({ type: 'mirror_auto_approve', enabled: false }); });
    await act(async () => { finishAutoApprove!(); });
    expect([...element.querySelectorAll('input')][1]!.checked).toBe(false);
    expect([...element.querySelectorAll('input')][1]!.disabled).toBe(false);
    const sentBeforeHide = socket.sent.length;
    await act(async () => { (element.querySelector('[aria-label="Hide Companion mirror"]') as HTMLButtonElement).click(); });
    expect(socket.sent).toHaveLength(sentBeforeHide); // Hiding sends no stop or voice command.
    // A waiting proposal keeps the chip visible even when hidden.
    expect(element.textContent).toContain('Live on My phone · Proposal waiting');
    await expand();
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [{ ...session, connected: false }] }); });
    expect(button('Apply proposal').disabled).toBe(true);
    expect(button('Discard').disabled).toBe(true);
    expect([...element.querySelectorAll('input')][1]!.disabled).toBe(true);
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [session] }); });
    expect(button('Apply proposal').disabled).toBe(false);
    await act(async () => { element.querySelector('input')!.click(); });
    expect(writes.at(-1)).toEqual({ url: '/api/settings/companion/mirror', body: { enabled: false } });
    const extended = { ...session, voiceControls: true, muted: false, screenMarkdown: 'Display on both devices',
      proposals: [{ targetId: 'second', title: 'Second proposal', status: 'draft' }], selectedProposalId: 'first',
      history: [{ proposal: session.proposal, execution: { ok: true, operations: [] }, defaultRepoPath: '/repo' }],
      activity: [{ callId: 'read', label: 'Read workspace', status: 'completed' }] };
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [extended] }); });
    await expand();
    expect(element.textContent).toContain('Display on both devices');
    expect(element.textContent).toContain('Execution history (1)');
    expect(element.textContent).toContain('Read workspace');
    for (const [label, action, targetId] of [
      ['Mute microphone', 'mute'], ['Pause voice', 'pause'], ['End voice', 'end_voice'], ['Pause', 'pause'], ['End', 'end_voice'],
      ['Second proposal · draft', 'select_proposal', 'second'],
    ]) {
      await act(async () => button(label!).click());
      const command = socket.sent.at(-1);
      expect(command).toMatchObject({ action, ...(targetId ? { targetId } : {}) });
      await act(async () => { socket.receive({ type: 'mirror_result', requestId: command.requestId, ok: true }); });
    }
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [{ ...extended, connected: false }] }); });
    expect(button('Mute microphone').disabled).toBe(true);
    expect(button('Pause voice').disabled).toBe(true);
    expect(button('Second proposal · draft').disabled).toBe(true);

    const normal = { ...session, liveStatus: 'idle', status: 'recording', voiceControls: false, recordingPaused: true };
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [normal] }); });
    await expand();
    expect(element.textContent).toContain('Companion on My phone');
    expect(element.textContent).toContain('Recording paused on phone');
    expect(element.querySelector('[aria-label="Phone voice controls"]')).toBeNull();
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [{ ...normal, status: 'completed' }] }); });
    expect(element.textContent).toContain('Ready to apply');
    expect(button('Apply proposal').disabled).toBe(false);

  } finally {
    await act(async () => root.unmount()); await dom.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as any)[key];
    }
  }
});

test('the mirror chip stays on screen, remembers where it was dragged, and stays hidden for that phone session', async () => {
  expect(clampMirrorPosition({ left: -40, top: 900 }, 300, 40, { width: 1000, height: 800 })).toEqual({ left: 8, top: 752 });
  expect(clampMirrorPosition({ left: 500, top: 100 }, 300, 40, { width: 1000, height: 800 })).toEqual({ left: 500, top: 100 });
  expect(clampMirrorPosition({ left: 500, top: 100 }, 1200, 40, { width: 1000, height: 800 })).toEqual({ left: 8, top: 100 });

  const dom = new Window({ url: 'http://localhost', width: 1000, height: 800 });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const set = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  let socket!: { receive(value: unknown): void; onopen?: () => void };
  class FakeSocket {
    static OPEN = 1; readyState = 1; sent: any[] = [];
    onopen?: () => void; onclose?: () => void; onerror?: () => void; onmessage?: (event: { data: string }) => void;
    constructor() { socket = this; }
    send(value: string) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.onclose?.(); }
    receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  }
  set('window', dom); set('document', dom.document); set('navigator', dom.navigator);
  set('HTMLElement', dom.HTMLElement); set('Element', dom.Element); set('Node', dom.Node);
  set('MutationObserver', dom.MutationObserver); set('getComputedStyle', dom.getComputedStyle.bind(dom));
  set('WebSocket', FakeSocket); set('IS_REACT_ACT_ENVIRONMENT', true);
  set('fetch', async () => Response.json({ enabled: false }));
  const session = { deviceId: 'phone', deviceName: 'zfold-7', sessionId: 'one', connected: true, pending: false,
    status: 'completed', liveStatus: 'paused', voiceControls: true, proposal: null, proposalRevision: 1 };
  const mount = async () => {
    const element = dom.document.createElement('div'); dom.document.body.append(element);
    const root = createRoot(element as unknown as HTMLElement);
    await act(async () => root.render(<CompanionMirrorProvider><CompanionMirrorOverlay /></CompanionMirrorProvider>));
    await act(async () => { socket.onopen?.(); socket.receive({ type: 'mirror_state', enabled: true, sessions: [session] }); });
    return { element, root };
  };
  try {
    let { element, root } = await mount();
    expect(element.textContent).toContain('Paused on zfold-7');
    const dock = element.firstElementChild as HTMLElement;
    const grip = element.querySelector('[aria-label="Move Companion mirror"]') as HTMLElement;
    const pointer = (type: string, x: number, y: number) => grip.dispatchEvent(new dom.PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }) as unknown as Event);
    await act(async () => { pointer('pointerdown', 10, 10); pointer('pointermove', 210, 310); pointer('pointerup', 210, 310); });
    expect(dock.style.top).toBe('300px');
    expect(JSON.parse(dom.localStorage.getItem('drone.companionMirror.position')!)).toEqual({ left: 200, top: 300 });

    await act(async () => { (element.querySelector('[aria-label="Hide Companion mirror"]') as HTMLButtonElement).click(); });
    expect(element.textContent).toBe('');
    await act(async () => root.unmount()); element.remove();
    ({ element, root } = await mount()); // Reloaded: still hidden, and the position is kept.
    expect(element.textContent).toBe('');
    await act(async () => { socket.receive({ type: 'mirror_state', enabled: true, sessions: [{ ...session, sessionId: 'two' }] }); });
    expect(element.textContent).toContain('Paused on zfold-7');
    expect((element.firstElementChild as HTMLElement).style.top).toBe('300px');
    expect(JSON.parse(dom.localStorage.getItem('drone.companionMirror.hidden')!)).toEqual([]); // The ended session is forgotten.
    await act(async () => root.unmount());
  } finally {
    await dom.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as any)[key];
    }
  }
});
