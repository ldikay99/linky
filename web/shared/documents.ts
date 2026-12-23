/**
 * Documentos de ofimática que arma el servidor (Word, Excel, PowerPoint, PDF y los de texto: ver DOC_FORMATS). Este archivo no depende de
 * nada del servidor ni del navegador: lo comparten los generadores, la vista previa y las pruebas. Aquí viven el contenido
 * ya resuelto de un documento (DocIR), los límites, los colores y cómo se escriben los números y las fechas.
 */

import { PALETTES, inkOn, mix, readable } from "./colors.js";
import { colLetter, colNumber } from "./columns.js";

import type { DiagramIR } from "./diagram/index.js";

export const DOC_FORMATS = ["docx", "xlsx", "pptx", "pdf", "odt", "ods", "odp", "csv", "tsv", "md", "txt", "html", "rtf", "json", "jsonl", "xml", "png", "jpg", "webp", "svg"] as const;
export type DocFormat = (typeof DOC_FORMATS)[number];
/** Cómo se llama cada formato para la persona. */
export const FORMAT_LABEL: Record<DocFormat, string> = { docx: "Word", xlsx: "Excel", pptx: "PowerPoint", pdf: "PDF", odt: "Texto OpenDocument", ods: "Hoja OpenDocument", odp: "Presentación OpenDocument", csv: "CSV", tsv: "TSV", md: "Markdown", txt: "Texto", html: "Página web", rtf: "Texto enriquecido", json: "JSON", jsonl: "JSON por líneas", xml: "XML", png: "Imagen PNG", jpg: "Imagen JPG", webp: "Imagen WebP", svg: "Imagen SVG" };

/** El nombre de cualquier archivo entregado: el de su formato o, en código y datos, su extensión. */
export const formatLabel = (f: string) => FORMAT_LABEL[f as DocFormat] ?? (f === "eml" ? "Borrador de correo" : f.toUpperCase());

/** Cada límite acota tamaño, tiempo de armado o legibilidad: un documento fuera de ellos se rechaza antes de generarlo. */
export const DOC_LIMITS = {
  titleChars: 160,
  textChars: 8_000,
  /** Todo el texto de un documento, una presentación o un PDF (títulos, párrafos, celdas): tope del trabajo de armado. */
  totalChars: 600_000,
  /** Todo el texto de un libro de Excel (las celdas ya tienen su tope aparte). */
  sheetChars: 3_000_000,
  sections: 60,
  blocks: 300,
  listItems: 100,
  /** Tabla dentro de un documento de texto o de una diapositiva. */
  tableRows: 1_000,
  tableCols: 20,
  slideTableRows: 18,
  slideTableCols: 8,
  sheets: 12,
  sheetRows: 5_000,
  sheetCols: 50,
  /** Zonas de celdas con color o negrita en todo el libro. */
  styleAreas: 1_000,
  /** Celdas de todo el libro. */
  totalCells: 120_000,
  slides: 60,
  slideBullets: 10,
  charts: 40,
  chartSeries: 10,
  /** Puntos (categorías) por serie. */
  chartPoints: 120,
  /** Datos sueltos de una dispersión o de un histograma. */
  chartRaw: 5_000,
  pieSlices: 24,
  diagramNodes: 120,
  images: 60,
  nameChars: 80,
  sheetNameChars: 31,
  /** Tiempo máximo de armado; pasado esto se corta y se avisa. */
  buildMs: 25_000,
  /** Armados a la vez en todo el servidor: lo demás espera su turno. */
  concurrent: 2,
  /** Tamaño máximo del archivo generado. */
  outputBytes: 12 * 1024 * 1024,
} as const;

export type Lang = "es" | "en";
export type Fmt = "texto" | "entero" | "decimal" | "moneda" | "porcentaje" | "fecha";
export type Align = "izquierda" | "centro" | "derecha";
export type Scalar = string | number | null;

