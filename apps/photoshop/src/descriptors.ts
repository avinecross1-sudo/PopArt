/** batchPlay descriptor builders. Pure data, no host calls. */
import { parseHex } from "@popart/engine";
import type { LayerSpec } from "./plan";
import { shapeToPathContents } from "./pspath";

export type Desc = Record<string, unknown>;

const TARGET = { _ref: "layer", _enum: "ordinal", _value: "targetEnum" };
const pct = (v: number) => ({ _unit: "percentUnit", _value: v });
const px = (v: number) => ({ _unit: "pixelsUnit", _value: v });

/** Photoshop's string ID for green is "grain" (a historical char-code clash). */
export function rgb(hex: string): Desc {
  const c = parseHex(hex);
  return { _obj: "RGBColor", red: c.r, grain: c.g, blue: c.b };
}

export const setWorkPath = (pathContents: object): Desc => ({
  _obj: "set",
  _target: [{ _ref: "path", _property: "workPath" }],
  to: pathContents,
});

export const getWorkPath = (): Desc => ({ _obj: "get", _target: [{ _ref: "path", _property: "workPath" }] });
/** Same, asking for the pathContents property explicitly (some Photoshop builds only return it this way). */
export const getWorkPathContents = (): Desc => ({
  _obj: "get",
  _target: [{ _property: "pathContents" }, { _ref: "path", _property: "workPath" }],
});
export const deleteWorkPath = (): Desc => ({ _obj: "delete", _target: [{ _ref: "path", _property: "workPath" }] });

/** Text layer outlines -> Work Path (the text layer stays live). The text layer must be the active layer. */
export const workPathFromText = (): Desc => ({
  _obj: "make",
  _target: [{ _ref: "path" }],
  from: { _ref: "textLayer", _enum: "ordinal", _value: "targetEnum" },
});

/** The active layer's transparency -> selection -> Work Path. Fallback tracer for Photoshop without the Imaging API. */
export const selectionFromTransparency = (): Desc => ({
  _obj: "set",
  _target: [{ _ref: "channel", _property: "selection" }],
  to: { _ref: "channel", _enum: "channel", _value: "transparencyEnum" },
});
export const workPathFromSelection = (tolerancePx: number): Desc => ({
  _obj: "make",
  _target: [{ _ref: "path" }],
  from: { _ref: "selectionClass", _property: "selection" },
  tolerance: px(tolerancePx),
});
export const deselect = (): Desc => ({
  _obj: "set",
  _target: [{ _ref: "channel", _property: "selection" }],
  to: { _enum: "ordinal", _value: "none" },
});

export const getVectorMaskOfActive = (): Desc => ({
  _obj: "get",
  _target: [{ _ref: "path", _enum: "path", _value: "vectorMask" }, TARGET],
});

export const getLayer = (id: number): Desc => ({ _obj: "get", _target: [{ _ref: "layer", _id: id }] });
export const getActiveLayerId = (): Desc => ({ _obj: "get", _target: [{ _property: "layerID" }, TARGET] });

export const selectLayer = (id: number): Desc => ({
  _obj: "select",
  _target: [{ _ref: "layer", _id: id }],
  makeVisible: false,
});

function gradientDesc(f: Extract<LayerSpec["fill"], { kind: "gradient" }>): Desc {
  const p = f.placement;
  return {
    _obj: "gradientLayer",
    angle: { _unit: "angleUnit", _value: p.angle },
    type: { _enum: "gradientType", _value: "linear" },
    align: true,
    reverse: false,
    dither: false,
    scale: pct(p.scale),
    offset: { _obj: "paint", horizontal: pct(p.offsetX), vertical: pct(p.offsetY) },
    gradient: {
      _obj: "gradientClassEvent",
      name: "PopArt depth",
      gradientForm: { _enum: "gradientForm", _value: "customStops" },
      interfaceIconFrameDimmed: 4096,
      colors: [
        { _obj: "colorStop", color: rgb(f.startColor), type: { _enum: "colorStopType", _value: "userStop" }, location: 0, midpoint: 50 },
        { _obj: "colorStop", color: rgb(f.endColor), type: { _enum: "colorStopType", _value: "userStop" }, location: 4096, midpoint: 50 },
      ],
      transparency: [
        { _obj: "transferSpec", opacity: pct(100), location: 0, midpoint: 50 },
        { _obj: "transferSpec", opacity: pct(100), location: 4096, midpoint: 50 },
      ],
    },
  };
}

