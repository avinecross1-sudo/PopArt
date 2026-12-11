import { writePsd } from "ag-psd";
import { zipSync, strToU8 } from "fflate";
import {
  DEFAULT_PARAMS, PRESETS, RANGES, buildScene, parseSvgPath, renderScene, sceneToSvg, traceAlpha, withPreset,
  type PopParams, type PopScene, type PresetId, type Shape,
} from "@popart/engine";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let params: PopParams = { ...DEFAULT_PARAMS };
let source: Shape = [];
let sourceLabel = "";
let scene: PopScene | null = null;

/* ---------------- input → outline ---------------- */

const SUPERSAMPLE = 4;

function textToShape(text: string, font: string, weight: string): Shape {
  const size = 140 * SUPERSAMPLE;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  ctx.font = `${weight} ${size}px ${font}`;
  const m = ctx.measureText(text || " ");
  const pad = 8 * SUPERSAMPLE;
  c.width = Math.ceil(m.width + pad * 2);
  c.height = Math.ceil(size * 1.3 + pad * 2);
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#000";
  ctx.fillText(text, pad, c.height / 2);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  return traceAlpha({ width: img.width, height: img.height, data: img.data }, { scale: 1 / SUPERSAMPLE, tolerance: 2 });
}

function imageToShape(img: HTMLImageElement): Shape {
  const maxSide = 600 * SUPERSAMPLE;
  const k = Math.min(SUPERSAMPLE, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  return traceAlpha({ width: c.width, height: c.height, data: data.data }, { scale: 1 / k, tolerance: 2 });
}

function svgTextToShape(svgText: string): Shape {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const rings: Shape = [];
  doc.querySelectorAll("path").forEach((p) => rings.push(...parseSvgPath(p.getAttribute("d") ?? "")));
  doc.querySelectorAll("polygon").forEach((p) => {
    const nums = (p.getAttribute("points") ?? "").trim().split(/[\s,]+/).map(Number);
    const r = [];
    for (let i = 0; i + 1 < nums.length; i += 2) r.push({ x: nums[i], y: nums[i + 1] });
    if (r.length >= 3) rings.push(r);
  });
  doc.querySelectorAll("rect").forEach((el) => {
    const x = +(el.getAttribute("x") ?? 0), y = +(el.getAttribute("y") ?? 0);
    const w = +(el.getAttribute("width") ?? 0), h = +(el.getAttribute("height") ?? 0);
    if (w > 0 && h > 0) rings.push([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]);
  });
  return rings;
}

function useText() {
  source = textToShape($<HTMLInputElement>("text").value, $<HTMLSelectElement>("font").value, $<HTMLSelectElement>("weight").value);
  sourceLabel = "text (traced)";
  $("source-hint").textContent = "Text is rendered and traced to vector outlines.";
  schedule();
}

$<HTMLInputElement>("file").addEventListener("change", async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
    source = svgTextToShape(await file.text());
    sourceLabel = `${file.name} (vector paths)`;
    $("source-hint").textContent = "SVG paths are used directly (transforms are ignored in this playground).";
  } else {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    source = imageToShape(img);
    sourceLabel = `${file.name} (edge traced)`;
    $("source-hint").textContent = "The image's transparent edge is traced to vector outlines.";
  }
  schedule();
});

["text", "font", "weight"].forEach((id) => $(id).addEventListener("input", useText));

/* ---------------- controls ---------------- */

type NumKey = "perspective" | "lightAngleDeg" | "bevelHighlight" | "bevelRadius" | "shadowBlur" | "sideShading";
const sliders = new Map<NumKey, { input: HTMLInputElement; out: HTMLOutputElement }>();

document.querySelectorAll<HTMLDivElement>(".slider").forEach((el) => {
  const key = el.dataset.key as NumKey;
  const r = (RANGES as Record<string, { min: number; max: number; step: number }>)[key] ?? {
    min: +el.dataset.min!, max: +el.dataset.max!, step: +el.dataset.step!,
  };
  el.innerHTML = `<span>${el.dataset.label}</span><input type="range" min="${r.min}" max="${r.max}" step="${r.step}"><output></output>`;
  const input = el.querySelector("input")!, out = el.querySelector("output")!;
  input.addEventListener("input", () => { params = { ...params, [key]: +input.value }; syncUI(); schedule(); });
  sliders.set(key, { input, out });
});

