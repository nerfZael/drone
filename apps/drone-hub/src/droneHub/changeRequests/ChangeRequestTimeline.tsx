import React from 'react';
import type {
  ChangeRequestActivity,
  ChangeRequestActor,
  ChangeRequestAgentRun,
  ChangeRequestLanding,
  ChangeRequestRevisionView,
  ChangeRequestThreadView,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { requestOpenDroneChat } from '../app/open-drone-chat-request';
import { AgentColorsProvider, CommentAuthor, CommentComposer, CommentThread, RequestDroneContext } from './ChangeRequestComments';
import { addChangeRequestComment, loadChangeRequestActivity } from './change-request-api';
import { listChangeRequestAgentRuns } from './change-request-agents-api';
import {
  landingSummary,
  relativeChangeRequestTime,
  revisionOriginLabel,
  shortChangeRequestSha,
} from './change-request-presentation';

type TimelineEntry =
  | { kind: 'opened'; at: string }
  | { kind: 'revision'; at: string; revision: ChangeRequestRevisionView; descriptionEdits?: number }
  | { kind: 'thread'; at: string; thread: ChangeRequestThreadView }
  | { kind: 'landing'; at: string; landing: ChangeRequestLanding }
  | { kind: 'activity'; at: string; activity: ChangeRequestActivity; times?: number }
  | { kind: 'agents'; at: string; runs: ChangeRequestAgentRun[] };

/**
 * Everything that happened to a change request, oldest first, as GitHub's conversation tab: who
 * opened it, each revision pushed, comments (line comments too, with their place in the code),
 * edits, agents started, landings and the close. The composer at the end comments on the request.
 */
export function ChangeRequestTimeline({
  request,
  threads,
  revisions,
  revision,
  onThreadsChanged,
  onOpenFiles,
}: {
  request: ChangeRequestView;
  threads: ChangeRequestThreadView[];
  revisions: ChangeRequestRevisionView[];
  /** The revision being viewed, which new comments attach to. */
  revision: number;
  onThreadsChanged: () => void;
  onOpenFiles: () => void;
}) {
  const [activity, setActivity] = React.useState<ChangeRequestActivity[]>([]);
  const [agentRuns, setAgentRuns] = React.useState<ChangeRequestAgentRun[]>([]);
  // Every edit, close and Follow branch change bumps the request's state version; reload with it.
  React.useEffect(() => {
    let cancelled = false;
    loadChangeRequestActivity(request.number)
      .then((next) => !cancelled && setActivity(next))
      .catch(() => !cancelled && setActivity([]));
    listChangeRequestAgentRuns(request.number)
      .then((next) => !cancelled && setAgentRuns(next))
      .catch(() => !cancelled && setAgentRuns([]));
    return () => {
      cancelled = true;
    };
  }, [request.number, request.stateVersion]);

  const entries: TimelineEntry[] = [
    { kind: 'opened' as const, at: request.createdAt },
    ...revisions
      .filter((candidate) => candidate.number > 1)
      .map((candidate) => ({ kind: 'revision' as const, at: candidate.createdAt, revision: candidate })),
    ...threads.map((thread) => ({ kind: 'thread' as const, at: thread.createdAt, thread })),
    ...request.landings.map((landing) => ({ kind: 'landing' as const, at: landing.createdAt, landing })),
    ...activity.map((item) => ({ kind: 'activity' as const, at: item.createdAt, activity: item })),
    ...agentRuns.map((run) => ({ kind: 'agents' as const, at: run.createdAt, runs: [run] })),
  ]
    .sort((left, right) => left.at.localeCompare(right.at))
    .reduce<TimelineEntry[]>(foldAgentStarts, [])
    .reduce<TimelineEntry[]>(foldDescriptionEdits, []);

  // Agents get their colours in the order they first comment.
  const commentAuthors = entries.flatMap((entry) =>
    entry.kind === 'thread' ? entry.thread.comments.map((comment) => comment.author) : [],
  );

  return (
    <RequestDroneContext.Provider value={request.droneName}>
    <AgentColorsProvider authors={commentAuthors}>
      <div
        id={`change-request-${request.number}-conversation-panel`}
        role="tabpanel"
        aria-labelledby={`change-request-${request.number}-conversation-tab`}
        className="min-h-0 flex-1 overflow-auto"
      >
        <div className="grid max-w-4xl gap-3 py-4 pl-1 pr-4 text-11">
          {/* The rail: events and comment cards hang off one line, from opening to the latest. */}
          <ol className="relative grid grid-cols-[minmax(0,1fr)] gap-3.5 before:absolute before:inset-y-3 before:left-[1.4375rem] before:w-px before:bg-[var(--border-subtle)] before:content-['']">
            {entries.map((entry) => (
              <li key={entryKey(entry)} className="relative min-w-0">{renderEntry(entry, request, onThreadsChanged, onOpenFiles)}</li>
            ))}
          </ol>
          <div className="pl-12">
          <CommentComposer
            placeholder="Comment on this change request"
            draftKey={`change-request:${request.number}`}
            onSubmit={async (body) => {
              await addChangeRequestComment(request.number, { body, revision });
              onThreadsChanged();
            }}
          />
          </div>
        </div>
      </div>
    </AgentColorsProvider>
    </RequestDroneContext.Provider>
  );
}

function entryKey(entry: TimelineEntry): string {
  if (entry.kind === 'opened') return 'opened';
  if (entry.kind === 'revision') return `revision:${entry.revision.number}`;
  if (entry.kind === 'thread') return `thread:${entry.thread.threadId}`;
  if (entry.kind === 'landing') return `landing:${entry.landing.id}`;
  if (entry.kind === 'activity') return `activity:${entry.activity.id}`;
  return `agents:${entry.runs[0]!.id}`;
}

/**
 * Agents started one after another on the same revision read as one line ("3 agents started on
 * revision 1: …"), not a line each. Failed starts stay on their own, with their error.
 */
function foldAgentStarts(entries: TimelineEntry[], entry: TimelineEntry): TimelineEntry[] {
  const previous = entries[entries.length - 1];
  if (
    entry.kind === 'agents' &&
    previous?.kind === 'agents' &&
    entry.runs[0]!.status !== 'failed' &&
    previous.runs.every((run) => run.status !== 'failed' && run.revision === entry.runs[0]!.revision)
  ) {
    return [...entries.slice(0, -1), { ...previous, runs: [...previous.runs, ...entry.runs] }];
  }
  return [...entries, entry];
}

const sameActor = (left: ChangeRequestActor | null | undefined, right: ChangeRequestActor | null | undefined) =>
  Boolean(left && right && left.kind === right.kind && (left.id ?? left.label) === (right.id ?? right.label));

const onlyDescription = (activity: ChangeRequestActivity) =>
  activity.kind === 'edited' &&
  activity.changes.description === true &&
  !activity.changes.title &&
  !activity.changes.destination &&
  activity.changes.followSource === undefined;

/**
 * An author who pushes a revision and then rewrites the description reads as one step ("pushed
 * revision 3 and edited the description"); description edits in a row by one author fold into
 * one line with a count.
 */
function foldDescriptionEdits(entries: TimelineEntry[], entry: TimelineEntry): TimelineEntry[] {
  const previous = entries[entries.length - 1];
  if (entry.kind !== 'activity' || !onlyDescription(entry.activity) || !previous) return [...entries, entry];
  if (previous.kind === 'revision' && sameActor(previous.revision.createdBy, entry.activity.actor)) {
    return [...entries.slice(0, -1), { ...previous, descriptionEdits: (previous.descriptionEdits ?? 0) + 1 }];
  }
  if (previous.kind === 'activity' && onlyDescription(previous.activity) && sameActor(previous.activity.actor, entry.activity.actor)) {
    return [...entries.slice(0, -1), { ...entry, times: (previous.times ?? 1) + 1 }];
  }
  return [...entries, entry];
}

function renderEntry(
  entry: TimelineEntry,
  request: ChangeRequestView,
  onThreadsChanged: () => void,
  onOpenFiles: () => void,
): React.ReactNode {
  switch (entry.kind) {
    case 'thread':
      return (
        // On the rail like every other entry: a bubble in the thread's state, the card beside it.
        <div className="flex min-w-0 gap-3 pl-3">
          <span
            className={`mt-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--panel)] ${
              entry.thread.resolved ? 'text-[var(--green)]' : entry.thread.position.status === 'outdated' ? 'text-[var(--yellow)]' : 'text-[var(--info)]'
            }`}
            aria-hidden="true"
          >
            <CommentIcon />
          </span>
          <div className="min-w-0 flex-1">
            <CommentThread thread={entry.thread} showLocation onChanged={onThreadsChanged} onOpenLocation={onOpenFiles} />
          </div>
        </div>
      );
    case 'opened':
      return (
        <TimelineEvent icon={<OpenedIcon />} actor={request.createdBy} at={entry.at}>
          opened this change request
        </TimelineEvent>
      );
    case 'revision':
      return <RevisionEvent revision={entry.revision} descriptionEdits={entry.descriptionEdits ?? 0} />;
    case 'landing':
      return <LandingEvent landing={entry.landing} repoRoot={request.repoRoot} />;
    case 'activity':
      return <ActivityEvent activity={entry.activity} times={entry.times ?? 1} />;
    case 'agents':
      return <AgentsEvent runs={entry.runs} />;
  }
}

/** One line of the timeline: an icon on the rail, who did it, what, and when. */
function TimelineEvent({
  icon,
  actor,
  at,
  tone = 'muted',
  children,
  detail,
}: {
  icon: React.ReactNode;
  actor?: ChangeRequestActor | null;
  at: string;
  tone?: 'muted' | 'success' | 'danger' | 'accent';
  children: React.ReactNode;
  detail?: React.ReactNode;
}) {
  const color = { muted: 'var(--muted)', success: 'var(--green)', danger: 'var(--red)', accent: 'var(--accent)' }[tone];
  return (
    <div className="flex min-w-0 gap-3 px-3">
      <span
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--panel)]"
        style={{ color }}
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1 pt-[3px]">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[var(--muted)]">
          {actor ? <CommentAuthor author={actor} badge={false} /> : null}
          <span className="min-w-0">{children}</span>
          <span className="text-[var(--muted-dim)]" title={at}>
            {relativeChangeRequestTime(at)}
          </span>
        </div>
        {detail ? <div className="mt-1">{detail}</div> : null}
      </div>
    </div>
  );
}

