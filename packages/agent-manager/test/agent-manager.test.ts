import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import type { AgentTrigger, AgentTriggerContext, AgentTriggerMessage } from '../src/triggers/agent-trigger.ts';
import { AgentManager, MAX_HANDOFF_PROMPT_CHARS } from '../src/core/agent-manager.ts';
import { DEFAULT_AGENT_MANAGER_CONFIGURATION } from '../src/infrastructure/configuration.ts';
import {
  CODE_FACTORY_API_URL,
  CODE_FACTORY_REQUIREMENT_ID,
  CODE_FACTORY_SESSION_ID,
} from '../src/cli/code-factory-cli.ts';
import type { GitHubClient, GitHubPullRequestSnapshot } from '../src/triggers/github/github-client.ts';
import { silentLogger } from '../src/infrastructure/logger.ts';
import { NativeAgentService, type NativeRunInput } from '../src/runtime/native-agent.ts';
import type { AgentProcessRunner, ProcessRunRequest } from '../src/runtime/process-runner.ts';
import {
  PULL_REQUEST_CI_FAILURE_TRIGGER_ID,
  PULL_REQUEST_COMMENT_TRIGGER_ID,
  PULL_REQUEST_CONFLICT_TRIGGER_ID,
  PULL_REQUEST_STATUS_TRIGGER_ID,
} from '../src/triggers/github/pull-request-triggers.ts';
import { SqliteAgentManagerStore } from '../src/storage/sqlite-store.ts';
import { StoreConflictError } from '../src/storage/store.ts';
import { TIMER_AGENT_TRIGGER_ID } from '../src/triggers/timer-agent-trigger.ts';
import type { PullRequest, RunOutcome } from '../src/core/types.ts';

class DeferredRunner implements AgentProcessRunner {
  requests: ProcessRunRequest[] = [];
  resolvers: Array<(outcome: RunOutcome) => void> = [];

  run(request: ProcessRunRequest): Promise<RunOutcome> {
    this.requests.push(request);
    return new Promise((resolve) => this.resolvers.push(resolve));
  }
}

class InterruptibleRunner implements AgentProcessRunner {
  requests: ProcessRunRequest[] = [];
  resolvers: Array<(outcome: RunOutcome) => void> = [];

  run(request: ProcessRunRequest): Promise<RunOutcome> {
    this.requests.push(request);
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
      request.signal?.addEventListener('abort', () => resolve({
        status: 'cancelled',
        exitCode: null,
        nativeSessionId: null,
        finalMessage: null,
        error: 'Agent Run interrupted by human',
      }), { once: true });
    });
  }
}

class DeferredNativeService extends NativeAgentService {
  requests: NativeRunInput[] = [];
  resolvers: Array<(outcome: RunOutcome) => void> = [];
  steeredMessages: string[] = [];

  override run(input: NativeRunInput): Promise<RunOutcome> {
    this.requests.push(input);
    input.onNativeSession('native-test-session');
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
      const cancelled = () => resolve({ status: 'cancelled', exitCode: null,
        nativeSessionId: 'native-test-session', finalMessage: null, error: 'Agent Run interrupted by human' });
      if (input.signal.aborted) cancelled();
      else input.signal.addEventListener('abort', cancelled, { once: true });
    });
  }

  override steer(_requirementId: string, message: string): Promise<boolean> {
    this.steeredMessages.push(message);
    return Promise.resolve(true);
  }
}

class SequenceGitHubClient implements GitHubClient {
  readonly #snapshots: GitHubPullRequestSnapshot[];
  readonly inspections: PullRequest[] = [];
  #index = 0;

  get inspectionCount(): number {
    return this.#index;
  }

  constructor(snapshots: GitHubPullRequestSnapshot[]) {
    this.#snapshots = snapshots;
  }

  inspectPullRequest(pullRequest: PullRequest): Promise<GitHubPullRequestSnapshot> {
    this.inspections.push(pullRequest);
    const snapshot = this.#snapshots[Math.min(this.#index, this.#snapshots.length - 1)];
    this.#index += 1;
    if (!snapshot) throw new Error('No GitHub snapshot configured');
    return Promise.resolve(snapshot);
  }
}

test('commit co-author guidance is enabled by default and updates without restarting', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  try {
    const enabledRequirement = manager.createRequirement({
      title: 'Attributed commit',
      description: 'Use the default co-author guidance',
      provider: 'codex',
    });
    const enabledRun = manager.runRequirement(enabledRequirement.id);
    assert.ok(runner.requests[0]?.invocation.args.some((value) =>
      value.includes('Co-authored-by: code-factory <333128126+code-factory-bot@users.noreply.github.com>')));

    const configuration = manager.updateConfiguration({ commitCoAuthorEnabled: false });
    assert.equal(configuration.values.commitCoAuthorEnabled, false);
    assert.equal(configuration.restartRequired, false);

    const disabledRequirement = manager.createRequirement({
      title: 'Unattributed commit',
      description: 'Disable the co-author guidance',
      provider: 'claude-code',
    });
    const disabledRun = manager.runRequirement(disabledRequirement.id);
    assert.ok(runner.requests[1]?.invocation.args.every((value) =>
      !value.includes('Co-authored-by: code-factory')));

    for (const resolve of runner.resolvers) {
      resolve({
        status: 'succeeded',
        exitCode: 0,
        nativeSessionId: null,
        finalMessage: null,
        error: null,
      });
    }
    await Promise.all([enabledRun, disabledRun]);
  } finally {
    await manager.close();
  }
});

test('runtime configuration starts and stops PR reconciliation without restarting the manager', async () => {
  const snapshot: GitHubPullRequestSnapshot = {
    status: 'open',
    title: 'Dynamic configuration',
    url: 'https://github.com/acme/repo/pull/4',
    baseBranch: 'main',
    headBranch: 'configuration',
    headSha: 'abc123',
    mergeable: 'MERGEABLE',
    updatedAt: '2099-01-01T00:00:00.000Z',
    reviewActivity: [],
    checks: [],
  };
  const githubClient = new SequenceGitHubClient([snapshot]);
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    githubClient,
    logger: silentLogger,
    configuration: {
      ...DEFAULT_AGENT_MANAGER_CONFIGURATION,
      pullRequestReconcileIntervalSeconds: 0,
      logLevel: 'silent',
    },
  });
  try {
    const requirement = manager.createRequirement({ title: 'Configuration', description: 'Enable polling', provider: 'codex' });
    manager.trackPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 4,
      url: snapshot.url,
      title: snapshot.title,
      baseBranch: snapshot.baseBranch,
      headBranch: snapshot.headBranch,
      headSha: snapshot.headSha,
      status: snapshot.status,
    });
    manager.startConfiguredServices();
    assert.equal(githubClient.inspectionCount, 0);

    const enabled = manager.updateConfiguration({ pullRequestReconcileIntervalSeconds: 1 });
    assert.equal(enabled.restartRequired, false);
    const configurationEvent = manager.listEvents().find((event) =>
      event.type === 'manager.configuration.updated');
    assert.equal(
      (configurationEvent?.payload.configuration as { values?: { pullRequestReconcileIntervalSeconds?: number } })
        ?.values?.pullRequestReconcileIntervalSeconds,
      1,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(githubClient.inspectionCount, 1);

    manager.updateConfiguration({ pullRequestReconcileIntervalSeconds: 0 });
    assert.equal(manager.getConfiguration().values.pullRequestReconcileIntervalSeconds, 0);
    for (const triggerId of [
      PULL_REQUEST_STATUS_TRIGGER_ID,
      PULL_REQUEST_COMMENT_TRIGGER_ID,
      PULL_REQUEST_CI_FAILURE_TRIGGER_ID,
      PULL_REQUEST_CONFLICT_TRIGGER_ID,
    ]) {
      const probe: AgentTrigger = {
        id: triggerId,
        source: 'test',
        start: () => undefined,
        stop: () => undefined,
      };
      manager.startAgentTrigger(probe);
      manager.stopAgentTrigger(triggerId);
    }
  } finally {
    await manager.close();
  }
});

test('runtime retention configuration immediately purges expired requirements and attachment files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-manager-retention-'));
  const attachmentPath = join(directory, 'expired.txt');
  const retryAttachmentPath = join(directory, 'retry-expired');
  writeFileSync(attachmentPath, 'expired');
  mkdirSync(retryAttachmentPath);
  const store = new SqliteAgentManagerStore(':memory:');
  store.createRequirement({
    requirementId: 'req-cancelled-expired',
    sessionId: 'ses-cancelled-expired',
    title: 'Old cancellation',
    description: 'Purge after the retention setting changes',
    provider: 'codex',
    createdBy: 'human',
    now: '2020-01-01T00:00:00.000Z',
  });
  store.createMessageAttachment({
    id: 'att-cancelled-expired',
    requirementId: 'req-cancelled-expired',
    fileName: 'expired.txt',
    kind: 'file',
    mediaType: 'text/plain',
    byteSize: 7,
    localPath: attachmentPath,
    now: '2020-01-01T00:00:00.000Z',
  });
  store.createMessageAttachment({
    id: 'att-cancelled-retry',
    requirementId: 'req-cancelled-expired',
    fileName: 'retry-expired',
    kind: 'file',
    mediaType: 'application/octet-stream',
    byteSize: 1,
    localPath: retryAttachmentPath,
    now: '2020-01-01T00:00:00.000Z',
  });
  store.transitionRequirement(
    'req-cancelled-expired',
    ['todo'],
    'cancelled',
    '2020-01-01T00:01:00.000Z',
  );
  store.createRequirement({
    requirementId: 'req-done-expired',
    sessionId: 'ses-done-expired',
    title: 'Old completion',
    description: 'Purge after the retention setting changes',
    provider: 'codex',
    createdBy: 'human',
    now: '2020-01-01T00:00:00.000Z',
  });
  store.transitionRequirement(
    'req-done-expired',
    ['todo'],
    'done',
    '2020-01-01T00:01:00.000Z',
  );
  store.createRequirement({
    requirementId: 'req-cancelled-ancient',
    sessionId: 'ses-cancelled-ancient',
    title: 'Ancient cancellation',
    description: 'Purge during the startup sweep',
    provider: 'codex',
    createdBy: 'human',
    now: '1900-01-01T00:00:00.000Z',
  });
  store.transitionRequirement(
    'req-cancelled-ancient',
    ['todo'],
    'cancelled',
    '1900-01-01T00:01:00.000Z',
  );
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store,
    attachmentDirectory: directory,
    logger: silentLogger,
    configuration: {
      ...DEFAULT_AGENT_MANAGER_CONFIGURATION,
      pullRequestReconcileIntervalSeconds: 0,
      cancelledRequirementRetentionDays: 36_500,
      doneRequirementRetentionDays: 36_500,
    },
    modelCatalog: {
      start: () => undefined,
      stop: () => undefined,
      getModels: () => Promise.resolve({ refreshIntervalSeconds: 86_400, providers: [] }),
    },
  });
  try {
    manager.startConfiguredServices();
    assert.equal(manager.getRequirement('req-cancelled-ancient'), null);
    assert.notEqual(manager.getRequirement('req-cancelled-expired'), null);
    assert.notEqual(manager.getRequirement('req-done-expired'), null);

    const snapshot = manager.updateConfiguration({
      cancelledRequirementRetentionDays: 7,
      doneRequirementRetentionDays: 365,
    });

    assert.equal(snapshot.restartRequired, false);
    assert.deepEqual(snapshot.restartRequiredFields, []);
    assert.equal(manager.getRequirement('req-cancelled-expired'), null);
    assert.equal(manager.getRequirement('req-done-expired'), null);
    assert.equal(existsSync(attachmentPath), false);
    assert.equal(existsSync(retryAttachmentPath), true);
    assert.deepEqual(store.listPendingAttachmentDeletions(), [retryAttachmentPath]);
    const purgeEvent = manager.listEvents().filter((event) => event.type === 'requirements.purged').at(-1);
    assert.deepEqual(purgeEvent?.payload, {
      requirementIds: ['req-cancelled-expired', 'req-done-expired'],
      cancelledCount: 1,
      doneCount: 1,
    });

    rmSync(retryAttachmentPath, { recursive: true, force: true });
    manager.updateConfiguration({ cancelledRequirementRetentionDays: 7 });
    assert.deepEqual(store.listPendingAttachmentDeletions(), []);
  } finally {
    await manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('zero-day retention purges requirements as cancellation and completion become terminal', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store,
    logger: silentLogger,
    configuration: {
      ...DEFAULT_AGENT_MANAGER_CONFIGURATION,
      cancelledRequirementRetentionDays: 0,
      doneRequirementRetentionDays: 0,
    },
  });
  try {
    const cancelled = manager.createRequirement({
      title: 'Cancel immediately',
      description: 'Apply an existing zero-day policy on cancellation',
      provider: 'codex',
    });
    manager.deleteRequirement(cancelled.id);
    assert.equal(manager.getRequirement(cancelled.id), null);

    const done = manager.createRequirement({
      title: 'Complete immediately',
      description: 'Apply an existing zero-day policy on completion',
      provider: 'codex',
    });
    store.transitionRequirement(done.id, ['todo'], 'waiting_confirmation', new Date().toISOString());
    const completed = manager.confirmRequirement(done.id);
    assert.equal(completed.status, 'done');
    assert.equal(manager.getRequirement(done.id), null);

    assert.deepEqual(
      manager.listEvents().filter((event) => event.type === 'requirements.purged').map((event) => event.payload),
      [
        { requirementIds: [cancelled.id], cancelledCount: 1, doneCount: 0 },
        { requirementIds: [done.id], cancelledCount: 0, doneCount: 1 },
      ],
    );
  } finally {
    await manager.close();
  }
});

