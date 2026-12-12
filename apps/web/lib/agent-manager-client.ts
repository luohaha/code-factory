import { MANAGER_EVENT_TYPES } from './manager-event-types.ts';
import { DEFAULT_AGENT_MANAGER_URL, normalizeManagerUrl } from './agent-manager-url.ts';

export { DEFAULT_AGENT_MANAGER_URL, defaultManagerUrlForLocation, normalizeManagerUrl } from './agent-manager-url.ts';

export type AgentProvider = 'codex' | 'claude-code' | 'native-agent';
export type UsageProvider = Exclude<AgentProvider, 'native-agent'>;

export interface ProviderQuotaDto {
  provider: UsageProvider;
  windows: Array<{ minutes: number; usedPercent: number; resetsAt: string | null }>;
  refreshedAt: string | null;
  status: 'available' | 'unavailable' | 'stale';
}

interface TokenCounts {
  runs: number;
  recorded: number;
  input: number;
  output: number;
  cached: number | null;
}

interface UsageBreakdown extends TokenCounts {
  key: string;
  label: string | null;
  provider?: UsageProvider;
}

export interface UsageStatisticsDto {
  timeZone: string;
  total: TokenCounts;
  daily: Array<TokenCounts & { date: string }>;
  requirements: UsageBreakdown[];
  roles: UsageBreakdown[];
  models: UsageBreakdown[];
}
export type AgentReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface AgentConfiguration {
  provider: AgentProvider;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  sandboxId?: string | null;
}

export interface RequirementAgentConfigurationUpdate {
  provider?: AgentProvider;
  model?: string | null;
  reasoningEffort?: AgentReasoningEffort | null;
  sandboxId?: string | null;
}

export interface RequirementUpdate extends RequirementAgentConfigurationUpdate {
  title?: string;
  description?: string;
}

export interface AgentModelDto {
  id: string;
  displayName: string;
  description: string | null;
}

export interface AgentModelProviderCatalogDto {
  provider: AgentProvider;
  models: AgentModelDto[];
  refreshedAt: string | null;
  stale: boolean;
}

export interface AgentModelCatalogDto {
  refreshIntervalSeconds: number;
  providers: AgentModelProviderCatalogDto[];
}
export type RequirementStatus = 'todo' | 'doing' | 'waiting_confirmation' | 'done' | 'cancelled';
export type SessionState = 'idle' | 'running' | 'waiting_human' | 'failed' | 'completed';
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled';

