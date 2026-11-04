import React from 'react';
import { create } from 'zustand';
import { requestJson } from '../http';
import { readDesktopFile } from '../files/read-desktop-file';
import { subscribeFileEvents } from '../files/workspace-events';
import { IsolatedHtmlPreview } from '../files/IsolatedHtmlPreview';
import { openWorkspaceLink } from '../workspaces/workspace-links';
import { formatWorkspaceLink } from '@drone/assistant-chat';
import type { ThingHome } from './home-attachments';

/** The file at a home's root that, when there, is shown as the thing's page. */
export const HOME_PAGE_FILE = 'index.html';

/** A text file in a workspace, read again whenever it changes: its text, null when it isn't there, undefined while read. */
export function useWorkspaceTextFile(workspaceId: string | null | undefined, filePath: string | null | undefined): string | null | undefined {
  const [state, setState] = React.useState<{ key: string; text: string | null } | null>(null);
  const key = `${workspaceId ?? ''}\u0000${filePath ?? ''}`;
  React.useEffect(() => {
    if (!workspaceId || !filePath) return;
    let cancelled = false;
    let reading = 0;
    const read = () => {
      const seq = ++reading;
      readDesktopFile(requestJson, workspaceId, filePath)
        .then((result) => {
          if (cancelled || seq !== reading) return;
          const content = result.kind === 'text' ? (result as { content?: unknown }).content : null;
          setState({ key, text: typeof content === 'string' ? content : null });
        })
        .catch(() => {
          if (!cancelled && seq === reading) setState({ key, text: null });
        });
    };
    read();
    // Agents edit these files; the view follows. A snapshot repeating a revision already seen (a reconnection with
    // nothing new) isn't read again; a file that appears comes as a snapshot or a change and is.
    let revision: string | undefined;
    const stop = subscribeFileEvents(workspaceId, filePath, (event) => {
      if (event.event === 'deleted') {
        revision = undefined;
        setState({ key, text: null });
        return;
      }
      if (event.event !== 'changed' && event.event !== 'snapshot') return;
      const repeat = event.revision !== undefined && event.revision === revision;
      revision = event.revision;
      if (!repeat) read();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [workspaceId, filePath, key]);
  if (!workspaceId || !filePath) return null;
  return state?.key === key ? state.text : undefined;
}

/** A link's path as a file path: `my%20shot.png` is `my shot.png`; one that doesn't decode stays as written. */
export function decodedPath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function joinRoot(root: string, name: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${name}`;
}

/** A home's page (index.html at its root), read again when it changes: see useWorkspaceTextFile. */
export function useHomePage(home: ThingHome | null | undefined): string | null | undefined {
  return useWorkspaceTextFile(home?.workspaceId, home ? joinRoot(home.root, HOME_PAGE_FILE) : null);
}

/** Relative images and videos in Markdown kept in a home (a Topic's status.md) load from the home. */
export function homeMediaResolver(home: ThingHome): (src: string) => string | null {
  return (src) => {
    const value = String(src ?? '').trim();
    if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) return null;
    const absolute = joinRoot(home.root, decodedPath(value.split(/[?#]/)[0] ?? '').replace(/^\.?\//, ''));
    return `/api/drones/${encodeURIComponent(home.workspaceId)}/fs/media?path=${encodeURIComponent(absolute)}`;
  };
}

export type PageViewKind = 'issue' | 'change-request' | 'topic';
type PageViewChoice = 'page' | 'other';

const STORAGE_KEY = 'drone-hub:page-view';

function rememberedChoices(): Partial<Record<PageViewKind, PageViewChoice>> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Page or the other view, chosen once per kind (every issue, every change request, every Topic), not per thing. */
const usePageViewChoices = create<{
  choices: Partial<Record<PageViewKind, PageViewChoice>>;
  choose: (kind: PageViewKind, choice: PageViewChoice) => void;
}>()((set) => ({
  choices: typeof window === 'undefined' ? {} : rememberedChoices(),
  choose: (kind, choice) => set((state) => {
    const choices = { ...state.choices, [kind]: choice };
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(choices));
    } catch {
      // Kept for this window only.
    }
    return { choices };
  }),
}));

function ViewTab({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={`rounded-[var(--radius-small)] px-2 py-0.5 text-11 ${selected ? 'bg-[var(--surface-strong)] text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'}`}
    >
      {children}
    </button>
  );
}

/**
 * A thing's page beside its own text: when its home has an `index.html` at the root, that page (rendered like the
 * editor's HTML preview) and the other view (its description, a Topic's status) get tabs, and the pick is kept for
 * every thing of the kind. Without the page there are no tabs: the other view shows as it is.
 * `actions` sit beside the tabs while the other view shows (its Edit button).
 */
export function HomePageSwitch(props: Omit<React.ComponentProps<typeof HomePageSwitchView>, 'page'>) {
  const page = useHomePage(props.home);
  return <HomePageSwitchView {...props} page={page} />;
}

/** HomePageSwitch with the page already read (useHomePage), for views that also decide by it. */
export function HomePageSwitchView({
  kind,
  home,
  page,
  otherLabel,
  other,
  actions,
}: {
  kind: PageViewKind;
  home: ThingHome | null | undefined;
  page: string | null | undefined;
  otherLabel: string;
  other: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const pagePath = home ? joinRoot(home.root, HOME_PAGE_FILE) : null;
  const remembered = usePageViewChoices((state) => state.choices[kind]);
  const choose = usePageViewChoices((state) => state.choose);
  // Still finding out whether there is a page: show nothing yet rather than the other view flashing first, unless
  // the other view is the one picked anyway.
  if (home && page === undefined && remembered !== 'other') return <div className="min-h-8" aria-busy="true" />;
  if (!home || page == null) {
    return (
      <div className="flex flex-col gap-2">
        {actions ? <div className="flex items-center justify-end gap-2">{actions}</div> : null}
        {other}
      </div>
    );
  }
  const showPage = remembered !== 'other';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1" role="tablist" aria-label="View">
        <ViewTab selected={showPage} onClick={() => choose(kind, 'page')}>Page</ViewTab>
        <ViewTab selected={!showPage} onClick={() => choose(kind, 'other')}>{otherLabel}</ViewTab>
        <div className="ml-auto flex items-center gap-2">
          {showPage ? (
            <button
              type="button"
              onClick={() => openWorkspaceLink(formatWorkspaceLink({ workspace: home.workspaceId, path: HOME_PAGE_FILE, line: null, column: null }))}
              className="text-11 text-[var(--accent)] hover:underline"
              title={`Open ${HOME_PAGE_FILE} in the editor`}
            >
              Edit page
            </button>
          ) : actions}
        </div>
      </div>
      {showPage ? (
        // The page takes its own height and scrolls with the view it is in, like the description would.
        <div className="overflow-hidden rounded-[var(--radius-medium)] border border-[var(--border-subtle)]">
          <IsolatedHtmlPreview source={page} fileName={HOME_PAGE_FILE} droneId={home.workspaceId} filePath={pagePath!} fitContent />
        </div>
      ) : other}
    </div>
  );
}
