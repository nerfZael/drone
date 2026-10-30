import { WINDOW_LAYOUT_SLOTS } from '@drone/hub-model';
import { executeWorkspacePreset } from './executeWorkspacePreset';
import { workspacePresetTarget } from './workspace-preset-target';
import type { QuickActionId } from './quick-action-menu';
import React from 'react';
import { flushSync } from 'react-dom';
import { createQuickActionController, type QuickActionUnavailable } from './quick-action-menu';
import { requestAlignFloatingChats, requestSideChat } from './side-chat-events';
import { focusedSideChatMainControl, toggleFocusedSideChatMain } from './side-chat-main-shortcut';
import type { DroneSummary, PendingPrompt, TranscriptItem } from '../types';
import type { DraftChatState, DroneErrorModalState, StartupSeedState } from './app-types';
import type { RightPanelTab } from './app-config';
import { isStartupSeedFresh } from './app-config';
import type { ShortcutActionId, ShortcutBindingMap } from './shortcuts';
import { SHORTCUT_DEFINITIONS, isShortcutMatch, formatShortcutBinding } from './shortcuts';
import { isDroneStartingOrSeeding } from './helpers';
import {
  shouldDispatchEditableShortcutAction,
  shouldHandoffDraftChatWorkspace,
} from './lifecycle-effect-helpers';
import { APP_SHORTCUT_BOUNDARY_SELECTOR } from './AppShortcutBoundary';
import { useDropdownDismiss } from '../../ui/dropdown';
import { requestSidebarChatGroup, requestSidebarGroupDraft } from './sidebar-group-draft-events';
import { requestSidebarRootDroneDraft } from './sidebar-drone-draft-events';
import { useLiveDictation } from '../chat/LiveDictationContext';
import { useActiveComposer } from '../chat/ActiveComposerContext';
import { isChatVoiceShortcutDoubleTap } from '../chat/chat-voice-shortcut';
import { recordingSideChatShortcut } from '../chat/chat-send-shortcuts';
import { toggleCurrentChatComposerEditorMode } from '../chat/chat-composer-editor-mode-shortcut';
import { useFileDictation } from '../files/FileDictationContext';
import { COMPANION_WINDOW_SHORTCUT_CANCEL } from '../companion/companion-window-shortcuts';
import { useCompanion } from '../companion/CompanionContext';
import {
  COMPANION_SHORTCUT_DOUBLE_TAP_MS,
  companionProposalShortcutGesture,
  type CompanionShortcutEvent,
  shouldConsumeCompanionProposalShortcut,
} from '../companion/companion-shortcut';
import {
  activeGlobalShortcutBindings,
} from './global-shortcut-state';
import { useGlobalShortcutClient } from './use-global-shortcut-client';

type Updater<T> = T | ((prev: T) => T);
type Setter<T> = (next: Updater<T>) => void;
type RequestJson = <T>(url: string, init?: RequestInit) => Promise<T>;

type LlmSettingsLike =
  | {
      provider?: { selected?: 'openai' | 'gemini' | 'codex' | 'openrouter' | 'cerebras' };
      namingProvider?: 'openai' | 'gemini' | 'codex' | 'openrouter' | 'cerebras';
      openai?: { hasKey?: boolean };
      gemini?: { hasKey?: boolean };
      codex?: { hasKey?: boolean };
      openrouter?: { hasKey?: boolean };
      cerebras?: { hasKey?: boolean };
    }
  | null
  | undefined;

type UseDroneHubLifecycleEffectsArgs = {
  quickActionUnavailable: QuickActionUnavailable;
  terminalMenuRef: React.RefObject<HTMLDivElement | null>;
  terminalMenuOpen: boolean;
  setTerminalMenuOpen: Setter<boolean>;
  headerOverflowRef: React.RefObject<HTMLDivElement | null>;
  headerOverflowOpen: boolean;
  setHeaderOverflowOpen: Setter<boolean>;
  droneErrorModal: DroneErrorModalState | null;
  setDroneErrorModal: Setter<DroneErrorModalState | null>;
  openHome: () => void;
  navigateBack: () => boolean;
  navigateForward: () => boolean;
  openDraftChatComposer: (opts?: { repoPath?: string | null; group?: string | null }) => void;
  openCurrentGroupDraftChatComposer: () => boolean;
  createDroneChatFromShortcut: () => Promise<boolean>;
  cloneDroneChatFromShortcut: () => Promise<boolean>;
  toggleSelectedDronePinnedFromShortcut: () => boolean;
  moveSelectedDroneToTopFromShortcut: () => boolean;
  toggleSelectedDronesToDoFromShortcut: () => boolean;
  openGroupMultiChat: (group: string) => void;
  openSidebarVisibleMultiChat: () => void;
  openQuickOpenFromShortcut: () => boolean;
  createUntitledFileFromShortcut: () => boolean;
  toggleVoiceClipboardRecording: () => boolean;
  draftCreateOpen: boolean;
  draftCreateNameRef: React.RefObject<HTMLInputElement | null>;
  draftChat: DraftChatState | null;
  setDraftCreateOpen: Setter<boolean>;
  setDraftCreateError: Setter<string | null>;
  setDraftCreating: Setter<boolean>;
  setDraftCreateName: Setter<string>;
  setDraftCreateGroup: Setter<string>;
  setDraftCreateParentDroneId: Setter<string | null>;
  setDraftNameSuggesting: Setter<boolean>;
  setDraftSuggestedName: Setter<string>;
  setDraftNameSuggestionError: Setter<string | null>;
  draftNameSuggestSeqRef: React.MutableRefObject<number>;
  rightPanelTab: RightPanelTab;
  requestRightPanelTab: (tab: RightPanelTab) => void;
  setSidebarCollapsed: Setter<boolean>;
  toggleSidebarCollapsedManually: () => void;
  shortcutBindings: ShortcutBindingMap;
  llmSettings: LlmSettingsLike;
  requestJson: RequestJson;
  showNameSuggestionFailureToast: (error: unknown) => void;
  chatUiMode: 'transcript' | 'cli';
  chatUiModeRef: React.MutableRefObject<'transcript' | 'cli'>;
  setStartupSeedByDrone: Setter<Record<string, StartupSeedState>>;
  drones: DroneSummary[];
  transcripts: TranscriptItem[] | null;
  visiblePendingPromptsWithStartup: PendingPrompt[];
  sessionText: string;
  prevOutputLenRef: React.MutableRefObject<number>;
  pinnedToBottomRef: React.MutableRefObject<boolean>;
  outputScrollRef: React.RefObject<HTMLDivElement | null>;
  updatePinned: (el: HTMLDivElement | null) => void;
  currentDrone: DroneSummary | null;
  selectedDrone: string | null;
  selectedChat: string;
  draftCreating: boolean;
  draftAutoRenaming: boolean;
  setDraftChat: Setter<DraftChatState | null>;
  onDeleteSelectedDroneFromInputShortcut: () => boolean;
  onMarkSelectedDronesUnreadShortcut: () => boolean;
};

