import { selectableDroneChats } from './drone-selection-helpers';
import { chatPathRef } from './chat-identity';
import React from 'react';
import { filterCompletedPendingPrompts } from '@drone/assistant-chat';
import type { ChatAgentConfig, ChatInfo } from '../../domain';
import { stripAnsi } from '../../domain';
import type { ChatSendContext, ChatSendPayload } from '../chat';
import type { DroneSummary, PendingPrompt, TranscriptItem } from '../types';
import type { StartupSeedState } from './app-types';
import {
  formatDroneRuntimeError,
  isTransientChatFetchError,
  isTransientDroneStartupError,
} from './chat-startup-errors';
import {
  appendOptimisticPendingPrompt,
  createOptimisticPendingPrompt,
  mergeDesktopOptimisticPendingPrompts,
  normalizePendingPromptState,
  optimisticPendingPromptState,
  pendingPromptCanStopResponse,
  pendingPromptShowsWorkingState,
  reconcileOptimisticPendingPrompt,
} from './optimistic-pending-prompts';
import { createCanvasChatNodeId } from './app-config';
import {
  droneChatEventMatches,
  fetchDroneChatStateCached,
  sameTranscriptItems,
  sendDroneChatPrompt,
} from './chat-api';
import { subscribeDroneChatEvents } from './chat-events';
import { droneChatQueueKey, isDroneStartingOrSeeding, parseDroneChatQueueKey, shouldReadChatRuntimeForHubPhase } from './helpers';
import { fetchJson, isNotFoundError, resolvePollIntervalMs, usePoll } from './hooks';
import { beginRecordBusyKey, removeRecordKey } from './keyed-record-state';
import { beginLocalChatBusy } from './use-drone-hub-runtime-store';
import { usePendingPromptInterruption } from './use-pending-prompt-interruption';
import type { QueuedPrompt } from './use-queued-prompts-state';
import {
  markChatLoadCacheHit,
  markChatLoadPrimaryResolved,
} from './chat-load-telemetry';
import {
  chatRuntimeCacheKey,
  readFreshChatRuntimeCache,
  readChatRuntimeSnapshot,
  writeChatRuntimeCache,
} from './chat-runtime-cache';
import { chatConfigAvailableForSelection } from './chat-selection-model';

type RequestJson = <T>(url: string, init?: RequestInit) => Promise<T>;

const STOPPED_BY_USER_ERROR = 'Stopped by user.';
const STOPPED_BEFORE_SUBMISSION_ERROR = 'Stopped before submission.';
const INITIAL_TRANSCRIPT_TAIL_TURNS = 50;
const TRANSIENT_TRANSCRIPT_ERROR_GRACE_ATTEMPTS = 2;

type PendingPromptResponseForChat = {
  key: string;
  pending: PendingPrompt[];
};

export function chatHasInFlightPrompt(
  countByChatKey: Readonly<Record<string, number>>,
  droneIdRaw: string | null | undefined,
  chatNameRaw: string | null | undefined,
): boolean {
  const droneId = String(droneIdRaw ?? '').trim();
  if (!droneId) return false;
  return (countByChatKey[droneChatQueueKey(droneId, String(chatNameRaw ?? '').trim() || 'default')] ?? 0) > 0;
}

type UseChatRuntimeOrchestrationArgs = {
  chatInfo: ChatInfo | null;
  currentDrone: DroneSummary | null;
  droneById: Record<string, DroneSummary>;
  outputView: 'screen' | 'log';
  optimisticPendingPrompts: PendingPrompt[];
  queuedPromptsByDroneChat: Record<string, QueuedPrompt[]>;
  getQueuedPromptsForKey: (key: string) => QueuedPrompt[];
  flushingQueuedKeysRef: React.MutableRefObject<Set<string>>;
  loadingSession: boolean;
  loadingTranscript: boolean;
  selectedChat: string;
  selectedDrone: string | null;
  selectedDroneIdentity: string;
  sessionError: string | null;
  sessionText: string;
  startupSeedByDrone: Record<string, StartupSeedState>;
  transcriptError: string | null;
  transcripts: TranscriptItem[] | null;
  setLoadingSession: React.Dispatch<React.SetStateAction<boolean>>;
  setLoadingTranscript: React.Dispatch<React.SetStateAction<boolean>>;
  setOptimisticPendingPrompts: React.Dispatch<React.SetStateAction<PendingPrompt[]>>;
  setSessionError: React.Dispatch<React.SetStateAction<string | null>>;
  setSessionText: React.Dispatch<React.SetStateAction<string>>;
  setTranscriptError: React.Dispatch<React.SetStateAction<string | null>>;
  setTranscripts: React.Dispatch<React.SetStateAction<TranscriptItem[] | null>>;
  enqueueQueuedPrompt: (
    droneIdRaw: string,
    chatNameRaw: string,
    promptRaw: string,
    attachmentsRaw?: ChatSendPayload['attachments'],
  ) => QueuedPrompt | null;
  patchQueuedPrompt: (key: string, id: string, patch: Partial<QueuedPrompt>) => void;
  removeQueuedPrompt: (key: string, id: string) => void;
  requestJson: RequestJson;
  waitForChatCreation?: (droneId: string, chatName: string) => Promise<boolean>;
  onChatInfoResolvedFromState: (chatInfo: ChatInfo) => void;
  onChatInfoRejectedFromState: (error: unknown) => void;
  onAutoRenameChatFromFirstPrompt?: (droneId: string, chatName: string, prompt: string) => void;
};

function chatUiModeForAgent(agent: ChatAgentConfig | null | undefined): 'transcript' | 'cli' {
  if (!agent) return 'transcript';
  return agent.kind === 'custom' ? 'cli' : 'transcript';
}

function isStoppableTranscriptPendingPrompt(item: PendingPrompt | null | undefined): boolean {
  return pendingPromptCanStopResponse(item);
}

export function shouldFlushLocalQueuedPrompts(
  drone: Pick<DroneSummary, 'draft' | 'hubPhase'> | null | undefined,
): boolean {
  if (!drone || drone.hubPhase === 'error') return false;
  // A saved draft is stable storage, not an in-progress runtime. Sending its
  // local queue to the prompt endpoint persists each row as `queued`; the
  // server still waits for Publish before executing anything.
  if (drone.draft === true || drone.hubPhase === 'draft') return true;
  return !isDroneStartingOrSeeding(drone.hubPhase);
}

export function localQueuedPromptStateWhileFlushing(
  drone: Pick<DroneSummary, 'draft' | 'hubPhase'> | null | undefined,
): PendingPrompt['state'] {
  // Persisting a draft prompt is not the same as submitting it to an agent.
  // Keep its presentation queued until the server confirms the durable row.
  return drone?.draft === true || drone?.hubPhase === 'draft' ? 'queued' : 'sending';
}

