import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const {
  detachedHubStartArgs,
  electronNodeChildEnv,
  formatDetachedHubStartOutput,
  parseDetachedHubStartOutput,
  resolveHubApiAddress,
}: {
  detachedHubStartArgs(
    cliPath: string,
    env?: Record<string, string>,
    platform?: string,
  ): string[];
  electronNodeChildEnv(env?: Record<string, string>): Record<string, string>;
  formatDetachedHubStartOutput(payload: any): string;
  parseDetachedHubStartOutput(raw: string): { payload: any; uiUrl: string };
  resolveHubApiAddress(payload: any): { apiHost: string; apiPort: number };
} = require('../desktop/hub-electron-launch.cjs');

describe('Drone Hub Electron background launch', () => {
  test('resolves the API address for fresh and existing daemons', () => {
    const fresh = parseDetachedHubStartOutput(JSON.stringify({
      ok: true, pid: 42, apiUrl: 'http://127.0.0.1:43871', uiUrl: 'http://127.0.0.1:5174',
    }));
    const existing = parseDetachedHubStartOutput(JSON.stringify({
      ok: true, alreadyRunning: true, state: { apiHost: '127.0.0.1', apiPort: 43871, uiPort: 5174 },
    }));
    for (const result of [fresh, existing]) {
      expect(resolveHubApiAddress(result.payload)).toEqual({ apiHost: '127.0.0.1', apiPort: 43871 });
    }
    expect(resolveHubApiAddress({ apiUrl: 'http://localhost' })).toEqual({ apiHost: 'localhost', apiPort: 80 });
    expect(resolveHubApiAddress({ apiUrl: 'http://[::1]:43871' })).toEqual({ apiHost: '::1', apiPort: 43871 });
  });

  test('rejects unusable API addresses', () => {
    for (const payload of [{}, { apiUrl: 'invalid' }, { apiUrl: 'https://localhost:8787' },
      { apiUrl: 'http://localhost:0' }, { state: { apiHost: 'localhost', apiPort: 65536 } },
      { state: { apiHost: '', apiPort: 8787 } }]) {
      expect(() => resolveHubApiAddress(payload)).toThrow('The running Hub API address is invalid.');
    }
  });

  test('starts the Hub as a detached daemon instead of a window-owned process', () => {
    const args = detachedHubStartArgs(
      '/app/cli.js',
      {
        DRONE_HUB_APP_PORT: '0',
        DRONE_HUB_APP_API_PORT: '8787',
        DRONE_HUB_APP_HOST: '127.0.0.1',
        DRONE_HUB_STATIC_UI_DIR: '/app/hub-ui',
      },
      'linux',
    );

    expect(args.slice(0, 3)).toEqual(['/app/cli.js', 'hub', 'start']);
    expect(args).toContain('--json');
    expect(args).toContain('--ui-mode');
    expect(args).toContain('static');
    expect(args).toContain('/app/hub-ui');
    expect(args).not.toContain('run');
    expect(args).not.toContain('--ready-json');
  });

  test('runs CLI children in Node mode when Electron is the fallback runtime', () => {
    expect(electronNodeChildEnv({ DRONE_DATA_DIR: '/data' })).toEqual({
      DRONE_DATA_DIR: '/data',
      ELECTRON_RUN_AS_NODE: '1',
    });

    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );
    expect(mainSource).toContain("process.env.DRONE_HUB_NODE_PATH || ''");
    expect(mainSource).toContain('spawn(nodePath, hubArgs(cliPath)');
    expect(mainSource).toContain('env: electronNodeChildEnv(process.env)');
  });

  test('serves the packaged static UI at a persistent origin for every launch', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );
    expect(mainSource).not.toContain('if (payload.alreadyRunning)');
    expect(mainSource).toContain("portFile: path.join(app.getPath('userData'), 'desktop-ui-port')");
    expect(mainSource).toContain('startDesktopStaticUiServer');
    expect(mainSource).toContain('desktopStaticUiServer.url');
  });

  test('finishes recording and closes the desktop proxy before Electron quits', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain("app.on('before-quit', (event)");
    expect(mainSource).toContain('event.preventDefault()');
    expect(mainSource).toContain("process.on('unhandledRejection'");
    expect(mainSource).toContain('isQuitting && isExpectedDesktopShutdownError(reason)');
    expect(mainSource).toContain('desktopCleanupPromise = desktopRecordings.close().finally(() => omiMicrophone.close())\n      .finally(() => staticUiServer?.close())');
    expect(mainSource).toContain('desktopCleanupComplete = true;\n        app.quit();');
  });

  test('keeps one Electron app instance and focuses it on repeated launches', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain('app.requestSingleInstanceLock()');
    expect(mainSource).toContain("app.on('second-instance'");
    expect(mainSource).toContain('if (mainWindow.isMinimized()) mainWindow.restore()');
    expect(mainSource).toContain('mainWindow.show()');
    expect(mainSource).toContain('mainWindow.focus()');
  });

  test('reads the UI URL returned for a newly started daemon', () => {
    const result = parseDetachedHubStartOutput(`log line\n${JSON.stringify({
      ok: true,
      pid: 42,
      uiUrl: 'http://127.0.0.1:5174',
    })}\n`);

    expect(result.uiUrl).toBe('http://127.0.0.1:5174');
  });

  test('reuses the UI port of an already running daemon', () => {
    const result = parseDetachedHubStartOutput(
      JSON.stringify({ ok: true, alreadyRunning: true, state: { uiPort: 6123 } }),
    );

    expect(result.uiUrl).toBe('http://127.0.0.1:6123');
  });

  test('formats the internal launcher handshake as concise terminal text', () => {
    expect(formatDetachedHubStartOutput({ ok: true, pid: 42 })).toBe(
      'Drone Hub started (PID 42).',
    );
    expect(
      formatDetachedHubStartOutput({
        ok: true,
        alreadyRunning: true,
        state: { pid: 353573 },
      }),
    ).toBe('Drone Hub is already running (PID 353573).');
    expect(
      formatDetachedHubStartOutput({
        ok: true,
        alreadyRunning: true,
        buildMismatch: true,
        reason: 'Drone Hub is running an older app build.',
        state: { pid: 353573 },
      }),
    ).toBe(
      'Drone Hub is already running (PID 353573). Restart required: Drone Hub is running an older app build.',
    );
  });

  test('shows a restart-required screen instead of attaching to an older Hub build', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain('if (payload.buildMismatch)');
    expect(mainSource).toContain('Restart required');
    expect(mainSource).toContain('drone hub stop');
  });

  test('renders startup failures as a high-contrast recovery screen with an in-app restart', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );
    const preloadSource = readFileSync(
      new URL('../desktop/hub-electron-preload.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain('Restart Drone Hub');
    expect(mainSource).toContain('We couldn’t open Drone Hub');
    expect(mainSource).toContain('Technical details');
    expect(mainSource).toContain("loadingHtml('Restarting Drone Hub…')");
    expect(mainSource).toContain("[cliPath, 'hub', 'stop', '--json']");
    expect(mainSource).toContain("ipcMain.on(STARTUP_RETRY_CHANNEL");
    expect(preloadSource).toContain('retryStartup()');
    expect(preloadSource).toContain('ipcRenderer.send(STARTUP_RETRY_CHANNEL)');
  });

  test('rejects launcher output without a usable UI address', () => {
    expect(() => parseDetachedHubStartOutput(JSON.stringify({ ok: true, state: {} }))).toThrow(
      'no usable UI address',
    );
  });

  test('navigates as soon as complete launcher output arrives', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain('stdout += text;\n    void loadHubUiFromOutput();');
    expect(mainSource).not.toContain('process.stdout.write(text);');
    expect(mainSource).toContain('formatDetachedHubStartOutput(payload)');
    expect(mainSource).toContain('if (!loadHubUiFromOutput())');
  });

  test('uses the shared chat loading visual and product-facing startup copy', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain('M22 3a19 19 0 0 1 16.45 9.5');
    expect(mainSource).toContain('Loading your workspace…');
    expect(mainSource).not.toContain('Preparing the local server');
  });

  test('keeps native synchronized window resizing on Linux', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );
    const preloadSource = readFileSync(
      new URL('../desktop/hub-electron-preload.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain("process.platform === 'linux'");
    expect(mainSource).toContain("titleBarStyle: 'hidden'");
    expect(mainSource).toContain("color: '#171d27'");
    expect(preloadSource).toContain("if (process.platform === 'linux' || window.location.href === 'about:blank') return;");
  });

  test('uses Hub chrome colors for a reserved draggable title bar on other platforms', () => {
    const preloadSource = readFileSync(
      new URL('../desktop/hub-electron-preload.cjs', import.meta.url),
      'utf8',
    );

    expect(preloadSource).toContain("background: var(--app-header-bg, #171d27)");
    expect(preloadSource).toContain(
      'box-shadow: 0 1px 0 var(--app-header-border, #3b4557)',
    );
    expect(preloadSource).not.toContain(
      'border-bottom: 1px solid var(--app-header-border, #3b4557)',
    );
    expect(preloadSource).toContain('-webkit-app-region: drag');
    expect(preloadSource).toContain('height: calc(100vh - ${DESKTOP_TITLE_BAR_HEIGHT}px)');
    expect(preloadSource).toContain("[data-drone-app-shell='true']");
    expect(preloadSource).toContain('top: ${DESKTOP_TITLE_BAR_HEIGHT}px !important');
  });

  test('uses the packaged Drone Hub icon for the Electron window', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain("path.join(__dirname, 'drone-hub-icon.png')");
    expect(mainSource).toContain('...(appIconPath ? { icon: appIconPath } : {})');
  });

  test('supports opt-in renderer tracing after the workspace finishes loading', () => {
    const mainSource = readFileSync(
      new URL('../desktop/hub-electron-main.cjs', import.meta.url),
      'utf8',
    );

    expect(mainSource).toContain('contentTracing.startRecording');
    expect(mainSource).toContain('disabled-by-default-v8.cpu_profiler.hires');
    expect(mainSource).toContain('DRONE_HUB_PERF_TRACE_DELAY_SECONDS');
    expect(mainSource).toContain('await startPerformanceTraceAfterLoad()');
    expect(mainSource).toContain('contentTracing.stopRecording(tracePath)');
  });

  test('detaches the user-facing app command from the terminal lifecycle', () => {
    const cliSource = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
    const appCommand = cliSource.slice(
      cliSource.indexOf('async function hubApp'),
      cliSource.indexOf('async function profileListCommand'),
    );

    expect(appCommand).toContain('detached: true');
    expect(appCommand).toContain("stdio: 'ignore'");
    expect(appCommand).toContain("child.once('spawn'");
    expect(appCommand).toContain('child.unref()');
    expect(appCommand).not.toContain("child.once('exit'");
  });
});
