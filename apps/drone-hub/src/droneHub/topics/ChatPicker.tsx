import React from 'react';
import { UiButton, UiDialog } from '../../ui';
import { useTopicsContext } from './TopicsContext';
import { RuntimeIcon } from './TopicsSidebarSection';

/** Picks existing agent chats from any drone: a filter box and a list to tick. */
export function ChatPicker({
  title,
  exclude,
  onPick,
  onCancel,
  confirmLabel = 'Add',
}: {
  title: string;
  exclude: ReadonlySet<string>;
  onPick: (chatIds: string[]) => Promise<void>;
  onCancel: () => void;
  confirmLabel?: string;
}) {
  const { drones } = useTopicsContext();
  const [query, setQuery] = React.useState('');
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const needle = query.trim().toLowerCase();
  const rows = drones
    .flatMap((drone) => (drone.chats ?? []).flatMap((chatName) => {
      const chatId = drone.chatIds?.[chatName];
      if (!chatId || exclude.has(chatId)) return [];
      return [{ chatId, chatName, drone }];
    }))
    .filter((row) => !needle || row.chatName.toLowerCase().includes(needle) || row.drone.name.toLowerCase().includes(needle))
    .slice(0, 300);
  const submit = async () => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onPick([...picked]);
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
      setBusy(false);
    }
  };
  return (
    <UiDialog
      open
      onClose={onCancel}
      title={title}
      size="medium"
      footer={
        <div className="flex w-full items-center gap-2">
          {error ? <span className="min-w-0 flex-1 truncate text-12 text-[var(--red)]">{error}</span> : <span className="flex-1" />}
          <UiButton variant="ghost" onClick={onCancel}>Cancel</UiButton>
          <UiButton variant="primary" loading={busy} disabled={picked.size === 0} onClick={() => void submit()}>
            {confirmLabel}{picked.size > 1 ? ` ${picked.size} chats` : ''}
          </UiButton>
        </div>
      }
    >
      <div className="flex flex-col gap-2">
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find a chat or drone"
          aria-label="Find a chat or drone"
          className="h-8 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel)] px-2.5 text-13 text-[var(--fg)] outline-none focus:border-[var(--accent-border)]"
        />
        <div className="flex max-h-[50vh] flex-col overflow-y-auto">
          {rows.length === 0 ? <span className="px-2 py-3 text-12 text-[var(--muted)]">No chats match.</span> : null}
          {rows.map((row) => (
            <label key={row.chatId} className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1.5 text-13 hover:bg-[var(--hover)]">
              <input
                type="checkbox"
                checked={picked.has(row.chatId)}
                onChange={(event) => {
                  const next = new Set(picked);
                  if (event.target.checked) next.add(row.chatId);
                  else next.delete(row.chatId);
                  setPicked(next);
                }}
              />
              <span className="min-w-0 truncate text-[var(--fg)]">{row.chatName}</span>
              <span className="flex min-w-0 items-center gap-1 truncate text-12 text-[var(--muted)]"><RuntimeIcon runtime={row.drone.runtime} /> {row.drone.name}</span>
            </label>
          ))}
        </div>
      </div>
    </UiDialog>
  );
}
