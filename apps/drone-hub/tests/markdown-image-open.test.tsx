import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { expect, test } from 'bun:test';
import { MarkdownMessage } from '../../../packages/assistant-markdown/src/MarkdownMessage';

test('a clicked Markdown image opens in the viewer; one inside a link stays a link', async () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const opened: Array<{ src: string; alt: string; written: string }> = [];
  const element = dom.document.createElement('div') as unknown as HTMLElement;
  dom.document.body.appendChild(element as any);
  const root = createRoot(element);
  try {
    await act(async () => {
      root.render(
        <MarkdownMessage
          text={'![Effect controls](shots/fx%20off.png)\n\n[![logo](logo.png)](https://example.com)'}
          resolveImageSrc={(src) => `/media?path=${encodeURIComponent(src)}`}
          onOpenImage={({ src, alt, written }) => opened.push({ src, alt, written })}
        />,
      );
    });
    const images = element.querySelectorAll('img');
    expect(images.length).toBe(2);
    expect((images[0] as HTMLImageElement).style.cursor).toBe('zoom-in');
    await act(async () => {
      (images[0] as HTMLElement).click();
      (images[1] as HTMLElement).click();
    });
    expect(opened).toEqual([{ src: '/media?path=shots%2Ffx%2520off.png', alt: 'Effect controls', written: 'shots/fx%20off.png' }]);
    // By keyboard too: it can be focused and opened with Enter.
    expect((images[0] as HTMLElement).getAttribute('tabindex')).toBe('0');
    await act(async () => {
      (images[0] as HTMLElement).dispatchEvent(new (dom as any).KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(opened.length).toBe(2);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as any)[key];
    }
  }
});
