"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";

type Basis = "measured" | "override" | "default";

interface Amount {
  runs: number;
  minutes: number;
  cost: number;
}

interface Recommendation {
  kind: "duplicate" | "retry" | "superseded" | "no-cache";
  provider: string;
  repository: string;
  workflow: string;
  minutesPerMonth: number;
  costPerMonth: number;
  detail: string;
  fix: string;
}

interface Measured {
  windowDays: number;
  from: string;
  to: string;
  runs: number;
  jobs: number;
  providers: Array<{ provider: string } & Amount>;
  minutesPerMonth: number;
  costPerMonth: number;
  avgRunMinutes: number;
  runsPerWorkingDay: number;
  costPerMinute: number;
  failureRate: number;
  waste: Record<"duplicate" | "retry" | "superseded", Amount>;
  wasteMinutesPerMonth: number;
  wasteCostPerMonth: number;
  dependencyMinutesPerMonth: number;
  dependencyCostPerMonth: number;
  uncachedDependencyMinutesPerMonth: number;
  cacheSavingsPerMonth: number;
  cacheEffectiveness: number;
  orgCacheMinutesPerMonth: number;
  orgCacheCostPerMonth: number;
  repos: Array<{
    repository: string;
    providers: string[];
    runs: number;
    minutesPerMonth: number;
    costPerMonth: number;
    wasteMinutesPerMonth: number;
    dependencyMinutesPerMonth: number;
    cacheConfigured: boolean | null;
    avgRunMinutes: number;
  }>;
  recommendations: Recommendation[];
  rates: { linux: number; windows: number; macos: number; selfHosted: number };
}

interface CostData {
  totalRepos: number;
  totalDependencies: number;
  sharedDependencies: number;
  measured: Measured | null;
  redundantBuildsPerDay: number;
  redundancyPercentage: number;
  avgBuildDuration: number;
  buildsPerDay: number;
  costPerMinute: number;
  inputBasis: { duration: Basis; builds: Basis; cost: Basis };
  wastedMinutesPerDay: number;
  dailyWaste: number;
  monthlyWaste: number;
  annualWaste: number;
  savings50: number;
  savings70: number;
  topRedundant: Array<{
    groupId: string;
    artifactId: string;
    repoCount: number;
    redundantBuilds: number;
    monthlyWaste: number;
    measuredDependencyMinutes: number | null;
  }>;
}

interface Props {
  org: string;
}

const PROVIDER_NAMES: Record<string, string> = {
  "github-actions": "GitHub Actions",
  gitlab: "GitLab CI",
  jenkins: "Jenkins",
  circleci: "CircleCI",
  buildkite: "Buildkite",
  "azure-pipelines": "Azure Pipelines",
  bitbucket: "Bitbucket Pipelines",
};
const providerName = (p: string) => PROVIDER_NAMES[p] || p;

const WASTE_LABELS: Record<Recommendation["kind"], string> = {
  duplicate: "Same commit built twice",
  retry: "Re-runs (flaky jobs)",
  superseded: "Stale runs not cancelled",
  "no-cache": "Dependencies not cached",
};

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n !== 0 && Math.abs(n) < 10 ? 2 : 0 }).format(n);
/** Per-minute rates need more precision than currency amounts */
const rate = (n: number) => `$${n === 0 ? "0" : n.toFixed(4).replace(/0+$/, "")}`;
const mins = (n: number) => (n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(1));

