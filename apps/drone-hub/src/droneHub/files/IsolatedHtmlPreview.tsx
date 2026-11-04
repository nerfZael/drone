import React from 'react';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import {
  buildIsolatedHtmlPreviewDocument,
  HTML_PREVIEW_IFRAME_SANDBOX,
  HTML_PREVIEW_LINK_MESSAGE,
  HTML_PREVIEW_SIZE_MESSAGE,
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
  fitContent = false,
}: {
  source: string | null;
  fileName?: string | null;
  droneId?: string;
  filePath?: string;
  /**
   * The frame takes the page's height, so the page scrolls with what it sits in (a page in a description) rather
   * than in a box of its own. Without it the frame fills its parent (the editor).
   */
  fitContent?: boolean;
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
  return <HtmlPreviewSession key={current.id} source={source} fileName={fileName} droneId={droneId} filePath={filePath} onOpenLink={onOpenLink} fitContent={fitContent} />;
}

/** The tallest a fitted frame gets, and how many quick growths in a row mean the page sizes itself to the frame. */
const FIT_MAX_HEIGHT = 12_000;
const FIT_GROWTH_LIMIT = 8;
const FIT_GROWTH_WINDOW_MS = 400;
const FIT_MIN_HEIGHT = 160;

/**
 * The height a fitted frame takes from its page's reports. A page whose height follows the frame's (100vh plus a
 * margin) would grow it forever: after a run of quick growths the height stops following.
 */
function useFittedHeight(frameRef: React.RefObject<HTMLIFrameElement | null>, enabled: boolean): number | null {
  const [height, setHeight] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!enabled) return;
    let growths = 0;
    let lastGrowthAt = 0;
    let frozen = false;
    let current = 0;
    function handleMessage(event: MessageEvent) {
      if (frozen || !event.source || !frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const data = event.data as { type?: unknown; height?: unknown } | null;
      if (data?.type !== HTML_PREVIEW_SIZE_MESSAGE || typeof data.height !== 'number' || !Number.isFinite(data.height)) return;
      const next = Math.min(FIT_MAX_HEIGHT, Math.max(FIT_MIN_HEIGHT, Math.ceil(data.height)));
      if (next > current) {
        const now = Date.now();
        growths = now - lastGrowthAt < FIT_GROWTH_WINDOW_MS ? growths + 1 : 1;
        lastGrowthAt = now;
        if (growths > FIT_GROWTH_LIMIT) {
          frozen = true;
          return;
        }
      }
      current = next;
      setHeight(next);
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [enabled, frameRef]);
  return enabled ? height : null;
}

function HtmlPreviewSession({ source, fileName, droneId, filePath, onOpenLink, fitContent }: { source: string | null; fileName?: string | null; droneId?: string; filePath?: string; onOpenLink?: (href: string, fromPath?: string) => void; fitContent: boolean }) {
  const confirm = useAppConfirmDialog();
  const frameRef = React.useRef<HTMLIFrameElement>(null);
  const fittedHeight = useFittedHeight(frameRef, fitContent);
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
    <div className={`relative flex flex-col bg-white ${fitContent ? '' : 'h-full min-h-0'}`}>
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
        className={`w-full border-0 bg-white ${fitContent ? 'block' : 'min-h-0 flex-1'}`}
        style={fitContent ? { height: fittedHeight ?? FIT_MIN_HEIGHT } : undefined}
      /> : preview.error ? null : <div role="status" className="p-3 text-12 text-[var(--muted)]">Loading preview…</div>}
    </div>
  );
}
