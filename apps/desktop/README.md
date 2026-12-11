# PopArt for Windows (standalone)

An Electron app that runs the same editor as the playground (`@popart/ui`) on the shared engine
(`@popart/engine`). It renders everything itself, no Photoshop needed.

## Use it

* Type text and pick any font installed on Windows: the family list and the style list (Regular, Bold, Condensed, Black...) come from your installed fonts, including per-user installs, and the exact face you pick is used.
* Or open an SVG or PNG with **File > Open** (Ctrl+O), the **Load SVG or PNG** link, or by dropping a file on the preview.
* Shape it with the angle pad, presets, light, bevel and shadow controls.
* Pick **Merged** (one layer) or **Split** (Shadow, Body, Front), then export:

| Export | Merged | Split |
| --- | --- | --- |
| **SVG** (Ctrl+Shift+S) | one vector SVG | `name-layers.svg` (one SVG with Shadow/Body/Front layers for Illustrator, Inkscape, Affinity) plus `name-shadow.svg`, `name-body.svg`, `name-front.svg` |
| **PNG** (Ctrl+Shift+E) | one PNG | `name-shadow.png`, `name-body.png`, `name-front.png`, all the same size so they line up |
| **PSD** (Ctrl+Shift+D) | one PSD with a single layer | one PSD with Shadow, Body and Front layers (shadow opacity kept as layer opacity) |

SVG is fully vector: every face, gradient, bevel facet and the shadow blur stays editable.
PNG and PSD are rendered at the **PNG / PSD size** you pick (1x, 2x, 4x).
After saving, **Show in folder** opens Explorer on the file.

## Build

From the repository root:

```bash
npm install
npm run start:desktop     # build and run it
npm run package:desktop   # Windows x64: release/PopArt-<version>-portable.exe and PopArt-<version>-win-x64.zip
```

Packaging works on Windows, and from Linux too (no Wine needed, because exe icon/metadata editing is turned off for now).
The builds are not code signed yet, so Windows SmartScreen shows "Windows protected your PC" on first run:
click **More info > Run anyway**. Installers, an app icon and signing come in step 4.

## Layout

```
electron/main.ts     main process: window, menu, native Open/Save dialogs, writes files
electron/preload.ts  exposes a small `window.popart` bridge (export, reveal, open, menu)
src/renderer.ts      mounts @popart/ui with a host that saves through the bridge
```

The renderer is sandboxed with context isolation and no Node access. It never sends file paths:
the main process asks for the location with a Save dialog and only writes the files it was handed,
named after the path the user picked.

Credit: PopArt is a fork of PopCraft 3D by kobaltGIT.
