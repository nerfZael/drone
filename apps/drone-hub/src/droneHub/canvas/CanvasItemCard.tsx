import React from 'react';
import type { CanvasTopicItem } from '@drone/hub-model';
import { FileTypeIcon, FolderTypeIcon } from '../files/FileTypeIcon';
import type { CanvasNodeActions } from './CanvasNodeCard';

/** The kinds of topic items that are not drones or chats. */
export type CanvasOtherItem = Extract<CanvasTopicItem, { kind: 'drone-group' | 'chat-group' | 'workspace' | 'file' | 'worktree' }>;

const iconClass = 'h-3.5 w-3.5 flex-shrink-0';

function GroupIcon({ chats }: { chats: boolean }) {
  // Two stacked cards: the sidebar's group; a speech tail on the front one for a chat group.
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className={iconClass} aria-hidden="true">
      <rect x="4.25" y="2.25" width="9.5" height="7" rx="1.2" />
      <path d="M2.25 5.75v6.5c0 .55.45 1 1 1h8.5" strokeLinecap="round" />
      {chats ? <path d="M7 9.25v2l2-2" strokeLinecap="round" /> : null}
    </svg>
  );
}

function BranchIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" className={iconClass} aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5v6M11.5 7c0 2.5-2 3-5.5 4" />
    </svg>
  );
}

function WorkspaceIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className={iconClass} aria-hidden="true">
      <path d="M1.75 12.25v-8c0-.55.45-1 1-1h3.1l1.4 1.5h5c.55 0 1 .45 1 1v6.5c0 .55-.45 1-1 1H2.75c-.55 0-1-.45-1-1z" />
      <path d="M5 9.25h6" strokeLinecap="round" />
    </svg>
  );
}

function ItemIcon({ item }: { item: CanvasOtherItem }) {
  switch (item.kind) {
    case 'drone-group':
      return <GroupIcon chats={false} />;
    case 'chat-group':
      return <GroupIcon chats />;
    case 'workspace':
      return <WorkspaceIcon />;
    case 'worktree':
      return <BranchIcon />;
    case 'file':
      return item.directory ? <FolderTypeIcon path={item.path} size={14} /> : <FileTypeIcon path={item.path} size={14} />;
  }
}

/** A long path as its last two folders, so the line under a card stays short; the full path is its title. */
export function shortPath(text: string): string {
  if (text.length <= 36 || !text.includes('/')) return text;
  const parts = text.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : text;
}

/** What an item is, in a word, for its card's title. */
export function itemKindLabel(item: CanvasOtherItem): string {
  switch (item.kind) {
    case 'drone-group':
      return 'Drone group';
    case 'chat-group':
      return 'Chat group';
    case 'workspace':
      return 'Workspace';
    case 'worktree':
      return 'Worktree';
    case 'file':
      return item.directory ? 'Folder' : 'File';
  }
}

/**
 * A card for a group, workspace, file or worktree. It moves, selects and opens like the chat cards: the same actions,
 * by its node id. `detail` is the one line under it (a path, a repository, a count), shown as the chat cards show
 * their repository.
 */
export const CanvasItemCard = React.memo(function CanvasItemCard({
  nodeId,
  item,
  label,
  detail,
  selected,
  dragging,
  nodeWidth,
  nodeHeight,
  actions,
  nodeElementByDroneIdRef,
  rename,
}: {
  nodeId: string;
  item: CanvasOtherItem;
  label: string;
  detail: string;
  selected: boolean;
  dragging: boolean;
  nodeWidth: number;
  nodeHeight: number;
  actions: React.MutableRefObject<CanvasNodeActions>;
  nodeElementByDroneIdRef: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
  /** Renaming it in place (F2): the field's text, as on chat cards. */
  rename?: {
    draft: string;
    busy: boolean;
    inputRef: React.MutableRefObject<HTMLInputElement | null>;
    settledRef: React.MutableRefObject<boolean>;
  } | null;
}) {
  const enters = item.kind === 'drone-group' || item.kind === 'chat-group' || item.kind === 'workspace' || (item.kind === 'file' && item.directory);
  const opens = enters ? 'Double-click to go inside' : item.kind === 'file' ? 'Double-click to open it in the editor' : 'Double-click to show it in the Changes explorer';
  // A button would treat Space typed in the name field as a click on the card.
  const CardElement = (rename ? 'div' : 'button') as 'button';
  return (
    <CardElement
      type={rename ? undefined : 'button'}
      data-canvas-node="1"
      data-drone-id={nodeId}
      data-canvas-node-kind={item.kind}
      ref={(el) => {
        if (el) nodeElementByDroneIdRef.current[nodeId] = el;
        else delete nodeElementByDroneIdRef.current[nodeId];
      }}
      onMouseDown={(event) => actions.current.onNodeMouseDown(nodeId, event)}
      onClick={(event) => actions.current.onNodeClick(nodeId, event)}
      onDoubleClick={(event) => actions.current.onNodeDoubleClick(nodeId, event)}
      onMouseEnter={() => actions.current.hoverCard(nodeId)}
      onMouseLeave={() => actions.current.hoverCard(null)}
      aria-pressed={selected}
      title={`${itemKindLabel(item)}: ${label}${detail ? `\n${detail}` : ''}\n${opens}`}
      className={`dh-canvas-work group/canvas-node absolute flex items-center gap-1.5 overflow-visible rounded-[9px] border bg-[var(--panel)] text-left text-[var(--fg)] transition-[border-color,color] duration-100 ${
        selected || dragging
          ? 'border-[var(--act)]'
          : `${item.kind === 'file' || item.kind === 'workspace' ? 'border-[var(--border)]' : 'border-dashed border-[var(--border)]'} hover:border-[color-mix(in_srgb,var(--act)_45%,var(--border))]`
      }`}
      style={{ left: 0, top: 0, padding: '0.3125rem 0.5rem', width: nodeWidth, height: nodeHeight }}
    >
      <span className="flex flex-shrink-0 text-[var(--muted)]" data-canvas-item-icon={item.kind}><ItemIcon item={item} /></span>
      {rename ? (
        <input
          ref={rename.inputRef}
          value={rename.draft}
          disabled={rename.busy}
          aria-label={`New name for ${label}`}
          onChange={(event) => actions.current.setInlineRenameDraft(event.target.value)}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          // Clicking away keeps what was typed; only Escape discards it.
          onBlur={() => {
            if (rename.busy || rename.settledRef.current) return;
            rename.settledRef.current = true;
            void actions.current.submitInlineRename();
          }}
          onKeyDown={(event) => {
            if ((event.nativeEvent as any)?.isComposing) return;
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            rename.settledRef.current = true;
            if (event.key === 'Enter') void actions.current.submitInlineRename();
            else actions.current.cancelInlineRename();
            actions.current.focusViewportElement();
          }}
          className="block min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] font-semibold text-[var(--fg-secondary)] caret-[var(--accent)] outline-none"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{label}</span>
      )}
      {detail ? (
        <span
          className={`pointer-events-none absolute left-1/2 top-full mt-[3px] max-w-[300px] -translate-x-1/2 whitespace-nowrap ${selected ? '' : 'invisible group-hover/canvas-node:visible'}`}
          data-canvas-card-repo
        >
          <span className="inline-flex min-w-0 max-w-[260px] rounded-[4px] border border-[var(--border-subtle)] bg-[var(--panel-overlay)] px-1.5 py-[1px] text-9 font-mono text-[var(--muted-dim)]" title={detail}>
            <span className="truncate">{shortPath(detail)}</span>
          </span>
        </span>
      ) : null}
    </CardElement>
  );
});
