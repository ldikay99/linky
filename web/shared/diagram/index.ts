/**
 * Diagramas: el asistente describe nodos y relaciones; aquí se miden, se acomodan y se convierten en figuras con su lugar exacto. De
 * ese único resultado salen la vista en el chat, la imagen, el PDF y las formas editables de Word, Excel y PowerPoint.
 * No depende de nada del servidor ni del navegador.
 */
import { inkOn, mix, readable } from "../colors.js";
import { makeTheme, type Align, type Lang, type Theme } from "../documents.js";
import { textWidth, wrapText } from "../metrics.js";
import { gantt, mindmap, orgchart, sequence, timeline } from "./others.js";
import { layered, type LayeredInput } from "./layered.js";

export const DIAGRAM_KINDS = ["flujo", "carriles", "secuencia", "entidades", "organigrama", "linea_de_tiempo", "gantt", "mapa_mental", "arquitectura"] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];
export const NODE_SHAPES = ["paso", "inicio", "fin", "decision", "datos", "documento", "base_de_datos", "persona", "nube", "nota", "hito"] as const;
export type NodeShape = (typeof NODE_SHAPES)[number];

export type DiagramNode = {
  id: string;
  texto: string;
  forma?: NodeShape;
  /** Línea secundaria: un cargo, un responsable, un detalle. */
  detalle?: string;
  grupo?: string;
  color?: string;
  /** Campos de una entidad. */
  campos?: string[];
  /** Fechas de una línea de tiempo o un Gantt (AAAA-MM-DD, o texto en la línea de tiempo). */
  inicio?: string;
  fin?: string;
  avance?: number;
};
export type DiagramEdge = { de: string; a: string; texto?: string; punteada?: boolean; /** Cardinalidad en cada punta. */ deCard?: string; aCard?: string; sinFlecha?: boolean; color?: string };
export type DiagramGroup = { id: string; texto: string; color?: string };
export type DiagramIR = {
  clase: DiagramKind;
  titulo?: string;
  direccion?: "abajo" | "derecha";
  nodos: DiagramNode[];
  enlaces: DiagramEdge[];
  grupos: DiagramGroup[];
  ancho?: number;
  alto?: number;
  alinear?: Align;
  fuente?: string;
};

/** Una figura con su texto ya en renglones. `band`: fondo de un carril o un grupo. */
export type Shape = {
  id: string;
  kind: "rect" | "round" | "pill" | "diamond" | "parallelogram" | "document" | "cylinder" | "cloud" | "note" | "person" | "band" | "circle" | "plain";
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  lines: TextLine[];
  /** Dónde empieza el texto: centrado en la figura, arriba o a la izquierda. */
  align?: "center" | "left" | "right";
  top?: boolean;
  dash?: boolean;
};
export type TextLine = { t: string; size: number; ink: string; bold?: boolean };
export type Mark = "flecha" | "nada";
export type Connector = { points: Array<[number, number]>; color: string; dash?: boolean; end: Mark; width?: number; curve?: boolean };
export type Label = { x: number; y: number; lines: string[]; size: number; ink: string; w: number; h: number; plain?: boolean };
export type Laid = { width: number; height: number; shapes: Shape[]; connectors: Connector[]; labels: Label[] };

export const FS = 11;
const LEAD = 1.28;
export type Paint = { theme: Theme; lang: Lang };

/** Colores de un nodo: suave con el borde del tono pedido; los de comienzo y fin, llenos. */
export function tone(theme: Theme, color: string | undefined, solid = false): { fill: string; stroke: string; ink: string } {
  const c = color ?? theme.accent;
  if (solid) return { fill: c, stroke: c, ink: inkOn(c) };
  return { fill: mix(c, "FFFFFF", 0.86), stroke: readable(c, "FFFFFF", 3), ink: theme.ink };
}

