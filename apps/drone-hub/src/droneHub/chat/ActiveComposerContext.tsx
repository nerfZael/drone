import React from 'react';
import { markCurrentChatComposerEditorModeTarget } from './chat-composer-editor-mode-shortcut';
import { routeComposerFocus } from './composer-focus-routing';
import type { CompanionTextSnapshot } from '@drone/assistant-chat';
import type { ChatMessageDeliveryMode, SideChatKind } from './chat-send-shortcuts';
import type { ChatVoiceRecordingStatus } from './use-chat-voice-recorder';

/**
 * What a composer held when live dictation moved on from it: sent later to the recipients it had then, unless the
 * person comes back first and it is put back.
 */
export type DetachedComposerDraft = {
  /** The composer and its recipients; the same again when someone returns to them. */
  key: string;
  label: string;
  prompt: string;
  /** False when it could not be sent; the text is not put back anywhere, so the caller must keep it. */
  send(deliveryMode: ChatMessageDeliveryMode): Promise<boolean>;
  /** Shows those recipients again, if the composer knows how. */
  returnHere?: () => void;
  /** Only the composer that made it reads this. */
  payload: unknown;
};

export type ActiveComposer = {
  id: string;
  requiresExplicitFocus?: boolean;
  /** The window the composer is in: the Hub's own, or a desktop window of its own (the entity bench, a detached chat). */
  ownerDocument?(): Document | null;
  isEligible(): boolean;
  isReadable?(): boolean;
  appendTranscript(text: string): void;
  readSnapshot?(): CompanionTextSnapshot;
  applyContent?(baseRevision: string, content: string): { ok: true; revision: string };
  sendMessage?(deliveryMode?: ChatMessageDeliveryMode): boolean;
  sendRecordingInClonedChat?(): boolean;
  sendRecordingInSideChat?(kind: SideChatKind): boolean;
  toggleVoiceRecording?(): boolean;
  voiceRecordingStatus?(): ChatVoiceRecordingStatus;
  toggleVoiceRecordingPause?(): boolean;
  discardVoiceRecording?(): boolean;
  clearComposer?(): boolean;
  /** See DetachedComposerDraft.key. */
  sendKey?(): string;
  /** Takes the composer's content out, to send later. Null when there is nothing to take. */
  detachDraft?(): DetachedComposerDraft | null;
  restoreDraft?(draft: DetachedComposerDraft): boolean;
};

/**
 * Live dictation takes the voice shortcuts (Q, W, E, S) while it runs, wherever they are pressed from, and hears
 * when a composer goes away so it can send what was dictated there first.
 */
export type VoiceShortcutOverride = {
  toggleVoiceRecording(): boolean;
  sendMessage(deliveryMode?: ChatMessageDeliveryMode): boolean;
  toggleVoiceRecordingPause(): boolean;
  discardVoiceRecording(): boolean;
  /** `keepsId`: the composer stays, with other recipients (the canvas's); otherwise it shows another chat or closes. */
  composerLeaving(id: string, detach: () => DetachedComposerDraft | null, keepsId: boolean): void;
};

type ActiveComposerContextValue = {
  activeComposerId: string | null;
  /** Makes a window's own composer the target again when that window gets focus. */
  activateIn(doc: Document): void;
  registerComposer(composer: ActiveComposer): () => void;
  focusComposer(id: string): void;
  ensureTargetId(): string | null;
  appendTranscript(targetId: string, text: string): boolean;
  readActiveComposer(): CompanionTextSnapshot;
  readComposer(targetId: string): CompanionTextSnapshot;
  applyCapturedComposer(
    targetId: string,
    baseRevision: string,
    content: string,
  ): { ok: true; revision: string };
  applyComposer(
    targetId: string,
    baseRevision: string,
    content: string,
  ): { ok: true; revision: string };
  sendMessage(deliveryMode?: ChatMessageDeliveryMode): boolean;
  sendRecordingInClonedChat(): boolean;
  sendRecordingInSideChat(kind: SideChatKind): boolean;
  toggleVoiceRecording(): boolean;
  toggleVoiceRecordingPause(): boolean;
  discardVoiceRecording(): boolean;
  clearComposer(): boolean;
  /** Sends a composer that need not be the active one, e.g. the one live dictation just left. */
  sendComposer(id: string, deliveryMode?: ChatMessageDeliveryMode): boolean;
  hasComposer(id: string): boolean;
  setVoiceShortcutOverride(override: VoiceShortcutOverride | null): void;
  hasVoiceShortcutOverride(): boolean;
  /**
   * Keeps the target on whatever composer `resolve` names, as it changes: null while it loads, undefined once it is
   * gone (the default composer takes over).
   */
  followComposer(resolve: () => string | null | undefined): void;
  /** A composer is about to show other recipients or close; `detach` still takes what it holds now, for them. */
  composerLeaving(id: string, detach: () => DetachedComposerDraft | null, keepsId: boolean): void;
  composerSendKey(id: string): string | null;
  /** Makes the composer that sends to these recipients the target, whatever its id is now. */
  focusComposerBySendKey(key: string): boolean;
  detachComposer(id: string): DetachedComposerDraft | null;
  restoreComposer(id: string, draft: DetachedComposerDraft): boolean;
};

