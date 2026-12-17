/**
 * Diapositivas: de lo que dice cada una a dónde va cada cosa, con su tamaño de letra ya elegido para que nada se salga. PowerPoint,
 * el PDF y la vista dibujan este mismo resultado. Medidas en puntos sobre una lámina 16:9 de 960 × 540.
 * No depende de nada del servidor ni del navegador.
 */
import { contrast, inkOn, mix, readable } from "./colors.js";
import { diagramLetter, fitDiagram, type DiagramIR } from "./diagram/index.js";
import { CROPS, DOC_TEXT, formatValue, parseInline, plain, type ChartIR, type DocIR, type ImageIR, type Lang, type Run, type SlideIR, type TableIR, type Theme } from "./documents.js";
import { textWidth, wrapText } from "./metrics.js";
import { columnShares } from "./tables.js";

export const SLIDE = { w: 960, h: 540, margin: 48, foot: 506 } as const;

export type Box = { x: number; y: number; w: number; h: number };
export type Para = { runs: Run[]; size: number; color: string; bold?: boolean; italic?: boolean; align?: "left" | "center" | "right"; /** Viñeta o número, con su color. */ bullet?: string; bulletColor?: string; /** Espacio antes. */ gap?: number };
export type SlideEl =
  | ({ k: "text"; name: string; /** Marcador de título de verdad. */ title?: boolean; paras: Para[]; anchor?: "t" | "ctr" | "b"; footer?: boolean } & Box)
  | ({ k: "box"; name: string; fill: string; radius?: number } & Box)
  | ({ k: "image"; image: ImageIR; round?: boolean } & Box)
  | ({ k: "table"; table: TableIR; size: number; widths: number[]; heights: number[] } & Box)
  | ({ k: "chart"; chart: ChartIR } & Box)
  | ({ k: "diagram"; diagram: DiagramIR } & Box);
export type LaidSlide = { bg: string; els: SlideEl[]; notes?: string; /** Lo que no quedó bien y cómo arreglarlo. */ issues: string[] };

const LEAD = 1.2;
/** Cuánto crece la letra de una gráfica frente a la de una página: se mira desde lejos. */
export const CHART_SCALE = 1.6;
const INDENT = 20;

/** Alto de unos párrafos a un ancho. La medida es la de Helvetica, más ancha que la letra de Office: lo que cabe aquí, cabe allá. */
export function parasHeight(paras: Para[], w: number): number {
  return paras.reduce((h, p, i) => h + (i ? (p.gap ?? 0) : 0) + wrapText(p.runs.map((r) => r.t).join(""), p.size, w - (p.bullet ? INDENT * (p.size / 18) : 0), p.bold).length * p.size * LEAD, 0);
}

/** La letra más grande de la lista con la que los párrafos caben; si ni la menor cabe, se avisa. */
function fit(make: (size: number) => Para[], w: number, h: number, sizes: number[]): { paras: Para[]; h: number; over: boolean; size: number } {
  for (const size of sizes) {
    const paras = make(size);
    const height = parasHeight(paras, w);
    if (height <= h) return { paras, h: height, over: false, size };
  }
  const size = sizes[sizes.length - 1];
  const paras = make(size);
  return { paras, h: parasHeight(paras, w), over: true, size };
}

type Ctx = { d: DocIR; theme: Theme; lang: Lang; n: number; els: SlideEl[]; issues: string[] };
const text = (c: Ctx, name: string, box: Box, paras: Para[], o: { title?: boolean; anchor?: "t" | "ctr" | "b"; footer?: boolean } = {}) => c.els.push({ k: "text", name, ...box, paras, ...o });
const one = (t: string, size: number, color: string, more: Partial<Para> = {}): Para => ({ runs: parseInline(t), size, color, ...more });
const bullets = (c: Ctx, items: string[], size: number, color = c.theme.ink): Para[] => items.map((t) => one(t, size, color, { bullet: "•", bulletColor: c.theme.accent, gap: size * 0.55 }));

const TEXT_SIZES = [28, 26, 24, 22, 20, 18, 16, 15, 14];

/** Con espacio de sobra, los párrafos respiran en vez de quedar apretados arriba. */
function spread(paras: Para[], used: number, room: number): Para[] {
  const extra = paras.length > 1 ? Math.min(paras[0].size * 0.6, ((room - used) * 0.6) / (paras.length - 1)) : 0;
  return extra > 1 ? paras.map((p) => (p.gap ? { ...p, gap: p.gap + extra } : p)) : paras;
}

