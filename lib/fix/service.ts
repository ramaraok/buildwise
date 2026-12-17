import { prisma } from "@/lib/prisma";
import { getFileContent } from "@/lib/github";
import { buildApiFix } from "./api-fix";
import { dispatchFixWorkflow, hasBuildwiseWorkflow, openPullRequest } from "./github-pr";
import { fixTitle, renderImpactAnalysis } from "./impact";
import { FixCve, fixBranchName, planFix } from "./plan";

/** Workflow file a repo installs to let BuildWise run fixes with the real package manager. */
export const WORKFLOW_FILE = process.env.BUILDWISE_WORKFLOW_FILE || "buildwise.yml";
export const MAX_REPOS_PER_REQUEST = 10;

export type FixMode = "api" | "ci";

export interface FixTarget {
  org: string;
  ecosystem: string;
  groupId: string;
  artifactId: string;
  /** Limit to these repositories (full names); default all repos using the package. */
  repos?: string[];
}

export interface RepoFixPreview {
  repo: string;
  repositoryId: string;
  fromVersion: string;
  toVersion: string | null;
  /** How the fix would be produced, or "none" when it cannot be. */
  mode: FixMode | "none";
  reason?: string;
  bump: string;
  breakingRisk: string;
  fixedCves: string[];
  unfixedCves: string[];
  filesChanged: string[];
  branch?: string;
  title?: string;
  body?: string;
}

export function displayPackageName(ecosystem: string, groupId: string, artifactId: string): string {
  if (ecosystem === "Go") return `${groupId}/${artifactId}`;
  if (ecosystem === "PyPI") return artifactId;
  return `${groupId}:${artifactId}`;
}

async function loadUsages(t: FixTarget) {
  return prisma.dependency.findMany({
    where: {
      groupId: t.groupId,
      artifactId: t.artifactId,
      ecosystem: t.ecosystem,
      repository: { organizationName: t.org },
    },
    include: { cves: true, repository: true },
  });
}

/**
 * Work out, for every repo that uses the package, what the fix PR would contain.
 * Nothing is written to GitHub. Fixes run in CI when the repo has the BuildWise
 * workflow (the package manager updates lockfiles properly); otherwise they are
 * made by editing manifests through the API.
 */
