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

/** batchPlay reports most failures as an `{ _obj: "error" }` result instead of throwing. Turn those into exceptions. */
async function playChecked(descs: D.Desc[]): Promise<any[]> {
  const out = await play(descs);
  for (const r of out ?? []) {
    if (r?._obj === "error") throw new Error(String(r.message ?? `Photoshop error ${r.result ?? ""}`).trim());
  }
  return out;
}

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

export const RESULT_PREFIX = "PopArt · ";
/** Names of the layers the plugin creates, so the user's own layer can be told apart inside a result group. */
const GENERATED = /^(Shadow|Body|Body base|Front|Side \d+|Bevel (light|shade) \d+%|PopArt calibration)$/;

function contains(group: any, id: number): boolean {
  return !!findLayer(group?.layers ?? [], id);
}

/**
 * The PopArt result a layer belongs to (the result group itself, the original layer inside it,
 * or any generated layer). Uses the saved link first, then falls back to the layer structure,
 * so results made in an earlier session or with a lost link are still found.
 */
function resultFor(doc: any, layer: any): { group: number; source: number } | null {
  const chain: any[] = [];
  for (let l = layer; l; l = l.parent) {
    if (l.id === undefined || l === doc) break;
    chain.push(l);
  }
  const m = loadResults();
  for (const [k, v] of Object.entries(m)) {
    if (!k.startsWith(`${doc.id}:`)) continue;
    const g = findLayer(doc.layers, v.group);
    if (!g || !linked(doc, g, v.source)) { delete m[k]; continue; } // stale link
    if (chain.some((l) => l.id === v.group || l.id === v.source)) { saveResults(m); return v; }
  }
  saveResults(m);
  const g = chain.find((l) => l.layers && String(l.name).startsWith(RESULT_PREFIX));
  if (g) {
    const src = findSource(g);
    return src ? { group: g.id, source: src.id } : null;
  }
  // Merged result: a Smart Object "PopArt · <name>" with the hidden original right below it.
  const sibs: any[] = layer.parent?.layers ?? doc.layers;
  const i = sibs.findIndex((l: any) => l.id === layer.id);
  const isMerged = (l: any) => l && !l.layers && String(l.name).startsWith(RESULT_PREFIX);
  if (isMerged(layer) && sibs[i + 1] && !sibs[i + 1].layers) return { group: layer.id, source: sibs[i + 1].id };
  if (i > 0 && isMerged(sibs[i - 1]) && String(sibs[i - 1].name) === RESULT_PREFIX + layer.name) return { group: sibs[i - 1].id, source: layer.id };
  return null;
}

/** A saved link still holds: the group contains the original (Split) or sits next to it as a Smart Object (Merged). */
function linked(doc: any, g: any, sourceId: number): boolean {
  return g.layers ? contains(g, sourceId) : !!findLayer(doc.layers, sourceId);
}

