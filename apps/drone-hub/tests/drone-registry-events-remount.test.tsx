import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { expect, test } from 'bun:test';
import { subscribeDesktopEvents } from '../src/droneHub/app/desktop-events';
import { useDroneRegistryEvents } from '../src/droneHub/app/use-drone-hub-registry-data';

function drone(id: string, busy = false) {
  return { id, name: id, repoPath: '/repo', chats: ['default'], busy };
}

test('the drone list mounted again on a connected stream waits for a full snapshot, not a delta', async () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom, document: dom.document,
    IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const sources: FakeEventSource[] = [];
  class FakeEventSource extends dom.EventTarget {
    closed = false;
    onerror: (() => void) | null = null;
    constructor(_url: string) { super(); sources.push(this); }
    close() { this.closed = true; }
    send(type: string, data: unknown) {
      this.dispatchEvent(new dom.MessageEvent(type, { data: JSON.stringify(data) }));
    }
  }
  Object.defineProperty(dom, 'EventSource', { configurable: true, value: FakeEventSource });

  let latest: ReturnType<typeof useDroneRegistryEvents> | null = null;
  function Harness() {
    latest = useDroneRegistryEvents();
    return null;
  }
  // Workspaces and canvas topics stay subscribed while another device is shown.
  const unsubscribeOther = subscribeDesktopEvents({ handlers: { workspaces_changed: () => {} } });
  const element = dom.document.createElement('div');
  dom.document.body.append(element);
  let root = createRoot(element as unknown as HTMLElement);
  try {
    await act(async () => { root.render(<Harness />); });
    expect(sources).toHaveLength(1);
    await act(async () => {
      sources[0]!.send('connected', {});
      sources[0]!.send('registry_snapshot', { ok: true, drones: [drone('a'), drone('b'), drone('host')] });
    });
    expect(latest!.value?.drones.map((d) => d.id)).toEqual(['a', 'b', 'host']);

    // Showing another device unmounts the local view; coming back mounts it again.
    await act(async () => { root.unmount(); });
    expect(sources[0]!.closed).toBe(false);
    root = createRoot(element as unknown as HTMLElement);
    await act(async () => { root.render(<Harness />); });

    expect(sources[0]!.closed).toBe(true);
    expect(sources).toHaveLength(2);
    await act(async () => {
      sources[1]!.send('connected', {});
      sources[1]!.send('registry_delta', { ok: true, upserts: [drone('host', true)], removedIds: [], order: ['host'] });
    });
    expect(latest!.value).toBeNull();
    expect(latest!.connected).toBe(false);

    await act(async () => {
      sources[1]!.send('registry_snapshot', { ok: true, drones: [drone('a'), drone('b'), drone('host', true)] });
    });
    expect(latest!.value?.drones.map((d) => d.id)).toEqual(['a', 'b', 'host']);
    expect(latest!.connected).toBe(true);
  } finally {
    await act(async () => { root.unmount(); });
    unsubscribeOther();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as any)[key];
    }
  }
});
