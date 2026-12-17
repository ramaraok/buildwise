import { parse as parseToml } from "smol-toml";
import { PythonDependency } from "@/types";

/**
 * Python dependency parsing.
 *
 * Manifests (requirements*.txt, pyproject.toml, Pipfile) tell us which packages a
 * project depends on directly, usually as version ranges. Lockfiles (poetry.lock,
 * uv.lock, Pipfile.lock) tell us the exact versions that get installed, including
 * transitive packages. Vulnerability lookups need exact versions, so when a repo has
 * both we take versions from the lockfile and direct/indirect status from the manifest.
 */

export const PYPI_GROUP = "pypi";

export type PythonManifestKind =
  | "requirements"
  | "pyproject"
  | "pipfile"
  | "pipfile-lock"
  | "poetry-lock"
  | "uv-lock";

export function classifyPythonManifest(path: string): PythonManifestKind | null {
  const parts = path.split("/");
  const name = parts[parts.length - 1];
  const parent = parts.length > 1 ? parts[parts.length - 2] : "";

  if (name === "pyproject.toml") return "pyproject";
  if (name === "Pipfile") return "pipfile";
  if (name === "Pipfile.lock") return "pipfile-lock";
  if (name === "poetry.lock") return "poetry-lock";
  if (name === "uv.lock") return "uv-lock";
  // requirements.txt, requirements-dev.txt, requirements/base.txt, dev-requirements.txt
  if (/^(.*[-_.])?requirements([-_.].*)?\.txt$/i.test(name)) return "requirements";
  if (/^requirements$/i.test(parent) && name.endsWith(".txt")) return "requirements";
  return null;
}

export function isLockfile(kind: PythonManifestKind): boolean {
  return kind === "pipfile-lock" || kind === "poetry-lock" || kind === "uv-lock";
}

/** PEP 503 name normalization, which is also what OSV and PyPI expect. */
export function normalizePythonName(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, "-");
}

/** True for a concrete release like "2.31.0" or "1.0rc1"; false for ranges, wildcards and "unknown". */
export function isExactPythonVersion(version: string): boolean {
  return /^\d+(\.\d+)*((a|b|rc|\.post|\.dev)\d*)*(\+[a-z0-9.]+)?$/i.test(version.trim());
}

function dep(name: string, version: string, scope: string): PythonDependency {
  return {
    groupId: PYPI_GROUP,
    artifactId: normalizePythonName(name),
    version: version || "unknown",
    scope,
    ecosystem: "PyPI",
  };
}

/** Turn a specifier into the version we store: "==2.31.0" -> "2.31.0", ">=2,<3" stays as-is. */
function versionFromSpecifier(spec: string): string {
  const s = spec.trim();
  if (!s || s === "*") return "unknown";
  const exact = s.match(/^===?\s*([^\s,;*]+)$/);
  if (exact) return exact[1];
  return s.replace(/\s+/g, "");
}

/**
 * Parse one PEP 508 requirement string, e.g. `requests[socks]>=2.31 ; python_version>"3.8"`.
 * Returns null for direct URL / path references, which we cannot look up.
 */
export function parseRequirementString(req: string, scope: string): PythonDependency | null {
  const withoutMarker = req.split(";")[0].trim();
  if (!withoutMarker || withoutMarker.includes("://") || /\s@\s/.test(withoutMarker)) return null;

  const m = withoutMarker.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*\(?\s*([^)]*?)\s*\)?$/);
  if (!m) return null;
  return dep(m[1], versionFromSpecifier(m[3] || ""), scope);
}

export function parseRequirementsTxt(content: string, scope = "compile"): PythonDependency[] {
  const deps: PythonDependency[] = [];
  // Join backslash line continuations first.
  const lines = content.replace(/\\\r?\n/g, " ").split(/\r?\n/);

  for (const raw of lines) {
    let line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    // Options (-r, -c, -e, --index-url ...) and local paths are not packages.
    if (line.startsWith("-") || line.startsWith(".") || line.startsWith("/")) continue;
    // Strip trailing per-requirement options such as --hash=sha256:...
    line = line.replace(/\s+--[a-z-]+(=\S+)?/gi, "").trim();
    const d = parseRequirementString(line, scope);
    if (d) deps.push(d);
  }
  return deps;
}

type TomlTable = Record<string, unknown>;

function asTable(v: unknown): TomlTable | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as TomlTable) : undefined;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Poetry/Pipfile style table: { requests = "^2.31", django = { version = "4.2.*" } } */
function parseNameVersionTable(table: TomlTable | undefined, scope: string): PythonDependency[] {
  if (!table) return [];
  const deps: PythonDependency[] = [];
  for (const [name, value] of Object.entries(table)) {
    if (name.toLowerCase() === "python") continue;
    let spec = "";
    if (typeof value === "string") spec = value;
    else if (asTable(value)) {
      const t = value as TomlTable;
      if (t.git || t.path || t.url) continue;
      spec = typeof t.version === "string" ? t.version : "";
    } else if (Array.isArray(value)) {
      // Multiple-constraint form: take the first entry's version.
      const first = asTable(value[0]);
      spec = first && typeof first.version === "string" ? first.version : "";
    }
    deps.push(dep(name, versionFromSpecifier(spec), scope));
  }
  return deps;
}

