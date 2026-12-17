import { ManifestFile } from "@/lib/manifests";
import { parseBuildGradle, parseGoMod, parsePomXml } from "@/lib/parsers";
import {
  classifyPythonManifest,
  isExactPythonVersion,
  isLockfile,
  mergePythonDependencies,
  parsePythonFile,
} from "@/lib/python";
import { PythonDependency } from "@/types";

export interface CollectedDependency {
  groupId: string;
  artifactId: string;
  version: string;
  scope: string;
  ecosystem: string;
  /** Manifest files that declare or lock this dependency, relative to the repo root. */
  files: string[];
}

/** Reads one file of the repository; returns null if it cannot be read. */
export type FileReader = (path: string) => Promise<string | null>;

const MAX_FILES = { maven: 20, gradle: 20, go: 10, python: 30 } as const;

/**
 * Parse every manifest of one repository into a de-duplicated dependency list.
 * Shared by the web app (files read through the GitHub API) and the CLI (files
 * read from a local checkout).
 */
export async function collectDependencies(
  manifests: ManifestFile[],
  read: FileReader,
  onError: (path: string, err: unknown) => void = () => {}
): Promise<CollectedDependency[]> {
  const found: CollectedDependency[] = [];

  const readAndParse = async <T extends Omit<CollectedDependency, "files">>(
    path: string,
    parse: (content: string) => T[]
  ): Promise<T[]> => {
    const content = await read(path);
    if (!content) return [];
    try {
      return parse(content);
    } catch (err) {
      onError(path, err);
      return [];
    }
  };

  const of = (kind: keyof typeof MAX_FILES) =>
    manifests.filter((m) => m.kind === kind).slice(0, MAX_FILES[kind]);

  for (const f of of("maven")) {
    for (const d of await readAndParse(f.path, parsePomXml)) found.push({ ...d, files: [f.path] });
  }
  for (const f of of("gradle")) {
    for (const d of await readAndParse(f.path, parseBuildGradle)) found.push({ ...d, files: [f.path] });
  }
  for (const f of of("go")) {
    for (const d of await readAndParse(f.path, parseGoMod)) found.push({ ...d, files: [f.path] });
  }

  // Python: declared deps from manifests, exact versions from lockfiles, then merge.
  const declared: PythonDependency[] = [];
  const locked: PythonDependency[] = [];
  const pythonFiles = new Map<string, Set<string>>();
  for (const f of of("python")) {
    const kind = classifyPythonManifest(f.path);
    if (!kind) continue;
    const deps = await readAndParse(f.path, (c) => parsePythonFile(kind, c));
    for (const d of deps) {
      if (!pythonFiles.has(d.artifactId)) pythonFiles.set(d.artifactId, new Set());
      pythonFiles.get(d.artifactId)!.add(f.path);
    }
    (isLockfile(kind) ? locked : declared).push(...deps);
  }
  for (const d of mergePythonDependencies(declared, locked)) {
    found.push({ ...d, files: Array.from(pythonFiles.get(d.artifactId) || []) });
  }

  // One entry per package; prefer an exact version and remember every file.
  const byKey = new Map<string, CollectedDependency>();
  for (const dep of found) {
    const key = `${dep.ecosystem === "Gradle" ? "Maven" : dep.ecosystem}:${dep.groupId}:${dep.artifactId}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...dep, files: [...dep.files] });
      continue;
    }
    if (!isExactPythonVersion(existing.version) && isExactPythonVersion(dep.version)) {
      existing.version = dep.version;
    }
    for (const f of dep.files) if (!existing.files.includes(f)) existing.files.push(f);
  }
  return Array.from(byKey.values());
}
