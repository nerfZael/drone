import { readDirectoryWithRetry } from './read-directory-with-retry';
import { useTopicSettingsStore } from '../topics/topics-api';
import { chooseTopicFor } from '../topics/TopicChooser';
import { workspaceLinkForPath } from '../workspaces/workspace-links';
import { copyText } from '../app/clipboard';
import { desktopWorkspaceCommitted, beginDesktopWorkspaceLoad, desktopWorkspaceLoads } from './workspace-load-telemetry';
import { workspaceExplorerLocation, workspaceExplorerRevealDirectories } from '@drone/hub-model';
import React from 'react';
import {
  UiCenteredLoadingState,
  UiPaneState,
  UiPanel,
  UiPanelStatusStrip,
} from '../../ui/components';
import { DRONE_WORKSPACE_STATE_DISPOSE_EVENT, disposedDroneIdFromEvent } from '../workspace-state-events';
import {
  invalidateFsListCacheForDirectory,
  invalidateFsListCachesForDrone,
} from '../app/use-files-and-ports-pane-state';
import { requestJson } from '../http';
import { IconChevron, IconSpinner } from '../icons';
import type { DroneFsEntry, DroneFsListPayload, DroneFsUploadPayload } from '../types';
import { runDroneFsAction } from './file-actions-api';
import { setFsEntriesDragData } from '../canvas/canvas-drop-payloads';
import type { DroneOpenedFileState } from './opened-file-types';
import { FileTypeIcon } from './FileTypeIcon';
import {
  FileDictationExplorerMark,
  useExplorerFileDictation,
  type ExplorerFileDictationActions,
} from './FileDictationExplorerMark';
import { InlineExplorerNameInput } from './InlineExplorerNameInput';
import {
  fileExtensionLower,
  isPathInsideOrEqual,
  movedPathForEntry,
  parentFsPath,
  pruneSelectedPaths,
  renamedPathForEntry,
  selectedEntriesFromPaths,
  setAllVisibleSelected,
  topLevelSelectedEntries,
  toggleSelectedPath,
  type FileClipboardState,
} from './explorer-state';
import {
  DroneFilesContextMenu,
  type DroneFilesActionMode,
  type DroneFilesContextMenuState,
} from './DroneFilesContextMenu';
import {
  buildFileExplorerTree,
  fileAncestorDirectoryPaths,
  type FileExplorerNode,
} from './tree';
import { sameDroneFsEntries } from './same-drone-fs-entries';
import { clampWorkspaceExplorerZoom } from '../app/workspace-explorer-preferences';
import {
  filesystemMutationRefreshPlan,
  joinFsPath,
  pathMatchesRefreshScope,
  runFilesystemMutationWithReconciliation,
  type FilesystemMutationRefreshPlan,
} from './filesystem-mutation-refresh';
import { TrailingDirectoryRequestTracker } from './trailing-directory-request-tracker';
import { createDirectoryRefreshThrottle, subscribeDirectoryEvents } from './workspace-events';
import { confirmDialog } from '../../ui/AppConfirmDialog';

const CHILD_DIRECTORY_CACHE_MAX_AGE_MS = 5 * 60_000;

type ChildDirectoryCacheEntry = {
  atMs: number;
  entries: DroneFsEntry[];
};

const DIRECTORY_REFRESH_MIN_INTERVAL_MS = 1_000;
const DIRECTORY_BACKSTOP_INTERVAL_MS = 30_000;
const ACTION_STATUS_CLEAR_MS = 3_000;

const childDirectoryCache = new Map<string, ChildDirectoryCacheEntry>();

function childDirectoryCacheKey(droneIdRaw: string, dirPathRaw: string): string {
  return `${String(droneIdRaw ?? '').trim()}\u0000${normalizeContainerPathInput(dirPathRaw)}`;
}

function readChildDirectoryCache(cacheKey: string, allowStale = false): DroneFsEntry[] | null {
  const cached = childDirectoryCache.get(cacheKey);
  if (!cached || (!allowStale && Date.now() - cached.atMs > CHILD_DIRECTORY_CACHE_MAX_AGE_MS)) return null;
  return cached.entries;
}

function writeChildDirectoryCache(cacheKey: string, entries: DroneFsEntry[]): void {
  if (!cacheKey) return;
  if (childDirectoryCache.size > 500) childDirectoryCache.clear();
  childDirectoryCache.set(cacheKey, { atMs: Date.now(), entries });
}

function clearChildDirectoryCacheForDrone(droneIdRaw: string): void {
  const droneId = String(droneIdRaw ?? '').trim();
  if (!droneId) return;
  for (const key of Array.from(childDirectoryCache.keys())) {
    if (key.startsWith(`${droneId}\u0000`)) childDirectoryCache.delete(key);
  }
}

function clearChildDirectoryCacheForPlan(
  droneIdRaw: string,
  plan: FilesystemMutationRefreshPlan,
): void {
  const droneId = String(droneIdRaw ?? '').trim();
  if (!droneId) return;
  const prefix = `${droneId}\u0000`;
  for (const key of Array.from(childDirectoryCache.keys())) {
    if (!key.startsWith(prefix)) continue;
    if (pathMatchesRefreshScope(key.slice(prefix.length), plan)) childDirectoryCache.delete(key);
  }
}

const expandedDirectoriesByWorkspace = new Map<string, Record<string, boolean>>();

if (typeof window !== 'undefined') {
  window.addEventListener(DRONE_WORKSPACE_STATE_DISPOSE_EVENT, (event) => {
    const droneId = disposedDroneIdFromEvent(event);
    if (!droneId) return;
    for (const key of expandedDirectoriesByWorkspace.keys()) {
      if (key.startsWith(`${droneId}\u0000`)) expandedDirectoriesByWorkspace.delete(key);
    }
  });
}

function filesWorkspaceStateKey(droneIdRaw: string, pathRaw: string): string {
  return `${String(droneIdRaw ?? '').trim()}\u0000${normalizeContainerPathInput(pathRaw)}`;
}

