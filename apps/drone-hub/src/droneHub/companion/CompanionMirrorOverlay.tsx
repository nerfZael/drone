import React from 'react';
import type { CompanionMirrorCommand, CompanionMirrorSession } from '@drone/assistant-chat';
import { ChatMessageBody } from '../chat/ChatMessageBody';
import { CompanionProposalCard } from './CompanionProposalCard';
import { useCompanionMirror } from './CompanionMirrorContext';
import { useCompanionAutoApprove } from './use-companion-auto-approve';

const POSITION_KEY = 'drone.companionMirror.position';
const HIDDEN_KEY = 'drone.companionMirror.hidden';
const MARGIN = 8;
type Point = { left: number; top: number };

const sessionKey = (session: CompanionMirrorSession) => `${session.deviceId}:${session.sessionId}`;

function readJson<T>(key: string, fallback: T): T {
  try { return JSON.parse(window.localStorage.getItem(key) ?? '') as T; } catch { return fallback; }
}

function writeJson(key: string, value: unknown) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* Kept for this window only. */ }
}

/** Keeps a box of this size fully on screen. */
export function clampMirrorPosition(point: Point, width: number, height: number, viewport: { width: number; height: number }): Point {
  return {
    left: Math.round(Math.min(Math.max(MARGIN, point.left), Math.max(MARGIN, viewport.width - width - MARGIN))),
    top: Math.round(Math.min(Math.max(MARGIN, point.top), Math.max(MARGIN, viewport.height - height - MARGIN))),
  };
}

/**
 * A small chip per phone Companion session: status, the common voice actions, and a toggle
 * for the full controls. Drag it by its grip anywhere; the spot is remembered. Hiding lasts
 * for that phone session, unless a proposal starts waiting for approval.
 */
