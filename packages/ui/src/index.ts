import { writePsd } from "ag-psd";
import { strToU8 } from "fflate";
import {
  DEFAULT_PARAMS, PRESETS, PRESET_FILE_NAME, PresetLibrary, RANGES, applyCustomPreset, buildScene, parseSvgPath, pointCount,
  renderScene, sceneToSvg, simplifyForPreview, traceAlpha, withPreset,
  type PopParams, type PopScene, type PresetId, type Shape,
} from "@popart/engine";
import type { ExportFile, ExportFormat, Host } from "./host";

export * from "./host";

const MARKUP = /* html */ `
<main class="app">
  <section class="stage">
    <div class="preview-wrap" id="drop"><canvas id="preview"></canvas><div class="drop-hint">Drop an SVG or PNG</div></div>
    <div class="stats" id="stats"></div>
  </section>

  <aside class="panel">
    <h1>PopArt <span id="subtitle"></span></h1>

    <fieldset>
      <legend>Input</legend>
      <div class="row">
        <input id="text" type="text" value="WILD" />
      </div>
      <div class="row">
        <select id="font" title="Font family">
          <option value="Impact, 'Arial Black', sans-serif">Impact</option>
          <option value="'Arial Black', Arial, sans-serif">Arial Black</option>
          <option value="Georgia, serif">Georgia</option>
          <option value="'Comic Sans MS', 'Comic Sans', cursive">Comic Sans</option>
          <option value="'Segoe UI', Roboto, sans-serif">Segoe UI</option>
        </select>
        <select id="weight" title="Font style">
          <option value="900">Black</option>
          <option value="700">Bold</option>
          <option value="400">Regular</option>
        </select>
      </div>
      <p class="hint" id="font-hint"><a href="#" id="load-fonts" hidden>Use installed fonts</a></p>
      <label class="file">Load SVG or PNG <input id="file" type="file" accept=".svg,image/svg+xml,image/png,image/webp" /></label>
      <p class="hint" id="source-hint">Text is rendered and traced to vector outlines.</p>
    </fieldset>

    <fieldset>
      <legend>Extrusion direction &amp; depth</legend>
      <canvas id="pad" width="150" height="150"></canvas>
      <div class="pad-readout" id="pad-readout"></div>
      <div class="slider" data-key="perspective" data-label="Perspective"></div>
      <div class="row colors">
        <label><input type="color" id="bodyStartColor" /> Front depth</label>
        <label><input type="color" id="bodyEndColor" /> Back depth</label>
        <label><input type="color" id="frontColor" /> Face</label>
      </div>
      <div class="presets" id="presets"></div>
    </fieldset>

    <fieldset>
      <legend>My presets</legend>
      <div class="row">
        <select id="my-presets" title="Apply a saved preset"></select>
        <button id="preset-delete" title="Delete the chosen preset">Delete</button>
      </div>
      <div class="row">
        <input id="preset-name" type="text" placeholder="Name for the current look" maxlength="40" />
        <button id="preset-save" title="Save the current settings as a preset (same name replaces it)">Save</button>
      </div>
      <p class="hint"><a href="#" id="preset-import">Import…</a> · <a href="#" id="preset-export">Export…</a>
        <span id="preset-note"></span></p>
    </fieldset>

    <fieldset>
      <legend>Light &amp; bevel</legend>
      <div class="slider" data-key="lightAngleDeg" data-label="Light angle"></div>
      <div class="slider" data-key="bevelHighlight" data-label="Highlight"></div>
      <div class="slider" data-key="bevelRadius" data-label="Bevel"></div>
      <div class="slider" data-key="sideShading" data-label="Side shading" data-min="0" data-max="1" data-step="0.05"></div>
    </fieldset>

    <fieldset>
      <legend>Shadow &amp; output</legend>
      <label class="check"><input type="checkbox" id="shadowEnabled" /> Drop shadow</label>
      <div class="slider" data-key="shadowBlur" data-label="Shadow blur"></div>
      <div class="row">
        <select id="outputMode">
          <option value="merged">Merged: one layer</option>
          <option value="split">Split: Shadow + Body + Front</option>
        </select>
      </div>
      <div class="row labelled">
        <span>PNG / PSD size</span>
        <select id="rasterScale">
          <option value="1">1x</option>
          <option value="2" selected>2x</option>
          <option value="4">4x</option>
        </select>
      </div>
      <div class="row">
        <button id="export-svg" title="Vector, editable in Illustrator, Inkscape, Affinity">Export SVG</button>
        <button id="export-png">Export PNG</button>
        <button id="export-psd" title="Layered Photoshop file">Export PSD</button>
      </div>
      <p class="hint" id="export-hint"></p>
      <p class="status" id="status" hidden><span id="status-text"></span> <a href="#" id="status-reveal" hidden>Show in folder</a></p>
    </fieldset>

    <p class="credit">Based on PopCraft 3D by kobaltGIT. This is a fork.</p>
  </aside>
</main>`;

