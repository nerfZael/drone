import './support/dom-during-imports-begin';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { Window } from 'happy-dom';
import { expect, test } from 'bun:test';
import { ActiveComposerProvider } from '../src/droneHub/chat/ActiveComposerContext';
import { CommentComposer } from '../src/droneHub/changeRequests/ChangeRequestComments';
import { TopicsContext } from '../src/droneHub/topics/TopicsContext';
import type { DroneSummary } from '../src/droneHub/types';
import './support/dom-during-imports-end';

test('a comment is written in the chat composer: @ offers chats, picking one inserts a mention link, Enter sends', async () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals: Record<string, unknown> = { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0), cancelAnimationFrame: (id: number) => clearTimeout(id) };
  for (const name of ['HTMLElement', 'Element', 'Node', 'HTMLTextAreaElement', 'HTMLInputElement', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent', 'getComputedStyle', 'navigator', 'MutationObserver', 'ResizeObserver', 'DOMParser', 'localStorage', 'sessionStorage']) {
    if ((dom as any)[name] !== undefined) globals[name] = typeof (dom as any)[name] === 'function' && name === 'getComputedStyle' ? (dom as any)[name].bind(dom) : (dom as any)[name];
  }
  for (const [key, value] of Object.entries(globals)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  const sent: string[] = [];
  const droneById = {
    alpha: { id: 'alpha', name: 'alpha', chats: ['Editor', 'Planner'], chatIds: { Editor: 'chat-editor', Planner: 'chat-planner' } },
    beta: { id: 'beta', name: 'beta', chats: ['Researcher'], chatIds: { Researcher: 'chat-researcher' } },
  } as unknown as Record<string, DroneSummary>;
  try {
    await act(async () => {
      root.render(
        <TopicsContext.Provider value={{ droneById } as any}>
          <ActiveComposerProvider>
            <CommentComposer placeholder="Comment" home={null} onSubmit={async (body) => { sent.push(body); }} />
          </ActiveComposerProvider>
        </TopicsContext.Provider>,
      );
    });
    const composer = container.querySelector('[data-comment-composer]')!;
    // The chat composer, with its recording control.
    expect(composer.querySelector('.dh-chat-composer')).not.toBeNull();
    const textarea = composer.querySelector('textarea') as unknown as HTMLTextAreaElement;
    const typeInto = async (box: HTMLTextAreaElement, value: string) => {
      await act(async () => {
        box.focus();
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!;
        setter.call(box, value);
        box.setSelectionRange(value.length, value.length);
        box.dispatchEvent(new dom.Event('input', { bubbles: true }) as any);
        box.dispatchEvent(new dom.KeyboardEvent('keyup', { key: value.at(-1), bubbles: true }) as any);
      });
    };
    const type = async (value: string) => {
      await act(async () => {
        textarea.focus();
        // As a browser does it: the value set, then input (React's change), then the key coming up.
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')!.set!;
        setter.call(textarea, value);
        textarea.setSelectionRange(value.length, value.length);
        textarea.dispatchEvent(new dom.Event('input', { bubbles: true }) as any);
        textarea.dispatchEvent(new dom.KeyboardEvent('keyup', { key: value.at(-1), bubbles: true }) as any);
      });
    };
    const press = async (key: string) => {
      await act(async () => {
        textarea.dispatchEvent(new dom.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as any);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };
    await type('Over to @edi');
    const options = [...container.querySelectorAll('[data-mention-menu] [role="option"]')].map((option) => option.textContent);
    expect(options).toEqual(['Editoralpha']);
    await press('Enter');
    expect(textarea.value).toBe('Over to [@Editor](chat://chat-editor) ');
    await press('Enter');
    expect(sent).toEqual(['Over to [@Editor](chat://chat-editor)']);

    // A new comment's unsent text is kept, like a chat's draft, and comes back with its composer.
    const render = async (key: number) => {
      await act(async () => {
        root.render(
          <TopicsContext.Provider value={{ droneById } as any}>
            <ActiveComposerProvider>
              <CommentComposer key={key} placeholder="Comment" home={null} draftKey="issue:7" onSubmit={async () => {}} />
            </ActiveComposerProvider>
          </TopicsContext.Provider>,
        );
      });
    };
    await render(1);
    const kept = () => container.querySelector('[data-comment-composer] textarea') as unknown as HTMLTextAreaElement;
    await typeInto(kept(), 'Half a thought');
    expect(kept().value).toBe('Half a thought');
    await act(async () => root.render(<div />));
    await render(2);
    expect(kept().value).toBe('Half a thought');
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as any)[key];
    }
  }
});
