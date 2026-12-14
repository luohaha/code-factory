import assert from 'node:assert/strict';
import test from 'node:test';
import type { RequirementDto, RequirementMessageDto } from './agent-manager-client.ts';
import { groupInbox, loadPhoneConversation, PhoneInbox } from './phone-inbox.ts';

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    data,
  };
}

function message(sequence: number, author: RequirementMessageDto['author'] = 'rd_agent', id = 'a'): RequirementMessageDto {
  return {
    id: 'msg_' + sequence, sequence, author, body: 'private text', attachments: [], createdAt: new Date(1000 + sequence).toISOString(),
    requirementId: id, sessionId: 'ses_' + id, sourceRequirementId: null, deliverToRd: false, runId: null,
  };
}

function task(id: string, state: RequirementDto['session']['state']): RequirementDto {
  const updatedAt = new Date(900).toISOString();
  return {
    id, title: id, description: '', status: state === 'running' ? 'doing' : 'waiting_confirmation',
    provider: 'codex', model: null, reasoningEffort: null, sandboxId: null, parentRequirementId: null,
    createdBy: 'human', sourceSessionId: null, completedAt: null, createdAt: updatedAt, updatedAt,
    session: {
      state, id: 'ses_' + id, requirementId: id, provider: 'codex', nativeSessionId: null, lastError: null,
      lastConsumedMessageSequence: 99, pendingMessageCount: 0, queuedMessageCount: 0, autoResumePaused: false,
      createdAt: updatedAt, updatedAt,
    },
  };
}

void test('phone receipts ignore human posts and duplicates, survive reload and stay local to the Manager', () => {
  const local = storage();
  const inbox = new PhoneInbox('alpha', local);
  inbox.receive('a', [message(3), message(1), message(2, 'human'), message(3), message(4, 'reviewer'), message(5, 'system', 'b')], true);
  assert.deepEqual(inbox.getSnapshot().get('a'), [1, 3, 4]);
  inbox.readThrough('a', 3);
  inbox.receive('a', [message(1)], true);
  assert.deepEqual(new PhoneInbox('alpha', local).getSnapshot().get('a'), [4]);
  assert.equal(new PhoneInbox('beta', local).getSnapshot().size, 0);
  assert.ok(!Array.from(local.data.values()).join('').includes('private text'));
  inbox.readThrough('a', 4);
  assert.equal(inbox.getSnapshot().size, 0);
});

void test('phone receipts remain usable when browser storage is unavailable', () => {
  const denied = () => { throw new Error('denied'); };
  const inbox = new PhoneInbox('alpha', { getItem: denied, setItem: denied });
  inbox.receive('a', [message(2)], true);
  assert.deepEqual(inbox.getSnapshot().get('a'), [2]);
  inbox.readThrough('a', 2);
  assert.equal(inbox.getSnapshot().size, 0);
});

void test('pending tasks appear only once, with failures first and unread running tasks included', () => {
  const groups = groupInbox([task('a', 'running'), task('b', 'waiting_human'), task('c', 'failed'), task('d', 'running')],
    new Map([['a', [1]], ['c', [1, 2]]]));
  assert.deepEqual(groups.pending.map(item => item.id), ['c', 'b', 'a']);
  assert.deepEqual(groups.waiting.map(item => item.id), ['b']);
  assert.equal(groups.running.length, 2);
  assert.equal(groups.unread.length, 2);
});

void test('first visit skips old history, resume reconciles active tasks and retries interrupted scans', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1001 });
  const local = storage();
  const items = [task('a', 'running'), task('b', 'failed')];
  const requests: string[] = [];
  const client = { async listMessagePage(id: string) {
    requests.push(id);
    if (requests.length === 1) throw new Error('offline');
    return { items: [message(1), message(2), message(3, 'human')], hasMore: false };
  } };
  await new PhoneInbox('alpha', local).reconcile(client, items);
  assert.deepEqual(requests, []);
  t.mock.timers.tick(20);
  const inbox = new PhoneInbox('alpha', local);
  await inbox.reconcile(client, items);
  await inbox.reconcile(client, items);
  assert.deepEqual(requests, ['a', 'a']);
  assert.deepEqual(inbox.getSnapshot().get('a'), [2]);
});

void test('initial phone conversation includes the page containing the first unread message', async () => {
  const inbox = new PhoneInbox('alpha', storage());
  inbox.receive('a', [message(99), message(199)], true);
  const page = await loadPhoneConversation({ async listMessagePage(_id, options) {
    const before = options?.before ?? 201;
    return { items: Array.from({ length: 100 }, (_, i) => message(before - 100 + i)), hasMore: before > 101 };
  } }, 'a', inbox, () => false);
  assert.equal(page.items[0]?.sequence, 1);
  assert.equal(page.items.at(-1)?.sequence, 200);
  assert.equal(page.hasMore, false);
});
