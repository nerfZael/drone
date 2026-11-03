import type {
  ResourceSubscriptionDeliveryMode,
  ResourceSubscriptionEventType,
  ResourceSubscriptionSettings,
} from './resource-subscription-types';

/**
 * Event types whose default is not the Hub-wide one. A direct message from the user reaches
 * the agent as soon as it can take it, as a message typed in its chat with ASAP would.
 */
export const EVENT_DEFAULT_DELIVERY_MODES: Partial<Record<ResourceSubscriptionEventType, ResourceSubscriptionDeliveryMode>> = {
  'channel.direct_from_user': 'asap',
};

/** Per event type, the mode it is delivered with unless it uses the Hub-wide default. */
export function effectiveEventDeliveryModes(
  settings: ResourceSubscriptionSettings,
): ResourceSubscriptionSettings['eventDeliveryModes'] {
  return { ...EVENT_DEFAULT_DELIVERY_MODES, ...settings.eventDeliveryModes };
}

export function resourceSubscriptionDeliveryMode(
  settings: ResourceSubscriptionSettings,
  eventType: ResourceSubscriptionEventType,
): ResourceSubscriptionDeliveryMode {
  return effectiveEventDeliveryModes(settings)[eventType] ?? settings.deliveryMode;
}
