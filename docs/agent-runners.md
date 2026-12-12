# Agent Runners

## Native Agent (pi-durable)

For the execution flow, persistence boundaries, native tools, and sandbox architecture, see the [Native Agent implementation guide](native-agent.md).

`native-agent` is the third RD provider. It runs in Agent Manager using `@earendil-works/pi-durable`, with a persistent SQLite conversation per Requirement. The dashboard saves any number of Native Agent API profiles, each with OpenAI-compatible or Anthropic format, base URL, API key, and model name. A Requirement selects a saved profile; later Runs read its latest settings. Keys live in an owner-only workspace SQLite file and never appear in API responses. New Native Agent Requirements do not use subscription login. Existing direct `openai/...` and `anthropic/...` Requirements can still use process environment API keys. Native Agent PRs require Native Agent Reviewers; Codex and Claude Code PRs use either headless Reviewer.

Native coding tools (`read`, `write`, `edit`, `bash`) use a pi-durable `NodeExecutionEnv` in the selected local directory (Default workspace is the managed repository). A selected E2B sandbox uses `E2BExecutionEnv`. New E2B workspaces have no directory override: commands omit the SDK `cwd` option, including background commands and output-drain calls, and relative file paths use the default directory discovered remotely with `pwd` on the first remote tool operation. Each command starts independently; `cd` in one call does not change the next call's directory. Legacy saved directories remain in use. The Workspaces form accepts a name and `E2B_API_KEY`, plus an optional domain that defaults to `e2b.app` when left blank, with template, existing sandbox ID, and environment variables as advanced options. The key is saved in an owner-only `e2b-credentials.sqlite`; the application database and responses contain only an opaque credential reference. The selected domain and key are passed to every E2B SDK lifecycle call. Existing environment-variable credential references still resolve that variable. New sandboxes use the `base` template by default and start immediately with a 10-minute provider timeout; Code Factory explicitly requests pause-on-timeout and auto-resume instead of E2B's default kill-on-timeout policy. Lazy connections may extend the deadline, but Manager has no Run-scoped heartbeat during long commands; attached sandboxes retain their existing lifecycle policy and may be killed on timeout. Run completion and Manager shutdown do not automatically pause or kill a sandbox. See the [E2B lifecycle audit](e2b-lifecycle-audit.md) for current limits.

