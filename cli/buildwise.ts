#!/usr/bin/env node
/**
 * BuildWise CLI: scan a checked-out repository for vulnerable third-party
 * libraries and open fix PRs. Runs locally or in CI (see action.yml).
 *
 *   buildwise scan [dir] [--fail-on critical|high|medium|low|none] [--ignore-unreachable]
 *                        [--json out.json] [--report-url URL] [--no-reachability] [--include-samples]
 *   buildwise fix  [dir] (--package NAME [--version V] | --auto) [--dry-run] [--max-prs N] [--base BRANCH]
 *   buildwise ci-start | ci-phase <name> -- <cmd...> | ci-report [--status S] [--cache true|false] [--dry-run]
 *                        (CI timing for Jenkins, GitLab, CircleCI, Buildkite, Azure, Bitbucket; see README)
 *
 * Environment: GITHUB_REPOSITORY, GITHUB_TOKEN or BUILDWISE_GITHUB_TOKEN (PR author),
 * GITHUB_STEP_SUMMARY, BUILDWISE_API_TOKEN (for --report-url), BUILDWISE_AUTOFIX_* (policy).
 */
import { spawnSync } from "child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join, relative, resolve } from "path";
import { classifyManifest, ManifestFile, SAMPLE_DIR_NAMES } from "@/lib/manifests";
import { classifyPythonManifest, normalizePythonName } from "@/lib/python";
import { checkCVEsBatch, compareVersions, isConcreteVersion, SEVERITY_RANK } from "@/lib/security";
import { collectDependencies, CollectedDependency } from "@/lib/scan/collect";
import { findGovulncheck, GoVulnFinding, runGovulncheck } from "@/lib/reachability/govulncheck";
import { editGradle, editPipfile, editPomXml, editPyprojectToml, editRequirementsTxt, EditResult } from "@/lib/fix/edit";
import { FixCve, FixPlan, fixBranchName, planFix } from "@/lib/fix/plan";
import { fixTitle, renderImpactAnalysis } from "@/lib/fix/impact";
import { openPullRequest } from "@/lib/fix/github-pr";
import { autoFixDecision, loadAutoFixPolicy } from "@/lib/fix/policy";
import { CveResult } from "@/types";
import { cmdCiPhase, cmdCiReport, cmdCiStart } from "./ci-report";

// Replaced with the package version when bundled for npm (scripts/build-cli.mjs)
declare const __BUILDWISE_VERSION__: string | undefined;
const VERSION = typeof __BUILDWISE_VERSION__ === "string" ? __BUILDWISE_VERSION__ : "dev";

const HELP = `BuildWise ${VERSION}: find vulnerable third-party libraries, open fix PRs, and report CI timings.

Usage:
  buildwise scan [dir] [--fail-on critical|high|medium|low|none] [--ignore-unreachable]
                       [--json out.json] [--report-url URL] [--no-reachability] [--include-samples]
  buildwise fix  [dir] (--package NAME [--version V] | --auto) [--dry-run] [--max-prs N] [--base BRANCH]
  buildwise ci-start
  buildwise ci-phase <name> [--category dependencies|setup|build|test|other] -- <command...>
  buildwise ci-report [--status S] [--cache true|false] [--org ORG] [--url URL] [--dry-run] [--strict]
  buildwise version

Environment:
  GITHUB_REPOSITORY, GITHUB_TOKEN or BUILDWISE_GITHUB_TOKEN   fix: target repo and PR author
  BUILDWISE_URL, BUILDWISE_API_TOKEN, BUILDWISE_ORG           ci-report and scan --report-url
  BUILDWISE_AUTOFIX_*                                         fix --auto policy (off by default)

Docs: https://github.com/ramaraok/buildwise`;

// ------------------------------------------------------------------ args

interface Args {
  command: string;
  dir: string;
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const [command = "help", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  let dir = ".";
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else dir = a;
  }
  return { command, dir: resolve(dir), flags };
}

