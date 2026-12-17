/**
 * El contenido de un Word, Excel o PowerPoint que subió la persona, en la forma en que Linky arma documentos: con eso se rehace en otro
 * formato sin volver a escribirlo. El diseño original no viaja; lo que no se puede llevar se cuenta en `lost`.
 * Corre en el hilo aislado (ver worker.ts).
 */
import { chartParts } from "./charts.ts";
import { sheetGrid } from "./excel.ts";
import type { Package } from "./package.ts";
import { deckContent } from "./powerpoint.ts";
import { wordContent } from "./word.ts";

export type Content = { titulo?: string; secciones?: unknown[]; hojas?: unknown[]; diapositivas?: unknown[]; lost: string[] };

export function contentOf(pkg: Package, kind: "docx" | "xlsx" | "pptx"): Content {
  if (kind === "docx") return wordContent(pkg);
  if (kind === "pptx") return deckContent(pkg);
  return sheetGrid(pkg);
}

/** Una gráfica ajena como la que Linky sabe armar. null: no guardó sus datos. */
export function chartSpec(pkg: Package, part: string): Record<string, unknown> | null {
  const c = chartParts(pkg, part);
  const known = ["columnas", "barras", "lineas", "areas", "torta", "dona", "dispersion", "combinada"].includes(c.tipo);
  if (!known || !c.series.length || !c.series.some((s) => s.valores.some((v) => v !== null))) return null;
  const n = Math.max(c.categorias.length, ...c.series.map((s) => s.valores.length));
  return {
    grafica: c.tipo === "combinada" ? "columnas" : c.tipo,
    ...(c.titulo ? { titulo: c.titulo.slice(0, 160) } : {}),
    categorias: Array.from({ length: n }, (_, i) => c.categorias[i] || String(i + 1)),
    series: c.series.slice(0, 12).map((s, i) => ({ nombre: s.nombre || `Serie ${i + 1}`, valores: Array.from({ length: n }, (_, k) => s.valores[k] ?? null), ...(c.tipo === "dispersion" && s.x ? { x: Array.from({ length: n }, (_, k) => s.x![k] ?? 0) } : {}) })),
    ...(c.apilada ? { apilada: true } : {}),
    ...(c.porcentual ? { porcentual: true } : {}),
    ...(c.etiquetas ? { etiquetas: true } : {}),
  };
}
