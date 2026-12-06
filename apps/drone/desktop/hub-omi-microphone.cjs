const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const path = require('node:path');
const run = promisify(execFile);

const SOURCE_NAME = 'drone-omi';
const SOURCE_DESCRIPTION = 'Omi';
const STATUS_CHANNEL = 'drone-hub:omi-microphone-status';
const RESTART_MS = 5000;

const MISSING_MODULE_HINT = {
  dbus: 'Install python3-dbus to connect to the Omi.',
  gi: 'Install python3-gi to connect to the Omi.',
};

/**
 * Runs hub-omi-bridge.py, which publishes an Omi wearable as the PipeWire source
 * `drone-omi`, and optionally makes that source the system default microphone so the
 * Hub's dictation, Companion and desktop recordings use it. While the Omi is out of
 * reach, the previous default comes back. A press of the Omi's button pauses it (silence)
 * until the next press.
 */
function installOmiMicrophone({
  ipcMain, getWindow, settingsPath, spawnHelper = spawn, pactl = (args) => run('pactl', args, { timeout: 5000 }),
  restartMs = RESTART_MS, platform = process.platform,
}) {
  const supported = platform === 'linux';
  let settings = { enabled: false, useAsDefault: false, previousDefault: '' };
  let helper = null;
  let restart = null;
  let closed = false;
  let device = null;
  let deviceState = 'off';
  let level = null;
  let lastButton = null;
  // Not saved: a new launch starts listening.
  let paused = false;
  let defaultSource = '';
  let error = '';
  let defaultQueue = Promise.resolve();
  let updateQueue = Promise.resolve();
  let saveQueue = Promise.resolve();
  // We made the Omi the default and have not handed it back yet.
  let tookDefault = false;

  const loaded = fs.readFile(settingsPath, 'utf8').then((text) => {
    const saved = JSON.parse(text);
    settings = {
      enabled: saved.enabled === true,
      useAsDefault: saved.useAsDefault === true,
      previousDefault: typeof saved.previousDefault === 'string' ? saved.previousDefault : '',
    };
  }).catch(() => {}); // Missing or damaged: start from the defaults.

  function save() {
    const write = saveQueue.then(async () => {
      await fs.mkdir(path.dirname(settingsPath), { recursive: true });
      const temporary = `${settingsPath}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(settings, null, 2));
      await fs.rename(temporary, settingsPath);
    });
    saveQueue = write.catch(() => {});
    return write;
  }

  const status = () => ({
    supported,
    enabled: settings.enabled,
    useAsDefault: settings.useAsDefault,
    running: Boolean(helper?.ready),
    source: SOURCE_NAME,
    deviceState,
    device,
    level,
    lastButton,
    paused,
    defaultSource,
    isDefault: defaultSource === SOURCE_NAME,
    error,
  });

  function publish() {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(STATUS_CHANNEL, status());
  }

  async function readDefault() {
    defaultSource = (await pactl(['get-default-source'])).stdout.trim();
    return defaultSource;
  }

  async function sourceExists(name) {
    const listed = (await pactl(['list', 'short', 'sources'])).stdout;
    return listed.split('\n').some((line) => line.split('\t')[1] === name);
  }

  /** Serialized so a quick disconnect/reconnect cannot interleave two switches. */
  function syncDefault() {
    defaultQueue = defaultQueue.then(applyDefault).catch((cause) => {
      error = `Could not change the default microphone: ${cause?.message || cause}`;
    }).finally(publish);
    return defaultQueue;
  }

  async function applyDefault() {
    if (!supported) return;
    const current = await readDefault();
    const wanted = !closed && settings.enabled && settings.useAsDefault && helper?.ready && deviceState === 'connected';
    if (wanted) {
      if (current === SOURCE_NAME) { tookDefault = true; return; }
      // The source node can appear a moment after the helper reports ready.
      for (let attempt = 0; attempt < 30 && !(await sourceExists(SOURCE_NAME)); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (current && current !== settings.previousDefault) {
        settings.previousDefault = current;
        await save();
      }
      await pactl(['set-default-source', SOURCE_NAME]);
      tookDefault = true;
      await readDefault();
      return;
    }
    if (current !== SOURCE_NAME) {
      if (!tookDefault) return;
      // With our source still there, the user picked another microphone: leave it. Once it is
      // gone, PipeWire fell back to any microphone, not necessarily the previous one.
      if (await sourceExists(SOURCE_NAME)) { tookDefault = false; return; }
    }
    tookDefault = false;
    const previous = settings.previousDefault;
    if (previous && previous !== SOURCE_NAME && await sourceExists(previous)) {
      await pactl(['set-default-source', previous]);
      await readDefault();
    }
  }

  function startHelper() {
    if (helper || closed || !supported || !settings.enabled) return;
    clearTimeout(restart);
    restart = null;
    error = '';
    deviceState = 'starting';
    let stderr = '';
    const child = spawnHelper('python3', ['-u', path.join(__dirname, 'hub-omi-bridge.py'), SOURCE_NAME, SOURCE_DESCRIPTION], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const current = { child, ready: false, stopping: false };
    helper = current;
    child.stdin.on('error', () => {});
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', (cause) => {
      error = cause.code === 'ENOENT' ? 'Install python3 to connect to the Omi.' : cause.message;
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (helper !== current) return;
      if (message.type === 'ready') {
        current.ready = true;
        void syncDefault();
        // A restarted helper starts listening; keep a pause the user asked for.
        if (paused) child.stdin.write('pause\n');
      } else if (message.type === 'paused') {
        paused = message.paused === true;
      } else if (message.type === 'status') {
        const { type: _type, at: _at, state, error: stateError, ...info } = message;
        const changed = state !== deviceState;
        deviceState = state;
        device = info.address ? info : device;
        if (state !== 'connected') level = null;
        error = stateError || '';
        if (changed) void syncDefault();
      } else if (message.type === 'level') {
        level = { hearing: message.hearing === true, rms: Number(message.rms) || 0, peak: Number(message.peak) || 0 };
      } else if (message.type === 'button') {
        lastButton = { event: String(message.event), at: Date.now() };
      } else if (message.type === 'error') {
        error = String(message.error || 'The Omi bridge failed.');
      }
      publish();
    });
    child.once('close', (code) => {
      if (helper !== current) return;
      helper = null;
      level = null;
      deviceState = 'off';
      if (!current.stopping) {
        const missing = /No module named '(\w+)'/.exec(stderr)?.[1];
        error = MISSING_MODULE_HINT[missing] || error || stderr.trim().split('\n').pop() || `The Omi bridge stopped (exit ${code}).`;
        if (settings.enabled && !closed) restart = setTimeout(startHelper, restartMs);
      }
      void syncDefault();
    });
    publish();
  }

  async function stopHelper() {
    clearTimeout(restart);
    restart = null;
    const current = helper;
    if (!current) return;
    current.stopping = true;
    helper = null;
    deviceState = 'off';
    level = null;
    const closedPromise = new Promise((resolve) => {
      if (current.child.exitCode !== null || current.child.signalCode !== null) resolve();
      else current.child.once('close', resolve);
    });
    // The helper quits when its stdin closes and takes the pw-cat source with it.
    current.child.stdin.end();
    const kill = setTimeout(() => current.child.kill('SIGTERM'), 3000);
    await closedPromise;
    clearTimeout(kill);
  }

  function update(changes) {
    const result = updateQueue.then(async () => {
      await loaded;
      settings = { ...settings, ...changes };
      await save();
      if (settings.enabled) startHelper();
      // Hand the default back while the source still exists, then take the source away.
      await syncDefault();
      if (!settings.enabled) { await stopHelper(); publish(); }
      return status();
    });
    updateQueue = result.catch(() => {});
    return result;
  }

  ipcMain.handle('drone-hub:omi-microphone', async (event, action) => {
    const owner = getWindow();
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) {
      throw new Error('Microphone controls are only available in the main Drone Hub window.');
    }
    if (!supported) return status();
    if (action === 'status') {
      await loaded;
      await readDefault().catch(() => {});
      return status();
    }
    if (action === 'enable') return update({ enabled: true });
    if (action === 'disable') return update({ enabled: false });
    if (action === 'use-default') return update({ useAsDefault: true });
    if (action === 'restore-default') return update({ useAsDefault: false });
    if (action === 'pause' || action === 'resume') {
      paused = action === 'pause';
      helper?.child.stdin.write(`${action}\n`);
      publish();
      return status();
    }
    throw new Error('Unknown microphone action.');
  });

  return {
    status,
    /** Called once this instance holds the single-instance lock. */
    async start() {
      await loaded;
      startHelper();
    },
    /** Hands the default microphone back before the source disappears with the app. */
    async close() {
      closed = true;
      await updateQueue;
      await loaded;
      await syncDefault();
      await stopHelper();
    },
  };
}

module.exports = { installOmiMicrophone, SOURCE_NAME };
