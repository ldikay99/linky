/**
 * Documentos de ofimática que arma el servidor (Word, Excel, PowerPoint, PDF, CSV y Markdown). Este archivo no depende de
 * nada del servidor ni del navegador: lo comparten los generadores, la vista previa y las pruebas. Aquí viven el contenido
 * ya resuelto de un documento (DocIR), los límites, los colores y cómo se escriben los números y las fechas.
 */

export const DOC_FORMATS = ["docx", "xlsx", "pptx", "pdf", "csv", "md"] as const;
export type DocFormat = (typeof DOC_FORMATS)[number];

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
  /** Celdas de todo el libro. */
  totalCells: 120_000,
  slides: 60,
  slideBullets: 10,
  charts: 40,
  chartSeries: 10,
  /** Puntos (categorías) por serie. */
  chartPoints: 120,
  pieSlices: 24,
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

export type ChartKind = "columnas" | "barras" | "lineas" | "areas" | "torta";
export type SeriesIR = { nombre: string; valores: Array<number | null> };
export type ChartIR = {
  grafica: ChartKind;
  titulo?: string;
  categorias: string[];
  series: SeriesIR[];
  apilada: boolean;
  formato: Fmt;
  decimales: number;
  etiquetas: boolean;
  ejeX?: string;
  ejeY?: string;
  fuente?: string;
};

export type BlockIR =
  | { tipo: "parrafo"; texto: string; estilo: "normal" | "destacado" | "nota" }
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
  rango: { categorias: string; series: string[]; desde: number; hasta: number };
  /** Esquina superior izquierda de la gráfica (columna y fila, desde 1). */
  ancla: { col: number; fila: number };
};
export type SheetIR = { nombre: string; columnas: ColIR[]; filas: SheetCellIR[][]; totales: boolean; graficas: SheetChartIR[] };

export type SlideIR = { diseno: "portada" | "seccion" | "contenido"; titulo: string; subtitulo?: string; puntos: string[]; tabla?: TableIR; grafica?: ChartIR };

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
  secciones: SectionIR[];
  hojas: SheetIR[];
  diapositivas: SlideIR[];
};

/** Colores accesibles y sobrios, los mismos en todos los formatos (contraste de al menos 3:1 sobre blanco en las series). */
export const PALETTE = {
  series: ["1F5FA8", "D9822B", "2E9E83", "8E5BB5", "C2445B", "6B7280", "B8A21E", "3FA7C9", "7A9A2E", "A0527C"],
  ink: "1B2430",
  muted: "5B6572",
  line: "D5DAE1",
  lineSoft: "E8EBF0",
  head: "1F3A5F",
  headInk: "FFFFFF",
  zebra: "F4F6F9",
  callout: "EAF1FA",
  note: "F6F3E8",
  paper: "FFFFFF",
} as const;

export const FONT = "Calibri";

export const seriesColor = (i: number) => PALETTE.series[i % PALETTE.series.length];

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

export type Run = { t: string; b?: boolean; i?: boolean };

const INLINE = /\*\*(.+?)\*\*|(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])/gs;

/** **negrita** y *cursiva* dentro de un texto; todo lo demás es texto tal cual. */
export function parseInline(text: string): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push({ t: text.slice(at, m.index) });
    out.push(m[1] !== undefined ? { t: m[1], b: true } : { t: m[2], i: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: text.slice(at) });
  return out.length ? out : [{ t: text }];
}

/** El texto sin las marcas de negrita y cursiva. */
export const plain = (text: string) => parseInline(text).map((r) => r.t).join("");

/** Letras de columna de Excel: 1 → A, 27 → AA. */
export function colLetter(n: number): string {
  let s = "";
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

/** Número de columna de unas letras (A → 1, AA → 27); 0 si no son letras de columna. */
export function colNumber(letters: string): number {
  if (!/^[A-Z]{1,3}$/.test(letters)) return 0;
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
}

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

/** Texto alternativo de una gráfica para lectores de pantalla: qué es y sus datos. */
export function chartAlt(c: ChartIR, lang: Lang): string {
  const kind: Record<Lang, Record<ChartKind, string>> = {
    es: { columnas: "Gráfica de columnas", barras: "Gráfica de barras", lineas: "Gráfica de líneas", areas: "Gráfica de áreas", torta: "Gráfica de torta" },
    en: { columnas: "Column chart", barras: "Bar chart", lineas: "Line chart", areas: "Area chart", torta: "Pie chart" },
  };
  const head = `${kind[lang][c.grafica]}${c.titulo ? `: ${c.titulo}` : ""}.`;
  const rows = c.categorias.slice(0, 12).map((cat, i) => `${cat}: ${c.series.map((s) => `${c.series.length > 1 ? `${s.nombre} ` : ""}${s.valores[i] == null ? "-" : formatChartValue(s.valores[i] as number, c, lang)}`).join(", ")}`);
  return `${head} ${rows.join("; ")}${c.categorias.length > 12 ? "…" : ""}`.slice(0, 600);
}
