import { describe, expect, it } from "vitest";
import { boundsOf, buildScene, shapeArea, type Shape } from "@popart/engine";
import { gradientPlacement, placementToPoints } from "../src/gradient";
import { createLayerBatch, makeShapeLayer, rgb } from "../src/descriptors";
import { planScene } from "../src/plan";
import { pathContentsToShape, ringDepths, shapeToPathContents, subpathToRing, toPx, type DocMetrics } from "../src/pspath";

const doc: DocMetrics = { width: 1000, height: 500, resolution: 300 };
const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const P = (x: number, y: number) => ({ horizontal: { _unit: "pixelsUnit", _value: x }, vertical: { _unit: "pixelsUnit", _value: y } });
const sub = (pts: [number, number][]) => ({ closedSubpath: true, points: pts.map(([x, y]) => ({ anchor: P(x, y) })) });

describe("units", () => {
  it("converts points, percent and pixels", () => {
    expect(toPx({ _unit: "distanceUnit", _value: 72 }, "h", doc)).toBe(300);
    expect(toPx({ _unit: "percentUnit", _value: 50 }, "h", doc)).toBe(500);
    expect(toPx({ _unit: "percentUnit", _value: 50 }, "v", doc)).toBe(250);
    expect(toPx({ _unit: "pixelsUnit", _value: 7 }, "v", doc)).toBe(7);
    expect(toPx(9, "v", doc)).toBe(9);
  });
});

describe("reading Photoshop paths", () => {
  it("reads a straight subpath", () => {
    const r = subpathToRing(sub([[0, 0], [10, 0], [10, 10], [0, 10]]), doc);
    expect(r.length).toBe(4);
  });

  it("flattens curves using the forward and backward handles", () => {
    // a circle-ish closed curve of four points with handles
    const k = 0.5523 * 50;
    const pts = [
      { anchor: P(100, 50), forward: P(100, 50 + k), backward: P(100, 50 - k) },
      { anchor: P(50, 100), forward: P(50 - k, 100), backward: P(50 + k, 100) },
      { anchor: P(0, 50), forward: P(0, 50 - k), backward: P(0, 50 + k) },
      { anchor: P(50, 0), forward: P(50 + k, 0), backward: P(50 - k, 0) },
    ];
    const s = pathContentsToShape({ pathComponents: [{ subpathListKey: [{ closedSubpath: true, points: pts }] }] }, doc);
    expect(Math.abs(shapeArea(s))).toBeCloseTo(Math.PI * 50 * 50, -2);
  });

  it("applies component operations top to bottom", () => {
    const outer = { shapeOperation: { _value: "add" }, subpathListKey: [sub([[0, 0], [30, 0], [30, 30], [0, 30]])] };
    const hole = { shapeOperation: { _value: "subtract" }, subpathListKey: [sub([[10, 10], [20, 10], [20, 20], [10, 20]])] };
    const s = pathContentsToShape({ pathComponents: [outer, hole] }, doc);
    expect(Math.abs(shapeArea(s))).toBeCloseTo(900 - 100);
    const x = pathContentsToShape({ pathComponents: [outer, { ...hole, shapeOperation: { _value: "xor" } }] }, doc);
    expect(Math.abs(shapeArea(x))).toBeCloseTo(800);
    const i = pathContentsToShape({ pathComponents: [outer, { ...hole, shapeOperation: { _value: "interfaceIconFrameDimmed" } }] }, doc);
    expect(Math.abs(shapeArea(i))).toBeCloseTo(100);
  });

  it("keeps glyph counters inside one component (non-zero, opposite winding)", () => {
    const o = { subpathListKey: [sub([[0, 0], [30, 0], [30, 30], [0, 30]]), sub([[10, 10], [10, 20], [20, 20], [20, 10]])] };
    expect(Math.abs(shapeArea(pathContentsToShape({ pathComponents: [o] }, doc)))).toBeCloseTo(800);
  });
});

