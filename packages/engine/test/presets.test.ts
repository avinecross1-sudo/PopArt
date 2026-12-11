import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARAMS, PresetLibrary, applyCustomPreset, buildScene, parsePresets, pointCount, sanitizePresetParams,
  serializePresets, shapeArea, simplifyForPreview, traceAlpha, type KeyValueStore, type Shape,
} from "../src";

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("custom presets", () => {
  it("saves, overwrites by name (any case), lists sorted and removes", () => {
    const store = memoryStore();
    const lib = new PresetLibrary(store);
    lib.save("Zebra", { ...DEFAULT_PARAMS, distance: 50 });
    lib.save("alpha", { ...DEFAULT_PARAMS, distance: 10 });
    lib.save("ZEBRA", { ...DEFAULT_PARAMS, distance: 60 });
    expect(lib.list().map((p) => p.name)).toEqual(["alpha", "ZEBRA"]);
    expect(lib.get("zebra")!.params.distance).toBe(60);
    // persisted and read back by a fresh library
    expect(new PresetLibrary(store).list().length).toBe(2);
    expect(lib.remove("Alpha")).toBe(true);
    expect(new PresetLibrary(store).list().map((p) => p.name)).toEqual(["ZEBRA"]);
  });

  it("does not store the output mode, and applying keeps the current one", () => {
    const lib = new PresetLibrary(memoryStore());
    lib.save("x", { ...DEFAULT_PARAMS, outputMode: "split", angleDeg: 200 });
    expect("outputMode" in lib.get("x")!.params).toBe(false);
    const p = applyCustomPreset({ ...DEFAULT_PARAMS, outputMode: "merged" }, lib.get("x")!);
    expect(p.outputMode).toBe("merged");
    expect(p.angleDeg).toBe(200);
  });

  it("round-trips through the file format and merges imports", () => {
    const a = new PresetLibrary(memoryStore());
    a.save("Neon mine", { ...DEFAULT_PARAMS, bodyStartColor: "#FF00AA" });
    const text = a.exportText();
    expect(JSON.parse(text).popart).toBe("presets");
    const b = new PresetLibrary(memoryStore());
    b.save("Other", DEFAULT_PARAMS);
    expect(b.importText(text)).toBe(1);
    expect(b.list().map((p) => p.name)).toEqual(["Neon mine", "Other"]);
    expect(b.get("neon mine")!.params.bodyStartColor).toBe("#ff00aa");
  });

  it("cleans untrusted files", () => {
    const p = sanitizePresetParams({ distance: 9999, perspective: -1, frontColor: "red", shadowEnabled: "yes", evil: 1 });
    expect(p.distance).toBe(100);
    expect(p.perspective).toBe(0);
    expect(p.frontColor).toBe(DEFAULT_PARAMS.frontColor);
    expect(p.shadowEnabled).toBe(DEFAULT_PARAMS.shadowEnabled);
    expect("evil" in p).toBe(false);
    expect(() => parsePresets("not json")).toThrow(/not JSON/);
    expect(() => parsePresets('{"a":1}')).toThrow(/isn't a PopArt presets file/);
    expect(parsePresets(serializePresets([{ name: "  ", params: p }]))).toEqual([]);
  });

  it("survives a corrupt store", () => {
    const store = memoryStore();
    store.setItem("popart.presets.v1", "{broken");
    expect(new PresetLibrary(store).list()).toEqual([]);
  });
});

/** A big traced outline: rows of blobs on a 4000 px canvas, like a large pixel layer. */
function bigShape(): Shape {
  const W = 4000, H = 1200;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const cx = (x % 400) - 200, cy = (y % 400) - 200;
    const r = 150 + 30 * Math.sin(Math.atan2(cy, cx) * 7);
    if (cx * cx + cy * cy < r * r) data[(y * W + x) * 4 + 3] = 255;
  }
  return traceAlpha({ width: W, height: H, data }, { tolerance: 0.5 });
}

describe("preview simplification", () => {
  it("cuts the points of a big outline a lot and keeps its area", () => {
    const shape = bigShape();
    const small = simplifyForPreview(shape, 300);
    expect(pointCount(small)).toBeLessThan(pointCount(shape) / 3);
    const ratio = Math.abs(shapeArea(small)) / Math.abs(shapeArea(shape));
    expect(Math.abs(ratio - 1)).toBeLessThan(0.01);
    expect(small.length).toBe(shape.length);

    const t0 = performance.now();
    buildScene(shape, DEFAULT_PARAMS);
    const full = performance.now() - t0;
    const t1 = performance.now();
    buildScene(small, DEFAULT_PARAMS);
    const fast = performance.now() - t1;
    console.log(`points ${pointCount(shape)} -> ${pointCount(small)}, build ${full.toFixed(0)} ms -> ${fast.toFixed(0)} ms`);
    expect(fast).toBeLessThan(full);
  });

  it("leaves small shapes alone", () => {
    const sq: Shape = [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]];
    expect(simplifyForPreview(sq, 300)).toBe(sq);
  });
});
