import React from 'react';
import { createPortal } from 'react-dom';
import { EditorPaneContext, ExplorerTabControlsContext } from './editor-pane-context';
import { profileStorageKey } from '../../profile-storage';
import { WorkspaceExplorerHeader } from './WorkspaceExplorerHeader';
import {
  clampWorkspaceExplorerWidth,
  clampWorkspaceExplorerZoom,
  readWorkspaceExplorerWidth,
  readWorkspaceExplorerZoom,
  subscribeWorkspaceExplorerZoom,
  WORKSPACE_EXPLORER_WIDTH_DEFAULT_PX,
  WORKSPACE_EXPLORER_WIDTH_MAX_PX,
  WORKSPACE_EXPLORER_WIDTH_MIN_PX,
  WORKSPACE_EXPLORER_ZOOM_DEFAULT,
  WORKSPACE_EXPLORER_ZOOM_STEP,
  writeWorkspaceExplorerWidth,
  writeWorkspaceExplorerZoom,
} from './workspace-explorer-preferences';

type ExplorerSide = 'left' | 'right';

type StoredExplorerLayout = {
  side: ExplorerSide;
  width: number;
};

type DroneEditorWorkspaceProps = {
  explorer: (zoom: number) => React.ReactNode;
  editor: React.ReactNode;
  /**
   * Chooses which workspace the explorer shows; heads the explorer in every layout, from the docked explorer's own
   * tab when it has one.
   */
  switcher?: (placement: 'header' | 'tab') => React.ReactNode;
};

const EXPLORER_LAYOUT_STORAGE_KEY = profileStorageKey('droneHub.editorExplorerLayout');
const EXPLORER_DRAG_TYPE = 'application/x-drone-hub-editor-explorer';

export function DroneEditorWorkspace({ explorer, editor, switcher }: DroneEditorWorkspaceProps) {
  const pane = React.useContext(EditorPaneContext);
  const tabControls = React.useContext(ExplorerTabControlsContext);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const resizePointerIdRef = React.useRef<number | null>(null);
  const explorerDragActiveRef = React.useRef(false);
  const [layout, setLayout] = React.useState<StoredExplorerLayout>(readExplorerLayout);
  const [explorerZoom, setExplorerZoom] = React.useState(readWorkspaceExplorerZoom);
  const [dragging, setDragging] = React.useState(false);
  const [dropSide, setDropSide] = React.useState<ExplorerSide | null>(null);

  React.useEffect(
    () => subscribeWorkspaceExplorerZoom(() => setExplorerZoom(readWorkspaceExplorerZoom())),
    [],
  );

  React.useEffect(() => {
    writeWorkspaceExplorerZoom(explorerZoom);
  }, [explorerZoom]);

  const updateLayout = React.useCallback((next: StoredExplorerLayout) => {
    const normalized = normalizeExplorerLayout(next);
    setLayout(normalized);
    writeExplorerLayout(normalized);
  }, []);

  const resizeToPointer = React.useCallback(
    (clientX: number) => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const requestedWidth = layout.side === 'left' ? clientX - rect.left : rect.right - clientX;
      const width = clampExplorerWidth(requestedWidth, rect.width);
      setLayout((current) => ({ ...current, width }));
    },
    [layout.side],
  );

  const handleResizeStart = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizePointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const handleResizeMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (resizePointerIdRef.current !== event.pointerId) return;
      resizeToPointer(event.clientX);
    },
    [resizeToPointer],
  );

  const finishResize = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (resizePointerIdRef.current !== event.pointerId) return;
    resizePointerIdRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setLayout((current) => {
      writeExplorerLayout(current);
      return current;
    });
  }, []);

  const handleExplorerDragStart = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.stopPropagation();
    explorerDragActiveRef.current = true;
    setDragging(true);
    setDropSide(null);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(EXPLORER_DRAG_TYPE, 'explorer');
  }, []);

  const handleDragOver = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!explorerDragActiveRef.current && !hasExplorerDragPayload(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setDropSide(explorerSideForPointer(event.currentTarget, event.clientX));
  }, []);

  const resetExplorerDrag = React.useCallback(() => {
    explorerDragActiveRef.current = false;
    setDragging(false);
    setDropSide(null);
  }, []);

  const handleExplorerDragEnd = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      resetExplorerDrag();
    },
    [resetExplorerDrag],
  );

  const handleDrop = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!explorerDragActiveRef.current && !hasExplorerDragPayload(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const side = explorerSideForPointer(event.currentTarget, event.clientX);
      updateLayout({ ...layout, side });
      resetExplorerDrag();
    },
    [layout, resetExplorerDrag, updateLayout],
  );

  const handleResizeKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const separatorDirection = event.key === 'ArrowRight' ? 1 : -1;
      const widthDirection = layout.side === 'left' ? separatorDirection : -separatorDirection;
      const containerWidth = rootRef.current?.getBoundingClientRect().width;
      const width = clampExplorerWidth(layout.width + widthDirection * 12, containerWidth);
      updateLayout({ ...layout, width });
    },
    [layout, updateLayout],
  );

  const explorerPane = (
    <aside
      className="flex h-full min-h-0 flex-shrink-0 flex-col overflow-hidden bg-[var(--panel)]"
      style={pane === 'explorer' ? { width: '100%' } : { width: `${layout.width}px`, maxWidth: '50%' }}
      aria-label="File Explorer"
    >
      {pane === 'combined' ? <WorkspaceExplorerHeader
        title={switcher?.('header')}
        zoomControls={{
          zoom: explorerZoom,
          onDecreaseZoom: () =>
            setExplorerZoom((current) => clampWorkspaceExplorerZoom(current - WORKSPACE_EXPLORER_ZOOM_STEP)),
          onIncreaseZoom: () =>
            setExplorerZoom((current) => clampWorkspaceExplorerZoom(current + WORKSPACE_EXPLORER_ZOOM_STEP)),
          onResetZoom: () => setExplorerZoom(WORKSPACE_EXPLORER_ZOOM_DEFAULT),
        }}
        dragHandle={pane === 'combined' ? {
          onDragStart: handleExplorerDragStart,
          onDragEnd: handleExplorerDragEnd,
          title: 'Drag to move the File Explorer to the other side',
        } : undefined}
      /> : !switcher ? null : tabControls ? createPortal(switcher('tab'), tabControls) : (
        <div className="dh-utility-panel-chrome flex h-8 shrink-0 items-center border-b border-[var(--border-subtle)] px-2">{switcher('header')}</div>
      )}
      <div className="min-h-0 flex-1">{explorer(explorerZoom)}</div>
    </aside>
  );

  const resizeHandle = (
    <div
      role="separator"
      aria-label="Resize File Explorer"
      aria-orientation="vertical"
      aria-valuemin={WORKSPACE_EXPLORER_WIDTH_MIN_PX}
      aria-valuemax={WORKSPACE_EXPLORER_WIDTH_MAX_PX}
      aria-valuenow={layout.width}
      tabIndex={0}
      onPointerDown={handleResizeStart}
      onPointerMove={handleResizeMove}
      onPointerUp={finishResize}
      onPointerCancel={finishResize}
      onLostPointerCapture={finishResize}
      onKeyDown={handleResizeKeyDown}
      onDoubleClick={() => updateLayout({ ...layout, width: WORKSPACE_EXPLORER_WIDTH_DEFAULT_PX })}
      title="Drag to resize; double-click to reset"
      className="group relative z-10 h-full w-px flex-shrink-0 touch-none cursor-col-resize bg-[var(--border)] before:absolute before:inset-y-0 before:-left-1 before:w-2 hover:bg-[var(--accent-muted)] focus-visible:bg-[var(--accent)] focus-visible:outline-none"
    />
  );

  if (pane === 'explorer') return explorerPane;
  if (pane === 'editor') return <main className="h-full min-h-0 min-w-0 overflow-hidden" aria-label="File Editor">{editor}</main>;

  return (
    <div
      ref={rootRef}
      className="relative flex h-full min-h-0 w-full overflow-hidden bg-[var(--panel-alt)]"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {layout.side === 'left' ? explorerPane : null}
      {layout.side === 'left' ? resizeHandle : null}
      <main className="h-full min-h-0 min-w-0 flex-1 overflow-hidden" aria-label="File Editor">
        {editor}
      </main>
      {layout.side === 'right' ? resizeHandle : null}
      {layout.side === 'right' ? explorerPane : null}
      {dragging && dropSide ? (
        <div
          className={`pointer-events-none absolute inset-y-0 z-20 w-1/2 border-2 border-[var(--accent)] bg-[var(--accent-subtle)] ${
            dropSide === 'left' ? 'left-0' : 'right-0'
          }`}
          aria-hidden="true"
        />
      ) : null}
    </div>
  );
}

