import React from 'react';
import { ChatInput } from '../chat/ChatInput';
import { uploadChatAttachmentFile } from '../app/chat-api';
import { requestJson } from '../http';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import type { ChannelAttachmentUpload, ChannelMember, ChannelMessage } from './channels-api';
import { authorDisplay, mentionCandidates, messagePreview } from './channel-presentation';
import { MentionAutocomplete, type MentionOption } from '../messages/MentionAutocomplete';
import { ChannelAvatar } from './ChannelMessageList';
import { IconClose, IconReply } from './channel-icons';

type Props = {
  channelId: string;
  /** How the conversation is named in the composer: `#name`, or a DM's two agents. */
  label: string;
  members: ChannelMember[];
  replyTo: ChannelMessage | null;
  onCancelReply: () => void;
  onSend: (text: string, replyTo: string | null, attachments: ChannelAttachmentUpload[]) => Promise<void>;
};

/** Plain files go to the Hub ahead of the message, as a chat's do: no size cost in the message itself. */
const uploadChannelAttachmentFile = (file: File) => uploadChatAttachmentFile(requestJson, file);

/** Where a channel's unsent text and editor mode are kept, like a chat's. */
export function channelDraftKey(channelId: string): string {
  return `channel:${channelId}`;
}

/** The composer's own text box, not the editor-mode editor (which has a textarea of its own). */
function composerTextarea(target: EventTarget | null): HTMLTextAreaElement | null {
  return target instanceof HTMLElement && target.tagName === 'TEXTAREA' && !target.closest('.monaco-editor')
    ? (target as HTMLTextAreaElement)
    : null;
}

/**
 * The agent chat's composer, for a channel: voice recording and transcription, the Q/W/E/S
 * shortcuts, editor mode and dictation all work as they do in a chat. Channels carry text
 * only, so attachments are off. Around it: `@` autocomplete over members and the reply bar.
 */
export function ChannelComposer({ channelId, label, members, replyTo, onCancelReply, onSend }: Props) {
  const draftKey = channelDraftKey(channelId);
  const draft = useDroneHubUiStore((state) => state.chatInputDrafts[draftKey] ?? '');
  const setChatInputDraft = useDroneHubUiStore((state) => state.setChatInputDraft);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => setError(null), [channelId]);
  // Reply puts the caret in the composer: its text box, or the editor in editor mode.
  React.useEffect(() => {
    if (!replyTo) return;
    const root = rootRef.current;
    const editor = root?.querySelector<HTMLElement>('.monaco-editor textarea');
    const textarea = [...(root?.querySelectorAll('textarea') ?? [])].find((element) => composerTextarea(element));
    (editor ?? textarea)?.focus();
  }, [replyTo]);

  const options = (query: string): MentionOption[] =>
    mentionCandidates(members, query).map((candidate) => {
      const member = members.find((item) => item.chatId === candidate.key)!;
      return {
        key: candidate.key,
        label: candidate.label,
        detail: candidate.detail,
        hint: `@${candidate.handle}`,
        insert: `@${candidate.handle}`,
        avatar: <ChannelAvatar author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }} size="small" />,
      };
    });

  const replyDisplay = replyTo ? authorDisplay(replyTo.author) : null;
  return (
    <div ref={rootRef} className="relative shrink-0">
    <MentionAutocomplete
      draft={draft}
      setDraft={(next) => setChatInputDraft(draftKey, next)}
      options={options}
      title="Members"
      // Esc drops the reply and keeps you typing; with no reply it leaves the composer as usual.
      onEscape={() => {
        if (!replyTo) return false;
        onCancelReply();
        return true;
      }}
    >
      <ChatInput
        resetKey={draftKey}
        draftPersistenceKey={draftKey}
        focusTargetId={draftKey}
        droneName={label}
        placeholder={`Message ${label}`}
        promptError={error}
        waiting={false}
        attachmentMode="files"
        uploadAttachmentFile={uploadChannelAttachmentFile}
        mentionOptions={options}
        onSend={async (payload) => {
          const text = payload.prompt.trim();
          // Images and pasted text come with their bytes inline; plain files were uploaded ahead (uploadId).
          if (!text && !payload.attachments.length) return false;
          setError(null);
          try {
            const attachments: ChannelAttachmentUpload[] = payload.attachments.map((attachment) =>
              typeof attachment.dataBase64 === 'string'
                ? { name: attachment.name, mime: attachment.mime, size: attachment.size, dataBase64: attachment.dataBase64 }
                : { name: attachment.name, mime: attachment.mime, size: attachment.size, uploadId: attachment.uploadId! });
            await onSend(text, replyTo?.id ?? null, attachments);
            return true;
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            return false;
          }
        }}
        composerTopAction={
          replyTo && replyDisplay ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 px-1 text-11 text-[var(--muted)]">
              <IconReply className="h-3.5 w-3.5 shrink-0" />
              <span className="shrink-0">
                Replying to <span className="font-[var(--weight-semibold)] text-[var(--fg-secondary)]">{replyDisplay.name}</span>
              </span>
              <span className="min-w-0 truncate opacity-75">{messagePreview(replyTo)}</span>
              <button
                type="button"
                className="ml-auto inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-[var(--hover)] hover:text-[var(--fg)]"
                onClick={onCancelReply}
                aria-label="Cancel reply"
                title="Cancel reply (Esc)"
              >
                <IconClose className="h-3 w-3" />
              </button>
            </div>
          ) : null
        }
      />
    </MentionAutocomplete>
    </div>
  );
}
