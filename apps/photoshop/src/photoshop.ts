/**
 * Everything that talks to Photoshop: reading the selected layer's outline and writing the result back.
 * Runs only inside UXP (Photoshop 2022 / 23.0 and later).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { buildScene, normalize, toHex, traceAlpha, translateShape, type PopParams, type Shape } from "@popart/engine";
import * as D from "./descriptors";
import { layerCount, planScene, type LayerSpec, type Plan } from "./plan";
import { pathContentsToShape, shapeToPathContents, type DocMetrics } from "./pspath";

declare const require: (m: string) => any;
// Tests inject a fake host through __popartHost; in Photoshop the UXP require() provides the real modules.
const hostRequire: (m: string) => any = (globalThis as any).__popartHost ?? require;
const ps = hostRequire("photoshop");
const uxp = hostRequire("uxp");
const { app, core, action, constants } = ps;
const imaging = ps.imaging; // Photoshop 24.2+ only

const play = (descs: D.Desc[]) => action.batchPlay(descs, { synchronousExecution: false, modalBehavior: "execute" });

export type SourceKind = "text" | "shape" | "pixel" | "group" | "none";

export interface SourceInfo {
  kind: SourceKind;
  name: string;
  layerId: number;
  /** True when the selection is a PopArt result group (we then use its source layer). */
  viaResult?: boolean;
}

export interface ApplyOptions {
  bodyAs: "shapes" | "smartObject";
  /** Above this many side faces the body goes in as a Smart Object instead. */
  maxFaceLayers: number;
}

export interface ApplyReport {
  layers: number;
  faces: number;
  bodyAs: "shapes" | "smartObject";
  ms: number;
  notes: string[];
}

// ---------------------------------------------------------------- result bookkeeping

const STORE_KEY = "popart.results.v1";
type ResultMap = Record<string, { group: number; source: number }>; // key: `${docId}:${sourceId}`

function loadResults(): ResultMap {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); } catch { return {}; }
}
function saveResults(m: ResultMap) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(m)); } catch { /* storage unavailable */ }
}

function findLayer(layers: any[], id: number): any | null {
  for (const l of layers ?? []) {
    if (l.id === id) return l;
    if (l.layers) {
      const f = findLayer(l.layers, id);
      if (f) return f;
    }
  }
  return null;
}

/** The PopArt result group a layer belongs to (itself or an ancestor), if any. */
function resultFor(doc: any, layer: any): { group: number; source: number } | null {
  const m = loadResults();
  const ids = new Set<number>();
  for (let l = layer; l && l.id !== undefined; l = l.parent) ids.add(l.id);
  for (const [k, v] of Object.entries(m)) {
    if (!k.startsWith(`${doc.id}:`)) continue;
    if (ids.has(v.group) || ids.has(v.source)) return v;
  }
  return null;
}

// ---------------------------------------------------------------- reading the source

const metrics = (doc: any): DocMetrics => ({ width: Number(doc.width), height: Number(doc.height), resolution: Number(doc.resolution) || 72 });

async function layerDescriptor(id: number): Promise<any> {
  const [d] = await play([D.getLayer(id)]);
  return d ?? {};
}

function kindFromDescriptor(d: any): SourceKind {
  // layerKind: 1 pixel, 3 text, 4 vector, 5 smart object, 7 group, 9/10/11 gradient/pattern/solid fill, 12 background
  const k = Number(d.layerKind);
  if (k === 3) return "text";
  if (k === 7) return "group";
  if ([4, 9, 10, 11].includes(k)) return "shape"; // without a vector mask, reading falls back to tracing pixels
  return "pixel";
}

/** Describe the active layer for the panel (no modal state needed). */
export async function describeSelection(): Promise<SourceInfo> {
  const doc = app.activeDocument;
  if (!doc) return { kind: "none", name: "No document open", layerId: -1 };
  const layer = doc.activeLayers?.[0];
  if (!layer) return { kind: "none", name: "Select a layer", layerId: -1 };
  const res = resultFor(doc, layer);
  const sourceId = res ? res.source : layer.id;
  const src = findLayer(doc.layers, sourceId) ?? layer;
  const d = await layerDescriptor(src.id);
  return { kind: kindFromDescriptor(d), name: src.name, layerId: src.id, viaResult: !!res };
}

