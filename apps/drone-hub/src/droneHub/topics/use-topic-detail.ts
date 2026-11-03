import React from 'react';
import { requestJson } from '../http';
import { topicsApi, useTopicRevision, type TopicDetail } from './topics-api';

export type TopicChangeRequest = {
  id: string;
  number: number;
  title: string;
  status: string;
  droneId: string | null;
  droneName: string;
  chatId: string | null;
  chatName: string;
  repoRoot: string;
  sourceBranch: string | null;
  destinationBranch: string;
  createdAt: string;
  updatedAt: string;
  via: 'author' | 'branch' | 'added';
};

type Loaded<T> = { data: T | null; error: string | null; loading: boolean; reload: () => void };

/** Reads something about a Topic, again whenever a Topic or channel changes. */
function useTopicResource<T>(topicId: string | null, read: (topicId: string) => Promise<T>): Loaded<T> {
  const revision = useTopicRevision((state) => state.revision);
  const [reloads, setReloads] = React.useState(0);
  const [state, setState] = React.useState<{ topicId: string | null; data: T | null; error: string | null; loading: boolean }>({
    topicId: null,
    data: null,
    error: null,
    loading: false,
  });
  React.useEffect(() => {
    if (!topicId) return;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, ...(current.topicId === topicId ? {} : { data: null, error: null }) }));
    // A burst of changes reads once.
    const timer = window.setTimeout(() => {
      read(topicId)
        .then((data) => {
          if (!cancelled) setState({ topicId, data, error: null, loading: false });
        })
        .catch((cause: any) => {
          if (!cancelled) setState((current) => ({ ...current, topicId, error: String(cause?.message ?? cause), loading: false }));
        });
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // `read` is a stable module function at each call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId, revision, reloads]);
  const reload = React.useCallback(() => setReloads((value) => value + 1), []);
  return {
    data: state.topicId === topicId ? state.data : null,
    error: state.topicId === topicId ? state.error : null,
    loading: state.loading,
    reload,
  };
}

export function useTopicDetail(topicId: string | null): Loaded<TopicDetail> {
  return useTopicResource(topicId, topicsApi.detail);
}

const readChangeRequests = (topicId: string) =>
  requestJson<{ requests: TopicChangeRequest[] }>(`/api/topics/${encodeURIComponent(topicId)}/change-requests`).then((result) => result.requests);

export function useTopicChangeRequests(topicId: string | null): Loaded<TopicChangeRequest[]> {
  return useTopicResource(topicId, readChangeRequests);
}
