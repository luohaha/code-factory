import assert from 'node:assert/strict';
import test from 'node:test';
import type { RequirementMessageDto } from './agent-manager-client.ts';
import { PhonePreviews } from './phone-previews.ts';

function message(sequence: number, requirementId = 'req_a'): RequirementMessageDto {
  return {
    id: 'msg_' + sequence, requirementId, sequence, sessionId: 'session', runId: null,
    author: 'rd_agent', body: 'Progress ' + sequence, attachments: [], deliverToRd: false,
    sourceRequirementId: null, createdAt: '2026-01-01T00:00:00Z',
  };
}

void test('phone previews share requests and revalidate after a version change or a minute', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let count = 0;
  const cache = new PhonePreviews({
    async listMessagePage(id, options) {
      assert.deepEqual(options, { limit: 1 });
      return { items: [message(++count, id)], hasMore: false };
    },
  });
  await Promise.all([cache.load('req_a', 'v1'), cache.load('req_a', 'v1')]);
  await cache.load('req_a', 'v1');
  assert.equal(count, 1);
  await cache.load('req_a', 'v2');
  assert.equal(cache.read('req_a'), 'Progress 2');
  t.mock.timers.tick(60_000);
  await cache.load('req_a', 'v2');
  assert.equal(cache.read('req_a'), 'Progress 3');
});

void test('live messages take priority over a delayed preview, cross-task data and failed loads', async () => {
  let count = 0;
  const cache = new PhonePreviews({
    async listMessagePage() {
      count++;
      if (count === 3) throw new Error('Unavailable');
      return { items: [count === 1 ? message(2) : message(5, 'req_b')], hasMore: false };
    },
  });
  const seen: string[] = [];
  const unsubscribe = cache.subscribe('req_a', () => seen.push(cache.read('req_a')));
  const pending = cache.load('req_a', 'v1');
  cache.record(message(4));
  await pending;
  await cache.load('req_a', 'v2');
  await cache.load('req_a', 'v3');
  assert.deepEqual(seen, ['Progress 4']);
  assert.equal(cache.read('req_a'), 'Progress 4');
  assert.equal(cache.read('req_b'), '');
  unsubscribe();
  cache.record(message(6));
  assert.deepEqual(seen, ['Progress 4']);
});