async function saveWorkPath(): Promise<object | null> {
  try {
    const [r] = await play([D.getWorkPath()]);
    return r?.pathContents ?? null;
  } catch {
    return null;
  }
}

async function restoreWorkPath(saved: object | null) {
  try {
    if (saved) await play([D.setWorkPath(saved)]);
    else await play([D.deleteWorkPath()]);
  } catch { /* nothing to restore */ }
}

async function readWorkPath(doc: any): Promise<Shape> {
  const [r] = await play([D.getWorkPath()]);
  return pathContentsToShape(r?.pathContents, metrics(doc));
}

/** Read the outline of a layer as an engine shape. Must run inside executeAsModal. */
export async function readSourceShape(doc: any, layerId: number, kind: SourceKind, notes: string[]): Promise<Shape> {
  await play([D.selectLayer(layerId)]);
  if (kind === "shape") {
    const [r] = await play([D.getVectorMaskOfActive()]);
    const s = pathContentsToShape(r?.pathContents, metrics(doc));
    if (s.length) return s;
    notes.push("Could not read the shape's path; traced its pixels instead.");
    return readPixels(doc, layerId, notes);
  }
  if (kind === "text") {
    const saved = await saveWorkPath();
    try {
      await play([D.workPathFromText()]);
      return await readWorkPath(doc);
    } finally {
      await restoreWorkPath(saved);
    }
  }
  return readPixels(doc, layerId, notes);
}

async function readPixels(doc: any, layerId: number, notes: string[]): Promise<Shape> {
  if (imaging?.getPixels) {
    const res = await imaging.getPixels({ documentID: doc.id, layerID: layerId, componentSize: 8, applyAlpha: false });
    try {
      const img = res.imageData;
      const data: Uint8Array = await img.getData({ chunky: true });
      const sb = res.sourceBounds ?? { left: 0, top: 0 };
      if (!img.hasAlpha) notes.push("The layer has no transparency, so its whole rectangle was used.");
      const shape = img.hasAlpha
        ? traceAlpha({ width: img.width, height: img.height, data, channels: img.components }, { tolerance: 0.6 })
        : [[{ x: 0, y: 0 }, { x: img.width, y: 0 }, { x: img.width, y: img.height }, { x: 0, y: img.height }]];
      return translateShape(shape, { x: sb.left, y: sb.top });
    } finally {
      res.imageData?.dispose?.();
    }
  }
  // Photoshop 2022 / 2023 before 24.2: no Imaging API, let Photoshop trace the transparency.
  notes.push("Traced with Photoshop's selection-to-path (older Photoshop); edges are a little rounder.");
  const saved = await saveWorkPath();
  try {
    await play([D.selectionFromTransparency(), D.workPathFromSelection(0.5), D.deselect()]);
    return await readWorkPath(doc);
  } finally {
    await restoreWorkPath(saved);
  }
}

// ---------------------------------------------------------------- writing the result

/**
 * Some Photoshop builds read path pixels at 72 ppi instead of the document's resolution.
 * Draw a known square once per document, compare with the bounds Photoshop reports, and scale from then on.
 */
