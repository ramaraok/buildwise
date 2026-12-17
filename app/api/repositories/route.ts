import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireOrgAccess } from "@/lib/org-access";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const org = req.nextUrl.searchParams.get("org");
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
      orderBy: { scannedAt: "desc" },
    });

    return NextResponse.json({ repos });
  } catch (err) {
    console.error("GET /api/repositories error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
