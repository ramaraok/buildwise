import pLimit from "p-limit";
import { sleep } from "./github";
import { CveResult, EolResult, LibraryResult } from "@/types";

const OSV_API = "https://api.osv.dev/v1/query";
const OSV_BATCH_API = "https://api.osv.dev/v1/querybatch";
const OSV_VULN_API = "https://api.osv.dev/v1/vulns";
const EOL_API = "https://endoflife.date/api";
const MAVEN_SEARCH = "https://search.maven.org/solrsearch/select";
const GO_PROXY = "https://proxy.golang.org";
const PYPI_API = "https://pypi.org/pypi";

async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  retries = 3
): Promise<Response> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(15000),
      });

      if (res.status === 429 || res.status === 503) {
        await sleep(2000 * (i + 1));
        continue;
      }

      return res;
    } catch (err: unknown) {
      if (i === retries - 1) {
        console.error(`Fetch failed after ${retries} retries: ${url}`, err);
        throw err;
      }
      await sleep(1000 * (i + 1));
    }
  }
  throw new Error(`All retries failed for: ${url}`);
}

/** The OSV package coordinates for a stored dependency. */
export function osvPackage(groupId: string, artifactId: string, ecosystem: string) {
  if (ecosystem === "Go") return { name: `${groupId}/${artifactId}`, ecosystem: "Go" };
  if (ecosystem === "PyPI") return { name: artifactId, ecosystem: "PyPI" };
  return { name: `${groupId}:${artifactId}`, ecosystem: "Maven" };
}

export async function checkCVEs(
  groupId: string,
  artifactId: string,
  version: string,
  ecosystem: string
): Promise<CveResult[]> {
  // OSV needs a concrete version. Ranges ("^2.0", ">=1.4"), unresolved Maven
  // properties ("${spring.version}") and "unknown" would return nothing useful.
  if (!isConcreteVersion(version)) return [];

  try {
    await sleep(500);
    const res = await fetchWithRetry(OSV_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ package: osvPackage(groupId, artifactId, ecosystem), version }),
    });
    if (!res.ok) return [];

    const data = await res.json();
    return toCveResults(data.vulns || [], version);
  } catch (err) {
    console.error(`CVE check failed for ${groupId}:${artifactId}@${version}:`, err);
    return [];
  }
}

export interface DependencyRef {
  groupId: string;
  artifactId: string;
  version: string;
  ecosystem: string;
}

/**
 * Look up many dependencies at once with OSV's batch API: one request per 1000
 * packages, then one request per distinct vulnerability found. Used by the CLI,
 * where a repo can have hundreds of dependencies. Results are in input order.
 */
export async function checkCVEsBatch(deps: DependencyRef[]): Promise<CveResult[][]> {
  const results: CveResult[][] = deps.map(() => []);
  const queryable = deps.map((d, i) => ({ d, i })).filter(({ d }) => isConcreteVersion(d.version));
  const idsPerDep = new Map<number, string[]>();

  for (let start = 0; start < queryable.length; start += 1000) {
    const chunk = queryable.slice(start, start + 1000);
    const res = await fetchWithRetry(OSV_BATCH_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: chunk.map(({ d }) => ({
          package: osvPackage(d.groupId, d.artifactId, d.ecosystem),
          version: d.version,
        })),
      }),
    });
    if (!res.ok) throw new Error(`OSV batch query failed: ${res.status}`);
    const data: { results: Array<{ vulns?: Array<{ id: string }> }> } = await res.json();
    data.results.forEach((r, j) => {
      if (r.vulns?.length) idsPerDep.set(chunk[j].i, r.vulns.map((v) => v.id));
    });
  }

  const allIds = Array.from(new Set(Array.from(idsPerDep.values()).flat()));
  const details = new Map<string, Record<string, unknown>>();
  const limit = pLimit(8);
  await Promise.all(
    allIds.map((id) =>
      limit(async () => {
        const res = await fetchWithRetry(`${OSV_VULN_API}/${encodeURIComponent(id)}`);
        if (res.ok) details.set(id, await res.json());
      })
    )
  );

  for (const [i, ids] of Array.from(idsPerDep.entries())) {
    const vulns = ids.map((id) => details.get(id)).filter((v): v is Record<string, unknown> => !!v);
    results[i] = toCveResults(vulns, deps[i].version);
  }
  return results;
}