function normalizeContainerPathInput(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '/';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function contextMenuPosition(x: number, y: number): { x: number; y: number } {
  const menuWidth = 220;
  const menuHeight = 380;
  return {
    x: Math.max(4, Math.min(x, window.innerWidth - menuWidth - 4)),
    y: Math.max(4, Math.min(y, window.innerHeight - menuHeight - 4)),
  };
}

function formatLocalDateTime(ms: number | null | undefined): string {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '-';
  try {
    return new Date(n).toLocaleString();
  } catch {
    return '-';
  }
}

function hasFileDragPayload(event: React.DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function InlineSpinner() {
  return <IconSpinner className="h-3 w-3 shrink-0" size={12} />;
}

export function DroneFilesDock({
  droneId,
  droneName,
  path,
  homePath,
  entries,
  loading,
  error,
  startup,
  onOpenPath,
  onOpenFile,
  onOpenFileInPanel,
  onRefresh,
  onRefreshOpenedFile,
  onCloseOpenedFile,
  onConfirmCloseOpenedFilesForPaths,
  onCloseOpenedFilesForPaths,
  onRemapOpenedFilesForPathChange,
  openedFile,
  reveal,
  readOnly = false,
  fileDictation,
  zoom = 1,
}: {
  droneId: string;
  droneName: string;
  droneLabel?: string;
  path: string;
  homePath: string;
  entries: DroneFsEntry[];
  loading: boolean;
  error: string | null;
  startup?: { waiting: boolean; timedOut: boolean; hubPhase?: 'draft' | 'creating' | 'starting' | 'seeding' | 'error' | null; hubMessage?: string | null } | null;
  onOpenPath: (nextPath: string) => void;
  onOpenFile: (entry: DroneFsEntry) => void;
  onOpenFileInPanel?: (entry: DroneFsEntry) => boolean;
  onRefresh: () => void;
  onRefreshOpenedFile?: () => void;
  onCloseOpenedFile?: () => void;
  onConfirmCloseOpenedFilesForPaths?: (paths: string[], actionLabel?: string) => boolean | Promise<boolean>;
  onCloseOpenedFilesForPaths?: (paths: string[]) => void;
  onRemapOpenedFilesForPathChange?: (sourcePath: string, targetPath: string) => void;
  openedFile: DroneOpenedFileState;
  reveal?: { path: string; sequence: number; kind?: 'file' | 'directory' } | null;
  readOnly?: boolean;
  /** Lets the explorer start and stop dictation into its files; without it the explorer offers none. */
  fileDictation?: ExplorerFileDictationActions;
  zoom?: number;
}) {
  const explorerZoom = clampWorkspaceExplorerZoom(Number.isFinite(zoom) ? zoom : 1);
  const explorerRowHeightPx = Math.round(24 * explorerZoom);
  const explorerTextSizePx = Math.round(13 * explorerZoom * 10) / 10;
  const explorerLineHeightPx = Math.round(20 * explorerZoom);
  const explorerIconSlotPx = Math.round(16 * explorerZoom);
  const explorerFileIconPx = Math.round(15 * explorerZoom * 10) / 10;
  const explorerChevronPx = Math.round(12 * explorerZoom * 10) / 10;
  const explorerIndentPx = Math.round(8 * explorerZoom * 10) / 10;
  const explorerGuideOffsetPx = Math.round(11 * explorerZoom * 10) / 10;
  const explorerRowGeometryStyle: React.CSSProperties = {
    height: `${explorerRowHeightPx}px`,
    fontSize: `${explorerTextSizePx}px`,
    lineHeight: `${explorerLineHeightPx}px`,
  };
  const explorerIconSlotStyle: React.CSSProperties = {
    width: explorerIconSlotPx,
    height: explorerIconSlotPx,
  };
  const normalizedPath = normalizeContainerPathInput(path);
  const workspaceStateKey = filesWorkspaceStateKey(droneId, normalizedPath);
  const activeOpenedFilePath = String(openedFile.path ?? '').trim();
  const dictation = useExplorerFileDictation({ droneId, droneName, actions: fileDictation, readOnly });
  const explorerRef = React.useRef<HTMLDivElement | null>(null);
  const selectionAnchorRef = React.useRef<string | null>(null);
  const [expandedDirs, setExpandedDirsState] = React.useState<Record<string, boolean>>(
    () => expandedDirectoriesByWorkspace.get(workspaceStateKey) ?? {},
  );
  const setExpandedDirs = React.useCallback<React.Dispatch<React.SetStateAction<Record<string, boolean>>>>(
    (next) => {
      setExpandedDirsState((current) => {
        const resolved = typeof next === 'function' ? next(current) : next;
        expandedDirectoriesByWorkspace.set(workspaceStateKey, resolved);
        return resolved;
      });
    },
    [workspaceStateKey],
  );
  const [childEntriesByPath, setChildEntriesByPath] = React.useState<Record<string, DroneFsEntry[]>>({});
  React.useEffect(() => {
    for (const path of Object.keys(childEntriesByPath)) desktopWorkspaceCommitted('directory-load', droneId, path);
  }, [childEntriesByPath, droneId]);
  const [childLoadingByPath, setChildLoadingByPath] = React.useState<Record<string, boolean>>({});
  const [childErrorByPath, setChildErrorByPath] = React.useState<Record<string, string | null>>({});
  const dragDepthRef = React.useRef(0);
  const uploadRunRef = React.useRef(0);
  const childRequestSeqRef = React.useRef<Record<string, number>>({});
  const childAbortRef = React.useRef(new Map<string, AbortController>());
  React.useEffect(() => () => {
    for (const controller of childAbortRef.current.values()) controller.abort();
    childAbortRef.current.clear();
  }, [workspaceStateKey]);
  const childRequestTrackerRef = React.useRef(new TrailingDirectoryRequestTracker());
  const [dragActive, setDragActive] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [uploadStatus, setUploadStatus] = React.useState<string | null>(null);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = React.useState<Set<string>>(() => new Set());
  const [clipboard, setClipboard] = React.useState<FileClipboardState>(null);
  const [actionMode, setActionMode] = React.useState<DroneFilesActionMode | null>(null);
  const [actionInput, setActionInput] = React.useState('');
  const [actionTargetDirectory, setActionTargetDirectory] = React.useState(normalizedPath);
  const [actionLoading, setActionLoading] = React.useState(false);
  const actionRunRef = React.useRef(false);
  const [actionStatus, setActionStatus] = React.useState<string | null>(null);

  // Success messages fade on their own; progress ("Deleting...") stays while the action runs.
  React.useEffect(() => {
    if (!actionStatus || actionLoading) return;
    const timer = window.setTimeout(() => setActionStatus(null), ACTION_STATUS_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [actionLoading, actionStatus]);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [contextMenu, setContextMenu] = React.useState<DroneFilesContextMenuState | null>(null);
  const topicsEnabled = useTopicSettingsStore((state) => state.settings.enabled);

  React.useEffect(() => {
    for (const dirPath of Object.keys(childRequestSeqRef.current)) {
      childRequestSeqRef.current[dirPath] = (childRequestSeqRef.current[dirPath] ?? 0) + 1;
    }
    childRequestTrackerRef.current.reset();
    setExpandedDirsState(expandedDirectoriesByWorkspace.get(workspaceStateKey) ?? {});
    setChildEntriesByPath({});
    setChildLoadingByPath({});
    setChildErrorByPath({});
  }, [workspaceStateKey]);

  React.useEffect(() => {
    uploadRunRef.current += 1;
    dragDepthRef.current = 0;
    setDragActive(false);
    setUploading(false);
    setUploadError(null);
    setUploadStatus(null);
    setActionMode(null);
    setActionInput('');
    setActionTargetDirectory(normalizedPath);
    setActionLoading(false);
    actionRunRef.current = false;
    setActionError(null);
    setActionStatus(null);
    setSelectedPaths(new Set());
    setContextMenu(null);
    selectionAnchorRef.current = null;
  }, [droneId, normalizedPath]);

  React.useEffect(
    () => () => {
      uploadRunRef.current += 1;
    },
    [],
  );

  // The active file went to another explorer (a root of another workspace) or was closed: the row that showed it
  // here is no longer selected, so only one explorer marks the file being edited.
  const previousActiveFilePathRef = React.useRef(activeOpenedFilePath);
  React.useEffect(() => {
    const previous = previousActiveFilePathRef.current;
    previousActiveFilePathRef.current = activeOpenedFilePath;
    if (!previous || activeOpenedFilePath) return;
    setSelectedPaths((current) => (current.size === 1 && current.has(previous) ? new Set() : current));
  }, [activeOpenedFilePath]);

  const explorerTree = React.useMemo(
    () =>
      buildFileExplorerTree({
        rootEntries: entries,
        childEntriesByPath,
      }),
    [childEntriesByPath, entries],
  );

  const visibleEntries = React.useMemo(() => {
    const out: DroneFsEntry[] = [];
    const visit = (nodes: FileExplorerNode[]) => {
      for (const node of nodes) {
        out.push(node.entry);
        if (node.kind === 'directory' && expandedDirs[node.path] === true && node.children) {
          visit(node.children);
        }
      }
    };
    visit(explorerTree);
    return out;
  }, [expandedDirs, explorerTree]);

  const selectedEntries = React.useMemo(() => selectedEntriesFromPaths(visibleEntries, selectedPaths), [selectedPaths, visibleEntries]);
  const selectedDirectoryAncestors = React.useMemo(() => {
    const ancestors = new Set<string>();
    const selected = Array.from(selectedPaths);
    for (const entry of visibleEntries) {
      if (
        entry.kind === 'directory' &&
        selected.some(
          (selectedPath) =>
            selectedPath !== entry.path && isPathInsideOrEqual(entry.path, selectedPath),
        )
      ) {
        ancestors.add(entry.path);
      }
    }
    return ancestors;
  }, [selectedPaths, visibleEntries]);
  const actionEntries = React.useMemo(() => topLevelSelectedEntries(selectedEntries), [selectedEntries]);
  const selectedCount = selectedEntries.length;
  const selectedOne = selectedCount === 1 ? selectedEntries[0] ?? null : null;
  const busy = uploading || actionLoading;

  const openContextMenu = React.useCallback((x: number, y: number, entry: DroneFsEntry | null) => {
    const position = contextMenuPosition(x, y);
    setContextMenu({ ...position, entry });
  }, []);

  const ensureContextMenu = React.useCallback((entry: DroneFsEntry | null) => {
    setContextMenu((current) => {
      if (current) return { ...current, entry };
      const rect = explorerRef.current?.getBoundingClientRect();
      const position = contextMenuPosition((rect?.left ?? 0) + 12, (rect?.top ?? 0) + 12);
      return { ...position, entry };
    });
  }, []);

  const closeContextMenu = React.useCallback(() => {
    if (actionLoading) return;
    setContextMenu(null);
    setActionMode(null);
    setActionInput('');
  }, [actionLoading]);

  const selectEntryFromClick = React.useCallback(
    (entry: DroneFsEntry, event: React.MouseEvent<HTMLElement>) => {
      const additive = event.metaKey || event.ctrlKey;
      if (event.shiftKey && selectionAnchorRef.current) {
        const anchorIndex = visibleEntries.findIndex((visibleEntry) => visibleEntry.path === selectionAnchorRef.current);
        const entryIndex = visibleEntries.findIndex((visibleEntry) => visibleEntry.path === entry.path);
        if (anchorIndex >= 0 && entryIndex >= 0) {
          const start = Math.min(anchorIndex, entryIndex);
          const end = Math.max(anchorIndex, entryIndex);
          setSelectedPaths((previous) => {
            const next = additive ? new Set(previous) : new Set<string>();
            for (const visibleEntry of visibleEntries.slice(start, end + 1)) next.add(visibleEntry.path);
            return next;
          });
          return;
        }
      }

      selectionAnchorRef.current = entry.path;
      if (additive) {
        setSelectedPaths((previous) => toggleSelectedPath(previous, entry.path));
      } else {
        setSelectedPaths(new Set([entry.path]));
      }
    },
    [visibleEntries],
  );

  const loadDirectory = React.useCallback(
    async (dirPathRaw: string, opts?: { force?: boolean }) => {
      const dirPath = normalizeContainerPathInput(dirPathRaw);
      if (!dirPath || dirPath === normalizedPath) return;
      if (
        childRequestTrackerRef.current.deferActiveRequest(dirPath, opts?.force === true)
      ) return;
      if (!opts?.force && childErrorByPath[dirPath]) return;
      if (
        !opts?.force &&
        Object.prototype.hasOwnProperty.call(childEntriesByPath, dirPath)
      )
        return;
      const cacheKey = childDirectoryCacheKey(droneId, dirPath);
      const diagnosticId = opts?.force ? undefined : beginDesktopWorkspaceLoad('directory-load', droneId, dirPath);
      const cached = readChildDirectoryCache(cacheKey, true);
      if (cached) {
        desktopWorkspaceLoads.mark(diagnosticId, 'cacheHit', 1);
        setChildEntriesByPath((prev) => {
          if (sameDroneFsEntries(prev[dirPath], cached)) return prev;
          return { ...prev, [dirPath]: cached };
        });
        setChildErrorByPath((prev) => {
          if (prev[dirPath] == null) return prev;
          return { ...prev, [dirPath]: null };
        });
        desktopWorkspaceLoads.committed(diagnosticId);
        if (!opts?.force && readChildDirectoryCache(cacheKey)) return;
      }

      const seq = (childRequestSeqRef.current[dirPath] ?? 0) + 1;
      childRequestSeqRef.current[dirPath] = seq;
      childRequestTrackerRef.current.begin(dirPath, seq);
      const lifetime = new AbortController();
      childAbortRef.current.set(dirPath, lifetime);
      // A folder that already shows its entries is read again quietly; with folder
      // events that can happen every second while an agent works in it.
      const showsEntries = Object.prototype.hasOwnProperty.call(childEntriesByPath, dirPath);
      if (!cached && !showsEntries) setChildLoadingByPath((prev) => ({ ...prev, [dirPath]: true }));
      setChildErrorByPath((prev) => ({ ...prev, [dirPath]: null }));

      try {
        const data = await readDirectoryWithRetry(
          (signal) => requestJson<DroneFsListPayload>(
            `/api/drones/${encodeURIComponent(droneId)}/fs/list?path=${encodeURIComponent(dirPath)}`,
            { signal },
          ), lifetime.signal,
          (attempt) => desktopWorkspaceLoads.mark(diagnosticId, 'retryCount', attempt),
        );
        if ((data as any)?.ok !== true) {
          throw new Error(String((data as any)?.error ?? 'filesystem request failed'));
        }
        if (childRequestSeqRef.current[dirPath] !== seq) return;
        const nextEntries = Array.isArray((data as any).entries) ? (((data as any).entries as DroneFsEntry[]) ?? []) : [];
        writeChildDirectoryCache(cacheKey, nextEntries);
        setChildEntriesByPath((prev) => {
          if (sameDroneFsEntries(prev[dirPath], nextEntries)) return prev;
          return { ...prev, [dirPath]: nextEntries };
        });
        setChildErrorByPath((prev) => {
          if (prev[dirPath] == null) return prev;
          return { ...prev, [dirPath]: null };
        });
      } catch (e: any) {
        desktopWorkspaceLoads.finish(diagnosticId, lifetime.signal.aborted ? 'superseded' : e?.name === 'TimeoutError' ? 'timeout' : 'error');
        if (lifetime.signal.aborted) return;
        if (childRequestSeqRef.current[dirPath] !== seq) return;
        const msg = String(e?.message ?? e ?? 'failed to load directory').trim() || 'failed to load directory';
        setChildErrorByPath((prev) => ({ ...prev, [dirPath]: msg }));
      } finally {
        if (childAbortRef.current.get(dirPath) === lifetime) childAbortRef.current.delete(dirPath);
        const forceAfterBusy = childRequestTrackerRef.current.finish(dirPath, seq);
        if (childRequestSeqRef.current[dirPath] === seq) {
          setChildLoadingByPath((prev) => {
            if (prev[dirPath] === false) return prev;
            return { ...prev, [dirPath]: false };
          });
        }
        if (forceAfterBusy && !lifetime.signal.aborted) void loadDirectory(dirPath, { force: true });
      }
    },
    [childEntriesByPath, childErrorByPath, droneId, normalizedPath],
  );

  const activeFileAncestorPaths = React.useMemo(
    () => fileAncestorDirectoryPaths(normalizedPath, activeOpenedFilePath),
    [activeOpenedFilePath, normalizedPath],
  );

  React.useEffect(() => {
    if (activeFileAncestorPaths.length === 0) return;
    setExpandedDirs((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const directoryPath of activeFileAncestorPaths) {
        if (next[directoryPath] === true) continue;
        next[directoryPath] = true;
        changed = true;
      }
      return changed ? next : prev;
    });
    for (const directoryPath of activeFileAncestorPaths) {
      void loadDirectory(directoryPath);
    }
  }, [activeFileAncestorPaths, loadDirectory, setExpandedDirs]);

  const appliedRevealRef = React.useRef<string>('');
  const scrolledRevealRef = React.useRef<object | null>(null);
  React.useEffect(() => {
    if (!reveal) { appliedRevealRef.current = ''; return; }
    const key = `${workspaceStateKey}:${reveal.sequence}`;
    if (appliedRevealRef.current === key) return;
    appliedRevealRef.current = key;
    setSelectedPaths(new Set([reveal.path]));
    selectionAnchorRef.current = reveal.path;
    const directories = workspaceExplorerRevealDirectories(normalizedPath, reveal.path, reveal.kind ?? 'directory');
    setExpandedDirs((previous) => {
      const next = { ...previous };
      for (const directory of directories) next[directory] = true;
      return next;
    });
    for (const directory of directories) void loadDirectory(directory);
  }, [reveal, workspaceStateKey, normalizedPath, loadDirectory, setExpandedDirs]);

  React.useEffect(() => {
    if (!reveal || scrolledRevealRef.current === reveal) return;
    const row = Array.from(explorerRef.current?.querySelectorAll<HTMLElement>('[data-file-explorer-path]') ?? [])
      .find((element) => element.dataset.fileExplorerPath === reveal.path);
    if (row) {
      row.querySelector<HTMLElement>('[role="treeitem"]')?.scrollIntoView({ block: 'nearest' });
      setSelectedPaths(new Set([reveal.path]));
      scrolledRevealRef.current = reveal;
    }
  }, [reveal, explorerTree, expandedDirs]);

  const toggleDirectory = React.useCallback(
    (dirPath: string) => {
      const open = expandedDirs[dirPath] === true;
      const nextOpen = !open;
      setExpandedDirs((prev) => ({ ...prev, [dirPath]: nextOpen }));
      if (nextOpen) {
        void loadDirectory(dirPath, { force: Boolean(childErrorByPath[dirPath]) });
      }
    },
    [childErrorByPath, expandedDirs, loadDirectory],
  );

  const refreshExplorer = React.useCallback(() => {
    clearChildDirectoryCacheForDrone(droneId);
    invalidateFsListCachesForDrone(droneId);
    onRefresh();
    onRefreshOpenedFile?.();
    const visibleExpandedDirs = Object.entries(expandedDirs)
      .filter(([, open]) => open)
      .map(([dirPath]) => dirPath);
    for (const dirPath of visibleExpandedDirs) {
      void loadDirectory(dirPath, { force: true });
    }
  }, [droneId, expandedDirs, loadDirectory, onRefresh, onRefreshOpenedFile]);


  const pathContainsActiveFile = React.useCallback(
    (entry: DroneFsEntry) => isPathInsideOrEqual(entry.path, activeOpenedFilePath),
    [activeOpenedFilePath],
  );

  const clearClipboardForChangedEntries = React.useCallback((changedEntries: DroneFsEntry[]) => {
    if (changedEntries.length === 0) return;
    setClipboard((prev) => {
      if (!prev) return prev;
      const hasChangedSource = prev.entries.some((clipEntry) =>
        changedEntries.some((changedEntry) => isPathInsideOrEqual(changedEntry.path, clipEntry.path)),
      );
      return hasChangedSource ? null : prev;
    });
  }, []);

  const refreshAfterMutation = React.useCallback(
    (message: string | null, plan: FilesystemMutationRefreshPlan) => {
      if (message) setActionStatus(message);
      clearChildDirectoryCacheForPlan(droneId, plan);
      for (const listingPath of plan.listingPaths) {
        invalidateFsListCacheForDirectory(droneId, listingPath);
        const activeSequence = childRequestTrackerRef.current.activeSequence(listingPath);
        if (activeSequence == null) continue;
        childRequestTrackerRef.current.invalidate(
          listingPath,
          activeSequence,
          expandedDirs[listingPath] === true,
        );
        childRequestSeqRef.current[listingPath] =
          (childRequestSeqRef.current[listingPath] ?? 0) + 1;
      }
      if (plan.listingPaths.includes(normalizedPath)) onRefresh();

      for (const subtree of plan.staleSubtrees) {
        for (const dirPath of Object.keys(childRequestSeqRef.current)) {
          if (dirPath !== subtree && !dirPath.startsWith(`${subtree.replace(/\/+$/, '')}/`)) continue;
          childRequestSeqRef.current[dirPath] = (childRequestSeqRef.current[dirPath] ?? 0) + 1;
          childRequestTrackerRef.current.cancelReplacement(dirPath);
        }
      }
      const retainUnmatched = <T,>(
        current: Record<string, T>,
        clearCollapsedListings: boolean,
      ): Record<string, T> => {
        let changed = false;
        const next: Record<string, T> = {};
        for (const [dirPath, value] of Object.entries(current)) {
          const stale = plan.staleSubtrees.some(
            (subtree) => dirPath === subtree || dirPath.startsWith(`${subtree.replace(/\/+$/, '')}/`),
          );
          const collapsedListing =
            clearCollapsedListings &&
            plan.listingPaths.includes(dirPath) &&
            expandedDirs[dirPath] !== true;
          if (stale || collapsedListing) changed = true;
          else next[dirPath] = value;
        }
        return changed ? next : current;
      };
      setChildEntriesByPath((current) => retainUnmatched(current, true));
      setChildLoadingByPath((current) => retainUnmatched(current, true));
      setChildErrorByPath((current) => retainUnmatched(current, true));
      setExpandedDirs((current) => retainUnmatched(current, false));

      for (const dirPath of plan.listingPaths) {
        if (dirPath === normalizedPath || expandedDirs[dirPath] !== true) continue;
        void loadDirectory(dirPath, { force: true });
      }
    },
    [droneId, expandedDirs, loadDirectory, normalizedPath, onRefresh, setExpandedDirs],
  );

  // The folders on screen: the root and every expanded folder whose ancestors are expanded too.
  const shownDirectories = React.useMemo(
    () => [
      normalizedPath,
      ...visibleEntries
        .filter((entry) => entry.kind === 'directory' && expandedDirs[entry.path] === true)
        .map((entry) => entry.path),
    ],
    [expandedDirs, normalizedPath, visibleEntries],
  );
  const shownDirectoriesRef = React.useRef(shownDirectories);
  shownDirectoriesRef.current = shownDirectories;
  const refreshAfterMutationRef = React.useRef(refreshAfterMutation);
  refreshAfterMutationRef.current = refreshAfterMutation;
  const directoryEventsRef = React.useRef<ReturnType<typeof subscribeDirectoryEvents> | null>(null);

  // The Hub says which shown folder gained or lost an entry, and only that folder is read again.
  React.useEffect(() => {
    if (!droneId || typeof window === 'undefined') return;
    const rereadDirectory = (directory: string) =>
      refreshAfterMutationRef.current(null, { listingPaths: [directory], staleSubtrees: [] });
    const throttle = createDirectoryRefreshThrottle(rereadDirectory, DIRECTORY_REFRESH_MIN_INTERVAL_MS);
    const rereadShownDirectories = () => {
      for (const directory of shownDirectoriesRef.current) throttle.request(directory);
    };
    const events = subscribeDirectoryEvents(droneId, shownDirectoriesRef.current, {
      onChanged: throttle.request,
      onResync: rereadShownDirectories,
    });
    directoryEventsRef.current = events;
    // Watch events can be lost (a mount edited from outside a container, an
    // overflowing kernel queue), so expanded folders are still read again now
    // and then while the app is visible. The root has its own slow re-read.
    const backstop = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const directory of shownDirectoriesRef.current.slice(1)) throttle.request(directory);
    }, DIRECTORY_BACKSTOP_INTERVAL_MS);
    return () => {
      window.clearInterval(backstop);
      throttle.cancel();
      events.close();
      directoryEventsRef.current = null;
    };
  }, [droneId]);
  const shownDirectoriesKey = shownDirectories.join('\u0000');
  React.useEffect(() => {
    directoryEventsRef.current?.setDirectories(shownDirectoriesRef.current);
  }, [shownDirectoriesKey]);

  const runAction = React.useCallback(
    async (label: string, task: () => Promise<void>) => {
      if (actionRunRef.current) return;
      actionRunRef.current = true;
      setActionLoading(true);
      setActionError(null);
      setActionStatus(`${label}...`);
      try {
        await task();
      } catch (e: any) {
        setActionError(String(e?.message ?? e ?? 'filesystem action failed'));
        setActionStatus(null);
      } finally {
        actionRunRef.current = false;
        setActionLoading(false);
      }
    },
    [],
  );

  const submitInlineAction = React.useCallback(() => {
    const value = actionInput.trim();
    if (actionLoading || !actionMode || !value) return;
    if (actionMode === 'go-to-path') {
      setActionMode(null);
      setActionInput('');
      setContextMenu(null);
      onOpenPath(normalizeContainerPathInput(value));
      return;
    }
    if (actionMode === 'create-file' || actionMode === 'create-directory') {
      void runAction(actionMode === 'create-file' ? 'Creating file' : 'Creating folder', async () => {
        const result = await runDroneFsAction(droneId, {
          action: actionMode,
          targetDir: actionTargetDirectory,
          name: value,
        });
        setActionMode(null);
        setActionInput('');
        setContextMenu(null);
        if (actionMode === 'create-file' && result.path) {
          onOpenFile({
            name: value,
            path: result.path,
            kind: 'file',
            size: 0,
            mtimeMs: null,
            ext: fileExtensionLower(value),
            isImage: false,
            isVideo: false,
          });
        }
        const createdPath = result.path ?? joinFsPath(actionTargetDirectory, value);
        refreshAfterMutation(
          `${actionMode === 'create-file' ? 'Created file' : 'Created folder'} ${value}.`,
          filesystemMutationRefreshPlan({ destinationPaths: [createdPath] }),
        );
      });
      return;
    }
    if (actionMode === 'rename' && selectedOne) {
      const previous = selectedOne;
      if (previous.name === value) {
        setActionMode(null);
        setActionInput('');
        setContextMenu(null);
        return;
      }
      void runAction('Renaming', async () => {
        const result = await runDroneFsAction(droneId, {
          action: 'rename',
          path: previous.path,
          name: value,
        });
        const nextPath = result.targetPath ?? renamedPathForEntry(previous, value, previous.path);
        if (nextPath) onRemapOpenedFilesForPathChange?.(previous.path, nextPath);
        clearClipboardForChangedEntries([previous]);
        setSelectedPaths(new Set());
        setActionMode(null);
        setActionInput('');
        setContextMenu(null);
        refreshAfterMutation(
          `Renamed ${previous.name} to ${value}.`,
          filesystemMutationRefreshPlan({
            sourcePaths: [previous.path],
            destinationPaths: nextPath ? [nextPath] : [],
          }),
        );
      });
      return;
    }
    if (actionMode === 'move' && selectedCount > 0) {
      const moving = [...actionEntries];
      void runAction('Moving', async () => {
        const destinationPaths = moving.map((entry) => joinFsPath(value, entry.name));
        const refreshPlan = filesystemMutationRefreshPlan({
          sourcePaths: moving.map((entry) => entry.path),
          destinationPaths,
        });
        const result = await runFilesystemMutationWithReconciliation(
          () => runDroneFsAction(droneId, {
            action: 'move',
            paths: moving.map((entry) => entry.path),
            targetDir: value,
          }),
          () => {
            clearClipboardForChangedEntries(moving);
            refreshAfterMutation(null, refreshPlan);
            onRefreshOpenedFile?.();
          },
        );
        const targetDir = result.targetDir ?? value;
        for (const entry of moving) {
          const nextPath = movedPathForEntry(entry, targetDir, entry.path);
          if (nextPath) onRemapOpenedFilesForPathChange?.(entry.path, nextPath);
        }
        clearClipboardForChangedEntries(moving);
        setSelectedPaths(new Set());
        setActionMode(null);
        setActionInput('');
        setContextMenu(null);
        refreshAfterMutation(
          `Moved ${moving.length} item${moving.length === 1 ? '' : 's'}.`,
          filesystemMutationRefreshPlan({
            sourcePaths: moving.map((entry) => entry.path),
            destinationPaths: moving.map((entry) => joinFsPath(targetDir, entry.name)),
          }),
        );
      });
    }
  }, [
    actionInput,
    actionLoading,
    actionMode,
    actionTargetDirectory,
    droneId,
    clearClipboardForChangedEntries,
    normalizedPath,
    onOpenFile,
    onOpenPath,
    onRemapOpenedFilesForPathChange,
    onRefreshOpenedFile,
    refreshAfterMutation,
    runAction,
    actionEntries,
    selectedCount,
    selectedOne,
  ]);

  const beginCreate = React.useCallback(
    (mode: 'create-file' | 'create-directory', entry?: DroneFsEntry | null) => {
      const targetDirectory = entry
        ? entry.kind === 'directory'
          ? entry.path
          : parentFsPath(entry.path)
        : normalizedPath;
      setContextMenu(null);
      setActionMode(mode);
      setActionInput('');
      setActionTargetDirectory(targetDirectory);
      setActionError(null);
      setActionStatus(null);
      if (entry?.kind === 'directory') {
        setExpandedDirs((current) => ({ ...current, [entry.path]: true }));
        void loadDirectory(entry.path);
      }
    },
    [loadDirectory, normalizedPath, setExpandedDirs],
  );

  const beginRename = React.useCallback((entry?: DroneFsEntry) => {
    const target = entry ?? selectedOne;
    if (!target) return;
    setSelectedPaths(new Set([target.path]));
    selectionAnchorRef.current = target.path;
    setContextMenu(null);
    setActionMode('rename');
    setActionInput(target.name);
    setActionError(null);
    setActionStatus(null);
  }, [selectedOne]);

  const cancelInlineNameAction = React.useCallback(() => {
    if (actionLoading) return;
    setActionMode(null);
    setActionInput('');
    setActionTargetDirectory(normalizedPath);
    setActionError(null);
    setActionStatus(null);
  }, [actionLoading, normalizedPath]);

  const beginMove = React.useCallback(() => {
    if (selectedCount === 0) return;
    ensureContextMenu(selectedOne);
    setActionMode('move');
    setActionInput(normalizedPath);
    setActionError(null);
    setActionStatus(null);
  }, [ensureContextMenu, normalizedPath, selectedCount, selectedOne]);

  const beginGoToPath = React.useCallback(() => {
    ensureContextMenu(null);
    setActionMode('go-to-path');
    setActionInput(normalizedPath);
    setActionError(null);
    setActionStatus(null);
  }, [ensureContextMenu, normalizedPath]);

  const deleteEntries = React.useCallback(
    (entriesToDelete: DroneFsEntry[]) => {
      if (entriesToDelete.length === 0) return;
      const preview = entriesToDelete.slice(0, 4).map((entry) => entry.name).join(', ');
      const suffix = entriesToDelete.length > 4 ? `, and ${entriesToDelete.length - 4} more` : '';
      const paths = entriesToDelete.map((entry) => entry.path);
      void (async () => {
        const confirmed = await confirmDialog({
          title: `Delete ${entriesToDelete.length} item${entriesToDelete.length === 1 ? '' : 's'}?`,
          message: `${preview}${suffix}`,
          confirmLabel: 'Delete',
          destructive: true,
        });
        if (!confirmed) return;
        if (onConfirmCloseOpenedFilesForPaths && !(await onConfirmCloseOpenedFilesForPaths(paths, 'Deleting the selected items'))) return;
        void runAction('Deleting', async () => {
        const refreshPlan = filesystemMutationRefreshPlan({ sourcePaths: paths });
        await runFilesystemMutationWithReconciliation(
          () => runDroneFsAction(droneId, {
            action: 'delete',
            paths,
          }),
          () => {
            clearClipboardForChangedEntries(entriesToDelete);
            refreshAfterMutation(null, refreshPlan);
            onRefreshOpenedFile?.();
          },
        );
        if (onCloseOpenedFilesForPaths) {
          onCloseOpenedFilesForPaths(paths);
        } else if (activeOpenedFilePath && entriesToDelete.some(pathContainsActiveFile)) {
          onCloseOpenedFile?.();
        }
        clearClipboardForChangedEntries(entriesToDelete);
        setSelectedPaths(new Set());
        refreshAfterMutation(
          `Deleted ${entriesToDelete.length} item${entriesToDelete.length === 1 ? '' : 's'}.`,
          filesystemMutationRefreshPlan({ sourcePaths: paths }),
        );
        });
      })();
    },
    [
      activeOpenedFilePath,
      clearClipboardForChangedEntries,
      droneId,
      onCloseOpenedFile,
      onCloseOpenedFilesForPaths,
      onConfirmCloseOpenedFilesForPaths,
      onRefreshOpenedFile,
      pathContainsActiveFile,
      refreshAfterMutation,
      runAction,
    ],
  );

  const copySelected = React.useCallback(() => {
    if (actionEntries.length === 0) return;
    setClipboard({ entries: actionEntries });
    setActionStatus(`Copied ${actionEntries.length} item${actionEntries.length === 1 ? '' : 's'} for paste.`);
    setActionError(null);
  }, [actionEntries]);

  const pasteClipboard = React.useCallback(() => {
    if (!clipboard || clipboard.entries.length === 0) return;
    void runAction('Pasting', async () => {
      const refreshPlan = filesystemMutationRefreshPlan({
        destinationPaths: clipboard.entries.map((entry) => joinFsPath(normalizedPath, entry.name)),
      });
      await runFilesystemMutationWithReconciliation(
        () => runDroneFsAction(droneId, {
          action: 'copy',
          paths: clipboard.entries.map((entry) => entry.path),
          targetDir: normalizedPath,
        }),
        () => refreshAfterMutation(null, refreshPlan),
      );
      refreshAfterMutation(
        `Pasted ${clipboard.entries.length} item${clipboard.entries.length === 1 ? '' : 's'}.`,
        filesystemMutationRefreshPlan({
          destinationPaths: clipboard.entries.map((entry) => joinFsPath(normalizedPath, entry.name)),
        }),
      );
    });
  }, [clipboard, droneId, normalizedPath, refreshAfterMutation, runAction]);

  React.useEffect(() => {
    setSelectedPaths((prev) => pruneSelectedPaths(prev, visibleEntries));
  }, [visibleEntries]);

  const uploadFilesToCurrentPath = React.useCallback(
    async (dropped: FileList | File[] | null | undefined) => {
      const files = Array.from(dropped ?? []);
      if (files.length === 0) return;
      const runId = uploadRunRef.current + 1;
      uploadRunRef.current = runId;
      setUploadError(null);
      setUploading(true);
      setUploadStatus(`Uploading ${files.length} file${files.length === 1 ? '' : 's'}...`);

      let uploaded = 0;
      const uploadedPaths: string[] = [];
      const failures: string[] = [];
      for (const file of files) {
        try {
          const response = await requestJson<Extract<DroneFsUploadPayload, { ok: true }>>(
            `/api/drones/${encodeURIComponent(droneId)}/fs/upload?path=${encodeURIComponent(normalizedPath)}&name=${encodeURIComponent(file.name)}`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/octet-stream' },
              body: file,
            },
          );
          uploaded += 1;
          uploadedPaths.push(response.path || joinFsPath(normalizedPath, file.name));
          if (uploadRunRef.current === runId) {
            setUploadStatus(`Uploading ${uploaded}/${files.length}...`);
          }
        } catch (e: any) {
          const status = Number(e?.status ?? 0);
          let reason = String(e?.message ?? e ?? '').trim() || 'upload failed';
          if (status === 413 && !/settings/i.test(reason)) {
            reason = `${reason} Increase "Upload max file size" in Settings.`;
          }
          failures.push(`${file.name}: ${reason}`);
        }
      }

      if (uploadRunRef.current !== runId) return;
      setUploading(false);
      if (uploaded > 0) {
        refreshAfterMutation(null, filesystemMutationRefreshPlan({ destinationPaths: uploadedPaths }));
        onRefreshOpenedFile?.();
      }
      if (failures.length === 0) {
        setUploadError(null);
        setUploadStatus(`Uploaded ${uploaded} file${uploaded === 1 ? '' : 's'} to ${normalizedPath}.`);
        return;
      }

      const failureText =
        failures.length === 1
          ? failures[0]
          : `${failures.length} uploads failed: ${failures.slice(0, 3).join(' • ')}${failures.length > 3 ? ' • ...' : ''}`;
      setUploadError(failureText);
      setUploadStatus(uploaded > 0 ? `Uploaded ${uploaded}/${files.length}.` : null);
    },
    [droneId, normalizedPath, onRefreshOpenedFile, refreshAfterMutation],
  );

  const onPanelDragEnter = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasFileDragPayload(event)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      if (!dragActive) setDragActive(true);
    },
    [dragActive],
  );

  const onPanelDragOver = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileDragPayload(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }, []);

  const onPanelDragLeave = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!dragActive) return;
      event.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragActive(false);
    },
    [dragActive],
  );

  const onPanelDrop = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasFileDragPayload(event) && (event.dataTransfer?.files?.length ?? 0) <= 0) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
      if (uploading) return;
      void uploadFilesToCurrentPath(event.dataTransfer?.files ?? null);
    },
    [uploadFilesToCurrentPath, uploading],
  );

  /** A link others can open from a document or a chat: this workspace, and the entry's path in it. */
  const copyEntryLink = React.useCallback(async (entry: DroneFsEntry) => {
    setActionError(null);
    try {
      const link = await workspaceLinkForPath({ shownId: droneId, homePath: String(homePath ?? ''), path: entry.path });
      if (!link) throw new Error('This workspace has no link.');
      if (!(await copyText(link))) throw new Error('Could not copy the link.');
      setActionStatus('Link copied');
    } catch (copyError: any) {
      setActionError(copyError?.message ?? String(copyError));
    }
  }, [droneId, homePath]);

  const downloadEntry = React.useCallback(
    (entry: DroneFsEntry) => {
      if (entry.kind !== 'file' && entry.kind !== 'directory') return;
      const href = `/api/drones/${encodeURIComponent(droneId)}/fs/download?path=${encodeURIComponent(entry.path)}`;
      const link = document.createElement('a');
      link.href = href;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
    },
    [droneId],
  );

  const openFileEntry = React.useCallback(
    (entry: DroneFsEntry) => {
      if (entry.kind !== 'file') return;
      if (onOpenFileInPanel?.(entry)) return;
      onOpenFile(entry);
    },
    [onOpenFile, onOpenFileInPanel],
  );

  const activateEntry = React.useCallback(
    (entry: DroneFsEntry, event: React.MouseEvent<HTMLElement>) => {
      selectEntryFromClick(entry, event);
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (entry.kind === 'directory') {
        toggleDirectory(entry.path);
      } else if (entry.kind === 'file') {
        openFileEntry(entry);
      }
    },
    [openFileEntry, selectEntryFromClick, toggleDirectory],
  );

  const openEntryContextMenu = React.useCallback(
    (entry: DroneFsEntry, event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (!selectedPaths.has(entry.path)) {
        setSelectedPaths(new Set([entry.path]));
        selectionAnchorRef.current = entry.path;
      }
      openContextMenu(event.clientX, event.clientY, entry);
    },
    [openContextMenu, selectedPaths],
  );

  // Files and folders dragged out of the explorer (onto the canvas): the selection when the entry is in it.
  const startEntryDrag = (entry: DroneFsEntry, event: React.DragEvent<HTMLElement>) => {
    const dragged = selectedPaths.has(entry.path)
      ? visibleEntries.filter((candidate) => selectedPaths.has(candidate.path))
      : [entry];
    event.dataTransfer.effectAllowed = 'copyLink';
    setFsEntriesDragData(event.dataTransfer, droneId, dragged.map((candidate) => ({ path: candidate.path, directory: candidate.kind === 'directory' })), String(homePath ?? ''));
    event.dataTransfer.setData('text/plain', dragged.map((candidate) => candidate.path).join('\n'));
  };

  const inlineNameMode =
    actionMode === 'create-file' || actionMode === 'create-directory' || actionMode === 'rename'
      ? actionMode
      : null;
  const contextActionMode =
    actionMode === 'move' || actionMode === 'go-to-path' ? actionMode : null;

  function renderInlineCreateRow(): React.ReactNode {
    if (inlineNameMode !== 'create-file' && inlineNameMode !== 'create-directory') return null;
    const creatingDirectory = inlineNameMode === 'create-directory';
    return (
      <div
        role="treeitem"
        aria-selected="true"
        className="relative flex w-full items-center gap-1 bg-[var(--sidebar-row-selected-bg)] pr-1 text-left text-[var(--fg)] shadow-[inset_2px_0_0_var(--accent)]"
        style={{ ...explorerRowGeometryStyle, paddingLeft: `${explorerIndentPx}px` }}
      >
        <span className="inline-flex flex-shrink-0 items-center justify-center text-[var(--muted)]" style={explorerIconSlotStyle}>
          {creatingDirectory ? (
            <IconChevron down={false} size={explorerChevronPx} />
          ) : (
            <FileTypeIcon path={actionInput || 'untitled'} size={explorerFileIconPx} />
          )}
        </span>
        <InlineExplorerNameInput
          value={actionInput}
          mode={inlineNameMode}
          loading={actionLoading}
          zoom={explorerZoom}
          onChange={setActionInput}
          onSubmit={submitInlineAction}
          onCancel={cancelInlineNameAction}
        />
      </div>
    );
  }

  function renderExplorer(nodes: FileExplorerNode[]): React.ReactNode {
    return nodes.map((node) => {
      const indentPx = explorerIndentPx;
      if (node.kind === 'directory') {
        const open = expandedDirs[node.path] === true;
        const ignored = node.entry.isGitIgnored === true;
        const childLoading = childLoadingByPath[node.path] === true;
        const childError = childErrorByPath[node.path];
        const childLoaded = Object.prototype.hasOwnProperty.call(childEntriesByPath, node.path);
        const title = `${node.path}${childLoaded && node.count != null ? ` • ${node.count} item${node.count === 1 ? '' : 's'}` : ''}`;
        const selected = selectedPaths.has(node.path);
        const renaming = inlineNameMode === 'rename' && selectedOne?.path === node.path;
        const creatingInside =
          (inlineNameMode === 'create-file' || inlineNameMode === 'create-directory') &&
          actionTargetDirectory === node.path;
        const hasSelectedDescendant = selectedDirectoryAncestors.has(node.path);

        return (
          <div
            key={`dir:${node.path}`}
            role="none"
            data-file-explorer-directory={node.path}
            data-file-explorer-path={node.path}
            className="flex flex-col"
          >
            <div className="relative w-full">
              {renaming ? (
                <div
                  role="treeitem"
                  aria-expanded={open}
                  aria-selected="true"
                  className="relative flex w-full items-center gap-1 bg-[var(--sidebar-row-selected-bg)] pr-1 text-left text-[var(--fg)] shadow-[inset_2px_0_0_var(--accent)]"
                  style={{ ...explorerRowGeometryStyle, paddingLeft: `${indentPx}px` }}
                >
                  <span className="inline-flex flex-shrink-0 items-center justify-center text-[var(--muted)]" style={explorerIconSlotStyle}>
                    <IconChevron down={open} size={explorerChevronPx} />
                  </span>
                  <InlineExplorerNameInput
                    value={actionInput}
                    mode="rename"
                    loading={actionLoading}
                    zoom={explorerZoom}
                    onChange={setActionInput}
                    onSubmit={submitInlineAction}
                    onCancel={cancelInlineNameAction}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  role="treeitem"
                  aria-expanded={open}
                  aria-selected={selected}
                  disabled={busy}
                  draggable
                  onDragStart={(event) => startEntryDrag(node.entry, event)}
                  onClick={(event) => activateEntry(node.entry, event)}
                  onContextMenu={(event) => openEntryContextMenu(node.entry, event)}
                  className={`relative flex w-full items-center gap-1 pr-1 text-left transition-colors disabled:opacity-60 ${
                    selected
                      ? 'bg-[var(--sidebar-row-selected-bg)] text-[var(--fg)] shadow-[inset_2px_0_0_var(--accent)] hover:bg-[var(--selected)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]'
                      : 'text-[var(--explorer-row-fg,var(--fg-secondary))] hover:bg-[var(--surface-strong)] hover:text-[var(--fg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]'
                  }`}
                  style={{ ...explorerRowGeometryStyle, paddingLeft: `${indentPx}px` }}
                  title={`${title}${ignored ? ' • Ignored by Git' : ''} • Click to ${open ? 'collapse' : 'expand'} • Right-click for actions`}
                >
                  <span className={`inline-flex flex-shrink-0 items-center justify-center text-[var(--muted)] ${ignored ? 'opacity-50' : ''}`} style={explorerIconSlotStyle}>
                    <IconChevron down={open} size={explorerChevronPx} />
                  </span>
                  <span className={`min-w-0 flex-1 truncate ${ignored && !selected ? 'text-[var(--muted-dim)] opacity-85' : ''}`}>
                    {node.name}
                  </span>
                  {childError ? <span className="px-1 text-caption text-[var(--red)]">Error</span> : null}
                  {childLoading ? (
                    <span className="inline-flex items-center gap-1 px-1 text-caption text-[var(--accent)]">
                      <InlineSpinner />
                      Loading
                    </span>
                  ) : null}
                </button>
              )}
            </div>
            {open ? (
              <div
                role="group"
                className="dh-file-explorer-directory-body flex flex-col border-l"
                style={{ marginLeft: `${explorerGuideOffsetPx}px` }}
                data-file-explorer-guide-selected={hasSelectedDescendant ? 'true' : undefined}
              >
                {creatingInside ? renderInlineCreateRow() : null}
                {childError ? (
                  <div className="my-0.5 px-2 py-1 text-10 text-[var(--red)]">
                    {childError}
                  </div>
                ) : null}
                {childLoading && !childLoaded ? (
                  <div className="my-0.5 px-2 py-1 text-10 text-[var(--muted)]">
                    Loading directory...
                  </div>
                ) : null}
                {childLoaded && node.children && node.children.length > 0 ? renderExplorer(node.children) : null}
                {childLoaded && !creatingInside && (!node.children || node.children.length === 0) ? (
                  <div className="my-0.5 px-2 py-1 text-10 text-[var(--muted)]">
                    Directory is empty.
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      }

      const entry = node.entry;
      const active = activeOpenedFilePath === entry.path;
      const ignored = entry.isGitIgnored === true;
      const selected = selectedPaths.has(entry.path);
      const modified = formatLocalDateTime(entry.mtimeMs);
      const openable = entry.kind === 'file';
      const renaming = inlineNameMode === 'rename' && selectedOne?.path === entry.path;
      const dictationState = renaming ? null : dictation?.stateOf(entry.path) ?? null;
      return (
        <div key={`file:${entry.path}`} data-file-explorer-path={entry.path} role="none" className="relative w-full">
          {renaming ? (
            <div
              role="treeitem"
              aria-selected="true"
              className="relative flex w-full items-center gap-1 bg-[var(--sidebar-row-selected-bg)] pr-1 text-left text-[var(--fg)] shadow-[inset_2px_0_0_var(--accent)]"
              style={{ ...explorerRowGeometryStyle, paddingLeft: `${indentPx}px` }}
            >
              <span className="inline-flex flex-shrink-0 items-center justify-center text-[var(--muted)]" style={explorerIconSlotStyle}>
                <FileTypeIcon path={actionInput || entry.path} size={explorerFileIconPx} />
              </span>
              <InlineExplorerNameInput
                value={actionInput}
                mode="rename"
                loading={actionLoading}
                zoom={explorerZoom}
                onChange={setActionInput}
                onSubmit={submitInlineAction}
                onCancel={cancelInlineNameAction}
              />
            </div>
          ) : (
            <button
              type="button"
              role="treeitem"
              aria-selected={selected}
              disabled={busy}
              draggable
              onDragStart={(event) => startEntryDrag(entry, event)}
              onClick={(event) => activateEntry(entry, event)}
              onContextMenu={(event) => openEntryContextMenu(entry, event)}
              className={`relative flex w-full items-center gap-1 pr-1 text-left transition-colors disabled:opacity-60 ${
                selected
                  ? 'dh-file-explorer-selected bg-[var(--sidebar-row-selected-bg)] text-[var(--fg)] shadow-[inset_2px_0_0_var(--accent)] hover:bg-[var(--selected)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]'
                  : active
                    ? 'dh-file-explorer-open bg-[var(--surface-soft)] text-[var(--fg)] hover:bg-[var(--surface-strong)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]'
                    : 'text-[var(--explorer-row-fg,var(--fg-secondary))] hover:bg-[var(--surface-strong)] hover:text-[var(--fg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]'
              }`}
              style={{
                ...explorerRowGeometryStyle,
                paddingLeft: `${indentPx}px`,
                ...(dictationState ? { paddingRight: `${Math.round(22 * explorerZoom)}px` } : null),
              }}
              title={`${entry.path} • ${modified}${ignored ? ' • Ignored by Git' : ''} • Right-click for actions`}
            >
              <span className={`inline-flex flex-shrink-0 items-center justify-center text-[var(--muted)] ${ignored ? 'opacity-50' : openable ? '' : 'opacity-70'}`} style={explorerIconSlotStyle}>
                <FileTypeIcon path={entry.path} size={explorerFileIconPx} />
              </span>
              <span className={`min-w-0 flex-1 truncate ${ignored && !selected && !active ? 'text-[var(--muted-dim)] opacity-85' : openable ? '' : 'opacity-70'}`}>
                {node.name}
              </span>
            </button>
          )}
          {dictationState && dictation ? (
            <FileDictationExplorerMark
              state={dictationState}
              name={node.name}
              zoom={explorerZoom}
              onToggle={() => dictation.toggle(entry)}
            />
          ) : null}
        </div>
      );
    });
  }

  const handleExplorerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.target instanceof HTMLElement && event.target.closest('[role="menu"]')) return;
    const commandKey = event.metaKey || event.ctrlKey;
    if (commandKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      setSelectedPaths((previous) => setAllVisibleSelected(visibleEntries, previous, true));
      return;
    }
    if (!readOnly && commandKey && event.key.toLowerCase() === 'c' && selectedCount > 0) {
      event.preventDefault();
      copySelected();
      return;
    }
    if (!readOnly && commandKey && event.key.toLowerCase() === 'v' && clipboard) {
      event.preventDefault();
      pasteClipboard();
      return;
    }
    if (!readOnly && event.key === 'F2' && selectedOne) {
      event.preventDefault();
      beginRename();
      return;
    }
    if (!readOnly && event.key === 'Delete' && selectedCount > 0) {
      event.preventDefault();
      deleteEntries(actionEntries);
      return;
    }
    if (event.key === 'Escape' && selectedCount > 0) {
      setSelectedPaths(new Set());
      selectionAnchorRef.current = null;
    }
  };

  const showStartupPlaceholder = Boolean(startup?.waiting) && !error && entries.length === 0;
  const startupLabel = startup?.hubPhase === 'seeding' ? 'Seeding' : 'Starting';
  const startupDetail = String(startup?.hubMessage ?? '').trim();
  const startupText = startup?.timedOut
    ? 'Still waiting for the filesystem to come online. If this keeps happening, the drone may be stuck provisioning.'
    : 'Waiting for filesystem…';
  return (
    <UiPanel
      ref={explorerRef}
      flush
      surface="alternate"
      className={`relative h-full w-full ${
        dragActive ? 'ring-1 ring-inset ring-[var(--accent-muted)]' : ''
      }`}
      onDragEnter={readOnly ? undefined : onPanelDragEnter}
      onDragOver={readOnly ? undefined : onPanelDragOver}
      onDragLeave={readOnly ? undefined : onPanelDragLeave}
      onDrop={readOnly ? undefined : onPanelDrop}
      onKeyDown={handleExplorerKeyDown}
    >
      {workspaceExplorerLocation(homePath, normalizedPath).outside ? (
        <UiPanelStatusStrip tone="info">
          <span title={normalizedPath}>Outside workspace · {normalizedPath}</span>
        </UiPanelStatusStrip>
      ) : null}
      {uploadStatus ? (
        <UiPanelStatusStrip tone="info">{uploadStatus}</UiPanelStatusStrip>
      ) : null}
      {actionStatus ? (
        <UiPanelStatusStrip tone="info">{actionStatus}</UiPanelStatusStrip>
      ) : null}
      {actionError ? (
        <UiPanelStatusStrip tone="danger">{actionError}</UiPanelStatusStrip>
      ) : null}
      {uploadError ? (
        <UiPanelStatusStrip tone="danger">{uploadError}</UiPanelStatusStrip>
      ) : null}
      {error ? (
        <UiPanelStatusStrip tone="danger">{error}</UiPanelStatusStrip>
      ) : null}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="w-full bg-[var(--panel)] flex flex-col">
          <div
            className="relative flex-1 min-h-0 overflow-auto py-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-muted)]"
            role="tree"
            aria-label="File Explorer"
            aria-multiselectable="true"
            tabIndex={0}
            onClick={(event) => {
              if (event.target !== event.currentTarget) return;
              setSelectedPaths(new Set());
              selectionAnchorRef.current = null;
            }}
            onContextMenu={(event) => {
              if (event.defaultPrevented) return;
              event.preventDefault();
              openContextMenu(event.clientX, event.clientY, null);
            }}
          >
            {showStartupPlaceholder && !startup?.timedOut ? (
              <div className="absolute inset-0" role="treeitem">
                <UiCenteredLoadingState
                  message={startupLabel}
                  description={[startupText, startupDetail].filter(Boolean).join(' ')}
                />
              </div>
            ) : showStartupPlaceholder ? (
              <UiPaneState
                kind="warning"
                title={startupLabel}
                description={[startupText, startupDetail].filter(Boolean).join(' ')}
                compact
                role="treeitem"
              />
            ) : !error && loading && explorerTree.length === 0 ? (
              <div className="absolute inset-0" role="treeitem">
                <UiCenteredLoadingState message="Loading files…" />
              </div>
            ) : !error && !loading && explorerTree.length === 0 && !inlineNameMode ? (
              <UiPaneState
                kind="empty"
                title="Directory is empty"
                description={readOnly ? undefined : 'Right-click to create a file or folder.'}
                compact
                className="absolute inset-0"
                role="treeitem"
              />
            ) : (
              <>
                {actionTargetDirectory === normalizedPath ? renderInlineCreateRow() : null}
                {renderExplorer(explorerTree)}
              </>
            )}
          </div>
        </div>
      </div>

      {contextMenu ? (
        <DroneFilesContextMenu
          menu={contextMenu}
          busy={busy}
          selectedCount={selectedCount}
          clipboardCount={clipboard?.entries.length ?? 0}
          actionMode={contextActionMode}
          actionInput={actionInput}
          actionLoading={actionLoading}
          readOnly={readOnly}
          onOpen={() => {
            const entry = contextMenu.entry;
            if (entry?.kind === 'directory') toggleDirectory(entry.path);
            if (entry?.kind === 'file') openFileEntry(entry);
            setContextMenu(null);
          }}
          onCreate={(mode) => beginCreate(mode, contextMenu.entry)}
          onRename={() => beginRename()}
          onDelete={() => {
            setContextMenu(null);
            deleteEntries(actionEntries);
          }}
          onMove={beginMove}
          onCopy={() => {
            copySelected();
            setContextMenu(null);
          }}
          onPaste={() => {
            pasteClipboard();
            setContextMenu(null);
          }}
          dictation={contextMenu.entry ? dictation?.menuItem(contextMenu.entry) : null}
          onToggleDictation={() => {
            const entry = contextMenu.entry;
            setContextMenu(null);
            if (entry) dictation?.toggle(entry);
          }}
          onCopyLink={() => {
            const entry = contextMenu.entry;
            setContextMenu(null);
            if (entry) void copyEntryLink(entry);
          }}
          onAddToTopic={topicsEnabled && contextMenu.entry && contextMenu.entry.kind !== 'other' ? () => {
            const entry = contextMenu.entry!;
            setContextMenu(null);
            chooseTopicFor({
              kind: 'items',
              items: [{ kind: 'file', browseId: droneId, path: entry.path, directory: entry.kind === 'directory' }],
              label: entry.name,
            });
          } : undefined}
          onDownload={() => {
            if (contextMenu.entry) downloadEntry(contextMenu.entry);
            setContextMenu(null);
          }}
          onRefresh={() => {
            refreshExplorer();
            setContextMenu(null);
          }}
          onGoToPath={beginGoToPath}
          onActionInputChange={setActionInput}
          onSubmitAction={submitInlineAction}
          onClose={closeContextMenu}
        />
      ) : null}

      {dragActive ? (
        <div className="pointer-events-none absolute inset-0 z-30 px-3 py-3">
          <div className="w-full h-full rounded-[var(--radius-medium)] border-2 border-dashed border-[var(--accent-muted)] bg-[var(--panel-overlay-soft)] flex items-center justify-center text-center px-4">
            <div className="text-12 text-[var(--fg-secondary)]">
              Drop files to upload into
              <div className="mt-1 font-mono text-11 text-[var(--accent)] break-all">{normalizedPath}</div>
            </div>
          </div>
        </div>
      ) : null}
    </UiPanel>
  );
}
