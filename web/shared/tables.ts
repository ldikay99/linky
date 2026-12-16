/** Cuánto ancho le toca a cada columna de una tabla, igual en Word, PDF, diapositivas y la vista. */
import { formatValue, type Lang, type TableIR } from "./documents.js";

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
