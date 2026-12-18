/**
 * Una gráfica como una lista de figuras (rectángulos, líneas, trazos, círculos y textos) en coordenadas planas. La
 * calculan una sola vez y la dibujan dos pintores: el PDF (vectorial) y la vista previa del navegador (SVG). Así la gráfica
 * se ve igual en los dos y no hay que mantener dos diseños. No depende de nada del servidor ni del navegador.
 */
import { contrast } from "./colors.js";
import { textWidth } from "./metrics.js";
import { PALETTE, chartColor, formatChartValue, formatValue, isRound, legendOf, seriesKind, type ChartIR, type Lang, type Theme } from "./documents.js";

export type Prim =
  | { k: "rect"; x: number; y: number; w: number; h: number; fill: string; opacity?: number }
  | { k: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string; w: number }
  | { k: "path"; d: string; fill?: string; stroke?: string; w?: number; opacity?: number; dash?: number[] }
  | { k: "circle"; cx: number; cy: number; r: number; fill: string; stroke?: string; w?: number }
  | { k: "text"; x: number; y: number; text: string; size: number; anchor: "start" | "middle" | "end"; fill: string; bold?: boolean };

export type Scene = { width: number; height: number; items: Prim[] };
export type Measure = (text: string, size: number, bold?: boolean) => number;

/** Ancho de un texto con la letra del PDF; el PDF puede pasar su propia medida. */
export const approxWidth: Measure = textWidth;

const hex = (rgb: string) => `#${rgb}`;
const INK = hex(PALETTE.ink);
const MUTED = hex(PALETTE.muted);
const GRID = hex(PALETTE.lineSoft);
const AXIS = hex(PALETTE.line);

/**
 * La misma gráfica sobre un fondo oscuro: los textos, la cuadrícula y los ejes toman la tinta del tema, y los bordes blancos que
 * separan porciones, el color del fondo. Un texto encima de una barra clara conserva la tinta oscura que ya tenía. Sin tema oscuro, igual.
 */
