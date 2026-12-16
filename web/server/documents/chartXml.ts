/**
 * Gráficas nativas de Office (DrawingML): la misma definición sirve en Word, Excel y PowerPoint. La persona puede abrir la
 * gráfica, cambiar datos, colores y tipo desde su programa. Los datos viven en un libro de Excel (el de la hoja, o uno
 * pequeño incrustado en Word y PowerPoint) y la gráfica guarda además una copia para dibujarse sin abrirlo.
 */
import { FONT, PALETTE, seriesColor, type ChartIR, type Lang } from "../../shared/documents.js";
import { NS, XML, chartNumFmt, esc } from "./ooxml.js";

export type ChartRefs = {
  /** Referencia al rango de categorías, por ejemplo `'Datos'!$A$2:$A$7`. */
  cats: string;
  series: Array<{ name: string; values: string }>;
};

const solid = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const line = (rgb: string, w = 9525) => `<a:ln w="${w}">${solid(rgb)}</a:ln>`;
const noLine = '<a:ln><a:noFill/></a:ln>';

const txPr = (sz: number, rgb: string = PALETTE.muted, bold = false, rot?: number) =>
  `<c:txPr><a:bodyPr${rot !== undefined ? ` rot="${rot}" vert="horz"` : ""}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${bold ? 1 : 0}">${solid(rgb)}<a:latin typeface="${FONT}"/><a:cs typeface="${FONT}"/></a:defRPr></a:pPr><a:endParaRPr lang="es-CO"/></a:p></c:txPr>`;

