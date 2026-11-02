import { expect, test } from 'bun:test';
import { formatClockTime, formatLongDay, formatShortDate } from '../src/droneHub/app/date-format';

test('shared formatters match the locale methods they replace', () => {
  const at = '2026-11-02T14:05:00Z';
  const date = new Date(at);
  expect(formatClockTime(at)).toBe(date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  expect(formatShortDate(at)).toBe(date.toLocaleDateString([], { month: 'short', day: 'numeric' }));
  expect(formatLongDay(at, new Date('2026-06-01T00:00:00Z'))).toBe(
    date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }),
  );
  expect(formatLongDay(at, new Date('2027-06-01T00:00:00Z'))).toBe(
    date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
  );
});

test('missing or invalid dates format as empty text', () => {
  expect(formatClockTime(undefined)).toBe('');
  expect(formatClockTime('')).toBe('');
  expect(formatClockTime('not a date')).toBe('');
  expect(formatLongDay(null)).toBe('');
});
