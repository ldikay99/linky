/**
 * Las piezas de un documento y cómo se nombran: una referencia corta para el asistente (s2.b3, h1.g1, d4) y un nombre para la
 * persona («Gráfica «Ventas»»). Con ellas se cambia una sola cosa sin tocar lo demás (ver change.ts).
 */
import { colLetter, isRound, plain, type ChartKind } from "../../shared/documents.js";
import type { BlockSpec, ChartSpec, DocSpec, SheetSpec, SlideSpec, TableSpec } from "./spec.js";

export type Section = NonNullable<DocSpec["secciones"]>[number];
export type SheetChart = NonNullable<SheetSpec["graficas"]>[number];
/** Una pieza del documento: qué es, dónde vive y cómo se nombra. */
export type Piece =
  | { kind: "doc"; node: DocSpec }
  | { kind: "seccion"; node: Section; list: Section[] }
  | { kind: "bloque"; node: BlockSpec; list: BlockSpec[]; section: Section }
  | { kind: "hoja"; node: SheetSpec; list: SheetSpec[] }
  | { kind: "graficaHoja"; node: SheetChart; list: SheetChart[]; sheet: SheetSpec }
  | { kind: "diapositiva"; node: SlideSpec; list: SlideSpec[] }
  | { kind: "parte"; node: TableSpec | ChartSpec; slot: "tabla" | "grafica"; slide: SlideSpec };

export const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
export const fold = (s: string) => plain(s).trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
export const same = (a: string, b: string) => fold(a) === fold(b);

/** Todas las piezas con su referencia: s2 (sección), s2.b3 (bloque), h1 (hoja), h1.g1 (gráfica), d3 (diapositiva), d3.grafica. */
export function pieces(d: DocSpec): Map<string, Piece> {
  const out = new Map<string, Piece>([["doc", { kind: "doc", node: d }]]);
  d.secciones?.forEach((s, i) => {
    out.set(`s${i + 1}`, { kind: "seccion", node: s, list: d.secciones! });
    s.bloques?.forEach((b, j) => out.set(`s${i + 1}.b${j + 1}`, { kind: "bloque", node: b, list: s.bloques, section: s }));
  });
  d.hojas?.forEach((h, i) => {
    out.set(`h${i + 1}`, { kind: "hoja", node: h, list: d.hojas! });
    h.graficas?.forEach((g, j) => out.set(`h${i + 1}.g${j + 1}`, { kind: "graficaHoja", node: g, list: h.graficas!, sheet: h }));
  });
  d.diapositivas?.forEach((s, i) => {
    out.set(`d${i + 1}`, { kind: "diapositiva", node: s, list: d.diapositivas! });
    if (s.tabla) out.set(`d${i + 1}.tabla`, { kind: "parte", node: s.tabla, slot: "tabla", slide: s });
    if (s.grafica) out.set(`d${i + 1}.grafica`, { kind: "parte", node: s.grafica, slot: "grafica", slide: s });
  });
  return out;
}

export const titleOf = (p: Piece): string | undefined => {
  if (p.kind === "hoja") return p.node.nombre;
  if (p.kind === "doc") return undefined;
  const n = p.node as { titulo?: string; texto?: string };
  return n.titulo ?? n.texto;
};

export const WHAT: Record<string, string> = { parrafo: "Párrafo", subtitulo: "Subtítulo", lista: "Lista", tabla: "Tabla", grafica: "Gráfica", salto: "Salto de página" };

/** Cómo se nombra una pieza para la persona. */
export function label(p: Piece): string {
  const t = titleOf(p);
  const name = t ? ` «${short(plain(t), 40)}»` : "";
  switch (p.kind) {
    case "doc":
      return "Documento";
    case "seccion":
      return `Sección${name}`;
    case "bloque":
      return `${WHAT[p.node.tipo] ?? "Bloque"}${name || (p.section.titulo ? ` de «${short(p.section.titulo, 30)}»` : "")}`;
    case "hoja":
      return `Hoja${name}`;
    case "graficaHoja":
      return `Gráfica${name || ` de «${p.sheet.nombre}»`}`;
    case "diapositiva":
      return `Diapositiva${name}`;
    case "parte":
      return `${WHAT[p.slot]}${name || ` de «${short(p.slide.titulo, 30)}»`}`;
  }
}

/** Un valor como se le dice a la persona. */
export const show = (v: unknown): string => {
  if (v === undefined || v === null || v === "") return "nada";
  if (typeof v === "boolean") return v ? "sí" : "no";
  if (typeof v === "string" && /^[0-9A-F]{6}$/.test(v)) return `#${v}`;
  if (Array.isArray(v)) return v.every((x) => typeof x !== "object") ? short(v.map((x) => show(x)).join(", "), 60) : `${v.length}`;
  return typeof v === "object" ? "nuevo" : short(plain(String(v)));
};

