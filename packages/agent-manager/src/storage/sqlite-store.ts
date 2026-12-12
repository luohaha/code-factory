import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { normalizeRepositoryKey } from '../triggers/github/repository-key.js';
import { postMigrationSchemaStatements, requirementMessagesTableSql, sandboxesTableSql, schemaStatements } from './schema.js';
import {
  SEARCH_EMBEDDING_VERSION,
  createSearchEmbedding,
  fullTextQuery,
  localFullTextScore,
  quickSearchTarget,
  searchEmbeddingSimilarity,
  searchExcerpt,
} from './search.js';
import {
  type AgentManagerStore,
  type AppendAgentTriggerMessageRecord,
  type AppendExternalMessageRecord,
  type AppendMessageRecord,
  type AppendEventRecord,
  type BeginReviewRequestRecord,
  type BeginRunRecord,
  type CompleteAgentTimerOccurrenceRecord,
  type CreateAgentTimerRecord,
  type CreateMessageAttachmentRecord,
  type CreateRequirementRecord,
  type UpdateRequirementRecord,
  type PurgeExpiredRequirementsRecord,
  type PurgeExpiredAttachmentsRecord,
  type PurgeExpiredAttachmentsResult,
  type PurgeExpiredRequirementsResult,
  type PullRequestObservation,
  type UpsertPullRequestRecord,
  StoreConflictError,
  StoreNotFoundError,
} from './store.js';
import type {
  AgentRun,
  RunUsage,
  UsageRecord,
  UsageProvider,
  AgentTraceEvent,
  AgentSession,
  ManagerEvent,
  MessageAttachment,
  Requirement,
  RequirementMessage,
  PullRequest,
  ReviewRequest,
  AgentTimer,
  SearchDocumentKind,
  SearchResult,
  RequirementStatus,
  RequirementWithSession,
  RunOutcome,
  SessionState,
  Sandbox,
} from '../core/types.js';

type Row = Record<string, SQLInputValue>;

const pendingMessageCountSql = `(SELECT COUNT(*) FROM requirement_messages m
  WHERE m.requirement_id = r.id AND m.deliver_to_rd = 1
    AND m.sequence > s.last_consumed_message_sequence)`;
const queuedMessageCountSql = `CASE WHEN s.state = 'running' THEN
  (SELECT COUNT(*) FROM requirement_messages m
    WHERE m.requirement_id = r.id AND m.deliver_to_rd = 1
      AND m.sequence > COALESCE((SELECT run.input_to_sequence FROM agent_runs run
        WHERE run.session_id = s.id AND run.role = 'rd' AND run.status = 'running' LIMIT 1),
        s.last_consumed_message_sequence))
  ELSE NULL END`;