const str = (v: string | boolean | undefined) => (typeof v === "string" ? v : undefined);

// ------------------------------------------------------------------ scanning

const SKIP_DIRS = new Set([".git", "node_modules", "vendor", "third_party", ".venv", "venv", "site-packages", ".tox", ".nox", "target", "testdata", "fixtures", "__fixtures__", "dist", ".next"]);

let includeSamples = false;

function findManifests(root: string): ManifestFile[] {
  const out: ManifestFile[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        const isSample = SAMPLE_DIR_NAMES.includes(entry.toLowerCase());
        if (!SKIP_DIRS.has(entry) && (includeSamples || !isSample)) walk(full);
      } else {
        const rel = relative(root, full).split("\\").join("/");
        const kind = classifyManifest(rel, { includeSamples });
        if (kind) out.push({ path: rel, kind });
      }
    }
  };
  walk(root);
  return out;
}

interface DependencyReport extends CollectedDependency {
  name: string;
  cves: Array<CveResult & { reachability?: string; reachabilityTrace?: unknown }>;
}

interface ScanReport {
  dependencies: DependencyReport[];
  goStdlib: GoVulnFinding[];
  reachability: "ran" | "skipped" | "unavailable";
  notes: string[];
}

function displayName(d: CollectedDependency): string {
  if (d.ecosystem === "Go") return `${d.groupId}/${d.artifactId}`;
  if (d.ecosystem === "PyPI") return d.artifactId;
  return `${d.groupId}:${d.artifactId}`;
}

async function scan(root: string, withReachability: boolean): Promise<ScanReport> {
  const notes: string[] = [];
  const manifests = findManifests(root);
  const deps = await collectDependencies(
    manifests,
    async (p) => {
      try {
        return readFileSync(join(root, p), "utf8");
      } catch {
        return null;
      }
    },
    (p, err) => notes.push(`Could not parse ${p}: ${err instanceof Error ? err.message : err}`)
  );

  const cves = await checkCVEsBatch(deps);
  const report: DependencyReport[] = deps.map((d, i) => ({ ...d, name: displayName(d), cves: cves[i] }));

  // Go function-level reachability
  let reachability: ScanReport["reachability"] = "skipped";
  const goStdlib: GoVulnFinding[] = [];
  const goModDirs = Array.from(new Set(manifests.filter((m) => m.kind === "go").map((m) => dirname(join(root, m.path)))));
  if (withReachability && goModDirs.length) {
    const binary = findGovulncheck();
    if (!binary) {
      reachability = "unavailable";
      notes.push("govulncheck is not installed; Go reachability was skipped (go install golang.org/x/vuln/cmd/govulncheck@v1.10.0)");
    } else {
      reachability = "ran";
      for (const moduleDir of goModDirs) {
        let findings: GoVulnFinding[] = [];
        try {
          findings = runGovulncheck(moduleDir, binary) || [];
        } catch (err) {
          notes.push(err instanceof Error ? err.message : String(err));
          continue;
        }
        for (const f of findings) {
          if (f.module === "stdlib" || f.module === "toolchain") {
            if (!goStdlib.some((s) => s.osvId === f.osvId)) goStdlib.push(f);
            continue;
          }
          const dep = report.find((d) => d.ecosystem === "Go" && d.name === f.module);
          if (!dep) continue;
          const ids = new Set([f.osvId, ...f.aliases]);
          for (const c of dep.cves) {
            if (!ids.has(c.cveId) && !(c.aliases || []).some((a) => ids.has(a))) continue;
            const rank = { required: 0, imported: 1, called: 2 } as const;
            if (!c.reachability || rank[f.level] > rank[c.reachability as keyof typeof rank]) {
              c.reachability = f.level;
              c.reachabilityTrace = f.trace.length ? f.trace : undefined;
            }
          }
        }
      }
    }
  }

  return { dependencies: report, goStdlib, reachability, notes };
}

