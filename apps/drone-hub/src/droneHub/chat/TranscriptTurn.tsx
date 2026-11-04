import React from 'react';
import { ChatExecutionNotice } from './ChatExecutionNotice';
import {
  agentRunFailurePresentation,
  agentRunActivityHasResponse,
  isStoppedRunError,
  normalizeAgentRunActivity,
  sameAgentPlan,
  toolCalls,
  type AgentRunActivity,
} from '@drone/assistant-chat';
import { stripAnsi } from '../../domain';
import type { TranscriptItem } from '../types';
import { AgentMessageExtras, AgentMessageFooter } from './AgentMessageExtras';
import type { LinkedPullRequestContext } from './LinkedPullRequestCards';
import { ChatMessageBody } from './ChatMessageBody';
import { ChatMessageActions } from './ChatMessageActions';
import { latestExternalCheckpointId } from '../app/side-chat-checkpoint-model';
import {
  ImageAttachmentChips,
  isAttachmentOnlyPrompt,
  normalizeImageAttachmentRefs,
} from './ImageAttachmentChips';
import type { MarkdownFileReference } from './MarkdownMessage';
import { IconSnapshot, IconSpinner } from './icons';
import { ChatMessageFrame } from './ChatMessageFrame';
import { LinkedFiles } from '../channels/MessageFiles';
import { collectInlineAgentMedia } from './inline-agent-media';
import { AgentRunSummaryLine, formatWorkingDuration } from './WorkingElapsedStatus';
import { UserChatMessage, type UserChatMessageFollowUp } from './UserChatMessage';
import { StoppedRunNotice } from './StoppedRunNotice';
import { AgentRunFailureNotice } from './AgentRunFailureNotice';
import { ChangedFilesCard } from './ChangedFilesCard';
import { AgentRunActivityView } from '../assistant/AgentRunActivityView';
import { BackgroundTaskMessage, isBackgroundTaskPrompt } from './BackgroundTaskMessage';
import { isSubscriptionEventPrompt, SubscriptionEventMessage } from './SubscriptionEventBadge';

function sameAttachments(aRaw: unknown, bRaw: unknown): boolean {
  const a = normalizeImageAttachmentRefs(aRaw);
  const b = normalizeImageAttachmentRefs(bRaw);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    if (left.name !== right.name) return false;
    if (left.mime !== right.mime) return false;
    if (left.size !== right.size) return false;
    if (String(left.path ?? '') !== String(right.path ?? '')) return false;
    if (String(left.relativePath ?? '') !== String(right.relativePath ?? '')) return false;
  }
  return true;
}

