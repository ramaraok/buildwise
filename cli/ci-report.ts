/**
 * `buildwise ci-start`, `ci-phase` and `ci-report`: report CI job timings to BuildWise
 * from any CI system. GitHub Actions doesn't need this (BuildWise pulls it through the API).
 *
 *   buildwise ci-start                                    # first step of the job
 *   buildwise ci-phase dependencies -- mvn -B dependency:go-offline
 *   buildwise ci-phase build -- mvn -B -o verify
 *   buildwise ci-report --status success [--cache true]   # last step (always run)
 */
import { spawnSync } from "child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { classifyStep } from "@/lib/ci/classify";
import { CiRunInput, CiStep, StepCategory } from "@/lib/ci/types";

type Env = Record<string, string | undefined>;
type Flags = Record<string, string | boolean>;

export const PHASES_FILE = process.env.BUILDWISE_PHASES_FILE || ".buildwise-phases.json";

interface PhaseState {
  startedAt?: string;
  steps: CiStep[];
}

const CATEGORIES: StepCategory[] = ["dependencies", "setup", "build", "test", "other"];

function readState(): PhaseState {
  if (!existsSync(PHASES_FILE)) return { steps: [] };
  try {
    return JSON.parse(readFileSync(PHASES_FILE, "utf8"));
  } catch {
    return { steps: [] };
  }
}

/** "owner/name" from a git remote URL (https or ssh) */
export function repoFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const m = url.trim().match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/);
  return m?.[1];
}

export interface CiContext {
  provider: string;
  repository?: string;
  externalId?: string;
  workflow?: string;
  job?: string;
  attempt?: number;
  event?: string;
  branch?: string;
  commitSha?: string;
  runner?: string;
  startedAt?: string;
  status?: string;
}