export function startupAgentForChatSelection(input: {
  agent: ChatAgentConfig | null | undefined;
  startupChatName: string | null | undefined;
  selectedChat: string | null | undefined;
  droneHubPhase: string | null | undefined;
}): ChatAgentConfig | null {
  if (!input.agent) return null;
  const startupChatName = String(input.startupChatName ?? '').trim() || 'default';
  const selectedChat = String(input.selectedChat ?? '').trim() || 'default';
  return isDroneStartingOrSeeding(input.droneHubPhase) || startupChatName === selectedChat
    ? input.agent
    : null;
}

export function visiblePendingPromptsForAgent(opts: {
  agentKind: ChatAgentConfig['kind'] | null | undefined;
  chatUiMode: 'transcript' | 'cli';
  isDraftChat?: boolean;
  startupFailed?: boolean;
  startupError?: string | null;
  pendingPrompts: PendingPrompt[];
  transcripts: TranscriptItem[] | null;
}): PendingPrompt[] {
  if (opts.startupFailed) {
    const error =
      String(opts.startupError ?? '').trim() ||
      'Drone failed before the initial message could be sent.';
    return filterCompletedPendingPrompts(
      opts.pendingPrompts.map((prompt) =>
        prompt.state === 'queued' || prompt.state === 'sending'
          ? { ...prompt, state: 'failed' as const, error }
          : prompt,
      ),
      opts.transcripts,
    );
  }
  // Until the selected chat's config is resolved, do not project canonical
  // prompt rows into generic transcript state. The rows may belong to a native
  // chat, whose completion lives in the separate Assistant history store.
  // Published native chats render their queue in AssistantDock. Draft chats
  // intentionally use the generic transcript until they are published, so
  // dropping native (or not-yet-resolved) rows here makes every queued draft
  // message disappear.
  if ((!opts.agentKind || opts.agentKind === 'native') && !opts.isDraftChat) return [];
  if (opts.chatUiMode !== 'transcript') return opts.pendingPrompts;
  return filterCompletedPendingPrompts(opts.pendingPrompts, opts.transcripts, {
    keepTerminal: false,
  });
}

