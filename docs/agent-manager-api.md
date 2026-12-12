# Agent Manager HTTP API Reference

This document describes the HTTP API exposed by Agent Manager. It is intended for the Web dashboard, automation scripts, and RD Agents started by Agent Manager.

For message delivery, Run recovery, and review-loop semantics, see [HTTP and Event Protocol](protocol.md). For the domain model and state machines, see [Architecture and Domain Model](architecture.en.md).

## 1. Getting started

Agent Manager listens on 127.0.0.1:4310 by default. Its API base URL is:

~~~text
http://127.0.0.1:4310/api
~~~

By default, Agent Manager uses the authenticated local GitHub CLI every 30 seconds to synchronize state, comments, reviews, inline review comments, CI failures, and merge conflicts. It polls registered PRs whose last stored state is Draft or Open, so it can discover Draft-to-Open transitions as well as transitions to Closed or Merged. Once a terminal state is persisted, later polls skip the PR. Change `pullRequestReconcileIntervalSeconds` through the configuration API or dashboard; use `0` to disable polling. The compatible `--pr-reconcile-interval SECONDS` option overrides the file for the launched process only. Reconciliation messages are exposed and delivered through the Requirement conversation and SSE endpoints documented here.

Check the service and bound workspace first:

~~~bash
curl http://127.0.0.1:4310/api/health
~~~

~~~json
{
  "ok": true,
  "workspaceRoot": "/path/to/workspace"
}
~~~

Requests and responses use JSON except for attachment uploads and SSE. JSON request bodies are limited to 1 MB. Attachment uploads use a raw binary body and are limited to 20 MB per file. The API currently has no version prefix.

Unrecognized `/api` paths and unsupported non-`OPTIONS` methods return a JSON 404 response. They are never routed to the bundled Web dashboard, even when its generated files are present. Preflight `OPTIONS` requests return 204.

The service listens only on the loopback interface by default and currently has no authentication. Assess the risk before exposing it. Changes to `host`, `port`, and `allowedOrigin` are persisted through the configuration API and require a restart.

[Tailscale Serve](tailscale.md) can expose the bundled dashboard and this API through one private HTTPS origin while the Manager stays on loopback. Browser API and SSE requests use that origin; no `--allow-origin` override is needed for this setup. CORS configuration is not authentication. Tailscale access policy controls who can reach the service, and every allowed caller has full Manager access. Agent Manager does not interpret Tailscale identity headers as application authorization.

## 2. Endpoint summary

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/health | Check service health |
| GET | /api/workspace | Read the bound workspace and data paths |
| GET | /api/configuration | Read desired Agent Manager configuration and restart status |
| PATCH | /api/configuration | Validate, persist, and apply configuration changes |
| GET | /api/native-auth | List saved Native Agent API profiles without secrets |
| POST | /api/native-auth/profiles | Save a Native Agent API profile |
| PUT | /api/native-auth/profiles/:id | Replace a saved API profile |
| DELETE | /api/native-auth/profiles/:id | Remove an unused API profile |
| GET | /api/agent-models | Read cached Codex, Claude Code, and Native Agent model options |
| POST | /api/agent-models/refresh | Refresh provider model options immediately |
| GET | /api/usage/quotas | Read account quota windows for the headless providers |
| POST | /api/usage/quotas/refresh | Refresh both providers' quota windows |
| GET | /api/usage/statistics | Read retained Codex and Claude Code Run token aggregates |
| GET | /api/sandboxes | List Default workspace, named local workspaces, and E2B sandboxes |
| POST | /api/sandboxes | Create a named local workspace or provision/attach E2B |
| PATCH | /api/sandboxes/:id | Update a named local workspace or E2B sandbox |
| GET | /api/sandboxes/:id/health | Refresh an E2B sandbox's observed state |
| POST | /api/sandboxes/:id/pause | Pause an idle E2B sandbox |
| POST | /api/sandboxes/:id/resume | Resume an E2B sandbox |
| DELETE | /api/sandboxes/:id | Remove an unbound local workspace or kill and remove an unbound E2B sandbox |
| GET | /api/search | Hybrid-search Requirements, conversations, and Pull Requests |
| GET | /api/requirements | List Requirements with their RD Sessions |
| GET | /api/requirements/:id | Read one Requirement with its RD Session |
| POST | /api/requirements | Create a Requirement and RD Session |
| PATCH | /api/requirements/:id | Change a TODO Requirement's Agent provider, model, reasoning effort, or workspace |
| DELETE | /api/requirements/:id | Remove a TODO Requirement |
| POST | /api/requirements/:id/start | Start or retry a Requirement |
| POST | /api/requirements/:id/reply | Send a human conversation message |
| POST | /api/requirements/:id/interrupt | Interrupt the current RD Run |
| POST | /api/requirements/:id/confirm | Confirm Requirement completion |
| GET | /api/requirements/:id/messages | Read the complete Requirement conversation |
| GET | /api/requirements/:id/trace | Read the normalized execution trace across all RD Runs in a Requirement's Session |
| GET | /api/timers | List Agent Timers across the workspace |
| GET | /api/requirements/:id/timers | List Agent Timers for a Requirement |
| POST | /api/requirements/:id/timers | Create a one-time or recurring Agent Timer |
| DELETE | /api/requirements/:id/timers/:timerId | Cancel an active Agent Timer |
| POST | /api/requirements/:id/attachments | Upload a conversation attachment |
| GET | /api/attachments/:id | Read or download an attachment |
| GET | /api/sessions | List RD Sessions |
| GET | /api/runs | List RD and Reviewer Runs |
| GET | /api/runs/:id/trace | Read the normalized execution trace for one Run |
| GET | /api/pull-requests | List registered Pull Requests |
| POST | /api/pull-requests/:id/review-requests | Request a PR review |
| GET | /api/review-requests | List Review Requests |
| GET | /api/events | Subscribe to the resumable SSE stream |
| POST | /api/agent/pull-requests | Register or update a PR from an RD Agent |
| DELETE | /api/agent/pull-requests | Unregister a PR belonging to the current Requirement |
| POST | /api/agent/requirements/:id/artifacts | Publish an RD output as a conversation attachment |
| POST | /api/agent/requirements | Propose a follow-up Requirement from an RD Agent |
| POST | /api/agent/requirements/:id/action | Apply a lifecycle action to a Requirement proposed by the current RD Agent |
| GET | /api/agent/requirements/:id/related | List a source Requirement's direct parent and children |
| POST | /api/agent/requirements/:id/related/:targetId/messages | Message another Requirement's RD Agent by ID |

URL-encode IDs used in path parameters. Requirement, Session, Run, PR, and ReviewRequest lists are ordered with the most recently updated or created items first. Messages and events are ordered by ascending sequence number. List responses use:

~~~json
{
  "items": []
}
~~~

List endpoints do not currently support pagination. A cursorless GET /api/events connection receives only new events; a connection with a replay cursor receives at most 200 persisted events before continuing with live events.

## 3. Data models

All timestamps are ISO 8601 strings. Values that do not yet exist are returned as null rather than omitted.

### 3.1 Requirement

~~~ts
interface Requirement {
  id: string;                         // req_<uuid>
  title: string;
  description: string;
  status: 'todo' | 'doing' | 'waiting_confirmation' | 'done' | 'cancelled';
  provider: 'codex' | 'claude-code' | 'native-agent';
  model: string | null;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
  sandboxId: string | null;
  createdBy: 'human' | 'rd_agent';
  parentRequirementId: string | null;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  session: AgentSession;
}
~~~

Requirement query and creation responses always embed the uniquely bound session.

### 3.2 AgentSession

~~~ts
interface AgentSession {
  id: string;                         // ses_<uuid>
  requirementId: string;
  provider: 'codex' | 'claude-code' | 'native-agent';
  nativeSessionId: string | null;
  state: 'idle' | 'running' | 'waiting_human' | 'failed' | 'completed';
  lastError: string | null;
  lastConsumedMessageSequence: number;
  pendingMessageCount: number;
  queuedMessageCount: number;
  autoResumePaused: boolean;
  createdAt: string;
  updatedAt: string;
}
~~~

