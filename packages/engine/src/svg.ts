import type { OutputMode, PopScene, Ring, Shape } from "./types";

const f = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};

export function ringToPathData(r: Ring): string {
  if (r.length === 0) return "";
  let d = `M${f(r[0].x)} ${f(r[0].y)}`;
  for (let i = 1; i < r.length; i++) d += `L${f(r[i].x)} ${f(r[i].y)}`;
  return d + "Z";
}

export function shapeToPathData(s: Shape): string {
  return s.map(ringToPathData).join("");
}

export interface SvgOptions {
  mode?: OutputMode;
  /** Extra margin around the scene bounds, px. */
  padding?: number;
  /** Optional background colour; transparent when omitted. */
  background?: string;
  /** Write only one layer (same canvas size and position as the full scene), e.g. for separate files. */
  only?: "shadow" | "body" | "front";
}

/**
 * Serialize a scene to a standalone, fully vector SVG.
 * In split mode the result has three top-level layers (Shadow, Body, Front) that
 * Illustrator, Inkscape and Affinity open as separate layers.
 */
export function sceneToSvg(scene: PopScene, opts: SvgOptions = {}): string {
  const mode = opts.mode ?? scene.params.outputMode;
  const pad = opts.padding ?? 4;
  const b = scene.bounds;
  const x = b.minX - pad, y = b.minY - pad;
  const w = b.maxX - b.minX + pad * 2, h = b.maxY - b.minY + pad * 2;

  const defs: string[] = [];
  const shadowParts: string[] = [];
  const bodyParts: string[] = [];
  const frontParts: string[] = [];

  if (scene.shadow) {
    const s = scene.shadow;
    if (s.blurSigma > 0) {
      defs.push(
        `<filter id="pa-shadow-blur" filterUnits="userSpaceOnUse" x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}">` +
          `<feGaussianBlur stdDeviation="${f(s.blurSigma)}"/></filter>`,
      );
    }
    shadowParts.push(
      `<path d="${shapeToPathData(s.shape)}" fill="${s.color}" fill-opacity="${f(s.opacity)}"` +
        `${s.blurSigma > 0 ? ' filter="url(#pa-shadow-blur)"' : ""}/>`,
    );
  }

  const body = scene.body;
  bodyParts.push(`<path d="${shapeToPathData(body.silhouette)}" fill="${body.underlayColor}"/>`);
  body.faces.forEach((face, i) => {
    const id = `pa-g${i}`;
    defs.push(
      `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(face.from.x)}" y1="${f(face.from.y)}" x2="${f(face.to.x)}" y2="${f(face.to.y)}">` +
        `<stop offset="0" stop-color="${face.startColor}"/><stop offset="1" stop-color="${face.endColor}"/></linearGradient>`,
    );
    // a hairline stroke in the same paint hides anti-aliasing seams between neighbouring faces
    bodyParts.push(
      `<path d="${ringToPathData(face.poly)}" fill="url(#${id})" stroke="url(#${id})" stroke-width="0.6" stroke-linejoin="round"/>`,
    );
  });

  const frontD = shapeToPathData(scene.front.shape);
  frontParts.push(`<path d="${frontD}" fill="${scene.front.fill}"/>`);
  if (scene.front.bevel.length) {
    defs.push(`<clipPath id="pa-front-clip"><path d="${frontD}"/></clipPath>`);
    const facets = scene.front.bevel
      .map((bf) => `<path d="${ringToPathData(bf.poly)}" fill="${bf.color}" fill-opacity="${f(bf.opacity)}"/>`)
      .join("");
    frontParts.push(`<g id="bevel" clip-path="url(#pa-front-clip)">${facets}</g>`);
  }

  const layer = (id: string, label: string, parts: string[]) =>
    `<g id="${id}" inkscape:groupmode="layer" inkscape:label="${label}">${parts.join("")}</g>`;

  const pick = { shadow: shadowParts, body: bodyParts, front: frontParts };
  const content = opts.only
    ? `<g id="${opts.only}">${pick[opts.only].join("")}</g>`
    : mode === "split"
      ? layer("shadow", "Shadow", shadowParts) + layer("body", "Body", bodyParts) + layer("front", "Front", frontParts)
      : `<g id="popart">${shadowParts.join("")}${bodyParts.join("")}${frontParts.join("")}</g>`;

  const bg = opts.background ? `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="${opts.background}"/>` : "";

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ` +
    `viewBox="${f(x)} ${f(y)} ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}">` +
    `<defs>${defs.join("")}</defs>${bg}${content}</svg>`
  );
}
