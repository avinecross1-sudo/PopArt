/** A 2D point in document pixels. Screen convention: +x right, +y down. */
export interface Vec {
  x: number;
  y: number;
}

/** A closed ring of points (last point is NOT repeated). */
export type Ring = Vec[];

/**
 * A filled shape: a set of rings filled with the non-zero rule.
 * Outer rings and holes have opposite winding, as produced by `normalize()`.
 */
export type Shape = Ring[];

export type OutputMode = "merged" | "split";

/** Parameters, mirroring the controls of the original PopCraft 3D prototype. */
export interface PopParams {
  /** Extrusion direction in degrees, screen convention (0 = right, 90 = down). This is the angle pad's handle direction. */
  angleDeg: number;
  /** Extrusion depth in px (angle pad radius, 0..100 in the UI). */
  distance: number;
  /** 0 = parallel extrusion, up to 0.8 = back face shrinks strongly toward a vanishing point. */
  perspective: number;
  /** Colour of the body at the front face ("Front Depth"). */
  bodyStartColor: string;
  /** Colour of the body at the back ("Back Depth"). */
  bodyEndColor: string;
  /** Front face fill colour (only used when the input has no own fill). */
  frontColor: string;
  /** Where the light comes from, Photoshop convention: degrees counter-clockwise from +x, 90 = from the top. */
  lightAngleDeg: number;
  /** Bevel highlight / shade strength, 0..1. */
  bevelHighlight: number;
  /** Bevel width in px, 0..6 in the UI (0 = no bevel). */
  bevelRadius: number;
  /** How strongly the light shades the side faces, 0..1. */
  sideShading: number;
  shadowEnabled: boolean;
  /** Shadow blur in px (0..30 in the UI). */
  shadowBlur: number;
  shadowOpacity: number;
  shadowColor: string;
  /** Shadow offset along the extrusion direction, as a fraction of `distance`. */
  shadowDistanceFactor: number;
  outputMode: OutputMode;
}

/** One visible side face of the extrusion, filled with a depth gradient. */
export interface SideFace {
  /** Quad: front edge p0 → p1, then back edge p1' → p0'. */
  poly: Ring;
  /** Gradient line in document space: colour stops run from `from` (front) to `to` (back). */
  from: Vec;
  to: Vec;
  startColor: string;
  endColor: string;
}

/** A bevel facet. Renderers clip all facets to the front shape. */
export interface BevelFacet {
  poly: Ring;
  color: string;
  opacity: number;
}

export interface ShadowLayer {
  shape: Shape;
  color: string;
  opacity: number;
  /** Gaussian blur standard deviation in px. */
  blurSigma: number;
}

export interface BodyLayer {
  /** Union of the whole extrusion (front, back and all sides). Painted first as an underlay. */
  silhouette: Shape;
  underlayColor: string;
  /** Visible side faces in back-to-front paint order. */
  faces: SideFace[];
}

export interface FrontLayer {
  shape: Shape;
  fill: string;
  bevel: BevelFacet[];
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The full vector result. Paint order: shadow, body, front. */
export interface PopScene {
  bounds: Bounds;
  shadow: ShadowLayer | null;
  body: BodyLayer;
  front: FrontLayer;
  params: PopParams;
}
