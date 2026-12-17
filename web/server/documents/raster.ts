/**
 * De una escena (una gráfica o un diagrama) a una imagen PNG, sin navegador ni programas externos: se rellenan sus figuras con
 * bordes suaves y el texto se dibuja con los contornos de la letra Inter, la misma de la interfaz.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import * as fontkit from "fontkit";
import { encodePng } from "../files/extract/images.js";
import type { Prim, Scene } from "../../shared/chartScene.js";
import { textWidth } from "../../shared/metrics.js";

type Pt = [number, number];
type Poly = Pt[];

// ---- letra
type Glyph = { advanceWidth: number; path: { commands: Array<{ command: string; args: number[] }> } };
type Font = { unitsPerEm: number; hasGlyphForCodePoint(cp: number): boolean; glyphForCodePoint(cp: number): Glyph; getVariation(v: Record<string, number>): Font };
const FILES = ["latin", "latin-ext", "greek", "cyrillic", "vietnamese"];
const fonts = new Map<string, Font[]>();
function family(bold: boolean): Font[] {
  const key = bold ? "b" : "r";
  let list = fonts.get(key);
  if (!list) {
    const dir = path.dirname(createRequire(import.meta.url).resolve("@fontsource-variable/inter/package.json"));
    list = FILES.map((f) => (fontkit.create(readFileSync(path.join(dir, "files", `inter-${f}-wght-normal.woff2`))) as unknown as Font).getVariation({ wght: bold ? 700 : 430 }));
    fonts.set(key, list);
  }
  return list;
}
const glyphs = new Map<string, { advance: number; polys: Poly[] }>();
/** Signos que la letra no trae: lo más parecido que sí. */
const SWAP: Record<string, string> = { "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "✓": "√" };

function glyph(ch: string, bold: boolean): { advance: number; polys: Poly[] } {
  const key = `${bold ? 1 : 0}${ch}`;
  const known = glyphs.get(key);
  if (known) return known;
  const cp = ch.codePointAt(0)!;
  const font = family(bold).find((f) => f.hasGlyphForCodePoint(cp));
  let made = { advance: 0.5, polys: [] as Poly[] };
  if (font) {
    const g = font.glyphForCodePoint(cp);
    const k = 1 / font.unitsPerEm;
    made = { advance: g.advanceWidth * k, polys: flatten(g.path.commands.map((c) => ({ c: { moveTo: "M", lineTo: "L", quadraticCurveTo: "Q", bezierCurveTo: "C", closePath: "Z" }[c.command] ?? "Z", a: c.args.map((v, i) => (i % 2 ? -v : v) * k) })), 0.004) };
  }
  if (glyphs.size > 2_000) glyphs.clear();
  glyphs.set(key, made);
  return made;
}

// ---- trazos
type Cmd = { c: string; a: number[] };
function parse(d: string): Cmd[] {
  return [...d.matchAll(/([MLCQAZ])([^MLCQAZ]*)/g)].map((m) => ({ c: m[1], a: (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number) }));
}

/** Curvas y arcos como líneas cortas; `tolerance` es cuánto se pueden apartar de la curva. */
function flatten(cmds: Cmd[], tolerance: number): Poly[] {
  const out: Poly[] = [];
  let now: Poly = [];
  let [x, y] = [0, 0];
  const steps = (...pts: Pt[]) => {
    let len = 0;
    let [px, py] = [x, y];
    for (const [a, b] of pts) (len += Math.hypot(a - px, b - py)), ([px, py] = [a, b]);
    return Math.min(40, Math.max(2, Math.ceil(Math.sqrt(len / tolerance) * 0.45)));
  };
  for (const { c, a } of cmds) {
    if (c === "M") {
      if (now.length > 1) out.push(now);
      now = [[a[0], a[1]]];
    } else if (c === "L") now.push([a[0], a[1]]);
    else if (c === "Q") {
      const n = steps([a[0], a[1]], [a[2], a[3]]);
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        now.push([u * u * x + 2 * u * t * a[0] + t * t * a[2], u * u * y + 2 * u * t * a[1] + t * t * a[3]]);
      }
    } else if (c === "C") {
      const n = steps([a[0], a[1]], [a[2], a[3]], [a[4], a[5]]);
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        now.push([u ** 3 * x + 3 * u * u * t * a[0] + 3 * u * t * t * a[2] + t ** 3 * a[4], u ** 3 * y + 3 * u * u * t * a[1] + 3 * u * t * t * a[3] + t ** 3 * a[5]]);
      }
    } else if (c === "A") now.push(...arc([x, y], a[0], a[3] === 1, a[4] === 1, [a[5], a[6]], tolerance));
    else if (c === "Z") {
      if (now.length > 1) out.push([...now, now[0]]);
      now = now.length ? [now[0]] : [];
    }
    if (now.length) [x, y] = now[now.length - 1];
  }
  if (now.length > 1) out.push(now);
  return out;
}

