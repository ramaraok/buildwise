import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hasManifestKind } from "@/lib/manifests";
import { calculateRiskScore } from "@/lib/security";
import { requireOrgAccess } from "@/lib/org-access";

export async function GET(
  req: NextRequest,
  { params }: { params: { orgName: string } }
) {
  try {
    const org = params.orgName;

    const access = await requireOrgAccess(org, { allowAnonymous: true });
    if ("response" in access) return access.response;
    const avgBuildDuration = parseFloat(req.nextUrl.searchParams.get("duration") || "10");
    const buildsPerDay = parseInt(req.nextUrl.searchParams.get("builds") || "50");
    const costPerMinute = parseFloat(req.nextUrl.searchParams.get("cost") || "0.003");

    const repos = await prisma.repository.findMany({
      where: { organizationName: org },
      include: { _count: { select: { dependencies: true } } },
    });

    const repoIds = repos.map((r) => r.id);
    const javaRepos = repos.filter((r) => hasManifestKind(r.manifestType, "maven", "gradle")).length;
    const goRepos = repos.filter((r) => hasManifestKind(r.manifestType, "go")).length;
    const pythonRepos = repos.filter((r) => hasManifestKind(r.manifestType, "python")).length;

    const depIds: string[] = [];
    if (repoIds.length > 0) {
      const deps = await prisma.dependency.findMany({
        where: { repositoryId: { in: repoIds } },
        select: { id: true },
      });
      depIds.push(...deps.map((d) => d.id));
    }

    // Cost analysis
    const depGroups = repoIds.length > 0
      ? await prisma.dependency.groupBy({
          by: ["groupId", "artifactId"],
          where: { repository: { organizationName: org } },
          _count: { repositoryId: true },
        })
      : [];

    const sharedDeps = depGroups.filter((d) => d._count.repositoryId > 1);
    const totalDependencies = depIds.length;

    const redundantBuildsPerDay = sharedDeps.reduce(
      (sum, dep) => sum + (dep._count.repositoryId - 1),
      0
    );
    const redundancyPercentage = buildsPerDay > 0
      ? (redundantBuildsPerDay / buildsPerDay) * 100
      : 0;

    const wastedMinutesPerDay = redundantBuildsPerDay * avgBuildDuration;
    const dailyWaste = wastedMinutesPerDay * costPerMinute;
    const monthlyWaste = dailyWaste * 22;
    const annualWaste = monthlyWaste * 12;

    // Security summary
    const [cvesBySeverity, eolCount, eosCount, abandonedCount] = await Promise.all([
      depIds.length > 0
        ? prisma.cVE.groupBy({
            by: ["severity"],
            where: { dependencyId: { in: depIds } },
            _count: { id: true },
          })
        : [],
      depIds.length > 0
        ? prisma.endOfLife.count({ where: { dependencyId: { in: depIds }, isEol: true } })
        : 0,
      depIds.length > 0
        ? prisma.endOfLife.count({ where: { dependencyId: { in: depIds }, isEos: true } })
        : 0,
      depIds.length > 0
        ? prisma.libraryStatus.count({ where: { dependencyId: { in: depIds }, isAbandoned: true } })
        : 0,
    ]);

    const cveMap: Record<string, number> = {};
    for (const row of (cvesBySeverity as Array<{ severity: string; _count: { id: number } }>)) {
      cveMap[row.severity] = row._count.id;
    }

    // Top redundant deps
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

    // Upgrade priorities (top 20)
    const priorities: Array<Record<string, unknown>> = [];
    if (depIds.length > 0) {
      const depGroupsFull = await prisma.dependency.groupBy({
        by: ["groupId", "artifactId", "ecosystem"],
        where: { repositoryId: { in: repoIds } },
        _count: { repositoryId: true },
      });

      for (const group of depGroupsFull) {
        const instances = await prisma.dependency.findMany({
          where: {
            repositoryId: { in: repoIds },
            groupId: group.groupId,
            artifactId: group.artifactId,
          },
          include: { cves: true, eolStatus: true, libraryStatus: true },
          take: 1,
        });

        if (instances.length === 0) continue;
        const dep = instances[0];
        const cves = dep.cves || [];
        const criticalCveCount = cves.filter((c) => c.severity === "CRITICAL").length;
        const highCveCount = cves.filter((c) => c.severity === "HIGH").length;
        const isEol = dep.eolStatus?.isEol || dep.eolStatus?.isEos || false;
        const isAbandoned = dep.libraryStatus?.isAbandoned || false;
        const majorVersionsBehind = dep.libraryStatus?.majorVersionsBehind || 0;

        const riskScore = calculateRiskScore({
          cveCount: cves.length,
          criticalCveCount,
          highCveCount,
          isEol,
          isAbandoned,
          majorVersionsBehind,
          repoCount: group._count.repositoryId,
        });

        if (riskScore === 0) continue;

        const issues: string[] = [];
        if (cves.length > 0) issues.push(`${cves.length} CVE${cves.length > 1 ? "s" : ""}`);
        if (criticalCveCount > 0) issues.push(`${criticalCveCount} Critical`);
        if (isEol) issues.push("EOL");
        if (isAbandoned) issues.push("Abandoned");

        let recommendedAction = "Monitor";
        if (riskScore >= 100) recommendedAction = "Upgrade immediately";
        else if (riskScore >= 50) recommendedAction = "Upgrade soon";
        else if (riskScore >= 20) recommendedAction = "Plan upgrade";

        priorities.push({
          groupId: group.groupId,
          artifactId: group.artifactId,
          currentVersion: dep.version,
          latestVersion: dep.libraryStatus?.latestVersion || dep.version,
          riskScore,
          cveCount: cves.length,
          criticalCveCount,
          highCveCount,
          isEol,
          isAbandoned,
          issues,
          recommendedAction,
          ecosystem: group.ecosystem,
          repoCount: group._count.repositoryId,
        });
      }

      priorities.sort((a, b) => (b.riskScore as number) - (a.riskScore as number));
    }

    return NextResponse.json({
      org,
      generatedAt: new Date().toISOString(),
      repos: {
        total: repos.length,
        java: javaRepos,
        go: goRepos,
        python: pythonRepos,
      },
      dependencies: {
        total: totalDependencies,
        shared: sharedDeps.length,
      },
      cost: {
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
      },
      security: {
        totalCves: Object.values(cveMap).reduce((a, b) => a + b, 0),
        criticalCves: cveMap["CRITICAL"] || 0,
        highCves: cveMap["HIGH"] || 0,
        mediumCves: cveMap["MEDIUM"] || 0,
        lowCves: cveMap["LOW"] || 0,
        eolCount,
        eosCount,
        abandonedCount,
      },
      topRedundant,
      upgradePriorities: priorities.slice(0, 20),
    });
  } catch (err) {
    console.error("GET /api/report/[orgName] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
