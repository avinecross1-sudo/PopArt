// Bundles the panel into dist/ (load dist/manifest.json in UXP Developer Tool).
// --watch rebuilds on change, --package also writes dist/../popart-photoshop-<version>.ccx
import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { zipSync } from "fflate";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = join(here, "dist");
const args = new Set(process.argv.slice(2));

const options = {
  entryPoints: [join(here, "src/main.ts")],
  outfile: join(dist, "index.js"),
  bundle: true,
  format: "iife",
  platform: "neutral",
  mainFields: ["module", "main"],
  target: "es2019",
  // UXP host modules come from require() at runtime
  external: ["photoshop", "uxp"],
  logLevel: "info",
  legalComments: "none",
};

function copyStatic() {
  mkdirSync(dist, { recursive: true });
  cpSync(join(here, "static"), dist, { recursive: true });
}

function listFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

function packageCcx() {
  const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
  const files = {};
  for (const f of listFiles(dist)) files[relative(dist, f).split("\\").join("/")] = readFileSync(f);
  const out = join(here, `popart-photoshop-${manifest.version}.ccx`);
  writeFileSync(out, zipSync(files, { level: 9 }));
  console.log(`packaged ${relative(process.cwd(), out)}`);
}

rmSync(dist, { recursive: true, force: true });
copyStatic();
if (args.has("--watch")) {
  const ctx = await context(options);
  await ctx.watch();
  console.log("watching… (static files are copied once; restart after editing them)");
} else {
  await build(options);
  if (args.has("--package")) packageCcx();
}
