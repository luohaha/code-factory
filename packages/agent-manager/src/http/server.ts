import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';

import { AgentManager, MAX_MESSAGE_ATTACHMENT_BYTES } from '../core/agent-manager.js';
import { validateAgentManagerConfigurationPatch } from '../infrastructure/configuration.js';
import { DashboardServer } from './dashboard-server.js';
import { E2BProviderError } from '../runtime/e2b-execution-env.js';
import { environmentVariablePatch } from '../runtime/sandbox-environment.js';
import { JevMessageDeliveryError } from '../jev/jev-message-decision.js';
import type { Logger } from '../infrastructure/logger.js';
import { StoreConflictError, StoreNotFoundError } from '../storage/store.js';
import type { AgentProvider, AgentReasoningEffort, ManagerEvent, PullRequestStatus } from '../core/types.js';
import { CODE_FACTORY_VERSION } from '../infrastructure/version.js';

export interface AgentManagerServerOptions {
  host?: string;
  port?: number;
  allowedOrigin?: string;
  logger?: Logger;
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let body = '';
  for await (const chunk of request) {
    body += String(chunk);
    if (Buffer.byteLength(body) > 1_000_000) throw new RangeError('Request body exceeds 1 MB');
  }
  if (!body) return {};
  const value: unknown = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a JSON object');
  return value as Record<string, unknown>;
}

async function readBinary(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let byteSize = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteSize += value.length;
    if (byteSize > limit) throw new RangeError(`Request body exceeds ${limit / 1024 / 1024} MB`);
    chunks.push(value);
  }
  return Buffer.concat(chunks, byteSize);
}

function stringField(body: Record<string, unknown>, name: string, required = false): string | undefined {
  const value = body[name];
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || (required && !value.trim())) throw new TypeError(`${name} must be a non-empty string`);
  return value;
}

function providerField(value: unknown): AgentProvider {
  if (value !== 'codex' && value !== 'claude-code' && value !== 'native-agent') throw new TypeError('provider must be codex, claude-code, or native-agent');
  return value;
}

function reasoningEffortField(value: unknown): AgentReasoningEffort | undefined {
  if (value === undefined) return undefined;
  if (value !== 'low' && value !== 'medium' && value !== 'high' && value !== 'xhigh' && value !== 'max') {
    throw new TypeError('reasoningEffort must be low, medium, high, xhigh, or max');
  }
  return value;
}

function nullableStringField(body: Record<string, unknown>, name: string): string | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a non-empty string or null`);
  return value.trim();
}

function nullableReasoningEffortField(value: unknown): AgentReasoningEffort | null | undefined {
  if (value === null) return null;
  return reasoningEffortField(value);
}

function optionalBooleanField(body: Record<string, unknown>, name: string): boolean {
  const value = body[name];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean`);
  return value;
}

function pullRequestStatusField(value: unknown): PullRequestStatus {
  if (value !== 'draft' && value !== 'open' && value !== 'closed' && value !== 'merged') {
    throw new TypeError('status must be draft, open, closed, or merged');
  }
  return value;
}

function agentTimerScheduleField(value: unknown): 'once' | 'recurring' {
  if (value !== 'once' && value !== 'recurring') throw new TypeError('schedule must be once or recurring');
  return value;
}

function requirementActionField(value: unknown): 'start' | 'stop' | 'delete' | 'done' {
  if (value !== 'start' && value !== 'stop' && value !== 'delete' && value !== 'done') {
    throw new TypeError('action must be start, stop, delete, or done');
  }
  return value;
}

function positiveIntegerField(body: Record<string, unknown>, name: string): number {
  const value = body[name];
  if (!Number.isInteger(value) || Number(value) <= 0) throw new TypeError(`${name} must be a positive integer`);
  return Number(value);
}

function stringArrayField(body: Record<string, unknown>, name: string): string[] {
  const value = body[name];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new TypeError(`${name} must be an array of non-empty strings`);
  }
  return value as string[];
}

function fileNameHeader(request: IncomingMessage): string {
  const header = request.headers['x-file-name'];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return 'attachment';
  try {
    return decodeURIComponent(value);
  } catch {
    throw new TypeError('x-file-name must be URI encoded');
  }
}

