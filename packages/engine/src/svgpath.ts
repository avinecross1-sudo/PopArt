import type { Ring, Shape, Vec } from "./types";

/**
 * Parse SVG path data (M L H V C S Q T A Z, absolute and relative) into polygon rings,
 * flattening curves so no segment strays more than `tolerance` px from the true curve.
 */
export function parseSvgPath(d: string, tolerance = 0.25): Shape {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  let i = 0;
  const num = () => parseFloat(tokens[i++]);
  const isNum = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]);

  const rings: Shape = [];
  let ring: Ring = [];
  let cur: Vec = { x: 0, y: 0 }, start: Vec = { x: 0, y: 0 };
  let lastCtrl: Vec | null = null, lastCmd = "";
  const closeRing = () => {
    if (ring.length >= 3) rings.push(ring);
    ring = [];
  };
  const lineTo = (p: Vec) => { ring.push(p); cur = p; };

  let cmd = "";
  while (i < tokens.length) {
    if (!isNum()) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? cur.x : 0, oy = rel ? cur.y : 0;
    switch (C) {
      case "M": {
        closeRing();
        const p = { x: ox + num(), y: oy + num() };
        start = p;
        ring = [p];
        cur = p;
        cmd = rel ? "l" : "L"; // subsequent pairs are implicit lineto
        lastCtrl = null;
        lastCmd = "M";
        continue;
      }
      case "L": lineTo({ x: ox + num(), y: oy + num() }); lastCtrl = null; break;
      case "H": lineTo({ x: ox + num(), y: cur.y }); lastCtrl = null; break;
      case "V": lineTo({ x: cur.x, y: oy + num() }); lastCtrl = null; break;
      case "C": {
        const c1 = { x: ox + num(), y: oy + num() }, c2 = { x: ox + num(), y: oy + num() }, p = { x: ox + num(), y: oy + num() };
        flattenCubic(cur, c1, c2, p, tolerance, ring); cur = p; lastCtrl = c2; break;
      }
      case "S": {
        const c1: Vec = lastCtrl && /[CS]/.test(lastCmd) ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : cur;
        const c2 = { x: ox + num(), y: oy + num() }, p = { x: ox + num(), y: oy + num() };
        flattenCubic(cur, c1, c2, p, tolerance, ring); cur = p; lastCtrl = c2; break;
      }
      case "Q": {
        const c = { x: ox + num(), y: oy + num() }, p = { x: ox + num(), y: oy + num() };
        quad(cur, c, p, tolerance, ring); cur = p; lastCtrl = c; break;
      }
      case "T": {
        const c: Vec = lastCtrl && /[QT]/.test(lastCmd) ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : cur;
        const p = { x: ox + num(), y: oy + num() };
        quad(cur, c, p, tolerance, ring); cur = p; lastCtrl = c; break;
      }
      case "A": {
        const rx = num(), ry = num(), rot = num(), large = num(), sweep = num();
        const p = { x: ox + num(), y: oy + num() };
        arc(cur, rx, ry, rot, !!large, !!sweep, p, tolerance, ring); cur = p; lastCtrl = null; break;
      }
      case "Z": closeRing(); cur = start; lastCtrl = null; lastCmd = "Z"; continue;
      default: i++; continue; // unknown token: skip
    }
    lastCmd = C;
  }
  closeRing();
  // drop closing duplicate points
  return rings.map((r) => {
    const a = r[0], b = r[r.length - 1];
    return Math.hypot(a.x - b.x, a.y - b.y) < 1e-9 ? r.slice(0, -1) : r;
  }).filter((r) => r.length >= 3);
}

function steps(lenEstimate: number, tol: number) {
  return Math.max(2, Math.min(256, Math.ceil(Math.sqrt(lenEstimate / Math.max(tol, 1e-3)))));
}

/** Flatten a cubic Bézier from p0 to p, appending points (excluding p0) to `out`. */
export function flattenCubic(p0: Vec, c1: Vec, c2: Vec, p: Vec, tol: number, out: Ring) {
  const L = Math.hypot(c1.x - p0.x, c1.y - p0.y) + Math.hypot(c2.x - c1.x, c2.y - c1.y) + Math.hypot(p.x - c2.x, p.y - c2.y);
  const n = steps(L, tol);
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p.x,
      y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p.y,
    });
  }
}

function quad(p0: Vec, c: Vec, p: Vec, tol: number, out: Ring) {
  const L = Math.hypot(c.x - p0.x, c.y - p0.y) + Math.hypot(p.x - c.x, p.y - c.y);
  const n = steps(L, tol);
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    out.push({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p.x, y: u * u * p0.y + 2 * u * t * c.y + t * t * p.y });
  }
}

function arc(p0: Vec, rx: number, ry: number, rotDeg: number, large: boolean, sweep: boolean, p: Vec, tol: number, out: Ring) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx < 1e-9 || ry < 1e-9) { out.push(p); return; }
  const phi = (rotDeg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (p0.x - p.x) / 2, dy = (p0.y - p.y) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let co = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (p0.x + p.x) / 2, cy = sin * cx1 + cos * cy1 + (p0.y + p.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = steps(Math.abs(dt) * Math.max(rx, ry) * 2, tol);
  for (let k = 1; k <= n; k++) {
    const t = t1 + (dt * k) / n;
    const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
    out.push({ x: cx + cos * ex - sin * ey, y: cy + sin * ex + cos * ey });
  }
}
