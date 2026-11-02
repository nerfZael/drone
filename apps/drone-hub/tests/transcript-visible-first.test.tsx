import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { AgentChatTranscript, INITIAL_TRANSCRIPT_ITEMS, type AgentChatTranscriptItem } from '../src/droneHub/chat/AgentChatTranscript';
import { ChatSurface, adaptExternalAgentChatSurface } from '../src/droneHub/chat';

const originals = new Map<string, PropertyDescriptor | undefined>();
let dom: Window;
beforeEach(() => {
  dom = new Window({ url: 'http://localhost' });
  for (const [key, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
});
afterEach(() => {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});

const items = (count: number): AgentChatTranscriptItem[] => Array.from({ length: count }, (_, index) => ({
  key: `m${index}`,
  kind: 'message' as const,
  content: <div data-test-item={index}>message {index}</div>,
}));
const rendered = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-test-item]')].map((element) => Number(element.getAttribute('data-test-item')));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

test('a chat opens with its newest items, and the rest follow right after', async () => {
  const container = document.createElement('div') as unknown as HTMLElement;
  document.body.appendChild(container as never);
  const root = createRoot(container);
  const view = (key: string, list: AgentChatTranscriptItem[]) => (
    <ChatSurface adapter={adaptExternalAgentChatSurface()}>
      <AgentChatTranscript windowKey={key} items={list} hasContent loading={false} emptyState={null} />
    </ChatSurface>
  );
  act(() => root.render(view('chat-a', items(30))));
  const first = rendered(container);
  expect(first).toHaveLength(INITIAL_TRANSCRIPT_ITEMS);
  expect(first[first.length - 1]).toBe(29);
  await settle();
  expect(rendered(container)).toHaveLength(30);

  // Another chat starts again from its newest items.
  act(() => root.render(view('chat-b', items(25))));
  expect(rendered(container)).toHaveLength(INITIAL_TRANSCRIPT_ITEMS);
  await settle();
  expect(rendered(container)).toHaveLength(25);

  // New messages in the same chat render at once.
  act(() => root.render(view('chat-b', items(26))));
  expect(rendered(container)).toHaveLength(26);
  act(() => root.unmount());
});
