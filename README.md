# PopArt

Interactive 2.5D typography and graphic pop-out tool: vector angle pad, extrude depth, perspective,
bevel contour, lighting and drop shadow. Planned as a Photoshop (UXP) plugin plus a standalone Windows app,
both built on one shared vector engine.

> **Credit:** PopArt is a fork of **PopCraft 3D** by **kobaltGIT**, originally a plugin for PhotoCraft.
> The controls, ranges and the four presets (YouTube Pop, Retro Comic, Cyber Neon, Gold Metal) follow that original.
> The rendering engine here is a new implementation.

## Status

| Step | What | State |
| --- | --- | --- |
| 1 | Vector extrusion engine + browser playground | ✅ done |
| 2 | Photoshop UXP plugin (Windows) | ✅ done, see [apps/photoshop](apps/photoshop/README.md) |
| 3 | Standalone Windows app (Electron) | ✅ done, see [apps/desktop](apps/desktop/README.md) |
| 4 | Polish and installers: custom presets, faster preview, Windows installer, Photoshop .ccx | ✅ this branch |

## Install (Windows)

* **Standalone app:** run `PopArt-Setup-<version>.exe`. It installs for your user (no admin needed), adds Start menu and
  desktop shortcuts and an uninstaller, and offers to install the Photoshop panel too when Creative Cloud is present.
  A portable `.exe` is still built for running without installing.
* **Photoshop panel only:** double-click `popart-photoshop-<version>.ccx`; Creative Cloud installs it.
  It's also inside the app: **Help > Install Photoshop panel**.

The builds aren't code signed, so Windows SmartScreen and Creative Cloud warn on first install.

Downloads are on the [Releases](../../releases) page. They're built by the **Release** workflow
(`.github/workflows/release.yml`) on a Windows runner: push a tag such as `v0.4.1`, or run the workflow from the
Actions tab and type the tag. Bump the versions in `apps/desktop/package.json` and the Photoshop
`package.json`/`manifest.json` first.

## Custom presets

Both the app and the Photoshop panel have a **My presets** list under the four built-in presets: type a name and
**Save** to keep the current look (same name replaces it), pick one from the list to apply it, **Delete** to drop it.
**Export…** writes them all to `popart-presets.json` and **Import…** merges a file back in (same names are replaced),
so presets move between the app and Photoshop. A preset keeps every look setting but not Merged / Split.

## Repository layout

```
packages/engine     @popart/engine: the shared TypeScript engine (no DOM needed except the canvas renderer)
packages/ui         @popart/ui: the editor UI and exporters, shared by the playground and the desktop app
apps/playground     Vite playground to try the engine with the prototype's controls
apps/photoshop      UXP panel for Photoshop 2022+ (Windows) built on the same engine
apps/desktop        standalone Windows app (Electron) running the same UI, no Photoshop needed
```

## Try it

```bash
npm install
npm run dev        # playground at http://localhost:5173
npm test           # engine tests
npm run typecheck
npm run build:photoshop    # Photoshop panel into apps/photoshop/dist (load it with UXP Developer Tool)
npm run package:photoshop  # .ccx installer for Creative Cloud
npm run start:desktop      # standalone app (Electron)
npm run package:desktop    # Windows installer and portable .exe into apps/desktop/release (also builds the .ccx)
```

In the playground, type text (it's rendered and traced to vector outlines), or load an SVG (paths used
directly) or a PNG (its transparent edge is traced). Drag the angle pad, use the presets, and export SVG or PNG.

## How the engine works

Everything is computed as vector geometry, so the result stays editable.

* **Input** is a `Shape`: closed polygon rings filled with the non-zero rule. Sources:
  `parseSvgPath()` for vector paths (curves are flattened to a tolerance), or `traceAlpha()` for pixel layers.
* **Body** (`buildBody`): every outline edge is swept along the extrusion vector into a side face.
  Perspective shrinks the back face toward the shape's centre. Faces that point away from the viewer are dropped,
  nearly collinear neighbours are merged into one face, and the rest are painted back to front.
  Each face carries a linear depth gradient from *Front Depth* to *Back Depth*, tinted by the light.
  The union of everything is kept as `silhouette` (an underlay that also feeds the shadow).
* **Bevel** (`buildBevel`): a strip of facets running inward from each edge by the bevel width,
  lightened where the edge faces the light and darkened where it faces away. Renderers clip it to the front.
* **Shadow**: the silhouette offset along the extrusion direction, with a Gaussian blur
  (an SVG `feGaussianBlur` in vector output, a live feather in Photoshop later).
* **Output**: `sceneToSvg()` writes merged (one group) or split (Shadow, Body, Front layers that
  Illustrator, Inkscape and Affinity open as layers). `renderScene()` paints into a canvas for preview and PNG.

### Conventions

* **Angle pad**: degrees in screen space, 0 = right, 90 = down. The handle points where the extrusion goes
  (the prototype's `207 deg` = toward the upper left).
* **Light angle**: Photoshop convention, counter-clockwise from the right, 90 = light from the top.

```ts
import { buildScene, parseSvgPath, sceneToSvg, withPreset, DEFAULT_PARAMS } from "@popart/engine";

const shape = parseSvgPath("M0 0 H120 V60 H0 Z");
const scene = buildScene(shape, { ...withPreset(DEFAULT_PARAMS, "retro"), outputMode: "split" });
const svg = sceneToSvg(scene);
```
