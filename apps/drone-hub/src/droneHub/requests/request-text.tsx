import React from 'react';

// Underscores only emphasise at word edges, as in CommonMark: my_var_name stays as written.
const INLINE_PATTERN =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?<!\w)__[^_\n]+__(?!\w))|(\*[^*\s][^*\n]*\*)|((?<!\w)_[^_\s][^_\n]*_(?!\w))/g;

/**
 * One line of inline Markdown, such as a request title: code spans, bold and italics.
 * Anything else stays as written, so a title never turns into blocks or links.
 */
export function InlineMarkdown({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    const token = match[0];
    const key = `${index}:${token}`;
    if (match[1]) {
      parts.push(
        <code
          key={key}
          className="rounded-[var(--radius-small)] bg-[var(--surface-strong)] px-1 py-px font-mono text-[0.88em] font-normal"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2] || match[3]) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** Markdown as one line of plain text, for previews of collapsed comments. */
export function plainMarkdownPreview(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
