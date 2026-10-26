import type { CanvasTopicItem } from '@drone/hub-model';
import { useChatClipboardStore } from '../app/chat-clipboard-store';

/**
 * Files and worktrees copied on a canvas. With the chat clipboard it makes one clipboard: a copy of chats anywhere
 * replaces these, and a copy here replaces both.
 */
let copied: CanvasTopicItem[] = [];
let copying = false;

useChatClipboardStore.subscribe(() => {
  if (!copying) copied = [];
});

/**
 * Copies the selection: its files and worktrees here, its chats and drones on the chat clipboard (`copyChats`, when
 * there are any). With only files and worktrees, the chat clipboard is emptied and the system clipboard gets their paths.
 */
export function copyCanvasItems(items: CanvasTopicItem[], copyChats: (() => void) | null, view?: Window | null): void {
  copying = true;
  try {
    if (copyChats) copyChats();
    else useChatClipboardStore.setState({ chats: [], drones: [], droneNames: {}, text: '' });
  } finally {
    copying = false;
  }
  copied = items.filter((item) => item.kind === 'file' || item.kind === 'worktree');
  if (!copyChats && copied.length > 0) {
    const text = copied.map((item) => ('path' in item ? item.path : '')).filter(Boolean).join('\n');
    void (view ?? globalThis).navigator?.clipboard?.writeText?.(text)?.catch?.(() => {});
  }
}

export function copiedCanvasItems(): CanvasTopicItem[] {
  return copied;
}