const calibration = new Map<number, number>();
async function pathScale(doc: any): Promise<number> {
  const cached = calibration.get(doc.id);
  if (cached) return cached;
  const s = Math.max(4, Math.floor(Math.min(Number(doc.width), Number(doc.height)) / 2));
  const square: Shape = [[{ x: 0, y: 0 }, { x: s, y: 0 }, { x: s, y: s }, { x: 0, y: s }]];
  const res = await play([D.setWorkPath(shapeToPathContents(square)), D.makeShapeLayer({ name: "PopArt calibration", fill: { kind: "solid", color: "#808080" } }), D.getActiveLayerId()]);
  const id = res[res.length - 1]?.layerID;
  const layer = findLayer(doc.layers, id);
  let scale = 1;
  if (layer) {
    const b = layer.boundsNoEffects ?? layer.bounds;
    const w = Number(b.right) - Number(b.left);
    if (w > 0 && Math.abs(w - s) > Math.max(1, s * 0.02)) scale = s / w;
    await layer.delete();
  }
  calibration.set(doc.id, scale);
  return scale;
}

async function createLayer(doc: any, spec: LayerSpec, scale: number): Promise<any> {
  const res = await play(D.createLayerBatch(spec, scale));
  const id = res[res.length - 1]?.layerID;
  const layer = id !== undefined ? findLayer(doc.layers, id) : doc.activeLayers[0];
  if (!layer) throw new Error(`Photoshop did not create the "${spec.name}" layer.`);
  return layer;
}

async function placeSvg(doc: any, svg: string, box: { x: number; y: number; w: number; h: number }, name: string): Promise<any> {
  const fs = uxp.storage.localFileSystem;
  const folder = await fs.getTemporaryFolder();
  const file = await folder.createFile(`popart-${Date.now()}.svg`, { overwrite: true });
  await file.write(svg);
  const token = fs.createSessionToken(file);
  await play([D.placeFile(token)]);
  const layer = doc.activeLayers[0];
  layer.name = name;
  const b = layer.boundsNoEffects ?? layer.bounds;
  const bw = Number(b.right) - Number(b.left), bh = Number(b.bottom) - Number(b.top);
  if (bw > 0 && bh > 0) {
    await layer.scale((box.w / bw) * 100, (box.h / bh) * 100, constants.AnchorPosition.TOPLEFT);
    const nb = layer.boundsNoEffects ?? layer.bounds;
    await layer.translate(box.x - Number(nb.left), box.y - Number(nb.top));
  }
  return layer;
}

async function group(doc: any, layers: any[], name: string): Promise<any> {
  const g = await doc.groupLayers(layers);
  g.name = name;
  return g;
}

async function removeResult(doc: any, source: any, res: { group: number; source: number }) {
  const g = findLayer(doc.layers, res.group);
  if (!g) return;
  if (source) source.move(g, constants.ElementPlacement.PLACEBEFORE); // take the front layer out first
  await g.delete();
}

/** Run inside one history step. */
async function modal<T>(name: string, fn: () => Promise<T>): Promise<T> {
  let out!: T;
  await core.executeAsModal(
    async (ctx: any) => {
      const doc = app.activeDocument;
      const h = await ctx.hostControl.suspendHistory({ documentID: doc.id, name });
      try {
        out = await fn();
      } finally {
        await ctx.hostControl.resumeHistory(h);
      }
    },
    { commandName: name },
  );
  return out;
}

