import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { installOmiMicrophone } from '../desktop/hub-omi-microphone.cjs';

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-microphone-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

/** Plays the bridge: prints each line written to `<root>/say`, and quits when stdin closes. */
async function fakeHelper() {
  const script = path.join(root, 'helper.cjs');
  await fs.writeFile(script, `
const fs = require('node:fs');
const say = ${JSON.stringify(path.join(root, 'say'))};
let sent = 0;
fs.writeFileSync(${JSON.stringify(path.join(root, 'started'))}, 'yes');
setInterval(() => {
  const lines = fs.existsSync(say) ? fs.readFileSync(say, 'utf8').split('\\n').filter(Boolean) : [];
  for (; sent < lines.length; sent += 1) console.log(lines[sent]);
}, 10);
process.stdin.on('data', (chunk) => fs.appendFileSync(${JSON.stringify(path.join(root, 'stdin'))}, chunk));
process.stdin.on('end', () => { fs.writeFileSync(${JSON.stringify(path.join(root, 'stopped'))}, 'yes'); process.exit(0); });
process.stdin.resume();
`);
  return (_command: string, _args: string[], options: any) => spawn(process.execPath, [script], options);
}

function fakePactl(sources: string[], initialDefault: string) {
  const calls: string[] = [];
  const state = { defaultSource: initialDefault, sources };
  const pactl = async (args: string[]) => {
    calls.push(args.join(' '));
    if (args[0] === 'get-default-source') return { stdout: `${state.defaultSource}\n` };
    if (args[0] === 'set-default-source') { state.defaultSource = args[1]; return { stdout: '' }; }
    if (args.join(' ') === 'list short sources') return { stdout: state.sources.map((name, index) => `${index}\t${name}\tPipeWire`).join('\n') };
    throw new Error(`unexpected pactl ${args.join(' ')}`);
  };
  return { pactl, calls, state };
}

async function say(message: object) {
  await fs.appendFile(path.join(root, 'say'), `${JSON.stringify(message)}\n`);
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function install(pactl: any, spawnHelper: any) {
  let handler: any;
  const sent: any[] = [];
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {}, send: (_channel: string, status: any) => sent.push(status) } };
  const runtime = installOmiMicrophone({
    ipcMain: { handle: (_name: string, fn: any) => { handler = fn; } },
    getWindow: () => owner, settingsPath: path.join(root, 'settings', 'omi-microphone.json'),
    spawnHelper, pactl, restartMs: 50, platform: 'linux',
  });
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame };
  return { runtime, sent, call: (action: string) => handler(event, action), callFrom: (frame: object, action: string) => handler({ ...event, senderFrame: frame }, action) };
}

const connected = { type: 'status', state: 'connected', address: 'F6:79:F5:E3:27:32', name: 'Omi', model: 'Omi CV 1', firmware: '3.0.21', battery: 40, charging: false };

