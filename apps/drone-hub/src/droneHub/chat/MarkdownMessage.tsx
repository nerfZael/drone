import React from 'react';
import {
  MarkdownMessage as SharedMarkdownMessage,
  type MarkdownMessageProps,
} from '@drone/assistant-markdown';
import { DesktopHighlightedCodeBlock } from './DesktopHighlightedCodeBlock';
import { linkifyIssueReferences, openIssueLink } from '../issues/issue-links';

/**
 * Markdown as the desktop app shows it: highlighted code, and issue references (`I-12`) as links that open the issue.
 */
export function MarkdownMessage(props: MarkdownMessageProps) {
  const text = React.useMemo(() => linkifyIssueReferences(props.text), [props.text]);
  const { onOpenLink } = props;
  const openLink = React.useCallback((href: string) => openIssueLink(href) || Boolean(onOpenLink?.(href)), [onOpenLink]);
  // Only where a link handler is wanted: one was given, or the text has issue links. Others keep their link parsing.
  const handler = onOpenLink || text !== props.text ? openLink : undefined;
  return <SharedMarkdownMessage {...props} text={text} onOpenLink={handler} renderCodeBlock={DesktopHighlightedCodeBlock} />;
}
export type {
  MarkdownBlockCopyActionRenderer,
  MarkdownFileReference,
  MarkdownMessageProps,
  MarkdownTextMentionLink,
} from '@drone/assistant-markdown';
