import { zipSync } from "fflate";
import type { OutputMode } from "@popart/engine";

export type ExportFormat = "svg" | "png" | "psd";

/** One output file. `suffix` is appended to the base name chosen by the user ("" for a single file). */
export interface ExportFile {
  suffix: string;
  data: Uint8Array;
}

export interface ExportRequest {
  format: ExportFormat;
  mode: OutputMode;
  /** Suggested base name without extension, e.g. "popart". */
  baseName: string;
  files: ExportFile[];
}

/** Where the UI runs: a browser tab (downloads) or the desktop app (native Save dialogs). */
export interface Host {
  /** Shown next to the app name in the panel header. */
  subtitle: string;
  /**
   * Save the files. Returns a short status line on success, or null when the user cancelled.
   * Throws on failure.
   */
  save(req: ExportRequest): Promise<string | null>;
  /** Read the installed fonts on start (the desktop app grants the permission itself). */
  autoLoadFonts?: boolean;
  /** Optional hint under the export buttons. */
  exportHint?: string;
  /** Optional action shown next to the status line after a successful save (e.g. "Show in folder"). */
  revealLast?: () => void;
  /** Save the presets file (JSON). Returns a status line, or null when cancelled. */
  savePresets(json: string, suggestedName: string): Promise<string | null>;
  /** Let the user pick a presets file and return its text, or null when cancelled. */
  openPresets(): Promise<string | null>;
}

/** Open a file picker in a plain browser page and read the chosen file as text. */
export function pickTextFile(accept: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      if (f.size > 2 * 1024 * 1024) return reject(new Error("That file is too large for a presets file."));
      f.text().then(resolve, reject);
    });
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

const MIME: Record<ExportFormat, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  psd: "image/vnd.adobe.photoshop",
};

function download(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Browser host: one file downloads as is, several files download as one zip. */
export const browserHost: Host = {
  subtitle: "engine playground",
  exportHint:
    "Split exports one file per layer (zip), or a layered PSD. Photoshop flattens SVG files when opening them, so use PSD for layers in Photoshop.",
  async save(req) {
    const ext = req.format;
    if (req.files.length === 1) {
      const f = req.files[0];
      const name = `${req.baseName}${f.suffix}.${ext}`;
      download(name, new Blob([f.data as Uint8Array<ArrayBuffer>], { type: MIME[ext] }));
      return `Downloaded ${name}`;
    }
    const entries: Record<string, Uint8Array> = {};
    for (const f of req.files) entries[`${req.baseName}${f.suffix}.${ext}`] = f.data;
    const name = `${req.baseName}-split-${ext}.zip`;
    download(name, new Blob([zipSync(entries, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
    return `Downloaded ${name} (${req.files.length} files)`;
  },
  async savePresets(json, suggestedName) {
    download(suggestedName, new Blob([json], { type: "application/json" }));
    return `Downloaded ${suggestedName}.`;
  },
  openPresets: () => pickTextFile(".json,application/json"),
};
