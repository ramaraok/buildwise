import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgAccess } from "@/lib/org-access";
import { requireGitHubToken } from "@/lib/api-auth";
import { fetchGitHubActionsRuns } from "@/lib/ci/providers/github-actions";
import { storedAttempts, upsertCiRuns } from "@/lib/ci/store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/ci/sync { org, token?, days? }
 * Pull GitHub Actions run history for the org's scanned repositories.
 * Credentials resolve like the scan: explicit token, GitHub App, then the user's sign-in.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const org = typeof body.org === "string" ? body.org.trim() : "";
    if (!org) return NextResponse.json({ error: "org is required" }, { status: 400 });
    const days = Math.min(90, Math.max(1, parseInt(body.days, 10) || 30));

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;
    const gh = await requireGitHubToken(org, typeof body.token === "string" ? body.token.trim() || null : null);
    if ("response" in gh) return gh.response;

    const repos = await prisma.repository.findMany({ where: { organizationName: org }, select: { fullName: true } });
    if (repos.length === 0) {
      return NextResponse.json({ error: "No repositories for this organization yet; run the scan first" }, { status: 404 });
    }

    const since = new Date(Date.now() - days * 86_400_000);
    const maxRunsPerRepo = Math.max(1, parseInt(process.env.BUILDWISE_CI_MAX_RUNS_PER_REPO || "", 10) || 300);
    const result = await fetchGitHubActionsRuns(
      repos.map((r) => r.fullName),
      gh.auth.token,
      { days, maxRunsPerRepo, known: await storedAttempts("github-actions", org, since) }
    );
    const stored = await upsertCiRuns(org, result.runs);

    return NextResponse.json({
      provider: "github-actions",
      tokenSource: gh.auth.source,
      days,
      reposScanned: repos.length,
      reposWithRuns: result.repos,
      newOrUpdatedRuns: stored,
      apiCalls: result.apiCalls,
      skippedRepos: result.skippedRepos,
      truncatedRepos: result.truncatedRepos,
    });
  } catch (err) {
    console.error("POST /api/ci/sync error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