test('switches the default microphone to the Omi while it is connected, and back while it is out of reach', async () => {
  const audio = fakePactl(['usb-mic', 'drone-omi'], 'usb-mic');
  const omi = install(audio.pactl, await fakeHelper());
  expect(() => omi.callFrom({}, 'status')).toThrow('main Drone Hub window');

  await omi.call('enable');
  await until(() => fs.stat(path.join(root, 'started')).then(() => true, () => false), 'the helper to start');
  await omi.call('use-default');
  expect(audio.state.defaultSource).toBe('usb-mic');

  await say({ type: 'ready', source: 'drone-omi' });
  await say(connected);
  await until(() => audio.state.defaultSource === 'drone-omi', 'the Omi to become the default');
  const saved = JSON.parse(await fs.readFile(path.join(root, 'settings', 'omi-microphone.json'), 'utf8'));
  expect(saved).toEqual({ enabled: true, useAsDefault: true, previousDefault: 'usb-mic' });

  await say({ type: 'level', hearing: true, rms: 0.1, peak: 0.4 });
  await say({ type: 'button', event: 'double-tap' });
  await until(() => omi.runtime.status().lastButton?.event === 'double-tap', 'the button press');
  expect(omi.runtime.status()).toMatchObject({ deviceState: 'connected', isDefault: true, level: { hearing: true, peak: 0.4 }, device: { battery: 40, firmware: '3.0.21' } });

  await say({ type: 'status', state: 'disconnected', address: connected.address, name: 'Omi' });
  await until(() => audio.state.defaultSource === 'usb-mic', 'the previous microphone to come back');
  expect(omi.runtime.status().level).toBeNull();

  await say(connected);
  await until(() => audio.state.defaultSource === 'drone-omi', 'the Omi to become the default again');

  await omi.runtime.close();
  expect(audio.state.defaultSource).toBe('usb-mic');
  expect(await fs.readFile(path.join(root, 'stopped'), 'utf8')).toBe('yes');
  // Quitting keeps the choice for the next launch.
  expect(JSON.parse(await fs.readFile(path.join(root, 'settings', 'omi-microphone.json'), 'utf8')).useAsDefault).toBe(true);
});

test('restore-default hands the microphone back without stopping the bridge', async () => {
  const audio = fakePactl(['usb-mic', 'drone-omi'], 'usb-mic');
  const omi = install(audio.pactl, await fakeHelper());
  await omi.call('enable');
  await omi.call('use-default');
  await say({ type: 'ready', source: 'drone-omi' });
  await say(connected);
  await until(() => audio.state.defaultSource === 'drone-omi', 'the Omi to become the default');

  const status = await omi.call('restore-default');
  expect(status).toMatchObject({ enabled: true, useAsDefault: false, isDefault: false, defaultSource: 'usb-mic' });
  expect(await fs.stat(path.join(root, 'stopped')).then(() => true, () => false)).toBe(false);

  const off = await omi.call('disable');
  expect(off).toMatchObject({ enabled: false, running: false, deviceState: 'off' });
  await until(() => fs.stat(path.join(root, 'stopped')).then(() => true, () => false), 'the helper to stop');
  await omi.runtime.close();
});

test('restarts a helper that stops on its own and explains a missing Python module', async () => {
  const audio = fakePactl(['usb-mic'], 'usb-mic');
  let starts = 0;
  const spawnHelper = (_command: string, _args: string[], options: any) => {
    starts += 1;
    return spawn(process.execPath, ['-e', 'console.error("ModuleNotFoundError: No module named \'dbus\'"); process.exit(1)'], options);
  };
  const omi = install(audio.pactl, spawnHelper);
  await omi.call('enable');
  await until(() => starts >= 2, 'the helper to be restarted');
  expect(omi.runtime.status().error).toBe('Install python3-dbus to connect to the Omi.');
  await omi.call('disable');
  const stoppedAt = starts;
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(starts).toBe(stoppedAt);
  await omi.runtime.close();
});

test('a saved choice starts the bridge on launch only once start() is called', async () => {
  await fs.mkdir(path.join(root, 'settings'));
  await fs.writeFile(path.join(root, 'settings', 'omi-microphone.json'), JSON.stringify({ enabled: true, useAsDefault: false, previousDefault: '' }));
  const audio = fakePactl(['usb-mic'], 'usb-mic');
  const omi = install(audio.pactl, await fakeHelper());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await fs.stat(path.join(root, 'started')).then(() => true, () => false)).toBe(false);
  await omi.runtime.start();
  await until(() => fs.stat(path.join(root, 'started')).then(() => true, () => false), 'the helper to start');
  await omi.runtime.close();
});

