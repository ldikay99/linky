/** Los diagramas que no van por capas: secuencia, línea de tiempo, Gantt, mapa mental y organigrama. Cada uno con su propia forma. */
import { inkOn, mix, readable } from "../colors.js";
import { parseIsoDate, type Lang } from "../documents.js";
import { textWidth, wrapText } from "../metrics.js";
import { FS, finish, measure, nodeShape, tone, type Connector, type DiagramGroup, type DiagramIR, type DiagramNode, type Label, type Laid, type Paint, type Shape, type TextLine } from "./index.js";

const LEAD = 1.28;
const line = (t: string, ink: string, o: Partial<TextLine> = {}): TextLine => ({ t, size: FS, ink, ...o });
const empty = (): Laid => ({ width: 0, height: 0, shapes: [], connectors: [], labels: [] });

/** Participantes arriba, el tiempo hacia abajo y un mensaje por renglón, con las columnas tan separadas como pidan sus textos. */
export function sequence(d: DiagramIR, { theme }: Paint): Laid {
  const out = empty();
  const soft = mix(theme.ink, "FFFFFF", 0.35);
  const at = new Map(d.nodos.map((n, i) => [n.id, i]));
  const sized = d.nodos.map((n) => measure(n, theme.ink, { max: 120, muted: theme.muted }));
  const gap = d.nodos.slice(1).map((_, i) => (sized[i].w + sized[i + 1].w) / 2 + 24);
  const messages = d.enlaces.filter((e) => at.has(e.de) && at.has(e.a)).map((e, i) => ({ e, a: at.get(e.de)!, b: at.get(e.a)!, lines: wrapText(`${i + 1}. ${e.texto ?? ""}`.trim(), FS - 1, 190) }));
  for (const m of messages) {
    const w = Math.max(...m.lines.map((l) => textWidth(l, FS - 1))) + 22;
    const [lo, hi] = [Math.min(m.a, m.b), Math.max(m.a, m.b)];
    if (lo === hi) {
      if (lo < gap.length) gap[lo] = Math.max(gap[lo], w + 34);
      continue;
    }
    const now = gap.slice(lo, hi).reduce((x, y) => x + y, 0);
    if (now < w) for (let i = lo; i < hi; i++) gap[i] += (w - now) / (hi - lo);
  }
  const xs = d.nodos.map((_, i) => gap.slice(0, i).reduce((x, y) => x + y, 0));
  const top = Math.max(...sized.map((s) => s.h));
  let y = top + 26;
  const arrows: Connector[] = [];
  for (const m of messages) {
    const h = m.lines.length * (FS - 1) * LEAD;
    const ink = m.e.color ?? soft;
    if (m.a === m.b) {
      const x = xs[m.a];
      arrows.push({ points: [[x, y + 4], [x + 24, y + 4], [x + 24, y + 22], [x + 2, y + 22]], color: ink, dash: m.e.punteada, end: "flecha" });
      const w = Math.max(...m.lines.map((l) => textWidth(l, FS - 1)));
      out.labels.push({ x: x + 32 + w / 2, y: y + 13, lines: m.lines, size: FS - 1, ink: theme.ink, w, h, plain: true });
      y += Math.max(30, h) + 18;
      continue;
    }
    out.labels.push({ x: (xs[m.a] + xs[m.b]) / 2, y: y + h / 2 - 2, lines: m.lines, size: FS - 1, ink: theme.ink, w: Math.max(...m.lines.map((l) => textWidth(l, FS - 1))), h });
    y += h + 3;
    const s = Math.sign(xs[m.b] - xs[m.a]);
    arrows.push({ points: [[xs[m.a], y], [xs[m.b] - s, y]], color: ink, dash: m.e.punteada, end: m.e.sinFlecha ? "nada" : "flecha" });
    y += 18;
  }
  d.nodos.forEach((n, i) => {
    out.connectors.push({ points: [[xs[i], top], [xs[i], y + 4]], color: mix(theme.ink, "FFFFFF", 0.72), dash: true, end: "nada", width: 1 });
    out.shapes.push(nodeShape(n, { x: xs[i] - sized[i].w / 2, y: top - sized[i].h, w: sized[i].w, h: sized[i].h }, sized[i].lines, theme));
  });
  out.connectors.push(...arrows);
  return finish(out);
}

