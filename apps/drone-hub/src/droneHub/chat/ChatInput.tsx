import { AttachmentViewerDialog, portalContainerOf, type ViewedAttachment } from '../media/AttachmentViewerDialog';
import { FS_ENTRIES_DRAG_TYPE, fsEntriesFromDrop } from '../canvas/canvas-drop-payloads';
import { workspaceLinkForPath } from '../workspaces/workspace-links';
import { LinkFilePicker } from '../workspaces/LinkFilePicker';
import React from 'react';
import { browserMicrophoneOwnerLabel } from './browser-microphone-coordinator';
import {
  CHAT_ATTACHMENT_POLICY,
  isUploadedChatAttachmentFile,
  validateChatAttachments,
  type ChatAttachmentValidationIssue,
} from '@drone/assistant-chat';
import { ChatComposerContext, type ChatComposerContextConfig } from './ChatComposerContext';
import { ChatComposerControls, type ChatComposerControlsConfig } from './ChatComposerControls';
import type { ChatComposerMenuAction } from './ChatComposerMenu';
import { chatResponseStopVisible } from './chat-response-stop-visible';
import {
  appendTextToDraft,
  blobToBase64,
  fileToBase64,
  filesFromClipboardData,
  formatBytes,
  imageFilesFromClipboardData,
  isLikelyImageFile,
  makeDraftImageAttachmentId,
  mimeForChatAttachmentFile,
  revokeDraftImagePreviewUrls,
  textByteLength,
  type DraftChatAttachment,
} from './chat-input-attachments';
import {
  formatChatVoiceDuration,
  mergeDraftWithVoiceTranscript,
  useChatVoiceRecorder,
} from './use-chat-voice-recorder';
import {
  continuousVoiceStatusLabel,
  useContinuousChatVoice,
} from './use-continuous-chat-voice';
import {
  ChatComposerEditor,
  type ChatComposerEditorHandle,
  type ChatComposerSelection,
} from './ChatComposerEditor';
import {
  DEFAULT_CHAT_MESSAGE_DELIVERY_MODE,
  chatSendShortcut,
  type ChatMessageDeliveryMode,
  type SideChatKind,
} from './chat-send-shortcuts';
import {
  restoreChatComposerDraftSnapshot,
  takeChatComposerDraftSnapshot,
  type ChatComposerDraftSnapshot,
} from './chat-composer-draft';
import type { CompanionTextSnapshot } from '@drone/assistant-chat';
import { useLiveDictation } from './LiveDictationContext';
import { LiveDictationComposerStatus } from './LiveDictationComposerStatus';
import { useActiveComposer, type DetachedComposerDraft } from './ActiveComposerContext';
import { mergeDraftWithContinuousDictation } from './continuous-dictation-draft';
import {
  companionTextareaUndoValue,
  type CompanionTextareaUndoSnapshot,
} from './companion-textarea-undo';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { formatShortcutBinding, isShortcutMatch } from '../app/shortcuts';
import { preloadMonacoEditor } from '../files/monaco-editor-loader';
import {
  markCurrentChatComposerEditorModeTarget,
  registerChatComposerEditorModeTarget,
  nextChatComposerEditorView,
} from './chat-composer-editor-mode-shortcut';
import { ChatVoiceSendCoordinator } from './chat-voice-send-coordinator';
import { useChatAsks, type AskChat } from './chat-asks';
import { ChatAsksBadge } from './ChatAsksControl';

const useLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;
const CHAT_INPUT_TEXTAREA_MIN_HEIGHT_PX = 36;
const CHAT_INPUT_TEXTAREA_MAX_HEIGHT_PX = 160;

type ChatSubmissionSnapshot = ChatComposerDraftSnapshot<DraftChatAttachment>;

function AsksIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3 6 1.5 1.5L7 5" />
      <path d="m3 13 1.5 1.5L7 12" />
      <path d="M11 6h10" />
      <path d="M11 13h10" />
      <path d="M11 20h10" />
      <path d="M4 20h2" />
    </svg>
  );
}

function CodeEditorIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m8 9-3 3 3 3" />
      <path d="m16 9 3 3-3 3" />
      <path d="m14 5-4 14" />
    </svg>
  );
}

function ContinuousVoiceIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12h2" />
      <path d="M8 8v8" />
      <path d="M12 5v14" />
      <path d="M16 8v8" />
      <path d="M20 12h0" />
    </svg>
  );
}

/** Opens editor mode from the collapsed composer; expanded, it lives in the options menu. */
function ChatComposerEditorToggle({ onToggle }: { onToggle: () => void }) {
  return (
    <button
      type="button"
      data-chat-composer-collapsed-action="true"
      onMouseDown={(event) => event.preventDefault()}
      onPointerEnter={preloadMonacoEditor}
      onFocus={preloadMonacoEditor}
      onClick={onToggle}
      aria-pressed={false}
      aria-label="Open editor mode"
      className="inline-flex h-[2.125rem] w-[2.125rem] flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] text-[var(--chat-composer-fg)] transition-opacity hover:opacity-70"
    >
      <CodeEditorIcon />
    </button>
  );
}

function attachmentPolicyError(
  issue: ChatAttachmentValidationIssue,
  kind: 'image' | 'file' | 'text',
): string {
  if (issue.code === 'too_many_attachments') {
    return `Too many attachments. Max is ${CHAT_ATTACHMENT_POLICY.maxCount}.`;
  }
  if (issue.code === 'attachment_too_large') {
    const label = kind === 'text' ? 'Pasted text' : kind === 'file' ? 'File' : 'Image';
    const subject = kind === 'text' ? 'attachment' : kind;
    return `${label} too large (${formatBytes(issue.actual)}). Max per ${subject} is ${formatBytes(issue.limit ?? CHAT_ATTACHMENT_POLICY.maxBytesEach)}.`;
  }
  if (issue.code === 'attachments_too_large') {
    return `Attachments too large in total. Max total is ${formatBytes(issue.limit ?? CHAT_ATTACHMENT_POLICY.maxBytesTotal)}.`;
  }
  if (issue.code === 'invalid_mime') return 'One of the selected files has an invalid type.';
  return `One of the selected ${kind === 'image' ? 'images' : 'files'} is empty or unreadable.`;
}

/** The bytes go inline as `dataBase64`, or a plain file was uploaded ahead of the prompt and is named by `uploadId`. */
export type ChatAttachmentPayload = {
  name: string;
  mime: string;
  size: number;
  disposition?: 'artifact' | 'prompt';
} & ({ dataBase64: string; uploadId?: undefined } | { uploadId: string; dataBase64?: undefined });

export type ChatImageAttachmentPayload = ChatAttachmentPayload;

export type ChatSendPayload = {
  prompt: string;
  attachments: ChatAttachmentPayload[];
  promptId?: string;
};

export type ChatSendContext = {
  trigger: 'button' | 'keyboard';
  deliveryMode: ChatMessageDeliveryMode;
  cloneImmediately?: boolean;
};

export type ChatInputDraftContent = {
  prompt: string;
  attachments: readonly DraftChatAttachment[];
};

export type ChatEditorCtrlEnterBehavior = 'queue' | 'new-chat';

export type ChatComposerReferenceTile = {
  id: string;
  kind: 'drone' | 'chat';
  label: string;
  title: string;
  onRemove: () => void;
};

const ATTACHMENT_TILE_CLASS =
  'block h-11 w-16 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--panel-raised)] shadow-[var(--edge-highlight),0_2px_8px_var(--shadow-color)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]';
const ATTACHMENT_TILE_REMOVE_CLASS =
  'absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--panel-raised)] text-[11px] leading-none text-[var(--muted)] opacity-0 shadow-sm hover:text-[var(--fg)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] group-hover:opacity-100 disabled:cursor-not-allowed';

/** A badge over a name, like a file tile: what kind of thing, then which one. */
function AttachmentTileLabel({ badge, name }: { badge: string; name: string }) {
  return (
    <span aria-hidden="true" className="flex h-full flex-col items-center justify-center gap-0.5 px-1">
      <span className="rounded border border-[var(--border-subtle)] px-1 text-[9px] font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--fg-secondary)]">{badge}</span>
      <span className="w-full truncate text-center text-[8px] text-[var(--muted)]">{name}</span>
    </span>
  );
}

export type ChatInputProps = {
  resetKey: string;
  /**
   * Who a send goes to, when that changes without `resetKey` (the selected chats on the canvas). Live dictation sends
   * what it dictated to the previous recipients first.
   */
  sendScopeKey?: string;
  /** Names who a send goes to, where live dictation shows a send waiting for them. */
  sendLabel?: string;
  /** Shows these recipients again, for live dictation's waiting sends. */
  returnHere?: () => void;
  draftPersistenceKey?: string;
  droneName: string;
  draftValue?: string;
  onDraftValueChange?: (next: string) => void;
  onDraftContentChange?: (content: ChatInputDraftContent) => void;
  /** Keeps host surfaces visible through recording, pauses, and transcription. */
  onVoiceRecordingActiveChange?: (active: boolean) => void;
  promptError: string | null;
  waiting: boolean;
  disabled?: boolean;
  /** Block submission while allowing the draft and recording to remain editable. */
  sendDisabled?: boolean;
  autoFocus?: boolean;
  focusTargetId?: string;
  modeHint?: string;
  /** The empty composer's hint; "Ask the agent" by default. */
  placeholder?: string;
  /** Why the composer is disabled, shown where its controls would otherwise just grey out. */
  disabledReason?: string;
  attachmentsEnabled?: boolean;
  attachmentMode?: 'images' | 'files';
  composerContext?: ChatComposerContextConfig;
  /** Drones or chats referenced by the message, shown as tiles among the attachments. */
  referenceTiles?: ChatComposerReferenceTile[];
  /** Highlights the composer while something it accepts is dragged over it. */
  referenceDropActive?: boolean;
  composerLeadingControls?: React.ReactNode;
  composerTrailingControls?: React.ReactNode;
  composerControls?: ChatComposerControlsConfig;
  composerTopAction?: React.ReactNode;
  /** The chat this composer sends to, for tracking what the user asked in it (Asks). */
  asksChat?: AskChat | null;
  composerStatus?: React.ReactNode;
  composerFooter?: React.ReactNode;
  alwaysExpanded?: boolean;
  /**
   * The editor shortcut steps on from the editor to one filling the chat pane before closing.
   * The pane must be the nearest size container.
   */
  fullHeightEditor?: boolean;
  allowSendWhileWaiting?: boolean;
  continuousVoiceEnabled?: boolean;
  editorCtrlEnterBehavior?: ChatEditorCtrlEnterBehavior;
  /**
   * Opens in the full editor, where Enter starts a new line and Ctrl+Enter sends: for long text such as a description.
   * Applies without a persistence key (with one, the kept mode wins).
   */
  startInEditorMode?: boolean;
  /** `@` completions in the full editor (the text box's menu comes from MentionAutocomplete around the composer). */
  mentionOptions?: (query: string) => Array<{ key: string; label: string; detail?: string | null; insert: string }>;
  /**
   * Uploads a plain file ahead of the prompt and returns its upload id. Given, plain files may be as
   * large as the uploaded-file limit, since the agent only gets their path; images and text are
   * shown to the model and keep the inline limit.
   */
  uploadAttachmentFile?: (file: File) => Promise<string>;
  onSend: (payload: ChatSendPayload, context: ChatSendContext) => Promise<boolean>;
  onSendInNewChat?: (payload: ChatSendPayload, context: ChatSendContext) => Promise<boolean>;
  /** Sends to a new side chat of this chat: shown as a chip beside the composer, not opened. */
  onSendInSideChat?: (payload: ChatSendPayload, context: ChatSendContext, kind: SideChatKind) => Promise<boolean>;
  onPublish?: () => Promise<boolean> | boolean;
  publishing?: boolean;
  onStop?: () => Promise<void> | void;
  stopping?: boolean;
};

