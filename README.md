<p align="center">
  <img src="docs/assets/brand/code-factory-banner.svg" alt="Code Factory — a tree-based collaboration platform for requirements, coding-agent teams, and humans." width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue" alt="License: Apache 2.0" /></a>
  <a href="https://www.npmjs.com/package/@luoyixin/code-factory"><img src="https://img.shields.io/npm/v/%40luoyixin%2Fcode-factory?label=npm&amp;color=CB3837" alt="npm version" /></a>
  <a href="packages/agent-manager/package.json"><img src="https://img.shields.io/badge/node-%3E%3D22.19.0-brightgreen" alt="Node.js: >=22.19.0" /></a>
  <a href="packages/agent-manager/tsconfig.json"><img src="https://img.shields.io/badge/TypeScript-strict-3178C6" alt="TypeScript: strict" /></a>
</p>

https://github.com/user-attachments/assets/80896c78-c804-4c3d-98df-75ccc68031f3

Code Factory connects requirements, coding agents, and GitHub pull requests. Organize work as a requirement tree and collaborate with Codex, Claude Code, or Native Agent through the web dashboard or human CLI.

## Quick Start

Requires **Node.js 22.19+**. See [agent CLI and GitHub setup](docs/running-code-factory.md#prerequisites) or [Native Agent authentication](docs/native-agent.md#model-authentication).

~~~bash
cd /path/to/the/repository/to-manage
npx --package @luoyixin/code-factory code-factory-agent-manager start --daemon
~~~

The startup directory becomes the default workspace. Open [http://127.0.0.1:4310](http://127.0.0.1:4310), create a requirement, and select an agent.

Headless agents run with your permissions. Use trusted repositories and restrict dashboard access to trusted users.

## How It Works

Each requirement has its own persistent agent session. You can [steer the agent](docs/agent-runners.md#in-flight-steering) as it works, request a PR review, and confirm completion. Each confirmed batch frees space for more replies in the same Run. Agents can also coordinate across requirements.

<p align="center">
  <img src="docs/assets/brand/code-factory-overview.png" alt="Humans and agents access Agent Manager through the Web dashboard or human CLI to work with persistent RD sessions, local or E2B workspaces, GitHub pull requests, and on-demand Reviewers." />
</p>

[Diagram source (Mermaid)](docs/assets/brand/code-factory-overview.mmd)

### Usage

On a phone, **Board** initially shows requirements created in the last 7 days. Tap **Search** and change **Created within** to the last 24 hours, 7, 30 or 90 days, or **All time**. The browser remembers your choice for each Manager. **Inbox** always covers all dates.

**Board** and **Sessions** each remember their filters and scroll position when you switch tabs. Choose **Needs attention**, **Running**, or **All**, or search across all three groups. Tap a task for a full-screen conversation or a session for its Agent trace. Switching between the two keeps your reading position in each. Use **Details** to jump to the requirement and its PRs.

Open **Inbox** on your phone to review failed tasks, requests for confirmation, running tasks and conversations with unread messages. **Open first** starts the list and **Next task** moves to another task. A task with both a failure and unread messages appears once in the combined list. The phone starts tracking incoming messages on your first visit. Reading progress is local to the browser and Manager. Opening a trace leaves messages unread.

Tap the plus button beside the reply field to view this requirement's active timers or choose **Add tests** or **Summarize**. Quick replies add text to your draft for you to edit before sending. **Complete** is a separate action with a confirmation step.

Return inserts a line break. Tap the send button to submit. If you lose the connection, you can still read loaded messages and edit your draft. Check the conversation before resending. A warning about an individual resource, such as timers, lets you refresh while keeping replies available.

Open **Usage** to check Codex and Claude Code subscription limits and reset times. Compare the last 7 or 30 days of recorded tokens by requirement, model, or role. The page counts retained runs from this Manager and shows how many reported usage. Recording starts with the upgrade.

Use **Refresh** in the top bar to update both quotas and token statistics without changing your filters. **Refresh quotas** updates only the account limits.

### Bring Your Own Harness

Code Factory launches your locally installed Codex or Claude Code CLI in the requirement's workspace. Each CLI uses its own discovery rules to load your settings, skills, and enabled memory, so those capabilities carry over to tasks started from Code Factory.

Code Factory passes the requirement context and workflow instructions. It does not inject or maintain additional memory or skills.

## Documentation

- [Running Code Factory](docs/running-code-factory.md), [Human CLI](docs/running-code-factory.md#human-management-cli), and [Tailscale remote access](docs/tailscale.md)
- [Architecture](docs/architecture.en.md), [Headless Agent Runner](docs/agent-runners.md), and [Native Agent guide](docs/native-agent.md)
- [HTTP API reference](docs/agent-manager-api.md) and [event protocol](docs/protocol.md)
- [Development guide](docs/development.md), [release guide](docs/releasing.md), and [roadmap](docs/roadmap.md)

## License

[Apache License 2.0](LICENSE).
