import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requireGitHubToken } from "@/lib/api-auth";
import { previewFixes } from "@/lib/fix/service";
import { requireOrgAccess } from "@/lib/org-access";

export const maxDuration = 120;

/** What a fix would change in each repo, without writing anything to GitHub. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { org, ecosystem, groupId, artifactId, repos, token } = body;
    if (!org || !ecosystem || !groupId || !artifactId) {
      return NextResponse.json({ error: "org, ecosystem, groupId and artifactId are required" }, { status: 400 });
    }

    const resolved = await requireGitHubToken(org, token);
    if ("response" in resolved) return resolved.response;

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;
    const session = await getServerSession(authOptions);

    const { previews } = await previewFixes(
      { org, ecosystem, groupId, artifactId, repos },
      resolved.auth.token,
      { requestedBy: session?.user?.name || undefined }
    );
    return NextResponse.json({ previews, authSource: resolved.auth.source });
  } catch (err) {
    console.error("POST /api/fixes/preview error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