const colorKeys = ["bodyStartColor", "bodyEndColor", "frontColor"] as const;
colorKeys.forEach((k) => $<HTMLInputElement>(k).addEventListener("input", (e) => {
  params = { ...params, [k]: (e.target as HTMLInputElement).value };
  schedule();
}));

$<HTMLInputElement>("shadowEnabled").addEventListener("change", (e) => {
  params = { ...params, shadowEnabled: (e.target as HTMLInputElement).checked };
  schedule();
});
$<HTMLSelectElement>("outputMode").addEventListener("change", (e) => {
  params = { ...params, outputMode: (e.target as HTMLSelectElement).value as PopParams["outputMode"] };
  schedule();
});

const presetBox = $("presets");
(Object.keys(PRESETS) as PresetId[]).forEach((id) => {
  const b = document.createElement("button");
  b.textContent = PRESETS[id].label;
  b.addEventListener("click", () => { params = withPreset(params, id); syncUI(); schedule(); });
  presetBox.appendChild(b);
});

/* ---------------- vector pad ---------------- */

const pad = $<HTMLCanvasElement>("pad");
const MAX_DIST = RANGES.distance.max;

function drawPad() {
  const dpr = window.devicePixelRatio || 1;
  const size = 150;
  if (pad.width !== size * dpr) { pad.width = pad.height = size * dpr; pad.style.width = pad.style.height = `${size}px`; }
  const ctx = pad.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const c = size / 2, R = c - 8;
  ctx.fillStyle = "#2a2b30";
  ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#3a3c42"; ctx.lineWidth = 1;
  [R * 0.5, R].forEach((r) => { ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.stroke(); });
  ctx.beginPath(); ctx.moveTo(c - R, c); ctx.lineTo(c + R, c); ctx.moveTo(c, c - R); ctx.lineTo(c, c + R); ctx.stroke();
  const a = (params.angleDeg * Math.PI) / 180, r = (params.distance / MAX_DIST) * R;
  const hx = c + Math.cos(a) * r, hy = c + Math.sin(a) * r;
  ctx.strokeStyle = "#3b82f6"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(hx, hy); ctx.stroke();
  ctx.fillStyle = "#9a9ca3"; ctx.beginPath(); ctx.arc(c, c, 2.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#3b82f6"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(hx, hy, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  $("pad-readout").textContent = `${Math.round(params.angleDeg)} deg, ${Math.round(params.distance)} px`;
}

function padFromEvent(e: PointerEvent) {
  const rect = pad.getBoundingClientRect();
  const c = rect.width / 2, R = c - 8;
  const dx = e.clientX - rect.left - c, dy = e.clientY - rect.top - c;
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (angle < 0) angle += 360;
  const distance = Math.min(MAX_DIST, (Math.hypot(dx, dy) / R) * MAX_DIST);
  params = { ...params, angleDeg: angle, distance };
  drawPad();
  schedule();
}
pad.addEventListener("pointerdown", (e) => { pad.setPointerCapture(e.pointerId); padFromEvent(e); });
pad.addEventListener("pointermove", (e) => { if (pad.hasPointerCapture(e.pointerId)) padFromEvent(e); });

/* ---------------- render loop ---------------- */

const preview = $<HTMLCanvasElement>("preview");
let pending = false;
function schedule() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; rebuild(); });
}

function rebuild() {
  const t0 = performance.now();
  scene = buildScene(source, params);
  const t1 = performance.now();
  draw();
  const t2 = performance.now();
  const rings = scene.front.shape.length;
  const pts = scene.front.shape.reduce((n, r) => n + r.length, 0);
  $("stats").textContent =
    `${sourceLabel} · ${rings} rings, ${pts} points · ${scene.body.faces.length} side faces · ` +
    `${scene.front.bevel.length} bevel facets · build ${(t1 - t0).toFixed(1)} ms, paint ${(t2 - t1).toFixed(1)} ms`;
}

function draw() {
  if (!scene) return;
  const dpr = window.devicePixelRatio || 1;
  const w = preview.clientWidth, h = preview.clientHeight;
  if (preview.width !== Math.round(w * dpr) || preview.height !== Math.round(h * dpr)) {
    preview.width = Math.round(w * dpr);
    preview.height = Math.round(h * dpr);
  }
  const ctx = preview.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, preview.width, preview.height);
  const b = scene.bounds;
  const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
  const k = Math.min((w * 0.86) / bw, (h * 0.86) / bh) * dpr;
  ctx.setTransform(k, 0, 0, k, (preview.width - bw * k) / 2 - b.minX * k, (preview.height - bh * k) / 2 - b.minY * k);
  renderScene(ctx, scene);
}
new ResizeObserver(() => draw()).observe(preview);