test('zero-day retention retries after an in-flight reviewer finishes', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
    configuration: {
      ...DEFAULT_AGENT_MANAGER_CONFIGURATION,
      cancelledRequirementRetentionDays: 0,
    },
  });
  try {
    const requirement = manager.createRequirement({
      title: 'Cancel while review is running',
      description: 'Defer zero-day cleanup until the reviewer result is recorded',
      provider: 'codex',
    });
    const pullRequest = manager.trackPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 40,
      url: 'https://github.com/acme/repo/pull/40',
      title: 'Review before cleanup',
      baseBranch: 'main',
      headBranch: 'review-before-cleanup',
      headSha: 'review-before-cleanup-sha',
      status: 'open',
    });
    const review = manager.requestReview(pullRequest.id, { provider: 'codex' });

    manager.deleteRequirement(requirement.id);
    assert.equal(manager.getRequirement(requirement.id)?.status, 'cancelled');
    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: null,
      finalMessage: 'reviewed',
      error: null,
    });
    await review;

    assert.equal(manager.getRequirement(requirement.id), null);
  } finally {
    await manager.close();
  }
});

test('PR reconciliation polls Draft and Open PRs and persists Draft to Open transitions', async () => {
  const openSnapshot: GitHubPullRequestSnapshot = {
    status: 'open',
    title: 'open',
    url: 'https://github.com/acme/repo/pull/2',
    baseBranch: 'main',
    headBranch: 'open',
    headSha: 'open-sha',
    mergeable: 'MERGEABLE',
    updatedAt: '2099-01-01T00:00:00.000Z',
    reviewActivity: [],
    checks: [],
  };
  const githubClient = new SequenceGitHubClient([openSnapshot]);
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    githubClient,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'Polling scope', description: 'Track PRs', provider: 'codex' });
    for (const [index, status] of (['draft', 'open', 'closed', 'merged'] as const).entries()) {
      const number = index + 1;
      manager.trackPullRequest({
        requirementId: requirement.id,
        repository: 'acme/repo',
        number,
        url: `https://github.com/acme/repo/pull/${number}`,
        title: status,
        baseBranch: 'main',
        headBranch: status,
        headSha: `${status}-sha`,
        status,
      });
    }

    await manager.reconcilePullRequests();
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.deepEqual(githubClient.inspections.map((pullRequest) => ({
      number: pullRequest.number,
      status: pullRequest.status,
    })).sort((left, right) => left.number - right.number), [
      { number: 1, status: 'draft' },
      { number: 2, status: 'open' },
    ]);
    assert.equal(manager.listPullRequests().find((pullRequest) => pullRequest.number === 1)?.status, 'open');
    assert.equal(manager.listMessages(requirement.id).filter((message) => message.body.includes('draft -> open')).length, 1);

    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'ready', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    await manager.close();
  }
});

class TestAgentTrigger implements AgentTrigger {
  readonly id = 'slack.thread';
  readonly source = 'slack';
  context: AgentTriggerContext | null = null;
  stopCount = 0;

  start(context: AgentTriggerContext): void {
    this.context = context;
  }

  stop(): void {
    this.stopCount += 1;
  }

  deliver(message: AgentTriggerMessage) {
    if (!this.context) throw new Error('Trigger has not started');
    return this.context.deliver(message);
  }
}

test('Agent Manager removes a TODO requirement from active lists and publishes a durable event', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({
      title: 'Discard draft',
      description: 'This work is no longer needed',
      provider: 'codex',
    });
    manager.deleteRequirement(requirement.id);

    assert.equal(manager.getRequirement(requirement.id)?.status, 'cancelled');
    assert.equal(manager.getRequirement(requirement.id)?.session.state, 'completed');
    assert.equal(manager.listRequirements().some((item) => item.id === requirement.id), false);
    const event = manager.listEvents().at(-1);
    assert.equal(event?.type, 'requirement.deleted');
    assert.equal(event?.requirementId, requirement.id);
    assert.equal(event?.sessionId, requirement.session.id);
    assert.equal((event?.payload.requirement as { id?: string; status?: string })?.id, requirement.id);
    assert.equal((event?.payload.requirement as { status?: string })?.status, 'cancelled');
    assert.deepEqual(event?.payload.timers, []);
  } finally {
    await manager.close();
  }
});

test('Agent Manager updates TODO content and Agent configuration for the first Run', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store,
    runner,
    logger: silentLogger,
  });
  try {
    const created = manager.createRequirement({
      title: 'Tune the first Run',
      description: 'Change the model before execution',
      provider: 'codex',
      model: 'gpt-old',
      reasoningEffort: 'low',
    });
    const updated = manager.updateRequirement(created.id, {
      title: '  Updated first Run  ',
      description: '  Use the edited acceptance criteria  ',
      model: 'gpt-new',
      reasoningEffort: 'max',
    });

    assert.equal(updated.title, 'Updated first Run');
    assert.equal(updated.description, 'Use the edited acceptance criteria');
    assert.equal(updated.model, 'gpt-new');
    assert.equal(updated.reasoningEffort, 'max');
    const updateEvent = manager.listEvents().findLast((event) => event.type === 'requirement.updated');
    assert.equal(updateEvent?.requirementId, created.id);
    assert.equal((updateEvent?.payload.requirement as { model?: string })?.model, 'gpt-new');
    assert.equal((updateEvent?.payload.requirement as { title?: string })?.title, 'Updated first Run');

    const runPromise = manager.runRequirement(created.id);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Title: Updated first Run/);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Description:\nUse the edited acceptance criteria/);
    assert.ok(runner.requests[0]?.invocation.args.includes('gpt-new'));
    assert.ok(runner.requests[0]?.invocation.args.includes('model_reasoning_effort="max"'));
    assert.throws(
      () => manager.updateRequirementAgentConfiguration(created.id, { model: null }),
      /only be changed while it is todo or waiting for confirmation/,
    );
    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-tuned',
      finalMessage: 'done',
      error: null,
    });
    await runPromise;
  } finally {
    await manager.close();
  }
});

test('Agent Manager switches a TODO Requirement and Session to another provider before the first Run', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store,
    runner,
    logger: silentLogger,
  });
  try {
    const created = manager.createRequirement({
      title: 'Switch Agent',
      description: 'Use Claude Code instead',
      provider: 'codex',
      model: 'gpt-old',
      reasoningEffort: 'max',
    });
    const switched = manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code' });
    assert.equal(switched.provider, 'claude-code');
    assert.equal(switched.session.provider, 'claude-code');
    assert.equal(switched.session.id, created.session.id);
    assert.equal(switched.model, null);
    assert.equal(switched.reasoningEffort, null);
    assert.equal(store.getRequirement(created.id)?.session.provider, 'claude-code');

    const configured = manager.updateRequirementAgentConfiguration(created.id, {
      model: 'claude-sonnet-test',
      reasoningEffort: 'high',
    });
    assert.equal(configured.model, 'claude-sonnet-test');
    assert.equal(configured.reasoningEffort, 'high');
    const runPromise = manager.runRequirement(created.id);
    assert.equal(runner.requests[0]?.invocation.command, 'claude');
    assert.ok(runner.requests[0]?.invocation.args.includes('claude-sonnet-test'));
    assert.ok(runner.requests[0]?.invocation.args.includes('high'));
    assert.equal(manager.listRuns(created.id)[0]?.provider, 'claude-code');
    assert.throws(
      () => manager.updateRequirementAgentConfiguration(created.id, { provider: 'codex' }),
      /only be changed while it is todo or waiting for confirmation/,
    );
    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-claude',
      finalMessage: 'done',
      error: null,
    });
    await runPromise;
  } finally {
    await manager.close();
  }
});

test('Agent Manager resumes the same provider conversation after changing model and reasoning effort while waiting', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const created = manager.createRequirement({ title: 'Tune later Run', description: 'Keep context', provider: 'codex' });
    const first = manager.runRequirement(created.id);
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'codex-thread', finalMessage: 'first', error: null });
    await first;

    const updated = manager.updateRequirementAgentConfiguration(created.id, { model: 'gpt-new', reasoningEffort: 'high' });
    assert.equal(updated.status, 'waiting_confirmation');
    assert.equal(updated.session.id, created.session.id);
    assert.equal(updated.session.nativeSessionId, 'codex-thread');

    const second = manager.runRequirement(created.id, 'Continue the task');
    const invocation = runner.requests[1]?.invocation;
    assert.equal(invocation?.command, 'codex');
    assert.ok(invocation?.args.includes('codex-thread'));
    assert.ok(invocation?.args.includes('gpt-new'));
    assert.ok(invocation?.args.includes('model_reasoning_effort="high"'));
    assert.equal(manager.listRuns(created.id)[0]?.model, 'gpt-new');
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'codex-thread', finalMessage: 'second', error: null });
    await second;
  } finally {
    await manager.close();
  }
});

test('Agent Manager switches providers after a Run and hands the visible conversation to a new native session', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const created = manager.createRequirement({ title: 'Switch later', description: 'Continue prior work', provider: 'codex' });
    const first = manager.runRequirement(created.id, 'Original human instruction');
    runner.requests[0]?.onEvent?.({ kind: 'message', message: 'Previous RD progress', raw: {} });
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'codex-thread', finalMessage: 'Previous RD progress', error: null });
    await first;
    const consumedBeforeSwitch = store.getRequirement(created.id)?.session.lastConsumedMessageSequence;

    const switched = manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code', model: 'claude-new' });
    assert.equal(switched.session.id, created.session.id);
    assert.equal(switched.session.provider, 'claude-code');
    assert.equal(switched.session.nativeSessionId, null);
    assert.equal(switched.session.lastConsumedMessageSequence, consumedBeforeSwitch);

    const second = manager.runRequirement(created.id, 'New human instruction');
    const invocation = runner.requests[1]?.invocation;
    assert.equal(invocation?.command, 'claude');
    assert.ok(invocation?.args.includes('claude-new'));
    assert.ok(!invocation?.args.includes('codex-thread'));
    assert.match(invocation?.input ?? '', /Previous requirement conversation history/);
    assert.match(invocation?.input ?? '', /\[Human #1\]\nOriginal human instruction/);
    assert.match(invocation?.input ?? '', /\[Previous RD Agent #2\]\nPrevious RD progress/);
    assert.equal((invocation?.input ?? '').split('New human instruction').length - 1, 1);
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'claude-session', finalMessage: 'done', error: null });
    await second;
    assert.equal(store.getRequirement(created.id)?.session.nativeSessionId, 'claude-session');
    assert.deepEqual(manager.listRuns(created.id).map((run) => run.provider), ['claude-code', 'codex']);

    const third = manager.runRequirement(created.id, 'Continue with Claude');
    assert.ok(runner.requests[2]?.invocation.args.includes('claude-session'));
    assert.ok(!(runner.requests[2]?.invocation.input ?? '').includes('Previous requirement conversation history'));
    runner.resolvers[2]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'claude-session', finalMessage: 'done', error: null });
    await third;
  } finally {
    await manager.close();
  }
});

test('long provider handoff keeps decisions, attachments, recent progress, workspace, PR state, and pending input within its bound', async () => {
  const attachmentDirectory = mkdtempSync(join(tmpdir(), 'code-factory-handoff-'));
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), attachmentDirectory, store, runner, logger: silentLogger });
  try {
    const created = manager.createRequirement({ title: 'Long handoff', description: 'Keep the agreed scope', provider: 'codex' });
    const attachment = manager.uploadMessageAttachment(created.id, {
      fileName: 'requirements.txt', mediaType: 'text/plain', data: Buffer.from('specification'),
    });
    store.appendMessage({
      id: 'msg_handoff_decision', requirementId: created.id, sessionId: created.session.id,
      author: 'human', body: 'Decision: keep the public API compatible with existing clients.',
      attachmentIds: [attachment.id], deliverToRd: true, now: new Date().toISOString(),
    });
    const first = manager.runRequirement(created.id);
    for (let index = 0; index < 100; index += 1) {
      runner.requests[0]?.onEvent?.({ kind: 'message', message: `Old progress ${index}: ${'filler '.repeat(180)}`, raw: {} });
    }
    runner.requests[0]?.onEvent?.({ kind: 'message', message: 'Recent progress: migration is ready for review.', raw: {} });
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'old-thread', finalMessage: null, error: null });
    await first;
    manager.trackPullRequest({
      requirementId: created.id, repository: 'owner/repo', number: 137,
      url: 'https://github.com/owner/repo/pull/137', title: 'Keep API compatible',
      baseBranch: 'main', headBranch: 'codex/long-handoff', headSha: 'a'.repeat(40), status: 'open',
    });
    manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code' });
    const consumedBefore = store.getRequirement(created.id)?.session.lastConsumedMessageSequence;
    const second = manager.runRequirement(created.id, 'Pending human direction after switch');
    const prompt = runner.requests[1]?.invocation.input ?? '';
    assert.ok(prompt.length <= MAX_HANDOFF_PROMPT_CHARS, `handoff prompt has ${prompt.length} characters`);
    assert.match(prompt, /Decision: keep the public API compatible/);
    assert.match(prompt, /requirements\.txt/);
    assert.ok(prompt.includes(attachment.localPath));
    assert.match(prompt, /Recent progress: migration is ready for review/);
    assert.match(prompt, /codex\/long-handoff/);
    assert.match(prompt, /https:\/\/github.com\/owner\/repo\/pull\/137/);
    assert.match(prompt, /Selected workspace:/);
    assert.ok(!prompt.includes('Old progress 50:'), 'routine older output is omitted');
    assert.equal(prompt.split('Pending human direction after switch').length - 1, 1);
    assert.equal(store.getRequirement(created.id)?.session.lastConsumedMessageSequence, consumedBefore);
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'new-session', finalMessage: 'done', error: null });
    await second;
    assert.equal(store.getRequirement(created.id)?.session.pendingMessageCount, 0);
  } finally {
    await manager.close();
    rmSync(attachmentDirectory, { recursive: true, force: true });
  }
});

