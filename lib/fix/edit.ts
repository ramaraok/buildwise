import { normalizePythonName } from "@/lib/python";
import { compareVersions } from "@/lib/security";

/**
 * Text edits that bump one dependency in one manifest, without running any build
 * tool. Each editor returns the new file content, or a reason it cannot make the
 * change safely (e.g. the version is managed by a parent POM, or lives in a lockfile
 * that only the package manager can regenerate).
 */
export type EditResult = { content: string } | { unsupported: string };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------- Maven

export function editPomXml(content: string, groupId: string, artifactId: string, to: string): EditResult {
  const depRe = /<dependency>([\s\S]*?)<\/dependency>/g;
  let m: RegExpExecArray | null;
  while ((m = depRe.exec(content)) !== null) {
    const block = m[1];
    const g = block.match(/<groupId>\s*([^<]+?)\s*<\/groupId>/)?.[1];
    const a = block.match(/<artifactId>\s*([^<]+?)\s*<\/artifactId>/)?.[1];
    if (g !== groupId || a !== artifactId) continue;

    const version = block.match(/<version>\s*([^<]+?)\s*<\/version>/)?.[1];
    if (!version) {
      return { unsupported: "version is inherited from a parent POM or BOM; override it in <dependencyManagement>" };
    }

    const prop = version.match(/^\$\{(.+)\}$/)?.[1];
    if (prop) {
      const propRe = new RegExp(`(<${escapeRe(prop)}>)\\s*[^<]+?\\s*(</${escapeRe(prop)}>)`);
      if (!propRe.test(content)) {
        return { unsupported: `version comes from property \${${prop}} defined outside this file` };
      }
      return { content: content.replace(propRe, `$1${to}$2`) };
    }

    const start = m.index + "<dependency>".length;
    const newBlock = block.replace(/(<version>)\s*[^<]+?\s*(<\/version>)/, `$1${to}$2`);
    return { content: content.slice(0, start) + newBlock + content.slice(start + block.length) };
  }
  return { unsupported: `${groupId}:${artifactId} is not declared in this pom.xml` };
}

// ---------------------------------------------------------------- Gradle

export function editGradle(
  content: string,
  groupId: string,
  artifactId: string,
  from: string,
  to: string
): EditResult {
  const g = escapeRe(groupId);
  const a = escapeRe(artifactId);
  let changed = content;

  // "group:artifact:1.2.3" (optionally with :classifier or @ext)
  changed = changed.replace(
    new RegExp(`(['"]${g}:${a}:)${escapeRe(from)}((?::[^'"@]+)?(?:@[^'"]+)?['"])`, "g"),
    `$1${to}$2`
  );
  // group: 'g', name: 'a', version: '1.2.3'   (Groovy map or Kotlin named args)
  changed = changed.replace(
    new RegExp(`(group\\s*[:=]\\s*['"]${g}['"]\\s*,\\s*name\\s*[:=]\\s*['"]${a}['"]\\s*,\\s*version\\s*[:=]\\s*['"])${escapeRe(from)}(['"])`, "g"),
    `$1${to}$2`
  );

  if (changed !== content) return { content: changed };
  return {
    unsupported:
      "version is not a literal in this file (variable, version catalog or platform); update it where it is defined",
  };
}

// ---------------------------------------------------------------- Go

const goVersion = (v: string) => (v.startsWith("v") ? v : `v${v}`);

export function editGoMod(content: string, modulePath: string, from: string, to: string): EditResult {
  const re = new RegExp(`^(\\s*(?:require\\s+)?${escapeRe(modulePath)}\\s+)${escapeRe(goVersion(from))}(\\b)`, "m");
  if (!re.test(content)) return { unsupported: `${modulePath} ${goVersion(from)} is not required in this go.mod` };
  return { content: content.replace(re, `$1${goVersion(to)}$2`) };
}

/**
 * go.sum lines for module@version from the public checksum database. Adding them
 * lets `go build` verify the new version; if the upgrade pulls in new transitive
 * modules, `go mod tidy` is still needed (the CI fixer runs it).
 */
export async function fetchGoSumLines(modulePath: string, version: string): Promise<string[]> {
  const escaped = modulePath.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);
  const res = await fetch(`https://sum.golang.org/lookup/${escaped}@${goVersion(version)}`);
  if (!res.ok) throw new Error(`sum.golang.org lookup failed for ${modulePath}@${version}: ${res.status}`);
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith(`${modulePath} ${goVersion(version)}`) && l.includes(" h1:"));
}