test('a tap pauses the Omi until the next one; Pause and Resume reach the helper and outlive a restart', async () => {
  const audio = fakePactl(['usb-mic', 'drone-omi'], 'usb-mic');
  const omi = install(audio.pactl, await fakeHelper());
  const stdin = () => fs.readFile(path.join(root, 'stdin'), 'utf8').catch(() => '');
  await omi.call('enable');
  await say({ type: 'ready', source: 'drone-omi' });
  await say(connected);
  await say({ type: 'button', event: 'tap' });
  await say({ type: 'paused', paused: true });
  await until(() => omi.runtime.status().paused, 'the tap to pause');
  // Pausing keeps the Omi as the default microphone; it just goes quiet.
  expect(omi.sent.at(-1)).toMatchObject({ paused: true, lastButton: { event: 'tap' } });

  expect(await omi.call('resume')).toMatchObject({ paused: false });
  await omi.call('pause');
  await until(async () => (await stdin()) === 'resume\npause\n', 'the helper to get both commands');

  // A restarted helper is told to stay paused once it is ready.
  await omi.call('disable');
  await fs.rm(path.join(root, 'stdin'), { force: true });
  await fs.rm(path.join(root, 'say'), { force: true });
  await omi.call('enable');
  await say({ type: 'ready', source: 'drone-omi' });
  await until(async () => (await stdin()) === 'pause\n', 'the pause to be sent again');
  await omi.runtime.close();
});

test('a damaged settings file starts from the defaults instead of disabling the controls', async () => {
  await fs.mkdir(path.join(root, 'settings'));
  await fs.writeFile(path.join(root, 'settings', 'omi-microphone.json'), '{"enabled": tr');
  const audio = fakePactl(['usb-mic'], 'usb-mic');
  const omi = install(audio.pactl, await fakeHelper());
  await omi.runtime.start();
  expect(await omi.call('status')).toMatchObject({ enabled: false, useAsDefault: false });
  expect(await omi.call('enable')).toMatchObject({ enabled: true });
  await omi.runtime.close();
});

test('hands back the previous microphone before the source goes, and after a crash took it', async () => {
  const audio = fakePactl(['other-mic', 'usb-mic', 'drone-omi'], 'usb-mic');
  // PipeWire drops a vanished default to whichever microphone it likes.
  const vanish = () => { audio.state.sources = ['other-mic', 'usb-mic']; if (audio.state.defaultSource === 'drone-omi') audio.state.defaultSource = 'other-mic'; };
  const spawnReal = await fakeHelper();
  let child: any;
  const omi = install(audio.pactl, (...args: [string, string[], any]) => { child = spawnReal(...args); child.once('close', vanish); return child; });
  await omi.call('enable');
  await omi.call('use-default');
  // Connected before ready: the default must still be applied.
  await say(connected);
  await say({ type: 'ready', source: 'drone-omi' });
  await until(() => audio.state.defaultSource === 'drone-omi', 'the Omi to become the default');
  child.kill('SIGKILL');
  await until(() => audio.state.defaultSource === 'usb-mic', 'the previous microphone after the crash');

  audio.state.sources = ['other-mic', 'usb-mic', 'drone-omi'];
  await until(() => audio.state.defaultSource === 'drone-omi', 'the restarted helper to take over');
  await omi.call('disable');
  expect(audio.calls.filter((call) => call.startsWith('set-default')).at(-1)).toBe('set-default-source usb-mic');
  expect(audio.state.defaultSource).toBe('usb-mic');
  await omi.runtime.close();
});

test('a microphone the user picked while the Omi was the default is left alone', async () => {
  const audio = fakePactl(['other-mic', 'usb-mic', 'drone-omi'], 'usb-mic');
  const omi = install(audio.pactl, await fakeHelper());
  await omi.call('enable');
  await omi.call('use-default');
  await say({ type: 'ready', source: 'drone-omi' });
  await say(connected);
  await until(() => audio.state.defaultSource === 'drone-omi', 'the Omi to become the default');
  audio.state.defaultSource = 'other-mic';
  await omi.call('restore-default');
  expect(audio.state.defaultSource).toBe('other-mic');
  await omi.runtime.close();
});