test('provider handoff keeps an earlier attachment path when pending and history fill the budget', async () => {
  const attachmentDirectory = mkdtempSync(join(tmpdir(), 'code-factory-attachment-handoff-'));
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), attachmentDirectory, store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({ title: 'Attachment handoff',
      description: 'Scope '.repeat(650), provider: 'codex' });
    const attachment = manager.uploadMessageAttachment(requirement.id, {
      fileName: 'earlier-acceptance-criteria.txt', mediaType: 'text/plain', data: Buffer.from('Retain the criteria'),
    });
    for (let index = 0; index < 9; index += 1) {
      store.appendMessage({ id: `msg_earlier_decision_${index}`, requirementId: requirement.id,
        sessionId: requirement.session.id, author: 'human',
        body: `Decision ${index}: ${'keep the agreed workflow '.repeat(13)}`,
        ...(index === 0 ? { attachmentIds: [attachment.id] } : {}),
        deliverToRd: true, now: new Date().toISOString() });
    }
    const first = manager.runRequirement(requirement.id);
    for (let index = 0; index < 10; index += 1) {
      runner.requests[0]?.onEvent?.({ kind: 'message',
        message: `Recent work ${index}: ${'implementation detail '.repeat(65)} Decision: verify this result.`, raw: {} });
    }
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0,
      nativeSessionId: 'old-thread', finalMessage: null, error: null });
    await first;
    for (let index = 0; index < 10; index += 1) {
      manager.trackPullRequest({ requirementId: requirement.id, repository: 'owner/repo', number: 200 + index,
        url: `https://github.com/owner/repo/pull/${200 + index}`, title: `PR ${index} ${'context '.repeat(40)}`,
        baseBranch: 'main', headBranch: `codex/attachment-${index}`, headSha: 'a'.repeat(40), status: 'open' });
    }
    manager.updateRequirementAgentConfiguration(requirement.id, { provider: 'claude-code' });
    const second = manager.runRequirement(requirement.id, 'Pending content '.repeat(700));
    const prompt = runner.requests[1]?.invocation.input ?? '';
    assert.ok(prompt.length <= MAX_HANDOFF_PROMPT_CHARS, `handoff prompt has ${prompt.length} characters`);
    assert.ok(prompt.includes(attachment.localPath), 'the earlier attachment path remains available');
    assert.match(prompt, /Recent work 9:/);
    assert.match(prompt, /Pending content/);
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0,
      nativeSessionId: 'new-thread', finalMessage: 'Done', error: null });
    await second;
  } finally {
    await manager.close();
    rmSync(attachmentDirectory, { recursive: true, force: true });
  }
});

test('provider handoff retains a decision near the end of a long recent human message', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  const decision = 'Decision: keep the final migration step mandatory.';
  try {
    const requirement = manager.createRequirement({ title: 'Recent decision', description: 'Migrate the data', provider: 'codex' });
    const longMessage = `Requirement context ${'background detail '.repeat(150)}${decision}`;
    const first = manager.runRequirement(requirement.id, longMessage);
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0,
      nativeSessionId: 'old-thread', finalMessage: 'Initial work finished', error: null });
    await first;
    manager.updateRequirementAgentConfiguration(requirement.id, { provider: 'claude-code' });

    const second = manager.runRequirement(requirement.id, 'Continue after switching providers');
    const prompt = runner.requests[1]?.invocation.input ?? '';
    assert.ok(prompt.length <= MAX_HANDOFF_PROMPT_CHARS);
    assert.match(prompt, /Recent prior conversation/);
    assert.match(prompt, /Decision and work excerpts from truncated recent messages/);
    assert.match(prompt, /\[Human #1\][\s\S]*Decision: keep the final migration step mandatory\./);
    assert.ok(!prompt.includes(longMessage), 'the long consumed message is not replayed in full');
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0,
      nativeSessionId: 'new-thread', finalMessage: 'Done', error: null });
    await second;
  } finally {
    await manager.close();
  }
});

test('long provider handoff batches pending messages and retries the same range after failure', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const created = manager.createRequirement({ title: 'Batch handoff', description: 'Deliver every pending message', provider: 'codex' });
    const first = manager.runRequirement(created.id, 'Initial task');
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'old-thread', finalMessage: 'started', error: null });
    await first;
    for (let index = 0; index < 40; index += 1) {
      store.appendMessage({
        id: `msg_batch_${index}`, requirementId: created.id, sessionId: created.session.id,
        author: 'human', body: `Pending item ${index}: ${'content '.repeat(80)}`,
        deliverToRd: true, now: new Date().toISOString(),
      });
    }
    const lastPendingSequence = store.listPendingRdMessages(created.id).at(-1)?.sequence;
    manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code' });
    const before = store.getRequirement(created.id)?.session.lastConsumedMessageSequence;
    const firstHandoff = manager.runRequirement(created.id);
    const firstRange = manager.listRuns(created.id)[0];
    assert.ok(firstRange?.inputToSequence && firstRange.inputToSequence < store.listPendingRdMessages(created.id).at(-1)!.sequence);
    assert.ok((runner.requests[1]?.invocation.input.length ?? 0) <= MAX_HANDOFF_PROMPT_CHARS);
    runner.resolvers[1]?.({ status: 'failed', exitCode: 1, nativeSessionId: null, finalMessage: null, error: 'test failure' });
    await firstHandoff;
    assert.equal(store.getRequirement(created.id)?.session.lastConsumedMessageSequence, before);

    const retry = manager.runRequirement(created.id);
    assert.equal(manager.listRuns(created.id)[0]?.inputToSequence, firstRange.inputToSequence);
    assert.match(runner.requests[2]?.invocation.input ?? '', /Pending item 0:/);
    runner.resolvers[2]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'new-session', finalMessage: 'continued', error: null });
    await retry;
    for (let index = 3; store.listPendingRdMessages(created.id).length > 0; index += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(runner.requests[index], `queued batch ${index} started`);
      assert.ok((runner.requests[index]?.invocation.input.length ?? 0) < 15_000);
      assert.ok(!(runner.requests[index]?.invocation.input ?? '').includes('Previous requirement conversation history'));
      runner.resolvers[index]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'new-session', finalMessage: 'continued', error: null });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(index < 10, 'pending delivery completes in a bounded number of Runs');
    }
    assert.equal(store.getRequirement(created.id)?.session.pendingMessageCount, 0);
    assert.equal(store.getRequirement(created.id)?.session.lastConsumedMessageSequence, lastPendingSequence);
    const successfulPrompts = runner.requests.slice(2).map((request) => request.invocation.input).join('\n');
    for (let index = 0; index < 40; index += 1) {
      assert.equal(successfulPrompts.split(`Pending item ${index}:`).length - 1, 1);
    }
  } finally {
    await manager.close();
  }
});

test('provider handoff references complete oversized description and pending body until the Run settles', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  const description = `${'Background details. '.repeat(300)}\nFinal acceptance criterion: retain this exact behavior.`;
  const oversizedMessage = `${'Pasted specification. '.repeat(9_000)}\nFinal pending instruction: implement the final clause.`;
  const descriptionPath = (prompt: string) => prompt.match(/complete Requirement description \(\d+ characters\) is in (.+?\.txt)\./)?.[1];
  const messagePath = (prompt: string) => prompt.match(/complete body of this pending message \(\d+ characters\) is in (.+?\.txt)\./)?.[1];
  try {
    const created = manager.createRequirement({ title: 'Full input', description, provider: 'codex' });
    const first = manager.runRequirement(created.id, 'Start work');
    const firstDescriptionPath = descriptionPath(runner.requests[0]?.invocation.input ?? '');
    assert.ok(firstDescriptionPath);
    assert.equal(readFileSync(firstDescriptionPath, 'utf8'), description);
    runner.resolvers[0]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'old-thread', finalMessage: 'started', error: null });
    await first;
    assert.equal(existsSync(firstDescriptionPath), false);

    manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code' });
    const consumedBefore = store.getRequirement(created.id)?.session.lastConsumedMessageSequence;
    const second = manager.runRequirement(created.id, oversizedMessage);
    const prompt = runner.requests[1]?.invocation.input ?? '';
    const fullDescriptionPath = descriptionPath(prompt);
    const fullMessagePath = messagePath(prompt);
    assert.ok(prompt.length <= MAX_HANDOFF_PROMPT_CHARS);
    assert.ok(fullDescriptionPath);
    assert.ok(fullMessagePath);
    assert.equal(readFileSync(fullDescriptionPath, 'utf8'), description);
    assert.equal(readFileSync(fullMessagePath, 'utf8'), oversizedMessage);
    assert.equal(statSync(fullMessagePath).mode & 0o777, 0o600);
    assert.ok(!prompt.includes('Final pending instruction: implement the final clause.'));
    runner.resolvers[1]?.({ status: 'failed', exitCode: 1, nativeSessionId: null, finalMessage: null, error: 'context test failure' });
    await second;
    assert.equal(existsSync(fullDescriptionPath), false);
    assert.equal(existsSync(fullMessagePath), false);
    assert.equal(store.getRequirement(created.id)?.session.lastConsumedMessageSequence, consumedBefore);

    const retry = manager.runRequirement(created.id);
    const retryPrompt = runner.requests[2]?.invocation.input ?? '';
    const retryMessagePath = messagePath(retryPrompt);
    assert.ok(retryPrompt.length <= MAX_HANDOFF_PROMPT_CHARS);
    assert.ok(retryMessagePath);
    assert.equal(readFileSync(retryMessagePath, 'utf8'), oversizedMessage);
    runner.resolvers[2]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'new-session', finalMessage: 'done', error: null });
    await retry;
    assert.equal(existsSync(retryMessagePath), false);
    assert.equal(store.getRequirement(created.id)?.session.pendingMessageCount, 0);
  } finally {
    await manager.close();
  }
});

test('native Steering drains an ordered backlog in bounded batches on the same Run', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-native-steer-batch-'));
  const store = new SqliteAgentManagerStore(':memory:');
  const nativeService = new DeferredNativeService(join(directory, 'native.sqlite'));
  const manager = new AgentManager({ workspaceRoot: directory, store, nativeService, logger: silentLogger });
  const succeeded: RunOutcome = { status: 'succeeded', exitCode: 0,
    nativeSessionId: 'native-test-session', finalMessage: 'done', error: null };
  try {
    const requirement = manager.createRequirement({ title: 'Native batch', description: 'Process every item', provider: 'native-agent' });
    const first = manager.runRequirement(requirement.id, 'Initial instruction');
    const firstRunId = manager.listRuns(requirement.id)[0]!.id;
    for (let index = 0; index < 40; index += 1) {
      store.appendMessage({ id: `msg_native_batch_${index}`, requirementId: requirement.id,
        sessionId: requirement.session.id, author: 'human', body: `Native pending item ${index}: ${'detail '.repeat(110)}`,
        deliverToRd: true, now: new Date().toISOString() });
    }
    const lastSequence = store.listPendingRdMessages(requirement.id).at(-1)!.sequence;
    manager.interruptRdRun(requirement.id, 'steer');
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(nativeService.steeredMessages.length > 1);
    assert.ok(nativeService.steeredMessages.every((batch) => batch.length > 0 && batch.length <= 12_000));
    assert.equal(store.getRun(firstRunId)?.inputToSequence, lastSequence);
    assert.equal(store.getRequirement(requirement.id)?.session.lastConsumedMessageSequence, 0);
    nativeService.resolvers[0]?.(succeeded);
    assert.equal((await first).session.lastConsumedMessageSequence, lastSequence);
    assert.equal(nativeService.requests.length, 1);
    const delivered = nativeService.steeredMessages.join('\n');
    assert.deepEqual([...delivered.matchAll(/Native pending item (\d+):/g)].map((match) => Number(match[1])),
      Array.from({ length: 40 }, (_, index) => index));
  } finally {
    await manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a human reply steers the ordered prefix without pulling later automatic messages into the active Run', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-native-reply-'));
  const nativeService = new DeferredNativeService(join(directory, 'native.sqlite'));
  const manager = new AgentManager({ workspaceRoot: directory, store: new SqliteAgentManagerStore(':memory:'),
    nativeService, logger: silentLogger });
  const trigger = new TestAgentTrigger();
  const succeeded: RunOutcome = { status: 'succeeded', exitCode: 0, nativeSessionId: 'native-test-session',
    finalMessage: 'done', error: null };
  try {
    const requirement = manager.createRequirement({ title: 'Reply to steer', description: 'Run the task', provider: 'native-agent' });
    const first = manager.runRequirement(requirement.id);
    manager.startAgentTrigger(trigger);
    trigger.deliver({ requirementId: requirement.id, idempotencyKey: 'first', author: 'system', body: 'Earlier trigger update' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(nativeService.steeredMessages.length, 0);

    const reply = manager.postHumanMessage(requirement.id, 'Human correction');
    trigger.deliver({ requirementId: requirement.id, idempotencyKey: 'later', author: 'system', body: 'Later trigger update' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(nativeService.steeredMessages.length, 1);
    assert.match(nativeService.steeredMessages[0]!, /Earlier trigger update[\s\S]*Human correction/);
    assert.doesNotMatch(nativeService.steeredMessages[0]!, /Later trigger update/);
    nativeService.resolvers[0]?.(succeeded);
    assert.equal((await first).session.lastConsumedMessageSequence, reply.message.sequence);
    assert.match(nativeService.requests[1]?.prompt ?? '', /Later trigger update/);
    nativeService.resolvers[1]?.(succeeded);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(manager.getRequirement(requirement.id)?.session.pendingMessageCount, 0);
  } finally {
    await manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a rejected native batch keeps concurrent replies queued in order for the next Run', async (t) => {
  const nativeService = new DeferredNativeService(':memory:');
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store: new SqliteAgentManagerStore(':memory:'),
    nativeService, logger: silentLogger });
  t.after(() => manager.close());
  const { id } = manager.createRequirement({ title: 'Native rejection', description: 'Task', provider: 'native-agent' });
  const admission = Promise.withResolvers<boolean>();
  const submitted = Promise.withResolvers<void>();
  nativeService.steer = (_, text) => {
    nativeService.steeredMessages.push(text);
    submitted.resolve();
    return admission.promise;
  };
  const execution = manager.runRequirement(id, 'Start');
  const first = manager.postHumanMessage(id, 'First correction');
  await submitted.promise;
  const second = manager.postHumanMessage(id, 'Second correction');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(nativeService.steeredMessages.length, 1);
  admission.resolve(false);
  const succeeded: RunOutcome = { status: 'succeeded', exitCode: 0,
    nativeSessionId: 'native-test-session', finalMessage: 'done', error: null };
  nativeService.resolvers[0]!(succeeded);
  const settled = await execution;
  assert.equal(settled.session.pendingMessageCount, 2);
  assert.equal(nativeService.steeredMessages.length, 1);
  assert.equal(manager.listRuns(id)[0]!.inputFromSequence, first.message.sequence);
  assert.match(nativeService.requests[1]!.prompt, /First correction[\s\S]*Second correction/);
  nativeService.resolvers[1]!(succeeded);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, second.message.sequence);
});

