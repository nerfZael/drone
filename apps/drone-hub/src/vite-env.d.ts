/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DRONE_PROFILE_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Which way the floating Companion window lays out content away from its bar. */
type CompanionWindowFlow = 'up' | 'down';

type CompanionWindowSize = {
  height: number;
  flow: CompanionWindowFlow;
  /** The bar's height and its distance from the window edge it is docked to. */
  bar: { height: number; inset: number };
};

type CompanionWindowPlacement = {
  flow: CompanionWindowFlow;
  /** Tallest window that keeps the bar in place inside the work area. */
  maxHeight: number;
};

interface Window {
  readonly __DRONE_HUB_RUNTIME_CONFIG__?: {
    readonly desktop?: boolean;
    readonly directApiBase?: string;
    readonly directApiToken?: string;
    /** Set when this page shows another desktop's Hub through the local Hub. */
    readonly remoteHub?: {
      readonly deviceId?: string;
      readonly deviceName?: string;
      readonly homeDeviceId?: string;
      readonly homeOrigin?: string;
    };
  };
  readonly droneHubDesktop?: {
    recoverRenderer?(): void;
    desktopRecording?(action: 'status' | 'start' | 'stop', options?: { title: string; keepAudio: boolean; liveTranscription: boolean }): Promise<import('@drone/hub-model').DesktopRecordingStatus>;
    omiMicrophone?(action: import('./droneHub/app/omi-microphone').OmiMicrophoneAction): Promise<import('./droneHub/app/omi-microphone').OmiMicrophoneStatus>;
    onOmiMicrophoneStatus?(callback: (status: import('./droneHub/app/omi-microphone').OmiMicrophoneStatus) => void): () => void;
    captureCompanion?(mode: 'region' | 'screen'): Promise<import('@drone/assistant-chat').CompanionImageAttachment | null>;
    setChatWindowAlwaysOnTop?(name: string, enabled: boolean): Promise<boolean>;
    clearNotifications?(): Promise<void>;
    notificationsSupported?(): Promise<boolean>;
    showNotification?(input: { title: string; body: string; silent: boolean; name?: string; kind?: string; durationSeconds?: number; target?: { droneId: string; chatName: string; channelId?: string } }): Promise<void>;
    onNotificationClick?(callback: (target: { droneId: string; chatName: string; channelId?: string }) => void): () => void;
    onNotificationError?(callback: (error: string) => void): () => void;
    /** Write-only; works while the Hub window is unfocused, unlike the web clipboard API. */
    writeClipboardText?(text: string): Promise<boolean>;
    /** A folder from the system dialog, or null when cancelled. Main window only. */
    chooseFolder?(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
    companionWindow?: {
      control(action: 'show' | 'hide' | 'close' | 'attach' | 'resize' | 'focus-owner' | 'focus', size?: CompanionWindowSize): void;
      onClose(callback: () => void): () => void;
      onPlacement?(callback: (placement: CompanionWindowPlacement) => void): () => void;
    };
    /** Names what is unsaved for the desktop close prompt; see holdUnsavedChanges. */
    setUnsavedChanges?(labels: string[]): void;
    reportDiagnostic?(record: Record<string, unknown>): void;
    /** Holds the real cursor inside a rectangle of the page (CSS pixels) until released or the window loses focus. */
    confineCursor?(rect: { x: number; y: number; width: number; height: number }): Promise<{ ok: boolean; unsupported?: boolean; error?: string }>;
    releaseCursor?(): Promise<boolean>;
    onCursorConfineEnded?(callback: () => void): () => void;
    onNavigationZoom(callback: (payload: { action?: unknown }) => void): () => void;
  };
}

declare const __DRONE_HUB_BUILD_ID__: string;
declare const __DRONE_HUB_BUILD_TIME__: string;
