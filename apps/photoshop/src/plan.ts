/**
 * Turn an engine scene into a list of Photoshop layers to create. Pure: no host APIs.
 *
 * Layout in Photoshop (bottom to top):
 *   Shadow     one shape layer, solid colour, layer opacity, vector-mask feather for the blur
 *   Body       underlay shape (silhouette, mid colour) + one gradient-filled shape layer per side face,
 *              back to front; or one vector Smart Object of the body when `bodyAs` is "smartObject"
 *   Front      the user's own layer, untouched (live text / shape / pixels)
 *   Bevel      a few shape layers clipped to the front: facets grouped by colour and opacity
 */
import { offset, normalize, sceneToSvg, union, type PopScene, type Shape, type Vec } from "@popart/engine";
import { gradientPlacement, polyBounds, type PsGradientPlacement } from "./gradient";

export type Fill =
  | { kind: "solid"; color: string }
  | { kind: "gradient"; startColor: string; endColor: string; placement: PsGradientPlacement; from: Vec; to: Vec };

export interface LayerSpec {
  role: "shadow" | "underlay" | "face" | "bevel";
  name: string;
  shape: Shape;
  fill: Fill;
  /** 0..1 layer opacity. */
  opacity: number;
  /** Vector mask feather in px (the shadow's blur). */
  feather?: number;
}

export interface PlanOptions {
  bodyAs?: "shapes" | "smartObject";
  /** Grow each side face by this much (px) so anti-aliased edges of neighbours overlap instead of leaving seams. */
  faceBleed?: number;
  /** Opacity steps used to group bevel facets into a handful of layers. */
  bevelSteps?: number;
}

export interface Plan {
  shadow: LayerSpec | null;
  /** Underlay first, then faces back to front. Empty when the body goes in as a Smart Object. */
  body: LayerSpec[];
  /** SVG of the body, when the body goes in as a Smart Object. Its viewBox is `bodySvgBox`. */
  bodySvg: string | null;
  bodySvgBox: { x: number; y: number; w: number; h: number } | null;
  bevel: LayerSpec[];
}

/** Photoshop's Gaussian blur radius is about one standard deviation; the feather follows the same scale. */
export const featherFromSigma = (sigma: number) => Math.round(sigma * 10) / 10;

export function planScene(scene: PopScene, opts: PlanOptions = {}): Plan {
  const bodyAs = opts.bodyAs ?? "shapes";
  const bleed = opts.faceBleed ?? 0.3;
  const steps = opts.bevelSteps ?? 10;

  const shadow: LayerSpec | null = scene.shadow
    ? {
        role: "shadow",
        name: "Shadow",
        shape: scene.shadow.shape,
        fill: { kind: "solid", color: scene.shadow.color },
        opacity: scene.shadow.opacity,
        feather: featherFromSigma(scene.shadow.blurSigma),
      }
    : null;

  const body: LayerSpec[] = [];
  let bodySvg: string | null = null;
  let bodySvgBox: Plan["bodySvgBox"] = null;

  if (bodyAs === "smartObject") {
    const pad = 2;
    const b = scene.bounds;
    bodySvgBox = { x: b.minX - pad, y: b.minY - pad, w: b.maxX - b.minX + 2 * pad, h: b.maxY - b.minY + 2 * pad };
    // A near-invisible full-size rect keeps the placed layer's bounds equal to the viewBox, so it can be positioned exactly.
    const svg = sceneToSvg(scene, { only: "body", padding: pad });
    const r = bodySvgBox;
    bodySvg = svg.replace(
      /<\/defs>/,
      `</defs><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="#000" fill-opacity="0.004"/>`,
    );
  } else {
    body.push({
      role: "underlay",
      name: "Body base",
      shape: scene.body.silhouette,
      fill: { kind: "solid", color: scene.body.underlayColor },
      opacity: 1,
    });
    scene.body.faces.forEach((face, i) => {
      let shape = normalize([face.poly]);
      if (bleed > 0) shape = offset(shape, bleed, false);
      if (!shape.length) return;
      body.push({
        role: "face",
        name: `Side ${i + 1}`,
        shape,
        fill: {
          kind: "gradient",
          startColor: face.startColor,
          endColor: face.endColor,
          from: face.from,
          to: face.to,
          placement: gradientPlacement(face.from, face.to, polyBounds(shape.flat())),
        },
        opacity: 1,
      });
    });
  }

  // Bevel: group facets by colour and quantised opacity -> at most 2 * steps layers.
  const buckets = new Map<string, { color: string; level: number; polys: Shape }>();
  for (const f of scene.front.bevel) {
    const level = Math.max(1, Math.round(f.opacity * steps));
    const key = `${f.color}:${level}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { color: f.color, level, polys: [] }));
    b.polys.push(f.poly);
  }
  const bevel: LayerSpec[] = [...buckets.values()]
    .sort((a, b) => (a.color === b.color ? a.level - b.level : a.color < b.color ? -1 : 1))
    .map((b) => ({
      role: "bevel" as const,
      name: `Bevel ${b.color === "#ffffff" ? "light" : "shade"} ${Math.round((b.level / steps) * 100)}%`,
      shape: union(b.polys),
      fill: { kind: "solid" as const, color: b.color },
      opacity: Math.min(1, b.level / steps),
    }))
    .filter((l) => l.shape.length > 0);

  return { shadow, body, bodySvg, bodySvgBox, bevel };
}

export function layerCount(plan: Plan): number {
  return (plan.shadow ? 1 : 0) + plan.body.length + (plan.bodySvg ? 1 : 0) + plan.bevel.length;
}
