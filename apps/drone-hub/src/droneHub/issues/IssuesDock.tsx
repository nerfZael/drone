import React from 'react';
import {
  ISSUE_STATUSES,
  ISSUE_STATUS_LABELS,
  type IssueRecord,
  type IssueScope,
  type IssueStatus,
} from '@drone/hub-model';
import { UiActionMenu, UiButton, UiPaneState } from '../../ui';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { relativeChangeRequestTime } from '../changeRequests/change-request-presentation';
import { announceIssuesChanged, issuesApi, useIssuesLive, type IssueFilters } from './issues-api';
import { IssueDetailPane } from './IssueDetailPane';
import { PersonSelect, ScopeSelect, StatusMark, useActorLabel, useScopeLabel, useScopeOptions } from './issue-pickers';
import { useIssuesUiStore } from './issues-ui-store';
import { useCurrentTopic } from '../topics/topic-context-store';

const errorText = (cause: any) => String(cause?.message ?? cause);

function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = React.useState(1200);
  React.useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 1200));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * Issues: work logged for later by you and your agents. A list you can search, filter and select many of, and the
 * picked issue beside it. Belongs to the Hub, not a drone. While you work in a Topic it shows that Topic's issues,
 * until you pick another scope.
 */
export function IssuesDock() {
  const revision = useIssuesLive();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef);
  const narrow = width < 860;
  const stored = useIssuesUiStore();
  // The current Topic narrows the window, as it does the other windows; a scope picked here wins until it changes.
  const currentTopicId = useCurrentTopic()?.id ?? null;
  const [topicScope, setTopicScope] = React.useState<string | null>(currentTopicId ? `topic:${currentTopicId}` : null);
  React.useEffect(() => setTopicScope(currentTopicId ? `topic:${currentTopicId}` : null), [currentTopicId]);
  const scopeKey = topicScope ?? stored.filters.scopes[0] ?? '';
  const filters: IssueFilters = React.useMemo(() => ({ ...stored.filters, scopes: scopeKey ? [scopeKey] : [] }), [scopeKey, stored.filters]);
  const [issues, setIssues] = React.useState<IssueRecord[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<Set<number>>(new Set());
  const [anchor, setAnchor] = React.useState<number | null>(null);
  const [creating, setCreating] = React.useState(false);
  const creatingBusy = React.useRef(false);
  const openNumber = stored.openNumber;
  const actorLabel = useActorLabel();
  const scopeLabel = useScopeLabel();
  const scopeOptions = useScopeOptions();
  const confirm = useAppConfirmDialog();

  React.useEffect(() => {
    let cancelled = false;
    // Typing in the search waits a moment.
    const timer = window.setTimeout(() => {
      issuesApi.list(filters)
        .then((result) => {
          if (cancelled) return;
          setIssues(result.issues);
          setTotal(result.total);
          setError(null);
        })
        .catch((cause) => {
          if (!cancelled) setError(errorText(cause));
        });
    }, filters.query ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [filters, revision]);

  // Selection keeps only issues still listed.
  React.useEffect(() => {
    if (!issues) return;
    const listed = new Set(issues.map((issue) => issue.number));
    setSelected((current) => {
      const next = new Set([...current].filter((number) => listed.has(number)));
      return next.size === current.size ? current : next;
    });
  }, [issues]);

  const run = (work: Promise<unknown>) => {
    void work.then(() => announceIssuesChanged()).catch((cause) => setError(errorText(cause)));
  };
  const select = (number: number, event: React.MouseEvent) => {
    const list = issues ?? [];
    if (event.shiftKey && anchor !== null) {
      const from = list.findIndex((issue) => issue.number === anchor);
      const to = list.findIndex((issue) => issue.number === number);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        setSelected(new Set([...selected, ...list.slice(start, end + 1).map((issue) => issue.number)]));
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selected);
      if (next.has(number)) next.delete(number);
      else next.add(number);
      setSelected(next);
      setAnchor(number);
      return;
    }
    setSelected(new Set());
    setAnchor(number);
    stored.open(number);
  };
  const toggleChecked = (number: number) => {
    const next = new Set(selected);
    if (next.has(number)) next.delete(number);
    else next.add(number);
    setSelected(next);
    setAnchor(number);
  };
  const bulk = (patch: { status?: IssueStatus; scope?: IssueScope; assignee?: string }) => {
    const numbers = [...selected];
    run(issuesApi.updateMany(numbers, patch).then((result) => {
      if (result.failed.length) setError(result.failed.map((failure) => `I-${failure.number}: ${failure.error}`).join(' · '));
    }));
  };
  const deleteSelected = async () => {
    const numbers = [...selected];
    const ok = await confirm({
      title: `Delete ${numbers.length} issue${numbers.length === 1 ? '' : 's'}?`,
      message: 'They leave every list; their homes go to the archive. Their numbers are not reused.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    run(issuesApi.remove(numbers).then(() => {
      setSelected(new Set());
      if (openNumber && numbers.includes(openNumber)) stored.open(null);
    }));
  };
  const createIssue = async (title: string) => {
    // Enter pressed twice makes one issue.
    if (creatingBusy.current) return;
    creatingBusy.current = true;
    try {
      await createIssueNow(title);
    } finally {
      creatingBusy.current = false;
    }
  };
  const createIssueNow = async (title: string) => {
    const scope = (filters.scopes.length === 1 ? scopeOptions.find((option) => option.key === filters.scopes[0])?.scope : undefined);
    const issue = await issuesApi.create({ title, ...(scope ? { scope } : {}) });
    setCreating(false);
    announceIssuesChanged();
    stored.open(issue.number);
  };

  const list = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <input
            value={stored.filters.query}
            onChange={(event) => stored.setFilters({ query: event.target.value })}
            placeholder="Search issues"
            aria-label="Search issues"
            className="h-7 min-w-0 flex-1 rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2.5 text-12 text-[var(--field-fg)] outline-none focus:border-[var(--accent-muted)]"
          />
          <UiButton size="small" variant="primary" onClick={() => setCreating(true)}>New issue</UiButton>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {ISSUE_STATUSES.map((status) => {
            const on = stored.filters.statuses.includes(status);
            return (
              <button
                key={status}
                type="button"
                aria-pressed={on}
                onClick={() => stored.setFilters({ statuses: on ? stored.filters.statuses.filter((item) => item !== status) : [...stored.filters.statuses, status] })}
                className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-11 ${on ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--fg)]' : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--fg-secondary)]'}`}
              >
                <StatusMark status={status} />
                {ISSUE_STATUS_LABELS[status]}
              </button>
            );
          })}
          <ScopeSelect
            allLabel="All scopes"
            value={scopeKey}
            onChange={(key) => {
              setTopicScope(null);
              stored.setFilters({ scopes: key ? [key] : [] });
            }}
          />
          <PersonSelect title="Assigned to" anyLabel="Anyone assigned" value={stored.filters.assignee.replace(/^chat:/, '')} onChange={(value) => stored.setFilters({ assignee: value === 'user' ? 'user' : value ? `chat:${value}` : '' })} />
          <PersonSelect title="Created by" anyLabel="Anyone created" value={stored.filters.createdBy.replace(/^chat:/, '')} onChange={(value) => stored.setFilters({ createdBy: value === 'user' ? 'user' : value ? `chat:${value}` : '' })} />
        </div>
        {creating ? (
          <input
            autoFocus
            placeholder="Title, then Enter"
            aria-label="New issue title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') setCreating(false);
              if (event.key === 'Enter') {
                const title = event.currentTarget.value.trim();
                if (title) void createIssue(title).catch((cause) => setError(errorText(cause)));
              }
            }}
            onBlur={(event) => {
              if (!event.currentTarget.value.trim()) setCreating(false);
            }}
            className="h-8 rounded-[var(--radius-medium)] border border-[var(--accent-border)] bg-[var(--panel)] px-2.5 text-13 text-[var(--fg)] outline-none"
          />
        ) : null}
        {selected.size > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-medium)] bg-[var(--surface-soft)] px-2 py-1 text-12">
            <span className="text-[var(--fg-secondary)]">{selected.size} selected</span>
            <UiActionMenu
              label="Set status"
              triggerContent={<span className="px-1">Status…</span>}
              size="small"
              entries={ISSUE_STATUSES.map((status) => ({ id: status, label: ISSUE_STATUS_LABELS[status] }))}
              onSelect={(status) => bulk({ status: status as IssueStatus })}
            />
            <UiActionMenu
              label="Move to scope"
              triggerContent={<span className="px-1">Scope…</span>}
              size="small"
              entries={scopeOptions.map((option) => ({ id: option.key, label: option.label }))}
              onSelect={(key) => {
                const scope = scopeOptions.find((option) => option.key === key)?.scope;
                if (scope) bulk({ scope });
              }}
            />
            <span className="inline-flex items-center gap-1">
              <PersonSelect title="Assign the selected issues" value="" anyLabel="Assign…" onChange={(value) => value && bulk({ assignee: value })} />
            </span>
            <UiButton size="small" variant="ghost" onClick={() => void deleteSelected()}>Delete</UiButton>
            <UiButton size="small" variant="ghost" onClick={() => setSelected(new Set())}>Clear</UiButton>
          </div>
        ) : null}
      </div>
      {error ? <button type="button" onClick={() => setError(null)} className="shrink-0 bg-[var(--red-subtle)] px-3 py-1.5 text-left text-12 text-[var(--red)]">{error}</button> : null}
      <div className="min-h-0 flex-1 overflow-y-auto" role="listbox" aria-label="Issues" aria-multiselectable>
        {!issues ? (
          <UiPaneState kind="loading" title="Loading issues…" />
        ) : issues.length === 0 ? (
          <UiPaneState
            kind="empty"
            title={stored.filters.query || stored.filters.assignee || stored.filters.createdBy ? 'No issues match' : 'No issues yet'}
            description="Issues are work logged for later, by you or your agents (they use create_issue). Mention one anywhere as I-12."
          />
        ) : issues.map((issue) => {
          const checked = selected.has(issue.number);
          const open = openNumber === issue.number;
          return (
            <div
              key={issue.number}
              role="option"
              aria-selected={checked || open}
              onClick={(event) => select(issue.number, event)}
              className={`group flex cursor-default items-center gap-2.5 border-b border-[var(--border-subtle)] px-3 py-2 ${
                open ? 'bg-[var(--selected)]' : checked ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--hover)]'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                aria-label={`Select I-${issue.number}`}
                onClick={(event) => event.stopPropagation()}
                onChange={() => toggleChecked(issue.number)}
                className={`shrink-0 ${checked || selected.size ? '' : 'opacity-0 group-hover:opacity-100'}`}
              />
              <StatusMark status={issue.status} />
              <span className="w-12 shrink-0 font-mono text-11 text-[var(--muted)]">I-{issue.number}</span>
              <span className={`min-w-0 flex-1 truncate text-13 ${issue.status === 'done' || issue.status === 'dropped' ? 'text-[var(--muted)]' : 'text-[var(--fg)]'}`}>{issue.title}</span>
              {narrow ? null : (
                <>
                  {scopeKey ? null : <span className="max-w-[9rem] shrink-0 truncate text-11 text-[var(--muted)]" title="Scope">{scopeLabel(issue.scope)}</span>}
                  <span className="max-w-[8rem] shrink-0 truncate text-11 text-[var(--muted)]" title="Assigned to">{actorLabel(issue.assignee)}</span>
                </>
              )}
              <span className="w-14 shrink-0 text-right text-11 text-[var(--muted-dim)]" title={issue.updatedAt}>{relativeChangeRequestTime(issue.updatedAt)}</span>
            </div>
          );
        })}
        {issues && total > issues.length ? (
          <div className="px-3 py-2 text-11 text-[var(--muted-dim)]">Showing {issues.length} of {total}. Narrow the filters or search to see the rest.</div>
        ) : null}
      </div>
    </div>
  );

  const detail = openNumber ? (
    <IssueDetailPane
      key={openNumber}
      number={openNumber}
      revision={revision}
      onOpenIssue={(number) => stored.open(number)}
      onClose={() => stored.open(null)}
    />
  ) : (
    <div className="flex flex-1 items-center justify-center p-8 text-13 text-[var(--muted-dim)]">Pick an issue to see it here.</div>
  );

  return (
    <div ref={rootRef} className="flex h-full min-h-0 w-full bg-[var(--panel)]" data-issues-dock="">
      {narrow ? (
        openNumber ? detail : list
      ) : (
        <>
          <div className="flex w-[44%] min-w-[22rem] max-w-[36rem] shrink-0 border-r border-[var(--border-subtle)]">{list}</div>
          <div className="flex min-w-0 flex-1">{detail}</div>
        </>
      )}
    </div>
  );
}
