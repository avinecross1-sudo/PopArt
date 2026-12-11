/**
 * Panel preview. UXP's canvas (Photoshop 2023 / UXP 7 and later) is a small subset of the web canvas:
 * no Path2D, clip, filter or transforms are relied on here, only paths, solid fills, linear gradients
 * and globalAlpha. Coordinates are transformed by hand, the bevel is clipped with the engine's boolean
 * ops, and the shadow blur is approximated by a few offset passes.
 */
import { buildScene, intersection, type PopParams, type PopScene, type Ring, type Shape } from "@popart/engine";

type Ctx = {
  fillStyle: unknown;
  globalAlpha: number;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): { addColorStop(o: number, c: string): void };
};

/** A sample outline shown before a layer is selected: a chunky five-point star. */
export function sampleShape(): Shape {
  const pts: Ring = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? 42 : 100;
    pts.push({ x: 100 + Math.cos(a) * r, y: 100 + Math.sin(a) * r });
  }
  return [pts];
}

export interface PreviewOptions {
  width: number;
  height: number;
  background?: string;
  /** Fill of the front face (the real layer keeps its own look in Photoshop). */
  frontFill?: string;
}

export function drawPreview(ctx: Ctx, shape: Shape, params: PopParams, o: PreviewOptions): PopScene {
  const scene = buildScene(shape, params, { frontFill: o.frontFill });
  const b = scene.bounds;
  const pad = 8;
  const s = Math.min((o.width - 2 * pad) / Math.max(1, b.maxX - b.minX), (o.height - 2 * pad) / Math.max(1, b.maxY - b.minY));
  const ox = (o.width - (b.maxX - b.minX) * s) / 2 - b.minX * s;
  const oy = (o.height - (b.maxY - b.minY) * s) / 2 - b.minY * s;
  const X = (x: number) => x * s + ox, Y = (y: number) => y * s + oy;

  const path = (sh: Shape, dx = 0, dy = 0) => {
    ctx.beginPath();
    for (const r of sh) {
      if (r.length < 3) continue;
      ctx.moveTo(X(r[0].x) + dx, Y(r[0].y) + dy);
      for (let i = 1; i < r.length; i++) ctx.lineTo(X(r[i].x) + dx, Y(r[i].y) + dy);
      ctx.closePath();
    }
  };

  ctx.globalAlpha = 1;
  if (o.background) { ctx.fillStyle = o.background; ctx.fillRect(0, 0, o.width, o.height); }
  else ctx.clearRect(0, 0, o.width, o.height);

  if (scene.shadow) {
    const sh = scene.shadow;
    const blur = sh.blurSigma * s;
    // soft shadow: a ring of offset copies at low alpha
    const taps: [number, number][] = [[0, 0]];
    if (blur >= 0.75) for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      taps.push([Math.cos(a) * blur, Math.sin(a) * blur], [Math.cos(a) * blur * 0.5, Math.sin(a) * blur * 0.5]);
    }
    ctx.fillStyle = sh.color;
    ctx.globalAlpha = Math.min(1, (sh.opacity * 1.6) / taps.length);
    for (const [dx, dy] of taps) { path(sh.shape, dx, dy); ctx.fill(); }
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = scene.body.underlayColor;
  path(scene.body.silhouette);
  ctx.fill();
  for (const f of scene.body.faces) {
    const g = ctx.createLinearGradient(X(f.from.x), Y(f.from.y), X(f.to.x), Y(f.to.y));
    g.addColorStop(0, f.startColor);
    g.addColorStop(1, f.endColor);
    ctx.fillStyle = g;
    path([f.poly]);
    ctx.fill();
  }

  ctx.fillStyle = scene.front.fill;
  path(scene.front.shape);
  ctx.fill();
  for (const bf of scene.front.bevel) {
    const clipped = intersection([bf.poly], scene.front.shape);
    if (!clipped.length) continue;
    ctx.globalAlpha = bf.opacity;
    ctx.fillStyle = bf.color;
    path(clipped);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  return scene;
}
