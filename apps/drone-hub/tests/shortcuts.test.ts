import { readFileSync } from 'node:fs';
import { DRONE_HUB_SHORTCUT_ACTION_IDS } from '@drone/hub-model';
import {
  SHORTCUT_DEFINITIONS,
  cloneDefaultShortcutBindings,
  formatShortcutBinding,
  isShortcutMatch,
  migrateChatComposerShortcuts,
  migrateCompanionShortcut,
  migrateFormerPullRequestsShortcut,
  migrateLiveDictationDeliveryShortcut,
  sanitizeSingleShortcutBinding,
  sanitizeShortcutBindings,
  shortcutBindingFromKeyboardEvent,
} from '../src/droneHub/app/shortcuts';

describe('shortcut defaults', () => {
  test('Z and C step back and forward on the canvas without taking those keys elsewhere', () => {
    const defaults = cloneDefaultShortcutBindings();
    expect(formatShortcutBinding(defaults.canvasBack)).toBe(formatShortcutBinding(defaults.markSelectedDronesUnread));
    expect(formatShortcutBinding(defaults.canvasForward)).toBe(formatShortcutBinding(defaults.openChangesTab));
    expect(defaults.canvasBack?.key).toBe('z');
    expect(defaults.canvasForward?.key).toBe('c');
    // Outside the canvas the first matching definition runs, which must stay the app-wide action.
    const ids = SHORTCUT_DEFINITIONS.map((definition) => definition.id);
    const firstMatch = (key: string) =>
      SHORTCUT_DEFINITIONS.find((definition) =>
        isShortcutMatch(defaults[definition.id], { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }),
      )?.id;
    expect(firstMatch('z')).toBe('markSelectedDronesUnread');
    expect(firstMatch('c')).toBe('openChangesTab');
    expect(ids).toEqual([...DRONE_HUB_SHORTCUT_ACTION_IDS]);
  });

  test('retains the historical D migration to fork promotion and moves default file dictation to Shift+D without taking custom bindings', () => {
    const defaults = cloneDefaultShortcutBindings();
    defaults.toggleSideChatMain = { key: 'd', mod: false, ctrl: false, meta: false, alt: false, shift: false };
    const old = { ...defaults, toggleFileDictation: { ...defaults.toggleSideChatMain } } as Record<string, unknown>;
    delete old.toggleSideChatMain;
    delete old.navigateBack;
    delete old.navigateForward;
    expect(migrateChatComposerShortcuts(old)).toMatchObject({ toggleSideChatMain: defaults.toggleSideChatMain, toggleFileDictation: defaults.toggleFileDictation });
    old.toggleFileDictation = { ...defaults.toggleSideChatMain, key: 'k' };
    old.openHome = defaults.toggleSideChatMain;
    expect(migrateChatComposerShortcuts(old)).toMatchObject({ toggleSideChatMain: null, toggleFileDictation: { key: 'k' }, openHome: defaults.toggleSideChatMain });
    expect(migrateChatComposerShortcuts(defaults)).toBe(defaults);
  });
  test('retains the historical fork migration without taking custom shortcuts', () => {
    const defaults = cloneDefaultShortcutBindings();
    const r = { key: 'r', mod: false, ctrl: false, meta: false, alt: false, shift: false };
    const old = { ...defaults, clearChatComposer: r } as Record<string, unknown>;
    delete old.createSideChat;
    delete old.openQuickActions;
    expect(migrateChatComposerShortcuts(old)).toMatchObject({ createSideChat: r, clearChatComposer: defaults.clearChatComposer });
    old.clearChatComposer = { ...r, key: 'k' };
    old.openHome = r;
    expect(migrateChatComposerShortcuts(old)).toMatchObject({ createSideChat: null, clearChatComposer: { key: 'k' }, openHome: r });
  });

  test('keeps the host and browser action lists in sync', () => {
    expect(SHORTCUT_DEFINITIONS.map((definition) => definition.id)).toEqual([
      ...DRONE_HUB_SHORTCUT_ACTION_IDS,
    ]);
  });

  test('reserves default numbers for Companion while keeping the other shortcuts', () => {
    const defaults = cloneDefaultShortcutBindings();
    expect(defaults.createDraftDrone).toBeNull();
    expect(defaults.createDraftGroup).toBeNull();
    expect(defaults.createDraftDroneInCurrentGroup).toBeNull();
    expect(defaults.createDroneChat).toBeNull();
    expect(defaults.cloneDroneChat).toBeNull();
    expect(defaults.toggleSelectedDronePinned).toBeNull();
    expect(defaults.moveSelectedDroneToTop).toBeNull();
    expect(defaults.toggleSelectedDronesToDo).toBeNull();
    expect(defaults.markSelectedDronesUnread).toEqual({
      key: 'z',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.focusPrimaryChatInput).toEqual({
      key: 'enter',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.sendActiveChatComposer).toEqual({
      key: 's',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.toggleRightPanelWidth).toBeNull();
    expect(defaults.toggleChatComposerEditorMode).toEqual({
      key: 'e',
      mod: false,
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(
      isShortcutMatch(defaults.toggleChatComposerEditorMode, {
        key: 'e',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(defaults.toggleChatVoiceRecording).toEqual({
      key: 'q',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.toggleChatVoiceRecordingPause).toEqual({
      key: 'w',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.discardChatVoiceRecording).toEqual({
      key: 'e',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.clearChatComposer).toEqual({
      key: 'r',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: true,
    });
    expect(defaults.toggleContinuousDictation).toEqual({
      key: 't',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.toggleFileDictation).toEqual({
      key: 'd',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: true,
    });
    expect(defaults.openPullRequestsTab).toBeNull();
    expect(defaults.openTerminalTab).toBeNull();
    expect(defaults.toggleCompanion).toEqual({
      key: '`',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.applyCompanionProposal).toEqual({
      key: 'capslock',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(formatShortcutBinding(defaults.applyCompanionProposal)).toBe('Caps Lock');
    expect(defaults.toggleVoiceClipboardRecording).toBeNull();
    expect(defaults.openHoveredGroupMultiChat).toEqual({
      key: 'g',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(defaults.openQuickOpen).toEqual({
      key: 'p',
      mod: true,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });    expect(defaults.createUntitledFile).toEqual({
      key: 'n',
      mod: true,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
  });

  test('captures and matches portable shortcuts with multiple modifiers', () => {
    const binding = shortcutBindingFromKeyboardEvent(
      { key: 'P', ctrlKey: true, metaKey: false, altKey: true, shiftKey: true },
      { preferPortablePrimaryModifier: true },
    );

    expect(binding).toEqual({ key: 'p', mod: true, ctrl: false, meta: false, alt: true, shift: true });
    expect(formatShortcutBinding(binding)).toBe('Ctrl/Cmd+Alt+Shift+P');
    expect(isShortcutMatch(binding, { key: 'p', ctrlKey: true, metaKey: false, altKey: true, shiftKey: true })).toBe(true);
    expect(isShortcutMatch(binding, { key: 'p', ctrlKey: false, metaKey: true, altKey: true, shiftKey: true })).toBe(true);
    expect(isShortcutMatch(binding, { key: 'p', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true })).toBe(false);
  });

  test('keeps numpad keys distinct from number-row keys', () => {
    const binding = shortcutBindingFromKeyboardEvent({
      key: '1',
      code: 'Numpad1',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    });

    expect(binding?.key).toBe('num1');
    expect(formatShortcutBinding(binding)).toBe('Numpad 1');
    expect(
      isShortcutMatch(binding, {
        key: '1',
        code: 'Numpad1',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(
      isShortcutMatch(binding, {
        key: '1',
        code: 'Digit1',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(false);
  });

  test('restores and accepts customization of the full-editor shortcut', () => {
    expect(sanitizeShortcutBindings({}).toggleChatComposerEditorMode).toEqual(
      cloneDefaultShortcutBindings().toggleChatComposerEditorMode,
    );

    expect(
      sanitizeShortcutBindings({
        toggleChatComposerEditorMode: {
          key: 'u',
          mod: true,
          ctrl: false,
          meta: false,
          alt: true,
          shift: false,
        },
      }).toggleChatComposerEditorMode,
    ).toEqual({
      key: 'u',
      mod: true,
      ctrl: false,
      meta: false,
      alt: true,
      shift: false,
    });
  });

  test('preserves an explicit unbound value when updating one shortcut', () => {
    const current = {
      key: 'q',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    };

    expect(sanitizeSingleShortcutBinding(null, current)).toBeNull();
    expect(sanitizeSingleShortcutBinding(undefined, current)).toEqual(current);
  });

  test('moves the former default R binding from pull requests to continuous dictation', () => {
    expect(
      migrateFormerPullRequestsShortcut({
        openPullRequestsTab: {
          key: 'r',
          mod: false,
          ctrl: false,
          meta: false,
          alt: false,
          shift: false,
        },
      }),
    ).toMatchObject({
      toggleContinuousDictation: {
        key: 'r',
        mod: false,
        ctrl: false,
        meta: false,
        alt: false,
        shift: false,
      },
      openPullRequestsTab: null,
    });

    const explicitlyConfigured = {
      toggleContinuousDictation: null,
      openPullRequestsTab: {
        key: 'r',
        mod: false,
        ctrl: false,
        meta: false,
        alt: false,
        shift: false,
      },
    };
    expect(migrateFormerPullRequestsShortcut(explicitlyConfigured)).toBe(explicitlyConfigured);
  });

  test('moves the former default backtick binding from voice clipboard to Companion', () => {
    expect(migrateCompanionShortcut({
      toggleVoiceClipboardRecording: {
        key: '`', mod: false, ctrl: false, meta: false, alt: false, shift: false,
      },
    })).toMatchObject({
      toggleCompanion: {
        key: '`', mod: false, ctrl: false, meta: false, alt: false, shift: false,
      },
      toggleVoiceClipboardRecording: null,
    });
  });

  test('moves the former QWERT shortcuts to chat composer voice controls', () => {
    expect(migrateChatComposerShortcuts({
      toggleSelectedDronePinned: { key: 'q', mod: false, ctrl: false, meta: false, alt: false, shift: false },
      moveSelectedDroneToTop: { key: 'w', mod: false, ctrl: false, meta: false, alt: false, shift: false },
      createDraftGroup: { key: 'e', mod: false, ctrl: false, meta: false, alt: false, shift: false },
      toggleContinuousDictation: { key: 'r', mod: false, ctrl: false, meta: false, alt: false, shift: false },
      openTerminalTab: { key: 't', mod: false, ctrl: false, meta: false, alt: false, shift: false },
    })).toMatchObject({
      toggleSelectedDronePinned: null,
      moveSelectedDroneToTop: null,
      createDraftGroup: null,
      toggleChatVoiceRecording: { key: 'q' },
      toggleChatVoiceRecordingPause: { key: 'w' },
      discardChatVoiceRecording: { key: 'e' },
      clearChatComposer: { key: 'r' },
      toggleContinuousDictation: { key: 't' },
      openTerminalTab: null,
    });
  });

  test('moves the former S workspace shortcut to send chat message', () => {
    expect(migrateChatComposerShortcuts({
      toggleRightPanelWidth: {
        key: 's', mod: false, ctrl: false, meta: false, alt: false, shift: false,
      },
    })).toMatchObject({
      sendActiveChatComposer: { key: 's', mod: false },
      toggleRightPanelWidth: null,
    });
  });

  test('preserves a customized workspace shortcut when adding send chat message', () => {
    expect(migrateChatComposerShortcuts({
      toggleRightPanelWidth: {
        key: 'j', mod: false, ctrl: false, meta: false, alt: false, shift: false,
      },
    })).toMatchObject({
      sendActiveChatComposer: { key: 's', mod: false },
      toggleRightPanelWidth: { key: 'j', mod: false },
    });
  });

  test('preserves customized bindings while adding the composer shortcuts', () => {
    expect(migrateChatComposerShortcuts({
      toggleSelectedDronePinned: { key: 'q', mod: true, ctrl: false, meta: false, alt: false, shift: false },
      moveSelectedDroneToTop: { key: 'j', mod: false, ctrl: false, meta: false, alt: false, shift: false },
      createDraftGroup: null,
      toggleContinuousDictation: { key: 'u', mod: false, ctrl: false, meta: false, alt: false, shift: false },
      openTerminalTab: { key: 'y', mod: false, ctrl: false, meta: false, alt: false, shift: false },
    })).toMatchObject({
      toggleSelectedDronePinned: { key: 'q', mod: true },
      moveSelectedDroneToTop: { key: 'j' },
      createDraftGroup: null,
      toggleContinuousDictation: { key: 'u' },
      openTerminalTab: { key: 'y' },
      toggleChatVoiceRecording: { key: 'q', mod: false },
      toggleChatVoiceRecordingPause: { key: 'w' },
      discardChatVoiceRecording: { key: 'e' },
      clearChatComposer: { key: 'r' },
    });
  });

  test('keeps E available to the global shortcut while the Changes editor is open', () => {
    const changesDockSource = readFileSync(
      new URL('../src/droneHub/changes/DroneChangesDock.tsx', import.meta.url),
      'utf8',
    );

    expect(changesDockSource).not.toContain("key === 'e'");
    expect(changesDockSource).not.toContain('Open in editor (E)');
  });

  test('resolves the root-drone shortcut repository through the sidebar selection', () => {
    const lifecycleSource = readFileSync(
      new URL('../src/droneHub/app/use-drone-hub-lifecycle-effects.ts', import.meta.url),
      'utf8',
    );
    const sidebarSource = readFileSync(
      new URL('../src/droneHub/app/DroneSidebar.tsx', import.meta.url),
      'utf8',
    );

    expect(lifecycleSource).toContain('requestSidebarRootDroneDraft()');
    expect(sidebarSource).toContain(
      "onOpenDraftChatComposer({ ...selectedDroneDraftLocation, group: '' })",
    );
  });
});

describe('live dictation Queue/ASAP shortcut', () => {
  const f = { key: 'f', mod: false, ctrl: false, meta: false, alt: false, shift: false };

  test('is F for existing bindings that leave F free, once', () => {
    const migrated = migrateLiveDictationDeliveryShortcut({ openCanvasTab: { ...f, key: 'x' } }) as Record<string, unknown>;
    expect(migrated.toggleLiveDictationDelivery).toEqual(f);
    expect(migrateLiveDictationDeliveryShortcut(migrated)).toBe(migrated);
  });

  test('stays unbound when F already does something else', () => {
    const migrated = migrateLiveDictationDeliveryShortcut({ openFilesTab: f }) as Record<string, unknown>;
    expect(migrated.toggleLiveDictationDelivery).toBeNull();
    expect(sanitizeShortcutBindings(migrated).openFilesTab).toEqual(f);
  });
});
