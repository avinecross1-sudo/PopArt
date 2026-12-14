/**
 * Runs the real Photoshop glue (src/photoshop.ts) against a small fake of the UXP host:
 * a layer tree, the active layer, the Work Path and the batchPlay commands the plugin sends.
 * It checks layer order, grouping, clipping and re-apply / remove; it cannot check how Photoshop renders.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { boundsOf, DEFAULT_PARAMS } from "@popart/engine";
import { pathContentsToShape, shapeToPathContents } from "../src/pspath";

type Parent = FakeDoc | FakeLayer;
let nextId = 1;

class FakeLayer {
  id = nextId++;
  parent!: Parent;
  isClippingMask = false;
  visible = true;
  opacity = 100;
  feather = 0;
  path: any = null;
  layers?: FakeLayer[];
  constructor(public name: string, public layerKind: number, public extra: Record<string, any> = {}) {
    if (layerKind === 7) this.layers = [];
  }
  get siblings(): FakeLayer[] { return this.parent.layers!; }
  get bounds() {
    const b = this.path ? boundsOf([pathContentsToShape(this.path, metrics)]) : { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    return { left: b.minX, top: b.minY, right: b.maxX, bottom: b.maxY };
  }
  get boundsNoEffects() { return this.bounds; }
  move(rel: FakeLayer, where: string) {
    this.detach();
    const list = rel.siblings;
    const i = list.indexOf(rel);
    list.splice(where === "placeBefore" ? i : i + 1, 0, this);
    this.parent = rel.parent;
  }
  detach() { this.siblings.splice(this.siblings.indexOf(this), 1); }
  delete() { this.detach(); if (doc.active === this) doc.active = null; }
  async scale() {}
  async translate() {}
}

class FakeDoc {
  id = 1;
  width = 800;
  height = 400;
  resolution = 144;
  layers: FakeLayer[] = [];
  active: FakeLayer | null = null;
  selected: FakeLayer[] = [];
  workPath: any = null;
  get activeLayers() { return this.active ? [this.active] : []; }
  add(l: FakeLayer, parent: Parent = this, index = 0) { l.parent = parent; parent.layers!.splice(index, 0, l); return l; }
  groupSync(ls: FakeLayer[], name: string) {
    const g = new FakeLayer(name, 7);
    const first = ls[0];
    const parent = first.parent;
    const top = Math.min(...ls.map((l) => l.siblings.indexOf(l)));
    const ordered = [...ls].sort((a, b) => a.siblings.indexOf(b) - b.siblings.indexOf(a)).reverse();
    for (const l of ls) l.detach();
    this.add(g, parent, Math.min(top, parent.layers!.length));
    for (const l of ordered) { l.parent = g; g.layers!.push(l); }
    return g;
  }
}

const metrics = { width: 800, height: 400, resolution: 144 };
let doc: FakeDoc;
const log: string[] = [];

function find(list: FakeLayer[], id: number): FakeLayer | null {
  for (const l of list) {
    if (l.id === id) return l;
    if (l.layers) { const f = find(l.layers, id); if (f) return f; }
  }
  return null;
}

let failOn = "";
/** Simulate Photoshop builds that can't outline the text (missing font): "make path" answers with an error result. */
let textOutlineError = "";
/** Simulate builds that only return the Work Path when pathContents is asked for explicitly. */
let workPathOnlyByProperty = false;
function play(d: any): any {
  const t = d._target ?? [];
  if (failOn && d._obj === failOn) throw new Error(`simulated failure in ${failOn}`);
  log.push(d._obj);
  switch (d._obj) {
    case "get":
      if (t[0]?._ref === "layer" && t[0]._id !== undefined) {
        const l = find(doc.layers, t[0]._id)!;
        return { layerKind: l.layerKind, name: l.name };
      }
      if (t[0]?._property === "workPath") {
        if (!doc.workPath) return { _obj: "error", message: "The object “work path” is not currently available.", result: -25922 };
        return workPathOnlyByProperty ? {} : { pathContents: doc.workPath };
      }
      if (t[0]?._property === "pathContents" && t[1]?._property === "workPath") {
        if (!doc.workPath) return { _obj: "error", message: "no work path", result: -25922 };
        return { pathContents: doc.workPath };
      }
      if (t[0]?._property === "layerID") return { layerID: doc.active!.id };
      if (t[0]?._value === "vectorMask") return { pathContents: doc.active!.path };
      throw new Error("unknown get");
    case "select": {
      const l = find(doc.layers, t[0]._id)!;
      doc.selected = d.selectionModifier ? [...doc.selected, l] : [l];
      doc.active = l;
      return {};
    }
    case "groupEvent": {
      const a = doc.active!;
      const below = a.siblings[a.siblings.indexOf(a) + 1];
      if (!below) throw new Error("nothing to clip to");
      a.isClippingMask = true;
      return {};
    }
    case "set":
      if (t[0]?._property === "workPath") { doc.workPath = d.to; return {}; }
      if (t[0]?._id !== undefined && d.to?.name) { find(doc.layers, t[0]._id)!.name = d.to.name; return {}; }
      if (d.to?.opacity) doc.active!.opacity = d.to.opacity._value;
      if (d.to?.vectorMaskFeather) doc.active!.feather = d.to.vectorMaskFeather._value;
      return {};
    case "delete":
      if (t[0]?._ref === "layer") { find(doc.layers, t[0]._id)!.delete(); return {}; }
      doc.workPath = null;
      return {};
    case "make": {
      if (t[0]?._ref === "path") {
        if (textOutlineError) return { _obj: "error", message: textOutlineError, result: -25920 };
        doc.workPath = doc.active!.extra.glyphs;
        return {};
      }
      if (t[0]?._ref === "layerSection") {
        const g = (doc as any).groupSync(doc.selected, d.using.name);
        doc.active = g;
        doc.selected = [g];
        return {};
      }
      const a = doc.active!;
      const l = new FakeLayer(d.using.name, 4);
      l.path = doc.workPath;
      doc.add(l, a.parent, a.siblings.indexOf(a));
      doc.active = l;
      return {};
    }
    case "duplicate": {
      const src = find(doc.layers, t[0]._id)!;
      const l = new FakeLayer(`${src.name} copy`, src.layerKind, src.extra);
      l.path = src.path;
      doc.add(l, src.parent, src.siblings.indexOf(src));
      doc.active = l;
      return {};
    }
    case "newPlacedLayer": {
      const g = doc.active!;
      const so = new FakeLayer(g.name, 5, { contents: g.layers });
      doc.add(so, g.parent, g.siblings.indexOf(g));
      g.detach();
      doc.active = so;
      return {};
    }
    case "hide":
    case "show":
      find(doc.layers, d.null[0]._id)!.visible = d._obj === "show";
      return {};
    case "placeEvent": {
      const a = doc.active!;
      const l = new FakeLayer("placed", 5);
      doc.add(l, a.parent, a.siblings.indexOf(a));
      doc.active = l;
      return {};
    }
    default:
      throw new Error(`unexpected ${d._obj}`);
  }
}

