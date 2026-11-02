/**
 * Shared date formatters. `toLocaleTimeString([], options)` builds a new Intl.DateTimeFormat on
 * every call, which is slow; per-message timestamps in long lists (channels, chat messages) spent
 * hundreds of milliseconds there on each re-render. These are built once and reused.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let existing = formatters.get(key);
  if (!existing) {
    existing = new Intl.DateTimeFormat(undefined, options);
    formatters.set(key, existing);
  }
  return existing;
}

function validDate(value: string | number | Date | null | undefined): Date | null {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** "14:05" (or "2:05 PM"), as `toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })`. */
export function formatClockTime(value: string | number | Date | null | undefined): string {
  const date = validDate(value);
  return date ? formatter('clock', { hour: '2-digit', minute: '2-digit' }).format(date) : '';
}

/** "Nov 2", as `toLocaleDateString([], { month: 'short', day: 'numeric' })`. */
export function formatShortDate(value: string | number | Date | null | undefined): string {
  const date = validDate(value);
  return date ? formatter('short-date', { month: 'short', day: 'numeric' }).format(date) : '';
}

/** "Sunday, November 2" (with the year when it is not this year). */
export function formatLongDay(value: string | number | Date | null | undefined, now = new Date()): string {
  const date = validDate(value);
  if (!date) return '';
  return date.getFullYear() === now.getFullYear()
    ? formatter('long-day', { weekday: 'long', month: 'long', day: 'numeric' }).format(date)
    : formatter('long-day-year', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
}