/** Arco de círculo entre dos puntos (los únicos que usan las gráficas). */
function arc(p: Pt, r: number, large: boolean, sweep: boolean, q: Pt, tolerance: number): Pt[] {
  const [mx, my] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const half = Math.hypot(q[0] - p[0], q[1] - p[1]) / 2;
  if (!half) return [q];
  const radius = Math.max(r, half);
  const h = Math.sqrt(Math.max(0, radius * radius - half * half)) * (large === sweep ? -1 : 1);
  const [cx, cy] = [mx - ((q[1] - p[1]) / (2 * half)) * h, my + ((q[0] - p[0]) / (2 * half)) * h];
  const a0 = Math.atan2(p[1] - cy, p[0] - cx);
  let da = Math.atan2(q[1] - cy, q[0] - cx) - a0;
  if (sweep && da < 0) da += Math.PI * 2;
  if (!sweep && da > 0) da -= Math.PI * 2;
  const n = Math.max(2, Math.ceil(Math.abs(da) / (2 * Math.acos(Math.max(0.5, 1 - tolerance / radius)))));
  return Array.from({ length: n }, (_, i): Pt => [cx + radius * Math.cos(a0 + (da * (i + 1)) / n), cy + radius * Math.sin(a0 + (da * (i + 1)) / n)]);
}

/** El grueso de un trazo como polígonos: cada tramo y una unión redonda en cada vértice, todos girando para el mismo lado. */
function stroke(polys: Poly[], width: number, dash?: number[]): Poly[] {
  const out: Poly[] = [];
  const r = width / 2;
  const dot = (x: number, y: number): Poly => Array.from({ length: 9 }, (_, i): Pt => [x + r * Math.cos((i / 8) * Math.PI * 2), y + r * Math.sin((i / 8) * Math.PI * 2)]);
  for (const p of dash ? polys.flatMap((x) => dashes(x, dash)) : polys)
    for (let i = 1; i < p.length; i++) {
      const [[ax, ay], [bx, by]] = [p[i - 1], p[i]];
      const n = Math.hypot(bx - ax, by - ay);
      if (n < 1e-6) continue;
      const [nx, ny] = [(-(by - ay) / n) * r, ((bx - ax) / n) * r];
      out.push([[ax - nx, ay - ny], [bx - nx, by - ny], [bx + nx, by + ny], [ax + nx, ay + ny], [ax - nx, ay - ny]]);
      if (i < p.length - 1) out.push(dot(bx, by));
    }
  return out;
}

function dashes(p: Poly, pattern: number[]): Poly[] {
  const out: Poly[] = [];
  let [k, left, now] = [0, pattern[0], [p[0]] as Poly];
  for (let i = 1; i < p.length; i++) {
    let [ax, ay] = p[i - 1];
    const [bx, by] = p[i];
    let n = Math.hypot(bx - ax, by - ay);
    while (n > left) {
      const t = left / n;
      [ax, ay] = [ax + (bx - ax) * t, ay + (by - ay) * t];
      now.push([ax, ay]);
      if (k % 2 === 0) out.push(now);
      now = [[ax, ay]];
      n -= left;
      left = pattern[++k % pattern.length];
    }
    left -= n;
    now.push([bx, by]);
  }
  if (k % 2 === 0 && now.length > 1) out.push(now);
  return out;
}

// ---- relleno
const SUB = 4;