export type ColIR = { titulo: string; formato: Fmt; decimales: number; alinear: Align };
export type TableIR = { titulo?: string; columnas: ColIR[]; filas: Scalar[][]; totales: boolean; fuente?: string };

export const CHART_KINDS = ["columnas", "barras", "lineas", "areas", "torta", "dona", "combinada", "dispersion", "histograma", "cascada"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];
export type SeriesKind = "columnas" | "lineas" | "areas";
export type SeriesIR = {
  nombre: string;
  valores: Array<number | null>;
  /** Combinada: cómo se dibuja esta serie y si va en el segundo eje. */
  tipo?: SeriesKind;
  eje2?: boolean;
  /** Dispersión: la coordenada X de cada punto. */
  x?: number[];
};
export const LEGENDS = ["abajo", "arriba", "derecha", "izquierda", "no"] as const;
export const LABEL_KINDS = ["valor", "porcentaje", "nombre"] as const;
export type ChartIR = {
  grafica: ChartKind;
  titulo?: string;
  categorias: string[];
  series: SeriesIR[];
  apilada: boolean;
  /** Apilada al 100 %: cada categoría suma el todo. */
  porcentual?: boolean;
  formato: Fmt;
  decimales: number;
  etiquetas: boolean;
  /** Qué dice cada etiqueta (valor por defecto; en torta y dona, porcentaje). */
  etiqueta?: (typeof LABEL_KINDS)[number];
  leyenda?: (typeof LEGENDS)[number];
  /** Colores ya resueltos (RRGGBB). `porPunto`: uno por categoría en vez de uno por serie. */
  colores: string[];
  porPunto?: boolean;
  ejeX?: string;
  ejeY?: string;
  /** Segundo eje de una combinada: nombre y formato propios. */
  ejeY2?: string;
  formato2?: { formato: Fmt; decimales: number };
  minimo?: number;
  maximo?: number;
  cuadricula?: boolean;
  /** Cascada: qué categorías son un total (parten de cero). */
  totales?: boolean[];
  /** Tamaño en centímetros; sin ellos, el de cada formato. */
  ancho?: number;
  alto?: number;
  alinear?: Align;
  fuente?: string;
};

/** Una porción por categoría. */
export const isRound = (k: ChartKind) => k === "torta" || k === "dona";
/** El color de una serie o de uno de sus puntos. */
export const chartColor = (c: Pick<ChartIR, "colores" | "porPunto" | "grafica">, serie: number, punto = 0) => c.colores[(c.porPunto || isRound(c.grafica) ? punto : serie) % c.colores.length];
/** Dónde va la leyenda: la pedida o la que sirve (al lado en torta y dona, abajo con varias series, ninguna con una sola). */
export const legendOf = (c: ChartIR): NonNullable<ChartIR["leyenda"]> => c.leyenda ?? (isRound(c.grafica) ? "derecha" : c.series.length > 1 ? "abajo" : "no");
/** Cómo se dibuja cada serie. */
export const seriesKind = (c: ChartIR, i: number): SeriesKind =>
  c.grafica === "combinada" ? (c.series[i].tipo ?? (i === c.series.length - 1 && i > 0 ? "lineas" : "columnas")) : c.grafica === "lineas" ? "lineas" : c.grafica === "areas" ? "areas" : "columnas";

