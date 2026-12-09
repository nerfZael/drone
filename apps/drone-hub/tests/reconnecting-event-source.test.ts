import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { ReconnectingEventSource } from '../src/reconnecting-event-source';

class FakeEventSource extends EventTarget {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { super(); FakeEventSource.instances.push(this); }
  close() { this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.(); }
  fail(readyState: number) { this.readyState = readyState; this.onerror?.(); }
}
const instances = FakeEventSource.instances;

beforeEach(() => {
  instances.length = 0;
  (globalThis as any).window = { EventSource: FakeEventSource };
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as any).window;
});

test('reopens with its listeners after the Hub proxy answers with an HTTP error', () => {
  const stream = new ReconnectingEventSource('/api/events');
  let received = 0;
  let errors = 0;
  stream.addEventListener('connected', () => { received++; });
  stream.onerror = () => { errors++; };
  instances[0].open();

  instances[0].fail(0); // Dropped: the browser retries this one itself.
  jest.advanceTimersByTime(60_000);
  expect(instances).toHaveLength(1);

  instances[0].fail(2);
  jest.advanceTimersByTime(1_000);
  expect(instances).toHaveLength(2);
  instances[1].fail(2); // Still down: waits longer.
  jest.advanceTimersByTime(1_000);
  expect(instances).toHaveLength(2);
  jest.advanceTimersByTime(1_000);
  expect(instances).toHaveLength(3);
  expect(errors).toBe(3);

  instances[2].open();
  instances[2].dispatchEvent(new Event('connected'));
  expect(received).toBe(1);
  expect(instances[2].url).toBe('/api/events');
  instances[2].fail(2); // A successful connection starts the delays over.
  jest.advanceTimersByTime(1_000);
  expect(instances).toHaveLength(4);
  stream.close();
});

test('closing cancels a pending reopen', () => {
  const stream = new ReconnectingEventSource('/api/events');
  instances[0].fail(2);
  stream.close();
  jest.advanceTimersByTime(60_000);
  expect(instances).toHaveLength(1);
});
