import React from 'react';
import { requestJson } from '../http';

/** A thing's home folder (an issue's, a change request's): its workspace and where it is on the host. */
export type ThingHome = { workspaceId: string; root: string };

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
