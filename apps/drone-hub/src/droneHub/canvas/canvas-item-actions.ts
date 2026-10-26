import { formatWorkspaceLink, workspaceLinkPath, workspaceLinkRef } from '@drone/assistant-chat';
import type { CanvasTopicItem } from '@drone/hub-model';
import {
  buildSidebarChatTree,
  sidebarChatGroupNodeId,
  sidebarChatGroupParentPath,
  sidebarChatNodeId,
  sidebarGroupParentPath,
  type SidebarChatGroupLayout,
  type SidebarChatTreeModel,
  type SidebarMoveIntent,
} from '@drone/hub-model/sidebar';
import { requestJson } from '../http';
import type { DroneFsListPayload, DroneSummary } from '../types';
import { droneHomePath } from '../app/helpers';
import { runDroneFsAction } from '../files/file-actions-api';
import { browsableWorkspacesForLinks, openWorkspaceLink } from '../workspaces/workspace-links';
import type { BrowsableWorkspace } from '../workspaces/workspaces-client';
import { setPinnedChangesWorktree } from '../changes/changes-worktree';
import { requestWorkspaceToolTab } from '../app/use-workspace-tools';

/**
 * What the canvas does to the things on it that live on the Hub: files and folders of workspaces, worktrees of drones'
 * repositories, and sidebar groups. Each throws with the Hub's message when it fails.
 */

type FileItem = Extract<CanvasTopicItem, { kind: 'file' }>;
type WorktreeItem = Extract<CanvasTopicItem, { kind: 'worktree' }>;

const post = <T>(url: string, body: unknown) =>
  requestJson<T>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const fsUrl = (browseId: string, what: string) => `/api/drones/${encodeURIComponent(browseId)}/fs/${what}`;

export function parentOf(path: string): string {
  const parts = String(path ?? '').split('/').filter(Boolean);
  return `/${parts.slice(0, -1).join('/')}`;
}

export function baseName(path: string): string {
  return String(path ?? '').split('/').filter(Boolean).pop() || path;
}

/** The entries of a folder, folders first, as the File Explorer lists them. */
export async function listFolder(browseId: string, path: string): Promise<Array<{ path: string; directory: boolean }>> {
  const payload = await requestJson<DroneFsListPayload>(`${fsUrl(browseId, 'list')}?path=${encodeURIComponent(path)}`);
  if (!payload.ok) throw new Error(payload.error);
  return payload.entries
    // Git's own folder is not something to put on a board.
    .filter((entry) => (entry.kind === 'directory' || entry.kind === 'file') && baseName(entry.path) !== '.git')
    .map((entry) => ({ path: entry.path, directory: entry.kind === 'directory' }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path));
}

/** The workspace a browse id names, with where its files start. */
export async function workspaceOf(browseId: string, droneById: Record<string, DroneSummary>): Promise<{ workspace: BrowsableWorkspace; root: string; workspaces: BrowsableWorkspace[] } | null> {
  const workspaces = await browsableWorkspacesForLinks();
  const workspace = workspaces.find((candidate) => candidate.browseId === browseId) ?? null;
  if (!workspace) return null;
  const drone = workspace.droneId ? droneById[workspace.droneId] : undefined;
  const root = workspace.kind === 'folder' ? workspace.path ?? '' : drone ? droneHomePath(drone) : '';
  return root ? { workspace, root, workspaces } : null;
}

/**
 * Opens a file in the editor, or shows a folder in the File Explorer, as a workspace link would: the File Explorer
 * gets the workspace's root when it does not show it yet.
 */
export async function openInWorkspace(browseId: string, path: string, droneById: Record<string, DroneSummary>): Promise<void> {
  const found = await workspaceOf(browseId, droneById);
  if (!found) throw new Error('That workspace is not on this device any more.');
  openWorkspaceLink(formatWorkspaceLink({
    workspace: workspaceLinkRef(found.workspace, found.workspaces),
    path: workspaceLinkPath(found.root, path),
    line: null,
    column: null,
  }));
}

/** Shows a file's folder, or the folder itself, in the File Explorer. */
export function revealInExplorer(item: FileItem, droneById: Record<string, DroneSummary>): Promise<void> {
  return openInWorkspace(item.browseId, item.directory ? item.path : parentOf(item.path), droneById);
}

/** "notes copy.md", then "notes copy 2.md": the first name not taken beside the original. */
export function duplicateName(name: string, attempt: number): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  return `${stem} copy${attempt > 1 ? ` ${attempt}` : ''}${ext}`;
}

