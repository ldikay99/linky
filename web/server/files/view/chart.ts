/**
 * Una gráfica de Office como los datos que ya sabe dibujar la interfaz (shared/chartScene.ts): así las gráficas de un archivo y
 * las que arma Linky salen del mismo pintor. Lo que no tiene equivalente (radar, superficie, cotizaciones) se muestra con la
 * tabla de sus datos y se dice.
 */
import type { ChartIR } from "../../../shared/documents.ts";
import type { VNode } from "../../../shared/fileView.ts";
import { all, find, findAll, kid, kids, numOf, textOf, type El } from "./dom.ts";
import { fontStack, type Out } from "./out.ts";
import { cssColor, type ColorMap, type Theme } from "./theme.ts";

type Kind = ChartIR["grafica"];
const on = (e: El | null) => Boolean(e) && e!.a.val !== "0" && e!.a.val !== "false";

/** Los valores guardados en la gráfica (la copia que deja Office), sin abrir el libro de origen. */
function cached(e: El | null): Array<string | null> {
  const cache = find(e, "c:strCache") ?? find(e, "c:numCache") ?? find(e, "c:strLit") ?? find(e, "c:numLit") ?? find(e, "c:multiLvlStrCache");
  if (!cache) return [];
  const levels = cache.n === "c:multiLvlStrCache" ? all(cache, "c:lvl") : [cache];
  const n = Math.min(5000, numOf(kid(cache, "c:ptCount")?.a.val) ?? all(levels[0], "c:pt").length);
  const out: Array<string | null> = Array.from({ length: n }, () => null);
  for (const p of all(levels[0], "c:pt")) {
    const i = numOf(p.a.idx) ?? 0;
    if (i < n) out[i] = textOf(kid(p, "c:v"));
  }
  return out;
}
const numbers = (e: El | null) => cached(e).map((v) => (v === null || v === "" ? null : (numOf(v) ?? null)));

