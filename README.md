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
- **Measured CI cost, across CI systems.** Imports GitHub Actions run history through the API and accepts job timings from Jenkins, GitLab CI, CircleCI, Buildkite, Azure Pipelines and Bitbucket Pipelines. Reports real CI minutes and spend per repo and per CI system, measured waste (the same commit built twice, re-runs, stale runs that weren't cancelled), dependency-install time and missing caches, each with a concrete fix.
- **Dependency redundancy estimate.** Finds dependencies shared across repos and models the spend on redundant builds and the savings from shared caching. When CI data exists, the model's inputs come from it.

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

Works on macOS, Linux and Windows, on Apple Silicon and Intel/AMD machines. Setup takes about 5 minutes; most of that is the first Docker build.

### 1. Install the prerequisites

- [Git](https://git-scm.com/downloads)
- [Docker Desktop](https://docs.docker.com/get-docker/) (or Docker Engine with Compose v2), **running**
- Windows: run the commands below in **WSL** or **Git Bash**, or follow [Windows without bash](#windows-without-bash)

Node.js is not needed for the Docker setup.

### 2. Create a GitHub OAuth app (for "Sign in with GitHub")

Open <https://github.com/settings/applications/new> and fill in:

| Field | Value |
|---|---|
| Application name | `BuildWise (local)` |
| Homepage URL | `http://localhost:3000` |
| Authorization callback URL | `http://localhost:3000/api/auth/callback/github` |

Click **Register application**, then **Generate a new client secret**. Keep the page open: you need the **Client ID** and the **client secret** in the next step.

One OAuth app works on all your computers, because the callback URL is `localhost`. On another computer, reuse the same Client ID and click **Generate a new client secret** for it (GitHub only shows a secret once; an app can have two at a time).

### 3. Clone and run the setup script

```bash
git clone https://github.com/ramaraok/buildwise.git
cd buildwise
./scripts/setup.sh
```

The script:

1. checks that Docker is installed and running
2. creates `.env` from `.env.example` (readable only by you)
3. generates `NEXTAUTH_SECRET` and `BUILDWISE_API_TOKEN`
4. asks for the OAuth app's Client ID and secret (press Enter to skip and add them to `.env` later)
5. builds and starts Postgres and the app (the app applies database migrations itself when it starts), and waits until it is healthy

It is safe to run again at any time: it never overwrites values already in `.env`. Port 3000 taken? Run `APP_PORT=3100 ./scripts/setup.sh` (and use port 3100 in the OAuth app's URLs).

### 4. Sign in and scan

1. Open <http://localhost:3000> and click **Sign in with GitHub**.
2. Enter an organization, or your own user name, and click **Start Analysis**. Optionally paste a GitHub token (classic token with `repo` and `read:org`) to scan with it instead of your sign-in; see [GitHub access](#github-access-app-or-token).
3. On the dashboard, click **Run Security Scan** for vulnerabilities, and **Import GitHub Actions** for measured CI cost.

### Everyday commands

| What | Command |
|---|---|
| Update to the latest version | `git pull && ./scripts/setup.sh` (migrations run automatically) |
| Stop | `docker compose down` |
| Start again | `docker compose up -d` |
| Logs | `docker compose logs -f app` |
| Delete all data and start over | `docker compose down -v` |

### Using BuildWise on more than one computer

- **Code** comes from git: `git clone` (first time) or `git pull`, then `./scripts/setup.sh`.
- **`.env` is not in git, on purpose** (it holds your secrets). Either run `./scripts/setup.sh` on the new computer, which generates new secrets and asks for the OAuth app, or copy your `.env` through a password manager or other private channel. Never commit it or send it over chat or email.
- **Scan results and CI history are stored in each computer's own database** (Docker volume `pgdata`); they don't sync. Sign in on the new computer and run the scan again. It takes a minute or two.
- If you used a GitHub token, paste it again in the browser: BuildWise doesn't store tokens you paste.

### Troubleshooting

| Problem | Fix |
|---|---|
| `Docker is installed but not running` | Start Docker Desktop and wait for it to say it's running, then re-run the script. |
| GitHub says *"The redirect_uri is not associated with this application"* | The OAuth app's callback URL must be exactly `http://localhost:3000/api/auth/callback/github` (or your `APP_PORT`). |
| Sign-in button does nothing / error page after sign-in | `GITHUB_CLIENT_ID` or `GITHUB_CLIENT_SECRET` in `.env` is missing or wrong. Fix `.env`, then `docker compose up -d`. |
| `port is already allocated` | Something else uses port 3000 or 5433. Set `APP_PORT` / `POSTGRES_PORT` (see step 3). |
| Private repositories are missing | Your sign-in or token can't see them. For an organization, approve BuildWise in the org's *Third-party access* settings, or use a classic token with `repo` scope (authorize it for SSO if the org uses SSO). |

### Windows without bash

In PowerShell:

```powershell
git clone https://github.com/ramaraok/buildwise.git
cd buildwise
Copy-Item .env.example .env
notepad .env    # set NEXTAUTH_SECRET (any long random string), GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
docker compose up --build -d
```

Then open <http://localhost:3000>.

### Alternative: run with Node.js instead of Docker

For development. Requires Node.js 22+ and PostgreSQL; if you don't have Postgres, `npx prisma dev` starts a local one and prints its URL.

```bash
npm install
cp .env.example .env          # fill in DATABASE_URL, NEXTAUTH_*, GITHUB_CLIENT_*
npx prisma migrate deploy     # create the tables
npm run dev                   # http://localhost:3000
```

`DATABASE_URL` must be a direct `postgres://` or `postgresql://` URL; `prisma+postgres://` proxy URLs don't work with the `pg` driver. Already created the tables with `prisma db push`? Run `npx prisma migrate resolve --applied 0_init` once.

## Deploy on Kubernetes / Rancher

BuildWise is **one container image**. When the container starts it applies any pending database migrations, then starts the web app, so there is no separate migration step to deploy. It needs a PostgreSQL database and a GitHub OAuth app for sign-in.

Ready-made manifests are in [`deploy/kubernetes/`](deploy/kubernetes): namespace, secret template, PostgreSQL (StatefulSet with a 5 GiB volume), the app (Deployment and Service) and an Ingress.

### 1. Build and push the image

Build the Dockerfile's default target (what Rancher pipelines and most CI systems build by default), on or for the cluster's CPU architecture:

```bash
docker build -t registry.example.com/buildwise:1.0.0 .
docker push registry.example.com/buildwise:1.0.0
```

For an amd64 cluster from an Apple Silicon Mac, add `--platform linux/amd64` to `docker build`.

### 2. Create a GitHub OAuth app for the server

Sign-in is how BuildWise knows who is asking, and it only shows an organization's private scan results to that org's members. Without it, anyone who can reach the URL could read them.

Create the app at <https://github.com/settings/applications/new> (or under your GitHub organization's *Settings → Developer settings*, so it isn't tied to one person):

| Field | Value |
|---|---|
| Homepage URL | `https://buildwise.your-company.com` |
| Authorization callback URL | `https://buildwise.your-company.com/api/auth/callback/github` |

Use your real BuildWise address, the one in the Ingress. Already using a GitHub App for scans? Its client ID and secret work for sign-in too: set its callback URL to the one above.

### 3. Fill in the secret, image and host

```bash
cd deploy/kubernetes
cp secret.example.yaml secret.yaml     # git-ignored; never commit it
```

- `secret.yaml`: set `NEXTAUTH_URL` to the public address (exactly, with `https`), `NEXTAUTH_SECRET` (`openssl rand -hex 32`), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `POSTGRES_PASSWORD` (`openssl rand -hex 24`; letters and digits only).
- `kustomization.yaml`: set `images:` to the image you pushed.
- `ingress.yaml`: set the host (and TLS secret if you use one).
- Optional: in `postgres.yaml`, set `storageClassName` (Rancher clusters often use `longhorn` or `local-path`).

### 4. Deploy

```bash
kubectl apply -k deploy/kubernetes
kubectl -n buildwise rollout status deployment/buildwise
```

In the Rancher UI you can instead paste the rendered YAML (`kubectl kustomize deploy/kubernetes`) into **Import YAML**, or point a Fleet GitRepo at your copy of `deploy/kubernetes`.

On first start the app log shows `applying database migrations`, perhaps a few `database not ready ... retrying` lines while Postgres starts, then `All migrations have been successfully applied` and `Ready`. Check with `kubectl -n buildwise logs deploy/buildwise`.

### Updating

Build and push a new tag, update `images:` in `kustomization.yaml`, and apply again. New pods apply new migrations before they start serving; with several replicas, Prisma's lock makes sure only one runs them.

### Options

- **Existing PostgreSQL** (managed database, operator): remove `postgres.yaml` from `kustomization.yaml` and set `DATABASE_URL` in `app.yaml` to its `postgres://` URL (or a `secretKeyRef`).
- **Migrations as a separate Job** (when policy forbids schema changes from the app): set `MIGRATE_ON_START=false` on the Deployment and run [`migrate-job.yaml`](deploy/kubernetes/migrate-job.yaml), which runs the same image with the `migrate` argument.
- **Without Kubernetes manifests** (Rancher's "Deploy workload" form, Docker, any container platform): run the image with port 3000 exposed and the environment variables `DATABASE_URL`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`. Nothing else is needed; migrations run on start.

The container runs as a non-root user (uid 1001), needs no internet access at run time except to reach GitHub and the vulnerability databases, and works with a read-only root filesystem if you mount an `emptyDir` at `/tmp`.

### Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Sign-in page asks for OAuth configuration, or `GITHUB_CLIENT_ID` errors | The secret is missing `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`, or the pod was started before the secret was filled in. Fix `secret.yaml`, apply it, and `kubectl -n buildwise rollout restart deployment/buildwise`. |
| GitHub: *"The redirect_uri is not associated with this application"* | The OAuth app's callback URL and `NEXTAUTH_URL` must both be your exact public address (`https://...`). |
| Pod restarts; log shows `migrations failed after 10 attempts` | The database isn't reachable. Check the `buildwise-postgres` pod and `DATABASE_URL`, and that `POSTGRES_PASSWORD` is letters and digits only. |
| Images built before this version have no migration step | Older images needed a separate `migrate` container. Rebuild from the current code; the app now migrates on start. |
| Pod stuck `Pending` | The Postgres volume can't be created: set `storageClassName` in `postgres.yaml` to one your cluster has (`kubectl get storageclass`). |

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

## Build cost: measured CI data

BuildWise works out CI cost from recorded runs, not guesses. Every CI system is normalized into the same run → job → step timing model, so the numbers are comparable across systems.

| CI system | How data gets in |
|---|---|
| GitHub Actions | **Pulled.** Click *Import GitHub Actions* on the dashboard (or `POST /api/ci/sync`). Uses the same token, App or sign-in as the scan; needs `repo` scope or the App's *Actions: read* permission. Later imports only fetch new runs. |
| Jenkins, GitLab CI, CircleCI, Buildkite, Azure Pipelines, Bitbucket Pipelines, others | **Pushed.** Add `buildwise ci-report` as the last step of each job. It detects the provider, repo, pipeline, job, branch, commit and attempt from the CI's environment variables and posts the job's timing to `POST /api/ci/runs`. Jobs of one pipeline are merged into one run. |

What the dashboard shows, per 30 days:

- **CI minutes and cost** per repo and per CI system. GitHub-hosted runners use GitHub's per-minute list prices (standard runners are free on public repos; larger runners are billed by core count; each job rounds up to a whole minute). Self-hosted runners and other CI systems use `BUILDWISE_CI_SELF_HOSTED_RATE`.
- **Measured waste:**
  - *Same commit built twice* by one workflow (usually once for the push and once for the PR).
  - *Re-runs:* minutes of earlier attempts of re-run jobs.
  - *Stale runs not cancelled:* the part of a feature-branch run that kept going after a newer commit started a run.
- **Dependency install time** (steps that install or download dependencies) and whether each workflow caches dependencies. The saving from adding a cache is an estimate (`BUILDWISE_CACHE_EFFECTIVENESS`, default 50%).
- **Org-wide cache potential:** dependency time spent on libraries that other repos use too (from the dependency scan), which a shared cache or mirror could serve warm.
- **Fixes, biggest first**, specific to the CI system (for example a `concurrency` group for GitHub Actions, `interruptible` for GitLab, `disableConcurrentBuilds(abortPrevious: true)` for Jenkins).

The original **dependency redundancy estimate** is still there, below the measured numbers. It's a model (each library shared by N repos counts as N−1 redundant builds a day); its inputs now default to the measured average build time, builds per day and cost per minute, and can be overridden.

### Reporting from other CI systems

`ci-report` needs `BUILDWISE_URL` and `BUILDWISE_API_TOKEN` (store the token in your CI's secret store) and `BUILDWISE_ORG` when the BuildWise organization isn't the repo owner. It never fails the build: if reporting fails it prints a warning and exits 0 (`--strict` changes that).

To measure dependency time, wrap those commands with `ci-phase`; the wrapped command's exit code is passed through. Without a start time from the CI (GitLab provides one), run `ci-start` first.

```bash
buildwise ci-start
buildwise ci-phase dependencies -- mvn -B dependency:go-offline
buildwise ci-phase build -- mvn -B -o verify
buildwise ci-report --status "$STATUS" --cache false     # last step; run it even when the build fails
```

Examples: [Jenkins](examples/ci/Jenkinsfile), [GitLab CI](examples/ci/gitlab-ci.yml), [CircleCI](examples/ci/circleci-config.yml). Until the CLI is published as a package, install it in the job with:

```bash
git clone --depth 1 https://github.com/ramaraok/buildwise.git /tmp/buildwise
npm ci --prefix /tmp/buildwise --ignore-scripts --no-audit --no-fund
alias buildwise="node /tmp/buildwise/bin/buildwise.mjs"
```

Or post to the API directly (any language, any CI):

```bash
curl -X POST "$BUILDWISE_URL/api/ci/runs" -H "Authorization: Bearer $BUILDWISE_API_TOKEN" -H "Content-Type: application/json" -d '{
  "organization": "acme",
  "runs": [{ "provider": "jenkins", "externalId": "payments#812", "repository": "acme/payments",
             "workflow": "payments", "event": "push", "branch": "main", "commitSha": "4f2c9e1",
             "startedAt": "2026-12-17T10:00:00Z", "conclusion": "success",
             "jobs": [{ "name": "build", "runner": "linux", "durationSec": 540,
                        "steps": [{ "name": "dependencies", "durationSec": 120, "category": "dependencies" }] }] }]
}'
```

`BUILDWISE_API_TOKEN` is one shared secret: anyone holding it can submit runs for any organization in this BuildWise instance. Treat it like a deploy key and use one BuildWise instance per trust boundary.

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
- CI data is pulled automatically only from GitHub Actions; other CI systems report through `ci-report` or the API. Dependency time is recognized from step names (or `ci-phase`), so custom install scripts with unusual names count as build time. CI costs are list prices before included free minutes and discounts.

## Development

```bash
npx tsc --noEmit && npm run lint
npx prisma migrate dev --name <change>   # after editing prisma/schema.prisma
```

Code map: `lib/manifests.ts` (detection), `lib/parsers.ts` and `lib/python.ts` (parsing), `lib/scan/collect.ts` (shared by web and CLI), `lib/security.ts` (OSV, EOL, registries), `lib/reachability/` (govulncheck), `lib/fix/` (planning, editors, impact analysis, PRs, policy), `lib/github-auth.ts` (App and token auth), `lib/ci/` (CI run model, GitHub Actions connector, waste analysis), `lib/cost/` (cost analysis), `cli/buildwise.ts` and `cli/ci-report.ts`, `action.yml`.

## License

[MIT](LICENSE)
