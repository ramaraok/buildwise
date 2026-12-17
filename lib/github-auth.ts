import { createSign } from "crypto";

/**
 * GitHub credentials. BuildWise supports two provisioning models:
 *
 * 1. GitHub App (recommended for organizations): set GITHUB_APP_ID and
 *    GITHUB_APP_PRIVATE_KEY and install the App on the org. BuildWise mints a
 *    short-lived installation token per org, and PRs are authored by the App.
 * 2. Token: a personal access token pasted in the UI, the signed-in user's
 *    GitHub OAuth token, or GITHUB_TOKEN on the server. PRs are authored by
 *    the token's user.
 *
 * resolveGitHubToken picks, in order: an explicit token from the request, the App
 * (if installed on the owner and the user belongs to it), the user's OAuth token,
 * then GITHUB_TOKEN.
 */

const GITHUB_API = "https://api.github.com";

export type TokenSource = "pat" | "app" | "oauth" | "env";

export interface ResolvedGitHubToken {
  token: string;
  source: TokenSource;
}

export function isGitHubAppConfigured(): boolean {
  return Boolean(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY);
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** App-level JWT (RS256), valid for 9 minutes, used only to mint installation tokens. */
export function createAppJwt(appId: string, privateKeyPem: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60; // allow for clock drift
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat, exp: iat + 600, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${base64url(signer.sign(privateKeyPem))}`;
}

function appPrivateKey(): string {
  // Env files usually store the PEM on one line with literal "\n".
  return (process.env.GITHUB_APP_PRIVATE_KEY || "").replace(/\\n/g, "\n");
}

const installationTokens = new Map<string, { token: string; expiresAt: number }>();

/** Installation token for the App on `owner`, or null if the App is not installed there. */
export async function getAppInstallationToken(owner: string): Promise<string | null> {
  if (!isGitHubAppConfigured()) return null;

  const cached = installationTokens.get(owner.toLowerCase());
  if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;

  const jwt = createAppJwt(process.env.GITHUB_APP_ID!, appPrivateKey());
  const headers = {
    Authorization: `Bearer ${jwt}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "BuildWise",
  };

  let installation = await fetch(`${GITHUB_API}/orgs/${encodeURIComponent(owner)}/installation`, { headers });
  if (installation.status === 404) {
    installation = await fetch(`${GITHUB_API}/users/${encodeURIComponent(owner)}/installation`, { headers });
  }
  if (!installation.ok) return null;
  const { id } = (await installation.json()) as { id: number };

  const res = await fetch(`${GITHUB_API}/app/installations/${id}/access_tokens`, { method: "POST", headers });
  if (!res.ok) throw new Error(`Could not create installation token for ${owner}: ${res.status}`);
  const data = (await res.json()) as { token: string; expires_at: string };
  installationTokens.set(owner.toLowerCase(), { token: data.token, expiresAt: Date.parse(data.expires_at) });
  return data.token;
}

/** The GitHub OAuth token stored by NextAuth when the user signed in. */
export async function getUserOAuthToken(userId: string | undefined): Promise<string | null> {
  if (!userId) return null;
  const { prisma } = await import("@/lib/prisma"); // lazy: keeps this module usable without a database
  const account = await prisma.account.findFirst({
    where: { userId, provider: "github" },
    select: { access_token: true },
  });
  return account?.access_token || null;
}

/** True if the token's user is `owner` or an active member of the `owner` org. */
export async function userCanAccessOwner(owner: string, userToken: string): Promise<boolean> {
  const headers = { Authorization: `Bearer ${userToken}`, Accept: "application/vnd.github+json", "User-Agent": "BuildWise" };
  const me = await fetch(`${GITHUB_API}/user`, { headers });
  if (!me.ok) return false;
  const { login } = (await me.json()) as { login: string };
  if (login.toLowerCase() === owner.toLowerCase()) return true;

  const membership = await fetch(`${GITHUB_API}/user/memberships/orgs/${encodeURIComponent(owner)}`, { headers });
  if (!membership.ok) return false;
  const { state } = (await membership.json()) as { state: string };
  return state === "active";
}

export class GitHubAuthError extends Error {}

export async function resolveGitHubToken(params: {
  owner: string;
  /** A token the user supplied explicitly (e.g. a PAT pasted in the UI). */
  userToken?: string | null;
  /** NextAuth user id of the signed-in user. */
  userId?: string;
}): Promise<ResolvedGitHubToken> {
  const explicit = params.userToken?.trim();
  if (explicit) return { token: explicit, source: "pat" };

  const oauthToken = await getUserOAuthToken(params.userId);

  if (isGitHubAppConfigured()) {
    const appToken = await getAppInstallationToken(params.owner);
    if (appToken) {
      // App credentials are shared by every user of this deployment, so only use
      // them for owners the signed-in user can see on GitHub.
      if (oauthToken && (await userCanAccessOwner(params.owner, oauthToken))) {
        return { token: appToken, source: "app" };
      }
      throw new GitHubAuthError(
        `You are not a member of "${params.owner}" on GitHub, so its GitHub App installation cannot be used.`
      );
    }
  }

  if (oauthToken) return { token: oauthToken, source: "oauth" };
  if (process.env.GITHUB_TOKEN) return { token: process.env.GITHUB_TOKEN, source: "env" };

  throw new GitHubAuthError(
    "No GitHub credentials: provide a token, install the BuildWise GitHub App on this owner, or set GITHUB_TOKEN."
  );
}
