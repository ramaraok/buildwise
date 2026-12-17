import { classifyStep } from "./classify";
import { CiJob, CiRunRecord } from "./types";

/**
 * Measured CI cost and waste, computed from stored runs of any CI provider.
 * Everything here is derived from recorded run/job/step timings; the only
 * assumptions are the per-minute rates and the cache effectiveness, both configurable.
 */

export interface RateTable {
  /** GitHub-hosted standard (2-core) runners, USD per minute */
  linux: number;
  windows: number;
  macos: number;
  /** Self-hosted runners and every CI system other than GitHub-hosted runners */
  selfHosted: number;
}

// GitHub list prices for 2-core hosted runners after the January 2026 price change.
// Verify against https://docs.github.com/en/billing/reference/actions-runner-pricing
// and override with BUILDWISE_CI_RATES='{"linux":0.006,"windows":0.010,"macos":0.062}'.
export const DEFAULT_RATES: RateTable = { linux: 0.006, windows: 0.01, macos: 0.062, selfHosted: 0.003 };

export function loadRates(overrides: Partial<RateTable> = {}): RateTable {
  let env: Partial<RateTable> = {};
  try {
    if (process.env.BUILDWISE_CI_RATES) env = JSON.parse(process.env.BUILDWISE_CI_RATES);
  } catch {
    console.warn("BUILDWISE_CI_RATES is not valid JSON; using default rates");
  }
  const selfHostedEnv = parseFloat(process.env.BUILDWISE_CI_SELF_HOSTED_RATE || "");
  const rates = { ...DEFAULT_RATES, ...env };
  if (!Number.isNaN(selfHostedEnv)) rates.selfHosted = selfHostedEnv;
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) rates[k as keyof RateTable] = v;
  }
  return rates;
}

export interface RepoContext {
  isPrivate: boolean | null;
  defaultBranch: string | null;
}

export interface AnalyzeOptions {
  rates: RateTable;
  windowDays: number;
  repos: Map<string, RepoContext>;
  /** Share of dependency time a warm cache removes (an assumption; default 0.5) */
  cacheEffectiveness?: number;
}

export interface Amount {
  /** Runs affected (per 30 days for waste and providers, so may be fractional) */
  runs: number;
  minutes: number;
  cost: number;
}

export type WasteKind = "duplicate" | "retry" | "superseded";

export interface Recommendation {
  kind: WasteKind | "no-cache";
  provider: string;
  repository: string;
  workflow: string;
  minutesPerMonth: number;
  costPerMonth: number;
  detail: string;
  fix: string;
}

export interface RepoCiSummary {
  repository: string;
  providers: string[];
  runs: number;
  minutesPerMonth: number;
  costPerMonth: number;
  wasteMinutesPerMonth: number;
  dependencyMinutesPerMonth: number;
  cacheConfigured: boolean | null;
  avgRunMinutes: number;
}

export interface MeasuredCi {
  windowDays: number;
  from: string;
  to: string;
  runs: number;
  jobs: number;
  providers: Array<{ provider: string } & Amount>;
  /** Normalized to a 30-day month */
  minutesPerMonth: number;
  costPerMonth: number;
  avgRunMinutes: number;
  runsPerWorkingDay: number;
  costPerMinute: number;
  failureRate: number;
  waste: Record<WasteKind, Amount>;
  wasteMinutesPerMonth: number;
  wasteCostPerMonth: number;
  dependencyMinutesPerMonth: number;
  dependencyCostPerMonth: number;
  uncachedDependencyMinutesPerMonth: number;
  cacheSavingsPerMonth: number;
  cacheEffectiveness: number;
  repos: RepoCiSummary[];
  recommendations: Recommendation[];
  rates: RateTable;
}

const isGitHubHosted = (provider: string, runner: string) =>
  provider === "github-actions" && (runner === "linux" || runner === "windows" || runner === "macos");

/** USD per minute for one job */
export function jobRate(provider: string, job: CiJob, repo: RepoContext | undefined, rates: RateTable): number {
  if (!isGitHubHosted(provider, job.runner)) return rates.selfHosted;
  const base = rates[job.runner as "linux" | "windows" | "macos"];
  const larger = job.cores && job.cores > 2;
  // Standard GitHub-hosted runners are free for public repositories; larger runners are not.
  if (!larger && repo?.isPrivate === false) return 0;
  return larger ? base * (job.cores! / 2) : base;
}

