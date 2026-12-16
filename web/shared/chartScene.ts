/**
 * Una gráfica como una lista de figuras (rectángulos, líneas, trazos, círculos y textos) en coordenadas planas. La
 * calculan una sola vez y la dibujan dos pintores: el PDF (vectorial) y la vista previa del navegador (SVG). Así la gráfica
 * se ve igual en los dos y no hay que mantener dos diseños. No depende de nada del servidor ni del navegador.
 */
import { PALETTE, formatChartValue, formatValue, seriesColor, type ChartIR, type Lang } from "./documents.js";

export type Prim =
  | { k: "rect"; x: number; y: number; w: number; h: number; fill: string; opacity?: number }
  | { k: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string; w: number }
  | { k: "path"; d: string; fill?: string; stroke?: string; w?: number; opacity?: number }
  | { k: "circle"; cx: number; cy: number; r: number; fill: string; stroke?: string; w?: number }
  | { k: "text"; x: number; y: number; text: string; size: number; anchor: "start" | "middle" | "end"; fill: string; bold?: boolean };

export type Scene = { width: number; height: number; items: Prim[] };
export type Measure = (text: string, size: number, bold?: boolean) => number;

/** Ancho aproximado de un texto sin tipografía a mano (la vista previa); el PDF pasa su propia medida. */
export const approxWidth: Measure = (text, size, bold) => [...text].reduce((n, ch) => n + (/[A-ZMW@%ÁÉÍÓÚÑ]/.test(ch) ? 0.68 : /[ilItf.,:;'!| ]/.test(ch) ? 0.3 : 0.54), 0) * size * (bold ? 1.06 : 1);

const hex = (rgb: string) => `#${rgb}`;
const INK = hex(PALETTE.ink);
const MUTED = hex(PALETTE.muted);
const GRID = hex(PALETTE.lineSoft);
const AXIS = hex(PALETTE.line);

/** Marcas «redondas» del eje: de `min` a `max` en pasos de 1, 2, 5 por potencia de diez. */
function niceTicks(min: number, max: number, count = 5, integer = false): { ticks: number[]; lo: number; hi: number } {
  if (min === max) max = min + 1;
  const raw = (max - min) / (count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  // Con números enteros, las marcas del eje tampoco son fracciones (no se repite «3, 3, 2, 2»).
  const step = Math.max(integer ? 1 : 0, (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 1e6; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : Number(v.toPrecision(12)));
  return { ticks, lo, hi };
}

const clip = (text: string, max: number, size: number, measure: Measure) => {
  if (measure(text, size) <= max) return text;
  let t = text;
  while (t.length > 1 && measure(`${t}…`, size) > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
};

const f = (n: number) => Math.round(n * 100) / 100;

function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p = (a: number) => `${f(cx + r * Math.cos(a))} ${f(cy + r * Math.sin(a))}`;
  return `M ${f(cx)} ${f(cy)} L ${p(a0)} A ${f(r)} ${f(r)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)} Z`;
}

export function chartScene(c: ChartIR, width: number, height: number, lang: Lang, measure: Measure = approxWidth): Scene {
  const items: Prim[] = [];
  const size = width < 420 ? 9 : 10;
  const text = (x: number, y: number, t: string, o: { anchor?: "start" | "middle" | "end"; fill?: string; size?: number; bold?: boolean } = {}) =>
    items.push({ k: "text", x: f(x), y: f(y), text: t, size: o.size ?? size, anchor: o.anchor ?? "start", fill: o.fill ?? MUTED, ...(o.bold ? { bold: true } : {}) });
  const fmt = (n: number) => formatChartValue(n, c, lang);
  const pie = c.grafica === "torta";
  const total = pie ? c.series[0].valores.reduce<number>((s, v) => s + (v ?? 0), 0) : 0;

  // Leyenda al pie: una fila por cada tanto de ancho, centrada.
  const names = pie ? c.categorias.map((n, i) => `${n} · ${formatValue(total ? (c.series[0].valores[i] ?? 0) / total : 0, "porcentaje", 1, lang)}`) : c.series.length > 1 ? c.series.map((s) => s.nombre) : [];
  const swatch = 10;
  const rows: Array<Array<{ i: number; w: number; label: string }>> = [[]];
  let rowW = 0;
  names.forEach((n, i) => {
    const label = clip(n, width * 0.6, size, measure);
    const w = swatch + 6 + measure(label, size) + 18;
    if (rowW + w > width - 16 && rows[rows.length - 1].length) {
      rows.push([]);
      rowW = 0;
    }
    rows[rows.length - 1].push({ i, w, label });
    rowW += w;
  });
  const legendH = names.length ? rows.length * 17 + 8 : 0;
  rows.forEach((row, r) => {
    if (!names.length) return;
    let x = (width - row.reduce((s, e) => s + e.w, 0) + 18) / 2;
    const y = height - legendH + 8 + r * 17;
    for (const e of row) {
      items.push({ k: "rect", x: f(x), y: f(y), w: swatch, h: swatch, fill: hex(seriesColor(e.i)) });
      text(x + swatch + 6, y + swatch - 1, e.label, { fill: INK });
      x += e.w;
    }
  });

  const top = c.ejeY ? size + 20 : 8;
  const bottomAxisTitle = c.ejeX ? size + 8 : 0;
  const bottom = legendH + bottomAxisTitle + 4;

  if (pie) {
    const availH = height - top - bottom;
    const r = Math.max(20, Math.min(availH / 2, (width - 40) / 2) - (c.etiquetas ? 26 : 8));
    const cx = width / 2;
    const cy = top + availH / 2;
    let a = -Math.PI / 2;
    c.series[0].valores.forEach((raw, i) => {
      const v = raw ?? 0;
      if (v <= 0 || !total) return;
      const sweep = (v / total) * Math.PI * 2;
      if (v === total) items.push({ k: "circle", cx: f(cx), cy: f(cy), r: f(r), fill: hex(seriesColor(i)), stroke: "#FFFFFF", w: 1.5 });
      else items.push({ k: "path", d: arc(cx, cy, r, a, a + sweep), fill: hex(seriesColor(i)), stroke: "#FFFFFF", w: 1.5 });
      if (c.etiquetas && v / total >= 0.025) {
        const mid = a + sweep / 2;
        const lx = cx + (r + 8) * Math.cos(mid);
        const ly = cy + (r + 8) * Math.sin(mid) + size * 0.35;
        text(lx, ly, formatValue(v / total, "porcentaje", 1, lang), { anchor: Math.cos(mid) > 0.2 ? "start" : Math.cos(mid) < -0.2 ? "end" : "middle", fill: INK, size: size - 1 });
      }
      a += sweep;
    });
    return { width, height, items };
  }

  // Rango del eje de valores (con apilado: las sumas por categoría).
  const stacked = c.apilada && c.grafica !== "lineas";
  const sums = c.categorias.map((_, i) => {
    let pos = 0;
    let neg = 0;
    for (const s of c.series) {
      const v = s.valores[i] ?? 0;
      if (v >= 0) pos += v;
      else neg += v;
    }
    return { pos, neg };
  });
  const flat = c.series.flatMap((s) => s.valores).filter((v): v is number => v !== null);
  let lo = stacked ? Math.min(0, ...sums.map((s) => s.neg)) : Math.min(0, ...flat);
  let hi = stacked ? Math.max(0, ...sums.map((s) => s.pos)) : Math.max(0, ...flat);
  if (lo === 0 && hi === 0) hi = 1;
  const nice = niceTicks(lo, hi, height < 220 ? 4 : 6, c.formato === "entero");
  lo = nice.lo;
  hi = nice.hi;
  const horizontal = c.grafica === "barras";
  const tickLabels = nice.ticks.map(fmt);
  const catWidth = Math.max(...c.categorias.map((t) => measure(t, size)));
  const valLabelW = Math.max(...tickLabels.map((t) => measure(t, size)));

  const left = horizontal ? Math.min(width * 0.34, catWidth) + 14 : valLabelW + 12;
  const right = horizontal ? 16 : 14;
  const px = left;
  const pw = width - left - right;
  const labelRow = horizontal ? size + 8 : 18;
  const py = top;
  const ph = height - top - bottom - labelRow;
  const n = c.categorias.length;

  const val = (v: number) => (horizontal ? px + ((v - lo) / (hi - lo)) * pw : py + ph - ((v - lo) / (hi - lo)) * ph);
  const zero = val(0);

  // Cuadrícula y números del eje de valores
  nice.ticks.forEach((t, i) => {
    const p = val(t);
    if (horizontal) {
      items.push({ k: "line", x1: f(p), y1: f(py), x2: f(p), y2: f(py + ph), stroke: GRID, w: 0.8 });
      text(p, py + ph + size + 4, tickLabels[i], { anchor: "middle" });
    } else {
      items.push({ k: "line", x1: f(px), y1: f(p), x2: f(px + pw), y2: f(p), stroke: GRID, w: 0.8 });
      text(px - 8, p + size * 0.35, tickLabels[i], { anchor: "end" });
    }
  });
  if (c.ejeY) text(horizontal ? px : 4, horizontal ? 4 + size : top - 6, c.ejeY, { fill: MUTED, size: size - 1 });
  if (c.ejeX) text(px + pw / 2, height - legendH - 4, c.ejeX, { anchor: "middle", size: size - 1 });

  // Categorías
  const slot = (horizontal ? ph : pw) / n;
  const stride = horizontal ? 1 : Math.max(1, Math.ceil((catWidth + 6) / slot));
  c.categorias.forEach((cat, i) => {
    if (i % stride) return;
    const mid = (horizontal ? py : px) + slot * (i + 0.5);
    if (horizontal) text(px - 8, mid + size * 0.35, clip(cat, left - 14, size, measure), { anchor: "end", fill: INK });
    else text(mid + (slot * (stride - 1)) / 2, py + ph + size + 7, clip(cat, slot * stride - 4, size, measure), { anchor: "middle", fill: INK });
  });

  const k = c.series.length;
  if (c.grafica === "columnas" || horizontal) {
    const gap = Math.min(slot * 0.28, 22);
    const groupW = slot - gap * (k > 1 ? 1.2 : 1.4);
    const barW = stacked ? groupW : groupW / k;
    c.categorias.forEach((_, i) => {
      const start = (horizontal ? py : px) + slot * i + (slot - groupW) / 2;
      let posAcc = 0;
      let negAcc = 0;
      c.series.forEach((s, j) => {
        const v = s.valores[i];
        if (v === null || v === undefined) return;
        let a: number;
        let b: number;
        if (stacked) {
          if (v >= 0) [a, b] = [val(posAcc), val(posAcc + v)];
          else [a, b] = [val(negAcc), val(negAcc + v)];
          if (v >= 0) posAcc += v;
          else negAcc += v;
        } else [a, b] = [zero, val(v)];
        const off = start + (stacked ? 0 : barW * j);
        const rect = horizontal ? { x: Math.min(a, b), y: off, w: Math.abs(b - a), h: barW } : { x: off, y: Math.min(a, b), w: barW, h: Math.abs(b - a) };
        items.push({ k: "rect", x: f(rect.x), y: f(rect.y), w: f(rect.w), h: f(Math.max(rect.h, 0)), fill: hex(seriesColor(j)) });
        if (c.etiquetas && (!stacked || (horizontal ? rect.w : rect.h) > size + 4)) {
          const label = fmt(v);
          if (stacked) text(rect.x + rect.w / 2, rect.y + rect.h / 2 + size * 0.35, label, { anchor: "middle", fill: "#FFFFFF", size: size - 1, bold: true });
          else if (horizontal) text(v >= 0 ? rect.x + rect.w + 4 : rect.x - 4, rect.y + rect.h / 2 + size * 0.35, label, { anchor: v >= 0 ? "start" : "end", fill: INK, size: size - 1 });
          else text(rect.x + rect.w / 2, v >= 0 ? rect.y - 4 : rect.y + rect.h + size, label, { anchor: "middle", fill: INK, size: size - 1 });
        }
      });
    });
    // Eje base
    if (horizontal) items.push({ k: "line", x1: f(zero), y1: f(py), x2: f(zero), y2: f(py + ph), stroke: AXIS, w: 1 });
    else items.push({ k: "line", x1: f(px), y1: f(zero), x2: f(px + pw), y2: f(zero), stroke: AXIS, w: 1 });
    return { width, height, items };
  }

  // Líneas y áreas: los puntos van al centro de cada categoría (las áreas, de borde a borde).
  const xAt = (i: number) => (c.grafica === "areas" && n > 1 ? px + (pw * i) / (n - 1) : px + slot * (i + 0.5));
  items.push({ k: "line", x1: f(px), y1: f(zero), x2: f(px + pw), y2: f(zero), stroke: AXIS, w: 1 });
  const base: number[] = c.categorias.map(() => 0);
  c.series.forEach((s, j) => {
    const color = hex(seriesColor(j));
    const pts: Array<[number, number, number]> = [];
    s.valores.forEach((v, i) => {
      if (v === null) return;
      const from = stacked && c.grafica === "areas" ? base[i] : 0;
      const to = stacked && c.grafica === "areas" ? base[i] + v : v;
      pts.push([xAt(i), val(to), val(from)]);
    });
    if (c.grafica === "areas") {
      if (pts.length > 1) {
        const up = pts.map((p) => `${f(p[0])} ${f(p[1])}`).join(" L ");
        const down = [...pts].reverse().map((p) => `${f(p[0])} ${f(p[2])}`).join(" L ");
        items.push({ k: "path", d: `M ${up} L ${down} Z`, fill: color, opacity: stacked ? 0.9 : 0.55 });
        items.push({ k: "path", d: `M ${up}`, stroke: color, w: 1.8 });
      }
      if (stacked) s.valores.forEach((v, i) => (base[i] += v ?? 0));
    } else {
      if (pts.length > 1) items.push({ k: "path", d: `M ${pts.map((p) => `${f(p[0])} ${f(p[1])}`).join(" L ")}`, stroke: color, w: 2.4 });
      for (const p of pts) items.push({ k: "circle", cx: f(p[0]), cy: f(p[1]), r: 3.4, fill: color, stroke: "#FFFFFF", w: 1.2 });
      if (c.etiquetas) s.valores.forEach((v, i) => v !== null && text(xAt(i), val(v) - 8, fmt(v), { anchor: "middle", fill: INK, size: size - 1 }));
    }
  });
  return { width, height, items };
}

/** SVG de una gráfica (para pruebas y para quien necesite la imagen): texto escapado, sin scripts ni estilos en línea. */
export function sceneToSvg(scene: Scene, title?: string): string {
  const e = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const body = scene.items
    .map((p) => {
      if (p.k === "rect") return `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="${p.fill}"${p.opacity ? ` fill-opacity="${p.opacity}"` : ""}/>`;
      if (p.k === "line") return `<line x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="${p.stroke}" stroke-width="${p.w}"/>`;
      if (p.k === "path") return `<path d="${p.d}" fill="${p.fill ?? "none"}"${p.opacity ? ` fill-opacity="${p.opacity}"` : ""}${p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.w ?? 1}" stroke-linejoin="round"` : ""}/>`;
      if (p.k === "circle") return `<circle cx="${p.cx}" cy="${p.cy}" r="${p.r}" fill="${p.fill}"${p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.w ?? 1}"` : ""}/>`;
      return `<text x="${p.x}" y="${p.y}" font-size="${p.size}" text-anchor="${p.anchor}" fill="${p.fill}"${p.bold ? ' font-weight="700"' : ""}>${e(p.text)}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}" font-family="Helvetica, Arial, sans-serif" role="img"${title ? ` aria-label="${e(title)}"` : ""}>${body}</svg>`;
}
