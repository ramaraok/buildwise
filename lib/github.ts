import pLimit from "p-limit";
import { classifyManifest, ManifestFile } from "./manifests";

const GITHUB_API = "https://api.github.com";

export async function githubFetch(url: string, token: string, retries = 3): Promise<Response> {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "BuildWise/1.0",
        },
      });

      if (res.status === 403) {
        const resetHeader = res.headers.get("X-RateLimit-Reset");
        if (resetHeader) {
          const resetTime = parseInt(resetHeader) * 1000;
          const waitMs = Math.max(0, resetTime - Date.now()) + 1000;
          if (waitMs < 60000) {
            await sleep(waitMs);
            continue;
          }
        }
      }

      if (res.status === 429) {
        const retryAfter = res.headers.get("Retry-After");
        await sleep(retryAfter ? parseInt(retryAfter) * 1000 : 5000);
        continue;
      }

      if (res.status >= 500 && attempt < retries - 1) {
        await sleep(1000 * (attempt + 1));
        continue;
      }

      return res;
    } catch (err) {
      if (attempt === retries - 1) throw err;
      await sleep(1000 * (attempt + 1));
    }
  }
  throw new Error(`Failed after ${retries} retries: ${url}`);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * List the repositories of an organization (or, if `org` is a user, that user's own repos)
 * and find the build manifests in each one by reading its git tree.
 *
 * Archived repos, forks and empty repos are skipped: they are not where fixes can land.
 */
export async function searchRepos(org: string, token: string): Promise<RepoSearchResult[]> {
  const repos = await listOwnerRepos(org, token);
  const limit = pLimit(6);

  const scanned = await Promise.all(
    repos.map((repo) =>
      limit(async (): Promise<RepoSearchResult | null> => {
        const [owner, name] = repo.full_name.split("/");
        const manifests = await getRepoManifests(owner, name, token, repo.default_branch);
        if (manifests.length === 0) return null;
        const kinds = Array.from(new Set(manifests.map((m) => m.kind))).sort();
        return {
          repoId: repo.id,
          name: repo.name,
          fullName: repo.full_name,
          language: repo.language || "Unknown",
          manifestType: kinds.join(","),
          defaultBranch: repo.default_branch,
          isPrivate: repo.private,
          manifests,
        };
      })
    )
  );

  return scanned.filter((r): r is RepoSearchResult => r !== null);
}

async function listOwnerRepos(owner: string, token: string): Promise<GitHubRepo[]> {
  const repos: GitHubRepo[] = [];
  let base = `${GITHUB_API}/orgs/${encodeURIComponent(owner)}/repos?type=all`;

  for (let page = 1; ; page++) {
    const res = await githubFetch(`${base}&per_page=100&page=${page}`, token);
    if (res.status === 404 && page === 1 && base.includes("/orgs/")) {
      // Not an organization: a user account. /users/{name}/repos never lists private
      // repos, so when the token belongs to that user, list through /user/repos instead.
      const me = await githubFetch(`${GITHUB_API}/user`, token);
      const login = me.ok ? ((await me.json()) as { login?: string }).login : undefined;
      base =
        login && login.toLowerCase() === owner.toLowerCase()
          ? `${GITHUB_API}/user/repos?affiliation=owner&visibility=all`
          : `${GITHUB_API}/users/${encodeURIComponent(owner)}/repos?type=owner`;
      page = 0;
      continue;
    }
    if (!res.ok) {
      console.error(`Listing repos for ${owner} failed: ${res.status}`);
      break;
    }
    const items: GitHubRepo[] = await res.json();
    repos.push(...items.filter((r) => !r.archived && !r.fork && r.size > 0));
    if (items.length < 100) break;
  }
  return repos;
}

/** Find every build manifest in a repo with a single recursive tree call. */
export async function getRepoManifests(
  owner: string,
  repo: string,
  token: string,
  branch?: string
): Promise<ManifestFile[]> {
  let ref = branch;
  if (!ref) {
    const res = await githubFetch(`${GITHUB_API}/repos/${owner}/${repo}`, token);
    if (!res.ok) return [];
    ref = ((await res.json()) as GitHubRepo).default_branch;
  }

  const res = await githubFetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    token
  );
  if (!res.ok) {
    console.error(`Reading tree of ${owner}/${repo}@${ref} failed: ${res.status}`);
    return [];
  }

  const data: { tree?: Array<{ path: string; type: string }>; truncated?: boolean } = await res.json();
  if (data.truncated) {
    console.warn(`Tree of ${owner}/${repo} is truncated by GitHub; some manifests may be missed.`);
  }

  const manifests: ManifestFile[] = [];
  for (const entry of data.tree || []) {
    if (entry.type !== "blob") continue;
    const kind = classifyManifest(entry.path);
    if (kind) manifests.push({ path: entry.path, kind });
  }
  return manifests;
}

export async function getFileContent(
  owner: string,
  repo: string,
  path: string,
  token: string
): Promise<string | null> {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const url = `${GITHUB_API}/repos/${owner}/${repo}/contents/${encodedPath}`;
  const res = await githubFetch(url, token);

  if (!res.ok) {
    console.error(`Failed to fetch ${path} from ${owner}/${repo}: ${res.status}`);
    return null;
  }

  const data = await res.json();

  if (data.encoding === "base64" && data.content) {
    return Buffer.from(data.content, "base64").toString("utf-8");
  }

  if (data.download_url) {
    const contentRes = await githubFetch(data.download_url, token);
    if (contentRes.ok) return contentRes.text();
  }

  return null;
}

interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  language: string | null;
  default_branch: string;
  archived: boolean;
  fork: boolean;
  size: number;
  private: boolean;
}

export interface RepoSearchResult {
  repoId: number;
  name: string;
  fullName: string;
  language: string;
  /** Comma-separated ManifestKind list, e.g. "gradle,python". */
  manifestType: string;
  defaultBranch: string;
  isPrivate: boolean;
  manifests: ManifestFile[];
}