/** Create a shape layer from the current Work Path, filled with a solid colour or a linear gradient. */
export function makeShapeLayer(spec: Pick<LayerSpec, "name" | "fill">): Desc {
  const type = spec.fill.kind === "solid" ? { _obj: "solidColorLayer", color: rgb(spec.fill.color) } : gradientDesc(spec.fill);
  return {
    _obj: "make",
    _target: [{ _ref: "contentLayer" }],
    using: { _obj: "contentLayer", name: spec.name, type },
  };
}

export const setOpacity = (opacity01: number): Desc => ({
  _obj: "set",
  _target: [TARGET],
  to: { _obj: "layer", opacity: pct(Math.round(opacity01 * 1000) / 10) },
});

export const setFeather = (feather: number): Desc => ({
  _obj: "set",
  _target: [TARGET],
  to: { _obj: "layer", vectorMaskFeather: px(feather) },
});

/** All descriptors that create one layer from a spec, ending with a `get` of the new layer's id. */
export function createLayerBatch(spec: LayerSpec, scale = 1): Desc[] {
  const out: Desc[] = [setWorkPath(shapeToPathContents(spec.shape, scale)), makeShapeLayer(spec)];
  if (spec.opacity < 0.999) out.push(setOpacity(spec.opacity));
  if (spec.feather && spec.feather > 0) out.push(setFeather(spec.feather));
  out.push(getActiveLayerId());
  return out;
}

export function placeFile(token: string): Desc {
  return {
    _obj: "placeEvent",
    null: { _path: token, _kind: "local" },
    freeTransformCenterState: { _enum: "quadCenterState", _value: "QCSAverage" },
    offset: { _obj: "offset", horizontal: px(0), vertical: px(0) },
    linked: false,
  };
}

export function showColorPicker(hex: string): Desc {
  return { _obj: "showColorPicker", context: "PopArt", color: rgb(hex), dontRecord: true, forceNotify: true };
}

/** Select a layer, optionally adding it to the current layer selection. */
export const selectLayerAdd = (id: number): Desc => ({
  _obj: "select",
  _target: [{ _ref: "layer", _id: id }],
  selectionModifier: { _enum: "selectionModifierType", _value: "addToSelection" },
  makeVisible: false,
});

/** Layer > Group Layers on the selected layers. The new group becomes the active layer. */
export const groupSelected = (name: string): Desc => ({
  _obj: "make",
  _target: [{ _ref: "layerSection" }],
  from: { _ref: "layer", _enum: "ordinal", _value: "targetEnum" },
  using: { _obj: "layerSection", name },
});

/** Create Clipping Mask on the active layer (clips it to the layer below). */
export const clipActive = (): Desc => ({ _obj: "groupEvent", _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }] });

export const deleteLayer = (id: number): Desc => ({ _obj: "delete", _target: [{ _ref: "layer", _id: id }] });

export const renameLayer = (id: number, name: string): Desc => ({
  _obj: "set",
  _target: [{ _ref: "layer", _id: id }],
  to: { _obj: "layer", name },
});

export const duplicateLayer = (id: number): Desc => ({ _obj: "duplicate", _target: [{ _ref: "layer", _id: id }], version: 5 });

/** Convert to Smart Object on the active layer or group. */
export const convertToSmartObject = (): Desc => ({ _obj: "newPlacedLayer" });

export const hideLayer = (id: number): Desc => ({ _obj: "hide", null: [{ _ref: "layer", _id: id }] });
export const showLayer = (id: number): Desc => ({ _obj: "show", null: [{ _ref: "layer", _id: id }] });
