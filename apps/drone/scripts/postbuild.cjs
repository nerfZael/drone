#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const DRONE_HUB_ELECTRON_ICON_FILE = 'drone-hub-icon.png';
const DRONE_HUB_BUILD_ID_FILE = 'build-id';

async function runtimeBuildId(root) {
  const dist = path.join(root, 'dist');
  const files = [];
  const visit = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (/\.(?:c?js|py)$/.test(entry.name)) files.push(absolute);
    }
  };
  await visit(dist);
  files.sort();
  if (files.length === 0) throw new Error(`No runtime sources found in ${dist}`);
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(path.relative(dist, file));
    hash.update('\0');
    hash.update(await fs.readFile(file));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

async function writeRuntimeBuildId(root) {
  const buildId = await runtimeBuildId(root);
  await fs.writeFile(path.join(root, 'dist', DRONE_HUB_BUILD_ID_FILE), `${buildId}\n`, 'utf8');
  return buildId;
}

function blipBundleArgs(root) {
  return [
    'build',
    path.resolve(root, '..', '..', 'blip', 'packages', 'cli', 'src', 'cli.ts'),
    '--target=node',
    '--format=cjs',
    `--outfile=${path.join(root, 'dist', 'blip.js')}`,
  ];
}

function mcpBridgeBundleArgs(root) {
  return [
    'build',
    path.join(root, 'src', 'mcp-http-stdio-bridge.ts'),
    '--target=node',
    '--format=cjs',
    `--outfile=${path.join(root, 'dist', 'mcp-http-stdio-bridge.js')}`,
  ];
}

function daemonBundleArgs(root) {
  return [
    'build',
    path.join(root, 'src', 'daemon.ts'),
    '--target=node',
    '--format=cjs',
    `--outfile=${path.join(root, 'dist', 'daemon.bundle.js')}`,
  ];
}

function workspaceBuildArgs(packageName) {
  return ['run', '--filter', packageName, 'build'];
}

function runOrThrow(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  if (result.error) {
    throw new Error(`failed running ${cmd}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const details = String(result.stderr || result.stdout || '').trim();
    throw new Error(`command failed: ${cmd} ${args.join(' ')}${details ? `\n${details}` : ''}`);
  }
}

async function chmodExecutableBestEffort(targetPath) {
  if (process.platform === 'win32') return;
  try {
    await fs.chmod(targetPath, 0o755);
  } catch {
    // Best-effort only; not all filesystems honor POSIX modes.
  }
}

async function removeFileBestEffort(targetPath) {
  try {
    await fs.rm(targetPath, { force: true });
  } catch {
    // Best-effort only; the subsequent build will fail if the path cannot be overwritten.
  }
}

async function assertBlipBundleHasErrorDetails(root) {
  const bundlePath = path.join(root, 'dist', 'blip.js');
  const content = await fs.readFile(bundlePath, 'utf8');
  if (
    !content.includes('finishedStatus === "error"') ||
    !content.includes('Blip finished: ${') ||
    !content.includes('detail')
  ) {
    throw new Error(`stale Blip bundle: ${bundlePath} is missing detailed error rendering`);
  }
}

async function assertDaemonBundleIsSelfContained(root) {
  const bundlePath = path.join(root, 'dist', 'daemon.bundle.js');
  const content = await fs.readFile(bundlePath, 'utf8');
  if (content.includes('@drone/assistant-chat')) {
    throw new Error(`non-portable daemon bundle: ${bundlePath} retains a workspace dependency`);
  }
}

async function ensureBlipBundleDependenciesBuilt(root) {
  const repoRoot = path.resolve(root, '../..');
  runOrThrow('bun', workspaceBuildArgs('@mariozechner/pi-ai'), { cwd: repoRoot });
  runOrThrow('bun', workspaceBuildArgs('@mariozechner/pi-agent-core'), { cwd: repoRoot });
  runOrThrow('bun', workspaceBuildArgs('@blip/workspace'), { cwd: repoRoot });
  runOrThrow('bun', workspaceBuildArgs('@blip/tools'), { cwd: repoRoot });
  runOrThrow('bun', workspaceBuildArgs('@blip/core'), { cwd: repoRoot });
  runOrThrow('bun', workspaceBuildArgs('@blip/mcp'), { cwd: repoRoot });
}

/** Everything the desktop app loads from apps/drone/desktop; it runs from these copies in dist. */
const DRONE_HUB_ELECTRON_FILES = [
  'hub-electron-main.cjs',
  'hub-desktop-recordings.cjs',
  'hub-audio-capture.cjs',
  'hub-omi-microphone.cjs',
  'hub-omi-bridge.py',
  'hub-electron-chat-windows.cjs',
  'hub-electron-notifications.cjs',
  'hub-notification-preload.cjs',
  'hub-notification.html',
  'hub-notification-renderer.js',
  'hub-electron-companion.cjs',
  'hub-electron-folder-dialog.cjs',
  'hub-electron-snipping.cjs',
  'hub-capture-cursor.cjs',
  'hub-x11-cursor.py',
  'hub-snipping-preload.cjs',
  'hub-snipping.html',
  'hub-electron-global-shortcuts.cjs',
  'hub-x11-backquote.cjs',
  'hub-x11-backquote.py',
  'hub-electron-cursor-confine.cjs',
  'hub-x11-cursor-confine.py',
  'hub-electron-diagnostics.cjs',
  'hub-electron-recovery.cjs',
  'hub-electron-unload-prompt.cjs',
  'hub-electron-launch.cjs',
  'hub-electron-static-server.cjs',
  'hub-electron-preload.cjs',
  'hub-electron-zoom.cjs',
];

async function copyDroneHubElectronMain(root) {
  for (const filename of DRONE_HUB_ELECTRON_FILES) {
    const source = path.join(root, 'desktop', filename);
    const target = path.join(root, 'dist', filename);
    await fs.copyFile(source, target);
    await chmodExecutableBestEffort(target);
  }
}

async function copyDroneHubElectronIcon(root) {
  const source = path.resolve(root, '..', 'drone-hub', 'pwa', 'icons', 'drone-app-icon-256.png');
  const target = path.join(root, 'dist', DRONE_HUB_ELECTRON_ICON_FILE);
  await fs.copyFile(source, target);
}

async function copyBuiltDroneHubUi(root) {
  const source = path.resolve(root, '..', 'drone-hub', 'dist');
  const target = path.join(root, 'dist', 'hub-ui');
  try {
    await fs.access(path.join(source, 'index.html'));
  } catch {
    console.warn(
      `Drone Hub UI bundle not found at ${source}; run \`bun run --filter drone-hub build\` before publishing the drone package.`,
    );
    return;
  }
  await fs.rm(target, { recursive: true, force: true });
  await fs.cp(source, target, { recursive: true });
}

