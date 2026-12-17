"use client";

import { useEffect, useState } from "react";

interface Preview {
  repo: string;
  fromVersion: string;
  toVersion: string | null;
  mode: "api" | "ci" | "none";
  reason?: string;
  bump: string;
  breakingRisk: string;
  fixedCves: string[];
  unfixedCves: string[];
  filesChanged: string[];
  body?: string;
}

interface Outcome {
  repo: string;
  status: "opened" | "existing" | "dispatched" | "skipped" | "failed";
  url?: string;
  message?: string;
}

interface Props {
  org: string;
  ecosystem: string;
  groupId: string;
  artifactId: string;
  onClose: () => void;
}

const RISK_STYLE: Record<string, string> = {
  low: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  medium: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300",
  high: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
};

const MODE_LABEL: Record<string, string> = {
  ci: "Runs in the repo's BuildWise workflow",
  api: "Manifest edit through the GitHub API",
};

/**
 * Person-triggered fix flow: preview what each repo's PR would contain, pick the
 * repos, then open the PRs. Nothing is written to GitHub until "Open PRs".
 */
export default function FixPanel({ org, ecosystem, groupId, artifactId, onClose }: Props) {
  const [previews, setPreviews] = useState<Preview[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const packageLabel = ecosystem === "Go" ? `${groupId}/${artifactId}` : ecosystem === "PyPI" ? artifactId : `${groupId}:${artifactId}`;

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/fixes/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ org, ecosystem, groupId, artifactId }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Preview failed");
        setPreviews(data.previews);
        setSelected(new Set((data.previews as Preview[]).filter((p) => p.mode !== "none").map((p) => p.repo)));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Preview failed");
      }
    })();
  }, [org, ecosystem, groupId, artifactId]);

  const toggle = (repo: string) => {
    const next = new Set(selected);
    if (next.has(repo)) next.delete(repo);
    else next.add(repo);
    setSelected(next);
  };

  const openPrs = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/fixes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ org, ecosystem, groupId, artifactId, repos: Array.from(selected) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not open PRs");
      setOutcomes(data.outcomes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open PRs");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center overflow-y-auto p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-3xl my-8"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={`Fix ${packageLabel}`}
      >
        <div className="flex items-center justify-between border-b dark:border-gray-700 px-6 py-4">
          <div>
            <h3 className="text-lg font-bold text-gray-900 dark:text-white">Fix {packageLabel}</h3>
            <p className="text-xs text-gray-500">{ecosystem} · review each repository before opening PRs</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none" aria-label="Close">
            ×
          </button>
        </div>

        <div className="px-6 py-4 space-y-3">
          {error && <div className="text-sm text-red-700 bg-red-50 dark:bg-red-900/30 dark:text-red-300 rounded p-3">{error}</div>}
          {!previews && !error && (
            <div className="flex items-center gap-2 text-sm text-gray-500">
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600" /> Preparing fixes...
            </div>
          )}

          {outcomes ? (
            <ul className="space-y-2">
              {outcomes.map((o) => (
                <li key={o.repo} className="text-sm flex flex-wrap gap-2 items-baseline">
                  <span className="font-mono text-xs">{o.repo}</span>
                  <span className={`text-xs font-semibold ${o.status === "failed" ? "text-red-600" : o.status === "skipped" ? "text-gray-500" : "text-green-600"}`}>
                    {o.status}
                  </span>
                  {o.url && <a href={o.url} target="_blank" rel="noreferrer" className="text-xs text-blue-600 underline">{o.url}</a>}
                  {o.message && <span className="text-xs text-gray-500">{o.message}</span>}
                </li>
              ))}
            </ul>
          ) : (
            previews?.map((p) => (
              <div key={p.repo} className="border dark:border-gray-700 rounded-lg p-3">
                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={p.mode === "none"}
                    checked={selected.has(p.repo)}
                    onChange={() => toggle(p.repo)}
                  />
                  <div className="flex-1 min-w-0 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-gray-900 dark:text-white">{p.repo}</span>
                      <span className="font-mono text-xs text-gray-500">
                        {p.fromVersion}
                        {p.toVersion && <span className="text-green-600"> → {p.toVersion}</span>}
                      </span>
                      {p.toVersion && (
                        <span className={`px-1.5 py-0.5 rounded text-xs ${RISK_STYLE[p.breakingRisk]}`}>
                          {p.bump} · {p.breakingRisk} risk
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-gray-500 mt-1">
                      {p.mode === "none"
                        ? `Cannot fix: ${p.reason}`
                        : `${MODE_LABEL[p.mode]} · fixes ${p.fixedCves.length} CVE${p.fixedCves.length === 1 ? "" : "s"}${p.unfixedCves.length ? ` · ${p.unfixedCves.length} without a fix yet` : ""}`}
                    </div>
                    {p.filesChanged.length > 0 && (
                      <div className="text-xs text-gray-400 mt-1 font-mono truncate">{p.filesChanged.join(", ")}</div>
                    )}
                    {p.body && (
                      <button
                        type="button"
                        className="text-xs text-blue-600 mt-1"
                        onClick={(e) => {
                          e.preventDefault();
                          setExpanded(expanded === p.repo ? null : p.repo);
                        }}
                      >
                        {expanded === p.repo ? "Hide" : "Show"} PR description and impact analysis
                      </button>
                    )}
                    {expanded === p.repo && p.body && (
                      <pre className="mt-2 text-xs whitespace-pre-wrap bg-gray-50 dark:bg-gray-900 rounded p-3 max-h-80 overflow-y-auto">{p.body}</pre>
                    )}
                  </div>
                </label>
              </div>
            ))
          )}
        </div>

        <div className="flex justify-end gap-2 border-t dark:border-gray-700 px-6 py-4">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border dark:border-gray-600 text-gray-700 dark:text-gray-300">
            {outcomes ? "Done" : "Cancel"}
          </button>
          {!outcomes && (
            <button
              onClick={openPrs}
              disabled={busy || selected.size === 0}
              className="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white font-semibold"
            >
              {busy ? "Opening..." : `Open ${selected.size} PR${selected.size === 1 ? "" : "s"}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
