export type AgentProvider = 'codex' | 'claude-code' | 'native-agent';
export type UsageProvider = Exclude<AgentProvider, 'native-agent'>;

export interface ModelTokens {
  model: string | null;
  input: number;
  output: number;
  cached: number | null;
}

export interface RunUsage {
  tokens: ModelTokens[];
  /** Resumable counters, separate from Run deltas. [] starts at zero, null means unknown. */
  snapshot: ModelTokens[] | null;
}

export interface UsageBucket {
  runs: number;
  recorded: number;
  input: number;
  output: number;
  cached: number | null;
}

export interface UsageBreakdown extends UsageBucket {
  key: string;
  label: string | null;
  provider?: UsageProvider;
}

export interface UsageStatistics {
  timeZone: string;
  total: UsageBucket;
  daily: Array<UsageBucket & { date: string }>;
  requirements: UsageBreakdown[];
  models: UsageBreakdown[];
  roles: UsageBreakdown[];
}

export interface UsageRecord {
  provider: UsageProvider;
  requirementId: string;
  title: string | null;
  role: RunRole;
  startedAt: string;
  tokens: ModelTokens[];
}

export interface QuotaWindow {
  minutes: number;
  usedPercent: number;
  resetsAt: string | null;
}

export interface ProviderQuota {
  provider: UsageProvider;
  windows: QuotaWindow[];
  refreshedAt: string | null;
  status: 'available' | 'unavailable' | 'stale';
}

export type SandboxKind = 'local' | 'local-sandbox' | 'e2b';
export type SandboxStatus = 'running' | 'paused' | 'terminated' | 'unreachable' | 'unknown';
export interface Sandbox {
  id: string;
  name: string;
  kind: SandboxKind;
  /** Null for E2B when commands and relative file paths use the SDK's default directory. */
  cwd: string | null;
  providerSandboxId: string | null;
  credentialEnvVar: string | null;
  domain: string | null;
  credentialRef: string | null;
  /** Legacy repository metadata; new E2B sandboxes are not bound to a repository. */
  repositoryUrl: string | null;
  template: string | null;
  status: SandboxStatus;
  checkedAt: string | null;
  createdAt: string;
}
/** Public workspace metadata; environment values remain in the credential store. */
export interface SandboxSummary extends Sandbox {
  environmentVariableNames?: string[];
}
export type AgentReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type RequirementStatus =
  | 'todo'
  | 'doing'
  | 'waiting_confirmation'
  | 'done'
  | 'cancelled';

export type SessionState =
  | 'idle'
  | 'running'
  | 'waiting_human'
  | 'failed'
  | 'completed';

export type RunRole = 'rd' | 'reviewer';
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
export type AgentTraceKind = 'lifecycle' | 'reasoning' | 'assistant_message' | 'tool_call' | 'tool_result' | 'error';
export type AgentTraceStatus = 'started' | 'completed' | 'failed';
export type MessageAuthor = 'human' | 'rd_agent' | 'reviewer' | 'system' | 'jev';
export type RequirementCreator = 'human' | 'rd_agent';
export type PullRequestStatus = 'draft' | 'open' | 'closed' | 'merged';
export type ReviewRequestStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';
export type AgentTimerSchedule = 'once' | 'recurring';
export type AgentTimerStatus = 'active' | 'completed' | 'cancelled';
export type SearchDocumentKind = 'requirement' | 'message' | 'pull_request';

export interface AgentModel {
  id: string;
  displayName: string;
  description: string | null;
}

export interface AgentModelProviderCatalog {
  provider: AgentProvider;
  models: AgentModel[];
  refreshedAt: string | null;
  stale: boolean;
}

export interface AgentModelCatalogSnapshot {
  refreshIntervalSeconds: number;
  providers: AgentModelProviderCatalog[];
}

