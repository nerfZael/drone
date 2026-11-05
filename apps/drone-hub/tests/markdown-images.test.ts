import { describe, expect, test } from 'bun:test';
import { resolveMarkdownPreviewImageSrc } from '../src/droneHub/files/markdown-preview-link-utils';
import { workspaceImageKey, workspaceImageKeys, workspaceImageMediaUrl } from '../src/droneHub/workspaces/workspace-link-images';
import type { BrowsableWorkspace } from '../src/droneHub/workspaces/workspaces-client';

const media = (id: string, path: string) => `/api/drones/${encodeURIComponent(id)}/fs/media?path=${encodeURIComponent(path)}`;

describe('images in a Markdown file preview', () => {
  test('a relative path loads from beside the file', () => {
    expect(resolveMarkdownPreviewImageSrc('host:chat-home-1', '/homes/c1/review/doc.md', '12-large.png')).toBe(media('host:chat-home-1', '/homes/c1/review/12-large.png'));
    expect(resolveMarkdownPreviewImageSrc('d1', '/work/docs/a.md', './shots/1.png')).toBe(media('d1', '/work/docs/shots/1.png'));
    expect(resolveMarkdownPreviewImageSrc('d1', '/work/docs/a.md', '../img/a%20b.png')).toBe(media('d1', '/work/img/a b.png'));
    expect(resolveMarkdownPreviewImageSrc('d1', '/work/docs/a.md', '/tmp/x.png')).toBe(media('d1', '/tmp/x.png'));
  });

  test('URLs load as written', () => {
    for (const src of ['https://example.com/a.png', 'data:image/png;base64,AA', 'workspace://w/a.png', '//cdn/a.png', '#x']) {
      expect(resolveMarkdownPreviewImageSrc('d1', '/work/a.md', src)).toBeNull();
    }
  });
});

describe('workspace-link images', () => {
  const workspaces: BrowsableWorkspace[] = [
    { id: 'host:chat-home-1', browseId: 'host:chat-home-1', name: 'Editor home', kind: 'folder', category: 'Chat homes', path: '/homes/c1' },
    { id: 'drone:d1', browseId: 'd1', name: 'Box', kind: 'drone', category: 'Container drones', droneId: 'd1' },
  ];

  test('finds image links in Markdown and HTML, not plain links', () => {
    const text = [
      '![a](workspace://host:chat-home-1/review/a.png)',
      '![b](<workspace://Editor%20home/review/b.png>)',
      '<img src="workspace://host:chat-home-1/c.png">',
      '[not an image](workspace://host:chat-home-1/d.png)',
    ].join('\n');
    expect(workspaceImageKeys(text)).toEqual([
      'workspace://host:chat-home-1/review/a.png',
      'workspace://Editor%20home/review/b.png',
      'workspace://host:chat-home-1/c.png',
    ]);
    expect(workspaceImageKey('workspace://host:chat-home-1/review/a.png#L3')).toBe('workspace://host:chat-home-1/review/a.png');
  });

  test('a folder serves from its root; a drone only an absolute path', () => {
    expect(workspaceImageMediaUrl('workspace://host:chat-home-1/review/a.png', workspaces)).toBe(media('host:chat-home-1', '/homes/c1/review/a.png'));
    expect(workspaceImageMediaUrl('workspace://Editor%20home/review/a.png', workspaces)).toBe(media('host:chat-home-1', '/homes/c1/review/a.png'));
    expect(workspaceImageMediaUrl('workspace://drone:d1//tmp/a.png', workspaces)).toBe(media('d1', '/tmp/a.png'));
    expect(workspaceImageMediaUrl('workspace://drone:d1/a.png', workspaces)).toBeNull();
    expect(workspaceImageMediaUrl('workspace://Nowhere/a.png', workspaces)).toBeNull();
  });
});

describe('the outline preview', () => {
  test('passes the resolver to every part of the document', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { MarkdownOutlinePreview } = await import('../src/droneHub/files/MarkdownOutlinePreview');
    const html = renderToStaticMarkup(React.createElement(MarkdownOutlinePreview, {
      text: '![top](a.png)\n\n# One\n\n![inside](b.png)\n',
      resolveImageSrc: (src: string) => `/m/${src}`,
    }));
    expect(html).toContain('src="/m/a.png"');
    expect(html).toContain('src="/m/b.png"');
  });
});
