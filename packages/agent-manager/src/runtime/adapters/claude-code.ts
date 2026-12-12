import { randomUUID } from 'node:crypto';
import { claudeUsage } from './usage.js';

import type {
  AgentAdapter,
  AgentInvocation,
  NormalizedAgentEvent,
  NormalizedAgentTrace,
  ProtocolInputCloseReason,
  RdInvocationInput,
  ReviewInvocationInput,
  StreamingAgentInvocation,
} from './types.js';

const FOLLOW_UP_START_TIMEOUT_MS = 10_000;
const TASK_REFRESH_TIMEOUT_MS = 5_000;
const IDLE_GRACE_MS = 500;

function claudeCodeAtLeast(version: unknown, major: number, minor: number, patch: number): boolean | undefined {
  const match = typeof version === 'string' && /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (!match) return undefined;
  return (Number(match[1]) - major || Number(match[2]) - minor || Number(match[3]) - patch) >= 0;
}

function assistantText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return undefined;
  const content = (value as Record<string, unknown>).content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap((part) => {
    if (!part || typeof part !== 'object') return [];
    const text = (part as Record<string, unknown>).text;
    return typeof text === 'string' ? [text] : [];
  });
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function jsonDetail(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const text = value.flatMap((part) => {
      if (typeof part === 'string') return [part];
      if (!part || typeof part !== 'object') return [];
      const record = part as Record<string, unknown>;
      return typeof record.text === 'string' ? [record.text] : [JSON.stringify(record, null, 2)];
    }).join('\n');
    if (text) return text;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function claudeContentTraces(value: unknown, nativeType: string): NormalizedAgentTrace[] {
  if (!value || typeof value !== 'object') return [];
  const content = (value as Record<string, unknown>).content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): NormalizedAgentTrace[] => {
    if (!part || typeof part !== 'object') return [];
    const block = part as Record<string, unknown>;
    const type = typeof block.type === 'string' ? block.type : '';
    if (type === 'text' && typeof block.text === 'string') {
      return [{ kind: 'assistant_message', status: 'completed', title: 'Agent message', detail: block.text, nativeType }];
    }
    if (type === 'thinking' && typeof block.thinking === 'string') {
      return [{ kind: 'reasoning', status: 'completed', title: 'Reasoning', detail: block.thinking, nativeType }];
    }
    if (type === 'tool_use') {
      const name = typeof block.name === 'string' ? block.name : 'tool';
      const id = typeof block.id === 'string' ? block.id : undefined;
      const detail = jsonDetail(block.input);
      return [{
        kind: 'tool_call',
        status: 'started',
        title: `Call ${name}`,
        ...(detail ? { detail } : {}),
        toolName: name,
        ...(id ? { toolCallId: id } : {}),
        nativeType,
      }];
    }
    if (type === 'tool_result') {
      const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : undefined;
      const detail = jsonDetail(block.content);
      return [{
        kind: 'tool_result',
        status: block.is_error === true ? 'failed' : 'completed',
        title: block.is_error === true ? 'Tool failed' : 'Tool result',
        ...(detail ? { detail } : {}),
        ...(id ? { toolCallId: id } : {}),
        nativeType,
      }];
    }
    return [];
  });
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly provider = 'claude-code' as const;

  buildRdInvocation(input: RdInvocationInput): AgentInvocation {
    const args = [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
    ];
    if (input.model) args.push('--model', input.model);
    if (input.reasoningEffort) args.push('--effort', input.reasoningEffort);
    if (input.nativeSessionId) args.push('--resume', input.nativeSessionId);
    else args.push('--session-id', randomUUID());
    if (input.developerInstructions) args.push('--append-system-prompt', input.developerInstructions);
    return { command: 'claude', args, input: input.prompt };
  }

  buildStreamingRdInvocation(legacy: AgentInvocation): StreamingAgentInvocation {
    return {
      ...legacy,
      args: [...legacy.args, '--input-format', 'stream-json', '--replay-user-messages'],
      environment: { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
      isUnsupported: (stderr) => /(?:unknown|unrecognized) option ['"]?--(?:input-format|replay-user-messages)\b/i.test(stderr),
      connect: (io) => {
        const pending = new Map<string, () => void>();
        const replayed = new Set<string>();
        const initialMessageId = randomUUID();
        let sessionId: string | undefined;
        let closing = false;
        let initialTurnComplete = false;
        let betweenTurns = false;
        let hasBackgroundWork = false;
        let canRefreshTasks = false;
        let taskRefresh: { id: string; acknowledged: boolean } | undefined;
        let sessionBusy = false;
        let awaitingNotificationTurn = false;
        let followUpExpired = false;
        let waitingForIdleGrace = false;
        let timer: NodeJS.Timeout | undefined;
        const clearWait = () => {
          clearTimeout(timer);
          timer = undefined;
        };
        const resetCloseCheck = () => {
          clearWait();
          followUpExpired = false;
          taskRefresh = undefined;
          waitingForIdleGrace = false;
        };
        const closeInput = (reason: ProtocolInputCloseReason) => {
          resetCloseCheck();
          if (closing) return;
          closing = true;
          io.endInput(reason);
        };
        const armTimer = (ms: number, onTimeout: () => void) => {
          if (timer) return;
          timer = setTimeout(() => {
            timer = undefined;
            onTimeout();
          }, ms);
          timer.unref();
        };
        const refreshTasks = (isRetry: boolean) => {
          const refresh = { id: randomUUID(), acknowledged: false };
          taskRefresh = refresh;
          armTimer(TASK_REFRESH_TIMEOUT_MS, () => {
            if (isRetry) {
              armTimer(IDLE_GRACE_MS, () => closeInput(refresh.acknowledged ? 'refresh_snapshot_timeout' : 'refresh_ack_timeout'));
            } else {
              refreshTasks(true);
            }
          });
          if (!io.write({ type: 'control_request', request_id: refresh.id, request: { subtype: 'initialize' } })) {
            closeInput('input_unwritable');
          }
        };
        const checkForClose = (freshSnapshot = false) => {
          if (closing) return;
          if (!betweenTurns || hasBackgroundWork || sessionBusy) {
            resetCloseCheck();
          } else if (waitingForIdleGrace) {
            return;
          } else if ((pending.size > 0 || awaitingNotificationTurn) && !followUpExpired) {
            armTimer(FOLLOW_UP_START_TIMEOUT_MS, () => {
              awaitingNotificationTurn = false;
              followUpExpired = true;
              checkForClose();
            });
          } else if (freshSnapshot) {
            // The last task can leave the snapshot before its notification starts a turn.
            clearWait();
            taskRefresh = undefined;
            waitingForIdleGrace = true;
            armTimer(IDLE_GRACE_MS, () => closeInput(pending.size > 0 ? 'follow_up_timeout' : 'tasks_drained'));
          } else if (canRefreshTasks) {
            if (!taskRefresh) refreshTasks(false);
          } else if (pending.size > 0) {
            closeInput('follow_up_timeout');
          } else {
            armTimer(IDLE_GRACE_MS, () => closeInput('legacy_idle'));
          }
        };
        const followUpStarted = () => {
          awaitingNotificationTurn = false;
          betweenTurns = false;
          checkForClose();
        };
        const send = (text: string, uuid: string) => io.write({
          type: 'user', message: { role: 'user', content: text }, uuid, parent_tool_use_id: null,
        });
        return {
          dispose: clearWait,
          start: () => { send(legacy.input, initialMessageId); },
          steer: (input, onDelivered) => {
            if (closing) return 'defer';
            const uuid = randomUUID();
            if (!send(input.text, uuid)) return 'defer';
            pending.set(uuid, onDelivered);
            resetCloseCheck();
            checkForClose();
            return 'submitted';
          },
          receive: (line) => {
            const event = this.parseLine(line);
            if (!event) return;
            const raw = event.raw;
            if (raw.type === 'system' && raw.subtype === 'init' && typeof raw.session_id === 'string' && raw.parent_tool_use_id == null) {
              sessionId ??= raw.session_id;
              if (raw.session_id === sessionId) {
                // Claude Code 2.1.239+ publishes the current task set after a repeated initialize.
                canRefreshTasks = claudeCodeAtLeast(raw.claude_code_version, 2, 1, 239) ?? false;
                followUpStarted();
              }
            }
            if (raw.type === 'control_response' && raw.response && typeof raw.response === 'object') {
              const response = raw.response;
              if (taskRefresh && 'request_id' in response && response.request_id === taskRefresh.id) {
                taskRefresh.acknowledged = 'subtype' in response && response.subtype === 'success';
                if (!taskRefresh.acknowledged) {
                  canRefreshTasks = false;
                  taskRefresh = undefined;
                  clearWait();
                  checkForClose();
                }
                return;
              }
            }
            if (raw.type === 'system' && raw.subtype === 'session_state_changed'
              && (raw.state === 'idle' || raw.state === 'running' || raw.state === 'requires_action')) {
              sessionBusy = raw.state !== 'idle';
              checkForClose();
            }
            if (raw.type === 'system' && raw.subtype === 'task_notification' && betweenTurns
              && raw.ambient !== true && raw.skip_transcript !== true) {
              // A completed task can report its notification before leaving the task list.
              // The CLI may still report idle until it starts the notification turn.
              awaitingNotificationTurn = true;
              resetCloseCheck();
              checkForClose();
            }
            if (raw.type === 'system' && raw.subtype === 'background_tasks_changed' && Array.isArray(raw.tasks)) {
              const previouslyActive = hasBackgroundWork;
              hasBackgroundWork = raw.tasks.some((task: unknown) => task && typeof task === 'object'
                && 'task_id' in task && typeof task.task_id === 'string'
                && (!('ambient' in task) || task.ambient !== true));
              // A snapshot already in flight can precede the answer to our refresh.
              checkForClose(canRefreshTasks ? taskRefresh?.acknowledged : previouslyActive);
            }
            if (raw.type === 'user' && raw.isReplay === true && typeof raw.uuid === 'string' && pending.has(raw.uuid)) {
              replayed.add(raw.uuid);
              followUpStarted();
            }
            if (raw.type !== 'result') {
              if (raw.type === 'assistant' && raw.parent_tool_use_id == null) followUpStarted();
              io.emit(event);
              return;
            }
            if (awaitingNotificationTurn) {
              awaitingNotificationTurn = false;
              resetCloseCheck();
            }
            const answered = Array.isArray(raw.user_message_uuids) ? raw.user_message_uuids
              : typeof raw.user_message_uuid === 'string' ? [raw.user_message_uuid] : undefined;
            const origin = raw.origin;
            // A task notification can finish its own turn without answering an RD prompt or reply.
            if (origin && typeof origin === 'object' && 'kind' in origin && origin.kind === 'task-notification'
              && !answered?.some((uuid: unknown) => uuid === initialMessageId || (typeof uuid === 'string' && pending.has(uuid)))) {
              if (event.usage) io.emit({ kind: 'other', usage: event.usage, raw });
              betweenTurns = initialTurnComplete;
              checkForClose();
              return;
            }
            if (event.kind === 'completed' && raw.subtype === 'success') {
              resetCloseCheck();
              for (const uuid of answered ?? replayed) {
                if (typeof uuid !== 'string') continue;
                pending.get(uuid)?.();
                pending.delete(uuid);
              }
              if (!initialTurnComplete && (!answered?.length || answered.includes(initialMessageId))) {
                initialTurnComplete = true;
                io.initialInputDelivered?.();
              }
              betweenTurns = initialTurnComplete;
              if (initialTurnComplete) io.complete();
              checkForClose();
            } else {
              closeInput('result_error');
            }
            replayed.clear();
            io.emit(event);
          },
        };
      },
    };
  }

  buildReviewInvocation(input: ReviewInvocationInput): AgentInvocation {
    const configurationArgs = [
      ...(input.model ? ['--model', input.model] : []),
      ...(input.reasoningEffort ? ['--effort', input.reasoningEffort] : []),
    ];
    const instructionArgs = input.developerInstructions
      ? ['--append-system-prompt', input.developerInstructions]
      : [];
    return {
      command: 'claude',
      args: [
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--no-session-persistence',
        '--dangerously-skip-permissions',
        ...configurationArgs,
        ...instructionArgs,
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
    const nativeSessionId = typeof raw.session_id === 'string' ? raw.session_id : undefined;
    if (type === 'system' && raw.subtype === 'init') {
      // Earlier print-mode CLIs reset modelUsage to zero even when resuming a session.
      const resetsUsage = raw.parent_tool_use_id == null && claudeCodeAtLeast(raw.claude_code_version, 2, 1, 277) === false;
      return {
        kind: 'session_started',
        ...(resetsUsage ? { usage: { baseline: 'process' } } : {}),
        ...(nativeSessionId ? { nativeSessionId } : {}),
        traces: [{ kind: 'lifecycle', status: 'started', title: 'Native session started', nativeType: `${type}.init` }],
        raw,
      };
    }
    if (type === 'assistant') {
      const message = assistantText(raw.message);
      const traces = claudeContentTraces(raw.message, type);
      return {
        kind: message ? 'message' : 'other',
        ...(message ? { message } : {}),
        ...(traces.length > 0 ? { traces } : {}),
        raw,
      };
    }
    if (type === 'user') {
      const traces = claudeContentTraces(raw.message, type);
      return { kind: 'other', ...(traces.length > 0 ? { traces } : {}), raw };
    }
    if (type === 'result') {
      const usage = claudeUsage(raw);
      const message = typeof raw.result === 'string' ? raw.result : undefined;
      const failed = raw.is_error === true || (typeof raw.subtype === 'string' && raw.subtype.startsWith('error'));
      return {
        kind: failed ? 'error' : 'completed',
        ...(usage ? { usage } : {}),
        ...(nativeSessionId ? { nativeSessionId } : {}),
        ...(message ? { message } : {}),
        traces: [{
          kind: failed ? 'error' : 'lifecycle',
          status: failed ? 'failed' : 'completed',
          title: failed ? 'Agent run failed' : 'Agent run completed',
          ...(failed && message ? { detail: message } : {}),
          nativeType: type,
        }],
        raw,
      };
    }
    return { kind: 'other', ...(nativeSessionId ? { nativeSessionId } : {}), raw };
  }
}
