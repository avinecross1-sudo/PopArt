import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type FileFilter, type MenuItemConstructorOptions } from "electron";
import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ExportPayload, ExportResult, MenuCommand } from "../src/bridge";

const FILTERS: Record<ExportPayload["format"], FileFilter> = {
  svg: { name: "SVG vector", extensions: ["svg"] },
  png: { name: "PNG image", extensions: ["png"] },
  psd: { name: "Photoshop document", extensions: ["psd"] },
};

const MAX_OPEN_BYTES = 50 * 1024 * 1024;

let win: BrowserWindow | null = null;
let lastDir = "";
/** Files written by this app; only these can be revealed in Explorer. */
const written = new Set<string>();

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: "#17181b",
    title: "PopArt",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once("ready-to-show", () => win?.show());
  win.loadFile(path.join(__dirname, "renderer", "index.html"));

  // The app never navigates or opens other windows.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("closed", () => (win = null));
}

/* ---------------- export ---------------- */

const SUFFIX_RE = /^(-[a-z]+)?$/;

function validate(p: ExportPayload): string | null {
  if (!p || !(p.format in FILTERS)) return "unknown format";
  if (!Array.isArray(p.files) || p.files.length === 0 || p.files.length > 8) return "no files";
  for (const f of p.files) {
    if (typeof f.suffix !== "string" || !SUFFIX_RE.test(f.suffix)) return "bad file name";
    if (!(f.data instanceof Uint8Array)) return "bad file data";
  }
  return null;
}

