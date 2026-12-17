import { prisma } from "@/lib/prisma";
import { hasManifestKind } from "@/lib/manifests";
import { analyzeCiRuns, loadRates, MeasuredCi, RepoContext } from "@/lib/ci/analyze";
import { loadCiRuns } from "@/lib/ci/store";

/**
 * Build cost for an organization, in two layers:
 *
 *  - measured: real CI minutes, cost and waste from stored CI runs (any CI system).
 *  - model:    the original dependency-redundancy estimate. Its inputs (build duration,
 *              builds per day, cost per minute) now default to the measured values when
 *              CI data exists, and can still be overridden.
 */

export interface CostParams {
  /** Model overrides; undefined = use measured value (or the default when there is no CI data) */
  duration?: number;
  builds?: number;
  cost?: number;
  /** Rate for self-hosted runners and non-GitHub CI systems */
  selfHostedRate?: number;
  days?: number;
}

export type InputBasis = "measured" | "override" | "default";

const DEFAULTS = { duration: 10, builds: 50, cost: 0.003 };

export function parseCostParams(sp: URLSearchParams): CostParams {
  const num = (k: string) => {
    const v = sp.get(k);
    if (v === null || v === "") return undefined;
    const n = parseFloat(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  return {
    duration: num("duration"),
    builds: num("builds"),
    cost: num("cost"),
    selfHostedRate: num("selfHostedRate"),
    days: Math.min(90, Math.max(1, Math.round(num("days") ?? 30))),
  };
}

export async function buildCostAnalysis(org: string, params: CostParams) {
  const days = params.days ?? 30;
  const repos = await prisma.repository.findMany({
    where: { organizationName: org },
    select: { id: true, fullName: true, manifestType: true, isPrivate: true, defaultBranch: true },
  });

  // ---- measured (CI runs from every provider)
  const runs = await loadCiRuns(org, days);
  const repoCtx = new Map<string, RepoContext>(
    repos.map((r) => [r.fullName, { isPrivate: r.isPrivate, defaultBranch: r.defaultBranch }])
  );
  const measured: MeasuredCi | null = analyzeCiRuns(runs, {
    rates: loadRates(params.selfHostedRate !== undefined ? { selfHosted: params.selfHostedRate } : {}),
    windowDays: days,
    repos: repoCtx,
    cacheEffectiveness: parseFloat(process.env.BUILDWISE_CACHE_EFFECTIVENESS || "") || undefined,
  });

  // ---- dependency sharing (from the dependency scan)
  const deps = await prisma.dependency.findMany({
    where: { repository: { organizationName: org } },
    select: { groupId: true, artifactId: true, repository: { select: { fullName: true } } },
  });
  const reposByDep = new Map<string, Set<string>>();
  for (const d of deps) {
    const key = `${d.groupId}:${d.artifactId}`;
    if (!reposByDep.has(key)) reposByDep.set(key, new Set());
    reposByDep.get(key)!.add(d.repository.fullName);
  }
  const shared = Array.from(reposByDep.entries()).filter(([, r]) => r.size > 1);
  const sharedKeys = new Set(shared.map(([k]) => k));

  // Measured dependency time that an org-wide cache or mirror could serve warm:
  // each repo's dependency minutes x the share of its dependencies used by other repos too.
  const depMinutesByRepo = new Map((measured?.repos || []).map((r) => [r.repository, r.dependencyMinutesPerMonth]));
  let orgCacheMinutesPerMonth = 0;
  if (measured) {
    const depsByRepo = new Map<string, string[]>();
    for (const d of deps) {
      const list = depsByRepo.get(d.repository.fullName) || [];
      list.push(`${d.groupId}:${d.artifactId}`);
      depsByRepo.set(d.repository.fullName, list);
    }
    for (const [repo, list] of Array.from(depsByRepo.entries())) {
      const share = list.filter((k) => sharedKeys.has(k)).length / list.length;
      orgCacheMinutesPerMonth += (depMinutesByRepo.get(repo) || 0) * share;
    }
  }

  // ---- model (the original estimate), fed by measured inputs when available
  const pick = (override: number | undefined, measuredValue: number | undefined, def: number): [number, InputBasis] =>
    override !== undefined ? [override, "override"] : measuredValue !== undefined ? [measuredValue, "measured"] : [def, "default"];
  const [avgBuildDuration, durationBasis] = pick(params.duration, measured ? round(measured.avgRunMinutes, 1) : undefined, DEFAULTS.duration);
  const [buildsPerDay, buildsBasis] = pick(params.builds, measured ? round(measured.runsPerWorkingDay, 1) : undefined, DEFAULTS.builds);
  const [costPerMinute, costBasis] = pick(params.cost, measured ? round(measured.costPerMinute, 4) : undefined, DEFAULTS.cost);

  // Each dependency shared by N repos counts as N-1 redundant builds a day, capped at the
  // number of builds that actually happen.
  const rawRedundant = shared.reduce((sum, [, r]) => sum + (r.size - 1), 0);
  const redundantBuildsPerDay = Math.min(rawRedundant, buildsPerDay);
  const redundancyPercentage = buildsPerDay > 0 ? (redundantBuildsPerDay / buildsPerDay) * 100 : 0;
  const wastedMinutesPerDay = redundantBuildsPerDay * avgBuildDuration;
  const dailyWaste = wastedMinutesPerDay * costPerMinute;
  const monthlyWaste = dailyWaste * 22;
  const annualWaste = monthlyWaste * 12;

  const topRedundant = shared
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, 10)
    .map(([key, r]) => {
      const i = key.indexOf(":");
      return {
        groupId: key.slice(0, i),
        artifactId: key.slice(i + 1),
        repoCount: r.size,
        redundantBuilds: r.size - 1,
        monthlyWaste: (r.size - 1) * avgBuildDuration * costPerMinute * 22,
        /** Measured dependency-install minutes per month in the repos that use it */
        measuredDependencyMinutes: measured
          ? Array.from(r).reduce((a, repo) => a + (depMinutesByRepo.get(repo) || 0), 0)
          : null,
      };
    });

  return {
    totalRepos: repos.length,
    javaRepos: repos.filter((r) => hasManifestKind(r.manifestType, "maven", "gradle")).length,
    goRepos: repos.filter((r) => hasManifestKind(r.manifestType, "go")).length,
    pythonRepos: repos.filter((r) => hasManifestKind(r.manifestType, "python")).length,
    totalDependencies: deps.length,
    sharedDependencies: shared.length,

    measured: measured && {
      ...measured,
      orgCacheMinutesPerMonth,
      orgCacheCostPerMonth: orgCacheMinutesPerMonth * measured.costPerMinute,
    },

    // model
    redundantBuildsPerDay,
    redundancyPercentage: round(redundancyPercentage, 1),
    avgBuildDuration,
    buildsPerDay,
    costPerMinute,
    inputBasis: { duration: durationBasis, builds: buildsBasis, cost: costBasis },
    wastedMinutesPerDay,
    dailyWaste,
    monthlyWaste,
    annualWaste,
    savings50: annualWaste * 0.5,
    savings70: annualWaste * 0.7,
    topRedundant,
  };
}

function round(n: number, digits: number) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export type CostAnalysisResult = Awaited<ReturnType<typeof buildCostAnalysis>>;