test('native Steering resumes an oversized message through a complete temporary file', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-native-steer-large-'));
  const store = new SqliteAgentManagerStore(':memory:');
  const nativeService = new DeferredNativeService(join(directory, 'native.sqlite'));
  const manager = new AgentManager({ workspaceRoot: directory, store, nativeService, logger: silentLogger });
  const oversized = `${'Pasted specification. '.repeat(9_000)}\nFinal clause must be implemented.`;
  try {
    const requirement = manager.createRequirement({ title: 'Native large reply', description: 'Start work', provider: 'native-agent' });
    const first = manager.runRequirement(requirement.id);
    const queued = manager.postHumanMessage(requirement.id, oversized);
    await first;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(manager.listRuns(requirement.id).find((run) => run.status === 'cancelled')?.status, 'cancelled');
    assert.equal(nativeService.steeredMessages.length, 0);
    assert.equal(store.getRequirement(requirement.id)?.session.lastConsumedMessageSequence, 0);
    const resumed = nativeService.requests[1]?.prompt ?? '';
    const path = resumed.match(/complete body of this pending message \(\d+ characters\) is in (.+?\.txt)\./)?.[1];
    assert.ok(resumed.length <= MAX_HANDOFF_PROMPT_CHARS);
    assert.ok(path);
    assert.equal(readFileSync(path, 'utf8'), oversized);
    assert.equal(manager.listRuns(requirement.id).find((run) => run.status === 'running')?.inputToSequence, queued.message.sequence);
    nativeService.resolvers[1]?.({ status: 'succeeded', exitCode: 0,
      nativeSessionId: 'native-test-session', finalMessage: 'done', error: null });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(existsSync(path), false);
    assert.equal(store.getRequirement(requirement.id)?.session.lastConsumedMessageSequence, queued.message.sequence);
    assert.equal(store.getRequirement(requirement.id)?.session.pendingMessageCount, 0);
  } finally {
    await manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('native Steering releases accepted batches and replays them after an explicit Stop', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-native-steer-repeat-'));
  const store = new SqliteAgentManagerStore(':memory:');
  const nativeService = new DeferredNativeService(join(directory, 'native.sqlite'));
  const manager = new AgentManager({ workspaceRoot: directory, store, nativeService, logger: silentLogger });
  const succeeded: RunOutcome = { status: 'succeeded', exitCode: 0,
    nativeSessionId: 'native-test-session', finalMessage: 'done', error: null };
  try {
    const requirement = manager.createRequirement({ title: 'Repeated steering', description: 'Start work', provider: 'native-agent' });
    const first = manager.runRequirement(requirement.id);
    const firstMessage = manager.postHumanMessage(requirement.id, `First direction: ${'alpha '.repeat(1_200)}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(nativeService.steeredMessages.length, 1);
    assert.equal(manager.listRuns(requirement.id)[0]?.inputToSequence, firstMessage.message.sequence);

    const secondMessage = manager.postHumanMessage(requirement.id, `Second direction: ${'beta '.repeat(1_200)}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(nativeService.steeredMessages.length, 2);
    assert.match(nativeService.steeredMessages[1]!, /Second direction:/);
    assert.equal(manager.listRuns(requirement.id)[0]?.inputToSequence, secondMessage.message.sequence);
    assert.equal(nativeService.requests.length, 1);
    manager.interruptRdRun(requirement.id, 'stop');
    const stopped = await first;
    assert.equal(stopped.session.autoResumePaused, true);
    assert.equal(stopped.session.lastConsumedMessageSequence, 0);
    assert.equal(nativeService.requests.length, 1);
    const resume = manager.runRequirement(requirement.id);
    assert.match(nativeService.requests[1]?.prompt ?? '', /First direction:/);
    assert.doesNotMatch(nativeService.requests[1]?.prompt ?? '', /Second direction:/);
    nativeService.resolvers[1]?.(succeeded);
    await resume;
    assert.equal(store.getRequirement(requirement.id)?.session.lastConsumedMessageSequence, firstMessage.message.sequence);
    assert.match(nativeService.requests[2]?.prompt ?? '', /Second direction:/);
    nativeService.resolvers[2]?.(succeeded);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(store.getRequirement(requirement.id)?.session.lastConsumedMessageSequence, secondMessage.message.sequence);
  } finally {
    await manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Agent configuration remains locked until a stopped RD Run reaches waiting confirmation', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const created = manager.createRequirement({ title: 'Stop before switch', description: 'Wait for stop', provider: 'codex' });
    const first = manager.runRequirement(created.id, 'Original instruction');
    assert.throws(() => manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code' }),
      /only be changed while it is todo or waiting for confirmation/);
    manager.postHumanMessage(created.id, 'Queued direction');
    manager.interruptRdRun(created.id);
    await first;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(runner.requests.length, 1);
    assert.equal(store.getRequirement(created.id)?.status, 'waiting_confirmation');
    assert.equal(store.getRequirement(created.id)?.session.pendingMessageCount, 2);
    assert.equal(manager.updateRequirementAgentConfiguration(created.id, { provider: 'claude-code' }).provider, 'claude-code');
    assert.throws(() => manager.updateRequirementAgentConfiguration(created.id, { sandboxId: null }),
      /workspace can only be changed while it is todo/);
    const second = manager.runRequirement(created.id);
    assert.equal(runner.requests[1]?.invocation.command, 'claude');
    assert.equal((runner.requests[1]?.invocation.input ?? '').split('Queued direction').length - 1, 1);
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'claude-session', finalMessage: 'done', error: null });
    await second;
  } finally {
    await manager.close();
  }
});

test('Stop keeps reviewer, trigger, and other Agent messages queued until a human resumes', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger,
    configuration: { ...DEFAULT_AGENT_MANAGER_CONFIGURATION, jevApiKey: 'test-key' },
    jevMessageDecision: async () => 'deliver', jevWakeDecision: async () => ({ kind: 'wait' }),
  });
  const trigger = new TestAgentTrigger();
  try {
    const requirement = manager.createRequirement({ title: 'Switch safely', description: 'Pause before editing', provider: 'codex' });
    const source = manager.createRequirement({ title: 'Source Agent', description: 'Send a later update', provider: 'codex' });
    const first = manager.runRequirement(requirement.id, 'Original instruction');
    manager.postHumanMessage(requirement.id, 'Queued before Stop');
    manager.interruptRdRun(requirement.id, 'stop');
    await first;
    assert.equal(store.getRequirement(requirement.id)?.session.autoResumePaused, true);

    const pullRequest = manager.trackPullRequest({ requirementId: requirement.id, repository: 'acme/repo',
      number: 17, url: 'https://github.com/acme/repo/pull/17', title: 'Switch safely', baseBranch: 'main',
      headBranch: 'feature', headSha: 'abc123', status: 'open' });
    const review = manager.requestReview(pullRequest.id, { provider: 'codex' });
    runner.requests[1]?.onEvent?.({ kind: 'message', message: 'Reviewer follow-up', raw: {} });
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: null, finalMessage: 'reviewed', error: null });
    await review;

    manager.startAgentTrigger(trigger);
    assert.ok(trigger.deliver({ requirementId: requirement.id, idempotencyKey: 'later-wake',
      author: 'system', body: 'Timer follow-up' }));
    const related = await manager.postRequirementAgentMessage(source.id, source.session.id, requirement.id, 'Related Agent follow-up');
    assert.equal(related.queued, true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(runner.requests.length, 2);
    assert.equal(store.getRequirement(requirement.id)?.status, 'waiting_confirmation');
    assert.equal(store.getRequirement(requirement.id)?.session.pendingMessageCount, 5);

    manager.updateRequirementAgentConfiguration(requirement.id, { provider: 'claude-code' });
    const resumed = manager.runRequirement(requirement.id);
    assert.equal(store.getRequirement(requirement.id)?.session.autoResumePaused, false);
    assert.equal(runner.requests[2]?.invocation.command, 'claude');
    for (const body of ['Queued before Stop', 'Reviewer follow-up', 'Timer follow-up', 'Related Agent follow-up']) {
      assert.match(runner.requests[2]?.invocation.input ?? '', new RegExp(body));
    }
    runner.resolvers[2]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'claude-session', finalMessage: 'done', error: null });
    await resumed;
  } finally {
    await manager.close();
  }
});

test('a human reply resumes a stopped RD Session and clears its automatic pause', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({ title: 'Reply after Stop', description: 'Resume with a reply', provider: 'codex' });
    const first = manager.runRequirement(requirement.id);
    manager.interruptRdRun(requirement.id, 'stop');
    await first;
    assert.equal(store.getRequirement(requirement.id)?.session.autoResumePaused, true);

    const reply = manager.postHumanMessage(requirement.id, 'Continue after my configuration edit');
    assert.equal(reply.queued, false);
    assert.equal(reply.requirement.session.autoResumePaused, false);
    assert.equal(runner.requests.length, 2);
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'codex-session', finalMessage: 'done', error: null });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    await manager.close();
  }
});

test('Agent Manager applies lifecycle actions only to children proposed by the source RD Session', async () => {
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  try {
    const source = manager.createRequirement({
      title: 'Source work',
      description: 'Find follow-up tasks',
      provider: 'codex',
    });
    const child = manager.createRequirement({
      title: 'Draft follow-up',
      description: 'Delete this separate task',
      provider: 'codex',
      createdBy: 'rd_agent',
      parentRequirementId: source.id,
      sourceSessionId: source.session.id,
    });
    const humanRequirement = manager.createRequirement({
      title: 'Human work',
      description: 'Must not be managed by the Agent',
      provider: 'codex',
    });
    const startedChild = manager.createRequirement({
      title: 'Start follow-up',
      description: 'Run this separate task',
      provider: 'codex',
      createdBy: 'rd_agent',
      parentRequirementId: source.id,
      sourceSessionId: source.session.id,
    });

    assert.throws(() => manager.startProposedRequirement(
      source.id,
      source.session.id,
      humanRequirement.id,
    ), /was not proposed by/);
    assert.throws(() => manager.stopProposedRequirement(
      source.id,
      source.session.id,
      humanRequirement.id,
    ), /was not proposed by/);
    assert.throws(() => manager.deleteProposedRequirement(
      source.id,
      source.session.id,
      humanRequirement.id,
    ), /was not proposed by/);
    assert.throws(() => manager.completeProposedRequirement(
      source.id,
      source.session.id,
      humanRequirement.id,
    ), /was not proposed by/);

    const execution = manager.startProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    );
    assert.equal(manager.getRequirement(startedChild.id)?.status, 'doing');
    assert.equal(manager.getRequirement(startedChild.id)?.session.state, 'running');
    assert.equal(runner.requests.at(-1)?.invocation.input.includes('Start follow-up'), true);
    const activeRunId = manager.listRuns(startedChild.id)[0]?.id;
    assert.ok(activeRunId);
    const repeatedStart = await manager.startProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    );
    assert.equal(repeatedStart.session.state, 'running');
    assert.equal(runner.requests.length, 1);

    const stopped = manager.stopProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    );
    assert.equal(stopped.runId, activeRunId);
    await execution;
    assert.equal(manager.getRequirement(startedChild.id)?.status, 'waiting_confirmation');
    assert.equal(manager.getRequirement(startedChild.id)?.session.state, 'waiting_human');

    const retry = manager.startProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    );
    runner.resolvers.at(-1)?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'native-started-child', finalMessage: 'done', error: null,
    });
    await retry;
    assert.equal(manager.getRequirement(startedChild.id)?.status, 'waiting_confirmation');
    assert.throws(() => manager.deleteProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    ), /cannot transition to cancelled/);

    const completed = manager.completeProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    );
    assert.equal(completed.status, 'done');
    assert.equal(completed.session.state, 'completed');
    assert.throws(() => manager.completeProposedRequirement(
      source.id,
      source.session.id,
      startedChild.id,
    ), /cannot transition to done/);

    const deleted = manager.deleteProposedRequirement(
      source.id,
      source.session.id,
      child.id,
    );
    assert.equal(deleted.status, 'cancelled');
    assert.throws(() => manager.startProposedRequirement(
      source.id,
      source.session.id,
      child.id,
    ), /already cancelled/);
  } finally {
    await manager.close();
  }
});

test('Agent Manager includes a human start message in the initial RD Run', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'First input', description: 'Initial task', provider: 'codex' });
    const execution = manager.runRequirement(requirement.id, 'Start here.');

    assert.match(runner.requests[0]?.invocation.input ?? '', /New requirement conversation messages:/);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Start here\./);
    assert.doesNotMatch(runner.requests[0]?.invocation.input ?? '', /REPLAYED INPUT/);
    assert.equal(manager.listRuns(requirement.id)[0]?.inputFromSequence, 1);
    assert.equal(manager.listRuns(requirement.id)[0]?.inputToSequence, 1);
    const startedEvent = manager.listEvents().find((event) => event.type === 'run.started');
    assert.equal((startedEvent?.payload.requirement as { session?: { state?: string } })?.session?.state, 'running');
    assert.equal((startedEvent?.payload.run as { status?: string })?.status, 'running');

    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'native-thread-1', finalMessage: 'ready', error: null,
    });
    await execution;
    assert.equal(manager.getRequirement(requirement.id)?.session.lastConsumedMessageSequence, 1);
    const succeededEvent = manager.listEvents().find((event) => event.type === 'run.succeeded');
    assert.equal((succeededEvent?.payload.requirement as { status?: string })?.status, 'waiting_confirmation');
    assert.equal((succeededEvent?.payload.run as { status?: string })?.status, 'succeeded');
  } finally {
    manager.close();
  }
});