/** The user's own layer inside a result group: the one leaf layer that isn't one we generate. */
function findSource(group: any): any | null {
  const leaves: any[] = [];
  const walk = (ls: any[]) => ls.forEach((l) => (l.layers ? walk(l.layers) : leaves.push(l)));
  walk(group.layers ?? []);
  const own = leaves.filter((l) => !GENERATED.test(String(l.name)));
  if (own.length) return own[0];
  // the user's layer is literally called "Shadow" or similar: the front sits just under the first bevel / on top of the body
  return leaves.find((l) => !/^(Bevel|Side|Body base|Shadow$)/.test(String(l.name))) ?? null;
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

/** The Work Path's contents, or null when there is none. */
async function getWorkPathContents(): Promise<any | null> {
  for (const desc of [D.getWorkPath(), D.getWorkPathContents()]) {
    try {
      const [r] = await playChecked([desc]);
      if (r?.pathContents?.pathComponents) return r.pathContents;
    } catch { /* no work path, or this form isn't supported: try the next */ }
  }
  return null;
}

async function saveWorkPath(): Promise<object | null> {
  return getWorkPathContents();
}

async function restoreWorkPath(saved: object | null) {
  try {
    if (saved) await play([D.setWorkPath(saved)]);
    else await play([D.deleteWorkPath()]);
  } catch { /* nothing to restore */ }
}

async function readWorkPath(doc: any): Promise<Shape> {
  return pathContentsToShape(await getWorkPathContents(), metrics(doc));
}

/** Read the outline of a layer as an engine shape. Must run inside executeAsModal. */
export interface ReadOptions {
  /** Preview only: read pixel layers scaled down so their longer side is at most this many pixels. */
  maxPixels?: number;
}

export async function readSourceShape(doc: any, layerId: number, kind: SourceKind, notes: string[], opts: ReadOptions = {}): Promise<Shape> {
  await play([D.selectLayer(layerId)]);
  if (kind === "shape") {
    const [r] = await play([D.getVectorMaskOfActive()]);
    const s = pathContentsToShape(r?.pathContents, metrics(doc));
    if (s.length) return s;
    notes.push("Could not read the shape's path; traced its pixels instead.");
    return readPixels(doc, layerId, notes, opts);
  }
  if (kind === "text") {
    const saved = await saveWorkPath();
    let why = "";
    try {
      // Clear the Work Path first, so a failed conversion can't leave an older path to be read as the text.
      try { await play([D.deleteWorkPath()]); } catch { /* there was none */ }
      await playChecked([D.workPathFromText()]);
      const s = await readWorkPath(doc);
      if (s.length) return s;
      why = "the outline came back empty";
    } catch (e) {
      why = String((e as Error)?.message ?? e);
    } finally {
      await restoreWorkPath(saved);
    }
    // Typically a font that isn't installed on this computer: Photoshop still shows the text, but won't outline it.
    notes.push(`Photoshop couldn't turn the text into outlines (${why}), so its pixels were traced instead. If the font is missing, install it for crisp vector edges.`);
    return readPixels(doc, layerId, notes, opts);
  }
  return readPixels(doc, layerId, notes, opts);
}

/** Size to ask the Imaging API for, or undefined for full size. */
export function previewTargetSize(bounds: { left: number; top: number; right: number; bottom: number } | undefined, maxPixels?: number) {
  if (!bounds || !maxPixels) return undefined;
  const w = Number(bounds.right) - Number(bounds.left), h = Number(bounds.bottom) - Number(bounds.top);
  const side = Math.max(w, h);
  if (!(side > maxPixels)) return undefined;
  const k = maxPixels / side;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

async function readPixels(doc: any, layerId: number, notes: string[], opts: ReadOptions = {}): Promise<Shape> {
  if (imaging?.getPixels) {
    const layer = findLayer(doc.layers, layerId);
    const targetSize = previewTargetSize(layer?.boundsNoEffects ?? layer?.bounds, opts.maxPixels);
    const res = await imaging.getPixels({
      documentID: doc.id, layerID: layerId, componentSize: 8, applyAlpha: false, ...(targetSize ? { targetSize } : {}),
    });
    try {
      const img = res.imageData;
      const data: Uint8Array = await img.getData({ chunky: true });
      const sb = res.sourceBounds ?? { left: 0, top: 0, right: img.width, bottom: img.height };
      // With targetSize the pixels come scaled down; map them back to document pixels.
      const kx = (Number(sb.right) - Number(sb.left)) / img.width || 1;
      const ky = (Number(sb.bottom) - Number(sb.top)) / img.height || 1;
      if (!img.hasAlpha) notes.push("The layer has no transparency, so its whole rectangle was used.");
      let shape: Shape = img.hasAlpha
        ? traceAlpha({ width: img.width, height: img.height, data, channels: img.components }, { tolerance: 0.6 })
        : [[{ x: 0, y: 0 }, { x: img.width, y: 0 }, { x: img.width, y: img.height }, { x: 0, y: img.height }]];
      if (Math.abs(kx - 1) > 1e-6 || Math.abs(ky - 1) > 1e-6) shape = shape.map((r) => r.map((p) => ({ x: p.x * kx, y: p.y * ky })));
      return translateShape(shape, { x: Number(sb.left), y: Number(sb.top) });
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
    await play([D.deleteLayer(id)]);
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
  await play([D.renameLayer(layer.id, name)]);
  const b = layer.boundsNoEffects ?? layer.bounds;
  const bw = Number(b.right) - Number(b.left), bh = Number(b.bottom) - Number(b.top);
  if (bw > 0 && bh > 0) {
    await layer.scale((box.w / bw) * 100, (box.h / bh) * 100, constants.AnchorPosition.TOPLEFT);
    const nb = layer.boundsNoEffects ?? layer.bounds;
    await layer.translate(box.x - Number(nb.left), box.y - Number(nb.top));
  }
  return layer;
}

/** Group layers (by id) with Photoshop's own Group Layers command; returns the new group's id. */
async function group(ids: number[], name: string): Promise<number> {
  const res = await play([D.selectLayer(ids[0]), ...ids.slice(1).map(D.selectLayerAdd), D.groupSelected(name), D.getActiveLayerId()]);
  const id = res[res.length - 1]?.layerID;
  if (id === undefined) throw new Error("Photoshop did not create the group.");
  return id;
}

/** Take the original layer out of the result group (it lands where the group was), then delete the group. */
async function removeResult(doc: any, res: { group: number; source: number }) {
  const g = findLayer(doc.layers, res.group);
  if (!g) return;
  if (!g.layers) {
    // Merged: the result is one Smart Object and the original waits hidden beside it
    await play([D.deleteLayer(res.group)]);
    if (findLayer(doc.layers, res.source)) await play([D.showLayer(res.source)]);
    return;
  }
  const source = findLayer(doc.layers, res.source);
  if (source && contains(g, source.id)) source.move(g, constants.ElementPlacement.PLACEBEFORE);
  const still = findLayer(doc.layers, res.source);
  if (still && contains(findLayer(doc.layers, res.group), still.id)) {
    throw new Error("Could not move the original layer out of the PopArt group, so nothing was deleted.");
  }
  await play([D.deleteLayer(res.group)]);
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

    if (prev) await removeResult(doc, prev);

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
    const created: number[] = []; // layers and groups made by this Apply, for clean-up if it fails
    try {
      await play([D.selectLayer(sourceId)]);
      const scale = await pathScale(doc);

      // Merged bakes everything into one Smart Object, so it works on a copy and keeps the original hidden beside it.
      const merged = params.outputMode !== "split";
      let frontId = sourceId;
      if (merged) {
        const r = await play([D.duplicateLayer(sourceId), D.getActiveLayerId()]);
        frontId = r[r.length - 1]?.layerID;
        if (frontId === undefined) throw new Error("Photoshop did not duplicate the layer.");
        created.push(frontId);
      }
      const front = findLayer(doc.layers, frontId);
      await play([D.selectLayer(sourceId)]);

      // Every new layer lands above the active one, so creation order is bottom-to-top.
      const make = async (spec: LayerSpec) => { const l = await createLayer(doc, spec, scale); created.push(l.id); return l.id as number; };
      const shadowIds: number[] = [];
      const bodyIds: number[] = [];
      const bevelIds: number[] = [];
      if (plan.shadow) shadowIds.push(await make(plan.shadow));
      for (const spec of plan.body) bodyIds.push(await make(spec));
      if (plan.bodySvg && plan.bodySvgBox) {
        const l = await placeSvg(doc, plan.bodySvg, plan.bodySvgBox, "Body");
        created.push(l.id);
        bodyIds.push(l.id);
      }

      // Front layer goes on top of the body, the bevel above it, clipped.
      const topId = bodyIds[bodyIds.length - 1] ?? shadowIds[0];
      if (topId !== undefined) front.move(findLayer(doc.layers, topId), constants.ElementPlacement.PLACEBEFORE);
      await play([D.selectLayer(frontId)]);
      for (const spec of plan.bevel) bevelIds.push(await make(spec));
      for (const id of bevelIds) await play([D.selectLayer(id), D.clipActive()]);

      const title = `${RESULT_PREFIX}${source.name}`;
      const grp = async (ids: number[], name: string) => { const id = await group(ids, name); created.push(id); return id; };
      let resultId: number;
      if (!merged) {
        const parts: number[] = [];
        if (shadowIds.length) parts.push(await grp(shadowIds, "Shadow"));
        if (bodyIds.length) parts.push(await grp(bodyIds, "Body"));
        parts.push(await grp([sourceId, ...bevelIds], "Front"));
        resultId = await grp(parts, title);
      } else {
        const groupId = await grp([...shadowIds, ...bodyIds, frontId, ...bevelIds], title);
        const r = await play([D.selectLayer(groupId), D.convertToSmartObject(), D.getActiveLayerId()]);
        resultId = r[r.length - 1]?.layerID;
        if (resultId === undefined) throw new Error("Photoshop did not make the Smart Object.");
        created.push(resultId);
        await play([D.renameLayer(resultId, title), D.hideLayer(sourceId)]);
      }

      const m = loadResults();
      m[`${doc.id}:${sourceId}`] = { group: resultId, source: sourceId };
      saveResults(m);
      await play([D.selectLayer(merged ? resultId : sourceId)]);

      return { layers: layerCount(plan), faces: scene.body.faces.length, bodyAs, ms: Date.now() - t0, notes };
    } catch (e) {
      await rollback(doc, sourceId, created);
      throw e;
    } finally {
      await restoreWorkPath(savedWorkPath);
    }
  });
}

/** Delete whatever a failed Apply made, keeping the user's layer. */
async function rollback(doc: any, sourceId: number, created: number[]) {
  for (const id of [...created].reverse()) {
    try {
      const l = findLayer(doc.layers, id);
      if (!l) continue;
      const src = findLayer(doc.layers, sourceId);
      if (l.layers && src && contains(l, sourceId)) src.move(l, constants.ElementPlacement.PLACEBEFORE);
      await play([D.deleteLayer(id)]);
    } catch { /* keep cleaning up */ }
  }
  try { await play([D.showLayer(sourceId), D.selectLayer(sourceId)]); } catch { /* source gone */ }
}

function colorFrom(c: any): string | undefined {
  if (!c || c.red === undefined) return undefined;
  return toHex({ r: c.red, g: c.grain ?? c.green ?? 0, b: c.blue });
}

/** Best guess at how the front looks: text colour or shape fill colour. */
function frontColorOf(d: any): string | undefined {
  try {
    if (d.textKey) return colorFrom(d.textKey.textStyleRange?.[0]?.textStyle?.color);
    return colorFrom(d.adjustment?.[0]?.color);
  } catch {
    return undefined;
  }
}

export interface SelectionShape { layerId: number; shape: Shape; frontColor?: string }

/**
 * Read the selected layer's outline for the panel preview. Runs modal but rolls every change back
 * (no History step, the Work Path is untouched).
 */
const PREVIEW_READ_PX = 1200;

export async function readSelectionShape(): Promise<SelectionShape | null> {
  const doc = app.activeDocument;
  const active = doc?.activeLayers?.[0];
  if (!active) return null;
  const res = resultFor(doc, active);
  const sourceId = res ? res.source : active.id;
  let out: SelectionShape | null = null;
  await core.executeAsModal(
    async (ctx: any) => {
      const h = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: "PopArt preview" });
      try {
        const d = await layerDescriptor(sourceId);
        const kind = kindFromDescriptor(d);
        if (kind === "group" || kind === "none") return;
        // Pixel layers are read scaled down for the preview: a 6000 px layer traces in a fraction of the time.
        const shape = normalize(await readSourceShape(doc, sourceId, kind, [], { maxPixels: PREVIEW_READ_PX }));
        out = { layerId: sourceId, shape, frontColor: frontColorOf(d) };
      } finally {
        await ctx.hostControl.resumeHistory(h, false); // discard: reading must not change the document
      }
    },
    { commandName: "PopArt preview" },
  );
  return out;
}

