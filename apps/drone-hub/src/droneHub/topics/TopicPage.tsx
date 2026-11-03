import React from 'react';
import { isFullTopic } from '@drone/hub-model';
import { UiButton, UiPaneState } from '../../ui';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { useCanvasTopicsStore, subscribeCanvasTopics } from '../canvas/canvas-topics-store';
import { closeTopicPage, useTopicPageStore, type TopicPageTab } from './topic-page-store';
import { topicsApi } from './topics-api';
import { useTopicChangeRequests, useTopicDetail } from './use-topic-detail';
import { TopicOverviewTab } from './TopicOverviewTab';
import { TopicMembersTab } from './TopicMembersTab';
import { TopicFilesTab } from './TopicFilesTab';
import { TopicChangeRequestsTab } from './TopicChangeRequestsTab';
import { TopicChannelsTab } from './TopicChannelsTab';
import { TopicCanvasTab } from './TopicCanvasTab';
import { TopicBranchesTab } from './TopicBranchesTab';
import { IssuesDock } from '../issues/IssuesDock';
import { TopicNameInput } from './TopicsSidebarSection';
import { deleteTopic, renameTopic } from './topic-actions';
import { startAgentInTopic } from './TopicNewAgent';

const TABS: Array<{ id: TopicPageTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'members', label: 'Members' },
  { id: 'channels', label: 'Channels' },
  { id: 'files', label: 'Files' },
  { id: 'branches', label: 'Branches' },
  { id: 'change-requests', label: 'Change requests' },
  { id: 'issues', label: 'Issues' },
  { id: 'canvas', label: 'Canvas' },
];

/**
 * A Topic's page, in the main area where a drone's workspace opens. Each tab is the app's existing view for one kind of
 * thing, narrowed to the Topic.
 */
export function TopicPage({ topicId }: { topicId: string }) {
  React.useEffect(() => subscribeCanvasTopics(), []);
  const topic = useCanvasTopicsStore((state) => state.topics.find((item) => item.id === topicId) ?? null);
  const loaded = useCanvasTopicsStore((state) => state.loaded);
  const tab = useTopicPageStore((state) => state.tab);
  const setTab = useTopicPageStore((state) => state.setTab);
  const detail = useTopicDetail(topicId);
  const requests = useTopicChangeRequests(topicId);
  const confirm = useAppConfirmDialog();
  const [renaming, setRenaming] = React.useState(false);
  const [settingUp, setSettingUp] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  if (!topic) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--workspace)]">
        {loaded ? (
          <UiPaneState
            kind="empty"
            title="This topic no longer exists"
            action={<UiButton onClick={closeTopicPage}>Close</UiButton>}
          />
        ) : (
          <UiPaneState kind="loading" title="Loading topic…" />
        )}
      </div>
    );
  }
  const full = isFullTopic(topic);
  const openRequests = (requests.data ?? []).filter((request) => request.status === 'open').length;
  const counts: Partial<Record<TopicPageTab, number>> = {
    members: detail.data?.members.length,
    channels: detail.data?.channels.length,
    files: detail.data?.workspaces.length,
    'change-requests': openRequests || undefined,
  };

  const setUp = async () => {
    setSettingUp(true);
    setError(null);
    try {
      await topicsApi.setUp(topic.id);
      detail.reload();
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
    } finally {
      setSettingUp(false);
    }
  };

  let body: React.ReactNode;
  if (detail.error && !detail.data) {
    body = <UiPaneState kind="error" title="This topic failed to load" description={detail.error} action={<UiButton onClick={detail.reload}>Retry</UiButton>} />;
  } else if (!detail.data) {
    body = <UiPaneState kind="loading" title="Loading topic…" />;
  } else if (tab === 'overview') {
    body = <TopicOverviewTab topic={topic} detail={detail.data} requests={requests.data ?? []} />;
  } else if (tab === 'members') {
    body = <TopicMembersTab topic={topic} detail={detail.data} onError={setError} />;
  } else if (tab === 'channels') {
    body = <TopicChannelsTab topic={topic} detail={detail.data} onError={setError} />;
  } else if (tab === 'files') {
    body = <TopicFilesTab topic={topic} detail={detail.data} onError={setError} />;
  } else if (tab === 'branches') {
    body = <TopicBranchesTab topicId={topic.id} />;
  } else if (tab === 'issues') {
    body = <div className="flex min-h-0 flex-1"><IssuesDock fixedScope={{ kind: 'topic', topicId: topic.id }} /></div>;
  } else if (tab === 'change-requests') {
    body = <TopicChangeRequestsTab requests={requests.data} error={requests.error} />;
  } else {
    body = <TopicCanvasTab topic={topic} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--workspace)]" data-topic-page={topic.id}>
      <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] px-5 pb-0 pt-4">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {renaming ? (
              <div className="w-72">
                <TopicNameInput
                  initial={topic.name}
                  placeholder="Topic name"
                  onSubmit={async (name) => {
                    renameTopic(topic.id, name);
                    setRenaming(false);
                  }}
                  onCancel={() => setRenaming(false)}
                />
              </div>
            ) : (
              <h1
                className="min-w-0 truncate text-[18px] font-[var(--weight-semibold)] text-[var(--fg-strong)]"
                onDoubleClick={() => setRenaming(true)}
                title="Double-click to rename"
              >
                {topic.name}
              </h1>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {!full ? (
                <UiButton size="small" variant="primary" loading={settingUp} onClick={() => void setUp()}>
                  Set up channel and workspace
                </UiButton>
              ) : null}
              <UiButton size="small" variant={full ? 'primary' : 'secondary'} onClick={() => startAgentInTopic({ topic })}>New agent</UiButton>
              <UiButton size="small" variant="ghost" onClick={() => setRenaming(true)}>Rename</UiButton>
              <UiButton size="small" variant="ghost" onClick={() => void deleteTopic(topic, confirm).catch((cause) => setError(String(cause?.message ?? cause)))}>
                Delete
              </UiButton>
              <UiButton size="small" variant="ghost" onClick={closeTopicPage} aria-label="Close topic">Close</UiButton>
            </div>
          </div>
          <nav className="-mb-px flex items-end gap-1" aria-label="Topic sections">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                aria-current={tab === item.id ? 'page' : undefined}
                className={`flex h-8 items-center gap-1.5 border-b-2 px-2.5 text-12 ${
                  tab === item.id
                    ? 'border-[var(--accent)] font-[var(--weight-medium)] text-[var(--fg-strong)]'
                    : 'border-transparent text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                }`}
              >
                {item.label}
                {counts[item.id] ? <span className="tabular-nums text-11 text-[var(--muted-dim)]">{counts[item.id]}</span> : null}
              </button>
            ))}
          </nav>
        </div>
      </header>
      {error ? (
        <button type="button" onClick={() => setError(null)} className="shrink-0 bg-[var(--red-subtle)] px-5 py-1.5 text-left text-12 text-[var(--red)]" title="Dismiss">
          {error}
        </button>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </div>
  );
}
