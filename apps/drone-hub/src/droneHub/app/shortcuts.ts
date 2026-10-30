import type { DroneHubShortcutActionId } from '@drone/hub-model';

export type ShortcutActionId = DroneHubShortcutActionId;

export type ShortcutBinding = {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};

export type ShortcutBindingMap = Record<ShortcutActionId, ShortcutBinding | null>;

export type ShortcutDefinition = {
  id: ShortcutActionId;
  label: string;
  description: string;
};

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    id: 'openQuickActions',
    label: 'Open quick actions',
    description: 'Opens the keyboard action grid. Choose an action or enter a submenu.',
  },
  {
    id: 'openHome',
    label: 'Open home',
    description: 'Clears the current drone selection and returns to the home screen.',
  },
  {
    id: 'navigateBack',
    label: 'Go back',
    description: 'Returns to the previously selected drone or chat.',
  },
  {
    id: 'navigateForward',
    label: 'Go forward',
    description: 'Returns to the next drone or chat after going back.',
  },
  {
    id: 'createDraftDrone',
    label: 'Create root drone',
    description: 'Opens the new-drone composer at the root of the current repository.',
  },
  {
    id: 'createDraftGroup',
    label: 'Create new group',
    description: 'Creates a temporary untitled group at the top of the sidebar for inline naming.',
  },
  {
    id: 'createChatGroup',
    label: 'Create new chat group',
    description: 'Opens the inline chat-group editor for the selected drone.',
  },
  {
    id: 'alignFloatingChats',
    label: 'Align floating chats',
    description: 'Restores floating side chats to their default size, arranged from bottom right upward, then left.',
  },
  {
    id: 'createDraftDroneInCurrentGroup',
    label: 'Create drone in current group',
    description: 'Opens the new-drone composer in the selected drone\'s group.',
  },
  {
    id: 'createDroneChat',
    label: 'Create draft chat',
    description: 'Creates a draft chat on the focused chat’s drone and focuses its composer; falls back to the main chat’s drone.',
  },
  {
    id: 'cloneDroneChat',
    label: 'Clone focused chat',
    description: 'Clones the focused chat into the sidebar and opens the clone, even while it is running; falls back to the main chat.',
  },
  {
    id: 'createSideChat',
    label: 'Clone to side chat',
    description: 'Clones the current chat up to its last completed assistant answer into a floating side chat, even while it is running.',
  },
  {
    id: 'toggleSideChatMain',
    label: 'Move side chat between main and floating chat',
    description: 'Opens the focused side chat as the main chat, or returns it to its floating window.',
  },
  {
    id: 'toggleSelectedDronePinned',
    label: 'Pin selected drones',
    description: 'Pins all selected drones, or unpins them when they are already all pinned.',
  },
  {
    id: 'moveSelectedDroneToTop',
    label: 'Move selected drone to top',
    description: 'Moves the selected drone to the top of its current sidebar level.',
  },
  {
    id: 'toggleSelectedDronesToDo',
    label: 'Tag selected drones as to do',
    description: 'Adds or removes the to do label on the selected drones.',
  },
  {
    id: 'focusPrimaryChatInput',
    label: 'Focus chat input',
    description: 'Focuses the composer in the currently focused chat, including floating chats.',
  },
  {
    id: 'sendActiveChatComposer',
    label: 'Send chat message',
    description: 'Sends the focused chat composer, stopping and transcribing a voice message first when needed. Tab sends ASAP without focusing the composer.',
  },
  {
    id: 'toggleChatComposerEditorMode',
    label: 'Toggle full text editor',
    description: 'Opens full text editor mode for the chat composer that currently has focus. In a chat pane, pressing it again fills the pane and a third press closes it.',
  },
  {
    id: 'toggleChatVoiceRecording',
    label: 'Record voice message',
    description: 'Starts a voice message in the active chat composer, or stops and transcribes it. While recording, R transcribes, clones the chat, and sends there; F sends it to a forked side chat and G to a new side chat, both shown as chips beside the composer. Double-tap to create a root drone and record there.',
  },
  {
    id: 'toggleChatVoiceRecordingPause',
    label: 'Pause voice recording',
    description: 'Pauses or resumes the chat that is recording, regardless of focus.',
  },
  {
    id: 'discardChatVoiceRecording',
    label: 'Discard voice recording',
    description: 'Cancels and discards the chat recording, regardless of focus.',
  },
  {
    id: 'clearChatComposer',
    label: 'Clear chat composer',
    description: 'Clears the active chat composer. Focus it and use Ctrl/Cmd+Z to undo.',
  },
  {
    id: 'toggleContinuousDictation',
    label: 'Toggle live dictation',
    description: 'Starts or stops live dictation: speech streams into the active chat composer and sends after a quiet pause. Text left in a chat you move on from waits that long too, and comes back if you return first. While dictating, E clears the current text and keeps listening.',
  },
  {
    id: 'toggleLiveDictationDelivery',
    label: 'Switch live dictation Queue/ASAP',
    description: 'While live dictation runs, switches whether its sends queue behind the current reply or go in as soon as possible.',
  },
  {
    id: 'toggleFileDictation',
    label: 'Toggle file dictation',
    description: 'Finishes file dictation, or resumes dictation to the previous file target.',
  },
  {
    id: 'snipCompanion',
    label: 'Snip image for Companion',
    description: 'Select a region or the full cursor screen and attach it to your next Companion instruction. Enable Global to use outside Drone Hub (desktop app required).',
  },
  {
    id: 'captureCompanionScreen',
    label: 'Capture screen for Companion',
    description: 'Immediately attach the screen under the cursor. Enable Global to use outside Drone Hub (desktop app required).',
  },
  {
    id: 'toggleCompanion',
    label: 'Toggle Companion recording',
    description: 'With Live voice off: tap to start or send; short hold pauses/resumes; middle hold cancels a recording or closes the stopped companion; long hold stops and resets. Durations are configurable in Companion settings.',
  },
  {
    id: 'applyCompanionProposal',
    label: 'Apply Companion proposal',
    description:
      'Applies the current reviewed Companion proposal when ready; double-tap Caps Lock to toggle session auto-approve.',
  },
  {
    id: 'toggleVoiceClipboardRecording',
    label: 'Record voice to clipboard',
    description: 'Starts or stops a microphone recording, transcribes it with GROQ, and copies the result.',
  },
  {
    id: 'toggleDesktopRecording',
    label: 'Record desktop audio and microphone',
    description: 'Starts or stops a desktop recording and saves its transcript in Companion HomeFiles. Requires the Linux desktop app.',
  },
  {
    id: 'markSelectedDronesUnread',
    label: 'Mark selected drones unread',
    description: 'Marks the selected chat(s) unread, or the active chat for each selected drone, so unread indicators are shown.',
  },
  {
    id: 'toggleSidebarCollapsed',
    label: 'Toggle drone sidebar minimized',
    description: 'Toggles the left drone sidebar between minimized and expanded.',
  },
  {
    id: 'toggleRightPanelWidth',
    label: 'Focus workspace pane',
    description: 'Reopens or focuses the active workspace tool pane.',
  },
  {
    id: 'openHoveredGroupMultiChat',
    label: 'Open hovered group multi-chat',
    description: 'Opens multi-chat for the hovered sidebar group, or all visible sidebar drones when hovering sidebar background.',
  },
  {
    id: 'openPullRequestsTab',
    label: 'Open pull requests tab',
    description: 'Opens the pull requests workspace pane.',
  },
  {
    id: 'openChangesTab',
    label: 'Open Changes tab',
    description: 'Opens the Changes workspace pane.',
  },
  {
    id: 'openCanvasTab',
    label: 'Open Canvas tab',
    description: 'Opens the Canvas workspace pane.',
  },
  {
    id: 'openBrowserTab',
    label: 'Open Browser tab',
    description: 'Opens the Browser workspace pane.',
  },
  {
    id: 'openFilesTab',
    label: 'Open Editor',
    description: 'Opens the Editor with its built-in File Explorer.',
  },
  {
    id: 'openQuickOpen',
    label: 'Quick open file',
    description: 'Searches files in the selected drone and opens the chosen result in the Editor.',
  },
  {
    id: 'createUntitledFile',
    label: 'New file',
    description: 'Opens a new, unsaved file in the Editor. Its text is kept until you save it; saving asks for a folder and a name.',
  },
  {
    id: 'openTerminalTab',
    label: 'Open Terminal tab',
    description: 'Opens the Terminal workspace pane.',
  },
  // Canvas actions come last: where a key is shared, the app-wide action wins
  // outside the canvas, and the canvas claims it only when it can act.
  {
    id: 'canvasBack',
    label: 'Canvas: back to board',
    description: 'On a drone\'s canvas board, returns to the board it was opened from, like the mouse back button. Elsewhere the key keeps its other action.',
  },
  {
    id: 'canvasForward',
    label: 'Canvas: open drone board',
    description: 'On the canvas, opens the selected drone\'s board again, like the mouse forward button. Elsewhere the key keeps its other action.',
  },
];

