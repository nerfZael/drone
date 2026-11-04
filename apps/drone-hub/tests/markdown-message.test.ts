import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { allocateFitTableColumnWidths } from '../../../packages/assistant-markdown/src/table-layout';
import {
  numericTableColumnIndexes,
  parsePlainTableNumber,
  stableSortTableRows,
} from '../../../packages/assistant-markdown/src/table-sort';
import { MarkdownMessage } from '../src/droneHub/chat/MarkdownMessage';
import { changeRequestImageResolver } from '../src/droneHub/changeRequests/change-request-api';

function renderMarkdown(
  text: string,
  options: Partial<React.ComponentProps<typeof MarkdownMessage>> = {},
): string {
  return renderToStaticMarkup(React.createElement(MarkdownMessage, { text, ...options }));
}

describe('MarkdownMessage', () => {
  test('keeps text-renderer identities stable across parent refreshes', () => {
    const markdownSource = readFileSync(
      new URL('../../../packages/assistant-markdown/src/MarkdownMessage.tsx', import.meta.url),
      'utf8',
    );
    const outlineSource = readFileSync(
      new URL('../src/droneHub/files/MarkdownOutlinePreview.tsx', import.meta.url),
      'utf8',
    );
    const editorSource = readFileSync(
      new URL('../src/droneHub/files/OpenedDroneFilePanel.tsx', import.meta.url),
      'utf8',
    );

    expect(markdownSource).toContain('components: STABLE_MARKDOWN_COMPONENTS');
    expect(markdownSource).not.toContain('components={{');
    expect(outlineSource).toContain('components={HEADING_MARKDOWN_COMPONENTS}');
    expect(outlineSource).not.toContain('components={{');
    expect(editorSource).toContain('const monacoOptions = React.useMemo');
    expect(editorSource).toContain('options={monacoOptions}');
    expect(editorSource).toContain('onChange={handleEditorChange}');
  });

  test('a message parsed once renders the same from the cache, link handling included', () => {
    const text = `# Title\n\nSee [the docs](https://example.com) and \`src/app.ts\`.\n\n| a | b |\n|---|---|\n| 1 | 2 |`;
    const plain = renderMarkdown(text);
    expect(renderMarkdown(text)).toBe(plain);
    // Link-aware rendering is cached apart from plain rendering.
    const linkAware = renderMarkdown(text, { onOpenLink: () => true });
    expect(renderMarkdown(text, { onOpenLink: () => true })).toBe(linkAware);
    expect(renderMarkdown(text)).toBe(plain);
    expect(plain).toContain('<h1');
    expect(plain).toContain('<table');
  });

  test('renders GFM lists and tables', () => {
    const html = renderMarkdown(['- alpha', '- beta', '', '| A | B |', '| - | - |', '| 1 | 2 |'].join('\n'));
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>alpha</li>');
    expect(html).toContain('dh-markdown-table-wrap');
    expect(html).toContain('dh-markdown-table--fit');
    expect(html).toContain('<table class="dh-markdown-table dh-markdown-table--fit">');
    expect(html).toContain('>Wrap<');
    expect(html).toContain('>Scroll<');
    expect(html).toContain('>Expand<');
    expect(html).toContain('aria-label="Reset table sort"');
    expect(html).toContain('<thead>');
  });

  test('only exposes sorting controls for wholly numeric table columns', () => {
    const html = renderMarkdown(
      [
        '| Name | Score | Change |',
        '| - | -: | -: |',
        '| Alpha | 10 | -2.5 |',
        '| Beta | 3 | 1e2 |',
      ].join('\n'),
    );

    expect(html).not.toContain('aria-label="Sort Name ascending"');
    expect(html).toContain('aria-label="Sort Score ascending"');
    expect(html).toContain('aria-label="Sort Change ascending"');
    expect(html.match(/class="dh-markdown-table-sort-button"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-sort=');
    expect(html).toContain('aria-label="Reset table sort" disabled=""');
  });

  test('keeps sortable header labels and indicators compact', () => {
    const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const contentRule = /\.dh-markdown-table-sort-content\s*\{([^}]*)\}/.exec(styles)?.[1];
    const buttonRule = /\.dh-markdown-table-sort-button\s*\{([^}]*)\}/.exec(styles)?.[1];

    expect(contentRule).toContain('display: flex');
    expect(contentRule).toContain('justify-content: center');
    expect(contentRule).toContain('gap: .2rem');
    expect(contentRule).not.toContain('justify-content: space-between');
    expect(contentRule).toMatch(/(?:^|\n)\s*width: 100%/);
    expect(buttonRule).toContain('min-height: 0');
  });

  test('centers sortable headers and left-aligns all body values', () => {
    const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const bodyCellRule =
      /\.dh-markdown table\.dh-markdown-table td\s*\{([^}]*)\}/.exec(styles)?.[1];

    expect(bodyCellRule).toContain('text-align: left !important');
  });

  test('keeps interactive header content outside the sort button', () => {
    const html = renderMarkdown(
      [
        '| [Score](https://example.com/scores) |',
        '| -: |',
        '| 10 |',
        '| 3 |',
      ].join('\n'),
    );
    const linkEnd = html.indexOf('</a>');
    const sortButton = html.indexOf(
      '<button type="button" class="dh-markdown-table-sort-button"',
      linkEnd,
    );
    const headerEnd = html.indexOf('</th>', linkEnd);

    expect(linkEnd).toBeGreaterThan(-1);
    expect(sortButton).toBeGreaterThan(linkEnd);
    expect(sortButton).toBeLessThan(headerEnd);
  });

  test('does not show a reset action on tables without sortable columns', () => {
    const html = renderMarkdown(
      ['| Name | State |', '| - | - |', '| Alpha | Ready |'].join('\n'),
    );
    expect(html).not.toContain('aria-label="Reset table sort"');
  });

  test('rejects mixed and empty columns and sorts numeric rows stably', () => {
    const rows = [
      ['Alpha', '10', '2'],
      ['Beta', '-2.5', '2'],
      ['Gamma', '1e2', ''],
    ];
    expect(numericTableColumnIndexes(rows, 3)).toEqual([1]);
    expect(parsePlainTableNumber('  +.5 ')).toBe(0.5);
    expect(parsePlainTableNumber('1,000')).toBeNull();
    expect(parsePlainTableNumber('Infinity')).toBeNull();

    const names = rows.map((row) => row[0]);
    expect(stableSortTableRows(names, rows, 1, 'ascending')).toEqual([
      'Beta',
      'Alpha',
      'Gamma',
    ]);
    expect(stableSortTableRows(names, rows, 2, 'descending')).toEqual(names);

    const tiedRows = [['First', '2'], ['Second', '2'], ['Third', '1']];
    expect(stableSortTableRows(tiedRows.map((row) => row[0]), tiedRows, 1, 'descending')).toEqual([
      'First',
      'Second',
      'Third',
    ]);

    const largeRows = [
      ['Larger', '9007199254740993'],
      ['Smaller', '9007199254740992'],
    ];
    expect(stableSortTableRows(largeRows.map((row) => row[0]), largeRows, 1, 'ascending')).toEqual([
      'Smaller',
      'Larger',
    ]);
  });

  test('defaults dense structured tables to wrap mode', () => {
    const html = renderMarkdown(
      [
        '| Name | Path | Sha | Status | Owner |',
        '| - | - | - | - | - |',
        '| alpha | src/features/auth/routes/index.tsx | 1234567890abcdef1234567890abcdef | ready | platform |',
      ].join('\n'),
    );
    expect(html).toContain('dh-markdown-table--fit');
  });

  test('uses content-aware column widths in wrap mode', () => {
    const html = renderMarkdown(
      [
        '| ID | Change | Why it helps | Controversy | Risk / tradeoff | Dependencies | My recommendation |',
        '| - | - | - | - | - | - | - |',
        '| A | Trigger an immediate registry refresh after the rename transaction | Removes the normal outbox delay and greatly reduces cases where the old name remains visible | Very low | Adds a redundant refresh; the outbox remains the reliable fallback | None | Do it |',
        '| D | Allow manual sidebar rename while a drone is starting or seeding | Directly fixes the reported inability to rename during container startup | Medium | Exposes a real race with an in-flight automatic rename unless C is included | C strongly recommended; A and B improve UX | Do it with C |',
      ].join('\n'),
    );

    expect(html).toContain('<colgroup>');
    const columnWidths = [...html.matchAll(/<col style="width:([\d.]+)%"\/>/g)].map(
      (match) => Number(match[1]),
    );
    expect(columnWidths).toHaveLength(7);
    expect(columnWidths[0]).toBeGreaterThan(3);
    expect(columnWidths.slice(1).every((width) => width > columnWidths[0])).toBe(true);
    expect(columnWidths[3]).toBeGreaterThan(columnWidths[0] * 2);
    expect(columnWidths[5]).toBeLessThan(columnWidths[1]);
    expect(columnWidths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 2);

    const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const tableRule =
      /\.dh-markdown table\.dh-markdown-table--fit\s*\{([^}]*)\}/.exec(styles)?.[1];
    const cellRule =
      /\.dh-markdown-table--fit th,\s*\.dh-markdown-table--fit td\s*\{([^}]*)\}/.exec(
        styles,
      )?.[1];
    expect(tableRule).toContain('table-layout: fixed');
    expect(cellRule).toContain('max-width: 0');
    expect(cellRule).toContain('overflow-wrap: anywhere');
  });

  test('keeps fitted column totals exact and preserves minima when space permits', () => {
    const equalMetrics = Array.from({ length: 6 }, () => ({
      preferredWeight: 10,
      minimumWidth: 40,
    }));
    const percentages = allocateFitTableColumnWidths(equalMetrics, null).map(Number.parseFloat);
    expect(percentages.reduce((sum, width) => sum + width, 0)).toBe(100);

    const metrics = [
      { preferredWeight: 5, minimumWidth: 36 },
      { preferredWeight: 30, minimumWidth: 100 },
    ];
    const roomyWidths = allocateFitTableColumnWidths(metrics, 400).map(Number.parseFloat);
    expect(roomyWidths.reduce((sum, width) => sum + width, 0)).toBe(400);
    expect(roomyWidths[0]).toBeGreaterThanOrEqual(36);
    expect(roomyWidths[1]).toBeGreaterThanOrEqual(100);

    const compressedWidths = allocateFitTableColumnWidths(metrics, 100).map(Number.parseFloat);
    expect(compressedWidths.reduce((sum, width) => sum + width, 0)).toBe(100);
  });

  test('renders callout blockquotes and strips marker text', () => {
    const html = renderMarkdown(['> [!WARNING]', '> Rotate credentials now'].join('\n'));
    expect(html).toContain('data-callout="warning"');
    expect(html).toContain('dh-markdown-callout-label');
    expect(html).toContain('Rotate credentials now');
    expect(html).not.toContain('[!WARNING]');
  });

  test('exposes the inner blockquote source to an optional copy action', () => {
    const html = renderMarkdown(['> Create a multi-shot prompt.', '>', '> Keep **all three** shots.'].join('\n'), {
      renderBlockCopyAction: (text) =>
        React.createElement('button', { 'data-copy-text': text }, 'Copy block'),
    });

    expect(html).toContain('dh-markdown-copyable-block group/markdown-block');
    expect(html).toContain(
      'data-copy-text="Create a multi-shot prompt.\n\nKeep **all three** shots."',
    );
    expect(html).toContain('>Copy block</button>');
  });

  test('converts single newlines to hard breaks', () => {
    const html = renderMarkdown(['line one', 'line two'].join('\n'));
    expect(html).toContain('<br');
  });

  test('renders inline code URLs as clickable links', () => {
    const html = renderMarkdown('Open `https://example.com/path?q=1` for docs.');
    expect(html).toContain('class="dh-inline-code-link"');
    expect(html).toContain('href="https://example.com/path?q=1"');
  });

  test('renders fenced code as a highlighted, copyable, horizontally scrollable card', () => {
    const html = renderMarkdown('```ts\nconst answer = 42;\n```');
    const copyActionSource = readFileSync(
      new URL('../src/droneHub/chat/ChatMessageCopyAction.tsx', import.meta.url),
      'utf8',
    );
    expect(html).toContain('class="dh-code-card group/code-block"');
    expect(html).toContain('class="dh-code-card__scroll"');
    expect(html).not.toContain('<pre><section');
    expect(html).toContain('title="Copy code"');
    expect(copyActionSource).toContain(
      'pointer-events-none absolute whitespace-nowrap rounded',
    );
    expect(html).not.toContain('dh-code-card__language');
    expect(html).not.toContain('&lt;/&gt;');
    expect(html).toContain('class="token keyword"');
    expect(html).toContain('class="token number"');
  });

  test('renders mermaid fences as diagrams instead of code cards', () => {
    const html = renderMarkdown('```mermaid\nflowchart LR\n  A --> B\n```');
    expect(html).toContain('class="dh-mermaid-card"');
    expect(html).toContain('aria-label="Mermaid diagram"');
    expect(html).toContain('Rendering diagram');
    expect(html).toContain('Maximize');
    expect(html).not.toContain('class="dh-code-card');
  });

  test('renders inline code file references as file buttons when a handler is provided', () => {
    const html = renderMarkdown('Inspect `src/main.ts:42`', {
      onOpenFileReference: () => {},
    });
    expect(html).toContain('class="dh-inline-code-file-link"');
    expect(html).toContain('title="Open src/main.ts:42"');
  });

  test('renders markdown file links with file-open labels when a handler is provided', () => {
    const html = renderMarkdown('[open file](src/main.ts:7)', {
      onOpenFileReference: () => {},
    });
    expect(html).toContain('href="src/main.ts:7"');
    expect(html).toContain('aria-label="Open file src/main.ts:7"');
    expect(html).not.toContain('target="_blank"');
  });

  test('routes bare and parent-directory markdown links through the workspace handler', () => {
    const html = renderMarkdown('[docs](docs) [parent](../docs/) [folder](my%20folder/)', {
      onOpenFileReference: () => {},
    });
    expect(html).toContain('aria-label="Open file docs"');
    expect(html).toContain('aria-label="Open file ../docs/"');
    expect(html).toContain('aria-label="Open file my folder/"');
    expect(html).not.toContain('target="_blank"');
  });

  test('renders normal external links with new-tab attributes', () => {
    const html = renderMarkdown('[docs](https://example.com/docs)');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
  });

  test('renders configured plain-text mentions without changing links or code', () => {
    const html = renderMarkdown('Ask Alpha Agent, not `Alpha Agent` or [Alpha Agent](https://example.com).', {
      textMentionLinks: [{ key: 'drone-1', label: 'Alpha Agent', title: 'Ctrl-click to open Alpha Agent' }],
      onOpenTextMention: () => {},
    });
    expect(html).toContain('class="dh-markdown-text-mention"');
    expect(html).toContain('title="Ctrl-click to open Alpha Agent"');
    expect(html).toContain('aria-label="Ctrl-click to open Alpha Agent"');
    expect(html).toContain('<code>Alpha Agent</code>');
    expect(html).toContain('<a href="https://example.com"');
  });

  test('finds mentions inside bold, italic and struck-out text', () => {
    const html = renderMarkdown('- **@worker-1:** cutting shots\n- *@worker-2* next\n- ~~@worker-1~~ dropped', {
      textMentionLinks: [
        { key: 'chat:1', label: '@worker-1' },
        { key: 'chat:2', label: '@worker-2' },
      ],
      onOpenTextMention: () => {},
    });
    expect(html.match(/class="dh-markdown-text-mention"/g)?.length).toBe(3);
    expect(html).toMatch(/<strong><[^>]*dh-markdown-text-mention[^>]*>@worker-1</);
    expect(html).toMatch(/<em><[^>]*dh-markdown-text-mention[^>]*>@worker-2</);
  });

  test('nests loose bullet lines directly under numbered items', () => {
    const html = renderMarkdown(
      [
        '1. `Source`',
        '- `none`',
        '- `host-current`',
        '- `host-local-ref`',
        '- `remote-ref`',
        '- `remote-default`',
      ].join('\n'),
    );
    expect(html).toContain('<ol>');
    expect(html).toContain('<ul>');
    expect(html).not.toContain('</ol><ul>');
    expect(html).toMatch(/<li>[\s\S]*Source[\s\S]*<ul>/);
  });
  test('ordered lists widen their gutter once markers reach two digits so the clipped body does not cut them', () => {
    const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const base = /\.dh-markdown ul,\s*\.dh-markdown ol\s*\{([^}]*)\}/.exec(styles)?.[1];
    const wide = /\.dh-markdown ol:has\(> li:nth-child\(10\)\),\s*\.dh-markdown ol\[start\]\s*\{([^}]*)\}/.exec(styles)?.[1];
    const wider = /\.dh-markdown ol:has\(> li:nth-child\(100\)\)\s*\{([^}]*)\}/.exec(styles)?.[1];
    expect(base).toContain('1.35rem');
    expect(wide).toContain('margin-left: 2rem');
    expect(wider).toContain('margin-left: 2.6rem');
    expect(/\.output-collapse\s*\{[^}]*overflow: hidden/.test(styles)).toBe(true);
  });

  test('relative images load from a change request revision; remote ones stay as written', () => {
    const html = renderMarkdown(
      '![shot](./docs/my%20shot.png)\n\n![remote](https://example.com/a.png)',
      { resolveImageSrc: changeRequestImageResolver(4, 2) },
    );
    expect(html).toContain('src="/api/change-requests/4/media?revision=2&amp;path=docs%2Fmy%20shot.png"');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(renderMarkdown('![shot](docs/a.png)')).toContain('src="docs/a.png"');
  });

  test('image syntax pointing at a video shows a player', () => {
    const html = renderMarkdown('![demo](docs/demo.mp4)\n\n![remote](https://example.com/clip.webm?x=1)', {
      resolveImageSrc: changeRequestImageResolver(4, 2),
    });
    expect(html).toContain('<video src="/api/change-requests/4/media?revision=2&amp;path=docs%2Fdemo.mp4" title="demo"');
    expect(html).toContain('<video src="https://example.com/clip.webm?x=1"');
    expect(html).not.toContain('<img');
  });
});
