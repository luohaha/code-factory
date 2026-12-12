import { randomUUID } from 'node:crypto';
import { codexUsage, modelName } from './usage.js';

import type {
  AgentAdapter,
  AgentInvocation,
  NormalizedAgentEvent,
  NormalizedAgentTrace,
  RdInvocationInput,
  ReviewInvocationInput,
  SteeringInput,
  StreamingAgentInvocation,
} from './types.js';

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((part): part is string => typeof part === 'string') : [];
}

function codexInput(input: SteeringInput): Record<string, unknown>[] {
  return [
    { type: 'text', text: input.text, text_elements: [] },
    ...input.imagePaths.map((path) => ({ type: 'localImage', path })),
  ];
}

function textFromItem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.text === 'string') return item.text;
  if (typeof item.content === 'string') return item.content;
  return undefined;
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  return typeof value[key] === 'string' ? value[key] : undefined;
}

function startupFailure(summary: string, error: Record<string, unknown> | undefined): string {
  const message = error ? stringField(error, 'message') ?? '' : '';
  const reason = /no rollout found|thread not found/i.test(message) ? 'saved thread transcript not found'
    : /authentication|unauthorized|not logged in|invalid api key/i.test(message) ? 'check Codex authentication'
    : record(error?.data)?.type === 'modelProviderMismatch' || /model provider mismatch/i.test(message)
      ? 'saved thread uses a different model provider'
    : /configuration|config\.toml/i.test(message) ? 'check Codex configuration'
    : undefined;
  const code = typeof error?.code === 'number' && Number.isSafeInteger(error.code) ? `RPC ${error.code}` : undefined;
  const detail = [code, reason].filter(Boolean).join(': ');
  return detail ? `${summary} (${detail})` : summary;
}