export function parsePyprojectToml(content: string): PythonDependency[] {
  const doc = parseToml(content) as TomlTable;
  const deps: PythonDependency[] = [];
  const addReqs = (reqs: unknown, scope: string) => {
    for (const r of asStringArray(reqs)) {
      const d = parseRequirementString(r, scope);
      if (d) deps.push(d);
    }
  };

  // PEP 621
  const project = asTable(doc.project);
  if (project) {
    addReqs(project.dependencies, "compile");
    const optional = asTable(project["optional-dependencies"]);
    for (const reqs of Object.values(optional || {})) addReqs(reqs, "optional");
  }

  // PEP 735 dependency groups
  const groups = asTable(doc["dependency-groups"]);
  for (const reqs of Object.values(groups || {})) addReqs(reqs, "dev");

  const tool = asTable(doc.tool);

  // Poetry
  const poetry = asTable(tool?.poetry);
  if (poetry) {
    deps.push(...parseNameVersionTable(asTable(poetry.dependencies), "compile"));
    deps.push(...parseNameVersionTable(asTable(poetry["dev-dependencies"]), "dev"));
    const poetryGroups = asTable(poetry.group);
    for (const [groupName, group] of Object.entries(poetryGroups || {})) {
      const scope = groupName === "main" ? "compile" : "dev";
      deps.push(...parseNameVersionTable(asTable(asTable(group)?.dependencies), scope));
    }
  }

  // uv (legacy dev-dependencies key)
  addReqs(asTable(tool?.uv)?.["dev-dependencies"], "dev");

  return deps;
}

export function parsePipfile(content: string): PythonDependency[] {
  const doc = parseToml(content) as TomlTable;
  return [
    ...parseNameVersionTable(asTable(doc.packages), "compile"),
    ...parseNameVersionTable(asTable(doc["dev-packages"]), "dev"),
  ];
}

export function parsePipfileLock(content: string): PythonDependency[] {
  const doc = JSON.parse(content) as Record<string, Record<string, { version?: string }>>;
  const deps: PythonDependency[] = [];
  for (const [section, scope] of [["default", "compile"], ["develop", "dev"]] as const) {
    for (const [name, info] of Object.entries(doc[section] || {})) {
      if (info?.version) deps.push(dep(name, versionFromSpecifier(info.version), scope));
    }
  }
  return deps;
}

/** poetry.lock and uv.lock both use [[package]] tables with name + version. */
function parsePackageArrayLock(content: string, isUv: boolean): PythonDependency[] {
  const doc = parseToml(content) as TomlTable;
  const packages = Array.isArray(doc.package) ? doc.package : [];
  const deps: PythonDependency[] = [];
  for (const p of packages) {
    const pkg = asTable(p);
    if (!pkg || typeof pkg.name !== "string" || typeof pkg.version !== "string") continue;
    // uv.lock lists the project itself (and workspace members) as editable/virtual sources.
    const source = asTable(pkg.source);
    if (isUv && source && (source.editable !== undefined || source.virtual !== undefined)) continue;
    deps.push(dep(pkg.name, pkg.version, "locked"));
  }
  return deps;
}

export function parsePoetryLock(content: string): PythonDependency[] {
  return parsePackageArrayLock(content, false);
}

export function parseUvLock(content: string): PythonDependency[] {
  return parsePackageArrayLock(content, true);
}

export function parsePythonFile(kind: PythonManifestKind, content: string): PythonDependency[] {
  switch (kind) {
    case "requirements":
      return parseRequirementsTxt(content);
    case "pyproject":
      return parsePyprojectToml(content);
    case "pipfile":
      return parsePipfile(content);
    case "pipfile-lock":
      return parsePipfileLock(content);
    case "poetry-lock":
      return parsePoetryLock(content);
    case "uv-lock":
      return parseUvLock(content);
  }
}

const SCOPE_RANK: Record<string, number> = { compile: 0, optional: 1, dev: 2 };

/**
 * Combine everything found in one repository:
 * - a package declared in a manifest keeps its declared scope (compile beats optional beats dev)
 * - its version comes from a lockfile when one pins it, otherwise from the most specific declaration
 * - a package that only appears in a lockfile is a transitive dependency
 */
export function mergePythonDependencies(
  declared: PythonDependency[],
  locked: PythonDependency[]
): PythonDependency[] {
  const direct = new Map<string, PythonDependency>();
  for (const d of declared) {
    const existing = direct.get(d.artifactId);
    if (!existing) {
      direct.set(d.artifactId, { ...d });
      continue;
    }
    if ((SCOPE_RANK[d.scope] ?? 9) < (SCOPE_RANK[existing.scope] ?? 9)) existing.scope = d.scope;
    if (!isExactPythonVersion(existing.version) && isExactPythonVersion(d.version)) existing.version = d.version;
    else if (existing.version === "unknown") existing.version = d.version;
  }

  const result = new Map(direct);
  for (const l of locked) {
    const d = result.get(l.artifactId);
    if (d) {
      if (!isExactPythonVersion(d.version)) d.version = l.version;
    } else {
      result.set(l.artifactId, { ...l, scope: l.scope === "dev" ? "dev" : "transitive" });
    }
  }
  return Array.from(result.values());
}