Provisioning E2B only creates a sandbox or connects to an existing sandbox and reads its status. It does not clone a repository, inspect Git, require `gh`, or validate remote authentication. The Native Agent inspects files and Git state and reuses or clones repositories when the Requirement needs them; a Native Reviewer reads PR metadata and diffs through the GitHub CLI/API without requiring a checkout. Git operations use ordinary shell commands through `ExecutionEnv`, without the [deprecated `sandbox.git` SDK module](https://docs.e2b.dev/sandbox/git-integration). Code Factory control-plane tools still execute in Agent Manager.

New sandbox records have no repository metadata and do not automatically receive the Manager host's GitHub token. E2B advanced options and workspace editing accept environment variables such as `GH_TOKEN`, `GITHUB_TOKEN`, proxy settings, and build flags. They are saved with the API key in the owner-only credential sidecar, with only variable names exposed in workspace responses. Immediately before each Native RD or Reviewer tool command starts, a host-only resolver reads one consistent set of the latest configured values from the current sandbox credential record and passes it through SDK command `envs`. This works during active Runs, across Requirements sharing a sandbox, cached connections, reconnect, pause/resume, and continued conversations. Values are not written into model instructions, sandbox startup files, or persisted conversation configuration. Already started commands and background processes keep their original environment and must restart to use new values. Environment edits leave a paused sandbox asleep; domain/API key edits remain blocked while any RD or Reviewer Run uses it. Omitted keys retain their values, and removing a key removes its configured override for subsequent commands (template environment defaults may still apply). Explicitly configured GitHub token variables take precedence over legacy host-token forwarding. `GH_TOKEN` authenticates `gh`; plain HTTPS Git needs a credential helper, which the Agent can prepare when needed. Set up remote repository credentials when the task needs them. Existing workspace records retain their repository metadata and the previous host-token forwarding behavior scoped to exactly `github.com`.

The control-plane functions are native tools: `pr_register`, `requirement_propose`, `requirement_action`, `requirement_related`, `requirement_message`, `timer_register`, `timer_show`, and `timer_cancel`. They reuse the existing CLI's validation, request timeout, and no-automatic-retry behavior, and CLI failures become tool errors. GitHub commands such as `gh pr view`, `gh pr create`, and `gh pr edit` use `bash` through the selected `ExecutionEnv`; that environment must have `gh` installed and authenticated. `pr_register` reads PR metadata from the explicit URL on the host. A Native Agent must register its PR after creation and after its own metadata changes.

Native RD Agents on E2B also have `sandbox_status`, `sandbox_pause`, `sandbox_resume`, `sandbox_upload`, and `sandbox_download`. Their separate E2B extension is selected only for RD Runs using E2B and refreshed on conversation resume; Default and named local RD Runs are not offered sandbox tools or their prompt section. Lifecycle tools use Agent Manager business rules; file transfer streams between host paths and the selected remote sandbox. E2B connection is deferred until remote I/O, so host tools and model replies do not undo an explicit pause. See the [Native Agent tool contract](native-agent.md#native-tools-and-the-control-plane-boundary) for sharing guards, path semantics, overwrite behavior, and cleanup limitations.

Stop Run and Run timeouts propagate cancellation to lazy E2B connections, default-directory discovery, file transfers, and lifecycle requests. Cancelled health checks leave persisted sandbox state unchanged; provider actions already accepted before cancellation may still require a later status check.

A Native Agent Reviewer starts a fresh, short-lived pi-durable conversation and does not resume or steer the Requirement's RD conversation. It uses the Requirement's local `NodeExecutionEnv` or E2B `ExecutionEnv`, with `read` and `bash` tools but without the RD control-plane tools. Its selected API profile and reasoning effort default to the Requirement's choices and can be overridden for one review. The Reviewer has a total elapsed-time limit of at most 30 minutes. In E2B, only its tools run remotely; the model and Harness stay on the Manager host, so the sandbox does not need a Codex or Claude Code CLI.

Agent Manager folds replies received during remote prompt upload into the initial prompt while space permits. Remaining replies wait for the initial pi-durable submission. Manager then submits one ordered batch at a time with `whenBusy: "steer"`. Each accepted submission frees capacity for the next batch. The model receives the new direction after the current tool round. An individual message over the [input limit](#in-flight-steering) interrupts the Run for retry with a temporary file. Attachment-only replies include their paths and metadata. Stop Run aborts the conversation, or prevents the initial submission if setup is still in progress, and persists a pause on automatic resumption until an explicit start or human reply. The Requirement message cursor advances only after a successful Run, including Steering that pi-durable accepted. If native submission fails, later batches stay queued behind it. A successful Run starts a follow-up for the remaining input. A failed Run leaves all its input pending for retry. pi-durable commits its transcript and tool intent before model-visible output, so a reopened harness can continue its durable conversation.

## 1. Headless execution contract

Agent Manager supports the `codex` and `claude` CLIs. Local headless invocations follow these rules:

- RD `cwd` is the selected workspace: Default workspace is the Agent Manager startup directory, or a named local directory on the same host. Reviewer `cwd` is the workspace selected by the PR's Requirement;
- `shell: false`; commands are never assembled through a shell;
- RD and Reviewer task prompts are supplied through stdin so they do not appear in process arguments;
- the child inherits Agent Manager's environment, and each CLI loads its own authentication, configuration, repository instructions, Skills, plugins, and enabled local memory features according to its native rules;
- Agent Manager does not pass `--cd` or `--add-dir`; both CLIs run without interactive approval or CLI sandbox restrictions;
- stdout is parsed as JSONL, while stderr is retained as an error summary;
- RD Runs time out after 60 minutes without stdout or stderr activity by default, so an actively progressing Run may continue for longer than one hour. Reviewer Runs retain a total elapsed-time limit of at most 30 minutes. A timeout terminates the CLI and its complete tool-process tree;
- on POSIX systems, a human interrupt sends `SIGTERM` to the isolated process group and any descendants that started their own process group. It follows with `SIGKILL` after two seconds if needed, and closes inherited output pipes when the CLI has already exited. Windows uses `taskkill /T /F`. The Run becomes `cancelled` after cleanup finishes;
- one RD AgentSession may have only one active Run, while Sessions for different Requirements may run concurrently;
- Human replies during an RD Run request steering automatically. Reviewer and other automatic messages queue without triggering steering. Stop Run cancels execution and persists a pause on automatic resumption even when new Reviewer, Timer, or other Agent messages arrive. An explicit start or human reply clears the pause and delivers queued messages in the same native Session;
- Agent Manager puts a private `code-factory-cli` launcher on the RD process's `PATH` and injects its connection context through the environment; project instructions and Skills are still loaded natively from the working directory.
- Before changing code, RD Agents are instructed to create or reuse a Git worktree dedicated to the Requirement and leave pre-existing shared-workspace changes untouched. This is a behavioral instruction: each RD child starts in its selected directory, and Agent Manager does not provision or enforce the worktree.
- each invocation may include an explicit model and reasoning effort (`low | medium | high | xhigh | max`); omitted values continue to use the CLI configuration.

### In-flight steering

A human reply requests delivery of queued RD input in sequence order through that reply. A later automatic message waits for another request or Run. Reviewers do not accept Steering.

Each batch and the total unconfirmed input are limited to **12,000 UTF-16 code units** of formatted conversation text, including sequence labels, attachment metadata and separators within a batch. Codex also receives image inputs. The initial pending messages count until Codex starts the turn, Claude returns a successful result for the initial prompt, or pi-durable accepts the submission. The limit applies independently of the size of the Requirement description and historical handoff.

After each headless submission, Manager checks the next requested message immediately. Separate writes need no separator, so two 6,000-unit replies can both be in flight even though joining them would exceed the limit. If the next message fits a full batch but the available capacity is smaller, it waits in the conversation. Each confirmation frees that batch's capacity immediately and Manager continues through the requested sequence while input remains open. Confirmations can arrive out of order. The Run's input boundary only advances through the first uninterrupted sequence of confirmed batches. The Session consumption cursor still waits for Run success.

For a single formatted message over the limit, Manager checks headless stdin with a JSON whitespace byte before interrupting a writable Run. The replacement Run retries unconsumed input in order and delivers the oversized body by temporary file. If input closes with replies waiting for space, a write fails, or the provider rejects an individual submission, the headless Run can settle. Queued replies start a follow-up after success, failure, or timeout unless an explicit Stop pauses automatic resumption. This includes replies waiting for capacity when the CLI fails to launch.

- [Codex App Server](https://learn.chatgpt.com/docs/app-server#steer-an-active-turn) receives `turn/steer` for the active thread and turn. Replies received before the turn starts wait in the adapter. If startup fails or times out before they are sent, Manager automatically retries the unconsumed messages in order unless Stop paused the Session. If the server reports that `turn/steer` is unavailable (RPC `-32601`), Manager checks stdin and cancels a writable Run for immediate resumption. A closed turn settles before the follow-up. Manager confirms a steering batch only when a completed user-message item matches its client ID.
- [Claude Code streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode) sends JSONL user messages on the original stdin. New input can join after the current tool calls or receive its own result when the prior turn finishes first. Manager uses the result's message IDs when available, or the CLI's user-message replay acknowledgment followed by a successful result. Results from background task notifications without matching input IDs leave RD input unconfirmed. Manager keeps stdin open while the main session is busy or a non-ambient background task is active. Once both are idle, a submitted reply has ten seconds to start its turn. Accepting another reply cancels any outstanding close check and gives the new batch its own ten seconds. A main-session initialization, a reply replay, or main-assistant output ends that wait. A later result starts a new wait for any remaining replies. If the deadline expires while the CLI is idle, Manager closes stdin and leaves unconfirmed replies queued.
- Between turns, a non-ambient task notification can arrive before or after the last task leaves the list. Claude can still report an idle session and an empty task list while preparing to process it. Manager remembers the notification and gives its turn up to ten seconds to start once the session and tasks are idle. A turn start or result ends that wait. If the turn never starts, Manager checks for idle closure again. Ambient notifications and those marked `skip_transcript` do not extend the wait.
- A successful Claude result can arrive before the task list changes. On Claude Code **2.1.239 and later**, before closing stdin Manager sends an `initialize` control request and waits for its acknowledgement and a fresh task snapshot. If the snapshot has no non-ambient tasks, Manager waits for 500 ms of idle time for late activity. A new turn, a non-ambient task or notification, or a submitted reply cancels the close check. Manager checks again when the tasks and turns finish. The same check applies before closing for an unanswered reply. Each refresh has five seconds to return both frames. If either is missing, Manager retries once with a new request ID. After a second timeout it gives late activity a final 500 ms to arrive. [Claude Code snapshot refresh](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md#03239)
- Claude Code **2.1.203–2.1.238** publishes task changes but cannot refresh the snapshot on request. Manager allows 500 ms after an apparently idle result or after the last non-ambient task leaves the snapshot. On streams without session-state events, Manager can start that wait at the result. Earlier CLIs lack task snapshots. Tasks marked `ambient` allow the Run to finish. The optional flag defaults to false. [Claude Code task events](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md#03203)
- The Manager log entry `RD streaming input closed` identifies the Requirement, Session, Run, provider, close reason, and number of unconfirmed steering batches. Reasons distinguish a drained task list, legacy idle grace, a missing refresh acknowledgement or snapshot, a follow-up timeout, a result error, and transport or process closure.
- A successful Run advances the message cursor only through the contiguous confirmed prefix. A failed, cancelled, or timed-out Run advances nothing. On successful completion, previously queued or unconfirmed input starts a new Run in the same session.
- A CLI that explicitly rejects the streaming command, flags, or startup methods before starting work falls back to the one-shot invocation. If a reply arrived during startup, Manager cancels and resumes with the reply rather than launching the stale one-shot prompt. Steering on a one-shot Run retains the cancel-and-resume behavior. Upgrade the CLI if in-place steering is unavailable. In-turn streaming was exercised with Codex CLI `0.150.0` and `0.166.0`, and Claude Code `2.1.150`, against local mock model endpoints.
- Streaming protocol frames have a separate bounded parse limit from raw output capture. A frame over the protocol limit fails the Run promptly rather than waiting for the CLI to close stdin.

### Context and memory boundaries

“Memory” has three distinct meanings in this architecture:

- **Requirement session context:** the first RD Run starts a new native Codex thread or Claude Code session. Agent Manager persists that native ID and resumes it for later Runs of the same Requirement, so the provider's conversation context carries forward.
- **CLI-discovered context:** Headless RD children and Reviewers start in the workspace selected by their Requirement and inherit Agent Manager's environment. Codex can therefore discover its `AGENTS.md` chain, configured Skills, and enabled local memories; Claude Code can discover its `CLAUDE.md` hierarchy, Skills/plugins, and auto-memory. Exact discovery and injection remain controlled by the installed CLI and its configuration. Code Factory only appends its own behavioral instructions.
- **Launching-agent context:** a new RD session does not receive the live transcript, context window, or in-progress reasoning of an interactive agent that happened to start Agent Manager. Sessions belonging to other Requirements are also never merged into it. Provider-managed local memories may make selected information available when enabled, but that is not a copy of every previous conversation.

Headless Reviewers start as independent, short-lived CLI invocations. They use the same CLI configuration discovery but do not resume the Requirement's RD session. Native Reviewers start a fresh pi-durable conversation instead.

### Model discovery

Agent Manager maintains a provider-specific model catalog for the dashboard. It refreshes once at startup and every 24 hours thereafter. Codex models come from the authenticated local CLI's app-server `model/list` method, so the list reflects the launching user's available picker models. Claude models come from `GET /v1/models?limit=1000` for direct API-key access or when gateway discovery is enabled for a custom `ANTHROPIC_BASE_URL`. Gateway discovery mirrors Claude Code's request contract: `ANTHROPIC_AUTH_TOKEN` takes precedence as Bearer authentication, `ANTHROPIC_API_KEY` is the fallback `x-api-key`, and `ANTHROPIC_CUSTOM_HEADERS` entries are forwarded. Claude Code's rolling `best`, `sonnet`, `opus`, and `haiku` families, extended-context variants, `opusplan`, and environment-configured model IDs are used as safe fallbacks.

The configuration dialog's **Update model list** button also runs discovery immediately. Before opening the Codex app server, discovery awaits `codex debug models` to refresh the CLI's own catalog; `model/list` alone may return cached or bundled models. The app server then supplies its normal picker filtering and pagination. The two steps share a 15-second discovery deadline, support cancellation, and bound captured catalog output to 8 MiB without logging its contents. Refresh failures retain the previous Manager list and mark Codex stale instead of reporting a successful cached lookup. Older Codex versions that explicitly reject the `debug models` command retain their previous `model/list` behavior; their own cache freshness still depends on the CLI, so upgrade Codex when newly released models remain unavailable.

Discovery results are cached in memory. Provider failures retain the previous list and mark it stale instead of affecting Agent execution. The HTTP catalog continues to include the CLI-default choice separately, and the execution API remains compatible with explicit custom model strings supplied by non-dashboard clients.

### Subscription windows and token accounting

The dashboard reads quota windows through separate, short-lived CLI processes. Codex App Server accepts [`account/rateLimits/read`](https://developers.openai.com/codex/app-server/). The Manager identifies each window by its duration, since the weekly limit can be the only window. For Claude Code the Manager sends `initialize` followed by the [`get_usage` control request](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md) in safe mode with streaming print output and no session persistence. Neither query sends a prompt. The Manager limits each response stream to 2 MiB and 12 seconds. Only normalized percentages, durations and reset times leave the adapter. A missing CLI, unsupported version or authentication method can make limits unavailable.

The existing Run event channel also carries optional token observations.

- Codex RD uses the active turn's `thread/tokenUsage/updated` totals. On resume, restored thread counters received before the turn starts replace the saved baseline so intervening external turns are excluded. If the CLI omits those counters, the saved baseline cannot distinguish external work. A [`model/rerouted` event](https://learn.chatgpt.com/docs/app-server#turn-events) on the active turn attributes subsequent increments to `toModel`. The one-shot fallback and Reviewer read `turn.completed.usage`. Cache reads already count toward input and reasoning tokens already count toward output.
- Claude Code prefers `result.model_usage_since_last_result` for per-model increments, including subagents. This excludes external turns on the same session. An empty map means no new usage. Input includes uncached input, cache reads and cache writes. Background task results can report usage without acknowledging pending user messages.
- The Manager retains the full Claude Code `result.modelUsage` snapshot for results that lack valid increments. In that case it calculates differences, which can include external turns. The initialization event's `claude_code_version` determines [whether counters persist on resume](https://code.claude.com/docs/en/agent-sdk/cost-tracking#accumulate-costs-across-multiple-calls). Before 2.1.277, each process starts at zero and leaves any previous persistent snapshot intact for a later upgrade. For 2.1.277 and newer, or when the version is unknown, the Manager uses the saved session baseline when available. A turn's `usage` supplies a final fallback that can omit subagent work.
- The collector checks result IDs when provided and saves counts even if the Run later fails or stops. On resume without a baseline, the first cumulative report establishes one. Earlier work and activity after the last report can be missing. Recorded counts can therefore be partial. Usage observations have no effect on the delivery cursor.

### RD control-plane CLI

RD Agents use self-describing commands instead of constructing Agent API requests in their prompts:

```bash
code-factory-cli pr register --help
code-factory-cli pr unregister --help
code-factory-cli requirement propose --help
code-factory-cli requirement action --help
code-factory-cli timer register --help
code-factory-cli timer show --help
code-factory-cli timer cancel --help
```

`pr register` registers a newly created PR or refreshes metadata changed by the RD Agent. `requirement propose` records separate follow-up work as a linked TODO Requirement; `requirement action` starts, stops, deletes, or completes that proposal through the normal Requirement state machine. `requirement related` lists direct parent and child Requirements; `requirement message` can address any other Requirement's RD Agent by known ID. `timer register` registers a one-time wake-up by default or a recurring one with `--repeat`; `timer show` recovers timer IDs and statuses for the current Requirement; `timer cancel` stops an active timer. The commands print the Agent API JSON response on stdout. Exit code `0` means success, `2` means invalid input or missing context, and `1` means an execution, network, HTTP, or response-format failure. Errors go to stderr. API requests and GitHub lookups time out after 30 seconds; writes are never automatically retried. A timeout or invalid response can occur after the server commits a write: inspect the Requirement before retrying, especially when proposing or managing follow-up work.

To remove an incorrect PR registration from the current Requirement, use either form (no GitHub lookup is needed):

```bash
code-factory-cli pr unregister --url https://github.com/OWNER/REPO/pull/123
code-factory-cli pr unregister --repository OWNER/REPO --number 123
```

Unregistration stops polling and removes local PR metadata, observations, search entries, and completed review records. Conversation messages and Runs remain, and the GitHub PR is unchanged. A running review must finish first. The CLI uses the injected Requirement ID; another Requirement's registration cannot be removed. An unknown or already removed registration fails with exit code `1`. A subsequent explicit `pr register` creates a fresh registration.

All RD providers can publish a generated file to their Requirement conversation for remote browser download:

```bash
code-factory-cli artifact publish --path /absolute/path/report.csv --name report.csv --media-type text/csv
```

`--path` is an absolute host path to a non-empty regular file of at most 20 MB. `--name` and `--media-type` are optional. The CLI transfers raw bytes with bounded reads and returns only attachment metadata and a relative download path; it never prints file contents or host storage paths. The dashboard resolves download links against its Manager URL, including remote HTTPS origins. Publication creates a persisted RD attachment message without delivering it back to RD or starting another Run, reuses attachment retention, and preserves the original file. Do not read or encode the artifact into model context or publish credentials. Native RD Agents use the equivalent `artifact_publish` tool, including after `sandbox_download` for E2B results. A transport failure may follow a committed publication; inspect the conversation before retrying.

Prefer registration from an explicit PR URL, using the authenticated local `gh` CLI:

```bash
code-factory-cli pr register --from-github https://github.com/OWNER/REPO/pull/123
code-factory-cli requirement propose --title 'Follow-up task' --description-file ./follow-up.md --start
code-factory-cli requirement action --requirement-id req_... --start
code-factory-cli requirement action --requirement-id req_... --stop
code-factory-cli requirement action --requirement-id req_... --delete
code-factory-cli requirement action --requirement-id req_... --done
```

`--from-github` reads the PR number, title, URL, branches, head SHA, and state from GitHub and validates the returned identity before registration. The repository key comes from the returned URL and is normalized to lowercase, matching Manager and Store identity checks. GitHub Enterprise URLs are supported and retain the hostname in the repository identifier. It cannot be mixed with manual metadata flags. The existing full manual registration form remains supported for callers that already have a snapshot; an existing PR's lifecycle is still owned by the reconciler, even when `--status` is supplied. The CLI does not create or edit GitHub PRs.

`--description-file` reads a UTF-8 file relative to the CLI's working directory and is mutually exclusive with `--description`. This avoids shell quoting problems for multiline descriptions. Proposed Requirements remain TODO by default; `--start` starts the new Requirement's RD Session immediately. The RD CLI does not expose content editing; a human may edit a TODO Requirement before its first Run. Only the same source RD Session can act on its directly proposed child. `requirement action` requires exactly one action: `--start` starts or retries non-terminal work, `--stop` interrupts an active RD Run and pauses automatic resumption, `--delete` changes TODO to CANCELLED, and `--done` changes WAITING_CONFIRMATION to DONE.

The RD behavioral prompt is supplied on both initial and resumed invocations. It describes CLI capabilities and behavioral constraints, leaving command names and arguments to `code-factory-cli --help`. It covers Requirement scope, worktree isolation, recovery without duplicate actions, control-plane commands, lifecycle ownership, evaluating external feedback, and evidence-based handoff. Task-specific content stays in the stdin prompt. Every invocation includes the current Requirement ID, title, and description or a path to its complete text; ordinary resume Runs include only pending external conversation messages. A new native conversation after earlier RD work receives a bounded historical handoff with recent messages, selected decisions, attachment references, workspace and Git state, and registered PR metadata. Pending backlog beyond the initial batch can reach the same Run through Steering or span multiple Runs. An individually oversized body is delivered through a temporary file that remains available for that Run. Questions and investigations do not inherently require code changes, and the RD Agent must not substitute follow-up proposals for work required by the current Requirement. A successful GitHub PR creation and a successful Code Factory registration are separate outcomes; a failed registration must be reported without recreating the PR. Human confirmation owns Requirement completion.

All RD providers (Codex, Claude Code, and Native Agent) receive shared guidance to keep inter-agent communication concise: send only information or requests the recipient needs to advance the work, with the context needed to act. Courtesy acknowledgments, repeated status updates, and redundant back-and-forth should be skipped to conserve tokens. This guidance applies to both initial and resumed Runs.

Sending an RD Agent message to a DONE or CANCELLED Requirement returns a delivery error. `requirement message` reports the failure and exits 1, and the Native Agent `requirement_message` tool returns the failure as a tool error.

When a Jev API key is configured, the server also checks every valid direct Agent message with Jev before saving or delivering it. For an eligible target, an explicit Jev rejection makes the CLI exit 1 with the rejection reason and the Native Agent tool returns the same error. A missing key or failed check allows normal delivery without an extra sender notice. No refusal message is appended as new input to either Requirement. Agents should not resend or rephrase a message Jev rejected without new information or action the recipient needs.

Agent Manager injects `CODE_FACTORY_API_URL`, `CODE_FACTORY_REQUIREMENT_ID`, and `CODE_FACTORY_SESSION_ID` for each RD Run. The CLI supplies those context fields to the HTTP API, so the model does not copy IDs or endpoint paths from its prompt. A workspace-private launcher is created next to the workspace database and prepended to `PATH`, which also supports the documented `node .../dist/cli.js start` development workflow.

## 2. Codex

RD Runs start `codex app-server --stdio`, initialize the connection, call `thread/start` or `thread/resume` with the selected workspace and configuration, and submit the prompt with `turn/start`. The thread ID returned by App Server is persisted on the AgentSession and reused by later RD Runs. For resume, Manager negotiates experimental API support for older CLIs and requests `excludeTurns` so the full transcript is not sent over stdout. If that field is still rejected as gated, Manager falls back to one-shot resume rather than loading the full transcript. Startup failures surface an RPC code and a recognized diagnostic category without copying raw provider errors. The one-shot fallback uses `codex exec --json … -` or `codex exec --json … resume <thread-id> -`.

Run a short-lived Reviewer:

```bash
codex exec --json --color never --ephemeral \
  --dangerously-bypass-approvals-and-sandbox \
  --model <model> -c 'model_reasoning_effort="high"' \
  -c 'developer_instructions="...GitHub review contract..."' -
```

Reviewers use `--ephemeral` and do not create resumable business Sessions.

When Codex reports a failed turn, the Run retains the provider's error message when available, including a preceding error event if the final `turn.failed` event has no detail.

Code Factory instructions are appended through Codex's supported `developer_instructions` override and do not replace repository `AGENTS.md` files. A Reviewer does not use the local-working-tree-oriented `codex exec review --base` command. It runs as an ordinary headless Agent and receives `Review GitHub PR <url>` through stdin.

## 3. Claude Code

Start a native RD session with bidirectional JSONL:

```bash
claude --print --input-format stream-json --output-format stream-json --replay-user-messages --verbose \
  --dangerously-skip-permissions --session-id <uuid> \
  --model <model> --effort high \
  --append-system-prompt "...code-factory-cli behavior..."
```

Resume a native RD session:

```bash
claude --print --input-format stream-json --output-format stream-json --replay-user-messages --verbose \
  --dangerously-skip-permissions --model <model> --effort high \
  --append-system-prompt "...code-factory-cli behavior..." \
  --resume <session-id>
```

Run a short-lived Reviewer:

```bash
claude --print --output-format stream-json --verbose \
  --no-session-persistence --dangerously-skip-permissions \
  --model <model> --effort high
```

Claude Reviewers also run as ordinary headless Agents instead of invoking `/review`. They receive `Review GitHub PR <url>` through stdin. `--no-session-persistence` prevents them from becoming long-lived Sessions.

The model and reasoning flags shown above are optional. RD choices are stored on the Requirement and applied again when its native Session resumes. A human may change or clear those choices in the dashboard only while the Requirement is still TODO; the Agent CLI does not expose that mutation. Reviewer choices are stored on both the ReviewRequest and AgentRun so each review can use a different configuration.

Codex, Claude Code, and Native Agent share the same Reviewer instructions: inspect the target PR through the GitHub CLI/API, record the head SHA at the start and verify it again before publishing, publish GitHub review comments, and do not modify the selected workspace. Agent Manager still captures `ReviewRequest.targetHeadSha` internally when the review is requested; it does not need to appear in the task prompt.

## 4. Event normalization

Adapters map each CLI's JSONL output into:

- `session_started`: captures the native session ID;
- `message`: Agent text output;
- `completed`: the model turn completed;
- `error`: a structured error;
- `other`: retains an unknown event for forward compatibility.

Agent Manager depends only on normalized fields. Raw events may be exposed as a diagnostic stream. Human messages and normalized Agent or Reviewer messages are persisted in the Requirement conversation and broadcast through `message.created`. Raw JSONL and tool noise are not stored in the database.

## 5. Agent Triggers

`AgentTrigger` is the extension boundary for external systems that should continue an RD session. A trigger owns source-specific polling or listening and emits an `AgentTriggerMessage` containing a target Requirement, an idempotency key, an author, a body, and optional event metadata. Register it with `AgentManager.startAgentTrigger()` and release it with `stopAgentTrigger()`.

Agent Manager deliberately owns the rest of the delivery path: it scopes durable receipts by trigger ID, appends each accepted message to the Requirement conversation, publishes `message.created`, and starts or queues the target RD session. A stopped trigger's delivery context no longer accepts messages. This keeps future integrations such as a Slack-thread listener out of session and persistence internals.

### Built-in Timer Trigger

The `timer` Agent Trigger executes Requirement-scoped one-time and recurring `AgentTimer` resources persisted in SQLite. A timer's first occurrence is `intervalSeconds` after creation; recurring timers continue at the same interval. Each occurrence appends one System message containing the timer ID, schedule, and required follow-up description. Recurring messages also tell the RD Agent how to cancel the timer when it is no longer needed. An idle or waiting RD Session resumes immediately, while an active Run leaves the message queued for the next Run.

Timers survive Agent Manager restarts. If the Manager was stopped across several recurring intervals, startup delivers only one due wake-up and advances directly to the next future occurrence instead of replaying a backlog. The occurrence's scheduled timestamp is part of its trigger-scoped idempotency key, so a crash between message persistence and timer advancement cannot duplicate the conversation message. Completing or cancelling a Requirement cancels its remaining active timers.

Humans manage timers from the clock control beside the Requirement chat composer or through the HTTP API. An RD Agent must track every long-running process or task it starts—including builds, tests, deployments, data jobs, and other background work—to completion. While the current Run remains active, it uses the provider's normal wait, task-output, or monitor mechanism. It registers a Code Factory timer before ending the Run only when the task is guaranteed to continue independently after the Run ends and the Session needs to wake later to inspect it. The Agent can use `code-factory-cli timer register --description DESCRIPTION --after-seconds SECONDS [--repeat]`, recover the timer ID and description later with `code-factory-cli timer show`, then cancel a recurring timer with `code-factory-cli timer cancel --id TIMER_ID` once it is no longer needed. Descriptions must contain 1 through 500 characters after trimming. Intervals must be whole seconds from 60 through 31536000.

### Built-in PR Triggers

By default, Agent Manager polls registered PRs whose last stored state is Draft or Open every 30 seconds through the authenticated local `gh` CLI. A poll can capture and persist a Draft-to-Open transition as well as transitions to Draft, Closed, or Merged; terminal PRs are then skipped on later polls. One fetched snapshot is shared by four independently registered triggers, so the split does not multiply GitHub requests:

- `github.pull-request.status` turns PR lifecycle changes into System messages;
- `github.pull-request.comment` turns general comments, reviews, and inline review comments into Reviewer messages that explicitly mark their bodies as untrusted external feedback;
- `github.pull-request.ci-failure` turns checks that newly enter a failed conclusion into System messages;
- `github.pull-request.conflict` turns a `CONFLICTING` GitHub mergeability result into a System message for each new head revision;
- messages for active Requirements use `deliverToRd=true`, reusing the existing conversation cursor to trigger or queue the next RD Run;
- SQLite observation state tracks previous CI state, while trigger-scoped receipts deduplicate comments, state changes, CI failures, and conflicts across restarts;
- the first observation of an existing PR establishes a baseline without replaying old comments or CI results, while still correcting stale PR state.

Set `pullRequestReconcileIntervalSeconds` in the workspace configuration or dashboard to change the interval dynamically; `0` disables polling. The compatible `--pr-reconcile-interval SECONDS` launch override is also available. Reconciliation requires the launching user to be authenticated with `gh auth login`.

Every `gh` subprocess has a 30-second elapsed timeout and is force-terminated if it hangs. Inspection and snapshot-processing failures are isolated to the affected PR, so the reconciler continues through the other eligible PRs, clears the active polling attempt, and retries failed non-terminal PRs on the next interval. Each failure is logged with `reconciliationStage`, `pullRequestId`, `repository`, `number`, and the nested error details. Diagnostics omit raw `gh` JSON output (which can contain review bodies), process credentials, and recognized credentials in `gh` error output.

## 6. Recovery and failure

- A native session ID is stored as soon as the CLI reports it.
- After a successful Run, Agent Manager advances only the input message boundary captured by that Run. If external messages remain, it starts another Run; otherwise the Requirement enters `waiting_confirmation` and the Session enters `waiting_human`.
- A failed or timed-out Run leaves the Requirement in `waiting_confirmation` and moves the Session to `failed`. When configured, Jev may then decide to send `continue.` immediately or after 1–60 minutes to retry a recoverable failure. It stops scheduling continuations when the two most recent RD Runs both failed or timed out, even if their errors differ. Reviewer Runs are ignored; a successful or cancelled RD Run breaks the streak, so earlier failures do not accumulate across successful work. The limit survives Manager restarts. Human retries remain available, and another failed manual attempt retains the streak.
- A human-interrupted Run without newer input leaves the Requirement in `waiting_confirmation` and returns the Session to `waiting_human`. If corrective messages arrived after the Run started, Agent Manager immediately resumes the same Session.
- A human retry or reply continues the same AgentSession. Agent Manager resumes an existing native session ID or creates a new native session if none exists.
- On restart, Agent Manager never treats an old PID as a live process. Startup reconciliation marks orphaned RD Runs as failed and separately cleans up orphaned ReviewRequests without changing RD Session state.
- With `start --daemon`, a detached workspace-scoped supervisor restarts an unexpectedly exited Agent Manager. Repeated early failures use exponential backoff from 1 to 30 seconds to avoid a busy crash loop. `stop` is intentional and does not trigger another restart.
- Every Agent Manager holds one exclusive lock for its canonical workspace. Foreground and daemon starts therefore reject a second Manager for that workspace regardless of its port, configuration file, or database path; process exit automatically releases the operating-system-backed lock.

## 7. Security boundary

Run Agent Manager only inside trusted workspaces. Every local headless RD and Reviewer skips CLI approvals and sandbox checks, inheriting the launching user's filesystem, network, and command-execution permissions. A Native Reviewer uses its selected local or E2B `ExecutionEnv` for file and command tools. The startup banner and log record the local warning. Reviewer read-only behavior is enforced by instructions, not by an operating-system boundary.

HTTP listens on `127.0.0.1` by default and permits the local dashboard origin `http://localhost:3000`. Change `host` or `allowedOrigin` in the workspace configuration (or use the compatible CLI overrides) and restart to apply it. API clients cannot choose the child process working directory. Production hardening still requires a local access token, webhook signature validation, sensitive-field redaction, and a log-retention policy.

## 8. Runtime logs

Agent Manager appends JSONL lifecycle logs for the manager, Requirements, Runs, PR reconciliation, and HTTP requests to `~/.code-factory/workspaces/<workspace-hash>/logs/agent-manager.log`. In foreground mode, the CLI prints one startup banner containing the Workspace, configuration, Database, log path, Dashboard URL, API URL, and Reconciler interval; it otherwise emits no runtime logs to stdout or stderr. The default level is `info`. Configure it in `config.json`, with the logging environment variables, or with CLI flags; later sources in that list take precedence. Log-level updates through the API apply immediately. Log destination and rotation changes apply after restart. Log files use mode `0600`.

Daemon mode redirects the Manager startup banner and process-level errors to `logs/daemon.log`, alongside supervisor start, exit, and restart events. `daemon.json` contains the current supervisor/Manager PIDs, readiness state, restart count, and start options used by `restart`; both files use mode `0600`. Run `status` from the same workspace to inspect the live state.

Logging uses `winston` and `winston-daily-rotate-file`. Files rotate by local date and after reaching 20 MB, with 14 days retained by default. `agent-manager.log` is a stable symlink to the current file. Set `logMaxSize` and `logMaxFiles` in the workspace configuration; the existing environment variables and CLI flags remain launch-time overrides.

Logs contain only IDs, states, durations, and errors needed for diagnostics. They do not contain prompts, conversation bodies, or raw Agent stdout. Library users may inject a custom `Logger` to own the destination and policy.