/** Read the run/job identity from the CI system's environment variables. */
export function detectCiContext(env: Env): CiContext {
  const prEvent = (isPr: boolean) => (isPr ? "pull_request" : "push");
  if (env.GITLAB_CI === "true") {
    const src = env.CI_PIPELINE_SOURCE;
    return {
      provider: "gitlab",
      repository: env.CI_PROJECT_PATH,
      externalId: env.CI_PIPELINE_ID,
      workflow: env.CI_PIPELINE_NAME || ".gitlab-ci.yml",
      job: env.CI_JOB_NAME,
      event: src === "merge_request_event" ? "pull_request" : src,
      branch: env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || env.CI_COMMIT_BRANCH || env.CI_COMMIT_REF_NAME,
      commitSha: env.CI_COMMIT_SHA,
      runner: env.CI_RUNNER_DESCRIPTION || env.CI_RUNNER_TAGS || "gitlab-runner",
      startedAt: env.CI_JOB_STARTED_AT,
      status: env.CI_JOB_STATUS,
    };
  }
  if (env.GITHUB_ACTIONS === "true") {
    return { provider: "github-actions" };
  }
  if (env.JENKINS_URL || env.JENKINS_HOME) {
    const jobName = env.JOB_NAME || "jenkins";
    const branch = env.CHANGE_BRANCH || env.BRANCH_NAME || env.GIT_BRANCH?.replace(/^origin\//, "");
    return {
      provider: "jenkins",
      repository: repoFromUrl(env.GIT_URL) || jobName,
      externalId: env.BUILD_TAG || `${jobName}#${env.BUILD_NUMBER}`,
      workflow: env.BRANCH_NAME && jobName.endsWith(`/${env.BRANCH_NAME}`) ? jobName.slice(0, -env.BRANCH_NAME.length - 1) : jobName,
      job: env.STAGE_NAME || "build",
      event: prEvent(!!env.CHANGE_ID),
      branch,
      commitSha: env.GIT_COMMIT,
      runner: env.NODE_NAME || "jenkins-agent",
    };
  }
  if (env.CIRCLECI === "true") {
    return {
      provider: "circleci",
      repository: env.CIRCLE_PROJECT_USERNAME && env.CIRCLE_PROJECT_REPONAME ? `${env.CIRCLE_PROJECT_USERNAME}/${env.CIRCLE_PROJECT_REPONAME}` : repoFromUrl(env.CIRCLE_REPOSITORY_URL),
      externalId: env.CIRCLE_WORKFLOW_ID,
      workflow: env.BUILDWISE_WORKFLOW || "workflow",
      job: env.CIRCLE_JOB,
      event: prEvent(!!env.CIRCLE_PULL_REQUEST),
      branch: env.CIRCLE_BRANCH,
      commitSha: env.CIRCLE_SHA1,
      runner: "circleci",
    };
  }
  if (env.BUILDKITE === "true") {
    return {
      provider: "buildkite",
      repository: repoFromUrl(env.BUILDKITE_REPO) || env.BUILDKITE_PIPELINE_SLUG,
      externalId: env.BUILDKITE_BUILD_ID,
      workflow: env.BUILDKITE_PIPELINE_SLUG,
      job: env.BUILDKITE_LABEL || env.BUILDKITE_STEP_KEY || "step",
      attempt: env.BUILDKITE_RETRY_COUNT ? parseInt(env.BUILDKITE_RETRY_COUNT, 10) + 1 : undefined,
      event: prEvent(!!env.BUILDKITE_PULL_REQUEST && env.BUILDKITE_PULL_REQUEST !== "false"),
      branch: env.BUILDKITE_BRANCH,
      commitSha: env.BUILDKITE_COMMIT,
      runner: env.BUILDKITE_AGENT_META_DATA_QUEUE || "buildkite-agent",
    };
  }
  if ((env.TF_BUILD || "").toLowerCase() === "true") {
    const reason = env.BUILD_REASON || "";
    return {
      provider: "azure-pipelines",
      repository: env.BUILD_REPOSITORY_NAME,
      externalId: env.BUILD_BUILDID,
      workflow: env.BUILD_DEFINITIONNAME,
      job: env.SYSTEM_JOBDISPLAYNAME || env.SYSTEM_JOBNAME,
      attempt: env.SYSTEM_JOBATTEMPT ? parseInt(env.SYSTEM_JOBATTEMPT, 10) : undefined,
      event: reason === "PullRequest" ? "pull_request" : /CI$/.test(reason) ? "push" : reason.toLowerCase() || undefined,
      branch: (env.SYSTEM_PULLREQUEST_SOURCEBRANCH || env.BUILD_SOURCEBRANCH || "").replace(/^refs\/heads\//, "") || undefined,
      commitSha: env.BUILD_SOURCEVERSION,
      runner: env.AGENT_OS || "azure-agent",
    };
  }
  if (env.BITBUCKET_BUILD_NUMBER) {
    return {
      provider: "bitbucket",
      repository: env.BITBUCKET_REPO_FULL_NAME,
      externalId: env.BITBUCKET_PIPELINE_UUID || env.BITBUCKET_BUILD_NUMBER,
      workflow: "bitbucket-pipelines.yml",
      job: env.BITBUCKET_STEP_NAME || env.BITBUCKET_STEP_UUID || "step",
      event: prEvent(!!env.BITBUCKET_PR_ID),
      branch: env.BITBUCKET_BRANCH,
      commitSha: env.BITBUCKET_COMMIT,
      runner: "bitbucket",
    };
  }
  return { provider: "other" };
}

/** Build the /api/ci/runs payload for the current job. Flags override detected values. */
export function buildReport(env: Env, flags: Flags, state: PhaseState, now = new Date()): { organization: string; run: CiRunInput } {
  const f = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const ctx = detectCiContext(env);
  if (ctx.provider === "github-actions" && !f("provider")) {
    throw new Error("GitHub Actions runs are imported from the GitHub API (Sync in the dashboard); ci-report isn't needed there.");
  }
  const provider = f("provider") || ctx.provider;
  const repository = f("repository") || ctx.repository;
  const externalId = f("run-id") || ctx.externalId;
  const startedAt = f("started-at") || env.BUILDWISE_JOB_STARTED_AT || ctx.startedAt || state.startedAt;
  const missing = [
    !repository && "--repository",
    !externalId && "--run-id",
    !startedAt && "--started-at (or run `buildwise ci-start` at the beginning of the job)",
  ].filter(Boolean);
  if (missing.length) throw new Error(`Could not detect ${missing.join(", ")} for CI provider "${provider}"`);

  const started = new Date(/^\d+$/.test(startedAt!) ? parseInt(startedAt!, 10) : startedAt!);
  if (Number.isNaN(started.getTime())) throw new Error(`--started-at is not a date: ${startedAt}`);

  const steps: CiStep[] = [...state.steps];
  for (const p of ([] as string[]).concat((flags.phase as string) || []).filter(Boolean)) {
    const [name, sec] = String(p).split("=");
    if (name && sec && Number.isFinite(Number(sec))) steps.push({ name, durationSec: Number(sec), category: categoryFor(name) });
  }
  const cache = f("cache");
  const status = (f("status") || ctx.status || "").toLowerCase() || undefined;
  const organization = f("org") || env.BUILDWISE_ORG || repository!.split("/")[0];
  return {
    organization,
    run: {
      provider,
      externalId: externalId!,
      repository: repository!,
      workflow: f("workflow") || ctx.workflow || "ci",
      event: f("event") || ctx.event,
      branch: f("branch") || ctx.branch,
      commitSha: f("commit") || ctx.commitSha,
      attempt: ctx.attempt,
      conclusion: status === "failed" ? "failure" : status,
      startedAt: started.toISOString(),
      cacheConfigured: cache === undefined ? undefined : cache === "true",
      jobs: [
        {
          name: f("job") || ctx.job || "build",
          attempt: ctx.attempt || 1,
          runner: f("runner") || ctx.runner || "self-hosted",
          startedAt: started.toISOString(),
          completedAt: now.toISOString(),
          durationSec: Math.max(0, Math.round((now.getTime() - started.getTime()) / 1000)),
          conclusion: status,
          steps,
        },
      ],
    },
  };
}

function categoryFor(name: string): StepCategory {
  const lower = name.toLowerCase();
  if ((CATEGORIES as string[]).includes(lower)) return lower as StepCategory;
  if (/^deps?$/.test(lower)) return "dependencies";
  return classifyStep(name);
}

export function cmdCiStart(): number {
  writeFileSync(PHASES_FILE, JSON.stringify({ startedAt: new Date().toISOString(), steps: [] }));
  console.log(`BuildWise: job start recorded in ${PHASES_FILE}`);
  return 0;
}

/** buildwise ci-phase <name> [--category C] -- <command...> */
export function cmdCiPhase(argv: string[]): number {
  const sep = argv.indexOf("--");
  if (sep < 1 || sep === argv.length - 1) {
    console.error("usage: buildwise ci-phase <name> [--category dependencies|setup|build|test|other] -- <command...>");
    return 2;
  }
  const head = argv.slice(0, sep);
  const name = head[0];
  const ci = head.indexOf("--category");
  const category = ci >= 0 && (CATEGORIES as string[]).includes(head[ci + 1]) ? (head[ci + 1] as StepCategory) : categoryFor(name);
  const [cmd, ...cmdArgs] = argv.slice(sep + 1);
  const t = Date.now();
  const res = spawnSync(cmd, cmdArgs, { stdio: "inherit" });
  const durationSec = Math.round((Date.now() - t) / 1000);
  const state = readState();
  state.startedAt ||= new Date(t).toISOString();
  state.steps.push({ name, durationSec, category });
  writeFileSync(PHASES_FILE, JSON.stringify(state));
  if (res.error) {
    console.error(res.error.message);
    return 127;
  }
  return res.status ?? 1;
}

export async function cmdCiReport(flags: Flags): Promise<number> {
  let payload: { organization: string; runs: CiRunInput[] };
  try {
    const { organization, run } = buildReport(process.env, flags, readState());
    payload = { organization, runs: [run] };
  } catch (err) {
    console.error(`BuildWise ci-report: ${(err as Error).message}`);
    return flags.strict === true ? 1 : 0;
  }
  if (flags["dry-run"] === true) {
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }
  const url = (typeof flags.url === "string" ? flags.url : process.env.BUILDWISE_URL)?.replace(/\/+$/, "");
  const token = process.env.BUILDWISE_API_TOKEN;
  if (!url || !token) {
    console.error("BuildWise ci-report: set BUILDWISE_URL (or --url) and BUILDWISE_API_TOKEN");
    return flags.strict === true ? 1 : 0;
  }
  try {
    const res = await fetch(`${url}/api/ci/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    if (!res.ok) {
      console.error(`BuildWise ci-report: HTTP ${res.status} ${text.slice(0, 300)}`);
      return flags.strict === true ? 1 : 0;
    }
    const job = payload.runs[0].jobs[0];
    console.log(`BuildWise: reported ${payload.runs[0].provider} ${payload.runs[0].repository} job "${job.name}" (${job.durationSec}s, ${job.steps.length} phases)`);
    if (existsSync(PHASES_FILE)) unlinkSync(PHASES_FILE);
    return 0;
  } catch (err) {
    // Reporting must never fail the build
    console.error(`BuildWise ci-report: ${(err as Error).message}`);
    return flags.strict === true ? 1 : 0;
  }
}
