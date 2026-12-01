import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import {
  CODE_FACTORY_API_URL,
  CODE_FACTORY_REQUIREMENT_ID,
  CODE_FACTORY_SESSION_ID,
  type CodeFactoryCliRuntime,
  runCodeFactoryCli,
} from '../src/cli/code-factory-cli.ts';
import { installCodeFactoryCliLauncher } from '../src/cli/code-factory-cli-launcher.ts';
import { CODE_FACTORY_VERSION } from '../src/infrastructure/version.ts';

interface CapturedRequest {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

function testRuntime(requests: CapturedRequest[], output: string[], errors: string[]): CodeFactoryCliRuntime {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    const method = init?.method ?? 'GET';
    assert.ok(init?.signal, 'all control-plane requests have a timeout signal');
    if (method === 'GET') assert.equal(init?.body, undefined);
    const body = typeof init?.body === 'string'
      ? JSON.parse(init.body) as Record<string, unknown>
      : {};
    requests.push({ url, method, body });
    return new Response(JSON.stringify(method === 'GET'
      ? { items: [{ id: 'tmr-123', description: 'Check compiler status', status: 'active' }] }
      : { ok: true }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  };
  return {
    environment: {
      [CODE_FACTORY_API_URL]: 'http://127.0.0.1:4310/api/',
      [CODE_FACTORY_REQUIREMENT_ID]: 'req_cli',
      [CODE_FACTORY_SESSION_ID]: 'ses_cli',
    },
    fetch,
    runGitHub: async () => { throw new Error('Unexpected gh call'); },
    readTextFile: async () => { throw new Error('Unexpected file read'); },
    requestTimeoutMs: 30_000,
    writeOut: (value) => output.push(value),
    writeError: (value) => errors.push(value),
  };
}

test('code-factory-cli help discovers the supported RD commands', async () => {
  const output: string[] = [];
  const exitCode = await runCodeFactoryCli(['--help'], {
    writeOut: (value) => output.push(value),
    writeError: () => undefined,
  });

  assert.equal(exitCode, 0);
  assert.match(output.join(''), /pr register/);
  assert.match(output.join(''), /pr unregister/);
  assert.match(output.join(''), /artifact publish/);
  assert.match(output.join(''), /timer register/);
  assert.match(output.join(''), /timer show/);
  assert.match(output.join(''), /requirement propose/);
  assert.match(output.join(''), /requirement action/);
  assert.doesNotMatch(output.join(''), /requirement (update|start|delete)/);
  assert.match(output.join(''), /requirement related/);
  assert.match(output.join(''), /requirement message/);
  assert.match(output.join(''), /CODE_FACTORY_REQUIREMENT_ID/);

  const requirementOutput: string[] = [];
  const requirementExitCode = await runCodeFactoryCli(['requirement', 'propose', '--help'], {
    writeOut: (value) => requirementOutput.push(value),
    writeError: () => undefined,
  });
  assert.equal(requirementExitCode, 0);
  assert.match(requirementOutput.join(''), /--start/);

  const actionOutput: string[] = [];
  const actionExitCode = await runCodeFactoryCli(['requirement', 'action', '--help'], {
    writeOut: (value) => actionOutput.push(value),
    writeError: () => undefined,
  });
  assert.equal(actionExitCode, 0);
  assert.match(actionOutput.join(''), /--requirement-id/);
  for (const action of ['start', 'stop', 'delete', 'done']) {
    assert.match(actionOutput.join(''), new RegExp(`--${action}`));
  }
});

test('message CLI reports delivery errors and otherwise returns ordinary success', async () => {
  const responses = [
    { status: 409, payload: { error: 'Message delivery failed because Requirement req_target is already done.' } },
    { status: 422, payload: { accepted: false, error: 'Jev rejected this message as unnecessary; it was not delivered.' } },
    { status: 202, payload: { accepted: true, queued: false } },
  ];
  for (const { status, payload } of responses) {
    const output: string[] = [];
    const errors: string[] = [];
    let calls = 0;
    const runtime = testRuntime([], output, errors);
    runtime.fetch = async () => {
      calls += 1;
      return Response.json(payload, { status });
    };
    const result = await runCodeFactoryCli(['requirement', 'message', '--requirement-id', 'req_target', '--message', 'Thanks!'], runtime);
    assert.equal(calls, 1);
    if (payload.error) {
      assert.equal(result, 1);
      assert.equal(output.join(''), '');
      assert.ok(errors.join('').includes(`Code Factory API returned ${status}: ${payload.error}`));
    } else {
      assert.equal(result, 0);
      assert.deepEqual(JSON.parse(output.join('')), payload);
      assert.equal(errors.join(''), '');
    }
  }
});

test('code-factory-cli reports the package version without requiring Agent context', async () => {
  const output: string[] = [];
  const exitCode = await runCodeFactoryCli(['--version'], {
    environment: {},
    writeOut: (value) => output.push(value),
    writeError: () => undefined,
  });

  assert.equal(exitCode, 0);
  assert.equal(output.join(''), `${CODE_FACTORY_VERSION}\n`);
});

test('code-factory-cli registers a PR using injected Requirement context', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCodeFactoryCli([
    'pr', 'register',
    '--repository', 'acme/widgets',
    '--number', '184',
    '--url', 'https://github.com/acme/widgets/pull/184',
    '--title', 'Improve compaction',
    '--base-branch', 'main',
    '--head-branch', 'feature/compaction',
    '--head-sha', 'abc123',
    '--status', 'open',
  ], testRuntime(requests, output, errors));

  assert.equal(exitCode, 0);
  assert.deepEqual(errors, []);
  assert.equal(requests[0]?.url, 'http://127.0.0.1:4310/api/agent/pull-requests');
  assert.equal(requests[0]?.method, 'POST');
  assert.deepEqual(requests[0]?.body, {
    requirementId: 'req_cli',
    repository: 'acme/widgets',
    number: 184,
    url: 'https://github.com/acme/widgets/pull/184',
    title: 'Improve compaction',
    baseBranch: 'main',
    headBranch: 'feature/compaction',
    headSha: 'abc123',
    status: 'open',
  });
  assert.equal(output.join(''), '{"ok":true}\n');
});

test('code-factory-cli unregisters PRs by URL or repository and number without gh or Session context', async () => {
  for (const [args, repository] of [
    [['--url', 'https://github.com/Acme/Widgets/pull/184/'], 'acme/widgets'],
    [['--url', 'https://GitHub.example/Acme/Widgets/pull/184'], 'github.example/acme/widgets'],
    [['--repository', 'Acme/Widgets', '--number', '184'], 'acme/widgets'],
  ] as const) {
    const requests: CapturedRequest[] = [];
    const errors: string[] = [];
    const output: string[] = [];
    const runtime = testRuntime(requests, output, errors);
    runtime.environment = { ...runtime.environment, [CODE_FACTORY_SESSION_ID]: undefined };
    assert.equal(await runCodeFactoryCli(['pr', 'unregister', ...args], runtime), 0);
    assert.deepEqual(requests, [{
      url: 'http://127.0.0.1:4310/api/agent/pull-requests', method: 'DELETE',
      body: { requirementId: 'req_cli', repository, number: 184 },
    }]);
    assert.deepEqual(errors, []);
    assert.deepEqual(JSON.parse(output.join('')), { ok: true });
  }
});

test('PR unregister help and invalid targets never send requests', async () => {
  const output: string[] = [];
  assert.equal(await runCodeFactoryCli(['pr', 'unregister', '--help'], {
    environment: {}, writeOut: (value) => output.push(value),
  }), 0);
  assert.match(output.join(''), /GitHub PR is unchanged/);
  for (const args of [
    [], ['--url', ''], ['--repository', 'acme/widgets'], ['--number', '184'],
    ['--repository', 'acme/widgets', '--number', '0'],
    ['--repository', 'acme/widgets', '--number', '1.5'],
    ['--repository', 'acme/widgets', '--number', '9007199254740992'],
    ['--url', 'http://github.com/acme/widgets/pull/184'],
    ['--url', 'https://github.com/acme/widgets/issues/184'],
    ['--url', 'https://github.com/acme/widgets/pull/184?x=1'],
    ['--url', 'https://github.com/acme/widgets/pull/184', '--number', '184'],
    ['--all'],
  ]) {
    const requests: CapturedRequest[] = [];
    assert.equal(await runCodeFactoryCli(['pr', 'unregister', ...args], testRuntime(requests, [], [])), 2, args.join(' '));
    assert.deepEqual(requests, []);
  }
  for (const key of [CODE_FACTORY_API_URL, CODE_FACTORY_REQUIREMENT_ID]) {
    const requests: CapturedRequest[] = [];
    const runtime = testRuntime(requests, [], []);
    runtime.environment = { ...runtime.environment, [key]: undefined };
    assert.equal(await runCodeFactoryCli(['pr', 'unregister', '--repository', 'acme/widgets', '--number', '184'], runtime), 2);
    assert.deepEqual(requests, []);
  }
});

test('PR unregister reports server errors without retrying', async () => {
  for (const status of [404, 409]) {
    const errors: string[] = [];
    const runtime = testRuntime([], [], errors);
    let calls = 0;
    runtime.fetch = async () => {
      calls += 1;
      return Response.json({ error: 'Cannot unregister PR' }, { status });
    };
    assert.equal(await runCodeFactoryCli(['pr', 'unregister', '--repository', 'acme/widgets', '--number', '184'], runtime), 1);
    assert.equal(calls, 1);
    assert.match(errors.join(''), new RegExp(`${status}: Cannot unregister PR`));
  }
});

test('code-factory-cli proposes a Requirement using injected Session context', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCodeFactoryCli([
    'requirement', 'propose',
    '--title', 'Add a benchmark',
    '--description', 'Track throughput separately',
    '--provider', 'codex',
    '--reasoning-effort', 'high',
  ], testRuntime(requests, output, errors));

  assert.equal(exitCode, 0);
  assert.deepEqual(errors, []);
  assert.equal(requests[0]?.url, 'http://127.0.0.1:4310/api/agent/requirements');
  assert.deepEqual(requests[0]?.body, {
    sourceSessionId: 'ses_cli',
    parentRequirementId: 'req_cli',
    title: 'Add a benchmark',
    description: 'Track throughput separately',
    provider: 'codex',
    reasoningEffort: 'high',
  });
});

