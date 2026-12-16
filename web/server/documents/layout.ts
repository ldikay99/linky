/** Medidas compartidas por los formatos de página (Word y PDF): la hoja, el tamaño de una gráfica y el ancho de cada columna de una tabla. */
import { chartSize } from "../../shared/chartScene.js";
import { formatValue, type ChartIR, type DocIR, type Lang, type TableIR } from "../../shared/documents.js";

/** Una página Carta en puntos, con sus márgenes; las dos orientaciones. */
export type PageSize = { w: number; h: number; side: number; top: number; bottom: number; textW: number; textTwips: number; landscape: boolean };
export function pageOf(doc: Pick<DocIR, "orientacion">, side = 72, top = 72, bottom = 65): PageSize {
  const landscape = doc.orientacion === "horizontal";
  const [w, h] = landscape ? [792, 612] : [612, 792];
  return { w, h, side, top, bottom, textW: w - side * 2, textTwips: (w - side * 2) * 20, landscape };
}

/** Ancho y alto de una gráfica en puntos, en esa página. */
export const chartBox = (c: ChartIR, page: PageSize, scale = 1) => chartSize(c, page.textW, { max: page.landscape ? 560 : undefined, maxH: page.h - page.top - page.bottom - 60, scale });

/** Lo que se deja libre de alto para un diagrama o una imagen: su título, su pie y un poco de aire. */
export const figureRoom = (page: PageSize) => ({ w: page.textW, h: page.h - page.top - page.bottom - 70 });
/** Firmantes por fila según el ancho: tres caben bien en una hoja vertical. */
export const signRows = <T>(list: T[], page: PageSize): T[][] => {
  const per = list.length === 4 ? 2 : page.landscape ? 4 : 3;
  return Array.from({ length: Math.ceil(list.length / per) }, (_, i) => list.slice(i * per, (i + 1) * per));
};

/** Tamaño de letra de una tabla (puntos): con muchas columnas se achica para que ninguna palabra se parta. */
export const tableSize = (t: Pick<TableIR, "columnas">) => (t.columnas.length > 12 ? 7 : t.columnas.length > 9 ? 8 : t.columnas.length > 7 ? 9 : 10);

/**
 * Fracción del ancho para cada columna (suman 1). Primero cada columna recibe lo mínimo para que su encabezado y su palabra más
 * larga no se partan; lo demás se reparte según lo que cada una pide por encima de ese mínimo (texto largo pide más, un número poco).
 */
export function columnShares(t: TableIR, lang: Lang, textW = 468): number[] {
  // Caracteres que caben a lo ancho con la letra de esta tabla.
  const TOTAL = Math.round(textW / (tableSize(t) * 0.53));
  const cols = t.columnas.map((c, j) => {
    const cells = t.filas.slice(0, 80).map((r) => formatValue(r[j] ?? null, c.formato, c.decimales, lang));
    const longest = Math.max(0, ...cells.map((s) => s.length));
    const typical = cells.length ? cells.reduce((n, s) => n + s.length, 0) / cells.length : 0;
    const word = Math.max(0, ...cells.flatMap((s) => s.split(/\s+/).map((w) => w.length)));
    const numeric = c.formato !== "texto";
    const min = Math.max(c.titulo.length * 1.15 + 2, Math.min(numeric ? longest : word, 14) + 2, 6);
    const ideal = Math.max(min, Math.min(numeric ? 18 : 46, Math.max(longest * 0.8, typical * 1.1) + 2));
    return { min, ideal };
  });
  const mins = cols.reduce((n, c) => n + c.min, 0);
  if (mins >= TOTAL) return cols.map((c) => c.min / mins);
  const spare = TOTAL - mins;
  const want = cols.reduce((n, c) => n + (c.ideal - c.min), 0);
  const ideals = cols.reduce((n, c) => n + c.ideal, 0);
  // Cada columna recibe lo que pide por encima de su mínimo; si sobra, el resto se reparte parejo según su tamaño.
  const widths = cols.map((c) => (want >= spare ? c.min + (spare * (c.ideal - c.min)) / want : c.ideal + ((spare - want) * c.ideal) / ideals));
  return widths.map((w) => w / TOTAL);
}
