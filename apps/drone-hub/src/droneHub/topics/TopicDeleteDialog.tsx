import React from 'react';
import { UiButton, UiDialog } from '../../ui';
import { findChatById, useTopicsContext } from './TopicsContext';
import { ownedChatIds, trashTopic, useTopicDeleteStore } from './topic-actions';

/** Sends a full Topic to trash: lists the chats that go with it, with Keep chats to leave them out. */
export function TopicDeleteDialog() {
  const topic = useTopicDeleteStore((state) => state.topic);
  const close = useTopicDeleteStore((state) => state.close);
  const { drones } = useTopicsContext();
  const [keepChats, setKeepChats] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    setKeepChats(false);
    setBusy(false);
    setError(null);
  }, [topic]);
  if (!topic) return null;
  const chats = ownedChatIds(topic.id).map((chatId) => findChatById(drones, chatId)).filter(Boolean) as Array<{ chatName: string; drone: { name: string; busyChats?: string[] } }>;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await trashTopic(topic.id, keepChats);
      close();
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
      setBusy(false);
    }
  };
  return (
    <UiDialog
      open
      onClose={close}
      title={`Move “${topic.name}” to trash?`}
      tone="danger"
      size="small"
      footer={
        <div className="flex w-full items-center gap-2">
          {error ? <span className="min-w-0 flex-1 truncate text-12 text-[var(--red)]">{error}</span> : <span className="flex-1" />}
          <UiButton variant="ghost" onClick={close}>Cancel</UiButton>
          <UiButton variant="danger" loading={busy} onClick={() => void submit()}>Move to trash</UiButton>
        </div>
      }
    >
      <div className="flex flex-col gap-2 text-13 text-[var(--fg-secondary)]">
        <p>
          Its channels and workspaces go to trash with it{chats.length && !keepChats ? ', and so do the chats that belong to it' : ''}. Linked chats leave it and keep everything else. You can restore it from Settings → Topics.
        </p>
        {chats.length ? (
          <>
            <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-[var(--radius-medium)] border border-[var(--border-subtle)] p-2 text-12">
              {chats.map((chat) => (
                <li key={`${chat.drone.name}/${chat.chatName}`} className={keepChats ? 'text-[var(--muted)]' : ''}>
                  {chat.chatName} <span className="text-[var(--muted-dim)]">· {chat.drone.name}{(chat.drone.busyChats ?? []).includes(chat.chatName) ? ' · working, will be stopped' : ''}</span>
                </li>
              ))}
            </ul>
            <label className="flex cursor-pointer items-center gap-2 text-12">
              <input type="checkbox" checked={keepChats} onChange={(event) => setKeepChats(event.target.checked)} />
              Keep chats: they stay, in no topic
            </label>
          </>
        ) : null}
      </div>
    </UiDialog>
  );
}
