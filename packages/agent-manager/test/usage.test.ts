import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { AgentManager } from '../src/core/agent-manager.ts';
import { runUsageRecorder, usageStatistics } from '../src/core/usage.ts';
import { createAgentManagerServer } from '../src/http/server.ts';
import { createLogger } from '../src/infrastructure/logger.ts';
import { ClaudeCodeAdapter } from '../src/runtime/adapters/claude-code.ts';
import { quotaWindows } from '../src/runtime/adapters/quota.ts';
import { QuotaService } from '../src/runtime/quota-service.ts';
import { SqliteAgentManagerStore } from '../src/storage/sqlite-store.ts';

const logger = createLogger({ level: 'silent' });
const now = new Date(2026, 10, 4, 10);
const at = (offset: number) => new Date(2026, 10, 4 + offset, 9).toISOString();
const outcome = { status: 'succeeded', nativeSessionId: 'thread', exitCode: 0, error: null, finalMessage: null } as const;

test('quota readers use window durations, reject invalid values and omit account metadata', () => {
  const resetsAt = '2026-11-07T08:00:00.000Z';
  const week = { minutes: 10080, usedPercent: 42, resetsAt };
  assert.deepEqual(quotaWindows('codex', { accountId: 'secret', rateLimitsByLimitId: {
    codex: { primary: { usedPercent: 42, windowDurationMins: 10080, resetsAt: Date.parse(resetsAt) / 1000 }, secondary: null },
  } }), [week]);
  assert.deepEqual(quotaWindows('codex', { rateLimits: {
    secondary: { usedPercent: 110, windowDurationMins: 300 }, primary: { usedPercent: 'unknown' },
  } }), []);
  assert.deepEqual(quotaWindows('claude-code', { rate_limits: {
    seven_day: { utilization: 42, resets_at: resetsAt }, five_hour: { utilization: 10, utilization_precise: 9.7 },
    extra_usage: { secret: 'private' },
  } }), [week, { minutes: 300, usedPercent: 9.7, resetsAt: null }]);
  assert.deepEqual(quotaWindows('claude-code', { rate_limits_available: false, rate_limits: { seven_day: { utilization: 0 } } }), []);
});

test('quota checks coalesce, cache, isolate failures and retain only the last successful snapshot', async () => {
  let calls = 0;
  const quotas = new QuotaService(async (provider) => {
    ++calls;
    if (provider === 'claude-code' || calls > 2) throw new Error('private error');
    return [{ minutes: 300, usedPercent: 0, resetsAt: null }];
  });
  const [one, two] = await Promise.all([quotas.get(), quotas.get(true)]);
  assert.deepEqual(one, two);
  assert.deepEqual(one.map((p) => p.status), ['available', 'unavailable']);
  assert.deepEqual(await quotas.get(), one);
  assert.equal(calls, 2);
  const next = await quotas.get(true);
  assert.equal(calls, 4);
  assert.deepEqual(next[0], { ...one[0], status: 'stale' });
  assert.doesNotMatch(JSON.stringify(next), /private/);
  quotas.stop();
});

