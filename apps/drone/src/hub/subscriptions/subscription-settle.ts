import { RESOURCE_SUBSCRIPTION_SETTLE_MAX_WAIT_FACTOR } from './resource-subscription-types';

const pendingAvailableAt = (aggregate: 'MIN' | 'MAX') => `(
  SELECT ${aggregate}(p.available_at) FROM subscription_deliveries p
  WHERE p.subscription_id = s.id AND p.state = 'pending'
)`;
const isoBefore = (factor: number) =>
  `strftime('%Y-%m-%dT%H:%M:%fZ', ?, printf('-%.3f seconds', s.settle_ms * ${factor} / 1000.0))`;

/**
 * Whether a pending delivery may go out now. Uses aliases s and d; takes deliveryReleasableParams.
 *
 * Without a settle time of its own a delivery waits out the Hub's batch window. With one, all of a subscription's
 * pending deliveries go together once none has arrived for that long, or once the oldest has waited
 * RESOURCE_SUBSCRIPTION_SETTLE_MAX_WAIT_FACTOR times it, so a resource that never goes quiet is still heard from.
 */
export const deliveryReleasableSql = `(CASE
  WHEN ? = 1 OR s.settle_ms IS NULL THEN d.available_at <= ?
  ELSE ${pendingAvailableAt('MAX')} <= ${isoBefore(1)}
    OR ${pendingAvailableAt('MIN')} <= ${isoBefore(RESOURCE_SUBSCRIPTION_SETTLE_MAX_WAIT_FACTOR)}
END)`;

/** `bypass` releases everything already available, as releasing pending deliveries by hand does. */
export function deliveryReleasableParams(input: { now: Date; batchWindowMs: number; bypass?: boolean }): unknown[] {
  const nowIso = input.now.toISOString();
  const cutoff = input.bypass ? nowIso : new Date(input.now.getTime() - input.batchWindowMs).toISOString();
  return [input.bypass ? 1 : 0, cutoff, nowIso, nowIso];
}

/** When a pending delivery will be released, for showing it; matches deliveryReleasableSql. */
export function deliveryReleaseAt(input: {
  availableAt: string;
  batchWindowMs: number;
  settleMs: number | null;
  firstPendingAt: string | null;
  lastPendingAt: string | null;
}): number {
  if (input.settleMs == null) return Date.parse(input.availableAt) + input.batchWindowMs;
  const last = Date.parse(input.lastPendingAt ?? input.availableAt);
  const first = Date.parse(input.firstPendingAt ?? input.availableAt);
  return Math.min(last + input.settleMs, first + input.settleMs * RESOURCE_SUBSCRIPTION_SETTLE_MAX_WAIT_FACTOR);
}

/** Pending-window bounds of the delivery's subscription, for deliveryReleaseAt. Uses alias s. */
export const pendingWindowColumnsSql = `s.settle_ms,
      ${pendingAvailableAt('MIN')} AS first_pending_at,
      ${pendingAvailableAt('MAX')} AS last_pending_at`;
