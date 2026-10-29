import React from 'react';
import type { ChangeRequestPolicyView } from '@drone/hub-model/change-requests';

import { copyText } from '../app/clipboard';
import { getChangeRequestPolicy, updateChangeRequestPolicy } from './change-request-api';

/**
 * Repository settings for change requests: protected origin branches, the
 * safety gate for direct merges, DroneHub's own deploy key, and the explicit
 * "accept the risk" switch. Changes save immediately.
 */
export function ChangeRequestPolicySection({ repoPath }: { repoPath: string }) {
  const [policy, setPolicy] = React.useState<ChangeRequestPolicyView | null>(null);
  const [draftBranches, setDraftBranches] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setPolicy(null);
    setError(null);
    getChangeRequestPolicy(repoPath)
      .then((loaded) => {
        if (cancelled) return;
        setPolicy(loaded);
        setDraftBranches(loaded.protectedOriginBranches.join(', '));
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath]);

  const save = async (input: Parameters<typeof updateChangeRequestPolicy>[1]) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await updateChangeRequestPolicy(repoPath, input);
      setPolicy(updated);
      setDraftBranches(updated.protectedOriginBranches.join(', '));
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const parsedBranches = draftBranches
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const branchesChanged =
    policy !== null && parsedBranches.join('\n') !== [...policy.protectedOriginBranches].sort().join('\n');
  const button =
    'h-8 rounded border border-[var(--border-subtle)] bg-[var(--surface-soft)] px-3 text-10 text-[var(--fg-secondary)] hover:bg-[var(--hover)] disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-softest)] p-4 flex flex-col gap-3">
      <div>
        <div
          className="text-10 font-[var(--weight-semibold)] tracking-wide uppercase text-[var(--muted)]"
          style={{ fontFamily: 'var(--display)' }}
        >
          Change requests
        </div>
        <div className="text-11 text-[var(--muted-dim)]">
          DroneHub never pushes to protected branches; land those through a pull request, or commit locally and
          push yourself. Changes here save immediately.
        </div>
      </div>
      {error ? (
        <div className="rounded border border-[var(--red-border)] bg-[var(--red-subtle)] px-3 py-2 text-11 text-[var(--red)]">
          {error}
        </div>
      ) : null}
      {!policy ? (
        error ? null : <div className="text-11 text-[var(--muted-dim)]">Loading change request settings…</div>
      ) : (
        <>
          <label className="text-11 text-[var(--fg-secondary)]">
            Protected origin branches
            <div className="mt-1 flex gap-2">
              <input
                value={draftBranches}
                onChange={(event) => setDraftBranches(event.target.value)}
                placeholder="main, production"
                disabled={busy}
                className="h-8 min-w-0 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--panel-raised)] px-2 font-mono text-11 text-[var(--fg)] focus:outline-none"
              />
              <button
                type="button"
                className={button}
                disabled={busy || !branchesChanged}
                onClick={() => void save({ protectedOriginBranches: parsedBranches })}
              >
                Save branches
              </button>
            </div>
          </label>

          <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-soft)] px-3 py-2 text-11">
            <div className="text-[var(--fg-secondary)]">
              Direct merge to origin:{' '}
              <span className={policy.directMergeAllowed ? 'text-[var(--green)]' : 'text-[var(--muted)]'}>
                {policy.gate.state === 'verified'
                  ? 'on, GitHub rules verified'
                  : policy.gate.state === 'risk-accepted'
                    ? 'on, risk accepted'
                    : policy.gate.state === 'no-origin'
                      ? 'no origin remote'
                      : 'off'}
              </span>
            </div>
            {policy.gate.state === 'closed' ? (
              <ul className="mt-1 list-disc pl-4 text-[var(--muted)]">
                {policy.gate.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
            {policy.githubRepository ? (
              <a
                href={`https://github.com/${policy.githubRepository.owner}/${policy.githubRepository.repo}/settings/rules`}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-[var(--link)] hover:text-[var(--link-hover)]"
              >
                Open GitHub rulesets
              </a>
            ) : null}
          </div>

          <div className="flex flex-col gap-2 text-11">
            <div className="text-[var(--fg-secondary)]">DroneHub deploy key (optional)</div>
            {policy.deployKey ? (
              <>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-[var(--panel-raised)] px-2 py-1 text-10">
                    {policy.deployKey.publicKey}
                  </code>
                  <button type="button" className={button} onClick={() => void copyText(policy.deployKey!.publicKey)}>
                    Copy
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => void save({ deployKey: 'delete' })}
                  >
                    Remove
                  </button>
                </div>
                <div className="text-[var(--muted-dim)]">
                  Add this key on GitHub under Settings → Deploy keys with write access. DroneHub pushes with it, so
                  your rulesets apply to DroneHub while you keep your own bypass.
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={button}
                  disabled={busy || policy.gate.state === 'no-origin'}
                  onClick={() => void save({ deployKey: 'create' })}
                >
                  Create deploy key
                </button>
                <span className="text-[var(--muted-dim)]">Without one, DroneHub pushes as you.</span>
              </div>
            )}
          </div>

          <label className="inline-flex items-start gap-2 text-11 text-[var(--fg-secondary)]">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={policy.acceptRisk}
              disabled={busy || policy.gate.state === 'no-origin' || policy.gate.state === 'verified'}
              onChange={(event) => void save({ acceptRisk: event.target.checked })}
            />
            <span>
              Allow direct merge without verified protection.
              <span className="block text-[var(--muted-dim)]">
                A DroneHub bug could change or delete these branches. Unticks itself when the remote, the protected
                branches or the push identity change.
              </span>
            </span>
          </label>
        </>
      )}
    </div>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