export interface LayerForApp {
  kind: "text" | "shape" | "pixel";
  name: string;
  text?: string;
  frontColor?: string;
  shape: Shape;
}

/** Pixel layers are traced at most this large for the desktop app (it previews and exports from the outline). */
const SEND_READ_PX = 2400;

/**
 * Read the selected layer (or the source of a selected PopArt result) for "Send to PopArt app".
 * Like the preview read, it rolls every change back: no History step, the Work Path is untouched.
 */
export async function readSelectionForApp(): Promise<LayerForApp | null> {
  const doc = app.activeDocument;
  const active = doc?.activeLayers?.[0];
  if (!active) return null;
  const res = resultFor(doc, active);
  const sourceId = res ? res.source : active.id;
  const src = findLayer(doc.layers, sourceId) ?? active;
  let out: LayerForApp | null = null;
  await core.executeAsModal(
    async (ctx: any) => {
      const h = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: "PopArt send" });
      try {
        const d = await layerDescriptor(sourceId);
        const kind = kindFromDescriptor(d);
        if (kind === "group" || kind === "none") return;
        const shape = normalize(await readSourceShape(doc, sourceId, kind, [], { maxPixels: SEND_READ_PX }));
        const text = typeof d.textKey?.textKey === "string" ? d.textKey.textKey.replace(/[\r\n]+/g, " ").trim() : undefined;
        out = { kind, name: String(src.name ?? ""), text: text || undefined, frontColor: frontColorOf(d), shape };
      } finally {
        await ctx.hostControl.resumeHistory(h, false);
        try { await play([D.selectLayer(active.id)]); } catch { /* keep going */ }
      }
    },
    { commandName: "Send to PopArt app" },
  );
  return out;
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
    await removeResult(doc, res);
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

