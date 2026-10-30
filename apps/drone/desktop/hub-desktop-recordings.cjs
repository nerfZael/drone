const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const run = promisify(execFile);

const TRACKS = ['microphone', 'system', 'echo-cancelled'];

function captureArgs(microphone, monitor, echoCancelled) {
  const args = ['-hide_banner', '-loglevel', 'warning', '-n', '-copyts', '-start_at_zero'];
  const inputs = echoCancelled ? [microphone, monitor, echoCancelled] : [microphone, monitor];
  for (const [index, source] of inputs.entries()) {
    args.push('-thread_queue_size', '1024', '-f', 'pulse', '-wallclock', '1');
    if (index) args.push('-isync', '0');
    args.push('-i', source);
  }
  for (const [index, source] of TRACKS.slice(0, inputs.length).entries()) {
    args.push('-map', `${index}:a`, '-af', 'aresample=16000:async=1:first_pts=0', '-ac', '1', '-c:a', 'flac',
      '-f', 'segment', '-segment_time', '30', '-reset_timestamps', '1', '-segment_list', `${source}.csv`,
      '-segment_list_type', 'csv', `${source}/%06d.flac`);
  }
  return args;
}

// WebRTC echo cancellation with the speaker sink's monitor as reference. Monitor mode adds
// no virtual sink, so playback routing is untouched. Noise suppression and gain control
// stay off: the transcriber handles room noise, and the raw microphone is recorded too.
function echoCancelCommand(microphone, sink, name) {
  return `load-module libpipewire-module-echo-cancel { library.name=aec/libspa-aec-webrtc monitor.mode=true ` +
    `aec.args={ webrtc.noise_suppression=false webrtc.gain_control=false } ` +
    `capture.props={ node.name=${name}-capture target.object=${microphone} node.passive=true } ` +
    `sink.props={ node.name=${name}-reference target.object=${sink} node.passive=true } ` +
    `source.props={ node.name=${name} node.description="Drone Hub echo-cancelled microphone" } }\n`;
}

/** Resolves to null when PipeWire cannot provide the canceller; recording then proceeds without it. */
async function startEchoCancel(microphone, sink) {
  if (![microphone, sink].every(name => /^[\w.:@+-]+$/.test(name))) return null;
  const name = `drone-hub-echo-cancel-${process.pid}-${Date.now()}`;
  // The module lives only while this pw-cli session's stdin is open, so a desktop crash
  // unloads it too.
  const child = spawn('pw-cli', [], { stdio: ['pipe', 'pipe', 'ignore'] });
  let failed = false, output = '';
  child.once('error', () => { failed = true; });
  child.once('close', () => { failed = true; });
  child.stdin.on('error', () => {});
  // pw-cli stays open after a failed load (e.g. no WebRTC plugin), so watch for its error.
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-4000); if (output.includes('Could not load module')) failed = true; });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    child.stdin.end();
    if (child.exitCode !== null || child.signalCode !== null) return;
    const kill = setTimeout(() => child.kill('SIGTERM'), 2000);
    kill.unref?.();
    child.once('close', () => clearTimeout(kill));
  };
  child.stdin.write(echoCancelCommand(microphone, sink, name));
  const deadline = Date.now() + 3000;
  while (!failed && Date.now() < deadline) {
    const listed = await run('pactl', ['list', 'short', 'sources'], { timeout: 5000 }).catch(() => ({ stdout: '' }));
    if (listed.stdout.split('\n').some(line => line.split('\t')[1] === name)) return { source: name, stop };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  stop();
  return null;
}

const HUB_OFFLINE_ERROR = 'Drone Hub is not responding. Still recording to this computer; the recording continues normally once the Hub is back.';

/** The Hub could not be reached or failed on its side, as opposed to answering that the recording is over. */
function unreachable(error) {
  return Object.assign(error, { unreachable: true });
}

