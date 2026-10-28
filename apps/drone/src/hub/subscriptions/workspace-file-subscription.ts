import crypto from 'node:crypto';

import type { WorkspaceFileChange } from '../../workspace-file-watch';
import type { ResourceEvent } from './resource-subscription-types';

export type { WorkspaceFileChange };

/** Paths one event lists; a bigger burst is reported by count past this. */
export const WORKSPACE_EVENT_MAX_PATHS = 500;
const MAX_PATTERNS = 50;
const MAX_PATTERN_LENGTH = 500;

/** Where a subscribed workspace's files live, as resolved for the subscribing chat when it subscribed. */
export type WorkspaceSubscriptionLocation = {
  /** The workspace's id, as list_workspaces names it. */
  id: string;
  name: string;
  /** `host`: a folder on this device. `container`: a folder inside a container drone, watched by its daemon. */
  runtime: 'host' | 'container';
  root: string;
  droneId?: string;
};

/** What a workspace subscription keeps in its resource config. */
export type WorkspaceSubscriptionConfig = {
  workspace: WorkspaceSubscriptionLocation;
  /** Glob patterns relative to the workspace root; empty means every file. */
  paths: string[];
};

export function normalizeWorkspacePathPatterns(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('paths must be a list of glob patterns');
  const patterns = [
    ...new Set(
      raw.map((item) => {
        if (typeof item !== 'string') throw new Error('paths must be a list of glob patterns');
        // Relative to the workspace root, however the agent spelled it.
        return item.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
      }),
    ),
  ].filter(Boolean);
  if (patterns.length > MAX_PATTERNS) throw new Error(`at most ${MAX_PATTERNS} path patterns`);
  for (const pattern of patterns) {
    if (pattern.length > MAX_PATTERN_LENGTH) throw new Error(`path patterns can be at most ${MAX_PATTERN_LENGTH} characters`);
    if (pattern.split('/').includes('..')) throw new Error(`path patterns stay inside the workspace: ${pattern}`);
    compileGlob(pattern);
  }
  return patterns;
}

export function parseWorkspaceSubscriptionConfig(raw: Record<string, unknown>): WorkspaceSubscriptionConfig | null {
  const workspace = raw.workspace as Partial<WorkspaceSubscriptionLocation> | undefined;
  if (!workspace || typeof workspace !== 'object') return null;
  if (typeof workspace.id !== 'string' || typeof workspace.root !== 'string') return null;
  if (workspace.runtime !== 'host' && workspace.runtime !== 'container') return null;
  return {
    workspace: {
      id: workspace.id,
      name: typeof workspace.name === 'string' ? workspace.name : workspace.id,
      runtime: workspace.runtime,
      root: workspace.root,
      ...(typeof workspace.droneId === 'string' ? { droneId: workspace.droneId } : {}),
    },
    paths: Array.isArray(raw.paths) ? raw.paths.filter((item): item is string => typeof item === 'string') : [],
  };
}

/** The changes a subscription's patterns select; all of them when it has none. */
export function matchingWorkspaceChanges(
  changes: readonly WorkspaceFileChange[],
  patterns: readonly string[],
): WorkspaceFileChange[] {
  if (patterns.length === 0) return [...changes];
  const matchers = patterns.map(compileGlob);
  return changes.filter((change) => matchers.some((matches) => matches(change.path)));
}

export function workspaceFilesChangedEvent(
  workspace: Pick<WorkspaceSubscriptionLocation, 'id' | 'name'>,
  changes: readonly WorkspaceFileChange[],
  omitted = 0,
): ResourceEvent {
  const listed = changes.slice(0, WORKSPACE_EVENT_MAX_PATHS);
  const unlisted = omitted + changes.length - listed.length;
  const occurredAt = new Date().toISOString();
  const id = crypto.randomUUID();
  return {
    id,
    providerEventId: `drone-hub:workspace:${workspace.id}:${id}`,
    provider: 'drone-hub',
    resourceType: 'workspace',
    resourceId: workspace.id,
    parentResourceId: null,
    eventType: 'workspace.files_changed',
    occurredAt,
    summary: workspaceChangeSummary(workspace.name, listed.length + unlisted),
    providerContent: {
      workspace: { id: workspace.id, name: workspace.name },
      changes: listed,
      ...(unlisted > 0 ? { unlistedChanges: unlisted } : {}),
    },
  };
}

/**
 * The event as one subscriber sees it: only the paths its patterns select. Unlisted changes from a large burst may
 * be any paths, so they are only mentioned.
 */
export function workspaceEventContentForSubscriber(
  content: Record<string, unknown>,
  resourceConfig: Record<string, unknown>,
): Record<string, unknown> {
  const config = parseWorkspaceSubscriptionConfig(resourceConfig);
  const changes = Array.isArray(content.changes) ? (content.changes as WorkspaceFileChange[]) : [];
  const patterns = config?.paths ?? [];
  return {
    ...content,
    changes: matchingWorkspaceChanges(changes, patterns),
    ...(patterns.length ? { paths: patterns } : {}),
  };
}

export function workspaceEventReachesSubscriber(
  content: Record<string, unknown>,
  resourceConfig: Record<string, unknown>,
): boolean {
  const patterns = parseWorkspaceSubscriptionConfig(resourceConfig)?.paths ?? [];
  if (patterns.length === 0 || Number(content.unlistedChanges ?? 0) > 0) return true;
  const changes = Array.isArray(content.changes) ? (content.changes as WorkspaceFileChange[]) : [];
  return matchingWorkspaceChanges(changes, patterns).length > 0;
}

function workspaceChangeSummary(name: string, count: number): string {
  return `${count} file${count === 1 ? '' : 's'} changed in workspace ${name}.`;
}

const globCache = new Map<string, (path: string) => boolean>();

/**
 * A glob over workspace-relative paths: `*` and `?` stay inside one folder, `**` crosses folders, `{a,b}` picks one.
 * A pattern without a slash matches a name at any depth (`*.md`), and a pattern that matches a folder matches
 * everything inside it (`src`, `docs/plans`).
 */
export function compileGlob(pattern: string): (path: string) => boolean {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  const anywhere = !pattern.includes('/');
  const regex = new RegExp(`^${anywhere ? '(?:.*/)?' : ''}${globSource(pattern)}(?:/.*)?$`);
  const matches = (path: string) => regex.test(path);
  if (globCache.size > 1_000) globCache.clear();
  globCache.set(pattern, matches);
  return matches;
}

function globSource(pattern: string): string {
  let source = '';
  let braces = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        const atStart = index === 0 || pattern[index - 1] === '/';
        const atEnd = index + 2 === pattern.length || pattern[index + 2] === '/';
        if (atStart && atEnd) {
          // `**/` is any number of folders, none included.
          if (pattern[index + 2] === '/') {
            source += '(?:.*/)?';
            index += 2;
          } else {
            source += '.*';
            index += 1;
          }
          continue;
        }
        index += 1;
      }
      source += '[^/]*';
    } else if (char === '?') source += '[^/]';
    else if (char === '{') {
      braces += 1;
      source += '(?:';
    } else if (char === '}' && braces > 0) {
      braces -= 1;
      source += ')';
    } else if (char === ',' && braces > 0) source += '|';
    else source += char.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  if (braces > 0) throw new Error(`unclosed { in path pattern: ${pattern}`);
  return source;
}
