// Bundles make-icon.ts with esbuild, rasterises the SVG with the preinstalled Chromium (Playwright) and packs an ICO.
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const here = fileURLToPath(new URL("..", import.meta.url));
const out = join(here, "build");
mkdirSync(out, { recursive: true });

const res = await build({ entryPoints: [join(here, "scripts/make-icon.ts")], bundle: true, platform: "node", format: "esm", write: false });
const mod = await import("data:text/javascript;base64," + Buffer.from(res.outputFiles[0].text).toString("base64"));
const svg = mod.iconSvg();
writeFileSync(join(out, "icon.svg"), svg);

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const sizes = [256, 128, 64, 48, 32, 24, 16];
const pngs = [];
for (const s of sizes) {
  await page.setViewportSize({ width: s, height: s });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace(/width="256" height="256"/, `width="${s}" height="${s}"`)}</body></html>`);
  pngs.push(await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: s, height: s } }));
}
await browser.close();
writeFileSync(join(out, "icon.png"), pngs[0]);

// ICO: header + directory + PNG payloads (Vista+ reads PNG entries).
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
const dir = Buffer.alloc(16 * sizes.length);
let offset = 6 + dir.length;
sizes.forEach((s, i) => {
  const e = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, e); dir.writeUInt8(s >= 256 ? 0 : s, e + 1);
  dir.writeUInt8(0, e + 2); dir.writeUInt8(0, e + 3);
  dir.writeUInt16LE(1, e + 4); dir.writeUInt16LE(32, e + 6);
  dir.writeUInt32LE(pngs[i].length, e + 8); dir.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
writeFileSync(join(out, "icon.ico"), Buffer.concat([header, dir, ...pngs]));
console.log(`wrote build/icon.png, build/icon.ico (${sizes.join(", ")} px), build/icon.svg`);