/**
 * Convert OSV records to one result per CVE. The same CVE is often published by
 * several databases (GHSA, PYSEC, GO...), so duplicates are merged and every
 * advisory id is kept in `aliases` (needed to match govulncheck's GO-xxxx ids).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toCveResults(vulns: any[], version: string): CveResult[] {
  const byId = new Map<string, CveResult>();

  for (const vuln of vulns) {
    const cveId =
      vuln.aliases?.find((a: string) => a.startsWith("CVE-")) || vuln.id;
    const ids: string[] = [vuln.id, ...(vuln.aliases || [])];
    const candidate: CveResult = {
      cveId,
      severity: extractSeverity(vuln),
      title: vuln.summary || "Unknown vulnerability",
      description: vuln.details || vuln.summary || "",
      fixedVersion: extractFixedVersion(vuln, version),
      publishedDate: vuln.published || new Date().toISOString(),
      aliases: ids,
    };

    const existing = byId.get(cveId);
    if (!existing) {
      byId.set(cveId, candidate);
      continue;
    }
    if (SEVERITY_RANK[candidate.severity] > SEVERITY_RANK[existing.severity]) {
      existing.severity = candidate.severity;
    }
    if (!existing.fixedVersion) existing.fixedVersion = candidate.fixedVersion;
    if (existing.title === "Unknown vulnerability") existing.title = candidate.title;
    if (!existing.description) existing.description = candidate.description;
    existing.aliases = Array.from(new Set([...(existing.aliases || []), ...ids]));
  }

  return Array.from(byId.values());
}

export const SEVERITY_RANK: Record<string, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

function extractSeverity(vuln: Record<string, unknown>): string {
  // GitHub advisories carry a qualitative rating; GHSA calls medium "MODERATE".
  const dbSpecific = vuln.database_specific as Record<string, unknown> | undefined;
  if (dbSpecific?.severity) {
    const s = String(dbSpecific.severity).toUpperCase();
    if (s === "MODERATE") return "MEDIUM";
    if (s in SEVERITY_RANK) return s;
  }

  // OSV `severity` entries hold CVSS *vectors*, not scores. Turning a vector into a
  // score needs a full CVSS calculator, so until that exists we use the neutral default
  // rather than guessing from the vector string.
  return "MEDIUM";
}

/**
 * Pick the version to upgrade to: the lowest fixed version that is newer than the
 * installed one. Advisories often list fixes on several release lines (log4j has
 * 2.3.2, 2.12.4 and 2.17.1 for one CVE), and only one of them is a real upgrade.
 */
function extractFixedVersion(
  vuln: Record<string, unknown>,
  currentVersion: string
): string | undefined {
  const affected = vuln.affected as Array<{
    ranges?: Array<{ type?: string; events?: Array<{ fixed?: string }> }>;
  }> | undefined;
  if (!affected) return undefined;

  const fixes: string[] = [];
  for (const pkg of affected) {
    for (const range of pkg.ranges || []) {
      // GIT ranges give commit hashes, not package versions.
      if (range.type === "GIT") continue;
      for (const event of range.events || []) {
        if (event.fixed) fixes.push(event.fixed);
      }
    }
  }
  if (fixes.length === 0) return undefined;

  const sorted = Array.from(new Set(fixes)).sort(compareVersions);
  const chosen = sorted.find((f) => compareVersions(f, currentVersion) > 0) ?? sorted[sorted.length - 1];
  // OSV lists Go versions without the "v" that go.mod uses; keep the caller's style.
  return currentVersion.startsWith("v") && /^\d/.test(chosen) ? `v${chosen}` : chosen;
}

