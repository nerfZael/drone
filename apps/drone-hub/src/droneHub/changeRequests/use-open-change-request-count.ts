import React from 'react';

import { countOpenChangeRequests } from './change-request-api';
import { CHANGE_REQUESTS_CHANGED_EVENT } from './change-request-navigation';

const POLL_INTERVAL_MS = 20_000;

/** Open change requests of the drone's repository, for the header badge: polled, and refreshed when its list changes. */
export function useOpenChangeRequestCount({
  droneId,
  repoAttached,
  disabled,
}: {
  droneId: string;
  repoAttached: boolean;
  disabled: boolean;
}): number {
  const [count, setCount] = React.useState(0);
  React.useEffect(() => {
    setCount(0);
    if (!droneId || !repoAttached || disabled) return;
    let cancelled = false;
    const load = () => {
      countOpenChangeRequests(droneId)
        .then((next) => {
          if (!cancelled) setCount(Number.isFinite(next) && next > 0 ? Math.floor(next) : 0);
        })
        // A drone whose repository can't be read has no badge.
        .catch(() => {
          if (!cancelled) setCount(0);
        });
    };
    load();
    const timer = window.setInterval(load, POLL_INTERVAL_MS);
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ droneId: string }>).detail?.droneId === droneId) load();
    };
    window.addEventListener(CHANGE_REQUESTS_CHANGED_EVENT, changed);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(CHANGE_REQUESTS_CHANGED_EVENT, changed);
    };
  }, [disabled, droneId, repoAttached]);
  return count;
}