test('code-factory-cli can start a proposed Requirement immediately', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCodeFactoryCli([
    'requirement', 'propose',
    '--title', 'Investigate follow-up',
    '--description', 'Start this work without waiting for a human',
    '--start',
  ], testRuntime(requests, output, errors));

  assert.equal(exitCode, 0);
  assert.deepEqual(errors, []);
  assert.equal(requests[0]?.url, 'http://127.0.0.1:4310/api/agent/requirements');
  assert.deepEqual(requests[0]?.body, {
    sourceSessionId: 'ses_cli',
    parentRequirementId: 'req_cli',
    title: 'Investigate follow-up',
    description: 'Start this work without waiting for a human',
    start: true,
  });
});

test('code-factory-cli applies proposed Requirement lifecycle actions using injected context', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const runtime = testRuntime(requests, output, errors);

  for (const action of ['start', 'stop', 'delete', 'done']) {
    assert.equal(await runCodeFactoryCli([
      'requirement', 'action', '--requirement-id', 'req_child/value', `--${action}`,
    ], runtime), 0);
  }

  assert.deepEqual(errors, []);
  assert.deepEqual(requests, ['start', 'stop', 'delete', 'done'].map((action) => ({
    url: 'http://127.0.0.1:4310/api/agent/requirements/req_child%2Fvalue/action',
    method: 'POST',
    body: {
      sourceRequirementId: 'req_cli',
      sourceSessionId: 'ses_cli',
      action,
    },
  })));
});

