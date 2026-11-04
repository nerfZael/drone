import React from 'react';
import { ChatInput, type ChatSendPayload } from '../chat/ChatInput';
import { uploadToHome, type ThingHome } from '../homes/home-attachments';

/** Attached files into a home: each under a free name, as Markdown that shows it. */
async function filesIntoHome(home: ThingHome, attachments: ChatSendPayload['attachments']): Promise<string> {
  const lines: string[] = [];
  for (const attachment of attachments) {
    if (typeof attachment.dataBase64 !== 'string') throw new Error(`${attachment.name} could not be read; attach it again.`);
    const bytes = Uint8Array.from(atob(attachment.dataBase64), (char) => char.charCodeAt(0));
    const name = await uploadToHome(home, new File([bytes], attachment.name, { type: attachment.mime }));
    const link = encodeURI(name).replace(/\(/g, '%28').replace(/\)/g, '%29');
    lines.push(attachment.mime.startsWith('image/') || attachment.mime.startsWith('video/') ? `![${name}](${link})` : `[${name}](${link})`);
  }
  return lines.join('\n');
}

/**
 * A Markdown field inside a form (a change request's description), in the composer the rest of the Hub writes in:
 * voice, live dictation, link picking and explorer drops. It opens in the full editor, where Enter is a new line;
 * Ctrl+Enter (or its arrow) submits the form with the text as it is. Files attached go into `home` when there is one.
 */
export function MarkdownField({ value, onChange, placeholder, home, onSubmit, submitLabel = 'Save' }: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  home?: ThingHome | null;
  onSubmit: (text: string) => Promise<void> | void;
  submitLabel?: string;
}) {
  const key = `markdown-field:${React.useId()}`;
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div data-composer-scope="" data-markdown-field="" className="[&_.dh-chat-composer]:px-0 [&_.dh-chat-composer]:pb-0">
      <ChatInput
        resetKey={key}
        focusTargetId={key}
        droneName="description"
        placeholder={placeholder}
        promptError={error}
        waiting={false}
        sendLabel={submitLabel}
        startInEditorMode
        draftValue={value}
        onDraftValueChange={onChange}
        attachmentsEnabled={Boolean(home)}
        attachmentMode="files"
        onSend={async (payload) => {
          setError(null);
          try {
            const files = home && payload.attachments.length ? await filesIntoHome(home, payload.attachments) : '';
            const text = files ? (payload.prompt.trim() ? `${payload.prompt.trimEnd()}\n\n${files}` : files) : payload.prompt;
            // The composer takes its text out as it sends; the form keeps it (with the files) until it closes.
            onChange(text);
            await onSubmit(text);
            return true;
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            return false;
          }
        }}
      />
    </div>
  );
}
