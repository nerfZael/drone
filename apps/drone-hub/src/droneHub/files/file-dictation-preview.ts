/**
 * The thought live dictation is hearing for a file, before it becomes a line: the editor shows it below the file's
 * text, outside the text itself, so saving the file never picks it up.
 */
const previews = new Map<string, string>();
const listeners = new Set<() => void>();

export function setFileDictationPreview(key: string, text: string): void {
  const clean = text.trim();
  if ((previews.get(key) ?? '') === clean) return;
  if (clean) previews.set(key, clean);
  else previews.delete(key);
  for (const listener of listeners) listener();
}

export function fileDictationPreview(key: string): string {
  return previews.get(key) ?? '';
}

export function subscribeFileDictationPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