/** Id of the active layer (and document), for cheap change checks. */
export function activeKey(): string {
  try {
    const doc = app.activeDocument;
    return doc ? `${doc.id}:${doc.activeLayers?.[0]?.id ?? ""}` : "";
  } catch {
    return "";
  }
}

export function onSelectionChange(cb: () => void) {
  action.addNotificationListener(["select", "make", "delete", "open", "close"], cb);
}

// ---------------------------------------------------------------- preset files

/** Save a presets file where the user picks. Resolves to the file name, or null when cancelled. */
export async function savePresetsFile(json: string, suggestedName: string): Promise<string | null> {
  const fs = uxp.storage.localFileSystem;
  const file = await fs.getFileForSaving(suggestedName, { types: ["json"] });
  if (!file) return null;
  await file.write(json);
  return file.name ?? suggestedName;
}

/** Open a URL with the system (used to start the PopArt app through popart://). Resolves to "" on success. */
export async function openExternal(url: string, why: string): Promise<string> {
  const shell = uxp.shell;
  if (!shell?.openExternal) return "this Photoshop can't open links";
  return (await shell.openExternal(url, why)) ?? "";
}

/** Let the user pick a presets file. Resolves to its text, or null when cancelled. */
export async function openPresetsFile(): Promise<string | null> {
  const fs = uxp.storage.localFileSystem;
  const file = await fs.getFileForOpening({ types: ["json"], allowMultiple: false });
  if (!file) return null;
  const text = await file.read();
  return typeof text === "string" ? text : null;
}