const DEFAULT_SHORTCUT_BINDINGS: ShortcutBindingMap = {
  openQuickActions: { key: 'r', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  openHome: { key: 'v', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  navigateBack: { key: 'a', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  navigateForward: { key: 'd', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  createDraftDrone: null,
  createDraftGroup: null,
  createChatGroup: null,
  alignFloatingChats: null,
  createDraftDroneInCurrentGroup: null,
  createDroneChat: null,
  cloneDroneChat: null,
  createSideChat: null,
  toggleSideChatMain: null,
  toggleSelectedDronePinned: null,
  moveSelectedDroneToTop: null,
  toggleSelectedDronesToDo: null,
  focusPrimaryChatInput: { key: 'enter', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  sendActiveChatComposer: { key: 's', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  toggleChatComposerEditorMode: { key: 'e', mod: false, ctrl: true, meta: false, alt: false, shift: false },
  toggleChatVoiceRecording: { key: 'q', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  toggleChatVoiceRecordingPause: { key: 'w', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  discardChatVoiceRecording: { key: 'e', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  clearChatComposer: { key: 'r', mod: false, ctrl: false, meta: false, alt: false, shift: true },
  toggleContinuousDictation: { key: 't', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  toggleLiveDictationDelivery: { key: 'f', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  toggleFileDictation: { key: 'd', mod: false, ctrl: false, meta: false, alt: false, shift: true },
  snipCompanion: null,
  captureCompanionScreen: null,
  toggleCompanion: { key: '`', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  applyCompanionProposal: { key: 'capslock', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  toggleVoiceClipboardRecording: null,
  toggleDesktopRecording: null,
  markSelectedDronesUnread: { key: 'z', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  toggleSidebarCollapsed: { key: 'd', mod: false, ctrl: true, meta: false, alt: false, shift: false },
  toggleRightPanelWidth: null,
  openHoveredGroupMultiChat: { key: 'g', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  openPullRequestsTab: null,
  openChangesTab: { key: 'c', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  openCanvasTab: { key: 'x', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  openBrowserTab: { key: 'b', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  openFilesTab: null,
  openQuickOpen: { key: 'p', mod: true, ctrl: false, meta: false, alt: false, shift: false },
  createUntitledFile: { key: 'n', mod: true, ctrl: false, meta: false, alt: false, shift: false },
  openTerminalTab: null,
  canvasBack: { key: 'z', mod: false, ctrl: false, meta: false, alt: false, shift: false },
  canvasForward: { key: 'c', mod: false, ctrl: false, meta: false, alt: false, shift: false },
};

type KeyboardEventLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & Partial<Pick<KeyboardEvent, 'code'>>;
type ShortcutCaptureOptions = {
  preferPortablePrimaryModifier?: boolean;
};

const MODIFIER_ONLY_KEYS = new Set(['shift', 'control', 'ctrl', 'alt', 'meta', 'os']);

function normalizeShortcutKey(raw: string): string {
  const key = String(raw ?? '');
  if (!key) return '';
  if (key === ' ') return 'space';
  const lower = key.trim().toLowerCase();
  if (!lower) return '';
  if (lower === 'spacebar') return 'space';
  if (lower === 'esc') return 'escape';
  if (lower === 'return') return 'enter';
  return lower;
}

function numpadShortcutKeyFromCode(code: string | undefined): string {
  const value = String(code ?? '');
  const digit = /^Numpad([0-9])$/.exec(value);
  if (digit) return `num${digit[1]}`;
  const map: Record<string, string> = {
    NumpadDecimal: 'numdec',
    NumpadAdd: 'numadd',
    NumpadSubtract: 'numsub',
    NumpadMultiply: 'nummult',
    NumpadDivide: 'numdiv',
    NumpadEnter: 'numenter',
  };
  return map[value] ?? '';
}

function shortcutKeyFromKeyboardEvent(event: KeyboardEventLike): string {
  return numpadShortcutKeyFromCode(event.code) || normalizeShortcutKey(event.key);
}

function isModifierOnlyKey(raw: string): boolean {
  return MODIFIER_ONLY_KEYS.has(normalizeShortcutKey(raw));
}

function sanitizeShortcutBinding(value: unknown, fallback: ShortcutBinding | null): ShortcutBinding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const raw = value as Record<string, unknown>;
  const key = normalizeShortcutKey(String(raw.key ?? ''));
  if (!key || isModifierOnlyKey(key)) return fallback;
  const mod = raw.mod === true;
  const ctrl = mod ? false : raw.ctrl === true;
  const meta = mod ? false : raw.meta === true;
  return {
    key,
    mod,
    ctrl,
    meta,
    alt: raw.alt === true,
    shift: raw.shift === true,
  };
}

export function sanitizeSingleShortcutBinding(value: unknown, fallback: ShortcutBinding | null = null): ShortcutBinding | null {
  if (value === null) return null;
  return sanitizeShortcutBinding(value, fallback);
}

export function migrateFormerPullRequestsShortcut(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(raw, 'toggleContinuousDictation')) return value;
  const formerBinding = sanitizeShortcutBinding(raw.openPullRequestsTab, null);
  if (
    !formerBinding ||
    formerBinding.key !== 'r' ||
    formerBinding.mod ||
    formerBinding.ctrl ||
    formerBinding.meta ||
    formerBinding.alt ||
    formerBinding.shift
  ) {
    return value;
  }
  return {
    ...raw,
    toggleContinuousDictation: { ...formerBinding },
    openPullRequestsTab: null,
  };
}

export function migrateCompanionShortcut(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(raw, 'toggleCompanion')) return value;
  const formerVoiceBinding = sanitizeShortcutBinding(raw.toggleVoiceClipboardRecording, null);
  const usedDefaultVoiceBinding = formerVoiceBinding?.key === '`'
    && !formerVoiceBinding.mod
    && !formerVoiceBinding.ctrl
    && !formerVoiceBinding.meta
    && !formerVoiceBinding.alt
    && !formerVoiceBinding.shift;
  return {
    ...raw,
    toggleCompanion: usedDefaultVoiceBinding
      ? { ...formerVoiceBinding }
      : cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleCompanion),
    ...(usedDefaultVoiceBinding ? { toggleVoiceClipboardRecording: null } : {}),
  };
}

export function migrateChatComposerShortcuts(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  const next = { ...raw };
  let changed = false;
  const unmodified = (key: string): ShortcutBinding => ({
    key,
    mod: false,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
  });
  const addAction = (actionId: ShortcutActionId, binding: ShortcutBinding) => {
    if (Object.prototype.hasOwnProperty.call(raw, actionId)) return;
    next[actionId] = binding;
    changed = true;
  };

  if (!Object.prototype.hasOwnProperty.call(raw, 'toggleChatVoiceRecording')) {
    addAction('toggleChatVoiceRecording', unmodified('q'));
    if (isSameShortcutBinding(raw.toggleSelectedDronePinned, unmodified('q'))) {
      next.toggleSelectedDronePinned = null;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'toggleChatVoiceRecordingPause')) {
    addAction('toggleChatVoiceRecordingPause', unmodified('w'));
    if (isSameShortcutBinding(raw.moveSelectedDroneToTop, unmodified('w'))) {
      next.moveSelectedDroneToTop = null;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'discardChatVoiceRecording')) {
    addAction('discardChatVoiceRecording', unmodified('e'));
    if (isSameShortcutBinding(raw.createDraftGroup, unmodified('e'))) {
      next.createDraftGroup = null;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'clearChatComposer')) {
    addAction('clearChatComposer', unmodified('r'));
    if (isSameShortcutBinding(raw.toggleContinuousDictation, unmodified('r'))) {
      next.toggleContinuousDictation = unmodified('t');
    }
    if (isSameShortcutBinding(raw.openTerminalTab, unmodified('t'))) {
      next.openTerminalTab = null;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'sendActiveChatComposer')) {
    addAction('sendActiveChatComposer', unmodified('s'));
    if (isSameShortcutBinding(raw.toggleRightPanelWidth, unmodified('s'))) {
      next.toggleRightPanelWidth = null;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'createSideChat')) {
    if (isSameShortcutBinding(next.clearChatComposer, unmodified('r'))) {
      const shifted = { ...unmodified('r'), shift: true };
      const occupied = Object.entries(next).some(([key, binding]) => key !== 'clearChatComposer' && isSameShortcutBinding(binding, shifted));
      next.clearChatComposer = occupied ? null : shifted;
    }
    const occupied = Object.values(next).some((binding) => isSameShortcutBinding(binding, unmodified('r')));
    next.createSideChat = occupied ? null : unmodified('r');
    changed = true;
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'toggleSideChatMain')) {
    if (isSameShortcutBinding(next.toggleFileDictation, unmodified('d'))) {
      const shifted = { ...unmodified('d'), shift: true };
      const occupied = Object.entries(next).some(([key, binding]) => key !== 'toggleFileDictation' && isSameShortcutBinding(binding, shifted));
      next.toggleFileDictation = occupied ? null : shifted;
    }
    const occupied = Object.values(next).some((binding) => isSameShortcutBinding(binding, unmodified('d')));
    next.toggleSideChatMain = occupied ? null : unmodified('d');
    changed = true;
  }
  return changed ? next : value;
}

/** Migrate once, preserving explicit unbindings and unrelated custom shortcuts. */
export function migrateQuickActionShortcuts(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(raw, 'openQuickActions')) return value;
  const next = { ...raw };
  const plain = (key: string): ShortcutBinding => ({ key, mod: false, ctrl: false, meta: false, alt: false, shift: false });
  if (isSameShortcutBinding(next.createSideChat, plain('r'))) next.createSideChat = null;
  if (isSameShortcutBinding(next.openFilesTab, plain('f'))) next.openFilesTab = null;
  const sidebar = { ...plain('d'), ctrl: true };
  if (isSameShortcutBinding(next.toggleSidebarCollapsed, plain('a'))) {
    // Ctrl+D is reserved for the sidebar; move a former recording binding off it.
    for (const id of ['toggleFileDictation', 'toggleContinuousDictation', 'toggleVoiceClipboardRecording', 'toggleChatVoiceRecording'] as const) {
      if (isSameShortcutBinding(next[id], sidebar)) next[id] = null;
    }
    const occupied = Object.entries(next).some(([id, binding]) => id !== 'toggleSidebarCollapsed' && isSameShortcutBinding(binding, sidebar));
    next.toggleSidebarCollapsed = occupied ? null : sidebar;
  }
  next.openQuickActions = Object.values(next).some((binding) => isSameShortcutBinding(binding, plain('r')))
    ? null : plain('r');
  return next;
}

/** Add live dictation's Queue/ASAP switch once, unbound when its key already does something else. */
export function migrateLiveDictationDeliveryShortcut(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(raw, 'toggleLiveDictationDelivery')) return value;
  const binding = DEFAULT_SHORTCUT_BINDINGS.toggleLiveDictationDelivery!;
  const occupied = Object.values(raw).some((existing) => isSameShortcutBinding(existing, binding));
  return { ...raw, toggleLiveDictationDelivery: occupied ? null : cloneShortcutBinding(binding) };
}

/** Add history shortcuts once; preserve custom bindings and explicit unbindings. */
export function migrateNavigationShortcuts(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  const next = { ...raw };
  let changed = false;
  for (const id of ['navigateBack', 'navigateForward'] as const) {
    if (Object.prototype.hasOwnProperty.call(raw, id)) continue;
    const binding = DEFAULT_SHORTCUT_BINDINGS[id]!;
    if (id === 'navigateForward' && isSameShortcutBinding(next.toggleSideChatMain, binding)) {
      next.toggleSideChatMain = null;
    }
    next[id] = Object.values(next).some((value) => isSameShortcutBinding(value, binding)) ? null : binding;
    changed = true;
  }
  return changed ? next : value;
}

function isSameShortcutBinding(value: unknown, expected: ShortcutBinding): boolean {
  const binding = sanitizeShortcutBinding(value, null);
  return Boolean(
    binding &&
      binding.key === expected.key &&
      binding.mod === expected.mod &&
      binding.ctrl === expected.ctrl &&
      binding.meta === expected.meta &&
      binding.alt === expected.alt &&
      binding.shift === expected.shift,
  );
}

function cloneShortcutBinding(binding: ShortcutBinding | null): ShortcutBinding | null {
  return binding ? { ...binding } : null;
}

export function cloneDefaultShortcutBindings(): ShortcutBindingMap {
  return {
    openQuickActions: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openQuickActions),
    openHome: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openHome),
    navigateBack: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.navigateBack),
    navigateForward: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.navigateForward),
    createDraftDrone: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createDraftDrone),
    createDraftGroup: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createDraftGroup),
    createChatGroup: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createChatGroup),
    alignFloatingChats: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.alignFloatingChats),
    createDraftDroneInCurrentGroup: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createDraftDroneInCurrentGroup),
    createDroneChat: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createDroneChat),
    cloneDroneChat: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.cloneDroneChat),
    createSideChat: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createSideChat),
    toggleSideChatMain: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleSideChatMain),
    toggleSelectedDronePinned: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleSelectedDronePinned),
    moveSelectedDroneToTop: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.moveSelectedDroneToTop),
    toggleSelectedDronesToDo: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleSelectedDronesToDo),
    focusPrimaryChatInput: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.focusPrimaryChatInput),
    sendActiveChatComposer: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.sendActiveChatComposer),
    toggleChatComposerEditorMode: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleChatComposerEditorMode),
    toggleChatVoiceRecording: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleChatVoiceRecording),
    toggleChatVoiceRecordingPause: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleChatVoiceRecordingPause),
    discardChatVoiceRecording: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.discardChatVoiceRecording),
    clearChatComposer: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.clearChatComposer),
    toggleContinuousDictation: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleContinuousDictation),
    toggleLiveDictationDelivery: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleLiveDictationDelivery),
    toggleFileDictation: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleFileDictation),
    snipCompanion: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.snipCompanion),
    captureCompanionScreen: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.captureCompanionScreen),
    toggleCompanion: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleCompanion),
    applyCompanionProposal: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.applyCompanionProposal),
    toggleVoiceClipboardRecording: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleVoiceClipboardRecording),
    toggleDesktopRecording: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleDesktopRecording),
    markSelectedDronesUnread: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.markSelectedDronesUnread),
    toggleSidebarCollapsed: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleSidebarCollapsed),
    toggleRightPanelWidth: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.toggleRightPanelWidth),
    openHoveredGroupMultiChat: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openHoveredGroupMultiChat),
    openPullRequestsTab: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openPullRequestsTab),
    openChangesTab: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openChangesTab),
    openCanvasTab: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openCanvasTab),
    openBrowserTab: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openBrowserTab),
    openFilesTab: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openFilesTab),
    openQuickOpen: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openQuickOpen),
    createUntitledFile: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.createUntitledFile),
    openTerminalTab: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.openTerminalTab),
    canvasBack: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.canvasBack),
    canvasForward: cloneShortcutBinding(DEFAULT_SHORTCUT_BINDINGS.canvasForward),
  };
}

