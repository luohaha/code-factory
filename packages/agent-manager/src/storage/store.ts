import type {
  AgentProvider,
  AgentReasoningEffort,
  AgentRun,
  RunUsage,
  UsageRecord,
  UsageProvider,
  AgentTraceEvent,
  AgentSession,
  ManagerEvent,
  MessageAttachment,
  MessageAuthor,
  Requirement,
  RequirementMessage,
  PullRequest,
  ReviewRequest,
  AgentTimer,
  AgentTimerSchedule,
  SearchResult,
  PullRequestStatus,
  RequirementCreator,
  RequirementStatus,
  RequirementWithSession,
  RunOutcome,
  RunRole,
  SessionState,
  Sandbox,
} from '../core/types.js';

export class StoreConflictError extends Error {}
export class StoreNotFoundError extends Error {}

export interface CreateRequirementRecord {
  requirementId: string;
  sessionId: string;
  title: string;
  description: string;
  provider: AgentProvider;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  sandboxId?: string | null;
  createdBy: RequirementCreator;
  parentRequirementId?: string;
  sourceSessionId?: string;
  now: string;
}

export interface UpdateRequirementRecord {
  requirementId: string;
  title: string;
  description: string;
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
  sandboxId: string | null;
  now: string;
}

export interface BeginRunRecord {
  runId: string;
  requirementId: string;
  role: RunRole;
  provider: AgentProvider;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  taskSummary: string;
  inputFromSequence?: number;
  inputToSequence?: number;
  now: string;
}

export interface AppendEventRecord {
  type: string;
  requirementId?: string;
  sessionId?: string;
  runId?: string;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
  now: string;
}

export interface AppendMessageRecord {
  id: string;
  requirementId: string;
  sessionId: string;
  runId?: string;
  sourceRequirementId?: string;
  author: MessageAuthor;
  body: string;
  attachmentIds?: string[];
  /** Create and bind these attachments in the same transaction as the message. */
  newAttachments?: CreateMessageAttachmentRecord[];
  deliverToRd: boolean;
  now: string;
}

export interface CreateMessageAttachmentRecord {
  id: string;
  requirementId: string;
  fileName: string;
  kind: MessageAttachment['kind'];
  mediaType: string;
  byteSize: number;
  localPath: string;
  now: string;
}

export interface AppendExternalMessageRecord extends AppendMessageRecord {
  pullRequestId: string;
  sourceKey: string;
}

export interface AppendAgentTriggerMessageRecord extends AppendMessageRecord {
  triggerId: string;
  idempotencyKey: string;
}

export interface PullRequestObservation {
  pullRequestId: string;
  observedStatus: PullRequestStatus | null;
  initializedAt: string;
  checkStates: Record<string, string>;
  updatedAt: string;
}

export interface UpsertPullRequestRecord {
  id: string;
  requirementId: string;
  repository: string;
  number: number;
  url: string;
  title: string;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  status: PullRequestStatus;
  now: string;
}

export interface BeginReviewRequestRecord {
  id: string;
  runId: string;
  pullRequestId: string;
  requirementId: string;
  provider: AgentProvider;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  targetHeadSha: string;
  taskSummary: string;
  now: string;
}

export interface PurgeExpiredRequirementsRecord {
  cancelledBefore: string;
  doneBefore: string;
  now: string;
}

export interface PurgeExpiredAttachmentsRecord {
  createdBefore: string;
  now: string;
}

export interface PurgeExpiredAttachmentsResult {
  attachmentCount: number;
  requirementIds: string[];
}

export interface PurgeExpiredRequirementsResult {
  requirements: Array<{
    id: string;
    status: Extract<RequirementStatus, 'cancelled' | 'done'>;
  }>;
}

export interface CreateAgentTimerRecord {
  id: string;
  requirementId: string;
  description: string;
  messageAuthor?: 'system' | 'jev';
  schedule: AgentTimerSchedule;
  intervalSeconds: number;
  nextFireAt: string;
  now: string;
}

export interface CompleteAgentTimerOccurrenceRecord {
  id: string;
  expectedNextFireAt: string;
  nextFireAt?: string;
  now: string;
}

