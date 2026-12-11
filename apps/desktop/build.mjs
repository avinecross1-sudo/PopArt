// Bundles the Electron main and preload scripts (the renderer is built by Vite).
import { build } from "esbuild";

const common = { bundle: true, platform: "node", format: "cjs", target: "node20", external: ["electron"], sourcemap: false };
await build({ ...common, entryPoints: ["electron/main.ts"], outfile: "dist/main.cjs" });
await build({ ...common, entryPoints: ["electron/preload.ts"], outfile: "dist/preload.cjs" });
console.log("built dist/main.cjs, dist/preload.cjs");