test('code-factory-cli requires exactly one proposed Requirement lifecycle action', async () => {
  for (const options of [[], ['--start', '--done']]) {
    const requests: CapturedRequest[] = [];
    const errors: string[] = [];
    assert.equal(await runCodeFactoryCli([
      'requirement', 'action', '--requirement-id', 'req_child', ...options,
    ], testRuntime(requests, [], errors)), 2);
    assert.deepEqual(requests, []);
    assert.match(errors.join(''), /exactly one of --start, --stop, --delete, or --done/);
  }
});

test('code-factory-cli no longer exposes legacy Requirement mutation commands', async () => {
  for (const command of ['update', 'start', 'delete']) {
    const requests: CapturedRequest[] = [];
    const errors: string[] = [];
    assert.equal(await runCodeFactoryCli([
      'requirement', command, '--requirement-id', 'req_child',
    ], testRuntime(requests, [], errors)), 2);
    assert.deepEqual(requests, []);
    assert.match(errors.join(''), /Unknown command/);
  }
});

test('code-factory-cli lists related Requirements and messages an RD Agent by ID', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const runtime = testRuntime(requests, output, errors);

  const relatedExitCode = await runCodeFactoryCli(['requirement', 'related'], runtime);
  const messageExitCode = await runCodeFactoryCli([
    'requirement', 'message',
    '--requirement-id', 'req_sibling',
    '--message', 'The shared contract now uses field version 2.',
  ], runtime);

  assert.equal(relatedExitCode, 0);
  assert.equal(messageExitCode, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, [{
    url: 'http://127.0.0.1:4310/api/agent/requirements/req_cli/related?sourceSessionId=ses_cli',
    method: 'GET',
    body: {},
  }, {
    url: 'http://127.0.0.1:4310/api/agent/requirements/req_cli/related/req_sibling/messages',
    method: 'POST',
    body: {
      sourceSessionId: 'ses_cli',
      message: 'The shared contract now uses field version 2.',
    },
  }]);
});