/** Billed minutes for one job: GitHub rounds each job up to a whole minute. */
export function jobMinutes(provider: string, job: CiJob): number {
  if (job.durationSec <= 0) return 0;
  return provider === "github-actions" ? Math.ceil(job.durationSec / 60) : job.durationSec / 60;
}

const COMMON_DEFAULT_BRANCHES = new Set(["main", "master", "trunk", "develop"]);

const DUPLICATE_EVENTS = new Set(["push", "pull_request", "pull_request_target", "merge_request_event", "merge_request", "pr"]);

function blank(): Amount {
  return { runs: 0, minutes: 0, cost: 0 };
}

export function analyzeCiRuns(runs: CiRunRecord[], opts: AnalyzeOptions): MeasuredCi | null {
  if (runs.length === 0) return null;
  const { rates } = opts;
  const scale = 30 / Math.max(1, opts.windowDays);
  const cacheEffectiveness = opts.cacheEffectiveness ?? 0.5;

  // Per-run billed minutes and cost
  interface RunCost {
    run: CiRunRecord;
    minutes: number;
    cost: number;
    latestMinutes: number;
    latestCost: number;
    depMinutes: number;
    depCost: number;
  }
  const costs: RunCost[] = runs.map((run) => {
    const repo = opts.repos.get(run.repository);
    let minutes = 0, cost = 0, latestMinutes = 0, latestCost = 0, depMinutes = 0, depCost = 0;
    for (const job of run.jobs) {
      const m = jobMinutes(run.provider, job);
      const rate = jobRate(run.provider, job, repo, rates);
      minutes += m;
      cost += m * rate;
      if (job.attempt >= run.attempt) {
        latestMinutes += m;
        latestCost += m * rate;
      }
      const depSec = job.steps
        .filter((s) => (s.category ?? classifyStep(s.name)) === "dependencies")
        .reduce((a, s) => a + s.durationSec, 0);
      depMinutes += depSec / 60;
      depCost += (depSec / 60) * rate;
    }
    return { run, minutes, cost, latestMinutes, latestCost, depMinutes, depCost };
  });

  const waste: Record<WasteKind, Amount> = { duplicate: blank(), retry: blank(), superseded: blank() };
  const recs = new Map<string, Recommendation>();
  const repoWaste = new Map<string, number>();
  const addWaste = (kind: WasteKind, rc: RunCost, minutes: number, cost: number) => {
    if (minutes <= 0) return;
    waste[kind].runs++;
    waste[kind].minutes += minutes;
    waste[kind].cost += cost;
    repoWaste.set(rc.run.repository, (repoWaste.get(rc.run.repository) || 0) + minutes);
    const key = `${kind}|${rc.run.provider}|${rc.run.repository}|${rc.run.workflow}`;
    const rec = recs.get(key) || {
      kind,
      provider: rc.run.provider,
      repository: rc.run.repository,
      workflow: rc.run.workflow,
      minutesPerMonth: 0,
      costPerMonth: 0,
      ...FIXES[kind](rc.run.provider),
    };
    rec.minutesPerMonth += minutes * scale;
    rec.costPerMonth += cost * scale;
    recs.set(key, rec);
  };

  // 1. Retries: jobs from earlier attempts of the same run
  for (const rc of costs) {
    if (rc.run.attempt > 1) addWaste("retry", rc, rc.minutes - rc.latestMinutes, rc.cost - rc.latestCost);
  }

  // 2. Duplicates: the same commit built more than once by the same workflow
  //    (typically once for the push and again for the pull request)
  const byCommit = new Map<string, RunCost[]>();
  for (const rc of costs) {
    const { run } = rc;
    if (!run.commitSha || !DUPLICATE_EVENTS.has(run.event || "")) continue;
    const key = `${run.provider}|${run.repository}|${run.workflow}|${run.commitSha}`;
    byCommit.set(key, [...(byCommit.get(key) || []), rc]);
  }
  for (const group of Array.from(byCommit.values())) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.run.startedAt.getTime() - b.run.startedAt.getTime());
    for (const rc of group.slice(1)) addWaste("duplicate", rc, rc.latestMinutes, rc.latestCost);
  }

  // 3. Superseded: a run on a feature branch kept going after a newer commit
  //    started a run of the same workflow; the time after that point was wasted.
  const byBranch = new Map<string, RunCost[]>();
  for (const rc of costs) {
    const { run } = rc;
    // Repos not scanned from GitHub (other CI systems) have no known default branch.
    const def = opts.repos.get(run.repository)?.defaultBranch;
    const isDefault = def ? run.branch === def : COMMON_DEFAULT_BRANCHES.has(run.branch || "");
    if (!run.branch || isDefault || !run.completedAt) continue;
    const key = `${run.provider}|${run.repository}|${run.workflow}|${run.branch}`;
    byBranch.set(key, [...(byBranch.get(key) || []), rc]);
  }
  for (const group of Array.from(byBranch.values())) {
    group.sort((a, b) => a.run.startedAt.getTime() - b.run.startedAt.getTime());
    for (let i = 0; i < group.length - 1; i++) {
      const cur = group[i].run;
      if (cur.conclusion === "cancelled") continue;
      const newer = group.slice(i + 1).find(
        (g) => g.run.commitSha !== cur.commitSha && g.run.startedAt < cur.completedAt!
      );
      if (!newer) continue;
      const total = cur.completedAt!.getTime() - cur.startedAt.getTime();
      const after = cur.completedAt!.getTime() - newer.run.startedAt.getTime();
      const share = total > 0 ? Math.min(1, Math.max(0, after / total)) : 0;
      addWaste("superseded", group[i], group[i].latestMinutes * share, group[i].latestCost * share);
    }
  }

  // Providers
  const providerMap = new Map<string, Amount>();
  for (const rc of costs) {
    const p = providerMap.get(rc.run.provider) || blank();
    p.runs++;
    p.minutes += rc.minutes;
    p.cost += rc.cost;
    providerMap.set(rc.run.provider, p);
  }

  // Per repository, plus missing-cache recommendations
  const repoMap = new Map<string, RunCost[]>();
  for (const rc of costs) repoMap.set(rc.run.repository, [...(repoMap.get(rc.run.repository) || []), rc]);
  let uncachedDepMinutes = 0, uncachedDepCost = 0;
  const repos: RepoCiSummary[] = Array.from(repoMap.entries()).map(([repository, list]) => {
    const minutes = list.reduce((a, r) => a + r.minutes, 0);
    const depMinutes = list.reduce((a, r) => a + r.depMinutes, 0);
    const known = list.map((r) => r.run.cacheConfigured).filter((c): c is boolean => c !== null);
    const cacheConfigured = known.length === 0 ? null : known.every(Boolean);

    const uncachedByWorkflow = new Map<string, RunCost[]>();
    for (const rc of list) {
      if (rc.run.cacheConfigured !== false || rc.depMinutes <= 0) continue;
      uncachedByWorkflow.set(rc.run.workflow, [...(uncachedByWorkflow.get(rc.run.workflow) || []), rc]);
    }
    for (const [workflow, wl] of Array.from(uncachedByWorkflow.entries())) {
      const m = wl.reduce((a, r) => a + r.depMinutes, 0);
      const c = wl.reduce((a, r) => a + r.depCost, 0);
      uncachedDepMinutes += m;
      uncachedDepCost += c;
      recs.set(`no-cache|${repository}|${workflow}`, {
        kind: "no-cache",
        provider: wl[0].run.provider,
        repository,
        workflow,
        minutesPerMonth: m * cacheEffectiveness * scale,
        costPerMonth: c * cacheEffectiveness * scale,
        ...FIXES["no-cache"](wl[0].run.provider),
      });
    }

    return {
      repository,
      providers: Array.from(new Set(list.map((r) => r.run.provider))),
      runs: list.length,
      minutesPerMonth: minutes * scale,
      costPerMonth: list.reduce((a, r) => a + r.cost, 0) * scale,
      wasteMinutesPerMonth: (repoWaste.get(repository) || 0) * scale,
      dependencyMinutesPerMonth: depMinutes * scale,
      cacheConfigured,
      avgRunMinutes: minutes / list.length,
    };
  });
  repos.sort((a, b) => b.costPerMonth - a.costPerMonth || b.minutesPerMonth - a.minutesPerMonth);

  const totalMinutes = costs.reduce((a, r) => a + r.minutes, 0);
  const totalCost = costs.reduce((a, r) => a + r.cost, 0);
  const depMinutes = costs.reduce((a, r) => a + r.depMinutes, 0);
  const depCost = costs.reduce((a, r) => a + r.depCost, 0);
  const wasteMinutes = waste.duplicate.minutes + waste.retry.minutes + waste.superseded.minutes;
  const wasteCost = waste.duplicate.cost + waste.retry.cost + waste.superseded.cost;
  const finished = runs.filter((r) => r.conclusion && r.conclusion !== "cancelled" && r.conclusion !== "skipped");
  const failed = finished.filter((r) => r.conclusion === "failure" || r.conclusion === "failed");
  const times = runs.map((r) => r.startedAt.getTime());

  return {
    windowDays: opts.windowDays,
    from: new Date(Math.min(...times)).toISOString(),
    to: new Date(Math.max(...times)).toISOString(),
    runs: runs.length,
    jobs: runs.reduce((a, r) => a + r.jobs.length, 0),
    providers: Array.from(providerMap.entries())
      .map(([provider, a]) => ({ provider, runs: a.runs, minutes: a.minutes * scale, cost: a.cost * scale }))
      .sort((a, b) => b.minutes - a.minutes),
    minutesPerMonth: totalMinutes * scale,
    costPerMonth: totalCost * scale,
    avgRunMinutes: totalMinutes / runs.length,
    // ~21.7 working days in 30 calendar days
    runsPerWorkingDay: (runs.length * scale) / 21.7,
    costPerMinute: totalMinutes > 0 ? totalCost / totalMinutes : 0,
    failureRate: finished.length ? failed.length / finished.length : 0,
    waste: {
      duplicate: scaleAmount(waste.duplicate, scale),
      retry: scaleAmount(waste.retry, scale),
      superseded: scaleAmount(waste.superseded, scale),
    },
    wasteMinutesPerMonth: wasteMinutes * scale,
    wasteCostPerMonth: wasteCost * scale,
    dependencyMinutesPerMonth: depMinutes * scale,
    dependencyCostPerMonth: depCost * scale,
    uncachedDependencyMinutesPerMonth: uncachedDepMinutes * scale,
    cacheSavingsPerMonth: uncachedDepCost * cacheEffectiveness * scale,
    cacheEffectiveness,
    repos,
    recommendations: Array.from(recs.values())
      .filter((r) => r.minutesPerMonth > 0)
      .sort((a, b) => b.costPerMonth - a.costPerMonth || b.minutesPerMonth - a.minutesPerMonth)
      .slice(0, 25),
    rates,
  };
}

