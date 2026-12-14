# Code Factory — Final Architecture

Additional references: [HTTP and event protocol](protocol.md) · [Agent Manager HTTP API](agent-manager-api.md)

## 1. Domain Model

The system has three first-class domain entities:

- `Requirement`: a Jira-like issue that owns business state and the complete conversation;
- `AgentSession`: the long-lived RD session uniquely bound to a Requirement;
- `PullRequest`: a GitHub pull request produced by a Requirement. One Requirement may have multiple PRs.

`AgentRun`, `AgentTraceEvent`, `RequirementMessage`, `ReviewRequest`, and `AgentTimer` are execution and interaction records. They are not long-lived agents that require allocation from a pool.

~~~mermaid
erDiagram
  Requirement ||--|| AgentSession : owns
  Requirement }o--o| Sandbox : selects
  Requirement ||--o{ RequirementMessage : contains
  Requirement ||--o{ PullRequest : produces
  Requirement ||--o{ AgentTimer : schedules
  AgentSession ||--o{ AgentRun : resumes
  PullRequest ||--o{ ReviewRequest : receives
  ReviewRequest ||--|| AgentRun : executes
~~~

Agent Manager is not an agent scheduler. There is no agent pool and no “waiting for scheduling” state. An RD AgentSession is created and permanently bound when its Requirement is created. Agent Timers are persisted configurations executed by the built-in `timer` Agent Trigger; they add a conversation message to an already bound Session and do not allocate Agents or queue execution capacity.

## 2. Runtime Boundary

~~~mermaid
flowchart LR
  H[Human] -->|Create requirement / Send message / Request review| M[Agent Manager]
  W[Web dashboard] <-->|HTTP + SSE| M
  S[Optional daemon supervisor] -->|Start / restart| M
  M <--> DB[(SQLite)]
  M -->|Selected local cwd, long-lived resume| RD[Codex / Claude Code RD]
  M -->|Durable conversation, selected ExecutionEnv| NRD[Native RD / pi-durable]
  M -->|Requirement workspace, short-lived| RV[Codex / Claude Code / Native Reviewer]
  RD -->|Register PR / Propose requirement / Schedule wake-up| CLI[code-factory-cli]
  NRD -->|Typed PR / Requirement / Timer tools| CLI
  CLI --> API[Agent API]
  API --> M
  RV -->|GitHub inline comments| GH[GitHub PR]
  GH -->|Poll status, comments, reviews, CI, conflicts| T[PR Agent Triggers]
  DB -->|Due timers| ST[Timer Agent Trigger]
  ST -->|System message: timer ID + description| M
  T -->|Normalized messages| M
  RV -->|Reviewer message| M
~~~

At startup, Agent Manager fixes the built-in Default workspace to `realpath(process.cwd())`; it cannot be edited or deleted. A Requirement may instead select a named local workspace for its RD Runs. Codex and Claude Code RD child processes start in that selected directory. A Reviewer starts in the same workspace selected by its Requirement, regardless of the RD provider. Local children inherit Agent Manager's environment. Codex and Claude Code load their provider-specific project/user instructions, Skills, plugins, configuration, and enabled local memory features according to their native discovery rules.

Native RD conversations use pi-durable and a separate workspace SQLite file. Each Requirement stores its pi-durable conversation ID as the native session ID. Replies received during remote prompt upload join the initial prompt in sequence order while space permits. After the initial submission, Manager submits remaining numbered messages and attachment details in ordered batches with `whenBusy: "steer"`. Each accepted batch advances the Run input boundary and frees capacity for the next. Input that cannot be steered stays queued. An individually oversized message interrupts the Run for retry with a temporary file. Stop Run before the initial submission prevents model or tool execution. Native coding tools run through pi-durable `ExecutionEnv`, including GitHub CLI commands invoked with `bash`. Code Factory control-plane actions are named native tools that call the existing CLI implementation with the Requirement's session context; `pr_register` registers or refreshes PR metadata on the host.

A Native Agent uses the Default workspace or a named local workspace through `NodeExecutionEnv`. Named local workspaces are existing absolute directories on the Manager host, shared by whichever Requirements select them. E2B workspaces are reusable execution environments, independent of a repository. Creation accepts a name and API key, with optional domain (blank defaults to `e2b.app`), template, and existing sandbox ID; it only creates or connects to the provider sandbox and records its observed state. It does not read the managed repository's Git origin, clone code, or check remote Git, `gh`, authentication, or checkout directories. New records have null `cwd` and `repositoryUrl`. Commands omit the SDK `cwd` option and relative file paths use the sandbox default user directory, discovered remotely with `pwd` on the first remote tool operation. The RD Agent inspects existing files and prepares repositories its task requires. Reviewers read PR metadata and diffs through the GitHub CLI/API without requiring a checkout. Remote GitHub authentication must be configured when needed. Legacy persisted directories and repository metadata retain their previous runtime behavior. The key and configured sandbox environment variable values are kept in an owner-only credential database outside the application database. Workspace responses expose only configured variable names. Credential records migrate existing API keys to an empty environment configuration; environment edits rotate the credential reference and preserve the old record if workspace persistence fails. Connection-setting updates re-read and merge the latest environment after provider verification, then retire the credential reference they replaced; concurrent connection changes invalidate verification and return a conflict. Native RD and Reviewer execution environments resolve the latest sandbox record and owner-only credential reference once immediately before each tool command starts, then pass a consistent environment snapshot through SDK `envs`, without putting values into instructions or durable conversation configuration. Environment edits are allowed during active Runs and apply to the next command across all Requirements sharing the sandbox, cached connections, pause/resume, and continued conversations. Already started commands and background processes keep their launch environment and must restart to use new values. API key and domain changes retain the active RD/Reviewer Run guard, including the check after provider verification. Environment edits do not reconnect or wake the sandbox; rotating a credential reference does not change the connection key retained in memory by an active Run, and command resolvers never retain a superseded reference. Explicit sandbox GitHub token variables override the legacy host-token fallback. Multiple Native Agent Requirements may share a sandbox; its timeout and resume policy depends on whether Code Factory created or attached it, as described below. The Workspaces page manages local directories and E2B lifecycle without preparing repository contents.

Native RD tools `sandbox_status`, `sandbox_pause`, and `sandbox_resume` control only the selected E2B sandbox and persist observed status. Sandbox tools and their prompt section belong to a separate extension selected per Run only for E2B RD execution; Default and named local RD Runs do not receive them, including when resuming persisted conversations. An RD Agent may pause its own sandbox while continuing on the host; another active RD Run or any active Reviewer using that sandbox prevents the pause. Dashboard/API pause retains its stricter requirement that every selected Run be idle. The execution environment connects lazily, so model turns, status checks, and host tools leave a paused sandbox asleep. Remote file and command operations can still auto-resume it. `sandbox_upload` and `sandbox_download` stream binary files between absolute host paths and the remote filesystem, returning paths and byte counts without model-visible file contents. Host downloads are published only after completion and preserve existing files unless overwrite is explicit. These tools use host permissions and do not give Reviewers additional tools.

Native E2B tool requests combine the Run's interruption signal with Harness execution cancellation. Stop Run and Run timeouts cancel lazy connection and default-directory discovery as well as transfers and lifecycle calls. Cancelled initialization is discarded before another operation retries, and cancelled health checks do not overwrite persisted sandbox status or check time. Already accepted provider actions cannot be rolled back by local cancellation; later health checks observe their actual state.

All RD providers can explicitly publish a regular host file through `code-factory-cli artifact publish`; Native RD Runs offer the equivalent `artifact_publish` tool in Default, named local, and E2B workspaces. E2B results first use `sandbox_download` to a host path. The CLI reads and uploads non-empty files up to 20 MB with bounded reads, without including bytes in tool arguments, results, or prompts. Session ownership is checked before publication. Attachment metadata and its RD message are committed together; failure rolls back metadata and removes the new stored file. The message binds to an active RD Run when present and has `deliverToRd: false`, so publishing does not wake RD or replay output images as input. Existing attachment storage, owner-only permissions, Requirement retention, and deletion tombstones apply; original source files remain untouched. The publication receipt exposes only metadata and a relative download path, with sanitized transport failures. The dashboard resolves links against its configured Manager URL, including HTTPS proxies and remote browsers. Raster image signatures select previews; other content is forced to download with `nosniff`. Explicit download links also force raster images to download. Reviewers receive no publication tool. Host file access still uses the launching user's permissions; Agents must explicitly select appropriate output and must not publish credentials.

The Workspaces page groups compact cards into Running and Idle columns. Running means at least one Requirement assigned to the workspace has status `doing`; Idle includes workspaces with no Requirements or only Requirements in other statuses. This grouping is independent of RD Session and E2B sandbox runtime states. Default workspace assignment uses the `local` ID when a Requirement has no explicit sandbox ID.

Code Factory creates new E2B sandboxes during workspace creation with a fixed initial 10-minute provider timeout, explicitly requesting pause-on-timeout and auto-resume instead of E2B's default kill-on-timeout policy. The first remote operation connects lazily, which may extend the deadline, but there is no Run-scoped lease/heartbeat during long commands. Attaching an existing sandbox connects to it without changing its lifecycle policy, so it may still be killed on timeout. Run completion, terminal Requirement cleanup, and Manager shutdown do not automatically pause or kill sandboxes. Human pause checks active RD and Reviewer Runs; deletion also rejects every remaining Requirement reference, then kills the provider instance even when it was externally attached. There is no detach-only operation or background sandbox reconciliation/garbage collection. Provider status is cached and refreshed by explicit lifecycle/health operations, not by Run connections. The [E2B lifecycle and readiness audit](e2b-lifecycle-audit.md) details these boundaries and proposed follow-ups.

Native Agent Requirements require a Native Agent Reviewer. It runs in a fresh pi-durable conversation, separate from the RD conversation, with `read` and `bash` tools in the Requirement's selected `ExecutionEnv`. For E2B, the model and Harness stay on the Manager host while these tools access the same remote checkout as RD. GitHub CLI review operations need remote `gh` and authentication when used, but no Codex or Claude Code CLI. Codex and Claude Code Requirements use either headless Reviewer in their selected local workspace.

Before opening its application database or HTTP listener, Agent Manager takes an exclusive process-lifetime lock under the canonical workspace's default data directory. Foreground and daemon-managed processes use the same lock, so a second Manager cannot bypass workspace ownership by selecting a different port, configuration file, or database. A live daemon supervisor also reserves the workspace between Manager restart attempts. The operating system releases the underlying SQLite lock if the Manager process crashes.

Agent Manager's own settings are workspace-scoped in `~/.code-factory/workspaces/<workspace-hash>/config.json` by default. The CLI loads this file before constructing storage, logging, HTTP, and trigger services. Existing command-line flags remain process-local overrides, and `--config PATH` selects another file. File-backed desired values and effective startup values are kept separate so a later API update cannot persist unrelated CLI arguments, environment values, or resolved paths. The API and dashboard can atomically update the file. PR reconciliation intervals, terminal Requirement and attachment retention periods, and log levels are reconfigured in the running process; HTTP binding, CORS, storage paths, startup browser behavior, and log rotation are marked as requiring a restart.

Agent Manager also owns an in-memory provider model catalog. It refreshes at startup and every 24 hours, using Codex's local app-server `model/list` method and Claude's `/v1/models` endpoint when API or gateway credentials are available. Codex discovery first awaits `codex debug models` to refresh the CLI's own catalog before constructing the app-server picker snapshot; querying `model/list` alone can return cached models. CLIs that explicitly lack that command keep their previous best-effort discovery. The configuration dialog's **Update model list** button forces an immediate refresh without saving settings or restarting; returned options apply immediately and catalog events update other connected dashboards. Concurrent refreshes share the same discovery. Claude Code rolling aliases and environment-configured model overrides remain available when remote discovery cannot run. A failed refresh retains the last successful provider list and marks it stale; the dialog identifies affected providers and allows retry. Model discovery never prevents the Manager from starting or running existing Sessions.

Agent Manager adds only Code Factory behavioral instructions that describe the available `code-factory-cli` capabilities. It places a private CLI launcher on the RD process's `PATH` and injects `CODE_FACTORY_API_URL`, `CODE_FACTORY_REQUIREMENT_ID`, and `CODE_FACTORY_SESSION_ID`; command names and arguments remain in CLI help and HTTP paths and payload schemas stay inside the CLI. The same behavioral instructions apply on initial and resumed runs; the stdin task prompt includes the current Requirement ID, title, description, and new external messages. Recovery guidance requires inspecting existing work before repeating actions. The CLI can read PR metadata from an explicit GitHub URL through `gh`, keeping the model from reconstructing a snapshot by hand; registration still cannot advance an existing PR lifecycle. Repository identity is case-insensitive and writes store lowercase keys. A legacy mixed-case key is normalized in place on update without replacing its PR ID; ambiguous pre-existing duplicates are rejected for explicit repair. API calls are bounded by a timeout and mutations are never automatically retried because a lost response can leave the write outcome unknown. It does not copy or replace provider-managed instructions, Skills, plugins, or local memories.

Context is isolated by Requirement. The first RD Run starts a new native Codex thread or Claude Code session, and later same-provider Runs resume only that Requirement's stored native ID. Model and reasoning-effort edits use this same-provider resume path. A provider edit while the Requirement waits for confirmation clears the old native ID; the next Run creates a new provider conversation with the visible Requirement history as a handoff. This preserves the Requirement's own native conversation across ordinary Runs without copying the live transcript, context window, or in-progress reasoning of the interactive agent or terminal that launched Agent Manager. It also never merges native conversation context from another Requirement. Any cross-session local memory remains an optional provider feature governed by the installed CLI and its configuration; Code Factory neither serializes it nor guarantees that every memory entry is injected.

For example:

~~~bash
cd ~/starrocks
npx --package @luoyixin/code-factory code-factory-agent-manager start
~~~

Headless RD agents using Default workspace start in `~/starrocks`; those selecting a named local workspace start there instead. They are instructed to create or reuse a Requirement-specific Git worktree before editing. Native Agents support Default workspace, named local workspaces, and E2B sandboxes. Codex and Claude Code RD agents support Default and named local workspaces. A Reviewer uses its Requirement's workspace, including E2B when selected.

Agent Manager may run in the foreground or beneath its workspace-scoped daemon supervisor. `start --daemon` detaches the supervisor, which starts Agent Manager with the original CLI options and waits for a readiness message emitted only after the HTTP listener is active. A startup error emitted before readiness is persisted in daemon state and returned directly to the starting CLI instead of being retried. An unexpected exit after readiness is restarted indefinitely with capped exponential backoff. `stop` terminates the supervisor and Manager intentionally, while `restart` reuses a running daemon's stored options unless replacements are supplied. `daemon.json`, `daemon.lock`, `daemon.guard.sqlite`, and `logs/daemon.log` live beside the workspace database under `~/.code-factory/workspaces/<workspace-hash>/`. The persistent SQLite guard provides process-lifetime supervisor ownership; only its current owner may replace or remove the PID metadata and daemon state. This is application-level process supervision, not operating-system service installation or boot-time activation.

For remote browser access, Tailscale Serve can terminate HTTPS inside the tailnet and proxy the entire URL root to Agent Manager's loopback listener. The bundled dashboard defaults its API, attachments, and SSE connection to the browser's current origin, including Tailscale domains and custom ports; a saved Manager URL still takes precedence. The standalone local development dashboard on port 3000 retains the loopback Manager default. RD control-plane calls continue to use the Manager's local API URL. Tailscale remains an independently configured network service: Code Factory does not manage its installation, tailnet policy, or identity headers. The dashboard and API have no application login or per-user authorization, so tailnet policy must restrict access to trusted operators. See [Tailscale remote access](tailscale.md).

Every local headless RD and Reviewer invocation skips interactive approval and CLI sandbox checks. It therefore inherits the launching user's full filesystem, network, and command-execution permissions. A Native Reviewer uses the selected local or E2B `ExecutionEnv` for its tools. Agent Manager must only be started in a trusted workspace. Reviewers remain behaviorally read-only through their task instructions; this is not an operating-system security boundary.

## 3. Entities

### Requirement

Human-directed terminal management uses `code-factory-human-cli` from the
Code Factory npm package. The companion `skills/code-factory-human-cli/`
directory contains only `SKILL.md` with npx usage instructions.
The CLI calls the dashboard's human APIs, including search across Requirements,
messages, and PRs, without RD Session credentials;
replies are authored by human, reviews are human-requested, and completion
remains a human decision. It does not replace the RD control-plane CLI.
Requirement lists exclude cancelled records, matching the dashboard.

- `status`: `todo | doing | waiting_confirmation | done | cancelled`;
- `provider`: `codex | claude-code | native-agent`;
- optional `model` and `reasoningEffort` select the model configuration for every RD Run in the Session;
- `createdBy`: `human | rd_agent`;
- an agent-proposed Requirement records `parentRequirementId` and `sourceSessionId`;
- a human may edit a TODO Requirement's title and description before its first Run; the updated content is indexed for search;
- a human may change its provider, model, and reasoning effort while it is TODO or WAITING_CONFIRMATION, with no active RD Run; after execution starts, the workspace remains fixed except that switching from Native Agent on E2B to a headless provider selects Default; a provider change updates its bound Session, clears its provider-specific native session ID, and resets omitted model and reasoning effort fields to defaults;
- the source RD Session may apply the normal lifecycle actions to that proposed child: start or retry active work, stop a running RD Run, delete TODO work, or confirm successfully executed work as DONE;
- an agent proposal is created as TODO by default, preventing uncontrolled recursive work; an explicit CLI `--start` opt-in starts its RD Session immediately, while `requirement action --start` can start it later.
- the proposing Requirement and its direct child can discover each other and exchange explicit, durable RD messages without sharing native agent-session context.

### AgentSession

- Has a strict one-to-one relationship with Requirement;
- stores the current provider's native Codex thread ID, Claude session ID, or Native Agent conversation ID; changing providers keeps the Code Factory Session ID but clears the native ID so the next Run starts a new provider conversation;
- `state`: `idle | running | waiting_human | failed | completed`;
- `lastConsumedMessageSequence` is the conversation boundary successfully consumed by the RD Agent;
- `pendingMessageCount` is the number of external messages not yet consumed.
- `queuedMessageCount` excludes input already assigned to an active RD Run independently of which conversation messages the dashboard has loaded.
- `autoResumePaused` records an explicit Stop across Manager restarts; automatic message sources still queue input but cannot start another RD Run until an explicit start or human reply.

### PullRequest

- Has an N:1 relationship with Requirement;
- uses `repository + number` as its GitHub identity;
- stores URL, title, base branch, head branch, and head SHA;
- follows GitHub-compatible states: `draft | open | closed | merged`.

### ReviewRequest

- Can only be created manually by a human for an Open PR;
- records the selected provider and optional model and reasoning effort for the one-off Reviewer Run;
- requires `native-agent` for a Native Agent Requirement, or `codex` or `claude-code` for a headless Requirement;
- captures an immutable `targetHeadSha` when the request starts;
- owns one short-lived Reviewer AgentRun and never creates an AgentSession;
- allows at most one active ReviewRequest per PR.

### AgentTimer

- belongs to one Requirement, carries a required follow-up description, and uses `once | recurring` as its schedule pattern;
- stores a whole-second interval from 60 through 31536000, the next occurrence, and the last fired timestamp;
- follows `active | completed | cancelled`; a one-time occurrence completes automatically, while a recurring occurrence advances to its next future time;
- survives Agent Manager restarts and is cancelled automatically when its Requirement becomes DONE or CANCELLED.

## 4. The Requirement Conversation Is the RD Message Stream

The system does not maintain a separate RD message-queue table. `requirement_messages` is the single source of truth for both display and delivery:

| Author | Visible in the Requirement conversation | Delivered to RD |
| --- | --- | --- |
| Human | Yes | Yes |
| Reviewer | Yes | Yes |
| RD Agent | Yes | No for its own output; yes when explicitly sent from another Requirement |
| System | Yes | Depends on the event |

Each message has a monotonically increasing `sequence` and a `deliverToRd` flag. When an RD Run starts, it captures the pending external-message range as `inputFromSequence..inputToSequence`:

1. A human reply to an active Session is appended first, then automatically requests steering through that reply in sequence order. Reviewer, Timer, and other Agent messages do not trigger steering on their own. Native Agent, Codex App Server, and Claude Code streaming input accept ordered batches within the current Run. Each batch and the total unconfirmed message text are bounded at 12,000 UTF-16 code units. Confirming the initial input or a steering batch frees its capacity. Manager continues sending waiting messages through the requested sequence while the channel stays open. Claude Code keeps the input stream available while background tasks run. When a non-ambient task notification arrives between turns, the adapter allows up to ten seconds of idle time for its turn to start. On CLIs that support refreshing task state, the adapter requests a snapshot before ending input. An empty or ambient-only snapshot begins a 500 ms idle grace period that new activity can cancel. If the CLI stops answering refreshes, the adapter allows one retry and a final idle grace period. One-shot headless invocations, an unavailable Codex `turn/steer` method and individually oversized messages on a writable channel use cancel-and-resume. If Codex startup fails before it sends buffered replies, Manager schedules a follow-up with unconsumed input. If headless input closes while a request is waiting for capacity, a submission fails, or Steering arrives after closure, Manager leaves the finishing Run in place and requests a follow-up after success, failure, or timeout. API clients may still explicitly steer pending input; that action is rejected if there is no newer input to submit. **Stop Run** persists a pause even when newer input is queued, leaving it for a human start or reply. Later Reviewer, Timer, and other Agent messages keep queuing without waking RD.
2. After a successful Run, the consumption cursor advances only to that Run's recorded `inputToSequence`. Steering may extend that boundary through the contiguous confirmed input; sending a message to a headless process is not itself confirmation.
3. After a successful Run, Agent Manager automatically resumes the same RD Session if external messages remain.
4. Multiple messages are delivered together in order during the next Run.
5. A failed or interrupted Run does not advance the cursor, so retrying or corrective resumption cannot lose messages. Subsequent Runs receive unconsumed input in ordered batches, including messages already sent to an interrupted Run. Each conversation message remains stored once, but its sequence can appear in more than one Run prompt; work partially performed before interruption may need an idempotency check. An explicit Stop leaves the Requirement in WAITING_CONFIRMATION and the Session in WAITING_HUMAN even with newer input queued, so a human can edit Agent configuration before restarting. Its persisted pause blocks later automatic wakes until an explicit start or human reply clears it. A failed or timed-out Run settles with the Requirement in WAITING_CONFIRMATION and the Session in FAILED, including when a manager restart detects an orphaned Run. Steering requested after headless streaming input closed can then start a new Run with all unconsumed input, unless an explicit Stop paused resumption. Opening an older database also corrects DOING Requirements whose RD Sessions are already WAITING_HUMAN or FAILED.
6. A Requirement's own RD output is never delivered back to that RD Agent as normal next-turn input. An RD Agent can explicitly message another Requirement by ID. The Manager validates source Session ownership and returns a delivery error for a self-message or a DONE or CANCELLED target. Accepted messages become external input for the target RD Agent. Relationship lookup still lists direct parents and children only.
7. Only a human reply to a DONE Requirement reactivates it as DOING, clears its completion timestamp, and starts a new Run in the same long-lived RD Session. The resumed Session processes any previously queued input in order with the new reply. CANCELLED Requirements remain terminal.

When the shared `jevApiKey` is configured, every valid explicit RD Agent message receives a Jev necessity check before persistence or target wake-up. Jev receives the source and target Requirement IDs, titles and descriptions, the candidate message, and up to five latest conversation messages from each Requirement. The source and target histories are separate, each ordered oldest to newest with author and body; shorter histories include all available messages. A typed Choice answer allows useful coordination or rejects unnecessary acknowledgments, unchanged status, and redundant exchanges; uncertainty favors delivery. Agent Manager rechecks target state before applying the Jev decision. For an eligible target, an explicit Jev rejection returns an error to the sender through its CLI or native tool without storing the message or waking either agent. A missing key, failed or malformed response, or 10-second timeout allows normal delivery without an extra sender notice. Agent Manager aborts checks on shutdown and discards stale results after the key changes while allowing normal delivery. Decision logs contain IDs and outcomes without message contents or credentials. Human messages, Reviewer output, and trigger messages keep their existing delivery rules.

When a new native conversation starts after an earlier RD Run, including after a provider change or a missing native session ID, Agent Manager builds a bounded handoff instead of replaying the full visible conversation. It includes the Requirement title and description, selected workspace and matching local Git worktree status when available, registered PR metadata, the ten latest prior messages, decision and work excerpts from truncated recent messages and selected older messages, and earlier attachment paths. Earlier attachment references receive space before optional history excerpts, so a large pending batch cannot exhaust their budget. Sections identify omissions and tell RD to verify current workspace and PR state. The handoff prompt is capped at 32,000 characters, with up to 12,000 UTF-16 code units for pending external messages in the initial prompt. A description longer than 4,000 characters or one pending message larger than the allowance is kept in a temporary file, with a prompt instruction to read the entire original text before acting. Local providers read an owner-only host file; Native Agent on E2B receives the file in its remote sandbox before execution. The files are removed after the Run settles and recreated for a retry; remote cleanup is skipped when E2B is paused or unreachable to avoid waking a sandbox the RD Agent deliberately stopped, so those temporary files may remain. Pending messages are selected as an ordered prefix, and the Run records only that sequence range. On success, remaining pending messages start another Run; failure or interruption leaves the cursor unchanged so the same range can be retried. This handoff does not transfer the old provider's private context or in-progress reasoning. A same-provider Run with an available native session ID does not replay previous RD output, and also batches a large pending backlog by sequence.

## 5. Review Loop

~~~text
Open PR
  → A human selects a Reviewer Agent and clicks Request review
  → Agent Manager sends `Review GitHub PR <url>` to the Reviewer
  → Reviewer inspects the target PR through the shared prompt contract
  → Reviewer publishes inline comments through the GitHub CLI/API
  → Reviewer summary is appended to the associated Requirement conversation
  → The message is marked deliverToRd=true
  → An idle RD resumes immediately; a running RD resumes after its current Run
~~~

Codex and Claude Code Reviewers both run as ordinary short-lived headless agents in the workspace selected by the PR's Requirement; neither invokes a native review command or skill that targets the working tree. A Native Agent Reviewer runs in a separate short-lived pi-durable conversation and uses the same selected workspace as its RD Agent. A Reviewer does not change Requirement or RD AgentSession state and does not need to run serially with RD. It must read the specified PR through the GitHub API without checking out or modifying the selected working directory. Agent Manager still records the trigger-time revision internally as `ReviewRequest.targetHeadSha`.

If the PR head SHA changes, previous reviews remain historical results for the old revision. A human must request another review for the new revision.

### Agent Triggers

`AgentTrigger` is the narrow integration boundary between external event sources and RD sessions. Each trigger owns source-specific polling or listening and emits normalized messages with a target Requirement and a trigger-scoped idempotency key. Agent Manager owns durable deduplication, conversation persistence, event publication, and the decision to start an idle RD session or queue input for a running one.

Trigger lifecycle is explicit through `startAgentTrigger()` and `stopAgentTrigger()`. Once stopped, a trigger's delivery context is invalidated. Receipts refer to Requirements rather than Pull Requests, so a future trigger such as a Slack-thread listener does not need GitHub-shaped persistence.

### Timer Trigger

`timer` is a built-in persistent Agent Trigger. Humans create `AgentTimer` resources from the Requirement chat composer or HTTP API. An RD Agent tracks every long-running process or task it starts to completion, using the provider's normal wait, task-output, or monitor mechanism while the current Run remains active. It uses `code-factory-cli timer register --description DESCRIPTION` before ending the Run only when the task is guaranteed to continue independently after the Run ends and the Session needs to wake later to inspect it. Every due occurrence delivers exactly one message through the normal Requirement message stream: ordinary timers use System as the author and Jev-created timers use Jev. Ordinary timer messages include the timer ID, schedule, and description. Recurring messages also include the command needed to cancel the timer. The existing delivery rules then resume an idle Session or queue the message behind its active Run.

An optional Jev decision runs after a successful, failed, or timed-out RD Run reaches `waiting_confirmation`; interrupted Runs do not trigger it. Agent Manager sends the Requirement title and description, the Run status, and the three most recent conversation messages, with each message's author and body ordered oldest to newest, to TypeSafe AI's `jev-latest` System One endpoint. For failures, the System error message is available even when RD produced no reply. Jev considers whether the error is recoverable and whether repeated retries are useful. It answers a Choice question for waiting, immediate continuation, or delayed continuation, plus a Score question for a 1–60 minute delay. It skips the call when the key is absent, a successful Run has no RD reply, messages arrived after the Run captured its input, a Reviewer Run is active, an active timer already exists, or the Requirement has changed state. Failed and timed-out Runs retain attempted input as pending, so that input does not suppress Jev; a retry receives it again with any Jev `continue.` message. A network, API, or malformed-answer failure preserves the normal waiting flow. When the two most recent RD Runs both failed or timed out, Jev skips further immediate or delayed continuations, regardless of whether their error messages match. Only consecutive RD outcomes count: Reviewer Runs are ignored, and a successful or cancelled RD Run breaks the failure streak. Earlier failures separated by a successful Run do not count toward a later streak. The limit uses persisted Run history, survives Manager restarts, and preserves the input cursor and pending messages. An explicit human retry remains available; another failed manual attempt does not reset the streak. Structured logs identify the Requirement and Run, decision stage, `wait`/`immediate`/`delayed` result, and a broad skip category without recording the API key, conversation content, or raw model response. After a successful decision, Agent Manager rechecks state to avoid acting on a stale answer, including a Reviewer Run started during the Jev request. Manager shutdown aborts pending Jev requests and ignores answers returned after the store closes. Immediate continuation appends a Jev `continue.` message; delayed continuation creates a persistent one-time timer that delivers `continue.` as Jev. The key is dynamically configurable, stored in the workspace configuration file, and redacted from API and SSE snapshots. The human still confirms Requirement completion.

The Jev question asks for a concrete action the RD Agent can perform now. A completed task, pending human or external approval, or another turn that would only recheck an unchanged status should lead to `wait`. A delayed continuation is reserved for independently running work that can produce a result after a short pause.

Each occurrence is deduplicated by the timer ID plus its scheduled timestamp. Delivery happens before the stored timer advances, so a process exit in between is retried safely after restart. A delayed recurring timer produces one wake-up and advances directly to its next future occurrence rather than replaying every missed interval. `timer show` lets the RD Agent recover the IDs, descriptions, and statuses of timers scoped to its Requirement. `timer cancel` and the dashboard stop an active timer; Requirement completion or cancellation stops all remaining timers automatically.

### PR Reconciliation Triggers

Agent Manager polls through the authenticated local `gh` CLI every 30 seconds by default. Poll eligibility comes from Code Factory's last persisted PR state: registered Draft and Open PRs are polled, while Closed and Merged PRs are skipped. This allows a snapshot to discover and persist a Draft-to-Open transition as well as transitions to Draft, Closed, or Merged. After a terminal transition, the PR is excluded from subsequent polls and later state, comment, review, or check changes are not observed.

For each eligible PR, the GitHub client first runs `gh pr view` for lifecycle and metadata. Draft PRs observe lifecycle changes only. Only when GitHub reports the current status as Open does the client query comments, reviews, checks, and mergeability through another `gh pr view`, plus a paginated `gh api` request for inline review comments. This activity query also includes lifecycle and head metadata: its values replace the initial eligibility read so a concurrent push or state change does not associate activity with the earlier head or deliver activity after returning to Draft. The reconciler shares non-Open snapshots with the status trigger only; Open snapshots reach all four independently registered triggers:

- `github.pull-request.status` observes Draft/Open/Closed/Merged lifecycle changes;
- `github.pull-request.comment` observes general PR comments, submitted reviews, and inline review comments;
- `github.pull-request.ci-failure` observes CI checks that newly enter a failed, errored, cancelled, timed-out, or action-required conclusion;
- `github.pull-request.conflict` observes GitHub mergeability and reports each conflicting head revision once.

New review activity is appended as a Reviewer message. PR status changes, CI failures, and merge conflicts are appended as System messages. All are marked for RD delivery while the Requirement is active: an idle RD session resumes immediately, while a running session consumes them in order after its current Run. DONE or CANCELLED Requirements retain the messages for visibility without being reopened.

Observation baselines and trigger-scoped receipts are persisted in SQLite. This prevents duplicate delivery across polling cycles and Agent Manager restarts. Legacy receipts from the former combined `github.pull-request` trigger are copied into the matching split trigger scope during migration. When an older PR is first adopted, existing comments and CI results form the baseline instead of being replayed, while a stale stored PR status is corrected immediately. Each Draft-to-Open transition resets the persisted comment and CI observation baseline, so activity accumulated during Draft is not replayed; current merge conflicts can be reported once the PR is Open. Returning to Draft disables activity delivery immediately, even if the stored state was Open before that poll. A conflict is keyed by head SHA, so an unchanged conflict does not repeat while a newly pushed conflicting revision can wake RD again. `pullRequestReconcileIntervalSeconds` changes the interval dynamically; `0` disables polling. The compatible `--pr-reconcile-interval SECONDS` option overrides the file for the launched process only.

The observation record stores the last observed lifecycle separately from the tracked PR's synchronized status. The first Open observation atomically saves that observed status and the new comment/CI baseline before trigger delivery or PR synchronization. If either fails, retries and Manager restarts reuse that baseline rather than discarding activity that arrived after the first Open observation. Legacy observations retain their existing baselines and start with no observed status, using the tracked PR status until the next observation.

Each `gh` subprocess is bounded by a 30-second timeout and force-terminated when that deadline expires. A failed inspection or snapshot reconciliation is recorded with its phase, PR ID, repository, number, and nested error chain; raw GitHub response payloads and process credentials are not logged. Failures are isolated per PR, successful snapshots in the same poll are still applied, and the reconciler clears its in-flight marker after the aggregate attempt so eligible failures are retried on the next configured interval.

GitHub and the PR reconciler exclusively advance PR lifecycle state. The RD Agent uses `code-factory-cli pr register` after creating a PR and may run it again when its own push or edit changes the head SHA, title, or branches, but the underlying Agent API cannot change `draft/open/closed/merged` for an existing PR. Reconciler status messages explicitly say that the state is already persisted, so the RD Agent must not mirror the event.

The RD Agent can explicitly remove a PR registration from its own Requirement with `code-factory-cli pr unregister`. This deletes the local PR, its search document, observations, and completed review records, while preserving conversation messages, Runs, and GitHub state. An active review blocks unregistration. The Manager emits `pull_request.unregistered` with the removed PR ID so dashboards remove it and reject stale snapshots. The reconciler checks registration identity before inspection and after each asynchronous GitHub lookup; an unregistered PR cannot be recreated by a stale result. A later explicit registration creates a new PR ID and observation baseline and may belong to another Requirement.

## 6. State Machines

Requirement:

~~~text
TODO ─Start→ DOING ─success, failure, timeout, or interrupt without newer input→ WAITING_CONFIRMATION ─confirm→ DONE
TODO ─Delete→ CANCELLED (hidden from active lists)
DONE ─Human reply→ DOING
~~~

RD AgentSession:

~~~text
IDLE → RUNNING → WAITING_HUMAN → RUNNING
          └────────→ FAILED → RUNNING
WAITING_HUMAN → COMPLETED
COMPLETED ─Human reply→ RUNNING
~~~

Pull Request:

~~~text
DRAFT → OPEN → MERGED
          └──→ CLOSED
~~~

## 7. Concurrency

- One AgentSession may have at most one active RD Run.
- RD Sessions belonging to different Requirements may run concurrently.
- Reviewer is an independent, behaviorally read-only, short-lived task and may run concurrently with RD.
- One PR may have at most one active ReviewRequest.
- All processes start in the Agent Manager working directory. RD developer instructions require code-changing work to create or reuse a Requirement-specific Git worktree, but Agent Manager does not provision or enforce that isolation. Concurrent RD Sessions can still conflict on files or Git state if the instruction is not followed.

## 8. Persistence

The first implementation uses Node.js `node:sqlite`:

~~~text
~/.code-factory/workspaces/<sha256(workspaceRoot)[0:16]>/config.json
~/.code-factory/workspaces/<sha256(workspaceRoot)[0:16]>/factory.sqlite
~~~

- Foreign keys, WAL mode, and a busy timeout are enabled.
- Requirement and AgentSession are created atomically.
- Each headless Run can have one `agent_run_usage` row. A per-Run collector records per-model increments and separately retains the counters a later Run can resume. It prefers explicit increments from the CLI over differences between snapshots. The next RD Run can use the previous snapshot only for the same provider, AgentSession and native conversation. Restored counters take precedence over a saved snapshot. Process-local counters start from zero and leave the last resumable snapshot intact. Usage survives restart and follows Run deletion through a cascading foreign key. Missing rows remain unknown. No conversation replay or transcript scan is needed.
- Attachment retention is independent of Requirement status. `attachmentRetentionDays` defaults to 7 days and is dynamically configurable from 1 to 36500 days. Startup and daily sweeps, plus saving the setting, expire Human uploads (including unclaimed ones) and Agent publications by attachment `createdAt`, deferring Requirements with any running RD or Reviewer Run until a later sweep. Metadata deletion and file-deletion tombstones commit in one transaction; failed file removals retry on later sweeps. Requirements and message text remain. Reclaimed IDs return 404, and original publication source files are untouched. `attachments.purged` reports the affected Requirement IDs, count, and cutoff; the dashboard hides expired attachment links, including from older in-flight snapshots.
- A daily retention sweep deletes expired CANCELLED and DONE Requirements. Defaults are 7 and 365 days respectively, measured from the terminal transition's `updatedAt`; configuration updates apply immediately and trigger a sweep, and a zero-day policy also sweeps when a Requirement enters the matching terminal state. A Requirement with any running Run is deferred so an in-flight Reviewer can persist and deliver its result; completing that Run immediately retries a zero-day purge.
- Expiry deletes the Requirement inside one SQLite transaction. Before foreign-key cascades remove its AgentSession, Runs, messages, attachment metadata, PRs, PR observations, ReviewRequests, trigger receipts, and related ManagerEvents, the transaction records attachment paths as pending-deletion tombstones; surviving child Requirements have parent and source-Session references cleared. Attachment files are removed after commit, and failed or interrupted file deletions remain discoverable for retry on the next sweep.
- One-to-one relationships, message ordering, and active-Run constraints are enforced by SQLite.
- Agent traces reuse the durable `manager_events` stream as their canonical storage. `run.trace.appended` rows are indexed by Run and projected as `AgentTraceEvent` resources for historical reads, avoiding a second copy of every tool call and result.
- Requirement text, conversation messages, and Pull Request metadata are copied into a unified search-document table as part of their owning Store writes. Case-insensitive Requirement ID prefixes, including bare eight-character prefixes, and registered GitHub Pull Request URLs resolve directly from indexed Requirement and Pull Request records, without scanning search documents or calculating vectors. A case-insensitive repository/number index also covers legacy mixed-case repository keys. If direct lookup finds nothing, the query falls back to hybrid search. Other queries combine full-text scores and persisted local word/character n-gram embeddings; an FTS5 trigram index accelerates and refines full-text ranking when the Node.js SQLite build includes FTS5, with deterministic in-process matching as the portable fallback. Existing records are backfilled idempotently when the Store opens.
- The application depends on the business-level `AgentManagerStore` interface, allowing a later PostgreSQL implementation without changing domain workflows.
- Configuration is validated before use and replaced atomically with file mode `0600`; it is operational state rather than a domain entity stored in SQLite.

## 9. Web Dashboard

The **Usage** page queries two independent sources on demand. An in-memory quota service reads account limits from the local Codex and Claude Code CLIs. These limits can cover activity outside this Manager. The statistics endpoint aggregates retained headless Runs across this Manager's workspaces by start date, Requirement, model and role. Only the latter data responds to date and provider filters. Native Agent Runs are outside this view. Opening Usage never starts an RD or Reviewer Run and quota failures do not affect scheduling or message consumption.

The Web application contains four boards:

- Requirement: `TODO / DOING / Waiting for confirmation / DONE`;
- Pull Request: `DRAFT / OPEN / CLOSED / MERGED`;
- RD Session: `Idle / Running / Waiting for human / Failed / Completed`;
- Timer: `Active / Completed / Cancelled`.

### Phone layout

Compact screens with a coarse primary pointer use a single-column layout, including phone landscape. The dashboard uses the same Manager client, SSE subscription, drafts and actions as the desktop layout. Bottom navigation keeps Requirements, Sessions and PRs accessible. **More** opens the other views and settings.

The phone Requirement list initially covers the last seven days of creation dates. Search exposes the creation range, which the browser stores per Manager URL. Within that range, the list starts with **Needs attention** (failed, waiting for a human or awaiting confirmation, counted once per Requirement), falling back to **Running** or **All** if empty. It orders rows by last update. Search spans these states. Visible rows can request one message as a preview, falling back to the description. The Inbox always includes all dates. Other phone boards initially show all dates. Desktop boards keep their seven-day default.

The phone Session list uses the same three filters as the Requirement list. In **All**, sessions needing attention appear first, then running sessions, then the rest. Rows in each group are ordered by session update time. Failed sessions offer a retry action. Phone tabs retain independent filters and scroll offsets in memory. Both lists share up to 128 short message previews per Manager in the current dashboard. A visible row can reuse a preview checked within the last minute if its Requirement and Session versions are unchanged. New messages update the preview by sequence.

The phone detail view keeps a compact title bar and reply composer outside the scrollable history. It follows the visual viewport during keyboard changes and preserves scroll position when reading earlier messages. **Details** jumps to the full header. The activity and conversation controls keep separate reading positions while the same Requirement remains open. Returning to the conversation keeps earlier pages and fetches messages after the confirmed cursor. Browser Back closes the phone sheet. Return creates a newline, and tapping Send submits. The plus button exposes attachments and timers.

When a phone returns to the foreground or reconnects, the dashboard refreshes the open Requirement, Runs, PRs and timers and catches up messages from the confirmed page cursor, or reloads the active trace. With no open Requirement it refreshes the dashboard snapshot. Failed replies remain in the editor for inspection and are never submitted automatically.

The mobile header shows the last successful sync time. If a secondary request fails during a refresh, the phone retains the previous data for that resource, shows a refresh warning and continues applying successful updates. A lost connection disables sending. Users can still read loaded messages and edit their draft.

#### Phone Inbox and reading progress

The phone Inbox combines failed Requirements, those waiting for confirmation or human input, and those with unread messages. Each Requirement appears once in the combined list. Category counts refer to tasks and the unread badge on each row counts messages. A separate Running filter includes all running sessions. Opening the next task replaces the current phone sheet in browser history.

The first phone visit sets a time baseline. Each browser stores read positions and unread sequence numbers per Manager URL and Requirement in local storage, with an in-memory fallback. The state contains no message bodies or attachments and is independent of the RD delivery cursor. Incoming non-human messages arrive through SSE and conversation pages. A dashboard refresh checks running and recently updated tasks for messages missed during disconnection. After resuming inside a detail view, the other tasks catch up when the user returns to the list.

The conversation loads earlier pages if needed to reach the first unread message. Reading progress advances through the last visible message when scrolling pauses. Background tabs, previews and the trace view do not advance it. Phone quick replies append localized text to the current draft and preserve attachments. Sending uses the existing reply or start action, and completion retains its confirmation dialog.

### Desktop and shared behavior

Standalone conversation pages center the Requirement details, history, and composer in a column capped at 72 rem. On narrow screens the column uses the available width. The side gutters, header, history, and composer container use the same theme background. The Requirement header is part of the history viewport, so scrolling down moves it out of view without resizing the viewport or moving the composer. Returning to the top restores the details and configuration actions. The dashboard drawer continues to keep its header outside the scrolling history and retains its existing colors.

The top-right **Open conversation in a new page** control on a Requirement conversation opens a separate browser tab at `/?conversation=<requirement-id>&manager=<manager-url>`. This page renders the same conversation and actions directly in the page, with the boards and their navigation hidden. Refreshing or reopening the URL restores the selected Requirement and Manager connection, independently of later changes to the browser's saved connection. It shares the existing SSE updates, browser-local drafts, locale, and theme behavior. A back control returns to the dashboard; missing or purged Requirements show an unavailable state.

Requirement details form a Jira-like work surface containing the description, linked PRs, Run information, and a unified Human/RD/Reviewer/System conversation. A TODO card's Start action opens this work surface and focuses the message composer, allowing optional instructions and attachments to be captured as input to the initial Run; the work surface also offers an explicit start-without-instructions action. Before that first Run, a human can edit the title and description, change the provider, model, and reasoning effort, or restore either CLI default from the work surface. TODO cards offer an adjacent Delete action; deletion requires confirmation and is no longer available after execution starts. The input remains available while RD is running, and pending external-message counts appear on Requirement and Session cards. A clock control beside the chat attachment button creates and cancels one-time or recurring scheduled wake-ups using minute, hour, or day intervals.

The Session board card opens a read-only Agent trace surface. This surface contains only one chronological timeline combining trace events from every Run in the Session; it has no Run selector and does not show the Requirement description, linked Pull Requests, conversation, or reply composer. Requirement, relationship, Pull Request, and Timer entry points continue to use the conversational work surface and do not show the trace panel. The trace timeline shares the conversation viewport semantics: it opens at the latest event, keeps following live events while the viewport remains at the bottom, pauses when the operator scrolls upward, and exposes controls for returning to the top or bottom. Provider JSON events are normalized inside the Codex and Claude Code adapters, persisted once as Run-scoped ManagerEvents, and streamed through SSE as they arrive. The same event rows provide historical traces through a Requirement-level aggregate endpoint, and clients order them by event time with the ManagerEvent sequence as a tie-breaker. The trace includes lifecycle events, reasoning summaries emitted by the Provider, Agent messages, tool calls, command/tool results, and errors. Individual detail values are capped at 64 KiB so a large command result cannot dominate SQLite or the dashboard.

The dashboard supports English and Simplified Chinese. The header language switcher applies the locale immediately and persists the choice in browser storage; a visitor without a saved preference defaults to the browser language. Headless Requirement and Reviewer forms select models from the current provider catalog and retain the CLI-default option. Native Agent Requirement forms select a saved API profile; Native Reviewer forms fix the provider to Native Agent and allow an optional profile or reasoning override. The configuration dialog updates the workspace configuration, distinguishes immediately applied settings from restart-required settings, and contains browser-local settings that take effect without saving the Manager configuration. Its Native Agent panel saves multiple OpenAI-compatible or Anthropic API profiles in a separate owner-only credential store. API keys are never returned to the browser; changes take effect for subsequent Native Agent Runs.

Browser desktop notifications are enabled by default and the preference is stored in that browser. The settings dialog changes it immediately, while the header bell remains a shortcut. Because permission cannot be granted silently, the settings dialog and bell request it only from a direct user action and report blocked, unsupported, or insecure contexts separately. While the dashboard is open, terminal RD Run SSE events (`run.succeeded`, `run.failed`, `run.timed_out`, and `run.cancelled`) create outcome-specific notifications with the Requirement title. Clicking one focuses the dashboard and opens that Requirement. Reviewer outcomes and historical Run snapshots do not notify; Run IDs suppress repeat notifications after an SSE reconnection. Browser notifications require a secure context (localhost or HTTPS) and granted site permission, so a Windows browser using port forwarding can display its own operating-system notifications without a Manager-side Windows integration.

Dashboard synchronization is resource-scoped after initial load. Mutation responses and persisted SSE payloads are merged by resource ID and update time; Messages are additionally ordered and deduplicated by their Requirement-local sequence. Compatibility refreshes for incomplete events are routed only to the affected Requirement, Runs, PRs, ReviewRequests, or Timers and coalesced by that scope. Full workspace snapshots are used for the initial connection, manual refresh and mobile recovery without an open Requirement. SSE replay and newer local state win over an older in-flight snapshot, and ownership checks prevent a payload from entering another Requirement's conversation.

All four desktop boards share a time-range filter. It defaults to the last 7 days and also offers the last 24 hours, 30 days, 90 days, and all time. Requirement, Pull Request, and RD Session boards filter by creation time. The Timer board retains active timers by their upcoming occurrence and filters history by its latest update.

Their shared search box calls the Agent Manager hybrid-search endpoint. A match in a Requirement or any of its conversation messages exposes that Requirement and RD Session; a matching Pull Request title or metadata exposes the PR and its Requirement. Requirement cards show the highest-ranked match source and excerpt so conversation-only matches are explainable.

Running `npx --package @luoyixin/code-factory code-factory-agent-manager start` serves the API, SSE stream, and bundled Web dashboard from the same port and writes the local URL to the log file in the workspace data directory. No separate Web deployment is required.

Conversation drafts are browser-local and keyed by normalized Manager URL and Requirement ID. IndexedDB stores the unsent text and attachment order separately from the original File objects, so editing text does not rewrite attachment bytes. Each save checks actual stored attachment keys and deletes obsolete files in the same transaction, restoring any file removed by another tab before committing its reference. Tabs keep independent editors; the latest save replaces the stored draft. Closing the work surface, switching Requirements or viewing a Session trace leaves drafts intact; reloading the dashboard restores them in the same browser. The composer waits for restoration before accepting input. Image preview URLs belong only to the mounted editor and are revoked when removed or closed, then recreated from the stored Files on reopening. Attachments upload through the existing API only when sending. A successful initial start or reply clears the submitted draft; a failed send keeps it. Every edit receives a unique stored revision. Sending waits for this tab's pending draft writes; successful-send cleanup compares the stored revision with the submitted draft and removes matching metadata and files in one transaction. A late response clears only the submitting tab's unchanged editor and leaves newer drafts saved by other tabs intact, even when their visible contents match. Earlier drafts without revisions remain readable and use their text and attachment IDs for conditional cleanup. When browser persistence fails, an in-memory fallback preserves the draft across conversation openings and the composer explains that closing or reloading the tab will lose it. Drafts do not enter the Manager database or sync between browsers.

## 10. Current Boundary

The Reviewer is instructed to use the GitHub CLI/API to publish inline comments, but structured verification that every expected comment was posted is not implemented yet. The native Timer Agent Trigger is configurable, while the general Agent Trigger extension API remains code-level; dynamic third-party trigger discovery/configuration and a Slack trigger are not implemented. Reconciliation currently uses local `gh` polling; GitHub webhook synchronization, stale-review indicators after head-SHA changes, access tokens, and Manager-enforced worktree isolation remain future work. The daemon supervisor recovers an exited Agent Manager process, but it does not register itself with systemd, launchd, or Windows Service Control Manager and therefore does not provide machine-reboot recovery.