function vulnerable(report: ScanReport) {
  return report.dependencies.filter((d) => d.cves.length > 0);
}

function maxSeverity(cves: CveResult[]): string {
  return cves.reduce((m, c) => ((SEVERITY_RANK[c.severity] ?? 0) > (SEVERITY_RANK[m] ?? 0) ? c.severity : m), "LOW");
}

function renderScanMarkdown(report: ScanReport): string {
  const vuln = vulnerable(report);
  const total = vuln.reduce((n, d) => n + d.cves.length, 0);
  const lines = [
    "## BuildWise dependency scan",
    "",
    `${report.dependencies.length} dependencies scanned; **${total} known vulnerabilit${total === 1 ? "y" : "ies"}** in ${vuln.length} package${vuln.length === 1 ? "" : "s"}.`,
    "",
  ];
  if (vuln.length) {
    lines.push("| Package | Version | Ecosystem | Scope | Vulnerabilities | Max severity | Reachability (Go) | Fix |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const d of vuln.sort((a, b) => (SEVERITY_RANK[maxSeverity(b.cves)] ?? 0) - (SEVERITY_RANK[maxSeverity(a.cves)] ?? 0))) {
      const plan = planFix(d.version, d.cves);
      const called = d.cves.filter((c) => c.reachability === "called").length;
      const reach = d.ecosystem !== "Go" ? "n/a" : d.cves.some((c) => c.reachability) ? `${called} of ${d.cves.length} called` : "not analyzed";
      lines.push(`| ${d.name} | ${d.version} | ${d.ecosystem} | ${d.scope} | ${d.cves.length} | ${maxSeverity(d.cves)} | ${reach} | ${plan.toVersion ? `${plan.toVersion} (${plan.bump})${plan.sameMajor ? `; ${plan.sameMajor.toVersion} fixes ${plan.sameMajor.fixedCount}/${plan.fixed.length}` : ""}` : "no fix yet"} |`);
    }
  }
  if (report.goStdlib.length) {
    const called = report.goStdlib.filter((f) => f.level === "called").length;
    lines.push("", `Go standard library: ${report.goStdlib.length} vulnerabilities in the Go toolchain version used (${called} called). Upgrade Go to fix.`);
  }
  if (report.notes.length) lines.push("", "<details><summary>Notes</summary>", "", ...report.notes.map((n) => `- ${n}`), "", "</details>");
  return lines.join("\n");
}

async function cmdScan(args: Args): Promise<number> {
  const report = await scan(args.dir, args.flags["no-reachability"] !== true);
  const md = renderScanMarkdown(report);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");

  const jsonPath = str(args.flags.json);
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  const reportUrl = str(args.flags["report-url"]) || process.env.BUILDWISE_URL;
  if (reportUrl && process.env.BUILDWISE_API_TOKEN && process.env.GITHUB_REPOSITORY) {
    const results = report.dependencies
      .filter((d) => d.ecosystem === "Go" && d.cves.some((c) => c.reachability))
      .map((d) => ({
        ecosystem: "Go",
        package: d.name,
        version: d.version,
        findings: d.cves.filter((c) => c.reachability).map((c) => ({
          cveId: c.cveId, aliases: c.aliases, reachability: c.reachability, trace: c.reachabilityTrace,
        })),
      }));
    const res = await fetch(`${reportUrl.replace(/\/$/, "")}/api/ci/results`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.BUILDWISE_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ repository: process.env.GITHUB_REPOSITORY, results }),
    });
    console.log(`Reported reachability to BuildWise: ${res.status}`);
  }

  // CI gate
  const failOn = (str(args.flags["fail-on"]) || "none").toUpperCase();
  if (failOn === "NONE" || !(failOn in SEVERITY_RANK)) return 0;
  const ignoreUnreachable = args.flags["ignore-unreachable"] === true;
  const blocking = vulnerable(report).flatMap((d) =>
    d.cves.filter((c) => {
      if ((SEVERITY_RANK[c.severity] ?? 0) < SEVERITY_RANK[failOn]) return false;
      // Only Go has reachability today; analyzed-but-not-called findings can be ignored.
      return !(ignoreUnreachable && c.reachability && c.reachability !== "called");
    }).map((c) => `${d.name}@${d.version}: ${c.cveId} (${c.severity}${c.reachability ? `, ${c.reachability}` : ""})`)
  );
  if (blocking.length) {
    console.error(`\nFailing: ${blocking.length} vulnerabilit${blocking.length === 1 ? "y" : "ies"} at or above ${failOn}:`);
    for (const b of blocking) console.error(`  - ${b}`);
    return 1;
  }
  return 0;
}