/** Compare dotted numeric versions ("v1.10.2" > "1.9"); non-numeric suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v.replace(/^v/, "").split(/[.\-+]/).map((p) => parseInt(p, 10)).filter((n) => !isNaN(n));
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function checkEOL(
  product: string,
  version: string
): Promise<EolResult | null> {
  try {
    await sleep(300);
    const res = await fetchWithRetry(`${EOL_API}/${product}.json`);
    if (!res.ok) return null;

    const cycles: EolCycle[] = await res.json();
    const normalizedVersion = normalizeVersion(version);

    // Find matching cycle
    const cycle = cycles.find((c) => {
      const cycleCycle = String(c.cycle);
      return (
        normalizedVersion.startsWith(cycleCycle) ||
        cycleCycle === normalizedVersion ||
        version.startsWith(cycleCycle)
      );
    });

    if (!cycle) return null;

    const now = new Date();
    const eolDate = cycle.eol ? new Date(String(cycle.eol)) : null;
    const eosDate = cycle.extendedSupport ? new Date(String(cycle.extendedSupport)) : null;

    const latestCycle = cycles[0];

    return {
      product,
      version,
      eolDate: eolDate?.toISOString(),
      eosDate: eosDate?.toISOString(),
      isEol: eolDate ? eolDate < now : false,
      isEos: eosDate ? eosDate < now : false,
      latestVersion: latestCycle?.latest ? String(latestCycle.latest) : undefined,
    };
  } catch (err) {
    console.error(`EOL check failed for ${product}@${version}:`, err);
    return null;
  }
}

interface EolCycle {
  cycle: string | number;
  eol?: string | boolean;
  extendedSupport?: string;
  latest?: string;
}

function normalizeVersion(version: string): string {
  // Remove leading 'v', take major.minor
  return version.replace(/^v/, "").split(".").slice(0, 2).join(".");
}

export async function checkMavenLibrary(
  groupId: string,
  artifactId: string,
  currentVersion: string
): Promise<LibraryResult | null> {
  try {
    await sleep(400);
    const url = `${MAVEN_SEARCH}?q=g:${encodeURIComponent(groupId)}+AND+a:${encodeURIComponent(artifactId)}&rows=1&wt=json`;
    const res = await fetchWithRetry(url);
    if (!res.ok) return null;

    const data = await res.json();
    const docs = data.response?.docs || [];
    if (docs.length === 0) return null;

    const doc = docs[0];
    const latestVersion: string = doc.latestVersion || doc.v || currentVersion;
    const timestamp: number = doc.timestamp;
    const lastReleaseDate = timestamp ? new Date(timestamp).toISOString() : new Date().toISOString();
    const twoYearsAgo = new Date();
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);

    const lastReleaseDateObj = new Date(lastReleaseDate);
    const isAbandoned = lastReleaseDateObj < twoYearsAgo;
    const majorVersionsBehind = calculateMajorVersionsBehind(currentVersion, latestVersion);

    return {
      latestVersion,
      lastReleaseDate,
      isAbandoned: isAbandoned || majorVersionsBehind >= 3,
      majorVersionsBehind,
    };
  } catch (err) {
    console.error(`Maven library check failed for ${groupId}:${artifactId}:`, err);
    return null;
  }
}

export async function checkGoLibrary(
  groupId: string,
  artifactId: string,
  currentVersion: string
): Promise<LibraryResult | null> {
  try {
    await sleep(400);
    const modulePath = `${groupId}/${artifactId}`;
    const url = `${GO_PROXY}/${encodeURIComponent(modulePath)}/@latest`;
    const res = await fetchWithRetry(url);
    if (!res.ok) return null;

    const data = await res.json();
    const latestVersion: string = data.Version || currentVersion;
    const lastReleaseDate: string = data.Time || new Date().toISOString();

    const twoYearsAgo = new Date();
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);

    const lastReleaseDateObj = new Date(lastReleaseDate);
    const isAbandoned = lastReleaseDateObj < twoYearsAgo;
    const majorVersionsBehind = calculateMajorVersionsBehind(currentVersion, latestVersion);

    return {
      latestVersion,
      lastReleaseDate,
      isAbandoned: isAbandoned || majorVersionsBehind >= 3,
      majorVersionsBehind,
    };
  } catch (err) {
    console.error(`Go library check failed for ${groupId}/${artifactId}:`, err);
    return null;
  }
}

export async function checkPyPILibrary(
  name: string,
  currentVersion: string
): Promise<LibraryResult | null> {
  try {
    await sleep(300);
    const res = await fetchWithRetry(`${PYPI_API}/${encodeURIComponent(name)}/json`);
    if (!res.ok) return null;

    const data = await res.json();
    const latestVersion: string = data.info?.version || currentVersion;
    const files: Array<{ upload_time_iso_8601?: string }> = data.releases?.[latestVersion] || [];
    const lastReleaseDate = files[0]?.upload_time_iso_8601 || new Date().toISOString();
    const classifiers: string[] = data.info?.classifiers || [];
    const markedInactive = classifiers.some((c) => c.startsWith("Development Status :: 7 - Inactive"));

    const twoYearsAgo = new Date();
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
    const majorVersionsBehind = calculateMajorVersionsBehind(currentVersion, latestVersion);

    return {
      latestVersion,
      lastReleaseDate,
      isAbandoned: markedInactive || new Date(lastReleaseDate) < twoYearsAgo || majorVersionsBehind >= 3,
      majorVersionsBehind,
    };
  } catch (err) {
    console.error(`PyPI library check failed for ${name}:`, err);
    return null;
  }
}

/** A single concrete release such as "2.31.0", "v1.9.2" or "5.3.20.RELEASE" (not a range or placeholder). */
export function isConcreteVersion(version: string): boolean {
  const v = version.trim();
  if (!v || v === "unknown" || v.includes("${")) return false;
  if (/[\s,<>=~^*|\[\]()!]/.test(v)) return false;
  return /^v?\d/.test(v);
}