/** Una imagen que la persona subió, por el id de su adjunto. */
export const CROPS = { cuadrado: 1, circulo: 1, "4:3": 4 / 3, "3:4": 3 / 4, "16:9": 16 / 9, "3:2": 3 / 2 } as const;
export type ImageIR = {
  archivo: string;
  /** Tamaño real en pixeles (1 × 1 mientras no se sabe). */
  px: { w: number; h: number };
  ancho?: number;
  alto?: number;
  alinear?: Align;
  /** El texto corre al lado. */
  alrededor?: boolean;
  recorte?: keyof typeof CROPS;
  pie?: string;
  alt?: string;
};
/** Ancho y alto de una imagen en puntos dentro de un espacio dado: lo pedido si cabe, sin estirarla nunca más de lo que da. */
export function imageBox(i: ImageIR, room: number, maxH = Infinity): { w: number; h: number } {
  const cm = 72 / 2.54;
  const ratio = i.recorte ? CROPS[i.recorte] : i.ancho && i.alto ? i.ancho / i.alto : i.px.w / i.px.h;
  const w0 = i.ancho ? i.ancho * cm : i.alto ? i.alto * cm * ratio : Math.min(i.px.w * 0.6, room * (i.alrededor ? 0.42 : 0.8));
  const w = Math.min(room, w0, maxH * ratio);
  return { w, h: w / ratio };
}
export type SignerIR = { nombre?: string; cargo?: string; fecha?: string; /** La imagen de su firma, la que la persona entregó. */ firma?: string; px?: { w: number; h: number } };
/** Alto del espacio donde va cada firma, y de los renglones de debajo de la línea (puntos). */
export const SIGN = { space: 46, line: 13 } as const;

export type BlockIR =
  | ({ tipo: "imagen" } & ImageIR)
  | ({ tipo: "diagrama" } & DiagramIR)
  | { tipo: "firmas"; firmantes: SignerIR[] }
  | { tipo: "parrafo"; texto: string; estilo: "normal" | "destacado" | "nota"; alinear?: Align | "justificado" }
  | { tipo: "subtitulo"; texto: string }
  | { tipo: "lista"; items: string[]; ordenada: boolean }
  | ({ tipo: "tabla" } & TableIR)
  | ({ tipo: "grafica" } & ChartIR)
  | { tipo: "salto" };
export type SectionIR = { titulo: string; bloques: BlockIR[] };

