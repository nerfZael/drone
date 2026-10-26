import React from 'react';
import { canvasPerf } from './canvas-perf';
import { UiSpinner } from '../../ui/components';
import type { DroneSummary } from '../types';
import { DroneRuntimeIcon } from '../app/DroneRuntimeIndicator';
import { WORKER_STATE_OF, type DetailedCard } from './detailed-card-model';
import { STATE_COLOR } from '../entity/EntityWork';
import { SIDE_CHAT_SQUARES_SHOWN } from './organized-board-layout';
import { SidebarItemStateIndicator } from '../overview/DroneCard';

export type DroneCanvasIndicatorState = {
  statusOk: boolean;
  statusError: string | null;
  statusChecking?: boolean;
  hubPhase?: DroneSummary['hubPhase'];
  hubMessage?: DroneSummary['hubMessage'];
  busy: boolean;
  unreadAgentMessage: boolean;
  lastAgentSnippet: string | null;
};

export type CanvasNodeActions = {
  onNodeMouseDown: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void;
  onNodeClick: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Double click: on the global board, opens the card's drone on its own board. F2 renames. */
  onNodeDoubleClick: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void;
  /** The pointer is over a card (an id) or left it (null): the steps panel follows it. */
  hoverCard: (id: string | null) => void;
  /** Opens a chat shown as a square on a card, as the main chat. */
  openSideChat: (id: string) => void;
  /** A square pressed on card `hostId`: dragged off, it comes out as a card; onto another card, it moves there. */
  startSquareDrag: (hostId: string, square: CanvasSideChatSquare, event: React.MouseEvent) => void;
  setInlineRenameDraft: (value: string) => void;
  submitInlineRename: () => Promise<void>;
  cancelInlineRename: () => void;
  focusViewportElement: () => void;
};

/** A side chat on its source's card, on the organized board. */
export type CanvasSideChatSquare = {
  nodeId: string;
  chatName: string;
  /** A chat folded into the card, or one of its side chats. */
  kind: 'chat' | 'side-chat';
  /** A side chat the composer shows: it moves to other cards, but is never a card itself. */
  composer: boolean;
  detail: DetailedCard;
  /** It is the chat open in the main chat. */
  open: boolean;
};

type CanvasNodeCardProps = {
  /** Positioned by its slot in CanvasCardsLayer, so moving a card does not render it. */
  nodeId: string;
  /** What the card says: state, what is going on, time and cost. */
  detail: DetailedCard;
  draftNode: boolean;
  droneNode: boolean;
  canvasDroneId: string | null;
  nodeDroneId: string | null;
  selected: boolean;
  dragging: boolean;
  inlineEditing: boolean;
  assignmentHoverTarget: boolean;
  assignmentHoverTargetCount: number;
  /** Cards dragged over it fold into it on release. */
  foldTarget?: boolean;
  isActiveSidebarChat: boolean;
  indicatorState: DroneCanvasIndicatorState | null;
  deleting: boolean;
  nodeWidth: number;
  nodeHeight: number;
  repoLabel: string;
  /** A chat shown without its drone's card says whose it is, before its repository. */
  ownerLabel?: string;
  /** The repository's full path, for the chip's title. */
  repoTitle?: string;
  repoBranch: string;
  primaryLabel: string;
  showCanvasLastMessagePreviews: boolean;
  inlineRenameDraft: string;
  inlineRenameBusy: boolean;
  runtime: string | undefined;
  actions: React.MutableRefObject<CanvasNodeActions>;
  nodeElementByDroneIdRef: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
  inlineRenameInputRef: React.MutableRefObject<HTMLInputElement | null>;
  inlineRenameSettledRef: React.MutableRefObject<boolean>;
  sideChatSquares?: readonly CanvasSideChatSquare[];
  /** The branch of the worktree the chat said it works in (set_current_worktree), shown on its edge. */
  worktreeBranch?: string | null;
};