nativeSessionId is the Codex or Claude Code session ID, or a pi-durable conversation ID for Native Agent. pendingMessageCount is the number of external messages that RD has not successfully consumed. queuedMessageCount excludes input already assigned to the active RD Run, so it reports messages waiting for a subsequent Run or Steering. Outside an active Run it equals pendingMessageCount. autoResumePaused is set by an explicit Stop and persists until an explicit start or human reply.

### 3.3 AgentRun

~~~ts
interface AgentRun {
  id: string;                         // run_<uuid>
  requirementId: string;
  sessionId: string | null;           // null for Reviewer Runs
  role: 'rd' | 'reviewer';
  provider: 'codex' | 'claude-code' | 'native-agent';
  model: string | null;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
  status: 'running' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  taskSummary: string;
  nativeSessionId: string | null;
  exitCode: number | null;
  error: string | null;
  inputFromSequence: number | null;
  inputToSequence: number | null;
  startedAt: string;
  finishedAt: string | null;
}
~~~

inputFromSequence and inputToSequence record the Requirement-message range captured by an RD Run. Both are null for Reviewer Runs.

### 3.4 AgentTraceEvent

~~~ts
interface AgentTraceEvent {
  id: string;                         // trc_<uuid>
  runId: string;
  sequence: number;                   // backing ManagerEvent ID; monotonic within the Run
  kind: 'lifecycle' | 'reasoning' | 'assistant_message' | 'tool_call' | 'tool_result' | 'error';
  status: 'started' | 'completed' | 'failed' | null;
  title: string;
  detail: string | null;              // normalized Provider detail, capped at 64 KiB
  toolName: string | null;
  toolCallId: string | null;
  nativeType: string | null;          // Provider event type for diagnostics
  createdAt: string;
}
~~~

Trace events preserve Provider-emitted progress such as reasoning summaries, tool calls, command output, tool results, Agent messages, and lifecycle/errors. They contain normalized fields rather than exposing the Provider's private JSON schema directly. Each trace is stored once as the payload of its durable `run.trace.appended` ManagerEvent; the Run and Requirement trace endpoints project those events instead of maintaining a second trace table.

### 3.5 RequirementMessage

~~~ts
interface RequirementMessage {
  id: string;                         // msg_<uuid>
  requirementId: string;
  sessionId: string;
  runId: string | null;
  sourceRequirementId: string | null; // sender for a message from another RD Agent
  author: 'human' | 'rd_agent' | 'reviewer' | 'jev' | 'system';
  body: string;
  attachments: MessageAttachment[];
  sequence: number;
  deliverToRd: boolean;
  createdAt: string;
}

interface MessageAttachment {
  id: string;                         // att_<uuid>
  requirementId: string;
  messageId: string | null;
  fileName: string;
  kind: 'image' | 'file';
  mediaType: string;
  byteSize: number;
  createdAt: string;
}
~~~

sequence increases monotonically within a Requirement. deliverToRd=true means RD must consume the message. A Requirement's own RD output is never delivered back to itself. Messages explicitly sent by another RD Agent have author=rd_agent, identify the sender through sourceRequirementId, and use deliverToRd=true in the target conversation.

### 3.6 PullRequest

~~~ts
interface PullRequest {
  id: string;                         // pr_<uuid>
  requirementId: string;
  repository: string;                 // owner/repository
  number: number;
  url: string;
  title: string;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  status: 'draft' | 'open' | 'closed' | 'merged';
  createdAt: string;
  updatedAt: string;
}
~~~

The lowercase repository key + number is the idempotency key for a PR. Repository casing does not change identity or bypass Requirement ownership checks.

### 3.7 ReviewRequest

