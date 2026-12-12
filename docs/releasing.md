# Releasing Code Factory

Code Factory follows [Semantic Versioning](https://semver.org/). Until `1.0.0`, a minor release may include breaking changes. Stable release tags use the exact form `vMAJOR.MINOR.PATCH`; the first release is `v0.1.0`.

## Version sources

`packages/agent-manager/package.json` is the canonical product and published-package version. `scripts/set-version.mjs` updates it together with the private dashboard manifest and both npm lockfiles. `scripts/check-version.mjs` rejects invalid SemVer, an unexpected published package name, mismatched files, a mismatched release tag, or a missing changelog entry.

The dashboard header displays its build version from `apps/web/package.json`, which the release scripts keep synchronized with the product version.

At runtime, Agent Manager reads its installed `package.json`. The same value is exposed by:

- `code-factory-agent-manager --version` (also `-v` or `version`);
- `code-factory-cli --version` (also `-v`);
- the Agent Manager startup banner;
- the `version` field from `GET /api/health`.

Prepare a version from the repository root:

```bash
node scripts/set-version.mjs 0.1.0
node scripts/check-version.mjs 0.1.0
```

Then update `CHANGELOG.md`. Do not create a release tag while its entry is still marked `Unreleased`.

## Publishing setup and policy

Review these settings before each release and whenever repository or npm ownership changes:

1. Confirm that the `luoyixin` npm account remains controlled by the project. The intended public package name is `@luoyixin/code-factory`.
2. Keep the GitHub repository public. npm provenance is not available for a package built from a private repository, and the supplied workflow intentionally publishes with `--provenance`.
3. The current workflow reads a granular npm publish token from the GitHub Actions repository secret `NPM_TOKEN`. Prefer configuring npm trusted publishing for `luohaha/code-factory` and the exact workflow filename `release.yml`; after the workflow is updated and a release succeeds with trusted publishing, remove the long-lived token from the workflow and repository secrets.
4. Protect the GitHub repository and the npm account appropriately: require review and the `CI / verify` check on `main`, enable npm two-factor authentication, and limit who can create release tags or change Actions secrets.
5. Review the security model and public documentation. Remove private data from Git history and package contents before making the repository or package public. The repository and npm package are licensed under Apache-2.0; review bundled third-party attribution and `NOTICE` obligations before distribution.
6. Resolve all high-severity findings from `release:audit`. The workflow audits Agent Manager including its build dependencies, which supply the E2B SDK, and the dashboard's production dependencies.

## Release checklist

1. Start from an up-to-date release branch based on `origin/main`. Freeze the intended changes and resolve all blocking review, CI, and production dependency audit findings.
2. Set the version with `node scripts/set-version.mjs <version>`, finish that version's `CHANGELOG.md` entry, and replace `Unreleased` with the release date.
3. Install from the lockfiles and run the release gate:

   ```bash
   npm ci --prefix apps/web
   npm ci --prefix packages/agent-manager
   npm --prefix packages/agent-manager run release:audit
   npm --prefix packages/agent-manager run release:check
   ```

   `release:audit` blocks high-severity production dependency findings. `release:check` verifies synchronized versions and Apache-2.0 license files, runs backend tests and type checking, builds a tarball, installs it in a disposable Git workspace, and checks that `GET /api/health` reports the release version and `GET /` serves HTML. The tag workflow runs this check before publishing. `prepublishOnly` and `prepack` also enforce the core build and test checks when publishing.

   The tarball smoke also checks the installed E2B dependency versions and behavior, then audits that installation at the moderate threshold. CI verifies an in-place upgrade from 0.2.17 with npm 12. To repeat it on Node 22.23.2, run `npx --yes --package npm@12.2.3 -- node scripts/smoke-package-install.mjs --upgrade` from `packages/agent-manager`. See the [E2B dependency remediation](e2b-dependency-audit.md) for the SDK packaging and compatibility checks.

4. Merge the release preparation pull request. From the resulting `main` commit, create and push the signed or annotated tag:

   ```bash
   git switch main
   git pull --ff-only origin main
   git tag -a v0.1.0 -m "Code Factory 0.1.0"
   git push origin v0.1.0
   ```

5. Watch the GitHub `Release` workflow. A matching stable tag verifies its version, publishes `@luoyixin/code-factory` to npm with provenance, and creates GitHub release notes only after npm publishing succeeds.
6. Verify the npm package and GitHub release, then smoke-test in a disposable repository:

   ```bash
   npx --yes --package @luoyixin/code-factory@0.1.0 code-factory-agent-manager --version
   npx --yes --package @luoyixin/code-factory@0.1.0 code-factory-agent-manager start --port 4310
   ```

   Confirm that the dashboard loads, `GET /api/health` reports `0.1.0`, a Requirement can start its selected agent, and daemon `start`, `status`, and `stop` work on every supported operating system.

## Failure and rollback

- Before npm publishing succeeds, fix the issue, move or recreate the tag only with explicit maintainer coordination, and rerun the workflow.
- npm versions are immutable. If `0.1.0` has been published with a defect, do not delete and reuse the version. Deprecate it if necessary, fix forward as `0.1.1`, and document the issue in both npm and GitHub release notes.
- If npm publishing succeeds but GitHub release creation fails, create the GitHub release for the existing tag manually; do not attempt to publish `0.1.0` again.