test('RD Agents can inspect relations and message any other Requirement by ID', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
    configuration: { ...DEFAULT_AGENT_MANAGER_CONFIGURATION, jevApiKey: 'test-key' },
    jevMessageDecision: async () => 'deliver',
    jevWakeDecision: async () => ({ kind: 'wait' }),
  });
  try {
    const parent = manager.createRequirement({
      title: 'Parent contract',
      description: 'Coordinate the shared contract',
      provider: 'codex',
    });
    const child = manager.createRequirement({
      title: 'Child implementation',
      description: 'Implement one part of the contract',
      provider: 'codex',
      createdBy: 'rd_agent',
      parentRequirementId: parent.id,
      sourceSessionId: parent.session.id,
    });
    const sibling = manager.createRequirement({
      title: 'Sibling implementation',
      description: 'Coordinate with the other child',
      provider: 'codex',
      createdBy: 'rd_agent',
      parentRequirementId: parent.id,
      sourceSessionId: parent.session.id,
    });
    const unrelated = manager.createRequirement({
      title: 'Unrelated work',
      description: 'Can receive an addressed message',
      provider: 'codex',
    });
    const cancelledChild = manager.createRequirement({
      title: 'Cancelled child',
      description: 'Remain visible as relationship history',
      provider: 'codex',
      createdBy: 'rd_agent',
      parentRequirementId: parent.id,
      sourceSessionId: parent.session.id,
    });
    manager.deleteRequirement(cancelledChild.id);

    const parentRelations = manager.listRelatedRequirements(parent.id, parent.session.id);
    assert.equal(parentRelations.parent, null);
    assert.deepEqual(
      new Set(parentRelations.children.map((requirement) => requirement.id)),
      new Set([child.id, sibling.id, cancelledChild.id]),
    );
    const childRelations = manager.listRelatedRequirements(child.id, child.session.id);
    assert.equal(childRelations.parent?.id, parent.id);
    assert.deepEqual(childRelations.children, []);
    assert.throws(
      () => manager.listRelatedRequirements(child.id, parent.session.id),
      /sourceSessionId must belong to source Requirement/,
    );
    await assert.rejects(
      () => manager.postRequirementAgentMessage(
        child.id,
        parent.session.id,
        sibling.id,
        'This session does not own the sender.',
      ),
      /sourceSessionId must belong to source Requirement/,
    );
    await assert.rejects(
      () => manager.postRequirementAgentMessage(child.id, child.session.id, child.id, 'No self-message.'),
      /cannot message its own Requirement/,
    );

    const delivered = await manager.postRequirementAgentMessage(
      child.id,
      child.session.id,
      parent.id,
      'The shared contract now uses field version 2.',
    );
    assert.equal(delivered.queued, false);
    assert.equal(delivered.message.author, 'rd_agent');
    assert.equal(delivered.message.sourceRequirementId, child.id);
    assert.equal(delivered.message.deliverToRd, true);
    assert.equal(delivered.requirement.session.state, 'running');
    assert.deepEqual(manager.listMessages(parent.id).map((message) => message.body), [
      'The shared contract now uses field version 2.',
    ]);
    assert.match(runner.requests[0]?.invocation.input ?? '', /RD Agent from Child implementation/);
    assert.match(runner.requests[0]?.invocation.input ?? '', /The shared contract now uses field version 2\./);

    for (const target of [sibling, unrelated]) {
      const result = await manager.postRequirementAgentMessage(
        child.id, child.session.id, target.id, `Coordinate with ${target.title}.`,
      );
      assert.equal(result.queued, false);
      assert.equal(result.message.sourceRequirementId, child.id);
      assert.equal(result.message.deliverToRd, true);
      assert.equal(manager.listMessages(target.id)[0]?.body, `Coordinate with ${target.title}.`);
      assert.equal(manager.getRequirement(target.id)?.session.state, 'running');
    }
    assert.equal(runner.requests.length, 3);
  } finally {
    await manager.close();
  }
});

test('RD Agent messages reject done targets before and after a Jev decision', async () => {
  const runner = new DeferredRunner();
  const finishCheck = Promise.withResolvers<void>();
  const unnecessaryMessage = 'Thanks for the update.';
  let checks = 0;
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
    configuration: { ...DEFAULT_AGENT_MANAGER_CONFIGURATION, jevApiKey: 'test-key' },
    jevMessageDecision: async (_key, { message }) => {
      checks += 1;
      await finishCheck.promise;
      return message === unnecessaryMessage ? 'reject' : 'deliver';
    },
    jevWakeDecision: async () => ({ kind: 'wait' }),
  });
  try {
    const source = manager.createRequirement({ title: 'Sender', description: 'Send a follow-up', provider: 'codex' });
    const target = manager.createRequirement({ title: 'Recipient', description: 'Finish the contract', provider: 'codex' });
    const run = manager.runRequirement(target.id);
    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-recipient',
      finalMessage: 'ready',
      error: null,
    });
    await run;
    const conversation = manager.listMessages(target.id);
    const send = (message: string) => manager.postRequirementAgentMessage(source.id, source.session.id, target.id, message);
    const pendingDelivery = send('Sent while the target is waiting for confirmation.');
    const pendingRejection = send(unnecessaryMessage);
    assert.equal(checks, 2);

    const completed = manager.confirmRequirement(target.id);
    finishCheck.resolve();
    const doneError = (error: unknown) => {
      assert.ok(error instanceof StoreConflictError, String(error));
      assert.equal(error.message, `Message delivery failed because Requirement ${target.id} is already done.`);
      return true;
    };
    await Promise.all([
      assert.rejects(pendingDelivery, doneError),
      assert.rejects(pendingRejection, doneError),
    ]);
    await assert.rejects(send('Sent after the target was completed.'), doneError);

    const cancelled = manager.createRequirement({ title: 'Cancelled', description: 'Remain terminal', provider: 'codex' });
    manager.deleteRequirement(cancelled.id);
    await assert.rejects(
      () => manager.postRequirementAgentMessage(source.id, source.session.id, cancelled.id, 'Sent after cancellation.'),
      /already cancelled/,
    );

    assert.equal(checks, 2);
    assert.deepEqual(manager.getRequirement(target.id), completed);
    assert.deepEqual(manager.listMessages(target.id), conversation);
    assert.deepEqual(manager.listMessages(cancelled.id), []);
    assert.deepEqual(manager.listMessages(source.id), []);
    assert.equal(runner.requests.length, 1);
    assert.equal(manager.listRuns(target.id).length, 1);
  } finally {
    await manager.close();
  }
});

test('Agent Manager resumes deferred replies without replaying RD output', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const first = manager.createRequirement({
      title: 'First',
      description: 'First task',
      provider: 'codex',
      model: 'gpt-5.6',
      reasoningEffort: 'max',
    });
    const second = manager.createRequirement({ title: 'Second', description: 'Second task', provider: 'claude-code' });

    const firstExecution = manager.runRequirement(first.id);
    assert.equal(runner.requests[0]?.workspaceRoot, manager.workspaceRoot);
    assert.ok(runner.requests[0]?.invocation.args.some((value) =>
      value.includes('The GitHub reconciler owns lifecycle')));
    assert.ok(runner.requests[0]?.invocation.args.some((value) =>
      value.includes('reuse or create a Requirement-specific worktree')));
    assert.ok(runner.requests[0]?.invocation.args.some((value) =>
      value.includes('Preserve pre-existing changes')));
    for (const capability of [
      'register PRs', 'propose separate TODO follow-ups',
      'manage those proposals with lifecycle actions',
      'inspect direct parent/child requirements',
      'message other Requirements by ID', 'manage wake-up timers', 'code-factory-cli --help',
      'Track started tasks to completion', 'provider wait/monitor tools',
      'only for work guaranteed to continue independently afterward', 'cancel unneeded recurring timers',
    ]) {
      assert.ok(runner.requests[0]?.invocation.args.some((value) => value.includes(capability)));
    }
    assert.ok(runner.requests[0]?.invocation.args.every((value) =>
      !value.includes('/agent/pull-requests') && !value.includes('/agent/requirements')));
    assert.ok(runner.requests[0]?.invocation.args.every((value) =>
      !value.includes('Agent-created requirements are proposals and do not start automatically.')));
    assert.equal(runner.requests[0]?.environment?.[CODE_FACTORY_API_URL], 'http://127.0.0.1:4310/api');
    assert.equal(runner.requests[0]?.environment?.[CODE_FACTORY_REQUIREMENT_ID], first.id);
    assert.equal(runner.requests[0]?.environment?.[CODE_FACTORY_SESSION_ID], first.session.id);
    assert.equal(runner.requests[0]?.timeoutMode, 'inactivity');
    assert.ok(runner.requests[0]?.invocation.args.includes('gpt-5.6'));
    assert.ok(runner.requests[0]?.invocation.args.includes('model_reasoning_effort="max"'));
    assert.equal(manager.listRuns(first.id)[0]?.model, 'gpt-5.6');
    assert.equal(manager.listRuns(first.id)[0]?.reasoningEffort, 'max');
    const secondExecution = manager.runRequirement(second.id);
    assert.equal(runner.requests[1]?.workspaceRoot, manager.workspaceRoot);
    runner.requests[0]?.onSteeringReady?.(() => 'defer');
    const queued = manager.postHumanMessage(first.id, 'add another test');
    assert.equal(queued.queued, true);
    assert.equal(queued.requirement.session.state, 'running');
    assert.equal(queued.requirement.session.pendingMessageCount, 1);
    assert.equal(runner.requests.length, 2);

    runner.requests[0]?.onNativeSession?.('native-thread-1');
    runner.requests[0]?.onEvent?.({ kind: 'message', message: 'Implementation is ready.', raw: {} });
    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-thread-1',
      finalMessage: 'ready',
      error: null,
    });
    const awaiting = await firstExecution;
    assert.equal(awaiting.session.nativeSessionId, 'native-thread-1');
    assert.equal(awaiting.status, 'waiting_confirmation');
    assert.deepEqual(manager.listMessages(first.id).map((message) => message.body), ['add another test', 'Implementation is ready.']);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(runner.requests[2]?.invocation.args.includes('resume'));
    assert.ok(runner.requests[2]?.invocation.args.includes('native-thread-1'));
    assert.ok(runner.requests[2]?.invocation.args.includes('gpt-5.6'));
    assert.ok(runner.requests[2]?.invocation.args.includes('model_reasoning_effort="max"'));
    assert.match(runner.requests[2]?.invocation.input ?? '', /add another test/);
    assert.match(runner.requests[2]?.invocation.input ?? '', /Title: First/);
    assert.match(runner.requests[2]?.invocation.input ?? '', /Description:\nFirst task/);
    assert.ok(runner.requests[2]?.invocation.args.some((value) => value.includes('check worktree and PR state before repeating actions')));
    assert.ok(runner.requests[1]?.invocation.args.some((value) => value.includes('humans confirm completion')));
    assert.doesNotMatch(runner.requests[2]?.invocation.input ?? '', /Implementation is ready/);
    runner.resolvers[2]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-thread-1',
      finalMessage: 'updated',
      error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    runner.resolvers[1]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-session-2',
      finalMessage: 'ready',
      error: null,
    });
    await secondExecution;
  } finally {
    manager.close();
  }
});

test('a human reply reactivates a completed requirement in its original RD session', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({
      title: 'Completed work needs a follow-up',
      description: 'Resume the same context when a human replies',
      provider: 'codex',
    });
    const firstExecution = manager.runRequirement(requirement.id, 'Implement the first version.');
    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-thread-1',
      finalMessage: 'ready',
      error: null,
    });
    await firstExecution;

    const scheduled = manager.createAgentTimer(requirement.id, {
      description: 'Check compiler status',
      schedule: 'recurring',
      intervalSeconds: 3_600,
    });

    const completed = manager.confirmRequirement(requirement.id);
    assert.equal(completed.status, 'done');
    assert.equal(completed.session.state, 'completed');
    assert.ok(completed.completedAt);
    assert.equal(manager.listAgentTimers(requirement.id)
      .find((timer) => timer.id === scheduled.id)?.status, 'cancelled');

    const reply = manager.postHumanMessage(requirement.id, 'Please add one more regression test.');
    assert.equal(reply.queued, false);
    assert.equal(reply.message.deliverToRd, true);
    assert.equal(reply.requirement.status, 'doing');
    assert.equal(reply.requirement.session.state, 'running');
    assert.equal(reply.requirement.completedAt, null);
    assert.equal(runner.requests.length, 2);
    assert.ok(runner.requests[1]?.invocation.args.includes('resume'));
    assert.ok(runner.requests[1]?.invocation.args.includes('native-thread-1'));
    assert.match(runner.requests[1]?.invocation.input ?? '', /Continue this requirement with the new conversation messages below\./);
    assert.match(runner.requests[1]?.invocation.input ?? '', /Please add one more regression test\./);
    assert.doesNotMatch(runner.requests[1]?.invocation.input ?? '', /REPLAYED INPUT/);

    const reactivated = manager.getRequirement(requirement.id);
    assert.equal(reactivated?.status, 'doing');
    assert.equal(reactivated?.session.state, 'running');
    assert.equal(reactivated?.session.id, requirement.session.id);
    assert.equal(reactivated?.completedAt, null);

    runner.resolvers[1]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-thread-1',
      finalMessage: 'updated',
      error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(manager.getRequirement(requirement.id)?.status, 'waiting_confirmation');
  } finally {
    manager.close();
  }
});