~~~ts
interface ReviewRequest {
  id: string;                         // rev_<uuid>
  pullRequestId: string;
  runId: string;
  provider: 'codex' | 'claude-code' | 'native-agent';
  model: string | null;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
  targetHeadSha: string;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  requestedBy: 'human';
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
~~~

Agent Manager captures targetHeadSha when a review starts, so the ReviewRequest records the revision it represents. A timed-out Reviewer has AgentRun.status=timed_out and normalized ReviewRequest.status=failed.

### 3.8 Agent model catalog

~~~ts
interface AgentModelCatalog {
  refreshIntervalSeconds: number;    // 86400
  providers: Array<{
    provider: 'codex' | 'claude-code' | 'native-agent';
    models: Array<{
      id: string;                    // value passed to --model
      displayName: string;
      description: string | null;
    }>;
    refreshedAt: string | null;
    stale: boolean;
  }>;
}
~~~

`stale=true` means the latest provider refresh failed or has not completed. Previously discovered values, or provider-safe fallbacks, remain in `models`.

### 3.9 AgentTimer

~~~ts
interface AgentTimer {
  id: string;                         // tmr_<uuid>
  requirementId: string;
  description: string;                // follow-up delivered to the RD Agent
  messageAuthor: 'system' | 'jev';     // author of the delivered message
  schedule: 'once' | 'recurring';
  intervalSeconds: number;
  status: 'active' | 'completed' | 'cancelled';
  nextFireAt: string | null;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string;
}
~~~

An active timer always has `nextFireAt`. A one-time timer becomes completed after delivery. A recurring timer remains active and advances to its next future occurrence until it is cancelled or its Requirement becomes done or cancelled. `AgentTimer` is the persisted configuration resource; the built-in `timer` Agent Trigger executes due timers through the shared trigger-delivery framework.

### 3.10 SearchResult

~~~ts
interface SearchResult {
  kind: 'requirement' | 'message' | 'pull_request';
  sourceId: string;
  requirementId: string;
  title: string;
  excerpt: string;
  score: number;             // blended full-text and vector score
  fullTextScore: number;
  vectorScore: number;
  updatedAt: string;
}
~~~

Search results are document-level matches. `requirementId` lets clients group a matching conversation message or Pull Request under its owning Requirement.

## 4. Query endpoints

### GET /api/health

Returns service status, the installed Code Factory version, and the workspace bound at Agent Manager startup.

Success: 200 OK

~~~json
{
  "ok": true,
  "version": "0.1.0",
  "workspaceRoot": "/path/to/workspace"
}
~~~

### GET /api/workspace

Success: 200 OK

~~~json
{
  "root": "/path/to/workspace",
  "databasePath": "/home/user/.code-factory/workspaces/7a60b5f8c3d94945/factory.sqlite",
  "logFilePath": "/home/user/.code-factory/workspaces/7a60b5f8c3d94945/logs/agent-manager.log"
}
~~~

logFilePath is a stable symlink to the active log; physical files rotate by date and size.

### GET /api/configuration

Returns the configuration file path, file-backed desired values, and any fields saved for the next restart. Process-local CLI and environment overrides are effective for the current launch but do not replace these values.

`jevApiKey` is always returned as `null`; `jevApiKeyConfigured` reports whether a key is present. The key is also redacted from configuration SSE events.

~~~json
{
  "path": "/home/user/.code-factory/workspaces/7a60b5f8c3d94945/config.json",
  "values": {
    "host": "127.0.0.1",
    "port": 4310,
    "allowedOrigin": "http://localhost:3000",
    "openDashboard": false,
    "databasePath": null,
    "jevApiKey": null,
    "pullRequestReconcileIntervalSeconds": 30,
    "cancelledRequirementRetentionDays": 7,
    "doneRequirementRetentionDays": 365,
    "attachmentRetentionDays": 7,
    "logLevel": "info",
    "logFilePath": null,
    "logMaxSize": "20m",
    "logMaxFiles": "14d"
  },
  "jevApiKeyConfigured": false,
  "restartRequired": false,
  "restartRequiredFields": []
}
~~~

### PATCH /api/configuration

Accepts any subset of `values`. The patch is merged into the file-backed desired values and the complete validated document is atomically written; unrelated launch-only overrides are never persisted. `pullRequestReconcileIntervalSeconds`, `cancelledRequirementRetentionDays`, `doneRequirementRetentionDays`, `attachmentRetentionDays`, `logLevel`, and `jevApiKey` apply immediately. All other fields are persisted, returned in `restartRequiredFields`, and apply on restart.

~~~bash
curl -X PATCH http://127.0.0.1:4310/api/configuration \
  -H 'Content-Type: application/json' \
  -d '{"pullRequestReconcileIntervalSeconds":10,"logLevel":"debug"}'
~~~

`port` must be an integer from 1 to 65535. The reconcile interval must be an integer from 0 to 2147483 seconds, the largest whole-second delay supported by Node.js timers. Each Requirement retention value must be an integer from 0 to 36500 days; `0` deletes matching Requirements as they become terminal. Updating either retention value triggers a scan immediately, in addition to the startup and daily scans. A terminal Requirement with any running Run is deferred; a zero-day purge is retried immediately when that Run finishes. Requirement-linked domain records are deleted in one transaction; pending attachment-file deletions are persisted as tombstones and retried until the file is absent.

`attachmentRetentionDays` accepts integers from `1` to `36500` (default `7`). It expires uploaded and Agent-published files by `createdAt`, including uploads not yet bound to a message. Startup, daily scans, and saving this setting reclaim expired attachment metadata and files, preserving Requirements and message text. Requirements with any running RD or Reviewer Run defer attachment expiry until a later scan. Deletion tombstones are committed with metadata removal and failed file deletions are retried on subsequent scans. Expired attachment IDs return 404. Increasing retention cannot restore deleted attachments.

`logLevel` accepts `debug`, `info`, `warn`, `error`, or `silent`. Paths and origins accept a non-empty string or `null`; a null database or log path selects its workspace default, while a null origin disables CORS. Unknown fields return 400 Bad Request.

Set `jevApiKey` to a non-empty string to enable Jev decisions, or to `null` or `""` to disable them. The key is stored in the workspace configuration file and never echoed by this API. When a successful, failed, or timed-out RD Run leaves a Requirement waiting for confirmation, Jev evaluates the Requirement title and description, Run status, and three latest conversation messages, including each author's identity, if no messages arrived after that Run captured its input and there are no active Reviewer Runs or timers. A failed or timed-out Run does not need an RD reply for Jev to consider recovery; its System error message is part of the conversation. Attempted input remains pending after failure and is delivered again on retry, but does not suppress Jev's decision. Jev can leave the session waiting, send `continue.` immediately as Jev, or create a one-time timer to send `continue.` as Jev after 1–60 minutes. Cancelled Runs do not trigger Jev. Further immediate or delayed Jev continuations are skipped when the two most recent RD Runs both failed or timed out, regardless of their error text. Reviewer Runs are ignored, and a successful or cancelled RD Run breaks the streak; failures from before that point do not count. The limit survives Manager restarts, preserves the input cursor and pending messages, and still permits explicit human retries. Another failed manual attempt retains the streak. Jev failures leave the normal waiting flow intact.

### Native Agent API profiles

The dashboard runtime settings panel saves multiple API profiles in the owner-only `native-agent-auth.sqlite` file, outside workspace configuration and Requirement data. Each item contains `format` (`openai` for an OpenAI-compatible chat completions API, or `anthropic` for Anthropic Messages), `baseUrl`, `apiKey`, and `modelName`. `baseUrl` must be an absolute HTTP(S) URL without embedded credentials, query, or fragment. OpenAI-compatible endpoints usually include `/v1`.

`GET /api/native-auth` returns `{ "items": [{ "id", "format", "baseUrl", "modelName" }] }`. `POST /api/native-auth/profiles` accepts the four fields above and returns the saved metadata with HTTP 201. `PUT /api/native-auth/profiles/:id` requires `format`, `baseUrl`, and `modelName`; omit `apiKey` or pass an empty value to keep the saved key. Unknown IDs return 404. No response contains the API key. `DELETE /api/native-auth/profiles/:id` returns 204, or 409 if any Requirement still selects the item. Saved changes apply to subsequent Native Agent Runs without a restart. Subscription login endpoints are unavailable.

A Native Agent Requirement stores the selected item in `model` as `profile:<id>`; the server validates the reference on create and TODO configuration updates. Previously saved OpenAI and Anthropic API keys become `legacy-openai` and `legacy-anthropic` profiles. An existing Requirement with a direct `openai/...` or `anthropic/...` model can still use the migrated key or an API key from `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`.

### GET /api/agent-models

Returns the in-memory provider model catalog. Agent Manager refreshes it at startup and every 24 hours. Codex discovery uses the authenticated local CLI. Claude discovery uses the configured API or gateway when possible and otherwise returns Claude Code rolling aliases and environment-configured model IDs. Native Agent lists pi-ai OpenAI and Anthropic models using `provider/model` IDs. Refresh failures do not fail this endpoint; the affected provider is returned with `stale=true` and its last usable models.

Success: 200 OK with `AgentModelCatalog`.

### POST /api/agent-models/refresh

Immediately refreshes all providers, bypassing the 24-hour cache interval, and returns the resulting `AgentModelCatalog` with HTTP 200. No request body is required. Concurrent refreshes share the in-flight discovery. Provider failures retain their last usable models and return `stale=true`; other providers still update. The existing `agent_models.updated` event broadcasts changed catalog snapshots to connected dashboards. The configuration dialog uses this endpoint and applies the returned options without saving configuration or restarting the Manager.

For Codex, discovery refreshes the CLI catalog with `codex debug models` before reading the app-server picker list, since `model/list` can return cached models. A supported refresh command that fails does not fall back to a successful cached lookup. Older CLIs that explicitly lack this command retain their existing `model/list` behavior; upgrade Codex if that CLI's cache omits newly released models.

### GET /api/search

Searches non-cancelled Requirements, complete Requirement conversations, and registered Pull Request titles and metadata. A case-insensitive query beginning with `req_` followed by an ID prefix, a displayed short ID such as `REQ-8D66E422`, or a bare prefix of at least eight hexadecimal characters such as `8d66e422`, directly looks up matching Requirements. A registered GitHub Pull Request URL (including an optional trailing slash, query string, or fragment) directly looks up its PR and owning Requirement. Direct matches use SQLite indexes and skip full-text and vector ranking. If direct lookup finds no match, the query falls back to hybrid search. Other queries combine full-text matching with cosine similarity over locally generated word and character n-gram vectors. When the Node.js SQLite build includes FTS5, its trigram rank also contributes; deterministic in-process full-text matching keeps the endpoint available on builds without FTS5. Indexing and search are local and do not require an external embedding service. Existing SQLite records are indexed automatically when Agent Manager starts.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| q | string | yes | Non-empty query of at most 500 characters |
| limit | integer | no | Result count from 1 to 200; defaults to 50 |

~~~bash
curl 'http://127.0.0.1:4310/api/search?q=database%20deadlock&limit=20'
~~~

Success: 200 OK with `{"items": SearchResult[]}`. Direct ID matches are ordered by most recent update; all direct matches have `score` and `fullTextScore` equal to 1 and `vectorScore` equal to 0. Hybrid results are ordered by descending score, with at most two hits of each kind per Requirement so a long conversation cannot crowd every other result out. Invalid queries return 400 Bad Request.

### GET /api/requirements

Returns every non-cancelled Requirement, including its AgentSession.

Success: 200 OK with {"items": Requirement[]}.

### GET /api/requirements/:id

Returns one Requirement with its current RD Session. Returns 404 Not Found for an unknown Requirement. This endpoint is the compatibility fallback for clients that receive an older SSE payload without the affected Requirement snapshot; current events carry persisted resources directly.

### GET /api/sessions

Returns all RD Sessions.

Success: 200 OK with {"items": AgentSession[]}.

### GET /api/usage/quotas

Returns HTTP 200 with `{ providers: ProviderQuota[] }`. The Manager queries the local CLIs concurrently and caches results in memory for 60 seconds. Account windows follow the provider's reset schedule and can include activity outside Code Factory. The response excludes credentials, account identifiers and raw CLI output.

~~~ts
interface ProviderQuota {
  provider: 'codex' | 'claude-code';
  status: 'available' | 'unavailable' | 'stale';
  refreshedAt: string | null;
  windows: Array<{ minutes: number; usedPercent: number; resetsAt: string | null }>;
}
~~~

Times are ISO 8601 strings. A 7-day window has 10080 minutes, a 5-hour window has 300. Each window reports a percentage from 0 to 100. Missing windows have no implied value. An unavailable provider has an empty list and a null timestamp. A failed query may return the last snapshot as `stale` with its original timestamp. Discard expired values when displaying the current window.

### POST /api/usage/quotas/refresh

Bypasses the cache and returns the same response as GET. No request body is needed. Concurrent requests share the same in-flight query.

### GET /api/usage/statistics

Accepts optional `days=7` (default) or `days=30` and optional `provider=codex` or `provider=claude-code`. Omitting the provider includes both. Invalid values return HTTP 400. The time range includes today and the preceding calendar days in the Manager's local time zone. Each Run contributes to its start date, including any observations received while still running.

~~~ts
interface Counts {
  runs: number;
  recorded: number;
  input: number;
  output: number;
  cached: number | null;
}
interface Group extends Counts {
  key: string;
  label: string | null;
  provider?: 'codex' | 'claude-code';
}
interface UsageStatistics {
  timeZone: string;
  total: Counts;
  daily: Array<Counts & { date: string }>;
  requirements: Group[];
  models: Group[];
  roles: Group[];
}
~~~

HTTP 200 returns `UsageStatistics`. The total and chronological daily rows (YYYY-MM-DD) count every matching retained Run in `runs`. Only the `recorded` Runs with token observations contribute to token sums and rankings. Zero recorded Runs means no token data. Counts can be partial for interrupted or resumed Runs. Add input and output for total tokens. Cached reads are a subset of input and are null when any included reading lacks that detail.

Groups are ranked by descending total tokens. Requirement keys are IDs and cancelled Requirements have a null label. Role keys are `rd` and `reviewer`. Model keys are opaque and scoped to the returned provider, with a null label for an unknown model. A Run using several models counts once for each model and once in the overall total.

### GET /api/runs

Optional query parameters:

| Parameter | Type | Meaning |
| --- | --- | --- |
| requirementId | string | Return only Runs for this Requirement |

Success: 200 OK with {"items": AgentRun[]}. An unknown requirementId returns an empty array.

### GET /api/runs/:id/trace

Returns one Run's trace in ascending sequence order. Trace capture is available for new Runs; Runs created before this feature may return an empty list.

Success: 200 OK with `{"items": AgentTraceEvent[]}`. Returns 404 Not Found for an unknown Run.

### GET /api/requirements/:id/trace

Returns the trace events for all RD Runs in one Requirement's persistent Session. Reviewer Runs are not part of the Session and are excluded. The endpoint reads the canonical `run.trace.appended` ManagerEvents directly, so clients can load a complete Session timeline with one request instead of fetching every Run separately. The dashboard orders the combined events by `createdAt`, using `sequence` to break ties, and appends live SSE events to the same timeline.

Success: 200 OK with `{"items": AgentTraceEvent[]}`. Returns 404 Not Found for an unknown Requirement.

### GET /api/requirements/:id/messages

Returns the complete Requirement conversation ordered by ascending sequence when called without query parameters. For dashboard paging, `limit` (1–200, default 100) returns the latest messages. `before=<sequence>` returns older messages, and `after=<sequence>` returns newer messages. `before` and `after` cannot be combined. Each page is ordered by ascending sequence; `hasMore` indicates whether another page exists in the requested direction.

Success: 200 OK with `{"items": RequirementMessage[]}` for the complete conversation, or `{"items": RequirementMessage[], "hasMore": boolean}` for a page. Returns 400 Bad Request for invalid paging parameters and 404 Not Found for an unknown Requirement.

### GET /api/timers

Returns every scheduled wake-up in the workspace, including active, completed, and cancelled records. Dashboard clients use each record's `requirementId` to show its associated Requirement.

Success: 200 OK with {"items": AgentTimer[]}.

### GET /api/requirements/:id/timers

Returns every scheduled wake-up for the Requirement, including completed and cancelled history.

Success: 200 OK with {"items": AgentTimer[]}. Returns 404 Not Found for an unknown Requirement.

### POST /api/requirements/:id/attachments

Uploads one attachment and returns MessageAttachment. The body is raw file bytes rather than JSON. X-File-Name contains the URI-encoded original filename. Files are limited to 20 MB. PNG, JPEG, GIF, and WebP are detected by signature as kind=image; all other content uses kind=file.

~~~bash
curl -X POST http://127.0.0.1:4310/api/requirements/req_.../attachments \
  -H 'Content-Type: text/plain' \
  -H 'X-File-Name: debug.log' \
  --data-binary @debug.log
~~~

Success: 201 Created. Include the returned ID in attachmentIds on a later start or reply request. A message supports up to six attachments. Attachments and their messages persist across Agent Manager restarts. Attachment files and metadata expire independently after `attachmentRetentionDays` (7 days by default), measured from upload time; message text remains.

### GET /api/attachments/:id

Returns attachment content. Safe raster images use Content-Disposition: inline. Other files are forced to download with attachment. With the optional `download=1` query parameter, every type uses Content-Disposition: attachment, including raster images. Every response includes X-Content-Type-Options: nosniff. Returns 404 Not Found for an unknown or reclaimed attachment.

### POST /api/agent/requirements/:id/artifacts

Publishes one output from any RD provider to its own Requirement conversation. Required query parameter `sourceSessionId` must match that Requirement's RD Session. The body is raw file bytes, `X-File-Name` is the URI-encoded download filename, and `Content-Type` supplies a MIME type. Files must be non-empty and at most 20 MB. Filename sanitization, raster signature detection, MIME normalization, attachment storage and retention follow the ordinary upload rules. Only PNG/JPEG/GIF/WebP signatures receive image previews; other data uses `kind=file` and forced download, including HTML and SVG. This endpoint accepts bytes, never a host path or E2B credentials.

Success: 201 Created with a `PublishedArtifact` receipt:

~~~json
{
  "messageId": "msg_...",
  "attachment": {
    "id": "att_...",
    "fileName": "report.csv",
    "kind": "file",
    "mediaType": "text/csv",
    "byteSize": 128
  },
  "downloadPath": "/api/attachments/att_...?download=1"
}
~~~

Attachment metadata and the new `rd_agent` message are written atomically. The message has an empty body, one attachment, `deliverToRd=false`, and the active RD Run ID when one exists. It emits the existing `message.created` event, persists across restarts, and does not start or queue another Run. The receipt excludes content, credentials and host paths. Clients resolve the relative download path against their Manager origin; the dashboard does this automatically. Returns 400 for missing/mismatched Session, empty or oversized data; 404 for an unknown Requirement; and 409 for DONE or CANCELLED Requirements. Mutations are never automatically retried; inspect the conversation after an ambiguous transport failure.

RD Agents use the CLI, which also checks that the host source is a regular file and bounds reads even if it grows:

~~~bash
code-factory-cli artifact publish --path /absolute/path/report.csv --name report.csv --media-type text/csv
~~~

### GET /api/pull-requests

Optional query parameters:

| Parameter | Type | Meaning |
| --- | --- | --- |
| requirementId | string | Return only PRs registered for this Requirement |

Success: 200 OK with {"items": PullRequest[]}. An unknown requirementId returns an empty array.

### GET /api/review-requests

Optional query parameters:

| Parameter | Type | Meaning |
| --- | --- | --- |
| pullRequestId | string | Return only ReviewRequests for this PR |

Success: 200 OK with {"items": ReviewRequest[]}. An unknown pullRequestId returns an empty array.

### GET /api/sandboxes

Returns `{ "items": Sandbox[] }`. The built-in `local` item is named `Default workspace` and uses the Agent Manager startup directory. It cannot be edited or deleted. Named local workspaces have `kind: "local"`, a distinct ID, name, and absolute `cwd` on the Manager host. An E2B record includes `kind: "e2b"`, `providerSandboxId`, `domain`, `credentialRef`, `environmentVariableNames` (sorted names only, never values), `repositoryUrl` and `cwd` (both null for new workspaces; legacy values are read-only), `template`, `status` (`running`, `paused`, `terminated`, `unreachable`, or `unknown`), and `checkedAt`. The key is never returned. Status is the last observation; use `/health` to refresh it. Legacy local worktrees are hidden, and old Requirement selections migrate to Default workspace. The API retains `sandboxId` for Requirement workspace selection for compatibility.

### POST /api/sandboxes

For a named local workspace, send `{ "kind": "local", "name": "Feature checkout", "cwd": "/absolute/path/to/checkout" }`. The directory must already exist on the Agent Manager host and differ from Default workspace. A missing directory returns 400 immediately and no workspace record is created. No worktree is created automatically.

For E2B, send `{ "kind": "e2b", "name": "Build sandbox", "domain": "e2b.example", "apiKey": "..." }`. Optional `domain` defaults to `e2b.app` when omitted, empty, or whitespace-only. Optional `template` defaults to `base`; supply `providerSandboxId` to connect to an existing sandbox. Provisioning only uses the E2B SDK to create/connect and read status. It does not read Git origin, clone code, inspect remote directories, or check Git, `gh`, or authentication. `cwd` and `repositoryUrl` are no longer configuration inputs and return 400 if supplied; new records save both as null. When the Native Agent runs, commands use the SDK default directory and it reuses or clones repositories as required by the task. Configure remote GitHub authentication when needed. Optional `environmentVariables` provides name/value pairs, for example `{ "GH_TOKEN": "...", "BUILD_MODE": "test" }`. Values live in the owner-only E2B credential database and are never returned in workspace responses; only their sorted names are returned. The API key is saved in a separate owner-only credential database and never returned or logged. A duplicate provider sandbox ID returns 409. Multiple Requirements may select the same sandbox.

### PATCH /api/sandboxes/:id

Updates a named workspace. Local workspaces accept `name` and/or `cwd`; the directory must exist on the Manager host and differ from Default workspace. A missing directory returns 400 and preserves the record. E2B workspaces accept `name`, `domain`, `apiKey`, and/or `environmentVariables`. Omitting `domain` keeps the saved domain; an empty or whitespace-only domain resets it to `e2b.app`. Environment variables use a patch: omitted names retain their values, string values replace them, and `null` removes a name. An empty object changes nothing; an empty string sets an empty value. Environment edits succeed even while the sandbox has active RD or Reviewer Runs and survive Manager restarts. Each Native RD or Reviewer tool command resolves a consistent set of the latest variables immediately before launch, including with cached connections, shared sandboxes, pause/resume, and continued conversations. Already started commands and background processes retain their original environment and must restart to use new values. Removing a variable stops passing its configured override; template defaults may still apply. Environment edits do not connect to or wake the sandbox. API key rotation preserves variables omitted from the patch. Variable names must match `[A-Za-z_][A-Za-z0-9_]*` and contain at most 128 characters; values must be strings without NUL. The resulting configuration supports at most 100 entries and 64 KiB of UTF-8 names and values. Local workspace endpoints do not accept these variables. `cwd` and `repositoryUrl` updates return 400. Changed E2B connection settings are verified through SDK connect/status before persistence. After verification, submitted fields and the environment patch merge into the latest stored workspace, preserving concurrent edits to omitted fields. If another request changes the connection credentials or an RD/Reviewer Run starts during verification, the pending update returns 409 and must be retried; repository contents and GitHub authentication are not inspected. A new key replaces the stored credential only after verification; omit `apiKey` to keep it. Existing directory and repository metadata remain unchanged for legacy workspaces. The provider sandbox ID and template cannot be changed in place. A workspace cannot change its directory or E2B connection while an RD or Reviewer Run is active. Default workspace returns 400.

### GET /api/sandboxes/:id/health

Uses the E2B SDK without resuming the sandbox and persists only the observed status and `checkedAt` on the latest workspace record, preserving settings and credential edits made while the lookup is pending. Returns the updated Sandbox. A missing E2B sandbox reports `terminated`; other provider lookup errors report `unreachable`.

### POST /api/sandboxes/:id/pause and /resume

Use the E2B SDK and return the refreshed Sandbox. Pausing is rejected with 409 while any selected Requirement has an active RD or Reviewer Run. This dashboard/API rule is unchanged by the Native RD `sandbox_pause` tool, which permits its own active RD Run but rejects other active RD Runs and every active Reviewer sharing that sandbox. Native sandbox lifecycle and host/remote file transfer tools are documented in [Native Agent tools](native-agent.md#native-tools-and-the-control-plane-boundary); they add no HTTP endpoints. Resume connects to the sandbox, including one paused by the provider timeout. For new sandboxes, Code Factory explicitly requests a 10-minute timeout, pause-on-timeout, and auto-resume instead of E2B's default kill-on-timeout policy. Attaching a sandbox does not change its lifecycle policy, so it may still be killed on timeout. Lazy connections may extend the deadline, but there is no Run-scoped heartbeat to keep long commands alive. Run completion and Manager shutdown do not automatically pause or kill sandboxes. See the [E2B lifecycle audit](e2b-lifecycle-audit.md).

### DELETE /api/sandboxes/:id

Removes a named local workspace record, or kills an E2B sandbox and removes its record. Returns 204. A workspace selected by any Requirement or used by an active RD or Reviewer Run returns 409. Deleting a local record does not delete its directory; deleting E2B removes its remote files. Default workspace cannot be deleted.

## 5. Requirement actions

### POST /api/requirements

Creates a human-authored Requirement and its uniquely bound RD Session. The Agent does not start automatically.

Request body:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| title | string | yes | Must be non-empty after trimming |
| description | string | yes | Must be non-empty after trimming |
| provider | string | yes | codex, claude-code, or native-agent |
| model | string | no | CLI model for headless providers; `profile:<id>` for a selected Native Agent API profile |
| reasoningEffort | string | no | low, medium, high, xhigh, or max; defaults to the selected provider's configuration |
| sandboxId | string | no | Workspace ID from `/api/sandboxes`; omit or use `local` for Default workspace. Codex and Claude Code RD support Default and named local workspaces; Native Agent also supports E2B |

~~~bash
curl -X POST http://127.0.0.1:4310/api/requirements \
  -H 'Content-Type: application/json' \
  -d '{
    "title": "Add an export timeout",
    "description": "Stop the child process and record the failure when the timeout expires",
    "provider": "codex",
    "model": "gpt-5.6",
    "reasoningEffort": "high"
  }'
~~~

Success: 201 Created with the new Requirement. Its initial status is todo and its Session state is idle.

### PATCH /api/requirements/:id

Changes a Requirement's title, description, or Agent configuration. The Requirement must be in `todo` or `waiting_confirmation` with no active RD Run. At least one field is required. Title and description can change only while TODO, and their updated values are used when the RD Session starts and in Requirement search. Agent configuration can also change while waiting for confirmation; the workspace cannot be changed directly then. Changing the provider updates its bound RD Session, clears the old provider's native session ID, and resets omitted model and reasoning effort fields to defaults for the new provider. The next Run starts a new native provider conversation with the Requirement title, description, and previous conversation messages; later Runs resume that conversation. Changing only model or reasoning effort keeps the provider's native session ID and resumes it on the next Run.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| title | string | no | Non-empty after trimming |
| description | string | no | Non-empty after trimming |
| provider | string | no | codex, claude-code, or native-agent |
| model | string or null | no | Headless model identifier or Native Agent `profile:<id>`; null restores the previous default behavior |
| reasoningEffort | string or null | no | low, medium, high, xhigh, or max; null restores the CLI default |
| sandboxId | string or null | no | Workspace ID; null or `local` restores Default workspace. Codex and Claude Code RD cannot select E2B |

~~~bash
curl -X PATCH http://127.0.0.1:4310/api/requirements/req_... \
  -H 'Content-Type: application/json' \
  -d '{"title":"Add an export timeout","description":"Stop the child process and record the failure"}'

curl -X PATCH http://127.0.0.1:4310/api/requirements/req_... \
  -H 'Content-Type: application/json' \
  -d '{"provider":"claude-code","model":"claude-sonnet-4-6","reasoningEffort":"high"}'
~~~

Success: `200 OK` with the updated Requirement. Returns `404 Not Found` for an unknown Requirement, `409 Conflict` when the Requirement is running or otherwise ineligible, and `400 Bad Request` for missing or invalid fields. The RD Agent CLI intentionally does not expose this mutation.

### DELETE /api/requirements/:id

Removes a Requirement that is still in `todo` from active lists by marking it `cancelled` and archiving its Session. The underlying records remain until the cancelled-Requirement retention period expires (7 days by default), then are deleted together. A Requirement cannot be deleted after execution starts.

Success: `204 No Content`. Returns `404 Not Found` for an unknown Requirement and `409 Conflict` unless the Requirement is still `todo`.

### POST /api/requirements/:id/start

Starts a Requirement that has not run, or retries a failed RD Session. Optional message and attachmentIds values are appended to the conversation before delivery in this or the next Run.

The request body may be empty or contain:

~~~json
{
  "message": "Reproduce the issue from the screenshot, then add a regression test.",
  "attachmentIds": ["att_..."]
}
~~~

Success: 202 Accepted

~~~json
{
  "accepted": true,
  "requirementId": "req_...",
  "action": "start",
  "requirement": {
    "id": "req_...",
    "status": "doing",
    "session": { "state": "running" }
  },
  "run": {
    "id": "run_...",
    "requirementId": "req_...",
    "status": "running"
  },
  "message": {
    "id": "msg_...",
    "requirementId": "req_...",
    "sequence": 1
  }
}
~~~

requirement is the persisted Requirement/Session state after acceptance. run is the active RD Run, or null if no Run is active. message is the persisted optional input, or null when the request supplied neither text nor attachments. These fields let clients render acceptance without waiting for unrelated workspace queries. Acceptance does not mean the background Run has completed. If the Session is already running, the endpoint still returns 202; optional input is queued for the next Run and no second concurrent RD Run is started. Track completion through SSE or the Run and Session query endpoints.

Returns 404 for an unknown Requirement and 409 Conflict for a done or cancelled Requirement.

### POST /api/requirements/:id/reply

Appends a human message to the Requirement conversation. An idle Session automatically starts an RD Run. If a Run is active, the reply automatically requests steering and delivers pending input in order, up to the reply. Each batch and the total unconfirmed input are limited to 12,000 UTF-16 code units of formatted conversation text. Confirmations free capacity for waiting messages within the same Run. When in-place steering is unsupported or an individual message exceeds the limit on a writable channel, Agent Manager cancels the Run and retries the unconsumed input in the same Session. If headless input closes before a reply can be sent, Codex startup fails with buffered replies, or a submission fails, the reply stays queued until the current Run settles. The request starts a follow-up after success, failure, or timeout unless an explicit Stop pauses automatic resumption. Unconfirmed input stays pending. Replying to a done Requirement changes it back to doing, clears completedAt, and starts a new Run in the original RD Session. Call the interrupt endpoint separately to stop and pause.

Request body:

~~~json
{
  "message": "Adjust the layout based on the screenshot.",
  "attachmentIds": ["att_..."]
}
~~~

Success: 202 Accepted

~~~json
{
  "accepted": true,
  "requirementId": "req_...",
  "action": "reply",
  "queued": true,
  "message": {
    "id": "msg_...",
    "requirementId": "req_...",
    "sessionId": "ses_...",
    "runId": null,
    "author": "human",
    "body": "Also cover retry after a timeout.",
    "sequence": 3,
    "deliverToRd": true,
    "createdAt": "2026-09-11T02:30:00.000Z"
  },
  "requirement": {
    "id": "req_...",
    "status": "doing",
    "session": {
      "state": "running",
      "pendingMessageCount": 1
    }
  }
}
~~~

message may be empty when attachmentIds is non-empty. requirement is the latest Requirement and RD Session snapshot after accepting the reply. queued reports whether the RD Session was running when the message arrived; it does not distinguish in-place delivery from a later Run. A reply that reactivates a done Requirement reports queued=false because it starts a new Run immediately. Empty text and attachments return 400. An unknown Requirement returns 404. A cancelled Requirement returns 409.

### POST /api/requirements/:id/interrupt

Controls the current Requirement's RD Run without appending a message. The optional request body is `{"mode":"stop"|"steer"}`; only an omitted mode defaults to `stop`, while an empty or invalid mode returns 400. The dashboard uses `stop` only; replies request steering automatically. The explicit `steer` mode remains available to API clients for RD-deliverable input not already assigned or submitted to the Run. Codex uses App Server `turn/steer`, Claude Code uses streaming stdin, and Native Agent submits `whenBusy: "steer"` to pi-durable. Messages waiting for capacity are sent in sequence as earlier input is confirmed. Steering interrupts and resumes with unconsumed input on a one-shot CLI or when a writable channel encounters an unsupported steering method or an individually oversized message. Once headless streaming input closes, `steer` queues a follow-up after the Run settles, including after failure or timeout. `stop` interrupts and pauses automatic RD resumption even when newer input is queued. Later Reviewer, Timer, or other Agent messages remain queued until an explicit start or human reply. The pause survives an Agent Manager restart. Headless CLI interruption terminates the complete tool-process tree; Native Agent calls pi-durable conversation abort.

~~~json
{
  "accepted": true,
  "requirementId": "req_...",
  "action": "interrupt",
  "runId": "run_..."
}
~~~

Success: `202 Accepted`. This acknowledges the action, not consumption by the CLI. Returns `409 Conflict` when no RD Run is active or `steer` has no newer input to deliver. A successful Run advances the message cursor through the input it confirmed; unconfirmed input stays queued for later delivery. A message is stored once in the Requirement conversation. Failed and timed-out RD Runs settle with the Requirement in `waiting_confirmation` and the Session in `failed`. When steering requested a follow-up after headless streaming input closed, the Session resumes with the same unconsumed input and the queued messages.

### POST /api/requirements/:id/confirm

Moves a Requirement from waiting_confirmation to done and its Session to completed. This includes a stopped or failed RD Run when a human has inspected the result and decides the work is complete. The request body may be omitted or be an empty object.

~~~bash
curl -X POST http://127.0.0.1:4310/api/requirements/req_.../confirm \
  -H 'Content-Type: application/json' \
  -d '{}'
~~~

Success: 200 OK with the updated Requirement. Returns 404 for an unknown Requirement or 409 when its status is not waiting_confirmation.

### POST /api/requirements/:id/timers

Creates a persistent timer for an active Requirement. The first occurrence is the requested interval after creation. Each occurrence appends a System message containing the timer ID, schedule, and description; an idle RD Session starts immediately unless an explicit Stop paused automatic resumption, in which case the message remains queued. A running Session queues the message for its next Run. Recurring messages also tell the RD Agent how to cancel the timer when the follow-up is complete. Jev-created one-time timers use `messageAuthor='jev'` and deliver `continue.` directly; timers created through this endpoint use `messageAuthor='system'`.

~~~json
{
  "description": "Check compiler status",
  "schedule": "recurring",
  "intervalSeconds": 3600
}
~~~

`description` is required after trimming and must contain 1 through 500 characters. `schedule` must be `once` or `recurring`. `intervalSeconds` must be a whole number from 60 through 31536000. Success: 201 Created with the AgentTimer. Returns 404 for an unknown Requirement and 409 for a done or cancelled Requirement.

### DELETE /api/requirements/:id/timers/:timerId

Cancels an active Agent Timer owned by the Requirement. Success: 200 OK with the cancelled AgentTimer. Returns 404 when either ID is unknown or the timer belongs to another Requirement, and 409 when the timer is already completed or cancelled.

## 6. Pull Request review

### POST /api/pull-requests/:id/review-requests

Starts a short-lived Reviewer Run for a registered Open PR. The id is Code Factory's pr_<uuid>, not the GitHub PR number.

The Reviewer uses the workspace selected by the PR's Requirement. Native Agent Requirements require a Native Agent Reviewer. Its model runs on the Agent Manager host, while `read` and `bash` use the selected local directory or E2B remote checkout. GitHub CLI review operations need remote `gh` and authentication when used, but no Codex or Claude Code CLI. Codex and Claude Code Requirements accept either headless Reviewer in their selected local directory.

Request body:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| provider | string | yes | native-agent for a Native Agent Requirement; codex or claude-code for a headless Requirement |
| model | string | no | Native API profile (`profile:<id>`) or direct model identifier for a Native Reviewer; defaults to the Requirement model. For headless Reviewers, passed to the selected CLI and defaults to CLI configuration |
| reasoningEffort | string | no | low, medium, high, xhigh, or max; Native defaults to the Requirement setting, headless defaults to CLI configuration |
| prompt | string | no | Additional focus appended to Reviewer system/developer instructions; the task prompt remains Review GitHub PR <url> |

~~~bash
curl -X POST http://127.0.0.1:4310/api/pull-requests/pr_.../review-requests \
  -H 'Content-Type: application/json' \
  -d '{
    "provider": "claude-code",
    "model": "claude-opus-4-6",
    "reasoningEffort": "high",
    "prompt": "Focus on concurrent state transitions and failure recovery."
  }'
