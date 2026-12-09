import { expect, test } from 'bun:test';
import { companionLiveProviderError } from '../src/companion-live-provider-error';

test('an exhausted OpenAI balance is named and not worth retrying', () => {
  const result = companionLiveProviderError({ type: 'error', error: {
    type: 'invalid_request_error', code: 'credit_balance_exhausted', message: 'You have no credits remaining.',
  } });
  expect(result.permanent).toBe(true);
  expect(result.message).toContain('out of credits');
});

test('other provider errors stay retryable', () => {
  for (const error of [undefined, null, 'x', { type: 'server_error' }, { type: 'invalid_request_error', code: 'unknown_delegation' }, { code: 'toString' }]) {
    expect(companionLiveProviderError({ type: 'error', error }).permanent).toBe(false);
  }
});
