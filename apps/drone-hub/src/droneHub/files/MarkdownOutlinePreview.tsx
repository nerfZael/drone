import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeStatusIcons } from '@drone/assistant-markdown';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { parseMarkdownOutline, type MarkdownOutlineSection } from './markdown-outline';
import type { MarkdownPreviewAlignment } from './markdown-preview-alignment';

type MarkdownOutlinePreviewProps = {
  text: string;
  searchRequest?: number;
  onOpenLink?: (href: string) => boolean;
  /** Where an image the file names (`![](shot.png)`, beside it) loads from. */
  resolveImageSrc?: (src: string) => string | null;
  expansionCommand?: MarkdownOutlineExpansionCommand | null;
  targetLine?: number | null;
  targetNavigationSeq?: number;
  alignment?: MarkdownPreviewAlignment;
};

const HEADING_REMARK_PLUGINS = [remarkGfm];
const HEADING_REHYPE_PLUGINS = [rehypeStatusIcons];

function MarkdownHeadingParagraph({ children }: React.ComponentProps<'p'>) {
  return <>{children}</>;
}

function MarkdownHeadingAnchor({ children }: React.ComponentProps<'a'>) {
  return <span className="dh-markdown-outline__heading-link">{children}</span>;
}

const HEADING_MARKDOWN_COMPONENTS: NonNullable<
  React.ComponentProps<typeof ReactMarkdown>['components']
> = {
  p: MarkdownHeadingParagraph,
  a: MarkdownHeadingAnchor,
};

export type MarkdownOutlineExpansionCommand = {
  action: 'collapse' | 'expand';
  sequence: number;
};

function sectionPathForLine(
  sections: MarkdownOutlineSection[],
  targetLine: number,
): string[] {
  let bestHeadingLine = -1;
  let bestPath: string[] = [];
  const visit = (section: MarkdownOutlineSection, parentPath: string[]) => {
    const path = [...parentPath, section.id];
    if (section.headingStartLine <= targetLine && section.headingStartLine > bestHeadingLine) {
      bestHeadingLine = section.headingStartLine;
      bestPath = path;
    }
    section.children.forEach((child) => visit(child, path));
  };
  sections.forEach((section) => visit(section, []));
  return bestPath;
}

function previewElementForLine(root: HTMLElement, targetLine: number): HTMLElement | null {
  let best: { element: HTMLElement; distance: number; span: number } | null = null;
  const elements = root.querySelectorAll<HTMLElement>('[data-markdown-source-start]');
  for (const element of elements) {
    const start = Number(element.dataset.markdownSourceStart);
    const end = Number(element.dataset.markdownSourceEnd ?? start);
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    const distance =
      targetLine < start ? start - targetLine : targetLine > end ? targetLine - end : 0;
    const span = Math.max(0, end - start);
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && span <= best.span)
    ) {
      best = { element, distance, span };
    }
  }
  return best?.element ?? null;
}

function ExpandArrow() {
  return (
    <svg
      className="dh-markdown-outline__expand-arrow"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8h9" />
      <path d="m9 5 3 3-3 3" />
    </svg>
  );
}

function HeadingTitle({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={HEADING_REMARK_PLUGINS}
      rehypePlugins={HEADING_REHYPE_PLUGINS}
      skipHtml
      components={HEADING_MARKDOWN_COMPONENTS}
    >
      {text}
    </ReactMarkdown>
  );
}

