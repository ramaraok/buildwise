import { FixCve, FixPlan } from "./plan";

export interface ReachabilityFrame {
  function?: string;
  receiver?: string;
  package?: string;
  position?: { filename?: string; line?: number };
}

export interface ImpactInput {
  repoFullName: string;
  ecosystem: string;
  packageName: string;
  scope: string;
  plan: FixPlan & { toVersion: string };
  filesChanged: string[];
  /** How the change was produced: API text edit, or the package manager in CI. */
  method: "api" | "ci";
  trigger: "manual" | "auto";
  requestedBy?: string;
  /** Other repositories in the org that use the same package, with their versions. */
  otherRepos?: Array<{ fullName: string; version: string }>;
  /** Extra steps a reviewer must do or check (e.g. go mod tidy). */
  followUps?: string[];
}

const REACH_LABEL: Record<string, string> = {
  called: "**Called**: your code calls the vulnerable function",
  imported: "Imported: the vulnerable package is imported, but the vulnerable function is not called",
  required: "Not imported: the module is a dependency, but the vulnerable package is not used",
};

function packageLinks(ecosystem: string, name: string, from: string, to: string): string[] {
  if (ecosystem === "PyPI") {
    return [`[${name} ${to} on PyPI](https://pypi.org/project/${name}/${to}/)`];
  }
  if (ecosystem === "Go") {
    const v = (x: string) => (x.startsWith("v") ? x : `v${x}`);
    const links = [`[pkg.go.dev](https://pkg.go.dev/${name}@${v(to)})`];
    const gh = name.match(/^github\.com\/([^/]+\/[^/]+)/);
    if (gh) links.push(`[Changes ${v(from)}...${v(to)}](https://github.com/${gh[1]}/compare/${v(from)}...${v(to)})`);
    if (name.startsWith("golang.org/x/")) {
      const repo = name.split("/")[2];
      links.push(`[Changes ${v(from)}...${v(to)}](https://github.com/golang/${repo}/compare/${v(from)}...${v(to)})`);
    }
    return links;
  }
  const [g, a] = name.split(":");
  return [`[Maven Central](https://central.sonatype.com/artifact/${g}/${a}/${to})`];
}

function frame(f: ReachabilityFrame): string {
  const fn = f.receiver ? `${f.receiver}.${f.function}` : f.function || f.package || "?";
  const pos = f.position?.filename ? ` (${f.position.filename}${f.position.line ? `:${f.position.line}` : ""})` : "";
  return `\`${fn}\`${pos}`;
}

function reachabilityCell(c: FixCve): string {
  if (!c.reachability) return "Not analyzed";
  if (c.reachability === "called") return "**Called**";
  return c.reachability === "imported" ? "Imported, not called" : "Not imported";
}

export function fixTitle(packageName: string, from: string, to: string): string {
  return `fix(deps): bump ${packageName} from ${from} to ${to} (security)`;
}