class Canvas {
  readonly data: Uint8ClampedArray;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.data = new Uint8ClampedArray(w * h * 4).fill(255);
  }

  /** Rellena polígonos (regla de giro distinto de cero) con cuatro renglones por pixel y el borde horizontal exacto. */
  fill(polys: Poly[], color: string, opacity = 1) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    const edges: Array<{ y0: number; y1: number; x: number; k: number; dir: number }> = [];
    let [top, bottom] = [Infinity, -Infinity];
    for (const p of polys)
      for (let i = 1; i <= p.length; i++) {
        const [ax, ay] = p[i - 1];
        const [bx, by] = p[i % p.length];
        if (ay === by) continue;
        const [x0, y0, x1, y1, dir] = ay < by ? [ax, ay, bx, by, 1] : [bx, by, ax, ay, -1];
        edges.push({ y0, y1, x: x0, k: (x1 - x0) / (y1 - y0), dir });
        top = Math.min(top, y0);
        bottom = Math.max(bottom, y1);
      }
    if (!edges.length) return;
    edges.sort((a, b2) => a.y0 - b2.y0);
    const [from, to] = [Math.max(0, Math.floor(top)), Math.min(this.h - 1, Math.floor(bottom))];
    const cover = new Float32Array(this.w + 2);
    let next = 0;
    let active: typeof edges = [];
    for (let y = from; y <= to; y++) {
      cover.fill(0);
      let touched = false;
      for (let s = 0; s < SUB; s++) {
        const sy = y + (s + 0.5) / SUB;
        while (next < edges.length && edges[next].y0 <= sy) active.push(edges[next++]);
        active = active.filter((e) => e.y1 > sy);
        const xs = active.filter((e) => e.y0 <= sy).map((e) => ({ x: e.x + (sy - e.y0) * e.k, dir: e.dir })).sort((a, b2) => a.x - b2.x);
        let wind = 0;
        for (let i = 0; i < xs.length - 1; i++) {
          wind += xs[i].dir;
          if (!wind) continue;
          const [a, z] = [Math.max(0, xs[i].x), Math.min(this.w, xs[i + 1].x)];
          if (z <= a) continue;
          touched = true;
          const [ia, iz] = [Math.floor(a), Math.floor(z)];
          if (ia === iz) cover[ia] += z - a;
          else {
            cover[ia] += ia + 1 - a;
            for (let x = ia + 1; x < iz; x++) cover[x] += 1;
            cover[iz] += z - iz;
          }
        }
      }
      if (!touched) continue;
      for (let x = 0; x < this.w; x++) {
        const c = cover[x];
        if (!c) continue;
        const a = Math.min(1, c / SUB) * opacity;
        const i = (y * this.w + x) * 4;
        this.data[i] += (r - this.data[i]) * a;
        this.data[i + 1] += (g - this.data[i + 1]) * a;
        this.data[i + 2] += (b - this.data[i + 2]) * a;
      }
    }
  }
}

function text(c: Canvas, p: Extract<Prim, { k: "text" }>, k: number) {
  const chars = [...p.text].flatMap((ch) => [...(SWAP[ch] ?? ch)]).map((ch) => glyph(ch, !!p.bold));
  const size = p.size * k;
  // Inter es un poco más ancha que la letra con que se acomodó todo: se estrecha lo justo para caber en el mismo lugar.
  const natural = chars.reduce((n, g) => n + g.advance, 0) * size;
  const squeeze = natural ? Math.min(1, (textWidth(p.text, p.size, !!p.bold) * k * 1.015) / natural) : 1;
  const width = natural * squeeze;
  let x = p.x * k - (p.anchor === "middle" ? width / 2 : p.anchor === "end" ? width : 0);
  const y = p.y * k;
  const polys: Poly[] = [];
  for (const g of chars) {
    for (const poly of g.polys) polys.push(poly.map(([px, py]): Pt => [x + px * size * squeeze, y + py * size]));
    x += g.advance * size * squeeze;
  }
  c.fill(polys, p.fill);
}

const MAX_PIXELS = 24_000_000;

/** La escena como PNG. `scale` son pixeles por punto: 2,5 da una imagen nítida en pantalla e impresa. */
export function scenePng(scene: Scene, scale = 2.5): { bytes: Buffer; width: number; height: number } {
  const k = Math.min(scale, Math.sqrt(MAX_PIXELS / (scene.width * scene.height)));
  const c = new Canvas(Math.max(1, Math.round(scene.width * k)), Math.max(1, Math.round(scene.height * k)));
  const at = (polys: Poly[]) => polys.map((p) => p.map(([x, y]): Pt => [x * k, y * k]));
  for (const p of scene.items) {
    if (p.k === "text") text(c, p, k);
    else if (p.k === "line") c.fill(stroke(at([[[p.x1, p.y1], [p.x2, p.y2]]]), Math.max(1, p.w * k)), p.stroke);
    else if (p.k === "rect") c.fill(at([[[p.x, p.y], [p.x + p.w, p.y], [p.x + p.w, p.y + p.h], [p.x, p.y + p.h]]]), p.fill, p.opacity);
    else {
      const polys = at(p.k === "circle" ? [Array.from({ length: 33 }, (_, i): Pt => [p.cx + p.r * Math.cos((i / 32) * Math.PI * 2), p.cy + p.r * Math.sin((i / 32) * Math.PI * 2)])] : flatten(parse(p.d), 0.12));
      if (p.fill) c.fill(polys, p.fill, p.k === "path" ? p.opacity : 1);
      if (p.stroke) c.fill(stroke(polys, Math.max(1, (p.w ?? 1) * k), p.k === "path" ? p.dash?.map((d) => d * k) : undefined), p.stroke);
    }
  }
  return { bytes: Buffer.from(encodePng({ data: c.data, width: c.w, height: c.h })), width: c.w, height: c.h };
}