~~~

Success: 202 Accepted

~~~json
{
  "accepted": true,
  "pullRequestId": "pr_...",
  "reviewRequest": {
    "id": "rev_...",
    "pullRequestId": "pr_...",
    "status": "running"
  },
  "run": {
    "id": "run_...",
    "role": "reviewer",
    "status": "running"
  },
  "provider": "claude-code",
  "model": "claude-opus-4-6",
  "reasoningEffort": "high"
}
~~~

reviewRequest and run are the persisted records created before acceptance. The Reviewer runs in the background, and the request does not wait for completion. Returns 400 when the Reviewer provider is incompatible with the Requirement, 404 for an unknown PR, and 409 when the PR is not Open or already has an active review.
The response `model` and `reasoningEffort` fields report the effective choices, including values inherited from a Native Agent Requirement.

## 7. RD Agent endpoints

These endpoints are the transport used by `code-factory-cli` and other trusted local integrations. RD Agents launched by Agent Manager should use the CLI rather than construct HTTP requests: their instructions name the relevant commands, while Agent Manager injects the API URL, current Requirement ID, and Session ID through the environment.

~~~bash
code-factory-cli pr register --help
code-factory-cli pr unregister --help
code-factory-cli requirement propose --help
code-factory-cli requirement action --help
code-factory-cli requirement related --help
code-factory-cli requirement message --help
code-factory-cli timer register --help
code-factory-cli timer show --help
code-factory-cli timer cancel --help
~~~

