import React from 'react';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import {
  buildIsolatedHtmlPreviewDocument,
  HTML_PREVIEW_IFRAME_SANDBOX,
  HTML_PREVIEW_LINK_MESSAGE,
  HTML_PREVIEW_PERMISSIONS_POLICY,
  htmlPreviewUrlFilePath,
} from './html-preview-security';
import { htmlPreviewMediaBase, useHtmlPreviewSession } from './use-html-preview-session';

// React 18's iframe types predate this Chromium attribute. Its presence gives
// the preview an ephemeral, credential-free network/storage context.
const credentiallessIframeProps = { credentialless: '' };

/**
 * Renders `source` when given (an open editor buffer, including unsaved edits);
 * otherwise the frame loads the file itself from the Hub, so file size is not
 * bounded by the Hub page's memory. Sandboxed frames run in their own process.
 */
export function IsolatedHtmlPreview({
  source,
  fileName,
  droneId,
  filePath,
  onOpenLink,
}: {
  source: string | null;
  fileName?: string | null;
  droneId?: string;
  filePath?: string;
  /**
   * Receives the authored href of a link the user clicked in the preview, and the
   * file it was clicked in when that is a page framed inside the preview.
   */
  onOpenLink?: (href: string, fromPath?: string) => void;
}) {
  // A key is an identity, never a serialization of the document. Keep the source
  // reference only, and reset consent whenever the accepted document changes.
  const [session, setSession] = React.useState({ droneId, filePath, fileName, source, id: 0 });
  let current = session;
  if (session.droneId !== droneId || session.filePath !== filePath || session.fileName !== fileName || session.source !== source) {
    current = { droneId, filePath, fileName, source, id: session.id + 1 };
    setSession(current);
  }
  return <HtmlPreviewSession key={current.id} source={source} fileName={fileName} droneId={droneId} filePath={filePath} onOpenLink={onOpenLink} />;
}

function HtmlPreviewSession({ source, fileName, droneId, filePath, onOpenLink }: { source: string | null; fileName?: string | null; droneId?: string; filePath?: string; onOpenLink?: (href: string, fromPath?: string) => void }) {
  const confirm = useAppConfirmDialog();
  const frameRef = React.useRef<HTMLIFrameElement>(null);
  const onOpenLinkRef = React.useRef(onOpenLink);
  onOpenLinkRef.current = onOpenLink;
  React.useEffect(() => {
    // Only this preview's own frame may ask; the href is resolved like any authored link.
    function handleMessage(event: MessageEvent) {
      if (!event.source || !frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const data = event.data as { type?: unknown; href?: unknown; from?: unknown } | null;
      if (data?.type !== HTML_PREVIEW_LINK_MESSAGE || typeof data.href !== 'string') return;
      // Any page in the preview can claim any page URL here. That only picks the
      // folder a relative link resolves in; it could post an absolute path anyway.
      const fromPath = droneId && typeof data.from === 'string' ? htmlPreviewUrlFilePath(data.from, htmlPreviewMediaBase(droneId)) : null;
      onOpenLinkRef.current?.(data.href, fromPath && fromPath !== filePath ? fromPath : undefined);
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [droneId, filePath]);
  const [allowExternalResources, setAllowExternalResources] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const local = Boolean(droneId && filePath);
  const preview = useHtmlPreviewSession({ droneId, filePath, allowExternalResources });
  const document = React.useMemo(() => {
    if (source == null) return null;
    if (!local) return buildIsolatedHtmlPreviewDocument(source, allowExternalResources);
    // Without a session the page still renders; only its local images are missing.
    if (!preview.url && !preview.error) return null;
    return buildIsolatedHtmlPreviewDocument(
      source,
      allowExternalResources,
      preview.url ? { baseHref: preview.url, mediaBase: htmlPreviewMediaBase(droneId!) } : undefined,
    );
  }, [source, local, droneId, allowExternalResources, preview.url, preview.error]);

  async function enableExternalResources() {
    setConfirming(true);
    try {
      if (await confirm({
        title: 'Enable external resources?',
        message: 'This reloads the preview and lets it download and run external scripts, load other resources, and make network requests. Scripts can send this file’s contents to third parties or contact services on your local network. Only enable this for HTML you trust. Browser storage and direct access to DroneHub remain blocked. This permission lasts only for the current preview; refreshing or reopening it requires confirmation again.',
        confirmLabel: 'Enable external resources',
        cancelLabel: 'Keep isolated',
        destructive: true,
      })) setAllowExternalResources(true);
    } finally {
      setConfirming(false);
    }
  }

  const isolationText = allowExternalResources
    ? 'External resources enabled: scripts and network requests can run. Storage and direct DroneHub access remain blocked. Click to return to the isolated preview.'
    : 'Isolated preview: local images and inline scripts work; external resources, network, storage, and DroneHub access are blocked. Click to enable external resources.';
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-white">
      {/* The preview's isolation, as a small shield in its corner: the page keeps the room. */}
      <button
        type="button"
        disabled={confirming}
        onClick={() => allowExternalResources ? setAllowExternalResources(false) : void enableExternalResources()}
        title={isolationText}
        aria-label={isolationText}
        aria-pressed={allowExternalResources}
        className={`absolute right-1.5 top-1.5 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full border bg-[var(--panel)] shadow-sm transition-opacity hover:opacity-100 focus-visible:opacity-100 ${
          // Enabled external resources stay plainly visible; the usual isolated state stays faint.
          allowExternalResources ? 'border-[var(--yellow)] text-[var(--yellow)]' : 'border-[var(--border-subtle)] text-[var(--green)] opacity-60'
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
          {allowExternalResources ? <path d="M12 8v4M12 16h.01" /> : <path d="M9 12l2 2 4-4" />}
        </svg>
      </button>
      {preview.error ? <div role={source == null ? 'alert' : 'status'} className="shrink-0 bg-[var(--panel-alt)] px-3 py-1.5 text-10 text-[var(--muted)]">
        {source == null ? `Could not load the preview: ${preview.error}` : `Local images are unavailable: ${preview.error}`}
      </div> : null}
      {document != null || (source == null && preview.url) ? <iframe
        key={String(allowExternalResources)}
        ref={frameRef}
        title={`${fileName || 'HTML file'} preview`}
        sandbox={HTML_PREVIEW_IFRAME_SANDBOX}
        allow={HTML_PREVIEW_PERMISSIONS_POLICY}
        referrerPolicy="no-referrer"
        {...(document != null ? { srcDoc: document } : { src: preview.url! })}
        {...credentiallessIframeProps}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      /> : preview.error ? null : <div role="status" className="p-3 text-12 text-[var(--muted)]">Loading preview…</div>}
    </div>
  );
}
