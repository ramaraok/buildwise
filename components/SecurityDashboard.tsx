"use client";

import { useState, useEffect, useCallback } from "react";
import FixPanel from "./FixPanel";

interface SecuritySummary {
  totalCves: number;
  criticalCves: number;
  highCves: number;
  mediumCves: number;
  lowCves: number;
  eolCount: number;
  eosCount: number;
  abandonedCount: number;
  scannedAt?: string;
}

interface UpgradePriority {
  groupId: string;
  artifactId: string;
  currentVersion: string;
  latestVersion: string;
  riskScore: number;
  cveCount: number;
  criticalCveCount: number;
  highCveCount: number;
  isEol: boolean;
  isAbandoned: boolean;
  issues: string[];
  recommendedAction: string;
  ecosystem: string;
  repoCount: number;
}

interface Props {
  org: string;
}

export default function SecurityDashboard({ org }: Props) {
  const [summary, setSummary] = useState<SecuritySummary | null>(null);
  const [priorities, setPriorities] = useState<UpgradePriority[]>([]);
  const [scanning, setScanning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [fixTarget, setFixTarget] = useState<UpgradePriority | null>(null);

  const fetchSummary = useCallback(async () => {
    try {
      const res = await fetch(`/api/security-summary?org=${encodeURIComponent(org)}`);
      if (res.ok) setSummary(await res.json());
    } catch (err) {
      console.error("Failed to fetch security summary:", err);
    }
  }, [org]);

  const fetchPriorities = useCallback(async () => {
    try {
      const res = await fetch(`/api/upgrade-priorities?org=${encodeURIComponent(org)}`);
      if (res.ok) {
        const data = await res.json();
        setPriorities(data.priorities || []);
      }
    } catch (err) {
      console.error("Failed to fetch upgrade priorities:", err);
    }
  }, [org]);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      await Promise.all([fetchSummary(), fetchPriorities()]);
      setLoading(false);
    };
    load();
  }, [fetchSummary, fetchPriorities]);

  const runSecurityScan = async () => {
    setScanning(true);
    setError(null);
    setScanMessage(null);
    try {
      const res = await fetch("/api/security-scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ org }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Security scan failed");
      }

      const data = await res.json();
      setScanMessage(
        `Scan complete! Found ${data.cveCount} CVEs, ${data.eolCount} EOL issues, ${data.abandonedCount} abandoned libraries.`
      );

      await Promise.all([fetchSummary(), fetchPriorities()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Security scan failed");
    } finally {
      setScanning(false);
    }
  };

  function getRiskColor(score: number): string {
    if (score >= 100) return "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200";
    if (score >= 50) return "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200";
    if (score >= 20) return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200";
    return "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200";
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
        <span className="ml-2 text-gray-600 dark:text-gray-400">Loading security data...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Scan Controls */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">Security Risk Dashboard</h2>
            {summary?.scannedAt && (
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                Last scan: {new Date(summary.scannedAt).toLocaleString()}
              </p>
            )}
          </div>
          <button
            onClick={runSecurityScan}
            disabled={scanning}
            className="bg-red-600 hover:bg-red-700 disabled:bg-gray-400 text-white px-6 py-2 rounded-lg font-semibold transition-colors flex items-center gap-2"
          >
            {scanning ? (
              <>
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white" />
                Scanning... (1-2 min)
              </>
            ) : (
              "Run Security Scan"
            )}
          </button>
        </div>

        {scanMessage && (
          <div className="mt-4 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-lg p-3">
            <p className="text-green-700 dark:text-green-400 text-sm">{scanMessage}</p>
          </div>
        )}
        {error && (
          <div className="mt-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg p-3">
            <p className="text-red-700 dark:text-red-400 text-sm">{error}</p>
          </div>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <SecurityCard
          icon="🔥"
          title="CVE Vulnerabilities"
          count={summary?.totalCves ?? 0}
          details={
            summary && summary.totalCves > 0
              ? `${summary.criticalCves} Critical · ${summary.highCves} High · ${summary.mediumCves} Medium · ${summary.lowCves} Low`
              : "No CVEs detected"
          }
          urgent={summary ? summary.criticalCves > 0 : false}
        />
        <SecurityCard
          icon="⏰"
          title="End-of-Life"
          count={(summary?.eolCount ?? 0) + (summary?.eosCount ?? 0)}
          details={
            summary && (summary.eolCount > 0 || summary.eosCount > 0)
              ? `${summary.eolCount} EOL · ${summary.eosCount} End of Support`
              : "No EOL issues detected"
          }
          urgent={false}
        />
        <SecurityCard
          icon="🗑️"
          title="Abandoned Libraries"
          count={summary?.abandonedCount ?? 0}
          details={
            summary && summary.abandonedCount > 0
              ? `${summary.abandonedCount} libraries unmaintained`
              : "No abandoned libraries"
          }
          urgent={false}
        />
      </div>

      {/* Upgrade Priorities Table */}
      {priorities.length > 0 && (
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6">
          <h3 className="text-lg font-bold mb-4 text-gray-900 dark:text-white">
            Top 20 Upgrade Priorities
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b dark:border-gray-700">
                  <th className="pb-2 text-gray-600 dark:text-gray-400">Dependency</th>
                  <th className="pb-2 text-gray-600 dark:text-gray-400">Version</th>
                  <th className="pb-2 text-gray-600 dark:text-gray-400">Risk Score</th>
                  <th className="pb-2 text-gray-600 dark:text-gray-400">Issues</th>
                  <th className="pb-2 text-gray-600 dark:text-gray-400">Repos</th>
                  <th className="pb-2 text-gray-600 dark:text-gray-400">Action</th>
                </tr>
              </thead>
              <tbody>
                {priorities.map((p, i) => (
                  <tr key={i} className="border-b dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700">
                    <td className="py-2">
                      <div className="font-mono text-xs">{p.groupId}:{p.artifactId}</div>
                      <div className="text-xs text-gray-400">{p.ecosystem}</div>
                    </td>
                    <td className="py-2 font-mono text-xs">
                      <span className="text-gray-500">{p.currentVersion}</span>
                      {p.latestVersion !== p.currentVersion && (
                        <span className="ml-1 text-green-600 dark:text-green-400">
                          → {p.latestVersion}
                        </span>
                      )}
                    </td>
                    <td className="py-2">
                      <span className={`px-2 py-1 rounded-full text-xs font-bold ${getRiskColor(p.riskScore)}`}>
                        {p.riskScore}
                      </span>
                    </td>
                    <td className="py-2">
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
                    <td className="py-2 text-center">
                      <span className="bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full text-xs">
                        {p.repoCount}
                      </span>
                    </td>
                    <td className="py-2">
                      <span
                        className={`text-xs font-medium ${
                          p.riskScore >= 100
                            ? "text-red-600 dark:text-red-400"
                            : p.riskScore >= 50
                            ? "text-orange-600 dark:text-orange-400"
                            : "text-yellow-600 dark:text-yellow-400"
                        }`}
                      >
                        {p.recommendedAction}
                      </span>
                      {p.cveCount > 0 && (
                        <button
                          onClick={() => setFixTarget(p)}
                          className="ml-2 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                        >
                          Fix
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {fixTarget && (
        <FixPanel
          org={org}
          ecosystem={fixTarget.ecosystem}
          groupId={fixTarget.groupId}
          artifactId={fixTarget.artifactId}
          onClose={() => setFixTarget(null)}
        />
      )}

      {priorities.length === 0 && !loading && (
        <div className="bg-gray-50 dark:bg-gray-800 rounded-xl p-8 text-center">
          <p className="text-gray-500 dark:text-gray-400">
            No upgrade priorities found. Run a security scan to detect risks.
          </p>
        </div>
      )}
    </div>
  );
}

function SecurityCard({
  icon,
  title,
  count,
  details,
  urgent,
}: {
  icon: string;
  title: string;
  count: number;
  details: string;
  urgent: boolean;
}) {
  const baseClass = urgent
    ? "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700"
    : "bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700";

  return (
    <div className={`border rounded-xl p-5 ${baseClass}`}>
      <div className="flex items-start gap-3">
        <span className="text-2xl">{icon}</span>
        <div>
          <p className="font-semibold text-gray-900 dark:text-white text-sm">{title}</p>
          <p className={`text-3xl font-black mt-1 ${urgent ? "text-red-600 dark:text-red-400" : "text-gray-900 dark:text-white"}`}>
            {count}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{details}</p>
        </div>
      </div>
    </div>
  );
}
