/**
 * "Send to PopArt app": the message the Photoshop panel posts to the desktop app.
 *
 * The desktop app listens on http://127.0.0.1:HANDOFF_PORT (loopback only). The panel POSTs one
 * layer as JSON to /v1/layer with the HANDOFF_HEADER set; a custom header plus a JSON body means a
 * web page in a browser can't post to it without a CORS preflight, which the app never answers.
 * If nothing answers, the panel starts the app through the popart:// link and tries again.
 */
import type { Shape } from "./types";
import { shapeToPathData } from "./svg";

export const HANDOFF_PORT = 47823;
export const HANDOFF_HEADER = "x-popart-handoff";
export const HANDOFF_SCHEME = "popart";
export const HANDOFF_PING = "/v1/ping";
export const HANDOFF_LAYER = "/v1/layer";
/** Largest request the app accepts (outline path data is a few hundred KB for heavy text). */
export const HANDOFF_MAX_BYTES = 32 * 1024 * 1024;

export type HandoffKind = "text" | "shape" | "pixel";

export interface LayerHandoff {
  v: 1;
  /** Layer name in Photoshop. */
  name: string;
  kind: HandoffKind;
  /** The text of a text layer, used for the file name. */
  text?: string;
  /** Text colour or shape fill, as #rrggbb. */
  frontColor?: string;
  /** Outline in document pixels as SVG path data (M/L/Z, non-zero fill). */
  path: string;
}

export function makeHandoff(shape: Shape, info: { name: string; kind: HandoffKind; text?: string; frontColor?: string }): LayerHandoff {
  const out: LayerHandoff = { v: 1, name: info.name, kind: info.kind, path: shapeToPathData(shape) };
  if (info.text) out.text = info.text;
  if (info.frontColor) out.frontColor = info.frontColor;
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
const PATH = /^[MLZmlz0-9.\-eE\s,]*$/;

/** Check a received message. Throws with a short reason when it isn't one. */
export function parseHandoff(raw: unknown): LayerHandoff {
  const m = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<LayerHandoff> | null;
  if (!m || typeof m !== "object" || m.v !== 1) throw new Error("not a PopArt layer");
  if (m.kind !== "text" && m.kind !== "shape" && m.kind !== "pixel") throw new Error("unknown layer kind");
  if (typeof m.path !== "string" || !m.path || !PATH.test(m.path)) throw new Error("bad outline");
  const name = typeof m.name === "string" ? m.name.slice(0, 200) : "";
  const out: LayerHandoff = { v: 1, name: name || "Layer", kind: m.kind, path: m.path };
  if (typeof m.text === "string" && m.text) out.text = m.text.slice(0, 500);
  if (typeof m.frontColor === "string" && HEX.test(m.frontColor)) out.frontColor = m.frontColor.toLowerCase();
  return out;
}
