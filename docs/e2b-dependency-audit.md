# E2B glob/minimatch dependency remediation

Requirement: `req_323edcaa-e764-4dad-a1d0-0017e85c5f5e`. Registry and advisory assessment: 2026-11-01.

## Findings and selected resolution

The v0.2.10 Agent Manager lockfile resolved `e2b@2.61.0 → glob@13.0.6 → minimatch@10.2.6`. Production `npm audit` reported three moderate findings: the two vulnerable packages and the affected E2B parent. The dashboard production audit was clean. The existing high-severity release threshold did not block these findings.

- [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) affects glob 9.0.0 through 14.0.1; 14.0.2 fixes traversal continuing after an AbortSignal cancellation.
- [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) affects minimatch below 11.0.1. Pattern preprocessing at optimization level 2 can amplify globparts and then perform quadratic comparisons.

At the time, E2B 2.62.0 still declared `glob: ^13.0.6`, so upgrading the SDK alone would have left both findings in place.

The initial remediation kept E2B at 2.61.0 and applied a single scoped override, `e2b → glob: 14.0.3`, with minimatch 11.0.3 and path-scurry 3.0.0. Overriding minimatch alone under glob 13 would break APIs used by the older glob implementation.

The scoped override now uses glob 14.0.6 to address [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c), which affects glob 13.0.5 through 14.0.5. The source lockfile resolves minimatch 11.0.10. Consumers resolve glob's transitive dependencies through npm, so the installed-package check accepts compatible minimatch 11 releases from 11.0.10 onward.

The E2B subtree also overrides tar to 8.0.5 for [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm). The published E2B 2.61.0 manifest expects tar 7. For template uploads, the SDK awaits `create()` with a destination file, which tar 8 supports on Node.js 22 and later. The installed-package check uses the SDK's archive creation options and verifies the resulting file list.

## Delivering the fix through npm

An override alone fixes a source checkout but does not fix the published application: [npm only applies overrides from the installing project's root manifest](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#overrides). The application's package-lock is not shipped. A disposable npm 11.4.2 experiment also re-resolved the out-of-range glob to 13.0.6 when installing an overridden shrinkwrap package.

Through 0.2.18, `bundleDependencies: ["e2b"]` shipped the patched subtree but left the SDK manifest requesting glob 13 and tar 7. On upgrade from 0.2.17 to 0.2.18, npm 12.2.3 revisits those ranges in the cached lockfile. It tries to install tar 7 and rejects its yallist dependency with `EALLOWREMOTE`. A fresh install misses this failure. See the [workaround for 0.2.18](running-code-factory.md#npm-12-reports-eallowremote-for-yallist).

The build now takes E2B 2.61.0 from the locked build dependencies. `scripts/sync-e2b.mjs` copies the SDK distribution, its MIT license and a manifest with matching dependency pins into `dist/node_modules/e2b`. Node resolves the compiled adapter's existing `e2b` import there. Agent Manager declares the SDK's runtime dependencies directly, so npm installs and audits them normally. The source overrides reference the same glob and tar pins. No consumer install script is required.

When updating E2B, review its dependency list against the application pins. The build checks each SDK dependency against its upstream range or an explicit scoped override. The installed-package audit cannot see the copied SDK itself, so `release:audit` includes Agent Manager's build dependencies.

## Compatibility and regression checks

The [glob 14 changelog](https://github.com/isaacs/node-glob/blob/main/changelog.md) and [minimatch 11 changelog](https://github.com/isaacs/minimatch/blob/main/changelog.md) describe changes to matcher internals and some Bash/Windows/ignore edge cases. glob 14 also moves to path-scurry 3. All three support the application's Node >=22.19.0 baseline. E2B uses the public async `glob()` API with Path objects, dotfiles, a cwd, and custom ignore callbacks for local template file discovery/hashing. It does not use the removed minimatch APIs directly.

Native E2B commands, files, lifecycle operations and cancellation use Sandbox SDK APIs, not local template globbing. This change preserves their SDK version and application implementation. The normal suite exercises these paths with deterministic fake SDK clients; no paid remote sandbox or live provider credentials are needed for this dependency change.

`scripts/check-e2b-dependencies.mjs` resolves from the package under test and checks:

- Actual E2B, glob, minimatch, and tar versions, including after tarball installation.
- Template archive creation using the E2B uploader's tar options and file list.
- glob's ESM entry, globstar/brace matching, dotfiles, Path results, and ignore patterns.
- Public E2B `Template.toJSON(..., true)` hashing, recursive directory discovery, `.dockerignore` exclusion and re-inclusion, and included dotfile changes.
- AbortController cancellation and AbortSignal timeout with an in-flight directory listing: no child traversal or directory reads after rejection.
- minimatch optimization level 2 rejecting expansion over a small configured limit.

The backend suite runs this check in a bounded subprocess. `release:smoke` repeats it against the installed tarball and audits that installation at the moderate threshold before checking HTTP health and dashboard HTML. CI repeats the smoke test on Node 22.23.2 with npm 12.2.3 and `--upgrade`, installing 0.2.17 first and reusing its lockfile and modules with `allow-remote=none`.

Validation commands:

```bash
npm ci --prefix apps/web
npm ci --prefix packages/agent-manager
npm --prefix packages/agent-manager run release:audit
npm --prefix packages/agent-manager test
npm --prefix packages/agent-manager run typecheck
npm --prefix packages/agent-manager run release:check
```

Validation on 2026-11-01: clean installs succeeded; both production audits returned zero vulnerabilities. All 328 backend tests and type checking passed on Node 24.4.0. The full `release:check` also passed on the minimum supported Node 22.19.0 with npm 10.9.3, including all 328 tests, version/license checks, type checking, the production dashboard build, tarball installation, installed dependency regression checks, a zero-finding production audit, and HTTP smoke for `GET /api/health` and `GET /`. The tarball was approximately 5.0 MB compressed / 22.3 MB unpacked, with 24 bundled dependencies. No generated build output was committed.

## Upstream follow-up condition

Restore E2B as an ordinary runtime dependency and remove the SDK copy, extra pins and overrides once a compatible release declares patched glob and tar ranges with patched minimatch. Verify clean installs, upgrades and audits before switching. Windows-specific matching and live E2B network behavior are outside the local checks.
