import { UiPaneState } from '../../ui/components';

/** What an empty board says: how cards get onto it and what the keys do. */
export function CanvasEmptyState({ droneScope, topicName, groupName = null }: {
  droneScope: boolean;
  topicName: string | null;
  /** Inside a group, workspace or folder entered from the topic. */
  groupName?: string | null;
}) {
  return (
    <UiPaneState
      kind="empty"
      title={droneScope ? 'Drone board' : groupName ?? topicName ?? 'Drone Canvas'}
      description={droneScope ? (
        <span className="block">This drone has no chats yet. Double-click to create one.</span>
      ) : groupName !== null ? (
        <>
          <span className="block">Nothing in here yet. What you drag in belongs to this group, in every topic.</span>
          <span className="mt-1 block">Backspace goes back up.</span>
        </>
      ) : topicName !== null ? (
        <>
          <span className="block">Drag in drones, chats and groups from the sidebar, files and workspaces from the File Explorer, or worktrees from the Changes explorer.</span>
          <span className="mt-1 block">A drone brings its chats; hold Alt to bring it alone. A chat comes alone; hold Alt to bring its drone too.</span>
          <span className="mt-1 block">Double-click makes a new drone; right-click, or 2, 3 or 4 held while double-clicking, a file, worktree or workspace.</span>
          <span className="mt-1 block">Delete takes cards off this topic; Shift+Delete deletes what they stand for.</span>
        </>
      ) : (
        <>
          <span className="block">Drag drones or chats from the sidebar and drop them here.</span>
          <span className="mt-1 block">
            Double-click creates a draft. Ctrl-click toggles selection; left drag selects.
          </span>
          <span className="mt-1 block">
            Esc clears selection. Delete removes cards. Shift+Delete deletes chats.
          </span>
          <span className="mt-1 block">
            Double-click a card to open its drone; F2 renames it.
          </span>
          <span className="mt-1 block">
            Ctrl/Cmd+A selects all nodes. Right-click drag pans; the wheel zooms.
          </span>
          <span className="mt-1 block">
            Copy/paste clones chat cards as chats and drone cards as drones.
          </span>
        </>
      )}
      className="pointer-events-none absolute inset-0"
    />
  );
}