/** Business-level persistence contract; PostgreSQL can implement this without leaking SQL upward. */
export interface AgentManagerStore {
  close(): void;
  createSandbox(sandbox: Sandbox): Sandbox;
  updateSandbox(sandbox: Sandbox): Sandbox;
  deleteSandbox(id: string): void;
  listSandboxes(): Sandbox[];
  getSandbox(id: string): Sandbox | null;
  createRequirement(input: CreateRequirementRecord): RequirementWithSession;
  updateRequirement(input: UpdateRequirementRecord): RequirementWithSession;
  getRequirement(id: string): RequirementWithSession | null;
  listRequirements(): RequirementWithSession[];
  listChildRequirements(parentRequirementId: string): RequirementWithSession[];
  search(query: string, limit?: number): SearchResult[];
  listSessions(): AgentSession[];
  listRuns(requirementId?: string): AgentRun[];
  saveRunUsage(runId: string, usage: RunUsage): void;
  previousUsageSnapshot(runId: string, nativeSessionId: string): RunUsage['snapshot'];
  listUsageRecords(since: string, until: string, provider?: UsageProvider): UsageRecord[];
  getRun(id: string): AgentRun | null;
  extendRunInputToSequence(runId: string, sequence: number): void;
  listAgentTrace(runId: string): AgentTraceEvent[];
  listRequirementAgentTrace(requirementId: string): AgentTraceEvent[];
  createMessageAttachment(input: CreateMessageAttachmentRecord): MessageAttachment;
  getMessageAttachment(id: string): MessageAttachment | null;
  appendMessage(input: AppendMessageRecord): RequirementMessage;
  appendAgentTriggerMessage(input: AppendAgentTriggerMessageRecord): RequirementMessage | null;
  /** @deprecated Use appendAgentTriggerMessage for source-neutral trigger delivery. */
  appendExternalMessage(input: AppendExternalMessageRecord): RequirementMessage | null;
  listMessages(requirementId: string): RequirementMessage[];
  listMessagePage(requirementId: string, limit: number, beforeSequence?: number, afterSequence?: number): {
    items: RequirementMessage[];
    hasMore: boolean;
  };
  listRecentConversationMessages(requirementId: string, limit: number): Array<{
    author: MessageAuthor;
    body: string;
    runId: string | null;
  }>;
  listPendingRdMessages(requirementId: string, afterSequence?: number): RequirementMessage[];
  createAgentTimer(input: CreateAgentTimerRecord): AgentTimer;
  getAgentTimer(id: string): AgentTimer | null;
  listAgentTimers(requirementId?: string): AgentTimer[];
  completeAgentTimerOccurrence(input: CompleteAgentTimerOccurrenceRecord): AgentTimer | null;
  cancelAgentTimer(id: string, now: string): AgentTimer;
  /** Lowercase repository keys; preserve existing PR identity across case variants. */
  upsertPullRequest(input: UpsertPullRequestRecord): PullRequest;
  getPullRequest(id: string): PullRequest | null;
  listPullRequests(requirementId?: string): PullRequest[];
  deletePullRequest(id: string): void;
  ensurePullRequestObservation(pullRequestId: string, now: string): { observation: PullRequestObservation; created: boolean };
  updatePullRequestObservation(observation: PullRequestObservation): PullRequestObservation;
  updatePullRequestCheckStates(pullRequestId: string, checkStates: Record<string, string>, now: string): PullRequestObservation;
  beginReviewRequest(input: BeginReviewRequestRecord): { pullRequest: PullRequest; reviewRequest: ReviewRequest; run: AgentRun };
  finishReviewRequest(id: string, outcome: RunOutcome, now: string): ReviewRequest;
  listReviewRequests(pullRequestId?: string): ReviewRequest[];
  beginRun(input: BeginRunRecord): { requirement: Requirement; session: AgentSession; run: AgentRun };
  pauseRdAutoResume(requirementId: string, now: string): void;
  finishRdRun(runId: string, outcome: RunOutcome, now: string, pauseOnCancel?: boolean): RequirementWithSession;
  finishReviewRun(runId: string, outcome: RunOutcome, now: string): AgentRun;
  setNativeSessionId(sessionId: string, nativeSessionId: string, now: string): void;
  moveSession(requirementId: string, state: SessionState, now: string, lastError?: string | null): AgentSession;
  transitionRequirement(
    requirementId: string,
    expected: RequirementStatus[],
    next: RequirementStatus,
    now: string,
  ): RequirementWithSession;
  purgeExpiredRequirements(input: PurgeExpiredRequirementsRecord): PurgeExpiredRequirementsResult;
  purgeExpiredAttachments(input: PurgeExpiredAttachmentsRecord): PurgeExpiredAttachmentsResult;
  listPendingAttachmentDeletions(): string[];
  completePendingAttachmentDeletion(localPath: string): void;
  appendEvent(input: AppendEventRecord): ManagerEvent;
  listEvents(afterId: number, limit?: number): ManagerEvent[];
  reconcileInterruptedRuns(now: string): { runIds: string[]; requirementIds: string[] };
}
