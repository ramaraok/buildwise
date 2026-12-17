import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requireGitHubToken } from "@/lib/api-auth";
import { executeFixes, MAX_REPOS_PER_REQUEST } from "@/lib/fix/service";
import { prisma } from "@/lib/prisma";
import { requireOrgAccess } from "@/lib/org-access";

export const maxDuration = 300;

/**
 * Open fix PRs for one package. Always triggered by a signed-in person: the
 * caller must list the repositories explicitly (no "fix everything" call).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { org, ecosystem, groupId, artifactId, repos, token } = body;
    if (!org || !ecosystem || !groupId || !artifactId) {
      return NextResponse.json({ error: "org, ecosystem, groupId and artifactId are required" }, { status: 400 });
    }
    if (!Array.isArray(repos) || repos.length === 0) {
      return NextResponse.json({ error: "Choose at least one repository to fix" }, { status: 400 });
    }
    if (repos.length > MAX_REPOS_PER_REQUEST) {
      return NextResponse.json({ error: `At most ${MAX_REPOS_PER_REQUEST} repositories per request` }, { status: 400 });
    }

    const resolved = await requireGitHubToken(org, token);
    if ("response" in resolved) return resolved.response;

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;
    const session = await getServerSession(authOptions);

    const outcomes = await executeFixes(
      { org, ecosystem, groupId, artifactId, repos },
      resolved.auth.token,
      { requestedBy: session?.user?.name || undefined, userId: resolved.userId }
    );
    return NextResponse.json({ outcomes, authSource: resolved.auth.source });
  } catch (err) {
    console.error("POST /api/fixes error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** Fix history for an org (most recent first). */
export async function GET(req: NextRequest) {
  const org = req.nextUrl.searchParams.get("org");
  if (!org) return NextResponse.json({ error: "org parameter required" }, { status: 400 });
  const access = await requireOrgAccess(org);
  if ("response" in access) return access.response;

  const fixes = await prisma.fixRequest.findMany({
    where: { repository: { organizationName: org } },
    include: { repository: { select: { fullName: true } } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return NextResponse.json({ fixes });
}
