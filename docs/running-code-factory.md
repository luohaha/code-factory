# Running Code Factory

This guide covers prerequisites, npm-based startup, daemon operation, configuration, CLI options, and workspace data. For source installation and local development workflows, see the [Development guide](development.md).

## Prerequisites

- Node.js 22.19 or newer;
- at least one installed and authenticated Agent CLI: `codex` or `claude`;
- GitHub CLI (`gh`) installed and authenticated for pull-request reconciliation and review workflows.

## Start from npm

Run Code Factory from the repository that its agents should manage:

~~~bash
cd /path/to/the/repository/to-manage
npx --package @luoyixin/code-factory code-factory-agent-manager start --daemon
~~~

The startup directory becomes the managed workspace and the initial working directory for every RD and Reviewer agent. The dashboard listens on [http://127.0.0.1:4310](http://127.0.0.1:4310) by default.

Code Factory allows only one Agent Manager process for the same canonical workspace. A second foreground start, or a foreground/daemon mixed start, fails with an `already running for workspace` error even if it uses a different port, configuration file, or database path. Repeating `start --daemon` is idempotent: it reports the existing daemon instead of launching another one. The workspace lock is released automatically when the owning process exits, including after a crash.

On first start, Agent Manager creates a workspace-scoped configuration file at `~/.code-factory/workspaces/<workspace-hash>/config.json`. The dashboard settings dialog can edit it. PR reconciliation intervals, terminal Requirement and attachment retention periods, Jev API key, and log levels are applied immediately; network, storage, browser, and log-rotation changes are saved for the next restart.

### npm 12 reports EALLOWREMOTE for yallist

Code Factory 0.2.19 fixes this error when upgrading from a cached 0.2.17 or 0.2.18 installation. Once 0.2.19 or later is available as `latest`, retry the [standard npx command](#start-from-npm) without clearing the cache or changing `allow-remote=none`.

If you need to stay on 0.2.18, specify the exact package version. This uses a separate npx cache entry and leaves the running daemon and npm settings intact.

~~~bash
npx --package @luoyixin/code-factory@0.2.18 code-factory-agent-manager status
~~~

Use the same version with `start --daemon` to start a stopped workspace. You can keep `allow-remote=none` and leave the existing cache in place.

## Human management CLI

`code-factory-human-cli` operates a running Manager using the same human
operations as the dashboard. It is separate from the service launcher
`code-factory-agent-manager` and the RD automation command `code-factory-cli`.

~~~bash
npx --package @luoyixin/code-factory code-factory-human-cli --help
npx --package @luoyixin/code-factory code-factory-human-cli search --query 'deployment timeout' --limit 20
npx --package @luoyixin/code-factory code-factory-human-cli requirement list --range 7d --status todo,waiting_confirmation
npx --package @luoyixin/code-factory code-factory-human-cli requirement show --id req_...
~~~

The default URL is `http://127.0.0.1:4310`; `CODE_FACTORY_API_URL` selects another
Manager and `--api-url URL` overrides it. Append `--json` for script output.
Lists support `7d`, `30d`, `90d`, and `all`, measured from creation time like the
dashboard, and one or more visible statuses: `todo`, `doing`,
`waiting_confirmation`, and `done`. Cancelled Requirements are excluded, matching
the dashboard. The default list selects 7 days and all visible statuses.
All time means retained data;
it cannot restore records already removed by retention.

The CLI ships in the `@luoyixin/code-factory` npm package. The companion
[`skills/code-factory-human-cli/SKILL.md`](../skills/code-factory-human-cli/SKILL.md)
contains npx usage instructions. Copy only that file into your agent's
`skills/code-factory-human-cli/` directory to install the skill. It requires no
bundled scripts. The npm package also includes the skill under
`dist/skills/code-factory-human-cli/`. Use a published package version that
provides the human CLI.

`requirement show --id ID` returns the complete conversation by default. Add
`--limit 1-200` to read the latest messages, `--before SEQUENCE` for older messages,
or `--after SEQUENCE` for newer ones. Both bounds exclude the indicated message,
and `--before` cannot be combined with `--after`. Without `--limit`, either
cursor uses a page size of 100. `--after 0` reads from
the beginning. `before` must be a positive safe integer and `after` a nonnegative
safe integer. Each page is ordered by ascending message sequence. Paged JSON
includes `hasMore`, and text output includes the next cursor when available.
Use the first message's sequence for the next older page, or the last message's
sequence for the next newer page.

~~~bash
npx --package @luoyixin/code-factory code-factory-human-cli requirement show --id req_... --limit 50 --json
npx --package @luoyixin/code-factory code-factory-human-cli requirement show --id req_... --limit 50 --before 123 --json
~~~

The skill documents replies as human, direct parent/child inspection, TODO
deletion/start, completion confirmation, PR discovery and review, and timer
creation/list/cancellation. API state guards remain authoritative. Replies can
reopen done work, and review/start acceptance does not imply background completion.
Inspect current state after a timed-out write before retrying.

`search --query TEXT` (or `-q TEXT`) uses the dashboard's search across
Requirements, conversation messages, and registered PRs. Requirement ID prefixes
and registered GitHub PR URLs support direct lookup. Results expose their kind,
Requirement ID, source ID, title, and excerpt; `--json` includes ranking metadata.
Search excludes cancelled Requirements. Queries must contain 1–500 characters;
`--limit` accepts 1–200 results and defaults to 50.

## Network and port

For access from a laptop or phone, follow the [Tailscale remote access guide](tailscale.md). Tailscale Serve forwards a private HTTPS URL to the loopback listener, so the Manager can keep its default `127.0.0.1` binding.

Use `--port` followed by an integer from `1` to `65535`:

~~~bash
npx --yes --package @luoyixin/code-factory code-factory-agent-manager start --port 8080
~~~

To listen on every network interface, specify the host as well:

~~~bash
npx --yes --package @luoyixin/code-factory code-factory-agent-manager start \
  --host 0.0.0.0 \
  --port 8080
~~~

Listening on `0.0.0.0` makes the dashboard and API reachable on every interface. Agent Manager has no application login, and headless agents run with the permissions of the user who started it. Keep this listener behind an appropriate access boundary; for remote personal use, prefer the Tailscale setup above.

## Supervised daemon

Add `--daemon` to detach Agent Manager from the terminal and keep it running under a lightweight supervisor:

~~~bash
cd /path/to/your-project
npx --yes --package @luoyixin/code-factory code-factory-agent-manager start --daemon --open
~~~

The start command returns only after the HTTP service is ready. Errors encountered before readiness, such as an occupied port or invalid configuration, are returned directly to the starting command and do not enter a restart loop. If a running Agent Manager process exits unexpectedly, the supervisor restarts it automatically with exponential backoff from 1 to 30 seconds. Run lifecycle commands from the same managed workspace:

~~~bash
npx --yes --package @luoyixin/code-factory code-factory-agent-manager status
npx --yes --package @luoyixin/code-factory code-factory-agent-manager restart
npx --yes --package @luoyixin/code-factory code-factory-agent-manager stop
~~~

When the daemon is running, `restart` reuses its start options unless new options are supplied. `status` exits with code `0` while the supervisor is live and `3` otherwise. The equivalent `daemon start|status|restart|stop` command form is also supported. This supervisor provides background execution and process recovery; it does not install an operating-system service or start automatically after a machine reboot.

## Common examples

~~~bash
# Reconcile tracked pull requests every 10 seconds
npx --yes --package @luoyixin/code-factory code-factory-agent-manager start \
  --pr-reconcile-interval 10

# Disable pull-request polling
npx --yes --package @luoyixin/code-factory code-factory-agent-manager start \
  --pr-reconcile-interval 0

# Use a custom database and debug logging
npx --yes --package @luoyixin/code-factory code-factory-agent-manager start \
  --db /path/to/factory.sqlite \
  --log-level debug
~~~

## CLI options

| Option | Default | Description |
| --- | --- | --- |
| `--config PATH` | Workspace data directory | JSON configuration file path. |
| `--host HOST` | `127.0.0.1` | HTTP listen address. |
| `--port PORT` | `4310` | Dashboard, HTTP API, and SSE port (`1`–`65535`). |
| `--open` | Off | Open the dashboard in the default browser after startup. |
| `--daemon` | Off | Run under the detached supervisor and restart after unexpected exits. |
| `--db PATH` | Workspace data directory | SQLite database path. |
| `--allow-origin ORIGIN` | `http://localhost:3000` | Allowed CORS origin. |
| `--pr-reconcile-interval SECONDS` | `30` | GitHub polling interval; use `0` to disable it. |
| `--log-level LEVEL` | `info` | `debug`, `info`, `warn`, `error`, or `silent`. |
| `--log-file PATH` | Workspace log directory | Structured JSONL log destination. |
| `--log-max-size SIZE` | `20m` | Rotate the active log after it reaches this size. |
| `--log-max-files COUNT_OR_DAYS` | `14d` | Number of rotated logs or retention period. |
| `-v`, `--version` | — | Print the installed Code Factory version and exit. |

Configuration-file values are used by default. Logging environment variables take precedence over the file, and command-line options take precedence over both. Launch-only overrides are never copied into the writable file by later dashboard changes. Relative database and log paths are resolved from the managed workspace.

~~~json
{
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
}
~~~

`databasePath` and `logFilePath` use workspace defaults when set to `null`; `allowedOrigin: null` disables CORS headers. Set `pullRequestReconcileIntervalSeconds` to `0` to disable GitHub polling. Its largest accepted value is `2147483` seconds, matching Node.js timer limits. `cancelledRequirementRetentionDays` and `doneRequirementRetentionDays` accept whole numbers from `0` to `36500`; `0` deletes matching Requirements as they become terminal. Agent Manager also scans at startup, after either setting changes, and daily thereafter. Requirements with a running RD or Reviewer Run are deferred; a zero-day purge is retried as soon as that Run finishes. Expiry removes the Requirement and all related domain records in one SQLite transaction while recording attachment-file deletion tombstones; unsuccessful file deletions are retried on later scans.

`attachmentRetentionDays` accepts whole numbers from `1` to `36500`, defaulting to `7`. Set it in dashboard Settings or through `PATCH /api/configuration`; the change applies immediately and triggers a scan. Attachment expiry is measured from upload time and covers both Human uploads (including unclaimed uploads) and Agent-published files in `attachments/`, independently of Requirement status. Scans run at startup and daily. A running RD or Reviewer Run defers expiry for its Requirement until a later scan. Expiry removes file metadata and stored bytes while keeping message text; downloads then return 404. Pending file deletions survive restarts and retry on later scans. Increasing the period does not restore reclaimed files, and original source files used for artifact publication are untouched.

`jevApiKey: null` disables Jev decisions; direct Agent messages continue to be delivered normally. Add a TypeSafe AI API key in dashboard settings to enable a necessity check for every direct Agent message and let Jev choose whether an RD Run should continue immediately, after a short delay, or wait for a human. Explicitly unnecessary messages are refused with feedback to the sender. If a message check fails, normal delivery proceeds without an extra sender notice. Clearing the key takes effect immediately. The key is stored in this configuration file with restrictive permissions and is hidden from API responses.

## Workspace data and logs

Workspace data is stored outside the managed repository by default:

~~~text
~/.code-factory/workspaces/<workspace-hash>/config.json
~/.code-factory/workspaces/<workspace-hash>/factory.sqlite
~/.code-factory/workspaces/<workspace-hash>/attachments/
~/.code-factory/workspaces/<workspace-hash>/logs/agent-manager.log
~/.code-factory/workspaces/<workspace-hash>/logs/daemon.log
~/.code-factory/workspaces/<workspace-hash>/daemon.json
~/.code-factory/workspaces/<workspace-hash>/agent-manager.lock
~/.code-factory/workspaces/<workspace-hash>/daemon.guard.sqlite
~~~

The foreground CLI prints a startup banner containing the workspace, configuration, database, log path, dashboard URL, API URL, and PR reconciliation interval. Daemon commands print supervisor and manager PIDs plus the daemon log path. Operational logs are structured JSONL and do not intentionally record prompts or conversation bodies. Failed Run entries include the Provider error text, which may contain CLI stderr or an error event, to help diagnose failures. Daemon state and log files use mode `0600`.

PR reconciliation failures are logged once per affected PR and polling attempt with `reconciliationStage`, `pullRequestId`, `repository`, `number`, and recursively serialized error or `AggregateError` details. Each local `gh` command is force-terminated after 30 seconds if it hangs; the affected non-terminal PR is retried at the next configured reconciliation interval while other eligible PRs continue. These diagnostics omit raw `gh` JSON output, including review bodies, and do not include process credentials.

The daemon log is append-only diagnostic history: its presence does not mean that a daemon is running and never blocks a later start. `daemon.lock` is also only PID metadata, so a stale copy does not block startup. Live-process detection uses `daemon.json` together with the recorded supervisor PID; an operating-system-released SQLite lock in `daemon.guard.sqlite` serializes supervisor ownership and is safe to leave on disk.

Follow the active logs with:

~~~bash
tail -f ~/.code-factory/workspaces/<workspace-hash>/logs/agent-manager.log
tail -f ~/.code-factory/workspaces/<workspace-hash>/logs/daemon.log
~~~

Logging can also be configured with `CODE_FACTORY_LOG_LEVEL`, `CODE_FACTORY_LOG_FILE`, `CODE_FACTORY_LOG_MAX_SIZE`, and `CODE_FACTORY_LOG_MAX_FILES`. Command-line options take precedence over their environment-variable equivalents, which take precedence over configuration-file values.