function jsonDetail(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function codexItemTrace(
  nativeType: string,
  value: unknown,
  phase: 'started' | 'completed',
): NormalizedAgentTrace | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  const itemType = stringField(item, 'type') ?? 'item';
  const toolCallId = stringField(item, 'id');
  if (itemType === 'agent_message') {
    const detail = textFromItem(item);
    if (!detail) return undefined;
    return { kind: 'assistant_message', status: 'completed', title: 'Agent message', detail, nativeType };
  }
  if (itemType === 'reasoning') {
    const detail = textFromItem(item);
    if (!detail || phase === 'started') return undefined;
    return { kind: 'reasoning', status: 'completed', title: 'Reasoning', detail, nativeType };
  }
  if (itemType === 'command_execution') {
    const command = stringField(item, 'command');
    const output = stringField(item, 'aggregated_output');
    const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
    if (phase === 'started') {
      return {
        kind: 'tool_call',
        status: 'started',
        title: 'Run command',
        ...(command ? { detail: command } : {}),
        toolName: 'shell',
        ...(toolCallId ? { toolCallId } : {}),
        nativeType,
      };
    }
    const detail = [command ? `$ ${command}` : '', output ?? '', exitCode === undefined ? '' : `Exit code: ${exitCode}`]
      .filter(Boolean).join('\n\n');
    return {
      kind: 'tool_result',
      status: exitCode === undefined || exitCode === 0 ? 'completed' : 'failed',
      title: 'Command result',
      ...(detail ? { detail } : {}),
      toolName: 'shell',
      ...(toolCallId ? { toolCallId } : {}),
      nativeType,
    };
  }
  if (itemType === 'mcp_tool_call') {
    const server = stringField(item, 'server');
    const tool = stringField(item, 'tool');
    const toolName = [server, tool].filter(Boolean).join('.') || 'MCP tool';
    if (phase === 'started') {
      const detail = jsonDetail(item.arguments ?? item.input);
      return {
        kind: 'tool_call',
        status: 'started',
        title: `Call ${toolName}`,
        ...(detail ? { detail } : {}),
        toolName,
        ...(toolCallId ? { toolCallId } : {}),
        nativeType,
      };
    }
    const error = jsonDetail(item.error);
    const result = jsonDetail(item.result ?? item.output);
    const detail = error ?? result;
    return {
      kind: 'tool_result',
      status: error ? 'failed' : 'completed',
      title: `${toolName} result`,
      ...(detail ? { detail } : {}),
      toolName,
      ...(toolCallId ? { toolCallId } : {}),
      nativeType,
    };
  }
  if (itemType === 'web_search') {
    const detail = jsonDetail(item.query ?? item.action ?? item);
    return {
      kind: phase === 'started' ? 'tool_call' : 'tool_result',
      status: phase,
      title: phase === 'started' ? 'Search the web' : 'Web search result',
      ...(detail ? { detail } : {}),
      toolName: 'web_search',
      ...(toolCallId ? { toolCallId } : {}),
      nativeType,
    };
  }
  if (itemType === 'file_change') {
    const detail = jsonDetail(item.changes ?? item);
    return {
      kind: phase === 'started' ? 'tool_call' : 'tool_result',
      status: phase,
      title: phase === 'started' ? 'Apply file changes' : 'File changes applied',
      ...(detail ? { detail } : {}),
      toolName: 'file_change',
      ...(toolCallId ? { toolCallId } : {}),
      nativeType,
    };
  }
  const detail = phase === 'completed' ? jsonDetail(item) : undefined;
  return {
    kind: 'lifecycle',
    status: phase,
    title: itemType.replaceAll('_', ' '),
    ...(detail ? { detail } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    nativeType,
  };
}

export class CodexAdapter implements AgentAdapter {
  readonly provider = 'codex' as const;

  buildRdInvocation(input: RdInvocationInput): AgentInvocation {
    const common = ['--json', '--color', 'never', '--dangerously-bypass-approvals-and-sandbox'];
    if (input.model) common.push('--model', input.model);
    if (input.reasoningEffort) common.push('-c', `model_reasoning_effort=${JSON.stringify(input.reasoningEffort)}`);
    const images = (input.imagePaths ?? []).flatMap((path) => ['--image', path]);
    if (input.developerInstructions) {
      common.push('-c', `developer_instructions=${JSON.stringify(input.developerInstructions)}`);
    }
    return input.nativeSessionId
      ? { command: 'codex', args: ['exec', ...common, 'resume', input.nativeSessionId, ...images, '-'], input: input.prompt }
      : { command: 'codex', args: ['exec', ...common, ...images, '-'], input: input.prompt };
  }

  buildStreamingRdInvocation(legacy: AgentInvocation, input: RdInvocationInput, cwd: string): StreamingAgentInvocation {
    return {
      ...legacy,
      args: ['app-server', '--stdio'],
      isUnsupported: (stderr) => /(?:unrecognized subcommand ['"]app-server|unexpected argument ['"]--stdio)/i.test(stderr),
      connect: (io) => {
        let threadId: string | undefined;
        let model = input.model;
        let turnId: string | undefined;
        let completed = false;
        let canSteer = true;
        let rpcId = 0;
        const responses = new Map<number, (response: Record<string, unknown>) => void>();
        const pending = new Map<string, () => void>();
        const queued: Array<{ input: SteeringInput; delivered: () => void }> = [];
        const rpc = (method: string, params: Record<string, unknown>, reply: (response: Record<string, unknown>) => void) => {
          const id = ++rpcId;
          if (!io.write({ id, method, params })) return false;
          responses.set(id, reply);
          return true;
        };
        const emit = (raw: Record<string, unknown>) => {
          const event = this.parseLine(JSON.stringify(raw));
          if (event) io.emit(event);
        };
        const send = (steering: SteeringInput, delivered: () => void) => {
          const clientUserMessageId = randomUUID();
          const written = rpc('turn/steer', { threadId, expectedTurnId: turnId, clientUserMessageId, input: codexInput(steering) }, (response) => {
            const error = record(response.error);
            if (!error) return;
            const unsupported = error.code === -32601;
            if (unsupported) canSteer = false;
            if (pending.delete(clientUserMessageId)) io.steeringFailed?.(unsupported ? 'unsupported' : 'rejected');
          });
          if (written) pending.set(clientUserMessageId, delivered);
          else io.steeringFailed?.('unwritten');
        };
        const setTurnReady = (id: string) => {
          if (turnId) return;
          turnId = id;
          for (const entry of queued.splice(0)) send(entry.input, entry.delivered);
          io.initialInputDelivered?.();
        };
        const startTurn = () => {
          rpc('turn/start', { threadId, input: codexInput({ text: input.prompt, imagePaths: input.imagePaths ?? [] }) }, (response) => {
            if (completed) return;
            const turn = record(record(response.result)?.turn);
            if (response.error || typeof turn?.id !== 'string' || (turnId && turn.id !== turnId)) {
              io.fail(startupFailure('Codex App Server could not start the RD turn', record(response.error)));
              return;
            }
            setTurnReady(turn.id);
          });
        };
        const openThread = () => {
          const nativeSessionId = input.nativeSessionId;
          rpc(nativeSessionId ? 'thread/resume' : 'thread/start', {
            ...(nativeSessionId ? { threadId: nativeSessionId, excludeTurns: true } : {}),
            cwd, approvalPolicy: 'never', sandbox: 'danger-full-access',
            ...(input.model ? { model: input.model } : {}),
            ...(input.reasoningEffort ? { config: { model_reasoning_effort: input.reasoningEffort } } : {}),
            ...(input.developerInstructions ? { developerInstructions: input.developerInstructions } : {}),
          }, (response) => {
            const error = record(response.error);
            if (nativeSessionId && error?.code === -32600
              && /excludeTurns.*requires experimentalApi capability/.test(stringField(error, 'message') ?? '')) {
              io.unsupported();
              return;
            }
            const thread = record(record(response.result)?.thread);
            if (response.error || typeof thread?.id !== 'string' || (nativeSessionId && thread.id !== nativeSessionId)) {
              if (error?.code === -32601) io.unsupported();
              else io.fail(startupFailure('Codex App Server could not open the RD thread', error));
              return;
            }
            threadId = thread.id;
            model = stringField(record(response.result) ?? {}, 'model') ?? model;
            emit({ type: 'thread.started', thread_id: threadId });
            startTurn();
          });
        };
        return {
          start: () => {
            rpc('initialize', {
              clientInfo: { name: 'code-factory', version: '0.1.0' },
              ...(input.nativeSessionId ? { capabilities: { experimentalApi: true } } : {}),
            }, (response) => {
              if (response.error) {
                if (record(response.error)?.code === -32601) io.unsupported();
                else io.fail(startupFailure('Codex App Server initialization failed', record(response.error)));
                return;
              }
              io.write({ method: 'initialized', params: {} });
              openThread();
            });
          },
          dispose: () => {
            // Startup can fail before queued replies reach turn/steer.
            if (queued.length) io.steeringFailed?.('unwritten');
          },
          steer: (steering, delivered) => {
            if (completed) return 'defer';
            if (!canSteer) return 'unsupported';
            if (turnId) send(steering, delivered);
            else queued.push({ input: steering, delivered });
            return 'submitted';
          },
          receive: (line) => {
            let frame: Record<string, unknown> | undefined;
            try { frame = record(JSON.parse(line)); } catch { return; }
            if (!frame) return;
            if (typeof frame.id === 'number' && typeof frame.method !== 'string') {
              const reply = responses.get(frame.id);
              responses.delete(frame.id);
              reply?.(frame);
              return;
            }
            if (typeof frame.method === 'string' && (typeof frame.id === 'number' || typeof frame.id === 'string')) {
              io.write({ id: frame.id, error: { code: -32601, message: 'Unsupported server request' } });
              return;
            }
            const params = record(frame.params);
            if (completed || !params) return;
            // Resume may publish restored totals on either side of the RPC reply.
            // They include any work done outside the Manager since the last Run.
            if (frame.method === 'thread/tokenUsage/updated' && !turnId && input.nativeSessionId
              && params.threadId === input.nativeSessionId) {
              const restored = codexUsage(record(params.tokenUsage)?.total, model);
              if (restored?.snapshot) io.emit({ kind: 'other', usage: { baseline: restored.snapshot }, raw: frame });
              return;
            }
            if (!threadId || params.threadId !== threadId) return;
            const turn = record(params.turn);
            if (frame.method === 'turn/started' && typeof turn?.id === 'string' && (!turnId || turn.id === turnId)) {
              setTurnReady(turn.id);
              emit({ type: 'turn.started' });
            } else if (frame.method === 'model/rerouted' && turnId && params.turnId === turnId) {
              model = modelName(params.toModel) ?? model;
            } else if (frame.method === 'thread/tokenUsage/updated' && turnId && params.turnId === turnId) {
              const usage = codexUsage(record(params.tokenUsage)?.total, model);
              if (usage) io.emit({ kind: 'other', usage, raw: frame });
            } else if ((frame.method === 'item/started' || frame.method === 'item/completed') && turnId && params.turnId === turnId) {
              const item = record(params.item);
              if (!item || typeof item.type !== 'string') return;
              if (item.type === 'userMessage') {
                if (frame.method === 'item/completed' && typeof item.clientId === 'string') {
                  pending.get(item.clientId)?.();
                  pending.delete(item.clientId);
                }
                return;
              }
              emit({
                type: frame.method.replace('/', '.'),
                item: { ...item, type: item.type.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
                  aggregated_output: item.aggregatedOutput, exit_code: item.exitCode,
                  ...(item.type === 'reasoning' ? { text: [...textList(item.summary), ...textList(item.content)].join('\n') } : {}) },
              });
            } else if (frame.method === 'error' && params.turnId === turnId && params.willRetry !== true) {
              emit({ type: 'error', error: params.error });
            } else if (frame.method === 'turn/completed' && turnId && turn?.id === turnId) {
              completed = true;
              if (turn.status === 'completed') {
                emit({ type: 'turn.completed' });
                io.complete();
              } else {
                emit({ type: 'turn.failed', error: turn.error,
                  ...(turn.status === 'interrupted' ? { message: 'Codex turn interrupted' } : {}) });
              }
              io.endInput();
            }
          },
        };
      },
    };
  }

  buildReviewInvocation(input: ReviewInvocationInput): AgentInvocation {
    const configurationArgs = [
      ...(input.model ? ['--model', input.model] : []),
      ...(input.reasoningEffort ? ['-c', `model_reasoning_effort=${JSON.stringify(input.reasoningEffort)}`] : []),
    ];
    const instructionArgs = input.developerInstructions
      ? ['-c', `developer_instructions=${JSON.stringify(input.developerInstructions)}`]
      : [];
    return {
      command: 'codex',
      args: [
        'exec',
        '--json',
        '--color',
        'never',
        '--ephemeral',
        '--dangerously-bypass-approvals-and-sandbox',
        ...configurationArgs,
        ...instructionArgs,
        '-',
      ],
      input: input.prompt,
    };
  }

  parseLine(line: string): NormalizedAgentEvent | null {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return null;
    }

    if (!raw || typeof raw !== 'object') return null;
    const type = typeof raw.type === 'string' ? raw.type : '';
    const nativeSessionId = typeof raw.thread_id === 'string'
      ? raw.thread_id
      : typeof raw.session_id === 'string' ? raw.session_id : undefined;
    if (type === 'thread.started') {
      return {
        kind: 'session_started',
        ...(nativeSessionId ? { nativeSessionId } : {}),
        traces: [{ kind: 'lifecycle', status: 'started', title: 'Native session started', nativeType: type }],
        raw,
      };
    }
    if (type === 'turn.started') {
      return {
        kind: 'other',
        traces: [{ kind: 'lifecycle', status: 'started', title: 'Agent turn started', nativeType: type }],
        raw,
      };
    }
    if (type === 'item.started' || type === 'item.completed') {
      const phase = type === 'item.started' ? 'started' : 'completed';
      const trace = codexItemTrace(type, raw.item, phase);
      const item = raw.item && typeof raw.item === 'object' ? raw.item as Record<string, unknown> : {};
      const message = type === 'item.completed' && item.type === 'agent_message'
        ? textFromItem(item)
        : undefined;
      return {
        kind: message ? 'message' : 'other',
        ...(message ? { message } : {}),
        ...(trace ? { traces: [trace] } : {}),
        raw,
      };
    }
    if (type === 'turn.completed') {
      const usage = codexUsage(raw.usage, raw.model);
      return {
        kind: 'completed',
        ...(usage ? { usage } : {}),
        traces: [{ kind: 'lifecycle', status: 'completed', title: 'Agent turn completed', nativeType: type }],
        raw,
      };
    }
    if (type.includes('error') || type === 'turn.failed') {
      const nestedError = raw.error && typeof raw.error === 'object'
        ? raw.error as Record<string, unknown>
        : null;
      const message = stringField(raw, 'message')
        ?? (nestedError ? stringField(nestedError, 'message') : undefined)
        ?? type;
      return {
        kind: 'error',
        message,
        traces: [{ kind: 'error', status: 'failed', title: 'Agent error', detail: message, nativeType: type }],
        raw,
      };
    }
    return { kind: 'other', ...(nativeSessionId ? { nativeSessionId } : {}), raw };
  }
}
