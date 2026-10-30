import React from 'react';
import type { ChatMessageDeliveryMode } from './chat-send-shortcuts';
import type { LiveDictationPendingSend, LiveDictationStatus } from './LiveDictationContext';

type RunningStatus = Exclude<LiveDictationStatus, 'idle' | 'error'>;

// One word each: the composer's toolbar is narrow on the canvas, and the dot's colour says the rest.
function statusText(status: RunningStatus): string {
  if (status === 'starting') return 'Connecting';
  if (status === 'paused') return 'Paused';
  if (status === 'stopping') return 'Finishing';
  return 'Live';
}

function statusTitle(status: RunningStatus): string {
  if (status === 'starting') return 'Live dictation is connecting';
  if (status === 'paused') return 'Live dictation is paused; nothing is sent to OpenAI';
  if (status === 'stopping') return 'Live dictation is finishing the last words';
  return 'Live dictation is listening';
}

/**
 * Shown in the composer live dictation writes into: what it is doing, when it sends, how, and what it left waiting
 * in other chats.
 */
export function LiveDictationComposerStatus({
  status,
  autoSendAt,
  deliveryMode,
  onDeliveryModeChange,
  deliveryShortcutLabel = null,
  pendingSends = [],
  onReturnToPendingSend,
}: {
  status: LiveDictationStatus;
  autoSendAt: number | null;
  deliveryMode: ChatMessageDeliveryMode;
  onDeliveryModeChange(mode: ChatMessageDeliveryMode): void;
  deliveryShortcutLabel?: string | null;
  /** Dictation left in other chats, about to be sent there. */
  pendingSends?: LiveDictationPendingSend[];
  onReturnToPendingSend?(id: number): void;
}) {
  const [now, setNow] = React.useState(() => Date.now());
  const counting = autoSendAt !== null || pendingSends.length > 0;
  React.useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [counting]);
  const running = status !== 'idle' && status !== 'error' ? status : null;
  const secondsLeft =
    autoSendAt !== null && running === 'listening' ? Math.max(0, Math.ceil((autoSendAt - now) / 1_000)) : null;
  const nextMode: ChatMessageDeliveryMode = deliveryMode === 'queue' ? 'asap' : 'queue';
  return (
    <span data-live-dictation-status={status} className="flex min-w-0 items-center gap-[.4375rem] overflow-hidden">
      {running ? (
        <>
          <span
            title={statusTitle(running)}
            className={`h-[.4375rem] w-[.4375rem] flex-shrink-0 rounded-full ${
              running === 'paused'
                ? 'bg-[var(--yellow)]'
                : running === 'listening'
                  ? 'bg-[var(--green)]'
                  : 'bg-[var(--accent)]'
            }`}
            aria-hidden="true"
          />
          {/* The label gives way first, and to a waiting send's chip entirely: the dot's colour still says the state. */}
          {pendingSends.length === 0 ? (
            <span title={statusTitle(running)} className="min-w-0 truncate text-[var(--accent)]" aria-live="polite">
              {statusText(running)}
            </span>
          ) : null}
          <button
            type="button"
            data-live-dictation-delivery={deliveryMode}
            aria-label={`Live dictation sends ${deliveryMode === 'queue' ? 'queued' : 'as soon as possible'}; switch to ${nextMode === 'queue' ? 'Queue' : 'ASAP'}`}
            title={`${
              deliveryMode === 'queue'
                ? 'Sends wait for the current reply to finish. Click to send ASAP instead.'
                : 'Sends go into the current reply as soon as possible. Click to queue instead.'
            }${deliveryShortcutLabel ? ` (${deliveryShortcutLabel})` : ''}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onDeliveryModeChange(nextMode)}
            className={`flex-shrink-0 rounded-[var(--chat-composer-control-radius)] border px-1.5 text-[.5625rem] font-semibold uppercase leading-4 tracking-[.03125rem] transition-opacity hover:opacity-70 ${
              deliveryMode === 'asap'
                ? 'border-[var(--yellow)] text-[var(--yellow)]'
                : 'border-[var(--chat-composer-control-border)] text-[var(--chat-composer-control-fg)]'
            }`}
          >
            {deliveryMode === 'queue' ? 'Queue' : 'ASAP'}
          </button>
          {secondsLeft !== null ? (
            <span
              title={`Sends in ${secondsLeft} s unless you speak`}
              className="flex-shrink-0 text-compact font-normal tabular-nums tracking-normal text-[var(--chat-composer-fg)]"
            >
              {secondsLeft}s
            </span>
          ) : null}
        </>
      ) : null}
      {pendingSends.map((pending) => {
        const seconds = Math.max(0, Math.ceil((pending.dueAt - now) / 1_000));
        const failed = pending.state === 'failed';
        // A failed one with nowhere to go back to can still be tried again.
        const clickable = pending.state !== 'sending' && (pending.canReturn || failed);
        const title = failed
          ? pending.canReturn
            ? `Could not send to ${pending.label}. Click to go back to it; its text comes back.`
            : `Could not send to ${pending.label}. Click to try again.`
          : pending.state === 'sending'
            ? `Sending to ${pending.label}…`
            : pending.canReturn
              ? `Sends to ${pending.label} in ${seconds} s. Click to go back to it; its text comes back instead of being sent.`
              : `Sends to ${pending.label} in ${seconds} s.`;
        return (
          <button
            key={pending.id}
            type="button"
            data-live-dictation-pending-send={pending.label}
            data-live-dictation-pending-state={pending.state}
            disabled={!clickable}
            title={title}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onReturnToPendingSend?.(pending.id)}
            className={`flex min-w-0 max-w-[9rem] items-center gap-1 rounded-[var(--chat-composer-control-radius)] border px-1.5 text-[.5625rem] font-medium leading-4 enabled:hover:opacity-70 disabled:cursor-default ${
              failed
                ? 'border-[var(--red)] text-[var(--red)]'
                : 'border-[var(--chat-composer-control-border)] text-[var(--chat-composer-control-fg)]'
            }`}
          >
            <span aria-hidden="true" className="flex-shrink-0">→</span>
            {/* "default (my-drone)" on the canvas: the chat's name is what tells chips apart; the title has the rest. */}
            <span className="min-w-0 truncate">{pending.label.replace(/\s*\([^)]*\)$/, '') || pending.label}</span>
            <span className="flex-shrink-0 tabular-nums">{failed ? '!' : pending.state === 'sending' ? '…' : `${seconds}s`}</span>
          </button>
        );
      })}
    </span>
  );
}
