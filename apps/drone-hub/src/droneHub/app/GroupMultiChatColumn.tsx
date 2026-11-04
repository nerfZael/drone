import { chatExecutionOrder } from './chat-execution-order';
import { chatSelectionKey } from './chat-selection-model';
import { continuesChat, chatPathRef } from './chat-identity';
import { EarlierRequestWorkingNotice } from '../chat/ChatExecutionNotice';
import type { MarkdownFileReference } from '../chat/MarkdownMessage';
import React from 'react';
import { useWindowChatModelControls } from './use-window-chat-model-controls';
import { ChatUsageBadge } from '../usage/ChatUsageBadge';
import { latestExternalCheckpointId } from './side-chat-checkpoint-model';
import { filterCompletedPendingPrompts } from '@drone/assistant-chat';
import { useDndMonitor, useDroppable } from '@dnd-kit/core';
import {
  ChatInput,
  ChatLoadingState,
  type ChatComposerControlsConfig,
  type ChatSendContext,
  type ChatSendPayload,
  EmptyState,
  PendingTranscriptTurn,
  TranscriptTurn,
  usePinnedTranscriptScroll,
} from '../chat';
import { requestJson } from '../http';
import { StatusBadge } from '../overview';
import { IconSpinner, IconTrash, TypingDots } from '../overview/icons';
import type { DroneSummary, PendingPrompt, TranscriptItem } from '../types';
import { IconChat, IconNetwork } from './icons';
import { fetchJson, isNotFoundError, resolvePollIntervalMs, usePoll } from './hooks';
import {
  chatInputDraftKeyForDroneChat,
  droneHomePath,
  isDroneStartingOrSeeding,
  isHostRuntimeDrone,
  resolveChatNameForDrone,
} from './helpers';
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
import {
  dirtyDroneApplyRequestBody,
  reconcileDirtyDroneApplyModal,
  type DirtyDroneApplyModalState,
} from './dirty-drone-apply';
import { parseIsoDateMs, type GroupMultiChatColumnRuntimeState } from './group-multi-chat-sort';
import { createCanvasChatNodeId } from './app-config';
import { openDroneTabFromLastPreview, resolveDroneOpenTabUrl } from './quick-actions';
import { useDroneHubUiStore } from './use-drone-hub-ui-store';
import { beginRepoApplyProgress, useLocalChatBusy } from './use-drone-hub-runtime-store';
import { usePendingPromptInterruption } from './use-pending-prompt-interruption';
import {
  droneChatEventMatches,
  fetchDroneChatState,
  fetchDroneChatTranscriptCached,
  fetchDroneChatTurnActivity,
  sameTranscriptItems,
  sendDroneChatPrompt,
} from './chat-api';
import { subscribeDroneChatEvents } from './chat-events';
import { shouldLoadChatMcpAccess, useChatMcpAccess } from './use-chat-mcp-access';
import { parseDroneHubDragData, useDroneHubActiveDrag } from './drone-hub-dnd';
import { assignedDroneIdsFromData } from './drone-hub-dnd-utils';
import { DroneHubPermissionsView } from './DroneHubPermissionsView';
import { DroneChatComposerMetadata } from './ChatComposerMetadata';
import { FloatingQuestionDock } from '../chat/FloatingQuestionDock';
import { NextActionsRow } from '../chat/NextActionsRow';
import { nextActionsAnchorFromTranscript } from '../chat/next-actions';
import { useExternalQuestionRequests } from '../chat/use-external-question-requests';
import type { ChatResourceSubscriptionInfo } from '../../domain';
import {
  buildChatTimelineItems,
  groupedPendingPresentationItem,
  groupChatTimelineItems,
  latestCompletedAgentTurnGroupIndex,
} from './chat-timeline-items';
import { timelineUserFollowUps } from './chat-timeline-follow-ups';
import {
  createGroupChatOlderLoadCoordinator,
  groupChatTailHasOlder,
} from './group-chat-history';
import { confirmDialog } from '../../ui/AppConfirmDialog';

const DirtyDroneApplyModal = React.lazy(async () => {
  const { DirtyDroneApplyModal } = await import('./DirtyDroneApplyModal');
  return { default: DirtyDroneApplyModal };
});

const INITIAL_TRANSCRIPT_TAIL_TURNS = 50;

export type GroupMultiChatColumnProps = {
  compact?: boolean;
  showWorkspaceInfo?: boolean;
  onOpenFileReference?: (ref: MarkdownFileReference) => void;
  onPublish?: () => Promise<boolean>;
  publishing?: boolean;
  drone: DroneSummary;
  droneLabel?: string;
  preferredChat: string;
  onOpenDrone: () => void;
  onDeleteDrone: () => void;
  deleteBusy?: boolean;
  onSendPromptInNewChat: (payload: ChatSendPayload, context: ChatSendContext) => Promise<boolean>;
  onCreateQueuedNewChatNow: (actionId: string, sourceChatName: string) => Promise<void>;
  focusedNewChatActionId: string;
  onCreateNewChatAutoFocusHandled: (promptId: string) => void;
  promotingNewChatActionById: Record<string, true>;
  promoteNewChatActionErrorById: Record<string, string>;
  onAutoRenameChatFromFirstPrompt?: (droneId: string, chatName: string, prompt: string) => void;
  columnWidthPx: number;
  onRuntimeStateChange?: (next: GroupMultiChatColumnRuntimeState) => void;
};

