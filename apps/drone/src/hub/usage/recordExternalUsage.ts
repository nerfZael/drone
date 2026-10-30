import { getUsageStore, type UsageStore } from './UsageStore';
import { parseBuiltinPromptJobTranscript } from '../builtin-transcript-sessions';
import { getUsageJournal, type UsageJournal, type UsageDelivery } from './UsageJournal';

/** The last snapshot each prompt delivered: a poll that finds the job unchanged has nothing new to record. */
const deliveredByJournal = new WeakMap<UsageJournal, Map<string, string>>();
const DELIVERED_LIMIT = 2000;

function snapshotFingerprint(input: { job: any; chatId: string; chatName: string; repo?: string; model?: string; forkedFromSessionId?: string }): string {
  const { job } = input;
  const run = job.codexAppServer?.run;
  return JSON.stringify([run?.state ?? job.state, run?.updatedAt, job.updatedAt, job.transcript?.parsedAt,
    job.transcript?.usage?.length, typeof job.stdout === 'string' ? job.stdout.length : null, job.stdoutBytes,
    job.exitStatusSource, job.codexAppServer?.runId, job.claudeStream?.runId, job.claudeStream?.turnId,
    input.chatId, input.chatName, input.repo, input.model, input.forkedFromSessionId]);
}

export function recordExternalUsage(input: { job: any; droneId: string; chatId: string; chatName: string; repo?: string; model?: string; forkedFromSessionId?: string }, journal: UsageJournal = getUsageJournal(), destination?: UsageStore): void {
  const { job } = input;
  if (!job) return;
  // Reconciliation polls running prompts every few seconds; rewriting an unchanged run's every observation each
  // time was a seventh of the Hub's time. Snapshots without a timestamp are always recorded.
  const deliveredKey = `${input.droneId}\u0000${String(job.id ?? '')}`;
  const fingerprint = job.updatedAt || job.codexAppServer?.run?.updatedAt ? snapshotFingerprint(input) : '';
  let delivered = deliveredByJournal.get(journal);
  if (!delivered) deliveredByJournal.set(journal, delivered = new Map());
  if (fingerprint && delivered.get(deliveredKey) === fingerprint) return;
  const watch = journal.watch({ droneId: input.droneId, promptId: String(job.id ?? ''), chatId: input.chatId,
    chatName: input.chatName, repo: input.repo, model: input.model,
    ...(input.forkedFromSessionId ? { forkedFromSessionId: input.forkedFromSessionId } : {}) });
  const run = job.codexAppServer?.run;
  const state = run?.state ?? job.state;
  if (state === 'queued') return;
  const transcript = job.transcript ?? parseBuiltinPromptJobTranscript(job.kind, job.stdout ?? '');
  const configured = input.model ?? transcript?.model ?? 'unknown';
  const observations = (transcript?.usage ?? []).map((item: any) => {
    let model = item.model === 'unknown' && job.kind !== 'codex' ? configured : item.model;
    let provider = item.provider;
    if (job.kind === 'opencode' && model.includes('/')) {
      const slash = model.indexOf('/');
      provider = model.slice(0, slash); model = model.slice(slash + 1);
    }
    return { ...item, model, provider };
  });
  // A Claude run spans several turns once background tasks keep it alive, and
  // each turn reports only its own usage. Its first turn keeps the run's id.
  const claudeTurnId = String(job.claudeStream?.turnId ?? '');
  const claudeExecution = job.claudeStream?.runId
    ? `external:${input.droneId}:${job.claudeStream.runId}${
        claudeTurnId && claudeTurnId !== job.claudeStream.runId ? `:${claudeTurnId}` : ''
      }`
    : '';
  const delivery: UsageDelivery = { execution: { id: job.codexAppServer?.runId
      ? `external:${input.droneId}:${job.codexAppServer.runId}`
      : claudeExecution || `external:${input.droneId}:${job.id}:${job.startedAt ?? job.createdAt}`,
    chatId: input.chatId, droneId: input.droneId, chatName: input.chatName, repo: input.repo,
    agent: job.kind, startedAt: run?.startedAt ?? job.startedAt ?? job.createdAt, status: state,
    snapshotAt: run?.updatedAt ?? job.updatedAt ?? transcript?.parsedAt,
    ...(watch.forkedFromSessionId ? { forkedFromSessionId: watch.forkedFromSessionId } : {}),
  }, observations, replace: true };
  if (['done', 'failed', 'canceled'].includes(state) && job.exitStatusSource !== 'missing-exit-file') {
    journal.complete(watch, delivery);
  } else journal.append(delivery);
  try {
    const store = destination ?? getUsageStore();
    store.bindChat(input.chatId, input.droneId, input.chatName, input.repo);
    journal.drain(store);
    if (fingerprint) {
      delivered.delete(deliveredKey);
      delivered.set(deliveredKey, fingerprint);
      if (delivered.size > DELIVERED_LIMIT) delivered.delete(delivered.keys().next().value!);
    }
  } catch (error) {
    console.warn('External usage delivery pending:', error instanceof Error ? error.message : String(error));
  }
}