/** Celda de una hoja: un valor o una fórmula con el valor que ya se calculó (para las vistas que no recalculan). */
export type SheetCellIR = Scalar | { f: string; v: number | string | null };
export type SheetChartIR = ChartIR & {
  /** Dónde están los datos en la hoja: columna de categorías, columnas de series y filas (1 = encabezado). */
  rango: { categorias: string; series: string[]; desde: number; hasta: number; /** La hoja de los datos, si no es donde se ve. */ hoja?: string; /** Columna de X de cada serie (dispersión con varias). */ x?: string[] };
  /** Lo que se grafica no está tal cual en la hoja (ordenado, agrupado en intervalos): sus datos van en una hoja aparte. */
  aparte?: boolean;
  /** Esquina superior izquierda de la gráfica (columna y fila, desde 1). */
  ancla: { col: number; fila: number };
};
/** Cómo se ven unas celdas de una hoja: «A2:D2», «D:D» (una columna) o «3:3» (una fila), separadas por comas. */
export type SheetStyle = { celdas: string; /** Solo las que dicen esto. */ valor?: string | number; fondo?: string | null; color?: string | null; negrita?: boolean };
export type CellArea = { c1: number; r1: number; c2: number; r2: number };
const AREA = /^(?:([A-Z]{1,3})(\d{1,7})?|(\d{1,7}))(?::(?:([A-Z]{1,3})(\d{1,7})?|(\d{1,7})))?$/;
/** Una zona sin fila (o sin columna) llega hasta el final. Null si no se entiende. */
export function cellAreas(raw: string): CellArea[] | null {
  const out: CellArea[] = [];
  for (const part of raw.toUpperCase().replace(/[\s$]/g, "").split(",")) {
    const m = AREA.exec(part);
    if (!m) return null;
    const [c, r] = [m[1] ? colNumber(m[1]) : 0, Number(m[2] ?? m[3] ?? 0)];
    const [d, s] = part.includes(":") ? [m[4] ? colNumber(m[4]) : 0, Number(m[5] ?? m[6] ?? 0)] : [c, r];
    if (!c !== !d || !r !== !s || (!r && /\d/.test(part)) || (!c && !r)) return null;
    out.push({ c1: c ? Math.min(c, d) : 1, c2: c ? Math.max(c, d) : Infinity, r1: r ? Math.min(r, s) : 1, r2: r ? Math.max(r, s) : Infinity });
  }
  return out;
}
export const areaText = (a: CellArea) => {
  if (a.r2 === Infinity) return `${colLetter(a.c1)}:${colLetter(a.c2)}`;
  if (a.c2 === Infinity) return `${a.r1}:${a.r2}`;
  const [from, to] = [`${colLetter(a.c1)}${a.r1}`, `${colLetter(a.c2)}${a.r2}`];
  return from === to ? from : `${from}:${to}`;
};
export type CellLook = { fondo?: string; color?: string; negrita?: boolean };
/** Cómo se ve cada celda: lo último que se pidió manda. La fila 1 (los títulos) solo cambia si se nombra. */
export function sheetLook(styles: SheetStyle[] | undefined): (col: number, row: number, value: unknown) => CellLook | null {
  const norm = (v: unknown) => plain(String(v ?? "")).trim().toLowerCase();
  // De la última a la primera: la que manda se encuentra antes.
  const list = (styles ?? []).flatMap((s) => (cellAreas(s.celdas) ?? []).map((a) => ({ s, a, want: s.valor === undefined ? null : norm(s.valor) }))).reverse();
  if (!list.length) return () => null;
  // Entre un corte y el siguiente, todas las filas tienen las mismas zonas: se buscan una vez por tramo y columna.
  const cuts = [...new Set(list.flatMap((x) => [x.a.r1, x.a.r2 + 1]).concat(1, 2))].filter(Number.isFinite).sort((a, b) => a - b);
  let from = 0, until = 0;
  let byCol = new Map<number, typeof list>();
  return (col, row, value) => {
    if (row < from || row >= until) {
      from = cuts.findLast((c) => c <= row) ?? 0;
      until = cuts.find((c) => c > row) ?? Infinity;
      byCol = new Map();
    }
    let here = byCol.get(col);
    if (!here) byCol.set(col, (here = list.filter(({ a }) => row >= a.r1 && row <= a.r2 && col >= a.c1 && col <= a.c2 && (row > 1 || a.r2 !== Infinity))));
    if (!here.length) return null;
    let look: CellLook | null = null, text: string | null = null, inked = false;
    for (const { s, want } of here) {
      if (want !== null && (text ??= norm(value)) !== want) continue;
      look ??= {};
      if (!inked && s.color !== undefined) (look.color = s.color ?? undefined), (inked = true);
      if (!("fondo" in look) && s.fondo !== undefined) (look.fondo = s.fondo ?? undefined), (inked = true);
      if (look.negrita === undefined && s.negrita !== undefined) look.negrita = s.negrita;
      if (inked && "fondo" in look && look.negrita !== undefined) break;
    }
    // Sobre un fondo, la letra es la que se lee.
    if (look?.fondo && !look.color) look.color = inkOn(look.fondo);
    return look;
  };
}
export type SheetIR = { nombre: string; estilos?: SheetStyle[]; columnas: ColIR[]; filas: SheetCellIR[][]; totales: boolean; graficas: SheetChartIR[]; dibujos?: Array<(({ tipo: "imagen" } & ImageIR) | ({ tipo: "diagrama" } & DiagramIR)) & { ancla: { col: number; fila: number } }> };

export const SLIDE_LAYOUTS = ["portada", "seccion", "agenda", "contenido", "dos_columnas", "comparacion", "cifra", "cita", "imagen", "cierre"] as const;
export type SlideIR = {
  diseno: (typeof SLIDE_LAYOUTS)[number];
  titulo: string;
  subtitulo?: string;
  puntos: string[];
  tabla?: TableIR;
  grafica?: ChartIR;
  diagrama?: DiagramIR;
  imagen?: ImageIR;
  columnas?: Array<{ titulo?: string; texto?: string; puntos?: string[]; color?: string }>;
  cifras?: Array<{ valor: string; texto: string; nota?: string; color?: string }>;
  cita?: { texto: string; autor?: string };
  /** Lo que hay que llevarse de la lámina, en su recuadro. */
  conclusion?: string;
  /** Notas del orador. */
  notas?: string;
};