type Sized = { w: number; h: number; lines: TextLine[] };
/** Mide un nodo por su texto: angosto antes que largo, y con aire alrededor. */
export function measure(n: DiagramNode, ink: string, o: { max?: number; min?: number; muted: string }): Sized {
  const decision = n.forma === "decision";
  const max = o.max ?? (decision ? 96 : 148);
  const main = wrapText(n.texto, FS, max, !!n.detalle || !!n.campos).map((t): TextLine => ({ t, size: FS, ink, ...(n.detalle || n.campos ? { bold: true } : {}) }));
  const sub = n.detalle ? wrapText(n.detalle, FS - 1.5, max).map((t): TextLine => ({ t, size: FS - 1.5, ink: o.muted })) : [];
  const lines = [...main, ...sub];
  const tw = Math.max(...lines.map((l) => textWidth(l.t, l.size, l.bold)));
  const th = lines.reduce((s, l) => s + l.size * LEAD, 0);
  // Un rombo solo aprovecha la mitad de su caja: crece con el texto.
  if (decision) return { w: Math.max(96, tw * 1.35 + 46), h: Math.max(58, th * 1.7 + 24), lines };
  const extra = n.forma === "datos" ? 26 : n.forma === "nube" ? 30 : 0;
  return { w: Math.max(o.min ?? 84, tw + 26 + extra), h: th + 18 + (n.forma === "base_de_datos" ? 14 : n.forma === "documento" ? 10 : n.forma === "persona" ? 20 : n.forma === "nube" ? 14 : 0), lines };
}

const KIND: Record<NodeShape, Shape["kind"]> = { paso: "round", inicio: "pill", fin: "pill", decision: "diamond", datos: "parallelogram", documento: "document", base_de_datos: "cylinder", persona: "person", nube: "cloud", nota: "note", hito: "diamond" };

export function nodeShape(n: DiagramNode, at: { x: number; y: number; w: number; h: number }, lines: TextLine[], theme: Theme): Shape {
  const solid = n.forma === "inicio" || n.forma === "fin";
  const t = n.forma === "nota" ? { fill: theme.note, stroke: "B8A21E", ink: theme.ink } : tone(theme, n.color, solid);
  return { id: n.id, kind: KIND[n.forma ?? "paso"], ...at, fill: t.fill, stroke: t.stroke, lines: lines.map((l) => ({ ...l, ink: solid ? t.ink : l.ink })) };
}

/** Un rótulo sobre una línea: en el tramo con más lugar, sin tapar nodos ni otros rótulos. */
export function placeLabel(text: string, points: Array<[number, number]>, shapes: Shape[], labels: Label[], ink: string, o: { size?: number; max?: number } = {}): Label {
  const size = o.size ?? FS - 1;
  const lines = wrapText(text, size, o.max ?? 110);
  const w = Math.max(...lines.map((l) => textWidth(l, size))) + 8;
  const h = lines.length * size * LEAD + 2;
  const solid = shapes.filter((s) => s.kind !== "band");
  const hit = (x: number, y: number) => {
    const over = (b: { x: number; y: number; w: number; h: number }) => Math.max(0, Math.min(x + w / 2, b.x + b.w) - Math.max(x - w / 2, b.x)) * Math.max(0, Math.min(y + h / 2, b.y + b.h) - Math.max(y - h / 2, b.y));
    return solid.reduce((n, s) => n + over(s), 0) * 3 + labels.reduce((n, l) => n + over({ x: l.x - l.w / 2, y: l.y - l.h / 2, w: l.w, h: l.h }), 0) * 3;
  };
  let best: { x: number; y: number; cost: number } | null = null;
  points.slice(1).forEach(([x1, y1], i) => {
    const [x0, y0] = points[i];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const flat = Math.abs(y1 - y0) < Math.abs(x1 - x0);
    for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const [cx, cy] = [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
      // Cerca de donde sale la flecha se entiende mejor a cuál decisión pertenece.
      const cost = hit(cx, cy) + i * 14 + Math.abs(t - 0.5) * 10 + (len < (flat ? w : h) + 6 ? 60 : 0);
      if (!best || cost < best.cost) best = { x: cx, y: cy, cost };
    }
  });
  const at = best ?? { x: points[0][0], y: points[0][1] };
  return { x: at.x, y: at.y, lines, size, ink, w, h };
}

const PADDING = 10;

