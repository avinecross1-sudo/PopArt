/**
 * Conversions between Photoshop path descriptors (batchPlay `pathContents`) and engine shapes.
 * Pure functions: no Photoshop APIs, so they are unit tested in Node.
 */
import { difference, flattenCubic, intersection, normalize, signedArea, union, xor, type Ring, type Shape, type Vec } from "@popart/engine";

/** A batchPlay unit value, e.g. `{ _unit: "pixelsUnit", _value: 12 }`. A bare number counts as pixels. */
export type UnitValue = { _unit?: string; _value: number } | number;

export interface DocMetrics {
  /** Document width and height in pixels. */
  width: number;
  height: number;
  /** Pixels per inch. Point units (`distanceUnit`) are 1/72 inch. */
  resolution: number;
}

export function toPx(u: UnitValue | undefined, axis: "h" | "v", doc: DocMetrics): number {
  if (u === undefined || u === null) return 0;
  if (typeof u === "number") return u;
  const val = u._value;
  switch (u._unit) {
    case "distanceUnit":
    case "pointsUnit":
      return (val * doc.resolution) / 72;
    case "percentUnit":
      return (val / 100) * (axis === "h" ? doc.width : doc.height);
    case "millimetersUnit":
      return (val / 25.4) * doc.resolution;
    case "pixelsUnit":
    default:
      return val;
  }
}

interface PsPoint {
  anchor?: { horizontal: UnitValue; vertical: UnitValue };
  /** Outgoing handle, toward the next point of the subpath. */
  forward?: { horizontal: UnitValue; vertical: UnitValue };
  /** Incoming handle, from the previous point. */
  backward?: { horizontal: UnitValue; vertical: UnitValue };
}

interface PsSubpath {
  closedSubpath?: boolean;
  points?: PsPoint[];
}

interface PsComponent {
  shapeOperation?: { _value?: string } | string;
  subpathListKey?: PsSubpath[];
}

export interface PsPathContents {
  pathComponents?: PsComponent[];
}

/** Which handle of a stored point is the outgoing one. Kept in one place in case a Photoshop version stores them the other way. */
export const HANDLES = { out: "forward", in: "backward" } as const;

const pt = (p: { horizontal: UnitValue; vertical: UnitValue } | undefined, doc: DocMetrics, fallback: Vec): Vec =>
  p ? { x: toPx(p.horizontal, "h", doc), y: toPx(p.vertical, "v", doc) } : fallback;

/** Flatten one closed subpath into a polygon ring. */
export function subpathToRing(sp: PsSubpath, doc: DocMetrics, tolerance = 0.25): Ring {
  const pts = sp.points ?? [];
  const n = pts.length;
  if (n === 0) return [];
  const anchors = pts.map((p) => pt(p.anchor, doc, { x: 0, y: 0 }));
  const outs = pts.map((p, i) => pt(p[HANDLES.out], doc, anchors[i]));
  const ins = pts.map((p, i) => pt(p[HANDLES.in], doc, anchors[i]));
  const ring: Ring = [anchors[0]];
  const segs = sp.closedSubpath === false ? n - 1 : n;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const a = anchors[i], b = anchors[j], c1 = outs[i], c2 = ins[j];
    const straight = near(a, c1) && near(b, c2);
    if (straight) ring.push(b);
    else flattenCubic(a, c1, c2, b, tolerance, ring);
  }
  // the loop ends back on anchors[0] for closed subpaths
  if (ring.length > 1 && near(ring[0], ring[ring.length - 1])) ring.pop();
  return ring;
}

const near = (a: Vec, b: Vec) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

const opOf = (c: PsComponent): string => {
  const o = c.shapeOperation;
  return (typeof o === "string" ? o : o?._value) ?? "add";
};

/**
 * Evaluate a Photoshop path the way Photoshop fills it: each component is filled (non-zero),
 * then components are combined top to bottom with their shape operation.
 */
export function pathContentsToShape(pc: PsPathContents | undefined, doc: DocMetrics, tolerance = 0.25): Shape {
  let acc: Shape = [];
  let first = true;
  for (const comp of pc?.pathComponents ?? []) {
    const rings = (comp.subpathListKey ?? []).map((sp) => subpathToRing(sp, doc, tolerance)).filter((r) => r.length >= 3);
    if (!rings.length) continue;
    const s = normalize(rings);
    const op = opOf(comp);
    if (first) { acc = s; first = false; continue; }
    if (op === "subtract") acc = difference(acc, s);
    // "Intr" decodes to the string ID interfaceIconFrameDimmed in some descriptors, so accept both
    else if (op === "intersect" || op === "interfaceIconFrameDimmed") acc = intersection(acc, s);
    else if (op === "xor") acc = xor(acc, s);
    else acc = union(acc, s);
  }
  return acc;
}

function pointInRing(p: Vec, r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Nesting depth of each ring (0 = outermost). Assumes rings do not cross, as produced by the engine's boolean ops. */
export function ringDepths(shape: Shape): number[] {
  return shape.map((r, i) => {
    const p = r[0];
    let d = 0;
    shape.forEach((o, k) => { if (k !== i && Math.abs(signedArea(o)) > Math.abs(signedArea(r)) && pointInRing(p, o)) d++; });
    return d;
  });
}

const unitPx = (v: number) => ({ _unit: "pixelsUnit", _value: Math.round(v * 1000) / 1000 });

/**
 * Write a shape as a Photoshop path descriptor in pixels. Each ring becomes its own component,
 * ordered by nesting depth: outlines are added, holes subtracted, islands inside holes added again.
 * That reads the same whatever fill rule or winding Photoshop applies.
 * `scale` corrects documents where Photoshop reads path pixels at a different resolution (see calibration).
 */
export function shapeToPathContents(shape: Shape, scale = 1): object {
  const depths = ringDepths(shape);
  const order = shape.map((_, i) => i).sort((a, b) => depths[a] - depths[b]);
  return {
    _obj: "pathClass",
    pathComponents: order.map((i, k) => ({
      _obj: "pathComponent",
      shapeOperation: { _enum: "shapeOperation", _value: k === 0 || depths[i] % 2 === 0 ? "add" : "subtract" },
      subpathListKey: [
        {
          _obj: "subpathsList",
          closedSubpath: true,
          points: shape[i].map((p) => ({
            _obj: "pathPoint",
            anchor: { _obj: "paint", horizontal: unitPx(p.x * scale), vertical: unitPx(p.y * scale) },
          })),
        },
      ],
    })),
  };
}
