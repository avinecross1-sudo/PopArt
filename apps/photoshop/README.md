# PopArt 2.5D for Photoshop

A UXP panel for **Photoshop 2022 (23.0) and later on Windows**. It reads the selected layer, builds the
2.5D pop-out with the shared `@popart/engine`, and writes it back into the document as editable layers.

> Based on **PopCraft 3D** by **kobaltGIT**. Controls, ranges and presets follow the original.

## Install

**Quick (packaged):** double-click `popart-photoshop-0.3.3.ccx`. Creative Cloud installs it; then open
**Plugins > PopArt 2.5D**. (Creative Cloud warns that the plugin isn't from the Marketplace.)
The Windows installer of the standalone app offers the same install, and the app has **Help > Install Photoshop panel**.

To update, install the new `.ccx` over the old one. To uninstall, use Creative Cloud: *Stock & Marketplace > Plugins > Manage plugins*.
If double-clicking does nothing, run Adobe's installer directly:

```bat
"C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe" /install popart-photoshop-0.3.3.ccx
```

**From source (for development):**

```bash
npm install
npm run build:photoshop      # writes apps/photoshop/dist
npm run package:photoshop    # also writes apps/photoshop/popart-photoshop-<version>.ccx
```

In **UXP Developer Tool** (install it from Creative Cloud): *Add Plugin* > pick `apps/photoshop/dist/manifest.json` >
*Load*. Use `npm run watch:photoshop` and *Reload* in UXP Developer Tool while you edit.

## Use

1. Select a **text layer**, a **shape layer**, or a **pixel layer** (logos, cutouts).
2. Set the angle pad (direction and depth), perspective, colours, light, bevel and shadow, or pick a preset.
3. Watch the **preview box** at the top (Photoshop 2023 and later; hidden on 2022). It redraws as you change
   anything. Click it to re-read the layer after you edit the text or shape.
4. Press **Apply**. Changing settings only updates the preview; the document changes when you press **Apply**.
   With a PopArt result selected, **Apply** re-applies it with the current settings.
5. Keep looks you like under **My presets**: type a name, **Save**; pick it from the list later. **Export…** and
   **Import…** move them as `popart-presets.json`, the same file the standalone app uses. (The panel asks Photoshop
   for file access only through these Save/Open dialogs.)
6. **Send to app** opens the selected layer in the PopArt desktop app (0.5.0 or later) to style and export it there.
   Text and shape layers go as their exact vector outlines; pixel layers are traced from their transparency.
   If the app isn't running, the panel starts it (Windows asks once whether Photoshop may open PopArt links).
   With a PopArt result selected, its original layer is sent. Reading the layer leaves no History step.

### Big documents

The preview stays quick on large canvases: pixel layers are read for the preview at most 1200 px on the long side
(Imaging API), and every outline is simplified to the preview box's size before the extrusion is built. **Apply** always
reads the layer at full size.

Apply again with the original layer, the result group, or any layer inside it selected to replace the result. A result
is recognised by its group name (`PopArt · …`), so this also works on files from an earlier session. If an Apply
fails halfway, everything it made is deleted again. **Remove** deletes the
result and puts the original layer back. Each Apply is one step in History.

### What gets written

| Part | Photoshop layers | Editable as |
| --- | --- | --- |
| Shadow | one shape layer, solid colour, layer opacity, **vector mask feather** for the blur | path, colour, feather |
| Body | a base shape (the silhouette) plus one **gradient-filled shape layer per side face**, back to front | paths and gradients |
| Front | **your original layer, untouched** (live text stays live text) | as before |
| Bevel | a few shape layers (white and black facets grouped by opacity), **clipped** to the front | paths, opacity |

**Merged** bakes all of it into **one Smart Object layer**, `PopArt · <layer name>`. Double-click it to edit the
parts inside. Your original layer stays, hidden, right below it, so Apply and Remove can rebuild from it.
**Split** gives a group `PopArt · <layer name>` with three groups inside: *Shadow*, *Body* and *Front* (your original layer).

**Body: Smart Object** places the body as one vector Smart Object (the same SVG the playground exports) instead of
separate face layers. Use it for very detailed shapes; the plugin switches to it on its own above 300 faces.

Everything is drawn by the engine (bevel, light, shadow), not by Photoshop layer styles, so the panel, the playground
and the coming standalone app give the same picture.

### Reading the source

* **Text:** Photoshop's *Create Work Path* gives the exact glyph outlines; the text layer stays live. An existing Work Path is saved and put back.
  If Photoshop can't outline the text (typically a font that isn't installed on this computer), the panel traces
  the text's pixels instead and says so in the status line. Install the font for exact vector edges.
* **Shape:** the layer's vector mask path, including combine operations (add, subtract, intersect, exclude).
* **Pixels:** the transparency edge is traced by the engine (Photoshop 24.2+ Imaging API). On older Photoshop it
  falls back to *selection > Work Path*, which rounds corners a little.

## Things to check on a real Photoshop

The Photoshop calls can't run in CI, so `test/host.test.ts` runs the plugin against a fake host (layer order,
grouping, clipping, re-apply, remove, Work Path clean-up). These depend on Photoshop itself and need a look on Windows:

* **Side-face gradients** map the engine's start and end points onto Photoshop's angle / scale / offset with
  "Align with layer" on. The 100 % length is assumed to be the layer's extent along the angle
  (`src/gradient.ts`, `referenceLength`). If faces look stretched or squashed, that one function is the place to fix.
* **Curve handles**: `forward` is read as the outgoing handle (`HANDLES` in `src/pspath.ts`). If curved shape layers
  come out lumpy, swap the two.
* **Send to app**: the panel posts to `http://127.0.0.1:47823` (allowed in the manifest's `network` permission)
  and starts the app with `popart://open` (`launchProcess` permission). Check that Photoshop shows its consent
  prompt the first time and that the layer appears in the app.
* **Path units**: a one-time calibration square per document corrects Photoshop builds that read path pixels at 72 ppi.

## Layout

```
src/main.ts         panel UI (angle pad, sliders, presets, colours, output options)
src/preview.ts      preview box drawn with the small canvas subset UXP supports
src/photoshop.ts    everything that talks to Photoshop (read source, create layers, group, remove)
src/plan.ts         engine scene -> list of layers to create (pure)
src/descriptors.ts  batchPlay descriptors (pure)
src/pspath.ts       Photoshop path <-> engine shape (pure)
src/gradient.ts     engine gradient -> Photoshop gradient fill placement (pure)
static/             manifest.json, index.html, style.css, icons
```