function points(c: Ctx, items: string[], box: Box, max = 22) {
  if (!items.length) return;
  const sizes = TEXT_SIZES.filter((s) => s <= max);
  const f = fit((s) => bullets(c, items, s), box.w, box.h, sizes);
  if (f.over) c.issues.push("tiene más texto del que cabe: repártelo en dos láminas o resúmelo");
  else if (f.size < 16) c.issues.push(`tiene tanto texto que la letra queda en ${f.size} pt: resúmelo o repártelo en dos láminas`);
  text(c, "Puntos", box, spread(f.paras, f.h, box.h));
}

/** Título arriba y, si lo hay, su subtítulo. Devuelve dónde empieza lo demás. */
function heading(c: Ctx, s: SlideIR): number {
  const { margin, w } = SLIDE;
  const f = fit((size) => [one(s.titulo, size, c.theme.title, { bold: true })], w - margin * 2, 76, [30, 28, 26, 24]);
  if (f.over) c.issues.push("el título es muy largo: una idea corta se lee mejor");
  text(c, "Título", { x: margin, y: 32, w: w - margin * 2, h: f.h + 2 }, f.paras, { title: true });
  let y = 32 + f.h + 4;
  if (s.subtitulo) {
    const sub = fit((size) => [one(s.subtitulo!, size, c.theme.muted)], w - margin * 2, 42, [16, 15, 14]);
    text(c, "Subtítulo", { x: margin, y, w: w - margin * 2, h: sub.h + 2 }, sub.paras);
    y += sub.h + 2;
  }
  return y + 18;
}

function footer(c: Ctx) {
  const { margin, w, foot } = SLIDE;
  const name = plain(c.d.titulo);
  text(c, "Pie", { x: margin, y: foot + 6, w: 640, h: 16 }, [one(name.length > 90 ? `${name.slice(0, 89)}…` : name, 10, c.theme.muted)], { footer: true, anchor: "ctr" });
  text(c, "Número", { x: w - margin - 80, y: foot + 6, w: 80, h: 16 }, [one(String(c.n), 10, c.theme.muted, { align: "right" })], { footer: true, anchor: "ctr" });
}

/** Una tabla en su caja: la letra más grande con la que caben todas sus filas, sin partir palabras. */
function table(c: Ctx, t: TableIR, box: Box) {
  const w = Math.min(box.w, Math.max(380, t.columnas.length * 190));
  const widths = columnShares(t, c.lang, w).map((x) => x * w);
  let best: { size: number; heights: number[] } | null = null;
  for (const size of [20, 18, 16, 15, 14, 13, 12, 11, 10]) {
    const rowH = (cells: string[], bold: boolean) => Math.max(...cells.map((x, j) => wrapText(plain(x), size, widths[j] - 14, bold).length)) * size * LEAD + size * 0.75;
    const heights = [rowH(t.columnas.map((x) => x.titulo), true), ...t.filas.map((r, i) => rowH(t.columnas.map((x, j) => formatValue(r[j] ?? null, x.formato, x.decimales, c.lang)), t.totales && i === t.filas.length - 1))];
    best = { size, heights };
    if (heights.reduce((a, b) => a + b, 0) <= box.h) break;
  }
  const total = best!.heights.reduce((a, b) => a + b, 0);
  if (total > box.h + 1) c.issues.push(`la tabla no cabe (${t.filas.length} filas): repártela en dos láminas o deja lo principal`);
  // Una tabla chica crece hasta llenarse mejor, sin pasar de renglones cómodos.
  const grow = Math.min(1.5, Math.max(1, box.h / total));
  const heights = best!.heights.map((h) => h * grow);
  c.els.push({ k: "table", table: t, size: best!.size, widths, heights, x: box.x, y: box.y, w, h: heights.reduce((a, b) => a + b, 0) });
}