export type DocIR = {
  v: 1;
  formato: DocFormat;
  titulo: string;
  subtitulo?: string;
  /** Nombre de la persona que lo pidió (nunca el del asistente). */
  autor: string;
  idioma: Lang;
  /** Día de creación, AAAA-MM-DD. */
  fecha: string;
  portada: { detalle: string[] } | null;
  tema: Theme;
  /** Muestra «Elaborado por» y la fecha. */
  autoria: boolean;
  orientacion: "vertical" | "horizontal";
  /** La persona eligió la orientación: no se cambia aunque una tabla sea ancha. */
  orientacionPedida?: boolean;
  /** Tope de páginas pedido: la letra y los espacios se ajustan hasta donde se siga leyendo bien. */
  paginasMax?: number;
  secciones: SectionIR[];
  hojas: SheetIR[];
  diapositivas: SlideIR[];
};

/** Colores accesibles y sobrios, los mismos en todos los formatos (contraste de al menos 3:1 sobre blanco en las series). */
export type Theme = {
  series: string[];
  /** Encabezados de tabla, títulos y portadas, con la tinta que se lee encima. */
  head: string;
  headInk: string;
  /** Títulos sobre papel. */
  title: string;
  accent: string;
  ink: string;
  muted: string;
  line: string;
  lineSoft: string;
  zebra: string;
  callout: string;
  note: string;
  paper: string;
  font: string;
  /** claro: papel blanco. oscuro y vidrio: fondo oscuro (vidrio, con degradado y tarjetas translúcidas). Solo en PDF y HTML. */
  tono?: Tono;
  /** Vidrio: los colores del degradado del fondo, de arriba a abajo. */
  fondo?: string[];
};

/** Los temas del documento. Los demás formatos (Word, Excel, PowerPoint) quedan claros: su papel es blanco. */
export const TEMAS = ["claro", "oscuro", "vidrio"] as const;
export type Tono = (typeof TEMAS)[number];
/** Formatos que se ven con fondo oscuro. */
export const DARK_FORMATS: ReadonlySet<string> = new Set(["pdf", "html"]);

export const FONT = "Calibri";
export const FONTS = ["Calibri", "Arial", "Times New Roman", "Georgia", "Verdana", "Cambria", "Segoe UI", "Courier New"] as const;

const BASE: Theme = {
  series: [...PALETTES.sobria],
  head: "1F3A5F",
  headInk: "FFFFFF",
  title: "1F3A5F",
  accent: "1F5FA8",
  ink: "1B2430",
  muted: "5B6572",
  line: "D5DAE1",
  lineSoft: "E8EBF0",
  zebra: "F4F6F9",
  callout: "EAF1FA",
  note: "F6F3E8",
  paper: "FFFFFF",
  font: FONT,
};

/** Fondo oscuro sobrio y fondo «de vidrio»: tinta clara, líneas tenues y series vivas que se leen sobre lo oscuro. */
const DARK: Record<Exclude<Tono, "claro">, Omit<Theme, "font">> = {
  oscuro: { series: ["38BDF8", "FBBF24", "34D399", "A78BFA", "FB7185", "22D3EE", "F472B6", "A3E635"], head: "1E3A5F", headInk: "FFFFFF", title: "F8FAFC", accent: "7DD3FC", ink: "E2E8F0", muted: "94A3B8", line: "334155", lineSoft: "1E293B", zebra: "162033", callout: "1A2B45", note: "2B2614", paper: "0F172A", tono: "oscuro" },
  vidrio: { series: ["38BDF8", "818CF8", "F472B6", "34D399", "FBBF24", "A78BFA", "FB7185", "22D3EE"], head: "312E81", headInk: "FFFFFF", title: "FFFFFF", accent: "A5B4FC", ink: "EEF2FF", muted: "B4BEDF", line: "3B4470", lineSoft: "262D52", zebra: "161C3A", callout: "1C2350", note: "2A2440", paper: "0B1020", tono: "vidrio", fondo: ["0B1020", "1E1B4B", "0F2A44"] },
};

