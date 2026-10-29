import { beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';

let tokenizeCalls = 0;
let parsedChangeCount = 2;

function makeParsedFile(changeCount = 2) {
  const changes = Array.from({ length: changeCount }, (_, index) =>
    index % 2 === 0
      ? { type: 'delete', content: `-const value${index} = 1;`, lineNumber: 20 + index, isDelete: true }
      : { type: 'insert', content: `+const value${index} = 2;`, lineNumber: 20 + index, isInsert: true },
  );

  return {
    hunks: [
      {
        content: '@@ -20,1 +20,1 @@',
        oldStart: 20,
        newStart: 20,
        oldLines: 1,
        newLines: 1,
        changes,
      },
    ],
    oldEndingNewLine: true,
    newEndingNewLine: true,
    oldMode: '100644',
    newMode: '100644',
    oldRevision: '1111111',
    newRevision: '2222222',
    oldPath: 'src/example.ts',
    newPath: 'src/example.ts',
    type: 'modify',
  };
}

mock.module('react-diff-view', () => ({
  Decoration: ({ children }: { children: React.ReactNode }) => React.createElement('div', { 'data-decoration': 'true' }, children),
  Diff: ({
    children,
    hunks,
    tokens,
    widgets,
  }: {
    children: (hunks: ReturnType<typeof makeParsedFile>['hunks']) => React.ReactNode;
    hunks: ReturnType<typeof makeParsedFile>['hunks'];
    tokens: unknown;
    widgets?: Record<string, React.ReactNode>;
  }) =>
    React.createElement(
      'section',
      { 'data-tokenized': tokens ? 'yes' : 'no' },
      children(hunks),
      ...Object.entries(widgets ?? {}).map(([key, node]) => React.createElement('aside', { key, 'data-widget': key }, node)),
    ),
  Hunk: ({ hunk }: { hunk: ReturnType<typeof makeParsedFile>['hunks'][number] }) =>
    React.createElement('pre', { 'data-hunk': 'true' }, hunk.changes.map((change) => change.content).join('\n')),
  computeNewLineNumber: (change: { isDelete?: boolean; lineNumber: number }) => (change.isDelete ? -1 : change.lineNumber),
  computeOldLineNumber: (change: { isInsert?: boolean; lineNumber: number }) => (change.isInsert ? -1 : change.lineNumber),
  getChangeKey: (change: { type: string; lineNumber: number }) => `${change.type}-${change.lineNumber}`,
  expandFromRawCode: (hunks: ReturnType<typeof makeParsedFile>['hunks']) => hunks,
  getCollapsedLinesCountBetween: (previous: ReturnType<typeof makeParsedFile>['hunks'][number], next: ReturnType<typeof makeParsedFile>['hunks'][number]) =>
    Math.max(0, next.oldStart - (previous.oldStart + previous.oldLines)),
  markEdits: () => null,
  parseDiff: () => [makeParsedFile(parsedChangeCount)],
  tokenize: () => {
    tokenizeCalls += 1;
    return { highlighted: true };
  },
}));

const { DIFF_HIGHLIGHT_MAX_CHANGED_LINES, DIFF_HIGHLIGHT_MAX_RAW_CHARS, DiffBlock, loadDiffExpansionSourceLines } = await import(
  '../src/droneHub/changes/DiffBlock'
);

function renderDiffBlock(props: Partial<React.ComponentProps<typeof DiffBlock>> = {}) {
  return renderToStaticMarkup(
    React.createElement(DiffBlock, {
      state: { status: 'loaded', text: 'diff --git a/src/example.ts b/src/example.ts\n@@ -20,1 +20,1 @@\n-const value = 1;\n+const value = 2;' },
      filePath: 'src/example.ts',
      ...props,
    }),
  );
}

describe('DiffBlock', () => {
  beforeEach(() => {
    tokenizeCalls = 0;
    parsedChangeCount = 2;
  });

  test('normal highlighted diff still renders', () => {
    const html = renderDiffBlock();

    expect(html).toContain('data-tokenized="yes"');
    expect(html).toContain('+const value1 = 2;');
    expect(tokenizeCalls).toBe(1);
  });

  test('comment threads render under their line, or above the diff when no hunk shows it', () => {
    const html = renderDiffBlock({
      comments: {
        header: React.createElement('p', null, 'file header'),
        threads: [
          { key: 'shown', side: 'new', endLine: 21, node: React.createElement('p', null, 'thread on 21') },
          { key: 'hidden', side: 'new', endLine: 90, node: React.createElement('p', null, 'thread on 90') },
        ],
        draft: null,
        renderDraft: () => null,
        onStartComment: () => {},
      },
    });

    expect(html).toContain('file header');
    expect(html).toMatch(/data-widget="insert-21"><div class="dh-diff-comment-widget"><p>thread on 21/);
    expect(html).toMatch(/On lines outside the shown diff<\/div><p>thread on 90/);
  });

  test('very large diff renders without tokenization', () => {
    const html = renderDiffBlock({
      state: { status: 'loaded', text: 'x'.repeat(DIFF_HIGHLIGHT_MAX_RAW_CHARS + 1) },
    });

    expect(html).toContain('data-tokenized="no"');
    expect(html).toContain('+const value1 = 2;');
    expect(tokenizeCalls).toBe(0);
  });

  test('unchanged rerenders reuse highlighting but new diff text invalidates it', async () => {
    const dom = new Window({ url: 'http://localhost' });
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })) {
      originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    const host = dom.document.createElement('div');
    dom.document.body.append(host);
    const root = createRoot(host as unknown as HTMLElement);
    const render = (text: string, explicitEmptyRanges: boolean) => root.render(React.createElement(DiffBlock, {
      state: { status: 'loaded', text },
      filePath: 'src/example.ts',
      ...(explicitEmptyRanges ? { expansionRanges: [] } : {}),
    }));
    try {
      await act(async () => render('original diff', true));
      expect(tokenizeCalls).toBe(1);
      for (const explicitEmptyRanges of [true, true, false, false]) {
        await act(async () => render('original diff', explicitEmptyRanges));
      }
      expect(tokenizeCalls).toBe(1);
      await act(async () => render('updated diff', true));
      expect(tokenizeCalls).toBe(2);
      expect(host.querySelector('[data-tokenized="yes"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      dom.happyDOM.abort();
    }
  });

  test('diff above changed-line threshold renders without tokenization', () => {
    parsedChangeCount = DIFF_HIGHLIGHT_MAX_CHANGED_LINES + 1;

    const html = renderDiffBlock();

    expect(html).toContain('data-tokenized="no"');
    expect(tokenizeCalls).toBe(0);
  });

  test('context expansion still loads source on demand', async () => {
    let loadCalls = 0;
    const loadExpansionSource = async () => {
      loadCalls += 1;
      return 'line one\r\nline two\n';
    };

    const html = renderDiffBlock({
      expansionSourceId: 'src/example.ts:unstaged',
      loadExpansionSource,
      onAddExpansionRange: () => {},
    });

    expect(html).toContain('19 hidden lines');
    expect(html).toContain('Hidden lines');
    expect(loadCalls).toBe(0);

    await expect(loadDiffExpansionSourceLines(loadExpansionSource)).resolves.toEqual(['line one', 'line two']);
    expect(loadCalls).toBe(1);
  });
});