/* ---------------- export ---------------- */

function download(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const LAYERS = [
  { id: "shadow", name: "Shadow" },
  { id: "body", name: "Body" },
  { id: "front", name: "Front" },
] as const;
const EXPORT_SCALE = 2;
const EXPORT_PAD = 4;

/** Render the scene (or some of its layers) on a canvas covering the full scene bounds, so layers line up. */
function renderToCanvas(sc: PopScene, layers: { shadow?: boolean; body?: boolean; front?: boolean }) {
  const b = sc.bounds, k = EXPORT_SCALE, pad = EXPORT_PAD;
  const c = document.createElement("canvas");
  c.width = Math.ceil((b.maxX - b.minX + pad * 2) * k);
  c.height = Math.ceil((b.maxY - b.minY + pad * 2) * k);
  const ctx = c.getContext("2d")!;
  ctx.setTransform(k, 0, 0, k, (pad - b.minX) * k, (pad - b.minY) * k);
  renderScene(ctx, sc, { shadow: false, body: false, front: false, ...layers });
  return c;
}

const toPng = (c: HTMLCanvasElement) =>
  new Promise<Uint8Array>((res) => c.toBlob(async (b) => res(new Uint8Array(await b!.arrayBuffer())), "image/png"));

const zip = (files: Record<string, Uint8Array>) =>
  new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: "application/zip" });

$("export-svg").addEventListener("click", () => {
  if (!scene) return;
  if (params.outputMode === "merged") {
    download("popart.svg", new Blob([sceneToSvg(scene, { mode: "merged" })], { type: "image/svg+xml" }));
    return;
  }
  // Split: one layered SVG (Illustrator, Inkscape, Affinity) plus one SVG per layer, all on the same canvas.
  const files: Record<string, Uint8Array> = { "popart-layers.svg": strToU8(sceneToSvg(scene, { mode: "split" })) };
  for (const l of LAYERS) files[`popart-${l.id}.svg`] = strToU8(sceneToSvg(scene, { only: l.id }));
  download("popart-split-svg.zip", zip(files));
});

$("export-png").addEventListener("click", async () => {
  if (!scene) return;
  if (params.outputMode === "merged") {
    download("popart.png", new Blob([(await toPng(renderToCanvas(scene, { shadow: true, body: true, front: true }))) as Uint8Array<ArrayBuffer>]));
    return;
  }
  const files: Record<string, Uint8Array> = {};
  for (const l of LAYERS) files[`popart-${l.id}.png`] = await toPng(renderToCanvas(scene, { [l.id]: true }));
  download("popart-split-png.zip", zip(files));
});

$("export-psd").addEventListener("click", () => {
  if (!scene) return;
  const all = renderToCanvas(scene, { shadow: true, body: true, front: true });
  let children;
  if (params.outputMode === "merged") {
    children = [{ name: "PopArt", canvas: all }];
  } else {
    // Shadow pixels are painted at full strength and the layer opacity carries the shadow opacity,
    // so it stays adjustable in Photoshop.
    const solidShadow = scene.shadow ? { ...scene, shadow: { ...scene.shadow, opacity: 1 } } : scene;
    children = LAYERS.filter((l) => l.id !== "shadow" || scene!.shadow).map((l) => ({
      name: l.name,
      canvas: renderToCanvas(l.id === "shadow" ? solidShadow : scene!, { [l.id]: true }),
      opacity: l.id === "shadow" ? scene!.shadow!.opacity : 1,
    }));
  }
  const buf = writePsd({ width: all.width, height: all.height, canvas: all, children });
  download(`popart-${params.outputMode}.psd`, new Blob([buf], { type: "image/vnd.adobe.photoshop" }));
});

/* ---------------- init ---------------- */

function syncUI() {
  for (const [key, { input, out }] of sliders) {
    input.value = String(params[key]);
    out.textContent = String(Math.round(params[key] * 100) / 100);
  }
  colorKeys.forEach((k) => ($<HTMLInputElement>(k).value = params[k]));
  $<HTMLInputElement>("shadowEnabled").checked = params.shadowEnabled;
  $<HTMLSelectElement>("outputMode").value = params.outputMode;
  drawPad();
}

params = { ...params, angleDeg: 207, distance: 37 };
syncUI();
document.fonts.ready.then(useText);
