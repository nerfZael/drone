import { openIssue } from './issues-ui-store';

/** `issue://12` → 12; anything else → null. */
export function issueNumberFromLink(href: string): number | null {
  const match = /^issue:\/\/(\d{1,9})$/i.exec(String(href ?? '').trim());
  return match ? Number(match[1]) : null;
}

/** Opens an issue link; false for any other link. */
export function openIssueLink(href: string): boolean {
  const number = issueNumberFromLink(href);
  if (number === null) return false;
  openIssue(number);
  return true;
}

/** Bare `I-12` in prose: not inside a word, a path, or a link's text or address. */
const REFERENCE = /(?<![\w/\-[#])I-(\d{1,9})(?![\w\]])/g;

function linkifyProse(text: string): string {
  return text.replace(REFERENCE, (match, number: string, offset: number, whole: string) => {
    // Already a link's text: [I-12](…).
    if (whole[offset - 1] === '[' && whole.slice(offset + match.length, offset + match.length + 2) === '](') return match;
    return `[${match}](issue://${number})`;
  });
}

/**
 * Turns bare issue references into links (`[I-12](issue://12)`), leaving code blocks, inline code and existing links
 * alone. Text without "I-" comes back as it is.
 */
export function linkifyIssueReferences(text: string): string {
  if (!text || !text.includes('I-')) return text;
  const out: string[] = [];
  // Fenced code blocks stay as they are.
  const fences = text.split(/(^```[\s\S]*?^```[^\n]*$)/m);
  for (const [index, part] of fences.entries()) {
    if (index % 2 === 1) {
      out.push(part);
      continue;
    }
    // Inline code and existing links stay as they are.
    const pieces = part.split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\))/);
    out.push(pieces.map((piece, pieceIndex) => (pieceIndex % 2 === 1 ? piece : linkifyProse(piece))).join(''));
  }
  return out.join('');
}
