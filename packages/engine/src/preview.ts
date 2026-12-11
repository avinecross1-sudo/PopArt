import { boundsOf, simplifyRing } from "./geom";
import type { Shape } from "./types";

/**
 * Lighter copy of a shape for on-screen preview.
 *
 * Big documents give outlines with tens of thousands of points (traced pixel layers, long text at print size),
 * but the preview box shows them a few hundred pixels wide. Simplifying to a quarter of a preview pixel
 * (Ramer-Douglas-Peucker) and dropping rings smaller than about one preview pixel keeps the picture the same
 * while the extrusion, bevel and shadow have far fewer edges to build and paint.
 *
 * Geometry stays in document units, so depth, bevel width and blur keep their meaning.
 * Exports and Apply always use the full shape.
 *
 * @param viewPx  size of the preview area in screen pixels (the longer side is enough)
 */
export function simplifyForPreview(shape: Shape, viewPx: number, quality = 0.25): Shape {
  if (!shape.length) return shape;
  const b = boundsOf([shape]);
  const side = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  if (!(side > 0) || !(viewPx > 0)) return shape;
  // document px per preview px; the scene adds depth and shadow around the shape, so the real scale is smaller.
  const docPerPx = side / viewPx;
  const eps = docPerPx * quality;
  if (eps < 0.05) return shape;
  const minSide = docPerPx * 0.75;
  const out: Shape = [];
  for (const r of shape) {
    if (r.length < 3) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of r) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (maxX - minX < minSide && maxY - minY < minSide) continue;
    const s = simplifyRing(r, eps);
    if (s.length >= 3) out.push(s);
  }
  return out.length ? out : shape;
}

export function pointCount(shape: Shape): number {
  let n = 0;
  for (const r of shape) n += r.length;
  return n;
}