export function addGoSumLines(goSum: string, lines: string[]): string {
  const existing = new Set(goSum.split("\n"));
  const missing = lines.filter((l) => !existing.has(l));
  if (missing.length === 0) return goSum;
  return (goSum.endsWith("\n") || goSum === "" ? goSum : goSum + "\n") + missing.join("\n") + "\n";
}

// ---------------------------------------------------------------- Python

/**
 * New specifier that requires at least `to`, or null if it cannot be done safely.
 * Supports `==X` and `>=X` (optionally with an upper bound that still allows `to`).
 */
export function bumpPythonSpecifier(spec: string, to: string): string | null {
  const s = spec.replace(/\s+/g, "");
  if (/^===?[^,]+$/.test(s)) return `==${to}`;
  // Poetry caret: ^2.19 allows <3.0.0 (or <0.(n+1) for 0.x), so stay inside that range.
  const caret = s.match(/^\^(\d+)(?:\.(\d+))?/);
  if (caret) {
    const [toMajor, toMinor] = to.split(".").map((n) => parseInt(n, 10));
    const sameRange = toMajor === parseInt(caret[1], 10) && (toMajor !== 0 || toMinor === parseInt(caret[2] ?? "0", 10));
    return sameRange && !s.includes(",") ? `^${to}` : null;
  }
  const m = s.match(/^>=([^,]+)(,<=?([^,]+))?$/);
  if (m) {
    const upper = m[3];
    if (upper && compareVersions(to, upper) >= 0) return null;
    return `>=${to}${m[2] || ""}`;
  }
  return null;
}

/** Edit `name<spec>` requirement strings in requirements files or pyproject `dependencies` arrays. */
function editRequirementStrings(content: string, name: string, to: string, quoted: boolean): EditResult {
  const target = normalizePythonName(name);
  let reason = `${name} is not declared in this file`;
  let changed = false;

  const lineRe = quoted
    ? /(["'])([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*([^"';]*?)(\s*;[^"']*)?\1/g
    : /^(\s*)([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*([^;#\s][^;#]*?)?(\s*(?:;|#|--hash|$).*)$/gm;

  const out = content.replace(lineRe, (whole, p1, pkg, extras = "", spec = "", rest = "") => {
    if (normalizePythonName(pkg) !== target) return whole;
    const bumped = bumpPythonSpecifier(spec || "", to);
    if (!bumped) {
      reason = spec
        ? `specifier "${spec.trim()}" cannot be raised to ${to} automatically`
        : `${name} is unpinned here; the installed version comes from a lockfile or the resolver`;
      return whole;
    }
    changed = true;
    return quoted ? `${p1}${pkg}${extras}${bumped}${rest}${p1}` : `${p1}${pkg}${extras}${bumped}${rest}`;
  });
  return changed ? { content: out } : { unsupported: reason };
}

export function editRequirementsTxt(content: string, name: string, to: string): EditResult {
  return editRequirementStrings(content, name, to, false);
}

export function editPyprojectToml(content: string, name: string, to: string): EditResult {
  // PEP 621 / PEP 735 arrays of requirement strings
  const pep621 = editRequirementStrings(content, name, to, true);
  if ("content" in pep621) return pep621;
  // Poetry / Pipfile style:  name = "==1.2.3"  or  name = { version = "==1.2.3", ... }
  const table = editNameVersionTable(content, name, to);
  if (table && "content" in table) return table;
  return pep621.unsupported.includes("not declared") && table ? table : pep621;
}

export function editPipfile(content: string, name: string, to: string): EditResult {
  return editNameVersionTable(content, name, to) ?? { unsupported: `${name} is not declared in this Pipfile` };
}

function editNameVersionTable(content: string, name: string, to: string): EditResult | null {
  const target = normalizePythonName(name);
  let changed = false;
  let blocked: string | null = null;
  const out = content.replace(
    /^(\s*["']?)([A-Za-z0-9][A-Za-z0-9._-]*)(["']?\s*=\s*(?:\{[^}\n]*?version\s*=\s*)?["'])([^"']*)(["'])/gm,
    (whole, pre, pkg, mid, spec, post) => {
      if (normalizePythonName(pkg) !== target) return whole;
      const bumped = bumpPythonSpecifier(spec, to);
      if (!bumped) {
        blocked = `constraint "${spec}" cannot be raised to ${to} automatically`;
        return whole;
      }
      changed = true;
      return `${pre}${pkg}${mid}${bumped}${post}`;
    }
  );
  if (changed) return { content: out };
  return blocked ? { unsupported: blocked } : null;
}
