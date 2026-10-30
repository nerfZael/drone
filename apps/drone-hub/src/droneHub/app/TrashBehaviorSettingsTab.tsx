import React from 'react';
import type { UseDeleteActionSettingsResult } from './use-delete-action-settings';

const TRASH_RETENTION_OPTIONS: Array<{ value: '1h' | '8h' | '1d' | '1w'; label: string }> = [
  { value: '1h', label: '1 hour' },
  { value: '8h', label: '8 hours' },
  { value: '1d', label: '1 day' },
  { value: '1w', label: '1 week' },
];

const TRASH_RUNTIME_POLICY_OPTIONS: Array<{ value: 'keep-running' | 'stop'; label: string }> = [
  { value: 'keep-running', label: 'Keep running in background' },
  { value: 'stop', label: 'Stop container when trashed' },
];

type TrashBehaviorSettingsTabProps = {
  deleteAction: UseDeleteActionSettingsResult;
};

export function TrashBehaviorSettingsTab({ deleteAction }: TrashBehaviorSettingsTabProps) {
  const {
    deleteSettings,
    deleteSettingsLoading,
    deleteSettingsError,
    deleteSettingsNotice,
    deleteModeDraft,
    trashRetentionDraft,
    trashRuntimePolicyDraft,
    savingDeleteSettings,
    setDeleteModeDraft,
    setTrashRetentionDraft,
    setTrashRuntimePolicyDraft,
    saveDeleteSettings,
  } = deleteAction;

  const activeDeleteMode = deleteSettings?.deleteAction.mode ?? 'permanent';
  const deleteSettingsDirty =
    deleteModeDraft !== activeDeleteMode ||
    trashRetentionDraft !== (deleteSettings?.deleteAction.trashRetention ?? '1d') ||
    trashRuntimePolicyDraft !== (deleteSettings?.deleteAction.trashRuntimePolicy ?? 'keep-running');

  return (
    <div className="dh-settings-section">
      <div className="text-10 font-[var(--weight-semibold)] text-[var(--muted-dim)] tracking-[0.08em] uppercase" style={{ fontFamily: 'var(--display)' }}>
        Trash behavior
      </div>
      <div className="text-11 text-[var(--muted-dim)] leading-relaxed">
        Choose whether delete removes drones and chats permanently right away or moves them to the trash first.
      </div>
      <div className="text-11 text-[var(--muted-dim)]">
        Active mode: <span className="text-[var(--fg-secondary)]">{activeDeleteMode === 'trash' ? 'Trash first' : 'Permanent delete'}</span>
      </div>
      {deleteSettingsError && (
        <div className="rounded border border-[var(--red-border)] bg-[var(--red-subtle)] px-3 py-2 text-12 text-[var(--red)]">
          {deleteSettingsError}
        </div>
      )}
      {deleteSettingsNotice && (
        <div className="rounded border border-[var(--green-border)] bg-[var(--green-subtle)] px-3 py-2 text-12 text-[var(--green)]">
          {deleteSettingsNotice}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setDeleteModeDraft('permanent')}
          disabled={savingDeleteSettings || deleteSettingsLoading}
          className={`h-9 px-3 rounded text-11 font-[var(--weight-semibold)] tracking-wide uppercase border transition-all ${
            deleteModeDraft === 'permanent'
              ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)]'
              : 'bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]'
          } ${savingDeleteSettings || deleteSettingsLoading ? 'opacity-40 cursor-not-allowed' : ''}`}
          style={{ fontFamily: 'var(--display)' }}
        >
          Permanent delete
        </button>
        <button
          type="button"
          onClick={() => setDeleteModeDraft('trash')}
          disabled={savingDeleteSettings || deleteSettingsLoading}
          className={`h-9 px-3 rounded text-11 font-[var(--weight-semibold)] tracking-wide uppercase border transition-all ${
            deleteModeDraft === 'trash'
              ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)]'
              : 'bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]'
          } ${savingDeleteSettings || deleteSettingsLoading ? 'opacity-40 cursor-not-allowed' : ''}`}
          style={{ fontFamily: 'var(--display)' }}
        >
          Trash first
        </button>
      </div>

      {deleteModeDraft === 'trash' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <div className="dh-settings-subsection">
            <div className="text-10 uppercase tracking-[0.08em] text-[var(--muted-dim)] font-[var(--weight-semibold)]">Trashed drone runtime</div>
            <div className="text-11 text-[var(--muted-dim)]">Choose whether drones in the trash keep running until their retention window expires.</div>
            <select
              value={trashRuntimePolicyDraft}
              onChange={(e) => setTrashRuntimePolicyDraft(e.target.value as 'keep-running' | 'stop')}
              disabled={savingDeleteSettings || deleteSettingsLoading}
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-2 text-12 text-[var(--fg)] focus:outline-none focus:border-[var(--accent-muted)]"
            >
              {TRASH_RUNTIME_POLICY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="dh-settings-subsection">
            <div className="text-10 uppercase tracking-[0.08em] text-[var(--muted-dim)] font-[var(--weight-semibold)]">Retention window</div>
            <div className="text-11 text-[var(--muted-dim)]">Permanently delete drones and chats that have been in the trash for the selected amount of time.</div>
            <select
              value={trashRetentionDraft}
              onChange={(e) => setTrashRetentionDraft(e.target.value as '1h' | '8h' | '1d' | '1w')}
              disabled={savingDeleteSettings || deleteSettingsLoading}
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-2 text-12 text-[var(--fg)] focus:outline-none focus:border-[var(--accent-muted)]"
            >
              {TRASH_RETENTION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void saveDeleteSettings()}
          disabled={!deleteSettingsDirty || savingDeleteSettings || deleteSettingsLoading}
          className={`h-9 px-3 rounded text-11 font-[var(--weight-semibold)] tracking-wide uppercase border transition-all ${
            !deleteSettingsDirty || savingDeleteSettings || deleteSettingsLoading
              ? 'opacity-40 cursor-not-allowed bg-[var(--surface-softest)] border-[var(--border-subtle)] text-[var(--muted-dim)]'
              : 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)] hover:shadow-[var(--glow-accent)] hover:brightness-110'
          }`}
          style={{ fontFamily: 'var(--display)' }}
        >
          {savingDeleteSettings ? 'Saving…' : 'Save delete behavior'}
        </button>
      </div>
    </div>
  );
}