function OutlineSection({
  section,
  expandedIds,
  onToggle,
  onOpenLink,
  resolveImageSrc,
  idPrefix,
  keepChildrenVisible = false,
}: {
  section: MarkdownOutlineSection;
  expandedIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onOpenLink?: (href: string) => boolean;
  resolveImageSrc?: (src: string) => string | null;
  idPrefix: string;
  keepChildrenVisible?: boolean;
}) {
  const expanded = expandedIds.has(section.id);
  const canToggle = Boolean(
    section.content || (section.children.length > 0 && !keepChildrenVisible),
  );
  const contentId = `${idPrefix}-${section.id}-content`;
  const headingTag = `h${Math.min(6, Math.max(1, section.level))}` as keyof React.JSX.IntrinsicElements;
  const heading = React.createElement(
    headingTag,
    {
      className: 'dh-markdown-outline__heading',
      'data-markdown-source-start': section.headingStartLine,
      'data-markdown-source-end': section.headingEndLine,
    },
    canToggle ? (
      <button
        type="button"
        className="dh-markdown-outline__heading-button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => onToggle(section.id)}
      >
        <span className="dh-markdown-outline__title">
          <HeadingTitle text={section.title} />
        </span>
        {!expanded ? <ExpandArrow /> : null}
      </button>
    ) : (
      <span className="dh-markdown-outline__title">
        <HeadingTitle text={section.title} />
      </span>
    ),
  );

  return (
    <section className="dh-markdown-outline__section">
      {heading}
      <div id={contentId} className="dh-markdown-outline__section-content">
        {expanded && section.content ? (
          <MarkdownMessage
            text={section.content}
            className="dh-markdown--agent dh-markdown--preserve-edge-margins"
            sourceLineOffset={section.contentStartLine - 1}
            onOpenLink={onOpenLink}
            resolveImageSrc={resolveImageSrc}
            preferOpenLinkBeforeModifiedClick
          />
        ) : null}
        {section.children.length > 0 && (expanded || keepChildrenVisible) ? (
          <div className="dh-markdown-outline__children">
            {section.children.map((child) => (
              <OutlineSection
                key={child.id}
                section={child}
                expandedIds={expandedIds}
                onToggle={onToggle}
                onOpenLink={onOpenLink}
                resolveImageSrc={resolveImageSrc}
                idPrefix={idPrefix}
              />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function MarkdownOutlinePreview({
  text,
  onOpenLink,
  resolveImageSrc,
  expansionCommand,
  targetLine: externalTargetLine,
  targetNavigationSeq: externalNavigationSeq = 0,
  searchRequest = 0,
  alignment = 'center',
}: MarkdownOutlinePreviewProps) {
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [matchIndex, setMatchIndex] = React.useState(0);
  const [searchNavigationSeq, setSearchNavigationSeq] = React.useState(0);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const matches = React.useMemo(() => {
    if (!query) return [];
    const needle = query.toLowerCase();
    return text.split('\n').flatMap((line, index) =>
      line.toLowerCase().includes(needle) ? [index + 1] : [],
    );
  }, [text, query]);
  const activeMatch = Math.min(matchIndex, Math.max(0, matches.length - 1));
  const targetLine = searchOpen && query ? matches[activeMatch] : externalTargetLine;
  const targetNavigationSeq = searchOpen ? searchNavigationSeq : externalNavigationSeq;
  const openSearch = () => {
    setSearchOpen(true);
    setSearchNavigationSeq((previous) => previous + 1);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
  };
  React.useEffect(() => {
    if (searchRequest > 0) openSearch();
  }, [searchRequest]);
  const navigateMatch = (direction: number) => {
    if (!matches.length) return;
    setMatchIndex((activeMatch + direction + matches.length) % matches.length);
    setSearchNavigationSeq((previous) => previous + 1);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    containerRef.current?.focus();
  };
  const idPrefix = React.useId();
  const previewRef = React.useRef<HTMLDivElement | null>(null);
  const highlightedElementRef = React.useRef<HTMLElement | null>(null);
  const highlightTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const outline = React.useMemo(() => parseMarkdownOutline(text), [text]);
  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(
    () => new Set(outline.sectionIds),
  );
  const previousSectionIdsRef = React.useRef(new Set(outline.sectionIds));
  const documentSection = React.useMemo(() => {
    const onlyRoot = outline.sections.length === 1 ? outline.sections[0] : null;
    return onlyRoot && onlyRoot.children.length > 0 ? onlyRoot : null;
  }, [outline.sections]);
  const collapsibleIds = outline.sectionIds;
  const targetSectionPath = React.useMemo(
    () =>
      targetLine && targetLine > 0
        ? sectionPathForLine(outline.sections, targetLine)
        : [],
    [outline.sections, targetLine],
  );

  React.useEffect(() => {
    const previousSectionIds = previousSectionIdsRef.current;
    setExpandedIds((previousExpandedIds) => {
      const next = new Set<string>();
      for (const id of outline.sectionIds) {
        if (!previousSectionIds.has(id) || previousExpandedIds.has(id)) next.add(id);
      }
      return next;
    });
    previousSectionIdsRef.current = new Set(outline.sectionIds);
  }, [outline.sectionIds]);

  React.useEffect(() => {
    if (!expansionCommand) return;
    setExpandedIds(
      expansionCommand.action === 'expand' ? new Set(collapsibleIds) : new Set(),
    );
  }, [expansionCommand?.sequence]);

  React.useEffect(() => {
    if (!targetLine || targetLine <= 0) return;
    if (targetSectionPath.length > 0) {
      setExpandedIds((previous) => {
        if (targetSectionPath.every((id) => previous.has(id))) return previous;
        const next = new Set(previous);
        targetSectionPath.forEach((id) => next.add(id));
        return next;
      });
    }

    const revealTimer = window.setTimeout(() => {
      const root = previewRef.current;
      if (!root) return;
      const target = previewElementForLine(root, targetLine);
      if (!target) return;
      highlightedElementRef.current?.classList.remove('dh-markdown-preview-target-line');
      if (highlightTimerRef.current != null) clearTimeout(highlightTimerRef.current);
      target.classList.remove('dh-markdown-preview-target-line');
      void target.offsetWidth;
      target.classList.add('dh-markdown-preview-target-line');
      highlightedElementRef.current = target;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      highlightTimerRef.current = setTimeout(() => {
        target.classList.remove('dh-markdown-preview-target-line');
        if (highlightedElementRef.current === target) highlightedElementRef.current = null;
        highlightTimerRef.current = null;
      }, 1_800);
    }, 0);

    return () => {
      clearTimeout(revealTimer);
      if (highlightTimerRef.current != null) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      highlightedElementRef.current?.classList.remove('dh-markdown-preview-target-line');
      highlightedElementRef.current = null;
    };
  }, [targetLine, targetNavigationSeq, targetSectionPath, text]);

  const toggleSection = React.useCallback((id: string) => {
    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const preview = outline.sections.length === 0 ? (
      <div
        ref={previewRef}
        data-preview-alignment={alignment}
        className="dh-markdown-preview-plain h-full w-full overflow-auto bg-[var(--editor-surface)] px-6 py-6"
      >
        <MarkdownMessage
          text={text}
          className="dh-markdown--agent dh-markdown--document"
          sourceLineOffset={outline.preambleStartLine - 1}
          onOpenLink={onOpenLink}
          resolveImageSrc={resolveImageSrc}
          preferOpenLinkBeforeModifiedClick
        />
      </div>
    ) : (
    <div ref={previewRef} data-preview-alignment={alignment} className="dh-markdown-outline">
      <div className="dh-markdown dh-markdown--agent dh-markdown--document dh-markdown-outline__document">
        {outline.preamble ? (
          <div className="dh-markdown-outline__preamble">
            <MarkdownMessage
              text={outline.preamble}
              className="dh-markdown--agent"
              sourceLineOffset={outline.preambleStartLine - 1}
              onOpenLink={onOpenLink}
              resolveImageSrc={resolveImageSrc}
              preferOpenLinkBeforeModifiedClick
            />
          </div>
        ) : null}
        <div className="dh-markdown-outline__tree">
          {outline.sections.map((section) => (
            <OutlineSection
              key={section.id}
              section={section}
              expandedIds={expandedIds}
              onToggle={toggleSection}
              onOpenLink={onOpenLink}
              resolveImageSrc={resolveImageSrc}
              idPrefix={idPrefix}
              keepChildrenVisible={section === documentSection}
            />
          ))}
        </div>
      </div>
    </div>
  );
  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="h-full min-h-0 flex flex-col outline-none"
      onMouseDown={(event) => {
        if (!(event.target as Element).closest('button, a, input, textarea, select')) {
          containerRef.current?.focus({ preventScroll: true });
        }
      }}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          event.stopPropagation();
          openSearch();
        } else if (searchOpen && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeSearch();
        }
      }}
    >
      {searchOpen ? (
        <div role="search" aria-label="Find in file" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--panel)] px-3 py-2 text-12">
          <input
            ref={searchInputRef}
            aria-label="Find in file"
            placeholder="Find in file"
            value={query}
            className="min-w-0 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--panel-alt)] px-2 py-1 text-[var(--fg)]"
            onChange={(event) => {
              setQuery(event.target.value);
              setMatchIndex(0);
              setSearchNavigationSeq((previous) => previous + 1);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                navigateMatch(event.shiftKey ? -1 : 1);
              }
            }}
          />
          <span role="status" className="text-[var(--muted)]">
            {query ? matches.length ? `${activeMatch + 1} of ${matches.length} matching lines` : 'No results' : ''}
          </span>
          <button type="button" aria-label="Previous match" disabled={!matches.length} onClick={() => navigateMatch(-1)}>↑</button>
          <button type="button" aria-label="Next match" disabled={!matches.length} onClick={() => navigateMatch(1)}>↓</button>
          <button type="button" aria-label="Close search" onClick={closeSearch}>×</button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">{preview}</div>
    </div>
  );
}