const store = new Map<string, string>();

/** Imaging API fake: the pixel layer is an opaque 3000 x 1500 rectangle at (500, 200). */
const pixelCalls: any[] = [];
async function fakeGetPixels(o: any) {
  pixelCalls.push(o);
  const W = 3000, H = 1500;
  const w = o.targetSize?.width ?? W, h = o.targetSize?.height ?? H;
  const data = new Uint8Array(w * h * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  data[3] = 0; // one transparent pixel, so the layer "has alpha"
  return {
    sourceBounds: { left: 500, top: 200, right: 500 + W, bottom: 200 + H },
    imageData: { width: w, height: h, components: 4, hasAlpha: true, getData: async () => data, dispose: () => {} },
  };
}
let ps: typeof import("../src/photoshop");

beforeAll(async () => {
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  (globalThis as any).__popartHost = (m: string) =>
    m === "photoshop"
      ? {
          app: { get activeDocument() { return doc; } },
          core: { executeAsModal: async (fn: any) => fn({ hostControl: { suspendHistory: async () => 1, resumeHistory: async () => {} } }) },
          action: { batchPlay: async (ds: any[]) => ds.map(play), addNotificationListener: () => {} },
          constants: { ElementPlacement: { PLACEBEFORE: "placeBefore", PLACEAFTER: "placeAfter" }, AnchorPosition: { TOPLEFT: "topLeft" } },
          imaging: { getPixels: fakeGetPixels },
        }
      : { storage: { localFileSystem: { getTemporaryFolder: async () => ({ createFile: async () => ({ write: async () => {} }) }), createSessionToken: () => "token" } } };
  ps = await import("../src/photoshop");
});

function setupDoc() {
  doc = new FakeDoc();
  const bg = doc.add(new FakeLayer("Background", 12));
  const glyphs = shapeToPathContents([
    [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }],
    [{ x: 130, y: 130 }, { x: 130, y: 170 }, { x: 170, y: 170 }, { x: 170, y: 130 }],
  ]);
  const text = doc.add(new FakeLayer("POP", 3, { glyphs }));
  doc.active = text;
  return { bg, text };
}

