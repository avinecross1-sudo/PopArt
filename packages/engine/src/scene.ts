import { boundsOf, expandBounds, mul, norm, normalize, translateShape, union } from "./geom";
import { buildBevel } from "./bevel";
import { buildBody, extrusionVector } from "./extrude";
import { DEFAULT_PARAMS } from "./params";
import type { PopParams, PopScene, Shape, ShadowLayer } from "./types";

export interface BuildOptions {
  /** Fill of the front face. Defaults to params.frontColor. */
  frontFill?: string;
}

/** Build the full 2.5D pop-out scene from a flat outline. */
export function buildScene(input: Shape, partial: Partial<PopParams> = {}, opts: BuildOptions = {}): PopScene {
  const params: PopParams = { ...DEFAULT_PARAMS, ...partial };
  const front = normalize(input);
  const fb = boundsOf([front]);
  const center = { x: (fb.minX + fb.maxX) / 2, y: (fb.minY + fb.maxY) / 2 };

  const body = buildBody(front, params, center);
  const bevel = buildBevel(front, params);

  let shadow: ShadowLayer | null = null;
  if (params.shadowEnabled && params.shadowOpacity > 0) {
    const d = extrusionVector(params);
    const off = mul(norm(d), params.distance * params.shadowDistanceFactor);
    shadow = {
      shape: translateShape(union(body.silhouette, front), off),
      color: params.shadowColor,
      opacity: params.shadowOpacity,
      blurSigma: params.shadowBlur / 2,
    };
  }

  const parts = [front, body.silhouette, ...(shadow ? [shadow.shape] : [])];
  const bounds = expandBounds(boundsOf(parts), shadow ? shadow.blurSigma * 3 : 0);

  return {
    bounds,
    shadow,
    body,
    front: { shape: front, fill: opts.frontFill ?? params.frontColor, bevel },
    params,
  };
}