The timer commands call the Requirement-scoped timer endpoints above. `timer register --description "Check compiler status" --after-seconds 3600` registers a one-time wake-up; add `--repeat` for a recurring timer. `timer show` returns all timers for the current Requirement, including IDs, descriptions, and statuses. `timer cancel --id tmr_...` stops an active timer. They use the injected `CODE_FACTORY_REQUIREMENT_ID`, so the RD Agent does not need to copy its Requirement ID.

### POST /api/agent/pull-requests

Registers or updates GitHub PR metadata. Repository keys are normalized to lowercase, including Enterprise hostnames. Later requests for the same repository + number update the same entity but cannot advance lifecycle state. The PR Reconciler owns draft/open/closed/merged state.

Every request field is required:

| Field | Type | Meaning |
| --- | --- | --- |
| requirementId | string | Requirement that owns the PR |
| repository | string | GitHub owner/repository |
| number | positive integer | GitHub PR number |
| url | string | PR URL |
| title | string | PR title |
| baseBranch | string | Target branch |
| headBranch | string | Source branch |
| headSha | string | Current head commit SHA |
| status | string | draft, open, closed, or merged |

~~~bash
curl -X POST http://127.0.0.1:4310/api/agent/pull-requests \
  -H 'Content-Type: application/json' \
  -d '{
    "requirementId": "req_...",
    "repository": "acme/widgets",
    "number": 184,
    "url": "https://github.com/acme/widgets/pull/184",
    "title": "Add export timeout",
    "baseBranch": "main",
    "headBranch": "feature/export-timeout",
    "headSha": "6f1e56b177a84a9f15fcd5e92b6f4f27c1c0810d",
    "status": "open"
  }'
