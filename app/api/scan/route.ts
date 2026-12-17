import { NextRequest, NextResponse } from "next/server";
import { requireGitHubToken } from "@/lib/api-auth";
import { requireOrgAccess } from "@/lib/org-access";
import { prisma } from "@/lib/prisma";
import { searchRepos } from "@/lib/github";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { org } = body;
    if (!org) {
      return NextResponse.json({ error: "org is required" }, { status: 400 });
    }

    const resolved = await requireGitHubToken(org, body.token);
    if ("response" in resolved) return resolved.response;
    const token = resolved.auth.token;

    // Check cache: skip if scanned within 7 days
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const existingRepos = await prisma.repository.findMany({
      where: {
        organizationName: org,
        scannedAt: { gte: sevenDaysAgo },
      },
    });

    if (existingRepos.length > 0) {
      // Cached results came from someone's scan; only show them to people allowed to see them.
      const access = await requireOrgAccess(org);
      if ("response" in access) return access.response;
      return NextResponse.json({
        message: "Using cached results",
        repos: existingRepos,
        fromCache: true,
      });
    }

    // Search GitHub for repos
    const found = await searchRepos(org, token);

    // Upsert repositories
    const saved = [];
    for (const repo of found) {
      try {
        const saved_repo = await prisma.repository.upsert({
          where: { fullName: repo.fullName },
          update: {
            language: repo.language,
            manifestType: repo.manifestType,
            scannedAt: new Date(),
            organizationName: org,
            defaultBranch: repo.defaultBranch,
            isPrivate: repo.isPrivate,
          },
          create: {
            repoId: repo.repoId,
            name: repo.name,
            fullName: repo.fullName,
            language: repo.language,
            manifestType: repo.manifestType,
            organizationName: org,
            defaultBranch: repo.defaultBranch,
            isPrivate: repo.isPrivate,
          },
        });
        saved.push(saved_repo);
      } catch (err) {
        console.error(`Failed to save repo ${repo.fullName}:`, err);
      }
    }

    return NextResponse.json({
      message: `Scanned ${saved.length} repositories`,
      repos: saved,
      fromCache: false,
      authSource: resolved.auth.source,
    });
  } catch (err) {
    console.error("POST /api/scan error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
