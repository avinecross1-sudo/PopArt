import ClipperLib from "clipper-lib";
import type { Bounds, Ring, Shape, Vec } from "./types";

const SCALE = 1000;

export const v = (x: number, y: number): Vec => ({ x, y });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const norm = (a: Vec): Vec => {
  const l = len(a);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};

/** Signed area; positive = clockwise on screen (y down), i.e. counter-clockwise in math axes. */
export function signedArea(r: Ring): number {
  let a = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const p = r[i], q = r[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function shapeArea(s: Shape): number {
  return s.reduce((acc, r) => acc + signedArea(r), 0);
}

export function boundsOf(shapes: Shape[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) for (const r of s) for (const p of r) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

export function expandBounds(b: Bounds, m: number): Bounds {
  return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m };
}

export function translateShape(s: Shape, d: Vec): Shape {
  return s.map((r) => r.map((p) => add(p, d)));
}

const toPath = (r: Ring): ClipperLib.Path => r.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) }));
const fromPath = (p: ClipperLib.Path): Ring => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
const toPaths = (s: Shape): ClipperLib.Paths => s.filter((r) => r.length >= 3).map(toPath);
const fromPaths = (p: ClipperLib.Paths): Shape => p.map(fromPath).filter((r) => r.length >= 3);

function execute(type: ClipperLib.ClipType, subject: Shape[], clip: Shape[]): Shape {
  const c = new ClipperLib.Clipper();
  for (const s of subject) c.AddPaths(toPaths(s), ClipperLib.PolyType.ptSubject, true);
  for (const s of clip) c.AddPaths(toPaths(s), ClipperLib.PolyType.ptClip, true);
  const out: ClipperLib.Paths = [];
  c.Execute(type, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return fromPaths(out);
}

/** Union of any number of shapes (non-zero fill). Output has consistent winding: outers positive, holes negative. */
export const union = (...shapes: Shape[]): Shape => execute(ClipperLib.ClipType.ctUnion, shapes, []);
export const difference = (a: Shape, b: Shape): Shape => execute(ClipperLib.ClipType.ctDifference, [a], [b]);
export const xor = (a: Shape, b: Shape): Shape => execute(ClipperLib.ClipType.ctXor, [a], [b]);
export const intersection = (a: Shape, b: Shape): Shape => execute(ClipperLib.ClipType.ctIntersection, [a], [b]);

/** Normalize any input (self-intersecting, mixed winding) into clean non-zero rings. */
export const normalize = (s: Shape): Shape => union(s);

/** Grow (delta > 0) or shrink (delta < 0) a shape. */
export function offset(s: Shape, delta: number, round = true): Shape {
  const co = new ClipperLib.ClipperOffset(2, 0.25 * SCALE);
  co.AddPaths(toPaths(s), round ? ClipperLib.JoinType.jtRound : ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const out: ClipperLib.Paths = [];
  co.Execute(out, delta * SCALE);
  return fromPaths(out);
}

/** Ramer–Douglas–Peucker simplification of a closed ring. */
export function simplifyRing(r: Ring, eps: number): Ring {
  if (r.length <= 4) return r;
  // split at the two farthest-apart points to handle closure
  let a = 0, b = 0, best = -1;
  for (let i = 0; i < r.length; i++) {
    const d = (r[i].x - r[0].x) ** 2 + (r[i].y - r[0].y) ** 2;
    if (d > best) { best = d; b = i; }
  }
  const part1 = rdp(r.slice(a, b + 1), eps);
  const part2 = rdp([...r.slice(b), r[0]], eps);
  const out = [...part1.slice(0, -1), ...part2.slice(0, -1)];
  return out.length >= 3 ? out : r;
}

function rdp(pts: Vec[], eps: number): Vec[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const A = pts[s], B = pts[e];
    const AB = sub(B, A);
    const L = len(AB);
    let maxD = -1, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const AP = sub(pts[i], A);
      const d = L > 1e-12 ? Math.abs(AB.x * AP.y - AB.y * AP.x) / L : len(AP);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Remove consecutive duplicate points and near-zero-length edges. */
export function cleanRing(r: Ring, minLen = 1e-6): Ring {
  const out: Ring = [];
  for (const p of r) {
    const last = out[out.length - 1];
    if (!last || len(sub(p, last)) > minLen) out.push(p);
  }
  while (out.length > 1 && len(sub(out[0], out[out.length - 1])) <= minLen) out.pop();
  return out;
}
