import React from 'react';
import type { ChangeRequestCheckoutView } from '@drone/hub-model/change-requests';

import { UiMenuSelect, type UiMenuSelectEntry } from '../../ui/components';

const ORIGIN = 'origin';

/**
 * Picks a checkout of the repository: this machine's first (its main checkout on top), then the
 * drones'. Searchable, says when the list is still loading, and stays open when the window loses
 * focus, unlike a native select.
 */
export function ChangeRequestCheckoutPicker({
  value,
  onChange,
  checkouts,
  loading,
  error,
  includeOrigin = false,
  ariaLabel,
  disabled,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  checkouts: readonly ChangeRequestCheckoutView[];
  loading: boolean;
  error?: string | null;
  /** Offer origin as the first choice, for destinations. */
  includeOrigin?: boolean;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}) {
  const entries = React.useMemo(() => checkoutEntries(checkouts, includeOrigin), [checkouts, includeOrigin]);
  const selected = checkouts.find((checkout) => checkout.id === value);
  const selectedLabel =
    value === ORIGIN && includeOrigin
      ? 'origin'
      : selected
        ? checkoutText(selected)
        : value || (loading ? '' : 'Choose a checkout');
  // A value the list doesn't have yet (still loading, or gone) stays selectable as itself.
  const allEntries =
    value && value !== ORIGIN && !selected
      ? [{ value, label: value, searchText: value } as UiMenuSelectEntry, ...entries]
      : entries;
  return (
    <UiMenuSelect
      variant="form"
      value={value}
      onValueChange={onChange}
      entries={allEntries}
      disabled={disabled}
      searchable
      searchPlaceholder="Find a checkout or branch"
      emptySearchLabel={loading ? 'Loading checkouts…' : 'No matching checkout'}
      containerClassName={className}
      menuClassName="max-h-80 overflow-y-auto"
      header={
        loading ? (
          <span className="flex items-center gap-2 text-[var(--muted)]">
            <Spinner /> Loading checkouts… {checkouts.length > 0 ? 'Showing the last list.' : ''}
          </span>
        ) : error ? (
          <span className="text-[var(--red)]">Couldn't list checkouts: {error}</span>
        ) : undefined
      }
      triggerLabel={
        <span className="flex min-w-0 items-center gap-2" aria-label={ariaLabel}>
          <span className="min-w-0 truncate">{selectedLabel}</span>
          {loading ? (
            <span className="flex shrink-0 items-center gap-1 text-[var(--muted-dim)]">
              <Spinner />
              {checkouts.length === 0 ? 'Loading checkouts…' : null}
            </span>
          ) : null}
        </span>
      }
    />
  );
}

function checkoutText(checkout: ChangeRequestCheckoutView): string {
  return `${checkout.label}${checkout.branch ? ` · ${checkout.branch}` : ''}${checkout.available ? '' : ' (stopped)'}`;
}

function heading(key: string, text: string): UiMenuSelectEntry {
  return {
    // No query matches it, so headings drop out while searching.
    value: `\u0000${key === 'host' ? 1 : 2}`,
    label: text,
    disabled: true,
    searchText: '',
    className: 'cursor-default text-9 uppercase tracking-wide text-[var(--muted-dim)] opacity-100',
  };
}

function option(checkout: ChangeRequestCheckoutView): UiMenuSelectEntry {
  return {
    value: checkout.id,
    label: (
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate">{checkout.label}</span>
        {checkout.branch ? (
          <span className="shrink-0 font-mono text-10 text-[var(--muted-dim)]">{checkout.branch}</span>
        ) : null}
        {checkout.available ? null : <span className="shrink-0 text-[var(--muted-dim)]">stopped</span>}
      </span>
    ),
    searchText: `${checkout.label} ${checkout.branch ?? ''} ${checkout.checkout.path}`,
  };
}

function checkoutEntries(checkouts: readonly ChangeRequestCheckoutView[], includeOrigin: boolean): UiMenuSelectEntry[] {
  const host = checkouts
    .filter((checkout) => checkout.checkout.runtime === 'host')
    .sort((a, b) => Number(b.isMainCheckout) - Number(a.isMainCheckout) || a.label.localeCompare(b.label));
  const drones = checkouts
    .filter((checkout) => checkout.checkout.runtime !== 'host')
    .sort(
      (a, b) =>
        (a.droneName ?? '').localeCompare(b.droneName ?? '') ||
        Number(b.isMainCheckout) - Number(a.isMainCheckout) ||
        a.label.localeCompare(b.label),
    );
  return [
    ...(includeOrigin ? [{ value: ORIGIN, label: 'origin', searchText: 'origin remote' }] : []),
    ...(host.length > 0 ? [heading('host', 'This machine'), ...host.map(option)] : []),
    ...(drones.length > 0 ? [heading('drones', 'Drones'), ...drones.map(option)] : []),
  ];
}

function Spinner() {
  return (
    <svg viewBox="0 0 16 16" className="h-3 w-3 animate-spin" aria-hidden="true">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