function requirementFrom(row: Row): Requirement {
  return {
    id: String(row.id),
    title: String(row.title),
    description: String(row.description),
    status: String(row.status) as Requirement['status'],
    provider: String(row.provider) as Requirement['provider'],
    model: row.model === null ? null : String(row.model),
    reasoningEffort: row.reasoning_effort === null ? null : String(row.reasoning_effort) as Requirement['reasoningEffort'],
    sandboxId: row.sandbox_id === null ? null : String(row.sandbox_id),
    createdBy: String(row.created_by) as Requirement['createdBy'],
    parentRequirementId: row.parent_requirement_id === null ? null : String(row.parent_requirement_id),
    sourceSessionId: row.source_session_id === null ? null : String(row.source_session_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
  };
}

function sessionFrom(row: Row, prefix = ''): AgentSession {
  const pendingMessageCount = Number(row[`${prefix}pending_message_count`] ?? 0);
  return {
    id: String(row[`${prefix}id`]),
    requirementId: String(row[`${prefix}requirement_id`]),
    provider: String(row[`${prefix}provider`]) as AgentSession['provider'],
    nativeSessionId: row[`${prefix}native_session_id`] === null ? null : String(row[`${prefix}native_session_id`]),
    state: String(row[`${prefix}state`]) as AgentSession['state'],
    lastError: row[`${prefix}last_error`] === null ? null : String(row[`${prefix}last_error`]),
    lastConsumedMessageSequence: Number(row[`${prefix}last_consumed_message_sequence`] ?? 0),
    pendingMessageCount,
    queuedMessageCount: Number(row[`${prefix}queued_message_count`] ?? pendingMessageCount),
    autoResumePaused: Number(row[`${prefix}auto_resume_paused`] ?? 0) === 1,
    createdAt: String(row[`${prefix}created_at`]),
    updatedAt: String(row[`${prefix}updated_at`]),
  };
}

function runFrom(row: Row): AgentRun {
  return {
    id: String(row.id),
    requirementId: String(row.requirement_id),
    sessionId: row.session_id === null ? null : String(row.session_id),
    role: String(row.role) as AgentRun['role'],
    provider: String(row.provider) as AgentRun['provider'],
    model: row.model === null ? null : String(row.model),
    reasoningEffort: row.reasoning_effort === null ? null : String(row.reasoning_effort) as AgentRun['reasoningEffort'],
    status: String(row.status) as AgentRun['status'],
    taskSummary: String(row.task_summary),
    nativeSessionId: row.native_session_id === null ? null : String(row.native_session_id),
    exitCode: row.exit_code === null ? null : Number(row.exit_code),
    error: row.error === null ? null : String(row.error),
    inputFromSequence: row.input_from_sequence === null ? null : Number(row.input_from_sequence),
    inputToSequence: row.input_to_sequence === null ? null : Number(row.input_to_sequence),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at === null ? null : String(row.finished_at),
  };
}

const agentTraceKinds = new Set<AgentTraceEvent['kind']>([
  'lifecycle',
  'reasoning',
  'assistant_message',
  'tool_call',
  'tool_result',
  'error',
]);

const agentTraceStatuses = new Set<NonNullable<AgentTraceEvent['status']>>([
  'started',
  'completed',
  'failed',
]);

function agentTraceFromManagerEvent(
  eventId: number,
  eventType: string,
  runId: string | null,
  payload: Record<string, unknown>,
  createdAt: string,
): AgentTraceEvent | null {
  if (eventType !== 'run.trace.appended' || !runId) return null;
  const value = payload.trace;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const kind = typeof source.kind === 'string' && agentTraceKinds.has(source.kind as AgentTraceEvent['kind'])
    ? source.kind as AgentTraceEvent['kind']
    : null;
  const title = typeof source.title === 'string' ? source.title : '';
  if (!kind || !title) return null;
  const status = typeof source.status === 'string'
    && agentTraceStatuses.has(source.status as NonNullable<AgentTraceEvent['status']>)
    ? source.status as NonNullable<AgentTraceEvent['status']>
    : null;
  return {
    id: typeof source.id === 'string' && source.id ? source.id : `trc_evt_${eventId}`,
    runId,
    sequence: eventId,
    kind,
    status,
    title,
    detail: typeof source.detail === 'string' ? source.detail : null,
    toolName: typeof source.toolName === 'string' ? source.toolName : null,
    toolCallId: typeof source.toolCallId === 'string' ? source.toolCallId : null,
    nativeType: typeof source.nativeType === 'string' ? source.nativeType : null,
    createdAt,
  };
}

function eventFrom(row: Row): ManagerEvent {
  const id = Number(row.id);
  const type = String(row.type);
  const runId = row.run_id === null ? null : String(row.run_id);
  const createdAt = String(row.created_at);
  const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
  const trace = agentTraceFromManagerEvent(id, type, runId, payload, createdAt);
  return {
    id,
    type,
    requirementId: row.requirement_id === null ? null : String(row.requirement_id),
    sessionId: row.session_id === null ? null : String(row.session_id),
    runId,
    payload: type === 'run.trace.appended'
      ? { ...payload, trace }
      : payload,
    createdAt,
  };
}

function agentTracesFromEventRows(rows: Row[]): AgentTraceEvent[] {
  return rows.flatMap((row) => {
    const trace = eventFrom(row).payload.trace;
    return trace ? [trace as AgentTraceEvent] : [];
  });
}

function attachmentFrom(row: Row): MessageAttachment {
  return {
    id: String(row.id),
    requirementId: String(row.requirement_id),
    messageId: row.message_id === null ? null : String(row.message_id),
    fileName: String(row.file_name),
    kind: String(row.kind) as MessageAttachment['kind'],
    mediaType: String(row.media_type),
    byteSize: Number(row.byte_size),
    localPath: String(row.local_path),
    createdAt: String(row.created_at),
  };
}

function messageFrom(row: Row, attachments: MessageAttachment[] = []): RequirementMessage {
  return {
    id: String(row.id),
    requirementId: String(row.requirement_id),
    sessionId: String(row.session_id),
    runId: row.run_id === null ? null : String(row.run_id),
    sourceRequirementId: row.source_requirement_id === null ? null : String(row.source_requirement_id),
    author: String(row.author) as RequirementMessage['author'],
    body: String(row.body),
    attachments,
    sequence: Number(row.sequence),
    deliverToRd: Number(row.deliver_to_rd) === 1,
    createdAt: String(row.created_at),
  };
}

function pullRequestFrom(row: Row): PullRequest {
  return {
    id: String(row.id),
    requirementId: String(row.requirement_id),
    repository: String(row.repository),
    number: Number(row.number),
    url: String(row.url),
    title: String(row.title),
    baseBranch: String(row.base_branch),
    headBranch: String(row.head_branch),
    headSha: String(row.head_sha),
    status: String(row.status) as PullRequest['status'],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function pullRequestObservationFrom(row: Row): PullRequestObservation {
  const parsed = JSON.parse(String(row.check_states_json)) as unknown;
  const checkStates = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {};
  return {
    pullRequestId: String(row.pull_request_id),
    observedStatus: row.observed_status === null ? null : String(row.observed_status) as PullRequest['status'],
    initializedAt: String(row.initialized_at),
    checkStates,
    updatedAt: String(row.updated_at),
  };
}

function reviewRequestFrom(row: Row): ReviewRequest {
  return {
    id: String(row.id),
    pullRequestId: String(row.pull_request_id),
    runId: String(row.run_id),
    provider: String(row.provider) as ReviewRequest['provider'],
    model: row.model === null ? null : String(row.model),
    reasoningEffort: row.reasoning_effort === null ? null : String(row.reasoning_effort) as ReviewRequest['reasoningEffort'],
    targetHeadSha: String(row.target_head_sha),
    status: String(row.status) as ReviewRequest['status'],
    requestedBy: 'human',
    error: row.error === null ? null : String(row.error),
    createdAt: String(row.created_at),
    finishedAt: row.finished_at === null ? null : String(row.finished_at),
  };
}

function agentTimerFrom(row: Row): AgentTimer {
  return {
    id: String(row.id),
    requirementId: String(row.requirement_id),
    description: String(row.description),
    messageAuthor: String(row.message_author) as AgentTimer['messageAuthor'],
    schedule: String(row.schedule) as AgentTimer['schedule'],
    intervalSeconds: Number(row.interval_seconds),
    status: String(row.status) as AgentTimer['status'],
    nextFireAt: row.next_fire_at === null ? null : String(row.next_fire_at),
    lastFiredAt: row.last_fired_at === null ? null : String(row.last_fired_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class SqliteAgentManagerStore implements AgentManagerStore {
  readonly #db: DatabaseSync;
  readonly #ftsAvailable: boolean;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });
    this.#db = new DatabaseSync(databasePath);
    this.#db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    for (const statement of schemaStatements) this.#db.exec(statement);
    this.migrateLegacySchema();
    this.migrateNativeAgentProvider();
    this.migrateNativeReviewerProvider();
    this.migrateE2BSandboxes();
    this.migrateE2BSettings();
    this.migrateE2BDefaultCwd();
    for (const statement of postMigrationSchemaStatements) this.#db.exec(statement);
    this.#ftsAvailable = this.initializeFullTextSearch();
    this.backfillSearchDocuments();
    this.#db.exec('PRAGMA optimize;');
  }

  close(): void {
    this.#db.close();
  }

  createSandbox(sandbox: Sandbox): Sandbox {
    this.#db.prepare(`INSERT INTO sandboxes
      (id, name, kind, cwd, provider_sandbox_id, credential_env_var, domain, credential_ref, repository_url, template, status, checked_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sandbox.id, sandbox.name, sandbox.kind, sandbox.cwd,
      sandbox.providerSandboxId, sandbox.credentialEnvVar, sandbox.domain, sandbox.credentialRef, sandbox.repositoryUrl,
      sandbox.template, sandbox.status,
      sandbox.checkedAt, sandbox.createdAt);
    return sandbox;
  }

  updateSandbox(sandbox: Sandbox): Sandbox {
    const changed = this.#db.prepare(`UPDATE sandboxes SET name = ?, cwd = ?, provider_sandbox_id = ?, credential_env_var = ?,
      domain = ?, credential_ref = ?, repository_url = ?, template = ?, status = ?, checked_at = ? WHERE id = ?`).run(sandbox.name, sandbox.cwd,
      sandbox.providerSandboxId, sandbox.credentialEnvVar, sandbox.domain, sandbox.credentialRef, sandbox.repositoryUrl,
      sandbox.template, sandbox.status,
      sandbox.checkedAt, sandbox.id);
    if (!changed.changes) throw new StoreNotFoundError(`Sandbox ${sandbox.id} not found`);
    return sandbox;
  }

  deleteSandbox(id: string): void {
    const deleted = this.#db.prepare('DELETE FROM sandboxes WHERE id = ?').run(id);
    if (!deleted.changes) throw new StoreNotFoundError(`Sandbox ${id} not found`);
  }

  listSandboxes(): Sandbox[] {
    return (this.#db.prepare('SELECT * FROM sandboxes ORDER BY created_at, id').all() as Row[]).map((row) => ({
      id: String(row.id), name: String(row.name), kind: String(row.kind) as Sandbox['kind'],
      cwd: row.cwd === null ? null : String(row.cwd), providerSandboxId: row.provider_sandbox_id === null ? null : String(row.provider_sandbox_id),
      credentialEnvVar: row.credential_env_var === null ? null : String(row.credential_env_var),
      domain: row.domain === null ? null : String(row.domain),
      credentialRef: row.credential_ref === null ? null : String(row.credential_ref),
      repositoryUrl: row.repository_url === null ? null : String(row.repository_url),
      template: row.template === null ? null : String(row.template),
      status: String(row.status) as Sandbox['status'],
      checkedAt: row.checked_at === null ? null : String(row.checked_at),
      createdAt: String(row.created_at),
    }));
  }

  getSandbox(id: string): Sandbox | null {
    return this.listSandboxes().find((sandbox) => sandbox.id === id) ?? null;
  }

  private migrateE2BSandboxes(): void {
    const row = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sandboxes'").get() as Row;
    if (String(row.sql).includes("'e2b'")) return;
    this.#db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      this.#db.exec(sandboxesTableSql.replace('CREATE TABLE IF NOT EXISTS sandboxes (', 'CREATE TABLE sandboxes_e2b ('));
      this.#db.exec(`INSERT INTO sandboxes_e2b (id, name, kind, cwd, created_at)
        SELECT id, name, kind, cwd, created_at FROM sandboxes`);
      this.#db.exec('DROP TABLE sandboxes');
      this.#db.exec('ALTER TABLE sandboxes_e2b RENAME TO sandboxes');
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON');
    }
    if (this.#db.prepare('PRAGMA foreign_key_check').all().length > 0) {
      throw new Error('E2B sandbox migration violated a foreign key');
    }
  }

  private migrateE2BDefaultCwd(): void {
    const columns = this.#db.prepare('PRAGMA table_info(sandboxes)').all() as Row[];
    const table = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sandboxes'").get() as Row;
    if (!columns.some((column) => column.name === 'cwd' && Number(column.notnull) === 1)
      && !String(table.sql).includes('cwd IS NOT NULL')) return;
    this.#db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      this.#db.exec(sandboxesTableSql.replace('sandboxes (', 'sandboxes_default_cwd ('));
      this.#db.exec(`INSERT INTO sandboxes_default_cwd
        (id, name, kind, cwd, provider_sandbox_id, credential_env_var, domain, credential_ref,
          repository_url, template, status, checked_at, created_at)
        SELECT id, name, kind, cwd, provider_sandbox_id, credential_env_var, domain, credential_ref,
          repository_url, template, status, checked_at, created_at FROM sandboxes`);
      this.#db.exec('DROP TABLE sandboxes');
      this.#db.exec('ALTER TABLE sandboxes_default_cwd RENAME TO sandboxes');
      if (this.#db.prepare('PRAGMA foreign_key_check').all().length > 0) {
        throw new Error('E2B default directory migration violated a foreign key');
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON');
    }
  }

  private migrateE2BSettings(): void {
    const columns = new Set((this.#db.prepare('PRAGMA table_info(sandboxes)').all() as Row[])
      .map((column) => String(column.name)));
    for (const name of ['domain', 'credential_ref', 'repository_url']) {
      if (!columns.has(name)) this.#db.exec(`ALTER TABLE sandboxes ADD COLUMN ${name} TEXT`);
    }
    this.#db.exec('DROP INDEX IF EXISTS sandboxes_provider_id');
  }

  createRequirement(input: CreateRequirementRecord): RequirementWithSession {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare(`INSERT INTO requirements
        (id, title, description, status, provider, model, reasoning_effort, sandbox_id, created_by, parent_requirement_id, source_session_id, created_at, updated_at)
        VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.requirementId, input.title, input.description, input.provider, input.model ?? null, input.reasoningEffort ?? null, input.sandboxId ?? null, input.createdBy ?? 'human',
          input.parentRequirementId ?? null, input.sourceSessionId ?? null, input.now, input.now);
      this.#db.prepare(`INSERT INTO agent_sessions
        (id, requirement_id, provider, state, created_at, updated_at)
        VALUES (?, ?, ?, 'idle', ?, ?)`)
        .run(input.sessionId, input.requirementId, input.provider, input.now, input.now);
      this.upsertSearchDocument({
        kind: 'requirement',
        sourceId: input.requirementId,
        requirementId: input.requirementId,
        title: input.title,
        body: input.description,
        keywords: `${input.requirementId} ${input.sessionId} ${input.provider} ${input.model ?? ''}`,
        updatedAt: input.now,
      });
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    return this.requireBundle(input.requirementId);
  }

  updateRequirement(
    input: UpdateRequirementRecord,
  ): RequirementWithSession {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.getRequirement(input.requirementId);
      if (!current) throw new StoreNotFoundError(`Requirement ${input.requirementId} not found`);
      if (current.status !== 'todo' && current.status !== 'waiting_confirmation') {
        throw new StoreConflictError(`Requirement ${input.requirementId} configuration can only be changed while it is todo or waiting for confirmation`);
      }
      if (current.session.state === 'running') {
        throw new StoreConflictError(`Requirement ${input.requirementId} configuration cannot be changed during an active RD Run`);
      }
      if (current.status === 'waiting_confirmation' && (input.title !== current.title || input.description !== current.description)) {
        throw new StoreConflictError(`Requirement ${input.requirementId} title and description can only be changed while it is todo`);
      }
      if (current.status === 'waiting_confirmation' && input.sandboxId !== current.sandboxId
        && !(current.provider === 'native-agent' && input.provider !== 'native-agent'
          && current.sandboxId && this.getSandbox(current.sandboxId)?.kind === 'e2b'
          && input.sandboxId === null)) {
        throw new StoreConflictError(`Requirement ${input.requirementId} workspace can only be changed while it is todo`);
      }
      this.#db.prepare(`UPDATE requirements
        SET title = ?, description = ?, provider = ?, model = ?, reasoning_effort = ?, sandbox_id = ?, updated_at = ?
        WHERE id = ? AND status IN ('todo', 'waiting_confirmation')`)
        .run(input.title, input.description, input.provider, input.model, input.reasoningEffort, input.sandboxId, input.now, input.requirementId);
      this.#db.prepare(`UPDATE agent_sessions SET provider = ?, native_session_id = ?, updated_at = ? WHERE id = ?`)
        .run(input.provider, input.provider === current.provider ? current.session.nativeSessionId : null,
          input.now, current.session.id);
      const updated = this.requireBundle(input.requirementId);
      this.upsertSearchDocument({
        kind: 'requirement',
        sourceId: updated.id,
        requirementId: updated.id,
        title: updated.title,
        body: updated.description,
        keywords: `${updated.id} ${updated.session.id} ${updated.provider} ${updated.model ?? ''}`,
        updatedAt: updated.updatedAt,
      });
      this.#db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  getRequirement(id: string): RequirementWithSession | null {
    const row = this.#db.prepare(`SELECT
      r.*, s.id AS s_id, s.requirement_id AS s_requirement_id, s.provider AS s_provider,
      s.native_session_id AS s_native_session_id, s.state AS s_state, s.last_error AS s_last_error,
      s.last_consumed_message_sequence AS s_last_consumed_message_sequence,
      s.auto_resume_paused AS s_auto_resume_paused,
      ${pendingMessageCountSql} AS s_pending_message_count,
      ${queuedMessageCountSql} AS s_queued_message_count,
      s.created_at AS s_created_at, s.updated_at AS s_updated_at
      FROM requirements r JOIN agent_sessions s ON s.requirement_id = r.id WHERE r.id = ?`).get(id) as Row | undefined;
    if (!row) return null;
    return { ...requirementFrom(row), session: sessionFrom(row, 's_') };
  }

  listRequirements(): RequirementWithSession[] {
    const rows = this.#db.prepare(`SELECT
      r.*, s.id AS s_id, s.requirement_id AS s_requirement_id, s.provider AS s_provider,
      s.native_session_id AS s_native_session_id, s.state AS s_state, s.last_error AS s_last_error,
      s.last_consumed_message_sequence AS s_last_consumed_message_sequence,
      s.auto_resume_paused AS s_auto_resume_paused,
      ${pendingMessageCountSql} AS s_pending_message_count,
      ${queuedMessageCountSql} AS s_queued_message_count,
      s.created_at AS s_created_at, s.updated_at AS s_updated_at
      FROM requirements r JOIN agent_sessions s ON s.requirement_id = r.id
      WHERE r.status != 'cancelled' ORDER BY r.updated_at DESC`).all() as Row[];
    return rows.map((row) => ({ ...requirementFrom(row), session: sessionFrom(row, 's_') }));
  }

  listChildRequirements(parentRequirementId: string): RequirementWithSession[] {
    const rows = this.#db.prepare(`SELECT
      r.*, s.id AS s_id, s.requirement_id AS s_requirement_id, s.provider AS s_provider,
      s.native_session_id AS s_native_session_id, s.state AS s_state, s.last_error AS s_last_error,
      s.last_consumed_message_sequence AS s_last_consumed_message_sequence,
      s.auto_resume_paused AS s_auto_resume_paused,
      ${pendingMessageCountSql} AS s_pending_message_count,
      ${queuedMessageCountSql} AS s_queued_message_count,
      s.created_at AS s_created_at, s.updated_at AS s_updated_at
      FROM requirements r JOIN agent_sessions s ON s.requirement_id = r.id
      WHERE r.parent_requirement_id = ? ORDER BY r.updated_at DESC`).all(parentRequirementId) as Row[];
    return rows.map((row) => ({ ...requirementFrom(row), session: sessionFrom(row, 's_') }));
  }

  search(query: string, limit = 50): SearchResult[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 200));
    const quickTarget = quickSearchTarget(trimmed);
    if (quickTarget?.kind === 'requirement_prefix') {
      const rows = this.#db.prepare(`SELECT id, title, updated_at
        FROM requirements
        WHERE id >= ? AND id < ? AND status != 'cancelled'
        ORDER BY updated_at DESC LIMIT ?`)
        .all(quickTarget.prefix, `${quickTarget.prefix}\uffff`, safeLimit) as Row[];
      if (rows.length > 0) return rows.map((row): SearchResult => ({
        kind: 'requirement',
        sourceId: String(row.id),
        requirementId: String(row.id),
        title: String(row.title),
        excerpt: String(row.id),
        score: 1,
        fullTextScore: 1,
        vectorScore: 0,
        updatedAt: String(row.updated_at),
      }));
    }
    if (quickTarget?.kind === 'pull_request_url') {
      const rows = this.#db.prepare(`SELECT pr.id, pr.requirement_id, pr.title, pr.url, pr.updated_at
        FROM pull_requests pr
        JOIN requirements r ON r.id = pr.requirement_id
        WHERE pr.repository = ? COLLATE NOCASE AND pr.number = ? AND r.status != 'cancelled'`)
        .all(quickTarget.repository, quickTarget.number) as Row[];
      if (rows.length > 0) return rows.map((row): SearchResult => ({
        kind: 'pull_request',
        sourceId: String(row.id),
        requirementId: String(row.requirement_id),
        title: String(row.title),
        excerpt: String(row.url),
        score: 1,
        fullTextScore: 1,
        vectorScore: 0,
        updatedAt: String(row.updated_at),
      })).slice(0, safeLimit);
    }
    const ftsScores = new Map<string, number>();
    const matchQuery = fullTextQuery(trimmed);
    if (matchQuery && this.#ftsAvailable) {
      const matches = this.#db.prepare(`SELECT document.id, bm25(search_documents_fts, 5.0, 1.0, 2.0) AS rank
        FROM search_documents_fts
        JOIN search_documents document ON document.rowid = search_documents_fts.rowid
        JOIN requirements requirement ON requirement.id = document.requirement_id
        WHERE search_documents_fts MATCH ? AND requirement.status != 'cancelled'`).all(matchQuery) as Row[];
      const strengths = matches.map((row) => Math.max(0, -Number(row.rank)));
      const maximumStrength = strengths.reduce((maximum, strength) => Math.max(maximum, strength), 0);
      matches.forEach((row, index) => {
        const strength = strengths[index] ?? 0;
        ftsScores.set(String(row.id), maximumStrength === 0 ? 0.75 : 0.75 + (strength / maximumStrength) * 0.25);
      });
    }

    const queryEmbedding = createSearchEmbedding(trimmed);
    const rows = this.#db.prepare(`SELECT document.*
      FROM search_documents document
      JOIN requirements requirement ON requirement.id = document.requirement_id
      WHERE requirement.status != 'cancelled'`).all() as Row[];
    const results = rows.flatMap((row): SearchResult[] => {
      const title = String(row.title);
      const body = String(row.body);
      const keywords = String(row.keywords);
      const localScore = localFullTextScore(trimmed, title, body, keywords);
      const fullTextScore = Math.max(localScore, ftsScores.get(String(row.id)) ?? 0);
      const storedEmbedding = row.embedding;
      const vectorScore = storedEmbedding instanceof Uint8Array
        ? Math.max(0, searchEmbeddingSimilarity(queryEmbedding, storedEmbedding))
        : 0;
      if (fullTextScore === 0 && vectorScore < 0.2) return [];
      const score = fullTextScore * 0.7 + vectorScore * 0.3;
      return [{
        kind: String(row.kind) as SearchDocumentKind,
        sourceId: String(row.source_id),
        requirementId: String(row.requirement_id),
        title,
        excerpt: searchExcerpt([title, body].filter(Boolean).join('\n'), trimmed),
        score: Number(score.toFixed(6)),
        fullTextScore: Number(fullTextScore.toFixed(6)),
        vectorScore: Number(vectorScore.toFixed(6)),
        updatedAt: String(row.updated_at),
      }];
    }).sort((left, right) => right.score - left.score || right.updatedAt.localeCompare(left.updatedAt));

    const counts = new Map<string, number>();
    return results.filter((result) => {
      const key = `${result.requirementId}:${result.kind}`;
      const count = counts.get(key) ?? 0;
      if (count >= 2) return false;
      counts.set(key, count + 1);
      return true;
    }).slice(0, safeLimit);
  }

  listSessions(): AgentSession[] {
    return (this.#db.prepare(`SELECT s.*,
      ${pendingMessageCountSql} AS pending_message_count,
      ${queuedMessageCountSql} AS queued_message_count
      FROM agent_sessions s JOIN requirements r ON r.id = s.requirement_id
      ORDER BY s.updated_at DESC`).all() as Row[]).map((row) => sessionFrom(row));
  }

  listRuns(requirementId?: string): AgentRun[] {
    const rows = requirementId
      ? this.#db.prepare('SELECT * FROM agent_runs WHERE requirement_id = ? ORDER BY started_at DESC, rowid DESC').all(requirementId)
      : this.#db.prepare('SELECT * FROM agent_runs ORDER BY started_at DESC, rowid DESC').all();
    return (rows as Row[]).map(runFrom);
  }

  saveRunUsage(runId: string, usage: RunUsage): void {
    this.#db.prepare(`INSERT INTO agent_run_usage (run_id, tokens_json, snapshot_json)
      VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET
      tokens_json = excluded.tokens_json, snapshot_json = excluded.snapshot_json`)
      .run(runId, JSON.stringify(usage.tokens), usage.snapshot ? JSON.stringify(usage.snapshot) : null);
  }

  previousUsageSnapshot(runId: string, nativeSessionId: string): RunUsage['snapshot'] {
    // Never skip an intervening Run without counters. Its spend would leak into the next Run.
    const row = this.#db.prepare(`SELECT prev.native_session_id, u.snapshot_json FROM agent_runs current
      JOIN agent_runs prev ON prev.rowid = (
        SELECT MAX(r.rowid) FROM agent_runs r WHERE r.session_id = current.session_id AND r.rowid < current.rowid
      ) AND prev.provider = current.provider
      LEFT JOIN agent_run_usage u ON u.run_id = prev.id WHERE current.id = ?`).get(runId);
    return row?.native_session_id === nativeSessionId && typeof row.snapshot_json === 'string'
      ? JSON.parse(row.snapshot_json) : null;
  }

  listUsageRecords(since: string, until: string, provider?: UsageProvider): UsageRecord[] {
    const rows = this.#db.prepare(`SELECT r.requirement_id, CASE WHEN q.status <> 'cancelled' THEN q.title END AS title,
      r.role, r.provider, r.started_at, u.tokens_json
      FROM agent_runs r JOIN requirements q ON q.id = r.requirement_id
      LEFT JOIN agent_run_usage u ON u.run_id = r.id
      WHERE r.started_at >= ? AND r.started_at < ? AND r.provider IN ('codex', 'claude-code')
        AND (? IS NULL OR r.provider = ?)`).all(since, until, provider ?? null, provider ?? null);
    return rows.map((row) => ({
      requirementId: String(row.requirement_id), title: row.title === null ? null : String(row.title),
      role: String(row.role) as UsageRecord['role'], provider: String(row.provider) as UsageProvider,
      startedAt: String(row.started_at), tokens: row.tokens_json ? JSON.parse(String(row.tokens_json)) : [],
    }));
  }

  getRun(id: string): AgentRun | null {
    const row = this.#db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id) as Row | undefined;
    return row ? runFrom(row) : null;
  }

  listAgentTrace(runId: string): AgentTraceEvent[] {
    return agentTracesFromEventRows(this.#db.prepare(`SELECT * FROM manager_events
      WHERE run_id = ? AND type = 'run.trace.appended' ORDER BY id ASC`).all(runId) as Row[]);
  }

  listRequirementAgentTrace(requirementId: string): AgentTraceEvent[] {
    return agentTracesFromEventRows(this.#db.prepare(`SELECT * FROM manager_events
      WHERE requirement_id = ? AND session_id IS NOT NULL AND type = 'run.trace.appended'
      ORDER BY id ASC`).all(requirementId) as Row[]);
  }

  createMessageAttachment(input: CreateMessageAttachmentRecord): MessageAttachment {
    this.requireBundle(input.requirementId);
    this.#db.prepare(`INSERT INTO message_attachments
      (id, requirement_id, message_id, file_name, kind, media_type, byte_size, local_path, created_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`).run(
      input.id,
      input.requirementId,
      input.fileName,
      input.kind,
      input.mediaType,
      input.byteSize,
      input.localPath,
      input.now,
    );
    return attachmentFrom(this.#db.prepare('SELECT * FROM message_attachments WHERE id = ?').get(input.id) as Row);
  }

  getMessageAttachment(id: string): MessageAttachment | null {
    const row = this.#db.prepare('SELECT * FROM message_attachments WHERE id = ?').get(id) as Row | undefined;
    return row ? attachmentFrom(row) : null;
  }

  appendMessage(input: AppendMessageRecord): RequirementMessage {
    const body = input.body.trim();
    const attachmentIds = input.attachmentIds ?? [];
    if (!body && attachmentIds.length === 0) throw new TypeError('Message body or attachment is required');
    if (attachmentIds.length > 6) throw new TypeError('A message can contain at most 6 attachments');
    if (new Set(attachmentIds).size !== attachmentIds.length) throw new TypeError('attachmentIds must be unique');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      for (const attachment of input.newAttachments ?? []) {
        if (attachment.requirementId !== input.requirementId || !attachmentIds.includes(attachment.id)) {
          throw new TypeError('New attachments must belong to and be bound to this message');
        }
        this.createMessageAttachment(attachment);
      }
      for (const attachmentId of attachmentIds) {
        const attachment = this.#db.prepare(`SELECT requirement_id, message_id FROM message_attachments
          WHERE id = ?`).get(attachmentId) as Row | undefined;
        if (!attachment) throw new StoreNotFoundError(`Attachment ${attachmentId} not found`);
        if (String(attachment.requirement_id) !== input.requirementId) {
          throw new StoreConflictError(`Attachment ${attachmentId} belongs to another requirement`);
        }
        if (attachment.message_id !== null) throw new StoreConflictError(`Attachment ${attachmentId} is already attached`);
      }
      const next = this.#db.prepare(`SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence
        FROM requirement_messages WHERE requirement_id = ?`).get(input.requirementId) as Row;
      this.#db.prepare(`INSERT INTO requirement_messages
        (id, requirement_id, session_id, run_id, source_requirement_id, author, body, sequence, deliver_to_rd, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.id, input.requirementId, input.sessionId, input.runId ?? null, input.sourceRequirementId ?? null, input.author,
          body, Number(next.sequence), (input.deliverToRd ?? (input.author === 'human' || input.author === 'reviewer')) ? 1 : 0, input.now);
      this.upsertSearchDocument({
        kind: 'message',
        sourceId: input.id,
        requirementId: input.requirementId,
        title: `Message ${Number(next.sequence)} (${input.author})`,
        body,
        keywords: `${input.id} ${input.requirementId} ${input.sessionId} ${input.sourceRequirementId ?? ''} ${input.author}`,
        updatedAt: input.now,
      });
      for (const attachmentId of attachmentIds) {
        this.#db.prepare('UPDATE message_attachments SET message_id = ? WHERE id = ?').run(input.id, attachmentId);
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    const row = this.#db.prepare('SELECT * FROM requirement_messages WHERE id = ?').get(input.id) as Row;
    return messageFrom(row, this.listMessageAttachments(input.id));
  }

  appendAgentTriggerMessage(input: AppendAgentTriggerMessageRecord): RequirementMessage | null {
    const body = input.body.trim();
    if (!body) throw new TypeError('Message body cannot be empty');
    if (!input.triggerId.trim()) throw new TypeError('triggerId is required');
    if (!input.idempotencyKey.trim()) throw new TypeError('idempotencyKey is required');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const receipt = this.#db.prepare(`INSERT INTO agent_trigger_receipts
        (trigger_id, idempotency_key, requirement_id, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(trigger_id, idempotency_key) DO NOTHING`)
        .run(input.triggerId, input.idempotencyKey, input.requirementId, input.now);
      if (receipt.changes === 0) {
        this.#db.exec('COMMIT');
        return null;
      }
      const next = this.#db.prepare(`SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence
        FROM requirement_messages WHERE requirement_id = ?`).get(input.requirementId) as Row;
      this.#db.prepare(`INSERT INTO requirement_messages
        (id, requirement_id, session_id, run_id, author, body, sequence, deliver_to_rd, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.id, input.requirementId, input.sessionId, input.runId ?? null, input.author,
          body, Number(next.sequence), input.deliverToRd ? 1 : 0, input.now);
      this.upsertSearchDocument({
        kind: 'message',
        sourceId: input.id,
        requirementId: input.requirementId,
        title: `Message ${Number(next.sequence)} (${input.author})`,
        body,
        keywords: `${input.id} ${input.requirementId} ${input.sessionId} ${input.author}`,
        updatedAt: input.now,
      });
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    const row = this.#db.prepare('SELECT * FROM requirement_messages WHERE id = ?').get(input.id) as Row;
    return messageFrom(row);
  }

  appendExternalMessage(input: AppendExternalMessageRecord): RequirementMessage | null {
    return this.appendAgentTriggerMessage({
      ...input,
      triggerId: 'github.pull-request',
      idempotencyKey: input.sourceKey,
    });
  }

  listMessages(requirementId: string): RequirementMessage[] {
    if (!this.getRequirement(requirementId)) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
    return this.messagesFromRows(this.#db.prepare(`SELECT * FROM requirement_messages
      WHERE requirement_id = ? ORDER BY sequence ASC`).all(requirementId) as Row[]);
  }

  listMessagePage(requirementId: string, limit: number, beforeSequence?: number, afterSequence?: number): {
    items: RequirementMessage[];
    hasMore: boolean;
  } {
    if (!this.getRequirement(requirementId)) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
    const descending = afterSequence === undefined;
    const rows = (beforeSequence !== undefined
      ? this.#db.prepare(`SELECT * FROM requirement_messages
        WHERE requirement_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`)
        .all(requirementId, beforeSequence, limit + 1)
      : afterSequence !== undefined
        ? this.#db.prepare(`SELECT * FROM requirement_messages
          WHERE requirement_id = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?`)
          .all(requirementId, afterSequence, limit + 1)
        : this.#db.prepare(`SELECT * FROM requirement_messages
          WHERE requirement_id = ? ORDER BY sequence DESC LIMIT ?`)
          .all(requirementId, limit + 1)) as Row[];
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    return { items: this.messagesFromRows(descending ? page.reverse() : page), hasMore };
  }

  listRecentConversationMessages(requirementId: string, limit: number): Array<{
    author: RequirementMessage['author']; body: string; runId: string | null;
  }> {
    if (!this.getRequirement(requirementId)) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
    const rows = this.#db.prepare(`SELECT author, body, run_id FROM requirement_messages
      WHERE requirement_id = ?
      ORDER BY sequence DESC LIMIT ?`).all(requirementId, limit) as Row[];
    return rows.reverse().map((row) => ({
      author: String(row.author) as RequirementMessage['author'],
      body: String(row.body),
      runId: row.run_id === null ? null : String(row.run_id),
    }));
  }

  listPendingRdMessages(requirementId: string, afterSequence = 0): RequirementMessage[] {
    const bundle = this.requireBundle(requirementId);
    return this.messagesFromRows(this.#db.prepare(`SELECT * FROM requirement_messages
      WHERE requirement_id = ? AND deliver_to_rd = 1 AND sequence > ? ORDER BY sequence ASC`)
      .all(requirementId, Math.max(afterSequence, bundle.session.lastConsumedMessageSequence)) as Row[]);
  }

  createAgentTimer(input: CreateAgentTimerRecord): AgentTimer {
    this.requireBundle(input.requirementId);
    const description = input.description.trim();
    if (!description || description.length > 500) {
      throw new TypeError('description must contain from 1 to 500 characters');
    }
    if (!Number.isInteger(input.intervalSeconds) || input.intervalSeconds <= 0) {
      throw new TypeError('intervalSeconds must be a positive integer');
    }
    this.#db.prepare(`INSERT INTO agent_timers
      (id, requirement_id, description, message_author, schedule, interval_seconds, status, next_fire_at, last_fired_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?)`).run(
      input.id,
      input.requirementId,
      description,
      input.messageAuthor ?? 'system',
      input.schedule,
      input.intervalSeconds,
      input.nextFireAt,
      input.now,
      input.now,
    );
    return this.requireAgentTimer(input.id);
  }

  getAgentTimer(id: string): AgentTimer | null {
    const row = this.#db.prepare('SELECT * FROM agent_timers WHERE id = ?').get(id) as Row | undefined;
    return row ? agentTimerFrom(row) : null;
  }

  listAgentTimers(requirementId?: string): AgentTimer[] {
    const rows = requirementId
      ? this.#db.prepare(`SELECT * FROM agent_timers
        WHERE requirement_id = ? ORDER BY created_at DESC, id DESC`).all(requirementId)
      : this.#db.prepare(`SELECT * FROM agent_timers
        ORDER BY CASE WHEN next_fire_at IS NULL THEN 1 ELSE 0 END, next_fire_at ASC, id ASC`).all();
    return (rows as Row[]).map(agentTimerFrom);
  }

  completeAgentTimerOccurrence(input: CompleteAgentTimerOccurrenceRecord): AgentTimer | null {
    const status = input.nextFireAt ? 'active' : 'completed';
    const result = this.#db.prepare(`UPDATE agent_timers
      SET status = ?, next_fire_at = ?, last_fired_at = ?, updated_at = ?
      WHERE id = ? AND status = 'active' AND next_fire_at = ?`).run(
      status,
      input.nextFireAt ?? null,
      input.now,
      input.now,
      input.id,
      input.expectedNextFireAt,
    );
    return result.changes === 0 ? null : this.requireAgentTimer(input.id);
  }

  cancelAgentTimer(id: string, now: string): AgentTimer {
    const existing = this.getAgentTimer(id);
    if (!existing) throw new StoreNotFoundError(`Agent Timer ${id} not found`);
    const result = this.#db.prepare(`UPDATE agent_timers
      SET status = 'cancelled', next_fire_at = NULL, updated_at = ? WHERE id = ? AND status = 'active'`)
      .run(now, id);
    if (result.changes === 0) throw new StoreConflictError(`Agent Timer ${id} is already ${existing.status}`);
    return this.requireAgentTimer(id);
  }

  upsertPullRequest(input: UpsertPullRequestRecord): PullRequest {
    input = { ...input, repository: normalizeRepositoryKey(input.repository) };
    this.requireBundle(input.requirementId);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      // Normalize a legacy mixed-case key in place, retaining its ID and references.
      const matches = this.#db.prepare('SELECT id FROM pull_requests WHERE lower(repository) = ? AND number = ?')
        .all(input.repository, input.number);
      if (matches.length > 1) {
        throw new StoreConflictError(`Multiple tracked PRs match ${input.repository}#${input.number}; resolve existing duplicates before updating`);
      }
      if (matches[0]) {
        this.#db.prepare('UPDATE pull_requests SET repository = ? WHERE id = ?')
          .run(input.repository, matches[0].id!);
      }
      this.#db.prepare(`INSERT INTO pull_requests
        (id, requirement_id, repository, number, url, title, base_branch, head_branch, head_sha, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(repository, number) DO UPDATE SET
          requirement_id = excluded.requirement_id, url = excluded.url, title = excluded.title,
          base_branch = excluded.base_branch, head_branch = excluded.head_branch,
          head_sha = excluded.head_sha, status = excluded.status, updated_at = excluded.updated_at`)
        .run(input.id, input.requirementId, input.repository, input.number, input.url, input.title,
          input.baseBranch, input.headBranch, input.headSha, input.status, input.now, input.now);
      const row = this.#db.prepare('SELECT * FROM pull_requests WHERE repository = ? AND number = ?')
        .get(input.repository, input.number) as Row;
      const pullRequest = pullRequestFrom(row);
      this.upsertSearchDocument({
        kind: 'pull_request',
        sourceId: pullRequest.id,
        requirementId: pullRequest.requirementId,
        title: pullRequest.title,
        body: `${pullRequest.repository} #${pullRequest.number}\n${pullRequest.headBranch} → ${pullRequest.baseBranch}`,
        keywords: `${pullRequest.id} ${pullRequest.url} ${pullRequest.repository} ${pullRequest.number} ${pullRequest.headBranch} ${pullRequest.baseBranch}`,
        updatedAt: pullRequest.updatedAt,
      });
      this.#db.exec('COMMIT');
      return pullRequest;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  getPullRequest(id: string): PullRequest | null {
    const row = this.#db.prepare('SELECT * FROM pull_requests WHERE id = ?').get(id) as Row | undefined;
    return row ? pullRequestFrom(row) : null;
  }

  listPullRequests(requirementId?: string): PullRequest[] {
    const rows = requirementId
      ? this.#db.prepare('SELECT * FROM pull_requests WHERE requirement_id = ? ORDER BY updated_at DESC').all(requirementId)
      : this.#db.prepare('SELECT * FROM pull_requests ORDER BY updated_at DESC').all();
    return (rows as Row[]).map(pullRequestFrom);
  }

  deletePullRequest(id: string): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.#db.prepare('DELETE FROM pull_requests WHERE id = ?').run(id);
      if (result.changes === 0) throw new StoreNotFoundError(`Pull Request ${id} not found`);
      this.#db.prepare("DELETE FROM search_documents WHERE kind = 'pull_request' AND source_id = ?").run(id);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  ensurePullRequestObservation(pullRequestId: string, now: string): { observation: PullRequestObservation; created: boolean } {
    const result = this.#db.prepare(`INSERT INTO pull_request_observations
      (pull_request_id, initialized_at, check_states_json, updated_at) VALUES (?, ?, '{}', ?)
      ON CONFLICT(pull_request_id) DO NOTHING`).run(pullRequestId, now, now);
    const row = this.#db.prepare('SELECT * FROM pull_request_observations WHERE pull_request_id = ?')
      .get(pullRequestId) as Row | undefined;
    if (!row) throw new StoreNotFoundError(`Pull request ${pullRequestId} not found`);
    return { observation: pullRequestObservationFrom(row), created: result.changes > 0 };
  }

  updatePullRequestObservation(observation: PullRequestObservation): PullRequestObservation {
    const result = this.#db.prepare(`UPDATE pull_request_observations
      SET observed_status = ?, initialized_at = ?, check_states_json = ?, updated_at = ? WHERE pull_request_id = ?`)
      .run(observation.observedStatus, observation.initializedAt, JSON.stringify(observation.checkStates),
        observation.updatedAt, observation.pullRequestId);
    if (result.changes === 0) throw new StoreNotFoundError(`Pull request observation ${observation.pullRequestId} not found`);
    const row = this.#db.prepare('SELECT * FROM pull_request_observations WHERE pull_request_id = ?')
      .get(observation.pullRequestId) as Row;
    return pullRequestObservationFrom(row);
  }

  updatePullRequestCheckStates(
    pullRequestId: string,
    checkStates: Record<string, string>,
    now: string,
  ): PullRequestObservation {
    const result = this.#db.prepare(`UPDATE pull_request_observations
      SET check_states_json = ?, updated_at = ? WHERE pull_request_id = ?`)
      .run(JSON.stringify(checkStates), now, pullRequestId);
    if (result.changes === 0) throw new StoreNotFoundError(`Pull request observation ${pullRequestId} not found`);
    const row = this.#db.prepare('SELECT * FROM pull_request_observations WHERE pull_request_id = ?')
      .get(pullRequestId) as Row;
    return pullRequestObservationFrom(row);
  }

  beginReviewRequest(input: BeginReviewRequestRecord): { pullRequest: PullRequest; reviewRequest: ReviewRequest; run: AgentRun } {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const pullRequest = this.getPullRequest(input.pullRequestId);
      if (!pullRequest) throw new StoreNotFoundError(`Pull request ${input.pullRequestId} not found`);
      if (pullRequest.status !== 'open') throw new StoreConflictError(`Pull request ${input.pullRequestId} is ${pullRequest.status}`);
      this.#db.prepare(`INSERT INTO agent_runs
        (id, requirement_id, session_id, role, provider, model, reasoning_effort, status, task_summary, started_at)
        VALUES (?, ?, NULL, 'reviewer', ?, ?, ?, 'running', ?, ?)`)
        .run(input.runId, input.requirementId, input.provider, input.model ?? null, input.reasoningEffort ?? null, input.taskSummary, input.now);
      this.#db.prepare(`INSERT INTO review_requests
        (id, pull_request_id, run_id, provider, model, reasoning_effort, target_head_sha, status, requested_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'running', 'human', ?)`)
        .run(input.id, input.pullRequestId, input.runId, input.provider, input.model ?? null, input.reasoningEffort ?? null, input.targetHeadSha, input.now);
      this.#db.exec('COMMIT');
      return {
        pullRequest,
        reviewRequest: this.requireReviewRequest(input.id),
        run: this.requireRun(input.runId),
      };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      if (error instanceof Error && (error.message.includes('one_active_review_per_pull_request')
        || error.message.includes('review_requests.pull_request_id'))) {
        throw new StoreConflictError(`Pull request ${input.pullRequestId} already has an active review`);
      }
      throw error;
    }
  }

  finishReviewRequest(id: string, outcome: RunOutcome, now: string): ReviewRequest {
    const review = this.requireReviewRequest(id);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.updateRun(review.runId, outcome, now);
      this.#db.prepare(`UPDATE review_requests SET status = ?, error = ?, finished_at = ?
        WHERE id = ? AND status = 'running'`)
        .run(outcome.status === 'timed_out' ? 'failed' : outcome.status, outcome.error, now, id);
      this.#db.exec('COMMIT');
      return this.requireReviewRequest(id);
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  listReviewRequests(pullRequestId?: string): ReviewRequest[] {
    const rows = pullRequestId
      ? this.#db.prepare('SELECT * FROM review_requests WHERE pull_request_id = ? ORDER BY created_at DESC').all(pullRequestId)
      : this.#db.prepare('SELECT * FROM review_requests ORDER BY created_at DESC').all();
    return (rows as Row[]).map(reviewRequestFrom);
  }

  beginRun(input: BeginRunRecord): { requirement: Requirement; session: AgentSession; run: AgentRun } {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const bundle = this.requireBundle(input.requirementId);
      if (bundle.status === 'done' || bundle.status === 'cancelled') {
        throw new StoreConflictError(`Requirement ${input.requirementId} is already ${bundle.status}`);
      }

      if (input.role === 'rd') {
        if (bundle.session.state === 'running') {
          throw new StoreConflictError(`Session ${bundle.session.id} already has an active run`);
        }
        this.#db.prepare("UPDATE requirements SET status = 'doing', updated_at = ? WHERE id = ?")
          .run(input.now, input.requirementId);
        this.#db.prepare("UPDATE agent_sessions SET state = 'running', last_error = NULL, auto_resume_paused = 0, updated_at = ? WHERE id = ?")
          .run(input.now, bundle.session.id);
      }

      this.#db.prepare(`INSERT INTO agent_runs
        (id, requirement_id, session_id, role, provider, model, reasoning_effort, status, task_summary, input_from_sequence, input_to_sequence, started_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`)
        .run(
          input.runId,
          input.requirementId,
          input.role === 'rd' ? bundle.session.id : null,
          input.role,
          input.provider,
          input.model ?? null,
          input.reasoningEffort ?? null,
          input.taskSummary,
          input.inputFromSequence ?? null,
          input.inputToSequence ?? null,
          input.now,
        );
      this.#db.exec('COMMIT');
      const current = this.requireBundle(input.requirementId);
      return { requirement: current, session: current.session, run: this.requireRun(input.runId) };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      if (error instanceof Error && error.message.includes('one_active_')) {
        throw new StoreConflictError('This Agent session already has an incompatible active run');
      }
      throw error;
    }
  }

  pauseRdAutoResume(requirementId: string, now: string): void {
    const result = this.#db.prepare(`UPDATE agent_sessions SET auto_resume_paused = 1, updated_at = ?
      WHERE requirement_id = ? AND state = 'running'`).run(now, requirementId);
    if (result.changes === 0) throw new StoreConflictError(`Requirement ${requirementId} does not have a running RD Run`);
  }

  finishRdRun(runId: string, outcome: RunOutcome, now: string, pauseOnCancel = false): RequirementWithSession {
    const run = this.requireRun(runId);
    if (run.role !== 'rd' || !run.sessionId) throw new StoreConflictError(`${runId} is not an RD run`);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.updateRun(runId, outcome, now);
      if (outcome.status === 'succeeded') {
        this.#db.prepare("UPDATE requirements SET status = 'waiting_confirmation', updated_at = ? WHERE id = ?")
          .run(now, run.requirementId);
        this.#db.prepare(`UPDATE agent_sessions SET state = 'waiting_human', last_error = NULL,
          native_session_id = COALESCE(?, native_session_id),
          last_consumed_message_sequence = MAX(last_consumed_message_sequence, COALESCE(?, last_consumed_message_sequence)),
          updated_at = ? WHERE id = ?`)
          .run(outcome.nativeSessionId, run.inputToSequence, now, run.sessionId);
      } else if (outcome.status === 'cancelled') {
        const hasNewMessages = !pauseOnCancel && this.#db.prepare(`SELECT 1 FROM requirement_messages
          WHERE requirement_id = ? AND deliver_to_rd = 1 AND sequence > COALESCE(?, 0)
            AND sequence > (SELECT last_consumed_message_sequence FROM agent_sessions WHERE id = ?)
          LIMIT 1`)
          .get(run.requirementId, run.inputToSequence, run.sessionId) !== undefined;
        this.#db.prepare("UPDATE agent_sessions SET state = 'waiting_human', last_error = NULL, native_session_id = COALESCE(?, native_session_id), updated_at = ? WHERE id = ?")
          .run(outcome.nativeSessionId, now, run.sessionId);
        this.#db.prepare('UPDATE requirements SET status = ?, updated_at = ? WHERE id = ?')
          .run(hasNewMessages ? 'doing' : 'waiting_confirmation', now, run.requirementId);
      } else {
        this.#db.prepare("UPDATE agent_sessions SET state = 'failed', last_error = ?, native_session_id = COALESCE(?, native_session_id), updated_at = ? WHERE id = ?")
          .run(outcome.error ?? `Run ${outcome.status}`, outcome.nativeSessionId, now, run.sessionId);
        this.#db.prepare("UPDATE requirements SET status = 'waiting_confirmation', updated_at = ? WHERE id = ?")
          .run(now, run.requirementId);
      }
      this.#db.exec('COMMIT');
      return this.requireBundle(run.requirementId);
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  finishReviewRun(runId: string, outcome: RunOutcome, now: string): AgentRun {
    const run = this.requireRun(runId);
    if (run.role !== 'reviewer') throw new StoreConflictError(`${runId} is not a reviewer run`);
    this.updateRun(runId, outcome, now);
    return this.requireRun(runId);
  }

  setNativeSessionId(sessionId: string, nativeSessionId: string, now: string): void {
    const result = this.#db.prepare('UPDATE agent_sessions SET native_session_id = ?, updated_at = ? WHERE id = ?')
      .run(nativeSessionId, now, sessionId);
    if (result.changes === 0) throw new StoreNotFoundError(`Session ${sessionId} not found`);
  }

  moveSession(requirementId: string, state: SessionState, now: string, lastError: string | null = null): AgentSession {
    const result = this.#db.prepare('UPDATE agent_sessions SET state = ?, last_error = ?, updated_at = ? WHERE requirement_id = ?')
      .run(state, lastError, now, requirementId);
    if (result.changes === 0) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
    return this.requireBundle(requirementId).session;
  }

  transitionRequirement(requirementId: string, expected: RequirementStatus[], next: RequirementStatus, now: string): RequirementWithSession {
    if (expected.length === 0) throw new StoreConflictError('At least one expected status is required');
    const placeholders = expected.map(() => '?').join(', ');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.#db.prepare(`UPDATE requirements SET status = ?, updated_at = ?, completed_at = ?
        WHERE id = ? AND status IN (${placeholders})`)
        .run(next, now, next === 'done' ? now : null, requirementId, ...expected);
      if (result.changes === 0) {
        if (!this.getRequirement(requirementId)) throw new StoreNotFoundError(`Requirement ${requirementId} not found`);
        throw new StoreConflictError(`Requirement ${requirementId} cannot transition to ${next}`);
      }
      if (next === 'done' || next === 'cancelled') {
        this.#db.prepare("UPDATE agent_sessions SET state = 'completed', last_error = NULL, auto_resume_paused = 0, updated_at = ? WHERE requirement_id = ?")
          .run(now, requirementId);
        this.#db.prepare(`UPDATE agent_timers
          SET status = 'cancelled', next_fire_at = NULL, updated_at = ?
          WHERE requirement_id = ? AND status = 'active'`)
          .run(now, requirementId);
      }
      this.#db.exec('COMMIT');
      return this.requireBundle(requirementId);
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  purgeExpiredRequirements(input: PurgeExpiredRequirementsRecord): PurgeExpiredRequirementsResult {
    const expiredPredicate = `
      ((requirement.status = 'cancelled' AND requirement.updated_at <= ?)
        OR (requirement.status = 'done' AND requirement.updated_at <= ?))
      AND NOT EXISTS (
        SELECT 1 FROM agent_runs active_run
        WHERE active_run.requirement_id = requirement.id AND active_run.status = 'running'
      )`;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.#db.prepare(`SELECT requirement.id, requirement.status
        FROM requirements requirement WHERE ${expiredPredicate}
        ORDER BY requirement.updated_at ASC, requirement.id ASC`)
        .all(input.cancelledBefore, input.doneBefore) as Row[];
      const requirements = rows.map((row) => ({
        id: String(row.id),
        status: String(row.status) as Extract<RequirementStatus, 'cancelled' | 'done'>,
      }));
      if (requirements.length === 0) {
        this.#db.exec('COMMIT');
        return { requirements };
      }

      this.#db.prepare(`INSERT OR IGNORE INTO pending_attachment_deletions (local_path, created_at)
        SELECT attachment.local_path, ?
        FROM message_attachments attachment
        JOIN requirements requirement ON requirement.id = attachment.requirement_id
        WHERE ${expiredPredicate}`)
        .run(input.now, input.cancelledBefore, input.doneBefore);

      this.#db.prepare(`UPDATE requirements SET source_session_id = NULL
        WHERE source_session_id IN (
          SELECT session.id
          FROM agent_sessions session
          JOIN requirements requirement ON requirement.id = session.requirement_id
          WHERE ${expiredPredicate}
        )`).run(input.cancelledBefore, input.doneBefore);
      this.#db.prepare(`DELETE FROM requirements WHERE id IN (
        SELECT requirement.id FROM requirements requirement WHERE ${expiredPredicate}
      )`)
        .run(input.cancelledBefore, input.doneBefore);
      this.#db.exec('COMMIT');
      return { requirements };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  purgeExpiredAttachments(input: PurgeExpiredAttachmentsRecord): PurgeExpiredAttachmentsResult {
    // Keep files available while either an RD or Reviewer Run may still be using them.
    const expiredPredicate = `attachment.created_at <= ? AND NOT EXISTS (
      SELECT 1 FROM agent_runs active_run
      WHERE active_run.requirement_id = attachment.requirement_id AND active_run.status = 'running'
    )`;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.#db.prepare(`SELECT DISTINCT attachment.requirement_id
        FROM message_attachments attachment WHERE ${expiredPredicate}`)
        .all(input.createdBefore) as Row[];
      this.#db.prepare(`INSERT OR IGNORE INTO pending_attachment_deletions (local_path, created_at)
        SELECT attachment.local_path, ? FROM message_attachments attachment WHERE ${expiredPredicate}`)
        .run(input.now, input.createdBefore);
      const result = this.#db.prepare(`DELETE FROM message_attachments WHERE id IN (
        SELECT attachment.id FROM message_attachments attachment WHERE ${expiredPredicate}
      )`).run(input.createdBefore);
      this.#db.exec('COMMIT');
      return { attachmentCount: Number(result.changes), requirementIds: rows.map((row) => String(row.requirement_id)) };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  listPendingAttachmentDeletions(): string[] {
    return (this.#db.prepare(`SELECT local_path FROM pending_attachment_deletions
      ORDER BY created_at ASC, local_path ASC`).all() as Row[]).map((row) => String(row.local_path));
  }

  completePendingAttachmentDeletion(localPath: string): void {
    this.#db.prepare('DELETE FROM pending_attachment_deletions WHERE local_path = ?').run(localPath);
  }

  appendEvent(input: AppendEventRecord): ManagerEvent {
    const result = this.#db.prepare(`INSERT INTO manager_events
      (type, requirement_id, session_id, run_id, payload_json, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO NOTHING`)
      .run(
        input.type,
        input.requirementId ?? null,
        input.sessionId ?? null,
        input.runId ?? null,
        JSON.stringify(input.payload ?? {}),
        input.idempotencyKey ?? null,
        input.now,
      );
    if (result.changes === 0 && input.idempotencyKey) {
      const row = this.#db.prepare('SELECT * FROM manager_events WHERE idempotency_key = ?').get(input.idempotencyKey) as Row;
      return eventFrom(row);
    }
    const row = this.#db.prepare('SELECT * FROM manager_events WHERE id = ?').get(result.lastInsertRowid) as Row;
    return eventFrom(row);
  }

  listEvents(afterId: number, limit = 200): ManagerEvent[] {
    const safeLimit = Math.max(1, Math.min(limit, 1_000));
    return (this.#db.prepare('SELECT * FROM manager_events WHERE id > ? ORDER BY id ASC LIMIT ?').all(afterId, safeLimit) as Row[])
      .map(eventFrom);
  }

  reconcileInterruptedRuns(now: string): { runIds: string[]; requirementIds: string[] } {
    const active = this.#db.prepare("SELECT id, requirement_id, role FROM agent_runs WHERE status = 'running'").all() as Row[];
    if (active.length === 0) return { runIds: [], requirementIds: [] };
    const runIds = active.map((row) => String(row.id));
    const requirementIds = [...new Set(active.map((row) => String(row.requirement_id)))];
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare(`UPDATE agent_runs SET status = 'failed', exit_code = NULL,
        error = 'Agent Manager restarted before this Run completed', finished_at = ?
        WHERE status = 'running'`).run(now);
      this.#db.prepare(`UPDATE review_requests SET status = 'failed',
        error = 'Agent Manager restarted before this Review completed', finished_at = ?
        WHERE status = 'running'`).run(now);
      const rdRequirementIds = [...new Set(active
        .filter((row) => String(row.role) === 'rd')
        .map((row) => String(row.requirement_id)))];
      for (const requirementId of rdRequirementIds) {
        this.#db.prepare(`UPDATE agent_sessions SET state = 'failed',
          last_error = 'Agent Manager restarted before the active Run completed', updated_at = ?
          WHERE requirement_id = ?`).run(now, requirementId);
        this.#db.prepare("UPDATE requirements SET status = 'waiting_confirmation', updated_at = ? WHERE id = ? AND status NOT IN ('done', 'cancelled')")
          .run(now, requirementId);
      }
      this.#db.exec('COMMIT');
      return { runIds, requirementIds };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  private requireBundle(id: string): RequirementWithSession {
    const bundle = this.getRequirement(id);
    if (!bundle) throw new StoreNotFoundError(`Requirement ${id} not found`);
    return bundle;
  }

  private listMessageAttachments(messageId: string): MessageAttachment[] {
    return (this.#db.prepare(`SELECT * FROM message_attachments
      WHERE message_id = ? ORDER BY created_at ASC, id ASC`).all(messageId) as Row[]).map(attachmentFrom);
  }

  private messagesFromRows(rows: Row[]): RequirementMessage[] {
    if (rows.length === 0) return [];
    const attachmentsByMessage = new Map<string, MessageAttachment[]>();
    for (let start = 0; start < rows.length; start += 500) {
      const ids = rows.slice(start, start + 500).map((row) => String(row.id));
      const attachments = this.#db.prepare(`SELECT * FROM message_attachments
        WHERE message_id IN (${ids.map(() => '?').join(', ')}) ORDER BY created_at ASC, id ASC`)
        .all(...ids) as Row[];
      for (const row of attachments) {
        const messageId = String(row.message_id);
        const current = attachmentsByMessage.get(messageId) ?? [];
        current.push(attachmentFrom(row));
        attachmentsByMessage.set(messageId, current);
      }
    }
    return rows.map((row) => messageFrom(row, attachmentsByMessage.get(String(row.id)) ?? []));
  }

  private requireRun(id: string): AgentRun {
    const row = this.#db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new StoreNotFoundError(`Run ${id} not found`);
    return runFrom(row);
  }

  extendRunInputToSequence(runId: string, sequence: number): void {
    const result = this.#db.prepare(`UPDATE agent_runs SET input_to_sequence = MAX(COALESCE(input_to_sequence, 0), ?)
      WHERE id = ? AND role = 'rd' AND status = 'running'`).run(sequence, runId);
    if (result.changes === 0) throw new StoreConflictError(`RD Run ${runId} is not running`);
  }

  private requireReviewRequest(id: string): ReviewRequest {
    const row = this.#db.prepare('SELECT * FROM review_requests WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new StoreNotFoundError(`Review request ${id} not found`);
    return reviewRequestFrom(row);
  }

  private requireAgentTimer(id: string): AgentTimer {
    const value = this.getAgentTimer(id);
    if (!value) throw new StoreNotFoundError(`Agent Timer ${id} not found`);
    return value;
  }

  private migrateLegacySchema(): void {
    const ensureColumn = (table: string, column: string, definition: string): boolean => {
      const columns = this.#db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      if (columns.some((value) => String(value.name) === column)) return false;
      this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      return true;
    };
    ensureColumn('pull_request_observations', 'observed_status', "TEXT CHECK (observed_status IN ('draft', 'open', 'closed', 'merged'))");
    ensureColumn('requirements', 'created_by', "TEXT NOT NULL DEFAULT 'human' CHECK (created_by IN ('human', 'rd_agent'))");
    ensureColumn('requirements', 'parent_requirement_id', 'TEXT REFERENCES requirements(id) ON DELETE SET NULL');
    ensureColumn('requirements', 'source_session_id', 'TEXT');
    ensureColumn('requirements', 'model', 'TEXT');
    ensureColumn('requirements', 'reasoning_effort', "TEXT CHECK (reasoning_effort IN ('low', 'medium', 'high', 'xhigh', 'max'))");
    ensureColumn('requirements', 'sandbox_id', 'TEXT REFERENCES sandboxes(id)');
    this.#db.prepare(`UPDATE requirements SET sandbox_id = NULL
      WHERE sandbox_id IN (SELECT id FROM sandboxes WHERE kind = 'local-sandbox')`).run();
    ensureColumn('agent_sessions', 'last_consumed_message_sequence', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('agent_sessions', 'auto_resume_paused', 'INTEGER NOT NULL DEFAULT 0 CHECK (auto_resume_paused IN (0, 1))');
    ensureColumn('agent_runs', 'model', 'TEXT');
    ensureColumn('agent_runs', 'reasoning_effort', "TEXT CHECK (reasoning_effort IN ('low', 'medium', 'high', 'xhigh', 'max'))");
    ensureColumn('agent_runs', 'input_from_sequence', 'INTEGER');
    ensureColumn('agent_runs', 'input_to_sequence', 'INTEGER');
    const sequenceAdded = ensureColumn('requirement_messages', 'sequence', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('requirement_messages', 'source_requirement_id', 'TEXT REFERENCES requirements(id) ON DELETE SET NULL');
    ensureColumn('requirement_messages', 'deliver_to_rd', 'INTEGER NOT NULL DEFAULT 0 CHECK (deliver_to_rd IN (0, 1))');
    ensureColumn('agent_timers', 'message_author', "TEXT NOT NULL DEFAULT 'system' CHECK (message_author IN ('system', 'jev'))");
    const messageTable = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'requirement_messages'").get() as Row;
    if (!String(messageTable.sql).includes("'jev'")) {
      this.#db.exec('PRAGMA foreign_keys = OFF');
      try {
        this.#db.exec('BEGIN IMMEDIATE');
        this.#db.exec(requirementMessagesTableSql.replace('requirement_messages (', 'requirement_messages_jev ('));
        this.#db.exec(`INSERT INTO requirement_messages_jev
          (id, requirement_id, session_id, run_id, source_requirement_id, author, body, sequence, deliver_to_rd, created_at)
          SELECT id, requirement_id, session_id, run_id, source_requirement_id, author, body, sequence, deliver_to_rd, created_at
          FROM requirement_messages`);
        this.#db.exec('DROP TABLE requirement_messages');
        this.#db.exec('ALTER TABLE requirement_messages_jev RENAME TO requirement_messages');
        this.#db.exec(`CREATE INDEX messages_requirement_created
          ON requirement_messages (requirement_id, created_at, id)`);
        if (this.#db.prepare('PRAGMA foreign_key_check').all().length > 0) {
          throw new Error('Requirement message migration violated a foreign key');
        }
        this.#db.exec('COMMIT');
      } catch (error) {
        this.#db.exec('ROLLBACK');
        throw error;
      } finally {
        this.#db.exec('PRAGMA foreign_keys = ON');
      }
    }
    ensureColumn('review_requests', 'model', 'TEXT');
    ensureColumn('review_requests', 'reasoning_effort', "TEXT CHECK (reasoning_effort IN ('low', 'medium', 'high', 'xhigh', 'max'))");
    const legacyReceiptTable = this.#db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'external_event_receipts'",
    ).get();
    if (legacyReceiptTable) {
      this.#db.exec(`INSERT OR IGNORE INTO agent_trigger_receipts
        (trigger_id, idempotency_key, requirement_id, created_at)
        SELECT 'github.pull-request', receipt.source_key, pull_request.requirement_id, receipt.created_at
        FROM external_event_receipts receipt
        JOIN pull_requests pull_request ON pull_request.id = receipt.pull_request_id`);
    }
    this.#db.exec(`INSERT OR IGNORE INTO agent_trigger_receipts
      (trigger_id, idempotency_key, requirement_id, created_at)
      SELECT CASE
          WHEN idempotency_key LIKE 'github:%:status:%' THEN 'github.pull-request.status'
          WHEN idempotency_key LIKE 'github:%:ci-failure:%' THEN 'github.pull-request.ci-failure'
          ELSE 'github.pull-request.comment'
        END,
        idempotency_key, requirement_id, created_at
      FROM agent_trigger_receipts
      WHERE trigger_id = 'github.pull-request'
        AND (idempotency_key LIKE 'github:%:status:%'
          OR idempotency_key LIKE 'github:%:ci-failure:%'
          OR idempotency_key LIKE 'github:%:comment:%'
          OR idempotency_key LIKE 'github:%:review:%'
          OR idempotency_key LIKE 'github:%:review_comment:%')`);
    const attachmentTable = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'message_attachments'").get() as Row | undefined;
    const attachmentSql = attachmentTable?.sql === null || attachmentTable?.sql === undefined ? '' : String(attachmentTable.sql);
    if (!attachmentSql.includes("kind TEXT NOT NULL CHECK (kind IN ('image', 'file'))") || attachmentSql.includes('media_type IN')) {
      this.#db.exec(`BEGIN IMMEDIATE;
        DROP INDEX IF EXISTS attachments_requirement_created;
        ALTER TABLE message_attachments RENAME TO legacy_message_attachments;
        CREATE TABLE message_attachments (
          id TEXT PRIMARY KEY,
          requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
          message_id TEXT REFERENCES requirement_messages(id) ON DELETE CASCADE,
          file_name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
          media_type TEXT NOT NULL,
          byte_size INTEGER NOT NULL CHECK (byte_size > 0),
          local_path TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL
        ) STRICT;
        INSERT INTO message_attachments
          (id, requirement_id, message_id, file_name, kind, media_type, byte_size, local_path, created_at)
          SELECT id, requirement_id, message_id, file_name,
            CASE WHEN media_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp') THEN 'image' ELSE 'file' END,
            media_type, byte_size, local_path, created_at
          FROM legacy_message_attachments;
        DROP TABLE legacy_message_attachments;
        CREATE INDEX attachments_requirement_created
          ON message_attachments (requirement_id, created_at, id);
        COMMIT;`);
    }
    this.#db.prepare("UPDATE agent_sessions SET state = 'waiting_human' WHERE state = 'waiting_review'").run();
    if (sequenceAdded) {
      const requirements = this.#db.prepare('SELECT DISTINCT requirement_id FROM requirement_messages').all() as Row[];
      for (const requirement of requirements) {
        const requirementId = String(requirement.requirement_id);
        const messages = this.#db.prepare(`SELECT rowid FROM requirement_messages
          WHERE requirement_id = ? ORDER BY created_at ASC, id ASC`).all(requirementId) as Row[];
        messages.forEach((message, index) => {
          this.#db.prepare(`UPDATE requirement_messages SET sequence = ?,
            deliver_to_rd = CASE WHEN author IN ('human', 'reviewer') THEN 1 ELSE 0 END WHERE rowid = ?`)
            .run(index + 1, Number(message.rowid));
        });
        this.#db.prepare(`UPDATE agent_sessions SET last_consumed_message_sequence = ? WHERE requirement_id = ?`)
          .run(messages.length, requirementId);
      }
    }
    this.#db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS messages_requirement_sequence
      ON requirement_messages (requirement_id, sequence)`);
    this.migrateLegacyAgentTraceEvents();
    this.#db.prepare(`UPDATE requirements SET status = 'waiting_confirmation', updated_at = ?
      WHERE status = 'doing' AND EXISTS (
        SELECT 1 FROM agent_sessions session
        WHERE session.requirement_id = requirements.id AND session.state IN ('waiting_human', 'failed')
      )`).run(new Date().toISOString());
  }

  private migrateNativeAgentProvider(): void {
    const tables = ['requirements', 'agent_sessions', 'agent_runs'] as const;
    const oldSql = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'requirements'").get() as Row;
    if (String(oldSql.sql).includes("'native-agent'")) return;
    this.#db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      for (const table of tables) {
        const definition = schemaStatements.find((statement) => statement.startsWith(`CREATE TABLE IF NOT EXISTS ${table} (`));
        if (!definition) throw new Error(`Missing ${table} schema`);
        this.#db.exec(definition.replace(`CREATE TABLE IF NOT EXISTS ${table} (`, `CREATE TABLE ${table}_native (`));
        const columns = (this.#db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((row) => String(row.name));
        const target = new Set((this.#db.prepare(`PRAGMA table_info(${table}_native)`).all() as Row[]).map((row) => String(row.name)));
        const shared = columns.filter((column) => target.has(column));
        const names = shared.map((column) => `"${column}"`).join(', ');
        this.#db.exec(`INSERT INTO ${table}_native (${names}) SELECT ${names} FROM ${table}`);
        this.#db.exec(`DROP TABLE ${table}`);
        this.#db.exec(`ALTER TABLE ${table}_native RENAME TO ${table}`);
      }
      for (const statement of schemaStatements) {
        if (statement.startsWith('CREATE INDEX') || statement.startsWith('CREATE UNIQUE INDEX')) this.#db.exec(statement);
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON');
    }
    if ((this.#db.prepare('PRAGMA foreign_key_check').all() as Row[]).length > 0) {
      throw new Error('Native agent schema migration violated a foreign key');
    }
  }

  private migrateNativeReviewerProvider(): void {
    const definition = schemaStatements.find((statement) => statement.startsWith('CREATE TABLE IF NOT EXISTS review_requests ('));
    if (!definition) throw new Error('Missing review_requests schema');
    const existing = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'review_requests'").get() as Row;
    if (String(existing.sql).includes("'native-agent'")) return;
    this.#db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      this.#db.exec(definition.replace('CREATE TABLE IF NOT EXISTS review_requests (', 'CREATE TABLE review_requests_native ('));
      this.#db.exec('INSERT INTO review_requests_native SELECT * FROM review_requests');
      this.#db.exec('DROP TABLE review_requests');
      this.#db.exec('ALTER TABLE review_requests_native RENAME TO review_requests');
      for (const statement of schemaStatements) {
        if (statement.includes('ON review_requests')) this.#db.exec(statement);
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON');
    }
    if ((this.#db.prepare('PRAGMA foreign_key_check').all() as Row[]).length > 0) {
      throw new Error('Native Reviewer schema migration violated a foreign key');
    }
  }

  private migrateLegacyAgentTraceEvents(): void {
    const legacyTable = this.#db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_trace_events'",
    ).get();
    if (!legacyTable) return;

    const existingTraceIds = new Set<string>();
    const existingEvents = this.#db.prepare(
      "SELECT payload_json FROM manager_events WHERE type = 'run.trace.appended'",
    ).all() as Row[];
    for (const event of existingEvents) {
      try {
        const payload = JSON.parse(String(event.payload_json)) as Record<string, unknown>;
        const trace = payload.trace;
        if (trace && typeof trace === 'object' && !Array.isArray(trace)) {
          const id = (trace as Record<string, unknown>).id;
          if (typeof id === 'string') existingTraceIds.add(id);
        }
      } catch {
        // Existing event readers retain their established malformed-payload behavior.
      }
    }

    const traces = this.#db.prepare(`SELECT trace.*, run.requirement_id, run.session_id
      FROM agent_trace_events trace
      JOIN agent_runs run ON run.id = trace.run_id
      ORDER BY trace.run_id ASC, trace.sequence ASC`).all() as Row[];
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const insert = this.#db.prepare(`INSERT INTO manager_events
        (type, requirement_id, session_id, run_id, payload_json, idempotency_key, created_at)
        VALUES ('run.trace.appended', ?, ?, ?, ?, NULL, ?)`);
      for (const row of traces) {
        const id = String(row.id);
        if (existingTraceIds.has(id)) continue;
        const trace = {
          id,
          runId: String(row.run_id),
          kind: String(row.kind),
          status: row.status === null ? null : String(row.status),
          title: String(row.title),
          detail: row.detail === null ? null : String(row.detail),
          toolName: row.tool_name === null ? null : String(row.tool_name),
          toolCallId: row.tool_call_id === null ? null : String(row.tool_call_id),
          nativeType: row.native_type === null ? null : String(row.native_type),
        };
        insert.run(
          String(row.requirement_id),
          row.session_id === null ? null : String(row.session_id),
          trace.runId,
          JSON.stringify({ trace }),
          String(row.created_at),
        );
      }
      this.#db.exec('DROP INDEX IF EXISTS trace_events_run_sequence; DROP TABLE agent_trace_events; COMMIT;');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  private initializeFullTextSearch(): boolean {
    const compiled = this.#db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get() as Row;
    if (Number(compiled.enabled) !== 1) {
      this.dropFullTextTriggers();
      return false;
    }
    try {
      this.#db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS search_documents_fts USING fts5(
        title,
        body,
        keywords,
        content='search_documents',
        content_rowid='rowid',
        tokenize='trigram case_sensitive 0 remove_diacritics 1'
      );
      CREATE TRIGGER IF NOT EXISTS search_documents_ai AFTER INSERT ON search_documents BEGIN
        INSERT INTO search_documents_fts(rowid, title, body, keywords)
        VALUES (new.rowid, new.title, new.body, new.keywords);
      END;
      CREATE TRIGGER IF NOT EXISTS search_documents_ad AFTER DELETE ON search_documents BEGIN
        INSERT INTO search_documents_fts(search_documents_fts, rowid, title, body, keywords)
        VALUES ('delete', old.rowid, old.title, old.body, old.keywords);
      END;
      CREATE TRIGGER IF NOT EXISTS search_documents_au AFTER UPDATE ON search_documents BEGIN
        INSERT INTO search_documents_fts(search_documents_fts, rowid, title, body, keywords)
        VALUES ('delete', old.rowid, old.title, old.body, old.keywords);
        INSERT INTO search_documents_fts(rowid, title, body, keywords)
        VALUES (new.rowid, new.title, new.body, new.keywords);
      END;
      INSERT INTO search_documents_fts(search_documents_fts) VALUES ('rebuild');`);
      return true;
    } catch {
      this.dropFullTextTriggers();
      return false;
    }
  }

  private dropFullTextTriggers(): void {
    this.#db.exec(`DROP TRIGGER IF EXISTS search_documents_ai;
      DROP TRIGGER IF EXISTS search_documents_ad;
      DROP TRIGGER IF EXISTS search_documents_au;`);
  }

  private backfillSearchDocuments(): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const requirements = this.#db.prepare(`SELECT requirement.*, session.id AS session_id
        FROM requirements requirement
        JOIN agent_sessions session ON session.requirement_id = requirement.id`).all() as Row[];
      for (const row of requirements) {
        this.upsertSearchDocument({
          kind: 'requirement',
          sourceId: String(row.id),
          requirementId: String(row.id),
          title: String(row.title),
          body: String(row.description),
          keywords: `${String(row.id)} ${String(row.session_id)} ${String(row.provider)} ${row.model === null ? '' : String(row.model)}`,
          updatedAt: String(row.updated_at),
        });
      }
      const messages = this.#db.prepare('SELECT * FROM requirement_messages').all() as Row[];
      for (const row of messages) {
        this.upsertSearchDocument({
          kind: 'message',
          sourceId: String(row.id),
          requirementId: String(row.requirement_id),
          title: `Message ${Number(row.sequence)} (${String(row.author)})`,
          body: String(row.body),
          keywords: `${String(row.id)} ${String(row.requirement_id)} ${String(row.session_id)} ${String(row.author)}`,
          updatedAt: String(row.created_at),
        });
      }
      const pullRequests = this.#db.prepare('SELECT * FROM pull_requests').all() as Row[];
      for (const row of pullRequests) {
        const pullRequest = pullRequestFrom(row);
        this.upsertSearchDocument({
          kind: 'pull_request',
          sourceId: pullRequest.id,
          requirementId: pullRequest.requirementId,
          title: pullRequest.title,
          body: `${pullRequest.repository} #${pullRequest.number}\n${pullRequest.headBranch} → ${pullRequest.baseBranch}`,
          keywords: `${pullRequest.id} ${pullRequest.url} ${pullRequest.repository} ${pullRequest.number} ${pullRequest.headBranch} ${pullRequest.baseBranch}`,
          updatedAt: pullRequest.updatedAt,
        });
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  private upsertSearchDocument(input: {
    kind: SearchDocumentKind;
    sourceId: string;
    requirementId: string;
    title: string;
    body: string;
    keywords: string;
    updatedAt: string;
  }): void {
    const id = `${input.kind}:${input.sourceId}`;
    const existing = this.#db.prepare(`SELECT title, body, keywords, embedding_version, updated_at
      FROM search_documents WHERE id = ?`).get(id) as Row | undefined;
    if (existing
      && String(existing.title) === input.title
      && String(existing.body) === input.body
      && String(existing.keywords) === input.keywords
      && Number(existing.embedding_version) === SEARCH_EMBEDDING_VERSION
      && String(existing.updated_at) === input.updatedAt) return;
    const embedding = createSearchEmbedding(`${input.title}\n${input.body}`);
    this.#db.prepare(`INSERT INTO search_documents
      (id, kind, source_id, requirement_id, title, body, keywords, embedding, embedding_version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        source_id = excluded.source_id,
        requirement_id = excluded.requirement_id,
        title = excluded.title,
        body = excluded.body,
        keywords = excluded.keywords,
        embedding = excluded.embedding,
        embedding_version = excluded.embedding_version,
        updated_at = excluded.updated_at`)
      .run(id, input.kind, input.sourceId, input.requirementId, input.title, input.body, input.keywords,
        embedding, SEARCH_EMBEDDING_VERSION, input.updatedAt);
  }

  private updateRun(runId: string, outcome: RunOutcome, now: string): void {
    const result = this.#db.prepare(`UPDATE agent_runs SET status = ?, native_session_id = ?, exit_code = ?, error = ?, finished_at = ?
      WHERE id = ? AND status = 'running'`)
      .run(outcome.status, outcome.nativeSessionId, outcome.exitCode, outcome.error, now, runId);
    if (result.changes === 0) throw new StoreConflictError(`Run ${runId} is not active`);
  }
}