const SUPERSAMPLE = 4;
const LAYERS = [
  { id: "shadow", name: "Shadow" },
  { id: "body", name: "Body" },
  { id: "front", name: "Front" },
] as const;
const EXPORT_PAD = 4;

type NumKey = "perspective" | "lightAngleDeg" | "bevelHighlight" | "bevelRadius" | "shadowBlur" | "sideShading";

/** Mount the PopArt editor into `root`. The host decides how exports are saved. */
export function mountPopArt(root: HTMLElement, host: Host) {
  root.innerHTML = MARKUP;
  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;

  $("subtitle").textContent = host.subtitle;
  $("export-hint").textContent = host.exportHint ?? "";

  let params: PopParams = { ...DEFAULT_PARAMS };
  let source: Shape = [];
  let sourceLabel = "";
  let baseName = "popart";
  let scene: PopScene | null = null;

  /* ---------------- input → outline ---------------- */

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

  const safeName = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "").trim().slice(0, 60) || "popart";

  function useText() {
    const text = $<HTMLInputElement>("text").value;
    const f = currentFont();
    source = textToShape(text, f.family, f.weight);
    sourceLabel = "text (traced)";
    baseName = safeName(text.toLowerCase().replace(/\s+/g, "-"));
    $("source-hint").textContent = "Text is rendered and traced to vector outlines.";
    schedule();
  }

  async function loadFile(file: File) {
    const lower = file.name.toLowerCase();
    if (file.type === "image/svg+xml" || lower.endsWith(".svg")) {
      source = svgTextToShape(await file.text());
      sourceLabel = `${file.name} (vector paths)`;
      $("source-hint").textContent = "SVG paths are used directly (transforms are ignored).";
    } else if (/^image\//.test(file.type) || /\.(png|webp)$/.test(lower)) {
      const img = new Image();
      img.src = URL.createObjectURL(file);
      await img.decode();
      source = imageToShape(img);
      URL.revokeObjectURL(img.src);
      sourceLabel = `${file.name} (edge traced)`;
      $("source-hint").textContent = "The image's transparent edge is traced to vector outlines.";
    } else {
      showStatus(`Can't open ${file.name}: use an SVG or PNG.`, false);
      return;
    }
    baseName = safeName(file.name.replace(/\.[^.]+$/, ""));
    schedule();
  }

  /** Use an outline that arrived from elsewhere (the Photoshop panel's "Send to PopArt app"). */
  function loadShape(shape: Shape, opts: { label: string; hint: string; name: string; frontColor?: string }) {
    if (!shape.length) {
      showStatus(`${opts.label}: the layer has no outline to use.`, false);
      return;
    }
    source = shape;
    sourceLabel = opts.label;
    baseName = safeName(opts.name.toLowerCase().replace(/\s+/g, "-"));
    $("source-hint").textContent = opts.hint;
    if (opts.frontColor) {
      params = { ...params, frontColor: opts.frontColor };
      syncUI();
    }
    schedule();
  }

  $<HTMLInputElement>("file").addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) loadFile(file);
    input.value = "";
  });

  const drop = $("drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("dragging"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragging"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("dragging");
    const file = e.dataTransfer?.files?.[0];
    if (file) loadFile(file);
  });

  $("text").addEventListener("input", useText);
  $("font").addEventListener("change", () => { if (localFonts) fillStyles(); void selectFace(); });
  $("weight").addEventListener("change", () => void selectFace());

  /* ---------------- installed fonts (Local Font Access API) ---------------- */

  interface LocalFace { family: string; style: string; fullName: string; postscriptName: string; blob(): Promise<Blob> }
  /** family → faces, when the installed fonts were read. Null = built-in fallback list. */
  let localFonts: Map<string, LocalFace[]> | null = null;
  /** CSS family name to render with, set once the chosen installed face is loaded. */
  let activeFace: string | null = null;
  const loadedFaces = new Map<string, string>();
  let faceSeq = 0;

  const queryLocalFonts = (window as unknown as { queryLocalFonts?: () => Promise<LocalFace[]> }).queryLocalFonts;

  function currentFont(): { family: string; weight: string } {
    if (localFonts && activeFace) return { family: `"${activeFace}"`, weight: "400" };
    if (localFonts) return { family: `"${$<HTMLSelectElement>("font").value}", sans-serif`, weight: "400" };
    return { family: $<HTMLSelectElement>("font").value, weight: $<HTMLSelectElement>("weight").value };
  }

  const STYLE_ORDER = ["regular", "normal", "roman", "book", "medium", "bold"];
  const styleRank = (s: string) => { const i = STYLE_ORDER.indexOf(s.toLowerCase()); return i < 0 ? 99 : i; };

  function fillStyles() {
    const faces = localFonts?.get($<HTMLSelectElement>("font").value) ?? [];
    const sel = $<HTMLSelectElement>("weight");
    sel.innerHTML = "";
    [...faces].sort((a, b) => styleRank(a.style) - styleRank(b.style) || a.style.localeCompare(b.style)).forEach((f) => {
      const o = document.createElement("option");
      o.value = f.postscriptName;
      o.textContent = f.style;
      sel.appendChild(o);
    });
  }

  /** Register the chosen installed face under its own name, so the exact style (Condensed, Black, ...) is used. */
  async function selectFace() {
    if (!localFonts) return useText();
    const faces = localFonts.get($<HTMLSelectElement>("font").value) ?? [];
    const face = faces.find((f) => f.postscriptName === $<HTMLSelectElement>("weight").value) ?? faces[0];
    if (!face) return useText();
    let name = loadedFaces.get(face.postscriptName);
    if (!name) {
      name = `pa-face-${++faceSeq}`;
      const esc = (x: string) => x.replace(/["\\]/g, "");
      let ff = new FontFace(name, `local("${esc(face.postscriptName)}"), local("${esc(face.fullName)}")`);
      try {
        await ff.load();
      } catch {
        ff = new FontFace(name, await (await face.blob()).arrayBuffer());
        try { await ff.load(); } catch { name = ""; }
      }
      if (name) { document.fonts.add(ff); loadedFaces.set(face.postscriptName, name); }
    }
    activeFace = name || null;
    $("font-hint").textContent = name ? `${face.fullName} · ${localFonts.size} installed families` : `Couldn't load ${face.fullName}; using a fallback font.`;
    useText();
  }

  async function loadInstalledFonts() {
    if (!queryLocalFonts) return;
    let faces: LocalFace[];
    try {
      faces = await queryLocalFonts();
    } catch {
      faces = [];
    }
    if (!faces.length) {
      $("font-hint").textContent = "Installed fonts aren't available here; using the built-in list.";
      return;
    }
    const prevLabel = $<HTMLSelectElement>("font").selectedOptions[0]?.textContent ?? "Impact";
    const map = new Map<string, LocalFace[]>();
    for (const f of faces) {
      if (!map.has(f.family)) map.set(f.family, []);
      map.get(f.family)!.push(f);
    }
    localFonts = map;
    const sel = $<HTMLSelectElement>("font");
    sel.innerHTML = "";
    [...map.keys()].sort((a, b) => a.localeCompare(b)).forEach((fam) => {
      const o = document.createElement("option");
      o.value = o.textContent = fam;
      sel.appendChild(o);
    });
    sel.value = map.has(prevLabel) ? prevLabel : map.has("Impact") ? "Impact" : sel.options[0].value;
    fillStyles();
    $("font-hint").textContent = `${map.size} installed font families`;
    await selectFace();
  }

  if (queryLocalFonts) {
    if (host.autoLoadFonts) {
      void loadInstalledFonts();
    } else {
      const link = $("load-fonts");
      link.hidden = false;
      link.addEventListener("click", (e) => { e.preventDefault(); void loadInstalledFonts(); });
    }
  }

  /* ---------------- controls ---------------- */

  const sliders = new Map<NumKey, { input: HTMLInputElement; out: HTMLOutputElement }>();

  root.querySelectorAll<HTMLDivElement>(".slider").forEach((el) => {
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

  /** The preview builds from a lighter copy of the source, sized to the preview; exports use the full source. */
  let previewSrc: { from: Shape; px: number; shape: Shape } | null = null;
  function previewShape(): Shape {
    const dpr = window.devicePixelRatio || 1;
    const px = Math.round(Math.max(preview.clientWidth, preview.clientHeight, 200) * dpr);
    if (!previewSrc || previewSrc.from !== source || previewSrc.px !== px) {
      previewSrc = { from: source, px, shape: simplifyForPreview(source, px) };
    }
    return previewSrc.shape;
  }

  function rebuild() {
    const t0 = performance.now();
    const shape = previewShape();
    scene = buildScene(shape, params);
    const t1 = performance.now();
    draw();
    const t2 = performance.now();
    const rings = source.length;
    const pts = pointCount(source), shown = pointCount(shape);
    $("stats").textContent =
      `${sourceLabel} · ${rings} rings, ${pts} points${shown < pts ? ` (preview ${shown})` : ""} · ${scene.body.faces.length} side faces · ` +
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
  new ResizeObserver(() => schedule()).observe(preview);

  /* ---------------- export ---------------- */

  const rasterScale = () => +$<HTMLSelectElement>("rasterScale").value || 2;

  /** Render the scene (or some of its layers) on a canvas covering the full scene bounds, so layers line up. */
  function renderToCanvas(sc: PopScene, layers: { shadow?: boolean; body?: boolean; front?: boolean }) {
    const b = sc.bounds, k = rasterScale(), p = EXPORT_PAD;
    const c = document.createElement("canvas");
    c.width = Math.ceil((b.maxX - b.minX + p * 2) * k);
    c.height = Math.ceil((b.maxY - b.minY + p * 2) * k);
    const ctx = c.getContext("2d")!;
    ctx.setTransform(k, 0, 0, k, (p - b.minX) * k, (p - b.minY) * k);
    renderScene(ctx, sc, { shadow: false, body: false, front: false, ...layers });
    return c;
  }

  const toPng = (c: HTMLCanvasElement) =>
    new Promise<Uint8Array>((res, rej) =>
      c.toBlob(async (b) => (b ? res(new Uint8Array(await b.arrayBuffer())) : rej(new Error("PNG encoding failed"))), "image/png"));

  const splitLayers = (sc: PopScene) => LAYERS.filter((l) => l.id !== "shadow" || sc.shadow);

  async function buildFiles(format: ExportFormat, sc: PopScene): Promise<ExportFile[]> {
    const merged = params.outputMode === "merged";
    if (format === "svg") {
      if (merged) return [{ suffix: "", data: strToU8(sceneToSvg(sc, { mode: "merged" })) }];
      // One layered SVG (Illustrator, Inkscape, Affinity) plus one SVG per layer, all on the same canvas.
      return [
        { suffix: "-layers", data: strToU8(sceneToSvg(sc, { mode: "split" })) },
        ...splitLayers(sc).map((l) => ({ suffix: `-${l.id}`, data: strToU8(sceneToSvg(sc, { only: l.id })) })),
      ];
    }
    if (format === "png") {
      if (merged) return [{ suffix: "", data: await toPng(renderToCanvas(sc, { shadow: true, body: true, front: true })) }];
      const out: ExportFile[] = [];
      for (const l of splitLayers(sc)) out.push({ suffix: `-${l.id}`, data: await toPng(renderToCanvas(sc, { [l.id]: true })) });
      return out;
    }
    // PSD: one file either way. Merged = a single layer, split = Shadow, Body, Front layers.
    const all = renderToCanvas(sc, { shadow: true, body: true, front: true });
    let children;
    if (merged) {
      children = [{ name: "PopArt", canvas: all }];
    } else {
      // Shadow pixels are painted at full strength and the layer opacity carries the shadow opacity,
      // so it stays adjustable in Photoshop.
      const solidShadow = sc.shadow ? { ...sc, shadow: { ...sc.shadow, opacity: 1 } } : sc;
      children = splitLayers(sc).map((l) => ({
        name: l.name,
        canvas: renderToCanvas(l.id === "shadow" ? solidShadow : sc, { [l.id]: true }),
        opacity: l.id === "shadow" ? sc.shadow!.opacity : 1,
      }));
    }
    const buf = writePsd({ width: all.width, height: all.height, canvas: all, children });
    return [{ suffix: "", data: new Uint8Array(buf) }];
  }

  function showStatus(text: string, canReveal: boolean) {
    $("status").hidden = false;
    $("status-text").textContent = text;
    $("status-reveal").hidden = !(canReveal && host.revealLast);
  }
  $("status-reveal").addEventListener("click", (e) => { e.preventDefault(); host.revealLast?.(); });

  async function doExport(format: ExportFormat) {
    if (!scene) return;
    try {
      // Full detail for the file, whatever the preview used.
      const full = buildScene(source, params);
      const files = await buildFiles(format, full);
      const msg = await host.save({ format, mode: params.outputMode, baseName, files });
      if (msg) showStatus(msg, true);
    } catch (err) {
      showStatus(`Export failed: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }
  (["svg", "png", "psd"] as const).forEach((f) => $(`export-${f}`).addEventListener("click", () => doExport(f)));

  /* ---------------- my presets ---------------- */

  const library = new PresetLibrary(window.localStorage);
  const presetSel = $<HTMLSelectElement>("my-presets");
  const presetName = $<HTMLInputElement>("preset-name");
  const presetNote = (t: string) => ($("preset-note").textContent = t ? ` ${t}` : "");

  function fillPresets(selected = "") {
    presetSel.innerHTML = "";
    const head = document.createElement("option");
    head.value = "";
    head.textContent = library.list().length ? "Choose a saved preset…" : "No saved presets yet";
    presetSel.appendChild(head);
    for (const p of library.list()) {
      const o = document.createElement("option");
      o.value = o.textContent = p.name;
      presetSel.appendChild(o);
    }
    presetSel.value = selected;
    $<HTMLButtonElement>("preset-delete").disabled = !selected;
  }

  presetSel.addEventListener("change", () => {
    const p = library.get(presetSel.value);
    $<HTMLButtonElement>("preset-delete").disabled = !p;
    if (!p) return;
    params = applyCustomPreset(params, p);
    presetName.value = p.name;
    presetNote("");
    syncUI();
    schedule();
  });

  function savePreset() {
    try {
      const name = library.save(presetName.value, params);
      fillPresets(name);
      presetNote(`Saved “${name}”.`);
    } catch (e) {
      presetNote(e instanceof Error ? e.message : String(e));
    }
  }
  $("preset-save").addEventListener("click", savePreset);
  presetName.addEventListener("keydown", (e) => { if (e.key === "Enter") savePreset(); });

  $("preset-delete").addEventListener("click", () => {
    const name = presetSel.value;
    if (name && library.remove(name)) { fillPresets(); presetNote(`Deleted “${name}”.`); }
  });

  $("preset-export").addEventListener("click", async (e) => {
    e.preventDefault();
    if (!library.list().length) return presetNote("Save a preset first.");
    try {
      const msg = await host.savePresets(library.exportText(), PRESET_FILE_NAME);
      if (msg) presetNote(msg);
    } catch (err) {
      presetNote(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  $("preset-import").addEventListener("click", async (e) => {
    e.preventDefault();
    try {
      const text = await host.openPresets();
      if (text == null) return;
      const n = library.importText(text);
      fillPresets();
      presetNote(`Imported ${n} preset${n === 1 ? "" : "s"}.`);
    } catch (err) {
      presetNote(err instanceof Error ? err.message : String(err));
    }
  });

  fillPresets();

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
  // Skip the default text if a layer already arrived from Photoshop while fonts were loading.
  document.fonts.ready.then(() => { if (!sourceLabel) useText(); });

  return {
    loadFile,
    loadShape,
    exportAs: doExport,
    focusText: () => $<HTMLInputElement>("text").focus(),
    openFilePicker: () => $<HTMLInputElement>("file").click(),
  };
}

export type PopArtApp = ReturnType<typeof mountPopArt>;