export interface AgentSessionDto {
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

export interface RequirementDto {
  id: string;
  title: string;
  description: string;
  status: RequirementStatus;
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
  sandboxId: string | null;
  createdBy: 'human' | 'rd_agent';
  parentRequirementId: string | null;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  session: AgentSessionDto;
}

export interface SandboxDto {
  id: string;
  name: string;
  kind: 'local' | 'local-sandbox' | 'e2b';
  cwd: string | null;
  providerSandboxId: string | null;
  credentialEnvVar: string | null;
  domain: string | null;
  credentialRef: string | null;
  /** Legacy repository metadata; newly created sandboxes are not bound to a repository. */
  repositoryUrl: string | null;
  environmentVariableNames?: string[];
  template: string | null;
  status: 'running' | 'paused' | 'terminated' | 'unreachable' | 'unknown';
  checkedAt: string | null;
  createdAt: string;
}

export interface AgentRunDto {
  id: string;
  requirementId: string;
  sessionId: string | null;
  role: 'rd' | 'reviewer';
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

export interface AgentTraceEventDto {
  id: string;
  runId: string;
  sequence: number;
  kind: 'lifecycle' | 'reasoning' | 'assistant_message' | 'tool_call' | 'tool_result' | 'error';
  status: 'started' | 'completed' | 'failed' | null;
  title: string;
  detail: string | null;
  toolName: string | null;
  toolCallId: string | null;
  nativeType: string | null;
  createdAt: string;
}

export interface WorkspaceDto {
  root: string;
  databasePath: string;
  logFilePath: string | null;
}

export interface AgentManagerConfiguration {
  host: string;
  port: number;
  allowedOrigin: string | null;
  openDashboard: boolean;
  databasePath: string | null;
  commitCoAuthorEnabled: boolean;
  jevApiKey: string | null;
  pullRequestReconcileIntervalSeconds: number;
  cancelledRequirementRetentionDays: number;
  doneRequirementRetentionDays: number;
  attachmentRetentionDays: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  logFilePath: string | null;
  logMaxSize: string | number;
  logMaxFiles: string | number;
}

export interface AgentManagerConfigurationSnapshot {
  path: string | null;
  values: AgentManagerConfiguration;
  jevApiKeyConfigured: boolean;
  restartRequired: boolean;
  restartRequiredFields: Array<keyof AgentManagerConfiguration>;
}

export interface NativeApiProfileDto {
  id: string;
  format: 'openai' | 'anthropic';
  baseUrl: string;
  modelName: string;
}

export interface ManagerEventDto {
  id: number;
  type: string;
  requirementId: string | null;
  sessionId: string | null;
  runId: string | null;
  payload: ManagerEventPayloadDto;
  createdAt: string;
}

export interface ManagerEventPayloadDto extends Record<string, unknown> {
  requirement?: RequirementDto | null;
  requirementIds?: string[];
  run?: AgentRunDto | null;
  trace?: AgentTraceEventDto | null;
  message?: RequirementMessageDto | null;
  pullRequest?: PullRequestDto | null;
  reviewRequest?: ReviewRequestDto | null;
  timer?: AgentTimerDto | null;
  timers?: AgentTimerDto[];
  configuration?: AgentManagerConfigurationSnapshot;
  modelCatalog?: AgentModelCatalogDto;
}

export interface RequirementMessageDto {
  id: string;
  requirementId: string;
  sessionId: string;
  runId: string | null;
  sourceRequirementId: string | null;
  author: 'human' | 'rd_agent' | 'reviewer' | 'system' | 'jev';
  body: string;
  attachments: MessageAttachmentDto[];
  sequence: number;
  deliverToRd: boolean;
  createdAt: string;
}

export interface MessageAttachmentDto {
  id: string;
  requirementId: string;
  messageId: string | null;
  fileName: string;
  kind: 'image' | 'file';
  mediaType: string;
  byteSize: number;
  createdAt: string;
}

export type PullRequestStatus = 'draft' | 'open' | 'closed' | 'merged';

export interface PullRequestDto {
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
  createdAt: string;
  updatedAt: string;
}

export interface ReviewRequestDto {
  id: string;
  pullRequestId: string;
  runId: string;
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
  targetHeadSha: string;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  requestedBy: 'human';
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AgentTimerDto {
  id: string;
  requirementId: string;
  description: string;
  messageAuthor: 'system' | 'jev';
  schedule: 'once' | 'recurring';
  intervalSeconds: number;
  status: 'active' | 'completed' | 'cancelled';
  nextFireAt: string | null;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SearchResultDto {
  kind: 'requirement' | 'message' | 'pull_request';
  sourceId: string;
  requirementId: string;
  title: string;
  excerpt: string;
  score: number;
  fullTextScore: number;
  vectorScore: number;
  updatedAt: string;
}

export interface RequirementActionAcceptedDto {
  accepted: true;
  requirementId: string;
  action: 'start';
  requirement: RequirementDto;
  run: AgentRunDto | null;
  message: RequirementMessageDto | null;
}

export class AgentManagerApiError extends Error {
  readonly status: number;
  constructor(
    message: string,
    status: number,
  ) {
    super(message);
    this.status = status;
  }
}

export class AgentManagerClient {
  readonly baseUrl: string;

  constructor(baseUrl = DEFAULT_AGENT_MANAGER_URL) {
    this.baseUrl = normalizeManagerUrl(baseUrl);
  }

  getWorkspace(): Promise<WorkspaceDto> {
    return this.request('/api/workspace');
  }

  getConfiguration(): Promise<AgentManagerConfigurationSnapshot> {
    return this.request('/api/configuration');
  }

  listAgentModels(): Promise<AgentModelCatalogDto> {
    return this.request('/api/agent-models');
  }

  usageQuotas(refresh = false): Promise<{ providers: ProviderQuotaDto[] }> {
    return refresh ? this.request('/api/usage/quotas/refresh', { method: 'POST' }) : this.request('/api/usage/quotas');
  }

  usageStatistics(days: 7 | 30, provider: UsageProvider | 'all'): Promise<UsageStatisticsDto> {
    const query = new URLSearchParams({ days: String(days) });
    if (provider !== 'all') query.set('provider', provider);
    return this.request(`/api/usage/statistics?${query}`);
  }

  refreshAgentModels(): Promise<AgentModelCatalogDto> {
    return this.request('/api/agent-models/refresh', { method: 'POST' });
  }

  updateConfiguration(values: Partial<AgentManagerConfiguration>): Promise<AgentManagerConfigurationSnapshot> {
    return this.request('/api/configuration', { method: 'PATCH', body: JSON.stringify(values) });
  }

  getNativeAuth(): Promise<{ items: NativeApiProfileDto[] }> {
    return this.request('/api/native-auth');
  }

  saveNativeApiProfile(input: Omit<NativeApiProfileDto, 'id'> & { id?: string; apiKey?: string }): Promise<NativeApiProfileDto> {
    return this.request(input.id ? `/api/native-auth/profiles/${encodeURIComponent(input.id)}` : '/api/native-auth/profiles', {
      method: input.id ? 'PUT' : 'POST', body: JSON.stringify(input),
    });
  }

  removeNativeApiProfile(id: string): Promise<void> {
    return this.request(`/api/native-auth/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async listRequirements(): Promise<RequirementDto[]> {
    const response = await this.request<{ items: RequirementDto[] }>('/api/requirements');
    return response.items;
  }

  getRequirement(id: string): Promise<RequirementDto> {
    return this.request(`/api/requirements/${encodeURIComponent(id)}`);
  }

  async search(query: string, limit = 100): Promise<SearchResultDto[]> {
    const parameters = new URLSearchParams({ q: query, limit: String(limit) });
    const response = await this.request<{ items: SearchResultDto[] }>(`/api/search?${parameters.toString()}`);
    return response.items;
  }

  async listRuns(requirementId?: string): Promise<AgentRunDto[]> {
    const response = await this.request<{ items: AgentRunDto[] }>(
      requirementId
        ? `/api/runs?${new URLSearchParams({ requirementId }).toString()}`
        : '/api/runs',
    );
    return response.items;
  }

  async listAgentTrace(runId: string): Promise<AgentTraceEventDto[]> {
    const response = await this.request<{ items: AgentTraceEventDto[] }>(
      `/api/runs/${encodeURIComponent(runId)}/trace`,
    );
    return response.items;
  }

  async listRequirementAgentTrace(requirementId: string): Promise<AgentTraceEventDto[]> {
    const response = await this.request<{ items: AgentTraceEventDto[] }>(
      `/api/requirements/${encodeURIComponent(requirementId)}/trace`,
    );
    return response.items;
  }

  async listMessages(requirementId: string): Promise<RequirementMessageDto[]> {
    const response = await this.request<{ items: RequirementMessageDto[] }>(
      `/api/requirements/${encodeURIComponent(requirementId)}/messages`,
    );
    return response.items;
  }

  async listMessagePage(requirementId: string, options: { limit?: number; before?: number; after?: number } = {}): Promise<{
    items: RequirementMessageDto[];
    hasMore: boolean;
  }> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 100) });
    if (options.before !== undefined) query.set('before', String(options.before));
    if (options.after !== undefined) query.set('after', String(options.after));
    return this.request(`/api/requirements/${encodeURIComponent(requirementId)}/messages?${query}`);
  }

  async listAgentTimers(requirementId?: string): Promise<AgentTimerDto[]> {
    const response = await this.request<{ items: AgentTimerDto[] }>(
      requirementId
        ? `/api/requirements/${encodeURIComponent(requirementId)}/timers`
        : '/api/timers',
    );
    return response.items;
  }

  createAgentTimer(
    requirementId: string,
    input: { description: string; schedule: 'once' | 'recurring'; intervalSeconds: number },
  ): Promise<AgentTimerDto> {
    return this.request(`/api/requirements/${encodeURIComponent(requirementId)}/timers`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  cancelAgentTimer(requirementId: string, timerId: string): Promise<AgentTimerDto> {
    return this.request(
      `/api/requirements/${encodeURIComponent(requirementId)}/timers/${encodeURIComponent(timerId)}`,
      { method: 'DELETE' },
    );
  }

  async listPullRequests(requirementId?: string): Promise<PullRequestDto[]> {
    const response = await this.request<{ items: PullRequestDto[] }>(
      requirementId
        ? `/api/pull-requests?${new URLSearchParams({ requirementId }).toString()}`
        : '/api/pull-requests',
    );
    return response.items;
  }

  unregisterAgentPullRequest(input: { requirementId: string; repository: string; number: number }): Promise<PullRequestDto> {
    return this.request('/api/agent/pull-requests', { method: 'DELETE', body: JSON.stringify(input) });
  }

  async listReviewRequests(pullRequestId?: string): Promise<ReviewRequestDto[]> {
    const response = await this.request<{ items: ReviewRequestDto[] }>(
      pullRequestId
        ? `/api/review-requests?${new URLSearchParams({ pullRequestId }).toString()}`
        : '/api/review-requests',
    );
    return response.items;
  }

  createRequirement(input: { title: string; description: string } & AgentConfiguration): Promise<RequirementDto> {
    return this.request('/api/requirements', { method: 'POST', body: JSON.stringify(input) });
  }

  async listSandboxes(): Promise<SandboxDto[]> {
    const response = await this.request<{ items: SandboxDto[] }>('/api/sandboxes');
    return response.items;
  }

  createLocalExecution(input: { name: string; cwd: string }): Promise<SandboxDto> {
    return this.request('/api/sandboxes', { method: 'POST', body: JSON.stringify({ kind: 'local', ...input }) });
  }

  createSandbox(input: { name: string; domain?: string; apiKey: string;
    providerSandboxId?: string; template?: string; environmentVariables?: Record<string, string | null> }): Promise<SandboxDto> {
    return this.request('/api/sandboxes', { method: 'POST', body: JSON.stringify({ kind: 'e2b', ...input }) });
  }

  updateWorkspace(id: string, input: { name?: string; cwd?: string; domain?: string;
    apiKey?: string; environmentVariables?: Record<string, string | null> }): Promise<SandboxDto> {
    return this.request(`/api/sandboxes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
  }

  checkSandboxHealth(id: string): Promise<SandboxDto> {
    return this.request(`/api/sandboxes/${encodeURIComponent(id)}/health`);
  }

  pauseSandbox(id: string): Promise<SandboxDto> {
    return this.request(`/api/sandboxes/${encodeURIComponent(id)}/pause`, { method: 'POST' });
  }

  resumeSandbox(id: string): Promise<SandboxDto> {
    return this.request(`/api/sandboxes/${encodeURIComponent(id)}/resume`, { method: 'POST' });
  }

  deleteSandbox(id: string): Promise<void> {
    return this.request(`/api/sandboxes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  updateRequirementAgentConfiguration(
    id: string,
    input: RequirementAgentConfigurationUpdate,
  ): Promise<RequirementDto> {
    return this.updateRequirement(id, input);
  }

  updateRequirement(id: string, input: RequirementUpdate): Promise<RequirementDto> {
    return this.request(`/api/requirements/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  deleteRequirement(id: string): Promise<void> {
    return this.request(`/api/requirements/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  startRequirement(id: string, message?: string, attachmentIds: string[] = []): Promise<RequirementActionAcceptedDto> {
    return this.action(id, 'start', {
      ...(message ? { message } : {}),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    });
  }

  replyToRequirement(
    id: string,
    message: string,
    attachmentIds: string[] = [],
  ): Promise<{
    accepted: true;
    queued: boolean;
    message: RequirementMessageDto;
    requirement: RequirementDto;
  }> {
    return this.action(id, 'reply', { message, attachmentIds });
  }

  stopRequirement(id: string): Promise<{ accepted: true; runId: string }> {
    return this.action(id, 'interrupt', { mode: 'stop' });
  }

  async uploadMessageAttachment(requirementId: string, file: File): Promise<MessageAttachmentDto> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/requirements/${encodeURIComponent(requirementId)}/attachments`, {
        method: 'POST',
        headers: {
          'content-type': file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name || 'attachment'),
        },
        body: file,
      });
    } catch {
      throw new AgentManagerApiError(`Unable to connect to Agent Manager: ${this.baseUrl}`, 0);
    }
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new AgentManagerApiError(body.error || `Attachment upload failed: ${response.status}`, response.status);
    return body as MessageAttachmentDto;
  }

  attachmentUrl(id: string, download = false): string {
    return `${this.baseUrl}/api/attachments/${encodeURIComponent(id)}${download ? '?download=1' : ''}`;
  }

  requestReview(id: string, configuration: AgentConfiguration): Promise<{
    accepted: true;
    reviewRequest: ReviewRequestDto | null;
    run: AgentRunDto | null;
  }> {
    return this.request(`/api/pull-requests/${encodeURIComponent(id)}/review-requests`, {
      method: 'POST',
      body: JSON.stringify(configuration),
    });
  }

  confirmRequirement(id: string): Promise<RequirementDto> {
    return this.action(id, 'confirm', {});
  }

  retryRequirement(id: string): Promise<RequirementActionAcceptedDto> {
    return this.action(id, 'start', { message: 'Continue the previously failed task. Inspect the current repository state first, then finish the remaining work and run the necessary tests.' });
  }

  connectEvents(callbacks: {
    onEvent: (event: ManagerEventDto) => void;
    onOpen: () => void;
    onError: () => void;
  }): () => void {
    const source = new EventSource(`${this.baseUrl}/api/events`);
    const listener = (raw: Event) => {
      try {
        const event = raw as MessageEvent<string>;
        callbacks.onEvent(JSON.parse(event.data) as ManagerEventDto);
      } catch {
        // Ignore malformed event payloads; the next valid event or manual refresh repairs state.
      }
    };
    for (const type of MANAGER_EVENT_TYPES) source.addEventListener(type, listener);
    source.onopen = callbacks.onOpen;
    source.onerror = callbacks.onError;
    return () => {
      for (const type of MANAGER_EVENT_TYPES) source.removeEventListener(type, listener);
      source.close();
    };
  }

  private action<T>(id: string, action: string, body: Record<string, unknown>): Promise<T> {
    return this.request(`/api/requirements/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      const headers = new Headers(init?.headers);
      headers.set('content-type', 'application/json');
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
      });
    } catch {
      throw new AgentManagerApiError(`Unable to connect to Agent Manager: ${this.baseUrl}`, 0);
    }
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new AgentManagerApiError(body.error || `Agent Manager returned ${response.status}`, response.status);
    return body as T;
  }
}
