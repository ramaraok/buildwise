import { compareVersions, isConcreteVersion } from "@/lib/security";

export interface FixCve {
  cveId: string;
  severity: string;
  title: string;
  fixedVersion?: string | null;
  /** called | imported | required, when CI reachability analysis has run */
  reachability?: string | null;
  reachabilityTrace?: unknown;
}

export type BumpType = "major" | "minor" | "patch" | "unknown";

export interface FixPlan {
  fromVersion: string;
  /** Lowest version that fixes every fixable CVE, or null if nothing can be fixed by upgrading. */
  toVersion: string | null;
  fixed: FixCve[];
  /** CVEs with no released fix yet (they stay open after this upgrade). */
  unfixed: FixCve[];
  bump: BumpType;
  /** How likely the upgrade is to break callers, from the version jump. */
  breakingRisk: "low" | "medium" | "high";
  /**
   * When the full fix needs a major upgrade: the best upgrade that stays on the
   * current major line, and how many of the CVEs it fixes.
   */
  sameMajor?: { toVersion: string; fixedCount: number };
}

function core(v: string): number[] {
  return v.replace(/^v/, "").split(/[.\-+]/).map((p) => parseInt(p, 10)).filter((n) => !isNaN(n));
}

export function classifyBump(from: string, to: string): BumpType {
  const a = core(from);
  const b = core(to);
  if (a.length === 0 || b.length === 0) return "unknown";
  if ((a[0] ?? 0) !== (b[0] ?? 0)) return "major";
  if ((a[1] ?? 0) !== (b[1] ?? 0)) return "minor";
  return "patch";
}

export function breakingRiskOf(from: string, bump: BumpType): FixPlan["breakingRisk"] {
  if (bump === "major" || bump === "unknown") return "high";
  // Under semver, 0.x minor releases may contain breaking changes.
  if (bump === "minor") return core(from)[0] === 0 ? "medium" : "low";
  return "low";
}

/** Pick the upgrade target: the highest per-CVE fix version, which covers all of them. */
export function planFix(fromVersion: string, cves: FixCve[]): FixPlan {
  const fixable = cves.filter(
    (c) => c.fixedVersion && isConcreteVersion(c.fixedVersion) && compareVersions(c.fixedVersion, fromVersion) > 0
  );
  const toVersion = fixable.length
    ? fixable.map((c) => c.fixedVersion!).sort(compareVersions)[fixable.length - 1]
    : null;

  const bump = toVersion ? classifyBump(fromVersion, toVersion) : "unknown";

  let sameMajor: FixPlan["sameMajor"];
  if (bump === "major") {
    const sameLine = fixable.filter((c) => classifyBump(fromVersion, c.fixedVersion!) !== "major");
    if (sameLine.length) {
      const best = sameLine.map((c) => c.fixedVersion!).sort(compareVersions)[sameLine.length - 1];
      sameMajor = { toVersion: best, fixedCount: sameLine.length };
    }
  }

  return {
    sameMajor,
    fromVersion,
    toVersion,
    fixed: fixable,
    unfixed: cves.filter((c) => !fixable.includes(c)),
    bump,
    breakingRisk: breakingRiskOf(fromVersion, bump),
  };
}

/** Deterministic branch name, so asking twice reuses the same branch/PR instead of opening a duplicate. */
export function fixBranchName(ecosystem: string, packageName: string, toVersion: string): string {
  const safe = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `buildwise/fix-${safe(ecosystem)}-${safe(packageName)}-${safe(toVersion)}`;
}
