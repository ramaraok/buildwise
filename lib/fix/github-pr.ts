/**
 * Open a pull request through the GitHub REST API, as a single commit on a new
 * branch. Works with any token that can write to the repo (PAT, OAuth, App
 * installation token, or the Actions GITHUB_TOKEN).
 */

const GITHUB_API = "https://api.github.com";

export interface FileChange {
  path: string;
  content: string;
}

export interface OpenPrParams {
  owner: string;
  repo: string;
  token: string;
  base: string;
  branch: string;
  title: string;
  body: string;
  changes: FileChange[];
  labels?: string[];
}

export interface OpenPrResult {
  url: string;
  number: number;
  /** true when the branch or PR already existed (nothing new was pushed). */
  existing: boolean;
}

async function gh<T>(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "BuildWise",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : {}) as T };
}

function fail(step: string, status: number, data: unknown): never {
  const message = (data as { message?: string })?.message || "";
  throw new Error(`GitHub ${step} failed (${status})${message ? `: ${message}` : ""}`);
}

export async function findOpenPullRequest(
  owner: string, repo: string, token: string, branch: string
): Promise<OpenPrResult | null> {
  const { status, data } = await gh<Array<{ html_url: string; number: number }>>(
    token, "GET", `/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`
  );
  if (status !== 200 || data.length === 0) return null;
  return { url: data[0].html_url, number: data[0].number, existing: true };
}

export async function openPullRequest(p: OpenPrParams): Promise<OpenPrResult> {
  const repoPath = `/repos/${p.owner}/${p.repo}`;

  // Same fix requested again: reuse the open PR instead of opening a duplicate.
  const existingPr = await findOpenPullRequest(p.owner, p.repo, p.token, p.branch);
  if (existingPr) return existingPr;

  const branchRef = await gh(p.token, "GET", `${repoPath}/git/ref/heads/${p.branch}`);
  if (branchRef.status === 200) {
    // A closed (unmerged) PR from this branch means a person declined this fix: don't reopen it.
    const closed = await gh<Array<{ merged_at: string | null; html_url: string }>>(
      p.token, "GET", `${repoPath}/pulls?state=closed&head=${encodeURIComponent(`${p.owner}:${p.branch}`)}`
    );
    const declined = closed.status === 200 ? closed.data.find((pr) => !pr.merged_at) : undefined;
    if (declined) {
      throw new Error(`This fix was declined earlier (${declined.html_url}). Delete branch ${p.branch} to allow a new PR.`);
    }
    return createPr(p, true);
  }

  const baseRef = await gh<{ object: { sha: string } }>(p.token, "GET", `${repoPath}/git/ref/heads/${p.base}`);
  if (baseRef.status !== 200) fail(`reading branch ${p.base}`, baseRef.status, baseRef.data);
  const baseSha = baseRef.data.object.sha;

  const baseCommit = await gh<{ tree: { sha: string } }>(p.token, "GET", `${repoPath}/git/commits/${baseSha}`);
  if (baseCommit.status !== 200) fail("reading base commit", baseCommit.status, baseCommit.data);

  const tree = await gh<{ sha: string }>(p.token, "POST", `${repoPath}/git/trees`, {
    base_tree: baseCommit.data.tree.sha,
    tree: p.changes.map((c) => ({ path: c.path, mode: "100644", type: "blob", content: c.content })),
  });
  if (tree.status !== 201) fail("creating tree", tree.status, tree.data);

  const commit = await gh<{ sha: string }>(p.token, "POST", `${repoPath}/git/commits`, {
    message: p.title,
    tree: tree.data.sha,
    parents: [baseSha],
  });
  if (commit.status !== 201) fail("creating commit", commit.status, commit.data);

  const ref = await gh(p.token, "POST", `${repoPath}/git/refs`, { ref: `refs/heads/${p.branch}`, sha: commit.data.sha });
  if (ref.status !== 201) fail("creating branch", ref.status, ref.data);

  return createPr(p, false);
}

async function createPr(p: OpenPrParams, existing: boolean): Promise<OpenPrResult> {
  const pr = await gh<{ html_url: string; number: number }>(p.token, "POST", `/repos/${p.owner}/${p.repo}/pulls`, {
    title: p.title,
    head: p.branch,
    base: p.base,
    body: p.body,
  });
  if (pr.status !== 201) fail("opening pull request", pr.status, pr.data);

  if (p.labels?.length) {
    // Labels are best-effort: the token may not be allowed to create them.
    await gh(p.token, "POST", `/repos/${p.owner}/${p.repo}/issues/${pr.data.number}/labels`, { labels: p.labels });
  }
  return { url: pr.data.html_url, number: pr.data.number, existing };
}

/** True if the repo has the BuildWise workflow installed (fixes can then run in CI). */
export async function hasBuildwiseWorkflow(owner: string, repo: string, token: string, workflowFile: string): Promise<boolean> {
  const { status } = await gh(token, "GET", `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}`);
  return status === 200;
}

/** Ask the repo's BuildWise workflow to produce the fix with the real package manager. */
export async function dispatchFixWorkflow(params: {
  owner: string; repo: string; token: string; workflowFile: string; ref: string;
  ecosystem: string; packageName: string; version: string;
}): Promise<void> {
  const { status, data } = await gh(
    params.token, "POST",
    `/repos/${params.owner}/${params.repo}/actions/workflows/${encodeURIComponent(params.workflowFile)}/dispatches`,
    { ref: params.ref, inputs: { command: "fix", ecosystem: params.ecosystem, package: params.packageName, version: params.version } }
  );
  if (status !== 204) fail("dispatching the BuildWise workflow", status, data);
}