export function useDroneHubLifecycleEffects({
  quickActionUnavailable,
  terminalMenuRef,
  terminalMenuOpen,
  setTerminalMenuOpen,
  headerOverflowRef,
  headerOverflowOpen,
  setHeaderOverflowOpen,
  droneErrorModal,
  setDroneErrorModal,
  openHome,
  navigateBack,
  navigateForward,
  openDraftChatComposer,
  openCurrentGroupDraftChatComposer,
  createDroneChatFromShortcut,
  cloneDroneChatFromShortcut,
  toggleSelectedDronePinnedFromShortcut,
  moveSelectedDroneToTopFromShortcut,
  toggleSelectedDronesToDoFromShortcut,
  openGroupMultiChat,
  openSidebarVisibleMultiChat,
  openQuickOpenFromShortcut,
  createUntitledFileFromShortcut,
  toggleVoiceClipboardRecording,
  draftCreateOpen,
  draftCreateNameRef,
  draftChat,
  setDraftCreateOpen,
  setDraftCreateError,
  setDraftCreating,
  setDraftCreateName,
  setDraftCreateGroup,
  setDraftCreateParentDroneId,
  setDraftNameSuggesting,
  setDraftSuggestedName,
  setDraftNameSuggestionError,
  draftNameSuggestSeqRef,
  rightPanelTab,
  requestRightPanelTab,
  setSidebarCollapsed,
  toggleSidebarCollapsedManually,
  shortcutBindings,
  llmSettings,
  requestJson,
  showNameSuggestionFailureToast,
  chatUiMode,
  chatUiModeRef,
  setStartupSeedByDrone,
  drones,
  transcripts,
  visiblePendingPromptsWithStartup,
  sessionText,
  prevOutputLenRef,
  pinnedToBottomRef,
  outputScrollRef,
  updatePinned,
  currentDrone,
  selectedDrone,
  selectedChat,
  draftCreating,
  draftAutoRenaming,
  setDraftChat,
  onDeleteSelectedDroneFromInputShortcut,
  onMarkSelectedDronesUnreadShortcut,
}: UseDroneHubLifecycleEffectsArgs) {
  const presetDroneRef = React.useRef(currentDrone?.id);
  presetDroneRef.current = currentDrone?.id;
  const quickActionHandlerRef = React.useRef<(action: QuickActionId) => void | Promise<void>>(() => {});
  const quickActionUnavailableRef = React.useRef(quickActionUnavailable);
  quickActionUnavailableRef.current = quickActionUnavailable;
  const [quickActions] = React.useState(() => createQuickActionController(
    (action) => quickActionHandlerRef.current(action),
    (update) => flushSync(update),
  ));
  const companion = useCompanion();
  const companionShortcutRef = React.useRef(companion?.handleShortcut);
  companionShortcutRef.current = companion?.handleShortcut;
  const localCompanionKeyRef = React.useRef<string | null>(null);
  const applyCompanionProposal = companion?.executeProposal;
  const toggleCompanionAutoApprove = companion?.status === 'idle'
    ? undefined
    : companion?.toggleAutoApprove;
  const canApplyCompanionProposal = Boolean(
    companion?.proposal &&
    !companion.autoApprove &&
    companion.proposal.operations.length > 0 &&
    companion.proposalDefaultRepoPath !== null &&
    !companion.proposalExecuting &&
    companion.proposalExecution === null &&
    !['starting', 'recording', 'transcribing', 'working'].includes(companion.status),
  );
  const applyCompanionProposalRef = React.useRef(applyCompanionProposal);
  const canApplyCompanionProposalRef = React.useRef(canApplyCompanionProposal);
  const companionProposalRef = React.useRef(companion?.proposal ?? null);
  applyCompanionProposalRef.current = applyCompanionProposal;
  canApplyCompanionProposalRef.current = canApplyCompanionProposal;
  companionProposalRef.current = companion?.proposal ?? null;
  const lastCompanionProposalShortcutAtRef = React.useRef(0);
  const pendingCompanionProposalApplyTimerRef = React.useRef<number | null>(null);
  const lastChatVoiceShortcutAtRef = React.useRef(0);
  const pendingRootVoiceDraftFocusKeyRef = React.useRef<string | null | undefined>(undefined);
  const pendingRootVoiceFrameRef = React.useRef<number | null>(null);
  const cancelPendingRootVoiceStart = React.useCallback((): boolean => {
    const hadPendingDraft = pendingRootVoiceDraftFocusKeyRef.current !== undefined;
    const pendingFrame = pendingRootVoiceFrameRef.current;
    pendingRootVoiceDraftFocusKeyRef.current = undefined;
    pendingRootVoiceFrameRef.current = null;
    if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
    return hadPendingDraft || pendingFrame !== null;
  }, []);
  const runCompanionShortcut = React.useCallback((event?: CompanionShortcutEvent): boolean => {
    if (!companionShortcutRef.current) return false;
    companionShortcutRef.current(event);
    return true;
  }, []);
  React.useEffect(() => () => {
    if (pendingCompanionProposalApplyTimerRef.current !== null) {
      window.clearTimeout(pendingCompanionProposalApplyTimerRef.current);
    }
  }, []);
  const liveDictation = useLiveDictation();
  const toggleContinuousDictation = liveDictation?.toggle;
  const liveDictationDeliveryRef = React.useRef(liveDictation);
  liveDictationDeliveryRef.current = liveDictation;
  const activeComposer = useActiveComposer();
  const toggleActiveComposerVoiceRecording = activeComposer.toggleVoiceRecording;
  const toggleFileDictation = useFileDictation()?.toggle;
  const outputScrollContextRef = React.useRef<string>('');
  const globalShortcutActionHandlerRef = useGlobalShortcutClient();
  useDropdownDismiss(terminalMenuRef, terminalMenuOpen, setTerminalMenuOpen);
  useDropdownDismiss(headerOverflowRef, headerOverflowOpen, setHeaderOverflowOpen);

  React.useEffect(() => {
    const previousFocusKey = pendingRootVoiceDraftFocusKeyRef.current;
    if (previousFocusKey === undefined) return;
    const nextFocusKey = draftChat?.focusKey ?? null;
    if (!nextFocusKey || nextFocusKey === previousFocusKey) return;
    pendingRootVoiceDraftFocusKeyRef.current = undefined;

    const frame = window.requestAnimationFrame(() => {
      pendingRootVoiceFrameRef.current = null;
      const primaryInput = document.querySelector<HTMLElement>(
        '[data-chat-input-focus-id="primary-chat"]',
      );
      if (!primaryInput || primaryInput.getClientRects().length === 0) return;
      primaryInput.focus();
      if (primaryInput instanceof HTMLTextAreaElement) {
        const end = primaryInput.value.length;
        primaryInput.setSelectionRange(end, end);
      }
      toggleActiveComposerVoiceRecording();
    });
    pendingRootVoiceFrameRef.current = frame;
    return () => {
      if (pendingRootVoiceFrameRef.current !== frame) return;
      window.cancelAnimationFrame(frame);
      pendingRootVoiceFrameRef.current = null;
    };
  }, [draftChat?.focusKey, toggleActiveComposerVoiceRecording]);

  React.useEffect(() => {
    if (!droneErrorModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDroneErrorModal(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [droneErrorModal, setDroneErrorModal]);

  React.useEffect(() => {
    const focusPrimaryChatInput = (preferMain: boolean = false): boolean => {
      const modalOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      if (modalOpen) return false;
      const targetId = preferMain ? null : activeComposer.ensureTargetId();
      const scope = targetId ? [...document.querySelectorAll<HTMLElement>('[data-active-composer-id]')]
        .find((element) => element.dataset.activeComposerId === targetId) : null;
      const primaryInput = preferMain
        ? document.querySelector<HTMLElement>('[data-main-workspace-chat] [data-chat-input-focus-id], [data-chat-input-focus-id="primary-chat"]')
        : scope?.querySelector<HTMLElement>('textarea, [contenteditable="true"]');
      if (!primaryInput) return false;
      if (primaryInput.getClientRects().length === 0) return false;
      primaryInput.focus();
      if (primaryInput instanceof HTMLTextAreaElement) {
        const end = primaryInput.value.length;
        primaryInput.setSelectionRange(end, end);
      }
      return true;
    };

    const focusPrimaryChatInputWithRetry = (remainingAttempts: number = 10) => {
      if (focusPrimaryChatInput(true) || remainingAttempts <= 0) return;
      window.setTimeout(() => {
        window.requestAnimationFrame(() => {
          focusPrimaryChatInputWithRetry(remainingAttempts - 1);
        });
      }, 30);
    };

    const openRootDraftAndStartVoiceRecording = () => {
      cancelPendingRootVoiceStart();
      pendingRootVoiceDraftFocusKeyRef.current = draftChat?.focusKey ?? null;
      activeComposer.discardVoiceRecording();
      if (!requestSidebarRootDroneDraft()) openDraftChatComposer({ group: '' });
    };

    const runChatVoiceShortcut = (): boolean => {
      if (cancelPendingRootVoiceStart()) {
        lastChatVoiceShortcutAtRef.current = 0;
        return true;
      }
      if (activeComposer.hasVoiceShortcutOverride()) {
        // Q stops live dictation; a quick second Q must not count as a double-tap that opens a new drone.
        lastChatVoiceShortcutAtRef.current = 0;
        return activeComposer.toggleVoiceRecording();
      }
      const now = Date.now();
      if (isChatVoiceShortcutDoubleTap(lastChatVoiceShortcutAtRef.current, now)) {
        lastChatVoiceShortcutAtRef.current = 0;
        openRootDraftAndStartVoiceRecording();
        return true;
      }
      const handled = activeComposer.toggleVoiceRecording();
      lastChatVoiceShortcutAtRef.current = now;
      return handled;
    };

    const applyCompanionProposalNow = (
      expectedProposal = companionProposalRef.current,
    ): boolean => {
      const execute = applyCompanionProposalRef.current;
      if (
        !execute ||
        !expectedProposal ||
        companionProposalRef.current !== expectedProposal ||
        !canApplyCompanionProposalRef.current
      ) return false;
      void execute();
      return true;
    };

    const runCompanionProposalShortcut = (): boolean => {
      const binding = shortcutBindings.applyCompanionProposal;
      if (binding?.key !== 'capslock') return applyCompanionProposalNow();
      const now = Date.now();
      if (
        companionProposalShortcutGesture(lastCompanionProposalShortcutAtRef.current, now) ===
        'toggle-auto-approve'
      ) {
        lastCompanionProposalShortcutAtRef.current = 0;
        if (pendingCompanionProposalApplyTimerRef.current !== null) {
          window.clearTimeout(pendingCompanionProposalApplyTimerRef.current);
          pendingCompanionProposalApplyTimerRef.current = null;
        }
        toggleCompanionAutoApprove?.();
        return true;
      }
      lastCompanionProposalShortcutAtRef.current = now;
      const proposalAtTap = companionProposalRef.current;
      pendingCompanionProposalApplyTimerRef.current = window.setTimeout(() => {
        pendingCompanionProposalApplyTimerRef.current = null;
        lastCompanionProposalShortcutAtRef.current = 0;
        applyCompanionProposalNow(proposalAtTap);
      }, COMPANION_SHORTCUT_DOUBLE_TAP_MS);
      return true;
    };

    const openRightPanelTabFromShortcut = (tab: RightPanelTab) => {
      if (!currentDrone) return;
      requestRightPanelTab(tab);
    };

    const getHoveredSidebarGroup = (): string | null => {
      const hovered = document.querySelector<HTMLElement>('[data-drone-sidebar-group]:hover');
      const group = String(hovered?.dataset.droneSidebarGroup ?? '').trim();
      return group || null;
    };

    const isSidebarHovered = (): boolean =>
      Boolean(document.querySelector('[data-drone-sidebar-root]:hover'));

    const shortcutActionHandlers: Record<ShortcutActionId, () => boolean> = {
      openQuickActions: () => {
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
        const unavailable: QuickActionUnavailable = { ...quickActionUnavailableRef.current };
        if (!workspacePresetTarget(currentDrone?.id)) {
          unavailable.closeDockedWindows = 'Select an available desktop drone workspace';
          for (const slot of WINDOW_LAYOUT_SLOTS) {
            unavailable[`saveLayout${slot}`] = 'Select an available desktop drone workspace';
            unavailable[`loadLayout${slot}`] = 'Select an available desktop drone workspace';
          }
        }
        const activeSide = document.querySelector<HTMLElement>('[data-side-chat-active]');
        const sideScopes = [...document.querySelectorAll<HTMLElement>('[data-side-chat-name]')];
        const scope = activeSide
          ? sideScopes.find((element) => element.dataset.sideChatName === activeSide.dataset.sideChatName && element.querySelector('[data-side-chat-checkpoint-id], [data-side-chat-move]'))
          : document.querySelector<HTMLElement>('[data-main-workspace-chat]');
        if (!scope?.querySelector<HTMLElement>('[data-side-chat-checkpoint-id]')?.dataset.sideChatCheckpointId) {
          unavailable.createSideChat = 'Needs a completed assistant answer';
        }
        if (!focusedSideChatMainControl()) {
          unavailable.toggleSideChatMain = 'Select an available side chat';
        }
        if (!document.querySelector('[data-main-workspace-chat]')?.closest('[data-drone-workspace-root]')
          ?.querySelector('.dv-resize-container [data-side-chat-name]')) {
          unavailable.alignFloatingChats = 'No floating chats to align';
        }
        const sourceChatName = scope?.dataset.chatName ?? activeSide?.dataset.sideChatName ?? selectedChat;
        quickActions.open(unavailable, sourceChatName ? { createSideChat: `Clone “${sourceChatName}” to side chat` } : {});
        return true;
      },
      navigateBack,
      navigateForward,
      openHome: () => {
        openHome();
        return true;
      },
      createDraftDrone: () => {
        if (!requestSidebarRootDroneDraft()) openDraftChatComposer({ group: '' });
        return true;
      },
      createDraftGroup: () => requestSidebarGroupDraft(),
      createChatGroup: () => {
        if (!currentDrone) return false;
        setSidebarCollapsed(false);
        return requestSidebarChatGroup(currentDrone.id);
      },
      alignFloatingChats: () => currentDrone ? requestAlignFloatingChats(currentDrone.id) : false,
      createDraftDroneInCurrentGroup: () => openCurrentGroupDraftChatComposer(),
      createDroneChat: () => {
        void (async () => {
          const created = await createDroneChatFromShortcut();
          if (!created) return;
          focusPrimaryChatInputWithRetry();
        })();
        return true;
      },
      cloneDroneChat: () => {
        void cloneDroneChatFromShortcut();
        return true;
      },
      createSideChat: () => currentDrone ? requestSideChat(currentDrone.id) : false,
      toggleSideChatMain: () => toggleFocusedSideChatMain(),
      toggleSelectedDronePinned: () => toggleSelectedDronePinnedFromShortcut(),
      moveSelectedDroneToTop: () => moveSelectedDroneToTopFromShortcut(),
      toggleSelectedDronesToDo: () => toggleSelectedDronesToDoFromShortcut(),
      focusPrimaryChatInput: () => focusPrimaryChatInput(),
      sendActiveChatComposer: () => activeComposer.sendMessage(),
      // These actions run in the capture handler below so editor shortcut boundaries
      // cannot swallow them and dialogs can explicitly suppress them.
      toggleChatComposerEditorMode: () => false,
      toggleChatVoiceRecording: () => runChatVoiceShortcut(),
      toggleChatVoiceRecordingPause: () => activeComposer.toggleVoiceRecordingPause(),
      discardChatVoiceRecording: () => {
        const canceledPendingStart = cancelPendingRootVoiceStart();
        return activeComposer.discardVoiceRecording() || canceledPendingStart;
      },
      clearChatComposer: () => activeComposer.clearComposer(),
      toggleContinuousDictation: () => {
        if (!toggleContinuousDictation) return false;
        void toggleContinuousDictation();
        return true;
      },
      toggleLiveDictationDelivery: () => {
        // Only while live dictation runs; otherwise the key stays free for whatever else it does.
        const live = liveDictationDeliveryRef.current;
        if (!live || live.status === 'idle' || live.status === 'error') return false;
        live.setDeliveryMode(live.settings.deliveryMode === 'queue' ? 'asap' : 'queue');
        return true;
      },
      toggleFileDictation: () => {
        if (!toggleFileDictation) return false;
        void toggleFileDictation();
        return true;
      },
      snipCompanion: () => { window.dispatchEvent(new CustomEvent('companion-capture', { detail: 'region' })); return true; },
      captureCompanionScreen: () => { window.dispatchEvent(new CustomEvent('companion-capture', { detail: 'screen' })); return true; },
      toggleCompanion: () => {
        return runCompanionShortcut();
      },
      applyCompanionProposal: () => {
        return runCompanionProposalShortcut();
      },
      toggleVoiceClipboardRecording: () => toggleVoiceClipboardRecording(),
      toggleDesktopRecording: () => { window.dispatchEvent(new CustomEvent('drone-hub:toggle-desktop-recording')); return true; },
      markSelectedDronesUnread: () => onMarkSelectedDronesUnreadShortcut(),
      toggleSidebarCollapsed: () => {
        toggleSidebarCollapsedManually();
        return true;
      },
      toggleRightPanelWidth: () => {
        requestRightPanelTab(rightPanelTab);
        return true;
      },
      openHoveredGroupMultiChat: () => {
        const group = getHoveredSidebarGroup();
        if (group) {
          openGroupMultiChat(group);
          return true;
        }
        if (!isSidebarHovered()) return false;
        openSidebarVisibleMultiChat();
        return true;
      },
      openPullRequestsTab: () => {
        openRightPanelTabFromShortcut('prs');
        return true;
      },
      openChangesTab: () => {
        openRightPanelTabFromShortcut('changes');
        return true;
      },
      openCanvasTab: () => {
        openRightPanelTabFromShortcut('canvas');
        return true;
      },
      openBrowserTab: () => {
        openRightPanelTabFromShortcut('preview');
        return true;
      },
      openFilesTab: () => {
        openRightPanelTabFromShortcut('editor');
        return true;
      },
      openQuickOpen: () => openQuickOpenFromShortcut(),
      createUntitledFile: () => createUntitledFileFromShortcut(),
      openTerminalTab: () => {
        openRightPanelTabFromShortcut('terminal');
        return true;
      },
      // The canvas handles these while it has focus.
      canvasBack: () => false,
      canvasForward: () => false,
    };

    quickActionHandlerRef.current = (actionId) => {
      if (actionId === 'closeDockedWindows') {
        const target = workspacePresetTarget(currentDrone?.id);
        if (!target) throw new Error('Select an available desktop drone workspace.');
        target.closeDockedWindows();
        return;
      }
      if (/^(save|load)Layout[0-9]$/.test(actionId)) return executeWorkspacePreset(actionId, currentDrone?.id, () => presetDroneRef.current === currentDrone?.id);
      shortcutActionHandlers[actionId as ShortcutActionId]();
    };
    const runShortcutAction = (actionId: ShortcutActionId, event: KeyboardEvent): boolean => {
      if (actionId === 'toggleCompanion') {
        if (localCompanionKeyRef.current) return true;
        if (!runCompanionShortcut({ phase: 'down' })) return false;
        localCompanionKeyRef.current = event.code || event.key;
        return true;
      }
      return shortcutActionHandlers[actionId]();
    };
    const runGlobalShortcutAction = (actionId: ShortcutActionId, event?: CompanionShortcutEvent) => {
      if (actionId === 'toggleCompanion') { runCompanionShortcut(event); return; }
      if (actionId === 'toggleChatComposerEditorMode') {
        toggleCurrentChatComposerEditorMode();
        return;
      }
      runShortcutAction(actionId, new KeyboardEvent('keydown'));
    };
    globalShortcutActionHandlerRef.current = runGlobalShortcutAction;
    const isActiveGlobalShortcutMatch = (event: KeyboardEvent): boolean =>
      Object.values(activeGlobalShortcutBindings()).some((binding) =>
        isShortcutMatch(binding, event),
      );

    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    const isAppShortcutBoundaryTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(target.closest(APP_SHORTCUT_BOUNDARY_SELECTOR));
    };

    const isPrimaryChatInputTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(target.closest('[data-chat-input-focus-id="primary-chat"]'));
    };

    const isCanvasMessageInputTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(target.closest('[data-canvas-message-input="1"]'));
    };

    const isAssistantChatInputTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(target.closest('[data-chat-input-focus-id="assistant-chat"]'));
    };

    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(
        target.closest(
          'button, a[href], summary, [role="button"], [role="menuitem"], [role="tab"]',
        ),
      );
    };

    const isSidebarDroneCardTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return target.matches('[data-onboarding-id="sidebar.droneCard"]');
    };

    const onChatComposerEditorShortcutCapture = (e: KeyboardEvent) => {
      if (e.repeat && localCompanionKeyRef.current === (e.code || e.key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (quickActions.getSnapshot()) {
        if (!e.repeat && !e.isComposing && isActiveGlobalShortcutMatch(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        if (quickActions.handleKey(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (e.defaultPrevented || e.repeat || e.isComposing) return;
      const captureRoot =
        e.target instanceof HTMLElement ? e.target.closest('[data-shortcut-capture="true"]') : null;
      // The canvas owns local keys, but only the binding editor suspends
      // global shortcuts. Consume their local events to avoid double dispatch.
      if (captureRoot?.matches('[data-shortcut-binding-capture="true"]')) return;
      if (!document.querySelector('[role="dialog"][aria-modal="true"]') &&
        e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey &&
        activeComposer.sendRecordingInClonedChat()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      const sideChatKind = recordingSideChatShortcut(e);
      if (sideChatKind && !document.querySelector('[role="dialog"][aria-modal="true"]') &&
        activeComposer.sendRecordingInSideChat(sideChatKind)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (isActiveGlobalShortcutMatch(e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (captureRoot) return;
      const matched = SHORTCUT_DEFINITIONS.find((definition) =>
        isShortcutMatch(shortcutBindings[definition.id], e),
      );
      const modalOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      if (matched?.id === 'applyCompanionProposal') {
        const handled = modalOpen ? false : runShortcutAction(matched.id, e);
        if (
          !shouldConsumeCompanionProposalShortcut({
            matched: true,
            shortcutKey: shortcutBindings[matched.id]?.key,
            canApply: handled,
          })
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (modalOpen) return;
      if (matched?.id === 'toggleChatVoiceRecordingPause' || matched?.id === 'discardChatVoiceRecording') {
        if (!runShortcutAction(matched.id, e)) return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (matched?.id === 'toggleCompanion') {
        if (!runShortcutAction(matched.id, e)) return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // The code editor is a shortcut boundary and stops Ctrl+N and Ctrl+P from
      // bubbling, yet it is where files are most often opened from. A terminal
      // keeps them: they are the shell's history keys.
      if (matched?.id === 'createUntitledFile' || matched?.id === 'openQuickOpen') {
        if (e.target instanceof Element && e.target.closest('.xterm')) return;
        if (!runShortcutAction(matched.id, e)) return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (matched?.id !== 'toggleChatComposerEditorMode') return;
      if (!toggleCurrentChatComposerEditorMode()) return;
      e.preventDefault();
      e.stopPropagation();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || quickActions.getSnapshot()) return;
      if (
        isAppShortcutBoundaryTarget(e.target) ||
        isAppShortcutBoundaryTarget(document.activeElement)
      )
        return;
      const captureRoot =
        e.target instanceof HTMLElement
          ? e.target.closest<HTMLElement>('[data-shortcut-capture="true"]')
          : null;
      const deleteOnly =
        e.key === 'Delete' && !e.repeat && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
      const modalOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      if (deleteOnly && !modalOpen && !captureRoot && !isEditableTarget(e.target)) {
        const handled = onDeleteSelectedDroneFromInputShortcut();
        if (handled) {
          e.preventDefault();
          return;
        }
      }
      if (e.repeat) return;
      const matched = SHORTCUT_DEFINITIONS.find((def) => isShortcutMatch(shortcutBindings[def.id], e)) ?? null;
      if (modalOpen && (matched?.id === 'navigateBack' || matched?.id === 'navigateForward')) return;
      if (matched?.id === 'openQuickActions' && (modalOpen || isEditableTarget(document.activeElement))) return;
      if (!captureRoot && isActiveGlobalShortcutMatch(e)) {
        e.preventDefault();
        return;
      }
      if (isEditableTarget(e.target)) {
        const allowEditableShortcut = shouldDispatchEditableShortcutAction({
          matchedActionId: matched?.id ?? null,
          matchedShortcutKey: matched ? (shortcutBindings[matched.id]?.key ?? null) : null,
          targetInPrimaryChatInput: isPrimaryChatInputTarget(e.target),
          targetInCanvasMessageInput: isCanvasMessageInputTarget(e.target),
          targetInAssistantChatInput: isAssistantChatInputTarget(e.target),
        });
        if (!allowEditableShortcut || !matched) return;
        const handled = runShortcutAction(matched.id, e);
        if (!handled) return;
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter' && isInteractiveTarget(e.target) && !isSidebarDroneCardTarget(e.target))
        return;
      if (captureRoot) {
        const insideCanvasViewport = Boolean(
          captureRoot.closest('[data-drone-canvas-viewport="1"]'),
        );
        if (!insideCanvasViewport) return;
      }

      // Match Tab inside the composer: leave normal focus navigation intact
      // when there is no draft, attachment, or recording to send.
      if (
        !modalOpen && e.key === 'Tab' &&
        !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey &&
        !isEditableTarget(document.activeElement)
      ) {
        if (activeComposer.sendMessage('asap')) e.preventDefault();
        return;
      }

      if (!matched) return;
      const handled = runShortcutAction(matched.id, e);
      if (!handled) return;
      e.preventDefault();
    };
    const onKeyUpCapture = (e: KeyboardEvent) => {
      if (localCompanionKeyRef.current === (e.code || e.key)) {
        localCompanionKeyRef.current = null;
        runCompanionShortcut({ phase: e.isComposing || quickActions.getSnapshot() ? 'cancel' : 'up' });
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const binding = shortcutBindings.applyCompanionProposal;
      if (binding?.key !== 'capslock' || !isShortcutMatch(binding, e)) return;
      const captureRoot =
        e.target instanceof HTMLElement ? e.target.closest('[data-shortcut-capture="true"]') : null;
      if (captureRoot) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onBlur = () => {
      if (!localCompanionKeyRef.current) return;
      localCompanionKeyRef.current = null;
      runCompanionShortcut({ phase: 'cancel' });
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener(COMPANION_WINDOW_SHORTCUT_CANCEL, onBlur);
    document.addEventListener('keydown', onChatComposerEditorShortcutCapture, { capture: true });
    document.addEventListener('keyup', onKeyUpCapture, { capture: true });
    document.addEventListener('keydown', onKeyDown);
    return () => {
      if (globalShortcutActionHandlerRef.current === runGlobalShortcutAction) {
        globalShortcutActionHandlerRef.current = null;
      }
      document.removeEventListener('keydown', onChatComposerEditorShortcutCapture, {
        capture: true,
      });
      window.removeEventListener('blur', onBlur);
      window.removeEventListener(COMPANION_WINDOW_SHORTCUT_CANCEL, onBlur);
      document.removeEventListener('keyup', onKeyUpCapture, { capture: true });
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [
    quickActions,
    currentDrone,
    selectedChat,
    runCompanionShortcut,
    applyCompanionProposal,
    activeComposer,
    cancelPendingRootVoiceStart,
    canApplyCompanionProposal,
    openHome,
    navigateBack,
    navigateForward,
    openDraftChatComposer,
    openCurrentGroupDraftChatComposer,
    createDroneChatFromShortcut,
    cloneDroneChatFromShortcut,
    toggleSelectedDronePinnedFromShortcut,
    moveSelectedDroneToTopFromShortcut,
    toggleSelectedDronesToDoFromShortcut,
    openGroupMultiChat,
    openSidebarVisibleMultiChat,
    openQuickOpenFromShortcut,
    createUntitledFileFromShortcut,
    rightPanelTab,
    requestRightPanelTab,
    setSidebarCollapsed,
    toggleSidebarCollapsedManually,
    shortcutBindings,
    onDeleteSelectedDroneFromInputShortcut,
    onMarkSelectedDronesUnreadShortcut,
    toggleVoiceClipboardRecording,
    toggleContinuousDictation,
    toggleFileDictation,
    toggleCompanionAutoApprove,
  ]);

  React.useEffect(() => {
    if (!draftCreateOpen) return;
    const id = requestAnimationFrame(() => {
      const el = draftCreateNameRef.current;
      if (!el) return;
      el.focus();
      el.select();
    });
    return () => cancelAnimationFrame(id);
  }, [draftCreateNameRef, draftCreateOpen]);

  React.useEffect(() => {
    if (draftChat) return;
    setDraftCreateOpen(false);
    setDraftCreateError(null);
    setDraftCreating(false);
    setDraftCreateName('');
    setDraftCreateGroup('');
    setDraftCreateParentDroneId(null);
    setDraftNameSuggesting(false);
    setDraftSuggestedName('');
    setDraftNameSuggestionError(null);
    draftNameSuggestSeqRef.current = 0;
  }, [
    draftChat,
    draftNameSuggestSeqRef,
    setDraftCreateError,
    setDraftCreateGroup,
    setDraftCreateParentDroneId,
    setDraftCreateName,
    setDraftCreateOpen,
    setDraftCreating,
    setDraftNameSuggestionError,
    setDraftNameSuggesting,
    setDraftSuggestedName,
  ]);

  React.useEffect(() => {
    if (!draftCreateOpen) return;
    const prompt = String(draftChat?.prompt?.prompt ?? '').trim();
    if (!prompt) return;
    const selectedProvider = llmSettings?.namingProvider ?? 'openai';
    const selectedSettings = llmSettings?.[selectedProvider];
    if (!selectedSettings?.hasKey) return;
    let mounted = true;
    const seq = draftNameSuggestSeqRef.current + 1;
    draftNameSuggestSeqRef.current = seq;
    setDraftNameSuggesting(true);
    setDraftSuggestedName('');
    setDraftNameSuggestionError(null);
    void requestJson<{ ok: true; name: string }>('/api/drones/name-from-message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: prompt, source: 'draft-create' }),
    })
      .then((data) => {
        if (!mounted) return;
        if (draftNameSuggestSeqRef.current !== seq) return;
        const suggested = String(data?.name ?? '').trim();
        if (!suggested) return;
        setDraftSuggestedName(suggested);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!mounted) return;
        if (draftNameSuggestSeqRef.current !== seq) return;
        console.error('[DroneHub] draft name suggestion failed', {
          provider: llmSettings?.provider?.selected ?? 'openai',
          error: message,
        });
        setDraftNameSuggestionError(message);
        showNameSuggestionFailureToast(error);
      })
      .finally(() => {
        if (!mounted) return;
        if (draftNameSuggestSeqRef.current !== seq) return;
        setDraftNameSuggesting(false);
      });
    return () => {
      mounted = false;
    };
  }, [
    draftChat?.prompt?.prompt,
    draftCreateOpen,
    draftNameSuggestSeqRef,
    llmSettings,
    requestJson,
    setDraftNameSuggestionError,
    setDraftNameSuggesting,
    setDraftSuggestedName,
    showNameSuggestionFailureToast,
  ]);

  React.useEffect(() => {
    chatUiModeRef.current = chatUiMode;
  }, [chatUiMode, chatUiModeRef]);

  React.useEffect(() => {
    setStartupSeedByDrone((prev) => {
      const next = { ...prev };
      let changed = false;
      const byId = new Map(drones.map((d) => [d.id, d]));
      const nowMs = Date.now();
      for (const [id, seed] of Object.entries(next)) {
        const summary = byId.get(id);
        if (!summary) {
          if (!isStartupSeedFresh(seed, nowMs)) {
            delete next[id];
            changed = true;
          }
          continue;
        }
        const isStarting = isDroneStartingOrSeeding(summary.hubPhase);
        if (!isStarting && !summary.busy) {
          const awaitingPromptReconciliation =
            (seed.agent?.kind === 'native' || summary.hubPhase === 'error') &&
            Boolean(String(seed.prompt ?? '').trim()) &&
            isStartupSeedFresh(seed, nowMs);
          if (awaitingPromptReconciliation) continue;
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [drones, setStartupSeedByDrone]);

  React.useEffect(() => {
    if (chatUiMode !== 'cli') return;
    const contextKey = `${selectedDrone ?? ''}\u0000${selectedChat ?? ''}`;
    if (outputScrollContextRef.current !== contextKey) {
      // Ignore the first render after context switch to avoid sampling stale output length.
      outputScrollContextRef.current = contextKey;
      prevOutputLenRef.current = -1;
      return;
    }
    const len = sessionText.length;
    if (len > 0 && len !== prevOutputLenRef.current) {
      prevOutputLenRef.current = len;
      if (pinnedToBottomRef.current) {
        requestAnimationFrame(() => {
          const el = outputScrollRef.current;
          if (!el) return;
          el.scrollTop = el.scrollHeight;
          updatePinned(el);
        });
      }
    }
  }, [
    chatUiMode,
    outputScrollRef,
    pinnedToBottomRef,
    prevOutputLenRef,
    selectedChat,
    selectedDrone,
    sessionText,
    updatePinned,
  ]);

  React.useEffect(() => {
    const pending = draftChat?.prompt ?? null;
    if (!pending || !currentDrone) return;
    // The synthetic startup prompt is visible immediately, but it is not proof
    // that the real chat surface is ready. Keep this workspace mounted so partial
    // status and relationship metadata cannot replace the optimistic conversation.
    if (
      !shouldHandoffDraftChatWorkspace({
        hubPhase: currentDrone.hubPhase,
        creating: draftCreating,
        autoRenaming: draftAutoRenaming,
        hasSelectedDrone: Boolean(selectedDrone),
      })
    )
      return;
    setDraftChat(null);
  }, [
    currentDrone,
    draftAutoRenaming,
    draftChat?.prompt,
    draftCreating,
    selectedDrone,
    setDraftChat,
  ]);

  return { controller: quickActions, triggerLabel: formatShortcutBinding(shortcutBindings.openQuickActions) };
}