export async function previewFixes(
  t: FixTarget,
  token: string,
  opts: { requestedBy?: string; withContent?: boolean } = {}
): Promise<{ previews: RepoFixPreview[]; changes: Map<string, { path: string; content: string }[]> }> {
  const usages = await loadUsages(t);
  const selected = t.repos?.length ? usages.filter((u) => t.repos!.includes(u.repository.fullName)) : usages;
  const packageName = displayPackageName(t.ecosystem, t.groupId, t.artifactId);
  const previews: RepoFixPreview[] = [];
  const changes = new Map<string, { path: string; content: string }[]>();

  for (const dep of selected.slice(0, MAX_REPOS_PER_REQUEST)) {
    const repo = dep.repository;
    const [owner, name] = repo.fullName.split("/");
    const cves: FixCve[] = dep.cves.map((c) => ({
      cveId: c.cveId,
      severity: c.severity,
      title: c.title,
      fixedVersion: c.fixedVersion,
      reachability: c.reachability,
      reachabilityTrace: c.reachabilityTrace,
    }));
    const plan = planFix(dep.version, cves);
    const base: RepoFixPreview = {
      repo: repo.fullName,
      repositoryId: repo.id,
      fromVersion: dep.version,
      toVersion: plan.toVersion,
      mode: "none",
      bump: plan.bump,
      breakingRisk: plan.breakingRisk,
      fixedCves: plan.fixed.map((c) => c.cveId),
      unfixedCves: plan.unfixed.map((c) => c.cveId),
      filesChanged: [],
    };

    if (!plan.toVersion) {
      previews.push({ ...base, reason: cves.length ? "No fixed version has been released yet" : "No known vulnerabilities" });
      continue;
    }
    const toVersion = plan.toVersion;
    base.branch = fixBranchName(t.ecosystem, packageName, toVersion);
    base.title = fixTitle(packageName, dep.version, toVersion);

    try {
      if (await hasBuildwiseWorkflow(owner, name, token, WORKFLOW_FILE)) {
        previews.push({ ...base, mode: "ci", filesChanged: dep.manifestFiles, reason: "Runs in the repo's BuildWise workflow" });
        continue;
      }

      const api = await buildApiFix({
        ecosystem: t.ecosystem,
        groupId: t.groupId,
        artifactId: t.artifactId,
        fromVersion: dep.version,
        toVersion,
        files: dep.manifestFiles,
        read: (path) => getFileContent(owner, name, path, token),
      });
      if (api.blocker) {
        previews.push({ ...base, reason: api.blocker });
        continue;
      }

      const otherRepos = usages
        .filter((u) => u.repository.fullName !== repo.fullName)
        .map((u) => ({ fullName: u.repository.fullName, version: u.version }));
      const body = renderImpactAnalysis({
        repoFullName: repo.fullName,
        ecosystem: t.ecosystem === "Gradle" ? "Maven" : t.ecosystem,
        packageName,
        scope: dep.scope || "compile",
        plan: { ...plan, toVersion },
        filesChanged: api.changes.map((c) => c.path),
        method: "api",
        trigger: "manual",
        requestedBy: opts.requestedBy,
        otherRepos,
        followUps: api.followUps,
      });
      if (opts.withContent) changes.set(repo.fullName, api.changes);
      previews.push({ ...base, mode: "api", filesChanged: api.changes.map((c) => c.path), body });
    } catch (err) {
      previews.push({ ...base, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { previews, changes };
}

export interface FixOutcome {
  repo: string;
  status: "opened" | "existing" | "dispatched" | "skipped" | "failed";
  url?: string;
  message?: string;
}

/** Open the PRs (or dispatch the CI fixes) for a person-triggered fix request. */
export async function executeFixes(
  t: FixTarget,
  token: string,
  opts: { requestedBy?: string; userId?: string }
): Promise<FixOutcome[]> {
  const { previews, changes } = await previewFixes(t, token, { ...opts, withContent: true });
  const usages = await prisma.repository.findMany({
    where: { fullName: { in: previews.map((p) => p.repo) } },
    select: { fullName: true, defaultBranch: true },
  });
  const branchOf = new Map(usages.map((u) => [u.fullName, u.defaultBranch || "main"]));
  const packageName = displayPackageName(t.ecosystem, t.groupId, t.artifactId);
  const outcomes: FixOutcome[] = [];

  for (const p of previews) {
    const [owner, repo] = p.repo.split("/");
    const record = {
      repositoryId: p.repositoryId,
      ecosystem: t.ecosystem,
      packageName,
      fromVersion: p.fromVersion,
      toVersion: p.toVersion || "",
      mode: p.mode === "none" ? "api" : p.mode,
      trigger: "manual",
      branch: p.branch,
      createdBy: opts.userId,
    };

    if (p.mode === "none" || !p.toVersion) {
      outcomes.push({ repo: p.repo, status: "skipped", message: p.reason });
      continue;
    }

    try {
      if (p.mode === "ci") {
        await dispatchFixWorkflow({
          owner, repo, token, workflowFile: WORKFLOW_FILE, ref: branchOf.get(p.repo)!,
          ecosystem: t.ecosystem, packageName, version: p.toVersion,
        });
        await prisma.fixRequest.create({ data: { ...record, status: "dispatched" } });
        outcomes.push({ repo: p.repo, status: "dispatched", message: "The repo's BuildWise workflow will open the PR" });
      } else {
        const pr = await openPullRequest({
          owner, repo, token,
          base: branchOf.get(p.repo)!,
          branch: p.branch!,
          title: p.title!,
          body: p.body!,
          changes: changes.get(p.repo) || [],
          labels: ["security", "dependencies"],
        });
        await prisma.fixRequest.create({ data: { ...record, status: "opened", prUrl: pr.url } });
        outcomes.push({ repo: p.repo, status: pr.existing ? "existing" : "opened", url: pr.url });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await prisma.fixRequest.create({ data: { ...record, status: "failed", error: message } });
      outcomes.push({ repo: p.repo, status: "failed", message });
    }
  }
  return outcomes;
}
