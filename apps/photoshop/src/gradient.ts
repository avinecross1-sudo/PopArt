/**
 * Map an engine gradient (a start and end point in document space) onto Photoshop's linear
 * gradient fill parameters (angle, scale, offset), with "Align with layer" on so the reference
 * box is the layer's own bounds.
 *
 * Photoshop model used here:
 *   - the gradient is centred on the box centre plus `offset` (percent of box width / height);
 *   - `angle` is counter-clockwise from +x with y up;
 *   - at 100 % scale the gradient spans the box's extent along that angle, |W cos a| + |H sin a|.
 * If a Photoshop version measures the 100 % length differently, only `referenceLength` changes.
 */
import type { Bounds, Vec } from "@popart/engine";
import { boundsOf } from "@popart/engine";

export interface PsGradientPlacement {
  angle: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function referenceLength(w: number, h: number, angleRad: number): number {
  return Math.abs(w * Math.cos(angleRad)) + Math.abs(h * Math.sin(angleRad));
}

export function gradientPlacement(from: Vec, to: Vec, box: Bounds): PsGradientPlacement {
  const w = Math.max(1e-6, box.maxX - box.minX);
  const h = Math.max(1e-6, box.maxY - box.minY);
  const dx = to.x - from.x, dy = to.y - from.y;
  const L = Math.hypot(dx, dy);
  const a = Math.atan2(-dy, dx); // y up
  const ref = referenceLength(w, h, a);
  const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
  const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
  return {
    angle: round((a * 180) / Math.PI, 2),
    // Photoshop accepts 10..150 % in the UI, and scripts can go wider; clamp to a safe range
    scale: round(clamp((L / Math.max(ref, 1e-6)) * 100, 1, 1000), 2),
    offsetX: round(((mx - cx) / w) * 100, 3),
    offsetY: round(((my - cy) / h) * 100, 3),
  };
}

/** Inverse of `gradientPlacement`, used by the tests to check the round trip. */
export function placementToPoints(p: PsGradientPlacement, box: Bounds): { from: Vec; to: Vec } {
  const w = box.maxX - box.minX, h = box.maxY - box.minY;
  const a = (p.angle * Math.PI) / 180;
  const L = (referenceLength(w, h, a) * p.scale) / 100;
  const cx = (box.minX + box.maxX) / 2 + (p.offsetX / 100) * w;
  const cy = (box.minY + box.maxY) / 2 + (p.offsetY / 100) * h;
  const ux = Math.cos(a), uy = -Math.sin(a);
  return { from: { x: cx - (ux * L) / 2, y: cy - (uy * L) / 2 }, to: { x: cx + (ux * L) / 2, y: cy + (uy * L) / 2 } };
}

export const polyBounds = (poly: Vec[]): Bounds => boundsOf([[poly]]);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d + 0; // + 0 turns -0 into 0