test('session counts survive restart, ignore old and native runs, and never bill a missing baseline twice', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cf-usage-'));
  const path = join(directory, 'factory.sqlite');
  let store = new SqliteAgentManagerStore(path);
  try {
    store.createRequirement({ requirementId: 'req', sessionId: 'session', provider: 'codex', title: 'Count', description: '', now: at(-40) });
    const run = (id: string, day: number, value?: number) => {
      const { run } = store.beginRun({ runId: id, requirementId: 'req', provider: 'codex', role: 'rd', taskSummary: '', now: at(day) });
      const record = runUsageRecorder(store, run, id === 'initial' ? null : 'thread');
      if (value) {
        const report = { snapshot: [{ input: value, output: value / 10, cached: value / 2, model: 'gpt-test' }] };
        record(report);
        record(report);
      }
      store.finishRdRun(id, outcome, at(day));
    };
    run('initial', -7, 100);
    store.close();
    store = new SqliteAgentManagerStore(path);
    run('resumed', -6, 150);
    run('missing', -4);
    run('baseline', -2, 300);
    run('again', 0, 380);
    store.createRequirement({ requirementId: 'native', sessionId: 'other', provider: 'native-agent', title: 'Native', description: '', now: at(0) });
    store.beginRun({ requirementId: 'native', runId: 'native-run', provider: 'native-agent', role: 'rd', taskSummary: 'unrelated', now: at(0) });
    const stats = usageStatistics(store, 7, undefined, now);
    assert.deepEqual(stats.total, { runs: 4, recorded: 2, input: 130, cached: 65, output: 13 });
    assert.deepEqual(stats.daily.map((entry) => entry.input), [50, 0, 0, 0, 0, 0, 80]);
    assert.equal(usageStatistics(store, 30, 'codex', now).total.input, 230);
    assert.equal(usageStatistics(store, 7, 'claude-code', now).total.runs, 0);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('retained cancelled work still counts, hides its title and expires with its Requirement', () => {
  const store = new SqliteAgentManagerStore(':memory:');
  try {
    store.createRequirement({ requirementId: 'req', sessionId: 'session', provider: 'codex', title: 'Old title', description: '', now: at(-1) });
    const { run } = store.beginRun({ runId: 'review', requirementId: 'req', role: 'reviewer',
      provider: 'codex', taskSummary: 'review', now: at(-1) });
    runUsageRecorder(store, run, null)({ snapshot: [{ model: 'gpt-test', input: 110, output: 4, cached: 25 }] });
    store.finishReviewRun('review', outcome, at(-1));
    store.transitionRequirement('req', ['todo'], 'cancelled', at(-1));
    const before = usageStatistics(store, 7, undefined, now);
    assert.equal(before.total.input, 110);
    assert.equal(before.requirements[0]?.label, null);
    store.purgeExpiredRequirements({ cancelledBefore: at(0), doneBefore: at(0), now: at(0) });
    assert.equal(usageStatistics(store, 7, undefined, now).total.runs, 0);
  } finally { store.close(); }
});

test('Claude multi-turn results include subagents once, support per-turn fallback and preserve partial usage on failure', () => {
  const store = new SqliteAgentManagerStore(':memory:');
  try {
    store.createRequirement({ requirementId: 'req', sessionId: 'session', provider: 'claude-code', title: 'Count', description: '', now: at(0) });
    const begin = (runId: string) => store.beginRun({ runId, requirementId: 'req', role: 'rd', provider: 'claude-code',
      taskSummary: 'Claude', model: 'opus', now: at(0) }).run;
    const adapter = new ClaudeCodeAdapter();
    const result = (uuid: string, n?: number) => adapter.parseLine(JSON.stringify({ type: 'result', uuid,
      usage: { input_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 5, output_tokens: 1 },
      ...(n && { modelUsage: {
        opus: { inputTokens: 5 * n, cacheReadInputTokens: 5 * n, outputTokens: n },
        haiku: { inputTokens: 2, cacheReadInputTokens: 0, outputTokens: 1 },
      } }),
    }))!.usage;
    const record = runUsageRecorder(store, begin('r1'), null);
    record(result('first', 1));
    record(result('second', 2));
    record(result('second', 2));
    store.finishRdRun('r1', outcome, at(0));
    const resume = runUsageRecorder(store, begin('r2'), 'thread');
    resume(result('third', 3));
    resume(result('fallback'));
    resume(result('fallback'));
    store.finishRdRun('r2', { ...outcome, status: 'failed', exitCode: 1 }, at(0));
    const stats = usageStatistics(store, 7, undefined, now);
    assert.deepEqual(stats.total, { runs: 2, recorded: 2, input: 42, output: 5, cached: 20 });
    assert.deepEqual(stats.models.map(({ label, input, runs }) => [label, input, runs]), [['opus', 40, 2], ['haiku', 2, 1]]);
  } finally { store.close(); }
});

test('usage API includes RD and Reviewer runs under the actual provider and validates filters', async () => {
  const manager = new AgentManager({
    logger, store: new SqliteAgentManagerStore(':memory:'),
    readQuota: async () => [{ minutes: 10080, usedPercent: 21, resetsAt: null }],
    runner: { async run(request) {
      const review = request.adapter.provider === 'claude-code';
      const event = request.adapter.parseLine(JSON.stringify(review
        ? { type: 'result', usage: { input_tokens: 1, output_tokens: 2 } }
        : { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 55, output_tokens: 8 } }));
      request.onEvent?.(event!);
      return review ? { ...outcome, status: 'failed', exitCode: 1, error: 'test failure' } : outcome;
    } },
  });
  const server = createAgentManagerServer(manager);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/usage/';
  try {
    const req = manager.createRequirement({ title: 'Usage API', description: 'Test rates', provider: 'codex' });
    await manager.runRequirement(req.id);
    const pr = manager.trackPullRequest({ requirementId: req.id, repository: 'acme/repo', number: 25,
      url: 'https://github.com/acme/repo/pull/25', title: 'Review', baseBranch: 'main', headBranch: 'feature', headSha: 'sha', status: 'open' });
    await manager.requestReview(pr.id, { provider: 'claude-code' });
    const stats = await (await fetch(url + 'statistics')).json();
    assert.deepEqual(stats.total, { runs: 2, recorded: 2, input: 101, output: 10, cached: null });
    assert.equal(stats.requirements[0].key, req.id);
    assert.deepEqual(stats.roles.map((row: {key: string}) => row.key), ['rd', 'reviewer']);
    const filtered = await (await fetch(url + 'statistics?days=30&provider=claude-code')).json();
    assert.equal(filtered.daily.length, 30);
    assert.equal(filtered.total.input, 1);
    assert.equal((await fetch(url + 'statistics?days=10')).status, 400);
    assert.equal((await fetch(url + 'statistics?provider=native-agent')).status, 400);
    assert.equal((await (await fetch(url + 'quotas')).json()).providers.length, 2);
    assert.equal((await fetch(url + 'quotas/refresh', { method: 'POST' })).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await manager.close();
  }
});
