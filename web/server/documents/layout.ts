/** Medidas compartidas por los formatos de página (Word y PDF): la hoja, el tamaño de una gráfica y el ancho de cada columna de una tabla. */
import { chartSize } from "../../shared/chartScene.js";
import type { ChartIR, DocIR } from "../../shared/documents.js";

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

export { columnShares, tableSize } from "../../shared/tables.js";
