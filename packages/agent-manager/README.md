# @luoyixin/code-factory

Code Factory is a local control plane for requirement-driven development with Codex or Claude Code. This package contains the Agent Manager CLI, its HTTP/SSE service, the human operations CLI, the RD control-plane CLI, and the bundled Web dashboard.

## Run

Prerequisites are Node.js 22.19 or newer, an authenticated `codex` or `claude` CLI, and an authenticated GitHub CLI.

```bash
cd /path/to/the/repository/to-manage
npx --package @luoyixin/code-factory code-factory-agent-manager start --open
```

The startup directory becomes the managed workspace. The dashboard listens on `http://127.0.0.1:4310` by default.

Version 0.2.19 fixes the npm 12 `EALLOWREMOTE` error when fetching `yallist` during an upgrade. If npx has cached 0.2.17 or 0.2.18, you can reuse that cache and keep `allow-remote=none`.

```bash
npx --package @luoyixin/code-factory code-factory-agent-manager --version
npx --package @luoyixin/code-factory code-factory-agent-manager start --port 8080
npx --package @luoyixin/code-factory code-factory-agent-manager status
npx --package @luoyixin/code-factory code-factory-agent-manager stop
```

Headless agents inherit the filesystem, network, and command permissions of the user who starts Agent Manager. Run it only in a trusted workspace and expose its port only to trusted users and networks.

Each Requirement owns a new native Codex or Claude Code session that later RD Runs resume. The child CLI uses the managed workspace and inherited environment, so it loads provider-configured project/user instructions, Skills, plugins, and local memory features through its normal discovery rules. It does not inherit the live transcript or context window of the interactive agent or terminal that launched Agent Manager.

## License

Licensed under the Apache License 2.0. See the `LICENSE` file included with this package.

See the [project README](https://github.com/luohaha/code-factory#readme) for configuration, architecture, development, and security details.
