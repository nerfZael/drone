import React from 'react';
import { UiDialog } from '../../ui/components/Dialog';
import { copyImageToClipboard, downloadFile } from './image-actions';
import { desktopMonacoTheme } from '../../theme';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { PortableEditorHost } from '../chat/PortableEditorHost';
import { droneHubMonacoEditorOptions } from '../files/editor-monaco-options';
import { EDITOR_ZOOM_DEFAULT_LEVEL } from '../files/editor-zoom';
import {
  defineDroneHubMonacoThemes, MonacoEditor, MonacoEditorErrorBoundary, type MonacoEditorProps,
} from '../files/monaco-editor-loader';

/** Something to look at in full: an image by URL, or text given directly or fetched when the viewer opens. */
export type ViewedAttachment =
  | {
      kind: 'image';
      name: string;
      src: string;
      fallbackSrcs?: string[];
      /** What Download saves it as, when the name is not a file name (an image's alt text). */
      fileName?: string;
    }
  | { kind: 'text'; name: string; text?: string; loadText?: () => Promise<string> };

const MAX_ZOOM = 12;
const headerButton = 'rounded px-2 py-1 text-sm text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)] disabled:opacity-40';

/** Wheel zooms around the pointer, dragging pans, double-click toggles between fit and 2×. */
function ImageViewer({ src, fallbackSrcs = [], alt, fileName, view, setView, frameHeightClass = 'h-[70vh] max-h-[calc(100dvh-8rem)]' }: {
  src: string; fallbackSrcs?: string[]; alt: string; fileName?: string; frameHeightClass?: string;
  view: { scale: number; x: number; y: number };
  setView: React.Dispatch<React.SetStateAction<{ scale: number; x: number; y: number }>>;
}) {
  const frame = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{ pointerX: number; pointerY: number; x: number; y: number } | null>(null);
  const [failed, setFailed] = React.useState(0);
  // Right-click: copy the image or download it.
  // Drawn inside the dialog (a modal ignores anything outside it), placed where the frame was right-clicked.
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 1800);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const shownSrc = [src, ...fallbackSrcs][failed] ?? src;
  const zoomAt = React.useCallback((factor: number, clientX: number, clientY: number) => {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect) return;
    // Offsets are measured from the frame centre, which is also the transform origin.
    const px = clientX - rect.left - rect.width / 2, py = clientY - rect.top - rect.height / 2;
    setView(current => zoomedView(current, factor, px, py));
  }, [setView]);
  React.useEffect(() => {
    const element = frame.current;
    if (!element) return;
    // React registers wheel listeners as passive, which cannot stop the dialog from scrolling.
    const onWheel = (event: WheelEvent) => { event.preventDefault(); zoomAt(Math.exp(-event.deltaY / 600), event.clientX, event.clientY); };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [zoomAt]);
  return <div ref={frame} aria-label="Image viewer; scroll to zoom, drag to pan" tabIndex={0}
    onContextMenu={event => {
      event.preventDefault();
      // The dialog may sit inside something with its own menu (a channel message); this one is the viewer's.
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      setMenu({ x: event.clientX - rect.left, y: event.clientY - rect.top });
    }}
    onPointerDown={event => {
      if (event.button !== 0 || (event.target as Element).closest?.('[data-image-menu]')) return;
      setMenu(null);
      drag.current = { pointerX: event.clientX, pointerY: event.clientY, x: view.x, y: view.y };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start) setView(current => ({ ...current, x: start.x + event.clientX - start.pointerX, y: start.y + event.clientY - start.pointerY }));
    }}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
    onDoubleClick={event => view.scale > 1 ? setView({ scale: 1, x: 0, y: 0 }) : zoomAt(2, event.clientX, event.clientY)}
    onKeyDown={event => {
      if (event.key === '+' || event.key === '=') setView(current => zoomedView(current, 1.25, 0, 0));
      else if (event.key === '-') setView(current => zoomedView(current, 0.8, 0, 0));
      else if (event.key === '0') setView({ scale: 1, x: 0, y: 0 });
    }}
    className={`relative flex ${frameHeightClass} touch-none select-none items-center justify-center overflow-hidden bg-[var(--surface-inset-faint)] outline-none ${view.scale > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}>
    <img src={shownSrc} alt={alt} draggable={false} onError={() => setFailed(count => Math.min(count + 1, fallbackSrcs.length))} className="max-h-full max-w-full object-contain"
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, imageRendering: view.scale >= 3 ? 'pixelated' : undefined }} />
    {notice ? <div role="status" className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-raised)] px-3 py-1.5 text-12 text-[var(--fg-secondary)] shadow-[var(--shadow-menu)]">{notice}</div> : null}
    {menu ? <ImageMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
      { label: 'Copy image', run: () => void copyImageToClipboard(shownSrc).then(() => setNotice('Image copied'), (error: unknown) => setNotice(error instanceof Error ? error.message : String(error))) },
      { label: 'Download', run: () => downloadFile(shownSrc, fileName ?? alt) },
    ]} /> : null}
  </div>;
}

/** The viewer's right-click menu, inside its frame: closes on a choice, Escape, or a press elsewhere. */
function ImageMenu({ x, y, items, onClose }: { x: number; y: number; items: Array<{ label: string; run: () => void }>; onClose: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);
  // Kept inside the frame: near its right or bottom edge it opens to the left or above.
  const [position, setPosition] = React.useState({ left: x, top: y });
  React.useLayoutEffect(() => {
    const element = ref.current;
    const frame = element?.offsetParent as HTMLElement | null;
    if (!element || !frame) return;
    const left = x + element.offsetWidth > frame.clientWidth - 4 ? Math.max(4, x - element.offsetWidth) : x;
    const top = y + element.offsetHeight > frame.clientHeight - 4 ? Math.max(4, y - element.offsetHeight) : y;
    setPosition({ left, top });
  }, [x, y]);
  React.useEffect(() => {
    const element = ref.current;
    const doc = element?.ownerDocument;
    if (!doc) return;
    element.querySelector<HTMLButtonElement>('button')?.focus();
    const onPointerDown = (event: PointerEvent) => { if (!element.contains(event.target as Node)) onClose(); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    return () => { doc.removeEventListener('pointerdown', onPointerDown, true); doc.removeEventListener('keydown', onKeyDown, true); };
  }, [onClose]);
  return <div ref={ref} data-image-menu="" role="menu" aria-label="Image" style={position}
    onKeyDown={event => event.stopPropagation()}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
    className="absolute z-20 min-w-[10rem] rounded-[var(--radius-medium)] border border-[var(--border)] bg-[var(--panel-overlay)] p-1 shadow-[var(--shadow-menu)]">
    {items.map(item => <button key={item.label} type="button" role="menuitem"
      onClick={() => { onClose(); item.run(); }}
      className="block w-full rounded-[var(--radius-small)] px-2.5 py-1.5 text-left text-13 text-[var(--fg-secondary)] hover:bg-[var(--hover)] hover:text-[var(--fg)] focus-visible:bg-[var(--hover)] focus-visible:outline-none">{item.label}</button>)}
  </div>;
}

/** Scale about a point given relative to the frame centre, so that point stays under the pointer. */
export function zoomedView(view: { scale: number; x: number; y: number }, factor: number, px: number, py: number) {
  const scale = Math.max(1, Math.min(MAX_ZOOM, view.scale * factor));
  if (scale === 1) return { scale, x: 0, y: 0 };
  const ratio = scale / view.scale;
  return { scale, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio };
}

function TextViewer({ text, name, detached }: { text: string; name: string; detached: boolean }) {
  const themeId = useDroneHubUiStore(state => state.themeId);
  const fallback = <pre className="dh-agent-activity-scrollbar h-full overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs text-[var(--fg-secondary)]">{text}</pre>;
  const options = React.useMemo<MonacoEditorProps['options']>(() => ({
    ...droneHubMonacoEditorOptions(EDITOR_ZOOM_DEFAULT_LEVEL),
    readOnly: true, domReadOnly: true, padding: { top: 12, bottom: 12 }, renderLineHighlight: 'none',
    unicodeHighlight: { nonBasicASCII: false, ambiguousCharacters: false, invisibleCharacters: true },
    // Native EditContext belongs to the creating JS window and cannot follow the floating one.
    ...(detached ? { editContext: false } : {}),
  }), [detached]);
  const editor = <div aria-label={`Contents of ${name}`} className="h-[70vh] max-h-[calc(100dvh-8rem)] w-full">
    <MonacoEditorErrorBoundary fallback={fallback}>
      <React.Suspense fallback={fallback}>
        <MonacoEditor language="plaintext" value={text} loading={fallback} beforeMount={defineDroneHubMonacoThemes}
          theme={desktopMonacoTheme(themeId).id} options={options} />
      </React.Suspense>
    </MonacoEditorErrorBoundary>
  </div>;
  return detached ? <PortableEditorHost>{editor}</PortableEditorHost> : editor;
}


/**
 * The full-size view of an attachment, shared by Companion and the drone chats: text in a read-only
 * Monaco editor, images with zoom and pan. Pass the portal container of the window the click came
 * from; in a separate window Monaco needs its portable host.
 */
export function AttachmentViewerDialog({ attachment, onClose, portalContainer }: {
  attachment: ViewedAttachment; onClose(): void; portalContainer?: HTMLElement;
}) {
  const detached = Boolean(portalContainer && portalContainer.ownerDocument !== document);
  const [view, setView] = React.useState({ scale: 1, x: 0, y: 0 });
  const [loaded, setLoaded] = React.useState<{ text: string | null; error: string | null }>({ text: null, error: null });
  const loadText = attachment.kind === 'text' ? attachment.loadText : undefined;
  React.useEffect(() => {
    if (!loadText) return;
    let cancelled = false;
    loadText().then(text => { if (!cancelled) setLoaded({ text, error: null }); }, error => { if (!cancelled) setLoaded({ text: null, error: error instanceof Error ? error.message : String(error) }); });
    return () => { cancelled = true; };
  }, [loadText]);
  const text = attachment.kind === 'text' ? attachment.text ?? loaded.text : null;
  // Images fill the window, to look at closely; text keeps a reading width. Its events stop at its edge: it is often
  // opened from inside something clickable (a message that expands on click, a channel message with its own menu),
  // and React passes a portal's events up to the component that rendered it.
  return <StopEvents><UiDialog open onClose={onClose} title={attachment.name} size={attachment.kind === 'image' ? 'fullscreen' : 'large'} hideHeader portalContainer={portalContainer} bodyClassName="min-h-0 !p-0">
    <div className="flex items-center gap-1 border-b border-[var(--border)] px-3 py-1.5">
      <span className="min-w-0 flex-1 truncate text-sm text-[var(--muted)]" title={attachment.name}>
        {attachment.name}{text != null ? ` · ${text.length.toLocaleString()} characters` : ''}
      </span>
      {attachment.kind === 'image' ? <>
        <button type="button" aria-label="Zoom out" disabled={view.scale <= 1} onClick={() => setView(current => zoomedView(current, 0.8, 0, 0))} className={headerButton}>−</button>
        <button type="button" aria-label="Reset zoom" title="Fit to window" onClick={() => setView({ scale: 1, x: 0, y: 0 })} className={`${headerButton} min-w-[3.5rem] tabular-nums`}>{Math.round(view.scale * 100)}%</button>
        <button type="button" aria-label="Zoom in" disabled={view.scale >= MAX_ZOOM} onClick={() => setView(current => zoomedView(current, 1.25, 0, 0))} className={headerButton}>+</button>
      </> : null}
      <button type="button" aria-label="Close dialog" onClick={onClose} className={headerButton}>✕</button>
    </div>
    {attachment.kind === 'image' ? <ImageViewer src={attachment.src} fallbackSrcs={attachment.fallbackSrcs} alt={attachment.name} fileName={attachment.fileName} view={view} setView={setView} frameHeightClass="h-[calc(100dvh-5.5rem)]" />
      : text != null ? <TextViewer text={text} name={attachment.name} detached={detached} />
      : <div role={loaded.error ? 'alert' : 'status'} className={`flex h-40 items-center justify-center px-6 text-center text-sm ${loaded.error ? 'text-[var(--red)]' : 'text-[var(--muted)]'}`}>{loaded.error ?? 'Loading…'}</div>}
  </UiDialog></StopEvents>;
}

/** Keeps a portal's events from reaching the components around where it was rendered; adds nothing to the layout. */
function StopEvents({ children }: { children: React.ReactNode }) {
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return <div style={{ display: 'contents' }} onClick={stop} onDoubleClick={stop} onMouseDown={stop} onMouseUp={stop}
    onPointerDown={stop} onPointerUp={stop} onContextMenu={stop} onKeyDown={stop} onKeyUp={stop} onWheel={stop}>{children}</div>;
}

/** Dialogs open in the window the click came from: the main one, or a floating or detached one. */
export function portalContainerOf(element: Element | null): HTMLElement | undefined {
  const body = element?.ownerDocument?.body;
  return body && body.ownerDocument !== document ? body : undefined;
}