/** Flujo, carriles, arquitectura y entidades. */
function graph(d: DiagramIR, p: Paint, direction: "abajo" | "derecha"): Laid {
  const { theme } = p;
  const down = direction === "abajo";
  const er = d.clase === "entidades";
  const groups = d.clase === "carriles" || d.clase === "arquitectura" ? laneGroups(d) : [];
  const laneOf = new Map(groups.map((g, i) => [g.id, i]));
  const sized = new Map(d.nodos.map((n) => [n.id, er ? entity(n, theme) : measure(n, theme.ink, { muted: theme.muted })]));
  const named = groups.filter((g) => g.texto);
  const title = named.length ? 24 : 0;
  const input: LayeredInput = {
    nodes: d.nodos.map((n) => {
      const s = sized.get(n.id)!;
      return { id: n.id, w: down ? s.w : s.h, h: down ? s.h : s.w, lane: n.grupo !== undefined ? (laneOf.get(n.grupo) ?? 0) : (laneOf.get("") ?? 0), diamond: n.forma === "decision" };
    }),
    edges: d.enlaces.map((e) => {
      if (!e.texto && !e.deCard && !e.aCard) return { from: e.de, to: e.a };
      const lines = wrapText(e.texto ?? "", FS - 1, 110);
      const w = Math.max(...lines.map((l) => textWidth(l, FS - 1))) + 12 + (e.deCard || e.aCard ? 26 : 0);
      const h = lines.length * (FS - 1) * LEAD + 6 + (e.deCard || e.aCard ? 14 : 0);
      return { from: e.de, to: e.a, label: down ? { along: h, across: w } : { along: w, across: h } };
    }),
    lanes: groups.length || 1,
    laneMin: groups.map((g) => (down ? Math.min(150, textWidth(g.texto, FS, true) + 24) : 46)),
    lanePad: groups.length ? (down ? 16 : 12) : 0,
    laneHead: named.length && !down ? 16 : 0,
    gapU: down ? 30 : 24,
    gapV: down ? 34 : 44,
  };
  const g = layered(input);
  const map = (u: number, v: number): [number, number] => (down ? [u + PADDING, v + PADDING + (groups.length ? title + 8 : 0)] : [v + PADDING + (groups.length ? 12 : 0), u + PADDING]);
  const shapes: Shape[] = [];
  const along = g.height + (groups.length ? (down ? title + 24 : 28) : 0);

  // Carriles: franjas de lado a lado. Arquitectura: una caja alrededor de cada grupo.
  if (groups.length) {
    g.lanes.forEach((l, i) => {
      const grp = groups[i];
      if (d.clase === "arquitectura" && !grp.texto) return;
      const c = grp.color ?? theme.series[i % theme.series.length];
      let [a, b] = [0, along];
      if (d.clase === "arquitectura") {
        const own = [...g.nodes.values()].filter((n) => n.lane === i && !n.id.startsWith("·"));
        if (!own.length) return;
        a = Math.min(...own.map((n) => n.v - n.h / 2)) - (down ? 0 : 0);
        b = Math.max(...own.map((n) => n.v + n.h / 2)) + (down ? title + 20 : 24);
      }
      const gap = d.clase === "arquitectura" ? 4 : 0;
      const box = down ? { x: l.from + PADDING + gap, y: a + PADDING, w: l.to - l.from - gap * 2, h: b - a } : { x: a + PADDING, y: l.from + PADDING + gap, w: b - a, h: l.to - l.from - gap * 2 };
      shapes.push({ id: `grupo:${grp.id}`, kind: "band", ...box, fill: mix(c, "FFFFFF", 0.93), stroke: mix(c, "FFFFFF", 0.55), lines: [{ t: grp.texto, size: FS, ink: readable(c), bold: true }], top: true, align: "left", dash: d.clase === "arquitectura" });
    });
  }
  // En horizontal, el título del grupo va arriba de su franja: se le hace lugar corriendo lo demás.
  for (const n of d.nodos) {
    const at = g.nodes.get(n.id)!;
    const s = sized.get(n.id)!;
    const [x, y] = map(at.u, at.v);
    const box = { x: x - s.w / 2, y: y - s.h / 2, w: s.w, h: s.h };
    if (er) shapes.push(...entityShapes(n, box, s.lines, theme));
    else shapes.push(nodeShape(n, box, s.lines, theme));
  }
  const connectors: Connector[] = [];
  const labels: Label[] = [];
  const drawn = g.edges.map((e) => ({ e: d.enlaces[e.index], points: e.points.map(([u, v]) => map(u, v)) }));
  for (const { e, points } of drawn) connectors.push({ points, color: e.color ?? mix(theme.ink, "FFFFFF", 0.35), dash: e.punteada, end: er || e.sinFlecha ? "nada" : "flecha" });
  for (const { e, points } of drawn) {
    if (e.texto) labels.push(placeLabel(e.texto, points, shapes, labels, theme.ink));
    if (e.deCard) labels.push(atEnd(e.deCard, points, theme));
    if (e.aCard) labels.push(atEnd(e.aCard, [...points].reverse(), theme));
  }
  return finish({ width: 0, height: 0, shapes, connectors, labels });
}