/**
 * A copy of the file or folder: beside it under the first free "copy" name, or into `targetDir` under its own name
 * while that is free.
 */
export async function duplicateFile(item: FileItem, targetDir?: string): Promise<FileItem> {
  const dir = targetDir ?? parentOf(item.path);
  const elsewhere = dir !== parentOf(item.path);
  for (let attempt = elsewhere ? 0 : 1; attempt <= 50; attempt += 1) {
    const name = attempt === 0 ? baseName(item.path) : duplicateName(baseName(item.path), attempt);
    try {
      await runDroneFsAction(item.browseId, { action: 'copy', paths: [item.path], targetDir: dir, name });
      return { ...item, path: `${dir === '/' ? '' : dir}/${name}` };
    } catch (error: any) {
      if (!/exists/i.test(String(error?.message ?? ''))) throw error;
    }
  }
  throw new Error(`Could not find a free name for a copy of ${baseName(item.path)}.`);
}

export async function createFile(browseId: string, dir: string, name: string, directory = false): Promise<FileItem> {
  await runDroneFsAction(browseId, { action: directory ? 'create-directory' : 'create-file', targetDir: dir, name });
  return { kind: 'file', browseId, path: `${dir === '/' ? '' : dir}/${name}`, directory };
}

/**
 * Files on this device go to its trash, where the file manager can restore them; files in a drone's container are
 * deleted, as a container has no trash.
 */
export async function removeFiles(items: FileItem[]): Promise<{ trashed: number; deleted: number }> {
  const workspaces = await browsableWorkspacesForLinks();
  let trashed = 0;
  let deleted = 0;
  const byWorkspace = new Map<string, string[]>();
  for (const item of items) byWorkspace.set(item.browseId, [...(byWorkspace.get(item.browseId) ?? []), item.path]);
  for (const [browseId, paths] of byWorkspace) {
    const container = workspaces.find((workspace) => workspace.browseId === browseId)?.kind === 'drone';
    await runDroneFsAction(browseId, { action: container ? 'delete' : 'trash', paths });
    if (container) deleted += paths.length;
    else trashed += paths.length;
  }
  return { trashed, deleted };
}

/** Whether files in this workspace go to a trash when removed (false: a drone's container, deleted for good). */
export async function workspaceHasTrash(browseId: string): Promise<boolean> {
  const workspaces = await browsableWorkspacesForLinks();
  return workspaces.find((workspace) => workspace.browseId === browseId)?.kind !== 'drone';
}

export type RepoWorktree = { path: string; branch: string | null; head: string | null; main: boolean };

export async function listWorktrees(droneId: string): Promise<RepoWorktree[]> {
  const payload = await requestJson<{ worktrees: RepoWorktree[] }>(`/api/drones/${encodeURIComponent(droneId)}/repo/worktrees`);
  return payload.worktrees ?? [];
}

/** A new worktree on a new branch made from `base`: a branch, a commit, or another worktree's path. */
export async function createWorktree(droneId: string, input: { branch: string; base?: string }): Promise<WorktreeItem> {
  const { worktree } = await post<{ worktree: RepoWorktree }>(`/api/drones/${encodeURIComponent(droneId)}/repo/worktrees`, input);
  return { kind: 'worktree', droneId, path: worktree.path, branch: worktree.branch };
}

export type WorktreeRemovalCheck = {
  path: string;
  branch: string | null;
  main: boolean;
  uncommitted: number;
  unsharedCommits: number;
  checkedOutElsewhere: string[];
};

export async function checkWorktreeRemoval(item: WorktreeItem): Promise<WorktreeRemovalCheck> {
  const { check } = await requestJson<{ check: WorktreeRemovalCheck }>(
    `/api/drones/${encodeURIComponent(item.droneId)}/repo/worktrees/check?path=${encodeURIComponent(item.path)}`,
  );
  return check;
}

/** Removes the worktree and its branch; `force` also when that loses uncommitted files or commits no other branch has. */
export async function removeWorktree(item: WorktreeItem, force: boolean): Promise<void> {
  await post(`/api/drones/${encodeURIComponent(item.droneId)}/repo/worktrees/remove`, { path: item.path, deleteBranch: true, force });
}

/** Shows the worktree in the Changes explorer, picked by hand for its drone. */
export function showWorktreeInChanges(item: WorktreeItem): void {
  setPinnedChangesWorktree(item.droneId, item.path);
  requestWorkspaceToolTab('changes');
}

