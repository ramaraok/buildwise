#!/usr/bin/env node
// Launcher: runs the TypeScript CLI with BuildWise's own tsconfig, so it works
// from any working directory (e.g. inside a Jenkins or GitLab job's checkout).
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsx = createRequire(import.meta.url).resolve("tsx/cli");
const res = spawnSync(
  process.execPath,
  [tsx, "--tsconfig", join(root, "tsconfig.json"), join(root, "cli", "buildwise.ts"), ...process.argv.slice(2)],
  { stdio: "inherit" }
);
if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
