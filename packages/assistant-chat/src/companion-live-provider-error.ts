/** Provider error codes that stay until the user changes something, so reconnecting cannot help. */
const PERMANENT_ERRORS = new Map<unknown, string>([
  ['credit_balance_exhausted', 'Your OpenAI account is out of credits. Add credits in OpenAI billing, then start again.'],
  ['insufficient_quota', 'Your OpenAI account has no quota left. Check its credits and limits in OpenAI billing, then start again.'],
  ['billing_hard_limit_reached', 'Your OpenAI account reached its spending limit. Raise it in OpenAI billing, then start again.'],
  ['invalid_api_key', 'OpenAI rejected the API key. Update it in Settings, then start again.'],
]);

/** What to tell the user about a Live provider `error` event, and whether reconnecting is pointless. */
export function companionLiveProviderError(event: Record<string, unknown>): { message: string; permanent: boolean } {
  const detail = event.error && typeof event.error === 'object' ? event.error as Record<string, unknown> : {};
  const permanent = PERMANENT_ERRORS.get(detail.code) ?? PERMANENT_ERRORS.get(detail.type);
  return { message: permanent ?? 'Live voice reported an error. Start again.', permanent: permanent !== undefined };
}
