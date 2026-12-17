# @ramaraok/buildwise

Command-line tool for [BuildWise](https://github.com/ramaraok/buildwise). One file, no dependencies, Node.js 20+.

```bash
npx @ramaraok/buildwise help
```

## Scan a repository for vulnerable dependencies

```bash
npx @ramaraok/buildwise scan . --fail-on high --ignore-unreachable --json report.json
```

Finds `go.mod`, `pom.xml`, `build.gradle(.kts)`, `requirements*.txt`, `pyproject.toml`, `Pipfile` and Python lockfiles, checks every dependency against [OSV.dev](https://osv.dev), and exits non-zero when a vulnerability at or above `--fail-on` is found. For Go, install [govulncheck](https://pkg.go.dev/golang.org/x/vuln/cmd/govulncheck) to see whether your code actually calls the vulnerable function; `--ignore-unreachable` then leaves uncalled ones out of the gate.

## Open a fix PR

```bash
GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=... npx @ramaraok/buildwise fix . --package requests --dry-run
```

Upgrades the package with the repo's own package manager (`go get`, `uv lock`, `poetry update`, `pip-compile`, `pipenv lock`, or a manifest edit), verifies the result, and opens a PR with an impact analysis. `--dry-run` shows the diff and PR text without opening anything. Needs a clean git working tree.

## Report CI build timings (Jenkins, GitLab CI, CircleCI, Buildkite, Azure Pipelines, Bitbucket)

```bash
npx @ramaraok/buildwise ci-start                                        # first step of the job
npx @ramaraok/buildwise ci-phase dependencies -- mvn -B dependency:go-offline
npx @ramaraok/buildwise ci-phase build -- mvn -B -o verify
npx @ramaraok/buildwise ci-report --status "$STATUS"                    # last step, always run
```

Sends the job's timing to a BuildWise server (`BUILDWISE_URL`, `BUILDWISE_API_TOKEN`), which reports CI cost, duplicate and stale builds, re-runs and missing dependency caches. The CI system, repository, pipeline, branch and commit are read from the CI's environment. Reporting never fails the build. GitHub Actions doesn't need this: the server imports it through the GitHub API.

See the [main README](https://github.com/ramaraok/buildwise#readme) for setup, the GitHub Action, and the server.

## License

MIT