const ActiveComposerContext = React.createContext<ActiveComposerContextValue | null>(null);

export class ActiveComposerRegistry {
  private readonly composers = new Map<string, ActiveComposer>();
  private activeId: string | null = null;
  /** The last active composer in each window, so returning to a window returns to its composer. */
  private readonly lastByDocument = new WeakMap<Document, string>();
  private focusScope: (() => string | null | undefined) | null = null;
  private voiceOverride: VoiceShortcutOverride | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): string | null => this.activeId;

  register(composer: ActiveComposer): () => void {
    this.composers.set(composer.id, composer);
    this.ensureTargetId();
    return () => {
      if (this.composers.get(composer.id) !== composer) return;
      this.composers.delete(composer.id);
      if (this.activeId === composer.id) this.ensureTargetId();
    };
  }

  focus(id: string): void {
    this.focusScope = null;
    if (this.composers.has(id)) this.setActiveId(id);
  }

  // null means the selected window is loading; undefined means it was closed
  // or hidden. Only the latter should fall back to the main chat.
  focusWithin(resolve: () => string | null | undefined): void {
    this.focusScope = resolve;
    this.ensureTargetId();
  }

  /**
   * The window the user is in now: if the active composer is in another one, switch to this window's last active
   * composer (or its first available one). Shortcuts pressed in a window then act there, not in a window left behind.
   */
  activateIn(doc: Document): void {
    const current = this.activeId ? this.composers.get(this.activeId) : null;
    if (!current || current.ownerDocument?.() === doc) return;
    const rememberedId = this.lastByDocument.get(doc);
    const remembered = rememberedId ? this.composers.get(rememberedId) : undefined;
    const here = remembered?.isEligible() ? remembered
      : [...this.composers.values()].find(composer => composer.ownerDocument?.() === doc && !composer.requiresExplicitFocus && composer.isEligible());
    if (!here) return;
    this.focusScope = null;
    this.setActiveId(here.id);
  }

  focusDefault(): void {
    this.focusScope = null;
    this.setActiveId(null);
    this.ensureTargetId();
  }

  ensureTargetId(): string | null {
    if (this.focusScope) {
      const scopedId = this.focusScope();
      if (scopedId !== undefined) {
        const scoped = scopedId ? this.composers.get(scopedId) : null;
        this.setActiveId(scoped?.isEligible() ? scoped.id : null);
        return this.activeId;
      }
      this.focusScope = null;
      this.setActiveId(null);
    }
    const current = this.activeId ? this.composers.get(this.activeId) : null;
    if (current?.isEligible()) return current.id;
    const next = [...this.composers.values()].find((composer) => !composer.requiresExplicitFocus && composer.isEligible())?.id ?? null;
    this.setActiveId(next);
    return next;
  }

  appendTranscript(targetId: string, text: string): boolean {
    const composer = this.composers.get(targetId);
    if (!composer?.isEligible()) {
      this.ensureTargetId();
      return false;
    }
    composer.appendTranscript(text);
    return true;
  }

  readActiveComposer(): CompanionTextSnapshot {
    return this.resolveReadable().readSnapshot!();
  }

  applyComposer(
    targetId: string,
    baseRevision: string,
    content: string,
  ): { ok: true; revision: string } {
    const active = this.resolveReadable();
    if (active.id !== targetId) throw new Error('STALE_COMPOSER_TARGET');
    if (!active.applyContent) throw new Error('COMPOSER_NOT_AVAILABLE');
    return active.applyContent(baseRevision, content);
  }

  readComposer(targetId: string): CompanionTextSnapshot {
    return this.resolveCaptured(targetId).readSnapshot!();
  }

  applyCapturedComposer(
    targetId: string,
    baseRevision: string,
    content: string,
  ): { ok: true; revision: string } {
    const composer = this.resolveCaptured(targetId);
    if (!composer.applyContent) throw new Error('COMPOSER_NOT_AVAILABLE');
    return composer.applyContent(baseRevision, content);
  }

  private resolveCaptured(targetId: string): ActiveComposer {
    const composer = this.composers.get(targetId);
    if (!composer?.readSnapshot || !(composer.isReadable?.() ?? composer.isEligible()) ||
      composer.readSnapshot().targetId !== targetId) {
      throw new Error('STALE_COMPOSER_TARGET');
    }
    return composer;
  }

  sendRecordingInClonedChat(): boolean {
    return this.runRecordingAction('sendRecordingInClonedChat');
  }

  sendRecordingInSideChat(kind: SideChatKind): boolean {
    const recording = this.recordingComposer();
    return recording?.sendRecordingInSideChat?.(kind) ?? false;
  }

  setVoiceShortcutOverride(override: VoiceShortcutOverride | null): void {
    this.voiceOverride = override;
  }

  hasVoiceShortcutOverride(): boolean {
    return this.voiceOverride !== null;
  }

  composerLeaving(id: string, detach: () => DetachedComposerDraft | null, keepsId: boolean): void {
    this.voiceOverride?.composerLeaving(id, detach, keepsId);
  }

  composerSendKey(id: string): string | null {
    return this.composers.get(id)?.sendKey?.() ?? null;
  }

  focusComposerBySendKey(key: string): boolean {
    const composer = [...this.composers.values()].find((candidate) => candidate.sendKey?.() === key);
    if (!composer) return false;
    this.focus(composer.id);
    return this.ensureTargetId() === composer.id;
  }

  detachComposer(id: string): DetachedComposerDraft | null {
    return this.composers.get(id)?.detachDraft?.() ?? null;
  }

  restoreComposer(id: string, draft: DetachedComposerDraft): boolean {
    return this.composers.get(id)?.restoreDraft?.(draft) ?? false;
  }

  hasComposer(id: string): boolean {
    return this.composers.has(id);
  }

  sendComposer(id: string, deliveryMode?: ChatMessageDeliveryMode): boolean {
    return this.composers.get(id)?.sendMessage?.(deliveryMode) ?? false;
  }

  toggleVoiceRecording(): boolean {
    if (this.voiceOverride) return this.voiceOverride.toggleVoiceRecording();
    return this.runActiveAction('toggleVoiceRecording');
  }

  sendMessage(deliveryMode?: ChatMessageDeliveryMode): boolean {
    if (this.voiceOverride) return this.voiceOverride.sendMessage(deliveryMode);
    const targetId = this.ensureTargetId();
    const composer = targetId ? this.composers.get(targetId) : null;
    return composer?.sendMessage?.(deliveryMode) ?? false;
  }

  toggleVoiceRecordingPause(): boolean {
    if (this.voiceOverride) return this.voiceOverride.toggleVoiceRecordingPause();
    return this.runRecordingAction('toggleVoiceRecordingPause');
  }

  discardVoiceRecording(): boolean {
    if (this.voiceOverride) return this.voiceOverride.discardVoiceRecording();
    return this.runRecordingAction('discardVoiceRecording');
  }

  clearComposer(): boolean {
    return this.runActiveAction('clearComposer');
  }

  private resolveReadable(): ActiveComposer {
    if (this.focusScope) {
      const scopedId = this.focusScope();
      if (scopedId !== undefined) {
        const scoped = scopedId ? this.composers.get(scopedId) : null;
        if (scoped?.readSnapshot && (scoped.isReadable?.() ?? scoped.isEligible())) return scoped;
        throw new Error('NO_ACTIVE_COMPOSER');
      }
      this.focusScope = null;
      this.setActiveId(null);
    }
    const current = this.activeId ? this.composers.get(this.activeId) : null;
    if (current?.readSnapshot && (current.isReadable?.() ?? current.isEligible())) return current;
    const candidates = [...this.composers.values()].filter(
      (composer) => !composer.requiresExplicitFocus && composer.readSnapshot && (composer.isReadable?.() ?? composer.isEligible()),
    );
    const composer = candidates[candidates.length - 1];
    if (!composer) throw new Error('NO_ACTIVE_COMPOSER');
    return composer;
  }

  private runRecordingAction(action: 'toggleVoiceRecordingPause' | 'discardVoiceRecording' | 'sendRecordingInClonedChat'): boolean {
    return this.recordingComposer()?.[action]?.() ?? false;
  }

  private recordingComposer(): ActiveComposer | undefined {
    const composers = [...this.composers.values()];
    // Recording ownership survives focus changes and hidden windows. The
    // recorder itself decides which operations its current state permits.
    return composers.find((composer) => {
      const status = composer.voiceRecordingStatus?.();
      return status === 'starting' || status === 'recording' || status === 'paused';
    }) ?? composers.find((composer) => composer.voiceRecordingStatus?.() === 'transcribing');
  }

  private runActiveAction(
    action: 'toggleVoiceRecording' | 'clearComposer',
  ): boolean {
    const targetId = this.ensureTargetId();
    const composer = targetId ? this.composers.get(targetId) : null;
    return composer?.[action]?.() ?? false;
  }

  private setActiveId(next: string | null): void {
    if (this.activeId === next) return;
    this.activeId = next;
    const doc = next ? this.composers.get(next)?.ownerDocument?.() : null;
    if (doc && next) this.lastByDocument.set(doc, next);
    for (const listener of this.listeners) listener();
  }
}

