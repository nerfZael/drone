import { expect, test } from 'bun:test';
import { resolveHubLlmRuntime } from '../src/hub/llm-runtime';
import { getUsageStore } from '../src/hub/usage/UsageStore';
import { withTempDroneDataDir } from './test-helpers';

function responsesReply(model: string, serviceTier?: string) {
  return Response.json({
    id: 'resp_test', object: 'response', created_at: 1, status: 'completed', model, ...(serviceTier ? { service_tier: serviceTier } : {}),
    output: [{
      type: 'message', id: 'msg_test', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: '{"name":"Terra chat"}', annotations: [] }],
    }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  });
}

test('OpenAI helper requests send fast models as their base model on their tier and record usage under the fast id', async () => {
  const originalFetch = globalThis.fetch;
  const payloads: any[] = [];
  globalThis.fetch = (async (_url: any, init: any) => {
    const payload = JSON.parse(String(init?.body));
    payloads.push(payload);
    return responsesReply(payload.model);
  }) as typeof fetch;
  try {
    await withTempDroneDataDir('openai-fast-runtime-', async () => {
      const runtime = await resolveHubLlmRuntime({ provider: 'openai', apiKey: 'test-key' });
      const schema = runtime.z.object({ name: runtime.z.string() });
      for (const model of ['gpt-6.1-terra-fast', 'gpt-6.1-terra', 'gpt-6.1-sol-ultrafast', 'gpt-6.1-sol-fast']) {
        const result = await runtime.generateObject({ model: runtime.modelFactory(model), schema, prompt: 'Name a chat.', maxRetries: 0 });
        expect(result.object).toEqual({ name: 'Terra chat' });
      }
      expect(payloads.map((payload) => [payload.model, payload.service_tier])).toEqual([
        ['gpt-6.1-terra', 'priority'],
        ['gpt-6.1-terra', undefined],
        ['gpt-6.1-sol', 'ultrafast'],
        ['gpt-6.1-sol', 'priority'],
      ]);
      const store = getUsageStore();
      expect(store.analytics({ model: 'gpt-6.1-terra-fast' }).totals.executions).toBe(1);
      expect(store.analytics({ model: 'gpt-6.1-terra' }).totals.executions).toBe(1);
      expect(store.analytics({ model: 'gpt-6.1-sol-ultrafast' }).totals.executions).toBe(1);
      expect(store.analytics({ model: 'gpt-6.1-sol-fast' }).totals.executions).toBe(1);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an OpenAI helper request that runs on the default tier records usage under the base model', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => responsesReply(JSON.parse(String(init?.body)).model, 'default')) as typeof fetch;
  try {
    await withTempDroneDataDir('openai-fast-downgrade-', async () => {
      const runtime = await resolveHubLlmRuntime({ provider: 'openai', apiKey: 'test-key' });
      const schema = runtime.z.object({ name: runtime.z.string() });
      await runtime.generateObject({ model: runtime.modelFactory('gpt-6.1-sol-ultrafast'), schema, prompt: 'Name a chat.', maxRetries: 0 });
      const store = getUsageStore();
      expect(store.analytics({ model: 'gpt-6.1-sol-ultrafast' }).totals.executions).toBe(0);
      expect(store.analytics({ model: 'gpt-6.1-sol' }).totals.executions).toBe(1);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
