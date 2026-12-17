# BuildWise

Find vulnerable third-party libraries across a GitHub organization, see which ones your code actually calls, and fix them with pull requests that explain the impact.

BuildWise scans every repository in an organization for Java (Maven, Gradle), Go and Python dependencies. It checks each one against public vulnerability and lifecycle data, ranks what to upgrade first, and opens fix PRs when you ask for them. For Go it goes down to the function level: it uses [govulncheck](https://pkg.go.dev/golang.org/x/vuln/cmd/govulncheck) to tell vulnerable code your program calls apart from vulnerable code that only sits in the dependency tree.

It also estimates how much CI time and money builds spend rebuilding the same shared dependencies.

## Features

- **Organization-wide dependency inventory.** Lists all repos in an org (or a user account) and finds every `pom.xml`, `build.gradle(.kts)`, `go.mod`, `requirements*.txt`, `pyproject.toml`, `Pipfile`, `poetry.lock`, `uv.lock` and `Pipfile.lock`. Lockfiles supply exact versions and transitive packages. Vendored code, virtualenvs, test fixtures and `sample/`, `examples/` and `demo/` folders are skipped, because they aren't what the repository ships. Set `BUILDWISE_INCLUDE_SAMPLES=true` (or `include-samples: true` in the Action) to include sample folders.
- **Vulnerabilities, end of life, freshness.** CVEs and fix versions from [OSV.dev](https://osv.dev), end-of-life dates from [endoflife.date](https://endoflife.date), and latest releases from Maven Central, the Go module proxy and PyPI.
- **Function-level reachability for Go.** Each Go CVE is marked *called*, *imported* (package imported, vulnerable function not called) or *not imported*, with the call path. CVEs that aren't called count less in the risk score and can be excluded from CI gates.
- **Fix PRs with impact analysis**, opened when a person asks. Each PR lists the CVEs fixed (with reachability), the upgrade type and breaking-change risk, a lower-risk alternative on the same major version when there is one, other repos using the package, release-note links, and a checklist for the reviewer.
- **CI integration.** A GitHub Action scans on every push or PR, fails the build on the severities you choose, writes a job summary, and can open fix PRs using the repo's own package manager, so lockfiles stay consistent.
- **GitHub App or token.** Use either one; both are supported at the same time.
- **Build cost estimate.** Finds dependencies shared across repos and estimates the CI minutes and spend on redundant builds, plus savings from shared build caching.

| Ecosystem | Inventory | CVEs | Function-level reachability | Fix (web, API edit) | Fix (CI, package manager) |
|---|---|---|---|---|---|
| Go | `go.mod` | yes | yes (govulncheck) | `go.mod` + `go.sum` | `go get` + `go mod tidy` |
| Python | requirements, pyproject, Pipfile, lockfiles | yes | not yet | pinned requirements / pyproject / Pipfile | uv, Poetry, pip-tools, Pipenv |
| Maven | `pom.xml` | yes | not yet | literal versions and `${properties}` | same text edit |
| Gradle | `build.gradle(.kts)` | yes | not yet | literal versions | same text edit |

## How it works

```
GitHub org ──► repo tree scan ──► manifests ──► dependencies ──► OSV / endoflife.date / registries
                                                     │
                     CI action (govulncheck) ────────┤ reachability per CVE
                                                     ▼
                                     risk-ranked upgrade priorities
                                                     │  person clicks "Fix"
                                                     ▼
                         preview per repo ──► PR via GitHub API, or dispatch to the repo's
                                              BuildWise workflow (runs the package manager)
```

Fixes have two execution modes:

- **CI mode.** Used when the repo has the BuildWise workflow installed. The Fix button dispatches the workflow, which runs the real package manager (`go get`/`go mod tidy`, `uv lock`, `poetry update`, `pip-compile`), checks that the new version actually resolved, and opens the PR. This is the most reliable mode and the only one that can update Python lockfiles.
- **API mode.** Used when there is no workflow. BuildWise edits the manifest through the GitHub API as one commit on a new branch. It refuses changes it can't make safely, such as versions inherited from a parent POM or Python lockfiles, and explains why.

Fix branches are named after the package and target version (`buildwise/fix-<ecosystem>-<package>-<version>`). Asking twice reuses the open PR, and a fix whose PR was closed without merging is not reopened.

## Quick start

Requirements: Node.js 20+, PostgreSQL, and a [GitHub OAuth app](https://github.com/settings/developers) for sign-in (callback `http://localhost:3000/api/auth/callback/github`).

```bash
git clone https://github.com/ramaraok/buildwise.git
cd buildwise
npm install
cp .env.example .env          # fill in DATABASE_URL, NEXTAUTH_*, GITHUB_CLIENT_*
npx prisma migrate deploy     # create the tables
npm run dev                   # http://localhost:3000
```

Sign in with GitHub, enter an organization, and run the scan, then the security scan from the dashboard.

> Already created the tables with `prisma db push`? Mark the initial migration as applied instead: `npx prisma migrate resolve --applied 0_init`.

## GitHub access: App or token

BuildWise resolves credentials per organization, in this order:

1. **A token pasted in the UI** (personal access token).
2. **The GitHub App**, if `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` are set and the App is installed on that org. Used only if the signed-in user is a member of the org, because App credentials are shared by everyone using the deployment. PRs are authored by the App.
3. **The signed-in user's GitHub OAuth token** (from GitHub sign-in, `repo` and `read:org` scopes).
4. **`GITHUB_TOKEN`** on the server. It's shared by all users, so only use it for single-team deployments.

GitHub App permissions: **Contents** read/write, **Pull requests** read/write, **Actions** write (to dispatch CI fixes), **Metadata** read.

### Who can see results

Scan results are stored per organization and shared by everyone who uses the deployment, so every API route that reads or changes them checks access:

- **The org's owner or active members** (checked on GitHub with the user's sign-in, cached for an hour) can see and act on everything.
- **Anyone else** can see an org's results only when every repository BuildWise stored for it is public. Repositories with unknown visibility (rows from older scans) count as private.
- **The report page** (`/report/<org>`) can be shared without signing in only for orgs whose stored repositories are all public.

## CI integration (GitHub Actions)

Copy [`examples/workflows/buildwise.yml`](examples/workflows/buildwise.yml) to `.github/workflows/buildwise.yml` in each repository. It:

- **scans** on pushes, PRs and weekly: job summary table, and fails on `critical` (Go CVEs that aren't called are ignored by default);
- **fixes** on *Run workflow* (or when the BuildWise web app's Fix button dispatches it): opens one PR for the chosen package.

```yaml
- uses: ramaraok/buildwise@main
  with:
    command: scan          # or: fix
    fail-on: critical      # critical | high | medium | low | none
    ignore-unreachable: true
    # fix only:
    package: golang.org/x/net
    version: ""            # default: lowest version fixing all known CVEs
    # send Go reachability to the BuildWise server (needs BUILDWISE_API_TOKEN):
    buildwise-url: ${{ vars.BUILDWISE_URL }}
    # PRs opened with the default GITHUB_TOKEN don't trigger other workflows;
    # pass a PAT or GitHub App token to run CI on fix PRs:
    github-token: ${{ secrets.BUILDWISE_GITHUB_TOKEN || github.token }}
```

Set up the runner with each toolchain the repo uses (`actions/setup-go`, `astral-sh/setup-uv`, ...). govulncheck is installed automatically when Go is present.

### Running the CLI locally

```bash
npm run buildwise -- scan /path/to/repo --fail-on high --ignore-unreachable --json report.json
npm run buildwise -- fix  /path/to/repo --package requests --dry-run
```

`fix` needs a clean git working tree. It applies the upgrade, verifies it, opens the PR through the API (`GITHUB_REPOSITORY` and `GITHUB_TOKEN`), and restores the tree. `--dry-run` prints the diff and PR text without opening anything.

## Automatic fixes (off by default)

Today fixes only open when a person asks. `fix --auto` picks fixes using a policy, so automatic fixing can be switched on later without code changes:

| Variable | Default | Meaning |
|---|---|---|
| `BUILDWISE_AUTOFIX_ENABLED` | `false` | Master switch |
| `BUILDWISE_AUTOFIX_MIN_SEVERITY` | `HIGH` | Only fix CVEs at or above this |
| `BUILDWISE_AUTOFIX_REQUIRE_REACHABLE` | `false` | Only fix when the vulnerable function is called |
| `BUILDWISE_AUTOFIX_ALLOW_MAJOR` | `false` | Major upgrades always need a person unless enabled |
| `BUILDWISE_AUTOFIX_MAX_PRS` | `5` | Cap on PRs per run |

Every fix is recorded in the `FixRequest` table (manual or auto, PR link, outcome).

## Configuration

All settings are in [`.env.example`](.env.example). Secrets go in `.env`, which is git-ignored.

## Limitations

- Function-level reachability is Go-only. For Java and Python, the vulnerable-function data needed for this isn't published as open data yet.
- Severity comes from the advisory's rating (GitHub advisories). Advisories that only publish a CVSS vector are shown as `MEDIUM` until a CVSS calculator is added.
- Gradle version catalogs, variables and `gradle.properties`, and versions inherited from Maven parent POMs, can't be edited in API mode. BuildWise tells you where to change them.
- `setup.py` isn't parsed, because it's code rather than data.

## Development

```bash
npx tsc --noEmit && npm run lint
npx prisma migrate dev --name <change>   # after editing prisma/schema.prisma
```

Code map: `lib/manifests.ts` (detection), `lib/parsers.ts` and `lib/python.ts` (parsing), `lib/scan/collect.ts` (shared by web and CLI), `lib/security.ts` (OSV, EOL, registries), `lib/reachability/` (govulncheck), `lib/fix/` (planning, editors, impact analysis, PRs, policy), `lib/github-auth.ts` (App and token auth), `cli/buildwise.ts`, `action.yml`.

## License

[MIT](LICENSE)