const CONTAINER_RUNTIME_FILES = ['daemon.bundle.js', 'blip.js', 'mcp-http-stdio-bridge.js'];

async function packageContainerRuntime(root) {
  const dist = path.join(root, 'dist');
  const target = path.join(dist, 'container-runtime');
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(target, { recursive: true });
  for (const fileName of CONTAINER_RUNTIME_FILES) {
    await fs.copyFile(path.join(dist, fileName), path.join(target, fileName));
  }
}

async function main() {
  const root = path.resolve(__dirname, '..');
  await removeFileBestEffort(path.join(root, 'dist', 'fleet.js'));
  await removeFileBestEffort(path.join(root, 'dist', 'tasks.js'));
  await removeFileBestEffort(path.join(root, 'dist', 'daemon.bundle.js'));
  await removeFileBestEffort(path.join(root, 'dist', 'blip.js'));
  await removeFileBestEffort(path.join(root, 'dist', 'mcp-http-stdio-bridge.js'));
  await ensureBlipBundleDependenciesBuilt(root);
  runOrThrow('bun', daemonBundleArgs(root), { cwd: root });
  runOrThrow('bun', blipBundleArgs(root), { cwd: root });
  runOrThrow('bun', mcpBridgeBundleArgs(root), { cwd: root });
  await assertDaemonBundleIsSelfContained(root);
  await assertBlipBundleHasErrorDetails(root);
  await packageContainerRuntime(root);
  await copyDroneHubElectronMain(root);
  await copyDroneHubElectronIcon(root);
  await copyBuiltDroneHubUi(root);
  await writeRuntimeBuildId(root);
  await chmodExecutableBestEffort(path.join(root, 'dist', 'blip.js'));
  await chmodExecutableBestEffort(path.join(root, 'dist', 'mcp-http-stdio-bridge.js'));
  await chmodExecutableBestEffort(path.join(root, 'dist', 'cli.js'));
  await chmodExecutableBestEffort(path.join(root, 'dist', 'daemon.bundle.js'));
  await chmodExecutableBestEffort(path.join(root, 'dist', 'hub', 'mcp-server.js'));
}

module.exports = {
  blipBundleArgs,
  copyDroneHubElectronMain,
  DRONE_HUB_ELECTRON_FILES,
  CONTAINER_RUNTIME_FILES,
  daemonBundleArgs,
  DRONE_HUB_BUILD_ID_FILE,
  DRONE_HUB_ELECTRON_ICON_FILE,
  mcpBridgeBundleArgs,
  runtimeBuildId,
  writeRuntimeBuildId,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error?.message || String(error));
    process.exit(1);
  });
}
