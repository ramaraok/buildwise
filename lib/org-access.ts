import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/api-auth";
import { getUserOAuthToken, userCanAccessOwner } from "@/lib/github-auth";

/**
 * Who may see an organization's scan results.
 *
 * - The org owner or an active org member (checked on GitHub with the user's sign-in
 *   token, cached for an hour): always.
 * - Anyone else: only when every repository BuildWise stored for the org is public,
 *   so results of a member's private-repo scan never leak to outsiders.
 *   Repos with unknown visibility (older scans) count as private.
 */

const MEMBERSHIP_TTL_MS = 60 * 60 * 1000;

/** True when the org has no stored repository that is private or of unknown visibility. */
export async function orgDataIsPublic(org: string): Promise<boolean> {
  const privateCount = await prisma.repository.count({
    where: { organizationName: org, OR: [{ isPrivate: true }, { isPrivate: null }] },
  });
  return privateCount === 0;
}

export async function isOrgMember(org: string, userId: string): Promise<boolean> {
  const key = org.toLowerCase();
  const cached = await prisma.orgAccess.findUnique({ where: { userId_org: { userId, org: key } } });
  if (cached && Date.now() - cached.checkedAt.getTime() < MEMBERSHIP_TTL_MS) return true;

  const token = await getUserOAuthToken(userId);
  if (!token || !(await userCanAccessOwner(org, token))) {
    if (cached) await prisma.orgAccess.delete({ where: { id: cached.id } });
    return false;
  }
  await prisma.orgAccess.upsert({
    where: { userId_org: { userId, org: key } },
    update: { checkedAt: new Date() },
    create: { userId, org: key },
  });
  return true;
}

export type OrgAccessResult = { userId: string | null } | { response: NextResponse };

/**
 * Guard for routes that read or change an org's stored results.
 * `allowAnonymous` lets signed-out visitors view orgs whose data is all public
 * (used by the shareable report).
 */
export async function requireOrgAccess(
  org: string,
  opts: { allowAnonymous?: boolean } = {}
): Promise<OrgAccessResult> {
  const userId = await getSessionUserId();
  if (!userId && !opts.allowAnonymous) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  if (await orgDataIsPublic(org)) return { userId };
  if (userId && (await isOrgMember(org, userId))) return { userId };

  return {
    response: NextResponse.json(
      {
        error: userId
          ? `"${org}" has private repositories; only its owner or members can view these results.`
          : "Sign in to view this report.",
      },
      { status: userId ? 403 : 401 }
    ),
  };
}
