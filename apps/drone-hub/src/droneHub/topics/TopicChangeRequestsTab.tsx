import React from 'react';
import { UiPaneState } from '../../ui';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';
import type { TopicChangeRequest } from './use-topic-detail';
import { useTopicsContext } from './TopicsContext';

type Filter = 'open' | 'merged' | 'closed';

const VIA: Record<TopicChangeRequest['via'], string> = {
  author: 'opened by a member',
  branch: 'from a member’s branch',
  added: 'added to the topic',
};

/** The Topic's change requests: opened by its members, from their branches, or added by hand. */
export function TopicChangeRequestsTab({ requests, error }: { requests: TopicChangeRequest[] | null; error: string | null }) {
  const { droneById, openChat } = useTopicsContext();
  const [filter, setFilter] = React.useState<Filter>('open');
  if (error && !requests) return <UiPaneState kind="error" title="Change requests failed to load" description={error} />;
  if (!requests) return <UiPaneState kind="loading" title="Loading change requests…" />;
  const counts: Record<Filter, number> = { open: 0, merged: 0, closed: 0 };
  for (const request of requests) if (request.status in counts) counts[request.status as Filter] += 1;
  const shown = requests.filter((request) => request.status === filter);
  const open = (request: TopicChangeRequest) => {
    if (!request.droneId || !droneById[request.droneId]) return;
    // The change request view lives in its drone's dock: open the drone at the chat that made it.
    const drone = droneById[request.droneId]!;
    const chatName = (drone.chats ?? []).includes(request.chatName) ? request.chatName : (drone.chats?.[0] ?? 'default');
    openChat(drone.id, chatName);
    requestOpenChangeRequest({ droneId: drone.id, requestNumber: request.number });
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <div className="flex items-center gap-1" role="tablist" aria-label="Status">
          {(['open', 'merged', 'closed'] as const).map((status) => (
            <button
              key={status}
              type="button"
              role="tab"
              aria-selected={filter === status}
              onClick={() => setFilter(status)}
              className={`h-7 rounded-[var(--radius-medium)] px-2.5 text-12 capitalize ${
                filter === status ? 'bg-[var(--selected)] text-[var(--fg-strong)]' : 'text-[var(--muted)] hover:bg-[var(--hover)]'
              }`}
            >
              {status} <span className="tabular-nums text-[var(--muted-dim)]">{counts[status]}</span>
            </button>
          ))}
        </div>
        {shown.length === 0 ? (
          <p className="px-2 py-6 text-12 text-[var(--muted)]">
            No {filter} change requests. A change request belongs here when a member chat opens it, it comes from a member’s branch, or it is added to the topic.
          </p>
        ) : (
          <div className="flex flex-col">
            {shown.map((request) => (
              <button
                key={request.id}
                type="button"
                onClick={() => open(request)}
                disabled={!request.droneId || !droneById[request.droneId]}
                className="grid grid-cols-[4rem_minmax(0,1fr)_minmax(8rem,auto)] items-center gap-3 rounded-[var(--radius-medium)] px-2 py-2 text-left hover:bg-[var(--hover)] disabled:cursor-default"
                title={`#${request.number} · ${VIA[request.via]}`}
              >
                <span className="font-mono text-12 text-[var(--muted)]">#{request.number}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-13 text-[var(--fg)]">{request.title}</span>
                  <span className="truncate font-mono text-11 text-[var(--muted-dim)]">
                    {request.sourceBranch ?? '—'} → {request.destinationBranch}
                  </span>
                </span>
                <span className="truncate text-right text-12 text-[var(--muted)]">{request.chatName || request.droneName}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
