/** Una gráfica, una tabla o un diagrama como imagen suelta (PNG o SVG), con su título y su fuente. */
import { chartScene, chartSize, sceneToSvg, type Prim, type Scene } from "../../shared/chartScene.js";
import { fitDiagram } from "../../shared/diagram/index.js";
import { diagramScene } from "../../shared/diagram/scene.js";
import { DOC_TEXT, formatValue, plain, type BlockIR, type DocIR, type Lang, type TableIR, type Theme } from "../../shared/documents.js";
import { textWidth, wrapText } from "../../shared/metrics.js";
import { scenePng } from "./raster.js";

type Figure = { name: string; scene: Scene };
const hex = (c: string) => `#${c}`;

/** Corre una escena dentro de otra. */
function shift(items: Prim[], dx: number, dy: number): Prim[] {
  const path = (d: string) =>
    d.replace(/([MLCQA])([^MLCQAZ]*)/g, (_, c: string, rest: string) => {
      const n = (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
      const out = c === "A" ? [...n.slice(0, 5), n[5] + dx, n[6] + dy] : n.map((v, i) => v + (i % 2 ? dy : dx));
      return `${c} ${out.map((v) => Math.round(v * 100) / 100).join(" ")} `;
    });
  return items.map((p) => (p.k === "line" ? { ...p, x1: p.x1 + dx, x2: p.x2 + dx, y1: p.y1 + dy, y2: p.y2 + dy } : p.k === "circle" ? { ...p, cx: p.cx + dx, cy: p.cy + dy } : p.k === "path" ? { ...p, d: path(p.d) } : { ...p, x: p.x + dx, y: p.y + dy }));
}

/** Una tabla dibujada: columnas a la medida de su texto y renglones que se parten si una celda es larga. */
function tableScene(t: TableIR, theme: Theme, lang: Lang): Scene {
  const size = 10.5;
  const lead = size * 1.35;
  const pad = 9;
  const text = t.filas.map((r) => t.columnas.map((c, j) => plain(formatValue(r[j] ?? null, c.formato, c.decimales, lang))));
  const widths = t.columnas.map((c, j) => Math.min(210, Math.max(40, textWidth(c.titulo, size, true), ...text.slice(0, 400).map((r) => textWidth(r[j], size)))) + pad * 2);
  const items: Prim[] = [];
  let y = 0;
  const total = widths.reduce((a, b) => a + b, 0);
  const row = (cells: string[], o: { fill?: string; ink: string; bold?: boolean; line?: string }) => {
    const lines = cells.map((c, j) => wrapText(c, size, widths[j] - pad * 2, o.bold));
    const h = Math.max(...lines.map((l) => l.length)) * lead + 10;
    if (o.fill) items.push({ k: "rect", x: 0, y, w: total, h, fill: hex(o.fill) });
    let x = 0;
    lines.forEach((l, j) => {
      const a = t.columnas[j].alinear;
      l.forEach((s, i) => items.push({ k: "text", x: a === "derecha" ? x + widths[j] - pad : a === "centro" ? x + widths[j] / 2 : x + pad, y: y + 5 + i * lead + size * 1.02, text: s, size, anchor: a === "derecha" ? "end" : a === "centro" ? "middle" : "start", fill: hex(o.ink), ...(o.bold ? { bold: true } : {}) }));
      x += widths[j];
    });
    y += h;
    items.push({ k: "line", x1: 0, y1: y, x2: total, y2: y, stroke: hex(o.line ?? theme.lineSoft), w: o.line ? 1.2 : 0.8 });
  };
  row(t.columnas.map((c) => c.titulo), { fill: theme.head, ink: theme.headInk, bold: true });
  text.forEach((r, i) => {
    const sum = t.totales && i === text.length - 1;
    row(r, { fill: sum || i % 2 ? theme.zebra : undefined, ink: theme.ink, bold: sum, line: i === text.length - 1 ? theme.head : undefined });
  });
  return { width: total, height: y, items };
}

/** La figura con aire alrededor, su título arriba y su fuente abajo. */
export function framed(scene: Scene, theme: Theme, lang: Lang, title?: string, source?: string): Scene {
  const pad = 16;
  const width = Math.max(scene.width, title ? 220 : 0);
  const head = title ? wrapText(plain(title), 14, width, true) : [];
  const foot = source ? wrapText(`${DOC_TEXT[lang].source}: ${source}`, 9, width) : [];
  const top = pad + head.length * 19 + (head.length ? 6 : 0);
  const items: Prim[] = [
    ...head.map((t, i): Prim => ({ k: "text", x: pad, y: pad + 13 + i * 19, text: t, size: 14, anchor: "start", fill: hex(theme.ink), bold: true })),
    ...shift(scene.items, pad + (width - scene.width) / 2, top),
    ...foot.map((t, i): Prim => ({ k: "text", x: pad, y: top + scene.height + 14 + i * 12, text: t, size: 9, anchor: "start", fill: hex(theme.muted) })),
  ];
  return { width: width + pad * 2, height: top + scene.height + (foot.length ? foot.length * 12 + 8 : 0) + pad, items };
}

function figure(b: BlockIR, fallback: string, theme: Theme, lang: Lang): Figure | null {
  if (b.tipo === "diagrama") {
    const { laid } = fitDiagram(b, { w: 900, h: 640 }, { theme, lang, grow: 1 });
    return { name: b.titulo ?? fallback, scene: framed(diagramScene(laid), theme, lang, b.titulo, b.fuente) };
  }
  if (b.tipo === "grafica") {
    const { w, h } = chartSize({ ...b, ancho: b.ancho ?? 19, alto: b.alto ?? (b.ancho ? undefined : 10.5) }, 1200);
    return { name: b.titulo ?? fallback, scene: framed(chartScene(b, w, h, lang), theme, lang, b.titulo, b.fuente) };
  }
  if (b.tipo === "tabla") return { name: b.titulo ?? fallback, scene: framed(tableScene(b, theme, lang), theme, lang, b.titulo, b.fuente) };
  return null;
}

/** Todo lo que se puede sacar como imagen de un documento, en orden. Si hay gráficas o diagramas, las tablas no se repiten. */
export function figuresOf(d: DocIR): Figure[] {
  const blocks: Array<[BlockIR, string]> = [
    ...d.secciones.flatMap((s) => s.bloques.map((b): [BlockIR, string] => [b, s.titulo || d.titulo])),
    ...d.hojas.flatMap((h): Array<[BlockIR, string]> => [
      ...(h.columnas.length && h.filas.length ? [[{ tipo: "tabla", columnas: h.columnas, filas: h.filas.map((r) => r.map((c) => (c !== null && typeof c === "object" ? c.v : c))), totales: h.totales }, h.nombre] as [BlockIR, string]] : []),
      ...h.graficas.map((g): [BlockIR, string] => [{ tipo: "grafica", ...g }, h.nombre]),
      ...(h.dibujos ?? []).map((x): [BlockIR, string] => [x, h.nombre]),
    ]),
    ...d.diapositivas.flatMap((s): Array<[BlockIR, string]> => [...(s.tabla ? [[{ tipo: "tabla", ...s.tabla }, s.titulo] as [BlockIR, string]] : []), ...(s.grafica ? [[{ tipo: "grafica", ...s.grafica }, s.titulo] as [BlockIR, string]] : []), ...(s.diagrama ? [[{ tipo: "diagrama", ...s.diagrama }, s.titulo] as [BlockIR, string]] : [])]),
  ];
  const drawn = blocks.filter(([b]) => b.tipo === "grafica" || b.tipo === "diagrama");
  return (drawn.length ? drawn : blocks).flatMap(([b, name]) => figure(b, name, d.tema, d.idioma) ?? []);
}

export const figureSvg = (f: Figure) => Buffer.from(sceneToSvg(f.scene, f.name).replace(/(<svg [^>]*>)/, `$1<rect width="100%" height="100%" fill="#FFFFFF"/>`), "utf8");
export const figurePng = (f: Figure) => scenePng(f.scene);