/** Cómo se escriben los valores, a partir del código de formato de Office. */
function formatOf(code: string | undefined): Pick<ChartIR, "formato" | "decimales"> | null {
  if (!code || /^general$/i.test(code)) return null;
  const main = code.split(";")[0];
  const decimales = (/\.([0#]+)/.exec(main)?.[1].length ?? 0) as number;
  if (main.includes("%")) return { formato: "porcentaje", decimales };
  if (/[$€£]/.test(main)) return { formato: "moneda", decimales };
  return /[0#]/.test(main) ? { formato: decimales ? "decimal" : "entero", decimales } : null;
}

/** Sin formato propio: enteros sin decimales; si no, los decimales que traen los datos, hasta dos. */
function plainFormat(values: Array<number | null>): Pick<ChartIR, "formato" | "decimales"> {
  const decimales = Math.min(2, values.reduce<number>((m, v) => (v === null || Number.isInteger(v) ? m : Math.max(m, (String(v).split(".")[1] ?? "").length)), 0));
  return { formato: decimales ? "decimal" : "entero", decimales };
}

export function chartNode(root: El | null, w: number, h: number, theme: Theme, map: ColorMap | undefined, out: Out, basePt: number): VNode | null {
  const chart = kid(root, "c:chart");
  const plot = kid(chart, "c:plotArea");
  if (!plot) return null;
  const groups = kids(plot).filter((k) => /Chart$/.test(k.n));
  if (!groups.length) return null;
  const main = groups[0];
  const type = main.n.slice(2).replace(/3D/, "");
  const palette = (i: number) => theme.scheme(`accent${(i % 6) + 1}`, map);
  const fill = (sp: El | null) => theme.color(kid(sp, "a:solidFill"), map)?.hex ?? theme.color(kid(sp, "a:gradFill", "a:gsLst", "a:gs"), map)?.hex ?? theme.color(kid(sp, "a:ln", "a:solidFill"), map)?.hex;

  const axes = kids(plot).filter((k) => /Ax$/.test(k.n));
  const axisOf = (g: El) => all(g, "c:axId").map((x) => x.a.val);
  const valAxes = axes.filter((a) => a.n === "c:valAx");
  const firstIds = new Set(axisOf(main));
  const val1 = (type === "scatterChart" || type === "bubbleChart" ? valAxes[1] : valAxes.find((a) => firstIds.has(kid(a, "c:axId")?.a.val ?? ""))) ?? valAxes[0] ?? null;
  const cat1 = axes.find((a) => a.n !== "c:valAx" && firstIds.has(kid(a, "c:axId")?.a.val ?? "")) ?? (type === "scatterChart" || type === "bubbleChart" ? valAxes[0] : null) ?? null;

  let seriesNo = 0;
  const series: ChartIR["series"] = [];
  const colores: string[] = [];
  let categorias: string[] = [];
  let porPunto = false;
  let code: string | undefined;
  const scatter = type === "scatterChart" || type === "bubbleChart";
  for (const g of groups) {
    const gt = g.n.slice(2).replace(/3D/, "");
    const second = g !== main && !axisOf(g).some((id) => firstIds.has(id));
    for (const s of all(g, "c:ser")) {
      const i = seriesNo++;
      const nombre = textOf(find(kid(s, "c:tx"), "c:v")) || `Serie ${i + 1}`;
      const valores = numbers(kid(s, "c:val") ?? kid(s, "c:yVal"));
      code ??= textOf(find(kid(s, "c:val") ?? kid(s, "c:yVal"), "c:formatCode")) || undefined;
      const cats = cached(kid(s, "c:cat"));
      if (cats.length > categorias.length) categorias = cats.map((c) => c ?? "");
      const x = scatter ? numbers(kid(s, "c:xVal")).map((v, k) => v ?? k + 1) : undefined;
      series.push({ nombre, valores, ...(x?.length ? { x } : scatter ? { x: valores.map((_, k) => k + 1) } : {}), ...(gt === "lineChart" ? { tipo: "lineas" as const } : gt === "areaChart" ? { tipo: "areas" as const } : { tipo: "columnas" as const }), ...(second ? { eje2: true } : {}) } as ChartIR["series"][number]);
      const own = fill(kid(s, "c:spPr"));
      const points = new Map(all(s, "c:dPt").map((d) => [numOf(kid(d, "c:idx")?.a.val) ?? 0, fill(kid(d, "c:spPr"))]));
      const varied = /^(pie|doughnut|ofPie)Chart$/.test(gt) || (points.size > 0 && groups.length === 1 && all(g, "c:ser").length === 1);
      if (varied && i === 0) {
        porPunto = true;
        valores.forEach((_, k) => colores.push(points.get(k) ?? own ?? palette(k)));
      } else if (!porPunto) colores.push(own ?? palette(i));
    }
  }
  if (!series.length) return null;
  const n = Math.max(...series.map((s) => s.valores.length));
  // Las fechas del eje vienen como número de serie: se escriben como día y mes.
  const dates = axes.some((a) => a.n === "c:dateAx") || /[dmy]/i.test(textOf(find(find(main, "c:cat"), "c:formatCode")).replace(/general|\[[^\]]*\]|"[^"]*"/gi, ""));
  categorias = Array.from({ length: scatter ? n : Math.max(n, 1) }, (_, i) => {
    const c = categorias[i] ?? (scatter ? "" : String(i + 1));
    const v = dates ? numOf(c) : undefined;
    return v !== undefined && v > 20_000 && v < 80_000 ? new Date(Math.round((v - 25_569) * 86_400_000)).toISOString().slice(0, 10) : c;
  });
  for (const s of series) while (s.valores.length < n) s.valores.push(null);

  const grouping = kid(main, "c:grouping")?.a.val ?? "";
  const horizontal = kid(main, "c:barDir")?.a.val === "bar";
  const grafica: Kind | null =
    type === "barChart" ? (groups.length > 1 ? "combinada" : horizontal ? "barras" : "columnas") : type === "lineChart" ? (groups.length > 1 ? "combinada" : "lineas") : type === "areaChart" ? (groups.length > 1 ? "combinada" : "areas") : type === "pieChart" || type === "ofPieChart" ? "torta" : type === "doughnutChart" ? "dona" : scatter ? "dispersion" : null;

  const rich = (t: El | null) => {
    const r = kid(t, "c:tx", "c:rich");
    return r ? findAll(r, "a:p").map((p) => findAll(p, "a:t").map(textOf).join("")).join(" ").trim() : textOf(find(kid(t, "c:tx"), "c:v"));
  };
  const titleEl = kid(chart, "c:title");
  const auto = !on(kid(chart, "c:autoTitleDeleted"));
  const titulo = titleEl ? rich(titleEl) || (auto && series.length === 1 ? series[0].nombre : "") : "";
  const sizeOf = (e: El | null) => (numOf((find(e, "a:defRPr") ?? find(e, "a:rPr"))?.a.sz) ?? 0) / 100;
  const pt = sizeOf(kid(root, "c:txPr")) || basePt;
  const background = kid(root, "c:spPr");
  const bg = background && !kid(background, "a:noFill") ? cssColor(theme.color(kid(background, "a:solidFill"), map)) : undefined;
  const edge = background && kid(background, "a:ln", "a:solidFill") ? cssColor(theme.color(kid(background, "a:ln", "a:solidFill"), map)) : undefined;
  const face = { "font-family": fontStack(theme.font(find(kid(root, "c:txPr"), "a:latin")?.a.typeface) ?? theme.minor), color: "#404040" };

  if (!grafica) {
    out.note("Trae una gráfica de un tipo que aquí no se dibuja (radar, superficie o cotizaciones): en su lugar se ven sus datos en una tabla.");
    const td = (t: string) => out.el("td", { border: "1px solid #C8CDD5", padding: "2px 6px", "font-size": "12px" }, 0, t);
    return out.el(
      "div",
      { width: `${w}px`, height: `${h}px`, overflow: "auto", background: bg ?? "#fff", ...face },
      0,
      ...(titulo ? [out.el("div", { "font-weight": 600, "text-align": "center" }, 0, titulo)] : []),
      out.el("table", { "border-collapse": "collapse", margin: "0 auto" }, 0, out.el("tbody", null, 0, out.el("tr", null, 0, td(""), ...series.map((s) => td(s.nombre))), ...categorias.slice(0, 200).map((c, i) => out.el("tr", null, 0, td(c), ...series.map((s) => td(s.valores[i] === null ? "" : String(s.valores[i]))))))),
    );
  }

  const labels = kid(main, "c:dLbls") ?? kid(find(main, "c:ser"), "c:dLbls");
  const shows = (k: string) => on(kid(labels, `c:show${k}`));
  const etiquetas = Boolean(labels) && (shows("Val") || shows("Percent") || shows("CatName"));
  const legend = kid(chart, "c:legend");
  const at = { b: "abajo", t: "arriba", r: "derecha", l: "izquierda", tr: "derecha" }[kid(legend, "c:legendPos")?.a.val ?? "r"] ?? "derecha";
  const scaling = kid(val1, "c:scaling");
  const fmt = formatOf(kid(val1, "c:numFmt")?.a.formatCode) ?? formatOf(code) ?? plainFormat(series.flatMap((s) => s.valores));
  // La gráfica se calcula con letra de 10 puntos y se escala a la del archivo.
  const k = (pt * 4) / 3 / 10;
  const titlePx = titulo ? Math.max((sizeOf(titleEl) || pt * 1.3) * (4 / 3), 10) : 0;
  const titleH = titulo ? titlePx * 1.9 : 0;
  const ir: ChartIR = {
    grafica,
    ...(titulo ? { titulo } : {}),
    categorias,
    series: grafica === "torta" || grafica === "dona" ? series.slice(0, 1) : series,
    apilada: grouping === "stacked" || grouping === "percentStacked",
    ...(grouping === "percentStacked" ? { porcentual: true } : {}),
    ...fmt,
    etiquetas,
    ...(etiquetas ? { etiqueta: shows("Percent") ? "porcentaje" : shows("Val") ? "valor" : "nombre" } : {}),
    leyenda: legend ? (at as ChartIR["leyenda"]) : "no",
    colores: colores.length ? colores : [palette(0)],
    ...(porPunto && grafica !== "torta" && grafica !== "dona" ? { porPunto: true } : {}),
    ...(rich(kid(cat1, "c:title")) ? { ejeX: rich(kid(cat1, "c:title")) } : {}),
    ...(rich(kid(val1, "c:title")) ? { ejeY: rich(kid(val1, "c:title")) } : {}),
    ...(numOf(kid(scaling, "c:min")?.a.val) !== undefined ? { minimo: numOf(kid(scaling, "c:min")?.a.val) } : {}),
    ...(numOf(kid(scaling, "c:max")?.a.val) !== undefined ? { maximo: numOf(kid(scaling, "c:max")?.a.val) } : {}),
    cuadricula: Boolean(kid(val1, "c:majorGridlines")),
  };
  // Las barras horizontales de Office van de abajo hacia arriba, salvo que el eje diga lo contrario.
  if (grafica === "barras" && kid(cat1, "c:scaling", "c:orientation")?.a.val !== "maxMin") {
    ir.categorias = [...ir.categorias].reverse();
    ir.series = ir.series.map((s) => ({ ...s, valores: [...s.valores].reverse() }));
    if (ir.porPunto) ir.colores = [...ir.colores].reverse();
  }
  const pad = 6;
  return out.el(
    "div",
    { width: `${w}px`, height: `${h}px`, "box-sizing": "border-box", padding: `${pad}px`, background: bg, border: edge ? `1px solid ${edge}` : undefined, overflow: "hidden", ...face, "line-height": 1.2 },
    0,
    ...(titulo ? [out.el("div", { "text-align": "center", "font-size": `${titlePx}px`, height: `${titleH}px`, "line-height": `${titleH * 0.9}px`, overflow: "hidden", "white-space": "nowrap", "text-overflow": "ellipsis", color: cssColor(theme.color(kid(find(titleEl, "a:defRPr") ?? find(titleEl, "a:rPr"), "a:solidFill"), map)) }, 0, titulo)] : []),
    ["chart", -1, { chart: ir, w: Math.max(40, w - 2 * pad), h: Math.max(40, h - titleH - 2 * pad), font: k }],
  );
}