/** La tabla, gráfica, diagrama o imagen de una lámina, centrada en su caja, con su fuente o su pie debajo. */
function visual(c: Ctx, s: SlideIR, area: Box) {
  const note = s.tabla?.fuente ?? s.grafica?.fuente ?? s.diagrama?.fuente;
  const caption = s.imagen?.pie;
  const box = note || caption ? { ...area, h: area.h - 20 } : area;
  let bottom = box.y + box.h;
  if (s.tabla) {
    table(c, s.tabla, box);
    const el = c.els[c.els.length - 1];
    bottom = Math.min(bottom, el.y + el.h);
  } else if (s.grafica) {
    const w = s.grafica.ancho ? Math.min(box.w, (s.grafica.ancho * 72) / 2.54) : box.w;
    const h = s.grafica.alto ? Math.min(box.h, (s.grafica.alto * 72) / 2.54) : box.h;
    c.els.push({ k: "chart", chart: s.grafica, x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h });
  } else if (s.diagrama) {
    const f = fitDiagram(s.diagrama, { w: box.w, h: box.h }, { theme: c.theme, lang: c.lang, grow: 1.9 });
    const pt = diagramLetter(f);
    if (pt < 8) c.issues.push(`el diagrama queda con la letra muy chica (${Math.round(pt)} pt): divídelo en dos láminas`);
    c.els.push({ k: "diagram", diagram: s.diagrama, x: box.x + (box.w - f.w) / 2, y: box.y + (box.h - f.h) / 2, w: f.w, h: f.h });
    bottom = box.y + (box.h + f.h) / 2 + 6;
  } else if (s.imagen) {
    const i = s.imagen;
    const ratio = i.recorte ? CROPS[i.recorte] : i.ancho && i.alto ? i.ancho / i.alto : i.px.w / i.px.h;
    const want = i.ancho ? (i.ancho * 72) / 2.54 : i.alto ? ((i.alto * 72) / 2.54) * ratio : Infinity;
    const w = Math.min(box.w, box.h * ratio, want);
    const at = { w, h: w / ratio };
    c.els.push({ k: "image", image: i, round: i.recorte === "circulo", x: box.x + (box.w - at.w) / 2, y: box.y + (box.h - at.h) / 2, ...at });
    bottom = box.y + (box.h + at.h) / 2;
  }
  if (note) text(c, "Fuente", { x: area.x, y: bottom + 5, w: area.w, h: 14 }, [one(`${DOC_TEXT[c.lang].source}: ${note}`, 10, c.theme.muted, { italic: true })]);
  if (caption) text(c, "Pie de imagen", { x: area.x, y: bottom + 5, w: area.w, h: 16 }, [one(caption, 11, c.theme.muted, { italic: true, align: "center" })]);
}

const hasVisual = (s: SlideIR) => Boolean(s.tabla || s.grafica || s.diagrama || s.imagen);

/** Fondo de color con el título grande: portada, sección y cierre. */
function poster(c: Ctx, s: SlideIR, kind: "portada" | "seccion" | "cierre"): string {
  const { theme, d } = c;
  const { w, h } = SLIDE;
  const soft = mix(theme.headInk, theme.head, 0.22);
  const picture = s.imagen;
  const room = picture ? 470 : 800;
  if (picture) c.els.push({ k: "image", image: { ...picture, recorte: undefined }, x: w - 400, y: 0, w: 400, h });
  const title = fit((size) => [one(s.titulo, size, theme.headInk, { bold: true })], room, 190, kind === "portada" ? [46, 42, 38, 34, 30] : [40, 36, 32, 28]);
  if (title.over) c.issues.push("el título es muy largo para la lámina: acórtalo");
  const sub = s.subtitulo ? fit((size) => [one(s.subtitulo!, size, soft)], room, 84, [22, 20, 18, 16]) : null;
  const extra = kind === "cierre" && s.puntos.length ? fit((size) => s.puntos.map((t) => one(t, size, theme.headInk, { gap: 8 })), room, 130, [24, 22, 20, 18, 16, 14]) : null;
  const total = title.h + (sub ? sub.h + 14 : 0) + (extra ? extra.h + 26 : 0);
  let y = Math.max(96, (h - total) / 2 - (kind === "portada" ? 14 : 0));
  // Una franja corta del color de las gráficas ancla la vista al título.
  c.els.push({ k: "box", name: "Acento", fill: theme.series.find((x) => contrast(x, theme.head) >= 1.8) ?? soft, x: 64, y: y - 24, w: 56, h: 5 });
  text(c, "Título", { x: 64, y, w: room, h: title.h + 2 }, title.paras, { title: true });
  y += title.h + 14;
  if (sub) text(c, "Subtítulo", { x: 64, y, w: room, h: sub.h + 2 }, sub.paras);
  if (extra) text(c, "Contacto", { x: 64, y: y + (sub ? sub.h + 12 : 12), w: room, h: extra.h + 2 }, extra.paras);
  if (kind === "portada" && d.autoria) text(c, "Autor", { x: 64, y: 458, w: room, h: 42 }, [one(`${DOC_TEXT[c.lang].by} ${d.autor}`, 15, theme.headInk), one(formatValue(d.fecha, "fecha", 0, c.lang), 13, soft, { gap: 3 })]);
  return theme.head;
}

