"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

interface ReportData {
  org: string;
  generatedAt: string;
  repos: { total: number; java: number; go: number; python?: number };
  dependencies: { total: number; shared: number };
  cost: {
    redundantBuildsPerDay: number;
    redundancyPercentage: number;
    avgBuildDuration: number;
    buildsPerDay: number;
    costPerMinute: number;
    wastedMinutesPerDay: number;
    dailyWaste: number;
    monthlyWaste: number;
    annualWaste: number;
    savings50: number;
    savings70: number;
    inputBasis?: { duration: string; builds: string; cost: string };
  };
  measured: null | {
    windowDays: number;
    runs: number;
    minutesPerMonth: number;
    costPerMonth: number;
    avgRunMinutes: number;
    wasteMinutesPerMonth: number;
    wasteCostPerMonth: number;
    dependencyMinutesPerMonth: number;
    cacheSavingsPerMonth: number;
    orgCacheCostPerMonth: number;
    providers: Array<{ provider: string; minutes: number; cost: number }>;
    waste: Record<"duplicate" | "retry" | "superseded", { minutes: number; cost: number }>;
    recommendations: Array<{ kind: string; repository: string; workflow: string; costPerMonth: number; minutesPerMonth: number; fix: string }>;
  };
  security: {
    totalCves: number;
    criticalCves: number;
    highCves: number;
    mediumCves: number;
    lowCves: number;
    eolCount: number;
    eosCount: number;
    abandonedCount: number;
  };
  topRedundant: Array<{
    groupId: string;
    artifactId: string;
    repoCount: number;
    redundantBuilds: number;
    monthlyWaste: number;
  }>;
  upgradePriorities: Array<{
    groupId: string;
    artifactId: string;
    currentVersion: string;
    latestVersion: string;
    riskScore: number;
    cveCount: number;
    criticalCveCount: number;
    isEol: boolean;
    isAbandoned: boolean;
    issues: string[];
    recommendedAction: string;
    ecosystem: string;
    repoCount: number;
  }>;
}

interface Props {
  orgName: string;
  searchParams: { duration?: string; builds?: string; cost?: string; days?: string };
}

