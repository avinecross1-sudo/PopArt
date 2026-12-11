import { add, dot, len, mul, norm, signedArea, sub, union } from "./geom";
import { mix, shade } from "./color";
import type { BodyLayer, PopParams, Ring, Shape, SideFace, Vec } from "./types";

/** +1 if the shape's outer rings have positive signed area, else -1. */
export function windingSign(s: Shape): number {
  let best = 0, sign = 1;
  for (const r of s) {
    const a = signedArea(r);
    if (Math.abs(a) > best) { best = Math.abs(a); sign = a >= 0 ? 1 : -1; }
  }
  return sign;
}

/** Outward unit normal of edge p→q for a ring in a shape with the given winding sign. */
export function outwardNormal(p: Vec, q: Vec, sign: number): Vec {
  const e = norm(sub(q, p));
  return sign > 0 ? { x: e.y, y: -e.x } : { x: -e.y, y: e.x };
}

/**
 * Per-edge normals for shading, averaged with nearby edges that point roughly the same way.
 * Traced or flattened outlines have tiny zig-zag edges; without this the shading flickers into stripes.
 * Real corners (> 45° turn) stay crisp.
 */
export function shadingNormals(ring: Ring, sign: number, window = 3): Vec[] {
  const n = ring.length;
  const raw = ring.map((p, i) => outwardNormal(p, ring[(i + 1) % n], sign));
  const lens = ring.map((p, i) => len(sub(ring[(i + 1) % n], p)));
  return raw.map((ni, i) => {
    let acc = mul(ni, lens[i]);
    for (const dir of [-1, 1]) {
      for (let k = 1; k <= window; k++) {
        const j = (((i + dir * k) % n) + n) % n;
        if (dot(raw[j], ni) < Math.SQRT1_2) break;
        acc = add(acc, mul(raw[j], lens[j]));
      }
    }
    return norm(acc);
  });
}

export function extrusionVector(params: PopParams): Vec {
  const a = (params.angleDeg * Math.PI) / 180;
  return { x: Math.cos(a) * params.distance, y: Math.sin(a) * params.distance };
}

/** Light direction (pointing toward the light) in screen space, from a Photoshop-style angle. */
export function lightVector(params: PopParams): Vec {
  const a = (params.lightAngleDeg * Math.PI) / 180;
  return { x: Math.cos(a), y: -Math.sin(a) };
}

/** Maps a front-face point to the corresponding back-face point. */
export function makeBackMap(center: Vec, d: Vec, perspective: number): (p: Vec) => Vec {
  const k = 1 - Math.max(0, Math.min(0.95, perspective));
  return (p) => add(add(center, mul(sub(p, center), k)), d);
}

function orient(r: Ring, sign: number): Ring {
  return Math.sign(signedArea(r)) === sign || signedArea(r) === 0 ? r : [...r].reverse();
}

export function buildBody(front: Shape, params: PopParams, center: Vec): BodyLayer {
  const d = extrusionVector(params);
  const back = makeBackMap(center, d, params.perspective);
  const sign = windingSign(front);
  const L = lightVector(params);
  const underlayColor = mix(params.bodyStartColor, params.bodyEndColor, 0.5);

  if (params.distance <= 0.01) {
    return { silhouette: front, underlayColor, faces: [] };
  }

  const quads: Ring[] = [];
  const faces: (SideFace & { key: number })[] = [];

  const MERGE_COS = Math.cos((12 * Math.PI) / 180);

  for (const ring of front) {
    const n = ring.length;
    if (n < 3) continue;
    const shadeN = shadingNormals(ring, sign);
    const dirs: Vec[] = [];
    const visible: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const p0 = ring[i], p1 = ring[(i + 1) % n];
      quads.push(orient([p0, p1, back(p1), back(p0)], sign));
      dirs.push(norm(sub(p1, p0)));
      const mid = mul(add(p0, p1), 0.5);
      visible.push(len(sub(p1, p0)) > 1e-9 && dot(outwardNormal(p0, p1, sign), sub(back(mid), mid)) > 1e-9);
    }

    // Merge runs of consecutive visible, nearly collinear edges into one face. Traced and flattened
    // outlines have many tiny edges; separate faces for each would show seams and stripes.
    const joins = (a: number, b: number) => visible[a] && visible[b] && dot(dirs[a], dirs[b]) >= MERGE_COS;
    let first = 0;
    while (first < n && joins((first - 1 + n) % n, first)) first++;
    if (first === n) first = 0; // the whole ring is one smooth visible run (rare)

    let k = 0;
    while (k < n) {
      const i = (first + k) % n;
      if (!visible[i]) { k++; continue; }
      const run = [i];
      while (k + run.length < n) {
        const j = (first + k + run.length) % n;
        if (!joins(run[0], j) || !joins(run[run.length - 1], j)) break;
        run.push(j);
      }
      k += run.length;

      const pts = run.map((r) => ring[r]);
      pts.push(ring[(run[run.length - 1] + 1) % n]);
      const a = pts[0], b = pts[pts.length - 1];
      const chord = sub(b, a);
      if (len(chord) < 1e-9) continue;
      const mid = mul(add(a, b), 0.5);
      const w = sub(back(mid), mid); // local extrusion direction (differs under perspective)
      const e = norm(chord);
      const perp = sub(w, mul(e, dot(w, e))); // iso-depth lines run parallel to the edge
      // Faces almost parallel to the extrusion are slivers whose whole gradient is squeezed into
      // a hairline; they read as dark streaks, so leave them to the underlay and their neighbours.
      if (len(perp) < 0.12 * len(w)) continue;

      let nAvg = { x: 0, y: 0 };
      for (const r of run) nAvg = add(nAvg, shadeN[r]);
      const sdot = dot(norm(nAvg), L) * params.sideShading;
      const tone = sdot >= 0 ? sdot * 0.6 : sdot;
      faces.push({
        poly: [...pts, ...pts.slice().reverse().map(back)],
        from: mid,
        to: add(mid, perp),
        startColor: shade(params.bodyStartColor, tone),
        endColor: shade(params.bodyEndColor, tone),
        key: dot(mid, norm(w)),
      });
    }
  }

  // Painter's order: a face whose front edge lies further along the extrusion direction is nearer to the viewer.
  faces.sort((a, b) => a.key - b.key);

  const backShape: Shape = front.map((r) => r.map(back));
  const silhouette = union(front, backShape, quads);
  return { silhouette, underlayColor, faces: faces.map(({ key: _k, ...f }) => f) };
}