function scaleAmount(a: Amount, scale: number): Amount {
  return { runs: a.runs * scale, minutes: a.minutes * scale, cost: a.cost * scale };
}

const FIXES: Record<WasteKind | "no-cache", (provider: string) => { detail: string; fix: string }> = {
  duplicate: (p) => ({
    detail: "The same commit is built twice by this workflow (usually once for the push and once for the pull request).",
    fix:
      p === "github-actions"
        ? "Limit push builds to the default branch: `on: { push: { branches: [main] }, pull_request: {} }`."
        : p === "gitlab"
          ? "Add `workflow: rules` so branch pipelines don't run when a merge request pipeline exists."
          : "Build each commit once: run branch builds only for the default branch, and pull request builds for everything else.",
  }),
  retry: () => ({
    detail: "Jobs were re-run; the earlier attempts' minutes were spent again.",
    fix: "Find the flaky tests or steps behind the re-runs (check the failed attempts' logs) and fix or quarantine them.",
  }),
  superseded: (p) => ({
    detail: "Runs on feature branches kept going after a newer commit was pushed, so their results were already stale.",
    fix:
      p === "github-actions"
        ? "Add `concurrency: { group: ${{ github.workflow }}-${{ github.ref }}, cancel-in-progress: true }` to the workflow."
        : p === "gitlab"
          ? "Mark jobs `interruptible: true` and enable auto-cancel redundant pipelines."
          : p === "jenkins"
            ? "Add `disableConcurrentBuilds(abortPrevious: true)` to the pipeline options."
            : p === "circleci"
              ? "Enable 'Auto-cancel redundant workflows' in the project settings."
              : p === "buildkite"
                ? "Enable 'Cancel intermediate builds' for the pipeline."
                : "Cancel in-progress builds when a newer commit is pushed to the same branch.",
  }),
  "no-cache": (p) => ({
    detail: "This workflow downloads dependencies on every run without a cache. Savings assume a cache removes that share of the time.",
    fix:
      p === "github-actions"
        ? "Enable caching: `cache:` on actions/setup-node|python|java, setup-go v4+ (on by default), gradle/actions/setup-gradle, or actions/cache."
        : "Cache the package manager's download directory between builds (~/.m2, ~/.gradle, GOMODCACHE, pip/uv cache) or use a shared mirror.",
  }),
};
