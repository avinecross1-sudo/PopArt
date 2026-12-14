# PopArt for Windows (standalone)

An Electron app that runs the same editor as the playground (`@popart/ui`) on the shared engine
(`@popart/engine`). It renders everything itself, no Photoshop needed.

## Use it

* Type text and pick any font installed on Windows: the family list and the style list (Regular, Bold, Condensed, Black...) come from your installed fonts, including per-user installs, and the exact face you pick is used.
* Or open an SVG or PNG with **File > Open** (Ctrl+O), the **Load SVG or PNG** link, or by dropping a file on the preview.
* Or send a layer from Photoshop: select a text, shape or pixel layer and click **Send to app** in the PopArt panel.
  The app (started for you if it isn't running) loads the layer's outline and its text or fill colour as the face colour.
  The app listens for this on `127.0.0.1:47823` only, and only answers requests that carry the panel's header;
  it registers the `popart://` link so the panel can start it.
* Shape it with the angle pad, presets, light, bevel and shadow controls.
* Save your own looks under **My presets** (name + **Save**), and **Export… / Import…** them as `popart-presets.json`,
  the same file the Photoshop panel reads.
* Big inputs stay quick: the preview builds from a copy simplified to the preview's size (the stats line shows
  `preview N` points when it does). Exports always use the full outline.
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
npm run package:desktop   # Windows x64: release/PopArt-Setup-<version>.exe (installer) and PopArt-<version>-portable.exe
```

`package:desktop` also packages the Photoshop panel and ships it inside the app (`resources/photoshop`).

**The installer** (NSIS, assisted):

* installs per user into `%LOCALAPPDATA%\Programs\PopArt` by default, no admin needed; the folder can be changed
* Start menu and desktop shortcuts, an entry in *Apps & features* with an uninstaller; settings and presets are kept on uninstall
* when Creative Cloud's plugin installer is found, asks whether to install the Photoshop panel too (skipped for silent `/S` installs).
  Later: **Help > Install Photoshop panel** in the app.

**Icon and version details** are written into `PopArt.exe` by `scripts/after-pack.cjs` with `resedit` (pure JavaScript),
so this works from Linux without Wine. On Linux and macOS, `scripts/package-win.mjs` also points electron-builder at
`scripts/nsis-no-wine`, which pulls the uninstaller out of the intermediate installer instead of running it under Wine.
The icon itself is drawn with the engine: `npm -w @popart/desktop run icon` regenerates `build/icon.ico` and `icon.png`.

The builds are not code signed, so Windows SmartScreen shows "Windows protected your PC" on first run:
click **More info > Run anyway**. Signing needs a code-signing certificate; electron-builder picks it up from
`CSC_LINK` / `CSC_KEY_PASSWORD` once there is one (then set `signAndEditExecutable` back to true).

## Layout

```
electron/main.ts     main process: window, menu, native Open/Save dialogs, writes files, preset files, Photoshop panel install
electron/preload.ts  exposes a small `window.popart` bridge (export, reveal, open, menu)
src/renderer.ts      mounts @popart/ui with a host that saves through the bridge
build/               icon (ico, png, svg) and installer.nsh (the Photoshop panel offer)
scripts/             icon generator, afterPack exe editing, .ccx staging, Linux packaging helper
```

The renderer is sandboxed with context isolation and no Node access. It never sends file paths:
the main process asks for the location with a Save dialog and only writes the files it was handed,
named after the path the user picked.

Credit: PopArt is a fork of PopCraft 3D by kobaltGIT.
