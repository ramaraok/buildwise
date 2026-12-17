import { StepCategory } from "./types";

// Step names are free text, so these are heuristics. They cover the common
// actions and commands; a CI that reports explicit categories (ci-report --phase)
// is used as-is.
const DEPENDENCY_STEP =
  /(\binstall\b|download|restore|dependenc|\bdeps\b|go mod (download|tidy)|go get\b|pip(env)? (install|sync)|poetry install|uv sync|npm (ci|install)|yarn( install)?$|pnpm install|bundle install|mvn .*(dependency:|go-offline|resolve)|gradle.*(dependencies|resolve)|composer install|cargo fetch|setup-(go|python|java|node|dotnet|ruby|gradle|uv))/i;
const SETUP_STEP = /^(set up job|complete job|post |checkout|run actions\/checkout|.*actions\/checkout|.*setup-|.*\bcache\b|initialize containers|stop containers)/i;
const TEST_STEP = /(\btest|pytest|go test|jest|junit|\bspec\b|e2e|integration)/i;
const BUILD_STEP = /(\bbuild\b|compile|\bmake\b|package|assemble|bundle|docker build|go vet|lint)/i;

export function classifyStep(name: string): StepCategory {
  if (DEPENDENCY_STEP.test(name)) return "dependencies";
  if (SETUP_STEP.test(name)) return "setup";
  if (TEST_STEP.test(name)) return "test";
  if (BUILD_STEP.test(name)) return "build";
  return "other";
}

/** Map a GitHub Actions runner label set to a runner class and core count. */
export function classifyRunner(labels: string[], runnerName?: string | null): { runner: string; cores?: number } {
  const all = labels.map((l) => l.toLowerCase());
  if (all.includes("self-hosted")) return { runner: "self-hosted" };
  const joined = all.join(" ");
  const coreMatch = joined.match(/(\d+)[-_ ]?(?:cores?|vcpu|cpu)/);
  const cores = coreMatch ? parseInt(coreMatch[1], 10) : undefined;
  if (/macos|mac-|osx/.test(joined)) return { runner: "macos", cores };
  if (/windows/.test(joined)) return { runner: "windows", cores };
  if (/ubuntu|linux/.test(joined)) return { runner: "linux", cores };
  // GitHub-hosted runners are named "GitHub Actions N"; anything else is unknown.
  if (runnerName && /^github actions/i.test(runnerName)) return { runner: "linux", cores };
  return { runner: all[0] || "unknown", cores };
}

/**
 * Does a GitHub Actions workflow file cache dependencies?
 * true / false when we can tell, null when the workflow installs nothing we recognize.
 */
export function workflowCachesDependencies(yaml: string): boolean | null {
  const text = yaml.replace(/#.*$/gm, "");
  if (/uses:\s*actions\/cache(\/restore)?@/.test(text)) return true;
  if (/cache-from:\s*\S/.test(text)) return true; // docker/build-push-action layer cache
  if (/uses:\s*gradle\/actions\/setup-gradle@|uses:\s*gradle\/gradle-build-action@/.test(text)) return true;
  // setup-go caches by default from v4 unless `cache: false`
  if (/uses:\s*actions\/setup-go@v([4-9]|\d{2})/.test(text) && !/cache:\s*false/.test(text)) return true;
  if (/uses:\s*astral-sh\/setup-uv@[^\n]*[\s\S]{0,200}?enable-cache:\s*true/.test(text)) return true;
  if (/uses:\s*actions\/setup-(node|python|java|dotnet)@[^\n]*[\s\S]{0,300}?\bcache:\s*['"]?(?!false)\w+/.test(text)) return true;
  if (/uses:\s*ruby\/setup-ruby@[^\n]*[\s\S]{0,300}?bundler-cache:\s*true/.test(text)) return true;
  const installs = /(setup-(go|python|java|node|dotnet|ruby|uv)|npm (ci|install)|pip install|poetry install|uv sync|mvn |gradle|go (mod|build|test)|bundle install|cargo )/.test(text);
  return installs ? false : null;
}
