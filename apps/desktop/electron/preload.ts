import { contextBridge, ipcRenderer } from "electron";
import type { MenuCommand, OpenedFile, PopArtBridge, ReceivedLayer } from "../src/bridge";

const api: PopArtBridge = {
  exportFiles: (p) => ipcRenderer.invoke("popart:export", p),
  reveal: (path) => ipcRenderer.invoke("popart:reveal", path),
  savePresets: (json, name) => ipcRenderer.invoke("popart:save-presets", json, name),
  openPresets: () => ipcRenderer.invoke("popart:open-presets"),
  onOpenFile: (cb) => { ipcRenderer.on("popart:open-file", (_e, f: OpenedFile) => cb(f)); },
  onLayer: (cb) => { ipcRenderer.on("popart:layer", (_e, l: ReceivedLayer) => cb(l)); },
  onMenu: (cb) => { ipcRenderer.on("popart:menu", (_e, cmd: MenuCommand) => cb(cmd)); },
};

contextBridge.exposeInMainWorld("popart", api);