test('the native Timer Agent Trigger wakes an idle RD session with timer context', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({
      title: 'Long compiler job',
      description: 'Inspect the compiler result after the timer fires',
      provider: 'codex',
    });
    const scheduledFor = new Date(Date.now() - 1_000).toISOString();
    store.createAgentTimer({
      id: 'tmr-due',
      requirementId: requirement.id,
      description: 'Check compiler status',
      schedule: 'once',
      intervalSeconds: 60,
      nextFireAt: scheduledFor,
      now: scheduledFor,
    });

    manager.startConfiguredServices();
    const deadline = Date.now() + 1_000;
    while (runner.requests.length === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }

    assert.equal(runner.requests.length, 1);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Timer ID: tmr-due/);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Description: Check compiler status/);
    const message = manager.listMessages(requirement.id)[0];
    assert.equal(message?.author, 'system');
    assert.match(message?.body ?? '', /^Timer fired\./);
    const messageEvent = manager.listEvents().find((event) =>
      event.type === 'message.created' && event.payload.timerId === 'tmr-due');
    assert.equal(messageEvent?.payload.triggerId, TIMER_AGENT_TRIGGER_ID);
    assert.equal(messageEvent?.payload.source, 'timer');
    assert.equal((messageEvent?.payload.message as { requirementId?: string })?.requirementId, requirement.id);
    assert.equal((messageEvent?.payload.requirement as { id?: string })?.id, requirement.id);
    assert.equal(store.getAgentTimer('tmr-due')?.status, 'completed');
    assert.ok(manager.listEvents().some((event) => event.type === 'timer.fired'));

    runner.resolvers[0]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-scheduled-session',
      finalMessage: 'Build inspected',
      error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    await manager.close();
  }
});

test('a timer firing after Stop stays queued until a human starts another RD Run', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({ title: 'Paused timer', description: 'Wait for manual resume', provider: 'codex' });
    const first = manager.runRequirement(requirement.id);
    manager.interruptRdRun(requirement.id, 'stop');
    await first;
    const due = new Date(Date.now() - 1_000).toISOString();
    store.createAgentTimer({ id: 'tmr-paused', requirementId: requirement.id,
      description: 'Check after Stop', schedule: 'once', intervalSeconds: 60,
      nextFireAt: due, now: due });

    manager.startConfiguredServices();
    const deadline = Date.now() + 1_000;
    while (store.getAgentTimer('tmr-paused')?.status === 'active' && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(store.getAgentTimer('tmr-paused')?.status, 'completed');
    assert.equal(store.getRequirement(requirement.id)?.session.pendingMessageCount, 1);
    assert.equal(runner.requests.length, 1);

    const resumed = manager.runRequirement(requirement.id);
    assert.match(runner.requests[1]?.invocation.input ?? '', /Timer ID: tmr-paused/);
    runner.resolvers[1]?.({ status: 'succeeded', exitCode: 0, nativeSessionId: 'codex-session', finalMessage: 'done', error: null });
    await resumed;
  } finally {
    await manager.close();
  }
});

test('a pluggable Agent Trigger delivers, deduplicates, and wakes the target RD session', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  const trigger = new TestAgentTrigger();
  try {
    const requirement = manager.createRequirement({
      title: 'Slack follow-up',
      description: 'Process thread replies',
      provider: 'codex',
    });
    manager.startAgentTrigger(trigger);
    const message = {
      requirementId: requirement.id,
      idempotencyKey: 'thread-1:message-1',
      author: 'human' as const,
      body: 'Please also cover the retry path.',
      metadata: { threadId: 'thread-1' },
    };
    assert.ok(trigger.deliver(message));
    assert.equal(trigger.deliver(message), null);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(runner.requests.length, 1);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Please also cover the retry path/);
    const event = manager.listEvents().find((item) => item.type === 'message.created');
    assert.equal(event?.payload.source, 'slack');
    assert.equal(event?.payload.triggerId, 'slack.thread');
    assert.equal(event?.payload.threadId, 'thread-1');

    manager.stopAgentTrigger(trigger.id);
    assert.equal(trigger.stopCount, 1);
    assert.equal(trigger.deliver({ ...message, idempotencyKey: 'thread-1:message-2' }), null);
    assert.equal(manager.listMessages(requirement.id).length, 1);

    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'updated', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    manager.close();
  }
});

test('a human reply automatically cancels and resumes a one-shot RD Agent', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({ title: 'Correct course', description: 'Initial task', provider: 'codex' });
    const firstExecution = manager.runRequirement(requirement.id);
    const firstRunId = manager.listRuns(requirement.id)[0]?.id;
    runner.requests[0]?.onNativeSession?.('native-thread-1');

    const reply = manager.postHumanMessage(requirement.id, 'Stop and use the new approach.');
    assert.equal(reply.queued, true);
    assert.equal(runner.requests[0]?.signal?.aborted, true);

    const interrupted = await firstExecution;
    assert.equal(interrupted.status, 'doing');
    assert.equal(interrupted.session.state, 'waiting_human');
    assert.equal(manager.listRuns(requirement.id).find((run) => run.id === firstRunId)?.status, 'cancelled');
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(runner.requests.length, 2);
    assert.ok(runner.requests[1]?.invocation.args.includes('resume'));
    assert.match(runner.requests[1]?.invocation.input ?? '', /Stop and use the new approach\./);
    runner.resolvers[1]?.({
      status: 'succeeded',
      exitCode: 0,
      nativeSessionId: 'native-thread-1',
      finalMessage: 'corrected',
      error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    manager.close();
  }
});

function streamingRun(t: TestContext, initialMessage?: string, checkInput?: () => Promise<boolean>) {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  t.after(() => manager.close());
  const requirement = manager.createRequirement({ title: 'Steering', description: 'Task', provider: 'codex' });
  const { id } = requirement;
  const execution = manager.runRequirement(id, initialMessage);
  const request = runner.requests[0]!;
  request.onNativeSession!('test-thread');
  const batches: Array<{ text: string; confirm: () => void }> = [];
  request.onSteeringReady!(({ text }, confirm) => {
    batches.push({ text, confirm });
    return 'submitted';
  }, checkInput);
  const succeeded: RunOutcome = { status: 'succeeded', exitCode: 0, nativeSessionId: 'test-thread', finalMessage: 'done', error: null };
  const reply = (body: string) => manager.postHumanMessage(id, body).message.sequence;
  return { store, runner, manager, id, execution, request, batches, succeeded, reply };
}

test('a full initial prompt waits for confirmation then drains earlier backlog only through the requested reply', async (t) => {
  const initial = '💡'.repeat(5_994) + 'x';
  assert.equal(('[Human #1]\n' + initial).length, 12_000);
  const { manager, id, execution, request, batches, runner, succeeded, reply, store } = streamingRun(t, initial);
  const enqueue = (key: string, body: string) => store.appendMessage({
    id: key, requirementId: id, sessionId: manager.getRequirement(id)!.session.id,
    author: 'system', body, deliverToRd: true, now: new Date().toISOString(),
  });
  enqueue('first', 'a'.repeat(7_000));
  enqueue('second', 'b'.repeat(11_970));
  const target = reply('steer');
  const later = enqueue('later', 'automatic update');
  assert.equal(batches.length, 0);
  assert.equal(request.signal?.aborted, false);
  request.onInitialInputDelivered!();
  assert.equal(batches.length, 1);
  assert.match(batches[0]!.text, /^\[System #2\]\na+$/);
  batches[0]!.confirm();
  assert.equal(batches.length, 2);
  assert.equal(batches[1]!.text.length, 12_000);
  assert.match(batches[1]!.text, /^\[System #3\]\nb+\n\n\[Human #4\]\nsteer$/);
  batches[1]!.confirm();
  assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, 0);
  assert.equal(manager.listRuns(id)[0]!.inputToSequence, target);
  runner.resolvers[0]!(succeeded);
  assert.equal((await execution).session.lastConsumedMessageSequence, target);
  assert.equal(runner.requests.length, 2);
  assert.match(runner.requests[1]!.invocation.input, /automatic update/);
  assert.equal(manager.listRuns(id)[0]!.inputFromSequence, later.sequence);
  runner.resolvers[1]!(succeeded);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(manager.getRequirement(id)!.session.pendingMessageCount, 0);
});

test('queued replies fill the available window with separate writes before either is confirmed', async (t) => {
  const initial = 'x'.repeat(12_000 - '[Human #1]\n'.length);
  const { manager, id, execution, request, batches, runner, succeeded, reply } = streamingRun(t, initial);
  const first = 'a'.repeat(6_000 - '[Human #2]\n'.length);
  const second = 'b'.repeat(6_000 - '[Human #3]\n'.length);
  reply(first);
  reply(second);
  const last = reply('wait for space');
  assert.equal(batches.length, 0);
  request.onInitialInputDelivered!();
  // A combined batch would need two extra newlines. Two separate writes fit exactly.
  assert.deepEqual(batches.map(({ text }) => text.length), [6_000, 6_000]);
  assert.equal(batches[0]!.text, '[Human #2]\n' + first);
  assert.equal(batches[1]!.text, '[Human #3]\n' + second);
  batches[1]!.confirm();
  assert.equal(batches[2]!.text, '[Human #4]\nwait for space');
  batches[2]!.confirm();
  assert.equal(manager.listRuns(id)[0]!.inputToSequence, 1);
  batches[0]!.confirm();
  assert.equal(manager.listRuns(id)[0]!.inputToSequence, last);
  assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, 0);
  runner.resolvers[0]!(succeeded);
  assert.equal((await execution).session.lastConsumedMessageSequence, last);
  assert.equal(runner.requests.length, 1);
});

test('an oversized queued reply probes stdin before the preceding write is confirmed', async (t) => {
  const initial = 'x'.repeat(12_000 - '[Human #1]\n'.length);
  let probes = 0;
  const { manager, id, execution, request, batches, runner, succeeded, reply } = streamingRun(t, initial, async () => {
    probes++;
    return true;
  });
  reply('a'.repeat(6_000 - '[Human #2]\n'.length));
  const last = reply('💡'.repeat(5_995)); // 12,001 formatted units
  assert.equal(probes, 0);
  request.onInitialInputDelivered!();
  assert.equal(batches.length, 1);
  assert.equal(probes, 1);
  assert.equal((await execution).session.lastConsumedMessageSequence, 0);
  batches[0]!.confirm();
  for (let index = 1; index <= 3; index++) {
    runner.resolvers[index]!(succeeded);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(manager.listRuns(id).reverse().map((run) => [run.status, run.inputFromSequence, run.inputToSequence]),
    [['cancelled', 1, 1], ['succeeded', 1, 1], ['succeeded', 2, 2], ['succeeded', 3, 3]]);
  assert.match(runner.requests[3]!.invocation.input, /The complete body of this pending message/);
  assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, last);
  assert.equal(manager.listMessages(id).filter((m) => m.author === 'human').length, 3);
});

test('concurrent confirmations recycle capacity once without crossing a gap, including at Run completion', async (t) => {
  const { manager, id, execution, request, batches, runner, succeeded, reply } = streamingRun(t);
  const first = reply('a'.repeat(7_000));
  const second = reply('b'.repeat(4_000));
  const third = reply('c'.repeat(4_000));
  const fourth = reply('d'.repeat(4_000));
  assert.equal(batches.length, 2);
  assert.equal(request.signal?.aborted, false);
  batches[1]!.confirm();
  batches[1]!.confirm();
  assert.equal(batches.length, 3);
  assert.equal(manager.listRuns(id)[0]!.inputToSequence, null);
  batches[0]!.confirm();
  assert.deepEqual(batches.map(({ text }) => text.slice(0, 10)), ['[Human #1]', '[Human #2]', '[Human #3]', '[Human #4]']);
  batches[3]!.confirm();
  assert.equal(manager.listRuns(id)[0]!.inputToSequence, second);
  assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, 0);
  runner.resolvers[0]!(succeeded);
  assert.equal((await execution).session.lastConsumedMessageSequence, second);
  batches[2]!.confirm(); // An acknowledgment from the previous Run cannot affect the replay.
  assert.deepEqual(manager.listRuns(id).map((run) => [run.inputFromSequence, run.inputToSequence]),
    [[third, fourth], [null, second]]);
  runner.resolvers[1]!(succeeded);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, fourth);
  assert.deepEqual(manager.listMessages(id).filter((m) => m.author === 'human').map((m) => m.sequence),
    [first, second, third, fourth]);
});

for (const reason of ['input closure', 'write failure', 'Stop'] as const) {
  test(`queued Steering stays replayable on ${reason} while waiting for capacity`, async (t) => {
    const { manager, id, execution, request, batches, runner, succeeded, reply } = streamingRun(t);
    const first = reply('a'.repeat(7_000));
    const second = reply('b'.repeat(7_000));
    assert.equal(batches.length, 1);
    if (reason === 'Stop') manager.interruptRdRun(id, 'stop');
    else if (reason === 'input closure') request.onStreamingInputClosed!('process_exit');
    else request.onStreamingWriteFailed!();
    batches[0]!.confirm();
    assert.equal(batches.length, 1);
    if (reason !== 'Stop') runner.resolvers[0]!({ ...succeeded, status: 'failed', exitCode: 1, error: 'failed' });
    const settled = await execution;
    assert.equal(settled.session.lastConsumedMessageSequence, 0);
    assert.equal(settled.session.pendingMessageCount, 2);
    if (reason === 'Stop') {
      assert.equal(settled.session.autoResumePaused, true);
      assert.equal(runner.requests.length, 1);
      assert.equal(manager.listRuns(id)[0]!.inputToSequence, null);
      return;
    }
    assert.equal(runner.requests.length, 2);
    assert.equal(manager.listRuns(id)[0]!.inputFromSequence, first);
    runner.resolvers[1]!(succeeded);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, first);
    assert.equal(manager.listRuns(id)[0]!.inputFromSequence, second);
    runner.resolvers[2]!(succeeded);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(manager.getRequirement(id)!.session.lastConsumedMessageSequence, second);
    assert.equal(manager.listMessages(id).filter((m) => m.author === 'human').length, 2);
  });
}

