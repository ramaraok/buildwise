import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/**
 * Receives reachability results from the BuildWise CI action
 * (`buildwise scan --report-url ...`). Authenticated with BUILDWISE_API_TOKEN.
 *
 * Body: { repository: "owner/name", results: [{ ecosystem, package, version,
 *         findings: [{ cveId, aliases, reachability, trace }] }] }
 */

interface Finding {
  cveId: string;
  aliases?: string[];
  reachability: "called" | "imported" | "required";
  trace?: unknown;
}

function authorized(req: NextRequest): boolean {
  const expected = process.env.BUILDWISE_API_TOKEN;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function splitGoModule(path: string): { groupId: string; artifactId: string } {
  const i = path.lastIndexOf("/");
  return i === -1 ? { groupId: path, artifactId: path } : { groupId: path.slice(0, i), artifactId: path.slice(i + 1) };
}

export async function POST(req: NextRequest) {
  if (!process.env.BUILDWISE_API_TOKEN) {
    return NextResponse.json({ error: "CI reporting is disabled: BUILDWISE_API_TOKEN is not set" }, { status: 503 });
  }
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const repo = await prisma.repository.findUnique({ where: { fullName: String(body.repository || "") } });
    if (!repo) {
      return NextResponse.json({ error: "Unknown repository; scan its organization in BuildWise first" }, { status: 404 });
    }

    let updated = 0;
    const now = new Date();
    for (const r of (body.results || []) as Array<{ ecosystem: string; package: string; findings: Finding[] }>) {
      if (r.ecosystem !== "Go") continue; // only Go has function-level analysis today
      const { groupId, artifactId } = splitGoModule(r.package);
      const dep = await prisma.dependency.findUnique({
        where: { repositoryId_groupId_artifactId: { repositoryId: repo.id, groupId, artifactId } },
      });
      if (!dep) continue;

      for (const f of r.findings || []) {
        if (!["called", "imported", "required"].includes(f.reachability)) continue;
        const ids = [f.cveId, ...(f.aliases || [])];
        const res = await prisma.cVE.updateMany({
          where: { dependencyId: dep.id, cveId: { in: ids } },
          data: {
            reachability: f.reachability,
            reachabilityTrace: (f.trace ?? undefined) as object | undefined,
            reachabilityCheckedAt: now,
          },
        });
        updated += res.count;
      }
    }
    return NextResponse.json({ updated });
  } catch (err) {
    console.error("POST /api/ci/results error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