const when = (n: DiagramNode, lang: Lang) => [n.inicio, n.fin !== n.inicio ? n.fin : undefined].filter((x): x is string => !!x).map((x) => niceDate(x, lang)).join(" – ");
export function niceDate(s: string, lang: Lang): string {
  const p = parseIsoDate(s);
  if (!p) return s;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).toLocaleDateString(lang === "es" ? "es-CO" : "en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(/\./g, "").replace(/ de /g, " ");
}

/** Hitos sobre una línea: en horizontal alternan arriba y abajo; en vertical, la fecha a un lado y el hito al otro. */
export function timeline(d: DiagramIR, { theme, lang }: Paint, dir: "abajo" | "derecha"): Laid {
  const out = empty();
  const axis = mix(theme.accent, "FFFFFF", 0.35);
  const cards = d.nodos.map((n, i) => {
    const color = n.color ?? theme.series[i % theme.series.length];
    const max = dir === "derecha" ? 130 : 260;
    const title = wrapText(n.texto, FS, max, true).map((t) => line(t, theme.ink, { bold: true }));
    const sub = n.detalle ? wrapText(n.detalle, FS - 1.5, max).map((t) => line(t, theme.muted, { size: FS - 1.5 })) : [];
    const lines = [...title, ...sub];
    return { n, color, lines, w: Math.max(...lines.map((l) => textWidth(l.t, l.size, l.bold))) + 20, h: lines.reduce((s, l) => s + l.size * LEAD, 0) + 14, date: when(n, lang) };
  });
  const dot = (id: string, x: number, y: number, color: string) => out.shapes.push({ id, kind: "circle", x: x - 6, y: y - 6, w: 12, h: 12, fill: color, stroke: "FFFFFF", lines: [] });
  if (dir === "derecha") {
    // Cada tarjeta comparte lado con la de dos puestos más allá: entre ellas cabe el ancho de las dos.
    const xs: number[] = [];
    cards.forEach((c, i) => {
      const beside = i > 1 ? xs[i - 2] + (cards[i - 2].w + c.w) / 2 + 14 : 0;
      const next = i ? xs[i - 1] + Math.max(44, (textWidth(cards[i - 1].date, FS - 1, true) + textWidth(c.date, FS - 1, true)) / 2 + 12, (cards[i - 1].w + c.w) / 4) : 0;
      xs.push(Math.max(beside, next));
    });
    const [x0, x1] = [xs[0] - 24, xs[xs.length - 1] + 24];
    out.connectors.push({ points: [[x0, 0], [x1, 0]], color: axis, end: "flecha", width: 3 });
    cards.forEach((c, i) => {
      const above = i % 2 === 0;
      const y = above ? -34 - c.h : 34;
      out.connectors.push({ points: [[xs[i], above ? -6 : 6], [xs[i], above ? -34 : 34]], color: mix(c.color, "FFFFFF", 0.4), end: "nada", width: 1.2 });
      out.shapes.push({ id: c.n.id, kind: "round", x: xs[i] - c.w / 2, y, w: c.w, h: c.h, fill: tone(theme, c.color).fill, stroke: readable(c.color, "FFFFFF", 3), lines: c.lines });
      if (c.date) out.labels.push({ x: xs[i], y: above ? 16 : -16, lines: [c.date], size: FS - 1, ink: readable(c.color), w: textWidth(c.date, FS - 1, true) + 4, h: FS * LEAD, plain: true });
      dot(`${c.n.id}:punto`, xs[i], 0, c.color);
    });
    return finish(out);
  }
  const dates = Math.max(0, ...cards.map((c) => textWidth(c.date, FS - 1, true)));
  let y = 0;
  const ys = cards.map((c) => {
    const at = y + c.h / 2;
    y += c.h + 16;
    return at;
  });
  out.connectors.push({ points: [[0, ys[0] - 14], [0, y - 4]], color: axis, end: "nada", width: 3 });
  cards.forEach((c, i) => {
    if (c.date) out.labels.push({ x: -16 - textWidth(c.date, FS - 1, true) / 2, y: ys[i], lines: [c.date], size: FS - 1, ink: readable(c.color), w: dates, h: FS * LEAD, plain: true });
    out.connectors.push({ points: [[6, ys[i]], [22, ys[i]]], color: mix(c.color, "FFFFFF", 0.4), end: "nada", width: 1.2 });
    out.shapes.push({ id: c.n.id, kind: "round", x: 22, y: ys[i] - c.h / 2, w: c.w, h: c.h, fill: tone(theme, c.color).fill, stroke: readable(c.color, "FFFFFF", 3), lines: c.lines, align: "left" });
    dot(`${c.n.id}:punto`, 0, ys[i], c.color);
  });
  return finish(out);
}

