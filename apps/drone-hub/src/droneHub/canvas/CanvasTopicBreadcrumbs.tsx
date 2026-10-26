import React from 'react';

/**
 * Where the canvas is inside a topic: the topic, then each group, workspace or folder gone into, and a drone's board
 * opened from there. Each crumb but the last goes back to its level.
 */
export function CanvasTopicBreadcrumbs({ crumbs, onOpen }: {
  crumbs: Array<{ key: string; label: string; title?: string }>;
  /** Back to the crumb at this index: 0 is the topic. */
  onOpen: (index: number) => void;
}) {
  if (crumbs.length < 2) return null;
  return (
    <nav aria-label="Where you are in the topic" className="flex min-w-0 flex-shrink items-center gap-0.5 overflow-hidden text-11" data-canvas-breadcrumbs="">
      {crumbs.map((crumb, index) => {
        const last = index === crumbs.length - 1;
        return (
          <React.Fragment key={crumb.key}>
            {index > 0 ? <span className="flex-shrink-0 px-0.5 text-[var(--muted-dim)]" aria-hidden="true">›</span> : null}
            {last ? (
              <span className="min-w-0 truncate font-[var(--weight-semibold)] text-[var(--fg)]" aria-current="page" title={crumb.title ?? crumb.label}>
                {crumb.label}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onOpen(index)}
                className="min-w-0 max-w-[10rem] flex-shrink truncate rounded-[var(--radius-small)] px-1 text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--fg)]"
                title={crumb.title ?? crumb.label}
              >
                {crumb.label}
              </button>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
}
