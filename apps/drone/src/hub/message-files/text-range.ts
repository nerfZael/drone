/** Text handed to an agent is cut here, never given whole into its context. */
export const MESSAGE_FILE_TEXT_LIMIT = 200_000;

/**
 * A file's text for a reader: lines `startLine`–`endLine` (1-based, inclusive) when asked, cut at `limit` characters,
 * with a note saying what was left out and how to read the rest.
 */
export function textForReader(
  text: string,
  range: { startLine?: number; endLine?: number } = {},
  limit = MESSAGE_FILE_TEXT_LIMIT,
): { text: string; totalLines: number; note?: string } {
  const lines = text.split('\n');
  const totalLines = lines.length;
  const start = Math.max(1, Math.floor(range.startLine ?? 1));
  const end = Math.min(totalLines, Math.floor(range.endLine ?? totalLines));
  const ranged = range.startLine !== undefined || range.endLine !== undefined;
  const selected = ranged ? lines.slice(start - 1, Math.max(start - 1, end)).join('\n') : text;
  if (selected.length <= limit) {
    return { text: selected, totalLines, ...(ranged ? { note: `Lines ${start}–${Math.max(start, end)} of ${totalLines}.` } : {}) };
  }
  const cut = selected.slice(0, limit);
  const lastLine = (ranged ? start : 1) + cut.split('\n').length - 1;
  return {
    text: cut,
    totalLines,
    note: `Cut at ${limit} characters (through line ${lastLine} of ${totalLines}). Read on with startLine ${lastLine}.`,
  };
}
