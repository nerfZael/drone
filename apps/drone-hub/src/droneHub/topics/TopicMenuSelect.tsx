import React from 'react';
import { UiActionMenu } from '../../ui';

function Chevron() {
  return (
    <svg viewBox="0 0 12 12" fill="none" className="h-3 w-3 shrink-0 text-[var(--muted-dim)]" aria-hidden="true">
      <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * A choice among a few values, in the app's own menu (opens in a portal, so tables and dialogs never clip it): the
 * Members table's cells and New agent's drone and repository.
 */
export function TopicMenuSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  quiet = false,
}: {
  /** For assistive technology: what is being chosen. */
  label: string;
  value: string;
  options: Array<{ value: string; label: string; hint?: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  /** Shown faint: the "nothing" choice of a table cell. */
  quiet?: boolean;
}) {
  const current = options.find((option) => option.value === value);
  return (
    <UiActionMenu
      label={label}
      disabled={disabled}
      size="small"
      align="start"
      className={className}
      triggerContent={(
        <span className={`flex min-w-0 items-center gap-1 text-12 ${quiet ? 'text-[var(--muted-dim)]' : 'text-[var(--fg-secondary)]'}`}>
          <span className="min-w-0 truncate">{current?.label ?? value}</span>
          <Chevron />
        </span>
      )}
      entries={options.map((option) => ({
        id: option.value,
        label: option.label,
        ...(option.hint ? { meta: option.hint } : {}),
        checked: option.value === value,
        selectionRole: 'radio' as const,
      }))}
      onSelect={(next) => {
        if (next !== value) onChange(next);
      }}
    />
  );
}