// ------------------------------------------------------------------ fixing

function run(cmd: string, cmdArgs: string[], cwd: string) {
  const res = spawnSync(cmd, cmdArgs, { cwd, encoding: "utf8" });
  if (res.error) throw new Error(`${cmd} is not available in this environment (${res.error.message})`);
  if (res.status !== 0) {
    throw new Error(`${cmd} ${cmdArgs.join(" ")} failed: ${(res.stderr || res.stdout || "").trim().split("\n").slice(-4).join(" ")}`);
  }
  return res.stdout;
}

function gitChangedFiles(root: string): string[] {
  const out = run("git", ["status", "--porcelain", "--untracked-files=all"], root);
  return out.split("\n").filter(Boolean).map((l) => l.slice(3).trim());
}

function restore(root: string, files: string[]) {
  const tracked = files.filter((f) => spawnSync("git", ["ls-files", "--error-unmatch", f], { cwd: root }).status === 0);
  if (tracked.length) run("git", ["checkout", "--", ...tracked], root);
  for (const f of files.filter((x) => !tracked.includes(x))) {
    const full = join(root, f);
    if (existsSync(full)) unlinkSync(full);
  }
}

function applyTextEdit(root: string, path: string, edit: (content: string) => EditResult): string | null {
  const full = join(root, path);
  const result = edit(readFileSync(full, "utf8"));
  if ("unsupported" in result) return result.unsupported;
  writeFileSync(full, result.content);
  return null;
}

/**
 * Upgrade one dependency in the working tree with the ecosystem's own tooling, so
 * lockfiles and checksums stay consistent. Returns notes for the PR checklist.
 */
function applyLocalFix(root: string, dep: DependencyReport, to: string): string[] {
  const notes: string[] = [];
  if (dep.ecosystem === "Go") {
    const v = to.startsWith("v") ? to : `v${to}`;
    for (const goMod of dep.files.filter((f) => f.endsWith("go.mod"))) {
      const dir = join(root, dirname(goMod));
      run("go", ["get", `${dep.name}@${v}`], dir);
      run("go", ["mod", "tidy"], dir);
    }
    return notes;
  }

  if (dep.ecosystem === "Maven" || dep.ecosystem === "Gradle") {
    for (const f of dep.files) {
      const name = f.slice(f.lastIndexOf("/") + 1);
      const problem = name === "pom.xml"
        ? applyTextEdit(root, f, (c) => editPomXml(c, dep.groupId, dep.artifactId, to))
        : applyTextEdit(root, f, (c) => editGradle(c, dep.groupId, dep.artifactId, dep.version, to));
      if (problem) notes.push(`Not updated automatically: \`${f}\` (${problem})`);
    }
    return notes;
  }

  // Python
  const name = dep.artifactId;
  const lockDirs = new Set<string>();
  for (const f of dep.files) {
    const kind = classifyPythonManifest(f);
    const dir = dirname(f);
    if (kind === "requirements") {
      const inFile = join(root, f.replace(/\.txt$/, ".in"));
      if (existsSync(inFile)) {
        run("pip-compile", ["--quiet", "--upgrade-package", `${name}==${to}`, "--output-file", f, relative(root, inFile)], root);
      } else {
        const problem = applyTextEdit(root, f, (c) => editRequirementsTxt(c, name, to));
        if (problem) notes.push(`Not updated automatically: \`${f}\` (${problem})`);
      }
    } else if (kind === "pyproject" || kind === "pipfile") {
      // Raise the declared constraint if it would block the fix; fine if not declared here.
      applyTextEdit(root, f, (c) => (kind === "pyproject" ? editPyprojectToml(c, name, to) : editPipfile(c, name, to)));
    } else if (kind === "uv-lock" || kind === "poetry-lock" || kind === "pipfile-lock") {
      lockDirs.add(`${kind}|${dir}`);
    }
  }
  for (const entry of Array.from(lockDirs)) {
    const [kind, dir] = entry.split("|");
    const cwd = join(root, dir);
    if (kind === "uv-lock") run("uv", ["lock", "--upgrade-package", `${name}==${to}`], cwd);
    else if (kind === "poetry-lock") run("poetry", ["update", name, "--lock"], cwd);
    else run("pipenv", ["lock"], cwd);
  }
  return notes;
}

