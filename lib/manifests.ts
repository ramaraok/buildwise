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

export function classifyManifest(path: string): ManifestKind | null {
  if (IGNORED_DIR.test(path)) return null;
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