test('code-factory-cli registers, shows, and cancels RD wake-up timers', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const runtime = testRuntime(requests, output, errors);

  const registerExitCode = await runCodeFactoryCli([
    'timer', 'register', '--description', 'Check compiler status', '--after-seconds', '3600', '--repeat',
  ], runtime);
  const showExitCode = await runCodeFactoryCli(['timer', 'show'], runtime);
  const cancelExitCode = await runCodeFactoryCli([
    'timer', 'cancel', '--id', 'tmr-123',
  ], runtime);

  assert.equal(registerExitCode, 0);
  assert.equal(showExitCode, 0);
  assert.equal(cancelExitCode, 0);
  assert.deepEqual(errors, []);
  assert.match(output.join(''), /"id":"tmr-123"/);
  assert.match(output.join(''), /"description":"Check compiler status"/);
  assert.deepEqual(requests, [{
    url: 'http://127.0.0.1:4310/api/requirements/req_cli/timers',
    method: 'POST',
    body: { description: 'Check compiler status', schedule: 'recurring', intervalSeconds: 3_600 },
  }, {
    url: 'http://127.0.0.1:4310/api/requirements/req_cli/timers',
    method: 'GET',
    body: {},
  }, {
    url: 'http://127.0.0.1:4310/api/requirements/req_cli/timers/tmr-123',
    method: 'DELETE',
    body: {},
  }]);
});

test('code-factory-cli rejects invalid command input without sending a request', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCodeFactoryCli([
    'pr', 'register', '--number', 'not-a-number',
  ], testRuntime(requests, output, errors));

  assert.equal(exitCode, 2);
  assert.deepEqual(requests, []);
  assert.match(errors.join(''), /--number must be a positive integer/);
  assert.match(errors.join(''), /Usage: code-factory-cli pr register/);
});

