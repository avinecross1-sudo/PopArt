import { add, dot, len, mul, norm, sub } from "./geom";
import { lightVector, outwardNormal, shadingNormals, windingSign } from "./extrude";
import type { BevelFacet, PopParams, Shape } from "./types";

/**
 * Vector bevel: one facet per front edge, a strip running inward by `bevelRadius`,
 * lightened where the edge faces the light and darkened where it faces away.
 * Renderers clip the facets to the front shape.
 */
export function buildBevel(front: Shape, params: PopParams): BevelFacet[] {
  const r = params.bevelRadius;
  if (r <= 0 || params.bevelHighlight <= 0) return [];
  const sign = windingSign(front);
  const L = lightVector(params);
  const facets: BevelFacet[] = [];

  for (const ring of front) {
    const n = ring.length;
    if (n < 3) continue;
    const nin = ring.map((p, i) => {
      const o = outwardNormal(p, ring[(i + 1) % n], sign);
      return { x: -o.x, y: -o.y };
    });
    const shadeN = shadingNormals(ring, sign);
    // inward miter vector at each vertex
    const miter = ring.map((_, i) => {
      const a = nin[(i - 1 + n) % n], b = nin[i];
      const m = norm(add(a, b));
      const c = dot(m, b);
      const scale = Math.min(3, 1 / Math.max(c, 0.33));
      return len(m) < 1e-9 ? b : mul(m, scale);
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const p0 = ring[i], p1 = ring[j];
      if (len(sub(p1, p0)) < 1e-9) continue;
      const s = dot(shadeN[i], L); // outward normal · light
      const opacity = s >= 0 ? params.bevelHighlight * s : params.bevelHighlight * 0.6 * -s;
      if (opacity < 0.02) continue;
      facets.push({
        poly: [p0, p1, add(p1, mul(miter[j], r)), add(p0, mul(miter[i], r))],
        color: s >= 0 ? "#ffffff" : "#000000",
        opacity: Math.min(1, opacity),
      });
    }
  }
  return facets;
}