function hasExplorerDragPayload(event: React.DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types ?? []).includes(EXPLORER_DRAG_TYPE);
}

function explorerSideForPointer(element: HTMLElement, clientX: number): ExplorerSide {
  const rect = element.getBoundingClientRect();
  return resolveExplorerDropSide(rect.left, rect.width, clientX);
}

export function resolveExplorerDropSide(
  containerLeft: number,
  containerWidth: number,
  clientX: number,
): ExplorerSide {
  return clientX < containerLeft + containerWidth / 2 ? 'left' : 'right';
}

function clampExplorerWidth(width: number, containerWidth = Number.POSITIVE_INFINITY): number {
  const availableMaximum = Number.isFinite(containerWidth)
    ? Math.max(WORKSPACE_EXPLORER_WIDTH_MIN_PX, Math.floor(containerWidth / 2))
    : WORKSPACE_EXPLORER_WIDTH_MAX_PX;
  return Math.min(availableMaximum, clampWorkspaceExplorerWidth(width));
}

function normalizeExplorerLayout(raw: Partial<StoredExplorerLayout> | null | undefined): StoredExplorerLayout {
  return {
    side: raw?.side === 'right' ? 'right' : 'left',
    width: clampExplorerWidth(Number(raw?.width ?? readWorkspaceExplorerWidth())),
  };
}

function readExplorerLayout(): StoredExplorerLayout {
  if (typeof localStorage === 'undefined') {
    return { side: 'left', width: readWorkspaceExplorerWidth() };
  }
  try {
    const legacyLayout = JSON.parse(localStorage.getItem(EXPLORER_LAYOUT_STORAGE_KEY) ?? 'null') as Partial<StoredExplorerLayout> | null;
    return normalizeExplorerLayout({
      side: legacyLayout?.side,
      width: readWorkspaceExplorerWidth(),
    });
  } catch {
    return normalizeExplorerLayout(null);
  }
}

function writeExplorerLayout(layout: StoredExplorerLayout): void {
  writeWorkspaceExplorerWidth(layout.width);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(EXPLORER_LAYOUT_STORAGE_KEY, JSON.stringify(normalizeExplorerLayout(layout)));
  } catch {
    // Keep the current layout in memory if browser storage is unavailable.
  }
}
