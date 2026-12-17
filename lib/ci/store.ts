import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { classifyStep } from "./classify";
import { CiJob, CiRunInput, CiRunRecord, StepCategory } from "./types";

const CATEGORIES: StepCategory[] = ["dependencies", "setup", "build", "test", "other"];

const jobKey = (j: CiJob) => `${j.name}#${j.attempt}`;

function normalizeJob(j: CiJob): CiJob {
  const started = j.startedAt ? Date.parse(j.startedAt) : NaN;
  const completed = j.completedAt ? Date.parse(j.completedAt) : NaN;
  const durationSec =
    Number.isFinite(j.durationSec) && j.durationSec > 0
      ? Math.round(j.durationSec)
      : Number.isFinite(started) && Number.isFinite(completed)
        ? Math.max(0, Math.round((completed - started) / 1000))
        : 0;
  return {
    ...j,
    attempt: j.attempt || 1,
    runner: j.runner || "unknown",
    durationSec,
    steps: (j.steps || []).map((s) => ({
      name: String(s.name),
      durationSec: Math.max(0, Math.round(s.durationSec || 0)),
      category: s.category && CATEGORIES.includes(s.category) ? s.category : classifyStep(String(s.name)),
    })),
  };
}

/**
 * Store runs. Jobs are merged by (name, attempt), so CI systems that report one job
 * at a time (e.g. `buildwise ci-report` at the end of each job) build up a full run.
 */
export async function upsertCiRuns(org: string, runs: CiRunInput[]): Promise<number> {
  let stored = 0;
  for (const input of runs) {
    const existing = await prisma.ciRun.findUnique({
      where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
    });
    if (existing && existing.organizationName !== org) {
      throw new Error(`Run ${input.provider}/${input.externalId} belongs to another organization`);
    }
    const jobs = new Map<string, CiJob>();
    for (const j of (existing?.jobs as unknown as CiJob[]) || []) jobs.set(jobKey(j), j);
    for (const j of input.jobs) jobs.set(jobKey(normalizeJob(j)), normalizeJob(j));
    const allJobs = Array.from(jobs.values());

    const starts = [input.startedAt, existing?.startedAt.toISOString(), ...allJobs.map((j) => j.startedAt)]
      .filter(Boolean)
      .map((d) => Date.parse(d!))
      .filter(Number.isFinite);
    const ends = [input.completedAt, existing?.completedAt?.toISOString(), ...allJobs.map((j) => j.completedAt)]
      .filter(Boolean)
      .map((d) => Date.parse(d!))
      .filter(Number.isFinite);
    const startedAt = new Date(Math.min(...starts));
    const completedAt = ends.length ? new Date(Math.max(...ends)) : null;
    const durationSec =
      input.durationSec ?? (completedAt ? Math.max(0, Math.round((completedAt.getTime() - startedAt.getTime()) / 1000)) : 0);
    const attempt = Math.max(input.attempt || 1, existing?.attempt || 1, ...allJobs.map((j) => j.attempt));

    const data = {
      organizationName: org,
      repository: input.repository,
      workflow: input.workflow,
      event: input.event ?? existing?.event ?? null,
      branch: input.branch ?? existing?.branch ?? null,
      commitSha: input.commitSha ?? existing?.commitSha ?? null,
      attempt,
      conclusion: input.conclusion ?? existing?.conclusion ?? null,
      startedAt,
      completedAt,
      durationSec,
      cacheConfigured: input.cacheConfigured ?? existing?.cacheConfigured ?? null,
      jobs: allJobs as unknown as Prisma.InputJsonValue,
    };
    await prisma.ciRun.upsert({
      where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
      create: { provider: input.provider, externalId: input.externalId, ...data },
      update: data,
    });
    stored++;
  }
  return stored;
}

export async function loadCiRuns(org: string, days: number): Promise<CiRunRecord[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.ciRun.findMany({
    where: { organizationName: org, startedAt: { gte: since } },
    orderBy: { startedAt: "asc" },
  });
  return rows.map((r) => ({ ...r, jobs: r.jobs as unknown as CiJob[] }));
}

/** Already-stored GitHub runs (externalId -> attempt), to skip on incremental sync */
export async function storedAttempts(provider: string, org: string, since: Date): Promise<Map<string, number>> {
  const rows = await prisma.ciRun.findMany({
    where: { provider, organizationName: org, startedAt: { gte: since }, completedAt: { not: null } },
    select: { externalId: true, attempt: true },
  });
  return new Map(rows.map((r) => [r.externalId, r.attempt]));
}
