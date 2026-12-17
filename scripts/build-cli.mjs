// Bundles the CLI into one dependency-free file for the npm package (packages/cli).
import { build } from "esbuild";
import { chmodSync, copyFileSync, readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("packages/cli/package.json", "utf8"));
const outfile = "packages/cli/dist/buildwise.cjs";

const result = await build({
  entryPoints: ["cli/buildwise.ts"],
  outfile,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  tsconfig: "tsconfig.json",
  // The CLI never touches the database; fail the build if anything pulls Prisma or Next in.
  define: { __BUILDWISE_VERSION__: JSON.stringify(pkg.version) },
  legalComments: "eof",
  metafile: true,
  logLevel: "warning",
});

const inputs = Object.keys(result.metafile.inputs);
const forbidden = inputs.filter((i) => /node_modules\/(@prisma|prisma|next|next-auth|react)\//.test(i));
if (forbidden.length) {
  console.error("CLI bundle must not include server dependencies:\n" + forbidden.slice(0, 10).join("\n"));
  process.exit(1);
}
chmodSync(outfile, 0o755);
copyFileSync("LICENSE", "packages/cli/LICENSE");
const kb = Math.round(Object.values(result.metafile.outputs)[0].bytes / 1024);
console.log(`built ${outfile} (${kb} KB, version ${pkg.version})`);
