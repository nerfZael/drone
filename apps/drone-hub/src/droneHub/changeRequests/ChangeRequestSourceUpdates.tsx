import React from 'react';
import type { ChangeRequestView } from '@drone/hub-model/change-requests';

import { UiPanelStatusStrip, UiToolbarButton } from '../../ui/components';
import { relativeChangeRequestTime, shortChangeRequestSha } from './change-request-presentation';

const VISIBLE_COMMITS = 3;
/** The Hub lists at most this many new commits. */
const MAX_LISTED_COMMITS = 50;

const dismissedKey = (requestNumber: number) => `droneHub.changeRequest.${requestNumber}.dismissedSourceTip`;

/**
 * New commits on the request's source branch that no revision includes yet: which ones, and
 * adding them as the next revision on purpose. With Follow branch on, the Hub adds them itself,
 * or says why it can't.
 */
export function ChangeRequestSourceUpdates({
  request,
  busy,
  disabled,
  onAddCommits,
  onSetFollow,
}: {
  request: ChangeRequestView;
  busy: string | null;
  disabled: boolean;
  onAddCommits: () => void;
  onSetFollow: (enabled: boolean) => void;
}) {
  const commits = request.sourceNewCommits ?? [];
  const tip = commits[commits.length - 1]?.sha ?? null;
  const [dismissedTip, setDismissedTip] = React.useState<string | null>(() =>
    typeof window === 'undefined' ? null : window.localStorage.getItem(dismissedKey(request.number)),
  );
  const [showAll, setShowAll] = React.useState(false);
  const follow = request.followSource ?? { enabled: false, pausedReason: null };
  if (request.status !== 'open' || !request.source) return null;
  const branch = request.source.branch;
  const nextRevision = request.revision + 1;

  if (follow.enabled && follow.pausedReason) {
    return (
      <UiPanelStatusStrip
        tone="warning"
        action={
          <span className="flex gap-1">
            <UiToolbarButton size="xsmall" disabled={disabled} loading={busy === 'follow'} onClick={() => onSetFollow(true)}>
              Resume
            </UiToolbarButton>
            <UiToolbarButton size="xsmall" disabled={disabled} onClick={() => onSetFollow(false)}>
              Stop following
            </UiToolbarButton>
          </span>
        }
      >
        Follow branch is paused: {follow.pausedReason}
      </UiPanelStatusStrip>
    );
  }
  if (!request.sourceAhead) return null;

  // The list holds at most 50, and is empty when the commits couldn't be read.
  const count = commits.length;
  const label =
    count === 0 ? 'New commits' : count >= MAX_LISTED_COMMITS ? `${count}+ new commits` : `${count} new ${count === 1 ? 'commit' : 'commits'}`;
  const shown = showAll ? commits : commits.slice(-VISIBLE_COMMITS);
  const stale = !request.sourceTipFresh && request.sourceTipAsOf ? ` (as of ${relativeChangeRequestTime(request.sourceTipAsOf)})` : '';

  if (follow.enabled) {
    return (
      <UiPanelStatusStrip
        tone="info"
        action={
          <span className="flex gap-1">
            <UiToolbarButton size="xsmall" disabled={disabled} loading={busy === 'add-commits'} onClick={onAddCommits}>
              Add now
            </UiToolbarButton>
            <UiToolbarButton size="xsmall" disabled={disabled} onClick={() => onSetFollow(false)}>
              Stop following
            </UiToolbarButton>
          </span>
        }
      >
        Following <code className="font-mono">{branch}</code>: {label.charAt(0).toLowerCase() + label.slice(1)} will become
        revision {nextRevision} once the branch has been quiet for a moment.
      </UiPanelStatusStrip>
    );
  }

  if (tip && dismissedTip === tip) return null;
  // Without the list there is nothing to remember the dismissal by.
  const canDismiss = Boolean(tip);
  const dismiss = () => {
    if (!tip) return;
    window.localStorage.setItem(dismissedKey(request.number), tip);
    setDismissedTip(tip);
  };
  return (
    <UiPanelStatusStrip
      tone="info"
      action={
        <span className="flex gap-1">
          <UiToolbarButton
            size="xsmall"
            tone="accent"
            active
            disabled={disabled}
            loading={busy === 'add-commits'}
            title={`Capture ${branch} as revision ${nextRevision} of this change request`}
            onClick={onAddCommits}
          >
            Add as revision {nextRevision}
          </UiToolbarButton>
          <UiToolbarButton
            size="xsmall"
            disabled={disabled}
            loading={busy === 'follow'}
            title="Add new commits on this branch as revisions by themselves from now on"
            onClick={() => onSetFollow(true)}
          >
            Follow branch
          </UiToolbarButton>
          {canDismiss ? (
            <UiToolbarButton size="xsmall" disabled={disabled} title="Hide until the branch moves again" onClick={dismiss}>
              Dismiss
            </UiToolbarButton>
          ) : null}
        </span>
      }
    >
      <div className="min-w-0">
        <div>
          {label} on <code className="font-mono">{branch}</code>, not in this request yet{stale}{count > 0 ? ':' : '.'}
        </div>
        <ol className="mt-1 grid gap-0.5 empty:hidden">
          {shown.map((commit) => (
            <li key={commit.sha} className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 font-mono opacity-70">{shortChangeRequestSha(commit.sha)}</span>
              <span className="min-w-0 truncate" title={commit.subject}>
                {commit.subject}
              </span>
              <span className="shrink-0 opacity-70">
                {commit.authorName} · {relativeChangeRequestTime(commit.authoredAt)}
              </span>
            </li>
          ))}
        </ol>
        {count > VISIBLE_COMMITS ? (
          <button type="button" className="mt-0.5 underline-offset-2 hover:underline" onClick={() => setShowAll((value) => !value)}>
            {showAll ? 'Show fewer' : `Show all ${count}`}
          </button>
        ) : null}
      </div>
    </UiPanelStatusStrip>
  );
}
