# Development Guide

Code Factory contains two independently installed Node.js packages and has no root package scripts:

- `packages/agent-manager/` contains the TypeScript Agent Manager, both CLIs, and the npm package definition;
- `apps/web/` contains the React dashboard bundled into the published package during the Agent Manager build.

## Agent Manager source layout

`packages/agent-manager/src/` groups modules by responsibility:

| Directory | Contents |
| --- | --- |
| `core/` | Agent Manager orchestration and shared domain types |
| `runtime/` | Native Agent, E2B execution and file transfer, provider credentials, model discovery, process runner, and `adapters/` for Codex and Claude Code |
| `storage/` | Store interface, SQLite implementation, schema, and search indexing helpers |
| `triggers/` | Agent trigger contract and timers |
| `triggers/github/` | GitHub client, PR reconciliation and triggers, and repository identity |
| `jev/` | Jev wake and inter-agent message decisions |
| `http/` | HTTP/SSE API and bundled dashboard serving |
| `cli/` | CLI command implementations, RD CLI launcher, daemon, and startup banner |
| `infrastructure/` | Workspace configuration, logging, package version, and workspace lock |

The top-level `index.ts` preserves the public package exports. `cli.ts` and `code-factory-cli-main.ts` remain the published executable entrypoints, so commands still use `dist/cli.js` and `dist/code-factory-cli-main.js`. Relative module imports retain explicit `.js` suffixes. The build removes the previous `dist/` output before compiling so moved or deleted modules cannot linger in the package. After compilation it restores executable permissions for both CLIs, keeping existing `npm link` commands usable after every rebuild.

## Install dependencies manually

Install each package from the repository root. Use `npm ci` when reproducing the checked-in lockfiles:

~~~bash
npm ci --prefix apps/web
npm ci --prefix packages/agent-manager
~~~

When intentionally changing dependencies, run `npm install` in the corresponding package directory so only its lockfile is updated.

## Build and run a source checkout

For local testing, use the development script from the repository root:

~~~bash
./scripts/dev.sh --port 4311
~~~

Both `up` and `build` check Agent Manager and the dashboard independently. On first use, the script runs `npm ci` for each package, even if `node_modules/` already exists. After each successful install it saves a checksum of that package's `package-lock.json` under `node_modules/`. Later builds run `npm ci` only for packages whose lockfile contents changed or whose checksum is missing.

The default `up` command builds Agent Manager and the bundled dashboard, runs `npm link`, then starts or restarts the workspace daemon. It reuses the daemon's previous start options unless you supply replacements. Use `--port 4311` to select a separate local test port and `--open` to open the dashboard.

The managed workspace defaults to the directory from which you invoke the script. To manage another repository, pass `--workspace` before the Agent Manager options, or call the script by its absolute path from that repository:

~~~bash
./scripts/dev.sh --workspace /path/to/your-project --port 4311 --open

cd /path/to/your-project
/path/to/code-factory/scripts/dev.sh --port 4311
~~~

Use the same workspace for lifecycle commands. `start`, `restart`, `stop`, and `status` use the existing build without rebuilding or changing the global link:

~~~bash
./scripts/dev.sh status
./scripts/dev.sh stop
./scripts/dev.sh start --port 4311
./scripts/dev.sh restart

./scripts/dev.sh stop --workspace /path/to/your-project
~~~

`start` runs as a daemon. `status` returns exit code `3` if no daemon is running. `up`, `start`, and `restart` forward remaining options to Agent Manager; an optional `--` separates script options from CLI options. The script launches the CLI from its own checkout, so it also works when another worktree owns the global command. `npm link` makes both global CLI commands point to this checkout and requires write access to the configured npm global prefix.

To build or update the global link separately:

~~~bash
./scripts/dev.sh build
./scripts/dev.sh link
./scripts/dev.sh --help
~~~

For a foreground process, build first and use the direct CLI command below without `--daemon`.

Build Agent Manager and its bundled dashboard:

~~~bash
npm --prefix packages/agent-manager run build
~~~

Then start the built CLI from the repository you want Code Factory to manage:

~~~bash
cd /path/to/your-project
node /path/to/code-factory/packages/agent-manager/dist/cli.js start --open
~~~