~~~

Success: 200 OK with the created or updated PullRequest. Returns 404 for an unknown Requirement and 400 for invalid fields.

An Agent should register a PR after creating it and call this endpoint again only when its own push or edit changes metadata such as title, branch, or head SHA. After initial registration, the requested status is ignored and the stored state is preserved. The PR Reconciler synchronizes GitHub state events; an Agent receiving the corresponding System message must not call this endpoint merely to repeat that state transition.

### DELETE /api/agent/pull-requests

Removes a local PR registration. `code-factory-cli pr unregister --url https://github.com/OWNER/REPO/pull/123` or `pr unregister --repository OWNER/REPO --number 123` sends this request using the injected Requirement ID. URL mode also supports Enterprise hostnames and does not invoke `gh`.

Required JSON body fields:

| Field | Type | Meaning |
| --- | --- | --- |
| requirementId | string | Requirement that owns the registration |
| repository | string | Case-insensitive OWNER/REPO or HOST/OWNER/REPO |
| number | positive integer | GitHub PR number |

Success: 200 OK with the removed `PullRequest`. Returns 400 for invalid fields, 404 for an unknown Requirement or PR registration (including a repeated removal), and 409 if another Requirement owns the PR or a review is running.

The operation deletes the PR, its observations, search document, and completed review records. Conversation messages and Runs remain. It never modifies or closes the GitHub PR. The persisted `pull_request.unregistered` event carries `{ "pullRequestId": "pr_..." }` and the owning Requirement/session IDs. Poll results already in flight are discarded for that registration. Explicitly registering the PR again creates a fresh ID and observation baseline, and can assign it to another Requirement.

