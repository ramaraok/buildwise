"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";

interface CostData {
  totalRepos: number;
  javaRepos: number;
  goRepos: number;
  pythonRepos: number;
  totalDependencies: number;
  sharedDependencies: number;
  redundantBuildsPerDay: number;
  redundancyPercentage: number;
  wastedMinutesPerDay: number;
  dailyWaste: number;
  monthlyWaste: number;
  annualWaste: number;
  savings50: number;
  savings70: number;
  topRedundant: TopRedundant[];
}

interface TopRedundant {
  groupId: string;
  artifactId: string;
  repoCount: number;
  redundantBuilds: number;
  monthlyWaste: number;
}

interface Props {
  org: string;
}

export default function CostCalculator({ org }: Props) {
  const router = useRouter();
  const [avgDuration, setAvgDuration] = useState(10);
  const [buildsPerDay, setBuildsPerDay] = useState(50);
  const [costPerMinute, setCostPerMinute] = useState(0.003);
  const [data, setData] = useState<CostData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchCostData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        org,
        duration: String(avgDuration),
        builds: String(buildsPerDay),
        cost: String(costPerMinute),
      });
      const res = await fetch(`/api/cost-analysis?${params}`);
      if (!res.ok) throw new Error("Failed to fetch cost analysis");
      const json = await res.json();
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [org, avgDuration, buildsPerDay, costPerMinute]);

  useEffect(() => {
    const timer = setTimeout(fetchCostData, 400);
    return () => clearTimeout(timer);
  }, [fetchCostData]);

  const fmt = (n: number) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

  return (
    <div className="space-y-6">
      {/* Calculator Controls */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6">
        <h2 className="text-xl font-bold mb-4 text-gray-900 dark:text-white">
          Build Cost Calculator
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Average Build Duration: <span className="font-bold text-blue-600">{avgDuration} min</span>
            </label>
            <input
              type="range" min={1} max={60} value={avgDuration}
              onChange={(e) => setAvgDuration(parseInt(e.target.value))}
              className="w-full accent-blue-600"
            />
            <input
              type="number" min={1} max={60} value={avgDuration}
              onChange={(e) => setAvgDuration(parseInt(e.target.value) || 1)}
              className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 px-2 py-1 text-sm dark:bg-gray-700 dark:text-white"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Builds Per Day: <span className="font-bold text-blue-600">{buildsPerDay}</span>
            </label>
            <input
              type="range" min={1} max={500} value={buildsPerDay}
              onChange={(e) => setBuildsPerDay(parseInt(e.target.value))}
              className="w-full accent-blue-600"
            />
            <input
              type="number" min={1} max={500} value={buildsPerDay}
              onChange={(e) => setBuildsPerDay(parseInt(e.target.value) || 1)}
              className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 px-2 py-1 text-sm dark:bg-gray-700 dark:text-white"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Cost/Minute: <span className="font-bold text-blue-600">${costPerMinute.toFixed(3)}</span>
            </label>
            <input
              type="range" min={0.001} max={0.05} step={0.001} value={costPerMinute}
              onChange={(e) => setCostPerMinute(parseFloat(e.target.value))}
              className="w-full accent-blue-600"
            />
            <input
              type="number" min={0.001} max={0.05} step={0.001} value={costPerMinute}
              onChange={(e) => setCostPerMinute(parseFloat(e.target.value) || 0.001)}
              className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 px-2 py-1 text-sm dark:bg-gray-700 dark:text-white"
            />
            <p className="text-xs text-gray-500 mt-1">
              GitHub Actions: $0.008 · AWS m5.xl: $0.003 · CircleCI: $0.006
            </p>
          </div>
        </div>
      </div>

      {/* Results */}
      {loading && (
        <div className="flex items-center justify-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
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

      {data && !loading && (
        <>
          {/* Key metrics */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <MetricCard
              label="Redundancy Rate"
              value={`${data.redundancyPercentage}%`}
              color="orange"
              big
            />
            <MetricCard
              label="Redundant Builds/Day"
              value={data.redundantBuildsPerDay.toLocaleString()}
              color="yellow"
            />
            <MetricCard
              label="Wasted Minutes/Day"
              value={Math.round(data.wastedMinutesPerDay).toLocaleString()}
              color="red"
            />
            <MetricCard
              label="Shared Dependencies"
              value={data.sharedDependencies.toLocaleString()}
              color="blue"
            />
          </div>

          {/* Cost impact */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-700 rounded-xl p-6 text-center">
              <p className="text-sm text-yellow-700 dark:text-yellow-400 font-medium">Monthly Waste</p>
              <p className="text-4xl font-black text-yellow-600 dark:text-yellow-400 mt-1">
                {fmt(data.monthlyWaste)}
              </p>
            </div>
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-xl p-6 text-center">
              <p className="text-sm text-red-700 dark:text-red-400 font-medium">Annual Waste</p>
              <p className="text-5xl font-black text-red-600 dark:text-red-400 mt-1">
                {fmt(data.annualWaste)}
              </p>
            </div>
            <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-xl p-6 text-center">
              <p className="text-sm text-green-700 dark:text-green-400 font-medium">Potential Savings</p>
              <p className="text-3xl font-black text-green-600 dark:text-green-400 mt-1">
                {fmt(data.savings50)} – {fmt(data.savings70)}
              </p>
              <p className="text-xs text-green-600 mt-1">With 50–70% cache hit rate</p>
            </div>
          </div>

          {/* View report button */}
          <div className="text-center">
            <button
              onClick={() =>
                router.push(
                  `/report/${org}?duration=${avgDuration}&builds=${buildsPerDay}&cost=${costPerMinute}`
                )
              }
              className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-lg font-semibold transition-colors"
            >
              View Full Report with These Values
            </button>
          </div>

          {/* Top redundant deps */}
          {data.topRedundant.length > 0 && (
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6">
              <h3 className="text-lg font-bold mb-4 text-gray-900 dark:text-white">
                Top 10 Most Redundant Dependencies
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left border-b dark:border-gray-700">
                      <th className="pb-2 text-gray-600 dark:text-gray-400">Dependency</th>
                      <th className="pb-2 text-gray-600 dark:text-gray-400">Repos</th>
                      <th className="pb-2 text-gray-600 dark:text-gray-400">Redundant Builds/Day</th>
                      <th className="pb-2 text-gray-600 dark:text-gray-400">Monthly Waste</th>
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
                        <td className="py-2 text-right font-semibold text-red-600 dark:text-red-400">
                          {fmt(dep.monthlyWaste)}
                        </td>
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

function MetricCard({
  label,
  value,
  color,
  big,
}: {
  label: string;
  value: string;
  color: "orange" | "yellow" | "red" | "blue" | "green";
  big?: boolean;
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
      <p className={`font-black mt-1 ${big ? "text-4xl" : "text-2xl"}`}>{value}</p>
    </div>
  );
}
