/** Panel UI. Plain DOM so it runs on UXP in Photoshop 2022 and later. */
import {
  DEFAULT_PARAMS, PRESETS, PRESET_FILE_NAME, PresetLibrary, RANGES, applyCustomPreset, simplifyForPreview, withPreset,
  type PopParams, type PresetId,
} from "@popart/engine";
import {
  applyToSelection, describeSelection, onSelectionChange, openExternal, openPresetsFile, pickColor, readSelectionForApp,
  readSelectionShape, removeFromSelection, savePresetsFile, activeKey,
} from "./photoshop";
import { makeHandoff, sendToApp } from "./sendToApp";
import { drawPreview, sampleShape } from "./preview";
import type { Shape } from "@popart/engine";

const PARAMS_KEY = "popart.params.v1";
const UI_KEY = "popart.ui.v1";

type NumKey = "perspective" | "sideShading" | "lightAngleDeg" | "bevelHighlight" | "bevelRadius" | "shadowBlur" | "shadowOpacity";
type ColorKey = "bodyStartColor" | "bodyEndColor" | "shadowColor";

const SLIDERS: Record<NumKey, { min: number; max: number; step: number; fmt: (v: number) => string }> = {
  perspective: { ...RANGES.perspective, fmt: (v) => v.toFixed(2) },
  sideShading: { min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
  lightAngleDeg: { ...RANGES.lightAngleDeg, fmt: (v) => `${Math.round(v)}°` },
  bevelHighlight: { ...RANGES.bevelHighlight, fmt: (v) => v.toFixed(2) },
  bevelRadius: { ...RANGES.bevelRadius, fmt: (v) => `${v}px` },
  shadowBlur: { ...RANGES.shadowBlur, fmt: (v) => `${v}px` },
  shadowOpacity: { min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
};

interface UiState { bodyAs: "shapes" | "smartObject" }

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

let params: PopParams = load(PARAMS_KEY, { ...DEFAULT_PARAMS });
const ui: UiState = load(UI_KEY, { bodyAs: "shapes" } as UiState);
// Older versions saved a "live" flag that re-applied on every change; settings now only apply on Apply.
delete (ui as { live?: boolean }).live;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------ status

function status(text: string, err = false) {
  const el = $("status");
  el.textContent = text;
  el.className = err ? "status err" : "status";
}

async function refreshSource() {
  try {
    const s = await describeSelection();
    const el = $("source");
    const label = { text: "Text layer", shape: "Shape layer", pixel: "Pixel layer", group: "Group", none: "" }[s.kind];
    el.textContent = s.kind === "none" ? s.name : `${label}: ${s.name}${s.viaResult ? "  (re-apply)" : ""}`;
    el.className = s.kind === "none" || s.kind === "group" ? "source" : "source ok";
  } catch {
    /* panel opened before a document: ignore */
  }
}

// ------------------------------------------------------------ apply

let busy = false;
let again = false;

async function apply() {
  if (busy) { again = true; return; }
  busy = true;
  $("apply").setAttribute("disabled", "true");
  status("Building…");
  try {
    const r = await applyToSelection(params, { bodyAs: ui.bodyAs, maxFaceLayers: 300 });
    const body = r.bodyAs === "smartObject" ? "body as Smart Object" : `${r.faces} side faces`;
    status([`Done: ${r.layers} layers, ${body}, ${(r.ms / 1000).toFixed(1)} s.`, ...r.notes].join(" "));
  } catch (e) {
    status(String((e as Error)?.message ?? e), true);
  } finally {
    busy = false;
    $("apply").removeAttribute("disabled");
    refreshSource();
    if (again) { again = false; apply(); }
  }
}

// ------------------------------------------------------------ send to the desktop app

async function send() {
  if (busy) return;
  busy = true;
  const btn = $("send");
  btn.setAttribute("disabled", "true");
  status("Reading the layer…");
  try {
    const layer = await readSelectionForApp();
    if (!layer || !layer.shape.length) {
      status("Select a text, shape or pixel layer to send.", true);
      return;
    }
    const msg = makeHandoff(layer.shape, layer);
    const started = await sendToApp(
      { fetch: (u, i) => fetch(u, i), openExternal, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
      msg,
      () => status("Starting the PopArt app…"),
    );
    status(`Sent “${layer.name}” to the PopArt app${started ? " (started it)" : ""}.`);
  } catch (e) {
    status(String((e as Error)?.message ?? e), true);
  } finally {
    busy = false;
    btn.removeAttribute("disabled");
    refreshSource();
  }
}

// ------------------------------------------------------------ preview (Photoshop 2023+, UXP canvas)

let previewCtx: any = null;
let previewShape: Shape = sampleShape();
/** The preview draws a copy simplified to its own size; Apply always reads the layer in full. */
let previewLight: Shape = previewShape;
function setPreviewShape(shape: Shape) {
  previewShape = shape;
  const canvas = $("preview") as HTMLCanvasElement;
  // x2 so it stays crisp on high-DPI screens
  previewLight = simplifyForPreview(shape, 2 * Math.max(canvas.width || 268, canvas.height || 160));
}
let previewFront: string | undefined;
let previewLayer = -1;
let previewQueued = false;

function setupPreview() {
  const canvas = $("preview") as HTMLCanvasElement;
  try { previewCtx = canvas.getContext ? canvas.getContext("2d") : null; } catch { previewCtx = null; }
  if (!previewCtx) { $("previewBox").style.display = "none"; return; } // Photoshop 2022: no canvas
  $("previewBox").addEventListener("click", () => { previewLayer = -1; readPreviewShape(); });
  drawNow();
}

function drawNow() {
  previewQueued = false;
  if (!previewCtx) return;
  try {
    const canvas = $("preview") as HTMLCanvasElement;
    drawPreview(previewCtx, previewLight, params, { width: canvas.width, height: canvas.height, frontFill: previewFront ?? params.frontColor });
  } catch (e) {
    $("previewNote").textContent = `Preview failed: ${String((e as Error)?.message ?? e)}`;
  }
}

function redraw() {
  if (!previewCtx || previewQueued) return;
  previewQueued = true;
  setTimeout(drawNow, 16);
}

let reading = false;
async function readPreviewShape() {
  if (!previewCtx || reading || busy) return;
  reading = true;
  try {
    const r = await readSelectionShape();
    if (r && r.shape.length) {
      setPreviewShape(r.shape);
      previewFront = r.frontColor;
      previewLayer = r.layerId;
      $("previewNote").textContent = "";
    } else {
      setPreviewShape(sampleShape());
      previewFront = undefined;
      previewLayer = -1;
      $("previewNote").textContent = "Sample shape";
    }
  } catch {
    /* keep the last preview */
  } finally {
    reading = false;
    drawNow();
  }
}

/** A setting changed: remember it and redraw the panel preview. The document only changes on Apply. */
function changed() {
  localStorage.setItem(PARAMS_KEY, JSON.stringify(params));
  redraw();
}

// ------------------------------------------------------------ angle pad

const PAD_R = 66, PAD_MAX = 58, DOTS = 9;

function drawPad() {
  const a = (params.angleDeg * Math.PI) / 180;
  const r = (params.distance / RANGES.distance.max) * PAD_MAX;
  const hx = PAD_R + Math.cos(a) * r, hy = PAD_R + Math.sin(a) * r;
  const h = $("padHandle");
  h.style.left = `${hx}px`;
  h.style.top = `${hy}px`;
  const dots = $("padDots").children;
  for (let i = 0; i < dots.length; i++) {
    const t = (i + 1) / (DOTS + 1);
    (dots[i] as HTMLElement).style.left = `${PAD_R + Math.cos(a) * r * t}px`;
    (dots[i] as HTMLElement).style.top = `${PAD_R + Math.sin(a) * r * t}px`;
  }
  ($("angleNum") as HTMLInputElement).value = String(Math.round(params.angleDeg));
  ($("distanceNum") as HTMLInputElement).value = String(Math.round(params.distance));
}

function setupPad() {
  const pad = $("pad");
  const holder = $("padDots");
  for (let i = 0; i < DOTS; i++) {
    const d = document.createElement("div");
    d.className = "pad-dot";
    holder.appendChild(d);
  }
  let dragging = false;
  const fromEvent = (e: MouseEvent) => {
    const rect = pad.getBoundingClientRect();
    const x = e.clientX - rect.left - PAD_R, y = e.clientY - rect.top - PAD_R;
    let deg = (Math.atan2(y, x) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    params.angleDeg = Math.round(deg);
    params.distance = Math.round(Math.min(1, Math.hypot(x, y) / PAD_MAX) * RANGES.distance.max);
    drawPad();
    changed();
  };
  pad.addEventListener("mousedown", (e) => { dragging = true; fromEvent(e as MouseEvent); });
  document.addEventListener("mousemove", (e) => { if (dragging) fromEvent(e as MouseEvent); });
  document.addEventListener("mouseup", () => { dragging = false; });

  const num = (id: string, key: "angleDeg" | "distance", max: number) => {
    const el = $(id) as HTMLInputElement;
    el.addEventListener("change", () => {
      const v = Number(el.value);
      if (!isFinite(v)) return;
      params[key] = key === "angleDeg" ? ((v % 360) + 360) % 360 : Math.max(0, Math.min(max, v));
      drawPad();
      changed();
    });
  };
  num("angleNum", "angleDeg", 360);
  num("distanceNum", "distance", RANGES.distance.max);
  drawPad();
}

// ------------------------------------------------------------ controls

const sliderUpdaters: (() => void)[] = [];

function setupSliders() {
  document.querySelectorAll<HTMLElement>(".slider").forEach((row) => {
    const key = row.dataset.key as NumKey;
    const cfg = SLIDERS[key];
    row.innerHTML = "";
    const lbl = document.createElement("span");
    lbl.className = "lbl";
    lbl.textContent = row.dataset.label ?? key;
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(cfg.min);
    input.max = String(cfg.max);
    input.step = String(cfg.step);
    const val = document.createElement("span");
    val.className = "val";
    row.appendChild(lbl);
    row.appendChild(input);
    row.appendChild(val);
    const update = () => { input.value = String(params[key]); val.textContent = cfg.fmt(params[key]); };
    const onInput = () => { params[key] = Number(input.value); val.textContent = cfg.fmt(params[key]); changed(); };
    input.addEventListener("input", onInput);
    input.addEventListener("change", onInput);
    sliderUpdaters.push(update);
    update();
  });
}

function setupColors() {
  document.querySelectorAll<HTMLElement>(".color").forEach((el) => {
    const key = el.dataset.key as ColorKey;
    const sw = el.querySelector<HTMLElement>(".swatch")!;
    const update = () => { sw.style.backgroundColor = params[key]; };
    el.addEventListener("click", async () => {
      try {
        const c = await pickColor(params[key]);
        if (c) { params[key] = c; update(); changed(); }
      } catch (e) {
        status(String((e as Error)?.message ?? e), true);
      }
    });
    sliderUpdaters.push(update);
    update();
  });
}

function setupSeg(id: string, get: () => string, set: (v: string) => void) {
  const root = $(id);
  const buttons = Array.from(root.querySelectorAll<HTMLElement>("button"));
  const update = () => buttons.forEach((b) => (b.className = b.dataset.value === get() ? "on" : ""));
  buttons.forEach((b) => b.addEventListener("click", () => { set(b.dataset.value!); update(); }));
  sliderUpdaters.push(update);
  update();
}

function setupPresets() {
  const root = $("presets");
  (Object.keys(PRESETS) as PresetId[]).forEach((id) => {
    const b = document.createElement("button");
    b.textContent = PRESETS[id].label;
    b.addEventListener("click", () => {
      params = withPreset(params, id);
      refreshAll();
      changed();
    });
    root.appendChild(b);
  });
}

// ------------------------------------------------------------ my presets

const library = new PresetLibrary(localStorage);

function presetNote(t: string) { $("presetNote").textContent = t; }

function fillPresets(selected = "") {
  const sel = $("myPresets") as HTMLSelectElement;
  while (sel.firstChild) sel.removeChild(sel.firstChild);
  const head = document.createElement("option");
  head.value = "";
  head.textContent = library.list().length ? "Choose a saved preset…" : "No saved presets yet";
  sel.appendChild(head);
  for (const p of library.list()) {
    const o = document.createElement("option");
    o.value = p.name;
    o.textContent = p.name;
    sel.appendChild(o);
  }
  sel.value = selected;
}

function setupMyPresets() {
  const sel = $("myPresets") as HTMLSelectElement;
  const name = $("presetName") as HTMLInputElement;
  sel.addEventListener("change", () => {
    const p = library.get(sel.value);
    if (!p) return;
    params = applyCustomPreset(params, p);
    name.value = p.name;
    presetNote("");
    refreshAll();
    changed();
  });
  const save = () => {
    try {
      const n = library.save(name.value, params);
      fillPresets(n);
      presetNote(`Saved “${n}”.`);
    } catch (e) {
      presetNote(String((e as Error)?.message ?? e));
    }
  };
  $("presetSave").addEventListener("click", save);
  name.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") save(); });
  $("presetDelete").addEventListener("click", () => {
    const n = sel.value;
    if (!n) return presetNote("Choose a preset to delete.");
    if (library.remove(n)) { fillPresets(); presetNote(`Deleted “${n}”.`); }
  });
  $("presetExport").addEventListener("click", async (e) => {
    e.preventDefault();
    if (!library.list().length) return presetNote("Save a preset first.");
    try {
      const f = await savePresetsFile(library.exportText(), PRESET_FILE_NAME);
      if (f) presetNote(`Exported to ${f}.`);
    } catch (err) {
      presetNote(`Export failed: ${String((err as Error)?.message ?? err)}`);
    }
  });
  $("presetImport").addEventListener("click", async (e) => {
    e.preventDefault();
    try {
      const text = await openPresetsFile();
      if (text == null) return;
      const n = library.importText(text);
      fillPresets();
      presetNote(`Imported ${n} preset${n === 1 ? "" : "s"}.`);
    } catch (err) {
      presetNote(String((err as Error)?.message ?? err));
    }
  });
  fillPresets();
}

function refreshAll() {
  drawPad();
  sliderUpdaters.forEach((u) => u());
  ($("shadowEnabled") as HTMLInputElement).checked = params.shadowEnabled;
}

function saveUi() { localStorage.setItem(UI_KEY, JSON.stringify(ui)); }

function init() {
  setupPad();
  setupPresets();
  setupMyPresets();
  setupSliders();
  setupColors();
  setupSeg("outputMode", () => params.outputMode, (v) => { params.outputMode = v as PopParams["outputMode"]; changed(); });
  setupSeg("bodyAs", () => ui.bodyAs, (v) => { ui.bodyAs = v as UiState["bodyAs"]; saveUi(); changed(); });

  const shadow = $("shadowEnabled") as HTMLInputElement;
  shadow.checked = params.shadowEnabled;
  shadow.addEventListener("change", () => { params.shadowEnabled = shadow.checked; changed(); });

  $("apply").addEventListener("click", () => apply());
  $("send").addEventListener("click", () => send());
  $("remove").addEventListener("click", async () => {
    try {
      const ok = await removeFromSelection();
      status(ok ? "Removed. The original layer is back where it was." : "Select a PopArt result (or its layer) to remove it.");
    } catch (e) {
      status(String((e as Error)?.message ?? e), true);
    }
    refreshSource();
  });

  setupPreview();
  // Our own reads and applies fire select/make events too; only react when the active layer really changed.
  let lastKey = activeKey();
  try {
    onSelectionChange(() => {
      if (busy || reading) return;
      const k = activeKey();
      if (k === lastKey) return;
      lastKey = k;
      refreshSource();
      readPreviewShape();
    });
  } catch { /* older host */ }
  refreshSource();
  readPreviewShape();
}

init();