type PendingChatSend = {
  context: ChatSendContext;
  submit: ChatInputProps['onSend'];
};


/** Pasted text is readable as it is; a picked file is readable when it is some kind of text. */
function draftAttachmentIsReadable(attachment: DraftChatAttachment): boolean {
  return attachment.kind === 'text' || (attachment.kind === 'file' && /^text\/|json|xml|javascript|yaml/i.test(attachment.mime));
}

function viewedDraftText(attachment: DraftChatAttachment): ViewedAttachment {
  if (attachment.kind === 'text') return { kind: 'text', name: attachment.name, text: attachment.text };
  const file = (attachment as Extract<DraftChatAttachment, { kind: 'file' }>).file;
  return { kind: 'text', name: attachment.name, loadText: () => file.text() };
}

/**
 * Side chats, the Chats window's composer and a channel's take shortcuts only once worked in. A channel or your messages
 * shown in the chat pane's place is that pane's composer, like the chat it replaces.
 */
function composerNeedsExplicitFocus(root: HTMLElement | null): boolean {
  return Boolean(root?.closest('[data-side-chat-name], [data-selected-chats-composer], [data-composer-scope]') && !root.closest('[data-channel-slot]'));
}

export function ChatInput({
  resetKey,
  sendScopeKey,
  sendLabel,
  returnHere,
  draftPersistenceKey,
  droneName,
  draftValue,
  onDraftValueChange,
  onDraftContentChange,
  onVoiceRecordingActiveChange,
  promptError,
  waiting,
  disabled,
  sendDisabled: submissionDisabled = false,
  autoFocus,
  focusTargetId,
  modeHint = '',
  placeholder = 'Ask the agent',
  disabledReason,
  attachmentsEnabled,
  attachmentMode = 'images',
  composerContext,
  referenceTiles = [],
  referenceDropActive = false,
  composerLeadingControls,
  composerTrailingControls,
  composerControls,
  composerTopAction,
  asksChat,
  composerStatus,
  composerFooter,
  alwaysExpanded = false,
  fullHeightEditor = false,
  allowSendWhileWaiting = false,
  continuousVoiceEnabled = true,
  editorCtrlEnterBehavior = 'queue',
  startInEditorMode = false,
  mentionOptions,
  uploadAttachmentFile,
  onSend,
  onSendInNewChat,
  onSendInSideChat,
  onPublish,
  publishing = false,
  onStop,
  stopping = false,
}: ChatInputProps) {
  const [uncontrolledDraft, setUncontrolledDraft] = React.useState('');
  const [attachments, setAttachments] = React.useState<DraftChatAttachment[]>([]);
  const [attachmentError, setAttachmentError] = React.useState<string | null>(null);
  const [viewedAttachment, setViewedAttachment] = React.useState<{ attachment: ViewedAttachment; container?: HTMLElement } | null>(null);
  const [linkPicker, setLinkPicker] = React.useState<{ container?: HTMLElement } | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const [voiceActionInFlight, setVoiceActionInFlight] = React.useState(false);
  const [composerFocused, setComposerFocused] = React.useState(false);
  const [uncontrolledEditorMode, setUncontrolledEditorMode] = React.useState(startInEditorMode);
  const [editorFullHeightRequested, setEditorFullHeightRequested] = React.useState(false);
  const composerRootRef = React.useRef<HTMLDivElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const editorRef = React.useRef<ChatComposerEditorHandle | null>(null);
  const editorModeShortcutTargetId = React.useId();
  const toggleEditorModeRef = React.useRef<() => void>(() => undefined);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const onDraftContentChangeRef = React.useRef(onDraftContentChange);
  onDraftContentChangeRef.current = onDraftContentChange;
  const appendContinuousDictationRef = React.useRef<(text: string) => void>(() => undefined);
  const readCompanionComposerRef = React.useRef<() => CompanionTextSnapshot>(() => {
    throw new Error('NO_ACTIVE_COMPOSER');
  });
  const applyCompanionComposerRef = React.useRef<(baseRevision: string, content: string) => { ok: true; revision: string }>(() => {
    throw new Error('COMPOSER_NOT_AVAILABLE');
  });
  const sendMessageShortcutRef = React.useRef<(deliveryMode?: ChatMessageDeliveryMode) => boolean>(() => false);
  const detachDraftRef = React.useRef<() => DetachedComposerDraft | null>(() => null);
  const restoreDraftRef = React.useRef<(draft: DetachedComposerDraft) => boolean>(() => false);
  const sendKey = `${resetKey}|${sendScopeKey ?? ''}`;
  const sendKeyRef = React.useRef(sendKey);
  sendKeyRef.current = sendKey;
  const sendRecordingInClonedChatRef = React.useRef<() => boolean>(() => false);
  const sendRecordingInSideChatRef = React.useRef<(kind: SideChatKind) => boolean>(() => false);
  const toggleVoiceRecordingShortcutRef = React.useRef<() => boolean>(() => false);
  const voiceRecordingStatusRef = React.useRef<ReturnType<typeof useChatVoiceRecorder>['status']>('idle');
  const toggleVoiceRecordingPauseShortcutRef = React.useRef<() => boolean>(() => false);
  const discardVoiceRecordingShortcutRef = React.useRef<() => boolean>(() => false);
  const clearComposerShortcutRef = React.useRef<() => boolean>(() => false);
  const voiceSendCoordinatorRef = React.useRef(
    new ChatVoiceSendCoordinator<PendingChatSend>(),
  );
  const persistenceKey = String(draftPersistenceKey ?? '').trim();
  const persistedDraft = useDroneHubUiStore((state) =>
    persistenceKey ? state.chatInputDrafts[persistenceKey] ?? '' : '',
  );
  const persistedEditorMode = useDroneHubUiStore((state) =>
    persistenceKey ? Boolean(state.chatInputEditorModes[persistenceKey]) : false,
  );
  const setChatInputDraft = useDroneHubUiStore((state) => state.setChatInputDraft);
  const setChatInputEditorMode = useDroneHubUiStore((state) => state.setChatInputEditorMode);
  const toggleEditorModeShortcut = useDroneHubUiStore(
    (state) => state.shortcutBindings.toggleChatComposerEditorMode,
  );
  const liveDeliveryShortcut = useDroneHubUiStore(
    (state) => state.shortcutBindings.toggleLiveDictationDelivery,
  );
  const controlledDraftEnabled =
    typeof draftValue === 'string' && typeof onDraftValueChange === 'function';
  const draft = controlledDraftEnabled
    ? draftValue
    : persistenceKey
      ? persistedDraft
      : uncontrolledDraft;
  const editorMode = persistenceKey ? persistedEditorMode : uncontrolledEditorMode;
  const editorFullHeight = fullHeightEditor && editorMode && editorFullHeightRequested;
  // Another chat in the same composer opens its editor at the usual height.
  React.useEffect(() => setEditorFullHeightRequested(false), [resetKey]);
  const draftRef = React.useRef(draft);
  const composerSelectionRef = React.useRef<ChatComposerSelection>({
    start: draft.length,
    end: draft.length,
  });
  const composerSelectionResetKeyRef = React.useRef(resetKey);
  if (composerSelectionResetKeyRef.current !== resetKey) {
    composerSelectionResetKeyRef.current = resetKey;
    composerSelectionRef.current = { start: draft.length, end: draft.length };
  }
  const focusAfterModeChangeRef = React.useRef(false);
  const attachmentsRef = React.useRef(attachments);
  const draftRevisionRef = React.useRef(0);
  const companionUndoRef = React.useRef<CompanionTextareaUndoSnapshot | null>(null);
  // Ctrl/Cmd+Shift+V pastes text into the composer instead of attaching it.
  const plainTextPasteRef = React.useRef(false);
  const composerLocked = Boolean(disabled);
  const composerLockedRef = React.useRef(composerLocked);
  composerLockedRef.current = composerLocked;
  const attachmentControlsLocked = composerLocked;
  const liveDictation = useLiveDictation();
  const activeComposer = useActiveComposer();
  const composerInstanceId = React.useId();
  const activeComposerTargetId = `${composerInstanceId}:${resetKey}`;
  const editorModeRef = React.useRef(editorMode);
  editorModeRef.current = editorMode;
  const activeComposerEligible = React.useCallback(() => {
    const root = composerRootRef.current;
    return Boolean(
      root &&
      root.isConnected &&
      root.offsetParent !== null &&
      !root.closest('[aria-hidden="true"]') &&
      // The chat in the canvas's full-view panel is for reading; its composer is hidden, the canvas's writes.
      !root.closest('[data-canvas-chat-panel]') &&
      !composerLockedRef.current,
    );
  }, []);
  const companionComposerReadable = React.useCallback(() => {
    const root = composerRootRef.current;
    return Boolean(
      root &&
      root.isConnected &&
      root.offsetParent !== null &&
      !root.closest('[aria-hidden="true"]'),
    );
  }, []);
  React.useEffect(() => {
    return activeComposer.registerComposer({
      id: activeComposerTargetId,
      ownerDocument: () => composerRootRef.current?.ownerDocument ?? null,
      requiresExplicitFocus: composerNeedsExplicitFocus(composerRootRef.current),
      isEligible: activeComposerEligible,
      isReadable: companionComposerReadable,
      appendTranscript: (text) => appendContinuousDictationRef.current(text),
      readSnapshot: () => readCompanionComposerRef.current(),
      applyContent: (baseRevision, content) => applyCompanionComposerRef.current(baseRevision, content),
      sendMessage: (deliveryMode) => sendMessageShortcutRef.current(deliveryMode),
      sendRecordingInClonedChat: () => sendRecordingInClonedChatRef.current(),
      sendRecordingInSideChat: (kind) => sendRecordingInSideChatRef.current(kind),
      toggleVoiceRecording: () => toggleVoiceRecordingShortcutRef.current(),
      voiceRecordingStatus: () => voiceRecordingStatusRef.current,
      toggleVoiceRecordingPause: () => toggleVoiceRecordingPauseShortcutRef.current(),
      discardVoiceRecording: () => discardVoiceRecordingShortcutRef.current(),
      clearComposer: () => clearComposerShortcutRef.current(),
      sendKey: () => sendKeyRef.current,
      detachDraft: () => detachDraftRef.current(),
      restoreDraft: (draft) => restoreDraftRef.current(draft),
    });
  }, [
    activeComposerTargetId,
    activeComposerEligible,
    companionComposerReadable,
    composerLocked,
    activeComposer.registerComposer,
  ]);
  // What this composer holds, as of its last render, for the recipients it had then. When it switches to other
  // recipients or closes, live dictation takes what it dictated here, to send to them later.
  const committedDetachRef = React.useRef<() => DetachedComposerDraft | null>(() => null);
  const currentTargetIdRef = React.useRef(activeComposerTargetId);
  currentTargetIdRef.current = activeComposerTargetId;
  // Declared before the leave effect, so on unmount its cleanup runs first and the leave knows the composer closes.
  const unmountingRef = React.useRef(false);
  React.useLayoutEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
    };
  }, []);
  React.useLayoutEffect(() => {
    committedDetachRef.current = detachDraftRef.current;
  });
  React.useLayoutEffect(() => {
    const targetId = activeComposerTargetId;
    // Cleanups run before this render's layout effects, so the ref still holds the previous recipients' detach.
    return () =>
      activeComposer.composerLeaving(
        targetId,
        committedDetachRef.current,
        !unmountingRef.current && currentTargetIdRef.current === targetId,
      );
  }, [activeComposerTargetId, activeComposer.composerLeaving, sendScopeKey]);
  const ownsActiveComposer = activeComposer.activeComposerId === activeComposerTargetId;
  const liveDictationTargeted = Boolean(
    ownsActiveComposer &&
      liveDictation != null &&
      liveDictation.status !== 'idle' &&
      liveDictation.status !== 'error' &&
      // Writing into a file: this composer receives nothing, though it can still show what waits to be sent.
      !liveDictation.writingToFile,
  );
  // Its status row shows while it is the target or has sends waiting for other chats; the row needs the unfolded composer.
  const liveDictationStatusShown = Boolean(
    liveDictation && (liveDictationTargeted || (ownsActiveComposer && liveDictation.pendingSends.length > 0)),
  );

  const attachmentsOn = attachmentsEnabled !== false;
  const uploadsFiles = Boolean(uploadAttachmentFile);
  React.useEffect(() => {
    if (draftRef.current === draft) return;
    draftRef.current = draft;
    draftRevisionRef.current += 1;
    const selection = composerSelectionRef.current;
    if (selection.start > draft.length || selection.end > draft.length) {
      composerSelectionRef.current = { start: draft.length, end: draft.length };
    }
  }, [draft]);

  React.useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  React.useEffect(() => {
    onDraftContentChangeRef.current?.({ prompt: draft, attachments });
  }, [attachments, draft]);

  const setDraft = React.useCallback(
    (next: React.SetStateAction<string>, markChanged = true) => {
      const resolved = typeof next === 'function' ? (next as (prev: string) => string)(draftRef.current) : next;
      if (markChanged && resolved !== draftRef.current) draftRevisionRef.current += 1;
      draftRef.current = resolved;
      onDraftContentChangeRef.current?.({ prompt: resolved, attachments: attachmentsRef.current });
      if (controlledDraftEnabled) {
        onDraftValueChange?.(resolved);
        return;
      }
      if (persistenceKey) {
        setChatInputDraft(persistenceKey, resolved);
        return;
      }
      setUncontrolledDraft(resolved);
    },
    [controlledDraftEnabled, onDraftValueChange, persistenceKey, setChatInputDraft],
  );

  readCompanionComposerRef.current = () => ({
    targetId: activeComposerTargetId,
    path: 'composer.md',
    content: draftRef.current,
    revision: String(draftRevisionRef.current),
    mode: composerLockedRef.current ? 'read-only' : 'edit',
  });
  applyCompanionComposerRef.current = (baseRevision, content) => {
    if (composerLockedRef.current) throw new Error('COMPOSER_NOT_EDITABLE');
    if (baseRevision !== String(draftRevisionRef.current)) throw new Error('STALE_COMPOSER_REVISION');
    const before = draftRef.current;
    if (editorModeRef.current) {
      if (!editorRef.current?.applyCompanionEdit(content)) throw new Error('COMPOSER_EDITOR_NOT_READY');
    } else {
      setDraft(content);
      companionUndoRef.current = {
        before,
        after: content,
        afterRevision: String(draftRevisionRef.current),
      };
    }
    return { ok: true, revision: String(draftRevisionRef.current) };
  };
  appendContinuousDictationRef.current = (text) => {
    setDraft((current) => mergeDraftWithContinuousDictation(current, text));
  };

  const setComposerAttachments = React.useCallback(
    (next: React.SetStateAction<DraftChatAttachment[]>, markChanged = true) => {
      const resolved =
        typeof next === 'function'
          ? (next as (prev: DraftChatAttachment[]) => DraftChatAttachment[])(attachmentsRef.current)
          : next;
      if (markChanged && resolved !== attachmentsRef.current) draftRevisionRef.current += 1;
      attachmentsRef.current = resolved;
      onDraftContentChangeRef.current?.({ prompt: draftRef.current, attachments: resolved });
      setAttachments(resolved);
    },
    [],
  );

  const {
    status: voiceRecordingStatus,
    durationMillis: voiceRecordingDurationMillis,
    startRecording: startVoiceRecording,
    toggleRecordingPause: toggleVoiceRecordingPause,
    discardRecording: discardVoiceRecording,
    stopRecordingForTranscript: stopVoiceRecordingForTranscript,
  } = useChatVoiceRecorder({
    onError: React.useCallback((message) => {
      setAttachmentError(message.trim() ? message : null);
    }, []),
    speechTarget: droneName,
  });
  const continuousVoice = useContinuousChatVoice({
    resetKey,
    onTranscript: React.useCallback(
      async (text: string, deliveryId: string) =>
        await onSend(
          { prompt: text, attachments: [], promptId: deliveryId },
          {
            trigger: 'button',
            deliveryMode: allowSendWhileWaiting ? 'asap' : 'queue',
          },
        ),
      [allowSendWhileWaiting, onSend],
    ),
    onError: React.useCallback((message) => {
      setAttachmentError(message.trim() ? message : null);
    }, []),
  });

  const resizeTextarea = React.useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    // An empty composer takes its height from CSS alone, so the compact
    // floating-window rules apply without a measurement that can go stale.
    if (!el.value) {
      el.style.height = '';
      el.style.overflowY = 'hidden';
      return;
    }
    el.style.height = 'auto';
    const next = Math.min(
      CHAT_INPUT_TEXTAREA_MAX_HEIGHT_PX,
      Math.max(CHAT_INPUT_TEXTAREA_MIN_HEIGHT_PX, el.scrollHeight),
    );
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > CHAT_INPUT_TEXTAREA_MAX_HEIGHT_PX ? 'auto' : 'hidden';
  }, []);
  // Container queries change the textarea's padding with the composer width
  // (floating chat windows), so the measured height must follow resizes. The
  // observer runs before those query-dependent styles settle, so measure on
  // the next frame.
  React.useEffect(() => {
    const root = composerRootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let width = root.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        resizeTextarea();
      });
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [resizeTextarea]);

  React.useEffect(() => {
    if (!controlledDraftEnabled && !persistenceKey) {
      draftRef.current = '';
      setUncontrolledDraft('');
    }
    setAttachmentError(null);
    setComposerFocused(false);
    // Revoke any preview object URLs.
    setComposerAttachments((prev) => {
      revokeDraftImagePreviewUrls(prev);
      return [];
    }, false);
    // Keep revisions monotonic so an in-flight submission from the previous
    // chat cannot restore its draft after the composer is reset.
    draftRevisionRef.current += 1;
    companionUndoRef.current = null;
  }, [controlledDraftEnabled, persistenceKey, resetKey, setComposerAttachments]);

  React.useEffect(() => {
    if (!autoFocus) return;
    const id = requestAnimationFrame(() => {
      if (editorMode) editorRef.current?.focus();
      else textareaRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [autoFocus, editorMode, resetKey]);

  useLayoutEffect(() => {
    resizeTextarea();
  }, [draft, resetKey, resizeTextarea]);

  const voiceRecordingActive = voiceRecordingStatus !== 'idle';
  const voiceSessionActive = voiceRecordingActive || voiceActionInFlight;
  React.useEffect(() => {
    onVoiceRecordingActiveChange?.(voiceSessionActive);
  }, [onVoiceRecordingActiveChange, voiceSessionActive]);
  voiceRecordingStatusRef.current = voiceRecordingStatus;
  const continuousVoiceActive = continuousVoice.status !== 'idle';
  const showStopAction = chatResponseStopVisible({
    waiting,
    hasStopAction: typeof onStop === 'function',
    voiceRecordingActive,
  });
  const showSeparateStopAction = showStopAction && allowSendWhileWaiting;
  const hasModeHint = modeHint.trim().length > 0;
  const voiceRecordingCanPauseOrStop =
    voiceRecordingStatus === 'recording' || voiceRecordingStatus === 'paused';
  const microphoneOwnedElsewhere = Boolean(
    liveDictation?.microphoneOwner &&
    !voiceRecordingActive &&
    !continuousVoiceActive,
  );
  const voiceRecordButtonDisabled =
    composerLocked || voiceActionInFlight || continuousVoiceActive || microphoneOwnedElsewhere;
  // Why recording cannot start right now, for the button's tooltip and the shortcut.
  const microphoneOwner = liveDictation?.microphoneOwner ?? null;
  const voiceRecordDisabledReason = composerLocked
    ? disabledReason ?? 'Messages cannot be sent here right now.'
    : voiceActionInFlight
      ? 'Finishing the last voice message…'
      : continuousVoiceActive
        ? 'Continuous voice steering is on.'
        : microphoneOwnedElsewhere && microphoneOwner
          ? microphoneOwner === 'voice-message'
            ? 'Another chat is recording a voice message.'
            : `${browserMicrophoneOwnerLabel(microphoneOwner)} is using the microphone.`
          : null;
  const continuousVoiceButtonDisabled =
    !continuousVoiceEnabled ||
    composerLocked ||
    voiceActionInFlight ||
    voiceRecordingActive ||
    microphoneOwnedElsewhere;
  const asks = useChatAsks(asksChat);
  const asksBadgeVisible = Boolean(asks.featureOn && asks.data && (asks.data.tracking || asks.data.asks.length > 0));
  // Editor mode, continuous voice steering and ask tracking start from the composer's options menu.
  const composerMenuActions: ChatComposerMenuAction[] = [
    {
      id: 'editor-mode',
      label: editorMode ? 'Close editor mode' : 'Open editor mode',
      title: editorMode
        ? 'Switch back to the chat composer'
        : 'Use a full text editor; queue with the button or Ctrl/Command+Enter',
      icon: <CodeEditorIcon />,
      badge: toggleEditorModeShortcut ? formatShortcutBinding(toggleEditorModeShortcut) : undefined,
      active: editorMode,
      onSelect: () => {
        preloadMonacoEditor();
        setEditorModeOpen(!editorMode);
      },
    },
    ...(continuousVoiceEnabled
      ? [
          {
            id: 'continuous-voice-steering',
            label: 'Start continuous voice steering',
            title: microphoneOwnedElsewhere ? voiceRecordDisabledReason ?? undefined : undefined,
            icon: <ContinuousVoiceIcon />,
            disabled: continuousVoiceButtonDisabled,
            onSelect: () => void continuousVoice.start(),
          },
        ]
      : []),
    ...(asks.featureOn && asks.data
      ? [
          {
            id: 'track-asks',
            label: asks.data.tracking ? 'Stop tracking asks' : 'Track asks',
            title: asks.data.tracking
              ? 'Stop updating the list of what you asked in this chat; the list is kept'
              : 'Keep a list of what you ask in this chat and whether it was done',
            icon: <AsksIcon />,
            active: asks.data.tracking,
            disabled: asks.tracking.isPending,
            onSelect: () => asks.tracking.mutate(!asks.data!.tracking),
          },
        ]
      : []),
    ...(composerControls?.menuActions ?? []),
  ];
  const composerControlsWithMenu: ChatComposerControlsConfig = {
    ...composerControls,
    controls: composerControls?.controls ?? [],
    menuActions: composerMenuActions,
  };
  const voicePauseButtonDisabled = !voiceRecordingCanPauseOrStop || voiceActionInFlight;
  const voiceStopButtonDisabled = !voiceRecordingCanPauseOrStop || voiceActionInFlight;
  const trimmed = draft.trim();
  const sendDisabled =
    composerLocked ||
    submissionDisabled ||
    voiceActionInFlight ||
    (trimmed.length === 0 &&
      attachments.length === 0 &&
      !voiceRecordingActive);
  const composerExpanded =
    editorMode ||
    alwaysExpanded ||
    composerFocused ||
    trimmed.length > 0 ||
    attachments.length > 0 ||
    Boolean(composerContext) ||
    referenceTiles.length > 0 ||
    Boolean(promptError || attachmentError) ||
    liveDictationStatusShown ||
    continuousVoiceActive;
  // On the folded line the agent and model picker sits beside the text. The placeholder keeps room for all of
  // itself and a gap before the picker: the picker gives way first, and a composer sized to its content grows.
  const collapsedControlsShown = !composerExpanded && Boolean(composerLeadingControls ?? composerTrailingControls);
  const [placeholderMinWidth, setPlaceholderMinWidth] = React.useState<number | undefined>(undefined);
  React.useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!collapsedControlsShown || !placeholder || !textarea) {
      setPlaceholderMinWidth(undefined);
      return;
    }
    const style = textarea.ownerDocument.defaultView?.getComputedStyle(textarea);
    const context = textarea.ownerDocument.createElement('canvas').getContext?.('2d');
    if (!style || !context) return;
    context.font = style.font || `${style.fontSize} ${style.fontFamily}`;
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    setPlaceholderMinWidth(Math.ceil(context.measureText(placeholder).width + padding + 16));
  }, [collapsedControlsShown, placeholder]);
  // Expanding and collapsing swap the textarea's padding; keep its height in step.
  React.useEffect(() => {
    resizeTextarea();
  }, [composerExpanded, resizeTextarea]);
  const voiceRecordingLabel =
    voiceRecordingStatus === 'starting'
      ? 'Starting…'
      : voiceRecordingStatus === 'recording'
        ? 'Recording'
        : voiceRecordingStatus === 'paused'
          ? 'Paused'
          : voiceRecordingStatus === 'transcribing'
            ? 'Transcribing…'
            : '';
  const voiceRecordingDuration = formatChatVoiceDuration(voiceRecordingDurationMillis);
  const continuousVoiceDuration = formatChatVoiceDuration(continuousVoice.durationMillis);
  const continuousVoiceLabel = continuousVoiceStatusLabel(
    continuousVoice.status,
    continuousVoice.pendingCount,
  );

  React.useEffect(() => {
    if (editorMode) preloadMonacoEditor();
  }, [editorMode]);

  React.useEffect(() => {
    voiceSendCoordinatorRef.current.cancel();
    setVoiceActionInFlight(false);
    void discardVoiceRecording();
  }, [discardVoiceRecording, resetKey]);

  React.useEffect(() => {
    if (!voiceRecordingActive) return;
    if (!composerLocked) return;
    voiceSendCoordinatorRef.current.cancel();
    setVoiceActionInFlight(false);
    void discardVoiceRecording();
  }, [composerLocked, discardVoiceRecording, voiceRecordingActive]);

  const previousWaitingRef = React.useRef(waiting);
  React.useEffect(() => {
    const startedWaiting = waiting && !previousWaitingRef.current;
    previousWaitingRef.current = waiting;
    if (!startedWaiting || draftRef.current.trim() || attachmentsRef.current.length > 0) return;
    textareaRef.current?.blur();
    editorRef.current?.blur();
    setComposerFocused(false);
  }, [waiting]);

  function rememberComposerSelection(selection: ChatComposerSelection) {
    composerSelectionRef.current = {
      start: Math.min(Math.max(0, selection.start), draftRef.current.length),
      end: Math.min(Math.max(selection.start, selection.end), draftRef.current.length),
    };
  }

  function readComposerSelection(): ChatComposerSelection {
    const editorSelection = editorMode ? editorRef.current?.getSelection() : null;
    const textarea = textareaRef.current;
    const selection = editorSelection ??
      (textarea
        ? { start: textarea.selectionStart, end: textarea.selectionEnd }
        : composerSelectionRef.current);
    rememberComposerSelection(selection);
    return composerSelectionRef.current;
  }

  function focusComposerAtSelection(selection = composerSelectionRef.current) {
    rememberComposerSelection(selection);
    if (editorMode) {
      editorRef.current?.setSelection(composerSelectionRef.current);
      editorRef.current?.focus();
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(
      composerSelectionRef.current.start,
      composerSelectionRef.current.end,
    );
  }

  function activateContinuousDictationComposer() {
    focusActiveComposer();
  }

  function focusActiveComposer() {
    activeComposer.focusComposer(activeComposerTargetId);
  }

  function preserveEditorFocus(event: React.MouseEvent<HTMLButtonElement>) {
    if (editorMode) event.preventDefault();
  }

  function setEditorModeOpen(open: boolean) {
    readComposerSelection();
    focusAfterModeChangeRef.current = true;
    setEditorFullHeightRequested(false);
    if (persistenceKey) {
      setChatInputEditorMode(persistenceKey, open);
    } else {
      setUncontrolledEditorMode(open);
    }
  }

  /** The shortcut: composer, editor, the editor at full height where it can fill the pane, then back. */
  function stepEditorMode() {
    const next = nextChatComposerEditorView(
      editorFullHeight ? 'full-height' : editorMode ? 'editor' : 'composer',
      fullHeightEditor,
    );
    if (next !== 'full-height') {
      setEditorModeOpen(next === 'editor');
      return;
    }
    readComposerSelection();
    focusAfterModeChangeRef.current = true;
    setEditorFullHeightRequested(true);
  }
  toggleEditorModeRef.current = stepEditorMode;

  React.useEffect(
    () =>
      registerChatComposerEditorModeTarget({
        id: editorModeShortcutTargetId,
        requiresExplicitFocus: composerNeedsExplicitFocus(composerRootRef.current),
        primary: focusTargetId === 'primary-chat',
        isEligible: () => {
          const root = composerRootRef.current;
          return Boolean(
            root &&
            root.isConnected &&
            root.getClientRects().length > 0 &&
            !root.closest('[aria-hidden="true"]') &&
            // The chat in the canvas's full-view panel is for reading; its composer is hidden, the canvas's writes.
            !root.closest('[data-canvas-chat-panel]'),
          );
        },
        toggle: () => toggleEditorModeRef.current(),
      }),
    [editorModeShortcutTargetId, focusTargetId],
  );

  React.useEffect(() => {
    if (!focusAfterModeChangeRef.current) return;
    focusAfterModeChangeRef.current = false;
    const id = requestAnimationFrame(() => focusComposerAtSelection());
    return () => cancelAnimationFrame(id);
  }, [editorMode, editorFullHeight]);

  function openPicker() {
    if (!attachmentsOn) return;
    if (attachmentControlsLocked) return;
    fileInputRef.current?.click();
  }

  async function beginVoiceRecordingFromComposer() {
    readComposerSelection();
    // Recording shows as one row; focusing the composer brings the text back.
    setComposerFocused(false);
    if (editorMode) focusComposerAtSelection();
    await startVoiceRecording();
    if (editorMode) {
      window.requestAnimationFrame(() => focusComposerAtSelection());
    }
  }

  /** Files and folders dragged from a File Explorer: a workspace link to each, after what is typed. */
  async function linkExplorerEntries(dropped: NonNullable<ReturnType<typeof fsEntriesFromDrop>>) {
    setAttachmentError(null);
    const links: string[] = [];
    for (const entry of dropped.entries) {
      const link = await workspaceLinkForPath({ shownId: dropped.browseId, homePath: dropped.homePath, path: entry.path }).catch(() => null);
      const name = entry.path.split('/').filter(Boolean).pop() || entry.path;
      // Parentheses would end the Markdown link early.
      if (link) links.push(`[${name.replace(/[[\]]/g, '')}](${link.replace(/\(/g, '%28').replace(/\)/g, '%29')})`);
    }
    if (!links.length) {
      setAttachmentError('Those files are in no workspace this Hub can link to.');
      return;
    }
    setDraft((current) => appendTextToDraft(current, links.join('\n')));
  }

  /** The same files as attachments: copies that stay as they are now (folders are left out). */
  async function attachExplorerFiles(dropped: NonNullable<ReturnType<typeof fsEntriesFromDrop>>) {
    setAttachmentError(null);
    const files: File[] = [];
    for (const entry of dropped.entries.filter((item) => !item.directory)) {
      const name = entry.path.split('/').filter(Boolean).pop() || 'file';
      try {
        const response = await fetch(`/api/drones/${encodeURIComponent(dropped.browseId)}/fs/download?path=${encodeURIComponent(entry.path)}`);
        if (!response.ok) throw new Error(`${name} could not be read (${response.status}).`);
        const blob = await response.blob();
        files.push(new File([blob], name, { type: mimeForChatAttachmentFile(new File([], name)) || blob.type }));
      } catch (error) {
        setAttachmentError(error instanceof Error ? error.message : String(error));
        return;
      }
    }
    if (files.length) addFiles(files, { source: 'file' });
  }

  /** Moves a text attachment into the composer text, below whatever is already typed. */
  function insertTextAttachment(id: string) {
    const attachment = attachmentsRef.current.find((item) => item.id === id);
    if (attachment?.kind !== 'text') return;
    removeAttachment(id);
    setDraft((current) => appendTextToDraft(current, attachment.text));
  }

  function removeAttachment(id: string) {
    setAttachmentError(null);
    setComposerAttachments((prev) => {
      const idx = prev.findIndex((a) => a.id === id);
      if (idx < 0) return prev;
      const next = prev.slice();
      const [removed] = next.splice(idx, 1);
      if (removed) revokeDraftImagePreviewUrls([removed]);
      return next;
    });
  }

  function makePastedTextAttachmentName(existingCount: number): string {
    return existingCount <= 0 ? 'pasted-text.txt' : `pasted-text-${existingCount + 1}.txt`;
  }

  function addFiles(
    files: File[] | FileList | null | undefined,
    options: { source?: 'file' | 'paste' } = {},
  ) {
    if (!attachmentsOn) return;
    if (!files) return;
    const list: File[] = Array.isArray(files) ? files : Array.from(files);
    if (list.length === 0) return;

    setAttachmentError(null);
    setComposerAttachments((prev) => {
      const next = prev.slice();

      for (const f of list) {
        if (!f) continue;
        const image = isLikelyImageFile(f);
        if (attachmentMode === 'images' && !image) {
          setAttachmentError('Only image files can be attached.');
          continue;
        }
        const size = Number((f as any).size ?? 0);
        const mime = mimeForChatAttachmentFile(f);
        const name = String((f as any).name ?? '').trim() || `attachment-${next.length + 1}`;
        const policy = validateChatAttachments([
          ...next.map(({ name, mime, size }) => ({ name, mime, size, uploaded: uploadsFiles })),
          { name, mime, size, uploaded: uploadsFiles },
        ]);
        if (!policy.ok) {
          setAttachmentError(
            attachmentPolicyError(policy.issue, attachmentMode === 'files' ? 'file' : 'image'),
          );
          if (
            policy.issue.code === 'too_many_attachments' ||
            policy.issue.code === 'attachments_too_large'
          ) {
            break;
          }
          continue;
        }
        const disposition = options.source === 'paste' && image ? 'prompt' : 'artifact';
        if (image) {
          const previewUrl = URL.createObjectURL(f);
          next.push({
            kind: 'image',
            id: makeDraftImageAttachmentId(),
            file: f,
            name,
            mime,
            size: Math.floor(size),
            previewUrl,
            disposition,
          });
        } else {
          next.push({
            kind: 'file',
            id: makeDraftImageAttachmentId(),
            file: f,
            name,
            mime,
            size: Math.floor(size),
            disposition,
          });
        }
      }

      return next;
    });
  }

  function addPastedTextAttachment(textRaw: string) {
    if (!attachmentsOn) return;
    const text = String(textRaw ?? '');
    if (!text) return;
    const size = textByteLength(text);
    setAttachmentError(null);
    setComposerAttachments((prev) => {
      const textCount = prev.filter((attachment) => attachment.kind === 'text').length;
      const name = makePastedTextAttachmentName(textCount);
      const policy = validateChatAttachments([
        ...prev.map(({ name, mime, size }) => ({ name, mime, size, uploaded: uploadsFiles })),
        { name, mime: 'text/plain', size },
      ]);
      if (!policy.ok) {
        setAttachmentError(attachmentPolicyError(policy.issue, 'text'));
        return prev;
      }
      return [
        ...prev,
        {
          kind: 'text',
          id: makeDraftImageAttachmentId(),
          text,
          name,
          mime: 'text/plain',
          size,
          disposition: 'artifact',
        },
      ];
    });
  }

  function handleComposerPaste(
    clipboardData: DataTransfer,
    preventDefault: () => void,
    options: { allowTextAttachment: boolean },
  ) {
    const files = attachmentMode === 'files'
      ? filesFromClipboardData(clipboardData)
      : imageFilesFromClipboardData(clipboardData);
    if (attachmentsOn && !attachmentControlsLocked && files.length > 0) {
      preventDefault();
      addFiles(files, { source: 'paste' });
      return;
    }
    const pastedText = String(clipboardData.getData('text/plain') ?? '');
    const plainTextPaste = plainTextPasteRef.current;
    plainTextPasteRef.current = false;
    if (attachmentsOn && !attachmentControlsLocked && pastedText.trim()) {
      const matchingAttachment = attachmentsRef.current.find(
        (attachment) => attachment.kind === 'text' && attachment.text === pastedText,
      );
      if (matchingAttachment) {
        removeAttachment(matchingAttachment.id);
        // Let the editor paste at the current selection, preserving native undo.
        return;
      }
    }
    // Paste again, use "Insert as text", or Ctrl+Shift+V to put attached text in the composer.
    if (
      options.allowTextAttachment &&
      !plainTextPaste &&
      attachmentsOn &&
      !attachmentControlsLocked &&
      pastedText.trim()
    ) {
      preventDefault();
      addPastedTextAttachment(pastedText);
    }
  }

  /** Reads and uploads the snapshot's attachments for sending; throws when one cannot be read or uploaded. */
  async function encodeSnapshotAttachments(snapshot: ChatSubmissionSnapshot): Promise<ChatAttachmentPayload[]> {
    const { attachments: snapshotAttachments } = snapshot;
    return await Promise.all(
      snapshotAttachments.map(async (a): Promise<ChatAttachmentPayload> =>
        uploadAttachmentFile && a.kind === 'file' && isUploadedChatAttachmentFile({ ...a, uploaded: true })
          ? {
              name: a.name,
              mime: a.mime,
              size: a.size,
              uploadId: await uploadAttachmentFile(a.file).catch((error: unknown) => {
                throw Object.assign(
                  new Error(`Failed to upload ${a.name}: ${error instanceof Error ? error.message : String(error)}`),
                  { attachmentUploadFailed: true },
                );
              }),
              disposition: a.disposition,
            }
          : a.kind === 'image'
          ? {
              name: a.name,
              mime: a.mime,
              size: a.size,
              dataBase64: await fileToBase64(a.file),
              disposition: a.disposition,
            }
          : a.kind === 'text'
            ? {
              name: a.name,
              mime: a.mime,
              size: a.size,
              dataBase64: await blobToBase64(new Blob([a.text], { type: a.mime })),
              disposition: a.disposition,
            }
            : {
                name: a.name,
                mime: a.mime,
                size: a.size,
                dataBase64: await fileToBase64(a.file),
                disposition: a.disposition,
              },
      ),
    );
  }

  async function submitPromptSnapshot(
    snapshot: ChatSubmissionSnapshot,
    context: ChatSendContext,
    submit: ChatInputProps['onSend'] = onSend,
  ) {
    const { prompt, attachments: snapshotAttachments } = snapshot;
    setAttachmentError(null);
    let encoded: ChatAttachmentPayload[] = [];
    try {
      encoded = await encodeSnapshotAttachments(snapshot);
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      const restored = restoreSubmissionSnapshot(snapshot);
      if (restored.draftRestored || restored.attachmentsRestored) {
        setAttachmentError(e?.attachmentUploadFailed ? msg : `Failed to read attachment: ${msg}`);
      }
      return;
    }

    const ok = await submit({ prompt, attachments: encoded }, context);
    if (!ok) {
      restoreSubmissionSnapshot(snapshot);
    } else {
      // Sent: revoke preview URLs for the snapshot attachments.
      companionUndoRef.current = null;
      revokeDraftImagePreviewUrls(snapshotAttachments);
    }
  }

  /**
   * Sends a snapshot taken out of this composer earlier, to the recipients `submit` was for. Unlike a normal send it
   * never puts the text back here on failure: the composer may show other chats by now. The caller keeps it instead.
   */
  async function deliverDetachedSnapshot(
    snapshot: ChatSubmissionSnapshot,
    context: ChatSendContext,
    submit: ChatInputProps['onSend'],
  ): Promise<boolean> {
    try {
      const encoded = await encodeSnapshotAttachments(snapshot);
      if (!(await submit({ prompt: snapshot.prompt, attachments: encoded }, context))) return false;
    } catch {
      return false;
    }
    revokeDraftImagePreviewUrls(snapshot.attachments);
    return true;
  }

  function takeSubmissionSnapshot(): ChatSubmissionSnapshot | null {
    const snapshot = takeChatComposerDraftSnapshot<DraftChatAttachment>({
      draft: draftRef,
      attachments: attachmentsRef,
      revision: draftRevisionRef,
    });
    if (!snapshot) return null;
    setDraft('', false);
    setComposerAttachments([], false);
    return snapshot;
  }

  function restoreSubmissionSnapshot(snapshot: ChatSubmissionSnapshot) {
    const restored = restoreChatComposerDraftSnapshot<DraftChatAttachment>({
      draft: draftRef,
      attachments: attachmentsRef,
      revision: draftRevisionRef,
      snapshot,
    });
    if (restored.draftRestored) setDraft(snapshot.prompt, false);
    if (restored.attachmentsRestored) setComposerAttachments(snapshot.attachments, false);
    else revokeDraftImagePreviewUrls(snapshot.attachments);
    return restored;
  }

  function beginVoiceAction(actionWillSend = false): number | null {
    const token = voiceSendCoordinatorRef.current.begin(actionWillSend);
    if (token == null) return null;
    setVoiceActionInFlight(true);
    return token;
  }

  function endVoiceAction(token: number): PendingChatSend | null {
    if (!voiceSendCoordinatorRef.current.isCurrent(token)) return null;
    const pendingSend = voiceSendCoordinatorRef.current.finish(token);
    setVoiceActionInFlight(false);
    return pendingSend;
  }

  async function stopVoiceRecordingAndAppendDraft(
    actionToken: number,
  ): Promise<{ draft: string; caret: number } | null> {
    const transcript = await stopVoiceRecordingForTranscript();
    if (!voiceSendCoordinatorRef.current.isCurrent(actionToken)) return null;
    if (!transcript) {
      return { draft: draftRef.current, caret: composerSelectionRef.current.end };
    }
    // Append to the latest draft, regardless of the saved cursor or selection.
    const draft = mergeDraftWithVoiceTranscript(draftRef.current, transcript);
    const caret = draft.length;
    setDraft(draft);
    rememberComposerSelection({ start: caret, end: caret });
    return { draft, caret };
  }

  async function stopVoiceRecordingAndFillDraft() {
    const actionToken = beginVoiceAction();
    if (actionToken == null) return;
    const before = draftRef.current;
    let result: { draft: string; caret: number } | null = null;
    let pendingSend: PendingChatSend | null = null;
    try {
      result = await stopVoiceRecordingAndAppendDraft(actionToken);
    } finally {
      pendingSend = endVoiceAction(actionToken);
    }
    if (result == null) return;
    if (pendingSend) {
      await submitCurrentComposer(pendingSend.context, pendingSend.submit, true);
      return;
    }
    if (result.draft === before) {
      setAttachmentError((current) => current || 'No speech detected.');
    }
  }

  function toggleVoiceRecordingFromShortcut(): boolean {
    if (voiceRecordingStatus === 'idle' && voiceRecordDisabledReason) {
      // Say why instead of doing nothing.
      setAttachmentError(voiceRecordDisabledReason);
      return true;
    }
    if (composerLocked || continuousVoiceActive || microphoneOwnedElsewhere) return false;
    if (voiceRecordingStatus === 'idle') {
      readComposerSelection();
      // Stay expanded only when the shortcut was pressed while typing.
      setComposerFocused(textareaRef.current !== null && textareaRef.current === textareaRef.current.ownerDocument.activeElement);
      void startVoiceRecording();
      return true;
    }
    if (voiceRecordingStatus === 'starting' || voiceRecordingCanPauseOrStop) {
      void stopVoiceRecordingAndFillDraft();
      return true;
    }
    return voiceRecordingStatus === 'transcribing';
  }

  function toggleVoiceRecordingPauseFromShortcut(): boolean {
    if (!voiceRecordingCanPauseOrStop || voiceActionInFlight) return false;
    toggleVoiceRecordingPause();
    return true;
  }

  function discardVoiceRecordingFromShortcut(): boolean {
    if (!voiceRecordingActive) return false;
    voiceSendCoordinatorRef.current.cancel();
    setVoiceActionInFlight(false);
    void discardVoiceRecording();
    return true;
  }

  function clearComposerFromShortcut(): boolean {
    if (composerLocked || voiceRecordingActive || !draftRef.current) return false;
    const before = draftRef.current;
    readComposerSelection();
    if (editorMode) {
      if (!editorRef.current?.applyCompanionEdit('')) return false;
    } else {
      setDraft('');
      companionUndoRef.current = {
        before,
        after: '',
        afterRevision: String(draftRevisionRef.current),
      };
    }
    rememberComposerSelection({ start: 0, end: 0 });
    window.requestAnimationFrame(() => focusComposerAtSelection({ start: 0, end: 0 }));
    return true;
  }

  toggleVoiceRecordingShortcutRef.current = toggleVoiceRecordingFromShortcut;
  toggleVoiceRecordingPauseShortcutRef.current = toggleVoiceRecordingPauseFromShortcut;
  discardVoiceRecordingShortcutRef.current = discardVoiceRecordingFromShortcut;
  clearComposerShortcutRef.current = clearComposerFromShortcut;

  async function submitCurrentComposer(
    context: ChatSendContext,
    submit: ChatInputProps['onSend'] = onSend,
    transcribingVoiceRecording = false,
  ): Promise<void> {
    const snapshot = takeSubmissionSnapshot();
    if (!snapshot) {
      if (transcribingVoiceRecording) {
        setAttachmentError((current) => current || 'No speech detected.');
      }
      return;
    }
    await submitPromptSnapshot(snapshot, context, submit);
  }

  function sendNow(
    context: ChatSendContext,
    submit: ChatInputProps['onSend'] = onSend,
  ): boolean {
    if (composerLocked || submissionDisabled) return false;
    const sendRequest = { context, submit };
    const disposition = voiceSendCoordinatorRef.current.requestSend(sendRequest);
    if (disposition !== 'run-now') return true;
    if (
      !voiceRecordingActive &&
      !draftRef.current.trim() &&
      attachmentsRef.current.length === 0
    ) return false;
    void (async () => {
      const transcribingVoiceRecording = voiceRecordingActive;
      if (voiceRecordingActive) {
        const actionToken = beginVoiceAction(true);
        if (actionToken == null) return;
        try {
          const result = await stopVoiceRecordingAndAppendDraft(actionToken);
          if (result == null) return;
        } finally {
          endVoiceAction(actionToken);
        }
      }
      await submitCurrentComposer(context, submit, transcribingVoiceRecording);
    })();
    return true;
  }

  detachDraftRef.current = () => {
    if (composerLocked || submissionDisabled || voiceRecordingActive) return null;
    const snapshot = takeSubmissionSnapshot();
    if (!snapshot) return null;
    // This render's onSend and returnHere: they keep the recipients the text was for, whatever shows later.
    const submit = onSend;
    const showRecipients = returnHere;
    const key = sendKey;
    const registry = activeComposer;
    return {
      // This render's key, not the ref: leaving runs after the next render has set the ref to the new recipients.
      key,
      label: sendLabel?.trim() || droneName,
      prompt: snapshot.prompt,
      payload: snapshot,
      send: (deliveryMode) => deliverDetachedSnapshot(snapshot, { trigger: 'keyboard', deliveryMode }, submit),
      returnHere: showRecipients
        ? () => {
            showRecipients();
            // Once they show, their composer is the target again, wherever the person clicked from. It may be a new
            // composer by then (the main chat's remounts per chat), so it is found by its recipients.
            let tries = 0;
            const focusWhenBack = () => {
              if (registry.focusComposerBySendKey(key) || ++tries > 20) return;
              window.setTimeout(focusWhenBack, 50);
            };
            window.setTimeout(focusWhenBack, 0);
          }
        : undefined,
    };
  };

  restoreDraftRef.current = (draft) => {
    if (composerLocked) return false;
    const snapshot = draft.payload as ChatSubmissionSnapshot;
    const current = draftRef.current.trimEnd();
    const prompt = snapshot.prompt;
    const content = current && prompt ? `${current}\n${prompt}` : current || prompt;
    // Like any outside edit: the full text editor takes it through its own model.
    if (editorModeRef.current) {
      if (!editorRef.current?.applyCompanionEdit(content)) return false;
    } else {
      setDraft(content);
    }
    if (snapshot.attachments.length > 0) setComposerAttachments((previous) => [...previous, ...snapshot.attachments]);
    return true;
  };

  sendMessageShortcutRef.current = (deliveryMode = DEFAULT_CHAT_MESSAGE_DELIVERY_MODE) =>
    sendNow({
      trigger: 'keyboard',
      deliveryMode,
    });

  sendRecordingInClonedChatRef.current = () => {
    if (!voiceRecordingActive) return false;
    // Reserve R while recording even when this composer cannot clone chats.
    if (onSendInNewChat) {
      sendNow({ trigger: 'keyboard', deliveryMode: 'queue', cloneImmediately: true }, onSendInNewChat);
    }
    return true;
  };

  sendRecordingInSideChatRef.current = (kind) => {
    if (!voiceRecordingActive) return false;
    // Like R, reserved while recording even where side chats are unavailable.
    if (onSendInSideChat) {
      sendNow({ trigger: 'keyboard', deliveryMode: 'queue' }, (payload, context) =>
        onSendInSideChat(payload, context, kind),
      );
    }
    return true;
  };

  const sendButtonLabel =
    showStopAction && !showSeparateStopAction
      ? stopping
        ? 'Stopping...'
        : 'Stop'
      : voiceActionInFlight
        ? voiceRecordingStatus === 'transcribing'
          ? 'Transcribing...'
          : 'Sending...'
        : waiting && !allowSendWhileWaiting
          ? 'Waiting...'
          : 'Send';

  return (
    <div
      ref={composerRootRef}
      data-active-composer-id={activeComposerTargetId}
      data-editor-mode-target-id={editorModeShortcutTargetId}
      data-onboarding-id="chat.input"
      data-live-dictation-target={liveDictationTargeted ? 'true' : undefined}
      data-editor-full-height={editorFullHeight ? 'true' : undefined}
      className={`dh-chat-composer bg-[var(--chat-background)] px-3 pb-3 pt-1.5 [font-family:var(--chat-composer-font)] ${
        // Covers the pane from its bottom edge: the transcript keeps its place underneath.
        editorFullHeight ? 'absolute inset-x-0 bottom-0 z-30 flex h-[100cqh] flex-col' : 'flex-shrink-0'
      }`}
      onPointerDownCapture={() => {
        markCurrentChatComposerEditorModeTarget(editorModeShortcutTargetId);
      }}
      onKeyDownCapture={(event) => {
        if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing) return;
        if (!isShortcutMatch(toggleEditorModeShortcut, event)) return;
        event.preventDefault();
        event.stopPropagation();
        markCurrentChatComposerEditorModeTarget(editorModeShortcutTargetId);
        stepEditorMode();
      }}
      onDragEnter={(e) => {
        if (!attachmentsOn) return;
        if (attachmentControlsLocked) return;
        if (e.dataTransfer?.types?.includes?.('Files')) setDragActive(true);
      }}
      onDragOver={(e) => {
        // Files from a File Explorer link into the text, attachments or not.
        if (e.dataTransfer?.types?.includes?.(FS_ENTRIES_DRAG_TYPE)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = e.altKey && attachmentsOn ? 'copy' : 'link';
          return;
        }
        if (!attachmentsOn) return;
        if (attachmentControlsLocked) return;
        e.preventDefault();
      }}
      onDragLeave={() => {
        if (!attachmentsOn) return;
        setDragActive(false);
      }}
      onDrop={(e) => {
        const explorer = e.dataTransfer ? fsEntriesFromDrop(e.dataTransfer) : null;
        if (explorer) {
          e.preventDefault();
          setDragActive(false);
          // Alt attaches copies of the files instead, where the composer takes attachments.
          if (e.altKey && attachmentsOn && !attachmentControlsLocked) void attachExplorerFiles(explorer);
          else void linkExplorerEntries(explorer);
          return;
        }
        if (!attachmentsOn) return;
        if (attachmentControlsLocked) return;
        e.preventDefault();
        setDragActive(false);
        addFiles(e.dataTransfer?.files ?? null, { source: 'file' });
      }}
    >
      <div className={`mx-auto max-w-[73.125rem] ${editorFullHeight ? 'flex min-h-0 w-full flex-1 flex-col' : ''}`}>
        {(promptError || attachmentError) && (
          <div className="mb-2 text-11 text-[var(--red)] px-1" title={promptError || attachmentError || undefined}>
            {promptError || attachmentError}
          </div>
        )}
        {composerTopAction || asksBadgeVisible ? (
          <div className="mb-1 flex min-h-7 items-center justify-start gap-2 empty:hidden">
            {asksBadgeVisible ? (
              <>
                <ChatAsksBadge state={asks} />
                {composerTopAction ? <div className="flex min-w-0 flex-1 items-center">{composerTopAction}</div> : null}
              </>
            ) : composerTopAction}
          </div>
        ) : null}
        <div
          data-chat-composer-expanded={composerExpanded ? 'true' : 'false'}
          data-chat-composer-editor={editorMode ? 'true' : undefined}
          onFocusCapture={(event) => {
            markCurrentChatComposerEditorModeTarget(editorModeShortcutTargetId);
            focusActiveComposer();
            const target = event.target;
            if (
              target instanceof Element &&
              target.closest('[data-chat-composer-collapsed-action="true"], [data-chat-composer-collapsed-controls="true"]')
            ) return;
            // A picker's menu is portalled out to the end of the page, but React still passes its focus up here.
            // Choosing an agent or model from the folded line leaves the composer folded.
            if (target instanceof Node && !event.currentTarget.contains(target)) return;
            setComposerFocused(true);
          }}
          onBlurCapture={(event) => {
            const nextTarget = event.relatedTarget;
            if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
            // A picker's menu (agent, model) opens at the end of the page, outside the composer. Moving into it is
            // still using the composer: folded, the composer would take the picker, and its open menu, away.
            if (nextTarget instanceof Element && nextTarget.closest('[data-radix-popper-content-wrapper]')) return;
            setComposerFocused(false);
          }}
          className={`dh-chat-composer-box relative min-h-[3.25rem] overflow-visible ${editorFullHeight ? 'flex flex-1 flex-col' : ''} rounded-[var(--chat-composer-radius)] border bg-[var(--chat-composer-surface)] shadow-[var(--chat-composer-shadow)] transition-colors ${
            dragActive ? 'border-[var(--accent)]' : 'border-[var(--chat-composer-border)]'
          } ${referenceDropActive ? 'ring-1 ring-[var(--accent)]' : ''} ${
            liveDictationTargeted
              ? 'ring-1 ring-[var(--accent-muted)] ring-offset-1 ring-offset-[var(--chat-background)]'
              : ''
          }`}
        >
          <ChatComposerContext config={composerContext} />
          {referenceTiles.length > 0 || (attachmentsOn && attachments.length > 0) ? (
            // Small tiles like the Companion's: no heading, one row, remove on hover.
            <div aria-label="Attachments" className="flex gap-1.5 overflow-x-auto px-2.5 pb-0.5 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {referenceTiles.map((tile) => (
                <div key={tile.id} className="group relative shrink-0" data-reference-tile={tile.kind}>
                  <div role="img" aria-label={tile.title} title={tile.title} className={ATTACHMENT_TILE_CLASS}>
                    <AttachmentTileLabel badge={tile.kind} name={tile.label} />
                  </div>
                  <button type="button" aria-label={`Remove ${tile.label}`} title="Remove" onClick={tile.onRemove}
                    className={ATTACHMENT_TILE_REMOVE_CLASS}>×</button>
                </div>
              ))}
              {attachmentsOn ? attachments.map((a) => {
                const readable = draftAttachmentIsReadable(a);
                const view = (target: HTMLElement) => setViewedAttachment({
                  attachment: a.kind === 'image' ? { kind: 'image', name: a.name, src: a.previewUrl } : viewedDraftText(a),
                  container: portalContainerOf(target),
                });
                return (
                  <div key={a.id} className="group relative shrink-0">
                    <button type="button" aria-label={`View ${a.name}`} title={`${a.name} · ${formatBytes(a.size)}`}
                      disabled={a.kind !== 'image' && !readable}
                      onClick={(event) => view(event.currentTarget)}
                      className={`${ATTACHMENT_TILE_CLASS} enabled:hover:border-[var(--accent-border)]`}>
                      {a.kind === 'image' ? (
                        <img src={a.previewUrl} alt="" className="h-full w-full object-cover" />
                      ) : a.kind === 'text' ? (
                        <span aria-hidden="true" className="block h-full whitespace-pre-wrap break-all p-1 text-left font-mono text-[5px] leading-[6px] text-[var(--fg-secondary)]">{a.text.slice(0, 260)}</span>
                      ) : (
                        <AttachmentTileLabel badge={/\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1] ?? 'file'} name={a.name} />
                      )}
                    </button>
                    {a.kind === 'text' ? (
                      <button type="button" aria-label={`Insert ${a.name} as text`} title="Insert as text, below anything already typed"
                        disabled={attachmentControlsLocked} onClick={() => insertTextAttachment(a.id)}
                        className="absolute bottom-0.5 left-0.5 flex h-4 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--panel-raised)] px-1 text-[9px] leading-none text-[var(--accent)] opacity-0 shadow-sm hover:text-[var(--fg)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] group-hover:opacity-100 disabled:cursor-not-allowed">
                        Insert
                      </button>
                    ) : null}
                    <button type="button" aria-label={`Remove ${a.name}`} title="Remove"
                      disabled={attachmentControlsLocked} onClick={() => removeAttachment(a.id)}
                      className={ATTACHMENT_TILE_REMOVE_CLASS}>
                      ×
                    </button>
                  </div>
                );
              }) : null}
            </div>
          ) : null}

          {viewedAttachment ? <AttachmentViewerDialog attachment={viewedAttachment.attachment} portalContainer={viewedAttachment.container} onClose={() => setViewedAttachment(null)} /> : null}
          {linkPicker ? (
            <LinkFilePicker
              portalContainer={linkPicker.container}
              onClose={() => setLinkPicker(null)}
              onPick={({ name, link }) => {
                setLinkPicker(null);
                setDraft((current) => appendTextToDraft(current, `[${name.replace(/[[\]]/g, '')}](${link.replace(/\(/g, '%28').replace(/\)/g, '%29')})`));
                focusComposerAtSelection();
              }}
            />
          ) : null}
          {attachmentsOn ? (
            <input
              ref={fileInputRef}
              type="file"
              accept={attachmentMode === 'images' ? 'image/*' : undefined}
              multiple
              className="hidden"
              onChange={(event) => {
                addFiles(event.currentTarget.files, { source: 'file' });
                event.currentTarget.value = '';
              }}
              disabled={attachmentControlsLocked}
            />
          ) : null}

          <div className={`dh-chat-composer-row relative flex ${editorMode ? 'items-stretch' : 'items-center'} ${editorFullHeight ? 'min-h-0 flex-1' : ''} ${composerExpanded ? (editorMode ? '' : 'px-4') : 'dh-chat-composer-row--collapsed min-h-[3.125rem] px-[.5625rem]'}`}>
            {!composerExpanded && voiceRecordingActive ? (
              <>
                <button
                  type="button"
                  data-chat-composer-collapsed-action="true"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void discardVoiceRecording()}
                  disabled={voiceRecordingStatus === 'transcribing' || voiceActionInFlight}
                  className="inline-flex h-[2.125rem] w-[2.125rem] flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--red-border)] bg-[var(--red-subtle)] text-[var(--red)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Discard recording"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M6 6l12 12" />
                    <path d="M18 6L6 18" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setComposerFocused(true);
                    window.requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  aria-label="Type a message while recording"
                  className="flex min-w-0 flex-1 cursor-text items-center gap-[.4375rem] self-stretch px-3 text-left text-[.625rem] font-medium tracking-[.015625rem] outline-none"
                >
                  <span
                    className={`h-[.4375rem] w-[.4375rem] flex-shrink-0 rounded-full ${
                      voiceRecordingStatus === 'paused'
                        ? 'bg-[var(--yellow)]'
                        : voiceRecordingStatus === 'transcribing'
                          ? 'bg-[var(--accent)]'
                          : 'bg-[var(--red)]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate text-[var(--accent)]" aria-live="polite">{voiceRecordingLabel}</span>
                  <span className="flex-shrink-0 text-compact font-normal tabular-nums tracking-normal text-[var(--chat-composer-fg)]" aria-label={`${voiceRecordingDuration} elapsed`}>
                    {voiceRecordingDuration}
                  </span>
                </button>
                <div className="flex flex-shrink-0 items-center gap-[.4375rem]">
                  <button
                    type="button"
                    data-chat-composer-collapsed-action="true"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => toggleVoiceRecordingPause()}
                    disabled={voicePauseButtonDisabled}
                    className={`inline-flex h-[2.125rem] w-[2.125rem] items-center justify-center rounded-[var(--chat-composer-control-radius)] border transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40 ${
                      voiceRecordingStatus === 'paused'
                        ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                        : 'border-[var(--chat-composer-control-border)] bg-[var(--chat-composer-control-bg)] text-[var(--chat-composer-control-fg)]'
                    }`}
                    aria-label={voiceRecordingStatus === 'paused' ? 'Resume recording' : 'Pause recording'}
                  >
                    {voiceRecordingStatus === 'paused' ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                        <path d="M8 5v14l11-7Z" />
                      </svg>
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M9 5v14" />
                        <path d="M15 5v14" />
                      </svg>
                    )}
                  </button>
                  <button
                    type="button"
                    data-chat-composer-collapsed-action="true"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void stopVoiceRecordingAndFillDraft()}
                    disabled={voiceStopButtonDisabled}
                    className="inline-flex h-[2.125rem] w-[2.125rem] items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--green-border)] bg-[var(--green-subtle)] text-[var(--green)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label="Stop recording and transcribe"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="7" y="7" width="10" height="10" rx="1" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    data-chat-composer-collapsed-action="true"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      sendNow({
                        trigger: 'button',
                        deliveryMode: DEFAULT_CHAT_MESSAGE_DELIVERY_MODE,
                      })
                    }
                    disabled={sendDisabled}
                    className="inline-flex h-[2.125rem] w-[2.125rem] items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={voiceActionInFlight ? sendButtonLabel : 'Transcribe and send recording'}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 19V5" />
                      <path d="m5 12 7-7 7 7" />
                    </svg>
                  </button>
                </div>
              </>
            ) : (
              <>
            {!composerExpanded && attachmentsOn ? (
              <button
                type="button"
                data-chat-composer-collapsed-action="true"
                onMouseDown={(event) => event.preventDefault()}
                onClick={openPicker}
                disabled={attachmentControlsLocked}
                className="inline-flex h-[2.125rem] w-[2.125rem] flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] text-[var(--chat-composer-fg)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                aria-label={attachmentMode === 'files' ? 'Attach files' : 'Attach images'}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14" />
                  <path d="M5 12h14" />
                </svg>
              </button>
            ) : null}
            {!composerExpanded && !voiceRecordingActive ? (
              <ChatComposerEditorToggle onToggle={() => setEditorModeOpen(true)} />
            ) : null}
            {editorMode ? (
              <div
                className={`min-w-0 flex-1 overflow-hidden ${
                  !composerContext && attachments.length === 0 && referenceTiles.length === 0
                    ? 'rounded-t-[var(--chat-composer-radius)]'
                    : ''
                }`}
                onPasteCapture={(event) =>
                  handleComposerPaste(
                    event.clipboardData,
                    () => event.preventDefault(),
                    { allowTextAttachment: false },
                  )
                }
              >
                <ChatComposerEditor
                  key={resetKey}
                  ref={editorRef}
                  fillHeight={editorFullHeight}
                  value={draft}
                  disabled={composerLocked}
                  autoFocus={autoFocus}
                  focusTargetId={focusTargetId}
                  initialSelection={composerSelectionRef.current}
                  onChange={setDraft}
                  onSelectionChange={rememberComposerSelection}
                  onFocus={activateContinuousDictationComposer}
                  mentionOptions={mentionOptions}
                  onSendQueued={() => {
                    if (editorCtrlEnterBehavior === 'new-chat' && onSendInNewChat) {
                      sendNow(
                        { trigger: 'keyboard', deliveryMode: 'asap' },
                        onSendInNewChat,
                      );
                      return;
                    }
                    sendNow({ trigger: 'keyboard', deliveryMode: 'queue' });
                  }}
                  ariaLabel={`Edit message for ${droneName}`}
                />
              </div>
            ) : (
            <textarea
              ref={textareaRef}
              data-chat-input-focus-id={focusTargetId || undefined}
              value={draft}
              onFocus={activateContinuousDictationComposer}
              onChange={(event) => {
                setDraft(event.target.value);
                rememberComposerSelection({
                  start: event.target.selectionStart,
                  end: event.target.selectionEnd,
                });
              }}
              onSelect={(event) =>
                rememberComposerSelection({
                  start: event.currentTarget.selectionStart,
                  end: event.currentTarget.selectionEnd,
                })
              }
              onPaste={(event) => {
                handleComposerPaste(
                  event.clipboardData,
                  () => event.preventDefault(),
                  { allowTextAttachment: true },
                );
              }}
              onKeyDown={(event) => {
                if ((event.nativeEvent as any)?.isComposing) return;
                plainTextPasteRef.current =
                  (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'v';
                const companionUndoValue = companionTextareaUndoValue(
                  companionUndoRef.current,
                  draftRef.current,
                  String(draftRevisionRef.current),
                );
                if (
                  (event.metaKey || event.ctrlKey) &&
                  !event.shiftKey &&
                  event.key.toLowerCase() === 'z' &&
                  companionUndoValue !== null
                ) {
                  event.preventDefault();
                  companionUndoRef.current = null;
                  setDraft(companionUndoValue);
                  return;
                }
                if (event.key === 'Escape') {
                  event.currentTarget.blur();
                  return;
                }
                const shortcutAction = chatSendShortcut({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  ctrlKey: event.ctrlKey,
                  metaKey: event.metaKey,
                  altKey: event.altKey,
                  hasContent:
                    Boolean(draftRef.current.trim()) ||
                    attachmentsRef.current.length > 0 ||
                    voiceRecordingActive,
                });
                if (!shortcutAction) return;
                if (shortcutAction === 'new-chat' && !onSendInNewChat) return;
                event.preventDefault();
                if (shortcutAction === 'new-chat') {
                  sendNow(
                    { trigger: 'keyboard', deliveryMode: 'asap' },
                    onSendInNewChat!,
                  );
                  return;
                }
                sendNow({ trigger: 'keyboard', deliveryMode: shortcutAction });
              }}
              rows={1}
              placeholder={placeholder}
              style={placeholderMinWidth ? { minWidth: placeholderMinWidth } : undefined}
              className={`min-w-0 max-h-[8.25rem] flex-1 resize-none border-0 bg-transparent text-chat leading-[1.375rem] text-[var(--chat-composer-fg)] caret-[var(--cursor)] placeholder:text-[var(--chat-composer-placeholder)] focus:outline-none ${
                composerExpanded ? 'min-h-[2.75rem] px-0 pb-0 pt-3' : 'min-h-[3.125rem] overflow-hidden text-ellipsis whitespace-nowrap px-3.5 pb-3 pt-[.9375rem]'
              }`}
              // Typing is allowed while recording; the transcript appends to the draft when it stops.
              disabled={composerLocked}
              autoFocus={Boolean(autoFocus)}
              aria-label={`Message ${droneName}`}
              aria-keyshortcuts={
                onSendInNewChat ? 'Enter Tab Control+Enter Meta+Enter' : 'Enter Tab'
              }
            />
            )}
            {!composerExpanded ? (
              <>
                {/* The agent, model and reasoning stay in sight on the single line, and change from here without
                    opening the composer: the toolbar that holds them is only there when it is open. */}
                {composerLeadingControls ?? composerTrailingControls ? (
                  <div data-chat-composer-collapsed-controls="true" className="flex min-w-0 max-w-[55%] flex-shrink items-center">
                    {composerLeadingControls ?? composerTrailingControls}
                  </div>
                ) : null}
                {!voiceRecordingActive && composerStatus ? (
                  <div
                    data-chat-composer-collapsed-action="true"
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    {composerStatus}
                  </div>
                ) : null}
                <button
                  type="button"
                  data-chat-composer-collapsed-action="true"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    textareaRef.current?.blur();
                    void beginVoiceRecordingFromComposer();
                  }}
                  disabled={voiceRecordButtonDisabled}
                  className="inline-flex h-[2.125rem] w-[2.125rem] flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] text-[var(--chat-composer-fg)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Record voice message"
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
                    <path d="M5 11a7 7 0 0 0 14 0" />
                    <path d="M12 18v3" />
                  </svg>
                </button>
                {showStopAction ? (
                  <button
                    type="button"
                    data-chat-composer-collapsed-action="true"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void onStop?.()}
                    disabled={stopping}
                    className="inline-flex h-[2.125rem] w-[2.125rem] flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--red-border)] bg-[var(--red-subtle)] text-[var(--red)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={stopping ? 'Stopping response' : 'Stop response'}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="7" y="7" width="10" height="10" rx="1" />
                    </svg>
                  </button>
                ) : null}
              </>
            ) : null}
              </>
            )}
          </div>

          {composerExpanded ? (
            <div
              data-chat-composer-toolbar="true"
              className={`dh-chat-composer-toolbar flex min-h-[2.9375rem] flex-wrap items-center gap-[.4375rem] px-[.5625rem] pb-[.5625rem] ${
                editorMode ? 'pt-[.4375rem]' : ''
              }`}
            >
              {voiceRecordingActive ? (
                <button
                  type="button"
                  onMouseDown={preserveEditorFocus}
                  onClick={() => void discardVoiceRecording()}
                  disabled={voiceRecordingStatus === 'transcribing' || voiceActionInFlight}
                  className="inline-flex h-[2.375rem] w-[2.375rem] items-center justify-center rounded-[.5rem] border border-[var(--red-border)] bg-[var(--red-subtle)] text-[var(--red)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Discard recording"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M6 6l12 12" />
                    <path d="M18 6L6 18" />
                  </svg>
                </button>
              ) : continuousVoiceActive ? (
                <button
                  type="button"
                  onMouseDown={preserveEditorFocus}
                  onClick={() => void continuousVoice.cancel()}
                  className="inline-flex h-[2.375rem] w-[2.375rem] items-center justify-center rounded-[.5rem] border border-[var(--red-border)] bg-[var(--red-subtle)] text-[var(--red)] transition-opacity hover:opacity-70"
                  aria-label="Cancel continuous voice and discard unsent audio"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M6 6l12 12" />
                    <path d="M18 6L6 18" />
                  </svg>
                </button>
              ) : (
                <>
                {attachmentsOn ? (
                <button
                  type="button"
                  onClick={openPicker}
                  disabled={attachmentControlsLocked}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--chat-composer-control-border)] bg-[var(--chat-composer-control-bg)] text-[var(--chat-composer-control-fg)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={attachmentMode === 'files' ? 'Attach files' : 'Attach images'}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M12 5v14" />
                    <path d="M5 12h14" />
                  </svg>
                </button>
                ) : null}
                {/* Links are text: every composer can link a file, attachments or not. */}
                <button
                  type="button"
                  onClick={(event) => setLinkPicker({ container: portalContainerOf(event.currentTarget) })}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--chat-composer-control-border)] bg-[var(--chat-composer-control-bg)] text-[var(--chat-composer-control-fg)] transition-opacity hover:opacity-70"
                  aria-label="Link a workspace file"
                  title="Link a workspace file: readers open it live (drag from the File Explorer does the same)"
                  data-chat-composer-link-file=""
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2.25-2.25a2.5 2.5 0 0 0-3.5-3.5L8 4.5" />
                    <path d="M9.5 6.5a2.5 2.5 0 0 0-3.5 0L3.75 8.75a2.5 2.5 0 0 0 3.5 3.5L8 11.5" />
                  </svg>
                </button>
                </>
              )}

              {!voiceRecordingActive && !continuousVoiceActive && composerLeadingControls ? (
                <div
                  data-chat-composer-leading-controls="true"
                  // No basis, so a long label truncates instead of wrapping the
                  // toolbar; it outgrows the spacer until its label fits.
                  className="min-w-0 max-w-max flex-[1000_1_0%]"
                >
                  {composerLeadingControls}
                </div>
              ) : null}

              {/* While recording, the status sits in the toolbar instead of taking a row of its own. */}
              <div data-chat-composer-toolbar-spacer="true" className="flex min-w-2 flex-1 items-center gap-[.4375rem] px-1 text-[.625rem] font-medium tracking-[.015625rem]">
                {voiceRecordingActive ? (
                  <>
                    <span
                      className={`h-[.4375rem] w-[.4375rem] rounded-full ${
                        voiceRecordingStatus === 'paused'
                          ? 'bg-[var(--yellow)]'
                          : voiceRecordingStatus === 'transcribing'
                            ? 'bg-[var(--accent)]'
                            : 'bg-[var(--red)]'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-[var(--accent)]" aria-live="polite">{voiceRecordingLabel}</span>
                    <span className="text-compact font-normal tabular-nums tracking-normal text-[var(--chat-composer-fg)]" aria-label={`${voiceRecordingDuration} elapsed`}>
                      {voiceRecordingDuration}
                    </span>
                  </>
                ) : continuousVoiceActive ? (
                  <>
                    <span
                      className={`h-[.4375rem] w-[.4375rem] rounded-full ${
                        continuousVoice.status === 'error'
                          ? 'bg-[var(--red)]'
                          : continuousVoice.status === 'paused'
                            ? 'bg-[var(--yellow)]'
                            : continuousVoice.status === 'speech'
                              ? 'bg-[var(--green)]'
                              : 'bg-[var(--accent)]'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-[var(--accent)]" aria-live="polite">
                      {continuousVoiceLabel}
                    </span>
                    <span
                      className="text-compact font-normal tabular-nums tracking-normal text-[var(--chat-composer-fg)]"
                      aria-label={`${continuousVoiceDuration} elapsed`}
                    >
                      {continuousVoiceDuration}
                    </span>
                  </>
                ) : liveDictation && liveDictationStatusShown ? (
                  <LiveDictationComposerStatus
                    pendingSends={liveDictation.pendingSends}
                    onReturnToPendingSend={liveDictation.returnToPendingSend}
                    status={liveDictation.writingToFile ? 'idle' : liveDictation.status}
                    autoSendAt={liveDictation.autoSendAt}
                    deliveryMode={liveDictation.settings.deliveryMode}
                    onDeliveryModeChange={liveDictation.setDeliveryMode}
                    deliveryShortcutLabel={liveDeliveryShortcut ? formatShortcutBinding(liveDeliveryShortcut) : null}
                  />
                ) : null}
              </div>

              {!voiceRecordingActive && !continuousVoiceActive ? composerStatus : null}

              {!voiceRecordingActive && !continuousVoiceActive && composerTrailingControls ? (
                <div
                  data-chat-composer-trailing-controls="true"
                  className="min-w-0 flex-shrink-0"
                >
                  {composerTrailingControls}
                </div>
              ) : null}

              {!voiceRecordingActive && !continuousVoiceActive ? <ChatComposerControls config={composerControlsWithMenu} /> : null}

              {!voiceRecordingActive && !continuousVoiceActive && onPublish ? (
              <button
                type="button"
                onClick={() => {
                  void onPublish();
                }}
                disabled={Boolean(disabled) || publishing}
                className={`inline-flex h-8 items-center justify-center rounded-[var(--chat-composer-control-radius)] border px-3 text-caption font-medium transition-opacity ${
                  Boolean(disabled) || publishing
                    ? 'cursor-not-allowed border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)] opacity-40'
                    : 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)] hover:opacity-70'
                }`}
                aria-label="Publish this draft and send queued messages"
              >
                {publishing ? 'Publishing...' : 'Publish'}
              </button>
              ) : null}

              <div
                data-chat-composer-primary-actions="true"
                className="flex flex-shrink-0 items-center gap-[.4375rem]"
              >
              {voiceRecordingActive ? (
                <>
                  <button
                    type="button"
                    onMouseDown={preserveEditorFocus}
                    onClick={() => toggleVoiceRecordingPause()}
                    disabled={voicePauseButtonDisabled}
                    className={`inline-flex h-[2.375rem] w-[2.375rem] items-center justify-center rounded-[.5rem] border transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40 ${
                      voiceRecordingStatus === 'paused'
                        ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                        : 'border-[var(--chat-composer-control-border)] bg-[var(--chat-composer-control-bg)] text-[var(--chat-composer-control-fg)]'
                    }`}
                    aria-label={voiceRecordingStatus === 'paused' ? 'Resume recording' : 'Pause recording'}
                  >
                    {voiceRecordingStatus === 'paused' ? (
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                        <path d="M8 5v14l11-7Z" />
                      </svg>
                    ) : (
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M9 5v14" />
                        <path d="M15 5v14" />
                      </svg>
                    )}
                  </button>
                  <button
                    type="button"
                    onMouseDown={preserveEditorFocus}
                    onClick={() => void stopVoiceRecordingAndFillDraft()}
                    disabled={voiceStopButtonDisabled}
                    className="inline-flex h-[2.375rem] w-[2.375rem] items-center justify-center rounded-[.5rem] border border-[var(--green-border)] bg-[var(--green-subtle)] text-[var(--green)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label="Stop recording and transcribe"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="7" y="7" width="10" height="10" rx="1" />
                    </svg>
                  </button>
                </>
              ) : continuousVoiceActive ? (
                <>
                  <button
                    type="button"
                    onMouseDown={preserveEditorFocus}
                    onClick={continuousVoice.togglePause}
                    disabled={continuousVoice.status === 'starting' || continuousVoice.status === 'stopping'}
                    className="inline-flex h-[2.375rem] w-[2.375rem] items-center justify-center rounded-[.5rem] border border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={continuousVoice.status === 'paused' || continuousVoice.status === 'error' ? 'Resume continuous voice' : 'Pause continuous voice'}
                  >
                    {continuousVoice.status === 'paused' || continuousVoice.status === 'error' ? (
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                        <path d="M8 5v14l11-7Z" />
                      </svg>
                    ) : (
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M9 5v14" />
                        <path d="M15 5v14" />
                      </svg>
                    )}
                  </button>
                  <button
                    type="button"
                    onMouseDown={preserveEditorFocus}
                    onClick={() => void continuousVoice.stop()}
                    disabled={continuousVoice.status === 'starting' || continuousVoice.status === 'stopping' || continuousVoice.status === 'error'}
                    className="inline-flex h-[2.375rem] w-[2.375rem] items-center justify-center rounded-[.5rem] border border-[var(--green-border)] bg-[var(--green-subtle)] text-[var(--green)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label="Stop continuous voice after pending thoughts are sent"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="7" y="7" width="10" height="10" rx="1" />
                    </svg>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onMouseDown={preserveEditorFocus}
                  onClick={() => {
                    textareaRef.current?.blur();
                    void beginVoiceRecordingFromComposer();
                  }}
                  disabled={voiceRecordButtonDisabled}
                  className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--chat-composer-control-border)] bg-[var(--chat-composer-control-bg)] text-[var(--chat-composer-control-fg)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Record voice message"
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
                    <path d="M5 11a7 7 0 0 0 14 0" />
                    <path d="M12 18v3" />
                  </svg>
                </button>
              )}

              {showSeparateStopAction ? (
              <button
                type="button"
                data-chat-composer-stop-action="true"
                onClick={() => void onStop?.()}
                disabled={stopping}
                className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[var(--chat-composer-control-radius)] border border-[var(--red-border)] bg-[var(--red-subtle)] text-[var(--red)] transition-opacity hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={stopping ? 'Stopping response' : 'Stop response'}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="7" y="7" width="10" height="10" rx="1" />
                </svg>
              </button>
              ) : null}
              <button
              type="button"
              onClick={() => {
                if (showStopAction && !showSeparateStopAction) {
                  void onStop?.();
                  return;
                }
                sendNow({
                  trigger: 'button',
                  deliveryMode: DEFAULT_CHAT_MESSAGE_DELIVERY_MODE,
                });
              }}
              disabled={showStopAction && !showSeparateStopAction ? stopping : sendDisabled}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-[var(--chat-composer-control-radius)] border transition-opacity hover:opacity-70 ${
                showStopAction && !showSeparateStopAction
                  ? stopping
                    ? 'opacity-50 cursor-not-allowed bg-[var(--red-subtle)] border-[var(--red-border)] text-[var(--red)]'
                    : 'bg-[var(--red-subtle)] border-[var(--red-border)] text-[var(--red)] hover:bg-[var(--red-subtle)]'
                  : sendDisabled
                    ? 'cursor-not-allowed border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] opacity-40'
                    : 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
              }`}
              aria-label={sendButtonLabel}
            >
                {showStopAction && !showSeparateStopAction ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="7" y="7" width="10" height="10" rx="1" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 19V5" />
                    <path d="m5 12 7-7 7 7" />
                  </svg>
                )}
              </button>
              </div>
            </div>
          ) : null}
          {hasModeHint && (
            <div
              className="px-4 pb-2 text-10 text-[var(--muted-dim)] tracking-wide uppercase"
            >
              {modeHint}
            </div>
          )}
        </div>
        {composerFooter ? <div className="mt-2">{composerFooter}</div> : null}
      </div>
    </div>
  );
}
