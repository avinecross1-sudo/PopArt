import { describe, expect, it } from "vitest";
import { HANDOFF_HEADER, parseHandoff } from "@popart/engine";
import { LAUNCH_WAIT_MS, makeHandoff, sendToApp, type SendDeps } from "../src/sendToApp";

const msg = makeHandoff([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]], { name: "Logo", kind: "shape", frontColor: "#123456" });

function fakeApp(opts: { runningAfterPings?: number; openError?: string; postStatus?: number } = {}) {
  let pings = 0;
  const calls: { url: string; init: any }[] = [];
  const opened: string[] = [];
  let launched = false;
  const deps: SendDeps = {
    async fetch(url, init) {
      calls.push({ url, init });
      expect(init.headers[HANDOFF_HEADER]).toBe("1");
      const up = launched ? ++pings > (opts.runningAfterPings ?? 0) : opts.runningAfterPings === 0;
      if (!up) throw new TypeError("Network request failed");
      if (url.endsWith("/v1/ping")) return { ok: true, status: 200, json: async () => ({ app: "popart" }) };
      const status = opts.postStatus ?? 200;
      return { ok: status === 200, status, json: async () => (status === 200 ? { ok: true } : { error: "bad outline" }) };
    },
    async openExternal(url) {
      opened.push(url);
      if (opts.openError) return opts.openError;
      launched = true;
      return "";
    },
    sleep: async () => {},
  };
  return { deps, calls, opened };
}

describe("Send to PopArt app", () => {
  it("posts straight away when the app is running", async () => {
    const f = fakeApp({ runningAfterPings: 0 });
    expect(await sendToApp(f.deps, msg)).toBe(false);
    expect(f.opened).toEqual([]);
    const post = f.calls.find((c) => c.init.method === "POST")!;
    expect(post.url).toBe("http://127.0.0.1:47823/v1/layer");
    expect(parseHandoff(post.init.body).frontColor).toBe("#123456");
  });

  it("starts the app through popart:// and waits for it", async () => {
    const f = fakeApp({ runningAfterPings: 3 });
    let waiting = false;
    expect(await sendToApp(f.deps, msg, () => (waiting = true))).toBe(true);
    expect(waiting).toBe(true);
    expect(f.opened).toEqual(["popart://open"]);
    expect(f.calls.filter((c) => c.init.method === "POST").length).toBe(1);
  });

  it("explains when the app can't be started or never answers", async () => {
    await expect(sendToApp(fakeApp({ openError: "denied" }).deps, msg)).rejects.toThrow(/Couldn't start the PopArt app \(denied\)/);
    await expect(sendToApp(fakeApp({ runningAfterPings: LAUNCH_WAIT_MS }).deps, msg)).rejects.toThrow(/didn't answer/);
  });

  it("passes on the app's reason when it refuses the layer", async () => {
    await expect(sendToApp(fakeApp({ runningAfterPings: 0, postStatus: 400 }).deps, msg)).rejects.toThrow(/bad outline/);
  });
});
