import pLimit from "p-limit";
import { githubFetch } from "@/lib/github";
import { classifyRunner, classifyStep, workflowCachesDependencies } from "../classify";
import { CiJob, CiRunInput } from "../types";

const API = "https://api.github.com";

export interface GitHubSyncOptions {
  days: number;
  /** Cap on runs fetched per repository (newest first) */
  maxRunsPerRepo: number;
  /** externalId -> attempt for runs already stored; those are not fetched again */
  known: Map<string, number>;
}

export interface GitHubSyncResult {
  runs: CiRunInput[];
  repos: number;
  skippedRepos: Array<{ repository: string; reason: string }>;
  truncatedRepos: string[];
  apiCalls: number;
}

interface GhRun {
  id: number;
  name: string;
  path: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  run_attempt: number;
  conclusion: string | null;
  status: string;
  run_started_at: string;
  created_at: string;
  updated_at: string;
}

interface GhJob {
  name: string;
  run_attempt: number;
  started_at: string;
  completed_at: string | null;
  conclusion: string | null;
  labels: string[];
  runner_name: string | null;
  steps?: Array<{ name: string; started_at: string | null; completed_at: string | null }>;
}

const secs = (a?: string | null, b?: string | null) =>
  a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000)) : 0;

/** Pull completed workflow runs (with all attempts' jobs and step timings) for the given repos. */
export async function fetchGitHubActionsRuns(
  repos: string[],
  token: string,
  opts: GitHubSyncOptions
): Promise<GitHubSyncResult> {
  const since = new Date(Date.now() - opts.days * 86_400_000).toISOString().slice(0, 10);
  const result: GitHubSyncResult = { runs: [], repos: 0, skippedRepos: [], truncatedRepos: [], apiCalls: 0 };
  const get = async (url: string) => {
    result.apiCalls++;
    return githubFetch(url, token);
  };
  const repoLimit = pLimit(4);

  await Promise.all(
    repos.map((fullName) =>
      repoLimit(async () => {
        const runs: GhRun[] = [];
        for (let page = 1; runs.length < opts.maxRunsPerRepo; page++) {
          const res = await get(`${API}/repos/${fullName}/actions/runs?status=completed&created=%3E%3D${since}&per_page=100&page=${page}`);
          if (!res.ok) {
            const reason = res.status === 404 ? "no access to Actions (token needs repo / Actions: read)" : `HTTP ${res.status}`;
            if (page === 1) result.skippedRepos.push({ repository: fullName, reason });
            return;
          }
          const body = (await res.json()) as { total_count: number; workflow_runs: GhRun[] };
          runs.push(...body.workflow_runs);
          if (body.workflow_runs.length < 100 || runs.length >= body.total_count) break;
        }
        if (runs.length >= opts.maxRunsPerRepo) result.truncatedRepos.push(fullName);
        if (runs.length === 0) return;
        result.repos++;

        // Workflow files: does each one cache dependencies?
        const cacheByPath = new Map<string, boolean | null>();
        for (const path of Array.from(new Set(runs.map((r) => r.path)))) {
          if (!path?.startsWith(".github/workflows/")) {
            cacheByPath.set(path, null); // dynamic workflows (Dependabot, CodeQL default setup, Pages)
            continue;
          }
          const res = await get(`${API}/repos/${fullName}/contents/${path.split("/").map(encodeURIComponent).join("/")}`);
          if (!res.ok) {
            cacheByPath.set(path, null);
            continue;
          }
          const file = (await res.json()) as { content?: string };
          cacheByPath.set(path, file.content ? workflowCachesDependencies(Buffer.from(file.content, "base64").toString("utf8")) : null);
        }

        const jobLimit = pLimit(6);
        const fetched = await Promise.all(
          runs.slice(0, opts.maxRunsPerRepo).map((run) =>
            jobLimit(async (): Promise<CiRunInput | null> => {
              if (opts.known.get(String(run.id)) === run.run_attempt) return null;
              const jobs: GhJob[] = [];
              for (let page = 1; page <= 5; page++) {
                const res = await get(`${API}/repos/${fullName}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`);
                if (!res.ok) break;
                const body = (await res.json()) as { total_count: number; jobs: GhJob[] };
                jobs.push(...body.jobs);
                if (body.jobs.length < 100 || jobs.length >= body.total_count) break;
              }
              const ciJobs: CiJob[] = jobs
                .filter((j) => j.started_at && j.completed_at && j.conclusion !== "skipped")
                .map((j) => {
                  const { runner, cores } = classifyRunner(j.labels || [], j.runner_name);
                  return {
                    name: j.name,
                    attempt: j.run_attempt || 1,
                    runner,
                    cores,
                    startedAt: j.started_at,
                    completedAt: j.completed_at!,
                    durationSec: secs(j.started_at, j.completed_at),
                    conclusion: j.conclusion || undefined,
                    steps: (j.steps || []).map((s) => ({
                      name: s.name,
                      durationSec: secs(s.started_at, s.completed_at),
                      category: classifyStep(s.name),
                    })),
                  };
                });
              return {
                provider: "github-actions",
                externalId: String(run.id),
                repository: fullName,
                workflow: run.name || run.path,
                event: run.event,
                branch: run.head_branch,
                commitSha: run.head_sha,
                attempt: run.run_attempt || 1,
                conclusion: run.conclusion,
                startedAt: run.run_started_at || run.created_at,
                completedAt: run.updated_at,
                cacheConfigured: cacheByPath.get(run.path) ?? null,
                jobs: ciJobs,
              };
            })
          )
        );
        for (const r of fetched) if (r) result.runs.push(r);
      })
    )
  );
  return result;
}