### POST /api/agent/requirements

Proposes a follow-up Requirement that should be tracked separately from the current work. The new Requirement is created in TODO by default and can be started immediately with an explicit opt-in.

Request body:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| sourceSessionId | string | yes | RD Session that discovered the follow-up |
| parentRequirementId | string | no | Defaults to the source Session Requirement and must match it if supplied |
| title | string | yes | Follow-up title |
| description | string | yes | Follow-up description |
| provider | string | no | codex, claude-code, or native-agent; defaults to the source Session provider |
| model | string | no | Model identifier passed to the selected CLI; defaults to CLI configuration |
| reasoningEffort | string | no | low, medium, high, xhigh, or max; defaults to CLI configuration |
| start | boolean | no | Start the new Requirement's RD Session immediately; defaults to false |

~~~bash
curl -X POST http://127.0.0.1:4310/api/agent/requirements \
  -H 'Content-Type: application/json' \
  -d '{
    "sourceSessionId": "ses_...",
    "parentRequirementId": "req_...",
    "title": "Add an export performance benchmark",
    "description": "Track throughput and peak memory for large datasets separately",
    "provider": "codex",
    "start": true
  }'
~~~

Success: 201 Created with the new Requirement and `createdBy=rd_agent`. Without `start: true`, it remains TODO. When `start` is true, the response reflects its started RD Session. Returns 404 for an unknown source Session and 400 when `parentRequirementId` does not match or another field is invalid.

### POST /api/agent/requirements/:targetRequirementId/action

Applies one lifecycle action to a direct child proposed by the same source RD Session. Requirement title and description are immutable after creation; this endpoint changes lifecycle state only.

Request body:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| sourceRequirementId | string | yes | Current Requirement injected into the source RD Agent |
| sourceSessionId | string | yes | Current Requirement's RD Session |
| action | string | yes | start, stop, delete, or done |

The action uses the same state-machine controls as the human endpoints:

- `start` starts TODO work or retries other non-terminal work. If its Session is already running, the request is accepted without creating a second Run.
- `stop` requires a running RD Run and pauses automatic resumption, including later Reviewer, Timer, or other Agent messages. The Run becomes cancelled after its process exits. The Requirement moves to WAITING_CONFIRMATION, and its Session returns to WAITING_HUMAN until an explicit start or human reply.
- `delete` requires TODO and moves it to CANCELLED under the normal retention policy.
- `done` requires WAITING_CONFIRMATION and moves it to DONE.

~~~bash
curl -X POST http://127.0.0.1:4310/api/agent/requirements/req_child/action \
  -H 'Content-Type: application/json' \
  -d '{
    "sourceRequirementId": "req_parent",
    "sourceSessionId": "ses_parent",
    "action": "stop"
  }'
~~~

