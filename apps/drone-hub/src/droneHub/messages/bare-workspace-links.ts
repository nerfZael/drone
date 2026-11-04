/** A `workspace://` link written bare in prose, up to whitespace or a closing bracket. */
const BARE = /(^|[^<(\w/])(workspace:\/\/[^\s<>()[\]"'`]+)/g;

function linkifyProse(text: string): string {
  return text.replace(BARE, (_match, lead: string, raw: string) => {
    // A sentence's own punctuation after the link is not part of it.
    const link = raw.replace(/[.,;:!?]+$/, '');
    return `${lead}<${link}>${raw.slice(link.length)}`;
  });
}

/**
 * Makes bare `workspace://` links in prose clickable, as agents often write them (`<workspace://…>`, Markdown's own
 * autolink). Code blocks, inline code and links already written as links stay as they are.
 */
export function linkifyBareWorkspaceLinks(text: string): string {
  if (!text || !text.includes('workspace://')) return text;
  const out: string[] = [];
  const fences = text.split(/(^```[\s\S]*?^```[^\n]*$)/m);
  for (const [index, part] of fences.entries()) {
    if (index % 2 === 1) {
      out.push(part);
      continue;
    }
    const pieces = part.split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]*>)/);
    out.push(pieces.map((piece, pieceIndex) => (pieceIndex % 2 === 1 ? piece : linkifyProse(piece))).join(''));
  }
  return out.join('');
}
