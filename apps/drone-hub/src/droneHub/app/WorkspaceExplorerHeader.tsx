import React from 'react';
import { UiToolbarButton, UiToolbarGroup } from '../../ui/components';
import {
  WORKSPACE_EXPLORER_ZOOM_MAX,
  WORKSPACE_EXPLORER_ZOOM_MIN,
} from './workspace-explorer-preferences';

type WorkspaceExplorerHeaderProps = {
  /** Shown in place of the "Files" label (the workspace switcher). */
  title?: React.ReactNode;
  /** Zoom buttons, left out where the keyboard shortcuts alone size the explorer. */
  zoomControls?: {
    zoom: number;
    onDecreaseZoom: () => void;
    onIncreaseZoom: () => void;
    onResetZoom: () => void;
  };
  dragHandle?: {
    onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
    onDragEnd: (event: React.DragEvent<HTMLDivElement>) => void;
    title: string;
  };
};

export function WorkspaceExplorerHeader({
  title,
  zoomControls,
  dragHandle,
}: WorkspaceExplorerHeaderProps) {
  return (
    <div className="dh-utility-panel-chrome flex h-8 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-2">
      <div
        draggable={Boolean(dragHandle)}
        onDragStart={dragHandle?.onDragStart}
        onDragEnd={dragHandle?.onDragEnd}
        title={dragHandle?.title}
        className={`flex h-full min-w-0 flex-1 items-center ${
          dragHandle ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        {title ?? <span className="text-ui font-[var(--weight-emphasis)] text-[var(--fg-secondary)]">Files</span>}
      </div>
      {zoomControls ? <UiToolbarGroup label="Explorer zoom">
        <UiToolbarButton
          size="xsmall"
          onClick={zoomControls.onDecreaseZoom}
          disabled={zoomControls.zoom <= WORKSPACE_EXPLORER_ZOOM_MIN}
          className="w-5 px-0"
          title="Decrease explorer zoom"
        >
          −
        </UiToolbarButton>
        <UiToolbarButton
          size="xsmall"
          onClick={zoomControls.onResetZoom}
          className="min-w-9 px-1 font-mono"
          title="Reset explorer zoom"
        >
          {Math.round(zoomControls.zoom * 100)}%
        </UiToolbarButton>
        <UiToolbarButton
          size="xsmall"
          onClick={zoomControls.onIncreaseZoom}
          disabled={zoomControls.zoom >= WORKSPACE_EXPLORER_ZOOM_MAX}
          className="w-5 px-0"
          title="Increase explorer zoom"
        >
          +
        </UiToolbarButton>
      </UiToolbarGroup> : null}
    </div>
  );
}