test('steering does not cancel a Run that already received the latest human reply', async () => {
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'Steer safely', description: 'Task', provider: 'codex' });
    const firstExecution = manager.runRequirement(requirement.id, 'First reply');
    assert.throws(() => manager.interruptRdRun(requirement.id, 'steer'), /no newer input/);
    assert.equal(runner.requests[0]?.signal?.aborted, false);

    manager.postHumanMessage(requirement.id, 'New direction');
    assert.equal(runner.requests[0]?.signal?.aborted, true);
    await firstExecution;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(runner.requests.length, 2);
    assert.match(runner.requests[1]?.invocation.input ?? '', /New direction/);
    assert.throws(() => manager.interruptRdRun(requirement.id, 'steer'), /no newer input/);
    assert.equal(runner.requests[1]?.signal?.aborted, false);
    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'native-thread-1', finalMessage: 'done', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    manager.close();
  }
});

test('steering replays interrupted input and delivers later replies once the replay succeeds', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({ title: 'Message boundaries', description: 'Task', provider: 'codex' });
    const firstExecution = manager.runRequirement(requirement.id, 'First instruction');
    runner.requests[0]?.onNativeSession?.('native-thread-1');
    manager.postHumanMessage(requirement.id, 'Second instruction');
    manager.postHumanMessage(requirement.id, 'Third instruction');
    await firstExecution;
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(runner.requests.length, 2);
    const replayRun = manager.listRuns(requirement.id).find((run) => run.status === 'running');
    assert.equal(replayRun?.inputFromSequence, 1);
    assert.equal(replayRun?.inputToSequence, 3);
    assert.equal(replayRun?.taskSummary, 'Process 3 new conversation messages');
    assert.equal(manager.getRequirement(requirement.id)?.session.nativeSessionId, 'native-thread-1');
    const resumeIndex = runner.requests[1]?.invocation.args.indexOf('resume') ?? -1;
    assert.notEqual(resumeIndex, -1);
    assert.equal(runner.requests[1]?.invocation.args[resumeIndex + 1], 'native-thread-1');
    const replayPrompt = runner.requests[1]?.invocation.input ?? '';
    assert.match(replayPrompt, /\[Human #1\]\nFirst instruction/);
    assert.match(replayPrompt, /\[Human #2\]/);
    assert.match(replayPrompt, /\[Human #3\]/);
    assert.doesNotMatch(replayPrompt, /REPLAYED INPUT|Replay warning/);
    for (const body of ['First instruction', 'Second instruction', 'Third instruction']) {
      assert.equal(replayPrompt.split(body).length - 1, 1);
    }

    runner.requests[1]?.onSteeringReady?.(() => 'defer');
    manager.postHumanMessage(requirement.id, 'Fourth instruction');
    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'native-thread-1', finalMessage: 'replayed', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(runner.requests.length, 3);
    const nextPrompt = runner.requests[2]?.invocation.input ?? '';
    assert.match(nextPrompt, /Fourth instruction/);
    for (const body of ['First instruction', 'Second instruction', 'Third instruction']) {
      assert.doesNotMatch(nextPrompt, new RegExp(body));
    }
    assert.deepEqual(manager.listMessages(requirement.id)
      .filter((message) => message.author === 'human')
      .map((message) => message.body),
    ['First instruction', 'Second instruction', 'Third instruction', 'Fourth instruction']);
    runner.resolvers[2]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'native-thread-1', finalMessage: 'done', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(store.listPendingRdMessages(requirement.id).length, 0);
  } finally {
    manager.close();
  }
});

test('interrupting an RD Run without a newer message stops instead of immediately restarting it', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({ title: 'Pause', description: 'Initial task', provider: 'codex' });
    const execution = manager.runRequirement(requirement.id, 'Start here.');
    const activeRun = manager.interruptRdRun(requirement.id);
    assert.equal(activeRun.runId, manager.listRuns(requirement.id)[0]?.id);

    const interrupted = await execution;
    assert.equal(interrupted.status, 'waiting_confirmation');
    assert.equal(interrupted.session.state, 'waiting_human');
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(runner.requests.length, 1);
    assert.throws(() => manager.interruptRdRun(requirement.id), /does not have a running RD Run/);
    const confirmed = manager.confirmRequirement(requirement.id);
    assert.equal(confirmed.status, 'done');
    assert.equal(confirmed.session.autoResumePaused, false);
  } finally {
    manager.close();
  }
});

test('retrying interrupted input resumes its captured Claude Code session with the same numbered message', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new InterruptibleRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  try {
    const requirement = manager.createRequirement({
      title: 'Resume interrupted provider session',
      description: 'Continue safely after interruption',
      provider: 'claude-code',
    });
    const firstExecution = manager.runRequirement(requirement.id, 'Apply the requested change.');
    assert.match(runner.requests[0]?.invocation.input ?? '', /\[Human #1\]\nApply the requested change\./);
    runner.requests[0]?.onNativeSession?.('claude-session-1');
    manager.interruptRdRun(requirement.id, 'stop');
    const interrupted = await firstExecution;

    assert.equal(interrupted.session.lastConsumedMessageSequence, 0);
    assert.equal(interrupted.session.pendingMessageCount, 1);
    assert.equal(interrupted.session.nativeSessionId, 'claude-session-1');

    const retry = manager.runRequirement(requirement.id);
    const resumedRequest = runner.requests[1];
    assert.ok(resumedRequest);
    const resumeIndex = resumedRequest.invocation.args.indexOf('--resume');
    assert.notEqual(resumeIndex, -1);
    assert.equal(resumedRequest.invocation.args[resumeIndex + 1], 'claude-session-1');
    assert.match(resumedRequest.invocation.input, /\[Human #1\]\nApply the requested change\./);
    assert.doesNotMatch(resumedRequest.invocation.input, /REPLAYED INPUT|Replay warning/);
    assert.equal(resumedRequest.invocation.input.split('Apply the requested change.').length - 1, 1);

    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'claude-session-1', finalMessage: 'done', error: null,
    });
    const completed = await retry;
    assert.equal(completed.session.lastConsumedMessageSequence, 1);
    assert.equal(completed.session.pendingMessageCount, 0);
    assert.deepEqual(manager.listMessages(requirement.id)
      .filter((message) => message.author === 'human')
      .map((message) => [message.sequence, message.body]),
    [[1, 'Apply the requested change.']]);
  } finally {
    manager.close();
  }
});

test('a failed RD Run awaits confirmation while the original Session can be retried', async () => {
  const runner = new DeferredRunner();
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'Retry', description: 'Initial task', provider: 'codex' });
    const firstExecution = manager.runRequirement(requirement.id);
    runner.resolvers[0]?.({
      status: 'failed', exitCode: 1, nativeSessionId: 'native-thread-1',
      finalMessage: null, error: 'Runner failed',
    });
    const failed = await firstExecution;
    assert.equal(failed.status, 'waiting_confirmation');
    assert.equal(failed.session.state, 'failed');
    assert.equal(failed.session.lastError, 'Runner failed');

    const retry = manager.runRequirement(requirement.id);
    assert.equal(manager.getRequirement(requirement.id)?.status, 'doing');
    assert.equal(manager.getRequirement(requirement.id)?.session.state, 'running');
    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'native-thread-1',
      finalMessage: 'Repaired', error: null,
    });
    const finished = await retry;
    assert.equal(finished.status, 'waiting_confirmation');
    assert.equal(finished.session.state, 'waiting_human');
  } finally {
    manager.close();
  }
});

test('RD Agent registration cannot advance an existing PR lifecycle state', () => {
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'PR ownership', description: 'Open a PR', provider: 'codex' });
    const initial = manager.registerAgentPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 8,
      url: 'https://github.com/acme/repo/pull/8',
      title: 'Feature',
      baseBranch: 'main',
      headBranch: 'feature',
      headSha: 'abc123',
      status: 'open',
    });
    const attempted = manager.registerAgentPullRequest({
      ...initial,
      title: 'Feature updated by RD',
      headSha: 'def456',
      status: 'merged',
    });
    assert.equal(attempted.title, 'Feature updated by RD');
    assert.equal(attempted.headSha, 'def456');
    assert.equal(attempted.status, 'open');

    const reconciled = manager.trackPullRequest({ ...attempted, status: 'merged' });
    assert.equal(reconciled.status, 'merged');
  } finally {
    manager.close();
  }
});

test('a human-requested PR review writes to the requirement conversation and wakes the RD session', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-review-workspace-'));
  try {
    const workspace = manager.createLocalExecution({ name: 'Review checkout', cwd: directory });
    const requirement = manager.createRequirement({ title: 'Review me', description: 'Open a PR',
      provider: 'codex', sandboxId: workspace.id });
    const pullRequest = manager.trackPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 7,
      url: 'https://github.com/acme/repo/pull/7',
      title: 'Feature',
      baseBranch: 'main',
      headBranch: 'feature',
      headSha: 'abc123def456',
      status: 'open',
    });
    const reviewExecution = manager.requestReview(pullRequest.id, {
      provider: 'claude-code',
      model: 'claude-opus-4-6',
      reasoningEffort: 'high',
    });
    assert.equal(runner.requests[0]?.workspaceRoot, workspace.cwd);
    assert.equal(runner.requests[0]?.invocation.input, 'Review GitHub PR https://github.com/acme/repo/pull/7');
    assert.doesNotMatch(runner.requests[0]?.invocation.input ?? '', /abc123def456/);
    assert.ok(runner.requests[0]?.invocation.args.some((value) => value.includes('GitHub pull request reviewer')));
    assert.ok(runner.requests[0]?.invocation.args.includes('claude-opus-4-6'));
    const modelArgument = runner.requests[0]?.invocation.args.indexOf('--model') ?? -1;
    assert.deepEqual(runner.requests[0]?.invocation.args.slice(modelArgument, modelArgument + 4), ['--model', 'claude-opus-4-6', '--effort', 'high']);
    assert.equal(runner.requests[0]?.timeoutMode, 'elapsed');
    const reviewRequest = manager.listReviewRequests(pullRequest.id)[0];
    assert.equal(reviewRequest?.targetHeadSha, 'abc123def456');
    assert.equal(reviewRequest?.model, 'claude-opus-4-6');
    assert.equal(reviewRequest?.reasoningEffort, 'high');
    const reviewStartedEvent = manager.listEvents().find((event) => event.type === 'review_request.started');
    assert.equal((reviewStartedEvent?.payload.pullRequest as { id?: string })?.id, pullRequest.id);
    assert.equal((reviewStartedEvent?.payload.reviewRequest as { id?: string })?.id, reviewRequest?.id);
    assert.equal((reviewStartedEvent?.payload.run as { id?: string; status?: string })?.status, 'running');
    runner.requests[0]?.onEvent?.({ kind: 'message', message: 'Found one issue: comment URL', raw: {} });
    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: null, finalMessage: 'reviewed', error: null,
    });
    await reviewExecution;
    await new Promise<void>((resolve) => setImmediate(resolve));

    const reviewSucceededEvent = manager.listEvents().find((event) =>
      event.type === 'run.succeeded' && event.runId === reviewRequest?.runId);
    assert.equal((reviewSucceededEvent?.payload.reviewRequest as { status?: string })?.status, 'succeeded');
    assert.equal((reviewSucceededEvent?.payload.run as { status?: string })?.status, 'succeeded');

    const reviewerMessage = manager.listMessages(requirement.id).at(-1);
    assert.equal(reviewerMessage?.author, 'reviewer');
    assert.equal(reviewerMessage?.deliverToRd, true);
    assert.equal(runner.requests.length, 2);
    assert.match(runner.requests[1]?.invocation.input ?? '', /Found one issue/);

    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'fixed', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    await manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('independent PR triggers deliver review activity, CI failures, and status changes once from one snapshot', async () => {
  const pendingCheck = {
    key: 'CheckRun:CI:test:https://github.com/acme/repo/actions/runs/1',
    name: 'test',
    workflow: 'CI',
    status: 'IN_PROGRESS',
    conclusion: null,
    url: 'https://github.com/acme/repo/actions/runs/1',
    completedAt: null,
  };
  const failedCheck = {
    ...pendingCheck,
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    completedAt: '2099-01-01T00:02:00.000Z',
  };
  const openSnapshot: GitHubPullRequestSnapshot = {
    status: 'open',
    title: 'Feature',
    url: 'https://github.com/acme/repo/pull/7',
    baseBranch: 'main',
    headBranch: 'feature',
    headSha: 'abc123def456',
    mergeable: 'MERGEABLE',
    updatedAt: '2099-01-01T00:00:00.000Z',
    reviewActivity: [{
      kind: 'review_comment',
      id: 'old-comment',
      author: 'reviewer',
      body: 'Historical feedback',
      url: 'https://github.com/acme/repo/pull/7#discussion-old',
      createdAt: '2020-01-01T00:00:00.000Z',
      state: null,
      path: 'src/old.ts',
      line: 1,
    }],
    checks: [pendingCheck],
  };
  const activitySnapshot: GitHubPullRequestSnapshot = {
    ...openSnapshot,
    updatedAt: '2099-01-01T00:02:00.000Z',
    reviewActivity: [...openSnapshot.reviewActivity, {
      kind: 'review_comment',
      id: 'new-comment',
      author: 'reviewer',
      body: 'Please cover the retry path.',
      url: 'https://github.com/acme/repo/pull/7#discussion-new',
      createdAt: '2099-01-01T00:01:00.000Z',
      state: null,
      path: 'src/retry.ts',
      line: 42,
    }],
    checks: [failedCheck],
  };
  const mergedSnapshot: GitHubPullRequestSnapshot = {
    ...activitySnapshot,
    status: 'merged',
    updatedAt: '2099-01-01T00:03:00.000Z',
  };
  const runner = new DeferredRunner();
  const githubClient = new SequenceGitHubClient([openSnapshot, activitySnapshot, activitySnapshot, mergedSnapshot]);
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    githubClient,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'Feature', description: 'Open a PR', provider: 'codex' });
    const pullRequest = manager.trackPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 7,
      url: openSnapshot.url,
      title: openSnapshot.title,
      baseBranch: openSnapshot.baseBranch,
      headBranch: openSnapshot.headBranch,
      headSha: openSnapshot.headSha,
      status: 'open',
    });

    await manager.reconcilePullRequests();
    assert.equal(manager.listMessages(requirement.id).length, 0);

    await manager.reconcilePullRequests();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(githubClient.inspectionCount, 2);
    assert.equal(runner.requests.length, 1);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Please cover the retry path/);
    assert.match(runner.requests[0]?.invocation.input ?? '', /GitHub CI failed/);
    const feedbackEvents = manager.listEvents().filter((item) => item.type === 'message.created');
    assert.deepEqual(feedbackEvents.map((event) => event.payload.triggerId), [
      PULL_REQUEST_COMMENT_TRIGGER_ID,
      PULL_REQUEST_CI_FAILURE_TRIGGER_ID,
    ]);

    await manager.reconcilePullRequests();
    assert.equal(manager.listMessages(requirement.id).length, 2);

    await manager.reconcilePullRequests();
    assert.equal(manager.listPullRequests().find((item) => item.id === pullRequest.id)?.status, 'merged');
    assert.equal(manager.listMessages(requirement.id).length, 3);
    assert.equal(runner.requests.length, 1);
    assert.equal(manager.listEvents().filter((item) => item.type === 'message.created').at(-1)?.payload.triggerId,
      PULL_REQUEST_STATUS_TRIGGER_ID);

    await manager.reconcilePullRequests();
    assert.equal(githubClient.inspectionCount, 4, 'a terminal PR is excluded after its final active-state poll');

    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'fixed', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(runner.requests.length, 2);
    assert.match(runner.requests[1]?.invocation.input ?? '', /open -> merged/);
    assert.match(runner.requests[1]?.invocation.input ?? '', /already persisted this lifecycle state/);
    assert.match(runner.requests[1]?.invocation.input ?? '', /Do not run code-factory-cli pr register/);
    assert.doesNotMatch(runner.requests[1]?.invocation.input ?? '', /\/api\/agent\/pull-requests/);

    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'merged', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(manager.listMessages(requirement.id).slice(0, 3).map((message) => message.author), [
      'reviewer',
      'system',
      'system',
    ]);
    assert.ok(manager.listMessages(requirement.id).slice(0, 3).every((message) => message.deliverToRd));
  } finally {
    manager.close();
  }
});

