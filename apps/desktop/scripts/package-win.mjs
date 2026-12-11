// Runs electron-builder for Windows x64. On Linux and macOS it points electron-builder at
// scripts/nsis-no-wine, so the installer builds without Wine (see that script for why that works).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const here = fileURLToPath(new URL("..", import.meta.url));
const env = { ...process.env };
if (process.platform !== "win32" && !env.ELECTRON_BUILDER_WINE_TOOLSET_DIR) {
  env.ELECTRON_BUILDER_WINE_TOOLSET_DIR = join(here, "scripts", "nsis-no-wine");
}
const r = spawnSync("npx", ["electron-builder", "--win", "--x64", "--publish", "never"], { cwd: here, env, stdio: "inherit", shell: process.platform === "win32" });
process.exit(r.status ?? 1);
