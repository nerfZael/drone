const { contextBridge, ipcRenderer } = require('electron');

const NAVIGATION_ZOOM_CHANNEL = 'drone-hub:navigation-zoom';
const STARTUP_RETRY_CHANNEL = 'drone-hub:startup-retry';
const DESKTOP_TITLE_BAR_HEIGHT = 29;

window.addEventListener('DOMContentLoaded', () => {
  // Frameless Electron windows do not participate in X11 synchronized resize,
  // so Linux keeps its native frame and must not reserve a second title bar.
  if (process.platform === 'linux' || window.location.href === 'about:blank') return;

  document.documentElement.dataset.droneHubDesktop = 'true';

  const style = document.createElement('style');
  style.dataset.droneHubDesktopTitleBar = 'true';
  style.textContent = `
    html[data-drone-hub-desktop='true'] body {
      height: calc(100vh - ${DESKTOP_TITLE_BAR_HEIGHT}px) !important;
      margin-top: ${DESKTOP_TITLE_BAR_HEIGHT}px !important;
    }
    html[data-drone-hub-desktop='true'] #root {
      height: 100% !important;
    }
    html[data-drone-hub-desktop='true'] [data-drone-app-shell='true'] {
      top: ${DESKTOP_TITLE_BAR_HEIGHT}px !important;
      bottom: 0 !important;
      height: calc(100vh - ${DESKTOP_TITLE_BAR_HEIGHT}px) !important;
    }
    .drone-hub-desktop-title-bar {
      position: fixed;
      z-index: 2147483647;
      top: 0;
      right: 0;
      left: 0;
      height: ${DESKTOP_TITLE_BAR_HEIGHT}px;
      display: grid;
      place-items: center;
      box-shadow: 0 1px 0 var(--app-header-border, #3b4557);
      background: var(--app-header-bg, #171d27);
      color: var(--muted-dim, #858ea3);
      font: 600 11px/1 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      letter-spacing: .01em;
      user-select: none;
      -webkit-app-region: drag;
    }
    @supports (height: 100dvh) {
      html[data-drone-hub-desktop='true'] body {
        height: calc(100dvh - ${DESKTOP_TITLE_BAR_HEIGHT}px) !important;
      }
      html[data-drone-hub-desktop='true'] [data-drone-app-shell='true'] {
        height: calc(100dvh - ${DESKTOP_TITLE_BAR_HEIGHT}px) !important;
      }
    }
  `;
  document.head.appendChild(style);

  const titleBar = document.createElement('div');
  titleBar.className = 'drone-hub-desktop-title-bar';
  titleBar.textContent = 'Drone Hub';
  titleBar.setAttribute('aria-hidden', 'true');
  document.body.prepend(titleBar);
});

