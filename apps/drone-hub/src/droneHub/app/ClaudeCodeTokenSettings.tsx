import React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { requestJson } from '../http';
import { UiButton } from '../../ui/components';
import { settingsQueryKey, useSettingsQuery } from './settings-query';
import type { ApiKeySettingsResponse } from './settings-types';

/**
 * The long-lived Claude Code token container drones use. A Claude login copied into containers
 * through a base image stops working once any copy refreshes it; this token never refreshes.
 */
export function ClaudeCodeTokenSettings() {
  const client = useQueryClient();
  const key = settingsQueryKey('claude-code');
  const query = useSettingsQuery<ApiKeySettingsResponse>(requestJson, key, '/api/settings/claude-code');
  const [draft, setDraft] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const mutation = useMutation({
    mutationFn: (action: 'save' | 'clear') => requestJson<ApiKeySettingsResponse>('/api/settings/claude-code', {
      method: action === 'save' ? 'POST' : 'DELETE',
      ...(action === 'save' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: draft.trim() }) } : {}),
    }),
    onSuccess: (data, action) => {
      client.setQueryData(key, data);
      setDraft('');
      setNotice(
        action === 'save'
          ? 'Saved. Claude turns in containers use it from the next message on.'
          : data.hasKey
            ? 'Using the Hub environment CLAUDE_CODE_OAUTH_TOKEN.'
            : 'Cleared. Containers fall back to the login in their image.',
      );
    },
  });
  const status = query.data?.hasKey
    ? query.data.source === 'environment'
      ? 'Using the Hub environment CLAUDE_CODE_OAUTH_TOKEN.'
      : 'Configured.'
    : 'Not set: containers use the Claude login in their base image.';
  return <section className="space-y-3 rounded border border-[var(--border)] bg-[var(--surface-inset-faint)] p-4">
    <h3 className="text-sm font-semibold">Claude Code token for containers</h3>
    <p className="text-xs text-[var(--muted)]">
      Claude in container drones signs in with this instead of a login copied through the base image, which stops
      working as soon as any container refreshes it. Run <code>claude setup-token</code> on any machine with your
      subscription and paste the token it prints. It lasts about a year. {status}
    </p>
    <input aria-label="Claude Code token" name="claude-code-oauth-token" type="password" autoComplete="new-password"
      value={draft} onChange={(event) => setDraft(event.target.value)} disabled={mutation.isPending}
      placeholder="Paste the token from claude setup-token" className="w-full rounded border border-[var(--border)] bg-[var(--panel)] px-3 py-2 text-sm" />
    <div className="flex gap-2">
      <UiButton variant="primary" onClick={() => mutation.mutate('save')} disabled={!draft.trim() || mutation.isPending} loading={mutation.isPending && mutation.variables === 'save'}>Save</UiButton>
      <UiButton variant="danger" onClick={() => mutation.mutate('clear')} disabled={!query.data?.hasKey || query.data.source !== 'settings' || mutation.isPending} loading={mutation.isPending && mutation.variables === 'clear'}>Clear</UiButton>
    </div>
    {query.error || mutation.error ? <p role="alert" className="text-xs text-[var(--red)]">{(mutation.error ?? query.error)?.message}</p> : notice ? <p role="status" className="text-xs text-[var(--muted)]">{notice}</p> : null}
  </section>;
}
