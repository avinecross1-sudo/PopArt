/** API the preload script exposes on `window.popart` (see electron/preload.ts). */
export interface ExportPayload {
  format: "svg" | "png" | "psd";
  mode: "merged" | "split";
  baseName: string;
  files: { suffix: string; data: Uint8Array }[];
}
export interface ExportResult {
  paths: string[];
}
export interface OpenedFile {
  name: string;
  data: Uint8Array;
}
export type MenuCommand = "open" | "export-svg" | "export-png" | "export-psd";

export interface PopArtBridge {
  exportFiles(p: ExportPayload): Promise<ExportResult | null>;
  reveal(path: string): Promise<void>;
  /** Save dialog for a presets file; resolves to the saved path or null when cancelled. */
  savePresets(json: string, suggestedName: string): Promise<string | null>;
  /** Open dialog for a presets file; resolves to its text or null when cancelled. */
  openPresets(): Promise<string | null>;
  onOpenFile(cb: (f: OpenedFile) => void): void;
  onMenu(cb: (cmd: MenuCommand) => void): void;
}

declare global {
  interface Window {
    popart: PopArtBridge;
  }
}
