import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { GitHubAuthError, resolveGitHubToken, ResolvedGitHubToken } from "@/lib/github-auth";

/** Signed-in user's id, or null when there is no session. */
export async function getSessionUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  if (!session?.user) return null;
  return (session.user as { id?: string }).id ?? null;
}

/**
 * For API routes: require a session and resolve GitHub credentials for `owner`.
 * Returns either the token or a ready-to-return error response.
 */
export async function requireGitHubToken(
  owner: string,
  explicitToken?: string | null
): Promise<{ auth: ResolvedGitHubToken; userId: string } | { response: NextResponse }> {
  const userId = await getSessionUserId();
  if (!userId) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  try {
    const auth = await resolveGitHubToken({ owner, userToken: explicitToken, userId });
    return { auth, userId };
  } catch (err) {
    if (err instanceof GitHubAuthError) {
      return { response: NextResponse.json({ error: err.message }, { status: 403 }) };
    }
    throw err;
  }
}
