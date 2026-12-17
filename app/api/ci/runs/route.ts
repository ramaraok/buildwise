import { NextRequest, NextResponse } from "next/server";
import { ciTokenAuthorized } from "@/lib/ci/auth";
import { upsertCiRuns } from "@/lib/ci/store";
import { CiRunInput } from "@/lib/ci/types";

export const dynamic = "force-dynamic";

const MAX_RUNS = 500;
const ID = /^[\w.\-/:@#+ ]{1,200}$/;

/**
 * POST /api/ci/runs — ingest CI runs from any CI system (Jenkins, GitLab CI, CircleCI,
 * Buildkite, Azure Pipelines, Bitbucket, ...). Authenticated with BUILDWISE_API_TOKEN.
 * `buildwise ci-report` sends this from inside a CI job; a run may be sent job by job.
 *
 * Body: { organization, runs: [{ provider, externalId, repository, workflow, event?, branch?,
 *         commitSha?, attempt?, conclusion?, startedAt, completedAt?, cacheConfigured?,
 *         jobs: [{ name, attempt?, runner?, startedAt?, completedAt?, durationSec?,
 *                  steps?: [{ name, durationSec, category? }] }] }] }
 */
export async function POST(req: NextRequest) {
  if (!process.env.BUILDWISE_API_TOKEN) {
    return NextResponse.json({ error: "CI ingestion is disabled: BUILDWISE_API_TOKEN is not set" }, { status: 503 });
  }
  if (!ciTokenAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { organization?: unknown; runs?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const org = typeof body.organization === "string" ? body.organization.trim() : "";
  if (!org || !ID.test(org)) return NextResponse.json({ error: "organization is required" }, { status: 400 });
  if (!Array.isArray(body.runs) || body.runs.length === 0 || body.runs.length > MAX_RUNS) {
    return NextResponse.json({ error: `runs must be an array of 1-${MAX_RUNS} runs` }, { status: 400 });
  }

  const errors: string[] = [];
  const runs: CiRunInput[] = [];
  body.runs.forEach((r: Partial<CiRunInput>, i: number) => {
    const missing = (["provider", "externalId", "repository", "workflow", "startedAt"] as const).filter(
      (k) => typeof r?.[k] !== "string" || !(r[k] as string).trim()
    );
    if (missing.length) return errors.push(`runs[${i}]: missing ${missing.join(", ")}`);
    if (!ID.test(r.provider!) || !ID.test(r.externalId!) || !ID.test(r.repository!)) {
      return errors.push(`runs[${i}]: provider, externalId and repository may only contain letters, digits and . - / : @ # + _`);
    }
    if (Number.isNaN(Date.parse(r.startedAt!))) return errors.push(`runs[${i}]: startedAt is not a date`);
    if (!Array.isArray(r.jobs)) return errors.push(`runs[${i}]: jobs must be an array`);
    if (r.provider === "github-actions") return errors.push(`runs[${i}]: github-actions runs are pulled with POST /api/ci/sync`);
    runs.push({
      ...(r as CiRunInput),
      provider: r.provider!.toLowerCase(),
      jobs: r.jobs.slice(0, 200).map((j) => ({
        name: String(j?.name || "job").slice(0, 200),
        attempt: Number(j?.attempt) || 1,
        runner: String(j?.runner || "self-hosted").slice(0, 100),
        cores: Number(j?.cores) || undefined,
        startedAt: j?.startedAt,
        completedAt: j?.completedAt,
        durationSec: Number(j?.durationSec) || 0,
        conclusion: j?.conclusion,
        steps: Array.isArray(j?.steps)
          ? j.steps.slice(0, 200).map((s) => ({ name: String(s?.name || "step").slice(0, 200), durationSec: Number(s?.durationSec) || 0, category: s?.category }))
          : [],
      })),
    });
  });
  if (errors.length) return NextResponse.json({ error: "Invalid runs", details: errors.slice(0, 20) }, { status: 400 });

  try {
    const stored = await upsertCiRuns(org, runs);
    return NextResponse.json({ stored });
  } catch (err) {
    if (err instanceof Error && err.message.includes("another organization")) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error("POST /api/ci/runs error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
