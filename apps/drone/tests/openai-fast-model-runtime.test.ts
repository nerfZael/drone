import { expect, test } from 'bun:test';
import { resolveHubLlmRuntime } from '../src/hub/llm-runtime';
import { getUsageStore } from '../src/hub/usage/UsageStore';
import { withTempDroneDataDir } from './test-helpers';

function responsesReply(model: string) {
  return Response.json({
    id: 'resp_test', object: 'response', created_at: 1, status: 'completed', model,
    output: [{
      type: 'message', id: 'msg_test', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: '{"name":"Terra chat"}', annotations: [] }],
    }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  });
}

test('OpenAI helper requests send GPT-6.1 Terra Fast as Terra on the priority tier and record usage as Fast', async () => {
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
      for (const model of ['gpt-6.1-terra-fast', 'gpt-6.1-terra']) {
        const result = await runtime.generateObject({ model: runtime.modelFactory(model), schema, prompt: 'Name a chat.', maxRetries: 0 });
        expect(result.object).toEqual({ name: 'Terra chat' });
      }
      expect(payloads.map((payload) => [payload.model, payload.service_tier])).toEqual([
        ['gpt-6.1-terra', 'priority'],
        ['gpt-6.1-terra', undefined],
      ]);
      const store = getUsageStore();
      expect(store.analytics({ model: 'gpt-6.1-terra-fast' }).totals.executions).toBe(1);
      expect(store.analytics({ model: 'gpt-6.1-terra' }).totals.executions).toBe(1);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
