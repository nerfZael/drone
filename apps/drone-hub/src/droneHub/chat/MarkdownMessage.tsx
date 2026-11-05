import React from 'react';
import {
  MarkdownMessage as SharedMarkdownMessage,
  type MarkdownFileReference,
  type MarkdownMessageProps,
} from '@drone/assistant-markdown';
import { DesktopHighlightedCodeBlock } from './DesktopHighlightedCodeBlock';
import { linkifyIssueReferences, openIssueLink } from '../issues/issue-links';
import { linkifyChangeRequestReferences, openChangeRequestLink } from '../messages/change-request-links';
import { openChatMentionLink } from '../messages/chat-mention-links';
import { linkifyBareWorkspaceLinks } from '../messages/bare-workspace-links';
import { openWorkspaceLink } from '../workspaces/workspace-links';
import { useWorkspaceImageSources, workspaceImageKey } from '../workspaces/workspace-link-images';
import { AttachmentViewerDialog, portalContainerOf, type ViewedAttachment } from '../media/AttachmentViewerDialog';

/** A workspace link opens in the File Explorer and editor, wherever it is shown. */
function openWorkspaceFileReference(ref: MarkdownFileReference): void {
  if (ref.link) openWorkspaceLink(ref.link);
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Markdown as the desktop app shows it, the same in every place that shows messages (chats, channels, comments,
 * descriptions): highlighted code; `workspace://` links that open the file, and show the image when it is one; issue (`I-12`) and change request
 * (`CR #42`) references that open them; images that open in the image viewer (zoom with the wheel or +/−, drag to
 * pan, double-click for 2×) when clicked. A view that resolves plain paths itself (a chat, against its drone) passes
 * its own file handler; elsewhere only workspace links open, and plain paths stay text.
 */
export function MarkdownMessage(props: MarkdownMessageProps) {
  const text = React.useMemo(
    () => linkifyBareWorkspaceLinks(linkifyChangeRequestReferences(linkifyIssueReferences(props.text))),
    [props.text],
  );
  const { onOpenLink, onOpenFileReference } = props;
  const openLink = React.useCallback(
    (href: string) => openIssueLink(href) || openChangeRequestLink(href) || openChatMentionLink(href) || Boolean(onOpenLink?.(href)),
    [onOpenLink],
  );
  // Only where a link handler is wanted: one was given, or the text has issue, request or chat links.
  const handler = onOpenLink || text !== props.text || text.includes('](chat://') ? openLink : undefined;
  const workspaceImages = useWorkspaceImageSources(text);
  const { resolveImageSrc } = props;
  const resolveImage = React.useCallback((src: string) => {
    const key = workspaceImageKey(src);
    if (key) return workspaceImages[key] ?? null;
    return resolveImageSrc?.(src) ?? null;
  }, [resolveImageSrc, workspaceImages]);
  const [viewed, setViewed] = React.useState<{ attachment: ViewedAttachment; container?: HTMLElement } | null>(null);
  const openImage = React.useCallback(({ src, alt, written, element }: { src: string; alt: string; written: string; element: HTMLElement }) => {
    // Named by its alt text, else the file as the Markdown names it (not the address it loads from).
    const fileName = decodeURIComponentSafe(written.split(/[?#]/)[0]?.split('/').pop() ?? '') || undefined;
    const name = alt || fileName || 'Image';
    setViewed({ attachment: { kind: 'image', name, src, fileName }, container: portalContainerOf(element) });
  }, []);
  return (
    <>
      <SharedMarkdownMessage
        {...props}
        text={text}
        onOpenLink={handler}
        onOpenFileReference={onOpenFileReference ?? openWorkspaceFileReference}
        workspaceLinksOnly={onOpenFileReference ? props.workspaceLinksOnly : true}
        onOpenImage={props.onOpenImage ?? openImage}
        resolveImageSrc={resolveImage}
        renderCodeBlock={DesktopHighlightedCodeBlock}
      />
      {viewed ? <AttachmentViewerDialog attachment={viewed.attachment} portalContainer={viewed.container} onClose={() => setViewed(null)} /> : null}
    </>
  );
}
export type {
  MarkdownBlockCopyActionRenderer,
  MarkdownFileReference,
  MarkdownMessageProps,
  MarkdownTextMentionLink,
} from '@drone/assistant-markdown';