function RevisionEvent({ revision, descriptionEdits }: { revision: ChangeRequestRevisionView; descriptionEdits: number }) {
  const [open, setOpen] = React.useState(false);
  const why = revisionOriginLabel(revision.origin);
  const commits = revision.commits.length;
  return (
    <TimelineEvent
      icon={<CommitIcon />}
      actor={revision.createdBy}
      at={revision.createdAt}
      tone="accent"
      detail={
        <>
          {why ? <div className="text-[var(--muted-dim)]">{why}</div> : null}
          {commits > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
              className="inline-flex items-center gap-1 text-caption text-[var(--muted-dim)] hover:text-[var(--fg-secondary)]"
            >
              <svg viewBox="0 0 16 16" fill="none" className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
                <path d="m6 4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {commits} {commits === 1 ? 'commit' : 'commits'}
            </button>
          ) : null}
          {open ? (
            <ol className="mt-1 grid gap-0.5">
              {revision.commits.map((commit) => (
                <li key={commit.sha} className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-mono text-[var(--muted-dim)]">{shortChangeRequestSha(commit.sha)}</span>
                  <span className="min-w-0 truncate text-[var(--fg-secondary)]" title={commit.subject}>
                    {commit.subject}
                  </span>
                  <span className="shrink-0 text-[var(--muted-dim)]">{commit.authorName}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      }
    >
      pushed <span className="font-[var(--weight-medium)] text-[var(--fg-secondary)]">revision {revision.number}</span>
      {descriptionEdits > 0 ? (
        <> and edited the description{descriptionEdits > 1 ? ` ${descriptionEdits} times` : ''}</>
      ) : null}
    </TimelineEvent>
  );
}

function LandingEvent({ landing, repoRoot }: { landing: ChangeRequestLanding; repoRoot: string }) {
  const failed = landing.status === 'failed';
  return (
    <TimelineEvent
      icon={<MergeIcon />}
      actor={landing.actor}
      at={landing.createdAt}
      tone={failed ? 'danger' : landing.completesRequest ? 'success' : 'accent'}
      detail={landing.error ? <span className="text-[var(--red)]">{landing.error}</span> : null}
    >
      {lowerFirst(landingSummary(landing, repoRoot))}
      {landing.afterSha && landing.method !== 'publish' ? (
        <span className="ml-1 font-mono text-[var(--muted-dim)]">{shortChangeRequestSha(landing.afterSha)}</span>
      ) : null}
      {landing.detail.url ? (
        <a href={landing.detail.url} target="_blank" rel="noreferrer" className="ml-1 text-[var(--link)]">
          open
        </a>
      ) : null}
    </TimelineEvent>
  );
}

function ActivityEvent({ activity, times }: { activity: ChangeRequestActivity; times: number }) {
  if (activity.kind === 'closed') {
    return (
      <TimelineEvent icon={<ClosedIcon />} actor={activity.actor} at={activity.createdAt} tone="danger">
        closed this change request
      </TimelineEvent>
    );
  }
  const { title, description, destination, followSource } = activity.changes;
  const parts: React.ReactNode[] = [];
  if (followSource !== undefined) {
    parts.push(
      <span key="follow">
        {followSource ? 'turned on Follow branch: new commits on the source become revisions' : 'turned off Follow branch'}
      </span>,
    );
  }
  if (title) {
    parts.push(
      <span key="title">
        changed the title from <del className="text-[var(--muted-dim)]">{title.from}</del> to{' '}
        <span className="text-[var(--fg-secondary)]">{title.to}</span>
      </span>,
    );
  }
  if (description) parts.push(<span key="description">edited the description{times > 1 ? ` ${times} times` : ''}</span>);
  if (destination) {
    parts.push(
      <span key="destination">
        retargeted from <code className="font-mono">{destination.from}</code> to{' '}
        <code className="font-mono text-[var(--fg-secondary)]">{destination.to}</code>
      </span>,
    );
  }
  return (
    <TimelineEvent icon={<EditIcon />} actor={activity.actor} at={activity.createdAt}>
      {parts.map((part, index) => (
        <React.Fragment key={index}>
          {index > 0 ? (index === parts.length - 1 ? ' and ' : ', ') : null}
          {part}
        </React.Fragment>
      ))}
    </TimelineEvent>
  );
}

function AgentsEvent({ runs }: { runs: ChangeRequestAgentRun[] }) {
  const first = runs[0]!;
  const onRevision = first.revision ? ` on revision ${first.revision}` : '';
  if (runs.length === 1) {
    return (
      <TimelineEvent icon={<AgentIcon />} at={first.createdAt} tone={first.status === 'failed' ? 'danger' : 'accent'}>
        <AgentRunName run={first} />{' '}
        {first.status === 'failed' ? `failed to start${first.error ? `: ${first.error}` : ''}` : `started${onRevision}`}
      </TimelineEvent>
    );
  }
  return (
    <TimelineEvent icon={<AgentIcon />} at={first.createdAt} tone="accent">
      {runs.length} agents started{onRevision}:{' '}
      {runs.map((run, index) => (
        <React.Fragment key={run.id}>
          {index > 0 ? ', ' : null}
          <AgentRunName run={run} />
        </React.Fragment>
      ))}
    </TimelineEvent>
  );
}

/** An agent's chat name, opening the chat while its container is there. */
function AgentRunName({ run }: { run: ChangeRequestAgentRun }) {
  const name = run.chatName ?? run.agentName;
  if (!(run.droneId && run.chatName) || run.status === 'ended') {
    return <span className="font-[var(--weight-semibold)] text-[var(--fg)]">{name}</span>;
  }
  return (
    <button
      type="button"
      className="font-[var(--weight-semibold)] text-[var(--fg)] hover:text-[var(--accent)] hover:underline"
      onClick={() => requestOpenDroneChat(run.droneId!, run.chatName!, { keepWorkspace: true })}
    >
      {name}
    </button>
  );
}

const lowerFirst = (text: string) => (text ? `${text[0]!.toLowerCase()}${text.slice(1)}` : text);

const ICON = 'h-3 w-3';

function OpenedIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <circle cx="4" cy="3.5" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4" cy="12.5" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="12.5" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 5v6M12 11V7a3 3 0 0 0-3-3H7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function CommitIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <circle cx="8" cy="8" r="2.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M1.5 8h4M10.5 8h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function MergeIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <circle cx="4" cy="3" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4" cy="13" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="13" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 4.5v7M7 3h1a4 4 0 0 1 4 4v4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function ClosedIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <path d="m5 5 6 6m0-6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <path d="M10.5 2.5 13.5 5.5 6 13H3v-3l7.5-7.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <path
        d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AgentIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={ICON}>
      <rect x="3" y="5" width="10" height="8" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2.5V5M6 9h.01M10 9h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
