import React from 'react';
import type {
  ChangeRequestCheckoutView,
  ChangeRequestLandingMethod,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { UiPanelStatusStrip, UiToolbarButton } from '../../ui/components';
import {
  landChangeRequest,
  listRepositoryCheckouts,
  markChangeRequestMerged,
  publishChangeRequestMirror,
  syncChangeRequestMirror,
  type ChangeRequestLandResult,
} from './change-request-api';
import { checkoutRefId } from './change-request-presentation';

const METHOD_LABELS: Record<ChangeRequestLandingMethod, string> = {
  merge: 'Merge to origin',
  commit: 'Commit locally',
  stage: 'Stage',
  publish: 'Pull request',
};

type StoppedDrone = { droneId: string; retry: () => Promise<void> };

/**
 * The ways to land a change request: squash-merge to origin, commit to a
 * branch in a checkout, stage it uncommitted, or publish a pull request.
 * Options the server disallows stay visible with the reason.
 */
export function ChangeRequestLandPanel({
  request,
  droneId,
  disabled,
  onChange,
}: {
  request: ChangeRequestView;
  droneId: string;
  disabled: boolean;
  onChange: (request: ChangeRequestView) => void;
}) {
  const confirm = useAppConfirmDialog();
  const options = request.landingOptions;
  const firstAllowed = options.find((option) => option.allowed)?.method ?? 'stage';
  const [method, setMethod] = React.useState<ChangeRequestLandingMethod>(firstAllowed);
  const [checkouts, setCheckouts] = React.useState<ChangeRequestCheckoutView[]>([]);
  const [checkoutsError, setCheckoutsError] = React.useState<string | null>(null);
  const destinationCheckout =
    request.destination.location.kind === 'checkout' ? checkoutRefId(request.destination.location.checkout) : '';
  const [commitCheckout, setCommitCheckout] = React.useState(destinationCheckout);
  const [stageCheckout, setStageCheckout] = React.useState('');
  const [branch, setBranch] = React.useState(request.destination.branch);
  const [message, setMessage] = React.useState(`${request.title} (CR #${request.number})`);
  const [draft, setDraft] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [stopped, setStopped] = React.useState<StoppedDrone | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    listRepositoryCheckouts(droneId)
      .then((loaded) => {
        if (cancelled) return;
        setCheckouts(loaded);
        const main = loaded.find((checkout) => checkout.checkout.runtime === 'host' && checkout.isMainCheckout);
        setStageCheckout((current) => current || main?.id || loaded[0]?.id || '');
        setCommitCheckout((current) => current || main?.id || '');
      })
      .catch((cause: unknown) => {
        if (!cancelled) setCheckoutsError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [droneId]);

  const option = options.find((candidate) => candidate.method === method);
  const destinationLabel =
    request.destination.location.kind === 'origin'
      ? `${request.destination.branch} on origin`
      : request.destination.branch;

  const markMerged = async () => {
    if (
      !(await confirm({
        title: 'Mark as merged?',
        message: `Complete CR #${request.number} as merged, because ${destinationLabel} already has its change? DroneHub doesn't change any branch. Use this when it landed some other way and DroneHub hasn't noticed.`,
        confirmLabel: 'Mark as merged',
      }))
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      onChange(await markChangeRequestMerged(request.number));
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const finish = (result: ChangeRequestLandResult) => {
    onChange(result.request);
    const { landing } = result;
    if (landing.method === 'stage') {
      const files = landing.detail.stagedFiles ?? [];
      setNotice(
        files.length === 0
          ? 'The checkout already has these changes. Nothing was staged.'
          : `Staged ${files.length} ${files.length === 1 ? 'file' : 'files'} on ${landing.branch}. Nothing was committed or pushed.${
              result.matchesReviewedDestination === false
                ? ' The checkout is at a different commit than the reviewed destination, so the staged result was built against the checkout.'
                : ''
            }`,
      );
    } else if (landing.method === 'commit') {
      setNotice(
        `Committed ${shortSha(landing.afterSha)} to ${landing.branch}.${
          landing.completesRequest
            ? ' The change request is merged.'
            : ` The change request stays open until ${destinationLabel} has the change: it's marked merged when DroneHub sees it there.`
        }`,
      );
    } else {
      setNotice(`Merged ${shortSha(landing.afterSha)} into ${landing.branch} on origin.`);
    }
  };

  const run = async (startDrone = false) => {
    if (
      method === 'merge' &&
      !startDrone &&
      !(await confirm({
        title: 'Merge to origin?',
        message: `Push one squash commit for CR #${request.number} to ${request.destination.branch} on origin? It is a normal fast-forward push, never forced.`,
        confirmLabel: 'Merge',
      }))
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setStopped(null);
    try {
      if (method === 'publish') {
        const updated =
          request.githubMirror?.state === 'open'
            ? await syncChangeRequestMirror(request.number)
            : await publishChangeRequestMirror(request.number, { merge: false, mergeMethod: 'squash', draft });
        onChange(updated);
        setNotice(updated.githubMirror?.htmlUrl ? `Pull request: ${updated.githubMirror.htmlUrl}` : 'Published.');
        return;
      }
      const result = await landChangeRequest(request.number, {
        method,
        ...(method === 'stage' ? { checkout: stageCheckout } : {}),
        ...(method === 'commit' ? { checkout: commitCheckout || undefined, branch, message } : {}),
        ...(method === 'merge' ? { message } : {}),
        startDrone,
      });
      finish(result);
    } catch (cause: unknown) {
      const data = (cause as { data?: { code?: string; droneId?: string } }).data;
      if (data?.code === 'checkout_unavailable' && data.droneId && !startDrone) {
        setStopped({ droneId: data.droneId, retry: () => run(true) });
      }
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const checkoutOptions = (selected: string) => (
    <>
      {checkouts.length === 0 && selected ? <option value={selected}>{selected}</option> : null}
      {checkouts.map((checkout) => (
        <option key={checkout.id} value={checkout.id}>
          {checkout.label}
          {checkout.branch ? ` (${checkout.branch})` : ''}
          {checkout.available ? '' : ' (stopped)'}
        </option>
      ))}
    </>
  );

  const field =
    'mt-1 h-7 w-full rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2 text-10 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none';
  const canRun =
    !disabled &&
    !busy &&
    Boolean(option?.allowed) &&
    !(method === 'stage' && !stageCheckout) &&
    !(method === 'commit' && (!branch.trim() || !message.trim() || (!commitCheckout && !destinationCheckout))) &&
    !(method === 'merge' && !message.trim());

  return (
    <div className="border-t border-[var(--border-subtle)] px-2 py-2 text-10">
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Ways to land">
        {options.map((candidate) => (
          <button
            key={candidate.method}
            type="button"
            role="tab"
            aria-selected={candidate.method === method}
            title={candidate.reason ?? undefined}
            onClick={() => setMethod(candidate.method)}
            className={`rounded px-2 py-1 ${
              candidate.method === method
                ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                : candidate.allowed
                  ? 'bg-[var(--surface-inset)] text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                  : 'bg-[var(--surface-inset)] text-[var(--muted-dim)] line-through decoration-[var(--muted-dim)]'
            }`}
          >
            {METHOD_LABELS[candidate.method]}
          </button>
        ))}
      </div>

      {request.landingNotes.length > 0 ? (
        <div className="mt-2 grid gap-1 text-[var(--fg-secondary)]">
          {request.landingNotes.map((note) => (
            <div key={note}>{note}</div>
          ))}
        </div>
      ) : null}
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        {option && !option.allowed ? (
          <div className="text-[var(--muted)] md:col-span-2">{option.reason}</div>
        ) : null}
        {method === 'stage' ? (
          <label className="min-w-0 text-9 text-[var(--muted-dim)] md:col-span-2">
            Checkout
            <select value={stageCheckout} onChange={(event) => setStageCheckout(event.target.value)} className={field}>
              {checkoutOptions(stageCheckout)}
            </select>
            <span className="mt-1 block">
              Puts the result in the checkout's index on its current branch. Nothing is committed or pushed, and
              unrelated local changes stay.
            </span>
          </label>
        ) : null}
        {method === 'commit' ? (
          <>
            <label className="min-w-0 text-9 text-[var(--muted-dim)]">
              Checkout
              <select
                value={commitCheckout || destinationCheckout}
                onChange={(event) => setCommitCheckout(event.target.value)}
                className={field}
              >
                {checkoutOptions(commitCheckout || destinationCheckout)}
              </select>
            </label>
            <label className="min-w-0 text-9 text-[var(--muted-dim)]">
              Branch
              <input value={branch} onChange={(event) => setBranch(event.target.value)} className={`${field} font-mono`} />
            </label>
          </>
        ) : null}
        {method === 'commit' || method === 'merge' ? (
          <label className="min-w-0 text-9 text-[var(--muted-dim)] md:col-span-2">
            Commit message
            <input value={message} onChange={(event) => setMessage(event.target.value)} className={field} />
            <span className="mt-1 block">
              {method === 'merge'
                ? `One squash commit on ${request.destination.branch}, pushed as a normal fast-forward.`
                : 'One squash commit on that local branch. Nothing is pushed.'}
            </span>
          </label>
        ) : null}
        {method === 'publish' ? (
          <label className="inline-flex items-center gap-2 text-[var(--fg-secondary)] md:col-span-2">
            <input
              type="checkbox"
              checked={draft}
              disabled={request.githubMirror?.state === 'open'}
              onChange={(event) => setDraft(event.target.checked)}
            />
            Open as a draft
          </label>
        ) : null}
      </div>

      <div className="mt-2 flex items-center gap-1.5">
        <UiToolbarButton size="xsmall" tone="success" loading={busy} disabled={!canRun} onClick={() => void run()}>
          {method === 'publish'
            ? request.githubMirror?.state === 'open'
              ? 'Update pull request'
              : 'Open pull request'
            : METHOD_LABELS[method]}
        </UiToolbarButton>
        {checkoutsError ? <span className="text-[var(--muted-dim)]">{checkoutsError}</span> : null}
        {/* For a change that reached the destination some other way, such as a local commit pushed by hand. */}
        <button
          type="button"
          className="ml-auto text-[var(--muted)] hover:text-[var(--fg-secondary)] hover:underline disabled:opacity-50"
          disabled={busy || disabled}
          onClick={() => void markMerged()}
        >
          Already landed? Mark as merged
        </button>
      </div>
      {stopped ? (
        <UiPanelStatusStrip
          tone="warning"
          action={
            <UiToolbarButton size="xsmall" disabled={busy} onClick={() => void stopped.retry()}>
              Start drone and land
            </UiToolbarButton>
          }
        >
          Drone {stopped.droneId} is stopped.
        </UiPanelStatusStrip>
      ) : error ? (
        <UiPanelStatusStrip tone="danger">{error}</UiPanelStatusStrip>
      ) : null}
      {notice ? <UiPanelStatusStrip tone="success">{notice}</UiPanelStatusStrip> : null}
    </div>
  );
}

function shortSha(value: string | null): string {
  return value ? value.slice(0, 8) : '';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
