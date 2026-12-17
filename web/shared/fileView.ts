/**
 * Vista fiel de un archivo: lo que el servidor manda y la interfaz dibuja. El servidor nunca manda HTML: manda nodos
 * (etiqueta, estilo, atributos, hijos) que la interfaz crea uno por uno con una lista corta de etiquetas permitidas, así que un
 * archivo no puede traer scripts ni pedir nada de internet. Todas las medidas van en píxeles a 96 ppp.
 *
 * Un archivo se entrega por partes, en orden, para que la primera página se vea mientras llega lo demás:
 *   doc      «0», «1»…: secciones de Word con sus bloques; la interfaz los reparte en páginas al medirlos.
 *   slides   «0», «1»…: láminas completas.
 *   grid     «0»: las hojas con sus columnas y estilos; «r<hoja>.<bloque>»: filas; «end»: lo que solo se sabe al terminar.
 *   text     «0», «1»…: tramos de líneas.
 *   mail     «0»: encabezados y cuerpo del correo.
 * Las imágenes de adentro van aparte, en «m<n>».
 */
import type { ChartIR } from "./documents";

/** Índice en la lista de estilos que llega con las partes, o -1. */
export type VAttrs = Record<string, string | number> & { chart?: never };
export type VElem = [tag: string, style: number, attrs: VAttrs | { chart: ChartIR; w: number; h: number; font: number } | 0, ...children: VNode[]];
export type VNode = string | VElem;

/** Hoja de papel de una sección. `head` y `foot`: por primera página, páginas pares y las demás. */
export type DocSection = {
  w: number;
  h: number;
  /** Márgenes: arriba, derecha, abajo, izquierda. */
  m: [number, number, number, number];
  header: number;
  footer: number;
  cols: number;
  gap: number;
  colLine?: boolean;
  /** Sigue en la misma página que la anterior. */
  flow?: boolean;
  /** La sección empieza en página par o impar. */
  parity?: "even" | "odd";
  head: Partial<Record<"first" | "even" | "default", VNode[]>>;
  foot: Partial<Record<"first" | "even" | "default", VNode[]>>;
  first?: boolean;
  evenOdd?: boolean;
  start?: number;
  numFmt?: string;
  background?: string;
  borders?: string;
};
/** Una sección que empieza o un bloque de la sección en curso (con las notas al pie que cita). */
export type DocItem = { s: DocSection } | { b: VNode; n?: Array<{ id: string; b: VNode[] }> };

export type DocPart = { kind: "doc"; styles: string[]; items: DocItem[]; more: boolean; notes?: string[] };
export type Slide = { body: VNode[]; background: VNode[]; hidden?: boolean; title: string; notes?: string };
export type SlidesPart = { kind: "slides"; w: number; h: number; total: number; styles: string[]; slides: Slide[]; more: boolean; notes?: string[] };

/** Celda: columna, estilo, texto a la vista y, si hace falta, sus partes con formato, un enlace o el color que da una condición. */
export type GridCell = [col: number, style: number, text: string, extra?: { r?: VNode[]; h?: string; s?: string; bar?: [number, string]; n?: 1 }];
/** Fila: número (desde 0), alto (0: el de la hoja; -1: oculta) y celdas. */
export type GridRow = [row: number, height: number, cells: GridCell[]];
export type GridSheet = {
  name: string;
  /** Filas y columnas con contenido que se sabe de entrada (en un archivo grande puede corregirse al terminar). */
  rows: number;
  cols: number;
  rowH: number;
  colW: number;
  /** Anchos propios: desde, hasta, ancho (0: oculta) y estilo. */
  widths: Array<[from: number, to: number, w: number, style: number]>;
  freeze: [rows: number, cols: number];
  lines: boolean;
  tab?: string;
  hidden?: boolean;
  /** Plana: datos sin formato (CSV, Excel antiguo, OpenDocument). */
  plain?: boolean;
};
export type GridEnd = {
  rows: number;
  cols: number;
  /** Altos propios de filas fuera de lo normal: fila, alto. */
  heights: Array<[number, number]>;
  merges: Array<[r1: number, c1: number, r2: number, c2: number]>;
  objects: Array<{ from: [col: number, dx: number, row: number, dy: number]; to?: [col: number, dx: number, row: number, dy: number]; size?: [number, number]; node: VNode }>;
  /** La hoja siguió y no se muestra completa. */
  cut?: boolean;
};
export const GRID_BLOCK = 200;
/** Los bloques de una hoja se piden en cualquier orden: cada parte trae los estilos que usa, por su número. */
export type StyleMap = Record<number, string>;
export type GridPart = { kind: "grid"; styles: StyleMap; sheets: GridSheet[]; active: number; notes?: string[] };
export type GridRows = { styles?: StyleMap; rows: GridRow[] };
export type GridEnds = { styles: StyleMap; ends: GridEnd[]; notes?: string[] };
export type TextPart = { kind: "text"; from: number; lines: string[]; language: string; more: boolean; notes?: string[] };
export type MailPart = { kind: "mail"; head: Array<[string, string]>; body?: VNode[]; styles?: string[]; text: string; files: Array<{ name: string; type: string }>; notes?: string[] };
export type NoView = { kind: "none"; reason: string };

export type ViewPart = DocPart | SlidesPart | GridPart | TextPart | MailPart | NoView;
export type GridHit = [sheet: number, row: number, col: number];

/** Lo que se sabe de un HTML antes de mostrarlo (server/files/html/page.ts). */
export type PageInfo = {
  title: string;
  /** Láminas reconocidas, si es una presentación. */
  deck: { kind: string; n: number } | null;
  /** Guiones propios: no corren. */
  scripts: number;
  /** Lo que usa y no viene en el archivo. */
  missing: string[];
  missingMore: number;
  links: number;
  forms: number;
  /** La hizo Linky: su guion es conocido y sí corre. */
  own: boolean;
};
