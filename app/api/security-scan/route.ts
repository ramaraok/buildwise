import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  checkCVEs,
  checkEOL,
  checkMavenLibrary,
  checkGoLibrary,
  checkPyPILibrary,
  getEolProductsForDependency,
} from "@/lib/security";
import { requireOrgAccess } from "@/lib/org-access";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { org } = body;

    if (!org) {
      return NextResponse.json({ error: "org is required" }, { status: 400 });
    }

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;

    // Get all unique dependencies for this org
    const repos = await prisma.repository.findMany({
      where: { organizationName: org },
      select: { id: true },
    });

    if (repos.length === 0) {
      return NextResponse.json({ error: "No repos found. Run scan first." }, { status: 400 });
    }

    const repoIds = repos.map((r) => r.id);

    const dependencies = await prisma.dependency.findMany({
      where: { repositoryId: { in: repoIds } },
    });

    let cveCount = 0;
    let eolCount = 0;
    let abandonedCount = 0;
    let processed = 0;

    for (const dep of dependencies) {
      try {
        // 1. Check CVEs
        const cves = await checkCVEs(
          dep.groupId,
          dep.artifactId,
          dep.version,
          dep.ecosystem
        );

        // Replace old CVEs, but keep reachability results uploaded from CI.
        const previous = await prisma.cVE.findMany({
          where: { dependencyId: dep.id, reachability: { not: null } },
          select: { cveId: true, reachability: true, reachabilityTrace: true, reachabilityCheckedAt: true },
        });
        const reach = new Map(previous.map((p) => [p.cveId, p]));
        await prisma.cVE.deleteMany({ where: { dependencyId: dep.id } });

        for (const cve of cves) {
          await prisma.cVE.create({
            data: {
              dependencyId: dep.id,
              cveId: cve.cveId,
              severity: cve.severity,
              title: cve.title,
              description: cve.description,
              fixedVersion: cve.fixedVersion,
              publishedDate: new Date(cve.publishedDate),
              reachability: reach.get(cve.cveId)?.reachability ?? null,
              reachabilityTrace: reach.get(cve.cveId)?.reachabilityTrace ?? undefined,
              reachabilityCheckedAt: reach.get(cve.cveId)?.reachabilityCheckedAt ?? null,
            },
          });
        }
        cveCount += cves.length;

        // 2. Check EOL
        const eolProducts = getEolProductsForDependency(
          dep.groupId,
          dep.artifactId,
          dep.ecosystem
        );

        for (const product of eolProducts) {
          const eolResult = await checkEOL(product, dep.version);
          if (eolResult) {
            await prisma.endOfLife.upsert({
              where: { dependencyId: dep.id },
              update: {
                product: eolResult.product,
                version: eolResult.version,
                eolDate: eolResult.eolDate ? new Date(eolResult.eolDate) : null,
                eosDate: eolResult.eosDate ? new Date(eolResult.eosDate) : null,
                isEol: eolResult.isEol,
                isEos: eolResult.isEos,
                latestVersion: eolResult.latestVersion,
                scannedAt: new Date(),
              },
              create: {
                dependencyId: dep.id,
                product: eolResult.product,
                version: eolResult.version,
                eolDate: eolResult.eolDate ? new Date(eolResult.eolDate) : null,
                eosDate: eolResult.eosDate ? new Date(eolResult.eosDate) : null,
                isEol: eolResult.isEol,
                isEos: eolResult.isEos,
                latestVersion: eolResult.latestVersion,
              },
            });
            if (eolResult.isEol || eolResult.isEos) eolCount++;
          }
        }

        // 3. Check library status (abandoned / version lag)
        let libraryResult = null;
        if (dep.ecosystem === "Go") {
          libraryResult = await checkGoLibrary(dep.groupId, dep.artifactId, dep.version);
        } else if (dep.ecosystem === "PyPI") {
          libraryResult = await checkPyPILibrary(dep.artifactId, dep.version);
        } else {
          libraryResult = await checkMavenLibrary(dep.groupId, dep.artifactId, dep.version);
        }

        if (libraryResult) {
          await prisma.libraryStatus.upsert({
            where: { dependencyId: dep.id },
            update: {
              latestVersion: libraryResult.latestVersion,
              lastReleaseDate: new Date(libraryResult.lastReleaseDate),
              isAbandoned: libraryResult.isAbandoned,
              majorVersionsBehind: libraryResult.majorVersionsBehind,
              scannedAt: new Date(),
            },
            create: {
              dependencyId: dep.id,
              latestVersion: libraryResult.latestVersion,
              lastReleaseDate: new Date(libraryResult.lastReleaseDate),
              isAbandoned: libraryResult.isAbandoned,
              majorVersionsBehind: libraryResult.majorVersionsBehind,
            },
          });
          if (libraryResult.isAbandoned) abandonedCount++;
        }

        processed++;
      } catch (err) {
        console.error(`Security scan failed for ${dep.groupId}:${dep.artifactId}:`, err);
      }
    }

    return NextResponse.json({
      message: `Security scan complete`,
      processed,
      cveCount,
      eolCount,
      abandonedCount,
    });
  } catch (err) {
    console.error("POST /api/security-scan error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