function richTitle(text: string, sz: number, bold: boolean, lang: Lang, rot?: number): string {
  const rpr = `lang="${lang === "es" ? "es-CO" : "en-US"}" sz="${sz}" b="${bold ? 1 : 0}"`;
  return `<c:title><c:tx><c:rich><a:bodyPr${rot !== undefined ? ` rot="${rot}" vert="horz"` : ""}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${bold ? 1 : 0}">${solid(PALETTE.ink)}<a:latin typeface="${FONT}"/></a:defRPr></a:pPr><a:r><a:rPr ${rpr}>${solid(bold ? PALETTE.ink : PALETTE.muted)}<a:latin typeface="${FONT}"/></a:rPr><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
}

const strCache = (values: string[]) => `<c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:strCache>`;
const numCache = (values: Array<number | null>, code: string) =>
  `<c:numCache><c:formatCode>${esc(code)}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((v, i) => (v === null ? "" : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join("")}</c:numCache>`;

function dataLabels(c: ChartIR, code: string, pos: string | null, percent = false): string {
  if (!c.etiquetas) return "";
  return `<c:dLbls><c:numFmt formatCode="${esc(code)}" sourceLinked="0"/><c:spPr><a:noFill/>${noLine}</c:spPr>${txPr(900, PALETTE.ink)}${pos ? `<c:dLblPos val="${pos}"/>` : ""}<c:showLegendKey val="0"/><c:showVal val="${percent ? 0 : 1}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${percent ? 1 : 0}"/><c:showBubbleSize val="0"/>${percent ? '<c:showLeaderLines val="1"/>' : ""}</c:dLbls>`;
}

/** El XML de la parte de gráfica. `external`: id de la relación al libro incrustado (Word y PowerPoint). */
export function chartXml(c: ChartIR, refs: ChartRefs, o: { lang: Lang; showTitle: boolean; external?: string }): string {
  const code = chartNumFmt(c, o.lang);
  const kind = c.grafica;
  const horizontal = kind === "barras";
  const stacked = c.apilada && (kind === "columnas" || kind === "barras" || kind === "areas");
  const lang = o.lang === "es" ? "es-CO" : "en-US";

  const sers = c.series
    .map((s, i) => {
      const color = seriesColor(i);
      const tx = `<c:tx><c:strRef><c:f>${esc(refs.series[i].name)}</c:f>${strCache([s.nombre])}</c:strRef></c:tx>`;
      const cat = `<c:cat><c:strRef><c:f>${esc(refs.cats)}</c:f>${strCache(c.categorias)}</c:strRef></c:cat>`;
      const val = `<c:val><c:numRef><c:f>${esc(refs.series[i].values)}</c:f>${numCache(s.valores, code)}</c:numRef></c:val>`;
      const head = `<c:idx val="${i}"/><c:order val="${i}"/>${tx}`;
      if (kind === "columnas" || kind === "barras") {
        return `<c:ser>${head}<c:spPr>${solid(color)}${noLine}</c:spPr><c:invertIfNegative val="0"/>${dataLabels(c, code, stacked ? "ctr" : "outEnd")}${cat}${val}</c:ser>`;
      }
      if (kind === "lineas") {
        return `<c:ser>${head}<c:spPr><a:ln w="28575" cap="rnd">${solid(color)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${solid(color)}${line("FFFFFF", 9525)}</c:spPr></c:marker>${dataLabels(c, code, "t")}${cat}${val}<c:smooth val="0"/></c:ser>`;
      }
      if (kind === "areas") {
        return `<c:ser>${head}<c:spPr><a:solidFill><a:srgbClr val="${color}"><a:alpha val="${stacked ? 90000 : 55000}"/></a:srgbClr></a:solidFill><a:ln w="19050">${solid(color)}</a:ln></c:spPr>${dataLabels(c, code, null)}${cat}${val}</c:ser>`;
      }
      // torta: un color por porción
      const pts = c.categorias.map((_, k) => `<c:dPt><c:idx val="${k}"/><c:bubble3D val="0"/><c:spPr>${solid(seriesColor(k))}${line("FFFFFF", 19050)}</c:spPr></c:dPt>`).join("");
      return `<c:ser>${head}${pts}${dataLabels(c, "0.0%", "outEnd", true)}${cat}${val}</c:ser>`;
    })
    .join("");

  const AX_CAT = "50010001";
  const AX_VAL = "50010002";
  let plot: string;
  if (kind === "torta") {
    plot = `<c:pieChart><c:varyColors val="1"/>${sers}<c:firstSliceAng val="0"/></c:pieChart>`;
  } else {
    const group = stacked ? "stacked" : kind === "columnas" || kind === "barras" ? "clustered" : "standard";
    const axes = `<c:axId val="${AX_CAT}"/><c:axId val="${AX_VAL}"/>`;
    const chart =
      kind === "columnas" || kind === "barras"
        ? `<c:barChart><c:barDir val="${horizontal ? "bar" : "col"}"/><c:grouping val="${group}"/><c:varyColors val="0"/>${sers}<c:gapWidth val="${c.series.length > 1 ? 70 : 55}"/>${stacked ? '<c:overlap val="100"/>' : ""}${axes}</c:barChart>`
        : kind === "lineas"
          ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/>${axes}</c:lineChart>`
          : `<c:areaChart><c:grouping val="${stacked ? "stacked" : "standard"}"/><c:varyColors val="0"/>${sers}${axes}</c:areaChart>`;
    // Con números enteros y un rango corto, el eje avanza de 1 en 1 (sin marcas de 0,5 que se leen repetidas).
    const flat = c.series.flatMap((s) => s.valores).filter((v): v is number => v !== null);
    const span = flat.length ? Math.max(...flat, 0) - Math.min(...flat, 0) : 0;
    // El largo de una barra (o la altura de un área) es el dato: el eje parte de cero. Office lo recorta solo si no se fija.
    const zero = kind === "lineas" || !flat.length ? "" : flat.every((v) => v >= 0) ? '<c:min val="0"/>' : flat.every((v) => v <= 0) ? '<c:max val="0"/>' : "";
    const unit = c.formato === "entero" && span > 0 && span < 10 ? '<c:majorUnit val="1"/>' : "";
    const catTitle = c.ejeX ? richTitle(c.ejeX, 1000, false, o.lang) : "";
    const valTitle = c.ejeY ? richTitle(c.ejeY, 1000, false, o.lang, horizontal ? undefined : -5400000) : "";
    plot =
      chart +
      `<c:catAx><c:axId val="${AX_CAT}"/><c:scaling><c:orientation val="${horizontal ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "l" : "b"}"/>${catTitle}<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr>${line(PALETTE.line)}</c:spPr>${txPr(1000)}<c:crossAx val="${AX_VAL}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
      `<c:valAx><c:axId val="${AX_VAL}"/><c:scaling><c:orientation val="minMax"/>${zero}</c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "b" : "l"}"/><c:majorGridlines><c:spPr>${line(PALETTE.lineSoft, 6350)}</c:spPr></c:majorGridlines>${valTitle}<c:numFmt formatCode="${esc(code)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr>${noLine}</c:spPr>${txPr(1000)}<c:crossAx val="${AX_CAT}"/><c:crosses val="${horizontal ? "max" : "autoZero"}"/><c:crossBetween val="${kind === "areas" ? "midCat" : "between"}"/>${unit}</c:valAx>`;
  }

  const legend = kind === "torta" || c.series.length > 1 ? `<c:legend><c:legendPos val="${kind === "torta" ? "r" : "b"}"/><c:overlay val="0"/>${txPr(1000, PALETTE.ink)}</c:legend>` : "";
  const title = o.showTitle && c.titulo ? richTitle(c.titulo, 1300, true, o.lang) : "";
  return (
    `${XML}<c:chartSpace xmlns:c="${NS.c}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><c:date1904 val="0"/><c:lang val="${lang}"/><c:roundedCorners val="0"/>` +
    `<c:chart>${title}<c:autoTitleDeleted val="${title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/>${noLine}</c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr>${solid(PALETTE.paper)}${noLine}</c:spPr>${txPr(1000)}` +
    `${o.external ? `<c:externalData r:id="${o.external}"><c:autoUpdate val="0"/></c:externalData>` : ""}</c:chartSpace>`
  );
}

/** `'Hoja'!$B$2:$B$7` (con apóstrofos si el nombre lo pide). */
export function absRange(sheet: string, col: string, from: number, to: number): string {
  const name = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`;
  return from === to ? `${name}!$${col}$${from}` : `${name}!$${col}$${from}:$${col}$${to}`;
}
