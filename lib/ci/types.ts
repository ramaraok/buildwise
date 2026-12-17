/**
 * Provider-neutral CI data. Every CI system (GitHub Actions, GitLab CI, Jenkins,
 * CircleCI, ...) is normalized into these shapes before it is stored or analyzed.
 */

export type StepCategory = "dependencies" | "setup" | "build" | "test" | "other";

export interface CiStep {
  name: string;
  durationSec: number;
  category?: StepCategory;
}

export interface CiJob {
  name: string;
  /** Attempt this job belongs to (re-runs create new attempts) */
  attempt: number;
  /** Runner class: linux, windows, macos, self-hosted, or a provider-specific label */
  runner: string;
  /** Number of CPU cores when known (larger GitHub-hosted runners) */
  cores?: number;
  startedAt?: string;
  completedAt?: string;
  durationSec: number;
  conclusion?: string;
  steps: CiStep[];
}

export interface CiRunInput {
  provider: string;
  externalId: string;
  repository: string;
  workflow: string;
  event?: string | null;
  branch?: string | null;
  commitSha?: string | null;
  attempt?: number;
  conclusion?: string | null;
  startedAt: string;
  completedAt?: string | null;
  durationSec?: number;
  cacheConfigured?: boolean | null;
  jobs: CiJob[];
}

/** A stored run, as the analysis sees it */
export interface CiRunRecord {
  provider: string;
  externalId: string;
  repository: string;
  workflow: string;
  event: string | null;
  branch: string | null;
  commitSha: string | null;
  attempt: number;
  conclusion: string | null;
  startedAt: Date;
  completedAt: Date | null;
  durationSec: number;
  cacheConfigured: boolean | null;
  jobs: CiJob[];
}

export const KNOWN_PROVIDERS = [
  "github-actions",
  "gitlab",
  "jenkins",
  "circleci",
  "buildkite",
  "azure-pipelines",
  "bitbucket",
  "other",
] as const;
