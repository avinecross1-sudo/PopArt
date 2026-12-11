import type { PopScene, Ring, Shape } from "./types";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function addRing(p: Path2D, r: Ring) {
  if (!r.length) return;
  p.moveTo(r[0].x, r[0].y);
  for (let i = 1; i < r.length; i++) p.lineTo(r[i].x, r[i].y);
  p.closePath();
}

export function shapeToPath2D(s: Shape): Path2D {
  const p = new Path2D();
  for (const r of s) addRing(p, r);
  return p;
}

export interface RenderLayers {
  shadow?: boolean;
  body?: boolean;
  front?: boolean;
}

/**
 * Paint a scene into a 2D canvas context (already transformed to document space by the caller).
 * Used for the live preview and for raster export.
 */
export function renderScene(ctx: Ctx, scene: PopScene, layers: RenderLayers = {}) {
  const { shadow = true, body = true, front = true } = layers;
  ctx.save();

  if (shadow && scene.shadow) {
    const s = scene.shadow;
    ctx.save();
    ctx.globalAlpha = s.opacity;
    ctx.fillStyle = s.color;
    // ctx.filter blur is in device pixels; compensate for the current scale
    const m = ctx.getTransform();
    const scale = Math.hypot(m.a, m.b) || 1;
    if (s.blurSigma > 0 && "filter" in ctx) ctx.filter = `blur(${s.blurSigma * scale}px)`;
    ctx.fill(shapeToPath2D(s.shape));
    ctx.restore();
  }

  if (body) {
    ctx.fillStyle = scene.body.underlayColor;
    ctx.fill(shapeToPath2D(scene.body.silhouette));
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.6;
    for (const face of scene.body.faces) {
      const g = ctx.createLinearGradient(face.from.x, face.from.y, face.to.x, face.to.y);
      g.addColorStop(0, face.startColor);
      g.addColorStop(1, face.endColor);
      const p = new Path2D();
      addRing(p, face.poly);
      ctx.fillStyle = g;
      ctx.strokeStyle = g;
      ctx.fill(p);
      ctx.stroke(p);
    }
  }

  if (front) {
    const fp = shapeToPath2D(scene.front.shape);
    ctx.fillStyle = scene.front.fill;
    ctx.fill(fp);
    if (scene.front.bevel.length) {
      ctx.save();
      ctx.clip(fp);
      for (const bf of scene.front.bevel) {
        const p = new Path2D();
        addRing(p, bf.poly);
        ctx.globalAlpha = bf.opacity;
        ctx.fillStyle = bf.color;
        ctx.fill(p);
      }
      ctx.restore();
    }
  }

  ctx.restore();
}
