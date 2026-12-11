/**
 * Draws the app icon with the engine itself (a popped-out "P") and writes build/icon.png (256 px)
 * and build/icon.ico (16-256 px). Run once after changing it: `node scripts/make-icon.mjs`.
 */
import { buildScene, parseSvgPath, sceneToSvg, withPreset, DEFAULT_PARAMS } from "@popart/engine";

const P =
  "M10 5 H58 C80 5 92 18 92 36 C92 55 79 67 58 67 H36 V95 H10 Z " +
  "M36 26 V46 H55 C62 46 66 42 66 36 C66 30 62 26 55 26 Z";

export function iconSvg(): string {
  const scene = buildScene(parseSvgPath(P), {
    ...withPreset(DEFAULT_PARAMS, "youtube"),
    angleDeg: 135, distance: 16, perspective: 0, frontColor: "#2563eb",
    bevelRadius: 2.5, bevelHighlight: 0.7, shadowEnabled: false,
  });
  const inner = sceneToSvg(scene, { mode: "merged" });
  const b = scene.bounds;
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const side = Math.max(w, h) * 1.12;
  const vb = `${b.minX - (side - w) / 2} ${b.minY - (side - h) / 2} ${side} ${side}`;
  // Re-wrap the engine's SVG in a square viewBox so the mark is centred.
  return inner.replace(/<svg[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="256" height="256">`);
}