export function useChatRuntimeOrchestration({
  chatInfo,
  currentDrone,
  droneById,
  outputView,
  optimisticPendingPrompts,
  queuedPromptsByDroneChat,
  getQueuedPromptsForKey,
  flushingQueuedKeysRef,
  loadingSession,
  loadingTranscript,
  selectedChat,
  selectedDrone,
  selectedDroneIdentity,
  sessionError,
  sessionText,
  startupSeedByDrone,
  transcriptError,
  transcripts,
  setLoadingSession,
  setLoadingTranscript,
  setOptimisticPendingPrompts,
  setSessionError,
  setSessionText,
  setTranscriptError,
  setTranscripts,
  enqueueQueuedPrompt,
  patchQueuedPrompt,
  removeQueuedPrompt,
  requestJson,
  waitForChatCreation,
  onChatInfoResolvedFromState,
  onChatInfoRejectedFromState,
  onAutoRenameChatFromFirstPrompt,
}: UseChatRuntimeOrchestrationArgs) {
  const [sendingPromptCountByChatKey, setSendingPromptCountByChatKey] = React.useState<Record<string, number>>({});
  const [promptError, setPromptError] = React.useState<string | null>(null);
  const [cancellingPendingPromptById, setCancellingPendingPromptById] = React.useState<Record<string, true>>({});
  const cancellingPendingPromptIdsRef = React.useRef(new Set<string>());
  const [cancelPendingPromptErrorById, setCancelPendingPromptErrorById] = React.useState<Record<string, string>>({});
  const {
    busyById: resolvingInterruptionById,
    errorById: interruptionResolutionErrorById,
    resolve: requestResolvePendingPromptInterruption,
  } = usePendingPromptInterruption({
    droneId: selectedDrone,
    chatName: selectedChat,
    requestJson,
  });
  const selectedChatCacheKey = React.useMemo(
    () => chatRuntimeCacheKey(selectedDrone, selectedChat || 'default'),
    [selectedChat, selectedDrone],
  );
  const selectedRuntimeCache = readChatRuntimeSnapshot(selectedChatCacheKey);
  const [stoppingResponse, setStoppingResponse] = React.useState(false);
  const [stopResponseError, setStopResponseError] = React.useState<string | null>(null);
  const [cliTypingChatKey, setCliTypingChatKey] = React.useState<string | null>(null);
  const [pendingRespForChat, setPendingRespForChat] = React.useState<PendingPromptResponseForChat | null>(null);
  /** The chat whose state was fetched since it was opened; until then a cached view may be behind. */
  const [refreshedChatKey, setRefreshedChatKey] = React.useState<string | null>(null);
  const cliTypingTimerRef = React.useRef<any>(null);
  const sessionOffsetRef = React.useRef<number | null>(null);
  const screenLoadedRef = React.useRef(false);
  const transcriptsRef = React.useRef<TranscriptItem[] | null>(transcripts);
  const transcriptErrorRef = React.useRef<string | null>(transcriptError);
  const sessionTextRef = React.useRef<string>('');
  const selectedDroneRef = React.useRef(selectedDrone);
  const selectedChatRef = React.useRef(selectedChat);
  const selectedChatInfoRef = React.useRef({ key: selectedChatCacheKey, value: chatInfo });
  selectedChatInfoRef.current = { key: selectedChatCacheKey, value: chatInfo };
  const onChatInfoResolvedFromStateRef = React.useRef(onChatInfoResolvedFromState);
  const onChatInfoRejectedFromStateRef = React.useRef(onChatInfoRejectedFromState);
  onChatInfoResolvedFromStateRef.current = onChatInfoResolvedFromState;
  onChatInfoRejectedFromStateRef.current = onChatInfoRejectedFromState;
  const transcriptStateKeyRef = React.useRef(selectedChatCacheKey);
  const sessionStateKeyRef = React.useRef(selectedChatCacheKey);
  const optimisticPendingPromptsChatKeyRef = React.useRef(selectedChatCacheKey);
  const cliTyping = Boolean(selectedChatCacheKey && cliTypingChatKey === selectedChatCacheKey);
  const transcriptStateMatchesSelection = transcriptStateKeyRef.current === selectedChatCacheKey;
  const sessionStateMatchesSelection = sessionStateKeyRef.current === selectedChatCacheKey;
  const selectedTranscripts = transcriptStateMatchesSelection
    ? transcripts
    : (selectedRuntimeCache?.transcripts ?? null);
  const selectedTranscriptError = transcriptStateMatchesSelection ? transcriptError : null;
  const selectedLoadingTranscript = transcriptStateMatchesSelection
    ? loadingTranscript
    : Boolean(
        chatUiModeForAgent(chatInfo?.agent) === 'transcript' && !selectedRuntimeCache?.transcripts,
      );
  const selectedSessionText = sessionStateMatchesSelection ? sessionText : '';
  const selectedSessionError = sessionStateMatchesSelection ? sessionError : null;
  const selectedLoadingSession = sessionStateMatchesSelection
    ? loadingSession
    : Boolean(chatUiModeForAgent(chatInfo?.agent) === 'cli' && selectedChatCacheKey);

  React.useEffect(() => {
    selectedDroneRef.current = selectedDrone;
  }, [selectedDrone]);

  React.useEffect(() => {
    selectedChatRef.current = selectedChat;
  }, [selectedChat]);

  React.useEffect(() => {
    transcriptsRef.current = transcripts;
  }, [transcripts]);

  React.useEffect(() => {
    transcriptErrorRef.current = transcriptError;
  }, [transcriptError]);

  React.useEffect(() => {
    return () => {
      if (cliTypingTimerRef.current) clearTimeout(cliTypingTimerRef.current);
    };
  }, []);

  const bumpCliTyping = React.useCallback(() => {
    const chatKey = selectedChatCacheKey;
    if (!chatKey) return;
    setCliTypingChatKey(chatKey);
    if (cliTypingTimerRef.current) clearTimeout(cliTypingTimerRef.current);
    cliTypingTimerRef.current = setTimeout(() => {
      setCliTypingChatKey((current) => (current === chatKey ? null : current));
    }, 1400);
  }, [selectedChatCacheKey]);

  const addOptimisticPendingPrompt = React.useCallback(
    (
      prompt: string,
      attachmentsRaw?: ChatSendPayload['attachments'],
      opts?: { id?: string | null; state?: PendingPrompt['state'] },
    ): PendingPrompt | null => {
      const item = createOptimisticPendingPrompt({
        id: opts?.id,
        prompt,
        attachments: attachmentsRaw,
        state: opts?.state,
      });
      if (!item) return null;
      const nextState = normalizePendingPromptState(opts?.state);
      optimisticPendingPromptsChatKeyRef.current = selectedChatCacheKey;
      setOptimisticPendingPrompts((prev) => {
        return appendOptimisticPendingPrompt(prev, { ...item, state: nextState });
      });
      return { ...item, state: nextState };
    },
    [selectedChatCacheKey, setOptimisticPendingPrompts],
  );

  const reconcileLocalPendingPrompt = React.useCallback(
    (
      optimisticId: string,
      opts: { confirmedId?: string | null; state?: unknown; error?: string | null },
    ) => {
      setOptimisticPendingPrompts((prev) =>
        reconcileOptimisticPendingPrompt(prev, {
          optimisticId,
          confirmedId: opts.confirmedId,
          state: opts.state,
          error: opts.error,
        }),
      );
    },
    [setOptimisticPendingPrompts],
  );

  React.useEffect(() => {
    // Clear any local optimistic entries when switching chats/drones.
    optimisticPendingPromptsChatKeyRef.current = selectedChatCacheKey;
    setOptimisticPendingPrompts([]);
    setCancellingPendingPromptById({});
    setCancelPendingPromptErrorById({});
    setStoppingResponse(false);
    setStopResponseError(null);
  }, [selectedDrone, selectedChat, selectedChatCacheKey, setOptimisticPendingPrompts]);

  const selectedDroneSummary = selectedDrone ? droneById[selectedDrone] ?? null : null;
  const hasSelectedDroneSummary = selectedDroneSummary !== null;
  const selectedDroneHubPhase = selectedDroneSummary?.hubPhase ?? null;
  const selectedDroneChatsKey = React.useMemo(() => {
    return selectableDroneChats(selectedDroneSummary)
      .map((chat) => String(chat ?? '').trim())
      .filter(Boolean)
      .join('\u0000');
  }, [selectedDroneSummary?.chats, selectedDroneSummary?.sideChats, selectedDroneSummary?.workflowChats]);
  const selectedDroneHasSelectedChat = React.useMemo(() => {
    const chat = String(selectedChat ?? '').trim();
    if (!chat || !selectedDroneChatsKey) return false;
    return selectedDroneChatsKey.split('\u0000').includes(chat);
  }, [selectedChat, selectedDroneChatsKey]);
  const startupSeedForSelectedDrone = React.useMemo(
    () => (selectedDrone ? startupSeedByDrone[selectedDrone] ?? null : null),
    [selectedDrone, startupSeedByDrone],
  );
  const startupAgentForSelectedDrone =
    selectedDroneSummary
      ? startupAgentForChatSelection({
          agent: startupSeedForSelectedDrone?.agent,
          startupChatName: startupSeedForSelectedDrone?.chatName,
          selectedChat,
          droneHubPhase: selectedDroneSummary.hubPhase,
        })
      : null;
  const chatUiMode = chatUiModeForAgent(chatInfo?.agent ?? startupAgentForSelectedDrone ?? null);
  const sendingPrompt = chatHasInFlightPrompt(
    sendingPromptCountByChatKey,
    selectedDrone,
    selectedChat,
  );

  const resetSessionOutputState = React.useCallback(() => {
    sessionOffsetRef.current = null;
    screenLoadedRef.current = false;
    sessionTextRef.current = '';
    setSessionText('');
    setSessionError(null);
    setLoadingSession(false);
  }, [setLoadingSession, setSessionError, setSessionText]);

  React.useEffect(() => {
    // Reset output buffer on effective selection/chat change.
    // Use stable drone identity so in-place renames don't wipe the current chat/output pane.
    const shouldPrimeTranscriptLoading =
      chatUiMode === 'transcript' && Boolean(selectedDrone && selectedChat);
    const shouldPrimeSessionLoading =
      chatUiMode === 'cli' && Boolean(selectedDrone && selectedChat);
    const cachedTranscript = shouldPrimeTranscriptLoading
      ? readChatRuntimeSnapshot(selectedChatCacheKey)?.transcripts ?? null
      : null;
    if (cachedTranscript && selectedDrone && selectedChat) {
      markChatLoadCacheHit(
        { droneId: selectedDrone, chatName: selectedChat },
        'transcript',
        cachedTranscript.length,
      );
    }
    resetSessionOutputState();
    sessionStateKeyRef.current = selectedChatCacheKey;
    transcriptStateKeyRef.current = selectedChatCacheKey;
    setLoadingTranscript(shouldPrimeTranscriptLoading && !cachedTranscript);
    transcriptsRef.current = cachedTranscript;
    transcriptErrorRef.current = null;
    setTranscripts(cachedTranscript);
    setTranscriptError(null);
    setLoadingSession(shouldPrimeSessionLoading);
    // pending prompts are chat-scoped and loaded in the chat selection effect
  }, [
    chatUiMode,
    outputView,
    resetSessionOutputState,
    selectedDrone,
    selectedChat,
    selectedChatCacheKey,
    selectedDroneIdentity,
    setLoadingSession,
    setLoadingTranscript,
    setTranscriptError,
    setTranscripts,
  ]);

  const requestCancelPendingPrompt = React.useCallback(
    async (promptIdRaw: string): Promise<void> => {
      const id = String(promptIdRaw ?? '').trim();
      if (!id || !selectedDrone) return;
      const chatName = String(selectedChat ?? '').trim() || 'default';

      if (!beginRecordBusyKey(setCancellingPendingPromptById, cancellingPendingPromptIdsRef.current, id)) return;
      setCancelPendingPromptErrorById((prev) => {
        return removeRecordKey(prev, id);
      });

      const key = droneChatQueueKey(selectedDrone, chatName);
      const localQueued = (queuedPromptsByDroneChat[key] ?? []).some(
        (item) => item.id === id && item.state === 'queued',
      );
      if (localQueued) {
        removeQueuedPrompt(key, id);
        setOptimisticPendingPrompts((prev) => prev.filter((p) => p.id !== id));
        cancellingPendingPromptIdsRef.current.delete(id);
        setCancellingPendingPromptById((prev) => {
          return removeRecordKey(prev, id);
        });
        return;
      }

      try {
        const data = await requestJson<{ ok: true; cancelled: boolean; retained?: boolean; alreadySubmitted: boolean }>(
          `/api/drones/${encodeURIComponent(selectedDrone)}/chats/${chatPathRef(selectedDrone, chatName)}/pending/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
        );
        if (data.cancelled) {
          if (!data.retained) setOptimisticPendingPrompts((prev) => prev.filter((p) => p.id !== id));
        } else if (data.alreadySubmitted) {
          setCancelPendingPromptErrorById((prev) => ({
            ...prev,
            [id]: 'Already submitted to agent.',
          }));
        } else {
          setCancelPendingPromptErrorById((prev) => ({
            ...prev,
            [id]: 'Unable to cancel pending prompt.',
          }));
        }
      } catch (e: any) {
        const status = Number((e as any)?.status ?? 0);
        if (status === 404) {
          setOptimisticPendingPrompts((prev) => prev.filter((p) => p.id !== id));
        } else {
          setCancelPendingPromptErrorById((prev) => ({ ...prev, [id]: e?.message ?? String(e) }));
        }
      } finally {
        cancellingPendingPromptIdsRef.current.delete(id);
        setCancellingPendingPromptById((prev) => {
          return removeRecordKey(prev, id);
        });
      }
    },
    [
      queuedPromptsByDroneChat,
      removeQueuedPrompt,
      requestJson,
      selectedChat,
      selectedDrone,
      setOptimisticPendingPrompts,
    ],
  );

  React.useEffect(() => {
    const keys = Object.keys(queuedPromptsByDroneChat);
    if (keys.length === 0) return;

    for (const key of keys) {
      const parsed = parseDroneChatQueueKey(key);
      if (!parsed) continue;
      const drone = droneById[parsed.droneId] ?? null;
      if (!shouldFlushLocalQueuedPrompts(drone)) continue;
      if (flushingQueuedKeysRef.current.has(key)) continue;
      flushingQueuedKeysRef.current.add(key);

      void (async () => {
        while (true) {
          const latest = getQueuedPromptsForKey(key);
          const head = latest[0] ?? null;
          if (!head) return;
          // Preserve strict FIFO ordering: if the head failed (or is mid-send), don't send later items.
          if (head.state !== 'queued') return;

          patchQueuedPrompt(key, head.id, {
            state: localQueuedPromptStateWhileFlushing(drone),
            error: undefined,
          });
          try {
            const data = await sendDroneChatPrompt(requestJson, {
              promptId: head.id,
              droneId: parsed.droneId,
              chatName: parsed.chatName,
              prompt: head.prompt,
              attachments: head.attachmentPayloads ?? [],
              submittedAt: head.at,
              autoRenameHandledByClient: Boolean(head.prompt),
            });

            if (data.autoRenameChat && head.prompt) {
              onAutoRenameChatFromFirstPrompt?.(parsed.droneId, parsed.chatName, head.prompt);
            }

            const id = String((data as any)?.promptId ?? '').trim();
            removeQueuedPrompt(key, head.id);

            // If the flushed prompt is for the currently visible chat, mirror the optimistic UX.
            const selectedKeyMatches =
              parsed.droneId === String(selectedDrone ?? '').trim() &&
              parsed.chatName === (String(selectedChat ?? '').trim() || 'default');
            if (selectedKeyMatches) {
              if (chatUiMode === 'cli') bumpCliTyping();
              addOptimisticPendingPrompt(head.prompt, head.attachmentPayloads, {
                id,
                state: data?.pendingState,
              });
            }
          } catch (e: any) {
            const errText = e?.message ?? String(e);
            patchQueuedPrompt(key, head.id, { state: 'failed', error: errText });
            return;
          }
        }
      })().finally(() => {
        flushingQueuedKeysRef.current.delete(key);
      });
    }
  }, [
    addOptimisticPendingPrompt,
    bumpCliTyping,
    chatUiMode,
    droneById,
    flushingQueuedKeysRef,
    patchQueuedPrompt,
    queuedPromptsByDroneChat,
    getQueuedPromptsForKey,
    onAutoRenameChatFromFirstPrompt,
    removeQueuedPrompt,
    requestJson,
    selectedChat,
    selectedDrone,
  ]);

  // Transcript-mode state is refreshed as one snapshot below. Keep this
  // standalone endpoint only for CLI chats, which do not have transcript
  // snapshots to carry their pending rows.
  const pendingPollEnabled = chatUiMode !== 'transcript';

  const { value: pendingResp } = usePoll<PendingPromptResponseForChat>(
    async () => {
      const key = selectedChatCacheKey;
      if (!selectedDrone || !selectedChat) return { key, pending: [] };
      if (!hasSelectedDroneSummary) return { key, pending: [] };
      if (!shouldReadChatRuntimeForHubPhase(selectedDroneHubPhase)) return { key, pending: [] };
      const data = await fetchJson<{ ok: true; pending: PendingPrompt[] }>(
        `/api/drones/${encodeURIComponent(selectedDrone)}/chats/${chatPathRef(selectedDrone, selectedChat || 'default')}/pending`,
      );
      return { key, pending: Array.isArray(data?.pending) ? data.pending : [] };
    },
    1000,
    [
      selectedDrone,
      selectedChat,
      selectedChatCacheKey,
      hasSelectedDroneSummary,
      selectedDroneHubPhase,
    ],
    { enabled: pendingPollEnabled },
  );

  React.useEffect(() => {
    if (!selectedChatCacheKey) return;
    if (pendingResp?.key !== selectedChatCacheKey) return;
    setPendingRespForChat(pendingResp);
    writeChatRuntimeCache(selectedChatCacheKey, { pending: pendingResp.pending });
  }, [pendingResp, selectedChatCacheKey]);

  const pendingPrompts: PendingPrompt[] = React.useMemo(() => {
    // Shown from the same snapshot as the cached transcript: a transcript from the last visit with
    // its current turn and queue missing until the refresh lands made them pop in seconds later.
    const cachedPending = readChatRuntimeSnapshot(selectedChatCacheKey)?.pending;
    const server =
      pendingRespForChat?.key === selectedChatCacheKey
        ? pendingRespForChat.pending
        : (cachedPending ?? []);
    const optimisticForSelectedChat =
      optimisticPendingPromptsChatKeyRef.current === selectedChatCacheKey
        ? optimisticPendingPrompts
        : [];
    return mergeDesktopOptimisticPendingPrompts({
      serverPrompts: server,
      optimisticPrompts: optimisticForSelectedChat,
      nowMs: Date.now(),
    }).slice(-60);
  }, [optimisticPendingPrompts, pendingRespForChat, selectedChatCacheKey]);

  const visiblePendingPrompts = React.useMemo(() => {
    // Built-in/native chats render and reconcile their canonical prompt queue in
    // AssistantDock. Their completed prompts do not have generic transcript turn
    // ids, so treating those rows as generic pending work leaves the drone typing
    // forever whenever the chat is selected.
    return visiblePendingPromptsForAgent({
      agentKind: chatInfo?.agent?.kind,
      chatUiMode,
      startupFailed: currentDrone?.hubPhase === 'error',
      startupError: currentDrone?.hubMessage ?? currentDrone?.statusError ?? null,
      isDraftChat:
        currentDrone?.draft === true ||
        currentDrone?.hubPhase === 'draft' ||
        currentDrone?.draftChats?.[selectedChat || 'default'] === true,
      pendingPrompts,
      transcripts: selectedTranscripts,
    });
  }, [chatInfo?.agent?.kind, chatUiMode, currentDrone, pendingPrompts, selectedChat, selectedTranscripts]);

  const startupPendingPrompt = React.useMemo((): PendingPrompt | null => {
    if (!selectedDroneSummary) return null;
    const startupFailed = selectedDroneSummary.hubPhase === 'error';
    if (chatUiMode !== 'transcript' && !startupFailed) return null;
    if (!startupFailed && !isDroneStartingOrSeeding(selectedDroneSummary.hubPhase)) return null;
    const seed = selectedDroneSummary.id ? startupSeedByDrone[selectedDroneSummary.id] : null;
    if (!seed) return null;
    const prompt = String(seed.prompt ?? '').trim();
    if (!prompt) return null;
    return {
      id: `seed-${selectedDroneSummary.id}-${seed.chatName}`,
      at: seed.at || new Date().toISOString(),
      prompt,
      state: startupFailed ? 'failed' : 'queued',
      ...(startupFailed
        ? {
            error:
              String(
                selectedDroneSummary.hubMessage ?? selectedDroneSummary.statusError ?? '',
              ).trim() || 'Drone failed before the initial message could be sent.',
          }
        : {}),
      updatedAt: seed.at || undefined,
    };
  }, [chatUiMode, selectedDroneSummary, startupSeedByDrone]);

  const localQueuedPromptsForSelected = React.useMemo((): PendingPrompt[] => {
    if (!selectedDrone) return [];
    const key = droneChatQueueKey(selectedDrone, selectedChat || 'default');
    return queuedPromptsByDroneChat[key] ?? [];
  }, [queuedPromptsByDroneChat, selectedChat, selectedDrone]);

  const visiblePendingPromptsWithStartup = React.useMemo(() => {
    const showStartupFailureTranscript = selectedDroneSummary?.hubPhase === 'error';
    const base = (() => {
      if (chatUiMode !== 'transcript' && !showStartupFailureTranscript)
        return visiblePendingPrompts;
      if (!startupPendingPrompt) return visiblePendingPrompts;
      const startupPrompt = String(startupPendingPrompt.prompt ?? '').trim();
      if (
        visiblePendingPrompts.some((p) => {
          if (p.id === startupPendingPrompt.id) return true;
          const prompt = String(p?.prompt ?? '').trim();
          return Boolean(startupPrompt) && Boolean(prompt) && prompt === startupPrompt;
        })
      ) {
        return visiblePendingPrompts;
      }
      return [startupPendingPrompt, ...visiblePendingPrompts];
    })();

    if (
      (chatUiMode !== 'transcript' && !showStartupFailureTranscript) ||
      localQueuedPromptsForSelected.length === 0
    )
      return base;
    const ids = new Set(base.map((p) => p.id));
    const extra = localQueuedPromptsForSelected.filter((p) => !ids.has(p.id));
    return extra.length > 0 ? [...base, ...extra] : base;
  }, [
    chatUiMode,
    localQueuedPromptsForSelected,
    selectedDroneSummary?.hubPhase,
    startupPendingPrompt,
    visiblePendingPrompts,
  ]);

  const canStopTranscriptResponse = React.useMemo(() => {
    if (chatUiMode !== 'transcript') return false;
    return visiblePendingPrompts.some((item) => isStoppableTranscriptPendingPrompt(item));
  }, [chatUiMode, visiblePendingPrompts]);

  const selectedIsResponding = React.useMemo(() => {
    if (selectedDrone) {
      if (sendingPrompt) return true; // request in flight
      if (chatUiMode === 'cli' && cliTyping) return true; // best-effort signal for custom agents
    }
    return visiblePendingPromptsWithStartup.some(pendingPromptShowsWorkingState);
  }, [chatUiMode, cliTyping, sendingPrompt, selectedDrone, visiblePendingPromptsWithStartup]);

  const sendPromptText = React.useCallback(
    async (payload: ChatSendPayload, context: ChatSendContext): Promise<boolean> => {
      if (!currentDrone) return false;
      const prompt = String(payload?.prompt ?? '').trim();
      const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
      if (!prompt && attachments.length === 0) return false;

      if (isDroneStartingOrSeeding(currentDrone.hubPhase)) {
        enqueueQueuedPrompt(currentDrone.id, selectedChat || 'default', prompt, attachments);
        setPromptError(null);
        return true;
      }

      const originDroneId = currentDrone.id;
      const originChat = selectedChat || 'default';
      const originChatKey = droneChatQueueKey(originDroneId, originChat);
      const endLocalBusy = beginLocalChatBusy(createCanvasChatNodeId(originDroneId, originChat));
      const optimisticItem = addOptimisticPendingPrompt(prompt, attachments, {
        ...(payload.promptId ? { id: payload.promptId } : {}),
        state: optimisticPendingPromptState(selectedIsResponding),
      });
      const optimisticId = String(optimisticItem?.id ?? '').trim();

      setSendingPromptCountByChatKey((current) => ({
        ...current,
        [originChatKey]: (current[originChatKey] ?? 0) + 1,
      }));
      setPromptError(null);
      setStopResponseError(null);
      try {
        const data = await sendDroneChatPrompt(requestJson, {
          promptId: optimisticId,
          droneId: currentDrone.id,
          chatName: selectedChat || 'default',
          prompt,
          attachments,
          submittedAt: optimisticItem?.at,
          deliveryMode: context.deliveryMode,
          autoRenameHandledByClient: Boolean(prompt),
        });
        if (data.autoRenameChat && prompt) {
          onAutoRenameChatFromFirstPrompt?.(originDroneId, originChat, prompt);
        }
        const stillOnSameChat =
          selectedDroneRef.current === originDroneId &&
          (selectedChatRef.current || 'default') === originChat;
        if (stillOnSameChat) {
          if (chatUiMode === 'cli') bumpCliTyping();
          if (optimisticId) {
            reconcileLocalPendingPrompt(optimisticId, {
              confirmedId: String((data as any)?.promptId ?? '').trim(),
              state: data?.pendingState,
            });
          } else {
            addOptimisticPendingPrompt(prompt, attachments, {
              id: String((data as any)?.promptId ?? '').trim(),
              state: data?.pendingState,
            });
          }
        }
        return true;
      } catch (e: any) {
        const message = formatDroneRuntimeError(e);
        if (
          selectedDroneRef.current === originDroneId &&
          (selectedChatRef.current || 'default') === originChat
        ) {
          if (optimisticId) {
            reconcileLocalPendingPrompt(optimisticId, { state: 'failed', error: message });
          }
          setPromptError(message);
        }
        return false;
      } finally {
        setSendingPromptCountByChatKey((current) => {
          const currentCount = current[originChatKey] ?? 0;
          if (currentCount <= 0) return current;
          const next = { ...current };
          if (currentCount === 1) delete next[originChatKey];
          else next[originChatKey] = currentCount - 1;
          return next;
        });
        endLocalBusy();
      }
    },
    [
      addOptimisticPendingPrompt,
      bumpCliTyping,
      chatUiMode,
      currentDrone,
      enqueueQueuedPrompt,
      onAutoRenameChatFromFirstPrompt,
      requestJson,
      selectedChat,
      selectedIsResponding,
    ],
  );

  const canStopResponse = React.useMemo(() => {
    if (!selectedDrone || !selectedChat) return false;
    if (chatUiMode === 'cli') return selectedIsResponding && !sendingPrompt;
    return canStopTranscriptResponse;
  }, [
    canStopTranscriptResponse,
    chatUiMode,
    selectedChat,
    selectedDrone,
    selectedIsResponding,
    sendingPrompt,
  ]);

  const requestStopResponse = React.useCallback(async (): Promise<void> => {
    if (!selectedDrone || !selectedChat || !canStopResponse) return;
    if (stoppingResponse) return;
    setStoppingResponse(true);
    setStopResponseError(null);
    try {
      const data = await requestJson<{
        ok: true;
        mode: 'transcript' | 'cli';
        stopped: boolean;
        stoppedPromptIds?: string[];
        clearedPromptIds?: string[];
      }>(
        `/api/drones/${encodeURIComponent(selectedDrone)}/chats/${chatPathRef(selectedDrone, selectedChat || 'default')}/stop`,
        {
          method: 'POST',
        },
      );
      if (data.mode === 'cli') {
        setCliTypingChatKey((current) => (current === selectedChatCacheKey ? null : current));
      }
      const stoppedSet = new Set(
        (Array.isArray(data.stoppedPromptIds) ? data.stoppedPromptIds : [])
          .map((id) => String(id).trim())
          .filter(Boolean),
      );
      const clearedSet = new Set(
        (Array.isArray(data.clearedPromptIds) ? data.clearedPromptIds : [])
          .map((id) => String(id).trim())
          .filter(Boolean),
      );
      if (stoppedSet.size > 0 || clearedSet.size > 0) {
        setOptimisticPendingPrompts((prev) =>
          prev.flatMap((item) => {
            if (!item?.id) return [];
            if (clearedSet.has(item.id)) return [];
            if (!stoppedSet.has(item.id)) return [item];
            const nextState = item.state === 'queued' ? 'failed' : 'failed';
            return [
              {
                ...item,
                state: nextState,
                error:
                  item.state === 'queued' ? STOPPED_BEFORE_SUBMISSION_ERROR : STOPPED_BY_USER_ERROR,
                updatedAt: new Date().toISOString(),
              },
            ];
          }),
        );
      }
    } catch (e: any) {
      setStopResponseError(e?.message ?? String(e));
    } finally {
      setStoppingResponse(false);
    }
  }, [
    canStopResponse,
    requestJson,
    selectedChat,
    selectedChatCacheKey,
    selectedDrone,
    setOptimisticPendingPrompts,
    stoppingResponse,
  ]);

  React.useEffect(() => {
    if (chatUiMode !== 'transcript') return;
    if (!hasSelectedDroneSummary) return;
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let eventsConnected = false;
    let reloadAfterCurrentLoad = false;
    let consecutiveTransientFailures = 0;
    let stateEtag: string | null = null;
    const controller = new AbortController();
    let chatConfigResolved = Boolean(readFreshChatRuntimeCache(selectedChatCacheKey)?.chatInfo) && chatConfigAvailableForSelection(
      selectedChatInfoRef.current.value,
      selectedChatInfoRef.current.key,
      selectedChatCacheKey,
    );
    const clearTimer = () => {
      if (timer == null) return;
      clearTimeout(timer);
      timer = null;
    };
    const load = async () => {
      if (!selectedDrone || !selectedChat) return;
      if (busy) {
        reloadAfterCurrentLoad = true;
        return;
      }
      if (!shouldReadChatRuntimeForHubPhase(selectedDroneHubPhase)) return;
      busy = true;
      let keepLoading = false;
      let retrySoon = false;
      const cacheWasVisible = Boolean(
        readChatRuntimeSnapshot(selectedChatCacheKey)?.transcripts,
      );
      const initial = transcriptsRef.current === null && !transcriptErrorRef.current;
      if (initial && mounted) setLoadingTranscript(true);
      try {
        const data = await fetchDroneChatStateCached({
          waitForCreation: waitForChatCreation,
          droneId: selectedDrone,
          chatName: selectedChat,
          turn: 'all',
          tail: INITIAL_TRANSCRIPT_TAIL_TURNS,
          etag: stateEtag,
          includeConfig: !chatConfigResolved,
          signal: controller.signal,
        });
        if (!mounted) return;
        stateEtag = data.etag;
        setRefreshedChatKey(selectedChatCacheKey);
        if (data.notModified) {
          setTranscriptError(null);
          consecutiveTransientFailures = 0;
          return;
        }
        if (!chatConfigResolved) {
          if (!data.chatInfo) {
            throw new Error('Chat state response did not include chat configuration.');
          }
          chatConfigResolved = true;
          onChatInfoResolvedFromStateRef.current(data.chatInfo);
        }
        const currentChatInfo = data.chatInfo ??
          (selectedChatInfoRef.current.key === selectedChatCacheKey
            ? selectedChatInfoRef.current.value
            : null);
        writeChatRuntimeCache(selectedChatCacheKey, {
          transcripts: data.transcripts,
          pending: data.pending,
          ...(currentChatInfo ? { chatInfo: currentChatInfo } : {}),
        });
        setPendingRespForChat({ key: selectedChatCacheKey, pending: data.pending });
        setTranscripts((prev) =>
          sameTranscriptItems(prev, data.transcripts) ? prev : data.transcripts,
        );
        setTranscriptError(null);
        consecutiveTransientFailures = 0;
        markChatLoadPrimaryResolved(
          { droneId: selectedDrone, chatName: selectedChat },
          {
            surface: 'transcript',
            status: 'completed',
            cacheStatus: cacheWasVisible ? 'hit' : 'miss',
            itemCount: data.transcripts.length,
          },
        );
      } catch (e: any) {
        if (!mounted) return;
        if (!chatConfigResolved) onChatInfoRejectedFromStateRef.current(e);
        if (isNotFoundError(e)) {
          stateEtag = null;
          setRefreshedChatKey(selectedChatCacheKey);
          // Treat 404 as "no transcript yet" to avoid a scary error state for brand new chats.
          const currentChatInfo =
            selectedChatInfoRef.current.key === selectedChatCacheKey
              ? selectedChatInfoRef.current.value
              : null;
          writeChatRuntimeCache(selectedChatCacheKey, {
            transcripts: [],
            pending: [],
            ...(currentChatInfo ? { chatInfo: currentChatInfo } : {}),
          });
          setTranscripts((prev) => (Array.isArray(prev) && prev.length === 0 ? prev : []));
          setTranscriptError(null);
          consecutiveTransientFailures = 0;
          markChatLoadPrimaryResolved(
            { droneId: selectedDrone, chatName: selectedChat },
            { surface: 'transcript', status: 'completed', cacheStatus: 'miss', itemCount: 0 },
          );
        } else if (isTransientDroneStartupError(e)) {
          keepLoading = true;
          retrySoon = true;
          setTranscripts(null);
          setTranscriptError(null);
          consecutiveTransientFailures = 0;
        } else if (isTransientChatFetchError(e)) {
          consecutiveTransientFailures += 1;
          retrySoon = true;
          if (consecutiveTransientFailures <= TRANSIENT_TRANSCRIPT_ERROR_GRACE_ATTEMPTS) {
            keepLoading = transcriptsRef.current === null;
            setTranscriptError(null);
          } else {
            setTranscriptError('Connection interrupted. Retrying…');
          }
        } else {
          consecutiveTransientFailures = 0;
          setTranscriptError(e?.message ?? String(e));
          markChatLoadPrimaryResolved(
            { droneId: selectedDrone, chatName: selectedChat },
            { surface: 'transcript', status: 'error', cacheStatus: 'miss' },
          );
        }
      } finally {
        if (mounted && !keepLoading) setLoadingTranscript(false);
        busy = false;
        if (mounted) {
          if (reloadAfterCurrentLoad) {
            reloadAfterCurrentLoad = false;
            clearTimer();
            void load();
            return;
          }
          clearTimer();
          timer = setTimeout(
            () => {
              void load();
            },
            retrySoon
              ? resolvePollIntervalMs(1500, 5_000)
              : eventsConnected
                ? resolvePollIntervalMs(60_000, 60_000)
                : resolvePollIntervalMs(2000, 10_000),
          );
        }
      }
    };
    const scheduleLoad = (delayMs = 0) => {
      if (!mounted) return;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void load();
      }, delayMs);
    };
    const onVisibilityChange = () => {
      if (!mounted || typeof document === 'undefined') return;
      if (document.visibilityState !== 'visible') return;
      if (busy) reloadAfterCurrentLoad = true;
      else scheduleLoad();
    };
    const unsubscribeChatEvents = subscribeDroneChatEvents({
      onConnectedChange: (connected) => {
        eventsConnected = connected;
      },
      onDelta: (data) => {
        if (!mounted) return;
        if (!droneChatEventMatches(data, selectedDrone, selectedChat || 'default')) return;
        // Chat deltas often arrive in short bursts (prompt + transcript +
        // status). Coalesce the burst into one combined state refresh.
        if (busy) reloadAfterCurrentLoad = true;
        else scheduleLoad(50);
      },
    });
    load();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mounted = false;
      controller.abort();
      unsubscribeChatEvents();
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [
    chatUiMode,
    waitForChatCreation,
    selectedDrone,
    selectedChat,
    selectedChatCacheKey,
    hasSelectedDroneSummary,
    selectedDroneHubPhase,
    requestJson,
    setLoadingTranscript,
    setTranscriptError,
    setTranscripts,
  ]);

  React.useEffect(() => {
    if (chatUiMode !== 'cli' || !selectedDrone || !selectedChat) return;
    if (
      readFreshChatRuntimeCache(selectedChatCacheKey)?.chatInfo && chatConfigAvailableForSelection(
        selectedChatInfoRef.current.value,
        selectedChatInfoRef.current.key,
        selectedChatCacheKey,
      )
    )
      return;
    let mounted = true;
    const controller = new AbortController();
    void fetchDroneChatStateCached({
      waitForCreation: waitForChatCreation,
      droneId: selectedDrone,
      chatName: selectedChat,
      includeConfig: true,
      includeTranscript: false,
      signal: controller.signal,
    })
      .then((data) => {
        if (!mounted) return;
        if (data.notModified || !data.chatInfo) {
          throw new Error('Chat state response did not include chat configuration.');
        }
        onChatInfoResolvedFromStateRef.current(data.chatInfo);
      })
      .catch((error) => {
        if (mounted) onChatInfoRejectedFromStateRef.current(error);
      });
    return () => {
      mounted = false;
      controller.abort();
    };
  }, [chatUiMode, selectedChat, selectedChatCacheKey, selectedDrone, waitForChatCreation]);

  React.useEffect(() => {
    if (chatUiMode !== 'cli') return;
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    const clearTimer = () => {
      if (timer == null) return;
      clearTimeout(timer);
      timer = null;
    };
    const load = async () => {
      if (!selectedDrone || !selectedChat || busy) return;
      busy = true;
      let keepLoading = false;
      if (isDroneStartingOrSeeding(selectedDroneHubPhase)) {
        if (mounted) resetSessionOutputState();
        busy = false;
        return;
      }
      if (!hasSelectedDroneSummary || !selectedDroneHasSelectedChat) {
        if (mounted) resetSessionOutputState();
        busy = false;
        return;
      }
      const initial =
        outputView === 'log' ? sessionOffsetRef.current == null : !screenLoadedRef.current;
      if (initial && mounted) setLoadingSession(true);
      try {
        const qs = new URLSearchParams();
        if (outputView === 'screen') {
          qs.set('view', 'screen');
          qs.set('tail', '2000');
          const data = await fetchJson<{ ok: true; text: string }>(
            `/api/drones/${encodeURIComponent(selectedDrone)}/chats/${chatPathRef(selectedDrone, selectedChat)}/output?${qs.toString()}`,
          );
          if (!mounted) return;
          const nextText = typeof data?.text === 'string' ? data.text : '';
          const nextPlain = stripAnsi(nextText);
          if (sessionTextRef.current && nextPlain !== sessionTextRef.current) bumpCliTyping();
          sessionTextRef.current = nextPlain;
          screenLoadedRef.current = true;
          sessionOffsetRef.current = null;
          setSessionError(null);
          setSessionText((prev) => (prev === nextPlain ? prev : nextPlain));
          markChatLoadPrimaryResolved(
            { droneId: selectedDrone, chatName: selectedChat },
            {
              surface: 'cli',
              status: 'completed',
              cacheStatus: 'none',
              itemCount: nextPlain ? 1 : 0,
            },
          );
        } else {
          if (initial) {
            qs.set('tail', '200');
          } else {
            qs.set('since', String(sessionOffsetRef.current));
            qs.set('maxBytes', '200000');
          }
          const data = await fetchJson<{ ok: true; offsetBytes: number; text: string }>(
            `/api/drones/${encodeURIComponent(selectedDrone)}/chats/${chatPathRef(selectedDrone, selectedChat)}/output?${qs.toString()}`,
          );
          if (!mounted) return;
          const nextOffset =
            typeof data?.offsetBytes === 'number' && Number.isFinite(data.offsetBytes)
              ? data.offsetBytes
              : (sessionOffsetRef.current ?? 0);
          const chunk = typeof data?.text === 'string' ? data.text : '';
          const chunkPlain = chunk ? stripAnsi(chunk) : '';
          sessionOffsetRef.current = nextOffset;
          setSessionError(null);
          if (initial) {
            sessionTextRef.current = chunkPlain;
            setSessionText(chunkPlain);
            markChatLoadPrimaryResolved(
              { droneId: selectedDrone, chatName: selectedChat },
              {
                surface: 'cli',
                status: 'completed',
                cacheStatus: 'none',
                itemCount: chunkPlain ? 1 : 0,
              },
            );
          } else if (chunkPlain) {
            bumpCliTyping();
            setSessionText((prev) => {
              const next = prev + chunkPlain;
              const capped = next.length > 800_000 ? next.slice(-800_000) : next;
              sessionTextRef.current = capped;
              return capped;
            });
          }
        }
      } catch (e: any) {
        if (!mounted) return;
        if (isTransientDroneStartupError(e)) {
          keepLoading = true;
          setSessionError(null);
        } else {
          setSessionError(formatDroneRuntimeError(e));
          markChatLoadPrimaryResolved(
            { droneId: selectedDrone, chatName: selectedChat },
            { surface: 'cli', status: 'error', cacheStatus: 'none' },
          );
        }
      } finally {
        if (mounted && !keepLoading) setLoadingSession(false);
        busy = false;
        if (mounted) {
          clearTimer();
          timer = setTimeout(
            () => {
              void load();
            },
            resolvePollIntervalMs(1000, 5_000),
          );
        }
      }
    };
    const onVisibilityChange = () => {
      if (!mounted || typeof document === 'undefined') return;
      if (document.visibilityState !== 'visible') return;
      clearTimer();
      void load();
    };
    load();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mounted = false;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [
    chatUiMode,
    hasSelectedDroneSummary,
    outputView,
    resetSessionOutputState,
    selectedChat,
    selectedDrone,
    selectedDroneHasSelectedChat,
    selectedDroneHubPhase,
    setLoadingSession,
    setSessionError,
    setSessionText,
    bumpCliTyping,
  ]);

  return {
    cancelPendingPromptErrorById,
    cancellingPendingPromptById,
    canStopResponse,
    chatUiMode,
    loadingSession: selectedLoadingSession,
    loadingTranscript: selectedLoadingTranscript,
    // A cached transcript is on screen but its current turn and queue are still being checked.
    refreshingTranscript:
      chatUiMode === 'transcript' &&
      selectedTranscripts !== null &&
      !selectedTranscriptError &&
      refreshedChatKey !== selectedChatCacheKey,
    promptError,
    requestCancelPendingPrompt,
    requestResolvePendingPromptInterruption,
    requestStopResponse,
    selectedIsResponding,
    sessionError: selectedSessionError,
    sessionText: selectedSessionText,
    sendPromptText,
    sendingPrompt,
    resolvingInterruptionById,
    interruptionResolutionErrorById,
    stopResponseError,
    stoppingResponse,
    transcriptError: selectedTranscriptError,
    transcripts: selectedTranscripts,
    visiblePendingPromptsWithStartup,
  };
}