/** Los colores del documento a partir de lo que se pidió: un color principal, unos colores para las gráficas, una letra y el tema. */
export function makeTheme(o: { principal?: string; colores?: string[]; letra?: string; tono?: Tono } = {}): Theme {
  if (o.tono && o.tono !== "claro") {
    const d: Theme = { ...DARK[o.tono], font: o.letra ?? FONT, ...(o.colores?.length ? { series: o.colores } : {}) };
    if (!o.principal) return d;
    const p = o.principal;
    return { ...d, head: p, headInk: inkOn(p), accent: readable(p, d.paper, 4.5), title: readable(p, d.paper, 7), series: o.colores?.length ? o.colores : [readable(p, d.paper, 3), ...d.series].slice(0, 10) };
  }
  const t: Theme = { ...BASE, series: o.colores?.length ? o.colores : [...BASE.series], font: o.letra ?? FONT };
  if (!o.principal) return t;
  const p = o.principal;
  const title = readable(p);
  return { ...t, head: p, headInk: inkOn(p), title, accent: readable(p, "FFFFFF", 3), zebra: mix(p, "FFFFFF", 0.94), callout: mix(p, "FFFFFF", 0.9), series: o.colores?.length ? o.colores : [p, ...PALETTES.sobria.filter((c) => c !== p)].slice(0, 10) };
}
export const PALETTE = BASE;

const LOCALE: Record<Lang, string> = { es: "es-CO", en: "en-US" };

const DEFAULT_DECIMALS: Record<Fmt, number> = { texto: 0, entero: 0, decimal: 2, moneda: 2, porcentaje: 1, fecha: 0 };
export const defaultDecimals = (fmt: Fmt) => DEFAULT_DECIMALS[fmt];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Día de una fecha AAAA-MM-DD válida (null si no lo es, por ejemplo 2026-02-31). */
export function parseIsoDate(s: string): { y: number; m: number; d: number } | null {
  const m = ISO_DATE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? { y, m: mo, d } : null;
}

/** Número de serie de Excel (días desde 1899-12-30) de una fecha AAAA-MM-DD. */
export function excelSerial(iso: string): number | null {
  const p = parseIsoDate(iso);
  return p ? Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(1899, 11, 30)) / 86_400_000) : null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Un formateador por combinación: crearlo cuesta, y una hoja grande formatea decenas de miles de celdas. */
const FORMATTERS = new Map<string, Intl.NumberFormat>();
function formatter(lang: Lang, decimals: number, percent: boolean): Intl.NumberFormat {
  const key = `${lang}|${decimals}|${percent}`;
  let nf = FORMATTERS.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(LOCALE[lang], { minimumFractionDigits: decimals, maximumFractionDigits: decimals, ...(percent ? { style: "percent" } : {}) });
    FORMATTERS.set(key, nf);
  }
  return nf;
}

/** El valor de una celda como lo lee la persona: separadores de su idioma, % y $ según el formato de la columna. */
export function formatValue(v: Scalar, fmt: Fmt, decimals: number, lang: Lang): string {
  if (v === null || v === "") return "";
  if (fmt === "fecha") {
    const p = typeof v === "string" ? parseIsoDate(v) : null;
    if (!p) return String(v);
    return lang === "es" ? `${pad2(p.d)}/${pad2(p.m)}/${p.y}` : `${pad2(p.m)}/${pad2(p.d)}/${p.y}`;
  }
  if (typeof v !== "number" || fmt === "texto") return String(v);
  if (fmt === "porcentaje") return formatter(lang, decimals, true).format(v).replace(/\u00a0/g, " ");
  if (fmt === "moneda") return `$${formatter(lang, decimals, false).format(v)}`;
  return formatter(lang, decimals, false).format(v);
}

