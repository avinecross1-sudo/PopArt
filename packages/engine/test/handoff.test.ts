import { describe, expect, it } from "vitest";
import { makeHandoff, parseHandoff, parseSvgPath, type Shape } from "../src";

const square: Shape = [[{ x: 10, y: 20 }, { x: 110.256, y: 20 }, { x: 110.256, y: 80 }, { x: 10, y: 80 }]];

describe("Photoshop → app hand-off", () => {
  it("round-trips a shape through JSON", () => {
    const msg = makeHandoff(square, { name: "Title", kind: "text", text: "WILD", frontColor: "#FF0000" });
    const back = parseHandoff(JSON.stringify(msg));
    expect(back.text).toBe("WILD");
    expect(back.frontColor).toBe("#ff0000".toLowerCase());
    const s = parseSvgPath(back.path);
    expect(s.length).toBe(1);
    expect(s[0][1]).toEqual({ x: 110.26, y: 20 });
  });

  it("rejects anything that isn't a layer message", () => {
    expect(() => parseHandoff("{}")).toThrow();
    expect(() => parseHandoff({ v: 1, kind: "group", path: "M0 0Z", name: "x" })).toThrow();
    expect(() => parseHandoff({ v: 1, kind: "shape", path: "<script>", name: "x" })).toThrow();
  });

  it("drops a colour that isn't #rrggbb and trims long names", () => {
    const m = parseHandoff({ v: 1, kind: "pixel", path: "M0 0L1 0L1 1Z", name: "n".repeat(500), frontColor: "red" });
    expect(m.frontColor).toBeUndefined();
    expect(m.name.length).toBe(200);
  });
});