/** Markdown body for a fix PR: what is fixed, how risky the change is, and what to check. */
export function renderImpactAnalysis(i: ImpactInput): string {
  const { plan } = i;
  const lines: string[] = [];
  const triggerText =
    i.trigger === "manual"
      ? `Requested by ${i.requestedBy || "a maintainer"} in BuildWise.`
      : "Opened automatically by the BuildWise auto-fix policy.";

  lines.push(`Upgrades **${i.packageName}** from \`${plan.fromVersion}\` to \`${plan.toVersion}\` to fix ${plan.fixed.length} known vulnerabilit${plan.fixed.length === 1 ? "y" : "ies"}. ${triggerText}`);
  lines.push("");

  lines.push("### Vulnerabilities fixed");
  lines.push("| ID | Severity | Reachability | Fixed in | Summary |");
  lines.push("|---|---|---|---|---|");
  const SEV: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
  const REACH: Record<string, number> = { called: 3, imported: 2, required: 1 };
  const ordered = [...plan.fixed].sort(
    (a, b) =>
      (REACH[b.reachability || ""] ?? 0) - (REACH[a.reachability || ""] ?? 0) ||
      (SEV[b.severity] ?? 0) - (SEV[a.severity] ?? 0)
  );
  const MAX_ROWS = 25;
  for (const c of ordered.slice(0, MAX_ROWS)) {
    lines.push(`| ${c.cveId} | ${c.severity} | ${reachabilityCell(c)} | ${c.fixedVersion} | ${(c.title || "").replace(/\|/g, "\\|").slice(0, 120)} |`);
  }
  if (ordered.length > MAX_ROWS) {
    const rest = ordered.slice(MAX_ROWS);
    const counts = rest.reduce((m: Record<string, number>, c) => ((m[c.severity] = (m[c.severity] || 0) + 1), m), {});
    lines.push(`| ... | ${Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ")} | | | ${rest.length} more, not shown |`);
  }
  if (plan.unfixed.length) {
    lines.push("");
    lines.push(`**Still open after this upgrade** (no fixed release yet): ${plan.unfixed.map((c) => `${c.cveId} (${c.severity})`).join(", ")}`);
  }
  lines.push("");

  lines.push("### Impact analysis");
  const riskText = {
    low: "low: patch or minor release, normally backward compatible",
    medium: "medium: a 0.x minor release, which semver allows to break APIs",
    high: "high: a major release; expect breaking API changes",
  }[plan.breakingRisk];
  lines.push(`- **Upgrade type:** ${plan.bump} (${plan.fromVersion} → ${plan.toVersion}); breaking-change risk ${riskText}`);
  if (plan.sameMajor) {
    lines.push(`- **Lower-risk alternative:** staying on the current major line, \`${plan.sameMajor.toVersion}\` fixes ${plan.sameMajor.fixedCount} of ${plan.fixed.length}; the rest are only fixed in newer major versions`);
  }
  lines.push(`- **Dependency type:** ${i.scope === "transitive" || i.scope === "indirect" ? "transitive (pulled in by another dependency)" : `direct (${i.scope})`}`);

  const called = plan.fixed.filter((c) => c.reachability === "called");
  if (called.length) {
    lines.push(`- **Reachability:** ${REACH_LABEL.called}. Call paths:`);
    for (const c of called.slice(0, 5)) {
      const trace = (c.reachabilityTrace as ReachabilityFrame[] | undefined) || [];
      if (trace.length) lines.push(`  - ${c.cveId}: ${trace.map(frame).reverse().join(" → ")}`);
    }
  } else if (plan.fixed.some((c) => c.reachability)) {
    const levels = Array.from(new Set(plan.fixed.map((c) => c.reachability).filter(Boolean))) as string[];
    lines.push(`- **Reachability:** ${levels.map((l) => REACH_LABEL[l] || l).join("; ")}. This lowers urgency, but the upgrade still removes the vulnerable code.`);
  } else {
    lines.push("- **Reachability:** not analyzed for this repository (function-level analysis currently runs for Go in the BuildWise CI action).");
  }

  lines.push(`- **Files changed:** ${i.filesChanged.map((f) => `\`${f}\``).join(", ")} (${i.method === "ci" ? "updated by the package manager in CI" : "text edit through the GitHub API"})`);
  if (i.otherRepos?.length) {
    const shown = i.otherRepos.slice(0, 10).map((r) => `${r.fullName} (${r.version})`).join(", ");
    lines.push(`- **Also used in ${i.otherRepos.length} other repo${i.otherRepos.length === 1 ? "" : "s"}:** ${shown}${i.otherRepos.length > 10 ? ", ..." : ""}`);
  }
  lines.push(`- **Release notes:** ${packageLinks(i.ecosystem, i.packageName, plan.fromVersion, plan.toVersion).join(" · ")}`);
  lines.push("");

  lines.push("### Before merging");
  lines.push("- [ ] CI is green (build and tests)");
  if (plan.breakingRisk !== "low") lines.push("- [ ] Release notes reviewed for breaking changes");
  for (const f of i.followUps || []) lines.push(`- [ ] ${f}`);
  lines.push("");
  lines.push("<sub>Generated by BuildWise.</sub>");
  return lines.join("\n");
}