const names = (ls: FakeLayer[] | undefined) => (ls ?? []).map((l) => l.name);

describe("Photoshop glue against a fake host", () => {
  it("applies in merged mode: one Smart Object, original kept hidden below it", async () => {
    const { text } = setupDoc();
    const r = await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "merged" }, { bodyAs: "shapes", maxFaceLayers: 300 });
    expect(names(doc.layers)).toEqual(["PopArt · POP", "POP", "Background"]);
    expect(doc.layers[0].layerKind).toBe(5);
    expect(text.visible).toBe(false);
    expect(doc.active).toBe(doc.layers[0]);
    // inside the Smart Object: body below a copy of the text, bevel clipped above it
    const inner: FakeLayer[] = doc.layers[0].extra.contents;
    const kids = names(inner);
    const ti = kids.indexOf("POP copy");
    expect(kids[kids.length - 1]).toBe("Shadow");
    expect(kids[kids.length - 2]).toBe("Body base");
    expect(kids.slice(ti + 1, -2).every((n) => n.startsWith("Side "))).toBe(true);
    expect(kids.slice(0, ti).every((n) => n.startsWith("Bevel "))).toBe(true);
    expect(inner.slice(0, ti).every((l) => l.isClippingMask)).toBe(true);
    expect(inner.find((l) => l.name === "Shadow")!.feather).toBeGreaterThan(0);
    expect(r.layers).toBe(inner.length - 1);
    expect(doc.workPath).toBeNull(); // the temporary work path was cleaned up
    expect(log).not.toContain("placeEvent");
  });

  it("re-applies in split mode, replacing the earlier result", async () => {
    store.clear(); // also checks that a merged result is found by its structure
    await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "split" }, { bodyAs: "shapes", maxFaceLayers: 300 });
    expect(names(doc.layers)).toEqual(["PopArt · POP", "Background"]);
    const g = doc.layers[0];
    expect(names(g.layers)).toEqual(["Front", "Body", "Shadow"]);
    expect(names(g.layers![0].layers).pop()).toBe("POP");
    expect(find(doc.layers, g.layers![0].layers!.slice(-1)[0].id)!.visible).toBe(true);
  });

  it("re-applies from the result group too, and can use a Smart Object body", async () => {
    doc.active = doc.layers[0];
    const r = await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "merged" }, { bodyAs: "smartObject", maxFaceLayers: 300 });
    expect(r.bodyAs).toBe("smartObject");
    expect(names(doc.layers)).toEqual(["PopArt · POP", "POP", "Background"]);
    expect(names(doc.layers[0].extra.contents)).toContain("Body");
  });

  it("finds an earlier result by its structure when the saved link is gone", async () => {
    store.clear();
    doc.active = doc.layers[0]; // the merged Smart Object
    await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "split" }, { bodyAs: "shapes", maxFaceLayers: 300 });
    expect(names(doc.layers)).toEqual(["PopArt · POP", "Background"]);
    store.clear();
    doc.active = doc.layers[0].layers![1].layers!.find((l) => l.name.startsWith("Side"))!; // a face inside the split result
    await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "split" }, { bodyAs: "shapes", maxFaceLayers: 300 });
    expect(names(doc.layers)).toEqual(["PopArt · POP", "Background"]);
  });

  it("cleans up everything it made when Apply fails partway", async () => {
    const before = JSON.stringify(names(doc.layers));
    failOn = "groupEvent";
    await expect(ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "merged" }, { bodyAs: "shapes", maxFaceLayers: 300 })).rejects.toThrow();
    failOn = "";
    // the old result was replaced by nothing: only the user's layer and the background remain
    expect(names(doc.layers)).toEqual(["POP", "Background"]);
    expect(doc.layers[0].visible).toBe(true);
    expect(before).toContain("PopArt");
    await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "merged" }, { bodyAs: "shapes", maxFaceLayers: 300 });
  });

  it("removes the result and puts the text back", async () => {
    expect(names(doc.layers)).toEqual(["PopArt · POP", "POP", "Background"]);
    expect(await ps.removeFromSelection()).toBe(true);
    expect(names(doc.layers)).toEqual(["POP", "Background"]);
    expect(doc.layers[0].visible).toBe(true);
  });

  it("reads big pixel layers scaled down for the preview, in document coordinates", async () => {
    setupDoc();
    const px = doc.add(new FakeLayer("Logo", 1));
    px.path = shapeToPathContents([[{ x: 500, y: 200 }, { x: 3500, y: 200 }, { x: 3500, y: 1700 }, { x: 500, y: 1700 }]]);
    doc.active = px;
    pixelCalls.length = 0;
    const r = await ps.readSelectionShape();
    expect(pixelCalls[0].targetSize).toEqual({ width: 1200, height: 600 });
    const b = boundsOf([r!.shape]);
    expect(b.minX).toBeCloseTo(500, 0);
    expect(b.maxX).toBeCloseTo(3500, 0);
    expect(b.maxY).toBeCloseTo(1700, 0);
    expect(ps.previewTargetSize({ left: 0, top: 0, right: 800, bottom: 400 }, 1200)).toBeUndefined();
  });
});

