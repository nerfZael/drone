import React from 'react';
import { UiButton, UiDialog, UiInput, UiMenuSelect, type UiMenuSelectEntry } from '../../ui/components';

/** What the canvas can make besides chats and drones, from its menu or a double-click with 2, 3 or 4 held. */
export type CanvasCreateKind = 'file' | 'worktree' | 'workspace';

export const CANVAS_CREATE_LABEL: Record<CanvasCreateKind, string> = {
  file: 'New file',
  worktree: 'New worktree',
  workspace: 'New workspace',
};

export type CanvasCreateValues =
  | { kind: 'file'; browseId: string; folder: string; name: string; directory: boolean }
  | { kind: 'worktree'; droneId: string; branch: string; base: string }
  | { kind: 'workspace'; name: string };

type Option = { value: string; label: string; detail?: string };

/**
 * Asks for what a new thing needs: where a file goes and its name, which drone's repository a worktree is of and its
 * branch, or a workspace's name. `onCreate` makes it; an error it throws shows here and the dialog stays.
 */
export function CanvasCreateDialog({ kind, workspaces, folderOf, drones, branchesOf, initial, onCancel, onCreate }: {
  kind: CanvasCreateKind;
  /** Workspaces a file can go in (browse id, name). */
  workspaces: Option[];
  /** Where a workspace's files start, for the folder field. */
  folderOf: (browseId: string) => string;
  /** Drones with a repository, for a worktree. */
  drones: Option[];
  /** What a new worktree's branch can start from: the drone's branches and worktrees. */
  branchesOf: (droneId: string) => Promise<Option[]>;
  initial?: { browseId?: string; folder?: string; droneId?: string; base?: string };
  onCancel: () => void;
  onCreate: (values: CanvasCreateValues) => Promise<void>;
}) {
  const [browseId, setBrowseId] = React.useState(initial?.browseId ?? workspaces[0]?.value ?? '');
  const [folder, setFolder] = React.useState(initial?.folder ?? (initial?.browseId ?? workspaces[0]?.value ? folderOf(initial?.browseId ?? workspaces[0]!.value) : '/'));
  const [droneId, setDroneId] = React.useState(initial?.droneId ?? drones[0]?.value ?? '');
  const [bases, setBases] = React.useState<Option[]>([]);
  const [base, setBase] = React.useState(initial?.base ?? '');
  const [name, setName] = React.useState('');
  const [directory, setDirectory] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const nameRef = React.useRef<HTMLInputElement | null>(null);

  // The workspaces may be listed after the dialog opens: the first one is picked then.
  React.useEffect(() => {
    if (kind !== 'file' || browseId || workspaces.length === 0) return;
    setBrowseId(workspaces[0]!.value);
    if (!initial?.folder) setFolder(folderOf(workspaces[0]!.value));
  }, [browseId, folderOf, initial?.folder, kind, workspaces]);
  // As may the drones a worktree can be of.
  React.useEffect(() => {
    if (kind === 'worktree' && !droneId && drones.length > 0) setDroneId(drones[0]!.value);
  }, [droneId, drones, kind]);

  React.useEffect(() => {
    if (kind !== 'worktree' || !droneId) return;
    let cancelled = false;
    void branchesOf(droneId).then((options) => {
      if (cancelled) return;
      setBases(options);
      setBase((current) => (current && options.some((option) => option.value === current) ? current : options[0]?.value ?? ''));
    }).catch((err: any) => { if (!cancelled) setError(err?.message ?? String(err)); });
    return () => { cancelled = true; };
  }, [branchesOf, droneId, kind]);

  const entries = (options: Option[]): UiMenuSelectEntry[] =>
    options.map((option) => ({ value: option.value, label: option.label, title: option.detail ?? option.label, searchText: `${option.label} ${option.detail ?? ''}` }));
  const ready = name.trim() && (kind === 'workspace' || (kind === 'file' ? browseId && folder.trim() : droneId));

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === 'file') await onCreate({ kind, browseId, folder: folder.trim() || '/', name: name.trim(), directory });
      else if (kind === 'worktree') await onCreate({ kind, droneId, branch: name.trim(), base });
      else await onCreate({ kind, name: name.trim() });
    } catch (err: any) {
      setError(err?.message ?? String(err));
      setBusy(false);
    }
  };

  const label = (text: string) => (
    <span className="text-10 font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--muted-dim)]" style={{ fontFamily: 'var(--display)' }}>{text}</span>
  );

  return (
    <UiDialog
      open
      onClose={onCancel}
      title={CANVAS_CREATE_LABEL[kind]}
      description={kind === 'file'
        ? 'Made in the folder you pick, and put on the board where you asked.'
        : kind === 'worktree'
          ? 'A new branch, checked out in its own folder beside the drone\'s checkout.'
          : 'A new folder in your workspaces directory, which agents can be given and the File Explorer can show.'}
      size="small"
      showCloseButton={false}
      initialFocusRef={nameRef}
      footer={(
        <>
          <UiButton onClick={onCancel} size="medium">Cancel</UiButton>
          <UiButton onClick={() => void submit()} variant="primary" size="medium" disabled={!ready || busy} data-canvas-create-submit="">
            {busy ? 'Making…' : 'Make'}
          </UiButton>
        </>
      )}
    >
      <form
        className="grid gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {kind === 'file' ? (
          <>
            <label className="grid gap-1">
              {label('Workspace')}
              <UiMenuSelect variant="form" value={browseId} entries={entries(workspaces)}
                onValueChange={(next) => { setBrowseId(next); setFolder(folderOf(next)); }}
                triggerLabel={workspaces.find((option) => option.value === browseId)?.label ?? 'Pick a workspace'} />
            </label>
            <label className="grid gap-1">
              {label('Folder')}
              <UiInput value={folder} onChange={(event) => setFolder(event.target.value)} className="font-mono text-11" />
            </label>
          </>
        ) : null}
        {kind === 'worktree' ? (
          <>
            <label className="grid gap-1">
              {label('Drone')}
              <UiMenuSelect variant="form" value={droneId} entries={entries(drones)} onValueChange={setDroneId}
                triggerLabel={drones.find((option) => option.value === droneId)?.label ?? 'Pick a drone'} />
            </label>
            <label className="grid gap-1">
              {label('From')}
              <UiMenuSelect variant="form" value={base} entries={entries(bases)} onValueChange={setBase}
                triggerLabel={bases.find((option) => option.value === base)?.label ?? (bases.length ? 'Pick a branch' : 'Loading…')} />
            </label>
          </>
        ) : null}
        <label className="grid gap-1">
          {label(kind === 'worktree' ? 'New branch' : 'Name')}
          <UiInput ref={nameRef} value={name} onChange={(event) => setName(event.target.value)}
            placeholder={kind === 'worktree' ? 'feature/name' : kind === 'file' ? (directory ? 'folder' : 'notes.md') : 'Research'}
            data-canvas-create-name="" />
        </label>
        {kind === 'file' ? (
          <label className="flex items-center gap-2 text-12 text-[var(--fg-secondary)]">
            <input type="checkbox" checked={directory} onChange={(event) => setDirectory(event.target.checked)} />
            A folder
          </label>
        ) : null}
        {error ? <div className="text-12 text-[var(--red)]" role="alert">{error}</div> : null}
        <button type="submit" hidden />
      </form>
    </UiDialog>
  );
}
