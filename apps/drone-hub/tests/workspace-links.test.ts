import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownMessage } from '../src/droneHub/chat/MarkdownMessage';
import { ownWorkspaceOf, resolveWorkspaceLink, workspaceRoot, workspaceShownBy } from '../src/droneHub/workspaces/workspace-links';
import type { BrowsableWorkspace } from '../src/droneHub/workspaces/workspaces-client';
import type { DroneSummary } from '../src/droneHub/types';

const render = (text: string, withFiles = true) =>
  renderToStaticMarkup(React.createElement(MarkdownMessage, { text, ...(withFiles ? { onOpenFileReference: () => {} } : {}) }));

describe('workspace links in Markdown', () => {
  test('a link keeps its workspace:// href and opens as a file', () => {
    const html = render('See [the loop](workspace://Guides/gauntlet-loop.md#L40).');
    expect(html).toContain('href="workspace://Guides/gauntlet-loop.md#L40"');
    expect(html).toContain('title="Open Guides/gauntlet-loop.md:40"');
    expect(html).not.toContain('target="_blank"');
    expect(render('[art](workspace://Game%20Graphics/sprites/mech.png)')).toContain('title="Open Game Graphics/sprites/mech.png"');
  });

  test('inline code that is a workspace link opens too', () => {
    expect(render('`workspace://Guides/notes.md`')).toContain('aria-label="Open file Guides/notes.md"');
  });

  test('where only workspace links open (a channel), plain paths stay text', () => {
    const html = renderToStaticMarkup(React.createElement(MarkdownMessage, {
      text: '[notes](workspace://Guides/notes.md) and `src/app.ts:4` and `workspace://Guides/a.md`',
      onOpenFileReference: () => {},
      workspaceLinksOnly: true,
    }));
    expect(html).toContain('href="workspace://Guides/notes.md"');
    expect(html).toContain('aria-label="Open file Guides/a.md"');
    expect(html).not.toContain('aria-label="Open file src/app.ts');
  });

  test('other schemes are still made safe', () => {
    expect(render('[x](javascript:alert(1))')).not.toContain('javascript:');
  });

  test('every Markdown view opens workspace links as files, never as web links; plain paths open only where a view resolves them', () => {
    const bare = render('[the loop](workspace://Guides/gauntlet-loop.md) and `src/app.ts`', false);
    expect(bare).toContain('href="workspace://Guides/gauntlet-loop.md"');
    expect(bare).toContain('aria-label="Open file Guides/gauntlet-loop.md"');
    expect(bare).not.toContain('target="_blank"');
    expect(bare).not.toContain('aria-label="Open file src/app.ts"');
    // The editor's preview opens links itself.
    const preview = renderToStaticMarkup(React.createElement(MarkdownMessage, { text: '[the loop](workspace://Guides/a.md)', onOpenLink: () => true }));
    expect(preview).toContain('href="workspace://Guides/a.md"');
  });
});

describe('change request references', () => {
  test('CR #42 and CR-42 link to the request, not inside code or other links', () => {
    const html = render('See CR #42, CR-7 and `CR #9`, [CR #3](https://x.test) and ACR-5.');
    expect(html).toContain('href="change-request://42"');
    expect(html).toContain('href="change-request://7"');
    expect(html).not.toContain('change-request://9');
    expect(html).not.toContain('change-request://3');
    expect(html).not.toContain('change-request://5');
  });
});

describe('the workspace a link names and where it starts', () => {
  const workspaces: BrowsableWorkspace[] = [
    { id: 'host:guides', browseId: 'host:guides', name: 'Guides', kind: 'folder', category: 'Workspaces', path: '/home/me/hub/workspaces/Guides' },
    { id: 'host:local', browseId: 'host:local', name: 'local', kind: 'folder', category: 'Host drones', path: '/home/me/dev/local' },
    { id: 'drone:mech', browseId: 'mech', name: 'Mech', kind: 'drone', category: 'Container drones', droneId: 'mech' },
  ];
  const mech = { id: 'mech', name: 'Mech', runtime: 'container', repoAttached: true, repoPath: '/repo' } as DroneSummary;
  const local = { id: 'local', name: 'local', runtime: 'host', cwd: '/home/me/dev/local' } as DroneSummary;

  test('a drone is its container, or the folder a host drone works in', () => {
    expect(ownWorkspaceOf(mech, workspaces)?.id).toBe('drone:mech');
    expect(ownWorkspaceOf(local, workspaces)?.id).toBe('host:local');
  });

  test('an explorer shows a folder workspace by its browse id, else its drone', () => {
    expect(workspaceShownBy({ id: 'host:guides', homePath: '/home/me/hub/workspaces/Guides' }, workspaces)?.id).toBe('host:guides');
    expect(workspaceShownBy({ id: 'mech', homePath: '/work/repo' }, workspaces)?.id).toBe('drone:mech');
    expect(workspaceShownBy({ id: 'local', homePath: '/home/me/dev/local/' }, workspaces)?.id).toBe('host:local');
    expect(workspaceShownBy({ id: 'gone', homePath: '/nowhere' }, workspaces)).toBeNull();
  });

  test('a folder starts at its path, a container drone at its home', () => {
    expect(workspaceRoot(workspaces[0], {})).toBe('/home/me/hub/workspaces/Guides');
    expect(workspaceRoot(workspaces[2], { mech })).toBe('/work/repo');
    expect(workspaceRoot(workspaces[2], {})).toBeNull();
  });
});

describe('resolving workspace links', () => {
  test('looks again when the link names a workspace made after the list was loaded', async () => {
    const home: BrowsableWorkspace = { id: 'host:chat-home-c1', browseId: 'host:chat-home-c1', name: 'default home (alpha)', kind: 'folder', category: 'Chat homes', path: '/data/chat-homes/c1' };
    const lists: BrowsableWorkspace[][] = [[], [], [home]];
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, workspaces: lists[Math.min(fetches++, lists.length - 1)] }), {
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    try {
      // Loaded before the home was made, and still missing it on the first retry.
      const missing = await resolveWorkspaceLink('workspace://host:chat-home-c1/', {});
      expect(missing.ok).toBe(false);
      expect(fetches).toBe(2);
      const found = await resolveWorkspaceLink('workspace://host:chat-home-c1/notes.md', {});
      expect(found.ok && found.target.path).toBe('/data/chat-homes/c1/notes.md');
      expect(fetches).toBe(3);
      // Found in the list as now cached: no more fetches.
      expect((await resolveWorkspaceLink('workspace://host:chat-home-c1/', {})).ok).toBe(true);
      expect(fetches).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('bare workspace links', () => {
  test('are clickable in prose, not in code or inside links, without the sentence punctuation', () => {
    const html = render('See workspace://host:workspace-a/notes.md. Also `workspace://host:workspace-a/code.md` and [x](workspace://host:workspace-a/x.md)');
    expect(html).toContain('href="workspace://host:workspace-a/notes.md"');
    expect(html).toContain('aria-label="Open file host:workspace-a/notes.md"');
    expect(html).toContain('notes.md</a>.');
    // Inline code keeps opening as a file, as before; the link stays one link.
    expect(html.match(/href="workspace:\/\/host:workspace-a\/x\.md"/g)).toHaveLength(1);
    expect(html).not.toContain('&lt;workspace');
  });
});
