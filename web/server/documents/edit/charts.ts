/** Una gráfica de un archivo ajeno: qué muestra, de dónde salen sus datos y cómo cambiarla sin tocar lo demás. */
import { short, xmlText, type Fragment } from "./common.ts";
import type { Package } from "./package.ts";
import type { Node, XmlEditor } from "./xmlEdit.ts";

const KINDS: Record<string, string> = { "c:barChart": "columnas", "c:bar3DChart": "columnas", "c:lineChart": "lineas", "c:line3DChart": "lineas", "c:areaChart": "areas", "c:area3DChart": "areas", "c:pieChart": "torta", "c:pie3DChart": "torta", "c:ofPieChart": "torta", "c:doughnutChart": "dona", "c:scatterChart": "dispersion", "c:bubbleChart": "dispersion" };
export type ChartInfo = {
  tipo: string;
  titulo: string;
  categorias: string[];
  series: Array<{ nombre: string; valores: Array<number | null>; x?: Array<number | null> }>;
  /** Las referencias a la hoja de datos, para que la gráfica rehecha siga viva. */
  refs: { cats: string; series: Array<{ name: string; values: string; x?: string }> };
  apilada: boolean;
  porcentual: boolean;
  etiquetas: boolean;
  ejeX?: string;
  ejeY?: string;
  external?: string;
};

const points = (e: XmlEditor, n: Node | undefined): Array<string | null> => {
  const cache = n?.all("c:strCache")[0] ?? n?.all("c:numCache")[0] ?? n?.all("c:strLit")[0] ?? n?.all("c:numLit")[0] ?? n?.all("c:lvl")[0];
  if (!cache) return [];
  const count = Number(n!.all("c:ptCount")[0]?.attr("val") ?? cache.kids("c:pt").length);
  const out: Array<string | null> = Array(Math.min(count, 10_000)).fill(null);
  for (const p of cache.kids("c:pt")) out[Number(p.attr("idx"))] = e.text(p.child("c:v") ?? p);
  return out;
};
const words = (e: XmlEditor, n: Node | undefined) => (n ? n.all("a:t").map((t) => e.text(t)).join("") || (points(e, n)[0] ?? "") : "");

export function chartParts(pkg: Package, part: string): ChartInfo {
  const e = pkg.commit(part);
  const chart = e.find("c:chart");
  const plots = (e.find("c:plotArea")?.children ?? []).filter((n) => n.name in KINDS);
  const main = plots[0];
  const series = plots.flatMap((p) => p.kids("c:ser"));
  const num = (xs: Array<string | null>) => xs.map((x) => (x === null || x === "" || !Number.isFinite(Number(x)) ? null : Number(x)));
  const ref = (n: Node | undefined) => (n ? e.text(n.all("c:f")[0] ?? n).trim() : "");
  const hasRef = (n: Node | undefined) => (n?.all("c:f")[0] ? ref(n) : "");
  const grouping = main?.child("c:grouping")?.attr("val") ?? "";
  const horizontal = main?.child("c:barDir")?.attr("val") === "bar";
  const axes = (e.find("c:plotArea")?.children ?? []).filter((n) => /^c:(cat|date|val)Ax$/.test(n.name));
  const on = (n: Node | undefined, tag: string) => {
    const x = n?.child(tag);
    return Boolean(x) && x!.attr("val") !== "0";
  };
  return {
    tipo: plots.length > 1 ? "combinada" : main ? (horizontal ? "barras" : KINDS[main.name]) : "gráfica",
    titulo: words(e, chart?.child("c:title")),
    categorias: points(e, series[0]?.child("c:cat") ?? series[0]?.child("c:xVal")).map((x) => x ?? ""),
    series: series.map((s) => ({ nombre: words(e, s.child("c:tx")), valores: num(points(e, s.child("c:val") ?? s.child("c:yVal"))), ...(s.child("c:xVal") ? { x: num(points(e, s.child("c:xVal"))) } : {}) })),
    refs: { cats: hasRef(series[0]?.child("c:cat") ?? series[0]?.child("c:xVal")), series: series.map((s) => ({ name: hasRef(s.child("c:tx")), values: hasRef(s.child("c:val") ?? s.child("c:yVal")), ...(s.child("c:xVal") ? { x: hasRef(s.child("c:xVal")) } : {}) })) },
    apilada: grouping === "stacked" || grouping === "percentStacked",
    porcentual: grouping === "percentStacked",
    etiquetas: [...(main ? [main] : []), ...series].some((n) => { const d = n.child("c:dLbls"); return on(d, "c:showVal") || on(d, "c:showPercent"); }),
    ...(axes[0] && words(e, axes[0].child("c:title")) ? { ejeX: words(e, axes[0].child("c:title")) } : {}),
    ...(axes[1] && words(e, axes[1].child("c:title")) ? { ejeY: words(e, axes[1].child("c:title")) } : {}),
    ...(e.find("c:externalData") ? { external: e.find("c:externalData")!.attr("r:id") } : {}),
  };
}

export function describeChart(pkg: Package, part: string): string {
  const c = chartParts(pkg, part);
  return `gráfica ${c.tipo}${c.titulo ? ` «${short(c.titulo, 50)}»` : ""}: ${c.series.map((s) => short(s.nombre || "serie", 24)).slice(0, 6).join(", ")}; ${c.categorias.length} categorías`;
}

/**
 * El título se cambia en su sitio. Lo demás llega ya rehecho (`f.body`) con las mismas referencias a sus datos: solo cambia la parte de
 * la gráfica; su lugar, su tamaño y la hoja quedan igual.
 */
export function setChart(pkg: Package, part: string, v: Record<string, unknown>, f: Fragment | null, name: string, bad: (why: string) => never): string[] {
  if (f?.body) {
    const { external } = chartParts(pkg, part);
    const xml = f.body.replace(/<c:externalData r:id="[^"]*">/, () => (external ? `<c:externalData r:id="${external}">` : '<c:externalData r:id="">'));
    const book = f.workbook && pkg.rels(part).find((r) => r.id === external)?.part;
    if (book) pkg.write(book, f.workbook!);
    pkg.write(part, external ? xml : xml.replace(/<c:externalData r:id="">[\s\S]*?<\/c:externalData>/, ""));
    return [`${name}: ${f.said}`];
  }
  if (typeof v.titulo !== "string") return [];
  const e = pkg.commit(part);
  const texts = e.find("c:chart")?.child("c:title")?.all("a:t") ?? [];
  if (!texts.length) bad("esa gráfica no tiene título escrito: cámbiale también el tipo o los colores para rehacerla con título");
  const old = texts.map((t) => e.text(t)).join("");
  e.setInner(texts[0], xmlText(v.titulo));
  for (const t of texts.slice(1)) e.setInner(t, "");
  pkg.commit(part);
  return [`${name}: título, de «${short(old, 40)}» a «${short(v.titulo, 40)}»`];
}