/** El número de una punta de una relación, al lado de la línea y pegado a su entidad. */
function atEnd(text: string, points: Array<[number, number]>, theme: Theme): Label {
  const [[x0, y0], [x1, y1]] = points;
  const w = textWidth(text, FS - 1, true) + 4;
  const vertical = Math.abs(y1 - y0) > Math.abs(x1 - x0);
  const s = vertical ? Math.sign(y1 - y0) : Math.sign(x1 - x0);
  return { x: vertical ? x0 + w / 2 + 4 : x0 + s * (w / 2 + 5), y: vertical ? y0 + s * 9 : y0 - 8, lines: [text], size: FS - 1, ink: theme.ink, w, h: FS * LEAD, plain: true };
}

function laneGroups(d: DiagramIR): DiagramGroup[] {
  const out = [...d.grupos];
  for (const n of d.nodos) {
    const id = n.grupo ?? "";
    if (!out.some((g) => g.id === id)) out.push({ id, texto: id });
  }
  return out.length === 1 && !out[0].texto ? [] : out;
}

function entity(n: DiagramNode, theme: Theme): Sized {
  const fields = (n.campos ?? []).map((t): TextLine => ({ t, size: FS - 1, ink: theme.ink }));
  const head: TextLine = { t: n.texto, size: FS, ink: theme.headInk, bold: true };
  const w = Math.min(240, Math.max(110, ...[head, ...fields].map((l) => textWidth(l.t, l.size, l.bold) + 24)));
  return { w, h: 26 + (fields.length ? fields.length * (FS - 1) * 1.5 + 10 : 0), lines: [head, ...fields] };
}

function entityShapes(n: DiagramNode, box: { x: number; y: number; w: number; h: number }, lines: TextLine[], theme: Theme): Shape[] {
  const c = n.color ?? theme.head;
  const border = readable(c, "FFFFFF", 3);
  return [
    { id: `${n.id}:caja`, kind: "rect", ...box, fill: "FFFFFF", stroke: border, lines: lines.slice(1), align: "left", top: true },
    { id: n.id, kind: "rect", x: box.x, y: box.y, w: box.w, h: 26, fill: c, stroke: border, lines: [{ ...lines[0], ink: inkOn(c) }] },
  ];
}

/** Recorta el lienzo a lo dibujado, con un margen parejo. */
export function finish(l: Laid): Laid {
  const xs = [...l.shapes.flatMap((s) => [s.x, s.x + s.w]), ...l.connectors.flatMap((c) => c.points.map((p) => p[0])), ...l.labels.flatMap((t) => [t.x - t.w / 2, t.x + t.w / 2])];
  const ys = [...l.shapes.flatMap((s) => [s.y, s.y + s.h]), ...l.connectors.flatMap((c) => c.points.map((p) => p[1])), ...l.labels.flatMap((t) => [t.y - t.h / 2, t.y + t.h / 2])];
  const [x0, y0] = [Math.min(...xs) - PADDING, Math.min(...ys) - PADDING];
  for (const s of l.shapes) (s.x -= x0), (s.y -= y0);
  for (const c of l.connectors) c.points = c.points.map(([x, y]) => [x - x0, y - y0]);
  for (const t of l.labels) (t.x -= x0), (t.y -= y0);
  return { ...l, width: Math.max(...xs) - x0 + PADDING, height: Math.max(...ys) - y0 + PADDING };
}

