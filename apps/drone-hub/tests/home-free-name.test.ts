import { afterEach, expect, test } from 'bun:test';
import { freeNameInFolder } from '../src/droneHub/homes/home-attachments';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('a file saved into a folder never takes the name of one already there', async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    return Response.json({ ok: true, entries: [{ name: 'pasted-text.txt' }, { name: 'pasted-text-2.txt' }, { name: 'shot.png' }] });
  }) as typeof fetch;
  expect(await freeNameInFolder('host:issue-home-3', '/homes/3', 'pasted-text.txt')).toBe('pasted-text-3.txt');
  expect(await freeNameInFolder('host:issue-home-3', '/homes/3', 'notes.md')).toBe('notes.md');
  expect(await freeNameInFolder('host:issue-home-3', '/homes/3', 'shot.png')).toBe('shot-2.png');
  expect(asked[0]).toContain('/api/drones/host%3Aissue-home-3/fs/list?path=%2Fhomes%2F3');
  // A folder that cannot be listed (not made yet) holds nothing.
  globalThis.fetch = (async () => Response.json({ ok: false, error: 'not found' }, { status: 404 })) as typeof fetch;
  expect(await freeNameInFolder('host:issue-home-4', '/homes/4', 'notes.md')).toBe('notes.md');
});
