/**
 * Gráficas nativas de Office (DrawingML): la misma definición sirve en Word, Excel y PowerPoint. La persona puede abrir la
 * gráfica, cambiar datos, colores y tipo desde su programa. Los datos viven en un libro de Excel (el de la hoja, o uno
 * pequeño incrustado en Word y PowerPoint) y la gráfica guarda además una copia para dibujarse sin abrirlo.
 */
import { contrast } from "../../shared/colors.js";
import { chartColor, formatChartValue, formatValue, isRound, legendOf, seriesKind, type ChartIR, type Fmt, type Lang, type Theme } from "../../shared/documents.js";
import { waterfall, waterfallColors } from "../../shared/chartScene.js";
import { NS, XML, chartNumFmt, esc } from "./ooxml.js";

/** Una columna de datos tal como la lee la gráfica nativa. */
export type DataColumn = { nombre: string; valores: Array<number | null>; formato: Fmt; decimales: number };
/** Los datos de una gráfica como tabla: categorías (o la X de una dispersión) y una columna por serie nativa. */
export type ChartData = { categorias: string[] | null; columnas: DataColumn[]; /** Columna de X de cada serie (dispersión). */ x?: number[] };

export type ChartRefs = {
  /** Referencia al rango de categorías, por ejemplo `'Datos'!$A$2:$A$7`. */
  cats: string;
  series: Array<{ name: string; values: string; x?: string }>;
};

/** Partes de una cascada: una base invisible y, encima, lo que sube, lo que baja y los totales (bajo cero, aparte). */
type Step = { name: string; color: string; valores: Array<number | null>; hidden?: boolean; twin?: boolean };
function steps(c: ChartIR, lang: Lang): Step[] {
  const [up, down, tot] = waterfallColors(c);
  const n = lang === "es" ? ["Base", "Aumento", "Disminución", "Total"] : ["Base", "Increase", "Decrease", "Total"];
  const base: Array<number | null> = [];
  const pos: Array<Array<number | null>> = [[], [], []];
  const neg: Array<Array<number | null>> = [[], [], []];
  for (const b of waterfall(c)) {
    const [lo, hi] = [Math.min(b.from, b.to), Math.max(b.from, b.to)];
    const k = b.total ? 2 : b.to >= b.from ? 0 : 1;
    base.push(lo >= 0 ? lo : hi <= 0 ? hi : 0);
    for (const i of [0, 1, 2]) {
      pos[i].push(i === k && hi > 0 ? round12(hi - Math.max(lo, 0)) : null);
      neg[i].push(i === k && lo < 0 ? round12(lo - Math.min(hi, 0)) : null);
    }
  }
  const colors = [up, down, tot];
  return [
    { name: n[0], color: "FFFFFF", valores: base.map((v) => (v === null ? null : round12(v))), hidden: true },
    ...pos.flatMap((v, i) => (v.some((x) => x !== null) ? [{ name: n[i + 1], color: colors[i], valores: v }] : [])),
    ...neg.flatMap((v, i) => (v.some((x) => x !== null) ? [{ name: `${n[i + 1]} (−)`, color: colors[i], valores: v, twin: pos[i].some((x) => x !== null) }] : [])),
  ];
}
const round12 = (v: number) => Number(v.toPrecision(12));

export function chartData(c: ChartIR, lang: Lang): ChartData {
  if (c.grafica === "cascada") return { categorias: c.categorias, columnas: steps(c, lang).map((s) => ({ nombre: s.name, valores: s.valores, formato: c.formato, decimales: c.decimales })) };
  if (c.grafica === "dispersion") {
    const columnas: DataColumn[] = [];
    const x: number[] = [];
    c.series.forEach((s, i) => {
      const before = c.series.findIndex((o, k) => k < i && JSON.stringify(o.x) === JSON.stringify(s.x));
      if (before >= 0) x.push(x[before]);
      else {
        x.push(columnas.length);
        columnas.push({ nombre: c.ejeX ?? "X", valores: s.x!, formato: s.x!.every(Number.isInteger) ? "entero" : "decimal", decimales: s.x!.every(Number.isInteger) ? 0 : 2 });
      }
      columnas.push({ nombre: s.nombre, valores: s.valores, formato: c.formato, decimales: c.decimales });
    });
    return { categorias: null, columnas, x };
  }
  return { categorias: c.categorias, columnas: c.series.map((s) => ({ nombre: s.nombre, valores: s.valores, ...(s.eje2 && c.formato2 ? c.formato2 : { formato: c.formato, decimales: c.decimales }) })) };
}
/** Las columnas de `chartData` que son una serie (en una dispersión, las que no son X). */
export const valueColumns = (d: ChartData) => d.columnas.flatMap((_, i) => (d.x?.includes(i) ? [] : [i]));

