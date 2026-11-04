import React from 'react';
import { bringMainWindowForward } from './main-window';
import { Popover } from 'radix-ui';
import { requestJson } from '../http';
import { useTopicsEnabled } from './topics-api';
import { openTopicPage } from './topic-page-store';
import { useTopicsContext } from './TopicsContext';
import { IconLinked } from './TopicChip';

type Related = {
  topics: Array<{ id: string; name: string; owned: boolean }>;
  chats: Array<{ chatId: string; droneId: string; chatName: string; note: string }>;
  details: Array<{ label: string; value: string }>;
};

const TITLES = {
  workspace: { topics: 'Topics', chats: 'Chats that can use it', empty: 'No topic or chat uses this workspace.' },
  channel: { topics: 'Topic', chats: 'Members', empty: 'This channel is in no topic and has no members.' },
  'change-request': { topics: 'Topics', chats: 'Opened by', empty: 'No topic or chat links to this change request.' },
} as const;

const rowClass = 'flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1 text-left text-12 text-[var(--fg-secondary)] hover:bg-[var(--hover)] hover:text-[var(--fg)] disabled:hover:bg-transparent';

/**
 * Related beside a workspace, a channel or a change request: the Topics it is in, the chats that use it (a workspace's
 * chats with their access, a channel's members, a change request's author), read from links the Hub keeps.
 */
export function ThingRelated({ kind, id, className }: { kind: 'workspace' | 'channel' | 'change-request'; id: string; className?: string }) {
  const enabled = useTopicsEnabled();
  const { droneById, openChat } = useTopicsContext();
  const [open, setOpen] = React.useState(false);
  const [related, setRelated] = React.useState<Related | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  React.useEffect(() => {
    if (!open || !id) return;
    let cancelled = false;
    setRelated(null);
    setError(null);
    requestJson<{ related: Related }>(`/api/topics/related-to/${kind}/${encodeURIComponent(id)}`)
      .then((result) => {
        if (!cancelled) setRelated(result.related);
      })
      .catch((cause: any) => {
        if (!cancelled) setError(String(cause?.message ?? cause));
      });
    return () => {
      cancelled = true;
    };
  }, [id, kind, open]);
  if (!enabled || !id) return null;
  const titles = TITLES[kind];
  const go = (work: () => void) => (event: React.MouseEvent) => {
    setOpen(false);
    work();
    bringMainWindowForward(event.currentTarget);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className={className ?? 'inline-flex h-7 shrink-0 items-center rounded-[var(--radius-medium)] px-2 text-12 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]'}
          title="What this is linked to"
        >
          Related
        </button>
      </Popover.Trigger>
      <Popover.Portal container={triggerRef.current?.ownerDocument.body}>
        <Popover.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-[130] flex max-h-[min(60vh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1.25rem))] flex-col overflow-y-auto rounded-[var(--radius-large)] border border-[var(--border)] bg-[var(--panel)] p-1 shadow-[var(--shadow-dialog)]"
        >
          {error ? <div className="p-2 text-12 text-[var(--red)]">{error}</div> : null}
          {!related && !error ? <div className="p-2 text-12 text-[var(--muted)]">Loading…</div> : null}
          {related ? (
            <>
              {related.topics.length ? (
                <div className="flex flex-col gap-0.5 py-1">
                  <div className="px-2 text-[10px] font-[var(--weight-semibold)] uppercase tracking-[0.08em] text-[var(--muted-dim)]">{titles.topics}</div>
                  {related.topics.map((topic) => (
                    <button key={topic.id} type="button" className={rowClass} onClick={go(() => openTopicPage(topic.id))}>
                      <span className="min-w-0 flex-1 truncate">{topic.name}</span>
                      {!topic.owned ? <IconLinked title="Linked to this topic: belongs elsewhere" /> : null}
                    </button>
                  ))}
                </div>
              ) : null}
              {related.chats.length ? (
                <div className="flex flex-col gap-0.5 py-1">
                  <div className="px-2 text-[10px] font-[var(--weight-semibold)] uppercase tracking-[0.08em] text-[var(--muted-dim)]">{titles.chats}</div>
                  {related.chats.map((chat) => {
                    const drone = droneById[chat.droneId];
                    return (
                      <button key={chat.chatId} type="button" disabled={!drone} className={rowClass} onClick={go(() => openChat(chat.droneId, chat.chatName))}>
                        <span className="min-w-0 flex-1 truncate">{chat.chatName} <span className="text-[var(--muted-dim)]">· {drone?.name ?? 'gone'}</span></span>
                        <span className="shrink-0 text-11 text-[var(--muted-dim)]">{chat.note}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {related.details.length ? (
                <div className="flex flex-col gap-0.5 py-1">
                  {related.details.map((detail) => (
                    <div key={detail.label} className={rowClass}>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{detail.label}</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-11">{detail.value}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {!related.topics.length && !related.chats.length && !related.details.length ? (
                <div className="p-2 text-12 text-[var(--muted)]">{titles.empty}</div>
              ) : null}
            </>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