export default function CostCalculator({ org }: Props) {
  const router = useRouter();
  // null = use the measured value (or the default when there is no CI data)
  const [duration, setDuration] = useState<number | null>(null);
  const [builds, setBuilds] = useState<number | null>(null);
  const [cost, setCost] = useState<number | null>(null);
  const [days, setDays] = useState(30);
  const [data, setData] = useState<CostData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [syncToken, setSyncToken] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const params = useCallback(() => {
    const p = new URLSearchParams({ org, days: String(days) });
    if (duration !== null) p.set("duration", String(duration));
    if (builds !== null) p.set("builds", String(builds));
    if (cost !== null) p.set("cost", String(cost));
    return p;
  }, [org, days, duration, builds, cost]);

  const fetchCostData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/cost-analysis?${params()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to fetch cost analysis");
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    const timer = setTimeout(fetchCostData, 400);
    return () => clearTimeout(timer);
  }, [fetchCostData]);

  const syncGitHub = async () => {
    setSyncing(true);
    setSyncMessage(null);
    try {
      const res = await fetch("/api/ci/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ org, days, token: syncToken || undefined }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Sync failed");
      const skipped = json.skippedRepos?.length ? ` ${json.skippedRepos.length} repos skipped (${json.skippedRepos[0].reason}).` : "";
      const truncated = json.truncatedRepos?.length ? ` ${json.truncatedRepos.length} busy repos were capped at the newest runs.` : "";
      setSyncMessage({
        ok: true,
        text: `Imported ${json.newOrUpdatedRuns} new or updated runs from ${json.reposWithRuns} of ${json.reposScanned} repos (${json.apiCalls} API calls).${skipped}${truncated}`,
      });
      await fetchCostData();
    } catch (err) {
      setSyncMessage({ ok: false, text: err instanceof Error ? err.message : "Sync failed" });
    } finally {
      setSyncing(false);
    }
  };

  const m = data?.measured ?? null;

  return (
    <div className="space-y-6">
      {/* ---------------- Measured CI ---------------- */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">Measured CI cost</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
              Real run, job and step timings from your CI systems. GitHub Actions is imported here; Jenkins,
              GitLab CI, CircleCI, Buildkite, Azure Pipelines and Bitbucket report with{" "}
              <code className="text-xs">buildwise ci-report</code> (see the README).
            </p>
          </div>
          <label className="text-sm text-gray-600 dark:text-gray-300">
            Window{" "}
            <select
              value={days}
              onChange={(e) => setDays(parseInt(e.target.value, 10))}
              className="ml-1 rounded border border-gray-300 dark:border-gray-600 px-2 py-1 dark:bg-gray-700 dark:text-white"
            >
              {[7, 30, 90].map((d) => (
                <option key={d} value={d}>
                  last {d} days
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[240px]">
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
              GitHub token (optional; uses the GitHub App or your sign-in otherwise)
            </label>
            <input
              type="password"
              autoComplete="off"
              value={syncToken}
              onChange={(e) => setSyncToken(e.target.value)}
              placeholder="ghp_... with repo scope (or Actions: read)"
              className="w-full rounded border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm dark:bg-gray-700 dark:text-white"
            />
          </div>
          <button
            onClick={syncGitHub}
            disabled={syncing}
            className="bg-gray-900 hover:bg-black disabled:opacity-60 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            {syncing ? "Importing…" : `Import GitHub Actions (${days} days)`}
          </button>
        </div>
        {syncMessage && (
          <p className={`text-sm ${syncMessage.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
            {syncMessage.text}
          </p>
        )}

        {data && !m && (
          <p className="text-sm text-gray-500 dark:text-gray-400 border border-dashed border-gray-300 dark:border-gray-600 rounded-lg p-4">
            No CI runs recorded for <strong>{org}</strong> in the last {days} days. Import GitHub Actions history above, or
            add <code className="text-xs">buildwise ci-report</code> to your other CI pipelines. Until then the estimate below uses
            default inputs.
          </p>
        )}

        {m && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <MetricCard label="CI minutes / month" value={mins(m.minutesPerMonth)} sub={`${m.runs} runs · ${m.avgRunMinutes.toFixed(1)} min avg`} color="blue" />
              <MetricCard label="CI cost / month" value={fmt(m.costPerMonth)} sub={`${rate(m.costPerMinute)} per minute blended`} color="blue" />
              <MetricCard
                label="Measured waste / month"
                value={fmt(m.wasteCostPerMonth)}
                sub={`${mins(m.wasteMinutesPerMonth)} min (${m.minutesPerMonth ? Math.round((m.wasteMinutesPerMonth / m.minutesPerMonth) * 100) : 0}% of CI time)`}
                color="red"
              />
              <MetricCard
                label="Dependency install time / month"
                value={`${mins(m.dependencyMinutesPerMonth)} min`}
                sub={`${fmt(m.dependencyCostPerMonth)} · ${mins(m.uncachedDependencyMinutesPerMonth)} min uncached`}
                color="orange"
              />
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <h3 className="font-semibold text-gray-800 dark:text-gray-200 mb-2">Where the waste is</h3>
                <table className="w-full text-sm">
                  <tbody>
                    {(["duplicate", "retry", "superseded"] as const).map((k) => (
                      <tr key={k} className="border-b dark:border-gray-700">
                        <td className="py-1.5">{WASTE_LABELS[k]}</td>
                        <td className="py-1.5 text-right">{mins(m.waste[k].minutes)} min</td>
                        <td className="py-1.5 text-right font-semibold">{fmt(m.waste[k].cost)}</td>
                      </tr>
                    ))}
                    <tr className="border-b dark:border-gray-700">
                      <td className="py-1.5">
                        {WASTE_LABELS["no-cache"]}{" "}
                        <span className="text-xs text-gray-500">(est., {Math.round(m.cacheEffectiveness * 100)}% cache effect)</span>
                      </td>
                      <td className="py-1.5 text-right">{mins(m.uncachedDependencyMinutesPerMonth * m.cacheEffectiveness)} min</td>
                      <td className="py-1.5 text-right font-semibold">{fmt(m.cacheSavingsPerMonth)}</td>
                    </tr>
                    <tr>
                      <td className="py-1.5">
                        Org-wide cache or mirror{" "}
                        <span className="text-xs text-gray-500">(dependency time on libraries shared across repos)</span>
                      </td>
                      <td className="py-1.5 text-right">{mins(m.orgCacheMinutesPerMonth)} min</td>
                      <td className="py-1.5 text-right font-semibold">{fmt(m.orgCacheCostPerMonth)}</td>
                    </tr>
                  </tbody>
                </table>
                <p className="text-xs text-gray-500 mt-2">
                  Failure rate {Math.round(m.failureRate * 100)}%. Monthly figures are scaled from the last {m.windowDays} days.
                </p>
              </div>
              <div>
                <h3 className="font-semibold text-gray-800 dark:text-gray-200 mb-2">By CI system</h3>
                <table className="w-full text-sm">
                  <tbody>
                    {m.providers.map((p) => (
                      <tr key={p.provider} className="border-b dark:border-gray-700">
                        <td className="py-1.5">{providerName(p.provider)}</td>
                        <td className="py-1.5 text-right">{mins(p.minutes)} min/mo</td>
                        <td className="py-1.5 text-right font-semibold">{fmt(p.cost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs text-gray-500 mt-2">
                  Rates per minute: GitHub-hosted Linux {rate(m.rates.linux)}, Windows {rate(m.rates.windows)}, macOS{" "}
                  {rate(m.rates.macos)} (free on public repos); self-hosted and other CI {rate(m.rates.selfHosted)}. Set{" "}
                  <code>BUILDWISE_CI_RATES</code> / <code>BUILDWISE_CI_SELF_HOSTED_RATE</code> to match your contract.
                </p>
              </div>
            </div>

            {m.recommendations.length > 0 && (
              <div>
                <h3 className="font-semibold text-gray-800 dark:text-gray-200 mb-2">Fixes, biggest first</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left border-b dark:border-gray-700 text-gray-600 dark:text-gray-400">
                        <th className="pb-2">Issue</th>
                        <th className="pb-2">Pipeline</th>
                        <th className="pb-2 text-right">Min/mo</th>
                        <th className="pb-2 text-right">$/mo</th>
                        <th className="pb-2 pl-4">Fix</th>
                      </tr>
                    </thead>
                    <tbody>
                      {m.recommendations.map((r, i) => (
                        <tr key={i} className="border-b dark:border-gray-700 align-top">
                          <td className="py-2 pr-2 whitespace-nowrap" title={r.detail}>
                            {WASTE_LABELS[r.kind]}
                          </td>
                          <td className="py-2 pr-2 font-mono text-xs">
                            {r.repository}
                            <div className="text-gray-500">
                              {providerName(r.provider)} · {r.workflow}
                            </div>
                          </td>
                          <td className="py-2 text-right">{mins(r.minutesPerMonth)}</td>
                          <td className="py-2 text-right font-semibold">{fmt(r.costPerMonth)}</td>
                          <td className="py-2 pl-4 text-xs text-gray-700 dark:text-gray-300">{r.fix}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div>
              <h3 className="font-semibold text-gray-800 dark:text-gray-200 mb-2">Repositories by CI cost</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left border-b dark:border-gray-700 text-gray-600 dark:text-gray-400">
                      <th className="pb-2">Repository</th>
                      <th className="pb-2 text-right">Runs</th>
                      <th className="pb-2 text-right">Avg run</th>
                      <th className="pb-2 text-right">Min/mo</th>
                      <th className="pb-2 text-right">$/mo</th>
                      <th className="pb-2 text-right">Waste min/mo</th>
                      <th className="pb-2 text-right">Deps min/mo</th>
                      <th className="pb-2 text-center">Cache</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.repos.slice(0, 15).map((r) => (
                      <tr key={r.repository} className="border-b dark:border-gray-700">
                        <td className="py-1.5 font-mono text-xs">
                          {r.repository}
                          <span className="text-gray-500"> · {r.providers.map(providerName).join(", ")}</span>
                        </td>
                        <td className="py-1.5 text-right">{r.runs}</td>
                        <td className="py-1.5 text-right">{r.avgRunMinutes.toFixed(1)} min</td>
                        <td className="py-1.5 text-right">{mins(r.minutesPerMonth)}</td>
                        <td className="py-1.5 text-right font-semibold">{fmt(r.costPerMonth)}</td>
                        <td className="py-1.5 text-right">{mins(r.wasteMinutesPerMonth)}</td>
                        <td className="py-1.5 text-right">{mins(r.dependencyMinutesPerMonth)}</td>
                        <td className="py-1.5 text-center">{r.cacheConfigured === null ? "–" : r.cacheConfigured ? "✓" : "✗"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ---------------- Model estimate ---------------- */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6">
        <h2 className="text-xl font-bold mb-1 text-gray-900 dark:text-white">Dependency redundancy estimate</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          A model, not a measurement: each library shared by N repos counts as N−1 redundant builds a day.
          {m ? " Inputs start from your measured CI data; adjust them to explore." : " Inputs are defaults until CI data is imported."}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <ModelInput
            label="Average build duration"
            unit="min"
            value={data?.avgBuildDuration ?? 10}
            basis={data?.inputBasis.duration}
            min={0.1}
            max={120}
            step={0.1}
            onChange={setDuration}
            onReset={() => setDuration(null)}
          />
          <ModelInput
            label="Builds per working day"
            value={data?.buildsPerDay ?? 50}
            basis={data?.inputBasis.builds}
            min={0}
            max={2000}
            step={1}
            onChange={setBuilds}
            onReset={() => setBuilds(null)}
          />
          <ModelInput
            label="Cost per minute"
            unit="$"
            value={data?.costPerMinute ?? 0.003}
            basis={data?.inputBasis.cost}
            min={0}
            max={0.1}
            step={0.001}
            onChange={setCost}
            onReset={() => setCost(null)}
          />
        </div>
      </div>

      {loading && (
        <div className="flex items-center justify-center py-4">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600" />
          <span className="ml-2 text-gray-600 dark:text-gray-400">Calculating...</span>
        </div>
      )}

      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
          <p className="text-red-700 dark:text-red-400">{error}</p>
          <button onClick={fetchCostData} className="mt-2 text-sm text-red-600 underline">
            Retry
          </button>
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <MetricCard label="Redundancy rate" value={`${data.redundancyPercentage}%`} color="orange" />
            <MetricCard label="Redundant builds/day" value={data.redundantBuildsPerDay.toLocaleString()} color="yellow" />
            <MetricCard label="Wasted minutes/day" value={Math.round(data.wastedMinutesPerDay).toLocaleString()} color="red" />
            <MetricCard label="Shared dependencies" value={data.sharedDependencies.toLocaleString()} color="blue" />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <BigNumber label="Modeled monthly waste" value={fmt(data.monthlyWaste)} tone="yellow" />
            <BigNumber label="Modeled annual waste" value={fmt(data.annualWaste)} tone="red" />
            <BigNumber
              label="Potential savings"
              value={`${fmt(data.savings50)} – ${fmt(data.savings70)}`}
              note="With 50–70% cache hit rate"
              tone="green"
            />
          </div>

          <div className="text-center">
            <button
              onClick={() => router.push(`/report/${encodeURIComponent(org)}?${params().toString().replace(/(^|&)org=[^&]*/, "")}`)}
              className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-lg font-semibold transition-colors"
            >
              View full report with these values
            </button>
          </div>

          {data.topRedundant.length > 0 && (
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6">
              <h3 className="text-lg font-bold mb-4 text-gray-900 dark:text-white">Most shared dependencies</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left border-b dark:border-gray-700 text-gray-600 dark:text-gray-400">
                      <th className="pb-2">Dependency</th>
                      <th className="pb-2 text-center">Repos</th>
                      <th className="pb-2 text-center">Redundant builds/day</th>
                      <th className="pb-2 text-right">Modeled monthly waste</th>
                      {m && <th className="pb-2 text-right">Measured dep. time in those repos</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {data.topRedundant.map((dep, i) => (
                      <tr key={i} className="border-b dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700">
                        <td className="py-2 font-mono text-xs">
                          {dep.groupId}:{dep.artifactId}
                        </td>
                        <td className="py-2 text-center">
                          <span className="bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full text-xs">
                            {dep.repoCount}
                          </span>
                        </td>
                        <td className="py-2 text-center">{dep.redundantBuilds.toLocaleString()}</td>
                        <td className="py-2 text-right font-semibold text-red-600 dark:text-red-400">{fmt(dep.monthlyWaste)}</td>
                        {m && (
                          <td className="py-2 text-right">
                            {dep.measuredDependencyMinutes === null ? "–" : `${mins(dep.measuredDependencyMinutes)} min/mo`}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ModelInput({
  label,
  unit,
  value,
  basis,
  min,
  max,
  step,
  onChange,
  onReset,
}: {
  label: string;
  unit?: string;
  value: number;
  basis?: Basis;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  onReset: () => void;
}) {
  const shown = unit === "$" ? `$${value.toFixed(4)}` : `${value}${unit ? ` ${unit}` : ""}`;
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
          {label}: <span className="font-bold text-blue-600">{shown}</span>
        </label>
        {basis && (
          <span
            className={`text-xs px-2 py-0.5 rounded-full ${
              basis === "measured"
                ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                : basis === "override"
                  ? "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200"
                  : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300"
            }`}
          >
            {basis === "override" ? "custom" : basis}
          </span>
        )}
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, value)}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-blue-600"
      />
      <div className="flex gap-2 mt-1">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            if (Number.isFinite(v) && v >= 0) onChange(v);
          }}
          className="w-full rounded border border-gray-300 dark:border-gray-600 px-2 py-1 text-sm dark:bg-gray-700 dark:text-white"
        />
        {basis === "override" && (
          <button onClick={onReset} className="text-xs text-blue-600 underline whitespace-nowrap">
            reset
          </button>
        )}
      </div>
    </div>
  );
}

function BigNumber({ label, value, note, tone }: { label: string; value: string; note?: string; tone: "yellow" | "red" | "green" }) {
  const tones = {
    yellow: "bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-700 text-yellow-600 dark:text-yellow-400",
    red: "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700 text-red-600 dark:text-red-400",
    green: "bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-700 text-green-600 dark:text-green-400",
  };
  return (
    <div className={`border rounded-xl p-6 text-center ${tones[tone]}`}>
      <p className="text-sm font-medium">{label}</p>
      <p className="text-3xl font-black mt-1">{value}</p>
      {note && <p className="text-xs mt-1">{note}</p>}
    </div>
  );
}

function MetricCard({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color: "orange" | "yellow" | "red" | "blue" | "green";
}) {
  const colors = {
    orange: "bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-700 text-orange-600 dark:text-orange-400",
    yellow: "bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-700 text-yellow-600 dark:text-yellow-400",
    red: "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700 text-red-600 dark:text-red-400",
    blue: "bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-700 text-blue-600 dark:text-blue-400",
    green: "bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-700 text-green-600 dark:text-green-400",
  };

  return (
    <div className={`border rounded-xl p-4 text-center ${colors[color]}`}>
      <p className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</p>
      <p className="font-black mt-1 text-2xl">{value}</p>
      {sub && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{sub}</p>}
    </div>
  );
}
