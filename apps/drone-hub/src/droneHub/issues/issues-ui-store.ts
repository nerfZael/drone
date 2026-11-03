import { useDesktopToolWindows } from '../app/desktop-tool-windows';
import { create } from 'zustand';
import type { IssueFilters } from './issues-api';

const STORAGE_KEY = 'drone-hub:issues:filters';
const DEFAULT_FILTERS: IssueFilters = { statuses: ['open', 'in_progress'], scopes: [], createdBy: '', assignee: '', query: '' };

function remembered(): IssueFilters {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return DEFAULT_FILTERS;
    return {
      statuses: Array.isArray(raw.statuses) ? raw.statuses : DEFAULT_FILTERS.statuses,
      scopes: Array.isArray(raw.scopes) ? raw.scopes : [],
      createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : '',
      assignee: typeof raw.assignee === 'string' ? raw.assignee : '',
      query: '',
    };
  } catch {
    return DEFAULT_FILTERS;
  }
}

/** The Issues window's filters (kept, but not the search text) and the issue open in it. */
export const useIssuesUiStore = create<{
  filters: IssueFilters;
  openNumber: number | null;
  setFilters: (patch: Partial<IssueFilters>) => void;
  open: (number: number | null) => void;
}>()((set) => ({
  filters: typeof window === 'undefined' ? DEFAULT_FILTERS : remembered(),
  openNumber: null,
  setFilters: (patch) => set((state) => {
    const filters = { ...state.filters, ...patch };
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...filters, query: '' }));
    } catch {
      // Kept only where storage works.
    }
    return { filters };
  }),
  open: (openNumber) => set({ openNumber }),
}));

/** Opens an issue in the Issues window: selects it, then asks the app to show the window. */
export const OPEN_ISSUES_PANE_EVENT = 'droneHub:issues:open';

export function openIssue(number: number): void {
  useIssuesUiStore.getState().open(number);
  if (typeof window === 'undefined') return;
  const desktopWindows = useDesktopToolWindows.getState();
  if (Object.values(desktopWindows.windows).some((item) => item.tab === 'issues')) {
    desktopWindows.open('issues');
    return;
  }
  // The open drone's workspace shows it; with none open, a desktop window does.
  const event = new Event(OPEN_ISSUES_PANE_EVENT, { cancelable: true });
  if (window.dispatchEvent(event)) desktopWindows.open('issues');
}
