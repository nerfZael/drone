import React from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { UiButton, UiDialog, UiToolbarButton } from '../../ui/components';
import type { DroneDeleteMode } from '../app/settings-types';
import { contextMenuItemBaseClass, contextMenuPanelBaseClass, contextMenuSeparatorClass } from '../../ui/dropdown';
import { IconChevron } from '../icons';
import { useDroneCanvasStore } from './use-drone-canvas-store';
import { useCanvasTopicsStore, type CanvasTopic, type CanvasTopicItem } from './canvas-topics-store';
import { createTopic, deleteTopic, renameTopic } from './topic-items';
import { goToCanvasPlace } from './canvas-history';

const LISTED_DRONES_MAX = 6;
const MENU_WIDTH_PX = 260;
const ADD_RESULTS_MAX = 8;

/** The drones a topic lists as its own items. */
export function topicDroneIds(topic: Pick<CanvasTopic, 'items'>): string[] {
  return topic.items.flatMap((item) => (item.kind === 'drone' ? [item.droneId] : []));
}

/** Something the topic menu's search can add to the open topic. */
export type CanvasTopicSearchTarget = { key: string; label: string; detail: string; item: CanvasTopicItem };

/**
 * Asks whether deleting a topic takes its drones (and their chats) too, trashed or deleted as the
 * delete setting says. Only the topic goes by default; drones in other topics are called out.
 */
export function CanvasTopicDeleteDialog({ topic, topics, droneNameById, deleteMode, onDeleteTopic, onDeleteTopicAndDrones, onCancel }: {
  topic: CanvasTopic;
  /** Every topic, to tell which drones other topics would lose. */
  topics: CanvasTopic[];
  droneNameById: Record<string, string>;
  deleteMode: DroneDeleteMode;
  onDeleteTopic: () => void;
  /** Absent when drones cannot be deleted from here. */
  onDeleteTopicAndDrones?: (droneIds: string[]) => void;
  onCancel: () => void;
}) {
  const topicOnlyRef = React.useRef<HTMLButtonElement | null>(null);
  // Drones deleted since they were added are no longer anyone's to delete.
  const droneIds = topicDroneIds(topic).filter((droneId) => droneNameById[droneId] !== undefined);
  const shared = droneIds.filter((droneId) =>
    topics.some((other) => other.id !== topic.id && topicDroneIds(other).includes(droneId))).length;
  const verb = deleteMode === 'trash' ? 'Trash' : 'Delete';
  const count = `${droneIds.length} drone${droneIds.length === 1 ? '' : 's'}`;
  const names = droneIds.slice(0, LISTED_DRONES_MAX).map((droneId) => droneNameById[droneId] || droneId);
  const more = droneIds.length - names.length;
  return (
    <UiDialog
      open
      onClose={onCancel}
      title={`Delete topic “${topic.name}”?`}
      description={droneIds.length === 0
        ? 'The topic and its layout go. It has no drones.'
        : `The topic and its layout go either way. Its ${count} and their chats stay unless you ${verb.toLowerCase()} them too.`}
      tone="danger"
      size="small"
      showCloseButton={false}
      initialFocusRef={topicOnlyRef}
      footer={(
        <>
          <UiButton onClick={onCancel} size="medium">Cancel</UiButton>
          <UiButton ref={topicOnlyRef} onClick={onDeleteTopic} size="medium" data-canvas-topic-delete="topic">Delete topic only</UiButton>
          {droneIds.length > 0 && onDeleteTopicAndDrones ? (
            <UiButton onClick={() => onDeleteTopicAndDrones(droneIds)} variant="danger" size="medium" data-canvas-topic-delete="drones">
              {verb} {count} too
            </UiButton>
          ) : null}
        </>
      )}
    >
      {droneIds.length > 0 ? (
        <div className="grid gap-1 text-[12px] text-[var(--muted)]">
          <div className="text-[var(--fg)]">{names.join(', ')}{more > 0 ? ` and ${more} more` : ''}</div>
          {deleteMode === 'trash' ? <div>Trashed drones can be restored from Settings &gt; Trash before they auto-delete.</div> : null}
          {shared > 0 ? (
            <div data-canvas-topic-delete-shared="">
              {shared === droneIds.length ? (droneIds.length === 1 ? 'It is' : 'All of them are') : `${shared} of them ${shared === 1 ? 'is' : 'are'}`} also in other topics, which would lose {shared === 1 ? 'it' : 'them'} too.
            </div>
          ) : null}
        </div>
      ) : null}
    </UiDialog>
  );
}

/**
 * The topic part of the canvas's board switch: opens a topic, makes a new one (named in place) and renames or deletes
 * the open one. Typing filters the topics, and finds drones, chats and workspaces to add to the open topic. Deleting a
 * topic forgets only its layout; its drones stay.
 */
