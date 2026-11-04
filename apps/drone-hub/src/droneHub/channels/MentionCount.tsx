import React from 'react';

/**
 * A count that wants you, drawn the way the sidebar draws its quiet counters: accent-coloured text, no badge.
 * Mentions of you read "@2"; `at={false}` for unread replies in your own direct messages.
 */
export function MentionCount({ count, title, at = true, className = '' }: { count: number; title?: string; at?: boolean; className?: string }) {
  const label = title ?? `${count} mention${count === 1 ? '' : 's'} of you`;
  return (
    <span className={`shrink-0 text-11 font-[var(--weight-medium)] tabular-nums leading-none text-[var(--accent)] ${className}`} title={label} role="img" aria-label={label}>
      {at ? '@' : ''}{count > 99 ? '99+' : count}
    </span>
  );
}