ipcMain.handle("popart:export", async (_e, p: ExportPayload): Promise<ExportResult | null> => {
  const problem = validate(p);
  if (problem) throw new Error(problem);
  const ext = p.format;
  const split = p.files.length > 1;
  const baseName = (p.baseName || "popart").replace(/[<>:"/\\|?*\x00-\x1f]+/g, "").slice(0, 60) || "popart";
  const dir = lastDir || app.getPath("pictures");
  const suggested = split ? baseName : `${baseName}${p.files[0].suffix}`;

  const res = await dialog.showSaveDialog(win!, {
    title: split
      ? `Save split ${ext.toUpperCase()} layers (one file per layer, named after this)`
      : `Save ${p.mode === "split" ? "layered " : ""}${ext.toUpperCase()}`,
    defaultPath: path.join(dir, `${suggested}.${ext}`),
    filters: [FILTERS[ext]],
    properties: ["showOverwriteConfirmation"],
  });
  if (res.canceled || !res.filePath) return null;

  let target = res.filePath;
  if (path.extname(target).toLowerCase() !== `.${ext}`) target += `.${ext}`;
  lastDir = path.dirname(target);

  if (!split) {
    await writeFile(target, p.files[0].data);
    written.add(target);
    return { paths: [target] };
  }

  // Split: "logo.svg" becomes logo-layers.svg, logo-shadow.svg, logo-body.svg, logo-front.svg.
  const stem = target.slice(0, -(ext.length + 1));
  const paths = p.files.map((f) => `${stem}${f.suffix}.${ext}`);
  const clashes = paths.filter((x) => existsSync(x));
  if (clashes.length) {
    const { response } = await dialog.showMessageBox(win!, {
      type: "question",
      buttons: ["Replace", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      message: `Replace ${clashes.length} existing file${clashes.length > 1 ? "s" : ""}?`,
      detail: clashes.map((x) => path.basename(x)).join("\n"),
    });
    if (response !== 0) return null;
  }
  for (let i = 0; i < paths.length; i++) {
    await writeFile(paths[i], p.files[i].data);
    written.add(paths[i]);
  }
  return { paths };
});

ipcMain.handle("popart:reveal", (_e, file: string) => {
  if (typeof file === "string" && written.has(file)) shell.showItemInFolder(file);
});

/* ---------------- preset files ---------------- */

const PRESET_FILTER: FileFilter = { name: "PopArt presets", extensions: ["json"] };
const MAX_PRESET_BYTES = 2 * 1024 * 1024;

ipcMain.handle("popart:save-presets", async (_e, json: unknown, name: unknown): Promise<string | null> => {
  if (typeof json !== "string" || json.length > MAX_PRESET_BYTES) throw new Error("bad presets data");
  const suggested = (typeof name === "string" ? name : "popart-presets.json").replace(/[<>:"/\\|?*\x00-\x1f]+/g, "") || "popart-presets.json";
  const res = await dialog.showSaveDialog(win!, {
    title: "Export presets",
    defaultPath: path.join(lastDir || app.getPath("documents"), suggested),
    filters: [PRESET_FILTER],
    properties: ["showOverwriteConfirmation"],
  });
  if (res.canceled || !res.filePath) return null;
  let target = res.filePath;
  if (path.extname(target).toLowerCase() !== ".json") target += ".json";
  await writeFile(target, json, "utf8");
  written.add(target);
  lastDir = path.dirname(target);
  return target;
});

ipcMain.handle("popart:open-presets", async (): Promise<string | null> => {
  const res = await dialog.showOpenDialog(win!, {
    title: "Import presets",
    defaultPath: lastDir || app.getPath("documents"),
    filters: [PRESET_FILTER],
    properties: ["openFile"],
  });
  const file = res.filePaths[0];
  if (res.canceled || !file) return null;
  if ((await stat(file)).size > MAX_PRESET_BYTES) throw new Error("That file is too large for a presets file.");
  return readFile(file, "utf8");
});

/* ---------------- open ---------------- */

async function openFile() {
  if (!win) return;
  const res = await dialog.showOpenDialog(win, {
    title: "Open SVG or PNG",
    defaultPath: lastDir || app.getPath("pictures"),
    filters: [{ name: "SVG or PNG", extensions: ["svg", "png", "webp"] }],
    properties: ["openFile"],
  });
  const file = res.filePaths[0];
  if (res.canceled || !file) return;
  if ((await stat(file)).size > MAX_OPEN_BYTES) {
    dialog.showErrorBox("File too large", "PopArt opens SVG and PNG files up to 50 MB.");
    return;
  }
  lastDir = path.dirname(file);
  win.webContents.send("popart:open-file", { name: path.basename(file), data: new Uint8Array(await readFile(file)) });
}

/* ---------------- Photoshop panel ---------------- */

/** The installer ships the panel in resources/photoshop. Opening the .ccx hands it to Creative Cloud. */
async function installPhotoshopPanel() {
  const ccx = path.join(process.resourcesPath, "photoshop", "popart-photoshop.ccx");
  if (!app.isPackaged || !existsSync(ccx)) {
    dialog.showErrorBox("Photoshop panel not found", "This build doesn't include the Photoshop panel. Use the installer build, or run npm run package:photoshop.");
    return;
  }
  const error = await shell.openPath(ccx);
  if (error) {
    await dialog.showMessageBox(win!, {
      type: "warning",
      title: "Install Photoshop panel",
      message: "Creative Cloud didn't open the panel installer.",
      detail: `Make sure the Creative Cloud desktop app is installed, then double-click this file:\n${ccx}\n\n(${error})`,
    });
    shell.showItemInFolder(ccx);
  }
}

/* ---------------- menu ---------------- */

const send = (cmd: MenuCommand) => () => win?.webContents.send("popart:menu", cmd);

function buildMenu() {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "&File",
      submenu: [
        { label: "&Open SVG or PNG...", accelerator: "CmdOrCtrl+O", click: () => void openFile() },
        { type: "separator" },
        { label: "Export &SVG (vector)...", accelerator: "CmdOrCtrl+Shift+S", click: send("export-svg") },
        { label: "Export &PNG...", accelerator: "CmdOrCtrl+Shift+E", click: send("export-png") },
        { label: "Export P&SD (layered)...", accelerator: "CmdOrCtrl+Shift+D", click: send("export-psd") },
        { type: "separator" },
        { role: "quit", label: "E&xit" },
      ],
    },
    {
      label: "&View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions]),
      ],
    },
    {
      label: "&Help",
      submenu: [
        { label: "Install &Photoshop panel...", click: () => void installPhotoshopPanel() },
        { type: "separator" },
        {
          label: "&About PopArt",
          click: () =>
            dialog.showMessageBox(win!, {
              type: "info",
              title: "About PopArt",
              message: `PopArt ${app.getVersion()}`,
              detail:
                "2.5D pop-out typography and graphics, rendered as vector geometry.\n\n" +
                "PopArt is a fork of PopCraft 3D by kobaltGIT. The controls, ranges and the four presets follow that original; " +
                "the rendering engine is a new implementation.",
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------------- lifecycle ---------------- */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    // Let the editor list the fonts installed on Windows (Local Font Access API). Nothing else is granted.
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "local-fonts");
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "local-fonts"));
    buildMenu();
    createWindow();
  });
  app.on("window-all-closed", () => app.quit());
}
