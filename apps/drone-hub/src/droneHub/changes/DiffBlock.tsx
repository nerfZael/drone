import React from 'react';
import {
  Decoration,
  Diff,
  Hunk,
  computeNewLineNumber,
  computeOldLineNumber,
  expandFromRawCode,
  getChangeKey,
  getCollapsedLinesCountBetween,
  markEdits,
  parseDiff,
  tokenize,
} from 'react-diff-view';
import type { ChangeData, FileData, HunkData, HunkTokens, RenderGutter } from 'react-diff-view';
import 'react-diff-view/style/index.css';
import refractor from 'refractor';
import { diffLanguageForPath } from '../code-languages';
import type { DiffExpansionRange, DiffState, DiffViewType } from './types';

const GAP_STEP_SMALL = 10;
const GAP_STEP_MEDIUM = 20;
const EMPTY_EXPANSION_RANGES: DiffExpansionRange[] = [];
export const DIFF_HIGHLIGHT_MAX_RAW_CHARS = 200_000;
export const DIFF_HIGHLIGHT_MAX_CHANGED_LINES = 4_000;

type HiddenBlockKind = 'top' | 'middle' | 'bottom';

export type DiffCommentSide = 'new' | 'old';

/**
 * Inline comments for one file's diff. Threads and the draft render under the
 * last line they cover; the gutter's "+" starts a comment (shift-click extends
 * the draft to a range).
 */
export type DiffComments = {
  /** Shown above the diff: file-level threads and a "comment on file" action. */
  header?: React.ReactNode;
  threads: Array<{ key: string; side: DiffCommentSide; endLine: number; node: React.ReactNode }>;
  draft: { side: DiffCommentSide; startLine: number; endLine: number } | null;
  renderDraft: () => React.ReactNode;
  onStartComment: (target: { side: DiffCommentSide; line: number; extend: boolean }) => void;
};

/** The side and line a comment on this diff line refers to: removed lines are old, the rest new. */
function commentTarget(change: ChangeData): { side: DiffCommentSide; line: number } | null {
  if (change.type === 'delete') {
    const line = computeOldLineNumber(change);
    return line > 0 ? { side: 'old', line } : null;
  }
  const line = computeNewLineNumber(change);
  return line > 0 ? { side: 'new', line } : null;
}

/**
 * Widgets per rendered file, keyed by change, plus the threads whose lines no
 * shown hunk contains; those render above the diff so they don't vanish.
 */
function commentLayout(
  files: FileData[],
  comments: DiffComments,
): { widgets: Array<Record<string, React.ReactNode>>; unplaced: React.ReactNode[] } {
  const keyByTarget = files.map((file) => {
    const keys = new Map<string, string>();
    for (const hunk of file.hunks) {
      for (const change of hunk.changes) {
        const target = commentTarget(change);
        if (target) keys.set(`${target.side}:${target.line}`, getChangeKey(change));
      }
    }
    return keys;
  });
  const nodes = files.map(() => new Map<string, React.ReactNode[]>());
  const add = (side: DiffCommentSide, line: number, node: React.ReactNode): boolean => {
    const fileIndex = keyByTarget.findIndex((keys) => keys.has(`${side}:${line}`));
    if (fileIndex < 0) return false;
    const changeKey = keyByTarget[fileIndex].get(`${side}:${line}`)!;
    nodes[fileIndex].set(changeKey, [...(nodes[fileIndex].get(changeKey) ?? []), node]);
    return true;
  };
  const unplaced: React.ReactNode[] = [];
  for (const thread of comments.threads) {
    const node = <React.Fragment key={thread.key}>{thread.node}</React.Fragment>;
    if (!add(thread.side, thread.endLine, node)) unplaced.push(node);
  }
  if (comments.draft) {
    add(comments.draft.side, comments.draft.endLine, <React.Fragment key="draft">{comments.renderDraft()}</React.Fragment>);
  }
  return {
    widgets: nodes.map((byKey) =>
      Object.fromEntries(
        [...byKey].map(([changeKey, list]) => [changeKey, <div className="dh-diff-comment-widget">{list}</div>]),
      ),
    ),
    unplaced,
  };
}

