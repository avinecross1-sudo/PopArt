import "@popart/ui/style.css";
import { mountPopArt, type Host } from "@popart/ui";
import { parseSvgPath } from "@popart/engine";
import "./bridge";

const bridge = window.popart;
let lastPath: string | null = null;

const MIME = { svg: "image/svg+xml", png: "image/png", webp: "image/webp" } as Record<string, string>;
const base = (p: string) => p.split(/[\\/]/).pop() ?? p;

const desktopHost: Host = {
  subtitle: "for Windows",
  autoLoadFonts: true,
  exportHint:
    "Merged saves one file. Split saves Shadow, Body and Front: a layered PSD, or separate SVG/PNG files that line up. " +
    "SVG stays vector and editable in Illustrator, Inkscape and Affinity.",
  async save(req) {
    const res = await bridge.exportFiles(req);
    if (!res || res.paths.length === 0) return null;
    lastPath = res.paths[0];
    return res.paths.length === 1 ? `Saved ${base(res.paths[0])}` : `Saved ${res.paths.length} files: ${res.paths.map(base).join(", ")}`;
  },
  revealLast() {
    if (lastPath) bridge.reveal(lastPath);
  },
  async savePresets(json, name) {
    const p = await bridge.savePresets(json, name);
    if (!p) return null;
    lastPath = p;
    return `Saved ${base(p)}.`;
  },
  openPresets: () => bridge.openPresets(),
};

const app = mountPopArt(document.getElementById("app")!, desktopHost);

// Dropping a file anywhere else must not navigate the window away.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) app.loadFile(f);
});

bridge.onOpenFile(({ name, data }) => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  app.loadFile(new File([data as Uint8Array<ArrayBuffer>], name, { type: MIME[ext] ?? "" }));
});
const KIND = { text: "Text layer", shape: "Shape layer", pixel: "Pixel layer" } as const;
bridge.onLayer((l) => {
  app.loadShape(parseSvgPath(l.path), {
    label: `${KIND[l.kind]} “${l.name}” from Photoshop`,
    hint:
      l.kind === "pixel"
        ? "Sent from Photoshop: the layer's transparent edge, traced to vector outlines."
        : "Sent from Photoshop: the layer's exact vector outlines. Edit it there and send again to update.",
    name: l.text || l.name,
    frontColor: l.frontColor,
  });
});
bridge.onMenu((cmd) => {
  if (cmd === "open") return; // handled in the main process (native dialog), arrives via onOpenFile
  app.exportAs(cmd.slice("export-".length) as "svg" | "png" | "psd");
});
