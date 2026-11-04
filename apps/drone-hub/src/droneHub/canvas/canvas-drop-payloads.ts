import type { CanvasTopicItem } from '@drone/hub-model';

/**
 * What the File Explorer, its workspace roots and the Changes explorer's worktree picker carry when dragged (native
 * drag and drop), so the canvas can take them as items. Each is JSON.
 */
export const FS_ENTRIES_DRAG_TYPE = 'application/x-drone-hub-fs-entries+json';
export const WORKSPACE_DRAG_TYPE = 'application/x-drone-hub-workspace+json';
export const WORKTREE_DRAG_TYPE = 'application/x-drone-hub-worktree+json';

export const CANVAS_ITEM_DRAG_TYPES = [FS_ENTRIES_DRAG_TYPE, WORKSPACE_DRAG_TYPE, WORKTREE_DRAG_TYPE] as const;

/** `homePath`: where a drone's files start, so a composer can link the entries (a folder workspace knows its own). */
export function setFsEntriesDragData(
  transfer: DataTransfer,
  browseId: string,
  entries: Array<{ path: string; directory: boolean }>,
  homePath?: string,
): void {
  transfer.setData(FS_ENTRIES_DRAG_TYPE, JSON.stringify({ browseId, entries, ...(homePath ? { homePath } : {}) }));
}

/** Files and folders dragged out of a File Explorer, if the drag carries any. */
export function fsEntriesFromDrop(transfer: Pick<DataTransfer, 'getData'>): {
  browseId: string;
  homePath: string;
  entries: Array<{ path: string; directory: boolean }>;
} | null {
  const fs = parse(transfer.getData(FS_ENTRIES_DRAG_TYPE));
  if (!fs || typeof fs.browseId !== 'string' || !Array.isArray(fs.entries)) return null;
  const entries = fs.entries
    .filter((entry: any) => typeof entry?.path === 'string' && entry.path)
    .map((entry: any) => ({ path: String(entry.path), directory: entry.directory === true }));
  return entries.length ? { browseId: fs.browseId, homePath: typeof fs.homePath === 'string' ? fs.homePath : '', entries } : null;
}

export function setWorkspaceDragData(transfer: DataTransfer, browseId: string, name: string): void {
  transfer.setData(WORKSPACE_DRAG_TYPE, JSON.stringify({ browseId, name }));
}

export function setWorktreeDragData(transfer: DataTransfer, droneId: string, path: string, branch: string | null): void {
  transfer.setData(WORKTREE_DRAG_TYPE, JSON.stringify({ droneId, path, branch }));
}

export function hasCanvasItemDragData(types: readonly string[]): boolean {
  return CANVAS_ITEM_DRAG_TYPES.some((type) => types.includes(type));
}

function parse(raw: string): any {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The items a native drop carries, if it carries any the canvas takes. */
export function canvasItemsFromDrop(transfer: Pick<DataTransfer, 'getData'>): CanvasTopicItem[] {
  const out: CanvasTopicItem[] = [];
  const fs = parse(transfer.getData(FS_ENTRIES_DRAG_TYPE));
  if (fs && typeof fs.browseId === 'string' && Array.isArray(fs.entries)) {
    for (const entry of fs.entries) {
      if (typeof entry?.path === 'string' && entry.path) {
        out.push({ kind: 'file', browseId: fs.browseId, path: entry.path, directory: entry.directory === true });
      }
    }
  }
  const workspace = parse(transfer.getData(WORKSPACE_DRAG_TYPE));
  if (workspace && typeof workspace.browseId === 'string' && workspace.browseId) {
    out.push({ kind: 'workspace', browseId: workspace.browseId, name: String(workspace.name ?? '') || workspace.browseId });
  }
  const worktree = parse(transfer.getData(WORKTREE_DRAG_TYPE));
  if (worktree && typeof worktree.droneId === 'string' && typeof worktree.path === 'string' && worktree.path) {
    out.push({ kind: 'worktree', droneId: worktree.droneId, path: worktree.path, branch: typeof worktree.branch === 'string' ? worktree.branch : null });
  }
  return out;
}