export function CompanionMirrorOverlay() {
  const mirror = useCompanionMirror();
  const dock = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState<Point | null>(() => {
    const saved = readJson<Partial<Point> | null>(POSITION_KEY, null);
    return typeof saved?.left === 'number' && typeof saved.top === 'number' ? { left: saved.left, top: saved.top } : null;
  });
  const [hidden, setHidden] = React.useState<string[]>(() => {
    const saved = readJson<unknown>(HIDDEN_KEY, []);
    return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [];
  });
  const sessions = mirror?.enabled ? mirror.sessions : [];
  const live = new Set(sessions.map(sessionKey));
  // Forget hidden sessions that have ended, so the list never grows.
  React.useEffect(() => {
    if (!mirror?.enabled || !mirror.connected) return;
    setHidden((current) => {
      const next = current.filter((key) => live.has(key));
      if (next.length !== current.length) writeJson(HIDDEN_KEY, next);
      return next.length === current.length ? current : next;
    });
  }, [mirror?.enabled, mirror?.connected, [...live].join('|')]);

  const keepOnScreen = React.useCallback(() => {
    const box = dock.current?.getBoundingClientRect();
    if (!box) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    setPosition((current) => {
      const next = clampMirrorPosition(current ?? { left: viewport.width - box.width - 16, top: 56 }, box.width, box.height, viewport);
      return current && next.left === current.left && next.top === current.top ? current : next;
    });
  }, []);
  React.useLayoutEffect(() => { if (sessions.length) keepOnScreen(); });
  React.useEffect(() => {
    window.addEventListener('resize', keepOnScreen);
    return () => window.removeEventListener('resize', keepOnScreen);
  }, [keepOnScreen]);

  const startDrag = (event: React.PointerEvent<HTMLElement>) => {
    const box = dock.current?.getBoundingClientRect();
    if (!box || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    const offset = { x: event.clientX - box.left, y: event.clientY - box.top };
    let last: Point | null = null;
    const move = (next: PointerEvent) => {
      last = clampMirrorPosition({ left: next.clientX - offset.x, top: next.clientY - offset.y }, box.width, box.height,
        { width: window.innerWidth, height: window.innerHeight });
      setPosition(last);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      if (last) writeJson(POSITION_KEY, last);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  const visible = sessions.filter((session) => !hidden.includes(sessionKey(session)) || session.proposal);
  if (!visible.length) return null;
  const openUp = (position?.top ?? 0) > window.innerHeight / 2;
  return <div ref={dock} data-companion-surface="true" className={`fixed z-[90] flex w-max max-w-[calc(100vw-1rem)] gap-2 ${openUp ? 'flex-col-reverse' : 'flex-col'}`}
    style={position ? { left: position.left, top: position.top } : { right: 16, top: 56 }}>
    {visible.map((session) => <RemoteSession key={sessionKey(session)} session={session} openUp={openUp} onDrag={startDrag}
      onHide={() => setHidden((current) => { const next = [...current, sessionKey(session)]; writeJson(HIDDEN_KEY, next); return next; })} />)}
  </div>;
}

function RemoteSession({ session, openUp, onDrag, onHide }: {
  session: CompanionMirrorSession;
  openUp: boolean;
  onDrag(event: React.PointerEvent<HTMLElement>): void;
  onHide(): void;
}) {
  const mirror = useCompanionMirror()!;
  const autoApprove = useCompanionAutoApprove();
  const [expanded, setExpanded] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState('');
  const sendingRef = React.useRef(false);
  const connected = mirror.connected && session.connected;
  const disabled = !connected || sending || session.pending;
  const act = async (action: CompanionMirrorCommand['action'], targetId?: string) => {
    if (disabled || sendingRef.current) return;
    sendingRef.current = true; setSending(true); setError('');
    try { await mirror.command(session, action, targetId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { sendingRef.current = false; setSending(false); }
  };
  const label = `${session.liveStatus === 'listening' ? 'Live' : session.liveStatus === 'paused' ? 'Paused' : 'Companion'} on ${session.deviceName}`;
  const tone = !connected ? 'var(--red)' : session.liveStatus === 'listening' ? 'var(--green)' : session.liveStatus === 'paused' ? 'var(--yellow)' : 'var(--muted)';
  const chipButton = 'rounded px-2 py-0.5 text-xs hover:bg-[var(--hover)] disabled:opacity-40 disabled:hover:bg-transparent';
  const chip = <div role="group" aria-label={label} className="flex items-center gap-1 self-end rounded-full border border-[var(--border)] bg-[var(--panel)] py-1 pl-1 pr-2 text-[var(--fg)] shadow-lg">
    <span aria-label="Move Companion mirror" title="Drag to move" onPointerDown={onDrag}
      className="cursor-grab select-none px-1 text-xs leading-none text-[var(--muted)] active:cursor-grabbing">⋮⋮</span>
    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: tone }} />
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}
      title={expanded ? 'Hide the controls' : 'Show all controls'} className="max-w-[16rem] truncate rounded px-1 text-xs font-medium hover:bg-[var(--hover)]">
      {label}{!connected ? ' · Disconnected' : session.proposal ? ' · Proposal waiting' : ''}
    </button>
    {session.voiceControls ? <>
      <button type="button" disabled={disabled || !['paused', 'listening', 'connecting'].includes(session.liveStatus)}
        onClick={() => void act(session.liveStatus === 'paused' ? 'resume' : 'pause')} className={chipButton}>
        {session.liveStatus === 'paused' ? 'Resume' : 'Pause'}
      </button>
      <button type="button" disabled={disabled || session.liveStatus === 'idle'} onClick={() => void act('end_voice')} className={chipButton}>End</button>
    </> : null}
    <button type="button" title="Hide until the next phone session; the phone conversation keeps running" aria-label="Hide Companion mirror"
      onClick={onHide} className="rounded px-1 text-xs text-[var(--muted)] hover:bg-[var(--hover)]">✕</button>
  </div>;
  if (!expanded) return <>{chip}{error ? <p role="alert" className="self-end rounded bg-[var(--panel)] px-2 py-1 text-xs text-[var(--red)] shadow-lg">{error}</p> : null}</>;
  return <div className={`flex gap-2 ${openUp ? 'flex-col-reverse' : 'flex-col'}`}>{chip}<aside aria-label={`${label} controls`}
    className="max-h-[min(36rem,calc(100vh-7rem))] w-[min(30rem,calc(100vw-2rem))] self-end overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--fg)] shadow-[var(--shadow-dialog)]">
    <div className="space-y-3 p-3">
      {!connected ? <p role="status" className="text-xs text-[var(--muted)]">Phone disconnected. Controls will return when it reconnects.</p> : null}
      {session.liveStatus === 'connecting' ? <p role="status" className="text-xs text-[var(--muted)]">Connecting voice…</p> : null}
      {session.voiceControls ? <div className="flex flex-wrap gap-2" aria-label="Phone voice controls">
        <button type="button" disabled={disabled || session.liveStatus !== 'listening'} onClick={() => void act(session.muted ? 'unmute' : 'mute')} className="rounded border px-2 py-1 text-xs disabled:opacity-40">{session.muted ? 'Unmute microphone' : 'Mute microphone'}</button>
        <button type="button" disabled={disabled || !['paused', 'listening', 'connecting'].includes(session.liveStatus)} onClick={() => void act(session.liveStatus === 'paused' ? 'resume' : 'pause')} className="rounded border px-2 py-1 text-xs disabled:opacity-40">{session.liveStatus === 'paused' ? 'Resume voice' : 'Pause voice'}</button>
        <button type="button" disabled={disabled || session.liveStatus === 'idle'} onClick={() => void act('end_voice')} className="rounded border px-2 py-1 text-xs disabled:opacity-40">End voice</button>
        <button type="button" disabled={disabled || session.status !== 'working'} onClick={() => void act('stop_turn')} className="rounded border px-2 py-1 text-xs disabled:opacity-40">Stop Companion turn</button>
        <p className="w-full text-xs text-[var(--muted)]">Pause releases the microphone; resume starts a new voice connection. End voice leaves backend work running. Stop Companion turn ends voice and cancels backend work.</p>
      </div> : null}
      {!session.voiceControls && ['starting', 'recording', 'transcribing'].includes(session.status) ? <p role="status" className="text-xs text-[var(--muted)]">
        {session.status === 'starting' ? 'Starting recording on phone…' : session.status === 'transcribing' ? 'Transcribing recording…' : session.recordingPaused ? 'Recording paused on phone' : 'Recording on phone…'}
      </p> : null}
      {session.status === 'working' ? <p role="status" className="text-xs text-[var(--muted)]">Companion is working…</p> : null}
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={autoApprove.enabled} disabled={!connected || autoApprove.loading || autoApprove.saving}
          onChange={() => void autoApprove.toggle()} /> Auto-approve proposals
      </label>
      <p className="text-xs text-[var(--muted)]">Shared by Companion sessions on this Hub. Applies when Companion requests proposal execution.</p>
      {error || mirror.error || autoApprove.error || session.error ? <p role="alert" className="text-xs text-[var(--red)]">{error || mirror.error || autoApprove.error || session.error}</p> : null}
      {session.reviewNotice ? <p role="status" className="text-xs text-[var(--muted)]">{session.reviewNotice}</p> : null}
      {session.screenMarkdown ? <section aria-label="Companion display" className="max-h-80 overflow-y-auto rounded border border-[var(--border-subtle)] p-2"><ChatMessageBody role="assistant" text={session.screenMarkdown} autoExpand /></section> : null}
      {session.subscriptions ? <details><summary className="cursor-pointer text-xs text-[var(--muted)]">Subscriptions ({session.subscriptions.length})</summary>
        {session.subscriptions.length ? <ul className="space-y-1 text-xs">{session.subscriptions.map(item => <li key={item.id}>{item.label} · {item.status}<p>{item.intent}</p></li>)}</ul> : <p className="text-xs text-[var(--muted)]">No active subscriptions.</p>}
      </details> : null}
      {session.activity?.length ? <details><summary className="cursor-pointer text-xs text-[var(--muted)]">Activity ({session.activity.length})</summary><ul className="space-y-1 text-xs">{session.activity.map(item => <li key={item.callId}>{item.label} · {item.status}{item.error ? ` · ${item.error}` : ''}</li>)}</ul></details> : null}
      {session.captions ? <details><summary className="cursor-pointer text-xs text-[var(--muted)]">Voice transcript</summary><div className="mt-2 max-h-52 overflow-y-auto whitespace-pre-wrap text-xs">{session.captions}</div></details> : null}
      {session.reply ? <div className="max-h-60 overflow-y-auto"><ChatMessageBody role="assistant" text={session.reply} autoExpand /></div> : null}
      {session.proposals?.length ? <nav aria-label="Pending proposals" className="flex flex-col gap-1">{session.proposals.map(item =>
        <button key={item.targetId} type="button" aria-pressed={item.targetId === session.selectedProposalId}
          disabled={disabled || session.proposalExecuting || item.targetId === session.selectedProposalId}
          onClick={() => void act('select_proposal', item.targetId)} className="rounded border border-[var(--border-subtle)] px-2 py-1 text-left text-xs disabled:opacity-60">
          {item.title} · {item.status}{item.targetId === session.selectedProposalId ? ' · Selected' : ''}
        </button>)}</nav> : null}
      {session.proposal ? <CompanionProposalCard proposal={session.proposal} defaultRepoPath={session.proposalDefaultRepoPath}
        execution={session.proposalExecution} executing={session.proposalExecuting} controlsDisabled={disabled}
        companionStatus={session.status} onExecute={() => void act('approve')} onDiscard={() => void act('discard')} />
        : <p className="text-xs text-[var(--muted)]">No proposal waiting for approval.</p>}
      {session.history?.length ? <details><summary className="cursor-pointer text-xs text-[var(--muted)]">Execution history ({session.history.length})</summary>
        <div className="space-y-3">{session.history.map((item, index) => <CompanionProposalCard key={index}
          proposal={item.proposal} execution={item.execution} defaultRepoPath={item.defaultRepoPath}
          executing={false} controlsDisabled companionStatus="completed" />)}</div>
      </details> : session.lastExecution ? <details><summary className="cursor-pointer text-xs text-[var(--muted)]">Latest execution · {session.lastExecution.execution.ok ? 'Applied' : 'Failed'}</summary>
        <CompanionProposalCard proposal={session.lastExecution.proposal} execution={session.lastExecution.execution}
          defaultRepoPath={session.lastExecution.defaultRepoPath} executing={false} controlsDisabled companionStatus="completed" />
      </details> : null}
    </div>
  </aside></div>;
}
