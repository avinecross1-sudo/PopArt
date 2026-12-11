// Copies the packaged Photoshop panel (.ccx) into dist-extra/, which the installer ships in resources/photoshop.
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const ps = join(here, "..", "photoshop");
const { version } = JSON.parse(readFileSync(join(ps, "package.json"), "utf8"));
const src = join(ps, `popart-photoshop-${version}.ccx`);
const dest = join(here, "dist-extra", "photoshop");
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
copyFileSync(src, join(dest, "popart-photoshop.ccx"));
console.log(`staged popart-photoshop-${version}.ccx for the installer`);