test('code-factory-cli requires a timer description without sending a request', async () => {
  const requests: CapturedRequest[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCodeFactoryCli([
    'timer', 'register', '--after-seconds', '3600',
  ], testRuntime(requests, output, errors));

  assert.equal(exitCode, 2);
  assert.deepEqual(requests, []);
  assert.match(errors.join(''), /--description is required/);
  assert.match(errors.join(''), /Usage: code-factory-cli timer register/);
});

test('private launcher makes code-factory-cli resolvable through PATH', {
  skip: process.platform === 'win32',
}, () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-cli-'));
  try {
    const binDirectory = installCodeFactoryCliLauncher(directory, {
      command: process.execPath,
      args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'fixed'],
    });
    const result = spawnSync('code-factory-cli', ['alpha', 'beta'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDirectory}${delimiter}${process.env.PATH ?? ''}`,
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '["fixed","alpha","beta"]');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const githubDetails = {
  number: 184, url: 'https://github.com/acme/widgets/pull/184', title: 'Current title',
  baseRefName: 'main', headRefName: 'feature/compaction', headRefOid: 'current-sha',
  state: 'OPEN', isDraft: false,
};

test('PR URL registration reads GitHub metadata and handles all lifecycle snapshots', async (t) => {
  for (const [state, isDraft, status] of [
    ['OPEN', false, 'open'], ['OPEN', true, 'draft'], ['CLOSED', true, 'closed'], ['MERGED', false, 'merged'],
  ] as const) {
    await t.test(status, async () => {
      const requests: CapturedRequest[] = [];
      const runtime = testRuntime(requests, [], []);
      runtime.runGitHub = async (args) => {
        assert.deepEqual(args, ['pr', 'view', '184', '--repo', 'acme/widgets', '--json',
          'number,url,title,baseRefName,headRefName,headRefOid,state,isDraft']);
        return JSON.stringify({ ...githubDetails, state, isDraft });
      };
      assert.equal(await runCodeFactoryCli(['pr', 'register', '--from-github', githubDetails.url], runtime), 0);
      assert.deepEqual(requests[0]?.body, {
        requirementId: 'req_cli', repository: 'acme/widgets', number: 184,
        url: githubDetails.url, title: 'Current title', baseBranch: 'main',
        headBranch: 'feature/compaction', headSha: 'current-sha', status,
      });
    });
  }
});

test('PR URL registration preserves a GitHub Enterprise host', async () => {
  const requests: CapturedRequest[] = [];
  const runtime = testRuntime(requests, [], []);
  const url = 'https://github.example.com/acme/widgets/pull/184';
  runtime.runGitHub = async (args) => {
    assert.equal(args[4], 'github.example.com/acme/widgets');
    return JSON.stringify({ ...githubDetails, url });
  };
  assert.equal(await runCodeFactoryCli(['pr', 'register', '--from-github', url], runtime), 0);
  assert.equal(requests[0]?.body.repository, 'github.example.com/acme/widgets');
});

test('invalid or ambiguous PR inputs never invoke gh or write to the API', async () => {
  for (const args of [
    ['--from-github', githubDetails.url, '--status', 'open'],
    ['--from-github', '--malicious'],
    ['--from-github', 'https://github.com/acme/widgets/issues/184'],
    ['--from-github', 'https://github.com/acme/widgets/pull/9007199254740992'],
    ['--from-github', 'https://user:password@github.com/acme/widgets/pull/184'],
    ['--from-github', `${githubDetails.url}?query=yes`],
    ['--number', '9007199254740992'],
  ]) {
    const requests: CapturedRequest[] = [];
    const errors: string[] = [];
    const runtime = testRuntime(requests, [], errors);
    assert.equal(await runCodeFactoryCli(['pr', 'register', ...args], runtime), 2, errors.join(''));
    assert.deepEqual(requests, []);
    assert.doesNotMatch(errors.join(''), /Unexpected gh call/);
  }
});

test('invalid GitHub output and gh failures do not register a PR', async () => {
  for (const result of [
    'not json', 'null', '[]',
    JSON.stringify({ ...githubDetails, number: 185 }),
    JSON.stringify({ ...githubDetails, url: 'https://github.com/other/repo/pull/184' }),
    JSON.stringify({ ...githubDetails, headRefOid: '' }),
    JSON.stringify({ ...githubDetails, state: 'UNKNOWN' }),
    JSON.stringify({ ...githubDetails, isDraft: undefined }),
    new Error('gh authentication failed'),
  ]) {
    const requests: CapturedRequest[] = [];
    const runtime = testRuntime(requests, [], []);
    runtime.runGitHub = async () => {
      if (result instanceof Error) throw result;
      return result;
    };
    assert.equal(await runCodeFactoryCli(['pr', 'register', '--from-github', githubDetails.url], runtime), 1);
    assert.deepEqual(requests, []);
  }
});

test('CLI validates injected context before reading GitHub', async () => {
  for (const environment of [
    {},
    { [CODE_FACTORY_API_URL]: 'file:///tmp/api', [CODE_FACTORY_REQUIREMENT_ID]: 'req_cli' },
    { [CODE_FACTORY_API_URL]: 'http://localhost/api?x=y', [CODE_FACTORY_REQUIREMENT_ID]: 'req_cli' },
    { [CODE_FACTORY_API_URL]: 'http://localhost/api' },
  ]) {
    const requests: CapturedRequest[] = [];
    const runtime = testRuntime(requests, [], []);
    runtime.environment = environment;
    assert.equal(await runCodeFactoryCli(['pr', 'register', '--from-github', githubDetails.url], runtime), 2);
    assert.deepEqual(requests, []);
  }
});

test('requirement description can be read from a UTF-8 file without shell interpretation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'code-factory-description-'));
  try {
    const { writeFile, readFile } = await import('node:fs/promises');
    const path = join(directory, 'description with spaces.md');
    const description = '中文需求\n\nKeep `literal` and $(literal) intact.';
    await writeFile(path, description);
    const requests: CapturedRequest[] = [];
    const runtime = testRuntime(requests, [], []);
    runtime.readTextFile = (file) => readFile(file, 'utf8');
    assert.equal(await runCodeFactoryCli([
      'requirement', 'propose', '--title', 'Follow-up', '--description-file', path,
    ], runtime), 0);
    assert.equal(requests[0]?.body.description, description);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('ambiguous, empty, and unreadable description files do not create proposals', async () => {
  for (const [description, inline, expected] of [['text', true, 2], ['  ', false, 2], [null, false, 1]] as const) {
    const requests: CapturedRequest[] = [];
    const runtime = testRuntime(requests, [], []);
    runtime.readTextFile = async () => {
      if (description === null) throw new Error('ENOENT');
      return description;
    };
    assert.equal(await runCodeFactoryCli([
      'requirement', 'propose', '--title', 'Follow-up', '--description-file', 'file.md',
      ...(inline ? ['--description', 'inline'] : []),
    ], runtime), expected);
    assert.deepEqual(requests, []);
  }
});

test('API failures and malformed success responses exit nonzero without retrying writes', async () => {
  for (const response of [
    new Response('{"error":"Unknown requirement"}', { status: 404 }),
    new Response('Unavailable', { status: 503 }),
    new Response('<html>Not the API</html>'),
    new Response(''),
    new Response('null'),
    new Response('true'),
    new Response('[]'),
    new Error('fetch failed'),
  ]) {
    const output: string[] = [];
    const errors: string[] = [];
    const runtime = testRuntime([], output, errors);
    let calls = 0;
    runtime.fetch = async (_input, init) => {
      calls += 1;
      assert.ok(init?.signal);
      if (response instanceof Error) throw response;
      return response;
    };
    assert.equal(await runCodeFactoryCli(['requirement', 'propose', '--title', 'Next', '--description', 'Task'], runtime), 1);
    assert.equal(calls, 1);
    assert.deepEqual(output, []);
    assert.match(errors.join(''), /Error:/);
  }
});

test('request timeout aborts a pending write and explains the ambiguous outcome', async () => {
  const errors: string[] = [];
  const runtime = testRuntime([], [], errors);
  runtime.requestTimeoutMs = 10;
  let calls = 0;
  runtime.fetch = async (_input, init) => {
    calls += 1;
    return await new Promise<Response>((_resolve, reject) => {
      // Keep the event loop alive; AbortSignal.timeout itself is unref'ed.
      const timer = setTimeout(() => reject(new Error('Abort never arrived')), 1000);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(init.signal?.reason);
      }, { once: true });
    });
  };
  assert.equal(await runCodeFactoryCli(['requirement', 'propose', '--title', 'Next', '--description', 'Task'], runtime), 1);
  assert.equal(calls, 1);
  assert.match(errors.join(''), /timed out.*write may have succeeded.*before retrying/);
});

test('read failures omit ambiguous-write guidance while timer cancellation retains it', async () => {
  for (const args of [
    ['timer', 'show'],
    ['requirement', 'related'],
    ['timer', 'cancel', '--id', 'tmr-123'],
  ]) {
    for (const failure of ['timeout', 'invalid-json', 'invalid-object']) {
      const errors: string[] = [];
      const runtime = testRuntime([], [], errors);
      let calls = 0;
      runtime.fetch = async (_input, init) => {
        calls += 1;
        assert.ok(init?.signal);
        assert.equal(init?.body, undefined);
        if (failure === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
        return new Response(failure === 'invalid-json' ? '<html>Error</html>' : 'null');
      };
      assert.equal(await runCodeFactoryCli(args, runtime), 1);
      assert.equal(calls, 1);
      if (args[1] === 'cancel') assert.match(errors.join(''), /write may have succeeded/);
      else assert.doesNotMatch(errors.join(''), /write may have succeeded/);
    }
  }
});

test('PR URL registration stores a lowercase key from the GitHub response', async () => {
  for (const host of ['github.com', 'GitHub.Example.com']) {
    const requests: CapturedRequest[] = [];
    const runtime = testRuntime(requests, [], []);
    runtime.runGitHub = async () => JSON.stringify({
      ...githubDetails, url: `https://${host}/Acme/Widgets/pull/184`,
    });
    for (const repo of ['ACME/widgets', 'acme/WIDGETS']) {
      assert.equal(await runCodeFactoryCli([
        'pr', 'register', '--from-github', `https://${host}/${repo}/pull/184`,
      ], runtime), 0);
    }
    const expected = host === 'github.com' ? 'acme/widgets' : 'github.example.com/acme/widgets';
    assert.deepEqual(requests.map((request) => request.body.repository), [expected, expected]);
  }
});
