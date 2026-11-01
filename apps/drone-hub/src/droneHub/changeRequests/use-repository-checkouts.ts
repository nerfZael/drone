import React from 'react';
import type { ChangeRequestCheckoutView } from '@drone/hub-model/change-requests';

import { listRepositoryCheckouts } from './change-request-api';

/**
 * The repository's checkouts, for pickers. Listing them runs Git in every checkout and takes
 * seconds, so the last list is kept per drone and shown at once while a fresh one loads.
 */
const cache = new Map<string, ChangeRequestCheckoutView[]>();
const inFlight = new Map<string, Promise<ChangeRequestCheckoutView[]>>();

function load(droneId: string): Promise<ChangeRequestCheckoutView[]> {
  let pending = inFlight.get(droneId);
  if (!pending) {
    pending = listRepositoryCheckouts(droneId)
      .then((loaded) => {
        cache.set(droneId, loaded);
        return loaded;
      })
      .finally(() => inFlight.delete(droneId));
    inFlight.set(droneId, pending);
  }
  return pending;
}

export function useRepositoryCheckouts(
  droneId: string,
  enabled = true,
): { checkouts: ChangeRequestCheckoutView[]; loading: boolean; error: string | null } {
  const [checkouts, setCheckouts] = React.useState<ChangeRequestCheckoutView[]>(() => cache.get(droneId) ?? []);
  const [loading, setLoading] = React.useState(enabled);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setCheckouts(cache.get(droneId) ?? []);
    setLoading(true);
    setError(null);
    load(droneId)
      .then((loaded) => {
        if (!cancelled) setCheckouts(loaded);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [droneId, enabled]);
  return { checkouts, loading, error };
}
