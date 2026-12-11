import { cleanRing, signedArea, simplifyRing } from "./geom";
import type { Ring, Shape } from "./types";

export interface AlphaImage {
  width: number;
  height: number;
  /** Pixel data, interleaved. The last channel is used as alpha (RGBA, gray+alpha, or a 1-channel mask). */
  data: ArrayLike<number>;
  /** Channels per pixel. Default 4. */
  channels?: number;
}

export interface TraceOptions {
  /** Alpha threshold 0..255; pixels at or above it count as inside. Default 128. */
  threshold?: number;
  /** Simplification tolerance in source pixels. Default 0.75. */
  tolerance?: number;
  /** Output coordinates are multiplied by this (use 1/supersample). Default 1. */
  scale?: number;
  /** Rings smaller than this area (source px²) are dropped as noise. Default 4. */
  minArea?: number;
  /** Chaikin smoothing passes after simplification. Default 1. */
  smooth?: number;
}

/**
 * Trace the edge of a pixel layer into vector outlines (holes included).
 * Works best on solid cutouts, logos and text; soft edges are cut at the threshold.
 */
export function traceAlpha(img: AlphaImage, opts: TraceOptions = {}): Shape {
  const { width: W, height: H, data } = img;
  const ch = img.channels ?? 4;
  const thr = opts.threshold ?? 128;
  const tol = opts.tolerance ?? 0.75;
  const scale = opts.scale ?? 1;
  const minArea = opts.minArea ?? 4;
  const smoothPasses = opts.smooth ?? 1;

  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < W && y < H && data[(y * W + x) * ch + (ch - 1)] >= thr;

  // Directed boundary edges between grid corners; solid always on the right of travel (y down).
  const VW = W + 1;
  const out = new Map<number, number[]>();
  const addEdge = (ax: number, ay: number, bx: number, by: number) => {
    const a = ay * VW + ax;
    const list = out.get(a);
    const b = by * VW + bx;
    if (list) list.push(b);
    else out.set(a, [b]);
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!inside(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!inside(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!inside(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  const rings: Shape = [];
  const vx = (id: number) => id % VW;
  const vy = (id: number) => Math.floor(id / VW);

  for (const [start] of out) {
    while ((out.get(start)?.length ?? 0) > 0) {
      const pts: Ring = [];
      let cur = start;
      let px = 0, py = 0; // incoming direction
      let guard = 0;
      do {
        const list = out.get(cur)!;
        let pick = 0;
        if (list.length > 1) {
          // saddle: prefer the right turn so diagonal pixels stay separate shapes
          let best = -Infinity;
          list.forEach((nxt, i) => {
            const dx = vx(nxt) - vx(cur), dy = vy(nxt) - vy(cur);
            const cross = px * dy - py * dx;
            if (cross > best) { best = cross; pick = i; }
          });
        }
        const nxt = list.splice(pick, 1)[0];
        px = vx(nxt) - vx(cur);
        py = vy(nxt) - vy(cur);
        pts.push({ x: vx(cur), y: vy(cur) });
        cur = nxt;
        if (++guard > 4 * (W + 1) * (H + 1)) break;
      } while (cur !== start && (out.get(cur)?.length ?? 0) > 0);

      if (pts.length < 3 || Math.abs(signedArea(pts)) < minArea) continue;
      let r = simplifyRing(dropCollinear(pts), tol);
      for (let k = 0; k < smoothPasses; k++) r = chaikin(r);
      r = cleanRing(r.map((p) => ({ x: p.x * scale, y: p.y * scale })));
      if (r.length >= 3) rings.push(r);
    }
  }
  return rings;
}

function dropCollinear(r: Ring): Ring {
  const n = r.length;
  const outPts: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = r[(i - 1 + n) % n], b = r[i], c = r[(i + 1) % n];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) !== 0) outPts.push(b);
  }
  return outPts.length >= 3 ? outPts : r;
}

/** One pass of Chaikin corner cutting; keeps sharp corners (> ~60°) sharp. */
function chaikin(r: Ring): Ring {
  const n = r.length;
  if (n < 4) return r;
  const res: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = r[(i - 1 + n) % n], p = r[i], q = r[(i + 1) % n];
    const ux = p.x - a.x, uy = p.y - a.y, wx = q.x - p.x, wy = q.y - p.y;
    const cos = (ux * wx + uy * wy) / (Math.hypot(ux, uy) * Math.hypot(wx, wy) || 1);
    if (cos < 0.5) {
      res.push(p); // sharp corner: keep
    } else {
      res.push({ x: 0.75 * p.x + 0.25 * a.x, y: 0.75 * p.y + 0.25 * a.y });
      res.push({ x: 0.75 * p.x + 0.25 * q.x, y: 0.75 * p.y + 0.25 * q.y });
    }
  }
  return res;
}