/** Moves drones into a sidebar group (null: out of every group). */
export async function moveDronesToGroup(droneIds: string[], group: string | null): Promise<void> {
  await post('/api/drones/group-set', { droneIds, group });
}

/** A drone group out of the group it is in, to the level above. */
export async function moveDroneGroupUp(item: Extract<CanvasTopicItem, { kind: 'drone-group' }>): Promise<void> {
  const parent = sidebarGroupParentPath(item.path);
  if (!parent) return;
  const grandparent = sidebarGroupParentPath(parent);
  const newName = grandparent ? `${grandparent}/${baseName(item.path)}` : baseName(item.path);
  await post(`/api/groups/${encodeURIComponent(item.path)}/rename`, { newName, repoPath: item.repoPath });
}

/** Deletes a drone group; its drones stay, as when it is deleted from the sidebar. */
export async function deleteDroneGroup(item: Extract<CanvasTopicItem, { kind: 'drone-group' }>): Promise<void> {
  await requestJson(`/api/groups/${encodeURIComponent(item.path)}?repoPath=${encodeURIComponent(item.repoPath)}`, { method: 'DELETE' });
}

function chatTree(droneId: string, drone: DroneSummary | undefined, layout: SidebarChatGroupLayout): SidebarChatTreeModel {
  return buildSidebarChatTree({
    droneId,
    chatNames: drone?.chats ?? [],
    groupPaths: layout.sidebarChatGroupPathsByDrone[droneId] ?? [],
    groupByChat: layout.sidebarChatGroupByChat,
    nodeOrderByParent: layout.sidebarChatNodeOrderByParent,
  });
}

/**
 * The sidebar's own move of chats or a chat group out of the chat group `path`, to just after it in the group above.
 */
export function chatsOutOfGroupIntents(input: {
  droneId: string;
  drone: DroneSummary | undefined;
  layout: SidebarChatGroupLayout;
  path: string;
  chatNames: string[];
  groupPaths: string[];
}): SidebarMoveIntent[] {
  const tree = chatTree(input.droneId, input.drone, input.layout);
  const groupNodeId = sidebarChatGroupNodeId(input.droneId, input.path);
  const group = tree.nodesById[groupNodeId];
  if (group?.kind !== 'folder') return [];
  const parentPath = sidebarChatGroupParentPath(input.path);
  const targetSiblingNodeIds = tree.childIdsByParent[group.parentId] ?? [];
  const sourceSiblingNodeIds = tree.childIdsByParent[groupNodeId] ?? [];
  const intents: SidebarMoveIntent[] = [];
  const chatNodeIds = input.chatNames.map((chatName) => sidebarChatNodeId(input.droneId, chatName)).filter((id) => tree.nodesById[id]);
  if (chatNodeIds.length > 0) {
    intents.push({
      kind: 'chat-tree-move', droneId: input.droneId, itemKind: 'chat',
      activeNodeId: chatNodeIds[0]!, activeNodeIds: chatNodeIds,
      sourcePath: input.path, sourceSiblingNodeIds, targetPath: parentPath, targetSiblingNodeIds,
      overNodeId: groupNodeId, placement: 'after',
    });
  }
  for (const path of input.groupPaths) {
    const nodeId = sidebarChatGroupNodeId(input.droneId, path);
    if (!tree.nodesById[nodeId]) continue;
    intents.push({
      kind: 'chat-tree-move', droneId: input.droneId, itemKind: 'folder',
      activeNodeId: nodeId,
      sourcePath: input.path, sourceSiblingNodeIds, targetPath: parentPath, targetSiblingNodeIds,
      overNodeId: groupNodeId, placement: 'after',
    });
  }
  return intents;
}

/** Renames a file or folder where it is. */
export async function renameFile(item: FileItem, name: string): Promise<FileItem> {
  await runDroneFsAction(item.browseId, { action: 'rename', path: item.path, name });
  const dir = parentOf(item.path);
  return { ...item, path: `${dir === '/' ? '' : dir}/${name}` };
}

/** Renames the branch a worktree has checked out; the folder stays. */
export async function renameWorktreeBranch(item: WorktreeItem, branch: string): Promise<WorktreeItem> {
  const { worktree } = await post<{ worktree: RepoWorktree }>(
    `/api/drones/${encodeURIComponent(item.droneId)}/repo/worktrees/branch`,
    { path: item.path, branch },
  );
  return { ...item, branch: worktree.branch };
}