describe("Send to PopArt app: reading the layer", () => {
  it("reads a text layer's outline without leaving a Work Path, and from a result group reads its source", async () => {
    const { text } = setupDoc();
    const r = (await ps.readSelectionForApp())!;
    expect(r.kind).toBe("text");
    expect(r.name).toBe("POP");
    expect(r.shape.length).toBe(2);
    expect(boundsOf([r.shape])).toMatchObject({ minX: 100, minY: 100, maxX: 200, maxY: 200 });
    expect(doc.workPath).toBeNull();
    expect(doc.active).toBe(text);

    await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "merged" }, { bodyAs: "shapes", maxFaceLayers: 300 });
    const group = doc.layers[0];
    doc.active = group;
    const again = (await ps.readSelectionForApp())!;
    expect(again.name).toBe("POP");
    expect(again.shape.length).toBe(2);
    expect(doc.active).toBe(group);
  });
});

describe("text layers Photoshop can't outline", () => {
  const saved = shapeToPathContents([[{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }]]);

  it("falls back to tracing the text's pixels and keeps the user's Work Path", async () => {
    setupDoc();
    doc.workPath = saved;
    textOutlineError = "Could not complete your request because the font is missing.";
    pixelCalls.length = 0;
    try {
      const r = await ps.applyToSelection({ ...DEFAULT_PARAMS, outputMode: "merged" }, { bodyAs: "shapes", maxFaceLayers: 300 });
      expect(pixelCalls.length).toBe(1);
      expect(r.notes.join(" ")).toMatch(/font is missing.*pixels were traced/);
      expect(doc.workPath).toBe(saved);
    } finally {
      textOutlineError = "";
    }
  });

  it("reads the Work Path on builds that only return pathContents when asked for it", async () => {
    setupDoc();
    workPathOnlyByProperty = true;
    pixelCalls.length = 0;
    try {
      const r = (await ps.readSelectionForApp())!;
      expect(r.shape.length).toBe(2);
      expect(pixelCalls.length).toBe(0);
      expect(doc.workPath).toBeNull();
    } finally {
      workPathOnlyByProperty = false;
    }
  });
});