export function GroupMultiChatColumn({
  compact = false,
  showWorkspaceInfo = true,
  onOpenFileReference,
  onPublish,
  publishing,
  drone,
  droneLabel,
  preferredChat,
  onOpenDrone,
  onDeleteDrone,
  deleteBusy = false,
  onSendPromptInNewChat,
  onCreateQueuedNewChatNow,
  focusedNewChatActionId,
  onCreateNewChatAutoFocusHandled,
  promotingNewChatActionById,
  promoteNewChatActionErrorById,
  onAutoRenameChatFromFirstPrompt,
  columnWidthPx,
  onRuntimeStateChange,
}: GroupMultiChatColumnProps) {
  const shownName = String(droneLabel ?? drone.name).trim() || drone.name;
  const chatName = React.useMemo(
    () => resolveChatNameForDrone(drone, preferredChat),
    [drone, preferredChat],
  );
  // Drafts have no agent to ask anything; published chats poll for questionnaires.
  const questions = useExternalQuestionRequests(drone.id, chatName, !onPublish);
  const stableChatId = drone.chatIds?.[chatName];
  // Keyed by the chat's ID, so a rename keeps what this column shows.
  const chatCacheKey = React.useMemo(
    () => chatSelectionKey(drone.id, chatName),
    [stableChatId, chatName, drone.id],
  );
  const shownChatKeyRef = React.useRef('');
  const droneHome = React.useMemo(() => droneHomePath(drone), [drone]);
  const loadTranscriptActivity = React.useCallback(
    (turnId: string, signal: AbortSignal) =>
      fetchDroneChatTurnActivity({ droneId: drone.id, chatName, turnId, signal }),
    [chatName, drone.id],
  );
  const [transcripts, setTranscripts] = React.useState<TranscriptItem[] | null>(null);
  const [chatId, setChatId] = React.useState<string | null>(null);
  const [chatSubscriptions, setChatSubscriptions] = React.useState<ChatResourceSubscriptionInfo[]>(
    [],
  );
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [hasOlder, setHasOlder] = React.useState(false);
  const [olderLoading, setOlderLoading] = React.useState(false);
  const [olderError, setOlderError] = React.useState<string | null>(null);
  const [promptError, setPromptError] = React.useState<string | null>(null);
  const [sendingPromptCount, setSendingPromptCount] = React.useState(0);
  const sendingPrompt = sendingPromptCount > 0;
  const [stoppingResponse, setStoppingResponse] = React.useState(false);
  const [cancellingPendingPromptById, setCancellingPendingPromptById] = React.useState<
    Record<string, true>
  >({});
  const [cancelPendingPromptErrorById, setCancelPendingPromptErrorById] = React.useState<
    Record<string, string>
  >({});
  const [chatEventsConnected, setChatEventsConnected] = React.useState(false);
  const [chatEventsNonce, setChatEventsNonce] = React.useState(0);
  const {
    busyById: resolvingInterruptionById,
    errorById: interruptionResolutionErrorById,
    resolve: resolvePendingPromptInterruption,
  } = usePendingPromptInterruption({
    droneId: drone.id,
    chatName,
    requestJson,
    onResolved: () => setChatEventsNonce((value) => value + 1),
  });
  const [localWaitingStartedAtMs, setLocalWaitingStartedAtMs] = React.useState<number | null>(null);
  const [optimisticPendingPrompts, setOptimisticPendingPrompts] = React.useState<PendingPrompt[]>(
    [],
  );
  const [initialPendingResp, setInitialPendingResp] = React.useState<{
    key: string;
    pending: PendingPrompt[];
  } | null>(null);
  const [quickActionBusy, setQuickActionBusy] = React.useState<null | 'ssh' | 'pull' | 'push'>(
    null,
  );
  const [quickActionError, setQuickActionError] = React.useState<string | null>(null);
  const [dirtyDroneApplyModal, setDirtyDroneApplyModal] =
    React.useState<DirtyDroneApplyModalState | null>(null);
  const [droneHubPermissionsOpen, setDroneHubPermissionsOpen] = React.useState(false);
  const transcriptContentVersion = React.useMemo(
    () => [transcripts, optimisticPendingPrompts, initialPendingResp],
    [transcripts, optimisticPendingPrompts, initialPendingResp],
  );
  const {
    bindScrollRef: bindColumnScrollRef,
    bindContentRef: bindColumnContentRef,
    scrollRef: columnScrollRef,
    scrollToBottom: scrollColumnToBottom,
    preserveScrollOnPrepend,
  } = usePinnedTranscriptScroll({
    contextKey: `${drone.id}:${chatName}:column`,
    contentVersion: transcriptContentVersion,
  });
  const transcriptEtagRef = React.useRef<string | null>(null);
  const transcriptsRef = React.useRef<TranscriptItem[] | null>(transcripts);
  const loadOlderHistoryRef = React.useRef<() => void>(() => {});
  transcriptsRef.current = transcripts;
  const draftKey = React.useMemo(
    () => chatInputDraftKeyForDroneChat(drone.id, chatName),
    [drone.id, chatName],
  );
  const terminalEmulator = useDroneHubUiStore((s) => s.terminalEmulator);
  const hostRuntime = isHostRuntimeDrone(drone);
  const repoAttached = Boolean(drone.repoAttached ?? Boolean(String(drone.repoPath ?? '').trim()));
  const quickOpenTabUrl = resolveDroneOpenTabUrl(drone);
  const disabledByProvisioning = isDroneStartingOrSeeding(drone.hubPhase);
  const fullTranscriptLoadedRef = React.useRef(false);
  const activeDroneHubDrag = useDroneHubActiveDrag();
  const chatMcpAccess = useChatMcpAccess(
    drone.id,
    chatName,
    shouldLoadChatMcpAccess(droneHubPermissionsOpen),
  );
  const chatMcpAccessDropId = `group-chat-mcp-access:${drone.id}:${chatName}`;
  const { isOver: chatMcpAccessDropIsOver, setNodeRef: setChatMcpAccessDropNodeRef } = useDroppable(
    { id: chatMcpAccessDropId },
  );
  const chatMcpAccessDropActive =
    chatMcpAccessDropIsOver && assignedDroneIdsFromData(activeDroneHubDrag).length > 0;

  useDndMonitor({
    onDragEnd(event) {
      if (
        chatMcpAccess.loading ||
        !chatMcpAccess.available ||
        String(event.over?.id ?? '') !== chatMcpAccessDropId
      ) {
        return;
      }
      const droneIds = assignedDroneIdsFromData(parseDroneHubDragData(event.active.data.current));
      if (droneIds.length === 0) return;
      void chatMcpAccess.addSelectedDrones(droneIds);
    },
  });

  React.useEffect(() => {
    setDroneHubPermissionsOpen(false);
  }, [chatName, drone.id]);

  const modelControls = useWindowChatModelControls(drone, chatName, transcripts);
  const composerControls: ChatComposerControlsConfig = {
    controls: modelControls.controls?.controls ?? [],
    menuActions: [
      {
        id: 'drone-hub-permissions',
        label: 'DroneHub permissions',
        title: 'Configure what this chat can access through the DroneHub MCP server.',
        icon: <IconNetwork className="h-3.5 w-3.5" />,
        active: droneHubPermissionsOpen,
        onSelect: () => setDroneHubPermissionsOpen(true),
      },
      ...modelControls.menuActions,
    ],
  };

  React.useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let loadedInitialTail = false;
    let eventsConnected = false;
    let reloadAfterCurrentLoad = false;
    const clearTimer = () => {
      if (timer == null) return;
      clearTimeout(timer);
      timer = null;
    };

    // The same chat under a new name keeps showing while it reloads; another chat starts over.
    const sameChat = continuesChat(shownChatKeyRef.current, chatCacheKey);
    shownChatKeyRef.current = chatCacheKey;
    if (!sameChat) {
      setTranscripts(null);
      setChatId(null);
      setChatSubscriptions([]);
      setInitialPendingResp(null);
      transcriptEtagRef.current = null;
      fullTranscriptLoadedRef.current = false;
      setHasOlder(false);
      setOlderLoading(false);
      setOlderError(null);
      setError(null);
      setLoading(true);
    }
    let olderHistoryAvailable = false;

    const loadFullTranscript = async (): Promise<void> => {
      const data = await fetchDroneChatTranscriptCached({
        droneId: drone.id,
        chatName,
        turn: 'all',
        etag: transcriptEtagRef.current,
      });
      if (!mounted) return;
      if (data.notModified) {
        setError(null);
        return;
      }
      transcriptEtagRef.current = data.etag;
      fullTranscriptLoadedRef.current = true;
      olderHistoryAvailable = false;
      setHasOlder(false);
      const current = transcriptsRef.current;
      if (!sameTranscriptItems(current, data.transcripts)) {
        await preserveScrollOnPrepend(async () => {
          transcriptsRef.current = data.transcripts;
          setTranscripts(data.transcripts);
        });
      }
      setError(null);
    };

    const olderHistoryLoads = createGroupChatOlderLoadCoordinator({
      load: loadFullTranscript,
      onError(error) {
        if (isNotFoundError(error)) {
          transcriptEtagRef.current = null;
          setTranscripts((prev) => (Array.isArray(prev) && prev.length === 0 ? prev : []));
          olderHistoryAvailable = false;
          setHasOlder(false);
          setError(null);
          return;
        }
        setOlderError(error instanceof Error ? error.message : String(error));
      },
      onLoadingChange: setOlderLoading,
      resumePolling() {
        clearTimer();
        void loop();
      },
    });

    const startOlderHistoryLoad = () => {
      if (!olderHistoryAvailable || olderHistoryLoads.isLoading()) return;
      setOlderError(null);
      if (olderHistoryLoads.request(busy) === 'started') clearTimer();
    };
    loadOlderHistoryRef.current = startOlderHistoryLoad;

    const load = async (): Promise<boolean> => {
      if (busy) {
        reloadAfterCurrentLoad = true;
        return false;
      }
      const isStarting = isDroneStartingOrSeeding(drone.hubPhase);
      if (isStarting) {
        if (mounted) {
          setTranscripts((prev) => (Array.isArray(prev) && prev.length === 0 ? prev : []));
          setError(null);
          setLoading(false);
        }
        return true;
      }
      busy = true;
      let scheduleNext = true;
      try {
        if (!loadedInitialTail) {
          const data = await fetchDroneChatState(requestJson, {
            droneId: drone.id,
            chatName,
            turn: 'all',
            tail: INITIAL_TRANSCRIPT_TAIL_TURNS,
            includeTranscriptMeta: true,
          });
          if (!mounted) return false;
          loadedInitialTail = true;
          setChatId(data.chatId);
          setChatSubscriptions(data.subscriptions);
          setInitialPendingResp({ key: chatCacheKey, pending: data.pending });
          setTranscripts((prev) =>
            sameTranscriptItems(prev, data.transcripts) ? prev : data.transcripts,
          );
          transcriptsRef.current = data.transcripts;
          olderHistoryAvailable = groupChatTailHasOlder(
            data.transcriptTotal,
            data.transcripts.length,
            INITIAL_TRANSCRIPT_TAIL_TURNS,
          );
          setHasOlder(olderHistoryAvailable);
          setError(null);
          setLoading(false);
        } else if (olderHistoryLoads.isLoading()) {
          scheduleNext = false;
        } else {
          const data = await fetchDroneChatTranscriptCached({
            droneId: drone.id,
            chatName,
            turn: 'all',
            ...(fullTranscriptLoadedRef.current
              ? {}
              : { tail: INITIAL_TRANSCRIPT_TAIL_TURNS }),
            etag: transcriptEtagRef.current,
          });
          if (!mounted) return false;
          if (!data.notModified) {
            transcriptEtagRef.current = data.etag;
            setTranscripts((prev) =>
              sameTranscriptItems(prev, data.transcripts) ? prev : data.transcripts,
            );
            transcriptsRef.current = data.transcripts;
            if (!fullTranscriptLoadedRef.current) {
              olderHistoryAvailable = groupChatTailHasOlder(
                null,
                data.transcripts.length,
                INITIAL_TRANSCRIPT_TAIL_TURNS,
              );
              setHasOlder(olderHistoryAvailable);
            }
          }
          setError(null);
        }
      } catch (err: any) {
        if (!mounted) return false;
        if (isNotFoundError(err)) {
          transcriptEtagRef.current = null;
          setTranscripts((prev) => (Array.isArray(prev) && prev.length === 0 ? prev : []));
          setError(null);
        } else {
          setError(err?.message ?? String(err));
        }
      } finally {
        busy = false;
        if (mounted) setLoading(false);
        if (
          mounted &&
          olderHistoryLoads.startQueuedAfterRegularLoad(olderHistoryAvailable)
        ) {
          reloadAfterCurrentLoad = false;
          scheduleNext = false;
          clearTimer();
        } else if (reloadAfterCurrentLoad && mounted) {
          reloadAfterCurrentLoad = false;
          scheduleNext = false;
          clearTimer();
          void loop();
        }
      }
      return scheduleNext;
    };

    const loop = async () => {
      const scheduleNext = await load();
      if (!mounted || !scheduleNext) return;
      clearTimer();
      timer = setTimeout(
        () => {
          void loop();
        },
        eventsConnected
          ? resolvePollIntervalMs(60_000, 60_000)
          : resolvePollIntervalMs(4000, 15_000),
      );
    };

    const onVisibilityChange = () => {
      if (!mounted || typeof document === 'undefined') return;
      if (document.visibilityState !== 'visible') return;
      clearTimer();
      void loop();
    };
    const unsubscribeChatEvents = subscribeDroneChatEvents({
      onConnectedChange: (connected) => {
        eventsConnected = connected;
        if (mounted) setChatEventsConnected(connected);
      },
      onDelta: (data) => {
        if (!mounted) return;
        if (!droneChatEventMatches(data, drone.id, chatName)) return;
        setChatEventsNonce((value) => value + 1);
        clearTimer();
        void loop();
      },
    });

    void loop();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mounted = false;
      loadOlderHistoryRef.current = () => {};
      olderHistoryLoads.dispose();
      setChatEventsConnected(false);
      unsubscribeChatEvents();
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [chatCacheKey, chatName, drone.hubPhase, drone.id, preserveScrollOnPrepend]);

  const olderHistoryTriggerArmedRef = React.useRef(true);
  React.useEffect(() => {
    olderHistoryTriggerArmedRef.current = true;
  }, [chatName, drone.id]);
  React.useEffect(() => {
    const node = columnScrollRef.current;
    if (!node || !hasOlder) return;
    const loadAtTop = () => {
      if (node.scrollTop > 96) {
        olderHistoryTriggerArmedRef.current = true;
        return;
      }
      if (node.scrollTop > 40 || !olderHistoryTriggerArmedRef.current || olderLoading) return;
      olderHistoryTriggerArmedRef.current = false;
      loadOlderHistoryRef.current();
    };
    node.addEventListener('scroll', loadAtTop, { passive: true });
    return () => node.removeEventListener('scroll', loadAtTop);
  }, [hasOlder, olderLoading]);

  const pendingPollEnabled =
    initialPendingResp?.key === chatCacheKey || transcripts !== null || Boolean(error);

  const { value: pendingResp } = usePoll<{ key: string; pending: PendingPrompt[] }>(
    async () => {
      if (isDroneStartingOrSeeding(drone.hubPhase)) return { key: chatCacheKey, pending: [] };
      const data = await fetchJson<{ ok: true; pending: PendingPrompt[] }>(
        `/api/drones/${encodeURIComponent(drone.id)}/chats/${chatPathRef(drone.id, chatName)}/pending`,
      );
      return { key: chatCacheKey, pending: Array.isArray(data?.pending) ? data.pending : [] };
    },
    chatEventsConnected ? 60_000 : 1000,
    [chatCacheKey, chatName, drone.hubPhase, drone.id, chatEventsConnected, chatEventsNonce],
    // Live event refreshes must not unmount the run and reset its disclosure.
    // The response's chatCacheKey below prevents showing another chat's data.
    { enabled: pendingPollEnabled, keepPreviousData: true },
  );

  const pendingPrompts = React.useMemo(() => {
    const initial = initialPendingResp?.key === chatCacheKey ? initialPendingResp.pending : [];
    const server =
      pendingResp?.key === chatCacheKey && Array.isArray(pendingResp.pending)
        ? pendingResp.pending
        : initial;
    return mergeDesktopOptimisticPendingPrompts({
      serverPrompts: server,
      optimisticPrompts: optimisticPendingPrompts,
      nowMs: Date.now(),
    }).slice(-60);
  }, [chatCacheKey, initialPendingResp, optimisticPendingPrompts, pendingResp]);

  const visiblePendingPrompts = React.useMemo(() => {
    return filterCompletedPendingPrompts(pendingPrompts, transcripts);
  }, [pendingPrompts, transcripts]);
  const timelineGroups = React.useMemo(
    () =>
      groupChatTimelineItems(buildChatTimelineItems(transcripts ?? [], visiblePendingPrompts)),
    [transcripts, visiblePendingPrompts],
  );

  const cancelPendingPrompt = React.useCallback(
    async (promptIdRaw: string): Promise<void> => {
      const promptId = String(promptIdRaw ?? '').trim();
      if (!promptId || cancellingPendingPromptById[promptId]) return;
      setCancellingPendingPromptById((current) => ({ ...current, [promptId]: true }));
      setCancelPendingPromptErrorById((current) => {
        const next = { ...current };
        delete next[promptId];
        return next;
      });
      try {
        const result = await requestJson<{
          ok: true;
          cancelled: boolean;
          alreadySubmitted: boolean;
        }>(
          `/api/drones/${encodeURIComponent(drone.id)}/chats/${chatPathRef(drone.id, chatName)}/pending/${encodeURIComponent(promptId)}`,
          { method: 'DELETE' },
        );
        if (!result.cancelled) {
          throw new Error(
            result.alreadySubmitted
              ? 'Already submitted to agent.'
              : 'Unable to cancel pending prompt.',
          );
        }
        setChatEventsNonce((value) => value + 1);
      } catch (cancelError: any) {
        if (Number(cancelError?.status ?? 0) === 404) {
          setChatEventsNonce((value) => value + 1);
        } else {
          setCancelPendingPromptErrorById((current) => ({
            ...current,
            [promptId]: cancelError?.message ?? String(cancelError),
          }));
        }
      } finally {
        setCancellingPendingPromptById((current) => {
          const next = { ...current };
          delete next[promptId];
          return next;
        });
      }
    },
    [cancellingPendingPromptById, chatName, drone.id],
  );

  const waitingForAgent = React.useMemo(() => {
    if (sendingPrompt) return true;
    return visiblePendingPrompts.some(pendingPromptShowsWorkingState);
  }, [sendingPrompt, visiblePendingPrompts]);
  useLocalChatBusy(createCanvasChatNodeId(drone.id, chatName), waitingForAgent);
  const nextActionsAnchor = React.useMemo(() => {
    const last = timelineGroups[timelineGroups.length - 1];
    if (onPublish || waitingForAgent || !last) return null;
    if (![last.primary, ...last.followUps].every((entry) => entry.kind === 'turn')) return null;
    return nextActionsAnchorFromTranscript(transcripts);
  }, [onPublish, timelineGroups, transcripts, waitingForAgent]);

  const canStopResponse = React.useMemo(
    () => visiblePendingPrompts.some(pendingPromptCanStopResponse),
    [visiblePendingPrompts],
  );

  const waitingSinceMs = React.useMemo(() => {
    let earliestPendingMs: number | null = null;
    for (const pending of visiblePendingPrompts) {
      if (pending.state === 'failed') continue;
      const pendingMs = parseIsoDateMs(pending.at);
      if (pendingMs == null) continue;
      if (earliestPendingMs == null || pendingMs < earliestPendingMs) {
        earliestPendingMs = pendingMs;
      }
    }
    return earliestPendingMs ?? localWaitingStartedAtMs;
  }, [localWaitingStartedAtMs, visiblePendingPrompts]);

  const lastResponseAtMs = React.useMemo(() => {
    if (!Array.isArray(transcripts) || transcripts.length === 0) return null;
    let latestMs: number | null = null;
    for (const item of transcripts) {
      const itemMs = parseIsoDateMs(item.completedAt ?? item.at);
      if (itemMs == null) continue;
      if (latestMs == null || itemMs > latestMs) {
        latestMs = itemMs;
      }
    }
    return latestMs;
  }, [transcripts]);

  React.useEffect(() => {
    setOptimisticPendingPrompts([]);
  }, [chatName, drone.id]);

  React.useEffect(() => {
    if (waitingForAgent) {
      setLocalWaitingStartedAtMs((prev) => prev ?? Date.now());
      return;
    }
    setLocalWaitingStartedAtMs(null);
  }, [waitingForAgent]);

  React.useEffect(() => {
    onRuntimeStateChange?.({
      waitingForAgent,
      waitingSinceMs,
      lastResponseAtMs,
    });
  }, [lastResponseAtMs, onRuntimeStateChange, waitingForAgent, waitingSinceMs]);

  const sendPrompt = React.useCallback(
    async (payload: ChatSendPayload, context: ChatSendContext): Promise<boolean> => {
      const prompt = String(payload?.prompt ?? '').trim();
      const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
      if (!prompt && attachments.length === 0) return false;
      if (isDroneStartingOrSeeding(drone.hubPhase)) {
        if (attachments.length > 0) {
          setPromptError(
            `\"${shownName}\" is still starting. Attachments can be sent once it is ready.`,
          );
          return false;
        }
        setPromptError(`\"${shownName}\" is still starting.`);
        return false;
      }
      setSendingPromptCount((c) => c + 1);
      setPromptError(null);
      const optimisticItem = createOptimisticPendingPrompt({
        prompt,
        attachments,
        ...(payload.promptId ? { id: payload.promptId } : {}),
        state: optimisticPendingPromptState(waitingForAgent),
      });
      const optimisticId = String(optimisticItem?.id ?? '').trim();
      if (optimisticItem) {
        setOptimisticPendingPrompts((prev) => appendOptimisticPendingPrompt(prev, optimisticItem));
      }
      scrollColumnToBottom({ force: true });
      try {
        const data = await sendDroneChatPrompt(requestJson, {
          promptId: optimisticId,
          droneId: drone.id,
          chatName,
          prompt,
          attachments,
          submittedAt: optimisticItem?.at,
          deliveryMode: context.deliveryMode,
          autoRenameHandledByClient: Boolean(prompt),
        });
        if (data.autoRenameChat && prompt) {
          onAutoRenameChatFromFirstPrompt?.(drone.id, chatName, prompt);
        }
        const id = String((data as any)?.promptId ?? '').trim();
        const pendingState = normalizePendingPromptState(data?.pendingState);
        setOptimisticPendingPrompts((prev) =>
          optimisticId
            ? reconcileOptimisticPendingPrompt(prev, {
                optimisticId,
                confirmedId: id,
                state: pendingState,
              })
            : prev,
        );
        return true;
      } catch (err: any) {
        const message = err?.message ?? String(err);
        if (optimisticId) {
          setOptimisticPendingPrompts((prev) =>
            reconcileOptimisticPendingPrompt(prev, {
              optimisticId,
              state: 'failed',
              error: message,
            }),
          );
        }
        setPromptError(message);
        return false;
      } finally {
        setSendingPromptCount((c) => Math.max(0, c - 1));
      }
    },
    [
      chatName,
      drone.hubPhase,
      drone.id,
      onAutoRenameChatFromFirstPrompt,
      scrollColumnToBottom,
      shownName,
      waitingForAgent,
    ],
  );
  const stopResponse = React.useCallback(async (): Promise<void> => {
    if (!canStopResponse || stoppingResponse) return;
    setStoppingResponse(true);
    setPromptError(null);
    try {
      const data = await requestJson<{
        ok: true;
        stoppedPromptIds?: string[];
        clearedPromptIds?: string[];
      }>(`/api/drones/${encodeURIComponent(drone.id)}/chats/${chatPathRef(drone.id, chatName)}/stop`, {
        method: 'POST',
      });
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
            return [
              {
                ...item,
                state: 'failed',
                error: item.state === 'queued' ? 'Stopped before submission.' : 'Stopped by user.',
                updatedAt: new Date().toISOString(),
              },
            ];
          }),
        );
      }
    } catch (err: any) {
      setPromptError(err?.message ?? String(err));
    } finally {
      setStoppingResponse(false);
    }
  }, [canStopResponse, chatName, drone.id, stoppingResponse]);

  const openSshTerminal = React.useCallback(async () => {
    if (disabledByProvisioning || quickActionBusy) return;
    setQuickActionBusy('ssh');
    setQuickActionError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('mode', 'ssh');
      qs.set('chat', chatName || 'default');
      const cwd = droneHomePath(drone);
      if (cwd && !(hostRuntime && cwd === '/')) qs.set('cwd', cwd);
      if (terminalEmulator && terminalEmulator !== 'auto') qs.set('terminal', terminalEmulator);
      const r = await fetch(
        `/api/drones/${encodeURIComponent(drone.id)}/open-terminal?${qs.toString()}`,
        { method: 'POST' },
      );
      if (!r.ok) {
        const text = await r.text();
        let parsed: any = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = null;
        }
        setQuickActionError(String(parsed?.error ?? `${r.status} ${r.statusText}`));
      }
    } catch (err: any) {
      setQuickActionError(err?.message ?? String(err));
    } finally {
      setQuickActionBusy(null);
    }
  }, [chatName, disabledByProvisioning, drone, quickActionBusy, terminalEmulator]);

  const executePullRepoChanges = React.useCallback(
    async (body: Record<string, unknown> = {}) => {
      if (disabledByProvisioning || quickActionBusy || !repoAttached) return;
      setQuickActionBusy('pull');
      setQuickActionError(null);
      const endApplyProgress = beginRepoApplyProgress({
        droneId: drone.id,
        droneLabel: shownName,
      });
      try {
        const postPull = async (
          body: any,
        ): Promise<{ ok: boolean; status: number; statusText: string; data: any }> => {
          const response = await fetch(`/api/drones/${encodeURIComponent(drone.id)}/repo/pull`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body ?? {}),
          });
          const text = await response.text();
          let parsed: any = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = null;
          }
          return {
            ok: response.ok,
            status: response.status,
            statusText: response.statusText,
            data: parsed,
          };
        };

        let result = await postPull(body);
        const initialCode = String(result.data?.code ?? '')
          .trim()
          .toLowerCase();
        if (!result.ok && initialCode === 'drone_dirty') {
          setDirtyDroneApplyModal({
            droneId: String(drone.id ?? '').trim(),
            droneLabel: shownName,
            dirtyFileCount: Number(result.data?.dirtyFileCount) || 0,
            autoCommitMessage:
              String(result.data?.autoCommitMessage ?? '').trim() ||
              'chore(drone): snapshot working tree before apply changes',
          });
          return;
        }
        const canOfferConflictApply =
          !result.ok &&
          initialCode === 'patch_apply_conflict' &&
          result.data?.hostConflictState !== true &&
          result.data?.canApplyConflictsToHost === true &&
          (body as any)?.applyConflictsToHost !== true;
        if (canOfferConflictApply) {
          const conflictFiles = Array.isArray(result.data?.conflictFiles)
            ? result.data.conflictFiles.map((f: any) => String(f ?? '').trim()).filter(Boolean)
            : [];
          const preview: string[] = conflictFiles.slice(0, 8);
          const suffix =
            conflictFiles.length > preview.length
              ? `\n- and ${conflictFiles.length - preview.length} more`
              : '';
          const confirmed = await confirmDialog({
            title: 'Apply the conflicting changes onto the host repo?',
            message: [
              'Applying these drone changes would conflict with your host repo, where you can then resolve them.',
              preview.length > 0
                ? preview.map((file) => `- ${file}`).join('\n') + suffix
                : 'No individual files were reported.',
            ].join('\n'),
            confirmLabel: 'Apply conflicts to host',
          });
          if (confirmed) {
            result = await postPull({ ...body, applyConflictsToHost: true });
          }
        }

        if (!result.ok) {
          setQuickActionError(
            String(result.data?.error ?? `${result.status} ${result.statusText}`),
          );
        }
      } catch (err: any) {
        setQuickActionError(err?.message ?? String(err));
      } finally {
        endApplyProgress();
        setQuickActionBusy(null);
      }
    },
    [disabledByProvisioning, drone.id, quickActionBusy, repoAttached, shownName],
  );

  const pullRepoChanges = React.useCallback(async () => {
    await executePullRepoChanges();
  }, [executePullRepoChanges]);

  const continueDirtyDroneApply = React.useCallback(
    async (choice: 'commit' | 'keep') => {
      if (!dirtyDroneApplyModal) return;
      const requestBody = dirtyDroneApplyRequestBody(
        choice,
        dirtyDroneApplyModal.autoCommitMessage,
      );
      setDirtyDroneApplyModal(null);
      await executePullRepoChanges(requestBody);
    },
    [dirtyDroneApplyModal, executePullRepoChanges],
  );

  React.useEffect(() => {
    setDirtyDroneApplyModal((current) => reconcileDirtyDroneApplyModal(current, drone.id));
  }, [drone.id]);

  const pushRepoChanges = React.useCallback(async () => {
    if (disabledByProvisioning || quickActionBusy || !repoAttached) return;
    if (!hostRuntime) {
      const confirmed = await confirmDialog({ title: 'Pull host branch changes into this drone branch?', message: 'A clean merge creates a merge commit in the drone repo.', confirmLabel: 'Pull changes' });
      if (!confirmed) return;
    }
    setQuickActionBusy('push');
    setQuickActionError(null);
    try {
      const r = await fetch(`/api/drones/${encodeURIComponent(drone.id)}/repo/push`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!r.ok) {
        const text = await r.text();
        let parsed: any = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = null;
        }
        setQuickActionError(String(parsed?.error ?? `${r.status} ${r.statusText}`));
      }
    } catch (err: any) {
      setQuickActionError(err?.message ?? String(err));
    } finally {
      setQuickActionBusy(null);
    }
  }, [disabledByProvisioning, drone.id, hostRuntime, quickActionBusy, repoAttached]);

  const openBrowserTab = React.useCallback(async () => {
    if (disabledByProvisioning) return;
    setQuickActionError(null);
    const ok = await openDroneTabFromLastPreview(drone);
    if (!ok) setQuickActionError('No preview URL available yet.');
  }, [disabledByProvisioning, drone]);

  const executionOrder = chatExecutionOrder(timelineGroups);
  const latestCompletedAgentGroupIndex = latestCompletedAgentTurnGroupIndex(timelineGroups);
  let latestFileChangesGroupIndex = -1;
  for (let index = timelineGroups.length - 1; index >= 0; index -= 1) {
    const group = timelineGroups[index];
    if (!group || ![group.primary, ...group.followUps].some((entry) => entry.item.fileChanges)) {
      continue;
    }
    latestFileChangesGroupIndex = index;
    break;
  }

  return (
    <section
      data-side-chat-checkpoint-id={latestExternalCheckpointId(transcripts)}
      data-chat-drone-id={drone.id}
      data-chat-name={chatName}
      className={`relative flex-none h-full overflow-hidden flex flex-col ${
        // Floating windows are the frame; the column fills them edge to edge.
        compact ? 'bg-[var(--chat-background)]' : 'rounded-[var(--radius-large)] border border-[var(--border-subtle)] bg-[var(--panel-alt)]'
      }`}
      style={compact ? { width: '100%', minWidth: 0 } : { width: columnWidthPx, minWidth: columnWidthPx }}
    >
      {droneHubPermissionsOpen ? (
        <div className="absolute inset-0 z-30 overflow-y-auto">
          <DroneHubPermissionsView
            chatLabel={`${shownName} · ${chatName}`}
            available={chatMcpAccess.available}
            loading={chatMcpAccess.loading}
            saving={chatMcpAccess.saving}
            error={chatMcpAccess.error}
            readMode={chatMcpAccess.accessScope.readMode}
            writeMode={chatMcpAccess.accessScope.writeMode}
            executeMode={chatMcpAccess.accessScope.executeMode}
            changeRequestCreate={chatMcpAccess.accessScope.changeRequestCreate !== false}
            changeRequestMerge={chatMcpAccess.accessScope.changeRequestMerge === true}
            changeRequestPublish={chatMcpAccess.accessScope.changeRequestPublish === true}
            selectedDrones={chatMcpAccess.accessScope.droneIds.map((droneId) => ({
              id: droneId,
              label: droneId === drone.id ? shownName : droneId,
              removable: droneId !== drone.id,
            }))}
            dropActive={chatMcpAccessDropActive}
            dropTargetRef={setChatMcpAccessDropNodeRef}
            onModeChange={(kind, mode) => void chatMcpAccess.setMode(kind, mode)}
            onChangeRequestPermissionChange={(kind, allowed) =>
              void chatMcpAccess.setChangeRequestPermission(kind, allowed)
            }
            onRemoveDrone={(droneId) => void chatMcpAccess.removeSelectedDrone(droneId)}
            onBack={() => setDroneHubPermissionsOpen(false)}
          />
        </div>
      ) : null}
      <div hidden={compact} className={compact ? 'hidden' : 'group/column-header flex-shrink-0 px-3 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--surface-softest)]'}>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenDrone}
                className="min-w-0 flex-1 block text-left text-12 font-[var(--weight-semibold)] text-[var(--fg-secondary)] hover:text-[var(--accent)] transition-colors truncate"
                style={{ fontFamily: 'var(--display)' }}
                title={`Open ${shownName}`}
              >
                {shownName}
              </button>
              {waitingForAgent ? (
                <span className="inline-flex items-center flex-shrink-0" title="Agent responding">
                  <TypingDots color="var(--yellow)" />
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              {waitingForAgent ? null : (
                <StatusBadge
                  ok={drone.statusOk}
                  error={drone.statusError}
                  checking={drone.statusChecking}
                  hubPhase={drone.hubPhase}
                  hubMessage={drone.hubMessage}
                />
              )}
              <button
                type="button"
                onClick={onDeleteDrone}
                disabled={deleteBusy}
                aria-busy={deleteBusy}
                className={`inline-flex items-center justify-center w-7 h-7 rounded border transition-all ${
                  deleteBusy
                    ? 'opacity-50 cursor-not-allowed bg-[var(--panel-raised)] border-[var(--border-subtle)] text-[var(--muted)]'
                    : 'opacity-0 pointer-events-none group-hover/column-header:opacity-100 group-hover/column-header:pointer-events-auto bg-[var(--red-subtle)] border-[var(--red-border)] text-[var(--red)] hover:bg-[var(--red-subtle)]'
                }`}
                title={deleteBusy ? `Deleting "${shownName}"…` : `Delete "${shownName}"`}
                aria-label={deleteBusy ? `Deleting "${shownName}"` : `Delete "${shownName}"`}
              >
                {deleteBusy ? (
                  <IconSpinner className="opacity-90" />
                ) : (
                  <IconTrash className="opacity-90" />
                )}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-10 text-[var(--muted-dim)] font-mono mt-0.5">
            <span className="min-w-0 truncate">chat: {chatName}</span>
            <ChatUsageBadge droneId={drone.id} chatName={chatName} />
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => {
                void openSshTerminal();
              }}
              disabled={disabledByProvisioning || Boolean(quickActionBusy)}
              className={`inline-flex items-center h-5 px-1.5 rounded border text-9 font-[var(--weight-semibold)] tracking-wide uppercase transition-all ${
                disabledByProvisioning || Boolean(quickActionBusy)
                  ? 'opacity-40 cursor-not-allowed bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)]'
                  : 'bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)] hover:text-[var(--muted)] hover:border-[var(--border)]'
              }`}
              style={{ fontFamily: 'var(--display)' }}
              title={`SSH into "${shownName}"`}
            >
              {quickActionBusy === 'ssh' ? 'Opening...' : 'SSH'}
            </button>
            <button
              type="button"
              onClick={() => {
                void openBrowserTab();
              }}
              disabled={disabledByProvisioning || !quickOpenTabUrl}
              className={`inline-flex items-center h-5 px-1.5 rounded border text-9 font-[var(--weight-semibold)] tracking-wide uppercase transition-all ${
                disabledByProvisioning || !quickOpenTabUrl
                  ? 'opacity-40 cursor-not-allowed bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)]'
                  : 'bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)] hover:text-[var(--accent)] hover:border-[var(--accent-muted)]'
              }`}
              style={{ fontFamily: 'var(--display)' }}
              title={
                quickOpenTabUrl
                  ? `Open ${quickOpenTabUrl} in a new browser tab`
                  : 'No preview URL available yet'
              }
            >
              Open tab
            </button>
            {repoAttached ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    void pullRepoChanges();
                  }}
                  disabled={disabledByProvisioning || Boolean(quickActionBusy)}
                  className={`inline-flex items-center h-5 px-1.5 rounded border text-9 font-[var(--weight-semibold)] tracking-wide uppercase transition-all ${
                    disabledByProvisioning || Boolean(quickActionBusy)
                      ? 'opacity-40 cursor-not-allowed bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)]'
                      : 'bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)] hover:text-[var(--muted)] hover:border-[var(--border)]'
                  }`}
                  style={{ fontFamily: 'var(--display)' }}
                  title={
                    hostRuntime
                      ? 'Host runtime uses the host repository directly; this action is a no-op.'
                      : 'Apply repo changes from this drone into the local repo'
                  }
                >
                  {quickActionBusy === 'pull'
                    ? 'Applying...'
                    : hostRuntime
                      ? 'Apply (noop)'
                      : 'Apply'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void pushRepoChanges();
                  }}
                  disabled={disabledByProvisioning || Boolean(quickActionBusy)}
                  className={`inline-flex items-center h-5 px-1.5 rounded border text-9 font-[var(--weight-semibold)] tracking-wide uppercase transition-all ${
                    disabledByProvisioning || Boolean(quickActionBusy)
                      ? 'opacity-40 cursor-not-allowed bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)]'
                      : 'bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)] hover:text-[var(--muted)] hover:border-[var(--border)]'
                  }`}
                  style={{ fontFamily: 'var(--display)' }}
                  title={
                    hostRuntime
                      ? 'Host runtime uses the host repository directly; this action is a no-op.'
                      : 'Merge current host branch commits into this drone branch'
                  }
                >
                  {quickActionBusy === 'push'
                    ? 'Pulling...'
                    : hostRuntime
                      ? 'Pull host (noop)'
                      : 'Pull host'}
                </button>
              </>
            ) : null}
          </div>
          {quickActionError ? (
            <div
              className="mt-1 text-10 text-[var(--red)] truncate"
              title={quickActionError}
            >
              {quickActionError}
            </div>
          ) : null}
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={bindColumnScrollRef} data-chat-transcript-scroll="true" className="flex-1 min-h-0 overflow-auto px-3 py-3">
        {loading && !transcripts ? (
          <ChatLoadingState />
        ) : error ? (
          <div className="rounded border border-[var(--red-border)] bg-[var(--red-subtle)] px-3 py-2 text-11 text-[var(--red)]">
            {error}
          </div>
        ) : (transcripts && transcripts.length > 0) || visiblePendingPrompts.length > 0 ? (
          // A wide or maximized chat window keeps the conversation in the same centered column as the main chat.
          <div ref={bindColumnContentRef} className={`flex flex-col gap-[var(--chat-turn-gap,1.25rem)] ${compact ? 'mx-auto w-full max-w-[1170px]' : ''}`}>
            {olderLoading ? (
              <div className="text-center text-10 text-[var(--muted)]" role="status">
                Loading older messages…
              </div>
            ) : olderError ? (
              <button
                type="button"
                className="block w-full text-center text-10 text-[var(--red)] hover:underline"
                onClick={() => loadOlderHistoryRef.current()}
                title={olderError}
              >
                Older messages failed to load. Retry
              </button>
            ) : hasOlder ? (
              <button
                type="button"
                className="block w-full text-center text-10 text-[var(--muted)] hover:text-[var(--fg-secondary)]"
                onClick={() => loadOlderHistoryRef.current()}
              >
                Load older messages
              </button>
            ) : null}
            {timelineGroups.map((group, index) => {
              const entry = group.primary;
              const followUps = timelineUserFollowUps(group.followUps, {
                droneId: drone.id,
                droneHomePath: droneHome,
                onOpenFileReference,
              });
              const latest = index === timelineGroups.length - 1;
              if (entry.kind === 'turn') {
                const item = entry.item;
                const messageId = `${drone.id}:${item.turn}:${item.at}`;
                return (
                  <TranscriptTurn
                    key={messageId}
                    item={item}
                    chatId={stableChatId ?? null}
                    executionOrderNote={executionOrder.notes.get(index)}
                    followUps={followUps}
                    autoExpandAgentMessage={index === latestCompletedAgentGroupIndex}
                    initiallyExpandFileChanges={
                      index === latestFileChangesGroupIndex && latest
                    }
                    messageId={messageId}
                    droneId={drone.id}
                    droneHomePath={droneHome}
                    onOpenFileReference={onOpenFileReference}
                    showRoleIcons={false}
                    loadActivity={loadTranscriptActivity}
                  />
                );
              }
              const item = entry.item;
              return (
                <PendingTranscriptTurn
                  key={`${drone.id}:pending:${item.id}`}
                  item={groupedPendingPresentationItem(group) ?? item}
                  executionOrderNote={executionOrder.notes.get(index)}
                  followUps={followUps}
                  autoExpandPrompt={latest}
                  initiallyExpandFileChanges={index === latestFileChangesGroupIndex && latest}
                  droneId={drone.id}
                  droneHomePath={droneHome}
                  onOpenFileReference={onOpenFileReference}
                  showRoleIcons={false}
                  onCancelQueued={cancelPendingPrompt}
                  cancelBusy={Boolean(cancellingPendingPromptById[item.id])}
                  cancelError={cancelPendingPromptErrorById[item.id] ?? null}
                  onResolveInterruption={resolvePendingPromptInterruption}
                  resolvingInterruption={Boolean(resolvingInterruptionById[item.id])}
                  interruptionError={interruptionResolutionErrorById[item.id] ?? null}
                  onCreateNewChatNow={(actionId) => onCreateQueuedNewChatNow(actionId, chatName)}
                  createNewChatBusy={Boolean(promotingNewChatActionById[item.id])}
                  createNewChatError={promoteNewChatActionErrorById[item.id] ?? null}
                  autoFocusCreateNewChat={focusedNewChatActionId === item.id}
                  onCreateNewChatAutoFocusHandled={onCreateNewChatAutoFocusHandled}
                />
              );
            })}
            {nextActionsAnchor ? (
              <NextActionsRow
                key={nextActionsAnchor.turnId}
                droneId={drone.id}
                chatName={chatName}
                anchor={nextActionsAnchor}
                onSend={(prompt) => sendPrompt({ prompt, attachments: [] }, { trigger: 'button', deliveryMode: 'asap' })}
              />
            ) : null}
            {executionOrder.activeEarlier ? <EarlierRequestWorkingNotice {...executionOrder.activeEarlier} /> : null}
          </div>
        ) : (
          <EmptyState
            icon={<IconChat className="w-7 h-7 text-[var(--muted)]" />}
            title={
              isDroneStartingOrSeeding(drone.hubPhase) ? 'Drone is starting' : 'No messages yet'
            }
            description={
              isDroneStartingOrSeeding(drone.hubPhase)
                ? `Waiting for ${shownName} to become ready.`
                : `Open ${shownName} and send a prompt to populate this chat.`
            }
          />
        )}
      </div>
      <FloatingQuestionDock
        requests={questions.pending}
        busyId={questions.busyId}
        error={questions.error}
        onSubmit={(request, { responses, notes }) =>
          void questions.resolve(request, { kind: 'submit', responses, notes })
        }
        onSkip={(request, notes) => void questions.resolve(request, { kind: 'skip', notes })}
      />
      <ChatInput
        resetKey={`group:${drone.id}:${chatName}`}
        asksChat={onPublish ? null : { droneId: drone.id, chatName }}
        draftPersistenceKey={draftKey}
        droneName={drone.name}
        promptError={modelControls.error || promptError}
        waiting={onPublish ? false : waitingForAgent}
        disabled={isDroneStartingOrSeeding(drone.hubPhase)}
        autoFocus={false}
        modeHint=""
        composerTopAction={
          <DroneChatComposerMetadata
            droneId={drone.id}
            chatName={chatName}
            showWorkspaceInfo={showWorkspaceInfo}
            runtime={hostRuntime ? 'host' : 'container'}
            chatId={chatId}
            initialSubscriptions={chatSubscriptions}
            branch={drone.repoBranch}
          />
        }
        composerControls={composerControls}
        onStop={!onPublish && canStopResponse ? stopResponse : undefined}
        onPublish={onPublish}
        publishing={publishing}
        stopping={stoppingResponse}
        onSend={sendPrompt}
        onSendInNewChat={onSendPromptInNewChat}
      />
      </div>
      {dirtyDroneApplyModal ? (
        <React.Suspense fallback={null}>
          <DirtyDroneApplyModal
            dirtyDroneApplyModal={dirtyDroneApplyModal}
            busy={quickActionBusy === 'pull'}
            onCancel={() => setDirtyDroneApplyModal(null)}
            onKeepDirtyAndApply={() => {
              void continueDirtyDroneApply('keep');
            }}
            onCommitAndApply={() => {
              void continueDirtyDroneApply('commit');
            }}
          />
        </React.Suspense>
      ) : null}
    </section>
  );
}