/** Columnas con su encabezado; en una comparación, cada una es una tarjeta de su color. */
function columns(c: Ctx, s: SlideIR, area: Box, cards: boolean) {
  const top = area.y;
  const cols = s.columnas ?? [];
  const gap = cards ? 22 : 36;
  const cw = (area.w - gap * (cols.length - 1)) / cols.length;
  const h = area.h - 4;
  const pad = cards ? 16 : 0;
  const head = cards ? 40 : cols.some((x) => x.titulo) ? 32 : 0;
  // La misma letra en todas: columnas con letras distintas se ven como un error.
  const body = (x: NonNullable<SlideIR["columnas"]>[number], size: number): Para[] => [...(x.texto ? [one(x.texto, size, c.theme.ink)] : []), ...bullets(c, x.puntos ?? [], size)];
  const room = h - head - pad * 2;
  const size = TEXT_SIZES.filter((z) => z <= 26).find((z) => cols.every((x) => parasHeight(body(x, z), cw - pad * 2) <= room)) ?? 14;
  const tallest = Math.max(...cols.map((x) => parasHeight(body(x, size), cw - pad * 2)));
  if (tallest > room + 1) c.issues.push("las columnas tienen más texto del que cabe: resúmelas");
  const filled = cols.map((x) => {
    const paras = body(x, size);
    return cards ? spread(paras, tallest, Math.max(tallest, h * 0.7 - head - pad * 2)) : spread(paras, tallest, room);
  });
  const card = cards ? Math.min(h, head + pad * 2 + Math.max(...filled.map((p) => parasHeight(p, cw - pad * 2)), 130)) : h;
  cols.forEach((x, i) => {
    const left = area.x + i * (cw + gap);
    const color = x.color ?? c.theme.series[i % c.theme.series.length];
    if (cards) {
      c.els.push({ k: "box", name: "Tarjeta", fill: mix(color, c.theme.paper, 0.9), x: left, y: top, w: cw, h: card });
      c.els.push({ k: "box", name: "Encabezado", fill: color, x: left, y: top, w: cw, h: head });
      text(c, "Encabezado", { x: left + pad, y: top, w: cw - pad * 2, h: head }, [one(x.titulo ?? "", 20, inkOn(color), { bold: true })], { anchor: "ctr" });
    } else if (x.titulo) text(c, "Encabezado", { x: left, y: top, w: cw, h: 26 }, [one(x.titulo, 20, c.theme.accent, { bold: true })]);
    const paras = filled[i];
    if (paras.length) text(c, "Columna", { x: left + pad, y: top + head + pad, w: cw - pad * 2, h: Math.max(20, card - head - pad * 2) }, paras);
  });
}