const DAY = 86_400_000;
const utc = (s: string) => {
  const p = parseIsoDate(s);
  return p ? Date.UTC(p.y, p.m - 1, p.d) : null;
};

/** Tareas en renglones sobre un calendario: por semanas, meses o trimestres según lo que dure el plan. */
export function gantt(d: DiagramIR, { theme, lang }: Paint): Laid {
  const out = empty();
  const groups: DiagramGroup[] = [...d.grupos, ...d.nodos.flatMap((n) => (n.grupo && !d.grupos.some((g) => g.id === n.grupo) ? [{ id: n.grupo, texto: n.grupo }] : []))].filter((g, i, a) => a.findIndex((x) => x.id === g.id) === i);
  const rows: Array<{ head?: string; n?: DiagramNode; color: string }> = [];
  const colorOf = (g?: string) => {
    const i = groups.findIndex((x) => x.id === g);
    return (i >= 0 ? groups[i].color : undefined) ?? theme.series[Math.max(0, i) % theme.series.length];
  };
  for (const g of groups) rows.push({ head: g.texto, color: colorOf(g.id) }, ...d.nodos.filter((n) => n.grupo === g.id).map((n) => ({ n, color: n.color ?? colorOf(g.id) })));
  rows.push(...d.nodos.filter((n) => !n.grupo).map((n) => ({ n, color: n.color ?? theme.accent })));
  const t0 = Math.min(...d.nodos.map((n) => utc(n.inicio!)!));
  const t1 = Math.max(...d.nodos.map((n) => (utc(n.fin ?? n.inicio!) ?? 0) + DAY));
  const days = (t1 - t0) / DAY;
  const left = Math.min(210, Math.max(...rows.map((r) => textWidth(r.head ?? r.n!.texto, FS, !!r.head) + (r.n && groups.length ? 10 : 0)))) + 14;
  const width = Math.min(640, Math.max(360, days * 14));
  const x = (t: number) => left + ((t - t0) / (t1 - t0)) * width;
  const ROW = 25;
  const HEAD = 26;

  const months = days > 75;
  const ticks: Array<{ t: number; label: string }> = [];
  const c = new Date(t0);
  const locale = lang === "es" ? "es-CO" : "en-US";
  if (months) {
    const step = days > 900 ? 3 : 1;
    for (let k = new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), 1)); k.getTime() < t1; k = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth() + step, 1))) ticks.push({ t: Math.max(t0, k.getTime()), label: k.toLocaleDateString(locale, { month: "short", ...(k.getUTCMonth() === 0 || k.getTime() <= t0 ? { year: "2-digit" } : {}), timeZone: "UTC" }).replace(".", "").replace(" de ", " ") });
  } else {
    const step = days <= 16 ? 1 : 7;
    for (let t = t0; t < t1; t += DAY * step) ticks.push({ t, label: new Date(t).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" }).replace(".", "").replace(" de ", " ") });
  }
  const end = HEAD + rows.length * ROW;
  let free = -Infinity;
  for (const k of ticks) {
    out.connectors.push({ points: [[x(k.t), HEAD - 4], [x(k.t), end]], color: theme.lineSoft, end: "nada", width: 1 });
    const w = textWidth(k.label, FS - 2);
    if (x(k.t) + 3 < free || x(k.t) + w > left + width + 6) continue;
    out.labels.push({ x: x(k.t) + w / 2 + 2, y: 12, lines: [k.label], size: FS - 2, ink: theme.muted, w, h: FS * LEAD, plain: true });
    free = x(k.t) + w + 10;
  }
  out.connectors.push({ points: [[0, HEAD - 2], [left + width, HEAD - 2]], color: theme.line, end: "nada", width: 1 });
  const at = new Map<string, { x0: number; x1: number; y: number }>();
  rows.forEach((r, i) => {
    const y = HEAD + i * ROW;
    const mid = y + ROW / 2;
    if (r.head !== undefined) {
      out.shapes.push({ id: `grupo:${i}`, kind: "plain", x: 0, y, w: left + width, h: ROW, fill: mix(r.color, "FFFFFF", 0.9), lines: [line(r.head, readable(r.color), { bold: true })], align: "left" });
      return;
    }
    const n = r.n!;
    const indent = groups.length ? 10 : 0;
    let text = n.texto.replace(/\s+/g, " ");
    while (textWidth(text, FS) > left - 14 - indent && text.length > 2) text = `${text.slice(0, -2).trimEnd()}…`;
    const w = textWidth(text, FS);
    out.labels.push({ x: indent + 4 + w / 2, y: mid, lines: [text], size: FS, ink: theme.ink, w, h: FS * LEAD, plain: true });
    const [a, b] = [x(utc(n.inicio!)!), x((utc(n.fin ?? n.inicio!) ?? 0) + DAY)];
    if (n.forma === "hito" || !n.fin) {
      out.shapes.push({ id: n.id, kind: "diamond", x: a - 7, y: mid - 7, w: 14, h: 14, fill: r.color, stroke: r.color, lines: [] });
      at.set(n.id, { x0: a - 7, x1: a + 7, y: mid });
      return;
    }
    const done = Math.min(100, Math.max(0, n.avance ?? 0)) / 100;
    out.shapes.push({ id: n.id, kind: "round", x: a, y: mid - 7.5, w: Math.max(4, b - a), h: 15, fill: n.avance === undefined ? r.color : mix(r.color, "FFFFFF", 0.6), stroke: r.color, lines: [] });
    if (done > 0) out.shapes.push({ id: `${n.id}:avance`, kind: "round", x: a, y: mid - 7.5, w: Math.max(4, (b - a) * done), h: 15, fill: r.color, stroke: r.color, lines: [] });
    if (n.avance !== undefined) {
      // El avance va dentro de la barra, en la parte donde cabe y se lee; fuera solo si la barra es muy corta.
      const t = `${Math.round(done * 100)} %`;
      const tw = textWidth(t, FS - 2, true) + 8;
      const filled = (b - a) * done;
      const [cx, ink] = filled >= tw ? [a + filled / 2, inkOn(r.color)] : b - a - filled >= tw ? [a + filled + tw / 2, theme.ink] : [b + tw / 2 + 8, theme.muted];
      out.labels.push({ x: cx, y: mid, lines: [t], size: FS - 2, ink, w: tw, h: FS, plain: true });
    }
    at.set(n.id, { x0: a, x1: b, y: mid });
  });
  for (const e of d.enlaces) {
    const [a, b] = [at.get(e.de), at.get(e.a)];
    if (!a || !b) continue;
    const s = Math.sign(b.y - a.y) || 1;
    const gap = Math.max(a.x1 + 6, Math.min(b.x0 - 8, a.x1 + 6));
    const points: Array<[number, number]> = b.x0 - 8 >= a.x1 + 6 ? [[a.x1, a.y], [gap, a.y], [gap, b.y], [b.x0 - 1, b.y]] : [[a.x1, a.y], [a.x1 + 6, a.y], [a.x1 + 6, b.y - s * ROW * 0.5], [b.x0 - 8, b.y - s * ROW * 0.5], [b.x0 - 8, b.y], [b.x0 - 1, b.y]];
    out.connectors.push({ points, color: mix(theme.ink, "FFFFFF", 0.45), end: "flecha", width: 1 });
  }
  return finish(out);
}

type Tree = { n: DiagramNode; kids: Tree[]; depth: number };
/** El árbol que forman los enlaces: cada nodo cuelga del primero que lo señala. */
function trees(d: DiagramIR): Tree[] {
  const parent = new Map<string, string>();
  const reach = (from: string, to: string): boolean => {
    for (let p: string | undefined = from; p; p = parent.get(p)) if (p === to) return true;
    return false;
  };
  for (const e of d.enlaces) if (!parent.has(e.a) && e.a !== e.de && !reach(e.de, e.a)) parent.set(e.a, e.de);
  const make = (n: DiagramNode, depth: number): Tree => ({ n, depth, kids: d.nodos.filter((k) => parent.get(k.id) === n.id).map((k) => make(k, depth + 1)) });
  return d.nodos.filter((n) => !parent.has(n.id)).map((n) => make(n, 0));
}

/** Jefe arriba y equipo debajo; muchos sin gente a cargo se apilan en columna en vez de estirar el dibujo. */
export function orgchart(d: DiagramIR, { theme }: Paint, dir: "abajo" | "derecha"): Laid {
  const out = empty();
  const down = dir === "abajo";
  const roots = trees(d);
  const all = new Map(d.nodos.map((n) => [n.id, measure(n, theme.ink, { max: 124, min: 100, muted: theme.muted })]));
  const W = Math.max(...[...all.values()].map((s) => s.w));
  const H = Math.max(...[...all.values()].map((s) => s.h));
  const [cross, main] = down ? [W, H] : [H, W];
  const [gapC, gapM] = down ? [18, 40] : [12, 48];
  const color = mix(theme.ink, "FFFFFF", 0.4);
  const place = (n: DiagramNode, c: number, m: number, level: number) => {
    const [x, y] = down ? [c - W / 2, m] : [m, c - H / 2];
    const s = nodeShape(n, { x, y, w: W, h: H }, all.get(n.id)!.lines, theme);
    if (!n.color && level === 0) {
      const t = tone(theme, theme.head, true);
      Object.assign(s, { fill: t.fill, stroke: t.stroke, lines: s.lines.map((l) => ({ ...l, ink: t.ink })) });
    }
    out.shapes.push(s);
  };
  const P = (c: number, m: number): [number, number] => (down ? [c, m] : [m, c]);
  /** Devuelve el centro del nodo; `at` es donde empieza su espacio a lo ancho. */
  const draw = (t: Tree, at: number, m: number): { center: number; end: number } => {
    const leaves = t.kids.length > 3 && t.kids.every((k) => !k.kids.length) && down;
    if (!t.kids.length) {
      place(t.n, at + cross / 2, m, t.depth);
      return { center: at + cross / 2, end: at + cross };
    }
    const next = m + main + gapM;
    if (leaves) {
      const center = at + cross / 2;
      place(t.n, center, m, t.depth);
      // De a dos columnas si son muchos, con el tronco en medio.
      const cols = t.kids.length > 6 ? 2 : 1;
      const spine = cols === 2 ? center : at + 10;
      const offset = cols === 2 ? 0 : 24;
      t.kids.forEach((k, i) => {
        const row = Math.floor(i / cols);
        const y = m + main + 22 + row * (main + 14);
        const c = cols === 2 ? center + (i % 2 ? 1 : -1) * (cross / 2 + 14) : at + offset + cross / 2;
        place(k.n, c, y, k.depth);
        out.connectors.push({ points: [P(spine, m + main), P(spine, y + main / 2), P(cols === 2 ? c + (i % 2 ? -1 : 1) * (cross / 2) : at + offset, y + main / 2)], color, end: "nada" });
      });
      const extra = cols === 2 ? cross / 2 + 14 : offset;
      return { center, end: at + cross + extra };
    }
    const centers: number[] = [];
    let c = at;
    for (const k of t.kids) {
      const shift = k.kids.length > 6 && k.kids.every((g) => !g.kids.length) ? cross / 2 + 14 : 0;
      const r = draw(k, c + shift, next);
      centers.push(r.center);
      c = r.end + gapC;
    }
    const center = (centers[0] + centers[centers.length - 1]) / 2;
    place(t.n, center, m, t.depth);
    const bus = m + main + gapM / 2;
    for (const k of centers) out.connectors.push({ points: Math.abs(k - center) < 0.5 ? [P(center, m + main), P(k, next)] : [P(center, m + main), P(center, bus), P(k, bus), P(k, next)], color, end: "nada" });
    return { center, end: Math.max(c - gapC, center + cross / 2) };
  };
  let at = 0;
  for (const r of roots) at = draw(r, at, 0).end + gapC * 2;
  return finish(out);
}

/** La idea en el centro y las ramas repartidas a los dos lados, cada una con su color. */
export function mindmap(d: DiagramIR, { theme }: Paint): Laid {
  const out = empty();
  const [first, ...rest] = trees(d);
  const root: Tree = { ...first, kids: [...first.kids, ...rest.map((r) => r)] };
  const size = (t: Tree) => measure({ ...t.n, forma: undefined }, theme.ink, { max: t === root ? 150 : 140, min: 40, muted: theme.muted });
  const heights = new Map<Tree, number>();
  const V = 12;
  const tall = (t: Tree): number => {
    const own = size(t).h;
    const kids = t.kids.reduce((n, k) => n + tall(k) + V, -V);
    const h = Math.max(own, t.kids.length ? kids : 0);
    heights.set(t, h);
    return h;
  };
  root.kids.forEach(tall);
  // Mitad del peso a la derecha y la otra a la izquierda, en el orden en que se dieron.
  const total = root.kids.reduce((n, k) => n + heights.get(k)! + V, 0);
  const right: Tree[] = [];
  const left: Tree[] = [];
  let acc = 0;
  for (const k of root.kids) {
    (acc + heights.get(k)! / 2 <= total / 2 || !right.length ? right : left).push(k);
    acc += heights.get(k)! + V;
  }
  const center = size(root);
  const draw = (t: Tree, side: 1 | -1, x: number, y: number, color: string, from: [number, number]) => {
    const s = size(t);
    const c = t.n.color ?? color;
    const box = { x: side > 0 ? x : x - s.w, y: y - s.h / 2, w: s.w, h: s.h };
    const strong = t.depth <= 1;
    const tn = tone(theme, c);
    out.connectors.push({ points: [from, [from[0] + side * 22, from[1]], [x - side * 22, y], [x, y]], color: readable(c, "FFFFFF", 2.2), end: "nada", width: strong ? 2.4 : 1.6, curve: true });
    out.shapes.push({ id: t.n.id, kind: "round", ...box, fill: strong ? tn.fill : "FFFFFF", stroke: tn.stroke, lines: s.lines.map((l) => ({ ...l, ...(strong ? { bold: true } : {}) })) });
    const sum = t.kids.reduce((n, k) => n + heights.get(k)! + V, -V);
    let cy = y - sum / 2;
    for (const k of t.kids) {
      draw(k, side, x + side * (s.w + 46), cy + heights.get(k)! / 2, c, [x + side * s.w, y]);
      cy += heights.get(k)! + V;
    }
  };
  for (const k of root.kids) k.depth = 1;
  const arm = (list: Tree[], side: 1 | -1, offset: number) => {
    const sum = list.reduce((n, k) => n + heights.get(k)! + V, -V);
    let y = -sum / 2;
    list.forEach((k, i) => {
      draw(k, side, side * (center.w / 2 + 56), y + heights.get(k)! / 2, theme.series[(offset + i) % theme.series.length], [(side * center.w) / 2, 0]);
      y += heights.get(k)! + V;
    });
  };
  arm(right, 1, 0);
  arm(left, -1, right.length);
  const solid = tone(theme, root.n.color ?? theme.head, true);
  const shape: Shape = { id: root.n.id, kind: "pill", x: -center.w / 2 - 6, y: -center.h / 2 - 4, w: center.w + 12, h: center.h + 8, fill: solid.fill, stroke: solid.stroke, lines: center.lines.map((l) => ({ ...l, ink: solid.ink, bold: true })) };
  out.shapes.push(shape);
  return finish(out);
}

export type { Label };
