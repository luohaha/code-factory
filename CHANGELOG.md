# Changelog

All notable changes to Code Factory are documented here. The project follows
[Semantic Versioning](https://semver.org/), with minor releases allowed to contain
breaking changes while the major version is `0`.

## [Unreleased]

## [0.2.22] - 2027-01-01

### Changed

- On desktop, the Board fits all four columns at 1024 px and Sessions fits all five at 1280 px. Connection status now appears beside the last sync time so it stays clear of card actions.
- Choose an Agent from a dropdown on desktop. The dashboard remembers the selection when you switch views and hides the filter where it does not apply.

### Security

- Update the E2B dependencies [glob and tar](docs/e2b-dependency-audit.md) to 15.0.21 and 8.2.4 to address findings in the installed package.

## [0.2.21] - 2026-12-14

### Changed

- The phone Board defaults to tasks created in the last seven days. Change the date range in Search and the browser remembers it for each Manager. Inbox still covers all dates.
- Phone quick replies now include only **Add tests** and **Summarize**. Tap the plus button beside the reply field to find them.

### Fixed

- Keep the phone conversation full-screen and the reply field above the keyboard when the browser resizes or pans the view.

## [0.2.20] - 2026-12-14

### Added

- Search all tasks on the single-column phone board. Board and Sessions remember their filters and scroll positions when you switch tabs.
- Open a full-screen conversation on your phone and switch to the Agent trace without losing your place in either view. You can still edit drafts offline and reply if a secondary refresh fails.
- Use the phone Inbox to review tasks that need attention, jump to the first unread message, and move to the next task. Quick replies add editable text to your draft without sending it.

## [0.2.19] - 2026-12-12

### Fixed

- Fix npm 12 upgrades from cached Code Factory 0.2.17 and 0.2.18 installations that could fail with `EALLOWREMOTE` while fetching `yallist`. You can keep `allow-remote=none` and reuse the existing npx cache.

### Security

- Update Vite, shadcn and the Cloudflare development tools to address [dashboard development dependency advisories](docs/development.md#dashboard-development-dependency-audit).

## [0.2.18] - 2026-12-12

### Added

- Check Codex and Claude Code subscription limits and reset times in the Usage dashboard. Compare token usage over the last 7 or 30 days by Requirement, model, or role. Recording starts with this upgrade.

### Fixed

- Send queued replies in order as earlier input is confirmed, so more replies can reach the same Run without interrupting it.
- Retry pending replies when the headless CLI fails to start or Codex cannot accept steering.
- Keep Claude Code open for replies while it picks up a background task notification, even after the task list clears.

## [0.2.17] - 2026-12-02

### Changed

- Simplify dashboard copy and streamline the README, including how Code Factory uses local Codex and Claude Code settings, skills, and memory.

### Fixed

- Keep Claude Code steering input open while background tasks are active, checking for task updates before closing it on Claude Code 2.1.239 and later. Give each new batch of replies its own follow-up deadline.
- Report direct RD agent messages to completed or cancelled Requirements as delivery errors, including when the target closes while Jev is checking the message.

### Security

- Update the glob version bundled with E2B to 14.0.6 to fix [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) in npm package installations.
- Update the E2B bundle to tar 8.0.5, Agent Manager's WebSocket dependency to ws 8.23.1, and the dashboard's minifier dependency to Terser 5.51.4. These address [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm), [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), and [GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44).

## [0.2.16] - 2026-11-21

### Fixed

- Keep Claude Code's streaming input open while background work is active so new replies can steer the same Run. If a pending reply receives no acknowledgment or output within the follow-up deadline, it stays queued for the next Run.

## [0.2.15] - 2026-11-20

### Fixed

- Keep Claude Code's streaming input open when a restored background task reports a result before the pending RD prompt is handled. Unrelated background results no longer acknowledge steering replies or end the Run.

## [0.2.14] - 2026-11-20

### Added

- Human replies automatically steer active Codex and Claude Code RD Runs when the CLI supports streaming. Replies that arrive after streaming input closes trigger a follow-up in the same session once the current Run settles.

### Changed

- Simplify dashboard Requirement cards by removing transient Run details and counting only messages still awaiting delivery.

### Fixed

- Preserve pending replies across CLI startup, input closure, and failed Runs. Explicitly stopping a Run pauses automatic resumption until a human starts it or replies.

## [0.2.13] - 2026-11-18

### Added

- Open a Requirement conversation in a standalone dashboard tab with a centered conversation column, scrollable Requirement details, and a persistent reply composer.
- Refresh the available agent models from Settings without restarting Agent Manager.

### Changed

- Added an animated Code Factory banner to the README.

### Fixed

- Keep mobile dashboard navigation clear of the toolbar.
- Refresh the Codex model catalog before listing models so newly available models appear in the dashboard.

### Security

- Update the dashboard's React packages to 19.3.1 to address the React Server Components vulnerability CVE-2026-126187.

## [0.2.12] - 2026-11-07

### Added

- Allow RD Agents to remove a local pull request registration through `code-factory-cli pr unregister` without changing the GitHub PR. Remove its observations and completed review records while preserving conversation messages and Runs.

### Changed

- Support paginated Requirement conversations in `code-factory-human-cli requirement show` with `--limit`, `--before`, and `--after`, including page metadata in JSON output.
- Refresh the README overview and guidance for the human CLI and E2B workspaces.

## [0.2.11] - 2026-11-02

### Added

- Ship `code-factory-human-cli` and a companion skill for human-directed terminal management, including dashboard search, Requirement inspection and replies, lifecycle actions, PR reviews, and timers. Include the skill instructions in the published npm package.

### Security

- Fix the E2B dependency chain's glob cancellation and minimatch pattern-amplification advisories with a scoped glob 14.0.3 override. Bundle the verified E2B subtree so clean npm package installations retain the fix, and verify installed dependencies during release smoke checks.

## [0.2.10] - 2026-11-01

### Added

- Automatically reclaim expired conversation attachment files and metadata with a configurable retention period, defaulting to seven days. Preserve message text and defer expiry while a Requirement has a running RD or Reviewer Run.

### Fixed

- Stop further Jev continuations after two consecutive failed or timed-out RD Runs, preserving the limit across Manager restarts and allowing explicit human retries. Successful or cancelled RD Runs break the failure streak; Reviewer Runs do not affect it.

## [0.2.9] - 2026-10-27

### Added

- Preserve unsent Requirement conversation text and attachments across reloads and browser tabs.
- Publish RD-generated files as downloadable conversation attachments through the CLI or Native Agent tools.
- Give Native E2B RD Agents sandbox status, pause/resume, and binary file transfer tools.
- Configure E2B command environment variables and apply edits to the next Native RD or Reviewer command, including during active Runs.
- Add a local development script that builds the application and manages its daemon.

### Changed

- Create E2B workspaces without preparing a repository; Native Agents inspect the sandbox and prepare repositories as needed. Blank domains default to `e2b.app`, and commands use the sandbox default directory when none is configured.
- Show collapsible tool calls and live working indicators in Requirement conversations, and simplify README guidance.
- Include both sender and recipient conversation histories in Jev's inter-agent message checks.
- Document E2B timeout, pause/resume, and lifecycle boundaries, and pin browser CI to a Playwright-supported Ubuntu version.

### Fixed

- Preserve E2B credential and environment edits during concurrent connection checks, and propagate Native tool cancellation through lazy initialization and sandbox lifecycle requests.
- Preserve executable permissions for the built Agent Manager and control-plane CLIs.

### Security

- Update the E2B SDK to 2.61.0 and its locked `undici` dependency to 8.12.3, resolving production dependency denial-of-service and integrity advisories.
- Update the dashboard's locked `fast-uri` dependency to 3.1.9 to address URI parsing advisories.

## [0.2.8] - 2026-10-19

### Added

- Support private remote dashboard access through Tailscale Serve. The bundled dashboard defaults its API, attachment, and SSE connections to the browser's current origin, the loopback Manager default remains for local port-3000 development, and a new Tailscale remote access guide documents setup and access-control expectations.

### Changed

- Added dashboard browser regression tests that run in CI with Chromium and cover Manager settings and Native Agent authentication form interactions.

### Fixed

- Save Native Agent API profiles and Agent Manager settings as independent forms, so saving or validating one no longer blocks the other.

## [0.2.7] - 2026-10-16

### Changed

- Load Requirement conversations in pages and preserve the scroll position when loading older messages.
- Simplified dashboard headers, show the installed release version beside the logo, and display the workspace name without a redundant label.
- Guide RD Agents to keep inter-agent messages concise. When Jev is enabled, check messages before delivery and return a reason to the sender when blocked; unavailable checks allow normal delivery.

### Fixed

- Preserve conversation updates that arrive during the initial load.
- Observe only lifecycle changes for draft pull requests, and preserve observation baselines across reconciliation retries to avoid replaying old activity when a PR opens.
- Keep messages to completed Requirements in the conversation without reopening them or starting a new Run.

## [0.2.6] - 2026-10-12

### Added

- Show the assigned workspace in the Requirement detail header, including the localized Default workspace and the working directory for named workspaces on hover.
- Find Requirements directly by ID prefix, displayed short ID, or registered GitHub pull request URL.

## [0.2.5] - 2026-10-12

### Fixed

- Restored the published dashboard on supported Node.js versions. In 0.2.4, `GET /` returned HTTP 500 because the bundled worker imported `cloudflare:workers`, which Node.js cannot load. The API health endpoint continued to work; upgrade to 0.2.5 to restore the dashboard.
- Added a release gate that installs the built npm tarball in a disposable Git workspace and requests both the API health endpoint and dashboard root before publication.

## [0.2.4] - 2026-10-12

### Added

- Allowed humans to edit the title and description of a TODO Requirement before its first Run.
- Allowed RD Agents to message any known Requirement, including Requirements outside their parent-child tree.
- Allowed humans to change a Requirement's RD provider, model, and reasoning effort while it waits for confirmation, preserving the visible conversation across provider switches.

### Changed

- Bounded cross-provider handoffs and delivered large pending-message backlogs in ordered batches while preserving references to earlier attachments.
- Updated dashboard development tooling and patched transitive `sharp` and `fflate` dependencies.
- Translated the Simplified Chinese Steering button label as “插队”.

### Fixed

- Kept explicitly stopped RD sessions paused across wake events.
- Returned JSON 404 responses for unsupported API routes and methods when the dashboard build is present.

## [0.2.3] - 2026-10-08

### Changed

- Grouped compact workspace cards into Running and Idle columns based on whether a workspace has a `DOING` Requirement.
- Moved workspace actions and details into a dedicated dialog, making the workspace board easier to scan.

## [0.2.2] - 2026-10-07

### Added

- Added a persistent Native Agent powered by pi-durable, with live Steering, trace events, and saved OpenAI-compatible or Anthropic API profiles.
- Added E2B cloud sandboxes for Native Agent file and command tools, alongside named local workspaces that all RD providers can select. Multiple Native Agent Requirements may use the same E2B sandbox.
- Added Native Agent PR reviews in the Requirement's selected workspace. Native Agent Requirements use a fresh Native Agent Reviewer; Codex and Claude Code continue to use headless Reviewers.

### Changed

- Removed Requirement forking while retaining ordinary parent-child Requirements and existing records.
- Replaced Native Agent's fixed provider credentials and Codex subscription login with selectable API profiles. Existing saved OpenAI and Anthropic keys are migrated to profiles, and existing direct-model Requirements remain supported.
- Moved the GitHub Actions checkout and Node setup steps to their Node.js 24-compatible releases.
- Classified the dashboard's Vinext compiler as a development dependency so production dependency audits reflect the shipped package.

### Fixed

- Preserved detailed Codex failure messages when a generic `turn.failed` event follows them.
- Cancelled remote E2B commands when a Native Agent Run stops, and corrected headless Steering and Stop Run cleanup.
- Confirmed that saving a local workspace rejects a missing directory without changing its existing configuration.

### Upgrade notes

- E2B sandboxes require an E2B domain and API key. New sandboxes need a credential-free HTTPS repository URL and a remote template with Git and `gh`; attached sandboxes need an existing checkout and remote `gh` authentication.
- Databases created by intermediate, unreleased builds that stored an E2B sandbox `sharing` column require the one-time manual schema update described in [PR #128](https://github.com/luohaha/code-factory/pull/128). Databases from the published v0.2.1 release do not contain this column.

## [0.2.1] - 2026-10-02

### Security

- Updated the Agent Manager's locked production dependency `moment` from 2.30.1 to 2.31.0 and the bundled dashboard's locked dependency `fast-uri` from 3.1.7 to 3.1.8, resolving the moderate-severity advisories GHSA-4p3w-j4w9-5jqw and GHSA-hrr3-gc8f-f4qj.
- Existing installations should upgrade to `@luoyixin/code-factory@0.2.1`. If an installation is pinned by its own lockfile, update that lockfile and reinstall so it does not retain the vulnerable transitive versions. Source checkouts should pull the updated lockfiles and run `npm ci` in both packages.

## [0.2.0] - 2026-10-02

### Added

- Added Requirement forking with an independent RD session, a link to the source Requirement, and access to copied attachments.
- Added a narrated product walkthrough to the README.

### Changed

- Preserved queued messages and their attribution when replaying interrupted RD input.
- Made Steering available only while the latest RD reply is running.

### Fixed

- Rejected an empty Steering interrupt mode before stopping a run.

## [0.1.13] - 2026-09-29

### Changed

- Let Jev decide whether to resume after failed or timed-out RD Runs, retaining attempted input for retries and allowing immediate or delayed continuation.
- Refined Jev's continuation guidance to wait when work is complete or external approval is pending.
- Added structured diagnostics for Jev wake decisions and skipped decisions without logging conversation content.

### Fixed

- Wrapped long timer descriptions in the detail dialog so they remain visible on narrow screens.

## [0.1.12] - 2026-09-27

### Added

- Added optional Jev-powered wake decisions after successful RD Runs, allowing immediate continuation, a scheduled one-time continuation, or continued waiting.
- Allowed humans to change a TODO Requirement's Agent provider, model, and reasoning effort together before its first run.

### Changed

- Clarified inactive daemon `status` and `stop` output with the current workspace and workspace-scoped command guidance.
- Upgraded the checkout and Node.js setup actions used by CI and release workflows off their Node.js 20 runtimes.

### Fixed

- Moved paused, failed, timed-out, and restart-orphaned RD Runs to waiting for human confirmation while preserving queued-input resumption and retry paths.
- Prevented overlapping pull-request reconciliation ticks and duplicate aggregate error logs after pull-request-specific failures.

## [0.1.11] - 2026-09-24

### Added

- Allowed humans to edit a TODO Requirement's model and reasoning effort before its first run.
- Added configurable browser notifications for completed RD runs, including permission controls and direct links back to the Requirement.
- Added configurable Code Factory bot co-author attribution to RD-created commits.

### Changed

- Refreshed the README workflow overview to cover related Requirements, persistent RD sessions, durable agent messaging, and trigger sources.

### Fixed

- Preserved explicit browser-notification opt-outs while keeping notifications enabled by default.

## [0.1.10] - 2026-09-23

### Added

- Allowed RD Agents to start proposed follow-up Requirements immediately and manage their lifecycle with start, stop, delete, and done actions guarded by proposal ownership and state.
- Added a confirmed delete action to TODO Requirement details in the dashboard.

### Changed

- Kept RD prompt guidance focused on control-plane capabilities while leaving command names and arguments to the self-describing `code-factory-cli` help.

### Fixed

- Bounded GitHub CLI calls during pull-request reconciliation, isolated failures per PR, retried eligible failures, and recorded structured diagnostics without sensitive response content.

## [0.1.9] - 2026-09-19

### Added

- Rendered Requirement descriptions as GitHub Flavored Markdown, including tables, lists, links, and code blocks.

### Changed

- Combined every RD Run into one chronological, live-updating Session trace, while keeping Session board details trace-focused and other Requirement entry points conversation-focused.
- Opened Session traces at the latest event, kept following live updates while the viewport remains near the bottom, and added controls for jumping to the beginning or latest event.

## [0.1.8] - 2026-09-19

### Changed

- Added README badges for the license, published npm version, supported Node.js version, and strict TypeScript configuration.

### Fixed

- Opened Session board cards directly at the Agent trace while preserving conversation-focused behavior for other Requirement entry points.
- Rendered the complete Code Factory logo on GitHub and other SVG consumers that do not support its previous masking approach.

## [0.1.7] - 2026-09-19

### Added

- Added persistent, live-updating execution traces for Codex and Claude Code runs, with API, SSE, and dashboard access across historical Runs.
- Added GitHub-backed pull request registration and file-backed Requirement proposal descriptions to the Code Factory CLI.

### Changed

- Preserved Requirement context across resumed RD runs and clarified recovery, control-plane, and human-ownership guidance.
- Distinguished messages from related Requirements' RD agents with a separate dashboard avatar color.
- Removed Requirement composer input lag by isolating draft state and avoiding unnecessary conversation rendering.
- Normalized GitHub repository identities across casing variants and consolidated execution traces into ManagerEvent storage.
- Redesigned the Code Factory logo, dashboard header mark, favicon, and README branding.
- Added validation and timeouts to GitHub and Agent Manager calls made by the Code Factory CLI.

## [0.1.6] - 2026-09-18

### Added

- Added parent-child Requirement relationships, cross-Requirement agent messaging through the API and CLI, and a dashboard relationship tree.
- Added a conversation control for returning directly to the latest message.

### Changed

- Reduced dashboard synchronization latency with scoped reads and updates, and indexed Requirement parent lookups.

### Fixed

- Displayed persisted RD replies promptly and refreshed reply state without waiting for a full dashboard reload.
- Prevented new SSE connections from replaying stale event history.
- Preserved newer scoped dashboard and conversation updates when concurrent requests complete out of order.

## [0.1.5] - 2026-09-17

### Fixed

- Continued reconciling Draft pull requests so transitions to Open are persisted and delivered to their Requirements.
- Kept long timer descriptions and scheduling forms contained within timer dialogs without hiding cancellation controls.

## [0.1.4] - 2026-09-17

### Added

- Added configurable retention periods for cancelled and completed Requirements, with safe automatic cleanup of related records and retryable attachment deletion.
- Added timer detail views from both the Timer board and a Requirement's scheduled wake-up list.

### Changed

- Made Timer board cards and active scheduled wake-up rows more compact for faster scanning.

## [0.1.3] - 2026-09-16

### Added

- Added hybrid workspace search across requirements, conversation messages, and pull request metadata using SQLite full-text and vector indexes.
- Added persistent one-time and recurring Agent timers, with API, CLI, dashboard, restart recovery, and durable Requirement delivery support.

### Fixed

- Kept workspace search available when the local SQLite build does not include FTS5.

## [0.1.2] - 2026-09-15

### Added

- Allowed human replies to reactivate completed requirements in their original RD sessions.

### Changed

- Treated RD run timeouts as inactivity windows that renew while the agent produces output.
- Renamed the running RD action from Interrupt to Steering in the English and Simplified Chinese dashboard.
- Clarified how headless agents inherit their working directory, environment, instructions, skills, plugins, and provider-managed context.

### Fixed

- Made simultaneous daemon start commands safely replace stale supervisor metadata and converge on one owner instead of intermittently reporting an early-exit or workspace-conflict error.
- Reported daemon startup failures immediately instead of retrying deterministic failures until the startup command timed out.
- Collected optional instructions and attachments before starting a requirement's initial RD run.
- Preserved the reader's conversation position when new messages arrive, with shortcuts to new messages and requirement details.
- Limited GitHub reconciliation polling to registered pull requests whose persisted status is Open.

## [0.1.1] - 2026-09-15

### Added

- Added a persistent dashboard dark mode that follows the operating-system preference by default and includes an accessible theme toggle.
- Added confirmed deletion for TODO requirements through the dashboard and Agent Manager API.

### Changed

- Simplified the README quick start to the npm-based launch command and moved operation and local-development details into dedicated guides.
- Updated the dashboard header and favicon to use the latest Code Factory branding.
- Enforced a single Agent Manager instance per canonical workspace, including across foreground and daemon startup modes.
- Shortened the requirement completion action labels in English and Simplified Chinese.

### Fixed

- Kept dialog, sheet, requirement-detail, and composer actions reachable when content is long or the viewport is short.

## [0.1.0] - 2026-09-13

### Added

- Workspace-scoped Agent Manager with persistent RD sessions and durable SQLite state.
- Headless Codex and Claude Code runners, one-off AI review, and agent control-plane commands.
- GitHub pull-request reconciliation and independent status, comment, CI-failure, and conflict triggers.
- Bundled bilingual Web dashboard for requirements, pull requests, sessions, configuration, and conversations.
- Supervised daemon mode, structured rotating logs, attachments, and explicit run interruption.
- Semantic version synchronization, runtime version reporting, and tag-driven npm/GitHub release automation for `@luoyixin/code-factory`.
- Apache License 2.0 coverage for the repository and published npm package.

### Changed

- Updated the dashboard framework and Cloudflare toolchain to versions without known npm audit findings, and classified the Shadcn CLI as a development-only dependency.
