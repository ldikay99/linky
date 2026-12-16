/** Medidas compartidas por los formatos de página (Word y PDF): cuánto ancho le toca a cada columna de una tabla. */
import { formatValue, type Lang, type TableIR } from "../../shared/documents.js";

/** Fracción del ancho para cada columna (suman 1): según el texto más largo y el típico, con tope para no desbalancear. */
export function columnShares(t: TableIR, lang: Lang, minShare = 0.07): number[] {
  const weights = t.columnas.map((c, j) => {
    const texts = [c.titulo, ...t.filas.slice(0, 60).map((r) => formatValue(r[j] ?? null, c.formato, c.decimales, lang))];
    const longest = Math.max(...texts.map((s) => s.length));
    const typical = texts.reduce((n, s) => n + s.length, 0) / texts.length;
    const w = Math.max(longest * 0.55 + typical * 0.45, c.titulo.length * 0.8, 5);
    return Math.min(w, c.formato === "texto" ? 42 : 18);
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  const floor = Math.min(minShare, 1 / t.columnas.length);
  const shares = weights.map((w) => Math.max(floor, w / sum));
  const total = shares.reduce((a, b) => a + b, 0);
  return shares.map((s) => s / total);
}