/** Acomoda el diagrama. Sin dirección pedida, la que deja la letra más grande en el espacio donde va. */
export function layoutDiagram(d: DiagramIR, o: { theme?: Theme; lang?: Lang; room?: { w: number; h: number } } = {}): Laid {
  const paint: Paint = { theme: o.theme ?? makeTheme(), lang: o.lang ?? "es" };
  const room = o.room ?? { w: 720, h: 460 };
  const choose = (make: (dir: "abajo" | "derecha") => Laid) => {
    if (d.direccion) return make(d.direccion);
    const [a, b] = [make("abajo"), make("derecha")];
    const fit = (l: Laid) => Math.min(1, room.w / l.width, room.h / l.height);
    return fit(b) > fit(a) * 1.08 ? b : a;
  };
  switch (d.clase) {
    case "secuencia":
      return sequence(d, paint);
    case "linea_de_tiempo":
      return choose((dir) => timeline(d, paint, dir));
    case "gantt":
      return gantt(d, paint);
    case "mapa_mental":
      return mindmap(d, paint);
    case "organigrama":
      return orgchart(d, paint, d.direccion ?? "abajo");
    default:
      return choose((dir) => graph(d, paint, dir));
  }
}

/** De qué tamaño queda la letra de un diagrama ya puesto en su espacio (puntos). */
export const diagramLetter = (f: { laid: Laid; w: number }) => (FS * f.w) / f.laid.width;

/** El diagrama y el tamaño al que va en un espacio dado (puntos): a su medida si cabe, o reducido entero. */
export function fitDiagram(d: DiagramIR, room: { w: number; h: number }, o: { theme?: Theme; lang?: Lang; grow?: number } = {}): { laid: Laid; w: number; h: number } {
  const cm = 72 / 2.54;
  const [w, h] = [Math.min(room.w, d.ancho ? d.ancho * cm : room.w), Math.min(room.h, d.alto ? d.alto * cm : room.h)];
  const laid = layoutDiagram(d, { ...o, room: { w, h } });
  // Uno chico crece un poco si hay lugar; con un tamaño pedido, hasta llenarlo.
  const k = Math.min(w / laid.width, h / laid.height, d.ancho || d.alto ? 3 : (o.grow ?? 1.1));
  return { laid, w: laid.width * k, h: laid.height * k };
}

const NAMES: Record<Lang, Record<DiagramKind, string>> = {
  es: { flujo: "Diagrama de flujo", carriles: "Diagrama con carriles", secuencia: "Diagrama de secuencia", entidades: "Diagrama entidad-relación", organigrama: "Organigrama", linea_de_tiempo: "Línea de tiempo", gantt: "Diagrama de Gantt", mapa_mental: "Mapa mental", arquitectura: "Diagrama de arquitectura" },
  en: { flujo: "Flowchart", carriles: "Swimlane diagram", secuencia: "Sequence diagram", entidades: "Entity-relationship diagram", organigrama: "Org chart", linea_de_tiempo: "Timeline", gantt: "Gantt chart", mapa_mental: "Mind map", arquitectura: "Architecture diagram" },
};
export const diagramName = (k: DiagramKind, lang: Lang) => NAMES[lang][k];

/** El diagrama en palabras, para lectores de pantalla y para los formatos que no dibujan. */
export function diagramText(d: DiagramIR, lang: Lang): string[] {
  const name = new Map(d.nodos.map((n) => [n.id, n.texto.replace(/\s+/g, " ")]));
  const linked = new Set(d.enlaces.flatMap((e) => [e.de, e.a]));
  const dates = (n: DiagramNode) => (n.inicio ? `${n.inicio}${n.fin && n.fin !== n.inicio ? ` – ${n.fin}` : ""}: ` : "");
  return [
    ...d.enlaces.map((e) => `${name.get(e.de)} → ${name.get(e.a)}${e.texto ? ` (${e.texto})` : ""}`),
    ...d.nodos.filter((n) => !linked.has(n.id) || n.inicio || n.campos).map((n) => `${dates(n)}${name.get(n.id)}${n.detalle ? ` · ${n.detalle}` : ""}${n.campos?.length ? `: ${n.campos.join(", ")}` : ""}`),
  ];
}
export const diagramAlt = (d: DiagramIR, lang: Lang) => `${diagramName(d.clase, lang)}${d.titulo ? `: ${d.titulo}` : ""}. ${diagramText(d, lang).join("; ")}`.slice(0, 600);