export interface Requirement {
  id: string;
  title: string;
  description: string;
  status: RequirementStatus;
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
  sandboxId: string | null;
  createdBy: RequirementCreator;
  parentRequirementId: string | null;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface AgentSession {
  id: string;
  requirementId: string;
  provider: AgentProvider;
  nativeSessionId: string | null;
  state: SessionState;
  lastError: string | null;
  lastConsumedMessageSequence: number;
  pendingMessageCount: number;
  queuedMessageCount: number;
  autoResumePaused: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRun {
  id: string;
  requirementId: string;
  sessionId: string | null;
  role: RunRole;
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
  status: RunStatus;
  taskSummary: string;
  nativeSessionId: string | null;
  exitCode: number | null;
  error: string | null;
  inputFromSequence: number | null;
  inputToSequence: number | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AgentTraceEvent {
  id: string;
  runId: string;
  sequence: number;
  kind: AgentTraceKind;
  status: AgentTraceStatus | null;
  title: string;
  detail: string | null;
  toolName: string | null;
  toolCallId: string | null;
  nativeType: string | null;
  createdAt: string;
}

export interface ManagerEvent {
  id: number;
  type: string;
  requirementId: string | null;
  sessionId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface RequirementMessage {
  id: string;
  requirementId: string;
  sessionId: string;
  runId: string | null;
  sourceRequirementId: string | null;
  author: MessageAuthor;
  body: string;
  attachments: MessageAttachment[];
  sequence: number;
  deliverToRd: boolean;
  createdAt: string;
}

export interface MessageAttachment {
  id: string;
  requirementId: string;
  messageId: string | null;
  fileName: string;
  kind: 'image' | 'file';
  mediaType: string;
  byteSize: number;
  localPath: string;
  createdAt: string;
}

/** Model-visible publication receipt. File bytes and host storage paths stay outside it. */
export interface PublishedArtifact {
  messageId: string;
  attachment: Pick<MessageAttachment, 'id' | 'fileName' | 'kind' | 'mediaType' | 'byteSize'>;
  downloadPath: string;
}

export interface PullRequest {
  id: string;
  requirementId: string;
  /** Case-insensitive GitHub repository key; normalized to lowercase on writes. */
  repository: string;
  number: number;
  url: string;
  title: string;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  status: PullRequestStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewRequest {
  id: string;
  pullRequestId: string;
  runId: string;
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
  targetHeadSha: string;
  status: ReviewRequestStatus;
  requestedBy: 'human';
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AgentTimer {
  id: string;
  requirementId: string;
  description: string;
  messageAuthor: 'system' | 'jev';
  schedule: AgentTimerSchedule;
  intervalSeconds: number;
  status: AgentTimerStatus;
  nextFireAt: string | null;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RequirementWithSession extends Requirement {
  session: AgentSession;
}

export interface RelatedRequirements {
  parent: RequirementWithSession | null;
  children: RequirementWithSession[];
}

export interface SearchResult {
  kind: SearchDocumentKind;
  sourceId: string;
  requirementId: string;
  title: string;
  excerpt: string;
  score: number;
  fullTextScore: number;
  vectorScore: number;
  updatedAt: string;
}

export interface CreateRequirementInput {
  title: string;
  description: string;
  provider: AgentProvider;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  sandboxId?: string | null;
  createdBy?: RequirementCreator;
  parentRequirementId?: string;
  sourceSessionId?: string;
}

export interface UpdateRequirementAgentConfigurationInput {
  provider?: AgentProvider;
  model?: string | null;
  reasoningEffort?: AgentReasoningEffort | null;
  sandboxId?: string | null;
}

export interface UpdateRequirementInput extends UpdateRequirementAgentConfigurationInput {
  title?: string;
  description?: string;
}

export interface UnregisterPullRequestInput {
  requirementId: string;
  /** Case-insensitive GitHub repository key; normalized to lowercase on writes. */
  repository: string;
  number: number;
}

export interface TrackPullRequestInput extends UnregisterPullRequestInput {
  url: string;
  title: string;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  status: PullRequestStatus;
}

export interface RunOutcome {
  status: Extract<RunStatus, 'succeeded' | 'failed' | 'timed_out' | 'cancelled'>;
  exitCode: number | null;
  nativeSessionId: string | null;
  finalMessage: string | null;
  error: string | null;
}
