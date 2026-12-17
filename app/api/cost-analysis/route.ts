import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hasManifestKind } from "@/lib/manifests";
import { requireOrgAccess } from "@/lib/org-access";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const org = req.nextUrl.searchParams.get("org");
    const avgBuildDuration = parseFloat(req.nextUrl.searchParams.get("duration") || "10");
    const buildsPerDay = parseInt(req.nextUrl.searchParams.get("builds") || "50");
    const costPerMinute = parseFloat(req.nextUrl.searchParams.get("cost") || "0.003");

    if (!org) {
      return NextResponse.json({ error: "org parameter required" }, { status: 400 });
    }

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;

    const repos = await prisma.repository.findMany({
      where: { organizationName: org },
      include: {
        _count: { select: { dependencies: true } },
      },
    });

    const javaRepos = repos.filter((r) => hasManifestKind(r.manifestType, "maven", "gradle")).length;
    const goRepos = repos.filter((r) => hasManifestKind(r.manifestType, "go")).length;
    const pythonRepos = repos.filter((r) => hasManifestKind(r.manifestType, "python")).length;
    const totalRepos = repos.length;

    // Find shared dependencies (same groupId:artifactId across multiple repos)
    const depGroups = await prisma.dependency.groupBy({
      by: ["groupId", "artifactId"],
      where: {
        repository: { organizationName: org },
      },
      _count: { repositoryId: true },
    });

    const sharedDeps = depGroups.filter((d) => d._count.repositoryId > 1);
    const totalDependencies = await prisma.dependency.count({
      where: { repository: { organizationName: org } },
    });

    // Calculate redundant builds
    // For each shared dependency: (repo_count - 1) redundant builds
    const redundantBuildsPerDay = sharedDeps.reduce(
      (sum, dep) => sum + (dep._count.repositoryId - 1),
      0
    );

    const redundancyPercentage =
      buildsPerDay > 0 ? (redundantBuildsPerDay / buildsPerDay) * 100 : 0;

    const wastedMinutesPerDay = redundantBuildsPerDay * avgBuildDuration;
    const dailyWaste = wastedMinutesPerDay * costPerMinute;
    const monthlyWaste = dailyWaste * 22;
    const annualWaste = monthlyWaste * 12;

    // Top redundant dependencies
    const topRedundant = sharedDeps
      .sort((a, b) => b._count.repositoryId - a._count.repositoryId)
      .slice(0, 10)
      .map((dep) => ({
        groupId: dep.groupId,
        artifactId: dep.artifactId,
        repoCount: dep._count.repositoryId,
        redundantBuilds: (dep._count.repositoryId - 1) * buildsPerDay,
        monthlyWaste:
          (dep._count.repositoryId - 1) * buildsPerDay * avgBuildDuration * costPerMinute * 22,
      }));

    return NextResponse.json({
      totalRepos,
      javaRepos,
      goRepos,
      pythonRepos,
      totalDependencies,
      sharedDependencies: sharedDeps.length,
      redundantBuildsPerDay,
      redundancyPercentage: Math.round(redundancyPercentage * 10) / 10,
      avgBuildDuration,
      buildsPerDay,
      costPerMinute,
      wastedMinutesPerDay,
      dailyWaste,
      monthlyWaste,
      annualWaste,
      savings50: annualWaste * 0.5,
      savings70: annualWaste * 0.7,
      topRedundant,
    });
  } catch (err) {
    console.error("GET /api/cost-analysis error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
