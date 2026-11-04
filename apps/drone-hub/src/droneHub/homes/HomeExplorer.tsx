import React from 'react';
import { formatWorkspaceLink } from '@drone/assistant-chat';
import { requestJson } from '../http';
import { DroneFilesDock } from '../files/DroneFilesDock';
import type { DroneOpenedFileState } from '../files/opened-file-types';
import type { DroneFsEntry, DroneFsListPayload } from '../types';
import { openWorkspaceLink } from '../workspaces/workspace-links';
import type { ThingHome } from './home-attachments';

const NO_OPENED_FILE: DroneOpenedFileState = {
  path: null,
  name: null,
  loading: false,
  saving: false,
  error: null,
  kind: 'text',
  mime: null,
  size: 0,
  content: '',
  dirty: false,
  mtimeMs: null,
  targetLine: null,
  targetColumn: null,
  navigationSeq: 0,
};

/**
 * A home's files as the File Explorer shows them (the same tree, with its menus and live updates), sized to sit in a
 * sidebar. A file opens in the app's editor, through the home's workspace link.
 */
export function HomeExplorer({ home, name, className = 'h-72' }: { home: ThingHome; name: string; className?: string }) {
  const [path, setPath] = React.useState('');
  const [listing, setListing] = React.useState<{ entries: DroneFsEntry[]; loading: boolean; error: string | null }>({
    entries: [],
    loading: true,
    error: null,
  });
  const root = React.useRef('');
  const request = React.useRef(0);
  const refresh = React.useCallback(async (directory: string) => {
    const current = ++request.current;
    setListing((previous) => ({ ...previous, loading: true }));
    try {
      const data = await requestJson<Extract<DroneFsListPayload, { ok: true }>>(
        `/api/drones/${encodeURIComponent(home.workspaceId)}/fs/list?path=${encodeURIComponent(directory)}`,
      );
      if (current !== request.current) return;
      if (!root.current) root.current = data.path;
      setPath(data.path);
      setListing({ entries: data.entries, loading: false, error: null });
    } catch (error) {
      if (current === request.current) setListing({ entries: [], loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  }, [home.workspaceId]);
  React.useEffect(() => {
    root.current = '';
    void refresh(home.root);
  }, [home.root, refresh]);
  const open = (entry: DroneFsEntry) => {
    if (entry.kind !== 'file') return;
    const base = root.current || home.root;
    const relative = entry.path.startsWith(`${base}/`) ? entry.path.slice(base.length + 1) : entry.name;
    openWorkspaceLink(formatWorkspaceLink({ workspace: home.workspaceId, path: relative, line: null, column: null }));
  };
  return (
    <div className={`overflow-hidden rounded-[var(--radius-medium)] border border-[var(--border-subtle)] ${className}`}>
      {path || listing.error ? (
        <DroneFilesDock
          droneId={home.workspaceId}
          droneName={name}
          droneLabel={name}
          path={path}
          homePath={root.current || path}
          entries={listing.entries}
          loading={listing.loading}
          error={listing.error}
          onOpenPath={(next) => void refresh(next)}
          onRefresh={() => void refresh(path)}
          onOpenFile={open}
          openedFile={NO_OPENED_FILE}
        />
      ) : null}
    </div>
  );
}