`start` and `stop` return 202 Accepted. `start` includes the current Requirement and active Run; `stop` includes the interrupted Run ID and current Requirement. `delete` and `done` return 200 OK with the terminal Requirement. Every response includes `accepted`, `requirementId`, and `action`. Returns 404 for an unknown source or target, 400 for invalid input or a mismatched source Session, and 409 when the target was not proposed by the source or the requested action is invalid in its current state.

The CLI supplies the source identifiers from its injected context. Use `requirement related` to discover child IDs:

~~~bash
code-factory-cli requirement action --requirement-id req_child --start
code-factory-cli requirement action --requirement-id req_child --stop
code-factory-cli requirement action --requirement-id req_child --delete
code-factory-cli requirement action --requirement-id req_child --done
~~~

### GET /api/agent/requirements/:sourceRequirementId/related

Returns the source Requirement's direct parent and children as `{ "parent": Requirement | null, "children": Requirement[] }`, including terminal records that have not yet expired. The required `sourceSessionId` query parameter must identify the source Requirement's RD Session.

The CLI supplies both values from its injected context:

~~~bash
code-factory-cli requirement related
~~~

Success: 200 OK. Returns 404 for an unknown source Requirement and 400 when the Session does not belong to it.

### POST /api/agent/requirements/:sourceRequirementId/related/:targetRequirementId/messages

Persists an RD Agent message in any other known Requirement and starts or queues the target RD Session. A target paused by an explicit Stop remains queued. The `/related/` path is retained for compatibility; a parent-child relationship is not required. `GET /related` still lists only the direct parent and children.

~~~json
{
  "sourceSessionId": "ses_...",
  "message": "Use contract version 2 for the shared implementation."
}
~~~

On success, the endpoint returns `202 Accepted` with `accepted`, source and target IDs, `queued`, the persisted `message`, and the current target `requirement`. The message has `author=rd_agent`, `sourceRequirementId` equal to the source, and `deliverToRd=true`. Invalid input or a mismatched source Session returns 400, and an unknown source or target returns 404.

A self-message or a DONE or CANCELLED target returns `409 Conflict`. For a DONE target, the `error` identifies the completed Requirement and reports that delivery failed. The Manager checks the target state before Jev and again before applying its decision. If the target becomes DONE or CANCELLED during the Jev check, the sender receives `409 Conflict` regardless of the Jev decision. A rejected message adds no conversation entry and starts no Run. The CLI reports the error and exits 1, and Native Agent receives it as a tool error.

When `jevApiKey` is configured, every valid direct message is checked by Jev before persistence or target wake-up. The check sends the source and target Requirement IDs, titles and descriptions, candidate message, and up to five latest conversation messages from each Requirement to `jev-latest`. Both histories are labeled separately and ordered oldest to newest, with author and body; if fewer than five messages exist, all available messages are included. Only an explicit unnecessary-message decision returns 422 with `{accepted: false, code: "jev_message_unnecessary", error: "Jev rejected this message as unnecessary; it was not delivered. ..."}`, without saving the message or waking either agent. The CLI exits 1 and Native Agent receives the same feedback as a tool error. Rejections are returned directly to the sender rather than appended as new conversation input. A missing key, failed or malformed response, timeout (10 seconds), or key change during the check falls back to normal delivery with the ordinary 202 success response and no extra sender notice. Manager shutdown still prevents delivery and returns 503.

## 8. SSE event stream

### GET /api/events

Opens a text/event-stream connection and continues receiving Manager events. Use the optional after query parameter to replay events with a larger ID:

~~~bash
curl -N 'http://127.0.0.1:4310/api/events?after=41'
~~~

~~~text
id: 42
event: message.created
data: {"id":42,"type":"message.created","requirementId":"req_...","sessionId":"ses_...","runId":null,"payload":{"message":{"id":"msg_..."},"requirement":{"id":"req_...","session":{"state":"running"}}},"createdAt":"2026-09-11T02:30:00.000Z"}

~~~

Every data value is a complete ManagerEvent:

~~~ts
interface ManagerEvent {
  id: number;
  type: string;
  requirementId: string | null;
  sessionId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}
~~~

Current event types and primary payloads:

| Event | Payload |
| --- | --- |
| requirement.created | requirement, provider, createdBy |
| requirement.updated | updated requirement, model, reasoningEffort |
| requirement.deleted | terminal requirement and its timers |
| requirement.completed | updated requirement and its timers |
| requirements.purged | requirementIds, cancelledCount, doneCount |
| message.created | message and latest requirement/session snapshot; trigger metadata when applicable |
| pull_request.created | pullRequest |
| pull_request.updated | pullRequest |
| review_request.started | pullRequest, reviewRequest, run, reviewRequestId, pullRequestId, provider, targetHeadSha |
| timer.created | timer |
| timer.fired | timer, scheduledFor |
| timer.cancelled | timer |
| run.started | requirement, run, RD role, provider, resumed, and input message range |
| run.succeeded | requirement, run, optional reviewRequest and pullRequest, role, exitCode, nativeSessionId, finalMessage, error |
| run.failed | same as run.succeeded |
| run.timed_out | same as run.succeeded |
| run.cancelled | same as run.succeeded |
| run.trace.appended | trace |
| manager.reconciled | runIds and requirementIds repaired at startup |
| manager.configuration.updated | configuration snapshot, changedFields, appliedFields, restartRequired, restartRequiredFields |
| agent_models.updated | modelCatalog plus provider refresh timestamps and stale flags |

Resource-bearing payloads are persisted before publication. Clients may idempotently upsert them by resource ID and resource update time instead of reloading the workspace. A client talking to an older server may use the event identifiers to refresh only the affected Requirement, Run, PR, ReviewRequest, or Timer. Clients should store the last successfully processed event ID and pass it as `after` when reconnecting. EventSource reconnections can use the standard `Last-Event-ID` request header instead; when both are present, the `after` query parameter takes precedence. A connection without a valid cursor receives only events published after it connects. A connection with a valid non-negative integer cursor replays at most 200 existing events before continuing with live events.

## 9. Typical workflow

This example creates, starts, and confirms a Requirement from the command line. It uses jq to extract the ID.

~~~bash
API=http://127.0.0.1:4310/api

requirement=$(
  curl -sS -X POST "$API/requirements" \
    -H 'Content-Type: application/json' \
    -d '{
      "title": "Add export timeout handling",
      "description": "Implement the timeout and cover failure recovery",
      "provider": "codex"
    }'
)
requirement_id=$(printf '%s' "$requirement" | jq -r '.id')

curl -sS -X POST "$API/requirements/$requirement_id/start" \
  -H 'Content-Type: application/json' \
  -d '{"message":"Run the existing tests first."}'
~~~

Subscribe to events in another terminal. Production clients should persist the latest event ID and supply it through after when reconnecting:

~~~bash
API=http://127.0.0.1:4310/api
curl -N "$API/events?after=0"
~~~

Reply to steer the active Run or start a new one when idle. The response's `queued` field reports whether RD was running when the reply arrived:

~~~bash
curl -sS -X POST "$API/requirements/$requirement_id/reply" \
  -H 'Content-Type: application/json' \
  -d '{"message":"Also verify that the child process exits after a timeout."}'
~~~

When /api/requirements reports waiting_confirmation, inspect the result and confirm completion:

~~~bash
curl -sS -X POST "$API/requirements/$requirement_id/confirm" \
  -H 'Content-Type: application/json' \
  -d '{}'
~~~

A 202 Accepted response from start, reply, or review means only that the background task was accepted. Automation must use SSE or query final state.

## 10. Error responses

Errors use a consistent JSON shape:

~~~json
{
  "error": "provider must be codex, claude-code, or native-agent"
}
~~~

| HTTP status | Meaning |
| --- | --- |
| 400 Bad Request | Invalid JSON syntax, body type or size, or request fields |
| 404 Not Found | Requirement, Session, attachment, or PR does not exist |
| 409 Conflict | Illegal state transition or an incompatible active Run/Review already exists |
| 500 Internal Server Error | Unclassified server error |

A background Agent Run failure cannot change an already returned 202 Accepted response. Read final state through /api/runs, /api/sessions, /api/review-requests, or SSE.