export function ActiveComposerProvider({ children }: { children: React.ReactNode }) {
  const registryRef = React.useRef<ActiveComposerRegistry | null>(null);
  if (!registryRef.current) registryRef.current = new ActiveComposerRegistry();
  const registry = registryRef.current;
  const activeComposerId = React.useSyncExternalStore(
    registry.subscribe,
    registry.getSnapshot,
    registry.getSnapshot,
  );
  const registerComposer = React.useCallback(
    (composer: ActiveComposer) => registry.register(composer),
    [registry],
  );
  const focusComposer = React.useCallback((id: string) => registry.focus(id), [registry]);
  React.useEffect(() => {
    const routeFocus = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target) routeComposerFocus(target, registry, markCurrentChatComposerEditorModeTarget);
    };
    // Back in the Hub's window (from a desktop window of its own): its composer is the target again.
    const backHere = () => registry.activateIn(document);
    document.addEventListener('pointerdown', backHere, true);
    document.addEventListener('pointerdown', routeFocus, true);
    document.addEventListener('focusin', routeFocus, true);
    window.addEventListener('focus', backHere);
    return () => {
      document.removeEventListener('pointerdown', backHere, true);
      document.removeEventListener('pointerdown', routeFocus, true);
      document.removeEventListener('focusin', routeFocus, true);
      window.removeEventListener('focus', backHere);
    };
  }, [registry]);
  const ensureTargetId = React.useCallback(() => registry.ensureTargetId(), [registry]);
  const activateIn = React.useCallback((doc: Document) => registry.activateIn(doc), [registry]);
  const appendTranscript = React.useCallback(
    (targetId: string, text: string) => registry.appendTranscript(targetId, text),
    [registry],
  );
  const readActiveComposer = React.useCallback(() => registry.readActiveComposer(), [registry]);
  const readComposer = React.useCallback((id: string) => registry.readComposer(id), [registry]);
  const applyCapturedComposer = React.useCallback(
    (id: string, revision: string, content: string) => registry.applyCapturedComposer(id, revision, content),
    [registry],
  );
  const applyComposer = React.useCallback(
    (targetId: string, baseRevision: string, content: string) =>
      registry.applyComposer(targetId, baseRevision, content),
    [registry],
  );
  const sendMessage = React.useCallback(
    (deliveryMode?: ChatMessageDeliveryMode) => registry.sendMessage(deliveryMode),
    [registry],
  );
  const sendRecordingInClonedChat = React.useCallback(() => registry.sendRecordingInClonedChat(), [registry]);
  const sendRecordingInSideChat = React.useCallback(
    (kind: SideChatKind) => registry.sendRecordingInSideChat(kind),
    [registry],
  );
  const toggleVoiceRecording = React.useCallback(() => registry.toggleVoiceRecording(), [registry]);
  const toggleVoiceRecordingPause = React.useCallback(
    () => registry.toggleVoiceRecordingPause(),
    [registry],
  );
  const discardVoiceRecording = React.useCallback(
    () => registry.discardVoiceRecording(),
    [registry],
  );
  const clearComposer = React.useCallback(() => registry.clearComposer(), [registry]);
  const sendComposer = React.useCallback(
    (id: string, deliveryMode?: ChatMessageDeliveryMode) => registry.sendComposer(id, deliveryMode),
    [registry],
  );
  const hasComposer = React.useCallback((id: string) => registry.hasComposer(id), [registry]);
  const setVoiceShortcutOverride = React.useCallback(
    (override: VoiceShortcutOverride | null) => registry.setVoiceShortcutOverride(override),
    [registry],
  );
  const composerLeaving = React.useCallback(
    (id: string, detach: () => DetachedComposerDraft | null, keepsId: boolean) =>
      registry.composerLeaving(id, detach, keepsId),
    [registry],
  );
  const composerSendKey = React.useCallback((id: string) => registry.composerSendKey(id), [registry]);
  const detachComposer = React.useCallback((id: string) => registry.detachComposer(id), [registry]);
  const focusComposerBySendKey = React.useCallback((key: string) => registry.focusComposerBySendKey(key), [registry]);
  const restoreComposer = React.useCallback(
    (id: string, draft: DetachedComposerDraft) => registry.restoreComposer(id, draft),
    [registry],
  );
  const hasVoiceShortcutOverride = React.useCallback(() => registry.hasVoiceShortcutOverride(), [registry]);
  const followComposer = React.useCallback(
    (resolve: () => string | null | undefined) => registry.focusWithin(resolve),
    [registry],
  );
  const value = React.useMemo<ActiveComposerContextValue>(
    () => ({
      activeComposerId,
      activateIn,
      registerComposer,
      focusComposer,
      ensureTargetId,
      appendTranscript,
      readActiveComposer,
      readComposer,
      applyCapturedComposer,
      applyComposer,
      sendMessage,
      sendRecordingInClonedChat,
      sendRecordingInSideChat,
      toggleVoiceRecording,
      toggleVoiceRecordingPause,
      discardVoiceRecording,
      clearComposer,
      sendComposer,
      hasComposer,
      setVoiceShortcutOverride,
      hasVoiceShortcutOverride,
      followComposer,
      composerLeaving,
      composerSendKey,
      focusComposerBySendKey,
      detachComposer,
      restoreComposer,
    }),
    [
      focusComposerBySendKey,
      composerSendKey,
      detachComposer,
      restoreComposer,
      followComposer,
      hasVoiceShortcutOverride,
      composerLeaving,
      hasComposer,
      sendComposer,
      setVoiceShortcutOverride,
      activeComposerId,
      activateIn,
      appendTranscript,
      applyComposer,
      clearComposer,
      discardVoiceRecording,
      ensureTargetId,
      focusComposer,
      readActiveComposer,
      readComposer,
      applyCapturedComposer,
      registerComposer,
      sendMessage,
      sendRecordingInClonedChat,
      sendRecordingInSideChat,
      toggleVoiceRecording,
      toggleVoiceRecordingPause,
    ],
  );
  return <ActiveComposerContext.Provider value={value}>{children}</ActiveComposerContext.Provider>;
}

export function useActiveComposer(): ActiveComposerContextValue {
  const value = React.useContext(ActiveComposerContext);
  if (!value) throw new Error('useActiveComposer must be used inside ActiveComposerProvider');
  return value;
}

export function useOptionalActiveComposer(): ActiveComposerContextValue | null {
  return React.useContext(ActiveComposerContext);
}