async function cmdFix(args: Args): Promise<number> {
  const root = args.dir;
  const dryRun = args.flags["dry-run"] === true;
  const auto = args.flags.auto === true;
  const wanted = str(args.flags.package);
  if (!auto && !wanted) {
    console.error("Specify --package NAME (a person-requested fix) or --auto (policy-driven).");
    return 2;
  }
  if (gitChangedFiles(root).length) {
    console.error("The working tree has uncommitted changes; run fix on a clean checkout.");
    return 2;
  }

  const report = await scan(root, args.flags["no-reachability"] !== true);
  const policy = loadAutoFixPolicy();
  if (args.flags["max-prs"]) policy.maxPrs = parseInt(String(args.flags["max-prs"]), 10) || policy.maxPrs;

  let targets: Array<{ dep: DependencyReport; plan: FixPlan & { toVersion: string } }> = [];
  if (wanted) {
    const norm = (s: string) => normalizePythonName(s);
    const dep = report.dependencies.find((d) => d.name === wanted || norm(d.name) === norm(wanted));
    if (!dep) {
      console.error(`${wanted} is not a dependency of this repository.`);
      return 2;
    }
    const plan = planFix(dep.version, dep.cves as FixCve[]);
    const version = str(args.flags.version) || plan.toVersion;
    if (!version) {
      console.error(`${wanted}@${dep.version} has no released fix for its known vulnerabilities.`);
      return 2;
    }
    if (isConcreteVersion(dep.version) && compareVersions(version, dep.version) <= 0) {
      console.error(`${wanted} is already at ${dep.version}.`);
      return 0;
    }
    targets = [{ dep, plan: { ...plan, toVersion: version } }];
  } else {
    if (!policy.enabled) {
      console.log("Auto-fix is disabled (set BUILDWISE_AUTOFIX_ENABLED=true to enable). Nothing to do.");
      return 0;
    }
    const candidates = vulnerable(report)
      .map((dep) => ({ dep, plan: planFix(dep.version, dep.cves as FixCve[]) }))
      .map((c) => ({ ...c, decision: autoFixDecision(c.plan, policy) }));
    for (const c of candidates) {
      console.log(`${c.decision.eligible ? "fix " : "skip"} ${c.dep.name}@${c.dep.version}: ${c.decision.reason}`);
    }
    targets = candidates
      .filter((c) => c.decision.eligible)
      .sort((a, b) => (SEVERITY_RANK[maxSeverity(b.dep.cves)] ?? 0) - (SEVERITY_RANK[maxSeverity(a.dep.cves)] ?? 0))
      .slice(0, policy.maxPrs)
      .map((c) => ({ dep: c.dep, plan: c.plan as FixPlan & { toVersion: string } }));
  }

  const repoSlug = str(args.flags.repo) || process.env.GITHUB_REPOSITORY;
  const token = process.env.BUILDWISE_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
  if (!dryRun && (!repoSlug || !token)) {
    console.error("Opening PRs needs GITHUB_REPOSITORY and GITHUB_TOKEN (or BUILDWISE_GITHUB_TOKEN). Use --dry-run to preview.");
    return 2;
  }
  const base = str(args.flags.base) || process.env.GITHUB_REF_NAME || run("git", ["rev-parse", "--abbrev-ref", "HEAD"], root).trim();

  let failures = 0;
  for (const { dep, plan } of targets) {
    const label = `${dep.name} ${dep.version} -> ${plan.toVersion}`;
    let changed: string[] = [];
    try {
      const followUps = applyLocalFix(root, dep, plan.toVersion);
      changed = gitChangedFiles(root);
      if (changed.length === 0) throw new Error(`no files changed${followUps.length ? `: ${followUps.join("; ")}` : ""}`);

      // Verify the upgrade actually landed before proposing it.
      const after = await collectDependencies(findManifests(root), async (p) => readFileSync(join(root, p), "utf8"));
      const now = after.find((d) => displayName(d) === dep.name);
      if (now && isConcreteVersion(now.version) && compareVersions(now.version, plan.toVersion) < 0) {
        throw new Error(`after the update ${dep.name} resolves to ${now.version}, below ${plan.toVersion}; a constraint is blocking the fix`);
      }

      const changes = changed.map((path) => ({ path, content: readFileSync(join(root, path), "utf8") }));
      const body = renderImpactAnalysis({
        repoFullName: repoSlug || "local",
        ecosystem: dep.ecosystem === "Gradle" ? "Maven" : dep.ecosystem,
        packageName: dep.name,
        scope: dep.scope,
        plan,
        filesChanged: changed,
        method: "ci",
        trigger: auto ? "auto" : "manual",
        requestedBy: process.env.GITHUB_ACTOR,
        followUps,
      });
      const title = fixTitle(dep.name, dep.version, plan.toVersion);
      const branch = fixBranchName(dep.ecosystem, dep.name, plan.toVersion);

      if (dryRun) {
        console.log(`\n=== [dry run] ${label}\nbranch: ${branch}\nfiles: ${changed.join(", ")}\n\n${title}\n\n${body}\n`);
        console.log(run("git", ["diff", "--stat"], root));
      } else {
        const [owner, repo] = repoSlug!.split("/");
        const pr = await openPullRequest({
          owner, repo, token: token!, base, branch, title, body, changes, labels: ["security", "dependencies"],
        });
        console.log(`${pr.existing ? "Already open" : "Opened"}: ${label} ${pr.url}`);
        if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${label}: ${pr.url}\n`);
      }
    } catch (err) {
      failures++;
      console.error(`Could not fix ${label}: ${err instanceof Error ? err.message : err}`);
    } finally {
      if (changed.length || gitChangedFiles(root).length) restore(root, gitChangedFiles(root));
    }
  }
  if (targets.length === 0) console.log("No fixable vulnerabilities selected.");
  return failures ? 1 : 0;
}

// ------------------------------------------------------------------ main

async function main() {
  // ci-phase passes everything after `--` to the wrapped command untouched
  if (process.argv[2] === "ci-phase") process.exit(cmdCiPhase(process.argv.slice(3)));
  const args = parseArgs(process.argv.slice(2));
  includeSamples = args.flags["include-samples"] === true || process.env.BUILDWISE_INCLUDE_SAMPLES === "true";
  if (args.command === "scan") process.exit(await cmdScan(args));
  if (args.command === "fix") process.exit(await cmdFix(args));
  if (args.command === "ci-start") process.exit(cmdCiStart());
  if (args.command === "ci-report") process.exit(await cmdCiReport(args.flags));
  if (args.command === "version" || args.flags.version === true) {
    console.log(VERSION);
    process.exit(0);
  }
  console.log(HELP);
  process.exit(args.command === "help" || args.flags.help === true ? 0 : 2);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