export default function ReportContent({ orgName, searchParams }: Props) {
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams();
    if (searchParams.duration) params.set("duration", searchParams.duration);
    if (searchParams.builds) params.set("builds", searchParams.builds);
    if (searchParams.cost) params.set("cost", searchParams.cost);
    if (searchParams.days) params.set("days", searchParams.days);

    fetch(`/api/report/${encodeURIComponent(orgName)}?${params}`)
      .then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || "Failed to load report");
        }
        return r.json();
      })
      .then(setData)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [orgName, searchParams]);

  const fmt = (n: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(n);

  function getRiskBadgeClass(score: number): string {
    if (score >= 100) return "bg-red-100 text-red-800 border border-red-300";
    if (score >= 50) return "bg-orange-100 text-orange-800 border border-orange-300";
    if (score >= 20) return "bg-yellow-100 text-yellow-800 border border-yellow-300";
    return "bg-green-100 text-green-800 border border-green-300";
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto" />
          <p className="mt-3 text-gray-500">Loading report...</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-red-600 text-lg">{error || "No data found"}</p>
          <p className="text-gray-500 mt-2">Make sure you have scanned this organization first.</p>
          <Link href="/" className="mt-4 inline-block text-blue-600 underline">
            Go to dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white dark:bg-gray-950 text-gray-900 dark:text-white">
      {/* Print button - hidden when printing */}
      <div className="print:hidden sticky top-0 z-10 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-800 px-6 py-3 flex items-center justify-between">
        <Link href="/" className="flex items-center gap-1">
          <span className="text-xl font-black text-blue-600">Build</span>
          <span className="text-xl font-black text-gray-900 dark:text-white">Wise</span>
        </Link>
        <button
          onClick={() => window.print()}
          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
          </svg>
          Export PDF
        </button>
      </div>

      <div className="max-w-5xl mx-auto px-6 py-10 space-y-12">
        {/* Header */}
        <header className="text-center border-b border-gray-200 dark:border-gray-800 pb-8">
          <div className="flex items-center justify-center gap-1 mb-3">
            <span className="text-3xl font-black text-blue-600">Build</span>
            <span className="text-3xl font-black">Wise</span>
          </div>
          <h1 className="text-2xl font-bold text-gray-700 dark:text-gray-300">
            Build Efficiency and Security Risks
          </h1>
          <h2 className="text-4xl font-black mt-1">{data.org}</h2>
          <p className="text-gray-500 mt-2 text-sm">
            Generated {new Date(data.generatedAt).toLocaleDateString("en-US", {
              year: "numeric",
              month: "long",
              day: "numeric",
            })}
          </p>
        </header>

        {/* Repository Summary */}
        <section>
          <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">
            Repository Summary
          </h2>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            {[
              { label: "Total Repos Scanned", value: data.repos.total },
              { label: "Java Repos", value: data.repos.java },
              { label: "Go Repos", value: data.repos.go },
              { label: "Python Repos", value: data.repos.python ?? 0 },
              { label: "Total Dependencies", value: data.dependencies.total },
              { label: "Shared Dependencies", value: data.dependencies.shared },
              {
                label: "Build Redundancy",
                value: `${data.cost.redundancyPercentage}%`,
              },
              {
                label: "Redundant Builds/Day",
                value: data.cost.redundantBuildsPerDay.toLocaleString(),
              },
            ].map((s) => (
              <div
                key={s.label}
                className="bg-gray-50 dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700"
              >
                <p className="text-xs text-gray-500 dark:text-gray-400">{s.label}</p>
                <p className="text-2xl font-black mt-1 text-blue-600">{s.value}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Measured CI */}
        {data.measured && (
          <section className="rounded-2xl p-8 border border-gray-200 dark:border-gray-800">
            <h2 className="text-xl font-bold mb-1 text-gray-800 dark:text-gray-200">Measured CI Cost</h2>
            <p className="text-xs text-gray-500 mb-6">
              From {data.measured.runs} recorded CI runs in the last {data.measured.windowDays} days, scaled to a month ·{" "}
              {data.measured.providers.map((p) => p.provider).join(", ")}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
              {[
                ["CI minutes / month", Math.round(data.measured.minutesPerMonth).toLocaleString()],
                ["CI cost / month", fmt(data.measured.costPerMonth)],
                ["Measured waste / month", fmt(data.measured.wasteCostPerMonth)],
                ["Dependency install time", `${Math.round(data.measured.dependencyMinutesPerMonth)} min/mo`],
              ].map(([label, value]) => (
                <div key={label} className="bg-gray-50 dark:bg-gray-800 rounded-xl p-4">
                  <p className="text-xs text-gray-500">{label}</p>
                  <p className="text-2xl font-black mt-1 text-blue-600">{value}</p>
                </div>
              ))}
            </div>
            <table className="w-full text-sm mt-6">
              <tbody>
                {[
                  ["Same commit built twice", data.measured.waste.duplicate],
                  ["Re-runs (flaky jobs)", data.measured.waste.retry],
                  ["Stale runs not cancelled", data.measured.waste.superseded],
                ].map(([label, a]) => {
                  const amount = a as { minutes: number; cost: number };
                  return (
                    <tr key={label as string} className="border-b border-gray-200 dark:border-gray-700">
                      <td className="py-1.5">{label as string}</td>
                      <td className="py-1.5 text-right">{Math.round(amount.minutes)} min/mo</td>
                      <td className="py-1.5 text-right font-semibold">{fmt(amount.cost)}</td>
                    </tr>
                  );
                })}
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  <td className="py-1.5">Caching dependencies (estimated)</td>
                  <td />
                  <td className="py-1.5 text-right font-semibold">{fmt(data.measured.cacheSavingsPerMonth)}</td>
                </tr>
              </tbody>
            </table>
            {data.measured.recommendations.length > 0 && (
              <ul className="mt-4 space-y-1 text-sm list-disc pl-5">
                {data.measured.recommendations.slice(0, 5).map((r, i) => (
                  <li key={i}>
                    <span className="font-mono text-xs">{r.repository}</span> ({r.workflow}): {r.fix}{" "}
                    <span className="text-gray-500">~{fmt(r.costPerMonth)}/mo</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* Cost Impact */}
        <section className="bg-gray-50 dark:bg-gray-900 rounded-2xl p-8 border border-gray-200 dark:border-gray-800">
          <h2 className="text-xl font-bold mb-6 text-gray-800 dark:text-gray-200">
            {data.measured ? "Dependency Redundancy Estimate" : "Cost Impact (estimate)"}
          </h2>
          <div className="text-center space-y-4">
            <div>
              <p className="text-sm text-gray-500">Monthly Waste</p>
              <p className="text-5xl font-black text-orange-500">{fmt(data.cost.monthlyWaste)}</p>
            </div>
            <div>
              <p className="text-sm text-gray-500">Annual Waste</p>
              <p className="text-7xl font-black text-red-600">{fmt(data.cost.annualWaste)}</p>
            </div>
            <div>
              <p className="text-sm text-gray-500">Potential Annual Savings (50–70% cache)</p>
              <p className="text-4xl font-black text-green-600">
                {fmt(data.cost.savings50)} – {fmt(data.cost.savings70)}
              </p>
            </div>
          </div>
          <div className="mt-6 text-xs text-gray-400 text-center">
            Model based on {data.cost.avgBuildDuration} min builds · {data.cost.buildsPerDay} builds/day ·
            ${data.cost.costPerMinute}/min compute
            {data.cost.inputBasis?.duration === "measured" ? " (inputs measured from CI runs)" : ""}
          </div>
        </section>

        {/* Security Risks */}
        <section>
          <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">Security Risks</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <SecurityCard
              icon="🔥"
              title="CVE Vulnerabilities"
              count={data.security.totalCves}
              detail={
                data.security.totalCves > 0
                  ? `${data.security.criticalCves} Critical · ${data.security.highCves} High`
                  : "No issues detected"
              }
            />
            <SecurityCard
              icon="⏰"
              title="End-of-Life"
              count={data.security.eolCount + data.security.eosCount}
              detail={
                data.security.eolCount + data.security.eosCount > 0
                  ? `${data.security.eolCount} EOL · ${data.security.eosCount} EOS`
                  : "No issues detected"
              }
            />
            <SecurityCard
              icon="🗑️"
              title="Abandoned Libraries"
              count={data.security.abandonedCount}
              detail={
                data.security.abandonedCount > 0
                  ? `${data.security.abandonedCount} unmaintained`
                  : "No issues detected"
              }
            />
          </div>
        </section>

        {/* Top Redundant Dependencies */}
        {data.topRedundant.length > 0 && (
          <section>
            <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">
              Top 10 Most Redundant Dependencies
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden">
                <thead className="bg-gray-100 dark:bg-gray-800">
                  <tr>
                    <th className="text-left px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Dependency</th>
                    <th className="text-center px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Repos</th>
                    <th className="text-center px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Redundant Builds/Day</th>
                    <th className="text-right px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Monthly Waste</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topRedundant.map((dep, i) => (
                    <tr
                      key={i}
                      className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800"
                    >
                      <td className="px-4 py-3 font-mono text-xs">
                        {dep.groupId}:{dep.artifactId}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full text-xs font-semibold">
                          {dep.repoCount}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        {dep.redundantBuilds.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-red-600 dark:text-red-400">
                        {fmt(dep.monthlyWaste)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Upgrade Priorities */}
        {data.upgradePriorities.length > 0 && (
          <section>
            <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">
              Top 20 Upgrade Priorities
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden">
                <thead className="bg-gray-100 dark:bg-gray-800">
                  <tr>
                    <th className="text-left px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Dependency</th>
                    <th className="text-left px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Version</th>
                    <th className="text-center px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Risk Score</th>
                    <th className="text-left px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Issues</th>
                    <th className="text-center px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Repos</th>
                    <th className="text-left px-4 py-3 text-gray-600 dark:text-gray-300 font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.upgradePriorities.map((p, i) => (
                    <tr
                      key={i}
                      className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800"
                    >
                      <td className="px-4 py-3">
                        <div className="font-mono text-xs">{p.groupId}:{p.artifactId}</div>
                        <div className="text-xs text-gray-400">{p.ecosystem}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">
                        <span className="text-gray-500">{p.currentVersion}</span>
                        {p.latestVersion !== p.currentVersion && (
                          <span className="ml-1 text-green-600">→ {p.latestVersion}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className={`px-2 py-1 rounded-full text-xs font-bold ${getRiskBadgeClass(p.riskScore)}`}>
                          {p.riskScore}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {p.issues.map((issue, j) => (
                            <span
                              key={j}
                              className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 px-1.5 py-0.5 rounded text-xs"
                            >
                              {issue}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full text-xs font-semibold">
                          {p.repoCount}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-3 text-sm font-medium ${
                          p.riskScore >= 100
                            ? "text-red-600"
                            : p.riskScore >= 50
                            ? "text-orange-600"
                            : "text-yellow-600"
                        }`}
                      >
                        {p.recommendedAction}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Cost Analysis Details */}
        <section className="bg-gray-50 dark:bg-gray-900 rounded-xl p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">
            Cost Analysis Details
          </h2>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4 text-sm">
            {[
              ["Avg Build Time", `${data.cost.avgBuildDuration} min`],
              ["Builds Per Day", data.cost.buildsPerDay.toLocaleString()],
              ["Cost Per Minute", `$${data.cost.costPerMinute}`],
              ["Daily Waste", fmt(data.cost.dailyWaste)],
              ["Monthly Waste", fmt(data.cost.monthlyWaste)],
              ["Annual Waste", fmt(data.cost.annualWaste)],
              ["Savings at 50% cache", fmt(data.cost.savings50)],
              ["Savings at 70% cache", fmt(data.cost.savings70)],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between border-b border-gray-200 dark:border-gray-700 pb-2">
                <span className="text-gray-500 dark:text-gray-400">{label}</span>
                <span className="font-semibold">{value}</span>
              </div>
            ))}
          </div>
        </section>

        {/* CTA - hidden in print */}
        <section className="print:hidden text-center bg-blue-600 rounded-2xl p-8 text-white">
          <h2 className="text-2xl font-black">Eliminate This Waste with BuildWise</h2>
          <p className="mt-2 text-blue-100">
            Set up dependency caching and cut your CI costs by 50–70%.
          </p>
          <Link
            href="/"
            className="mt-4 inline-block bg-white text-blue-600 px-6 py-3 rounded-lg font-bold hover:bg-blue-50 transition-colors"
          >
            Get Started Free
          </Link>
        </section>
      </div>
    </div>
  );
}

function SecurityCard({
  icon,
  title,
  count,
  detail,
}: {
  icon: string;
  title: string;
  count: number;
  detail: string;
}) {
  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5">
      <div className="flex items-start gap-3">
        <span className="text-2xl">{icon}</span>
        <div>
          <p className="font-semibold text-sm text-gray-700 dark:text-gray-300">{title}</p>
          <p className="text-3xl font-black mt-1 text-gray-900 dark:text-white">{count}</p>
          <p className="text-xs text-gray-500 mt-1">{detail}</p>
        </div>
      </div>
    </div>
  );
}
