import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentAttachmentPayload } from './agent-attachments';

/** A file name safe to keep in a home folder: its own name, no folders, nothing hidden. */
function safeName(raw: string): string {
  const base = path.basename(String(raw ?? '').replace(/\\/g, '/')).replace(/[\0\r\n]/g, '').trim();
  const name = base.replace(/^\.+/, '');
  return name || 'file';
}

/** A name not yet used in `root`: `notes.md`, else `notes-2.md`, `notes-3.md`… */
async function freeName(root: string, wanted: string): Promise<string> {
  const ext = path.extname(wanted);
  const stem = ext ? wanted.slice(0, -ext.length) : wanted;
  for (let attempt = 1; ; attempt += 1) {
    const name = attempt === 1 ? wanted : `${stem}-${attempt}${ext}`;
    try {
      await fs.access(path.join(root, name));
    } catch {
      return name;
    }
  }
}

/**
 * Saves files an agent attaches into a home (an issue's, a change request's) without replacing any there, and answers
 * the Markdown that shows them, as the composers write for pasted files: an image inline, any other file as a link,
 * by its path in the home.
 */
export async function saveFilesIntoHome(root: string, files: readonly AgentAttachmentPayload[]): Promise<string> {
  await fs.mkdir(root, { recursive: true });
  const lines: string[] = [];
  for (const file of files) {
    const name = await freeName(root, safeName(file.name));
    await fs.writeFile(path.join(root, name), Buffer.from(file.dataBase64, 'base64'), { flag: 'wx' });
    // encodeURI leaves parentheses, which would end the Markdown link early.
    const link = encodeURI(name).replace(/\(/g, '%28').replace(/\)/g, '%29');
    lines.push(file.mime.startsWith('image/') ? `![${name}](${link})` : `[${name}](${link})`);
  }
  return lines.join('\n');
}

/** A body with the files' Markdown after it. */
export function withFiles(body: string, files: string): string {
  if (!files) return body;
  return body.trim() ? `${body.trimEnd()}\n\n${files}` : files;
}