The startup directory, rather than the Code Factory source checkout, becomes the managed workspace.

## Install a local development package

To exercise the same package layout that npm users receive, build a tarball:

~~~bash
cd /path/to/code-factory/packages/agent-manager
npm pack
~~~

`npm pack` prints the generated filename. Install that exact tarball globally, then run the CLI from a managed repository. For example, version `0.1.0` produces `luoyixin-code-factory-0.1.0.tgz`:

~~~bash
npm install --global ./luoyixin-code-factory-0.1.0.tgz

cd /path/to/your-project
code-factory-agent-manager start --open
~~~

For faster iteration after a build, link the package instead:

~~~bash
cd /path/to/code-factory/packages/agent-manager
npm run build
npm link

cd /path/to/your-project
code-factory-agent-manager start --open
~~~

Remove the global development link when finished:

~~~bash
npm unlink --global @luoyixin/code-factory
~~~

## Verification

Run Agent Manager checks:

~~~bash
cd packages/agent-manager
npm test
npm run typecheck
npm run build
~~~

Run dashboard checks:

~~~bash
cd apps/web
npm test
npm run lint
npx tsc --noEmit
npm run build
~~~

Run the dashboard browser regression tests with Chromium:

~~~bash
cd apps/web
npx playwright install chromium
npm run test:browser
~~~

The browser tests start and stop an isolated Vite server and mock Agent Manager responses, so they do not read or change a running workspace. Test files run sequentially because their servers share the project's local Wrangler state. To use an installed Google Chrome instead of downloading Chromium, run `PLAYWRIGHT_CHANNEL=chrome npm run test:browser`.

CI pins the GitHub Actions runner to `ubuntu-24.04`. The locked Playwright `1.58.2` explicitly [supports Ubuntu 24.04](https://github.com/microsoft/playwright/blob/v1.58.2/packages/playwright-core/src/server/utils/hostPlatform.ts) and provides its [Chromium system dependencies](https://github.com/microsoft/playwright/blob/v1.58.2/packages/playwright-core/src/server/registry/nativeDeps.ts). Using `ubuntu-latest` selected Ubuntu 26.04, where that Playwright version rejects Chromium installation. Pinning the supported image restores compatibility without changing dependencies or the minimum supported Node.js version (`22.19.0`). CI continues to run `npx playwright install --with-deps chromium`, `npm run test:browser`, and Agent Manager's `npm run release:check`. Before changing the runner image or Playwright version, verify all three on the proposed image.

Before a release, follow the additional audit, version, changelog, and package-content checks in the [release guide](releasing.md).

## Dashboard development dependency audit

Run `npm audit` in `apps/web` after `npm ci` to include the tools that build and serve the dashboard during development. The [release audit](releasing.md#release-checklist) covers dashboard production dependencies and the full Agent Manager dependency tree, including the E2B SDK copied during the build.

The December 2026 refresh cleared 19 development findings (1 critical, 10 high, 8 moderate). npm counts affected parents as well as vulnerable packages. The earlier [braces advisory](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) was withdrawn in October.

| Dependency path | Exposure and resolution |
| --- | --- |
| `shadcn` → Execa (directly and via dotenvx) or MCP SDK → `cross-spawn` | The [critical issue](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) requires untrusted arguments to a Windows batch command. Both Execa paths now use `7.1.2`. The dashboard imports only the CLI package's `shadcn/tailwind.css`. |
| `shadcn` → MCP SDK, registry, dotenvx and ts-morph | The new MCP server drops the old SDK's Express and Hono dependencies. The updated CLI tree includes patched Zod, `systeminformation` and minimatch versions. |
| `vite` (direct) | Development and browser tests run a Vite server. Version `8.3.3` fixes the [Windows editor launch issue](https://github.com/advisories/GHSA-587h-7wmj-h5pm) and development server file access issues. |
| `@cloudflare/vite-plugin` and `wrangler` → Miniflare | The local Workers runtime and plugin now use `ws@8.23.1`. Miniflare and the shadcn CLI share `undici@7.30.2`. |

Miniflare now pins `sharp@0.35.5` directly. Keep the `fflate@0.7.5` override until Satori stops pinning `0.7.3`, then rerun the dashboard checks and both audits.