/** Cifras que se ven desde el fondo de la sala, cada una con lo que significa. */
function figures(c: Ctx, s: SlideIR, area: Box) {
  const { x: margin, y: top } = area;
  const list = s.cifras ?? [];
  const h = area.h - 4;
  if (list.length === 1) {
    const [x] = list;
    const size = [120, 104, 88, 72, 60].find((z) => textWidth(x.valor, z, true) <= area.w) ?? 48;
    const label = fit((z) => [one(x.texto, z, c.theme.ink), ...(x.nota ? [one(x.nota, z - 6, c.theme.muted, { gap: 8 })] : [])], Math.min(720, area.w), 120, [26, 24, 22, 20]);
    const y = top + Math.max(0, (h - size * LEAD - label.h - 10) / 2) - 10;
    text(c, "Cifra", { x: margin, y, w: area.w, h: size * LEAD }, [one(x.valor, size, x.color ? readable(x.color) : c.theme.accent, { bold: true })]);
    text(c, "Significado", { x: margin + 4, y: y + size * LEAD + 8, w: Math.min(720, area.w), h: label.h + 4 }, label.paras);
    return;
  }
  const per = list.length <= 4 ? list.length : Math.ceil(list.length / 2);
  const rows = Math.ceil(list.length / per);
  const gap = 20;
  const cw = (area.w - gap * (per - 1)) / per;
  const most = Math.min(rows > 1 ? 180 : 250, (h - gap * (rows - 1)) / rows);
  const size = [56, 50, 44, 38, 32, 28].find((z) => list.every((x) => textWidth(x.valor, z, true) <= cw - 36)) ?? 24;
  const label = (x: (typeof list)[number], z: number): Para[] => [one(x.texto, z, c.theme.ink), ...(x.nota ? [one(x.nota, z - 4, c.theme.muted, { gap: 4 })] : [])];
  const tall = (z: number) => Math.max(...list.map((x) => parasHeight(label(x, z), cw - 36)));
  const fixed = size * LEAD + 40;
  const z = [20, 18, 17, 16, 15, 14, 13].find((k) => tall(k) <= most - fixed) ?? 13;
  // La tarjeta mide lo que ocupa su texto: todas igual, sin un hueco abajo.
  const ch = Math.min(most, fixed + tall(z) + 6);
  const y0 = top + Math.max(0, (h - ch * rows - gap * (rows - 1)) / 2 - 16);
  list.forEach((x, i) => {
    const [left, y] = [margin + (i % per) * (cw + gap), y0 + Math.floor(i / per) * (ch + gap)];
    const color = x.color ?? c.theme.series[i % c.theme.series.length];
    c.els.push({ k: "box", name: "Tarjeta", fill: mix(color, c.theme.paper, 0.9), x: left, y, w: cw, h: ch });
    c.els.push({ k: "box", name: "Acento", fill: color, x: left, y, w: 5, h: ch });
    const words = label(x, z);
    if (parasHeight(words, cw - 36) > ch - fixed + 4) c.issues.push(`el texto de la cifra «${x.valor}» no cabe: acórtalo`);
    text(c, "Cifra", { x: left + 20, y: y + 14, w: cw - 32, h: size * LEAD }, [one(x.valor, size, readable(color, mix(color, c.theme.paper, 0.9)), { bold: true })]);
    text(c, "Significado", { x: left + 20, y: y + 18 + size * LEAD, w: cw - 36, h: ch - size * LEAD - 26 }, words);
  });
}

function quote(c: Ctx, s: SlideIR): void {
  const { w, h } = SLIDE;
  const f = fit((size) => [one(`«${(s.cita?.texto ?? s.titulo).replace(/^[«"“]|[»"”]$/g, "")}»`, size, c.theme.title, { italic: true })], 720, 280, [34, 30, 28, 26, 24, 22]);
  if (f.over) c.issues.push("la cita es muy larga: deja la frase principal");
  const by = s.cita?.autor;
  const y = (h - f.h - (by ? 44 : 0)) / 2 - 6;
  c.els.push({ k: "box", name: "Acento", fill: c.theme.accent, x: 96, y: y + 4, w: 6, h: f.h + (by ? 40 : 0) });
  text(c, "Cita", { x: 124, y, w: w - 240, h: f.h + 4 }, f.paras, { title: true });
  if (by) text(c, "Autor de la cita", { x: 124, y: y + f.h + 16, w: w - 240, h: 24 }, [one(`— ${by}`, 18, c.theme.muted)]);
}

/** Índice de la presentación: números grandes y una línea por tema. */
function agenda(c: Ctx, s: SlideIR, area: Box) {
  const items = s.puntos;
  const cols = items.length > 6 ? 2 : 1;
  const per = Math.ceil(items.length / cols);
  const cw = (area.w - 40 * (cols - 1)) / cols;
  const step = Math.min(76, area.h / per);
  const size = [26, 24, 22, 20, 18, 16, 14].find((z) => items.every((t) => wrapText(plain(t), z, cw - 60).length * z * LEAD <= step - 8)) ?? 14;
  items.forEach((t, i) => {
    const [x, y] = [area.x + Math.floor(i / per) * (cw + 40), area.y + (i % per) * step];
    text(c, "Número", { x, y, w: 48, h: step - 8 }, [one(String(i + 1), size + 6, c.theme.accent, { bold: true })], { anchor: "ctr" });
    text(c, "Tema", { x: x + 54, y, w: cw - 54, h: step - 8 }, [one(t, size, c.theme.ink)], { anchor: "ctr" });
  });
}