/** Build the pop-out for the selected layer and write it into the document. */
export async function applyToSelection(params: PopParams, opts: ApplyOptions): Promise<ApplyReport> {
  const t0 = Date.now();
  return modal("PopArt 2.5D", async () => {
    const notes: string[] = [];
    const doc = app.activeDocument;
    if (!doc) throw new Error("Open a document first.");
    const active = doc.activeLayers?.[0];
    if (!active) throw new Error("Select a text, shape or pixel layer.");

    const prev = resultFor(doc, active);
    const sourceId = prev ? prev.source : active.id;
    const source = findLayer(doc.layers, sourceId);
    if (!source) throw new Error("The original layer of this PopArt result is gone.");
    const d = await layerDescriptor(sourceId);
    const kind = kindFromDescriptor(d);
    if (kind === "group") throw new Error("Select a single layer, not a group.");

    if (prev) await removeResult(doc, source, prev);

    const shape = normalize(await readSourceShape(doc, sourceId, kind, notes));
    if (!shape.length) throw new Error("The layer has no outline to extrude (is it empty?).");

    const scene = buildScene(shape, params);
    let bodyAs = opts.bodyAs;
    if (bodyAs === "shapes" && scene.body.faces.length > opts.maxFaceLayers) {
      bodyAs = "smartObject";
      notes.push(`${scene.body.faces.length} side faces is a lot of layers, so the body went in as one Smart Object.`);
    }
    const plan: Plan = planScene(scene, { bodyAs });

    // Shape layers are drawn through the Work Path; keep the user's own and put it back afterwards.
    const savedWorkPath = await saveWorkPath();
    try {
      await play([D.selectLayer(sourceId)]);
      const scale = await pathScale(doc);
      await play([D.selectLayer(sourceId)]);

      // Every new layer lands above the active one, so creation order is bottom-to-top.
      const shadowLayers: any[] = [];
      const bodyLayers: any[] = [];
      const bevelLayers: any[] = [];
      if (plan.shadow) shadowLayers.push(await createLayer(doc, plan.shadow, scale));
      for (const spec of plan.body) bodyLayers.push(await createLayer(doc, spec, scale));
      if (plan.bodySvg && plan.bodySvgBox) bodyLayers.push(await placeSvg(doc, plan.bodySvg, plan.bodySvgBox, "Body"));

      // Front layer goes on top of the body, the bevel above it, clipped.
      const top = bodyLayers[bodyLayers.length - 1] ?? shadowLayers[0];
      if (top) source.move(top, constants.ElementPlacement.PLACEBEFORE);
      await play([D.selectLayer(sourceId)]);
      for (const spec of plan.bevel) bevelLayers.push(await createLayer(doc, spec, scale));
      for (const l of bevelLayers) l.isClippingMask = true;

      const title = `PopArt · ${source.name}`;
      let result: any;
      if (params.outputMode === "split") {
        const parts: any[] = [];
        if (shadowLayers.length) parts.push(await group(doc, shadowLayers, "Shadow"));
        if (bodyLayers.length) parts.push(await group(doc, bodyLayers, "Body"));
        parts.push(await group(doc, [source, ...bevelLayers], "Front"));
        result = await group(doc, parts, title);
      } else {
        result = await group(doc, [...shadowLayers, ...bodyLayers, source, ...bevelLayers], title);
      }

      const m = loadResults();
      m[`${doc.id}:${sourceId}`] = { group: result.id, source: sourceId };
      saveResults(m);
      await play([D.selectLayer(sourceId)]);

      return { layers: layerCount(plan), faces: scene.body.faces.length, bodyAs, ms: Date.now() - t0, notes };
    } finally {
      await restoreWorkPath(savedWorkPath);
    }
  });
}

/** Remove the PopArt result for the selection and leave the original layer where the group was. */
export async function removeFromSelection(): Promise<boolean> {
  return modal("Remove PopArt", async () => {
    const doc = app.activeDocument;
    const active = doc?.activeLayers?.[0];
    if (!active) return false;
    const res = resultFor(doc, active);
    if (!res) return false;
    const source = findLayer(doc.layers, res.source);
    await removeResult(doc, source, res);
    const m = loadResults();
    delete m[`${doc.id}:${res.source}`];
    saveResults(m);
    if (source) await play([D.selectLayer(source.id)]);
    return true;
  });
}

/** Photoshop's colour picker. Resolves to null when cancelled. */
export async function pickColor(hex: string): Promise<string | null> {
  let out: string | null = null;
  await core.executeAsModal(async () => {
    const [r] = await action.batchPlay([D.showColorPicker(hex)], {});
    const c = r?.RGBFloatColor ?? r?.color;
    if (r?.userCancelled || !c) return;
    const g = c.grain ?? c.green;
    out = toHex({ r: c.red, g, b: c.blue });
  }, { commandName: "Pick colour" });
  return out;
}

export function onSelectionChange(cb: () => void) {
  action.addNotificationListener(["select", "make", "delete", "open", "close"], cb);
}
