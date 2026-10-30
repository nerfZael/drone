import type { UsagePrice } from '@drone/assistant-chat';
import type { UsageStore } from './UsageStore';

type Bundled = Pick<UsagePrice, 'input' | 'output' | 'cacheRead' | 'cacheWrite'> & Required<Pick<UsagePrice, 'longContext'>>;

/**
 * Rates the price catalog (models.dev) does not carry: long-context rates, and cache writes where the catalog leaves
 * them out. Standard token list prices; the same apply to the subscription (openai-codex) models, so their usage
 * shows what it would cost at list price.
 */
const BUNDLED: Record<string, Bundled> = {
  // https://developers.openai.com/api/docs/pricing (standard rates, verified 2026-09-30)
  'gpt-6.1-sol': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10, longContext: { inputTokensAbove: 272_000, input: 4, cacheRead: 0.2, cacheWrite: 5, output: 15 } },
  // Fast and Ultrafast tables on the same page (verified 2026-10-30): 2x and 6x standard, long context included
  'gpt-6.1-sol-fast': { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20, longContext: { inputTokensAbove: 272_000, input: 8, cacheRead: 0.4, cacheWrite: 10, output: 30 } },
  'gpt-6.1-sol-ultrafast': { input: 12, cacheRead: 0.6, cacheWrite: 15, output: 60, longContext: { inputTokensAbove: 272_000, input: 24, cacheRead: 1.2, cacheWrite: 30, output: 90 } },
  // https://developers.openai.com/api/docs/models/gpt-6.1-terra (verified 2026-10-27); Fast is fast mode, 2x standard
  'gpt-6.1-terra': { input: 1, cacheRead: 0.05, cacheWrite: 1.25, output: 5, longContext: { inputTokensAbove: 272_000, input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 7.5 } },
  'gpt-6.1-terra-fast': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10, longContext: { inputTokensAbove: 272_000, input: 4, cacheRead: 0.2, cacheWrite: 5, output: 15 } },
  'gpt-6-sol': { input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 10, longContext: { inputTokensAbove: 272_000, input: 4, cacheRead: 0.4, cacheWrite: 5, output: 15 } },
  'gpt-6-luna': { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5, longContext: { inputTokensAbove: 272_000, input: 0.2, cacheRead: 0.02, cacheWrite: 0.25, output: 0.75 } },
};
const SOURCE = 'Bundled with Drone Hub: OpenAI list rates with long-context rates (same table as StorySpark shared llm-costs, shared-rates-2026-09-gpt6-opus55)';

/**
 * Anthropic models the catalog does not have yet, at Anthropic's list rates: cache writes 1.25x input for 5 minutes,
 * 2x for an hour. In effect from before the model existed, so its earlier usage is priced too.
 */
const BUNDLED_ANTHROPIC: Record<string, Pick<UsagePrice, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheWrite1h'>> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
};
const ANTHROPIC_EFFECTIVE_AT = '2026-01-01T00:00:00.000Z';
const ANTHROPIC_SOURCE = 'Bundled with Drone Hub: Anthropic list rates';

/** Adds a price for each bundled Anthropic model that has none. Idempotent. */
export function applyBundledAnthropicPrices(store: UsageStore): number {
  const added: Array<Omit<UsagePrice, 'id' | 'createdAt'>> = [];
  for (const [model, rates] of Object.entries(BUNDLED_ANTHROPIC)) {
    if (store.currentPrice('anthropic', model)) continue;
    added.push({ provider: 'anthropic', model, effectiveAt: ANTHROPIC_EFFECTIVE_AT, origin: 'bundled', source: ANTHROPIC_SOURCE, ...rates });
  }
  if (added.length) store.addPrices(added);
  return added.length;
}

/**
 * Adds long-context rates to the current price of each bundled model, keeping the current base rates when there are
 * any. Idempotent; a manual price is left alone.
 */
export function applyBundledPrices(store: UsageStore): number {
  const added: Array<Omit<UsagePrice, 'id' | 'createdAt'>> = [];
  for (const [model, bundled] of Object.entries(BUNDLED)) {
    for (const provider of ['openai', 'openai-codex']) {
      const current = store.currentPrice(provider, model);
      if (current?.longContext || current?.origin === 'manual') continue;
      const base = current ?? bundled;
      added.push({
        provider, model, effectiveAt: new Date().toISOString(), origin: 'bundled', source: SOURCE,
        input: base.input, output: base.output, cacheRead: base.cacheRead ?? bundled.cacheRead, cacheWrite: base.cacheWrite ?? bundled.cacheWrite,
        longContext: bundled.longContext,
      });
    }
  }
  if (added.length) store.addPrices(added);
  return added.length;
}
