import { requestJson } from '../http';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';

/** `change-request://42` → 42; anything else → null. */
export function changeRequestNumberFromLink(href: string): number | null {
  const match = /^change-request:\/\/(\d{1,9})$/i.exec(String(href ?? '').trim());
  return match ? Number(match[1]) : null;
}

/** Opens a change request link where its drone's requests show; false for any other link. */
export function openChangeRequestLink(href: string): boolean {
  const number = changeRequestNumberFromLink(href);
  if (number === null) return false;
  // Numbers are the Hub's; the request names its drone.
  void requestJson<{ request?: { droneId?: string } }>(`/api/change-requests/${number}`)
    .then((data) => {
      const droneId = String(data?.request?.droneId ?? '');
      if (droneId) requestOpenChangeRequest({ droneId, requestNumber: number });
    })
    .catch(() => undefined);
  return true;
}

/** Bare `CR #42` or `CR-42` in prose: not inside a word or a path. */
const REFERENCE = /(?<![\w/\-[#])CR(?: #|-|#)(\d{1,9})(?![\w\]])/g;

function linkifyProse(text: string): string {
  return text.replace(REFERENCE, (match, number: string, offset: number, whole: string) => {
    if (whole[offset - 1] === '[' && whole.slice(offset + match.length, offset + match.length + 2) === '](') return match;
    return `[${match}](change-request://${number})`;
  });
}

/** Turns bare change request references into links, leaving code blocks, inline code and existing links alone. */
export function linkifyChangeRequestReferences(text: string): string {
  if (!text || !text.includes('CR')) return text;
  const out: string[] = [];
  const fences = text.split(/(^```[\s\S]*?^```[^\n]*$)/m);
  for (const [index, part] of fences.entries()) {
    if (index % 2 === 1) {
      out.push(part);
      continue;
    }
    const pieces = part.split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\))/);
    out.push(pieces.map((piece, pieceIndex) => (pieceIndex % 2 === 1 ? piece : linkifyProse(piece))).join(''));
  }
  return out.join('');
}
