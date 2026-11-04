import assert from 'node:assert/strict';
import test from 'node:test';
import { HubSessionRepository } from '../../src/hub/assistant/hub-session-repository';
import { resetHubDatabaseForTests } from '../../src/host/hub-database';
import { setIssueMentionHook, type IssueMentionSource } from '../../src/hub/issues/issue-hooks';
import { upsertChatInStore, upsertTranscriptTurnInStore } from '../../src/hub/transcript-store';
import { withTempDroneDataDir } from '../test-helpers';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('issue mentions in agent replies are recorded: finished turns now, not imports of old ones', async () => {
  await withTempDroneDataDir('reply-mentions-', async () => {
    const seen: Array<{ text: string; source: IssueMentionSource }> = [];
    setIssueMentionHook(async (text, source) => {
      seen.push({ text, source });
      return [];
    });
    try {
      await upsertChatInStore({ droneId: 'd1', chatName: 'Builder', chatEntry: { id: 'chat-1' } });
      const now = new Date().toISOString();
      await upsertTranscriptTurnInStore({ droneId: 'd1', chatName: 'Builder', turn: { id: 't-running', at: now, prompt: 'go', ok: true, output: 'Working on I-4' } });
      await upsertTranscriptTurnInStore({ droneId: 'd1', chatName: 'Builder', turn: { id: 't-done', at: now, completedAt: now, prompt: 'go', ok: true, output: 'Logged I-4 for later.' } });
      await upsertTranscriptTurnInStore({ droneId: 'd1', chatName: 'Builder', turn: { id: 't-old', at: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:01:00.000Z', prompt: 'go', ok: true, output: 'Old I-2' } });
      await settle();
      assert.deepEqual(seen.map((item) => [item.source.sourceId, item.source.sourceLabel, item.source.source]), [
        ['d1/Builder/t-done:reply', 'Builder (reply)', { droneId: 'd1', chatName: 'Builder' }],
      ]);

      // A built-in chat's reply names its chat id; Issues fills in the rest.
      seen.length = 0;
      const repo = new HubSessionRepository();
      try {
        const session = await repo.create({ provider: 'openai', model: 'test', permissionMode: 'read-only', toolProfile: 'test', transcriptSeed: [] } as any);
        await repo.bindThread('chat-native', session.id);
        await repo.appendMessage(session as any, { role: 'user', content: [{ type: 'text', text: 'see I-9' }] } as any);
        await repo.appendMessage(session as any, { role: 'assistant', content: [{ type: 'text', text: 'Filed I-9.' }] } as any);
        assert.equal(seen.length, 1);
        assert.equal(seen[0]!.text, 'Filed I-9.');
        assert.deepEqual(seen[0]!.source.source, { chatId: 'chat-native' });
      } finally {
        repo.close();
      }
    } finally {
      setIssueMentionHook(null);
      await resetHubDatabaseForTests();
    }
  });
});
