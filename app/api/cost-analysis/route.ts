import { NextRequest, NextResponse } from "next/server";
import { requireOrgAccess } from "@/lib/org-access";
import { buildCostAnalysis, parseCostParams } from "@/lib/cost/analysis";

export const dynamic = "force-dynamic";

/**
 * GET /api/cost-analysis?org=X[&days=30][&duration=&builds=&cost=][&selfHostedRate=]
 * Measured CI cost (from synced/ingested CI runs) plus the dependency-redundancy model.
 * Model inputs that are not given default to the measured values.
 */
export async function GET(req: NextRequest) {
  try {
    const org = req.nextUrl.searchParams.get("org");
    if (!org) return NextResponse.json({ error: "org parameter required" }, { status: 400 });

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;

    return NextResponse.json(await buildCostAnalysis(org, parseCostParams(req.nextUrl.searchParams)));
  } catch (err) {
    console.error("GET /api/cost-analysis error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
