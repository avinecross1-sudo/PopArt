import { DEFAULT_PARAMS, RANGES } from "./params";
import type { PopParams } from "./types";

/**
 * Custom presets: saved by name in the plugin and the app, and moved between them as a small JSON file.
 * A preset keeps every look setting. Output mode (merged / split) is a per-job choice, so it is not part of a preset.
 */
export type PresetParams = Omit<PopParams, "outputMode">;

export interface CustomPreset {
  name: string;
  params: PresetParams;
}

/** File format: { "popart": "presets", "version": 1, "presets": [{ "name": ..., "params": {...} }] } */
export const PRESET_FILE_VERSION = 1;
export const PRESET_FILE_NAME = "popart-presets.json";

const NUMBER_LIMITS: Record<keyof PresetParams, [number, number] | "color" | "bool"> = {
  angleDeg: [0, 360],
  distance: [RANGES.distance.min, RANGES.distance.max],
  perspective: [RANGES.perspective.min, RANGES.perspective.max],
  bodyStartColor: "color",
  bodyEndColor: "color",
  frontColor: "color",
  lightAngleDeg: [RANGES.lightAngleDeg.min, RANGES.lightAngleDeg.max],
  bevelHighlight: [RANGES.bevelHighlight.min, RANGES.bevelHighlight.max],
  bevelRadius: [RANGES.bevelRadius.min, RANGES.bevelRadius.max],
  sideShading: [0, 1],
  shadowEnabled: "bool",
  shadowBlur: [RANGES.shadowBlur.min, RANGES.shadowBlur.max],
  shadowOpacity: [0, 1],
  shadowColor: "color",
  shadowDistanceFactor: [0, 2],
};

const HEX = /^#[0-9a-f]{6}$/i;
const MAX_NAME = 40;
export const MAX_PRESETS = 200;

/** Trim and shorten a preset name. Returns "" when nothing usable is left. */
export function cleanPresetName(name: unknown): string {
  return typeof name === "string" ? name.replace(/[\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME) : "";
}

/** The look settings of `params`, ready to store. */
export function presetFromParams(params: PopParams): PresetParams {
  const { outputMode: _ignored, ...rest } = params;
  return { ...rest };
}

/**
 * Read preset values from untrusted JSON: unknown keys are dropped, numbers are clamped to the UI ranges,
 * bad colours and missing keys fall back to the defaults.
 */
export function sanitizePresetParams(raw: unknown): PresetParams {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = presetFromParams(DEFAULT_PARAMS) as unknown as Record<string, unknown>;
  for (const [key, rule] of Object.entries(NUMBER_LIMITS)) {
    const v = src[key];
    if (rule === "color") {
      if (typeof v === "string" && HEX.test(v)) out[key] = v.toLowerCase();
    } else if (rule === "bool") {
      if (typeof v === "boolean") out[key] = v;
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[key] = Math.min(rule[1], Math.max(rule[0], v));
    }
  }
  return out as unknown as PresetParams;
}

export function serializePresets(presets: CustomPreset[]): string {
  return JSON.stringify(
    { popart: "presets", version: PRESET_FILE_VERSION, presets: presets.map((p) => ({ name: p.name, params: p.params })) },
    null,
    2,
  );
}

/** Parse a presets file. Throws with a readable message when it isn't one. */
export function parsePresets(text: string): CustomPreset[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file isn't a PopArt presets file (not JSON).");
  }
  const obj = data as { popart?: unknown; presets?: unknown };
  // A single preset object or a bare array is accepted too.
  const list = Array.isArray(data) ? data : obj && obj.popart === "presets" && Array.isArray(obj.presets) ? obj.presets : null;
  if (!list) throw new Error("This file isn't a PopArt presets file.");
  const out: CustomPreset[] = [];
  for (const item of list.slice(0, MAX_PRESETS)) {
    const name = cleanPresetName((item as { name?: unknown })?.name);
    if (!name) continue;
    out.push({ name, params: sanitizePresetParams((item as { params?: unknown }).params) });
  }
  return out;
}

/** Storage the preset list lives in (localStorage in the browser, the app and the Photoshop panel). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const PRESET_STORAGE_KEY = "popart.presets.v1";

/** The user's saved presets, kept sorted by name. */
export class PresetLibrary {
  private items: CustomPreset[] = [];

  constructor(private store: KeyValueStore, private key = PRESET_STORAGE_KEY) {
    try {
      const raw = store.getItem(key);
      if (raw) this.items = parsePresets(raw);
    } catch {
      this.items = [];
    }
    this.sort();
  }

  list(): readonly CustomPreset[] {
    return this.items;
  }

  get(name: string): CustomPreset | undefined {
    const k = name.toLowerCase();
    return this.items.find((p) => p.name.toLowerCase() === k);
  }

  /** Save (or overwrite, matching the name without case) a preset. Returns the stored name. */
  save(name: string, params: PopParams | PresetParams): string {
    const clean = cleanPresetName(name);
    if (!clean) throw new Error("Give the preset a name.");
    const preset = { name: clean, params: sanitizePresetParams(params) };
    const i = this.items.findIndex((p) => p.name.toLowerCase() === clean.toLowerCase());
    if (i >= 0) this.items[i] = preset;
    else {
      if (this.items.length >= MAX_PRESETS) throw new Error(`You can keep up to ${MAX_PRESETS} presets.`);
      this.items.push(preset);
    }
    this.persist();
    return clean;
  }

  remove(name: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((p) => p.name.toLowerCase() !== name.toLowerCase());
    if (this.items.length === before) return false;
    this.persist();
    return true;
  }

  /** Merge presets from a file. Same names are replaced. Returns how many were added or replaced. */
  importText(text: string): number {
    const incoming = parsePresets(text);
    if (!incoming.length) throw new Error("No presets found in this file.");
    for (const p of incoming) {
      const i = this.items.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase());
      if (i >= 0) this.items[i] = p;
      else if (this.items.length < MAX_PRESETS) this.items.push(p);
    }
    this.persist();
    return incoming.length;
  }

  exportText(): string {
    return serializePresets(this.items);
  }

  private sort() {
    this.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }

  private persist() {
    this.sort();
    this.store.setItem(this.key, serializePresets(this.items));
  }
}

/** Apply a stored preset on top of the current params (keeps the output mode). */
export function applyCustomPreset(current: PopParams, preset: CustomPreset): PopParams {
  return { ...current, ...sanitizePresetParams(preset.params), outputMode: current.outputMode };
}
