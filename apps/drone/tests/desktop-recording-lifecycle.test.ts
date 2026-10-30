import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { installDesktopRecordings, captureArgs } from '../desktop/hub-desktop-recordings.cjs';

let root: string;
const originalPath = process.env.PATH;
const originalFetch = globalThis.fetch;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'capture-lifecycle-'));
  process.env.PATH = `${root}:${originalPath}`;
  await fs.mkdir(path.join(root, 'microphone'));
  await fs.mkdir(path.join(root, 'system'));
  const pactl = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
if (args === 'list short sources') {
  const loaded = fs.existsSync('${root}/echo-cancel-loaded') ? fs.readFileSync('${root}/echo-cancel-loaded', 'utf8') : '';
  console.log('1\\tphysical-mic\\tPipeWire' + (loaded ? '\\n2\\t' + loaded + '\\tPipeWire' : ''));
} else console.log(args === 'get-default-source' ? 'physical-mic' : args === 'get-default-sink' ? 'speakers' : JSON.stringify([{name:'physical-mic', mute:false}, {name:'speakers.monitor'}]));
`;
  // Exits at once, like a machine without PipeWire, unless a test replaces it.
  await fs.writeFile(path.join(root, 'pw-cli'), '#!/usr/bin/env node\nprocess.exit(1);', { mode: 0o700 });
  await fs.writeFile(path.join(root, 'pactl'), pactl, { mode: 0o700 });
  await fs.writeFile(path.join(root, 'ffprobe'), '#!/usr/bin/env node\nconsole.log("ffprobe fake");', { mode: 0o700 });
  await fs.writeFile(path.join(root, 'ffmpeg'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('-version')) { console.log('ffmpeg fake'); process.exit(0); }
fs.writeFileSync('ffmpeg-args', JSON.stringify(process.argv.slice(2)));
for (const source of ['microphone','system']) fs.writeFileSync(source + '/000000.flac', 'audio');
function finish() {
  for (const source of ['microphone','system']) fs.writeFileSync(source + '.csv', '000000.flac,0.000000,1.000000\\n');
  fs.writeFileSync('stopped', 'yes');
  process.exit(0);
}
process.stdin.on('data', finish);
process.on('SIGTERM', finish);
process.stdin.resume();
`, { mode: 0o700 });
});
afterEach(async () => { process.env.PATH = originalPath; globalThis.fetch = originalFetch; await fs.rm(root, { recursive: true, force: true }); });

test('only the owner main frame can start; duplicate starts fail; stop finalizes both sources', async () => {
  let handler: any;
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  const requests: string[] = [];
  globalThis.fetch = (async (url, init) => {
    requests.push(String(url));
    if (String(url).endsWith('/create')) return Response.json({ ok: true, recording: { id: 'test-recording' }, directory: root });
    if (String(url).endsWith('/finish')) expect(JSON.parse(String(init!.body)).durationSeconds).toBeGreaterThanOrEqual(0);
    return Response.json({ ok: true });
  }) as typeof fetch;
  const runtime = installDesktopRecordings({ ipcMain: { handle: (_name: string, fn: any) => { handler = fn; } }, getWindow: () => owner, getConnection: () => ({ apiUrl: 'http://local', apiToken: 'test' }) });
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame };
  expect(() => handler({ ...event, senderFrame: {} }, 'start')).toThrow('main Drone Hub window');
  const starting = handler(event, 'start', {});
  await expect(handler(event, 'start', {})).rejects.toThrow('already active');
  try {
    await starting;
    expect(runtime.status().id).toBe('test-recording');
    expect(runtime.status().microphone).toBe('physical-mic');
    await handler(event, 'stop');
    expect(runtime.status().id).toBeNull();
    expect(await fs.readFile(path.join(root, 'stopped'), 'utf8')).toBe('yes');
    expect(requests.some(url => url.endsWith('/test-recording/finish'))).toBe(true);
  } finally { await runtime.close(); }
});

test('keeps recording while the Hub is down, and hands the stop over once it is back', async () => {
  let handler: any;
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  let hub: 'up' | 'down' | 'rejects' = 'up';
  const finished: string[] = [];
  globalThis.fetch = (async (url) => {
    if (hub === 'down') throw new TypeError('fetch failed');
    if (String(url).endsWith('/create')) return Response.json({ ok: true, recording: { id: 'outage' }, directory: root });
    if (hub === 'rejects') return Response.json({ ok: false, error: 'Recording is no longer active.' }, { status: 400 });
    if (String(url).endsWith('/finish')) finished.push(String(url));
    return Response.json({ ok: true });
  }) as typeof fetch;
  const runtime = installDesktopRecordings({ ipcMain: { handle: (_name: string, fn: any) => { handler = fn; } }, getWindow: () => owner,
    getConnection: () => ({ apiUrl: 'http://local', apiToken: 'test' }), heartbeatMs: 20, finishRetryMs: 20 });
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  };
  try {
    await handler(event, 'start', {});
    hub = 'down';
    await until(() => runtime.status().error.includes('Still recording'));
    expect(runtime.status().id).toBe('outage');
    hub = 'up';
    await until(() => runtime.status().error === '');
    // A Hub that answers that the recording is over is not an outage.
    hub = 'rejects';
    await until(() => runtime.status().error.startsWith('Recording connection interrupted.'));
    hub = 'down';
    await handler(event, 'stop');
    expect(await fs.readFile(path.join(root, 'stopped'), 'utf8')).toBe('yes');
    expect(runtime.status().error).toContain('Audio is saved');
    hub = 'up';
    await until(() => finished.length === 1);
    await until(() => runtime.status().error === '');
  } finally { await runtime.close(); }
});

