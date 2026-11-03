import React from 'react';
import {
  ISSUE_STATUSES,
  ISSUE_STATUS_LABELS,
  issueScopeKey,
  type IssueActor,
  type IssueScope,
  type IssueStatus,
} from '@drone/hub-model';
import { UiMenuSelect, type UiMenuSelectEntry } from '../../ui/components/MenuSelect';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicsContext } from '../topics/TopicsContext';

const repoName = (repoRoot: string) => repoRoot.split(/[\\/]/).filter(Boolean).pop() ?? repoRoot;

export function statusTone(status: IssueStatus): string {
  if (status === 'in_progress') return 'text-[var(--yellow)] border-[var(--yellow)]';
  if (status === 'done') return 'text-[var(--green)] border-[var(--green)]';
  if (status === 'dropped') return 'text-[var(--muted-dim)] border-[var(--border)]';
  return 'text-[var(--info)] border-[var(--info)]';
}

export function StatusMark({ status }: { status: IssueStatus }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] ${statusTone(status)} ${status === 'done' ? 'bg-[var(--green)]' : status === 'in_progress' ? 'bg-[color-mix(in_srgb,var(--yellow)_45%,transparent)]' : ''}`}
      title={ISSUE_STATUS_LABELS[status]}
      aria-label={ISSUE_STATUS_LABELS[status]}
      role="img"
    />
  );
}

/** The scopes an issue can have here: the profile, each repository the drones work in, and each Topic. */
export function useScopeOptions(): Array<{ scope: IssueScope; label: string; key: string }> {
  const { drones } = useTopicsContext();
  React.useEffect(() => subscribeCanvasTopics(), []);
  const topics = useCanvasTopicsStore((state) => state.topics);
  return React.useMemo(() => {
    const repos = [...new Set(drones.map((drone) => String(drone.repoPath ?? '').trim()).filter(Boolean))].sort();
    const options: Array<{ scope: IssueScope; label: string; key: string }> = [{ scope: { kind: 'profile' }, label: 'Profile', key: 'profile' }];
    for (const repoRoot of repos) options.push({ scope: { kind: 'repo', repoRoot }, label: repoName(repoRoot), key: `repo:${repoRoot}` });
    for (const topic of topics) {
      if (!topic.trashedAt) options.push({ scope: { kind: 'topic', topicId: topic.id }, label: topic.name, key: `topic:${topic.id}` });
    }
    return options;
  }, [drones, topics]);
}

export function useScopeLabel(): (scope: IssueScope) => string {
  const options = useScopeOptions();
  return React.useCallback((scope: IssueScope) => {
    const found = options.find((option) => option.key === issueScopeKey(scope));
    if (found) return found.label;
    return scope.kind === 'repo' ? repoName(scope.repoRoot) : scope.kind === 'topic' ? 'A deleted topic' : 'Profile';
  }, [options]);
}

/** Every chat that can be an assignee, by id, with its drone. */
export function useChatOptions(): Array<{ chatId: string; label: string; droneName: string }> {
  const { drones } = useTopicsContext();
  return React.useMemo(() => drones.flatMap((drone) => Object.entries(drone.chatIds ?? {}).map(([chatName, chatId]) => ({
    chatId,
    label: chatName,
    droneName: drone.name,
  }))).sort((a, b) => a.label.localeCompare(b.label)), [drones]);
}

export function useActorLabel(): (actor: IssueActor) => string {
  const chats = useChatOptions();
  return React.useCallback((actor: IssueActor) => {
    if (actor.kind === 'user') return 'You';
    return chats.find((chat) => chat.chatId === actor.id)?.label ?? (actor.label || 'a deleted chat');
  }, [chats]);
}

const selectClass = 'h-7 min-w-0 max-w-[14rem]';

export function StatusSelect({ value, onChange, disabled }: { value: IssueStatus; onChange: (status: IssueStatus) => void; disabled?: boolean }) {
  return (
    <UiMenuSelect
      variant="toolbar"
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(next as IssueStatus)}
      entries={ISSUE_STATUSES.map((status) => ({ value: status, label: <span className="flex items-center gap-2"><StatusMark status={status} />{ISSUE_STATUS_LABELS[status]}</span> }))}
      triggerLabel={<span className="flex items-center gap-2"><StatusMark status={value} />{ISSUE_STATUS_LABELS[value]}</span>}
      triggerClassName={selectClass}
      title="Status"
    />
  );
}

export function ScopeSelect({ value, onChange, disabled, allLabel }: {
  /** A scope key, or '' for every scope (with allLabel). */
  value: string;
  onChange: (key: string, scope: IssueScope | null) => void;
  disabled?: boolean;
  allLabel?: string;
}) {
  const options = useScopeOptions();
  const entries: UiMenuSelectEntry[] = [
    ...(allLabel ? [{ value: '', label: allLabel }, { kind: 'separator' as const, key: 'all' }] : []),
    ...options.map((option) => ({ value: option.key, label: option.label, searchText: option.label })),
  ];
  const current = options.find((option) => option.key === value);
  return (
    <UiMenuSelect
      variant="toolbar"
      value={value}
      disabled={disabled}
      searchable={entries.length > 8}
      searchPlaceholder="Find a scope"
      onValueChange={(next) => onChange(next, options.find((option) => option.key === next)?.scope ?? null)}
      entries={entries}
      triggerLabel={current?.label ?? allLabel ?? 'Scope'}
      triggerClassName={selectClass}
      title="Scope: the profile, a repository, or a topic"
    />
  );
}

/** You, or an agent chat ('user' or a chat id); with anyLabel, '' means anyone. */
export function PersonSelect({ value, onChange, disabled, anyLabel, title }: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  anyLabel?: string;
  title: string;
}) {
  const chats = useChatOptions();
  const entries: UiMenuSelectEntry[] = [
    ...(anyLabel ? [{ value: '', label: anyLabel }] : []),
    { value: 'user', label: 'You' },
    { kind: 'separator' as const, key: 'chats' },
    ...chats.map((chat) => ({
      value: chat.chatId,
      label: <span className="flex min-w-0 items-center gap-2"><span className="truncate">{chat.label}</span><span className="ml-auto shrink-0 text-11 text-[var(--muted)]">{chat.droneName}</span></span>,
      searchText: `${chat.label} ${chat.droneName}`,
    })),
  ];
  const label = value === '' ? anyLabel : value === 'user' ? 'You' : chats.find((chat) => chat.chatId === value)?.label ?? 'A chat';
  return (
    <UiMenuSelect
      variant="toolbar"
      value={value}
      disabled={disabled}
      searchable
      searchPlaceholder="Find a chat"
      onValueChange={onChange}
      entries={entries}
      triggerLabel={label}
      triggerClassName={selectClass}
      panelClassName="w-[300px]"
      menuClassName="max-h-[280px] overflow-y-auto"
      title={title}
    />
  );
}

export function actorValue(actor: IssueActor): string {
  return actor.kind === 'user' ? 'user' : actor.id;
}