export const CanvasNodeCard = React.memo(function CanvasNodeCard({
  nodeId,
  detail,
  draftNode,
  droneNode,
  canvasDroneId,
  nodeDroneId,
  selected,
  dragging,
  inlineEditing,
  assignmentHoverTarget,
  assignmentHoverTargetCount,
  foldTarget,
  isActiveSidebarChat,
  indicatorState,
  deleting,
  nodeWidth,
  nodeHeight,
  repoLabel,
  ownerLabel = '',
  repoTitle,
  repoBranch,
  primaryLabel,
  showCanvasLastMessagePreviews,
  inlineRenameDraft,
  inlineRenameBusy,
  runtime,
  actions,
  nodeElementByDroneIdRef,
  inlineRenameInputRef,
  inlineRenameSettledRef,
  sideChatSquares,
  worktreeBranch,
}: CanvasNodeCardProps) {
  const perfStart = canvasPerf.renderStart();
  React.useLayoutEffect(() => canvasPerf.renderEnd('card', perfStart));
  // A button would treat Space typed in the title field as a click on the card.
  const CardElement = (inlineEditing ? 'div' : 'button') as 'button';
  const lastAgentSnippet = indicatorState?.lastAgentSnippet ?? null;
  const deletingBadge = deleting ? (
    <span
      className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--red-border)] bg-[var(--panel-overlay)] px-1.5 py-[1px] text-8 font-[var(--weight-semibold)] uppercase tracking-[0.08em] text-[var(--red)]"
      style={{ fontFamily: 'var(--display)' }}
    >
      <UiSpinner size="small" label={null} inheritColor className="[&>span]:h-2.5 [&>span]:w-2.5" />
      Deleting
    </span>
  ) : null;
  // As in the sidebar, a new reply is flagged once the chat is idle, not while it works on.
  const unread = detail.unread && detail.icon === 'idle';
  // The green frame says drone; the icon says where it runs.
  // Detailed drone cards always say where they work; compact ones on hover, to keep the board clear.
  const repoChipVisibility = (droneNode && detail) || draftNode || selected ? '' : 'invisible group-hover/canvas-node:visible';
  const runtimeIcon = droneNode ? (
    <span
      className="flex h-3.5 w-3.5 flex-shrink-0 text-[var(--canvas-chat-owner)]"
      data-canvas-drone-runtime={runtime === 'host' ? 'host' : 'container'}
      title={runtime === 'host' ? 'Drone on the host' : 'Drone in a container'}
    >
      <DroneRuntimeIcon runtime={runtime === 'host' ? 'host' : 'container'} className="h-3.5 w-3.5" />
    </span>
  ) : null;
  return (
    <CardElement
      type={inlineEditing ? undefined : 'button'}
      data-canvas-node="1"
      data-drone-id={nodeId}
      data-canvas-node-kind={draftNode ? 'draft' : droneNode ? 'drone' : 'chat'}
      data-fleet-assignment-owner-id={!draftNode && nodeDroneId ? nodeDroneId : undefined}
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
      aria-busy={deleting || undefined}
      title={deleting ? 'Deleting…' : undefined}
      className={`dh-canvas-work work-card group/canvas-node absolute flex items-center overflow-visible rounded-[9px] border ${
        isActiveSidebarChat ? 'bg-[color-mix(in_srgb,var(--accent)_12%,var(--panel))]' : 'bg-[var(--panel)]'
      } text-left transition-[border-color,color] duration-100 ${
        // A finished chat reads quieter, brightening under the pointer. By colour, not opacity: an opacity change
        // runs on the GPU and lifts the card onto a layer of its own, drawn once and then stretched by a zoom.
        detail.state === 'done' && !detail.unread && !selected
          ? 'text-[color-mix(in_srgb,var(--fg)_72%,var(--panel))] hover:text-[var(--fg)]'
          : 'text-[var(--fg)]'
      } ${
        // Selected: only the border changes, to blue. The chat that is open keeps the lavender accent, as a tint and an
        // edge, so the two read apart when they are different cards and stack when they are the same.
        selected || dragging || inlineEditing
          ? 'border-[var(--act)]'
          : assignmentHoverTarget || foldTarget
            ? 'border-[var(--accent)]'
            : draftNode
              ? 'border-dashed border-[var(--user-border)] hover:border-[var(--muted)]'
              : detail.state === 'need'
                ? 'border-[color-mix(in_srgb,var(--orange)_55%,var(--border))]'
                : 'border-[var(--border)] hover:border-[color-mix(in_srgb,var(--act)_45%,var(--border))]'
      }`}
      style={{
        left: 0,
        top: 0,
        // Less on the left, where the state's icon has room of its own in its slot.
        padding: '0.3125rem 0.5rem 0.3125rem 0.375rem',
        width: nodeWidth,
        height: nodeHeight,
      }}
    >
      {/* The chat that is open: its left edge in the accent, following its rounded corners, over the card's tint. */}
      {isActiveSidebarChat ? (
        <span data-canvas-card-open="" className="pointer-events-none absolute -inset-px z-[2] rounded-[9px] shadow-[inset_3px_0_0_var(--accent)]" />
      ) : null}
      {/* The card says its state inside it; a deletion, which it does not know of, is said above it. */}
      {deletingBadge ? (
        <span className="pointer-events-none absolute right-0 bottom-full mb-1 z-[2]">{deletingBadge}</span>
      ) : null}
      {showCanvasLastMessagePreviews && lastAgentSnippet ? (
        <span
          className="pointer-events-none absolute left-0 bottom-full mb-[18px] z-[1] inline-flex max-w-[280px] rounded-[4px] border border-[var(--border-subtle)] bg-[var(--panel-overlay)] px-2 py-1 text-10 leading-[1.35] text-[var(--muted)]"
          title={lastAgentSnippet}
        >
          <span className="line-clamp-2 break-words whitespace-pre-wrap">{lastAgentSnippet}</span>
        </span>
      ) : null}
      {draftNode ? (
        <span className="pointer-events-none absolute -top-2 left-2 z-[2] inline-flex items-center rounded-[4px] border border-[var(--user-border)] bg-[var(--panel-overlay)] px-1.5 py-[1px] text-8 font-[var(--weight-semibold)] uppercase tracking-[0.08em] text-[var(--muted)]">
          Draft
        </span>
      ) : null}
      {repoLabel || ownerLabel || repoBranch || worktreeBranch ? (
        // One row centred under the card: at least as wide as the card, and wider when the two
        // chips need it, so the repository and the branch spread apart instead of overlapping.
        <span
          className="pointer-events-none absolute left-1/2 top-full mt-[3px] flex min-w-[calc(100%-1rem)] -translate-x-1/2 justify-between gap-1.5 whitespace-nowrap"
          data-canvas-card-repo
        >
          {repoLabel || ownerLabel ? (
            // The drone by name, then its repository behind a folder: a repository can share a drone's name.
            <span className={`${CANVAS_NODE_META_CHIP_CLASS} max-w-[260px] items-center gap-1 ${repoChipVisibility}`}
              title={[ownerLabel ? `Drone: ${ownerLabel}` : '', repoLabel ? `Repository: ${repoTitle || repoLabel}` : ''].filter(Boolean).join('\n')}
              data-canvas-card-owner={ownerLabel || undefined}>
              {ownerLabel ? <span className="min-w-0 truncate font-sans text-[var(--muted)]">{ownerLabel}</span> : null}
              {ownerLabel && repoLabel ? <span className="flex-shrink-0" aria-hidden="true">·</span> : null}
              {repoLabel ? (
                <>
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" className="h-2.5 w-2.5 flex-shrink-0" aria-label="Repository">
                    <path d="M1.75 12.25v-8c0-.55.45-1 1-1h3.1l1.4 1.5h5c.55 0 1 .45 1 1v6.5c0 .55-.45 1-1 1H2.75c-.55 0-1-.45-1-1z" />
                  </svg>
                  <span className="min-w-0 truncate">{repoLabel}</span>
                </>
              ) : null}
            </span>
          ) : <span />}
          {worktreeBranch ? (
            // The worktree the chat said it works in: always shown, in place of the drone's own branch.
            <span className={`${CANVAS_NODE_META_CHIP_CLASS} max-w-[200px] items-center gap-1 text-[var(--muted)]`}
              title={`Works in the worktree on ${worktreeBranch}`} data-canvas-card-worktree={worktreeBranch}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="h-2.5 w-2.5 flex-shrink-0" aria-hidden="true">
                <circle cx="4.5" cy="3.5" r="1.5" />
                <circle cx="4.5" cy="12.5" r="1.5" />
                <circle cx="11.5" cy="5.5" r="1.5" />
                <path d="M4.5 5v6M11.5 7c0 2.5-2 3-5.5 4" />
              </svg>
              <span className="truncate">{worktreeBranch}</span>
            </span>
          ) : repoBranch ? (
            <span className={`${CANVAS_NODE_META_CHIP_CLASS} max-w-[180px] ${repoChipVisibility}`} title={repoBranch}>
              <span className="truncate">{repoBranch}</span>
            </span>
          ) : null}
        </span>
      ) : null}
      {/* The title fades while the chat is being deleted; the Deleting badge above says why. */}
      <span className={`min-w-0 flex-1 ${deleting ? 'opacity-45' : ''} ${inlineEditing && droneNode ? 'flex items-center gap-1.5' : ''}`}>
        {inlineEditing && droneNode ? runtimeIcon : null}
        {inlineEditing ? (
          <input
            ref={inlineRenameInputRef}
            value={inlineRenameDraft}
            disabled={inlineRenameBusy}
            onChange={(event) => actions.current.setInlineRenameDraft(event.target.value)}
            onMouseDown={(event) => {
              event.stopPropagation();
            }}
            onDragStart={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
            }}
            onDoubleClick={(event) => {
              event.stopPropagation();
            }}
            // Clicking away keeps what was typed, as in a file explorer; only Escape discards it.
            onBlur={() => {
              if (inlineRenameBusy || inlineRenameSettledRef.current) return;
              inlineRenameSettledRef.current = true;
              void actions.current.submitInlineRename();
            }}
            onKeyDown={(event) => {
              if ((event.nativeEvent as any)?.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                inlineRenameSettledRef.current = true;
                void actions.current.submitInlineRename();
                // Canvas keys (Q, Delete, arrows) keep working once the field closes.
                actions.current.focusViewportElement();
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                inlineRenameSettledRef.current = true;
                actions.current.cancelInlineRename();
                actions.current.focusViewportElement();
              }
            }}
            // Looks like the title it replaces: the card's own border already says it is being edited.
            className={`block w-full min-w-0 border-0 bg-transparent p-0 text-12-5 font-[var(--weight-semibold)] leading-[inherit] text-[var(--fg-secondary)] caret-[var(--accent)] outline-none focus:outline-none focus-visible:outline-none ${droneNode ? '' : 'text-center'}`}
          />
        ) : assignmentHoverTarget ? (
          <span className="block">
            <span className="block truncate text-12-5 font-[var(--weight-semibold)] text-[var(--fg-secondary)]">
              Release to choose action
            </span>
            <span className="block truncate text-10 text-[var(--muted-dim)]">
              {assignmentHoverTargetCount} drone{assignmentHoverTargetCount === 1 ? '' : 's'} dropped into this chat
            </span>
          </span>
        ) : (
          <span className="grid min-w-0" data-canvas-detailed-card={detail.state}>
            <span className="flex min-w-0 items-center gap-1">
              {/* The sidebar's icon for the same state, in a slot kept whatever the state, so the name never shifts:
                  working, queued, waiting for an answer, failed; idle, a green dot for a new reply or a hollow
                  circle once it is read. A drone whose chats show their own states has no slot. */}
              {detail.showState ? (
                <span className="inline-flex w-3 flex-shrink-0 justify-center" title={unread ? `${detail.label} · new reply` : detail.label}
                  data-canvas-card-state={unread ? 'unread' : detail.icon}>
                  <SidebarItemStateIndicator state={detail.icon} unread={unread} showReadyAnchor />
                </span>
              ) : null}
              {runtimeIcon}
              <span className="min-w-0 truncate text-[13px] font-semibold" title={`${primaryLabel}\n${detail.text}`}>{primaryLabel}</span>
            </span>
          </span>
        )}
      </span>
      {sideChatSquares?.length && !inlineEditing ? <SideChatSquares nodeId={nodeId} squares={sideChatSquares} actions={actions} /> : null}
    </CardElement>
  );
});