test('records an echo-cancelled microphone while PipeWire provides it, and unloads it on stop', async () => {
  // Registers the requested source while its stdin is open, as pw-cli keeps a loaded module.
  await fs.writeFile(path.join(root, 'pw-cli'), `#!/usr/bin/env node
const fs = require('node:fs');
let input = '';
process.stdin.on('data', chunk => {
  input += chunk;
  const name = /source\\.props=\\{ node\\.name=(\\S+)/.exec(input);
  if (name) fs.writeFileSync('${root}/echo-cancel-loaded', name[1]);
});
process.stdin.on('end', () => { fs.rmSync('${root}/echo-cancel-loaded'); fs.writeFileSync('${root}/echo-cancel-unloaded', input); process.exit(0); });
`, { mode: 0o700 });
  let handler: any;
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  globalThis.fetch = (async url => String(url).endsWith('/create')
    ? Response.json({ ok: true, recording: { id: 'test-recording' }, directory: root }) : Response.json({ ok: true })) as typeof fetch;
  const runtime = installDesktopRecordings({ ipcMain: { handle: (_name: string, fn: any) => { handler = fn; } }, getWindow: () => owner, getConnection: () => ({ apiUrl: 'http://local', apiToken: 'test' }) });
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame };
  try {
    await handler(event, 'start', {});
    expect(runtime.status().echoCancelled).toBe(true);
    const source = await fs.readFile(path.join(root, 'echo-cancel-loaded'), 'utf8');
    const args: string[] = JSON.parse(await fs.readFile(path.join(root, 'ffmpeg-args'), 'utf8'));
    expect(args.filter(arg => arg === '-i')).toHaveLength(3);
    expect(args).toContain(source);
    expect(args).toContain('echo-cancelled.csv');
    await handler(event, 'stop');
    for (let attempt = 0; attempt < 40 && !await fs.stat(path.join(root, 'echo-cancel-unloaded')).catch(() => null); attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    const command = await fs.readFile(path.join(root, 'echo-cancel-unloaded'), 'utf8');
    expect(command).toContain('monitor.mode=true');
    expect(command).toContain('target.object=speakers');
    expect(command).toContain('target.object=physical-mic');
  } finally { await runtime.close(); }
});

test('records without echo cancellation when PipeWire cannot load it', async () => {
  // Like pw-cli without the WebRTC plugin: reports the failure and stays open.
  await fs.writeFile(path.join(root, 'pw-cli'), `#!/usr/bin/env node
process.stdin.once('data', () => process.stdout.write('Error: "Could not load module"\\n'));
process.stdin.on('end', () => { require('node:fs').writeFileSync('${root}/echo-cancel-unloaded', 'yes'); process.exit(0); });
`, { mode: 0o700 });
  let handler: any;
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  globalThis.fetch = (async url => String(url).endsWith('/create')
    ? Response.json({ ok: true, recording: { id: 'test-recording' }, directory: root }) : Response.json({ ok: true })) as typeof fetch;
  const runtime = installDesktopRecordings({ ipcMain: { handle: (_name: string, fn: any) => { handler = fn; } }, getWindow: () => owner, getConnection: () => ({ apiUrl: 'http://local', apiToken: 'test' }) });
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame };
  try {
    const started = Date.now();
    await handler(event, 'start', {});
    expect(Date.now() - started).toBeLessThan(2000);
    expect(runtime.status().echoCancelled).toBe(false);
    for (let attempt = 0; attempt < 40 && !await fs.stat(path.join(root, 'echo-cancel-unloaded')).catch(() => null); attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    expect(await fs.readFile(path.join(root, 'echo-cancel-unloaded'), 'utf8')).toBe('yes');
    const args: string[] = JSON.parse(await fs.readFile(path.join(root, 'ffmpeg-args'), 'utf8'));
    expect(args.filter(arg => arg === '-i')).toHaveLength(2);
    expect(args).not.toContain('echo-cancelled.csv');
    await handler(event, 'stop');
  } finally { await runtime.close(); }
});

test('the lifetime guard stops FFmpeg when its desktop control pipe disappears', async () => {
  const guard = path.resolve(import.meta.dir, '../desktop/hub-audio-capture.cjs');
  const child = spawn(process.execPath, [guard, 'mic', 'monitor'], { cwd: root, env: process.env, stdio: ['pipe', 'ignore', 'pipe'] });
  const finished = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`guard exit ${code}`)));
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (await fs.stat(path.join(root, 'microphone/000000.flac')).catch(() => null)) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    child.stdin.end();
    await finished;
    expect(await fs.readFile(path.join(root, 'stopped'), 'utf8')).toBe('yes');
  } finally { clearTimeout(timer); child.kill(); }
});

test('capture uses a shared clock, separate maps and completed-segment manifests', () => {
  const args = captureArgs('mic', 'monitor');
  expect(args).toContain('-copyts');
  expect(args).toContain('-start_at_zero');
  expect(args.slice(args.indexOf('-isync'), args.indexOf('-isync') + 2)).toEqual(['-isync', '0']);
  expect(args).not.toContain('amix');
  expect(args).toContain('microphone.csv');
  expect(args).toContain('system.csv');
  expect(args).not.toContain('echo-cancelled.csv');
  const cancelled = captureArgs('mic', 'monitor', 'cancelled-mic');
  expect(cancelled.filter((arg: string) => arg === '-isync')).toHaveLength(2);
  expect(cancelled.slice(cancelled.lastIndexOf('-i'), cancelled.lastIndexOf('-i') + 2)).toEqual(['-i', 'cancelled-mic']);
  expect(cancelled).toContain('echo-cancelled.csv');
});
