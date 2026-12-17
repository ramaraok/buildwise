import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";

/**
 * Function-level reachability for Go using govulncheck (golang.org/x/vuln).
 *
 * govulncheck builds the program's call graph and reports, for each vulnerability,
 * how deep the program reaches it:
 *   called   - a vulnerable function is reachable from the module's own code
 *   imported - a vulnerable package is imported, but no vulnerable function is called
 *   required - the module is in the build list, but the vulnerable package is not imported
 */

export type ReachabilityLevel = "called" | "imported" | "required";

export interface TraceFrame {
  module?: string;
  version?: string;
  package?: string;
  function?: string;
  receiver?: string;
  position?: { filename?: string; line?: number };
}

export interface GoVulnFinding {
  /** Module path ("stdlib" for the Go standard library). */
  module: string;
  version?: string;
  osvId: string;
  /** CVE / GHSA aliases of osvId. */
  aliases: string[];
  level: ReachabilityLevel;
  fixedVersion?: string;
  /** For "called": vulnerable function first, then callers up to the module's own code. */
  trace: TraceFrame[];
}

const RANK: Record<ReachabilityLevel, number> = { required: 0, imported: 1, called: 2 };

/** govulncheck -format json prints a stream of pretty-printed JSON objects. */
export function splitJsonStream(text: string): unknown[] {
  const out: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        out.push(JSON.parse(text.slice(start, i + 1)));
        start = -1;
      }
    }
  }
  return out;
}

/** One finding per (module, vulnerability), keeping the deepest reachability seen. */
export function parseGovulncheckOutput(text: string): GoVulnFinding[] {
  const aliases = new Map<string, string[]>();
  const best = new Map<string, GoVulnFinding>();

  for (const msg of splitJsonStream(text) as Array<Record<string, unknown>>) {
    const osv = msg.osv as { id: string; aliases?: string[] } | undefined;
    if (osv) aliases.set(osv.id, osv.aliases || []);

    const finding = msg.finding as { osv: string; fixed_version?: string; trace?: TraceFrame[] } | undefined;
    if (!finding?.trace?.length) continue;

    const top = finding.trace[0];
    const level: ReachabilityLevel = top.function ? "called" : top.package ? "imported" : "required";
    const key = `${top.module}|${finding.osv}`;
    const existing = best.get(key);
    if (existing && RANK[existing.level] >= RANK[level]) continue;

    best.set(key, {
      module: top.module || "unknown",
      version: top.version,
      osvId: finding.osv,
      aliases: [],
      level,
      fixedVersion: finding.fixed_version,
      trace: level === "called"
        ? finding.trace.map((f) => ({
            package: f.package,
            function: f.function,
            receiver: f.receiver,
            position: f.position ? { filename: f.position.filename, line: f.position.line } : undefined,
          }))
        : [],
    });
  }

  return Array.from(best.values()).map((f) => ({ ...f, aliases: aliases.get(f.osvId) || [] }));
}

export function findGovulncheck(): string | null {
  const candidates = [
    process.env.GOVULNCHECK,
    "govulncheck",
    join(process.env.GOPATH || join(homedir(), "go"), "bin", "govulncheck"),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (c.includes("/") && !existsSync(c)) continue;
    const probe = spawnSync(c, ["-version"], { encoding: "utf8" });
    if (probe.status === 0) return c;
  }
  return null;
}

/**
 * Run govulncheck in a Go module directory. Returns null when govulncheck is not
 * installed; throws when the analysis itself fails (e.g. the module does not build).
 */
export function runGovulncheck(moduleDir: string, binary = findGovulncheck()): GoVulnFinding[] | null {
  if (!binary) return null;
  const res = spawnSync(binary, ["-format", "json", "./..."], {
    cwd: moduleDir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  // With -format json, govulncheck exits 0 even when vulnerabilities are found.
  if (res.status !== 0) {
    throw new Error(`govulncheck failed in ${moduleDir}: ${(res.stderr || "").trim().split("\n").slice(-3).join(" ")}`);
  }
  return parseGovulncheckOutput(res.stdout);
}