function installDesktopRecordings({ ipcMain, getWindow, getConnection, heartbeatMs = 5000, finishRetryMs = 10_000 }) {
  let active = null;
  let busy = false;
  let lastError = '';
  let pendingFinish = null;
  let finishRetry = null;

  async function request(route, body, timeout = 30_000) {
    const connection = getConnection();
    if (!connection) throw unreachable(new Error('The Hub is still starting.'));
    let response, result;
    try {
      response = await fetch(`${connection.apiUrl}/api/recordings${route}`, {
        method: 'POST', headers: { authorization: `Bearer ${connection.apiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
      });
      result = await response.json();
    } catch (error) { throw unreachable(error); }
    if (response.status >= 500) throw unreachable(new Error(result?.error || `The Hub answered ${response.status}.`));
    if (!response.ok || !result.ok) throw new Error(result.error || 'Recording request failed.');
    return result;
  }

  const status = () => ({ supported: process.platform === 'linux', busy, id: active?.id ?? null,
    startedAt: active?.startedAt ?? null, microphone: active?.microphone ?? '', system: active?.system ?? '',
    echoCancelled: Boolean(active?.echoCancel), error: lastError });

  async function finish(session, error) {
    clearInterval(session.heartbeat);
    session.echoCancel?.stop();
    if (active === session) active = null;
    pendingFinish = { id: session.id, body: { durationSeconds: (Date.now() - session.startedAt) / 1000, error } };
    await flushFinish();
  }

  async function flushFinish() {
    clearTimeout(finishRetry);
    finishRetry = null;
    if (!pendingFinish) return;
    const pending = pendingFinish;
    try {
      await request(`/${pending.id}/finish`, pending.body);
      if (pendingFinish === pending) pendingFinish = null;
      if (lastError.startsWith('Audio is saved, but processing could not start')) lastError = '';
    } catch (error) {
      lastError = `Audio is saved, but processing could not start: ${error.message}. Open Recordings and retry.`;
      // A stop while the Hub is down hands the recording over once it is back.
      if (error.unreachable && pendingFinish === pending) {
        finishRetry = setTimeout(() => { if (!busy) void flushFinish(); }, finishRetryMs);
        finishRetry.unref?.();
      }
    }
  }

  async function start(options = {}) {
    if (process.platform !== 'linux') throw new Error('Desktop audio recording currently requires Linux with PipeWire/PulseAudio.');
    if (busy || active) throw new Error('A recording is already active or starting.');
    busy = true;
    lastError = '';
    let session;
    try {
      await flushFinish();
      if (pendingFinish) throw new Error(lastError);
      await run('ffmpeg', ['-version'], { timeout: 5000 });
      await run('ffprobe', ['-version'], { timeout: 5000 });
      const microphone = (await run('pactl', ['get-default-source'], { timeout: 5000 })).stdout.trim();
      const sink = (await run('pactl', ['get-default-sink'], { timeout: 5000 })).stdout.trim();
      if (!microphone || microphone.endsWith('.monitor')) throw new Error('Choose a microphone, rather than a monitor source, as the system input device.');
      const sources = JSON.parse((await run('pactl', ['--format=json', 'list', 'sources'], { timeout: 5000 })).stdout);
      const mic = sources.find(source => source.name === microphone);
      const monitor = sources.find(source => source.name === `${sink}.monitor`);
      if (!mic || !monitor) throw new Error('Could not find both the default microphone and desktop audio monitor.');
      if (mic.mute) throw new Error('The system microphone is muted. Unmute it in your desktop sound settings first.');
      const created = await request('/create', options);
      session = { id: created.recording.id, startedAt: Date.now(), microphone, system: monitor.name, stopping: false, heartbeat: null };
      active = session;
      await request(`/${session.id}/heartbeat`, {}, 10_000);
      session.echoCancel = await startEchoCancel(microphone, sink);
      const guardArgs = [path.join(__dirname, 'hub-audio-capture.cjs'), microphone, monitor.name];
      if (session.echoCancel) guardArgs.push(session.echoCancel.source);
      const child = spawn(process.execPath, guardArgs, {
        cwd: created.directory, stdio: ['pipe', 'ignore', 'pipe'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PULSE_PROP: 'application.name=DroneHubRecorder' },
      });
      session.child = child;
      // The lifetime guard stops FFmpeg when the desktop closes its stdin, including on crash.
      child.stdin.on('error', () => {});
      let errors = '';
      child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
      session.closed = new Promise(resolve => {
        child.once('error', error => { errors = error.message; });
        child.once('close', async code => {
          const error = session.stopping && (code === 0 || code === 255) ? undefined : errors || `Audio capture stopped unexpectedly (exit ${code}).`;
          if (error) lastError = error;
          await finish(session, error);
          resolve();
        });
      });
      // Wait for both outputs, rather than showing "Recording" merely because FFmpeg spawned.
      const deadline = Date.now() + 10_000;
      while (active === session) {
        const ready = await Promise.all(['microphone', 'system'].map(source => fs.stat(path.join(created.directory, source, '000000.flac')).then(stat => stat.isFile()).catch(() => false)));
        if (ready.every(Boolean)) break;
        if (Date.now() >= deadline) throw new Error('The microphone or desktop audio did not start within 10 seconds.');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (active !== session) throw new Error(lastError || 'Audio capture could not start.');
      let heartbeatPending = false;
      session.heartbeat = setInterval(() => {
        if (heartbeatPending || active !== session || session.stopping) return;
        heartbeatPending = true;
        void request(`/${session.id}/heartbeat`, {}, 10_000).then(() => {
          if (active === session && !session.stopping) {
            session.child.stdin.write('heartbeat\n');
            if (lastError.startsWith('Recording connection interrupted.') || lastError === HUB_OFFLINE_ERROR) lastError = '';
          }
        }).catch(error => {
          if (active !== session || session.stopping) return;
          // A Hub that is down or restarting cannot touch the recording's folder, so keep capturing until it is back.
          // Only a Hub that answers, say because the recording was deleted, lets the capture lease run out.
          if (error.unreachable) {
            session.child.stdin.write('heartbeat\n');
            lastError = HUB_OFFLINE_ERROR;
          } else lastError = `Recording connection interrupted. Capture will stop if it cannot reconnect. ${error.message}`;
        }).finally(() => { heartbeatPending = false; });
      }, heartbeatMs);
      return status();
    } catch (error) {
      session?.echoCancel?.stop();
      if (session?.child && active === session) { session.child.kill('SIGTERM'); await session.closed; }
      else if (session && active === session) await finish(session, error.message);
      lastError = error.code === 'ENOENT' ? 'Install FFmpeg (including ffprobe) and pactl, and start PipeWire/PulseAudio before recording.' : error.message;
      throw new Error(lastError);
    } finally { busy = false; }
  }

  async function stop() {
    if (busy) throw new Error('Wait for the current recording action to finish.');
    if (!active) { await flushFinish(); return status(); }
    busy = true;
    const session = active;
    session.stopping = true;
    clearInterval(session.heartbeat);
    session.child.stdin.write('q\n');
    const terminate = setTimeout(() => session.child.kill('SIGTERM'), 5000);
    const kill = setTimeout(() => session.child.kill('SIGKILL'), 10_000);
    try { await session.closed; return status(); }
    finally { clearTimeout(terminate); clearTimeout(kill); busy = false; }
  }

  ipcMain.handle('drone-hub:desktop-recording', (event, action, options) => {
    const owner = getWindow();
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) throw new Error('Recording controls are only available in the main Drone Hub window.');
    if (action === 'status') return status();
    if (action === 'start') return start(options);
    if (action === 'stop') return stop();
    throw new Error('Unknown recording action.');
  });
  return { status, async close() {
    while (busy) await new Promise(resolve => setTimeout(resolve, 100));
    await stop();
    clearTimeout(finishRetry);
  } };
}

module.exports = { installDesktopRecordings, captureArgs, echoCancelCommand };