contextBridge.exposeInMainWorld('droneHubDesktop', {
  recoverRenderer: () => ipcRenderer.send('drone-hub:renderer-recover'),
  async desktopRecording(action, options) {
    try { return await ipcRenderer.invoke('drone-hub:desktop-recording', action, options); }
    catch (error) {
      if (String(error?.message || error).includes("No handler registered for 'drone-hub:desktop-recording'")) {
        throw new Error('Desktop recording needs the updated desktop app. Fully quit and reopen Drone Hub; reloading the UI is not enough.');
      }
      throw error;
    }
  },
  async omiMicrophone(action) {
    try { return await ipcRenderer.invoke('drone-hub:omi-microphone', action); }
    catch (error) {
      if (String(error?.message || error).includes("No handler registered for 'drone-hub:omi-microphone'")) {
        throw new Error('The Omi microphone needs the updated desktop app. Fully quit and reopen Drone Hub; reloading the UI is not enough.');
      }
      throw error;
    }
  },
  onOmiMicrophoneStatus(callback) {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('drone-hub:omi-microphone-status', listener);
    return () => ipcRenderer.removeListener('drone-hub:omi-microphone-status', listener);
  },
  async captureCompanion(mode) {
    try {
      return await ipcRenderer.invoke('drone-hub:companion-capture', mode);
    } catch (error) {
      // A renderer reload reads the rebuilt preload, while the existing main
      // process keeps its old handlers until the desktop app is relaunched.
      if (String(error?.message || error).includes("No handler registered for 'drone-hub:companion-capture'")) {
        throw new Error('Screen capture needs the updated desktop app. Fully quit and reopen Drone Hub, then try again. Reloading the UI or restarting only the Hub server is not enough.');
      }
      throw error;
    }
  },
  setChatWindowAlwaysOnTop(name, enabled) {
    return ipcRenderer.invoke('drone-hub:chat-window-pin', name, enabled);
  },
  clearNotifications: () => ipcRenderer.invoke('drone-hub:notification-clear'),
  notificationsSupported: () => ipcRenderer.invoke('drone-hub:notification-supported'),
  showNotification: (input) => ipcRenderer.invoke('drone-hub:notification-show', input),
  onNotificationClick(callback) {
    const listener = (_event, target) => callback(target);
    ipcRenderer.on('drone-hub:notification-click', listener);
    return () => ipcRenderer.removeListener('drone-hub:notification-click', listener);
  },
  onNotificationError(callback) {
    const listener = (_event, error) => callback(error);
    ipcRenderer.on('drone-hub:notification-error', listener);
    return () => ipcRenderer.removeListener('drone-hub:notification-error', listener);
  },
  writeClipboardText: (text) => ipcRenderer.invoke('drone-hub:clipboard-write-text', text),
  /** A folder on this computer from the system dialog, or null when cancelled. */
  async chooseFolder(options) {
    try { return await ipcRenderer.invoke('drone-hub:choose-folder', options); }
    catch (error) {
      if (String(error?.message || error).includes("No handler registered for 'drone-hub:choose-folder'")) {
        throw new Error('Choosing a folder needs the updated desktop app. Fully quit and reopen Drone Hub, or type the path instead.');
      }
      throw error;
    }
  },
  companionWindow: {
    control(action, size) {
      if (['show', 'hide', 'close', 'attach', 'resize', 'focus-owner', 'focus'].includes(action)) ipcRenderer.send('drone-hub:companion-window', action, size);
    },
    onClose(callback) {
      if (typeof callback !== 'function') return () => {};
      const listener = () => callback();
      ipcRenderer.on('drone-hub:companion-window-close', listener);
      return () => ipcRenderer.removeListener('drone-hub:companion-window-close', listener);
    },
    onPlacement(callback) {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, placement) => {
        if (!placement || (placement.flow !== 'up' && placement.flow !== 'down') || !Number.isFinite(placement.maxHeight)) return;
        callback({ flow: placement.flow, maxHeight: placement.maxHeight });
      };
      ipcRenderer.on('drone-hub:companion-window-placement', listener);
      return () => ipcRenderer.removeListener('drone-hub:companion-window-placement', listener);
    },
  },
  setUnsavedChanges(labels) {
    ipcRenderer.send('drone-hub:unsaved-changes', labels);
  },
  reportDiagnostic(record) {
    ipcRenderer.send('drone-hub:diagnostic', record);
  },
  retryStartup() {
    ipcRenderer.send(STARTUP_RETRY_CHANNEL);
  },
  /**
   * Holds the real cursor inside a rectangle of this page (CSS pixels from its top left) until released, or until the
   * window loses focus, moves or reloads, when `onCursorConfineEnded` fires. `{ ok: false }` where it cannot be done.
   */
  async confineCursor(rect) {
    try { return await ipcRenderer.invoke('drone-hub:cursor-confine', rect); }
    catch { return { ok: false, unsupported: true }; }
  },
  releaseCursor() {
    return ipcRenderer.invoke('drone-hub:cursor-release').catch(() => false);
  },
  onCursorConfineEnded(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('drone-hub:cursor-confine-ended', listener);
    return () => ipcRenderer.removeListener('drone-hub:cursor-confine-ended', listener);
  },
  onNavigationZoom(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(NAVIGATION_ZOOM_CHANNEL, listener);
    return () => ipcRenderer.removeListener(NAVIGATION_ZOOM_CHANNEL, listener);
  },
});