type HiddenBlockAction = {
  key: string;
  label: string;
  title: string;
  range: DiffExpansionRange | null;
  fallbackStart?: number;
};

function normalizeDiffFilePath(rawPath: string | null | undefined): string | null {
  const path = String(rawPath ?? '').trim();
  if (!path || path === '/dev/null') return null;
  if (path.startsWith('a/') || path.startsWith('b/')) return path.slice(2);
  return path;
}

function pathForParsedDiffFile(file: FileData, fallbackPath: string | null | undefined): string | null {
  return normalizeDiffFilePath(file.newPath) ?? normalizeDiffFilePath(file.oldPath) ?? normalizeDiffFilePath(fallbackPath);
}

function fileRenderKey(file: FileData, index: number): string {
  return `${file.oldPath ?? ''}\u0000${file.newPath ?? ''}\u0000${index}`;
}

function splitSourceLines(source: string): string[] {
  const normalized = source.replace(/\r\n/g, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  if (normalized.endsWith('\n')) lines.pop();
  return lines;
}

export async function loadDiffExpansionSourceLines(loadExpansionSource: () => Promise<string | null>): Promise<string[]> {
  const source = await loadExpansionSource();
  return typeof source === 'string' ? splitSourceLines(source) : [];
}

function tokenizeDiffFile(file: FileData, fallbackPath: string | null | undefined): HunkTokens | null {
  if (!Array.isArray(file.hunks) || file.hunks.length === 0) return null;
  const language = diffLanguageForPath(pathForParsedDiffFile(file, fallbackPath) ?? '');
  if (!language) return null;
  try {
    return tokenize(file.hunks, {
      highlight: true,
      refractor,
      language,
      enhancers: [markEdits(file.hunks)],
    });
  } catch {
    return null;
  }
}

export function changedLineCountForDiffFiles(files: FileData[]): number {
  return files.reduce((fileTotal, file) => {
    if (!Array.isArray(file.hunks)) return fileTotal;
    return (
      fileTotal +
      file.hunks.reduce((hunkTotal, hunk) => {
        if (!Array.isArray(hunk.changes)) return hunkTotal;
        return hunkTotal + hunk.changes.filter((change) => change.type === 'insert' || change.type === 'delete').length;
      }, 0)
    );
  }, 0);
}

export function shouldHighlightDiff(rawText: string, files: FileData[]): boolean {
  return rawText.length <= DIFF_HIGHLIGHT_MAX_RAW_CHARS && changedLineCountForDiffFiles(files) <= DIFF_HIGHLIGHT_MAX_CHANGED_LINES;
}

function dedupeHiddenBlockActions(actions: HiddenBlockAction[]): HiddenBlockAction[] {
  const seen = new Set<string>();
  const output: HiddenBlockAction[] = [];
  for (const action of actions) {
    const key = action.range ? `${action.range.start}:${action.range.end}` : `fallback:${action.fallbackStart ?? action.key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(action);
  }
  return output;
}

function buildHiddenBlockActions(kind: HiddenBlockKind, start: number, end: number): HiddenBlockAction[] {
  const hiddenLines = Math.max(0, end - start);
  if (hiddenLines <= 0) return [];

  const actions: HiddenBlockAction[] = [];
  const push = (key: string, label: string, range: DiffExpansionRange, title: string) => {
    if (range.end <= range.start) return;
    actions.push({ key, label, range, title });
  };

  if (kind === 'top') {
    if (hiddenLines > GAP_STEP_SMALL) {
      push(
        'near-10',
        '10',
        { start: Math.max(start, end - GAP_STEP_SMALL), end },
        'Expand 10 lines closest to this hunk',
      );
    }
    if (hiddenLines > GAP_STEP_MEDIUM) {
      push(
        'near-20',
        '20',
        { start: Math.max(start, end - GAP_STEP_MEDIUM), end },
        'Expand 20 lines closest to this hunk',
      );
    }
    push('all', 'All', { start, end }, 'Expand this entire hidden block');
    return dedupeHiddenBlockActions(actions);
  }

  if (kind === 'middle') {
    if (hiddenLines > GAP_STEP_SMALL) {
      push(
        'top-10',
        'Top 10',
        { start, end: Math.min(end, start + GAP_STEP_SMALL) },
        'Expand 10 lines from the top of this hidden block',
      );
      push(
        'bottom-10',
        'Bottom 10',
        { start: Math.max(start, end - GAP_STEP_SMALL), end },
        'Expand 10 lines from the bottom of this hidden block',
      );
    }
    push('all', 'All', { start, end }, 'Expand this entire hidden block');
    return dedupeHiddenBlockActions(actions);
  }

  if (hiddenLines > GAP_STEP_SMALL) {
    push(
      'next-10',
      '10',
      { start, end: Math.min(end, start + GAP_STEP_SMALL) },
      'Expand the next 10 hidden lines',
    );
  }
  if (hiddenLines > GAP_STEP_MEDIUM) {
    push(
      'next-20',
      '20',
      { start, end: Math.min(end, start + GAP_STEP_MEDIUM) },
      'Expand the next 20 hidden lines',
    );
  }
  push('all', 'All', { start, end }, 'Expand this entire hidden block');
  return dedupeHiddenBlockActions(actions);
}

function GapActionButton({
  label,
  title,
  disabled,
  onClick,
}: {
  label: string;
  title: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-[18px] items-center justify-center rounded-[3px] border border-transparent bg-transparent px-1.5 text-8 font-[var(--weight-semibold)] tracking-wide text-[var(--muted)] transition-colors hover:border-[var(--border)] hover:bg-[var(--surface-strong)] hover:text-[var(--fg-secondary)] disabled:cursor-wait disabled:opacity-40"
      title={title}
    >
      {label}
    </button>
  );
}

function GapRow({
  hiddenLines,
  loading,
  actions,
  onAction,
}: {
  hiddenLines: number | null;
  loading: boolean;
  actions: HiddenBlockAction[];
  onAction: (action: HiddenBlockAction) => void;
}) {
  const hiddenLineLabel = hiddenLines === null ? 'Hidden lines' : `${hiddenLines} hidden line${hiddenLines === 1 ? '' : 's'}`;
  return (
    <div className="w-full flex items-center justify-between gap-2 px-2 py-0.5 text-9 text-[var(--muted)]">
      <div className="flex items-center gap-2 min-w-0">
        <span className="inline-flex items-center justify-center w-4 h-4 text-10 leading-none text-[var(--muted-dim)]">
          +
        </span>
        <span className="truncate text-[var(--muted-dim)]">{loading ? 'Expanding...' : hiddenLineLabel}</span>
      </div>
      <div className="inline-flex items-center gap-1 shrink-0">
        {actions.map((action) => (
          <GapActionButton
            key={action.key}
            label={action.label}
            title={action.title}
            disabled={loading}
            onClick={() => onAction(action)}
          />
        ))}
      </div>
    </div>
  );
}

function renderCommentableGutter(
  comments: DiffComments,
): RenderGutter {
  return (options) => {
    const target = commentTarget(options.change);
    const content = renderDiffGutter(options);
    // One button per diff line: on the new gutter, or the old gutter for removed lines.
    if (!target || target.side !== options.side) return content;
    const inDraft =
      comments.draft?.side === target.side &&
      target.line >= comments.draft.startLine &&
      target.line <= comments.draft.endLine;
    return (
      <span className={`dh-diff-comment-gutter${inDraft ? ' dh-diff-comment-gutter-selected' : ''}`}>
        <button
          type="button"
          className="dh-diff-comment-add"
          title="Comment on this line (shift-click to extend a comment to a range)"
          aria-label={`Comment on ${target.side === 'old' ? 'old ' : ''}line ${target.line}`}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            comments.onStartComment({ ...target, extend: event.shiftKey });
          }}
        >
          +
        </button>
        {content}
      </span>
    );
  };
}

const renderDiffGutter: RenderGutter = ({ change, side, renderDefault, wrapInAnchor }) => {
  const marker =
    change.type === 'insert' ? (side === 'new' ? '+' : '') : change.type === 'delete' ? (side === 'old' ? '-' : '') : '';
  const markerClassName =
    marker === '+' ? 'dh-diff-gutter-sign-insert' : marker === '-' ? 'dh-diff-gutter-sign-delete' : 'dh-diff-gutter-sign-neutral';
  return wrapInAnchor(
    <span className="dh-diff-gutter-content">
      {marker ? (
        <span className={`dh-diff-gutter-sign ${markerClassName}`} aria-hidden="true">
          {marker}
        </span>
      ) : null}
      <span className="dh-diff-gutter-line">{renderDefault()}</span>
    </span>,
  );
};

export function DiffBlock({
  state,
  filePath,
  viewType = 'unified',
  expansionSourceId,
  loadExpansionSource,
  expansionRanges = EMPTY_EXPANSION_RANGES,
  onAddExpansionRange,
  comments = null,
}: {
  state: DiffState | undefined;
  filePath?: string | null;
  viewType?: DiffViewType;
  expansionSourceId?: string | null;
  loadExpansionSource?: (() => Promise<string | null>) | null;
  expansionRanges?: DiffExpansionRange[];
  onAddExpansionRange?: ((range: DiffExpansionRange) => void) | null;
  comments?: DiffComments | null;
}) {
  const rawText = state?.status === 'loaded' ? state.text : '';
  const parsed = React.useMemo<FileData[]>(() => {
    if (!rawText) return [];
    try {
      return parseDiff(rawText);
    } catch {
      return [];
    }
  }, [rawText]);

  const [sourceLines, setSourceLines] = React.useState<string[] | null>(null);
  const [expandingActionKey, setExpandingActionKey] = React.useState<string | null>(null);
  const [expansionError, setExpansionError] = React.useState<string | null>(null);
  const sourceLoadRef = React.useRef<Promise<string[] | null> | null>(null);

  React.useEffect(() => {
    setSourceLines(null);
    setExpandingActionKey(null);
    setExpansionError(null);
    sourceLoadRef.current = null;
  }, [expansionSourceId, filePath, rawText]);

  const ensureSourceLines = React.useCallback(
    async (showError: boolean): Promise<string[] | null> => {
      if (sourceLines !== null) return sourceLines;
      if (!loadExpansionSource) return null;
      if (sourceLoadRef.current) return sourceLoadRef.current;

      const request = loadDiffExpansionSourceLines(loadExpansionSource)
        .then((next) => {
          setSourceLines(next);
          return next;
        })
        .catch((error: any) => {
          if (showError) {
            setExpansionError(error?.message ?? String(error));
          }
          return null;
        })
        .finally(() => {
          sourceLoadRef.current = null;
        });

      sourceLoadRef.current = request;
      return request;
    },
    [loadExpansionSource, sourceLines],
  );

  const renderedFiles = React.useMemo<FileData[]>(
    () => {
      // Preserve the parsed array while there is nothing to expand. A caller's
      // fresh empty array must not invalidate syntax highlighting for unchanged text.
      if (!sourceLines || expansionRanges.length === 0) return parsed;
      return parsed.map((file) => {
        const expandedHunks = expansionRanges.reduce(
          (hunks, range) => expandFromRawCode(hunks, sourceLines, range.start, range.end),
          file.hunks,
        );
        return { ...file, hunks: expandedHunks };
      });
    },
    [expansionRanges, parsed, sourceLines],
  );

  const highlightDiff = React.useMemo(() => shouldHighlightDiff(rawText, renderedFiles), [rawText, renderedFiles]);
  const gutter = React.useMemo(() => (comments ? renderCommentableGutter(comments) : renderDiffGutter), [comments]);
  const commentsLayout = React.useMemo(
    () => (comments ? commentLayout(renderedFiles, comments) : null),
    [comments, renderedFiles],
  );

  const tokensByFile = React.useMemo<Array<HunkTokens | null>>(() => {
    if (!highlightDiff) return renderedFiles.map(() => null);
    return renderedFiles.map((file) => tokenizeDiffFile(file, filePath ?? null));
  }, [highlightDiff, renderedFiles, filePath]);

  const hasRenderableHunks = React.useMemo(
    () => renderedFiles.some((file) => Array.isArray(file.hunks) && file.hunks.length > 0),
    [renderedFiles],
  );

  const expandHiddenBlock = React.useCallback(
    async ({
      action,
      actionKey,
    }: {
      action: HiddenBlockAction;
      actionKey: string;
    }) => {
      if (!onAddExpansionRange) return;
      setExpandingActionKey(actionKey);
      setExpansionError(null);
      try {
        const lines = await ensureSourceLines(true);
        if (!lines) return;
        const range =
          action.range ??
          (typeof action.fallbackStart === 'number' && lines.length >= action.fallbackStart
            ? { start: action.fallbackStart, end: lines.length + 1 }
            : null);
        if (!range || range.end <= range.start) return;
        onAddExpansionRange(range);
      } finally {
        setExpandingActionKey((prev) => (prev === actionKey ? null : prev));
      }
    },
    [ensureSourceLines, onAddExpansionRange],
  );

  const renderCollapsedDecoration = React.useCallback(
    ({
      file,
      fileKey,
      kind,
      previousHunk,
      nextHunk,
    }: {
      file: FileData;
      fileKey: string;
      kind: HiddenBlockKind;
      previousHunk?: HunkData | null;
      nextHunk?: HunkData | null;
    }): React.ReactElement | null => {
      if (kind === 'bottom' && file.type === 'add') return null;

      const start = kind === 'top' ? 1 : previousHunk ? previousHunk.oldStart + previousHunk.oldLines : 1;
      const end =
        kind === 'top'
          ? (nextHunk?.oldStart ?? 1)
          : kind === 'middle'
            ? (nextHunk?.oldStart ?? start)
            : sourceLines !== null
              ? sourceLines.length + 1
              : null;

      const hiddenLines =
        kind === 'top'
          ? Math.max(0, (nextHunk?.oldStart ?? 1) - 1)
          : kind === 'middle' && previousHunk && nextHunk
            ? Math.max(0, getCollapsedLinesCountBetween(previousHunk, nextHunk))
            : kind === 'bottom' && sourceLines !== null
              ? Math.max(0, sourceLines.length - start + 1)
              : null;

      if (kind !== 'bottom' && (hiddenLines === null || hiddenLines <= 0 || end === null || end <= start)) return null;
      if (kind === 'bottom' && sourceLines !== null && (hiddenLines === null || hiddenLines <= 0 || end === null || end <= start)) {
        return null;
      }

      const actions =
        kind === 'bottom' && sourceLines === null
          ? [{ key: `all-bottom:${start}`, label: 'All', range: null, title: 'Expand hidden lines below this hunk', fallbackStart: start }]
          : buildHiddenBlockActions(kind, start, end ?? start);
      if (actions.length === 0) return null;

      const actionKeyBase = `${fileKey}\u0000${kind}\u0000${start}\u0000${end ?? 'unknown'}`;
      const loading = expandingActionKey !== null && expandingActionKey.startsWith(actionKeyBase);
      return (
        <Decoration key={actionKeyBase}>
          <span className="inline-flex items-center justify-center w-full h-full text-[var(--muted-dim)]">+</span>
          <GapRow
            hiddenLines={hiddenLines}
            loading={loading}
            actions={actions}
            onAction={(action) => {
              void expandHiddenBlock({
                action,
                actionKey: `${actionKeyBase}\u0000${action.key}`,
              });
            }}
          />
        </Decoration>
      );
    },
    [expandHiddenBlock, expandingActionKey, sourceLines],
  );

  if (!state || state.status === 'loading') {
    return <div className="px-3 py-3 text-11 text-[var(--muted)]">Loading diff...</div>;
  }

  if (state.status === 'error') {
    return <div className="px-3 py-3 text-11 text-[var(--red)]">{state.error}</div>;
  }

  if (!state.text) {
    const emptyMessage =
      state.noTextReason === 'binary'
        ? 'No textual diff: this file is binary.'
        : state.noTextReason === 'truncated'
          ? 'No textual diff: GitHub truncated this file patch.'
          : state.noTextReason === 'empty'
            ? 'No textual diff: this file has no line-level changes.'
            : state.noTextReason === 'unavailable'
              ? 'No textual diff: GitHub did not provide a patch for this file.'
              : 'No diff output for this selection. The file may be empty, non-text, or no longer present.';
    return <div className="px-3 py-3 text-11 text-[var(--muted)]">{emptyMessage}</div>;
  }

  const binaryDiffPattern = /(^|\n)(Binary files .* differ|GIT binary patch)(\n|$)/;
  if (state.isBinary || binaryDiffPattern.test(rawText)) {
    return (
      <div>
        <div className="px-3 py-2 text-10 text-[var(--muted)] border-b border-[var(--border-subtle)]">
          Binary file diff.
        </div>
        <pre className="m-0 p-3 text-11 leading-5 text-[var(--fg-secondary)] whitespace-pre-wrap break-words">{rawText}</pre>
      </div>
    );
  }

  if (parsed.length === 0 || !hasRenderableHunks) {
    return <pre className="m-0 p-3 text-11 leading-5 text-[var(--fg-secondary)] whitespace-pre-wrap break-words">{rawText}</pre>;
  }

  return (
    <div className="rdv-wrapper">
      {comments?.header ?? null}
      {commentsLayout && commentsLayout.unplaced.length > 0 ? (
        <div className="grid gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
          <div className="text-10 text-[var(--muted)]">On lines outside the shown diff</div>
          {commentsLayout.unplaced}
        </div>
      ) : null}
      {expansionError ? (
        <div className="m-2 px-2 py-1 rounded border border-[var(--red-border)] bg-[var(--red-subtle)] text-10 text-[var(--red)]">
          {expansionError}
        </div>
      ) : null}
      {renderedFiles.map((file, fileIndex) => {
        const fileKey = fileRenderKey(file, fileIndex);
        const canExpand = Boolean(loadExpansionSource && onAddExpansionRange) && file.type !== 'add';
        return (
          <Diff
            key={fileKey}
            viewType={viewType}
            diffType={file.type}
            hunks={file.hunks}
            tokens={tokensByFile[fileIndex] ?? null}
            renderGutter={gutter}
            widgets={commentsLayout?.widgets[fileIndex]}
          >
            {(hunks) => {
              const elements: React.ReactElement[] = [];
              if (canExpand && hunks.length > 0) {
                const top = renderCollapsedDecoration({ file, fileKey, kind: 'top', nextHunk: hunks[0] });
                if (top) elements.push(top);
              }
              hunks.forEach((hunk, hunkIndex) => {
                elements.push(<Hunk key={`${fileKey}\u0000hunk\u0000${hunkIndex}`} hunk={hunk} />);
                const nextHunk = hunks[hunkIndex + 1] ?? null;
                if (canExpand && nextHunk) {
                  const middle = renderCollapsedDecoration({
                    file,
                    fileKey,
                    kind: 'middle',
                    previousHunk: hunk,
                    nextHunk,
                  });
                  if (middle) elements.push(middle);
                }
              });
              if (canExpand && hunks.length > 0) {
                const bottom = renderCollapsedDecoration({
                  file,
                  fileKey,
                  kind: 'bottom',
                  previousHunk: hunks[hunks.length - 1],
                });
                if (bottom) elements.push(bottom);
              }
              return elements;
            }}
          </Diff>
        );
      })}
      {state.truncated ? (
        <div className="m-2 px-2 py-1 rounded border border-[var(--yellow)]/30 bg-[var(--yellow-subtle)] text-10 text-[var(--yellow)]">
          Diff output is truncated.
        </div>
      ) : null}
    </div>
  );
}
