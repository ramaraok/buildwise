import { GoDependency, JavaDependency } from "@/types";

export function parsePomXml(content: string): JavaDependency[] {
  const dependencies: JavaDependency[] = [];

  // Extract properties for variable resolution
  const properties: Record<string, string> = {};
  const propsMatch = content.match(/<properties>([\s\S]*?)<\/properties>/g);
  if (propsMatch) {
    for (const block of propsMatch) {
      const propRegex = /<([\w.\-]+)>([^<]+)<\/[\w.\-]+>/g;
      let m;
      while ((m = propRegex.exec(block)) !== null) {
        properties[m[1]] = m[2].trim();
      }
    }
  }

  function resolveVersion(v: string): string {
    if (!v) return "unknown";
    const varMatch = v.match(/^\$\{(.+)\}$/);
    if (varMatch) return properties[varMatch[1]] || v;
    return v;
  }

  // Match dependency blocks
  const depRegex = /<dependency>([\s\S]*?)<\/dependency>/g;
  let match;

  while ((match = depRegex.exec(content)) !== null) {
    const block = match[1];

    const groupId = extractTag(block, "groupId");
    const artifactId = extractTag(block, "artifactId");
    const version = extractTag(block, "version");
    const scope = extractTag(block, "scope") || "compile";

    if (groupId && artifactId) {
      // Skip test and system scopes
      if (scope === "system") continue;

      dependencies.push({
        groupId: resolveVersion(groupId),
        artifactId: resolveVersion(artifactId),
        version: resolveVersion(version || "unknown"),
        scope,
        ecosystem: "Maven",
      });
    }
  }

  return dedupDependencies(dependencies);
}

function extractTag(content: string, tag: string): string {
  const match = content.match(new RegExp(`<${tag}>([^<]*)<\\/${tag}>`));
  return match ? match[1].trim() : "";
}

export function parseBuildGradle(content: string): JavaDependency[] {
  const dependencies: JavaDependency[] = [];

  const configToScope: Record<string, string> = {
    implementation: "compile",
    compile: "compile",
    api: "compile",
    runtimeOnly: "runtime",
    compileOnly: "provided",
    testImplementation: "test",
    testCompile: "test",
    testRuntimeOnly: "test",
  };

  // Match config extraction
  const configPattern = /^(implementation|compile|api|runtimeOnly|compileOnly|testImplementation|testCompile|testRuntimeOnly)/;

  // Process single-string dependencies (group:artifact:version)
  const singleDepRegex = /(?:implementation|compile|api|runtimeOnly|compileOnly|testImplementation|testCompile|testRuntimeOnly)\s*[\(\s]['"]([^'"]+)['"]/g;
  let m;

  while ((m = singleDepRegex.exec(content)) !== null) {
    const depStr = m[1];
    const parts = depStr.split(":");
    if (parts.length >= 2) {
      const configMatch = m[0].match(configPattern);
      const config = configMatch ? configMatch[1] : "implementation";
      dependencies.push({
        groupId: parts[0].trim(),
        artifactId: parts[1].trim(),
        version: parts[2] ? parts[2].trim() : "unknown",
        scope: configToScope[config] || "compile",
        ecosystem: "Gradle",
      });
    }
  }

  // Process map-style dependencies
  const mapDepRegex = /(?:implementation|compile|api|runtimeOnly|compileOnly|testImplementation|testCompile|testRuntimeOnly)\s*\(\s*group\s*[=:]\s*['"]([^'"]+)['"]\s*,\s*name\s*[=:]\s*['"]([^'"]+)['"]\s*,\s*version\s*[=:]\s*['"]([^'"]+)['"]/g;

  while ((m = mapDepRegex.exec(content)) !== null) {
    const configMatch = m[0].match(configPattern);
    const config = configMatch ? configMatch[1] : "implementation";
    dependencies.push({
      groupId: m[1].trim(),
      artifactId: m[2].trim(),
      version: m[3].trim(),
      scope: configToScope[config] || "compile",
      ecosystem: "Gradle",
    });
  }

  return dedupDependencies(dependencies);
}

export function parseGoMod(content: string): GoDependency[] {
  const dependencies: GoDependency[] = [];

  // Parse require blocks
  const requireBlockRegex = /require\s*\(([\s\S]*?)\)/g;
  let blockMatch;

  while ((blockMatch = requireBlockRegex.exec(content)) !== null) {
    const lines = blockMatch[1].split("\n");
    for (const line of lines) {
      const dep = parseGoModLine(line.trim());
      if (dep) dependencies.push(dep);
    }
  }

  // Parse single require statements
  const singleRequireRegex = /^require\s+([\w\-\.\/]+)\s+(v[\d\.]+(?:[-+][\w\.]+)?)/gm;
  let singleMatch;

  while ((singleMatch = singleRequireRegex.exec(content)) !== null) {
    const dep = parseGoModLine(`${singleMatch[1]} ${singleMatch[2]}`);
    if (dep) dependencies.push(dep);
  }

  return dedupGoDeps(dependencies);
}

function parseGoModLine(line: string): GoDependency | null {
  if (!line || line.startsWith("//")) return null;

  const indirect = line.includes("// indirect");
  const cleanLine = line.replace(/\/\/.*$/, "").trim();

  const match = cleanLine.match(/^([\w\-\.\/]+)\s+(v[\d\.]+(?:[-+][\w\.]+)?(?:\/[\w\.]+)?)/);
  if (!match) return null;

  const [, modulePath, version] = match;
  const parts = modulePath.split("/");
  const packageName = parts[parts.length - 1];
  const groupId = parts.length > 1 ? parts.slice(0, -1).join("/") : modulePath;

  return {
    groupId,
    artifactId: packageName,
    version,
    scope: indirect ? "indirect" : "compile",
    ecosystem: "Go",
    indirect,
  };
}

function dedupDependencies(deps: JavaDependency[]): JavaDependency[] {
  const seen = new Map<string, JavaDependency>();
  for (const dep of deps) {
    const key = `${dep.groupId}:${dep.artifactId}`;
    if (!seen.has(key)) {
      seen.set(key, dep);
    }
  }
  return Array.from(seen.values());
}

function dedupGoDeps(deps: GoDependency[]): GoDependency[] {
  const seen = new Map<string, GoDependency>();
  for (const dep of deps) {
    const key = `${dep.groupId}/${dep.artifactId}`;
    if (!seen.has(key)) {
      seen.set(key, dep);
    }
  }
  return Array.from(seen.values());
}
