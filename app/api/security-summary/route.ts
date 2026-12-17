import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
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
      return NextResponse.json({
        totalCves: 0, criticalCves: 0, highCves: 0, mediumCves: 0, lowCves: 0,
        eolCount: 0, eosCount: 0, abandonedCount: 0,
      });
    }

    const repoIds = repos.map((r: { id: string }) => r.id);

    const deps = await prisma.dependency.findMany({
      where: { repositoryId: { in: repoIds } },
      select: { id: true },
    });
    const depIds = deps.map((d: { id: string }) => d.id);

    const [cvesBySeverity, eolCount, eosCount, abandonedCount] = await Promise.all([
      prisma.cVE.groupBy({
        by: ["severity"],
        where: { dependencyId: { in: depIds } },
        _count: { id: true },
      }),
      prisma.endOfLife.count({
        where: { dependencyId: { in: depIds }, isEol: true },
      }),
      prisma.endOfLife.count({
        where: { dependencyId: { in: depIds }, isEos: true },
      }),
      prisma.libraryStatus.count({
        where: { dependencyId: { in: depIds }, isAbandoned: true },
      }),
    ]);

    const cveMap: Record<string, number> = {};
    for (const row of cvesBySeverity) {
      cveMap[row.severity] = row._count.id;
    }

    const totalCves = Object.values(cveMap).reduce((a, b) => a + b, 0);

    const lastScan = await prisma.cVE.findFirst({
      where: { dependencyId: { in: depIds } },
      orderBy: { scannedAt: "desc" },
      select: { scannedAt: true },
    });

    return NextResponse.json({
      totalCves,
      criticalCves: cveMap["CRITICAL"] || 0,
      highCves: cveMap["HIGH"] || 0,
      mediumCves: cveMap["MEDIUM"] || 0,
      lowCves: cveMap["LOW"] || 0,
      eolCount,
      eosCount,
      abandonedCount,
      scannedAt: lastScan?.scannedAt?.toISOString(),
    });
  } catch (err) {
    console.error("GET /api/security-summary error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
