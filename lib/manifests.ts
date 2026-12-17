import { classifyPythonManifest } from "./python";

/** Build ecosystems BuildWise understands. Stored on Repository.manifestType as a comma-separated list. */
export type ManifestKind = "maven" | "gradle" | "go" | "python";

export interface ManifestFile {
  path: string;
  kind: ManifestKind;
}

// Directories whose manifests are vendored code, virtualenvs, build output or test fixtures,
// not the repository's own dependencies.
const IGNORED_DIR =
  /(^|\/)(node_modules|vendor|third_party|\.venv|venv|site-packages|\.tox|\.nox|target|testdata|fixtures|__fixtures__|\.git)\//;

// Sample, example and demo projects often pin old (even deliberately vulnerable)
// versions. They are not what the repository ships, so they are skipped unless
// BUILDWISE_INCLUDE_SAMPLES=true (web) or --include-samples (CLI/Action).
const SAMPLE_DIR = /(^|\/)(samples?|examples?|demos?)\//i;
export const SAMPLE_DIR_NAMES = ["sample", "samples", "example", "examples", "demo", "demos"];

export interface ManifestOptions {
  includeSamples?: boolean;
}

export function defaultManifestOptions(): ManifestOptions {
  return { includeSamples: process.env.BUILDWISE_INCLUDE_SAMPLES === "true" };
}

export function classifyManifest(path: string, opts: ManifestOptions = defaultManifestOptions()): ManifestKind | null {
  if (IGNORED_DIR.test(path)) return null;
  if (!opts.includeSamples && SAMPLE_DIR.test(path)) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name === "pom.xml") return "maven";
  if (name === "build.gradle" || name === "build.gradle.kts") return "gradle";
  if (name === "go.mod") return "go";
  if (classifyPythonManifest(path)) return "python";
  return null;
}

export function manifestKinds(manifestType: string | null | undefined): ManifestKind[] {
  if (!manifestType) return [];
  if (manifestType === "both") return ["maven", "gradle"]; // value written by older scans
  return manifestType.split(",").filter(Boolean) as ManifestKind[];
}

export function hasManifestKind(manifestType: string | null | undefined, ...kinds: ManifestKind[]): boolean {
  const have = manifestKinds(manifestType);
  return kinds.some((k) => have.includes(k));
}
