import React from 'react';
import { create } from 'zustand';
import { formatWorkspaceLink } from '@drone/assistant-chat';
import { requestJson } from '../http';
import { openWorkspaceLink } from '../workspaces/workspace-links';

/** A thing's home folder (an issue's, a change request's): its workspace and where it is on the host. */
export type ThingHome = { workspaceId: string; root: string };

/** Bumped when this window saves files into a home, so lists of its files read again. */
const useHomeUploads = create<{ uploads: number }>()(() => ({ uploads: 0 }));

/** The home composers in a view save pasted and dropped files into (a change request's, an issue's). */
export const ComposerHomeContext = React.createContext<ThingHome | null>(null);

/**
 * A name for `wanted` in a folder that no file there has yet: `notes.md`, else `notes-2.md`, `notes-3.md`… Uploads
 * replace a file of the same name, so a second `pasted-text.txt` would silently change an earlier comment's.
 */
export async function freeNameInFolder(workspaceId: string, folder: string, wanted: string): Promise<string> {
  let taken: Set<string>;
  try {
    const listing = await requestJson<{ entries?: Array<{ name?: string }> }>(
      `/api/drones/${encodeURIComponent(workspaceId)}/fs/list?path=${encodeURIComponent(folder)}`,
    );
    taken = new Set((listing.entries ?? []).map((entry) => String(entry.name ?? '')));
  } catch {
    // A folder not made yet holds nothing.
    return wanted;
  }
  if (!taken.has(wanted)) return wanted;
  const dot = wanted.lastIndexOf('.');
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
  const ext = dot > 0 ? wanted.slice(dot) : '';
  for (let attempt = 2; ; attempt += 1) {
    const name = `${stem}-${attempt}${ext}`;
    if (!taken.has(name)) return name;
  }
}

/** Saves a file into a home under a name of its own; answers that name. Pasted screenshots get a dated name. */
export async function uploadToHome(home: ThingHome, file: File): Promise<string> {
  const wanted = file.name && file.name !== 'image.png'
    ? file.name
    // Two pasted in the same millisecond still get names of their own.
    : `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
  const name = await freeNameInFolder(home.workspaceId, home.root, wanted);
  const result = await requestJson<{ path?: string }>(
    `/api/drones/${encodeURIComponent(home.workspaceId)}/fs/upload?path=${encodeURIComponent(home.root)}&name=${encodeURIComponent(name)}`,
    { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file },
  );
  const saved = String(result?.path ?? '');
  return saved ? saved.split('/').pop() || name : name;
}

/** Inserts text at a textarea's cursor, through its React state setter. */
export function insertAtCursor(element: HTMLTextAreaElement | null, setText: React.Dispatch<React.SetStateAction<string>>, snippet: string): void {
  setText((value) => {
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? value.length;
    return `${value.slice(0, start)}${snippet}${value.slice(end)}`;
  });
}

/**
 * Paste and drop handlers for a Markdown textarea: files go into the home, and the text gets an image (or a link)
 * for each, by relative path. With no home, they do nothing and the browser's default happens.
 */
export function useHomeAttachments(home: ThingHome | null | undefined, insert: (snippet: string) => void, what: string) {
  const [note, setNote] = React.useState<string | null>(null);
  const addFiles = async (files: File[]) => {
    if (!home || files.length === 0) return;
    setNote(`Saving ${files.length} file${files.length === 1 ? '' : 's'} to ${what}…`);
    const snippets: string[] = [];
    try {
      for (const file of files) {
        const name = await uploadToHome(home, file);
        // encodeURI leaves parentheses, which would end the Markdown link early.
        const link = encodeURI(name).replace(/\(/g, '%28').replace(/\)/g, '%29');
        snippets.push(file.type.startsWith('image/') || file.type.startsWith('video/') ? `![${name}](${link})\n` : `[${name}](${link})\n`);
      }
      setNote(null);
    } catch (cause: any) {
      setNote(String(cause?.message ?? cause));
    }
    // The ones saved, in order, where the cursor was.
    if (snippets.length) {
      insert(snippets.join(''));
      useHomeUploads.setState((state) => ({ uploads: state.uploads + 1 }));
    }
  };
  const take = (files: FileList, event: React.SyntheticEvent) => {
    if (!home || files.length === 0) return;
    event.preventDefault();
    void addFiles([...files]);
  };
  return {
    note,
    onPaste: (event: React.ClipboardEvent<HTMLTextAreaElement>) => take(event.clipboardData.files, event),
    onDrop: (event: React.DragEvent<HTMLTextAreaElement>) => take(event.dataTransfer.files, event),
  };
}

/** A home's top files as chips that open in the explorer, and a way to open the home itself. */
export function HomeFiles({ home, listUrl, revision, emptyText }: {
  home: ThingHome;
  /** Answers { entries } for the home's top folder. */
  listUrl: string;
  revision: number;
  emptyText: string;
}) {
  const [entries, setEntries] = React.useState<Array<{ name: string; directory: boolean }> | null>(null);
  const uploads = useHomeUploads((state) => state.uploads);
  React.useEffect(() => {
    let cancelled = false;
    requestJson<{ entries?: Array<{ name: string; directory: boolean }> }>(listUrl)
      .then((result) => {
        if (!cancelled) setEntries(result.entries ?? []);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [listUrl, revision, uploads]);
  const open = (name: string) => openWorkspaceLink(formatWorkspaceLink({ workspace: home.workspaceId, path: name, line: null, column: null }));
  if (!entries) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.length === 0 ? (
        <span className="text-12 text-[var(--muted-dim)]">{emptyText}</span>
      ) : entries.map((entry) => (
        <button
          key={entry.name}
          type="button"
          onClick={() => open(entry.name)}
          className="max-w-[16rem] truncate rounded-[var(--radius-medium)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-11 text-[var(--fg-secondary)] hover:border-[var(--border)] hover:text-[var(--fg)]"
          title={`Open ${entry.name}`}
        >
          {entry.name}{entry.directory ? '/' : ''}
        </button>
      ))}
      <button
        type="button"
        onClick={() => open('')}
        className="rounded-[var(--radius-medium)] px-2 py-0.5 text-11 text-[var(--accent)] hover:underline"
      >
        Open home
      </button>
    </div>
  );
}
