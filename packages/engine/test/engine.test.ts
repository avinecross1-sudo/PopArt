import { describe, expect, it } from "vitest";
import {
  buildScene, boundsOf, parseSvgPath, sceneToSvg, shapeArea, signedArea, traceAlpha, withPreset, DEFAULT_PARAMS,
  type Shape,
} from "../src";

const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const flat = { bevelRadius: 0, shadowEnabled: false };

describe("extrusion", () => {
  it("sweeps a square straight to the right", () => {
    const sc = buildScene([square(0, 0, 10)], { ...flat, angleDeg: 0, distance: 10 });
    const b = boundsOf([sc.body.silhouette]);
    expect(b.maxX).toBeCloseTo(20);
    expect(b.maxY).toBeCloseTo(10);
    expect(Math.abs(shapeArea(sc.body.silhouette))).toBeCloseTo(200);
  });

  it("only keeps faces that face the viewer", () => {
    const sc = buildScene([square(0, 0, 10)], { ...flat, angleDeg: 45, distance: 10 });
    expect(sc.body.faces.length).toBe(2); // right and bottom sides
  });

  it("gives the same result for either input winding", () => {
    const a = buildScene([square(0, 0, 10)], { ...flat, angleDeg: 30, distance: 12 });
    const b = buildScene([[...square(0, 0, 10)].reverse()], { ...flat, angleDeg: 30, distance: 12 });
    expect(Math.abs(shapeArea(a.body.silhouette))).toBeCloseTo(Math.abs(shapeArea(b.body.silhouette)));
    expect(a.body.faces.length).toBe(b.body.faces.length);
  });

  it("keeps holes open when the depth is smaller than the hole", () => {
    const donut: Shape = [square(0, 0, 30), [...square(10, 10, 10)].reverse()];
    const sc = buildScene(donut, { ...flat, angleDeg: 0, distance: 4 });
    expect(sc.body.silhouette.length).toBe(2);
    // visible faces: outer right side + the hole's left wall
    expect(sc.body.faces.length).toBe(2);
  });

  it("shrinks the back face with perspective", () => {
    const sc = buildScene([square(0, 0, 100)], { ...flat, angleDeg: 90, distance: 20, perspective: 0.5 });
    const b = boundsOf([sc.body.silhouette]);
    expect(b.minX).toBeCloseTo(0);
    expect(b.maxX).toBeCloseTo(100);
    expect(b.maxY).toBeLessThan(120);
  });

  it("orders faces back to front along the extrusion direction", () => {
    const sc = buildScene([square(0, 0, 10), square(20, 0, 10)], { ...flat, angleDeg: 0, distance: 5 });
    const xs = sc.body.faces.map((f) => f.from.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });
});

describe("bevel and lighting", () => {
  it("lights the edge facing the light and shades the opposite one", () => {
    const sc = buildScene([square(0, 0, 50)], { shadowEnabled: false, bevelRadius: 3, bevelHighlight: 1, lightAngleDeg: 90 });
    const top = sc.front.bevel.find((f) => f.poly[0].y === 0 && f.poly[1].y === 0);
    const bottom = sc.front.bevel.find((f) => f.poly[0].y === 50 && f.poly[1].y === 50);
    expect(top?.color).toBe("#ffffff");
    expect(bottom?.color).toBe("#000000");
  });

  it("has no bevel when the radius is 0", () => {
    expect(buildScene([square(0, 0, 10)], { bevelRadius: 0 }).front.bevel.length).toBe(0);
  });
});

describe("shadow", () => {
  it("is offset along the extrusion direction", () => {
    const sc = buildScene([square(0, 0, 10)], { bevelRadius: 0, angleDeg: 0, distance: 10, shadowDistanceFactor: 0.5 });
    const b = boundsOf([sc.shadow!.shape]);
    expect(b.minX).toBeCloseTo(5);
    expect(sc.shadow!.blurSigma).toBe(DEFAULT_PARAMS.shadowBlur / 2);
  });
});

describe("tracing", () => {
  const img = (W: number, H: number, fill: (x: number, y: number) => boolean) => {
    const data = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = fill(x, y) ? 255 : 0;
    return { width: W, height: H, data, channels: 1 as const };
  };

  it("traces a filled square", () => {
    const s = traceAlpha(img(20, 20, (x, y) => x >= 5 && x < 15 && y >= 5 && y < 15), { smooth: 0 });
    expect(s.length).toBe(1);
    expect(Math.abs(signedArea(s[0]))).toBeCloseTo(100);
  });

  it("traces a ring as outer + hole with opposite winding", () => {
    const s = traceAlpha(img(40, 40, (x, y) => {
      const d = Math.hypot(x - 20, y - 20);
      return d < 15 && d > 7;
    }));
    expect(s.length).toBe(2);
    expect(Math.sign(signedArea(s[0]))).not.toBe(Math.sign(signedArea(s[1])));
    const sc = buildScene(s, { ...flat, distance: 3 });
    expect(sc.front.shape.length).toBe(2);
  });

  it("scales output coordinates", () => {
    const s = traceAlpha(img(40, 40, (x, y) => x >= 10 && x < 30 && y >= 10 && y < 30), { scale: 0.25, smooth: 0 });
    expect(Math.abs(signedArea(s[0]))).toBeCloseTo(25);
  });
});

describe("svg path input", () => {
  it("parses lines and closes rings", () => {
    const s = parseSvgPath("M0 0 H10 V10 H0 Z");
    expect(s.length).toBe(1);
    expect(Math.abs(signedArea(s[0]))).toBeCloseTo(100);
  });

  it("parses relative commands and arcs", () => {
    const s = parseSvgPath("M10 0 a10 10 0 1 0 0.0001 0 z", 0.05);
    expect(Math.abs(signedArea(s[0]))).toBeGreaterThan(Math.PI * 100 * 0.98);
  });

  it("parses cubic curves", () => {
    const s = parseSvgPath("M0 0 C 0 10 10 10 10 0 Z");
    expect(s[0].length).toBeGreaterThan(4);
  });
});

describe("svg output", () => {
  const sc = buildScene([square(0, 0, 40)], withPreset(DEFAULT_PARAMS, "youtube"));
  it("writes three layers in split mode", () => {
    const svg = sceneToSvg(sc, { mode: "split" });
    expect(svg).toContain('inkscape:label="Shadow"');
    expect(svg).toContain('inkscape:label="Body"');
    expect(svg).toContain('inkscape:label="Front"');
    expect(svg.indexOf('id="shadow"')).toBeLessThan(svg.indexOf('id="body"'));
    expect(svg.indexOf('id="body"')).toBeLessThan(svg.indexOf('id="front"'));
  });
  it("writes one group in merged mode", () => {
    const svg = sceneToSvg(sc, { mode: "merged" });
    expect(svg).toContain('id="popart"');
    expect(svg).not.toContain("inkscape:label");
    expect(svg).not.toContain("<image");
  });
  it("writes a single layer on the full canvas with `only`", () => {
    const full = sceneToSvg(sc, { mode: "split" });
    const body = sceneToSvg(sc, { only: "body" });
    expect(body).toContain('id="body"');
    expect(body).not.toContain('id="front"');
    expect(body).not.toContain('id="shadow"');
    expect(body.match(/viewBox="[^"]+"/)![0]).toBe(full.match(/viewBox="[^"]+"/)![0]);
  });
});