/** Texto de un valor de una gráfica (sin decimales de más: 1.200 y no 1.200,00 si es entero). */
export function formatChartValue(n: number, c: Pick<ChartIR, "formato" | "decimales">, lang: Lang): string {
  return formatValue(n, c.formato === "texto" || c.formato === "fecha" ? "decimal" : c.formato, c.decimales, lang);
}

export type Run = { t: string; b?: boolean; i?: boolean; /** Enlace (http, https o mailto). */ l?: string };

const INLINE = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|\*\*(.+?)\*\*|(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])/gs;

/** **negrita**, *cursiva* y [enlaces](https://…) dentro de un texto; todo lo demás es texto tal cual. */
export function parseInline(text: string): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push({ t: text.slice(at, m.index) });
    out.push(m[1] !== undefined ? { t: m[1], l: m[2] } : m[3] !== undefined ? { t: m[3], b: true } : { t: m[4], i: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: text.slice(at) });
  return out.length ? out : [{ t: text }];
}

/** El texto sin las marcas de negrita, cursiva y enlace. */
export const plain = (text: string) => parseInline(text).map((r) => r.t).join("");

export { colLetter, colNumber } from "./columns.js";

/** Nombre de archivo sin extensión: sin rutas ni caracteres que el sistema de archivos rechaza. */
export function fileBase(name: string): string {
  const clean = name
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, DOC_LIMITS.nameChars)
    .trim();
  return clean || "Documento";
}

/** Textos de las vistas (Word, PDF, cliente) en el idioma del documento. */
export const DOC_TEXT: Record<Lang, { page: string; of: string; source: string; chart: string; table: string; sheet: string; slide: string; by: string }> = {
  es: { page: "Página", of: "de", source: "Fuente", chart: "Gráfica", table: "Tabla", sheet: "Hoja", slide: "Diapositiva", by: "Elaborado por" },
  en: { page: "Page", of: "of", source: "Source", chart: "Chart", table: "Table", sheet: "Sheet", slide: "Slide", by: "Prepared by" },
};

const CHART_NAME: Record<Lang, Record<ChartKind, string>> = {
  es: { columnas: "Gráfica de columnas", barras: "Gráfica de barras", lineas: "Gráfica de líneas", areas: "Gráfica de áreas", torta: "Gráfica de torta", dona: "Gráfica de dona", combinada: "Gráfica combinada", dispersion: "Gráfica de dispersión", histograma: "Histograma", cascada: "Gráfica de cascada" },
  en: { columnas: "Column chart", barras: "Bar chart", lineas: "Line chart", areas: "Area chart", torta: "Pie chart", dona: "Doughnut chart", combinada: "Combo chart", dispersion: "Scatter chart", histograma: "Histogram", cascada: "Waterfall chart" },
};
export const chartName = (k: ChartKind, lang: Lang) => CHART_NAME[lang][k];

/** Texto alternativo de una gráfica para lectores de pantalla: qué es y sus datos. */
export function chartAlt(c: ChartIR, lang: Lang): string {
  const head = `${chartName(c.grafica, lang)}${c.titulo ? `: ${c.titulo}` : ""}.`;
  if (c.grafica === "dispersion") return `${head} ${c.series.map((s) => `${s.nombre}: ${s.valores.length}`).join("; ")}`.slice(0, 600);
  const rows = c.categorias.slice(0, 12).map((cat, i) => `${cat}: ${c.series.map((s) => `${c.series.length > 1 ? `${s.nombre} ` : ""}${s.valores[i] == null ? "-" : formatChartValue(s.valores[i] as number, c, lang)}`).join(", ")}`);
  return `${head} ${rows.join("; ")}${c.categorias.length > 12 ? "…" : ""}`.slice(0, 600);
}