const stopCardEvent = (event: React.SyntheticEvent) => event.stopPropagation();

/** Like the Entity's worker squares: one per side chat, coloured by its state; a click opens it as the main chat. */
function SideChatSquares({ nodeId, squares, actions }: {
  nodeId: string;
  squares: readonly CanvasSideChatSquare[];
  actions: React.MutableRefObject<CanvasNodeActions>;
}) {
  const shown = squares.slice(0, SIDE_CHAT_SQUARES_SHOWN);
  const more = squares.length - shown.length;
  return (
    <span className="ml-2 flex flex-shrink-0 items-center gap-[3px]" data-canvas-side-chat-squares="">
      {shown.map((square) => {
        const { detail } = square;
        const unread = detail.unread && detail.icon === 'idle';
        const color = STATE_COLOR[WORKER_STATE_OF[detail.state]];
        // Never worked yet: an outline, as the Entity draws a queued worker. Read and done: quieter.
        const style: React.CSSProperties = detail.state === 'idle' && !unread
          ? { boxShadow: 'inset 0 0 0 1px var(--muted)' }
          : { background: unread ? STATE_COLOR.done : color, opacity: unread ? 1 : detail.state === 'done' ? 0.45 : 0.85 };
        const label = `${square.chatName} · ${unread ? 'new reply' : detail.label}`;
        const what = square.kind === 'chat' ? 'chat' : 'side chat';
        const drag = square.composer
          ? 'Drag onto another card to move it there'
          : 'Drag it off to show it as a card, or onto another card to move it there';
        return (
          <span
            key={square.nodeId}
            role="button"
            aria-label={`Open ${what} ${label}`}
            title={`${label}\nClick to open it. ${drag}; Shift+drag takes them all`}
            data-canvas-side-chat-square={square.chatName}
            data-state={unread ? 'unread' : detail.state}
            className={`h-2.5 w-2.5 flex-shrink-0 cursor-pointer rounded-[2px] ${
              square.open ? 'outline outline-2 outline-offset-1 outline-[var(--fg)]' : 'hover:outline hover:outline-2 hover:outline-offset-1 hover:outline-[var(--fg)]'
            }`}
            style={style}
            data-canvas-square-kind={square.kind}
            onMouseDown={(event) => {
              event.stopPropagation();
              actions.current.startSquareDrag(nodeId, square, event);
            }}
            onDoubleClick={stopCardEvent}
            onMouseEnter={() => actions.current.hoverCard(square.nodeId)}
            onMouseLeave={() => actions.current.hoverCard(nodeId)}
            onClick={(event) => {
              event.stopPropagation();
              actions.current.openSideChat(square.nodeId);
            }}
          />
        );
      })}
      {more > 0 ? (
        <span className="ml-1 w-5 flex-shrink-0 font-mono text-10 text-[var(--muted)]" title={squares.slice(SIDE_CHAT_SQUARES_SHOWN).map((square) => square.chatName).join('\n')}>
          +{more}
        </span>
      ) : null}
    </span>
  );
}

const CANVAS_NODE_META_CHIP_CLASS =
  'inline-flex min-w-0 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--panel-overlay)] px-1.5 py-[1px] text-9 font-mono text-[var(--muted-dim)]';