describe("writing Photoshop paths", () => {
  it("orders rings by depth: add outlines, subtract holes, add islands", () => {
    const shape: Shape = [sq(0, 0, 100), [...sq(10, 10, 80)].reverse(), sq(30, 30, 20)];
    expect(ringDepths(shape)).toEqual([0, 1, 2]);
    const pc = shapeToPathContents(shape) as { pathComponents: { shapeOperation: { _value: string } }[] };
    expect(pc.pathComponents.map((c) => c.shapeOperation._value)).toEqual(["add", "subtract", "add"]);
  });

  it("round-trips through the reader", () => {
    const shape: Shape = [sq(0, 0, 100), [...sq(10, 10, 80)].reverse(), sq(30, 30, 20)];
    const back = pathContentsToShape(shapeToPathContents(shape) as never, doc);
    expect(Math.abs(shapeArea(back))).toBeCloseTo(100 * 100 - 80 * 80 + 400);
  });

  it("applies the calibration scale", () => {
    const pc = shapeToPathContents([sq(0, 0, 10)], 0.5) as never;
    const b = boundsOf([pathContentsToShape(pc, doc)]);
    expect(b.maxX).toBeCloseTo(5);
  });
});

describe("gradient placement", () => {
  it("round-trips start and end points for any direction", () => {
    const box = { minX: 10, minY: 20, maxX: 110, maxY: 60 };
    for (const [from, to] of [
      [{ x: 30, y: 30 }, { x: 60, y: 50 }],
      [{ x: 100, y: 25 }, { x: 20, y: 55 }],
      [{ x: 60, y: 20 }, { x: 60, y: 60 }],
    ]) {
      const p = gradientPlacement(from, to, box);
      const q = placementToPoints(p, box);
      expect(q.from.x).toBeCloseTo(from.x, 1);
      expect(q.from.y).toBeCloseTo(from.y, 1);
      expect(q.to.x).toBeCloseTo(to.x, 1);
      expect(q.to.y).toBeCloseTo(to.y, 1);
    }
  });

  it("uses Photoshop's angle convention (counter-clockwise, y up)", () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(gradientPlacement({ x: 5, y: 10 }, { x: 5, y: 0 }, box).angle).toBeCloseTo(90);
    expect(gradientPlacement({ x: 0, y: 5 }, { x: 10, y: 5 }, box)).toMatchObject({ angle: 0, scale: 100, offsetX: 0, offsetY: 0 });
  });
});

describe("layer plan", () => {
  const letter: Shape = [sq(0, 0, 60), [...sq(20, 20, 20)].reverse()];

  it("makes shadow, underlay, one layer per side face, and grouped bevel layers", () => {
    const scene = buildScene(letter, { angleDeg: 45, distance: 20, bevelRadius: 3, bevelHighlight: 0.8 });
    const plan = planScene(scene);
    expect(plan.shadow?.feather).toBeGreaterThan(0);
    expect(plan.body[0].role).toBe("underlay");
    expect(plan.body.length).toBe(1 + scene.body.faces.length);
    expect(plan.body.slice(1).every((l) => l.fill.kind === "gradient")).toBe(true);
    expect(plan.bevel.length).toBeGreaterThan(0);
    expect(plan.bevel.length).toBeLessThanOrEqual(20);
    expect(plan.bodySvg).toBeNull();
  });

  it("can put the body in as one SVG for a Smart Object", () => {
    const scene = buildScene(letter, { distance: 20 });
    const plan = planScene(scene, { bodyAs: "smartObject" });
    expect(plan.body).toEqual([]);
    expect(plan.bodySvg).toContain("<linearGradient");
    expect(plan.bodySvg).toContain('fill-opacity="0.004"');
    expect(plan.bodySvgBox!.w).toBeGreaterThan(60);
  });

  it("skips shadow and bevel when they are off", () => {
    const plan = planScene(buildScene(letter, { shadowEnabled: false, bevelRadius: 0 }));
    expect(plan.shadow).toBeNull();
    expect(plan.bevel).toEqual([]);
  });
});

describe("descriptors", () => {
  it("writes colours with Photoshop's 'grain' key", () => {
    expect(rgb("#102030")).toEqual({ _obj: "RGBColor", red: 16, grain: 32, blue: 48 });
  });

  it("builds a gradient fill layer with 0..4096 stops", () => {
    const d = makeShapeLayer({
      name: "Side 1",
      fill: { kind: "gradient", startColor: "#ff0000", endColor: "#000000", from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, placement: { angle: 0, scale: 50, offsetX: 0, offsetY: 0 } },
    }) as any;
    expect(d.using.type._obj).toBe("gradientLayer");
    expect(d.using.type.gradient.colors[1].location).toBe(4096);
  });

  it("ends every layer batch with a layer id query", () => {
    const b = createLayerBatch({ role: "shadow", name: "Shadow", shape: [sq(0, 0, 5)], fill: { kind: "solid", color: "#000" }, opacity: 0.5, feather: 4 });
    expect(b.map((d) => d._obj)).toEqual(["set", "make", "set", "set", "get"]);
  });
});
