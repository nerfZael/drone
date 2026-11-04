import React from 'react';
import {
  MarkdownMessage as SharedMarkdownMessage,
  type MarkdownMessageProps,
} from '@drone/assistant-markdown';
import { DesktopHighlightedCodeBlock } from './DesktopHighlightedCodeBlock';
import { linkifyIssueReferences, openIssueLink } from '../issues/issue-links';
import { AttachmentViewerDialog, portalContainerOf, type ViewedAttachment } from '../media/AttachmentViewerDialog';

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Markdown as the desktop app shows it: highlighted code, issue references (`I-12`) as links that open the issue, and
 * images that open in the image viewer (zoom with the wheel or +/−, drag to pan, double-click for 2×) when clicked.
 */
export function MarkdownMessage(props: MarkdownMessageProps) {
  const text = React.useMemo(() => linkifyIssueReferences(props.text), [props.text]);
  const { onOpenLink } = props;
  const openLink = React.useCallback((href: string) => openIssueLink(href) || Boolean(onOpenLink?.(href)), [onOpenLink]);
  // Only where a link handler is wanted: one was given, or the text has issue links. Others keep their link parsing.
  const handler = onOpenLink || text !== props.text ? openLink : undefined;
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
        onOpenImage={props.onOpenImage ?? openImage}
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