function calculateMajorVersionsBehind(current: string, latest: string): number {
  const currentMajor = extractMajorVersion(current);
  const latestMajor = extractMajorVersion(latest);
  return Math.max(0, latestMajor - currentMajor);
}

function extractMajorVersion(version: string): number {
  // Handles "v1.2.3", "^2.0", ">=3.1,<4" (uses the first number found).
  const clean = version.replace(/^[^\d]*/, "");
  const major = parseInt(clean.split(".")[0]);
  return isNaN(major) ? 0 : major;
}

export function getEolProductsForDependency(
  groupId: string,
  artifactId: string,
  ecosystem: string
): string[] {
  if (ecosystem === "Go") {
    if (artifactId === "go" || groupId.includes("golang")) return ["go"];
    return [];
  }

  if (ecosystem === "PyPI") {
    // Python packages tracked on endoflife.date
    const pythonProducts: Record<string, string> = {
      django: "django",
    };
    const product = pythonProducts[artifactId];
    return product ? [product] : [];
  }

  const javaProducts: Record<string, string> = {
    "org.springframework.boot:spring-boot": "spring-boot",
    "org.springframework.boot:spring-boot-starter": "spring-boot",
    "org.springframework.boot:spring-boot-starter-web": "spring-boot",
    "org.springframework:spring-core": "spring-framework",
    "org.springframework:spring-web": "spring-framework",
    "org.springframework:spring-context": "spring-framework",
    "org.apache.tomcat:tomcat": "tomcat",
    "org.apache.tomcat.embed:tomcat-embed-core": "tomcat",
    "org.postgresql:postgresql": "postgresql",
    "mysql:mysql-connector-java": "mysql",
    "org.mongodb:mongodb-driver": "mongodb",
    "org.mongodb:mongo-java-driver": "mongodb",
  };

  const key = `${groupId}:${artifactId}`;
  const product = javaProducts[key];
  return product ? [product] : [];
}

export function calculateRiskScore(params: {
  cveCount: number;
  criticalCveCount: number;
  highCveCount: number;
  isEol: boolean;
  isAbandoned: boolean;
  majorVersionsBehind: number;
  repoCount: number;
}): number {
  return (
    params.cveCount * 10 +
    params.criticalCveCount * 50 +
    params.highCveCount * 20 +
    (params.isEol ? 30 : 0) +
    (params.isAbandoned ? 25 : 0) +
    params.majorVersionsBehind * 5 +
    params.repoCount * 2
  );
}