const solid = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const line = (rgb: string, w = 9525) => `<a:ln w="${w}">${solid(rgb)}</a:ln>`;
const noLine = "<a:ln><a:noFill/></a:ln>";

const strCache = (values: string[]) => `<c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:strCache>`;
const numCache = (values: Array<number | null>, code: string) =>
  `<c:numCache><c:formatCode>${esc(code)}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((v, i) => (v === null ? "" : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join("")}</c:numCache>`;

const AXES = { cat: "50010001", val: "50010002", cat2: "50010003", val2: "50010004" } as const;

/** El XML de la parte de gráfica. `external`: id de la relación al libro incrustado (Word y PowerPoint). `scale`: tamaño de la letra. */
export function chartXml(c: ChartIR, refs: ChartRefs, o: { lang: Lang; theme: Theme; showTitle: boolean; external?: string; scale?: number }): string {
  const { theme, lang } = o;
  const k = o.scale ?? 1;
  const sz = (n: number) => Math.round((n * k) / 50) * 50;
  const code = chartNumFmt(c, lang);
  const code2 = c.formato2 ? chartNumFmt(c.formato2, lang) : code;
  const kind = c.grafica;
  const horizontal = kind === "barras";
  const stacked = c.apilada && kind !== "lineas";
  const locale = lang === "es" ? "es-CO" : "en-US";
  const face = `<a:latin typeface="${theme.font}"/><a:cs typeface="${theme.font}"/>`;

  const txPr = (size: number, rgb: string = theme.muted, bold = false, rot?: number) =>
    `<c:txPr><a:bodyPr${rot !== undefined ? ` rot="${rot}" vert="horz"` : ""}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz(size)}" b="${bold ? 1 : 0}">${solid(rgb)}${face}</a:defRPr></a:pPr><a:endParaRPr lang="${locale}"/></a:p></c:txPr>`;
  const richTitle = (text: string, size: number, bold: boolean, rot?: number) => {
    const ink = bold ? theme.ink : theme.muted;
    return `<c:title><c:tx><c:rich><a:bodyPr${rot !== undefined ? ` rot="${rot}" vert="horz"` : ""}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz(size)}" b="${bold ? 1 : 0}">${solid(ink)}${face}</a:defRPr></a:pPr><a:r><a:rPr lang="${locale}" sz="${sz(size)}" b="${bold ? 1 : 0}">${solid(ink)}${face}</a:rPr><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  };

  // ---- etiquetas
  const flags = (show: "valor" | "porcentaje" | "nombre") =>
    `<c:showLegendKey val="0"/><c:showVal val="${show === "valor" ? 1 : 0}"/><c:showCatName val="${show === "nombre" ? 1 : 0}"/><c:showSerName val="0"/><c:showPercent val="${show === "porcentaje" ? 1 : 0}"/><c:showBubbleSize val="0"/>`;
  const common = (fmt: string, ink: string, pos: string | null, show: "valor" | "porcentaje" | "nombre", bold = false) =>
    `<c:numFmt formatCode="${esc(fmt)}" sourceLinked="0"/><c:spPr><a:noFill/>${noLine}</c:spPr>${txPr(900, ink, bold)}${pos ? `<c:dLblPos val="${pos}"/>` : ""}${flags(show)}`;
  /** Etiquetas con el texto escrito (lo que Office no calcula solo: el porcentaje de una barra, el paso de una cascada). */
  const written = (texts: Array<string | null>, ink: string, pos: string | null) =>
    `<c:dLbls>${texts
      .map((t, i) =>
        t === null
          ? `<c:dLbl><c:idx val="${i}"/><c:delete val="1"/></c:dLbl>`
          : `<c:dLbl><c:idx val="${i}"/><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="${locale}" sz="${sz(900)}" b="0">${solid(ink)}${face}</a:rPr><a:t>${esc(t)}</a:t></a:r></a:p></c:rich></c:tx>${pos ? `<c:dLblPos val="${pos}"/>` : ""}${flags("valor")}</c:dLbl>`,
      )
      .join("")}${common("General", ink, pos, "valor")}</c:dLbls>`;
  const inkFor = (bg: string) => (contrast(bg, "FFFFFF") >= 3 ? "FFFFFF" : theme.ink);
  const barSeries = c.series.flatMap((_, i) => (seriesKind(c, i) === "columnas" ? [i] : []));
  const labels = (i: number, pos: string | null, ink: string, bold = false): string => {
    if (!c.etiquetas) return "";
    const fmt = c.series[i].eje2 ? code2 : code;
    if (c.etiqueta === "porcentaje" || (c.porcentual && !c.etiqueta)) {
      const sum = (p: number) => barSeries.reduce((n, j) => n + Math.abs(c.series[j].valores[p] ?? 0), 0);
      const total = c.series[i].valores.reduce<number>((n, v) => n + Math.abs(v ?? 0), 0);
      const whole = (p: number) => (c.series.length > 1 ? sum(p) : total);
      return written(c.series[i].valores.map((v, p) => (v === null || !whole(p) ? null : formatValue(v / whole(p), "porcentaje", c.porcentual ? 0 : 1, lang))), ink, pos);
    }
    return `<c:dLbls>${common(fmt, ink, pos, c.etiqueta ?? "valor", bold)}</c:dLbls>`;
  };

  // ---- series
  const head = (n: number, name: string) => `<c:idx val="${n}"/><c:order val="${n}"/><c:tx><c:strRef><c:f>${esc(refs.series[n].name)}</c:f>${strCache([name])}</c:strRef></c:tx>`;
  const cat = `<c:cat><c:strRef><c:f>${esc(refs.cats)}</c:f>${strCache(c.categorias)}</c:strRef></c:cat>`;
  const values = (n: number, v: Array<number | null>, fmt: string) => `<c:val><c:numRef><c:f>${esc(refs.series[n].values)}</c:f>${numCache(v, fmt)}</c:numRef></c:val>`;

  // Con líneas encima, el valor de cada barra va dentro, al pie: arriba chocaría con ellas.
  const lined = c.series.some((_, i) => seriesKind(c, i) === "lineas");
  const bar = (i: number) => {
    const s = c.series[i];
    const color = chartColor(c, i, 0);
    const edge = kind === "histograma" ? line("FFFFFF", 9525) : noLine;
    const pts = c.porPunto ? s.valores.map((_, p) => `<c:dPt><c:idx val="${p}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr>${solid(chartColor(c, i, p))}${edge}</c:spPr></c:dPt>`).join("") : "";
    return `<c:ser>${head(i, s.nombre)}<c:spPr>${solid(color)}${edge}</c:spPr><c:invertIfNegative val="0"/>${pts}${labels(i, stacked ? "ctr" : lined ? "inBase" : "outEnd", stacked || lined ? inkFor(color) : theme.ink, stacked)}${cat}${values(i, s.valores, s.eje2 ? code2 : code)}</c:ser>`;
  };
  const lineSer = (i: number) => {
    const s = c.series[i];
    const color = chartColor(c, i, 0);
    const mark = s.valores.length <= 60 ? `<c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${solid(color)}${line("FFFFFF", 9525)}</c:spPr></c:marker>` : '<c:marker><c:symbol val="none"/></c:marker>';
    return `<c:ser>${head(i, s.nombre)}<c:spPr><a:ln w="28575" cap="rnd">${solid(color)}<a:round/></a:ln></c:spPr>${mark}${labels(i, "t", theme.ink)}${cat}${values(i, s.valores, s.eje2 ? code2 : code)}<c:smooth val="0"/></c:ser>`;
  };
  const areaSer = (i: number) => {
    const s = c.series[i];
    const color = chartColor(c, i, 0);
    return `<c:ser>${head(i, s.nombre)}<c:spPr><a:solidFill><a:srgbClr val="${color}"><a:alpha val="${stacked ? 90000 : 55000}"/></a:srgbClr></a:solidFill><a:ln w="19050">${solid(color)}</a:ln></c:spPr>${labels(i, null, theme.ink)}${cat}${values(i, s.valores, s.eje2 ? code2 : code)}</c:ser>`;
  };

  // ---- ejes
  const flat = c.series.flatMap((s, i) => (seriesKind(c, i) === "lineas" ? [] : s.valores)).filter((v): v is number => v !== null);
  const scaling = (own: boolean, idx: number[]) => {
    const nums = idx.flatMap((i) => c.series[i].valores).filter((v): v is number => v !== null);
    // El largo de una barra (o la altura de un área) es el dato: el eje parte de cero. Office lo recorta solo si no se fija.
    const solidKind = idx.some((i) => seriesKind(c, i) !== "lineas") && kind !== "dispersion" && kind !== "cascada";
    const max = own && c.maximo !== undefined ? c.maximo : solidKind && nums.length && nums.every((v) => v <= 0) ? 0 : null;
    const min = own && c.minimo !== undefined ? c.minimo : solidKind && nums.length && nums.every((v) => v >= 0) ? 0 : null;
    return `${max !== null ? `<c:max val="${max}"/>` : ""}${min !== null ? `<c:min val="${min}"/>` : ""}`;
  };
  const grid = c.cuadricula === false ? "" : `<c:majorGridlines><c:spPr>${line(theme.lineSoft, 6350)}</c:spPr></c:majorGridlines>`;
  const ticks = '<c:majorTickMark val="none"/><c:minorTickMark val="none"/>';
  const catAx = (id: string, cross: string, hidden = false) =>
    `<c:catAx><c:axId val="${id}"/><c:scaling><c:orientation val="${horizontal ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="${hidden ? 1 : 0}"/><c:axPos val="${horizontal ? "l" : "b"}"/>${!hidden && c.ejeX ? richTitle(c.ejeX, 1000, false, horizontal ? -5400000 : undefined) : ""}<c:numFmt formatCode="General" sourceLinked="0"/>${ticks}<c:tickLblPos val="low"/><c:spPr>${line(theme.line)}</c:spPr>${txPr(1000)}<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
  const valAx = (a: { id: string; cross: string; pos: string; title?: string; code: string; scale: string; grid: string; crosses: string; between?: string; unit?: string; rot?: number }) =>
    `<c:valAx><c:axId val="${a.id}"/><c:scaling><c:orientation val="minMax"/>${a.scale}</c:scaling><c:delete val="0"/><c:axPos val="${a.pos}"/>${a.grid}${a.title ? richTitle(a.title, 1000, false, a.rot) : ""}<c:numFmt formatCode="${esc(a.code)}" sourceLinked="0"/>${ticks}<c:tickLblPos val="nextTo"/><c:spPr>${noLine}</c:spPr>${txPr(1000)}<c:crossAx val="${a.cross}"/><c:crosses val="${a.crosses}"/><c:crossBetween val="${a.between ?? "between"}"/>${a.unit ?? ""}</c:valAx>`;

  let plot: string;
  const hiddenLegend: number[] = [];
  if (isRound(kind)) {
    const s = c.series[0];
    const pts = c.categorias.map((_, p) => `<c:dPt><c:idx val="${p}"/><c:bubble3D val="0"/><c:spPr>${solid(chartColor(c, 0, p))}${line("FFFFFF", 19050)}</c:spPr></c:dPt>`).join("");
    const show = c.etiqueta ?? "porcentaje";
    const fmt = show === "porcentaje" ? (lang === "es" ? "0.0%" : "0.0%") : code;
    const total = s.valores.reduce<number>((n, v) => n + (v ?? 0), 0);
    const dona = kind === "dona";
    // En la dona la etiqueta va dentro del anillo: cada una con la tinta que se lee sobre su color, y ninguna en las muy chicas.
    const each = dona
      ? s.valores.map((v, p) => (!v || !total || v / total < 0.04 ? `<c:dLbl><c:idx val="${p}"/><c:delete val="1"/></c:dLbl>` : `<c:dLbl><c:idx val="${p}"/>${common(fmt, inkFor(chartColor(c, 0, p)), null, show, true)}</c:dLbl>`)).join("")
      : s.valores.map((v, p) => (!v || !total || v / total < 0.025 ? `<c:dLbl><c:idx val="${p}"/><c:delete val="1"/></c:dLbl>` : "")).join("");
    const lbl = c.etiquetas ? `<c:dLbls>${each}${common(fmt, theme.ink, dona ? null : "outEnd", show)}<c:showLeaderLines val="1"/></c:dLbls>` : "";
    const ser = `<c:ser>${head(0, s.nombre)}${pts}${lbl}${cat}${values(0, s.valores, code)}</c:ser>`;
    plot = dona ? `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="58"/></c:doughnutChart>` : `<c:pieChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/></c:pieChart>`;
  } else if (kind === "dispersion") {
    const sers = c.series
      .map((s, i) => {
        const color = chartColor(c, i, i);
        return `<c:ser>${head(i, s.nombre)}<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="${s.valores.length > 200 ? 4 : 7}"/><c:spPr>${solid(color)}${line("FFFFFF", 6350)}</c:spPr></c:marker>${c.etiquetas && s.valores.length <= 200 ? labels(i, "t", theme.ink) : ""}<c:xVal><c:numRef><c:f>${esc(refs.series[i].x ?? refs.cats)}</c:f>${numCache(s.x!, "General")}</c:numRef></c:xVal><c:yVal><c:numRef><c:f>${esc(refs.series[i].values)}</c:f>${numCache(s.valores, code)}</c:numRef></c:yVal><c:smooth val="0"/></c:ser>`;
      })
      .join("");
    plot =
      `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${sers}<c:axId val="${AXES.cat}"/><c:axId val="${AXES.val}"/></c:scatterChart>` +
      valAx({ id: AXES.cat, cross: AXES.val, pos: "b", title: c.ejeX, code: "General", scale: "", grid, crosses: "min", between: "midCat" }).replace(`<c:spPr>${noLine}</c:spPr>`, `<c:spPr>${line(theme.line)}</c:spPr>`) +
      valAx({ id: AXES.val, cross: AXES.cat, pos: "l", title: c.ejeY, code, scale: scaling(true, c.series.map((_, i) => i)), grid, crosses: "min", between: "midCat", rot: -5400000 });
  } else if (kind === "cascada") {
    const parts = steps(c, lang);
    const real = waterfall(c);
    const sers = parts
      .map((p, i) => {
        if (p.hidden || p.twin) hiddenLegend.push(i);
        const texts = p.valores.map((v, q) => (v === null || (p.twin && (parts.find((x) => x !== p && x.color === p.color)?.valores[q] ?? null) !== null) ? null : formatChartValue(real[q].value, c, lang)));
        return `<c:ser>${head(i, p.name)}<c:spPr>${p.hidden ? "<a:noFill/>" : solid(p.color)}${noLine}</c:spPr><c:invertIfNegative val="0"/>${!p.hidden && c.etiquetas ? written(texts, inkFor(p.color), "ctr") : ""}${cat}${values(i, p.valores, code)}</c:ser>`;
      })
      .join("");
    plot =
      `<c:barChart><c:barDir val="col"/><c:grouping val="stacked"/><c:varyColors val="0"/>${sers}<c:gapWidth val="40"/><c:overlap val="100"/><c:axId val="${AXES.cat}"/><c:axId val="${AXES.val}"/></c:barChart>` +
      catAx(AXES.cat, AXES.val) +
      valAx({ id: AXES.val, cross: AXES.cat, pos: "l", title: c.ejeY, code, scale: scaling(true, []), grid, crosses: "autoZero", rot: -5400000 });
  } else {
    const group = c.porcentual ? "percentStacked" : stacked ? "stacked" : null;
    const groups: string[] = [];
    const second = horizontal ? [] : c.series.flatMap((s, i) => (s.eje2 ? [i] : []));
    const first = c.series.flatMap((_, i) => (second.includes(i) ? [] : [i]));
    const draw = (idx: number[], axes: string) => {
      const of = (t: string) => idx.filter((i) => seriesKind(c, i) === t);
      const [areas, bars, lines] = [of("areas"), of("columnas"), of("lineas")];
      if (areas.length) groups.push(`<c:areaChart><c:grouping val="${group ?? "standard"}"/><c:varyColors val="0"/>${areas.map(areaSer).join("")}${axes}</c:areaChart>`);
      if (bars.length)
        groups.push(
          `<c:barChart><c:barDir val="${horizontal ? "bar" : "col"}"/><c:grouping val="${group ?? "clustered"}"/><c:varyColors val="0"/>${bars.map(bar).join("")}<c:gapWidth val="${kind === "histograma" ? 0 : bars.length > 1 && !stacked ? 70 : 55}"/>${stacked ? '<c:overlap val="100"/>' : ""}${axes}</c:barChart>`,
        );
      if (lines.length) groups.push(`<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${lines.map(lineSer).join("")}<c:marker val="1"/>${axes}</c:lineChart>`);
    };
    const main = first.length ? first : second;
    const other = first.length ? second : [];
    draw(main, `<c:axId val="${AXES.cat}"/><c:axId val="${AXES.val}"/>`);
    if (other.length) draw(other, `<c:axId val="${AXES.cat2}"/><c:axId val="${AXES.val2}"/>`);
    // Con números enteros y un rango corto, el eje avanza de 1 en 1 (sin marcas de 0,5 que se leen repetidas).
    const nums = main.flatMap((i) => c.series[i].valores).filter((v): v is number => v !== null);
    const span = nums.length ? Math.max(...nums, 0) - Math.min(...nums, 0) : 0;
    const unit = c.formato === "entero" && !c.porcentual && span > 0 && span < 10 ? '<c:majorUnit val="1"/>' : "";
    const between = flat.length && main.every((i) => seriesKind(c, i) === "areas") ? "midCat" : "between";
    plot =
      groups.join("") +
      catAx(AXES.cat, AXES.val) +
      valAx({ id: AXES.val, cross: AXES.cat, pos: horizontal ? "b" : "l", title: c.ejeY, code: c.porcentual ? "0%" : code, scale: c.porcentual ? "" : scaling(true, main), grid, crosses: horizontal ? "max" : "autoZero", between, unit, rot: horizontal ? undefined : -5400000 }) +
      (other.length ? catAx(AXES.cat2, AXES.val2, true) + valAx({ id: AXES.val2, cross: AXES.cat2, pos: "r", title: c.ejeY2, code: code2, scale: scaling(false, other), grid: "", crosses: "max", rot: -5400000 }) : "");
  }

  const pos = { abajo: "b", arriba: "t", derecha: "r", izquierda: "l", no: "" }[kind === "cascada" && !c.leyenda ? "abajo" : legendOf(c)];
  const legend = pos ? `<c:legend><c:legendPos val="${pos}"/>${hiddenLegend.map((i) => `<c:legendEntry><c:idx val="${i}"/><c:delete val="1"/></c:legendEntry>`).join("")}<c:overlay val="0"/>${txPr(1000, theme.ink)}</c:legend>` : "";
  const title = o.showTitle && c.titulo ? richTitle(c.titulo, 1300, true) : "";
  return (
    `${XML}<c:chartSpace xmlns:c="${NS.c}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><c:date1904 val="0"/><c:lang val="${locale}"/><c:roundedCorners val="0"/>` +
    `<c:chart>${title}<c:autoTitleDeleted val="${title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/>${noLine}</c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr>${solid(theme.paper)}${noLine}</c:spPr>${txPr(1000)}` +
    `${o.external ? `<c:externalData r:id="${o.external}"><c:autoUpdate val="0"/></c:externalData>` : ""}</c:chartSpace>`
  );
}

/** `'Hoja'!$B$2:$B$7` (con apóstrofos si el nombre lo pide). */
export function absRange(sheet: string, col: string, from: number, to: number): string {
  const name = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`;
  return from === to ? `${name}!$${col}$${from}` : `${name}!$${col}$${from}:$${col}$${to}`;
}
