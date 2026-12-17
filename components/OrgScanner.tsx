"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";

export default function OrgScanner() {
  useSession();
  const router = useRouter();
  const [org, setOrg] = useState("");
  const [token, setToken] = useState("");
  const [step, setStep] = useState<"idle" | "scanning" | "parsing" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [repoCount, setRepoCount] = useState(0);

  const handleScan = async () => {
    if (!org.trim()) {
      setMessage("Please enter a GitHub organization or user.");
      return;
    }

    setStep("scanning");
    setMessage("Scanning GitHub organization for repositories...");

    try {
      // Step 1: Scan repos
      const scanRes = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ org: org.trim(), token: token.trim() || undefined }),
      });

      if (!scanRes.ok) {
        const err = await scanRes.json();
        throw new Error(err.error || "Scan failed");
      }

      const scanData = await scanRes.json();
      setRepoCount(scanData.repos?.length || 0);
      setMessage(
        `Found ${scanData.repos?.length || 0} repositories${scanData.fromCache ? " (from cache)" : ""}. Parsing dependencies...`
      );

      // Step 2: Parse dependencies
      setStep("parsing");
      const parseRes = await fetch("/api/parse-dependencies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ org: org.trim(), token: token.trim() || undefined }),
      });

      if (!parseRes.ok) {
        const err = await parseRes.json();
        throw new Error(err.error || "Dependency parsing failed");
      }

      const parseData = await parseRes.json();
      const totalDeps = (parseData.results || []).reduce(
        (sum: number, r: { dependenciesFound?: number }) => sum + (r.dependenciesFound || 0),
        0
      );

      setStep("done");
      setMessage(`Done! Scanned ${repoCount} repos and found ${totalDeps} dependencies.`);

      // Navigate to dashboard
      setTimeout(() => router.push(`/dashboard?org=${encodeURIComponent(org.trim())}`), 1500);
    } catch (err) {
      setStep("error");
      setMessage(err instanceof Error ? err.message : "An unexpected error occurred");
    }
  };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-lg p-8 max-w-lg mx-auto">
      <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
        Scan Your Organization
      </h2>
      <p className="text-gray-500 dark:text-gray-400 text-sm mb-6">
        Analyze repositories for build efficiency and security risks.
      </p>

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            GitHub Organization
          </label>
          <input
            type="text"
            value={org}
            onChange={(e) => setOrg(e.target.value)}
            placeholder="e.g., my-org"
            className="w-full rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
            disabled={step === "scanning" || step === "parsing"}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            GitHub token <span className="font-normal text-gray-400">(optional)</span>
          </label>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="ghp_..."
            className="w-full rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
            disabled={step === "scanning" || step === "parsing"}
          />
          <p className="text-xs text-gray-400 mt-1">
            Leave empty to use the BuildWise GitHub App (if installed on this org) or your GitHub sign-in.
            A personal access token needs <code className="bg-gray-100 dark:bg-gray-700 px-1 rounded">repo</code> scope
            for private repos, and write access to open fix PRs.
          </p>
        </div>

        <button
          onClick={handleScan}
          disabled={step === "scanning" || step === "parsing"}
          className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white py-3 rounded-lg font-semibold transition-colors flex items-center justify-center gap-2"
        >
          {step === "scanning" || step === "parsing" ? (
            <>
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white" />
              {step === "scanning" ? "Scanning Repositories..." : "Parsing Dependencies..."}
            </>
          ) : (
            "Start Analysis"
          )}
        </button>
      </div>

      {/* Progress indicators */}
      {step !== "idle" && (
        <div className="mt-6 space-y-2">
          <StepIndicator
            label="Scan repositories"
            status={step === "scanning" ? "active" : (step === "parsing" || step === "done" || step === "error") ? "done" : "pending"}
          />
          <StepIndicator
            label="Parse dependencies"
            status={
              step === "parsing"
                ? "active"
                : step === "done"
                ? "done"
                : step === "error"
                ? "error"
                : "pending"
            }
          />
          <StepIndicator
            label="Load dashboard"
            status={step === "done" ? "active" : "pending"}
          />
        </div>
      )}

      {message && (
        <div
          className={`mt-4 rounded-lg p-3 text-sm ${
            step === "error"
              ? "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-700"
              : step === "done"
              ? "bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border border-green-200 dark:border-green-700"
              : "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-700"
          }`}
        >
          {message}
        </div>
      )}
    </div>
  );
}

function StepIndicator({
  label,
  status,
}: {
  label: string;
  status: "pending" | "active" | "done" | "error";
}) {
  const icons = {
    pending: <span className="w-4 h-4 rounded-full border-2 border-gray-300 dark:border-gray-600" />,
    active: (
      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600" />
    ),
    done: (
      <svg className="w-4 h-4 text-green-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
      </svg>
    ),
    error: (
      <svg className="w-4 h-4 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
      </svg>
    ),
  };

  return (
    <div className="flex items-center gap-3">
      {icons[status]}
      <span
        className={`text-sm ${
          status === "done"
            ? "text-green-600 dark:text-green-400 line-through"
            : status === "active"
            ? "text-blue-600 dark:text-blue-400 font-medium"
            : "text-gray-400"
        }`}
      >
        {label}
      </span>
    </div>
  );
}