test('PR conflict trigger delivers each conflicting head revision once', async () => {
  const conflictSnapshot: GitHubPullRequestSnapshot = {
    status: 'open',
    title: 'Feature',
    url: 'https://github.com/acme/repo/pull/9',
    baseBranch: 'main',
    headBranch: 'feature',
    headSha: 'head123',
    mergeable: 'CONFLICTING',
    updatedAt: '2099-01-01T00:00:00.000Z',
    reviewActivity: [],
    checks: [],
  };
  const runner = new DeferredRunner();
  const nextHeadSnapshot = { ...conflictSnapshot, headSha: 'head456', updatedAt: '2099-01-01T00:01:00.000Z' };
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    githubClient: new SequenceGitHubClient([conflictSnapshot, conflictSnapshot, nextHeadSnapshot]),
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'Conflicted feature', description: 'Open a PR', provider: 'codex' });
    manager.trackPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 9,
      url: conflictSnapshot.url,
      title: conflictSnapshot.title,
      baseBranch: conflictSnapshot.baseBranch,
      headBranch: conflictSnapshot.headBranch,
      headSha: conflictSnapshot.headSha,
      status: 'open',
    });

    await manager.reconcilePullRequests();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await manager.reconcilePullRequests();
    await manager.reconcilePullRequests();

    assert.equal(manager.listMessages(requirement.id).length, 2);
    assert.match(runner.requests[0]?.invocation.input ?? '', /has merge conflicts/);
    assert.match(runner.requests[0]?.invocation.input ?? '', /Base: main/);
    const events = manager.listEvents().filter((item) => item.type === 'message.created');
    assert.deepEqual(events.map((event) => event.payload.triggerId), [
      PULL_REQUEST_CONFLICT_TRIGGER_ID,
      PULL_REQUEST_CONFLICT_TRIGGER_ID,
    ]);

    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'rebased', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.match(runner.requests[1]?.invocation.input ?? '', /Head: feature at head456/);
    runner.resolvers[1]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'rebased again', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    manager.close();
  }
});

test('scheduled PR triggers can be stopped independently while sharing one poller', async () => {
  const pendingCheck = {
    key: 'CheckRun:CI:test:https://github.com/acme/repo/actions/runs/2',
    name: 'test',
    workflow: 'CI',
    status: 'IN_PROGRESS',
    conclusion: null,
    url: 'https://github.com/acme/repo/actions/runs/2',
    completedAt: null,
  };
  const baseline: GitHubPullRequestSnapshot = {
    status: 'open',
    title: 'Feature',
    url: 'https://github.com/acme/repo/pull/10',
    baseBranch: 'main',
    headBranch: 'feature',
    headSha: 'head123',
    mergeable: 'MERGEABLE',
    updatedAt: '2099-01-01T00:00:00.000Z',
    reviewActivity: [],
    checks: [pendingCheck],
  };
  const failed: GitHubPullRequestSnapshot = {
    ...baseline,
    updatedAt: '2099-01-01T00:02:00.000Z',
    reviewActivity: [{
      kind: 'comment',
      id: 'comment-after-stop',
      author: 'reviewer',
      body: 'This comment trigger is stopped.',
      url: 'https://github.com/acme/repo/pull/10#issuecomment-1',
      createdAt: '2099-01-01T00:01:00.000Z',
      state: null,
      path: null,
      line: null,
    }],
    checks: [{
      ...pendingCheck,
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      completedAt: '2099-01-01T00:02:00.000Z',
    }],
  };
  const runner = new DeferredRunner();
  const githubClient = new SequenceGitHubClient([baseline, failed]);
  const manager = new AgentManager({
    workspaceRoot: process.cwd(),
    store: new SqliteAgentManagerStore(':memory:'),
    runner,
    githubClient,
    logger: silentLogger,
  });
  try {
    const requirement = manager.createRequirement({ title: 'Independent triggers', description: 'Open a PR', provider: 'codex' });
    manager.trackPullRequest({
      requirementId: requirement.id,
      repository: 'acme/repo',
      number: 10,
      url: baseline.url,
      title: baseline.title,
      baseBranch: baseline.baseBranch,
      headBranch: baseline.headBranch,
      headSha: baseline.headSha,
      status: baseline.status,
    });

    manager.startPullRequestReconciler(60_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(githubClient.inspectionCount, 1);
    manager.stopAgentTrigger(PULL_REQUEST_COMMENT_TRIGGER_ID);
    await manager.reconcilePullRequests();
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(githubClient.inspectionCount, 2);
    assert.equal(manager.listMessages(requirement.id).length, 1);
    assert.equal(manager.listEvents().find((item) => item.type === 'message.created')?.payload.triggerId,
      PULL_REQUEST_CI_FAILURE_TRIGGER_ID);

    runner.resolvers[0]?.({
      status: 'succeeded', exitCode: 0, nativeSessionId: 'rd-session', finalMessage: 'fixed', error: null,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    manager.close();
  }
});

test('PR unregistration checks ownership, supports every lifecycle state, and permits explicit registration again', async () => {
  const store = new SqliteAgentManagerStore(':memory:');
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, logger: silentLogger });
  try {
    const owner = manager.createRequirement({ title: 'Owner', description: 'Task', provider: 'codex' });
    const other = manager.createRequirement({ title: 'Other', description: 'Task', provider: 'codex' });
    const input = { requirementId: owner.id, repository: 'Acme/Widgets', number: 184 };
    assert.throws(() => manager.unregisterAgentPullRequest(input), /not found/);
    assert.throws(() => manager.unregisterAgentPullRequest({ ...input, requirementId: 'missing' }), /not found/);
    assert.throws(() => manager.unregisterAgentPullRequest({ ...input, number: 0 }), /positive integer/);
    assert.throws(() => manager.unregisterAgentPullRequest({ ...input, repository: ' ' }), /repository is required/);
    for (const status of ['draft', 'open', 'closed', 'merged'] as const) {
      const pr = manager.registerAgentPullRequest({ ...input,
        url: 'https://github.com/acme/widgets/pull/184', title: 'Feature',
        baseBranch: 'main', headBranch: 'feature', headSha: 'abc123', status });
      assert.throws(() => manager.unregisterAgentPullRequest({ ...input, requirementId: other.id }), /another requirement/);
      assert.deepEqual(manager.listPullRequests(), [pr]);
      assert.deepEqual(manager.unregisterAgentPullRequest({ ...input, repository: 'ACME/WIDGETS' }), pr);
      assert.deepEqual(manager.listPullRequests(), []);
      assert.equal(store.getPullRequest(pr.id), null);
      const event = manager.listEvents().at(-1);
      assert.equal(event?.type, 'pull_request.unregistered');
      assert.equal(event?.requirementId, owner.id);
      assert.deepEqual(event?.payload, { pullRequestId: pr.id });
      assert.throws(() => manager.unregisterAgentPullRequest(input), /not found/);
      const newPr = manager.registerAgentPullRequest({ ...pr, requirementId: other.id });
      assert.notEqual(newPr.id, pr.id);
      manager.unregisterAgentPullRequest({ ...input, requirementId: other.id });
    }
  } finally {
    await manager.close();
  }
});

test('unregister waits for an active review and preserves its Run and conversation after completion', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-pr-unregister-'));
  const databasePath = join(directory, 'store.sqlite');
  const store = new SqliteAgentManagerStore(databasePath);
  const runner = new DeferredRunner();
  const manager = new AgentManager({ workspaceRoot: process.cwd(), store, runner, logger: silentLogger });
  let pullRequestId = '';
  try {
    const requirement = manager.createRequirement({ title: 'Owner', description: 'Task', provider: 'codex' });
    const pr = manager.registerAgentPullRequest({ requirementId: requirement.id, repository: 'acme/widgets', number: 184,
      url: 'https://github.com/acme/widgets/pull/184', title: 'Unique PR search title',
      baseBranch: 'main', headBranch: 'feature', headSha: 'abc123', status: 'open' });
    pullRequestId = pr.id;
    assert.ok(store.search('Unique PR search title').some((item) => item.sourceId === pr.id));
    const review = manager.requestReview(pr.id, { provider: 'codex' });
    assert.throws(() => manager.unregisterAgentPullRequest(pr), /active review/);
    assert.equal(manager.listReviewRequests(pr.id)[0]?.status, 'running');
    assert.equal(store.getPullRequest(pr.id)?.id, pr.id);
    runner.resolvers[0]!({ status: 'failed', exitCode: 1, nativeSessionId: null, finalMessage: null, error: 'Review failed' });
    await review;
    const messages = manager.listMessages(requirement.id);
    const runs = manager.listRuns();
    manager.unregisterAgentPullRequest(pr);
    assert.deepEqual(manager.listReviewRequests(pr.id), []);
    assert.deepEqual(manager.listMessages(requirement.id), messages);
    assert.deepEqual(manager.listRuns(), runs);
    assert.equal(runs[0]?.status, 'failed');
  } finally {
    await manager.close();
  }
  const reopened = new SqliteAgentManagerStore(databasePath);
  const database = new DatabaseSync(databasePath);
  try {
    assert.equal(reopened.getPullRequest(pullRequestId), null);
    assert.equal(reopened.search('Unique PR search title').some((item) => item.kind === 'pull_request'), false);
    assert.equal(reopened.listReviewRequests().length, 0);
    assert.equal(reopened.listRuns().length, 1);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM pull_request_observations').get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM search_documents WHERE kind = 'pull_request'").get()?.count, 0);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM requirement_messages').get()?.count, 1);
  } finally {
    database.close();
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('mixed-case PR registration preserves identity, lifecycle, and Requirement ownership', () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-pr-owner-'));
  const databasePath = join(directory, 'store.sqlite');
  const manager = new AgentManager({
    workspaceRoot: process.cwd(), store: new SqliteAgentManagerStore(databasePath), logger: silentLogger,
  });
  try {
    const owner = manager.createRequirement({ title: 'Owner', description: 'Task', provider: 'codex' });
    const other = manager.createRequirement({ title: 'Other', description: 'Task', provider: 'codex' });
    const initial = manager.registerAgentPullRequest({
      requirementId: owner.id, repository: 'Acme/Widgets', number: 184,
      url: 'https://github.com/Acme/Widgets/pull/184', title: 'Feature',
      baseBranch: 'main', headBranch: 'feature', headSha: 'abc123', status: 'open',
    });
    assert.equal(initial.repository, 'acme/widgets');
    const legacy = new DatabaseSync(databasePath);
    try {
      legacy.prepare('UPDATE pull_requests SET repository = ? WHERE id = ?').run('Acme/Widgets', initial.id);
    } finally {
      legacy.close();
    }
    assert.throws(() => manager.registerAgentPullRequest({
      ...initial, requirementId: other.id, repository: 'ACME/widgets',
    }), /already belongs to requirement/);
    const updated = manager.registerAgentPullRequest({
      ...initial, repository: 'ACME/widgets', headSha: 'def456', status: 'merged',
    });
    assert.equal(updated.id, initial.id);
    assert.equal(updated.status, 'open');
    assert.equal(updated.headSha, 'def456');
    assert.throws(() => manager.registerAgentPullRequest({
      ...updated, requirementId: other.id, repository: 'acme/WIDGETS',
    }), /already belongs to requirement/);
    assert.equal(manager.listPullRequests().length, 1);
    assert.equal(manager.listPullRequests()[0]?.requirementId, owner.id);
    const reconciled = manager.trackPullRequest({ ...updated, repository: 'ACME/WIDGETS', status: 'merged' });
    assert.equal(reconciled.id, initial.id);
    assert.equal(reconciled.status, 'merged');
    assert.equal(manager.listEvents().filter((event) => event.type === 'pull_request.created').length, 1);
  } finally {
    manager.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
