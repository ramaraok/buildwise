export interface GoDependency {
  groupId: string;
  artifactId: string;
  version: string;
  scope: string;
  ecosystem: "Go";
  indirect?: boolean;
}

export interface JavaDependency {
  groupId: string;
  artifactId: string;
  version: string;
  scope: string;
  ecosystem: "Maven" | "Gradle";
}

export interface PythonDependency {
  /** Always "pypi": PyPI has no group namespace, so this keeps `groupId:artifactId` display consistent. */
  groupId: string;
  /** PEP 503 normalized distribution name, e.g. "requests", "typing-extensions". */
  artifactId: string;
  /** Exact version when pinned or locked, otherwise the raw specifier (e.g. ">=2.0,<3") or "unknown". */
  version: string;
  /** compile | optional | dev | transitive */
  scope: string;
  ecosystem: "PyPI";
}

export type Dependency = JavaDependency | GoDependency | PythonDependency;

export interface RepoScanResult {
  repoId: number;
  name: string;
  fullName: string;
  language: string;
  manifestType: string;
}

export interface CveResult {
  cveId: string;
  severity: string;
  title: string;
  description: string;
  fixedVersion?: string;
  publishedDate: string;
  /** Every advisory id for this CVE (GHSA-..., PYSEC-..., GO-...). */
  aliases?: string[];
}

export interface EolResult {
  product: string;
  version: string;
  eolDate?: string;
  eosDate?: string;
  isEol: boolean;
  isEos: boolean;
  latestVersion?: string;
}

export interface LibraryResult {
  latestVersion: string;
  lastReleaseDate: string;
  isAbandoned: boolean;
  majorVersionsBehind: number;
}

export interface UpgradePriority {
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
  majorVersionsBehind: number;
  repoCount: number;
  issues: string[];
  recommendedAction: string;
  ecosystem: string;
}

export interface CostAnalysis {
  totalRepos: number;
  javaRepos: number;
  goRepos: number;
  pythonRepos: number;
  totalDependencies: number;
  sharedDependencies: number;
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
}

export interface SecuritySummary {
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
