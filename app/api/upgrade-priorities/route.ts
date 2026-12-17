import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { calculateRiskScore } from "@/lib/security";
import { requireOrgAccess } from "@/lib/org-access";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const org = req.nextUrl.searchParams.get("org");
    if (!org) {
      return NextResponse.json({ error: "org parameter required" }, { status: 400 });
    }

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;

    const repos = await prisma.repository.findMany({
      where: { organizationName: org },
      select: { id: true },
    });

    if (repos.length === 0) {
      return NextResponse.json({ priorities: [] });
    }

    const repoIds = repos.map((r) => r.id);

    // Get all dependencies with their security data
    const depGroups = await prisma.dependency.groupBy({
      by: ["groupId", "artifactId", "ecosystem"],
      where: { repositoryId: { in: repoIds } },
      _count: { repositoryId: true },
    });

    const priorities = [];

    for (const group of depGroups) {
      // Get all instances of this dependency across repos
      const instances = await prisma.dependency.findMany({
        where: {
          repositoryId: { in: repoIds },
          groupId: group.groupId,
          artifactId: group.artifactId,
        },
        include: {
          cves: true,
          eolStatus: true,
          libraryStatus: true,
        },
        take: 1,
      });

      if (instances.length === 0) continue;

      const dep = instances[0];
      const cves = dep.cves || [];
      const eolStatus = dep.eolStatus;
      const libraryStatus = dep.libraryStatus;

      // CVEs that CI analysis (govulncheck) shows are not called count for less:
      // they are still listed, but do not drive the score like reachable ones.
      const notCalled = cves.filter((c) => c.reachability === "imported" || c.reachability === "required");
      const effective = cves.filter((c) => !notCalled.includes(c));
      const calledCveCount = cves.filter((c) => c.reachability === "called").length;
      const criticalCveCount = effective.filter((c) => c.severity === "CRITICAL").length;
      const highCveCount = effective.filter((c) => c.severity === "HIGH").length;
      const isEol = eolStatus?.isEol || eolStatus?.isEos || false;
      const isAbandoned = libraryStatus?.isAbandoned || false;
      const majorVersionsBehind = libraryStatus?.majorVersionsBehind || 0;
      const repoCount = group._count.repositoryId;

      const riskScore = calculateRiskScore({
        cveCount: effective.length + Math.ceil(notCalled.length / 4),
        criticalCveCount,
        highCveCount,
        isEol,
        isAbandoned,
        majorVersionsBehind,
        repoCount,
      });

      // Only include deps with risk > 0
      if (riskScore === 0) continue;

      const issues: string[] = [];
      if (cves.length > 0) issues.push(`${cves.length} CVE${cves.length > 1 ? "s" : ""}`);
      if (criticalCveCount > 0) issues.push(`${criticalCveCount} Critical`);
      if (calledCveCount > 0) issues.push(`${calledCveCount} called`);
      if (notCalled.length > 0) issues.push(`${notCalled.length} not called`);
      if (isEol) issues.push("EOL");
      if (isAbandoned) issues.push("Abandoned");
      if (majorVersionsBehind > 0) issues.push(`${majorVersionsBehind} major versions behind`);

      let recommendedAction = "Monitor";
      if (riskScore >= 100) recommendedAction = "Upgrade immediately";
      else if (riskScore >= 50) recommendedAction = "Upgrade soon";
      else if (riskScore >= 20) recommendedAction = "Plan upgrade";

      priorities.push({
        groupId: group.groupId,
        artifactId: group.artifactId,
        currentVersion: dep.version,
        latestVersion: libraryStatus?.latestVersion || dep.version,
        riskScore,
        cveCount: cves.length,
        criticalCveCount,
        highCveCount,
        isEol,
        isAbandoned,
        majorVersionsBehind,
        repoCount,
        issues,
        recommendedAction,
        ecosystem: group.ecosystem,
      });
    }

    // Sort by risk score descending
    priorities.sort((a, b) => b.riskScore - a.riskScore);

    return NextResponse.json({ priorities: priorities.slice(0, 20) });
  } catch (err) {
    console.error("GET /api/upgrade-priorities error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