export function onTheme(scene: Scene, theme: Pick<Theme, "tono" | "ink" | "muted" | "line" | "lineSoft" | "paper">): Scene {
  if (!theme.tono || theme.tono === "claro") return scene;
  const map: Record<string, string> = { [INK]: hex(theme.ink), [MUTED]: hex(theme.muted), [GRID]: hex(theme.lineSoft), [AXIS]: hex(theme.line), "#FFFFFF": hex(theme.paper) };
  const boxes = scene.items.filter((p): p is Extract<Prim, { k: "rect" }> => p.k === "rect" && contrast(p.fill.slice(1), "FFFFFF") < 3);
  const over = (p: Extract<Prim, { k: "text" }>) => boxes.some((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
  const items = scene.items.map((p): Prim => {
    if (p.k === "text") return p.fill === "#FFFFFF" || over(p) ? p : { ...p, fill: map[p.fill] ?? p.fill };
    if (p.k === "line") return { ...p, stroke: map[p.stroke] ?? p.stroke };
    if (p.k === "path" || p.k === "circle") return p.stroke ? { ...p, stroke: map[p.stroke] ?? p.stroke } : p;
    return p;
  });
  return { ...scene, items };
}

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

/** Una porción: de `a0` a `a1`, hueca desde `r0` (dona) o hasta el centro (torta). */
function slice(cx: number, cy: number, r: number, r0: number, a0: number, a1: number): string {
  const p = (a: number, q: number) => `${f(cx + q * Math.cos(a))} ${f(cy + q * Math.sin(a))}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  // Una vuelta completa no se puede trazar con un solo arco: se parte en dos.
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    const ring = (q: number, sweep: 0 | 1) => `M ${p(a0, q)} A ${f(q)} ${f(q)} 0 1 ${sweep} ${p(a0 + Math.PI, q)} A ${f(q)} ${f(q)} 0 1 ${sweep} ${p(a0, q)} Z`;
    return r0 ? `${ring(r, 1)} ${ring(r0, 0)}` : ring(r, 1);
  }
  if (!r0) return `M ${f(cx)} ${f(cy)} L ${p(a0, r)} A ${f(r)} ${f(r)} 0 ${big} 1 ${p(a1, r)} Z`;
  return `M ${p(a0, r)} A ${f(r)} ${f(r)} 0 ${big} 1 ${p(a1, r)} L ${p(a1, r0)} A ${f(r0)} ${f(r0)} 0 ${big} 0 ${p(a0, r0)} Z`;
}

/** Barras de una cascada: de dónde a dónde va cada una (un total parte de cero). */
export function waterfall(c: Pick<ChartIR, "series" | "totales">): Array<{ from: number; to: number; total: boolean; value: number }> {
  let acc = 0;
  return c.series[0].valores.map((raw, i) => {
    const v = raw ?? 0;
    const total = c.totales?.[i] ?? false;
    const from = total ? 0 : acc;
    acc = total ? v : acc + v;
    return { from, to: acc, total, value: v };
  });
}
/** Colores de una cascada: lo que sube, lo que baja y los totales. */
export const waterfallColors = (c: Pick<ChartIR, "colores">): [string, string, string] => [c.colores[0], c.colores[1 % c.colores.length], c.colores[2 % c.colores.length]];

/** Valores que de verdad ocupan el eje de una serie (apiladas: las sumas por categoría). */
function extent(c: ChartIR, idx: number[]): [number, number] {
  const of = (i: number) => c.series[i].valores;
  if (c.grafica === "cascada") {
    const w = waterfall(c);
    return [Math.min(0, ...w.flatMap((b) => [b.from, b.to])), Math.max(0, ...w.flatMap((b) => [b.from, b.to]))];
  }
  const flat = idx.flatMap(of).filter((v): v is number => v !== null);
  if (!c.apilada) return [Math.min(0, ...flat), Math.max(0, ...flat)];
  let [lo, hi] = [0, 0];
  const bars = idx.filter((i) => seriesKind(c, i) !== "lineas");
  c.categorias.forEach((_, k) => {
    let [pos, neg] = [0, 0];
    for (const i of bars) {
      const v = of(i)[k] ?? 0;
      if (v >= 0) pos += v;
      else neg += v;
    }
    lo = Math.min(lo, neg);
    hi = Math.max(hi, pos);
  });
  const lines = idx.filter((i) => !bars.includes(i)).flatMap(of).filter((v): v is number => v !== null);
  return [Math.min(lo, ...lines), Math.max(hi, ...lines)];
}

/** Al 100 %: cada valor como parte del total de su categoría. */
function shares(c: ChartIR): ChartIR {
  const sums = c.categorias.map((_, k) => c.series.reduce((n, s) => n + Math.abs(s.valores[k] ?? 0), 0));
  return { ...c, apilada: true, formato: "porcentaje", decimales: 0, minimo: undefined, maximo: 1, series: c.series.map((s) => ({ ...s, valores: s.valores.map((v, k) => (v === null || !sums[k] ? v && 0 : v / sums[k])) })) };
}

export function chartScene(source: ChartIR, width: number, height: number, lang: Lang, measure: Measure = approxWidth): Scene {
  const c = source.porcentual && source.grafica !== "lineas" ? shares(source) : source;
  const items: Prim[] = [];
  const size = width < 420 ? 9 : 10;
  const text = (x: number, y: number, t: string, o: { anchor?: "start" | "middle" | "end"; fill?: string; size?: number; bold?: boolean } = {}) =>
    items.push({ k: "text", x: f(x), y: f(y), text: t, size: o.size ?? size, anchor: o.anchor ?? "start", fill: o.fill ?? MUTED, ...(o.bold ? { bold: true } : {}) });
  const round = isRound(c.grafica);
  const pct = (n: number) => formatValue(n, "porcentaje", source.porcentual ? 0 : 1, lang);
  const total = round ? c.series[0].valores.reduce<number>((s, v) => s + (v ?? 0), 0) : 0;
  const ink = (bg: string) => (contrast(bg, "FFFFFF") >= 3 ? "#FFFFFF" : INK);
  const label = (n: number, name: string, whole: number, second = false) =>
    c.etiqueta === "nombre" ? name : c.etiqueta === "porcentaje" ? pct(whole ? n / whole : 0) : formatChartValue(n, second && c.formato2 ? c.formato2 : c, lang);

  // ---- leyenda
  const where = c.grafica === "cascada" && !c.leyenda ? "abajo" : legendOf(c);
  const falls = c.grafica === "cascada" ? [0, 1, 2].filter((k) => waterfall(c).some((b) => (b.total ? 2 : b.to >= b.from ? 0 : 1) === k)) : [];
  const names =
    where === "no" ? [] : round ? c.categorias.map((n, i) => (c.etiquetas && c.etiqueta !== "valor" && c.etiqueta !== "nombre" ? n : `${n} · ${pct(total ? (c.series[0].valores[i] ?? 0) / total : 0)}`)) : c.grafica === "cascada" ? falls.map((k) => (lang === "es" ? ["Aumento", "Disminución", "Total"] : ["Increase", "Decrease", "Total"])[k]) : c.series.map((s) => s.nombre);
  const swatch = 10;
  const swatchColor = (i: number) => hex(c.grafica === "cascada" ? waterfallColors(c)[falls[i]] : chartColor(c, i, i));
  const side = where === "derecha" || where === "izquierda";
  const area = { x: 0, y: 0, w: width, h: height };
  if (names.length && side) {
    const w = Math.min(width * 0.38, Math.max(...names.map((n) => measure(n, size))) + swatch + 14);
    const rowH = Math.min(19, (height - 8) / names.length);
    const y0 = Math.max(4, (height - rowH * names.length) / 2);
    const x0 = where === "derecha" ? width - w : 4;
    names.forEach((n, i) => {
      items.push({ k: "rect", x: f(x0), y: f(y0 + rowH * i), w: swatch, h: swatch, fill: swatchColor(i) });
      text(x0 + swatch + 6, y0 + rowH * i + swatch - 1, clip(n, w - swatch - 10, size, measure), { fill: INK });
    });
    if (where === "izquierda") area.x += w + 10;
    area.w -= w + 10;
  } else if (names.length) {
    const rows: Array<Array<{ i: number; w: number; label: string }>> = [[]];
    let rowW = 0;
    names.forEach((n, i) => {
      const t = clip(n, width * 0.6, size, measure);
      const w = swatch + 6 + measure(t, size) + 18;
      if (rowW + w > width - 16 && rows[rows.length - 1].length) {
        rows.push([]);
        rowW = 0;
      }
      rows[rows.length - 1].push({ i, w, label: t });
      rowW += w;
    });
    const legendH = rows.length * 17 + 8;
    rows.forEach((row, r) => {
      let x = (width - row.reduce((s, e) => s + e.w, 0) + 18) / 2;
      const y = (where === "arriba" ? 2 : height - legendH + 8) + r * 17;
      for (const e of row) {
        items.push({ k: "rect", x: f(x), y: f(y), w: swatch, h: swatch, fill: swatchColor(e.i) });
        text(x + swatch + 6, y + swatch - 1, e.label, { fill: INK });
        x += e.w;
      }
    });
    if (where === "arriba") area.y += legendH;
    area.h -= legendH;
  }
  const done = (): Scene => ({ width, height, items });

  // ---- torta y dona
  if (round) {
    const dona = c.grafica === "dona";
    const outside = c.etiquetas && !dona;
    const r = Math.max(20, Math.min((area.h - 8) / 2 - (outside ? 18 : 2), (area.w - 16) / 2 - (outside ? 34 : 2)));
    const r0 = dona ? r * 0.58 : 0;
    const cx = area.x + area.w / 2;
    const cy = area.y + area.h / 2;
    let a = -Math.PI / 2;
    c.series[0].valores.forEach((raw, i) => {
      const v = raw ?? 0;
      if (v <= 0 || !total) return;
      const sweep = (v / total) * Math.PI * 2;
      items.push({ k: "path", d: slice(cx, cy, r, r0, a, a + sweep), fill: hex(chartColor(c, 0, i)), stroke: "#FFFFFF", w: 1.5 });
      if (outside && v / total >= 0.025) {
        const mid = a + sweep / 2;
        const x = Math.cos(mid);
        const t = c.etiqueta && c.etiqueta !== "porcentaje" ? label(v, c.categorias[i], total) : pct(v / total);
        text(cx + (r + 8) * x, cy + (r + 8) * Math.sin(mid) + size * 0.35, clip(t, 90, size - 1, measure), { anchor: x > 0.2 ? "start" : x < -0.2 ? "end" : "middle", fill: INK, size: size - 1 });
      }
      if (c.etiquetas && dona && v / total >= 0.04) {
        const mid = a + sweep / 2;
        const color = chartColor(c, 0, i);
        const t = c.etiqueta && c.etiqueta !== "porcentaje" ? label(v, c.categorias[i], total) : pct(v / total);
        text(cx + ((r + r0) / 2) * Math.cos(mid), cy + ((r + r0) / 2) * Math.sin(mid) + size * 0.35, clip(t, r - r0 - 4, size - 1, measure), { anchor: "middle", fill: ink(color), size: size - 1, bold: true });
      }
      a += sweep;
    });
    return done();
  }

  // ---- ejes
  const horizontal = c.grafica === "barras";
  const scatter = c.grafica === "dispersion";
  const second = c.series.flatMap((s, i) => (s.eje2 && !horizontal && !scatter ? [i] : []));
  const first = c.series.flatMap((_, i) => (second.includes(i) ? [] : [i]));
  const ticksFor = (idx: number[], fmt: { formato: ChartIR["formato"]; decimales: number }, own: boolean) => {
    let [lo, hi] = extent(c, idx.length ? idx : first);
    if (scatter) {
      // Los puntos no necesitan partir de cero si están lejos de él.
      const flat = idx.flatMap((i) => c.series[i].valores).filter((v): v is number => v !== null);
      const [mn, mx] = [Math.min(...flat), Math.max(...flat)];
      if (mn > 0 && mn > (mx - mn) * 1.5) lo = mn - (mx - mn || mn) * 0.1;
    }
    if (own && c.minimo !== undefined) lo = c.minimo;
    if (own && c.maximo !== undefined) hi = c.maximo;
    if (lo === 0 && hi === 0) hi = 1;
    if (hi <= lo) hi = lo + 1;
    const n = niceTicks(lo, hi, height < 220 ? 4 : 6, fmt.formato === "entero");
    return { lo: own && c.minimo !== undefined ? c.minimo : n.lo, hi: own && c.maximo !== undefined ? c.maximo : n.hi, ticks: n.ticks.filter((t) => (c.minimo === undefined || t >= c.minimo - 1e-9) && (c.maximo === undefined || !own || t <= c.maximo + 1e-9)) };
  };
  const ax = ticksFor(first.length ? first : second, c, true);
  const f2 = c.formato2 ?? c;
  const ax2 = second.length && first.length ? ticksFor(second, f2, false) : null;
  const tickLabels = ax.ticks.map((t) => formatChartValue(t, c, lang));
  const tick2 = ax2?.ticks.map((t) => formatChartValue(t, f2, lang)) ?? [];
  const catWidth = Math.max(0, ...c.categorias.map((t) => measure(t, size)));
  const valLabelW = Math.max(0, ...tickLabels.map((t) => measure(t, size)));

  const top = area.y + (c.ejeY || (ax2 && c.ejeY2) ? size + 18 : 8) + (c.etiquetas && !horizontal ? 6 : 0);
  const left = horizontal ? Math.min(area.w * 0.34, catWidth) + 14 : valLabelW + 12;
  const right = (ax2 ? Math.max(...tick2.map((t) => measure(t, size))) + 12 : 14) + (horizontal && c.etiquetas && !c.apilada ? valLabelW : 0);
  const px = area.x + left;
  const pw = area.w - left - right;
  const py = top;
  const ph = area.y + area.h - top - (c.ejeX ? size + 8 : 0) - 4 - (horizontal || scatter ? size + 8 : 18);
  const on = (a: { lo: number; hi: number }) => (v: number) => {
    const t = Math.min(1, Math.max(0, (v - a.lo) / (a.hi - a.lo)));
    return horizontal ? px + t * pw : py + ph - t * ph;
  };
  const val = on(ax);
  const val2 = ax2 ? on(ax2) : val;
  const valOf = (i: number) => (second.includes(i) ? val2 : val);

  const grid = c.cuadricula !== false;
  ax.ticks.forEach((t, i) => {
    const p = val(t);
    if (horizontal) {
      if (grid) items.push({ k: "line", x1: f(p), y1: f(py), x2: f(p), y2: f(py + ph), stroke: GRID, w: 0.8 });
      text(p, py + ph + size + 4, tickLabels[i], { anchor: "middle" });
    } else {
      if (grid) items.push({ k: "line", x1: f(px), y1: f(p), x2: f(px + pw), y2: f(p), stroke: GRID, w: 0.8 });
      text(px - 8, p + size * 0.35, tickLabels[i], { anchor: "end" });
    }
  });
  ax2?.ticks.forEach((t, i) => text(px + pw + 8, val2(t) + size * 0.35, tick2[i], { anchor: "start" }));
  if (c.ejeY) text(horizontal ? px : area.x + 4, area.y + 4 + size, c.ejeY, { size: size - 1 });
  if (ax2 && c.ejeY2) text(area.x + area.w - 4, area.y + 4 + size, c.ejeY2, { size: size - 1, anchor: "end" });
  if (c.ejeX) text(px + pw / 2, area.y + area.h - 4, c.ejeX, { anchor: "middle", size: size - 1 });

  // ---- dispersión
  if (scatter) {
    const xs = c.series.flatMap((s) => s.x ?? []);
    const [mn, mx] = [Math.min(...xs), Math.max(...xs)];
    const nx = niceTicks(mn > 0 && mn < (mx - mn) * 1.5 ? 0 : mn, mx, width < 420 ? 4 : 7, xs.every(Number.isInteger));
    const places = Math.min(2, Math.max(0, ...nx.ticks.map((t) => (String(t).split(".")[1] ?? "").length)));
    const xAt = (v: number) => px + ((v - nx.lo) / (nx.hi - nx.lo)) * pw;
    for (const t of nx.ticks) {
      if (grid) items.push({ k: "line", x1: f(xAt(t)), y1: f(py), x2: f(xAt(t)), y2: f(py + ph), stroke: GRID, w: 0.8 });
      text(xAt(t), py + ph + size + 6, formatValue(t, "decimal", places, lang), { anchor: "middle" });
    }
    items.push({ k: "line", x1: f(px), y1: f(py + ph), x2: f(px + pw), y2: f(py + ph), stroke: AXIS, w: 1 });
    items.push({ k: "line", x1: f(px), y1: f(py), x2: f(px), y2: f(py + ph), stroke: AXIS, w: 1 });
    c.series.forEach((s, j) =>
      s.valores.forEach((v, i) => {
        if (v === null) return;
        const many = s.valores.length > 200;
        items.push({ k: "circle", cx: f(xAt(s.x![i])), cy: f(val(v)), r: many ? 2.4 : 4, fill: hex(chartColor(c, j, i)), stroke: "#FFFFFF", w: 0.8 });
        if (c.etiquetas && !many) text(xAt(s.x![i]) + 6, val(v) - 5, label(v, c.categorias[i] ?? "", 0), { size: size - 1, fill: INK });
      }),
    );
    return done();
  }

  // ---- categorías
  const n = c.categorias.length;
  const slot = (horizontal ? ph : pw) / n;
  const edge = c.series.every((_, i) => seriesKind(c, i) === "areas") && n > 1;
  const at = (i: number) => (horizontal ? py : px) + (edge ? (pw * i) / (n - 1) : slot * (i + 0.5));
  const stride = horizontal ? Math.max(1, Math.ceil((size + 3) / slot)) : Math.max(1, Math.ceil(Math.min(catWidth + 6, 130) / slot));
  // Rótulos largos en dos líneas antes que cortados.
  const twoLines = (t: string, max: number): string[] => {
    if (measure(t, size) <= max || !t.includes(" ")) return [clip(t, max, size, measure)];
    const words = t.split(" ");
    let k = 1;
    while (k < words.length - 1 && measure(words.slice(0, k + 1).join(" "), size) <= max) k++;
    return [clip(words.slice(0, k).join(" "), max, size, measure), clip(words.slice(k).join(" "), max, size, measure)];
  };
  c.categorias.forEach((cat, i) => {
    if (i % stride) return;
    if (horizontal) text(px - 8, at(i) + size * 0.35, clip(cat, left - 13, size, measure), { anchor: "end", fill: INK });
    else {
      const lines = c.ejeX || stride > 1 ? [clip(cat, slot * stride - 4, size, measure)] : twoLines(cat, slot * stride - 4);
      lines.forEach((t, k) => text(at(i), py + ph + size + (lines.length > 1 ? 1 : 7) + k * (size + 1), t, { anchor: "middle", fill: INK }));
    }
  });

  const zero = val(Math.min(ax.hi, Math.max(ax.lo, 0)));
  const bars = c.series.flatMap((_, i) => (seriesKind(c, i) === "columnas" ? [i] : []));
  const stacked = c.apilada;

  // ---- cascada
  if (c.grafica === "cascada") {
    const [up, down, tot] = waterfallColors(c);
    const bw = Math.max(2, slot - Math.min(slot * 0.28, 22));
    const steps = waterfall(c);
    steps.forEach((b, i) => {
      const [y1, y2] = [val(b.from), val(b.to)];
      const fill = b.total ? tot : b.to >= b.from ? up : down;
      items.push({ k: "rect", x: f(at(i) - bw / 2), y: f(Math.min(y1, y2)), w: f(bw), h: f(Math.max(1, Math.abs(y1 - y2))), fill: hex(fill) });
      if (i < steps.length - 1) items.push({ k: "line", x1: f(at(i) + bw / 2), y1: f(y2), x2: f(at(i + 1) - bw / 2), y2: f(y2), stroke: AXIS, w: 1 });
      const inside = Math.abs(y1 - y2) > size + 4;
      if (c.etiquetas) text(at(i), inside ? (y1 + y2) / 2 + size * 0.35 : Math.min(y1, y2) - 4, label(b.value, c.categorias[i], 0), { anchor: "middle", fill: inside ? ink(fill) : INK, size: size - 1 });
    });
    items.push({ k: "line", x1: f(px), y1: f(zero), x2: f(px + pw), y2: f(zero), stroke: AXIS, w: 1 });
    return done();
  }

  // ---- áreas primero, barras encima y líneas al frente
  const base: number[] = c.categorias.map(() => 0);
  c.series.forEach((s, j) => {
    if (seriesKind(c, j) !== "areas") return;
    const color = hex(chartColor(c, j));
    const pts: Array<[number, number, number]> = [];
    s.valores.forEach((v, i) => {
      if (v === null) return;
      pts.push([at(i), valOf(j)(stacked ? base[i] + v : v), valOf(j)(stacked ? base[i] : 0)]);
    });
    if (pts.length > 1) {
      const up = pts.map((p) => `${f(p[0])} ${f(p[1])}`).join(" L ");
      const down = [...pts].reverse().map((p) => `${f(p[0])} ${f(p[2])}`).join(" L ");
      items.push({ k: "path", d: `M ${up} L ${down} Z`, fill: color, opacity: stacked ? 0.9 : 0.55 });
      items.push({ k: "path", d: `M ${up}`, stroke: color, w: 1.8 });
    }
    if (c.etiquetas) s.valores.forEach((v, i) => v !== null && i % stride === 0 && text(at(i), valOf(j)(stacked ? base[i] + v : v) - 5, label(v, c.categorias[i], 0), { anchor: edge && i === 0 ? "start" : edge && i === n - 1 ? "end" : "middle", fill: INK, size: size - 1 }));
    if (stacked) s.valores.forEach((v, i) => (base[i] += v ?? 0));
  });

  if (bars.length) {
    const k = bars.length;
    const gap = c.grafica === "histograma" ? 1 : Math.min(slot * 0.28, 22) * (k > 1 ? 1.2 : 1.4);
    const groupW = Math.max(1, slot - gap);
    const barW = stacked ? groupW : groupW / k;
    // Con líneas encima, el valor de cada barra va dentro, al pie: arriba chocaría con ellas.
    const lined = c.series.some((_, i) => seriesKind(c, i) === "lineas");
    const sumAt = (i: number) => bars.reduce((t, j) => t + Math.abs(c.series[j].valores[i] ?? 0), 0);
    c.categorias.forEach((_, i) => {
      const start = at(i) - groupW / 2;
      let posAcc = 0;
      let negAcc = 0;
      bars.forEach((j, q) => {
        const v = c.series[j].valores[i];
        if (v === null || v === undefined) return;
        const to = valOf(j);
        let a: number;
        let b: number;
        if (stacked) {
          if (v >= 0) [a, b] = [to(posAcc), to(posAcc + v)];
          else [a, b] = [to(negAcc), to(negAcc + v)];
          if (v >= 0) posAcc += v;
          else negAcc += v;
        } else [a, b] = [second.includes(j) ? to(0) : zero, to(v)];
        const off = start + (stacked ? 0 : barW * q);
        const rect = horizontal ? { x: Math.min(a, b), y: off, w: Math.abs(b - a), h: barW } : { x: off, y: Math.min(a, b), w: barW, h: Math.abs(b - a) };
        const color = chartColor(c, j, i);
        items.push({ k: "rect", x: f(rect.x), y: f(rect.y), w: f(rect.w), h: f(rect.h), fill: hex(color) });
        if (!c.etiquetas) return;
        const t = label(v, c.categorias[i], sumAt(i), second.includes(j));
        const room = measure(t, size - 1);
        if (stacked || lined) {
          if (lined && !stacked) {
            if (rect.h > size + 4 && room <= rect.w) text(rect.x + rect.w / 2, rect.y + rect.h - 5, t, { anchor: "middle", fill: ink(color), size: size - 1 });
          } else if (horizontal ? rect.w > room + 4 && rect.h >= size : rect.h > size + 3 && rect.w > room) text(rect.x + rect.w / 2, rect.y + rect.h / 2 + size * 0.35, t, { anchor: "middle", fill: ink(color), size: size - 1, bold: true });
        } else if (horizontal) {
          if (rect.h >= size - 2) text(v >= 0 ? rect.x + rect.w + 4 : rect.x - 4, rect.y + rect.h / 2 + size * 0.35, t, { anchor: v >= 0 ? "start" : "end", fill: INK, size: size - 1 });
        } else if (room <= Math.max(barW + gap / k, 12) + 2) text(rect.x + rect.w / 2, v >= 0 ? rect.y - 4 : rect.y + rect.h + size, t, { anchor: "middle", fill: INK, size: size - 1 });
      });
    });
  }
  if (horizontal) items.push({ k: "line", x1: f(zero), y1: f(py), x2: f(zero), y2: f(py + ph), stroke: AXIS, w: 1 });
  else items.push({ k: "line", x1: f(px), y1: f(zero), x2: f(px + pw), y2: f(zero), stroke: AXIS, w: 1 });

  c.series.forEach((s, j) => {
    if (seriesKind(c, j) !== "lineas") return;
    const color = hex(chartColor(c, j));
    const to = valOf(j);
    // Un dato que falta corta la línea: no se une por encima del hueco.
    let run: string[] = [];
    const flush = () => {
      if (run.length > 1) items.push({ k: "path", d: `M ${run.join(" L ")}`, stroke: color, w: 2.4 });
      run = [];
    };
    s.valores.forEach((v, i) => (v === null ? flush() : run.push(`${f(at(i))} ${f(to(v))}`)));
    flush();
    if (n <= 60) s.valores.forEach((v, i) => v !== null && items.push({ k: "circle", cx: f(at(i)), cy: f(to(v)), r: 3.4, fill: color, stroke: "#FFFFFF", w: 1.2 }));
    if (c.etiquetas) s.valores.forEach((v, i) => v !== null && i % stride === 0 && text(at(i), to(v) - 8, label(v, c.categorias[i], 0, second.includes(j)), { anchor: "middle", fill: INK, size: size - 1 }));
  });
  return done();
}

const CM = 72 / 2.54;
/** Ancho y alto de una gráfica en puntos: lo pedido si cabe en `room`, o lo que se lee bien según su tipo. */
export function chartSize(c: ChartIR, room: number, o: { max?: number; maxH?: number; scale?: number } = {}): { w: number; h: number } {
  const w = Math.min(room, c.ancho ? c.ancho * CM : (o.max ?? room));
  const bars = c.apilada || c.series.length === 1 ? 20 : 14 * c.series.length;
  const natural = isRound(c.grafica) ? Math.min(266, w * 0.57) : c.grafica === "barras" ? Math.min(420, Math.max(w * 0.5, 70 + c.categorias.length * bars)) : w * 0.54;
  return { w, h: Math.min(c.alto ? c.alto * CM : natural * (o.scale ?? 1) ** 1.4, o.maxH ?? Infinity) };
}

/** SVG de una gráfica (para pruebas y para quien necesite la imagen): texto escapado, sin scripts ni estilos en línea. */
export function sceneToSvg(scene: Scene, title?: string): string {
  const e = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const body = scene.items
    .map((p) => {
      if (p.k === "rect") return `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="${p.fill}"${p.opacity ? ` fill-opacity="${p.opacity}"` : ""}/>`;
      if (p.k === "line") return `<line x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="${p.stroke}" stroke-width="${p.w}"/>`;
      if (p.k === "path") return `<path d="${p.d}" fill="${p.fill ?? "none"}"${p.opacity ? ` fill-opacity="${p.opacity}"` : ""}${p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.w ?? 1}" stroke-linejoin="round"${p.dash ? ` stroke-dasharray="${p.dash.join(" ")}"` : ""}` : ""}/>`;
      if (p.k === "circle") return `<circle cx="${p.cx}" cy="${p.cy}" r="${p.r}" fill="${p.fill}"${p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.w ?? 1}"` : ""}/>`;
      return `<text x="${p.x}" y="${p.y}" font-size="${p.size}" text-anchor="${p.anchor}" fill="${p.fill}"${p.bold ? ' font-weight="700"' : ""}>${e(p.text)}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}" font-family="Helvetica, Arial, sans-serif" role="img"${title ? ` aria-label="${e(title)}"` : ""}>${body}</svg>`;
}
