import React from 'react';
import { formatWorkspaceLink, parseWorkspaceLink, resolveWorkspaceRef, workspaceLinkAbsolutePath } from '@drone/assistant-chat';
import { desktopFileMediaUrl } from '../files/file-read-url';
import { browsableWorkspacesForLinks } from './workspace-links';
import type { BrowsableWorkspace } from './workspaces-client';

/**
 * Images written as workspace links (`![shot](workspace://host:chat-home-…/review/shot.png)`). A browser cannot load
 * `workspace://`, so each one is served through its workspace's media route instead.
 */

const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*<?(workspace:\/\/[^\s)>]+)/gi;
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*["'](workspace:\/\/[^"']+)["']/gi;

/** The same link however it is written (encoding, anchors), or null when it is not one. */
export function workspaceImageKey(src: string): string | null {
  const link = parseWorkspaceLink(src);
  return link ? formatWorkspaceLink({ ...link, line: null, column: null }) : null;
}

/** Every workspace link the text shows as an image, by key. */
export function workspaceImageKeys(text: string): string[] {
  if (!/workspace:\/\//i.test(text)) return [];
  const keys = new Set<string>();
  for (const pattern of [MARKDOWN_IMAGE, HTML_IMAGE]) {
    for (const match of text.matchAll(pattern)) {
      const key = workspaceImageKey(match[1] ?? '');
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

/**
 * Where an image link loads from. A folder's root is known from the list; a drone's own home is not, so only an
 * absolute path in a drone resolves.
 */
export function workspaceImageMediaUrl(key: string, workspaces: readonly BrowsableWorkspace[]): string | null {
  const link = parseWorkspaceLink(key);
  if (!link?.path) return null;
  const workspace = resolveWorkspaceRef(link.workspace, workspaces);
  if (!workspace) return null;
  if (workspace.kind === 'folder') {
    if (!workspace.path) return null;
    return desktopFileMediaUrl(workspace.browseId, workspaceLinkAbsolutePath(workspace.path, link.path));
  }
  if (!workspace.droneId || !link.path.startsWith('/')) return null;
  return desktopFileMediaUrl(workspace.droneId, link.path);
}

/** Media URLs for the text's workspace-link images, by key; empty until the workspace list has loaded. */
export function useWorkspaceImageSources(text: string): Readonly<Record<string, string>> {
  const keys = React.useMemo(() => workspaceImageKeys(String(text ?? '')), [text]);
  const signature = keys.join('\n');
  const [sources, setSources] = React.useState<Readonly<Record<string, string>>>({});
  React.useEffect(() => {
    if (!keys.length) {
      setSources((current) => (Object.keys(current).length ? {} : current));
      return;
    }
    let live = true;
    void browsableWorkspacesForLinks().then((workspaces) => {
      if (!live) return;
      const next: Record<string, string> = {};
      for (const key of keys) {
        const url = workspaceImageMediaUrl(key, workspaces);
        if (url) next[key] = url;
      }
      setSources(next);
    }, () => {});
    return () => { live = false; };
    // `signature` stands for `keys`: the same images in new text keep their sources.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  return sources;
}