function eventCursor(request: IncomingMessage, url: URL): number | undefined {
  const header = request.headers['last-event-id'];
  const raw = url.searchParams.has('after')
    ? url.searchParams.get('after')
    : Array.isArray(header) ? header[0] : header;
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function createAgentManagerServer(manager: AgentManager, options: AgentManagerServerOptions = {}): Server {
  const allowedOrigin = options.allowedOrigin;
  const logger = (options.logger ?? manager.logger).child({ component: 'http' });
  const dashboard = new DashboardServer();
  const server = createServer(async (request, response) => {
    const startedAt = performance.now();
    response.once('finish', () => {
      const context = {
        method: request.method ?? 'UNKNOWN',
        path: request.url?.split('?', 1)[0] ?? '/',
        statusCode: response.statusCode,
        durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      };
      if (response.statusCode >= 500) logger.error('HTTP request completed', context);
      else if (response.statusCode >= 400) logger.warn('HTTP request completed', context);
      else logger.info('HTTP request completed', context);
    });
    if (allowedOrigin) {
      response.setHeader('access-control-allow-origin', allowedOrigin);
      response.setHeader('access-control-allow-headers', 'content-type, x-file-name');
      response.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }

    const url = new URL(request.url ?? '/', 'http://agent-manager.local');
    try {
      if (request.method === 'GET' && url.pathname === '/api/health') {
        sendJson(response, 200, {
          ok: true,
          version: CODE_FACTORY_VERSION,
          workspaceRoot: manager.workspaceRoot,
        });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/workspace') {
        sendJson(response, 200, {
          root: manager.workspaceRoot,
          databasePath: manager.databasePath,
          logFilePath: manager.logFilePath,
        });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/configuration') {
        sendJson(response, 200, manager.getConfiguration());
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/usage/quotas') {
        response.setHeader('cache-control', 'no-store');
        sendJson(response, 200, await manager.usageQuotas());
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/usage/quotas/refresh') {
        sendJson(response, 200, await manager.usageQuotas(true));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/usage/statistics') {
        const days = url.searchParams.get('days') ?? '7';
        const provider = url.searchParams.get('provider') ?? undefined;
        if (days !== '7' && days !== '30') throw new TypeError('days must be 7 or 30');
        if (provider !== undefined && provider !== 'codex' && provider !== 'claude-code') {
          throw new TypeError('provider must be codex or claude-code');
        }
        sendJson(response, 200, manager.usageStatistics(days === '7' ? 7 : 30, provider));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/agent-models') {
        sendJson(response, 200, await manager.listAgentModels());
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/agent-models/refresh') {
        sendJson(response, 200, await manager.refreshAgentModels());
        return;
      }
      if (request.method === 'PATCH' && url.pathname === '/api/configuration') {
        const patch = validateAgentManagerConfigurationPatch(await readJson(request));
        sendJson(response, 200, manager.updateConfiguration(patch));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/native-auth') {
        sendJson(response, 200, { items: manager.listNativeApiProfiles() });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/native-auth/profiles') {
        const body = await readJson(request);
        sendJson(response, 201, manager.saveNativeApiProfile({
          format: stringField(body, 'format', true)! as 'openai' | 'anthropic',
          baseUrl: stringField(body, 'baseUrl', true)!, apiKey: stringField(body, 'apiKey', true)!,
          modelName: stringField(body, 'modelName', true)!,
        }));
        return;
      }
      const nativeProfile = url.pathname.match(/^\/api\/native-auth\/profiles\/([^/]+)$/);
      if (nativeProfile) {
        const id = decodeURIComponent(nativeProfile[1]!);
        if (request.method === 'PUT') {
          const body = await readJson(request);
          sendJson(response, 200, manager.saveNativeApiProfile({ id,
            format: stringField(body, 'format', true)! as 'openai' | 'anthropic',
            baseUrl: stringField(body, 'baseUrl', true)!,
            ...(body.apiKey === undefined ? {} : { apiKey: stringField(body, 'apiKey')! }),
            modelName: stringField(body, 'modelName', true)!,
          }));
        } else if (request.method === 'DELETE') {
          manager.removeNativeApiProfile(id);
          response.writeHead(204).end();
        } else response.writeHead(405).end();
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/search') {
        const rawLimit = url.searchParams.get('limit');
        const limit = rawLimit === null ? 50 : Number(rawLimit);
        sendJson(response, 200, { items: manager.search(url.searchParams.get('q') ?? '', limit) });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/requirements') {
        sendJson(response, 200, { items: manager.listRequirements() });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/sessions') {
        sendJson(response, 200, { items: manager.listSessions() });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/runs') {
        sendJson(response, 200, { items: manager.listRuns(url.searchParams.get('requirementId') ?? undefined) });
        return;
      }
      const runTrace = url.pathname.match(/^\/api\/runs\/([^/]+)\/trace$/);
      if (request.method === 'GET' && runTrace) {
        const runId = decodeURIComponent(runTrace[1]!);
        sendJson(response, 200, { items: manager.listAgentTrace(runId) });
        return;
      }
      const requirementTrace = url.pathname.match(/^\/api\/requirements\/([^/]+)\/trace$/);
      if (request.method === 'GET' && requirementTrace) {
        const requirementId = decodeURIComponent(requirementTrace[1]!);
        sendJson(response, 200, { items: manager.listRequirementAgentTrace(requirementId) });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/pull-requests') {
        sendJson(response, 200, { items: manager.listPullRequests(url.searchParams.get('requirementId') ?? undefined) });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/review-requests') {
        sendJson(response, 200, { items: manager.listReviewRequests(url.searchParams.get('pullRequestId') ?? undefined) });
        return;
      }
      const attachment = url.pathname.match(/^\/api\/attachments\/([^/]+)$/);
      if (request.method === 'GET' && attachment) {
        const attachmentId = decodeURIComponent(attachment[1]!);
        const item = manager.getMessageAttachment(attachmentId);
        if (!item) throw new StoreNotFoundError(`Attachment ${attachmentId} not found`);
        const data = await readFile(item.localPath);
        response.writeHead(200, {
          'content-type': item.mediaType,
          'content-length': data.length,
          'content-disposition': `${item.kind === 'image' && url.searchParams.get('download') !== '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(item.fileName)}`,
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        });
        response.end(data);
        return;
      }
      const messages = url.pathname.match(/^\/api\/requirements\/([^/]+)\/messages$/);
      if (request.method === 'GET' && messages) {
        const requirementId = decodeURIComponent(messages[1]!);
        const rawLimit = url.searchParams.get('limit');
        const rawBefore = url.searchParams.get('before');
        const rawAfter = url.searchParams.get('after');
        if (rawLimit !== null || rawBefore !== null || rawAfter !== null) {
          const limit = rawLimit === null ? 100 : Number(rawLimit);
          const before = rawBefore === null ? undefined : Number(rawBefore);
          const after = rawAfter === null ? undefined : Number(rawAfter);
          if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new TypeError('limit must be an integer from 1 to 200');
          if (rawBefore !== null && (!Number.isSafeInteger(before) || before! < 1)) throw new TypeError('before must be a positive sequence');
          if (rawAfter !== null && (!Number.isSafeInteger(after) || after! < 0)) throw new TypeError('after must be a nonnegative sequence');
          if (before !== undefined && after !== undefined) throw new TypeError('before and after cannot be combined');
          sendJson(response, 200, manager.listMessagePage(requirementId, limit, before, after));
          return;
        }
        sendJson(response, 200, { items: manager.listMessages(requirementId) });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/timers') {
        sendJson(response, 200, { items: manager.listAgentTimers() });
        return;
      }
      const agentTimers = url.pathname.match(/^\/api\/requirements\/([^/]+)\/timers$/);
      if (request.method === 'GET' && agentTimers) {
        const requirementId = decodeURIComponent(agentTimers[1]!);
        sendJson(response, 200, { items: manager.listAgentTimers(requirementId) });
        return;
      }
      if (request.method === 'POST' && agentTimers) {
        const requirementId = decodeURIComponent(agentTimers[1]!);
        const body = await readJson(request);
        const item = manager.createAgentTimer(requirementId, {
          description: stringField(body, 'description', true)!,
          schedule: agentTimerScheduleField(body.schedule),
          intervalSeconds: positiveIntegerField(body, 'intervalSeconds'),
        });
        sendJson(response, 201, item);
        return;
      }
      const agentTimer = url.pathname.match(
        /^\/api\/requirements\/([^/]+)\/timers\/([^/]+)$/,
      );
      if (request.method === 'DELETE' && agentTimer) {
        const requirementId = decodeURIComponent(agentTimer[1]!);
        const timerId = decodeURIComponent(agentTimer[2]!);
        sendJson(response, 200, manager.cancelAgentTimer(timerId, requirementId));
        return;
      }
      const attachmentUpload = url.pathname.match(/^\/api\/requirements\/([^/]+)\/attachments$/);
      if (request.method === 'POST' && attachmentUpload) {
        const requirementId = decodeURIComponent(attachmentUpload[1]!);
        const item = manager.uploadMessageAttachment(requirementId, {
          fileName: fileNameHeader(request),
          mediaType: Array.isArray(request.headers['content-type']) ? request.headers['content-type'][0] : request.headers['content-type'],
          data: await readBinary(request, MAX_MESSAGE_ATTACHMENT_BYTES),
        });
        sendJson(response, 201, item);
        return;
      }
      const artifactPublication = url.pathname.match(/^\/api\/agent\/requirements\/([^/]+)\/artifacts$/);
      if (request.method === 'POST' && artifactPublication) {
        const sourceSessionId = url.searchParams.get('sourceSessionId')?.trim();
        if (!sourceSessionId) throw new TypeError('sourceSessionId is required');
        const item = manager.publishAgentArtifact(decodeURIComponent(artifactPublication[1]!), sourceSessionId, {
          fileName: fileNameHeader(request),
          mediaType: Array.isArray(request.headers['content-type']) ? request.headers['content-type'][0] : request.headers['content-type'],
          data: await readBinary(request, MAX_MESSAGE_ATTACHMENT_BYTES),
        });
        sendJson(response, 201, item);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        response.flushHeaders();
        const afterId = eventCursor(request, url);
        if (afterId !== undefined) {
          for (const event of manager.listEvents(afterId)) {
            response.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          }
        }
        const listener = (event: ManagerEvent) => {
          response.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        };
        manager.on('event', listener);
        request.once('close', () => manager.off('event', listener));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/requirements') {
        const body = await readJson(request);
        const model = stringField(body, 'model')?.trim();
        const reasoningEffort = reasoningEffortField(body.reasoningEffort);
        const item = manager.createRequirement({
          title: stringField(body, 'title', true)!,
          description: stringField(body, 'description', true)!,
          provider: providerField(body.provider),
          ...(model ? { model } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(body.sandboxId === undefined ? {} : { sandboxId: stringField(body, 'sandboxId', true)! }),
        });
        sendJson(response, 201, item);
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/sandboxes') {
        sendJson(response, 200, { items: manager.listSandboxes() });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/sandboxes') {
        const body = await readJson(request);
        if (body.kind === 'local') {
          if (body.environmentVariables !== undefined) throw new TypeError('Environment variables are only supported for E2B workspaces');
          sendJson(response, 201, manager.createLocalExecution({
            name: stringField(body, 'name', true)!, cwd: stringField(body, 'cwd', true)!,
          }));
          return;
        }
        if (body.kind !== 'e2b') throw new TypeError('kind must be local or e2b');
        if (body.cwd !== undefined || body.repositoryUrl !== undefined) {
          throw new TypeError('E2B workspaces do not accept cwd or repositoryUrl; the Agent prepares repositories when needed');
        }
        sendJson(response, 201, await manager.createE2BSandbox({
          name: stringField(body, 'name', true)!,
          apiKey: stringField(body, 'apiKey', true)!,
          ...(body.domain === undefined ? {} : { domain: stringField(body, 'domain')! }),
          ...(body.environmentVariables === undefined ? {} : { environmentVariables: environmentVariablePatch(body.environmentVariables) }),
          ...(body.template === undefined ? {} : { template: stringField(body, 'template', true)! }),
          ...(body.providerSandboxId === undefined ? {} : { providerSandboxId: stringField(body, 'providerSandboxId', true)! }),
        }));
        return;
      }

      const sandboxAction = url.pathname.match(/^\/api\/sandboxes\/([^/]+)\/(health|pause|resume)$/);
      if (sandboxAction) {
        const sandboxId = decodeURIComponent(sandboxAction[1]!);
        const action = sandboxAction[2];
        if (action === 'health' && request.method === 'GET') {
          sendJson(response, 200, await manager.checkSandboxHealth(sandboxId));
          return;
        }
        if (action === 'pause' && request.method === 'POST') {
          sendJson(response, 200, await manager.pauseSandbox(sandboxId));
          return;
        }
        if (action === 'resume' && request.method === 'POST') {
          sendJson(response, 200, await manager.resumeSandbox(sandboxId));
          return;
        }
      }
      const sandbox = url.pathname.match(/^\/api\/sandboxes\/([^/]+)$/);
      if (sandbox && request.method === 'PATCH') {
        const body = await readJson(request);
        if (body.repositoryUrl !== undefined) throw new TypeError('repositoryUrl is no longer configurable');
        sendJson(response, 200, await manager.updateSandbox(decodeURIComponent(sandbox[1]!), {
          ...(body.name === undefined ? {} : { name: stringField(body, 'name', true)! }),
          ...(body.cwd === undefined ? {} : { cwd: body.cwd === null ? null : stringField(body, 'cwd')! }),
          ...(body.domain === undefined ? {} : { domain: stringField(body, 'domain')! }),
          ...(body.apiKey === undefined ? {} : { apiKey: stringField(body, 'apiKey', true)! }),
          ...(body.environmentVariables === undefined ? {} : { environmentVariables: environmentVariablePatch(body.environmentVariables) }),
        }));
        return;
      }
      if (sandbox && request.method === 'DELETE') {
        await manager.deleteSandbox(decodeURIComponent(sandbox[1]!));
        response.writeHead(204).end();
        return;
      }

      const requirement = url.pathname.match(/^\/api\/requirements\/([^/]+)$/);
      if (request.method === 'GET' && requirement) {
        const requirementId = decodeURIComponent(requirement[1]!);
        const item = manager.getRequirement(requirementId);
        if (!item) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
        sendJson(response, 200, item);
        return;
      }
      if (request.method === 'PATCH' && requirement) {
        const requirementId = decodeURIComponent(requirement[1]!);
        const body = await readJson(request);
        const model = nullableStringField(body, 'model');
        const reasoningEffort = nullableReasoningEffortField(body.reasoningEffort);
        sendJson(response, 200, manager.updateRequirement(requirementId, {
          ...(body.title !== undefined ? { title: stringField(body, 'title', true)! } : {}),
          ...(body.description !== undefined ? { description: stringField(body, 'description', true)! } : {}),
          ...(body.provider !== undefined ? { provider: providerField(body.provider) } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(body.sandboxId !== undefined ? { sandboxId: body.sandboxId === null ? null : stringField(body, 'sandboxId', true)! } : {}),
        }));
        return;
      }
      if (request.method === 'DELETE' && requirement) {
        manager.deleteRequirement(decodeURIComponent(requirement[1]!));
        response.writeHead(204).end();
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/agent/requirements') {
        const body = await readJson(request);
        const sourceSessionId = stringField(body, 'sourceSessionId', true)!;
        const start = optionalBooleanField(body, 'start');
        const source = manager.listSessions().find((session) => session.id === sourceSessionId);
        if (!source) throw new StoreNotFoundError(`Session ${sourceSessionId} not found`);
        const model = stringField(body, 'model')?.trim();
        const reasoningEffort = reasoningEffortField(body.reasoningEffort);
        const item = manager.createRequirement({
          title: stringField(body, 'title', true)!,
          description: stringField(body, 'description', true)!,
          provider: body.provider === undefined ? source.provider : providerField(body.provider),
          ...(model ? { model } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
          createdBy: 'rd_agent',
          sourceSessionId,
          parentRequirementId: stringField(body, 'parentRequirementId') ?? source.requirementId,
        });
        if (start) {
          void manager.runRequirement(item.id)
            .catch((error: unknown) => logger.error('RD run failed unexpectedly', {
              requirementId: item.id,
              error,
            }));
        }
        sendJson(response, 201, manager.getRequirement(item.id) ?? item);
        return;
      }

      const agentRequirementAction = url.pathname.match(/^\/api\/agent\/requirements\/([^/]+)\/action$/);
      if (request.method === 'POST' && agentRequirementAction) {
        const targetRequirementId = decodeURIComponent(agentRequirementAction[1]!);
        const body = await readJson(request);
        const action = requirementActionField(body.action);
        const sourceRequirementId = stringField(body, 'sourceRequirementId', true)!;
        const sourceSessionId = stringField(body, 'sourceSessionId', true)!;
        if (action === 'start') {
          void manager.startProposedRequirement(
            sourceRequirementId,
            sourceSessionId,
            targetRequirementId,
          ).catch((error: unknown) => logger.error('RD run failed unexpectedly', {
            requirementId: targetRequirementId,
            error,
          }));
          const current = manager.getRequirement(targetRequirementId);
          if (!current) throw new StoreNotFoundError(`Requirement ${targetRequirementId} not found`);
          const run = manager.listRuns(targetRequirementId)
            .find((item) => item.role === 'rd' && item.status === 'running') ?? null;
          sendJson(response, 202, {
            accepted: true,
            requirementId: targetRequirementId,
            action,
            requirement: current,
            run,
          });
          return;
        }
        if (action === 'stop') {
          const result = manager.stopProposedRequirement(
            sourceRequirementId,
            sourceSessionId,
            targetRequirementId,
          );
          sendJson(response, 202, {
            accepted: true,
            requirementId: targetRequirementId,
            action,
            runId: result.runId,
            requirement: manager.getRequirement(targetRequirementId),
          });
          return;
        }
        const current = action === 'delete'
          ? manager.deleteProposedRequirement(sourceRequirementId, sourceSessionId, targetRequirementId)
          : manager.completeProposedRequirement(sourceRequirementId, sourceSessionId, targetRequirementId);
        sendJson(response, 200, {
          accepted: true,
          requirementId: targetRequirementId,
          action,
          requirement: current,
        });
        return;
      }

      const agentRelatedRequirements = url.pathname.match(
        /^\/api\/agent\/requirements\/([^/]+)\/related$/,
      );
      if (request.method === 'GET' && agentRelatedRequirements) {
        const requirementId = decodeURIComponent(agentRelatedRequirements[1]!);
        const sourceSessionId = url.searchParams.get('sourceSessionId')?.trim();
        if (!sourceSessionId) throw new TypeError('sourceSessionId must be a non-empty string');
        sendJson(response, 200, manager.listRelatedRequirements(requirementId, sourceSessionId));
        return;
      }

      const agentRelatedMessages = url.pathname.match(
        /^\/api\/agent\/requirements\/([^/]+)\/related\/([^/]+)\/messages$/,
      );
      if (request.method === 'POST' && agentRelatedMessages) {
        const sourceRequirementId = decodeURIComponent(agentRelatedMessages[1]!);
        const targetRequirementId = decodeURIComponent(agentRelatedMessages[2]!);
        const body = await readJson(request);
        const result = await manager.postRequirementAgentMessage(
          sourceRequirementId,
          stringField(body, 'sourceSessionId', true)!,
          targetRequirementId,
          stringField(body, 'message', true)!,
        );
        sendJson(response, 202, {
          accepted: true,
          sourceRequirementId,
          targetRequirementId,
          queued: result.queued,
          message: result.message,
          requirement: result.requirement,
        });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/agent/pull-requests') {
        const body = await readJson(request);
        const item = manager.registerAgentPullRequest({
          requirementId: stringField(body, 'requirementId', true)!,
          repository: stringField(body, 'repository', true)!,
          number: positiveIntegerField(body, 'number'),
          url: stringField(body, 'url', true)!,
          title: stringField(body, 'title', true)!,
          baseBranch: stringField(body, 'baseBranch', true)!,
          headBranch: stringField(body, 'headBranch', true)!,
          headSha: stringField(body, 'headSha', true)!,
          status: pullRequestStatusField(body.status),
        });
        sendJson(response, 200, item);
        return;
      }

      if (request.method === 'DELETE' && url.pathname === '/api/agent/pull-requests') {
        const body = await readJson(request);
        const item = manager.unregisterAgentPullRequest({
          requirementId: stringField(body, 'requirementId', true)!,
          repository: stringField(body, 'repository', true)!,
          number: positiveIntegerField(body, 'number'),
        });
        sendJson(response, 200, item);
        return;
      }

      const reviewRequest = url.pathname.match(/^\/api\/pull-requests\/([^/]+)\/review-requests$/);
      if (request.method === 'POST' && reviewRequest) {
        const pullRequestId = decodeURIComponent(reviewRequest[1]!);
        const body = await readJson(request);
        const provider = providerField(body.provider);
        const model = stringField(body, 'model')?.trim();
        const reasoningEffort = reasoningEffortField(body.reasoningEffort);
        const prompt = stringField(body, 'prompt');
        void manager.requestReview(pullRequestId, {
          provider,
          ...(model ? { model } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(prompt ? { prompt } : {}),
        })
          .catch((error: unknown) => logger.error('Reviewer run failed unexpectedly', { pullRequestId, error }));
        const acceptedReview = manager.listReviewRequests(pullRequestId)[0];
        const acceptedRun = acceptedReview
          ? manager.listRuns().find((run) => run.id === acceptedReview.runId) ?? null
          : null;
        sendJson(response, 202, {
          accepted: true,
          pullRequestId,
          reviewRequest: acceptedReview ?? null,
          run: acceptedRun,
          provider,
          model: acceptedReview?.model ?? null,
          reasoningEffort: acceptedReview?.reasoningEffort ?? null,
        });
        return;
      }

      const action = url.pathname.match(/^\/api\/requirements\/([^/]+)\/(start|reply|interrupt|confirm)$/);
      if (request.method === 'POST' && action) {
        const requirementId = decodeURIComponent(action[1]!);
        const name = action[2]!;
        const body = await readJson(request);
        if (name === 'confirm') {
          sendJson(response, 200, manager.confirmRequirement(requirementId));
          return;
        }
        if (name === 'interrupt') {
          const mode = stringField(body, 'mode');
          if (mode !== undefined && mode !== 'stop' && mode !== 'steer') {
            throw new TypeError('mode must be stop or steer');
          }
          const result = manager.interruptRdRun(requirementId, mode === 'steer' ? 'steer' : 'stop');
          sendJson(response, 202, { accepted: true, requirementId, action: name, runId: result.runId });
          return;
        }
        if (name === 'reply') {
          const result = manager.postHumanMessage(
            requirementId,
            stringField(body, 'message') ?? '',
            stringArrayField(body, 'attachmentIds'),
          );
          sendJson(response, 202, {
            accepted: true,
            requirementId,
            action: name,
            queued: result.queued,
            message: result.message,
            requirement: result.requirement,
          });
          return;
        }
        const message = stringField(body, 'message');
        const attachmentIds = stringArrayField(body, 'attachmentIds');
        void manager.runRequirement(requirementId, message, attachmentIds)
          .catch((error: unknown) => logger.error('RD run failed unexpectedly', { requirementId, error }));
        const current = manager.getRequirement(requirementId);
        if (!current) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
        const run = manager.listRuns(requirementId)
          .find((item) => item.role === 'rd' && item.status === 'running') ?? null;
        const persistedMessage = message?.trim() || attachmentIds.length > 0
          ? manager.listMessages(requirementId).at(-1) ?? null
          : null;
        sendJson(response, 202, {
          accepted: true,
          requirementId,
          action: name,
          requirement: current,
          run,
          message: persistedMessage,
        });
        return;
      }

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        sendJson(response, 404, { error: 'API route not found' });
        return;
      }
      if (await dashboard.handle(request, response)) return;
      sendJson(response, 404, {
        error: 'Dashboard bundle not found. Run npm run build before starting Agent Manager.',
      });
    } catch (error) {
      if (error instanceof StoreNotFoundError || (error instanceof Error && error.message.endsWith('not found'))) {
        sendJson(response, 404, { error: error.message });
      } else if (error instanceof JevMessageDeliveryError) {
        sendJson(response, error.code === 'jev_message_unnecessary' ? 422 : 503, {
          accepted: false, code: error.code, error: error.message,
        });
      } else if (error instanceof StoreConflictError) {
        sendJson(response, 409, { error: error.message });
      } else if (error instanceof E2BProviderError) {
        sendJson(response, 502, { error: error.message });
      } else if (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError) {
        sendJson(response, 400, { error: error.message });
      } else {
        logger.error('HTTP request failed unexpectedly', {
          method: request.method ?? 'UNKNOWN',
          path: url.pathname,
          error,
        });
        sendJson(response, 500, { error: 'Internal server error' });
      }
    }
  });
  server.on('listening', () => {
    const address = server.address();
    if (!address || typeof address === 'string') return;
    const host = address.address === '::' || address.address === '0.0.0.0' ? '127.0.0.1' : address.address;
    manager.setApiBaseUrl(`http://${host}:${address.port}/api`);
    logger.info('HTTP server listening', { host, port: address.port });
  });
  return server;
}

export async function listen(
  server: Server,
  options: AgentManagerServerOptions = {},
): Promise<{ host: string; port: number }> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4310;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return { host, port };
}