/** Lo que va debajo del título, en la caja que se le dé: la de Linky o la de la plantilla de la persona. */
function body(c: Ctx, s: SlideIR, room: Box) {
  // La conclusión va abajo, en su recuadro: es lo que la gente debe llevarse.
  let bottom = room.y + room.h;
  if (s.conclusion) {
    const f = fit((size) => [one(s.conclusion!, size, c.theme.ink, { bold: true })], room.w - 36, 60, [18, 16, 15, 14]);
    const bh = f.h + 18;
    bottom -= bh;
    c.els.push({ k: "box", name: "Recuadro", fill: c.theme.callout, x: room.x, y: bottom, w: room.w, h: bh });
    c.els.push({ k: "box", name: "Acento", fill: c.theme.accent, x: room.x, y: bottom, w: 5, h: bh });
    text(c, "Conclusión", { x: room.x + 20, y: bottom, w: room.w - 36, h: bh }, f.paras, { anchor: "ctr" });
    bottom -= 14;
  }
  const area: Box = { ...room, h: bottom - room.y };
  if (s.diseno === "agenda") agenda(c, s, area);
  else if (s.cifras?.length) figures(c, s, area);
  else if (s.columnas?.length) columns(c, s, area, s.diseno === "comparacion");
  else if (!hasVisual(s)) points(c, s.puntos, area, s.puntos.length <= 3 ? 28 : 26);
  else if (!s.puntos.length) visual(c, s, area);
  else {
    const tw = Math.min(330, area.w * 0.4);
    const left = s.imagen?.alinear === "izquierda";
    points(c, s.puntos, { ...area, x: left ? area.x + area.w - tw : area.x, w: tw }, 24);
    visual(c, s, { ...area, x: left ? area.x : area.x + tw + 30, w: area.w - tw - 30 });
  }
}

/** Solo el contenido de una lámina, para pegarlo en una presentación que ya tiene su diseño. */
export function layoutBody(s: SlideIR, d: DocIR, room: Box): { els: SlideEl[]; issues: string[] } {
  const c: Ctx = { d, theme: d.tema, lang: d.idioma, n: 1, els: [], issues: [] };
  if (s.cita) {
    const f = fit((size) => [one(`«${s.cita!.texto}»`, size, c.theme.ink, { italic: true })], room.w - 40, room.h - 50, [32, 28, 26, 24, 22, 20]);
    text(c, "Cita", { x: room.x + 24, y: room.y + 8, w: room.w - 40, h: f.h + 4 }, f.paras);
    c.els.push({ k: "box", name: "Acento", fill: c.theme.accent, x: room.x, y: room.y + 10, w: 6, h: f.h });
    if (s.cita.autor) text(c, "Autor de la cita", { x: room.x + 24, y: room.y + f.h + 20, w: room.w - 40, h: 24 }, [one(`— ${s.cita.autor}`, 18, c.theme.muted)]);
  } else body(c, s, room);
  return { els: c.els, issues: c.issues };
}

export function layoutSlide(s: SlideIR, d: DocIR, index: number): LaidSlide {
  const c: Ctx = { d, theme: d.tema, lang: d.idioma, n: index + 1, els: [], issues: [] };
  const { margin, w, h, foot } = SLIDE;
  const done = (bg: string): LaidSlide => ({ bg, els: c.els, issues: c.issues, ...(s.notas ? { notes: s.notas } : {}) });
  if (s.diseno === "portada" || s.diseno === "seccion" || s.diseno === "cierre") return done(poster(c, s, s.diseno));
  if (s.diseno === "cita") {
    quote(c, s);
    footer(c);
    return done(c.theme.paper);
  }
  if (s.diseno === "imagen" && s.imagen) {
    // La imagen llena la lámina y el título va sobre una franja, donde se lee pase lo que pase en la foto.
    c.els.push({ k: "image", image: { ...s.imagen, recorte: undefined }, x: 0, y: 0, w, h });
    const f = fit((size) => [one(s.titulo, size, c.theme.headInk, { bold: true }), ...(s.subtitulo ? [one(s.subtitulo, size * 0.6, mix(c.theme.headInk, c.theme.head, 0.18), { gap: 4 })] : [])], w - margin * 2, 110, [32, 28, 24, 22]);
    const band = f.h + 36;
    c.els.push({ k: "box", name: "Franja", fill: c.theme.head, x: 0, y: h - band, w, h: band });
    text(c, "Título", { x: margin, y: h - band, w: w - margin * 2, h: band }, f.paras, { title: true, anchor: "ctr" });
    return done(c.theme.paper);
  }
  const top = heading(c, s);
  body(c, s, { x: margin, y: top, w: w - margin * 2, h: foot - 8 - top });
  footer(c);
  return done(c.theme.paper);
}

/** Qué revisar de una presentación antes de darla por buena: lo que no cabe, lámina por lámina. */
export const slideIssues = (d: DocIR): string[] => d.diapositivas.flatMap((s, i) => layoutSlide(s, d, i).issues.map((x) => `Diapositiva ${i + 1}: ${x}.`));
