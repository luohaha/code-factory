import { spawn } from 'node:child_process';

import type { QuotaWindow, UsageProvider } from '../../core/types.js';
import { object } from './usage.js';

function quotaWindow(minutes: unknown, used: unknown, reset: unknown): QuotaWindow[] {
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0
    || typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return [];
  const date = typeof reset === 'number' ? new Date(reset * 1000)
    : typeof reset === 'string' ? new Date(reset) : null;
  return [{ minutes, usedPercent: used, resetsAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null }];
}

export function quotaWindows(provider: UsageProvider, result: unknown): QuotaWindow[] {
  const data = object(result);
  if (provider === 'codex') {
    const limits = object(object(data?.rateLimitsByLimitId)?.codex) ?? object(data?.rateLimits);
    return [object(limits?.primary), object(limits?.secondary)]
      .flatMap((item) => quotaWindow(item?.windowDurationMins, item?.usedPercent, item?.resetsAt))
      .sort((a, b) => b.minutes - a.minutes);
  }
  if (data?.rate_limits_available === false) return [];
  const limits = object(data?.rate_limits);
  const weekly = object(limits?.seven_day);
  const short = object(limits?.five_hour);
  return [
    ...quotaWindow(10080, weekly?.utilization_precise ?? weekly?.utilization, weekly?.resets_at),
    ...quotaWindow(300, short?.utilization_precise ?? short?.utilization, short?.resets_at),
  ];
}

export type ReadQuota = (provider: UsageProvider, signal: AbortSignal) => Promise<QuotaWindow[]>;

/** Control messages only. Do not start a turn, load a conversation, or forward CLI output. */
export function readCliQuota(cwd: string, provider: UsageProvider, signal: AbortSignal): Promise<QuotaWindow[]> {
  const codex = provider === 'codex';
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(codex ? 'codex' : 'claude', codex ? ['app-server', '--stdio'] : [
      '--print', '--safe-mode', '--no-session-persistence', '--input-format', 'stream-json',
      '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--tools', '',
    ], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    let settled = false;
    let initialized = false;
    let buffer = '';
    let bytes = 0;
    function finish(windows?: QuotaWindow[]) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', fail);
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        // Let successful CLIs flush state and exit on EOF, but bound shutdown too.
        if (!windows) child.kill();
        const force = setTimeout(() => child.kill('SIGKILL'), 1_000);
        force.unref();
        child.once('close', () => clearTimeout(force));
      }
      if (windows) resolve(windows);
      else reject(new Error('Quota query failed'));
    }
    const fail = () => finish();
    const timeout = setTimeout(fail, 12_000);
    signal.addEventListener('abort', fail, { once: true });
    child.once('error', fail);
    child.once('close', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (settled) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > 2 * 1024 * 1024) return fail();
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (settled) return;
        let frame;
        try { frame = object(JSON.parse(line)); } catch { continue; }
        const response = codex ? frame : frame?.type === 'control_response' ? object(frame.response) : undefined;
        if (!response) continue;
        const id = codex ? response.id : response.request_id;
        const expected = initialized ? 2 : 1;
        if (id !== (codex ? expected : String(expected))) continue;
        if (codex ? response.error : response.subtype !== 'success') return fail();
        if (initialized) return finish(quotaWindows(provider, codex ? response.result : response.response));
        initialized = true;
        if (codex) {
          send({ method: 'initialized', params: {} });
          send({ id: 2, method: 'account/rateLimits/read' });
        } else {
          send({ type: 'control_request', request_id: '2', request: { subtype: 'get_usage' } });
        }
      }
    });
    send(codex
      ? { id: 1, method: 'initialize', params: { clientInfo: { name: 'code-factory', version: '0.1.0' } } }
      : { type: 'control_request', request_id: '1', request: { subtype: 'initialize' } });
  });
}
