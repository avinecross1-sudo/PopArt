/**
 * "Send to PopArt app": post the selected layer's outline to the PopArt desktop app on this computer.
 * If the app isn't running, start it through its popart:// link and wait for it to answer.
 */
import {
  HANDOFF_HEADER, HANDOFF_LAYER, HANDOFF_PING, HANDOFF_PORT, HANDOFF_SCHEME, makeHandoff, type LayerHandoff,
} from "@popart/engine";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface SendDeps {
  fetch: (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
  /** Open a URL with the system (UXP shell.openExternal). Resolves to "" on success, else an error text. */
  openExternal: (url: string, why: string) => Promise<string | void>;
  sleep: (ms: number) => Promise<void>;
}

const BASE = `http://127.0.0.1:${HANDOFF_PORT}`;
/** How long to wait for the app to start after opening the popart:// link. */
export const LAUNCH_WAIT_MS = 25000;
const POLL_MS = 500;

async function ping(deps: SendDeps): Promise<boolean> {
  try {
    const r = await deps.fetch(BASE + HANDOFF_PING, { method: "GET", headers: { [HANDOFF_HEADER]: "1" } });
    if (!r.ok) return false;
    const body = await r.json();
    return body?.app === "popart";
  } catch {
    return false;
  }
}

async function post(deps: SendDeps, msg: LayerHandoff) {
  const r = await deps.fetch(BASE + HANDOFF_LAYER, {
    method: "POST",
    headers: { "content-type": "application/json", [HANDOFF_HEADER]: "1" },
    body: JSON.stringify(msg),
  });
  if (!r.ok) {
    let why = `HTTP ${r.status}`;
    try { why = (await r.json())?.error ?? why; } catch { /* keep status */ }
    throw new Error(`The PopArt app didn't take the layer (${why}).`);
  }
}

/** Returns true when the app had to be started first. */
export async function sendToApp(deps: SendDeps, msg: LayerHandoff, onWaiting?: () => void): Promise<boolean> {
  if (await ping(deps)) {
    await post(deps, msg);
    return false;
  }
  onWaiting?.();
  let err: string | void = "";
  try {
    err = await deps.openExternal(`${HANDOFF_SCHEME}://open`, "Start the PopArt app to receive the layer");
  } catch (e) {
    err = String((e as Error)?.message ?? e);
  }
  if (err) {
    throw new Error(`Couldn't start the PopArt app (${err}). Start it yourself, then click Send again.`);
  }
  for (let waited = 0; waited < LAUNCH_WAIT_MS; waited += POLL_MS) {
    await deps.sleep(POLL_MS);
    if (await ping(deps)) {
      await post(deps, msg);
      return true;
    }
  }
  throw new Error("The PopArt app didn't answer. Start it (version 0.5.0 or later), then click Send again.");
}

export { makeHandoff };