export function CanvasTopicSwitcher({ defaultRepoPath, onOpened, droneNameById, deleteMode = 'permanent', onDeleteDrones, searchTargets, onAddItem }: {
  /** A new topic's repository for new drones, until it is changed on that topic. */
  defaultRepoPath: string;
  /** Called after a topic is opened or made, so the canvas can take the keyboard back. */
  onOpened?: () => void;
  /** Names of the drones that still exist. */
  droneNameById: Record<string, string>;
  deleteMode?: DroneDeleteMode;
  /** Deletes (or trashes) drones without asking again: the topic's delete dialog already asked. */
  onDeleteDrones?: (droneIds: string[]) => void;
  /** What the search can add to the open topic, read when the menu opens. */
  searchTargets?: () => CanvasTopicSearchTarget[];
  /** Adds a search result to the open topic (or the group entered from it). */
  onAddItem?: (item: CanvasTopicItem) => void;
}) {
  const allTopics = useCanvasTopicsStore((s) => s.topics);
  // Topics in trash are not offered; they come back from Settings → Topics.
  const topics = React.useMemo(() => allTopics.filter((topic) => !topic.trashedAt), [allTopics]);
  const { activeTopicId, scope } = useDroneCanvasStore(
    useShallow((s) => ({ activeTopicId: s.activeTopicId, scope: s.scope })),
  );
  const active = scope === 'topic' ? topics.find((topic) => topic.id === activeTopicId) ?? null : null;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [targets, setTargets] = React.useState<CanvasTopicSearchTarget[]>([]);
  const [highlight, setHighlight] = React.useState(0);
  // Enter takes a row only once one is picked: by typing, or with the arrow keys.
  const [navigated, setNavigated] = React.useState(false);
  const [renaming, setRenaming] = React.useState<{ topicId: string; name: string } | null>(null);
  const [deleting, setDeleting] = React.useState<CanvasTopic | null>(null);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  // The toolbar scrolls sideways and the canvas covers what spills out of it: the menu goes on the page, under the button.
  const [anchor, setAnchor] = React.useState<{ left: number; top: number } | null>(null);
  React.useLayoutEffect(() => {
    if (!open) return;
    const view = buttonRef.current?.ownerDocument.defaultView ?? window;
    const place = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setAnchor({ left: Math.max(8, Math.min(rect.left, view.innerWidth - MENU_WIDTH_PX - 8)), top: rect.bottom + 4 });
    };
    place();
    view.addEventListener('resize', place);
    view.addEventListener('scroll', place, true);
    return () => {
      view.removeEventListener('resize', place);
      view.removeEventListener('scroll', place, true);
    };
  }, [open]);
  React.useEffect(() => {
    if (!open) return;
    setQuery('');
    setHighlight(0);
    setNavigated(false);
    setTargets(searchTargets?.() ?? []);
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (!renaming) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [renaming?.topicId]);

  const finishRename = (save: boolean) => {
    if (!renaming) return;
    if (save) renameTopic(renaming.topicId, renaming.name);
    setRenaming(null);
    onOpened?.();
  };
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };

  const needle = query.trim().toLowerCase();
  const shownTopics = needle ? topics.filter((topic) => topic.name.toLowerCase().includes(needle)) : topics;
  const adds = needle && active && onAddItem
    ? targets.filter((target) => `${target.label} ${target.detail}`.toLowerCase().includes(needle)).slice(0, ADD_RESULTS_MAX)
    : [];
  // Enter takes the highlighted row: a topic to open, or something to add.
  const picking = Boolean(needle) || navigated;
  const rows = [...shownTopics.map((topic) => ({ kind: 'topic' as const, topic })), ...adds.map((target) => ({ kind: 'add' as const, target }))];
  const take = (row: (typeof rows)[number] | undefined) => {
    if (!row) return;
    if (row.kind === 'topic') choose(() => { goToCanvasPlace({ scope: 'topic', topicId: row.topic.id, groupKeys: [] }); onOpened?.(); });
    else choose(() => { onAddItem?.(row.target.item); onOpened?.(); });
  };

  if (renaming) {
    return (
      <input
        ref={inputRef}
        data-canvas-topic-rename=""
        aria-label="Topic name"
        value={renaming.name}
        onChange={(event) => setRenaming({ ...renaming, name: event.target.value })}
        onBlur={() => finishRename(true)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') finishRename(true);
          else if (event.key === 'Escape') finishRename(false);
        }}
        className="h-6 w-[160px] rounded border border-[var(--accent-muted)] bg-[var(--field-bg)] px-1.5 text-[12px] text-[var(--fg)] outline-none"
      />
    );
  }

  return (
    <div className="relative flex-shrink-0" data-canvas-topic-switcher="">
      <UiToolbarButton size="xsmall"
        ref={buttonRef}
        pressed={Boolean(active)}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title="A board for one piece of work: drones, chats, groups, workspaces, files and worktrees, from anywhere."
        trailingIcon={<IconChevron down size={10} />}
        className="max-w-[180px]"
      >
        {active ? active.name : 'Topic'}
      </UiToolbarButton>
      {open && anchor && buttonRef.current ? createPortal(
        <>
          <div className="fixed inset-0 z-[60]" aria-hidden="true" onClick={() => setOpen(false)} />
          {/* Portaled, but React still bubbles its events to the canvas: keys and clicks stay here. */}
          <div role="menu" aria-label="Topics"
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') setOpen(false); }}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            style={{ left: anchor.left, top: anchor.top, width: MENU_WIDTH_PX }}
            className={`${contextMenuPanelBaseClass} fixed z-[61] max-h-[min(70vh,520px)] overflow-y-auto`}>
            <input
              ref={searchRef}
              data-canvas-topic-search=""
              aria-label={active && onAddItem ? 'Search topics, or drones, chats and workspaces to add' : 'Search topics'}
              placeholder={active && onAddItem ? 'Search topics, or things to add…' : 'Search topics…'}
              value={query}
              onChange={(event) => { setQuery(event.target.value); setHighlight(0); }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setHighlight((at) => (navigated || needle ? Math.min(rows.length - 1, at + 1) : 0));
                  setNavigated(true);
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setHighlight((at) => Math.max(0, at - 1));
                  setNavigated(true);
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  if (picking) take(rows[highlight]);
                }
              }}
              className="mx-1 mb-1 h-7 w-[calc(100%-0.5rem)] rounded border border-[var(--border)] bg-[var(--field-bg)] px-2 text-[12px] text-[var(--fg)] outline-none focus:border-[var(--accent-muted)]"
            />
            {shownTopics.map((topic, index) => (
              <button key={topic.id} type="button" role="menuitemradio" aria-checked={topic.id === active?.id}
                className={`${contextMenuItemBaseClass} ${topic.id === active?.id ? 'text-[var(--accent)]' : ''} ${picking && index === highlight ? 'bg-[var(--hover)]' : ''}`}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => take({ kind: 'topic', topic })}>
                <span className="min-w-0 flex-1 truncate">{topic.name}</span>
                <span className="flex-shrink-0 text-[11px] text-[var(--muted)]" title={`${topic.items.length} item${topic.items.length === 1 ? '' : 's'}`}>{topic.items.length}</span>
              </button>
            ))}
            {needle && shownTopics.length === 0 && adds.length === 0 ? (
              <div className="px-2 py-1 text-[12px] text-[var(--muted)]">Nothing matches “{query.trim()}”.</div>
            ) : null}
            {adds.length > 0 ? (
              <>
                <div className={contextMenuSeparatorClass} />
                <div className="px-2 pb-0.5 pt-1 text-[10px] uppercase tracking-wide text-[var(--muted-dim)]">Add here</div>
                {adds.map((target, index) => {
                  const at = shownTopics.length + index;
                  return (
                    <button key={target.key} type="button" role="menuitem" data-canvas-topic-add={target.key}
                      className={`${contextMenuItemBaseClass} ${at === highlight ? 'bg-[var(--hover)]' : ''}`}
                      onMouseEnter={() => setHighlight(at)}
                      onClick={() => take({ kind: 'add', target })}>
                      <span className="min-w-0 flex-1 truncate">{target.label}</span>
                      <span className="max-w-[45%] flex-shrink-0 truncate text-[11px] text-[var(--muted)]">{target.detail}</span>
                    </button>
                  );
                })}
              </>
            ) : null}
            {!needle ? (
              <>
                {topics.length > 0 ? <div className={contextMenuSeparatorClass} /> : null}
                <button type="button" role="menuitem" className={contextMenuItemBaseClass}
                  onClick={() => choose(() => {
                    const topicId = createTopic({ repoPath: defaultRepoPath });
                    const created = useCanvasTopicsStore.getState().topics.find((topic) => topic.id === topicId);
                    setRenaming({ topicId, name: created?.name ?? '' });
                  })}>
                  New topic
                </button>
                {active ? (
                  <>
                    <button type="button" role="menuitem" className={contextMenuItemBaseClass}
                      onClick={() => choose(() => setRenaming({ topicId: active.id, name: active.name }))}>
                      Rename topic
                    </button>
                    <button type="button" role="menuitem" className={`${contextMenuItemBaseClass} text-[var(--red)]`}
                      title="Deletes this topic, and asks whether its drones go too."
                      onClick={() => choose(() => setDeleting(active))}>
                      Delete topic…
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        </>,
        buttonRef.current.ownerDocument.body,
      ) : null}
      {deleting ? (
        <CanvasTopicDeleteDialog
          topic={deleting}
          topics={topics}
          droneNameById={droneNameById}
          deleteMode={deleteMode}
          onCancel={() => setDeleting(null)}
          onDeleteTopic={() => {
            deleteTopic(deleting.id);
            setDeleting(null);
          }}
          onDeleteTopicAndDrones={onDeleteDrones ? (droneIds) => {
            deleteTopic(deleting.id);
            setDeleting(null);
            onDeleteDrones(droneIds);
          } : undefined}
        />
      ) : null}
    </div>
  );
}