function sameFollowUps(a: UserChatMessageFollowUp[], b: UserChatMessageFollowUp[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((left, index) => {
    const right = b[index];
    return (
      Boolean(right) &&
      left.key === right.key &&
      left.contentKey === right.contentKey &&
      left.at === right.at &&
      left.text === right.text &&
      left.copyText === right.copyText &&
      (left.images?.length ?? 0) === (right.images?.length ?? 0) &&
      (left.images ?? []).every((image, imageIndex) => {
        const rightImage = right.images?.[imageIndex];
        return (
          Boolean(rightImage) &&
          image.key === rightImage?.key &&
          image.src === rightImage?.src &&
          image.alt === rightImage?.alt
        );
      })
    );
  });
}

export const TranscriptTurn = React.memo(
  function TranscriptTurn({
    item,
    executionOrderNote,
    messageId,
    onRollbackDockerSnapshot,
    onOpenFileReference,
    onOpenLink,
    linkedPullRequestContext,
    droneId,
    chatId,
    droneHomePath,
    showRoleIcons = false,
    actionsEnabled = true,
    dockerSnapshotsEnabled = false,
    autoExpandAgentMessage = false,
    initiallyExpandFileChanges = false,
    followUps = [],
    interstitialContent,
    loadActivity,
  }: {
    item: TranscriptItem;
    executionOrderNote?: string;
    messageId: string;
    onRollbackDockerSnapshot?: (item: TranscriptItem) => void | Promise<void>;
    onOpenFileReference?: (ref: MarkdownFileReference) => void;
    onOpenLink?: (href: string) => boolean;
    linkedPullRequestContext?: LinkedPullRequestContext;
    droneId?: string;
    /** The chat's id: workspace files the message links show under it, as in channels and comments. */
    chatId?: string | null;
    droneHomePath?: string;
    showRoleIcons?: boolean;
    actionsEnabled?: boolean;
    dockerSnapshotsEnabled?: boolean;
    autoExpandAgentMessage?: boolean;
    initiallyExpandFileChanges?: boolean;
    followUps?: UserChatMessageFollowUp[];
    interstitialContent?: React.ReactNode;
    loadActivity?: (turnId: string, signal: AbortSignal) => Promise<AgentRunActivity | null>;
  }) {
    const attachments = normalizeImageAttachmentRefs((item as any).attachments);
    const promptText = isAttachmentOnlyPrompt(item.prompt, attachments) ? '' : item.prompt;
    const isSubscriptionEvent = isSubscriptionEventPrompt(item.prompt);
    const isBackgroundTask = isBackgroundTaskPrompt(item.prompt);
    const isSilentCompletion = item.silentCompletion === true;
    const isUserOnly = item.userOnly === true;
    const isStopped = !item.ok && isStoppedRunError(item.error);
    const failure = agentRunFailurePresentation(stripAnsi(item.error || ''));
    const isInterrupted = !item.ok && !isStopped && failure.recoverable;
    const cleaned = isStopped
      ? stripAnsi(item.output || '')
      : item.ok
        ? stripAnsi(item.output)
        : stripAnsi(item.error || 'failed');
    const cleanedAgentMessage = cleaned;
    const forkCheckpointId = actionsEnabled ? latestExternalCheckpointId([item]) : '';
    const providedActivity = React.useMemo(
      () => isSilentCompletion || isUserOnly ? undefined : normalizeAgentRunActivity(item.activity),
      [isSilentCompletion, isUserOnly, item.activity],
    );
    const activitySummary = isSilentCompletion || isUserOnly ? undefined : item.activitySummary;
    const [hydratedActivity, setHydratedActivity] = React.useState<AgentRunActivity | null>(null);
    const [activityHydratedAt, setActivityHydratedAt] = React.useState<string | null>(null);
    const [expandHydratedActivity, setExpandHydratedActivity] = React.useState(false);
    const [activityLoading, setActivityLoading] = React.useState(false);
    const [activityLoadError, setActivityLoadError] = React.useState<string | null>(null);
    const activityLoadControllerRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
      activityLoadControllerRef.current?.abort();
      setHydratedActivity(null);
      setActivityHydratedAt(null);
      setExpandHydratedActivity(false);
      setActivityLoading(false);
      setActivityLoadError(null);
    }, [activitySummary?.updatedAt, item.id]);
    const activity =
      providedActivity ??
      (hydratedActivity?.updatedAt === activitySummary?.updatedAt
        ? (hydratedActivity ?? undefined)
        : undefined);
    const requestActivity = React.useCallback(async () => {
      const turnId = String(item.id ?? '').trim();
      if (
        !turnId ||
        !activitySummary?.available ||
        !loadActivity ||
        activity ||
        activityLoading ||
        activityHydratedAt === activitySummary.updatedAt
      )
        return;
      activityLoadControllerRef.current?.abort();
      const controller = new AbortController();
      activityLoadControllerRef.current = controller;
      setActivityLoading(true);
      setActivityLoadError(null);
      try {
        const next = await loadActivity(turnId, controller.signal);
        if (!controller.signal.aborted) {
          setHydratedActivity(next);
          setActivityHydratedAt(activitySummary.updatedAt);
        }
      } catch (error: any) {
        if (!controller.signal.aborted && error?.name !== 'AbortError') {
          setActivityLoadError(error?.message ?? String(error));
        }
      } finally {
        if (!controller.signal.aborted) setActivityLoading(false);
      }
    }, [
      activity,
      activityHydratedAt,
      activityLoading,
      activitySummary?.available,
      activitySummary?.updatedAt,
      item.id,
      loadActivity,
    ]);
    React.useEffect(() => {
      if (
        autoExpandAgentMessage &&
        activitySummary?.available &&
        !activity &&
        !activityLoadError
      ) void requestActivity();
    }, [
      activity,
      activityLoadError,
      activitySummary?.available,
      autoExpandAgentMessage,
      requestActivity,
    ]);
    React.useEffect(() => () => activityLoadControllerRef.current?.abort(), []);
    const activityHasResponse = React.useMemo(() => agentRunActivityHasResponse(activity), [activity]);
    const activityToolCallCount = React.useMemo(
      () => activity?.messages.reduce((count, message) => count + toolCalls(message).length, 0) ?? 0,
      [activity],
    );
    const showFallbackResponse =
      !isSilentCompletion && !isUserOnly && !isInterrupted && (!activityHasResponse || !item.ok);
    const renderedInlineMediaHrefs = React.useMemo(
      () =>
        collectInlineAgentMedia(cleanedAgentMessage, droneId, droneHomePath)
          .map((media) => media.linkHref)
          .filter((href): href is string => Boolean(href)),
      [cleanedAgentMessage, droneHomePath, droneId],
    );
    const promptIso = item.promptAt || item.at;
    const runStartedIso = item.runStartedAt || item.startedAt || promptIso;
    const agentIso = item.completedAt || item.at;
    const submittedAtMs = Date.parse(String(promptIso ?? ''));
    const explicitRunStartedAtMs = Date.parse(String(item.startedAt ?? ''));
    const promptStartedAtMs = Date.parse(String(runStartedIso ?? ''));
    const agentCompletedAtMs = Date.parse(String(item.completedAt ?? ''));
    const preRunDurationMs =
      Number.isFinite(submittedAtMs) &&
      Number.isFinite(explicitRunStartedAtMs) &&
      explicitRunStartedAtMs >= submittedAtMs
        ? explicitRunStartedAtMs - submittedAtMs
        : undefined;
    const completedRunDurationMs =
      Number.isFinite(promptStartedAtMs) &&
      Number.isFinite(agentCompletedAtMs) &&
      agentCompletedAtMs >= promptStartedAtMs
        ? agentCompletedAtMs - promptStartedAtMs
        : null;
    const dockerSnapshot = item.dockerSnapshot;
    const dockerSnapshotBusy =
      dockerSnapshot?.status === 'creating' || dockerSnapshot?.status === 'restoring';
    const canRollbackDockerSnapshot = Boolean(
      item.ok &&
      dockerSnapshot?.id &&
      dockerSnapshot.status === 'ready' &&
      onRollbackDockerSnapshot,
    );
    const dockerSnapshotAction =
        actionsEnabled &&
        item.ok &&
        dockerSnapshot &&
        (dockerSnapshotBusy ||
          dockerSnapshot.status === 'failed' ||
          onRollbackDockerSnapshot) ? (
          <button
            type="button"
            onClick={() => {
              if (canRollbackDockerSnapshot) void onRollbackDockerSnapshot?.(item);
            }}
            disabled={!canRollbackDockerSnapshot || dockerSnapshotBusy}
            className={`inline-flex h-7 w-7 items-center justify-center rounded border transition-opacity ${
              dockerSnapshotBusy
                ? 'cursor-wait opacity-100'
                : 'opacity-0 group-hover:opacity-100'
            } ${
              canRollbackDockerSnapshot
                ? 'border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--muted)] hover:border-[var(--accent-muted)] hover:bg-[var(--surface-inset-strong)] hover:text-[var(--accent)]'
                : dockerSnapshot.status === 'failed'
                  ? 'border-[var(--red-border)] bg-[var(--surface-inset)] text-[var(--red)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--muted-dim)]'
            }`}
            title={
              dockerSnapshot.status === 'creating'
                ? 'Creating Docker snapshot'
                : dockerSnapshot.status === 'restoring'
                  ? 'Rolling back to this Docker snapshot'
                  : dockerSnapshot.status === 'failed'
                    ? `Docker snapshot failed: ${dockerSnapshot.error || 'unknown error'}`
                    : 'Roll back this drone to this Docker snapshot'
            }
            aria-label="Roll back to Docker snapshot"
          >
            {dockerSnapshotBusy ? (
              <IconSpinner className="h-3.5 w-3.5 text-[var(--accent)]" />
            ) : (
              <IconSnapshot className="h-3.5 w-3.5 opacity-90" />
            )}
          </button>
        ) : actionsEnabled && item.ok && dockerSnapshotsEnabled ? (
          <button
            type="button"
            disabled
            className="inline-flex h-7 w-7 cursor-not-allowed items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--muted-dim)] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            title="No Docker snapshot exists for this message. Only messages completed after snapshots were enabled can be rolled back."
            aria-label="No Docker snapshot for this message"
          >
            <IconSnapshot className="h-3.5 w-3.5 opacity-80" />
          </button>
        ) : null;
    return (
      <div className="group/turn animate-fade-in" data-chat-message-id={item.id || undefined}>
        {isBackgroundTask ? (
          <BackgroundTaskMessage
            prompt={item.prompt}
            at={promptIso}
            followUps={followUps}
            showRoleIcons={showRoleIcons}
            onOpenFileReference={onOpenFileReference}
            onOpenLink={onOpenLink}
          />
        ) : isSubscriptionEvent ? (
          <SubscriptionEventMessage
            prompt={item.prompt}
            at={promptIso}
            followUps={followUps}
            showRoleIcons={showRoleIcons}
            onOpenFileReference={onOpenFileReference}
            onOpenLink={onOpenLink}
            attachmentContent={
              <>
                <ImageAttachmentChips
                  attachments={attachments}
                  droneId={droneId}
                  droneHomePath={droneHomePath}
                  onOpenFileReference={onOpenFileReference}
                />
                {chatId && item.id ? <LinkedFiles source={{ kind: 'chat', id: chatId }} messageId={item.id} text={item.prompt} /> : null}
              </>
            }
          />
        ) : (
          <UserChatMessage
            at={promptIso}
            showRoleIcons={showRoleIcons}
            text={promptText}
            followUps={followUps}
            onOpenFileReference={onOpenFileReference}
            onOpenLink={onOpenLink}
            attachmentContent={
              <ImageAttachmentChips
                attachments={attachments}
                droneId={droneId}
                droneHomePath={droneHomePath}
                onOpenFileReference={onOpenFileReference}
              />
            }
          />
        )}

        <ChatExecutionNotice text={executionOrderNote} />

        {isSilentCompletion ? (
          <AgentRunSummaryLine
            active={false}
            durationMs={completedRunDurationMs ?? 0}
            preRunDurationMs={preRunDurationMs}
            label="Read, no reply"
            detail={completedRunDurationMs === null ? undefined : `after ${formatWorkingDuration(completedRunDurationMs)}`}
            at={agentIso}
          />
        ) : null}

        {completedRunDurationMs !== null && !activity && !activitySummary && !isSilentCompletion && !isUserOnly ? (
          <AgentRunSummaryLine
            active={false}
            durationMs={completedRunDurationMs}
            preRunDurationMs={preRunDurationMs}
            at={agentIso}
            detail={
              activityToolCallCount > 0
                ? `${activityToolCallCount} tool ${activityToolCallCount === 1 ? 'call' : 'calls'}`
                : undefined
            }
          />
        ) : null}

        {!activity && activitySummary ? (
          <div>
            <AgentRunSummaryLine
              active={false}
              durationMs={completedRunDurationMs ?? 0}
              preRunDurationMs={preRunDurationMs}
              label={completedRunDurationMs === null ? 'Run details' : undefined}
              at={agentIso}
              detail={
                activitySummary.toolCallCount > 0
                  ? `${activitySummary.toolCallCount} tool ${activitySummary.toolCallCount === 1 ? 'call' : 'calls'}`
                  : `${activitySummary.messageCount} activity ${activitySummary.messageCount === 1 ? 'item' : 'items'}`
              }
              trailing={activityLoading ? <IconSpinner className="h-3.5 w-3.5" /> : <span>›</span>}
              expanded={false}
              onToggle={() => {
                setExpandHydratedActivity(true);
                void requestActivity();
              }}
              toggleLabel="run details"
            />
            {activityLoadError ? (
              <div className="pb-1 text-10 text-[var(--red)]">
                {activityLoadError}
              </div>
            ) : null}
          </div>
        ) : null}

        {activity ? (
          <AgentRunActivityView
            activity={activity}
            forkCheckpointId={forkCheckpointId}
            startedAt={runStartedIso}
            endedAt={agentIso}
            preRunDurationMs={preRunDurationMs}
            at={agentIso}
            autoExpandFinalMessage={autoExpandAgentMessage}
            initiallyExpanded={expandHydratedActivity}
            plan={item.agentPlan}
            messageExtras={{
              messageId,
              actionsEnabled: actionsEnabled && item.ok,
              linkedPullRequestContext,
              droneId,
              droneHomePath,
              onOpenFileReference,
              onOpenLink,
              skillsUsed: item.skillsUsed,
              fileChanges: isInterrupted ? undefined : item.fileChanges,
              initiallyExpandFileChanges,
              initiallyExpandLinkedPullRequests: autoExpandAgentMessage,
              actionEnd:
                actionsEnabled &&
                item.ok &&
                dockerSnapshot &&
                (dockerSnapshotBusy ||
                  dockerSnapshot.status === 'failed' ||
                  onRollbackDockerSnapshot) ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (canRollbackDockerSnapshot) void onRollbackDockerSnapshot?.(item);
                    }}
                    disabled={!canRollbackDockerSnapshot || dockerSnapshotBusy}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded border transition-opacity ${
                      dockerSnapshotBusy
                        ? 'cursor-wait opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                    } ${
                      canRollbackDockerSnapshot
                        ? 'border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--muted)] hover:border-[var(--accent-muted)] hover:bg-[var(--surface-inset-strong)] hover:text-[var(--accent)]'
                        : 'cursor-default border-[var(--border-subtle)] text-[var(--muted-dim)]'
                    }`}
                    aria-label={
                      dockerSnapshotBusy
                        ? 'Docker snapshot operation in progress'
                        : dockerSnapshot.status === 'failed'
                          ? dockerSnapshot.error || 'Docker snapshot failed'
                          : 'Rollback to this Docker snapshot'
                    }
                    title={
                      dockerSnapshotBusy
                        ? 'Snapshot operation in progress'
                        : dockerSnapshot.status === 'failed'
                          ? dockerSnapshot.error || 'Snapshot failed'
                          : 'Rollback to this Docker snapshot'
                    }
                  >
                    {dockerSnapshotBusy ? (
                      <IconSpinner className="h-3.5 w-3.5" />
                    ) : (
                      <IconSnapshot className="h-3.5 w-3.5" />
                    )}
                  </button>
                ) : undefined,
            }}
            interstitialContent={interstitialContent}
          />
        ) : null}

        {!activity ? interstitialContent : null}

        {showFallbackResponse ? (
          <ChatMessageFrame
            role="assistant"
            at={completedRunDurationMs === null ? agentIso : undefined}
            error={!item.ok && !isStopped}
            showRoleIcon={showRoleIcons}
            showRoleLabel={showRoleIcons}
            plainAssistant={!showRoleIcons}
          >
            <ChatMessageBody
              role="assistant"
              text={cleanedAgentMessage}
              error={!item.ok && !isStopped}
              preserveLeadParagraph
              toggleOnMessageClick
              autoExpand={autoExpandAgentMessage}
              renderedInlineMediaHrefs={renderedInlineMediaHrefs}
              onOpenFileReference={onOpenFileReference}
              onOpenLink={onOpenLink}
              footer={
                <AgentMessageFooter
                  text={cleanedAgentMessage}
                  messageId={messageId}
                  droneId={droneId}
                  droneHomePath={droneHomePath}
                  skillsUsed={item.skillsUsed}
                  actionEnd={dockerSnapshotAction}
                  actions={
                    cleanedAgentMessage ? (
                      <ChatMessageActions text={cleanedAgentMessage} checkpointId={forkCheckpointId} />
                    ) : undefined
                  }
                />
              }
            />
            <AgentMessageExtras
              text={cleanedAgentMessage}
              messageId={messageId}
              actionsEnabled={actionsEnabled && item.ok}
              linkedPullRequestContext={linkedPullRequestContext}
              droneId={droneId}
              droneHomePath={droneHomePath}
              onOpenFileReference={onOpenFileReference}
              onOpenLink={onOpenLink}
              plan={activity ? undefined : item.agentPlan}
              fileChanges={item.fileChanges}
              initiallyExpandFileChanges={initiallyExpandFileChanges}
              initiallyExpandLinkedPullRequests={autoExpandAgentMessage}
              omitFooter
            />
          </ChatMessageFrame>
        ) : null}
        {isInterrupted ? (
          <>
            <AgentRunFailureNotice
              error={item.error}
              at={agentIso}
              hasSavedProgress={Boolean(activity?.messages.length || item.fileChanges)}
            />
            <ChangedFilesCard
              droneId={droneId}
              fileChanges={item.fileChanges}
              initiallyExpanded={initiallyExpandFileChanges}
            />
          </>
        ) : null}
        {isStopped ? <StoppedRunNotice reason={item.error} at={agentIso} /> : null}
      </div>
    );
  },
  (a, b) =>
    a.executionOrderNote === b.executionOrderNote &&
    a.item.runId === b.item.runId &&
    a.item.runStartedAt === b.item.runStartedAt &&
    a.item.startedAt === b.item.startedAt &&
    a.item.completedAt === b.item.completedAt &&
    a.item.id === b.item.id &&
    a.item.turn === b.item.turn &&
    a.item.at === b.item.at &&
    a.item.ok === b.item.ok &&
    a.item.prompt === b.item.prompt &&
    a.item.session === b.item.session &&
    a.item.logPath === b.item.logPath &&
    a.item.output === b.item.output &&
    a.item.activity === b.item.activity &&
    (a.item.activitySummary?.available ?? false) ===
      (b.item.activitySummary?.available ?? false) &&
    (a.item.activitySummary?.version ?? 0) === (b.item.activitySummary?.version ?? 0) &&
    (a.item.activitySummary?.source ?? '') === (b.item.activitySummary?.source ?? '') &&
    (a.item.activitySummary?.updatedAt ?? '') === (b.item.activitySummary?.updatedAt ?? '') &&
    (a.item.activitySummary?.messageCount ?? 0) === (b.item.activitySummary?.messageCount ?? 0) &&
    (a.item.activitySummary?.toolCallCount ?? 0) === (b.item.activitySummary?.toolCallCount ?? 0) &&
    (a.item.activitySummary?.truncated ?? false) ===
      (b.item.activitySummary?.truncated ?? false) &&
    a.item.userOnly === b.item.userOnly &&
    a.item.silentCompletion === b.item.silentCompletion &&
    sameAgentPlan(a.item.agentPlan, b.item.agentPlan) &&
    (a.item.error ?? '') === (b.item.error ?? '') &&
    a.messageId === b.messageId &&
    a.onRollbackDockerSnapshot === b.onRollbackDockerSnapshot &&
    a.onOpenFileReference === b.onOpenFileReference &&
    a.onOpenLink === b.onOpenLink &&
    (a.linkedPullRequestContext?.droneId ?? '') === (b.linkedPullRequestContext?.droneId ?? '') &&
    (a.linkedPullRequestContext?.repoPath ?? '') === (b.linkedPullRequestContext?.repoPath ?? '') &&
    (a.linkedPullRequestContext?.repoAttached ?? false) ===
      (b.linkedPullRequestContext?.repoAttached ?? false) &&
    (a.linkedPullRequestContext?.disabled ?? false) ===
      (b.linkedPullRequestContext?.disabled ?? false) &&
    a.linkedPullRequestContext?.openPullRequestsData ===
      b.linkedPullRequestContext?.openPullRequestsData &&
    (a.linkedPullRequestContext?.openPullRequestsLoading ?? false) ===
      (b.linkedPullRequestContext?.openPullRequestsLoading ?? false) &&
    (a.linkedPullRequestContext?.openPullRequestsError ?? '') ===
      (b.linkedPullRequestContext?.openPullRequestsError ?? '') &&
    (a.droneId ?? '') === (b.droneId ?? '') &&
    (a.chatId ?? '') === (b.chatId ?? '') &&
    (a.droneHomePath ?? '') === (b.droneHomePath ?? '') &&
    (a.dockerSnapshotsEnabled ?? false) === (b.dockerSnapshotsEnabled ?? false) &&
    (a.autoExpandAgentMessage ?? false) === (b.autoExpandAgentMessage ?? false) &&
    (a.initiallyExpandFileChanges ?? false) === (b.initiallyExpandFileChanges ?? false) &&
    sameAttachments((a.item as any).attachments, (b.item as any).attachments) &&
    (a.item.dockerSnapshot?.id ?? '') === (b.item.dockerSnapshot?.id ?? '') &&
    (a.item.dockerSnapshot?.status ?? '') === (b.item.dockerSnapshot?.status ?? '') &&
    (a.item.dockerSnapshot?.readyAt ?? '') === (b.item.dockerSnapshot?.readyAt ?? '') &&
    (a.item.dockerSnapshot?.restoredAt ?? '') === (b.item.dockerSnapshot?.restoredAt ?? '') &&
    (a.item.dockerSnapshot?.error ?? '') === (b.item.dockerSnapshot?.error ?? '') &&
    (a.showRoleIcons ?? false) === (b.showRoleIcons ?? false) &&
    (a.actionsEnabled ?? true) === (b.actionsEnabled ?? true) &&
    a.loadActivity === b.loadActivity &&
    sameFollowUps(a.followUps ?? [], b.followUps ?? []),
);
