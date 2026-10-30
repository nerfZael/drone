import React from 'react';
import type { ChatMessageDeliveryMode } from './chat-send-shortcuts';
import type { LiveDictationStatus } from './LiveDictationContext';

function statusText(status: LiveDictationStatus): string {
  if (status === 'starting') return 'Live · connecting…';
  if (status === 'paused') return 'Live · paused';
  if (status === 'stopping') return 'Live · finishing…';
  if (status === 'error') return 'Live · stopped';
  return 'Live';
}

/** Shown in the composer live dictation writes into: what it is doing, when it sends, and how. */
export function LiveDictationComposerStatus({
  status,
  autoSendAt,
  deliveryMode,
  onDeliveryModeChange,
  deliveryShortcutLabel = null,
}: {
  status: LiveDictationStatus;
  autoSendAt: number | null;
  deliveryMode: ChatMessageDeliveryMode;
  onDeliveryModeChange(mode: ChatMessageDeliveryMode): void;
  deliveryShortcutLabel?: string | null;
}) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (autoSendAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [autoSendAt]);
  const secondsLeft =
    autoSendAt !== null && status === 'listening' ? Math.max(0, Math.ceil((autoSendAt - now) / 1_000)) : null;
  const nextMode: ChatMessageDeliveryMode = deliveryMode === 'queue' ? 'asap' : 'queue';
  return (
    <span data-live-dictation-status={status} className="flex min-w-0 items-center gap-[.4375rem] overflow-hidden">
      <span
        className={`h-[.4375rem] w-[.4375rem] flex-shrink-0 rounded-full ${
          status === 'error'
            ? 'bg-[var(--red)]'
            : status === 'paused'
              ? 'bg-[var(--yellow)]'
              : status === 'listening'
                ? 'bg-[var(--green)]'
                : 'bg-[var(--accent)]'
        }`}
        aria-hidden="true"
      />
      <span className="flex-shrink-0 text-[var(--accent)]" aria-live="polite">
        {statusText(status)}
      </span>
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
        // In a narrow composer the words give way; the seconds stay.
        <span
          title={`Sends in ${secondsLeft} s unless you speak`}
          className="flex min-w-0 items-baseline gap-1 text-compact font-normal tracking-normal text-[var(--chat-composer-fg)]"
        >
          <span className="min-w-0 truncate">sends in</span>
          <span className="flex-shrink-0 tabular-nums">{secondsLeft} s</span>
        </span>
      ) : null}
    </span>
  );
}