export function sanitizeShortcutBindings(value: unknown): ShortcutBindingMap {
  const defaults = cloneDefaultShortcutBindings();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const raw = value as Record<string, unknown>;
  const out: ShortcutBindingMap = { ...defaults };
  for (const def of SHORTCUT_DEFINITIONS) {
    const candidate = raw[def.id];
    if (candidate === undefined) {
      out[def.id] = defaults[def.id];
      continue;
    }
    out[def.id] = candidate === null ? null : sanitizeShortcutBinding(candidate, defaults[def.id]);
  }
  return out;
}

export function shortcutBindingFromKeyboardEvent(
  event: KeyboardEventLike,
  opts: ShortcutCaptureOptions = {},
): ShortcutBinding | null {
  const key = shortcutKeyFromKeyboardEvent(event);
  if (!key || isModifierOnlyKey(key)) return null;
  const preferPortablePrimaryModifier = opts.preferPortablePrimaryModifier === true;
  const hasSinglePrimaryModifier = event.ctrlKey !== event.metaKey;
  const usePortablePrimaryModifier = preferPortablePrimaryModifier && hasSinglePrimaryModifier;
  return {
    key,
    mod: usePortablePrimaryModifier,
    ctrl: usePortablePrimaryModifier ? false : event.ctrlKey,
    meta: usePortablePrimaryModifier ? false : event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
}

export function isShortcutMatch(binding: ShortcutBinding | null | undefined, event: KeyboardEventLike): boolean {
  if (!binding) return false;
  const eventKey = shortcutKeyFromKeyboardEvent(event);
  if (!eventKey || eventKey !== binding.key) return false;

  if (binding.mod) {
    if (!(event.ctrlKey || event.metaKey)) return false;
  } else {
    if (event.ctrlKey !== binding.ctrl) return false;
    if (event.metaKey !== binding.meta) return false;
  }

  if (event.altKey !== binding.alt) return false;
  if (event.shiftKey !== binding.shift) return false;
  return true;
}

function formatShortcutKeyLabel(key: string): string {
  if (/^num[0-9]$/.test(key)) return `Numpad ${key.slice(3)}`;
  if (key === 'numdec') return 'Numpad .';
  if (key === 'numadd') return 'Numpad +';
  if (key === 'numsub') return 'Numpad -';
  if (key === 'nummult') return 'Numpad *';
  if (key === 'numdiv') return 'Numpad /';
  if (key === 'numenter') return 'Numpad Enter';
  if (key === 'space') return 'Space';
  if (key === 'escape') return 'Esc';
  if (key === 'arrowup') return 'Up';
  if (key === 'arrowdown') return 'Down';
  if (key === 'arrowleft') return 'Left';
  if (key === 'arrowright') return 'Right';
  if (key === 'pageup') return 'Page Up';
  if (key === 'pagedown') return 'Page Down';
  if (key === 'capslock') return 'Caps Lock';
  if (key === 'backspace') return 'Backspace';
  if (key === 'delete') return 'Delete';
  if (key === 'insert') return 'Insert';
  if (key === 'home') return 'Home';
  if (key === 'end') return 'End';
  if (key === 'tab') return 'Tab';
  if (key === 'enter') return 'Enter';
  if (key.length === 1) return key.toUpperCase();
  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function formatShortcutBinding(binding: ShortcutBinding | null | undefined): string {
  if (!binding) return 'Not set';
  const parts: string[] = [];
  if (binding.mod) parts.push('Ctrl/Cmd');
  if (binding.ctrl) parts.push('Ctrl');
  if (binding.meta) parts.push('Meta');
  if (binding.alt) parts.push('Alt');
  if (binding.shift) parts.push('Shift');
  parts.push(formatShortcutKeyLabel(binding.key));
  return parts.join('+');
}

export function shortcutBindingSignature(binding: ShortcutBinding | null | undefined): string {
  if (!binding) return '';
  return `${binding.mod ? 1 : 0}:${binding.ctrl ? 1 : 0}:${binding.meta ? 1 : 0}:${binding.alt ? 1 : 0}:${binding.shift ? 1 : 0}:${binding.key}`;
}

/** One-time upgrade: free the former default number keys, preserving custom bindings. */
export function migrateCompanionSessionShortcuts(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const next = { ...value } as Record<string, unknown>;
  for (const [action, key] of [['createDraftDrone', '1'], ['createDraftDroneInCurrentGroup', '2'], ['createDroneChat', '3'], ['cloneDroneChat', '4']]) {
    const binding = sanitizeShortcutBinding(next[action], null);
    if (binding?.key === key && !binding.mod && !binding.ctrl && !binding.meta && !binding.alt && !binding.shift) next[action] = null;
  }
  return next;
}
