import { SEVERITY_RANK } from "@/lib/security";
import { FixPlan } from "./plan";

/**
 * Policy for opening fix PRs without a person asking. Disabled by default: today
 * fixes are opened only when a person clicks Fix (web) or dispatches the workflow
 * (CI). Turning `enabled` on lets `buildwise fix --auto` open PRs for the findings
 * that pass every rule below, at most `maxPrs` per run.
 */
export interface AutoFixPolicy {
  enabled: boolean;
  /** Only fix vulnerabilities at or above this severity. */
  minSeverity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  /** Only fix when analysis shows the vulnerable function is called (Go today). */
  requireReachable: boolean;
  /** Allow major-version upgrades (likely breaking). */
  allowMajor: boolean;
  /** Cap on PRs opened in one run, to avoid flooding repos. */
  maxPrs: number;
}

export const DEFAULT_AUTO_FIX_POLICY: AutoFixPolicy = {
  enabled: false,
  minSeverity: "HIGH",
  requireReachable: false,
  allowMajor: false,
  maxPrs: 5,
};

export function loadAutoFixPolicy(env: Record<string, string | undefined> = process.env): AutoFixPolicy {
  const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : v === "true" || v === "1");
  const severity = (env.BUILDWISE_AUTOFIX_MIN_SEVERITY || "").toUpperCase();
  return {
    enabled: bool(env.BUILDWISE_AUTOFIX_ENABLED, DEFAULT_AUTO_FIX_POLICY.enabled),
    minSeverity: (severity in SEVERITY_RANK ? severity : DEFAULT_AUTO_FIX_POLICY.minSeverity) as AutoFixPolicy["minSeverity"],
    requireReachable: bool(env.BUILDWISE_AUTOFIX_REQUIRE_REACHABLE, DEFAULT_AUTO_FIX_POLICY.requireReachable),
    allowMajor: bool(env.BUILDWISE_AUTOFIX_ALLOW_MAJOR, DEFAULT_AUTO_FIX_POLICY.allowMajor),
    maxPrs: parseInt(env.BUILDWISE_AUTOFIX_MAX_PRS || "", 10) || DEFAULT_AUTO_FIX_POLICY.maxPrs,
  };
}

/** Why a fix is (or is not) allowed to run without a person asking. */
export function autoFixDecision(plan: FixPlan, policy: AutoFixPolicy): { eligible: boolean; reason: string } {
  if (!policy.enabled) return { eligible: false, reason: "auto-fix is disabled" };
  if (!plan.toVersion) return { eligible: false, reason: "no fixed version available" };
  if (plan.bump === "major" && !policy.allowMajor) return { eligible: false, reason: "major upgrade needs a person" };

  const relevant = plan.fixed.filter((c) => (SEVERITY_RANK[c.severity] ?? 0) >= SEVERITY_RANK[policy.minSeverity]);
  if (relevant.length === 0) return { eligible: false, reason: `nothing at or above ${policy.minSeverity}` };
  if (policy.requireReachable && !relevant.some((c) => c.reachability === "called")) {
    return { eligible: false, reason: "vulnerable code is not called" };
  }
  return { eligible: true, reason: `${relevant.length} ${policy.minSeverity}+ vulnerabilit${relevant.length === 1 ? "y" : "ies"}` };
}
