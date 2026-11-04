import React from 'react';
import { formatWorkspaceLink, workspaceLinkPath } from '@drone/assistant-chat';
import { UiDialog, UiInput, UiMenuSelect } from '../../ui/components';
import { requestJson } from '../http';
import { profileStorageKey } from '../../profile-storage';
import { FileTypeIcon } from '../files/FileTypeIcon';
import { loadBrowsableWorkspaces, type BrowsableWorkspace } from './workspaces-client';

const LAST_WORKSPACE_KEY = profileStorageKey('droneHub.linkFilePicker.workspace');

type Found = { path: string; name: string; relativePath: string | null };

function readLast(): string {
  try {
    return globalThis.localStorage?.getItem(LAST_WORKSPACE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeLast(browseId: string): void {
  try {
    globalThis.localStorage?.setItem(LAST_WORKSPACE_KEY, browseId);
  } catch {
    // Remembered for this session only.
  }
}

/**
 * Finds a file in a workspace by name and answers a workspace link to it, for a message: readers open it live (and
 * get the copy kept when the message was sent if they cannot). The workspace picked last is picked again.
 */
export function LinkFilePicker({ onPick, onClose, portalContainer }: {
  onPick: (link: { name: string; link: string }) => void;
  onClose: () => void;
  portalContainer?: HTMLElement;
}) {
  const [workspaces, setWorkspaces] = React.useState<BrowsableWorkspace[]>([]);
  const [browseId, setBrowseId] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [found, setFound] = React.useState<{ root: string; entries: Found[] } | null>(null);
  const [active, setActive] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void loadBrowsableWorkspaces()
      .then((list) => {
        if (cancelled) return;
        setWorkspaces(list);
        const last = readLast();
        setBrowseId(list.some((item) => item.browseId === last) ? last : list[0]?.browseId ?? '');
      })
      .catch((cause) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (!browseId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void requestJson<{ root?: string; entries?: Found[] }>(
        `/api/drones/${encodeURIComponent(browseId)}/fs/search?query=${encodeURIComponent(query.trim())}&limit=60`,
        { signal: controller.signal },
      )
        .then((data) => {
          setFound({ root: String(data?.root ?? ''), entries: Array.isArray(data?.entries) ? data.entries : [] });
          setActive(0);
          setError(null);
        })
        .catch((cause) => {
          if ((cause as Error)?.name === 'AbortError') return;
          setFound(null);
          setError(cause instanceof Error ? cause.message : String(cause));
        });
    }, 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [browseId, query]);

  const workspace = workspaces.find((item) => item.browseId === browseId);
  const entries = found?.entries ?? [];
  const pick = (entry: Found | undefined) => {
    if (!entry || !workspace || !found) return;
    writeLast(workspace.browseId);
    const path = workspaceLinkPath(found.root, entry.path);
    onPick({ name: entry.name || path.split('/').pop() || path, link: formatWorkspaceLink({ workspace: workspace.id, path, line: null, column: null }) });
  };

  return (
    <UiDialog
      open
      onClose={onClose}
      title="Link a file"
      description="Readers open it live; anyone who cannot gets the copy kept when you send."
      size="small"
      initialFocusRef={inputRef}
      portalContainer={portalContainer}
    >
      <div className="grid gap-2" data-link-file-picker="">
        <UiMenuSelect
          variant="form"
          value={browseId}
          entries={workspaces.map((item) => ({ value: item.browseId, label: item.name, title: item.path ?? item.name, searchText: `${item.name} ${item.path ?? ''}` }))}
          onValueChange={(next) => {
            setBrowseId(next);
            inputRef.current?.focus();
          }}
          triggerLabel={workspace?.name ?? 'Pick a workspace'}
        />
        <UiInput
          ref={inputRef}
          value={query}
          placeholder="Search files by name"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((index) => Math.min(entries.length - 1, index + 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((index) => Math.max(0, index - 1));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              pick(entries[active]);
            }
          }}
        />
        <div className="max-h-72 overflow-y-auto" role="listbox" aria-label="Files">
          {entries.map((entry, index) => {
            const shown = String(entry.relativePath || entry.path);
            const dir = shown.includes('/') ? shown.slice(0, shown.lastIndexOf('/')) : '';
            return (
              <button
                key={entry.path}
                type="button"
                role="option"
                aria-selected={index === active}
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(entry)}
                className={`flex h-7 w-full min-w-0 items-center gap-2 rounded-[var(--radius-small)] px-2 text-left text-12 ${
                  index === active ? 'bg-[var(--selected)] text-[var(--fg)]' : 'text-[var(--fg-secondary)]'
                }`}
              >
                <FileTypeIcon path={entry.name} className="shrink-0" size={14} />
                <span className="shrink-0 truncate">{entry.name}</span>
                {dir ? <span className="min-w-0 truncate text-11 text-[var(--muted-dim)]">{dir}</span> : null}
              </button>
            );
          })}
          {found && !entries.length ? <p className="px-2 py-1 text-12 text-[var(--muted)]">No files match.</p> : null}
        </div>
        {error ? <p className="text-12 text-[var(--red)]" role="alert">{error}</p> : null}
      </div>
    </UiDialog>
  );
}
