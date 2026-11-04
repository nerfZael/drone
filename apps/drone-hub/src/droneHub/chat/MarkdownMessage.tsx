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

/** A workspace link opens in the File Explorer and editor, wherever it is shown. */
function openWorkspaceFileReference(ref: MarkdownFileReference): void {
  if (ref.link) openWorkspaceLink(ref.link);
}

/**
 * Markdown as the desktop app shows it, the same in every place that shows messages (chats, channels, comments,
 * descriptions): highlighted code; `workspace://` links that open the file; issue (`I-12`) and change request
 * (`CR #42`) references that open them. A view that resolves plain paths itself (a chat, against its drone) passes its
 * own file handler; elsewhere only workspace links open, and plain paths stay text.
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
  // Only where a link handler is wanted: one was given, or the text has issue or request links.
  const handler = onOpenLink || text !== props.text || text.includes('](chat://') ? openLink : undefined;
  return (
    <SharedMarkdownMessage
      {...props}
      text={text}
      onOpenLink={handler}
      onOpenFileReference={onOpenFileReference ?? openWorkspaceFileReference}
      workspaceLinksOnly={onOpenFileReference ? props.workspaceLinksOnly : true}
      renderCodeBlock={DesktopHighlightedCodeBlock}
    />
  );
}
export type {
  MarkdownBlockCopyActionRenderer,
  MarkdownFileReference,
  MarkdownMessageProps,
  MarkdownTextMentionLink,
} from '@drone/assistant-markdown';