export const FIELD: Record<string, string> = {
  grafica: "tipo", titulo: "título", subtitulo: "subtítulo", etiquetas: "etiquetas", colores: "colores", paleta: "colores", apilada: "apilada", porcentual: "al 100 %", orden: "orden", leyenda: "leyenda", ancho: "ancho (cm)", alto: "alto (cm)",
  ejeX: "eje X", ejeY: "eje Y", ejeY2: "segundo eje", texto: "texto", estilo: "estilo", nombre: "nombre", formato: "formato", colorPrincipal: "color principal", letra: "letra", orientacion: "orientación", paginasMax: "páginas como máximo", autoria: "autor y fecha",
  items: "elementos", filas: "filas", columnas: "columnas", series: "series", categorias: "categorías", puntos: "puntos", alinear: "alineación", cuadricula: "líneas de fondo", minimo: "mínimo del eje", maximo: "máximo del eje", decimales: "decimales", idioma: "idioma", portada: "portada", ordenada: "numerada", intervalos: "intervalos", segundoEje: "segundo eje", lineas: "líneas", diseno: "diseño", fuente: "fuente", ubicacion: "lugar", totales: "totales",
};

/** Al cambiar de tipo, lo que el nuevo no usa no estorba: una dona no se apila ni tiene ejes. */
export function settle(node: Record<string, unknown>, values: Record<string, unknown>) {
  const kind = node.grafica as ChartKind;
  const drop = (...keys: string[]) => keys.forEach((k) => !(k in values) && delete node[k]);
  if (isRound(kind)) drop("apilada", "porcentual", "ejeX", "ejeY", "ejeY2", "minimo", "maximo", "cuadricula", "etiquetas");
  if (kind === "lineas") drop("apilada", "porcentual");
  if (kind !== "cascada") drop("totales");
  if (kind !== "histograma") drop("intervalos");
  if (kind !== "combinada") drop("lineas");
}

/** El documento en pocas líneas: cada pieza con la referencia que se usa para cambiarla. */
export function outline(d: DocSpec, max = 90): string[] {
  const out: string[] = [];
  const cols = (t: { columnas: Array<{ titulo: string }> }) => short(t.columnas.map((c, i) => `${colLetter(i + 1)} ${plain(c.titulo)}`).join(", "), 160);
  const chart = (c: ChartSpec | SheetChart) => {
    const data = typeof c.series[0] === "object" ? (c as ChartSpec).series.map((s) => s.nombre).join(", ") : `${(c as SheetChart).categorias} y ${(c as SheetChart).series.join(", ")}`;
    return `gráfica ${c.grafica}${c.titulo ? ` «${short(c.titulo, 50)}»` : ""} (${short(data, 60)})`;
  };
  d.secciones?.forEach((s, i) => {
    out.push(`s${i + 1} sección «${short(s.titulo, 60)}»`);
    s.bloques.forEach((b, j) => {
      const ref = `s${i + 1}.b${j + 1}`;
      if (b.tipo === "tabla") out.push(`${ref} tabla${b.titulo ? ` «${short(b.titulo, 50)}»` : ""}, ${b.filas.length} filas (${cols(b)})`);
      else if (b.tipo === "grafica") out.push(`${ref} ${chart(b)}`);
      else if (b.tipo === "lista") out.push(`${ref} lista, ${b.items.length} elementos: ${short(plain(b.items[0]), 50)}`);
      else if (b.tipo === "salto") out.push(`${ref} salto de página`);
      else out.push(`${ref} ${b.tipo === "parrafo" ? "párrafo" : "subtítulo"}: ${short(plain(b.texto), 60)}`);
    });
  });
  d.hojas?.forEach((h, i) => {
    out.push(`h${i + 1} hoja «${h.nombre}», datos en las filas 2 a ${h.filas.length + 1}${h.totales ? " (la última, totales)" : ""} (${cols(h)})${h.formulas?.length ? `, ${h.formulas.length} fórmulas` : ""}`);
    h.graficas?.forEach((g, j) => out.push(`h${i + 1}.g${j + 1} ${chart(g)}`));
  });
  d.diapositivas?.forEach((s, i) => {
    out.push(`d${i + 1} ${s.diseno ?? "contenido"} «${short(s.titulo, 60)}»${s.puntos?.length ? `, ${s.puntos.length} puntos` : ""}`);
    if (s.tabla) out.push(`d${i + 1}.tabla tabla, ${s.tabla.filas.length} filas (${cols(s.tabla)})`);
    if (s.grafica) out.push(`d${i + 1}.grafica ${chart(s.grafica)}`);
  });
  return out.length > max ? [...out.slice(0, max), `… y ${out.length - max} piezas más (documento_leer con «en» las muestra)`] : out;
}

/** El contenido de unas piezas, para leerlas completas. */
export function readPieces(d: DocSpec, refs: string[]): Record<string, unknown> {
  const all = pieces(d);
  return Object.fromEntries(
    refs.map((r) => {
      const p = all.get(r.trim().toLowerCase()) ?? [...all.values()].find((x) => titleOf(x) && same(titleOf(x)!, r));
      return [r, p ? p.node : "no existe"];
    }),
  );
}
