import type { PopParams } from "./types";

export const DEFAULT_PARAMS: PopParams = {
  angleDeg: 135,
  distance: 24,
  perspective: 0,
  bodyStartColor: "#f59e0b",
  bodyEndColor: "#78350f",
  frontColor: "#2563eb",
  lightAngleDeg: 45,
  bevelHighlight: 0.6,
  bevelRadius: 1.5,
  sideShading: 0.35,
  shadowEnabled: true,
  shadowBlur: 10,
  shadowOpacity: 0.5,
  shadowColor: "#000000",
  shadowDistanceFactor: 0.4,
  outputMode: "merged",
};

export type PresetId = "youtube" | "retro" | "neon" | "gold";

/** The four presets from the original PopCraft 3D prototype (by kobaltGIT), same values. */
export const PRESETS: Record<PresetId, { label: string; params: Partial<PopParams> }> = {
  youtube: {
    label: "YouTube Pop",
    params: {
      angleDeg: 120, distance: 28, perspective: 0.25,
      bodyStartColor: "#f59e0b", bodyEndColor: "#78350f",
      lightAngleDeg: 45, bevelHighlight: 0.7, bevelRadius: 2,
      shadowEnabled: true, shadowBlur: 12,
    },
  },
  retro: {
    label: "Retro Comic",
    params: {
      angleDeg: 135, distance: 34, perspective: 0,
      bodyStartColor: "#ef4444", bodyEndColor: "#1e1b4b",
      lightAngleDeg: 90, bevelHighlight: 0, bevelRadius: 0,
      shadowEnabled: true, shadowBlur: 4,
    },
  },
  neon: {
    label: "Cyber Neon",
    params: {
      angleDeg: 110, distance: 24, perspective: 0.35,
      bodyStartColor: "#ec4899", bodyEndColor: "#3b82f6",
      lightAngleDeg: 60, bevelHighlight: 0.8, bevelRadius: 2.5,
      shadowEnabled: true, shadowBlur: 16,
    },
  },
  gold: {
    label: "Gold Metal",
    params: {
      angleDeg: 135, distance: 22, perspective: 0.15,
      bodyStartColor: "#fbbf24", bodyEndColor: "#78350f",
      lightAngleDeg: 45, bevelHighlight: 0.9, bevelRadius: 3,
      shadowEnabled: true, shadowBlur: 8,
    },
  },
};

export function withPreset(base: PopParams, id: PresetId): PopParams {
  return { ...base, ...PRESETS[id].params };
}

/** UI ranges, from the prototype's widget definitions. */
export const RANGES = {
  distance: { min: 0, max: 100, step: 1 },
  perspective: { min: 0, max: 0.8, step: 0.05 },
  lightAngleDeg: { min: 0, max: 360, step: 5 },
  bevelHighlight: { min: 0, max: 1, step: 0.05 },
  bevelRadius: { min: 0, max: 6, step: 0.5 },
  shadowBlur: { min: 0, max: 30, step: 1 },
} as const;
