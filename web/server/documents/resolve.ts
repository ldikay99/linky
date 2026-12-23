/**
 * De lo que pidió el asistente al contenido final del documento: formatos de cada columna, fórmulas calculadas, gráficas
 * de las hojas con sus datos y valores por defecto. Todo lo que no cuadra (un texto en una columna numérica, una fórmula con
 * error, una gráfica con otro número de valores) se rechaza aquí, antes de armar el archivo, con una frase que dice dónde.
 */
import {
  DARK_FORMATS,
  DOC_LIMITS as L,
  colLetter,
  colNumber,
  defaultDecimals,
  formatValue,
  isRound,
  makeTheme,
  parseIsoDate,
  type Align,
  type BlockIR,
  type ChartIR,
  type ColIR,
  type DocIR,
  type Fmt,
  type ImageIR,
  type Lang,
  type Scalar,
  type SheetCellIR,
  type SheetChartIR,
  type SheetIR,
  type SlideIR,
  type TableIR,
  type Theme,
} from "../../shared/documents.js";
import { PALETTES, type PaletteName } from "../../shared/colors.js";
import { FormulaError, evaluate, parseFormula, refsOf, type Grid, type Parsed, type Value } from "./formula.js";
import type { DiagramIR } from "../../shared/diagram/index.js";
import type { ChartSpec, DiagramSpec, DocSpec, ImageSpec, SheetSpec, TableSpec } from "./spec.js";

/** Un problema del contenido (no del formato): el mensaje lo lee el asistente y lo corrige. */
export class SpecError extends Error {}

const NUMERIC: Fmt[] = ["entero", "decimal", "moneda", "porcentaje"];
const isNum = (v: unknown): v is number => typeof v === "number";
const places = (n: number) => (Number.isInteger(n) ? 0 : (String(n).split(".")[1] ?? "").replace(/e.*/i, "").length);

function inferFormat(values: Scalar[]): Fmt {
  const filled = values.filter((v) => v !== null && v !== "");
  if (!filled.length) return "texto";
  if (filled.every(isNum)) return filled.every((v) => Number.isInteger(v)) ? "entero" : "decimal";
  return "texto";
}

function resolveColumns(cols: TableSpec["columnas"], rows: Scalar[][], where: string): ColIR[] {
  return cols.map((c, j) => {
    const fmt = c.formato ?? inferFormat(rows.map((r) => r[j] ?? null));
    const decimales = c.decimales ?? (c.formato ? defaultDecimals(fmt) : fmt === "decimal" ? Math.min(2, Math.max(1, ...rows.map((r) => (isNum(r[j]) ? places(r[j] as number) : 0)))) : defaultDecimals(fmt));
    const alinear: Align = c.alinear ?? (NUMERIC.includes(fmt) ? "derecha" : fmt === "fecha" ? "centro" : "izquierda");
    rows.forEach((r, i) => {
      const v = r[j] ?? null;
      if (v === null || v === "") return;
      if (NUMERIC.includes(fmt) && !isNum(v)) throw new SpecError(`${where}, fila ${i + 1}, columna «${c.titulo}»: se esperaba un número y llegó «${String(v).slice(0, 30)}». Si es texto, usa formato «texto».`);
      if (fmt === "fecha" && !(typeof v === "string" && parseIsoDate(v))) throw new SpecError(`${where}, fila ${i + 1}, columna «${c.titulo}»: la fecha debe ser AAAA-MM-DD y llegó «${String(v).slice(0, 30)}».`);
    });
    return { titulo: c.titulo, formato: fmt, decimales, alinear };
  });
}

function padRows(rows: Scalar[][], width: number, where: string): Scalar[][] {
  return rows.map((r, i) => {
    if (r.length > width) throw new SpecError(`${where}, fila ${i + 1}: tiene ${r.length} celdas y hay ${width} columnas.`);
    return [...r, ...Array.from({ length: width - r.length }, () => null)];
  });
}

export function resolveTable(t: TableSpec, where: string): TableIR {
  const filas = padRows(t.filas, t.columnas.length, where);
  return { ...(t.titulo ? { titulo: t.titulo } : {}), columnas: resolveColumns(t.columnas, filas, where), filas, totales: t.totales ?? false, ...(t.fuente ? { fuente: t.fuente } : {}) };
}

function chartFormat(values: Array<number | null>, given?: Fmt, decimals?: number) {
  const nums = values.filter(isNum);
  const formato: Fmt = given ?? (nums.every((v) => Number.isInteger(v)) ? "entero" : "decimal");
  const decimales = decimals ?? (given ? defaultDecimals(given) : formato === "decimal" ? Math.min(2, Math.max(1, ...nums.map(places))) : defaultDecimals(formato));
  return { formato, decimales };
}

/** Los intervalos de un histograma: límites redondos que cubren todos los datos. */
function bins(values: number[], wanted: number | undefined, lang: Lang): { labels: string[]; counts: number[] } {
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const n = wanted ?? Math.min(20, Math.max(4, Math.ceil(Math.log2(values.length) + 1)));
  const raw = (hi - lo || 1) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = wanted ? raw : [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw - 1e-12)!;
  const start = wanted ? lo : Math.floor(lo / step) * step;
  const count = wanted ?? Math.max(1, Math.ceil((hi - start) / step - 1e-9));
  const counts = Array.from({ length: count }, () => 0);
  for (const v of values) counts[Math.min(count - 1, Math.max(0, Math.floor((v - start) / step + 1e-9)))]++;
  const d = Math.min(2, Math.max(places(Number(step.toPrecision(6))), places(Number(start.toPrecision(6)))));
  const fmt = (v: number) => formatValue(Number(v.toPrecision(12)), "decimal", d, lang);
  return { labels: counts.map((_, i) => `${fmt(start + i * step)} – ${fmt(start + (i + 1) * step)}`), counts };
}

type Look = { theme: Theme; lang: Lang };

/** Los colores de una gráfica: los pedidos, los de su paleta o los del documento. Con una sola serie y varios colores, uno por punto. */
function chartColors(c: ChartSpec, theme: Theme): Pick<ChartIR, "colores" | "porPunto"> {
  const own = c.colores ?? (c.paleta ? [...PALETTES[c.paleta as PaletteName]] : undefined);
  const fallback = c.grafica === "cascada" ? ["2E9E83", "C2445B", theme.series[0]] : theme.series;
  const base = own ?? fallback;
  const bars = c.grafica === "columnas" || c.grafica === "barras";
  const porPunto = bars && c.series.length === 1 && (c.colores?.length ?? 0) > 1;
  if (!c.series.some((s) => s.color)) return { colores: base, ...(porPunto ? { porPunto } : {}) };
  return { colores: c.series.map((s, i) => s.color ?? base[i % base.length]) };
}

export function resolveChart(c: ChartSpec, where: string, look: Look): ChartIR {
  const all = c.series.flatMap((s) => s.valores);
  if (isRound(c.grafica) && all.filter(isNum).every((v) => v === 0)) throw new SpecError(`${where}: la ${c.grafica} no tiene valores mayores que cero.`);
  if (!all.some(isNum)) throw new SpecError(`${where}: la gráfica no tiene ningún valor.`);
  let categorias = c.categorias ?? [];
  let series: ChartIR["series"] = c.series.map((s) => ({ nombre: s.nombre, valores: s.valores, ...(s.tipo && c.grafica === "combinada" ? { tipo: s.tipo } : {}), ...(s.eje2 ? { eje2: true } : {}), ...(s.x && c.grafica === "dispersion" ? { x: s.x } : {}) }));
  let formatOf = all;
  if (c.grafica === "histograma") {
    const h = bins(all.filter(isNum), c.intervalos, look.lang);
    categorias = h.labels;
    series = [{ nombre: c.series[0].nombre, valores: h.counts }];
    formatOf = h.counts;
  }
  const totales = c.grafica === "cascada" ? categorias.map((k) => (c.totales ?? []).includes(k)) : undefined;
  const lost = (c.totales ?? []).find((t) => !categorias.includes(t));
  if (c.grafica === "cascada" && lost) throw new SpecError(`${where}: «totales» nombra «${lost}», que no está en las categorías.`);
  if (c.orden && c.orden !== "original" && !["dispersion", "histograma", "cascada"].includes(c.grafica)) {
    const sum = (i: number) => series.reduce((n, s) => n + (s.valores[i] ?? 0), 0);
    const order = categorias.map((_, i) => i).sort((a, b) => (c.orden === "nombre" ? categorias[a].localeCompare(categorias[b], look.lang, { numeric: true }) : c.orden === "mayor" ? sum(b) - sum(a) : sum(a) - sum(b)));
    categorias = order.map((i) => categorias[i]);
    series = series.map((s) => ({ ...s, valores: order.map((i) => s.valores[i]) }));
  }
  const second = series.filter((s) => s.eje2);
  const labels = c.etiquetas === undefined ? isRound(c.grafica) : c.etiquetas !== "no" && c.etiquetas !== false;
  const kind = typeof c.etiquetas === "string" && c.etiquetas !== "no" ? c.etiquetas : undefined;
  if (c.minimo !== undefined && c.maximo !== undefined && c.maximo <= c.minimo) throw new SpecError(`${where}: «maximo» debe ser mayor que «minimo».`);
  return {
    grafica: c.grafica,
    ...(c.titulo ? { titulo: c.titulo } : {}),
    categorias,
    series,
    apilada: (c.apilada ?? false) || (c.porcentual ?? false),
    ...(c.porcentual ? { porcentual: true } : {}),
    ...chartFormat(second.length && second.length < series.length ? series.filter((s) => !s.eje2).flatMap((s) => s.valores) : formatOf, c.grafica === "histograma" ? undefined : c.formato, c.decimales),
    ...(second.length ? { formato2: chartFormat(second.flatMap((s) => s.valores), second.every((s) => s.valores.every((v) => v === null || (Math.abs(v) <= 1 && !Number.isInteger(v)))) ? "porcentaje" : undefined) } : {}),
    etiquetas: labels,
    ...(kind ? { etiqueta: kind } : {}),
    ...(c.leyenda ? { leyenda: c.leyenda } : {}),
    ...chartColors(c, look.theme),
    ...(totales ? { totales } : {}),
    ...pick(c, ["ejeX", "ejeY", "ejeY2", "minimo", "maximo", "cuadricula", "ancho", "alto", "alinear", "fuente"]),
  };
}

function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as Pick<T, K>;
}

/** Referencia A1 → columna y fila (desde 1). */
function a1(ref: string): { col: number; row: number } {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref)!;
  return { col: colNumber(m[1]), row: Number(m[2]) };
}

function resolveSheets(specs: SheetSpec[], look: Look): SheetIR[] {
  const names = new Set<string>();
  for (const s of specs) {
    const k = s.nombre.toLowerCase();
    if (names.has(k)) throw new SpecError(`hojas: el nombre «${s.nombre}» está repetido.`);
    names.add(k);
  }
  type Draft = { spec: SheetSpec; filas: Scalar[][]; formulas: Map<string, Parsed>; width: number };
  const drafts: Draft[] = specs.map((s) => {
    const width = s.columnas.length;
    const filas = padRows(s.filas, width, `Hoja «${s.nombre}»`);
    const formulas = new Map<string, Parsed>();
    for (const f of s.formulas ?? []) {
      const { col, row } = a1(f.celda);
      if (col > width) throw new SpecError(`Hoja «${s.nombre}»: la fórmula de ${f.celda} cae fuera de las ${width} columnas.`);
      if (row < 2) throw new SpecError(`Hoja «${s.nombre}»: la fila 1 es el encabezado; la fórmula de ${f.celda} va desde la fila 2.`);
      if (row > L.sheetRows + 1) throw new SpecError(`Hoja «${s.nombre}»: la fórmula de ${f.celda} pasa del máximo de ${L.sheetRows} filas.`);
      while (filas.length < row - 1) filas.push(Array.from({ length: width }, () => null));
      let parsed: Parsed;
      try {
        parsed = parseFormula(f.formula);
      } catch (e) {
        if (e instanceof FormulaError) throw new SpecError(`Hoja «${s.nombre}», ${f.celda}: ${e.message}.`);
        throw e;
      }
      for (const r of refsOf(parsed)) {
        if (r.sheet && !names.has(r.sheet.toLowerCase())) throw new SpecError(`Hoja «${s.nombre}», ${f.celda}: la hoja «${r.sheet}» no existe.`);
      }
      if (formulas.has(`${col},${row}`)) throw new SpecError(`Hoja «${s.nombre}»: ${f.celda} tiene dos fórmulas.`);
      formulas.set(`${col},${row}`, parsed);
    }
    return { spec: s, filas, formulas, width };
  });
  const byName = new Map(drafts.map((d) => [d.spec.nombre.toLowerCase(), d]));
  const draftOf = (name: string | null, self: Draft) => (name === null ? self : byName.get(name.toLowerCase())!);

  const memo = new Map<string, Value>();
  const sheets = drafts.map((d) => {
    const columnas = resolveColumns(d.spec.columnas, d.filas.map((r, i) => r.map((v, j) => (d.formulas.has(`${j + 1},${i + 2}`) ? null : v))), `Hoja «${d.spec.nombre}»`);
    const grid: Grid = {
      value: (sheet, col, row) => {
        const x = draftOf(sheet, d);
        return row === 1 ? (x.spec.columnas[col - 1]?.titulo ?? null) : (x.filas[row - 2]?.[col - 1] ?? null);
      },
      formula: (sheet, col, row) => draftOf(sheet, d).formulas.get(`${col},${row}`) ?? null,
      sheetExists: (name) => byName.has(name.toLowerCase()),
    };
    const filas: SheetCellIR[][] = d.filas.map((r, i) =>
      r.map((v, j) => {
        const f = d.formulas.get(`${j + 1},${i + 2}`);
        if (!f) return v;
        const at = `${colLetter(j + 1)}${i + 2}`;
        let value: Value;
        try {
          value = evaluate(f, grid, { sheet: d.spec.nombre, col: j + 1, row: i + 2 }, memo);
        } catch (e) {
          if (e instanceof FormulaError) throw new SpecError(`Hoja «${d.spec.nombre}», ${at}: ${e.message}.`);
          throw e;
        }
        if (typeof value === "boolean") throw new SpecError(`Hoja «${d.spec.nombre}», ${at}: la fórmula da verdadero o falso; usa IF(condición, 1, 0) o IF(condición, "Sí", "No").`);
        return { f: f.text, v: value };
      }),
    );
    // Una columna numérica que recibe fórmulas queda numérica aunque sus celdas fijas sean pocas.
    const fixed = columnas.map((c, j) => {
      const hasFormula = filas.some((r) => typeof r[j] === "object" && r[j] !== null);
      if (!hasFormula || d.spec.columnas[j].formato) return c;
      const vals = filas.map((r) => (typeof r[j] === "object" && r[j] !== null ? (r[j] as { v: Value }).v : (r[j] as Scalar)));
      const fmt = inferFormat(vals as Scalar[]);
      const align: Align = d.spec.columnas[j].alinear ?? (NUMERIC.includes(fmt) ? "derecha" : c.alinear);
      return { ...c, formato: fmt, alinear: align, decimales: d.spec.columnas[j].decimales ?? (fmt === "decimal" ? 2 : defaultDecimals(fmt)) };
    });
    const sheet: SheetIR = { nombre: d.spec.nombre, columnas: fixed, filas, totales: d.spec.totales ?? false, graficas: [], ...(d.spec.estilos?.length ? { estilos: d.spec.estilos } : {}) };
    return sheet;
  });
  // Las gráficas, cuando ya están todas las hojas: una puede tomar sus datos de otra.
  return sheets.map((sheet, i) => {
    const specs = drafts[i].spec.graficas ?? [];
    if (!sheet.columnas.length && !specs.length && !drafts[i].spec.dibujos?.length) throw new SpecError(`Hoja «${sheet.nombre}»: no tiene columnas ni gráficas.`);
    sheet.graficas = specs.map((g, k) => {
      const from = g.hoja ? sheets.find((s) => s.nombre.toLowerCase() === g.hoja!.toLowerCase()) : sheet;
      if (!from) throw new SpecError(`Hoja «${sheet.nombre}», gráfica ${k + 1}: la hoja «${g.hoja}» no existe.`);
      return sheetChart(from, g, k, look, sheet);
    });
    placeCharts(sheet, (k) => Boolean(specs[k].ubicacion));
    return sheet;
  });
}

function sheetChart(sheet: SheetIR, g: NonNullable<SheetSpec["graficas"]>[number], index: number, look: Look, seen: SheetIR): SheetChartIR {
  const where = `Hoja «${seen.nombre}», gráfica ${index + 1}`;
  const width = sheet.columnas.length;
  const scatter = g.grafica === "dispersion";
  for (const l of [g.categorias, ...g.series]) if (colNumber(l) < 1 || colNumber(l) > width) throw new SpecError(`${where}: la columna ${l} no existe (la hoja tiene ${width}, hasta ${colLetter(width)}).`);
  for (const l of [...(g.lineas ?? []), ...(g.segundoEje ?? [])]) if (!g.series.includes(l)) throw new SpecError(`${where}: la columna ${l} de «lineas» o «segundoEje» no está en «series».`);
  const last = sheet.filas.length + 1 - (sheet.totales ? 1 : 0);
  const desde = g.desde ?? 2;
  const hasta = g.hasta ?? last;
  if (hasta < desde) throw new SpecError(`${where}: no hay filas de datos para graficar.`);
  if (hasta > sheet.filas.length + 1) throw new SpecError(`${where}: «hasta» es ${hasta} y la hoja llega a la fila ${sheet.filas.length + 1}.`);
  const value = (c: number, row: number): Scalar => {
    const x = sheet.filas[row - 2]?.[c - 1] ?? null;
    return x !== null && typeof x === "object" ? x.v : x;
  };
  const rows = Array.from({ length: hasta - desde + 1 }, (_, i) => desde + i);
  const numbers = (l: string) => {
    const c = colNumber(l);
    return rows.map((row) => {
      const v = value(c, row);
      if (v !== null && v !== "" && !isNum(v)) throw new SpecError(`${where}: la columna ${l} (${sheet.columnas[c - 1].titulo}) tiene texto en la fila ${row}; las series deben ser números.`);
      return v === "" ? null : (v as number | null);
    });
  };
  const catCol = colNumber(g.categorias);
  const cat = sheet.columnas[catCol - 1];
  const categorias = rows.map((row) => {
    const v = value(catCol, row);
    return v === null ? "" : formatValue(v, cat.formato === "fecha" ? "fecha" : "texto", 0, look.lang);
  });
  const xs = scatter ? numbers(g.categorias) : undefined;
  const x = xs?.map((v) => v ?? 0);
  const series = g.series.map((l) => ({
    nombre: sheet.columnas[colNumber(l) - 1].titulo,
    // Un punto sin su X no se puede ubicar.
    valores: numbers(l).map((v, i) => (xs && xs[i] === null ? null : v)),
    ...(x ? { x } : {}),
    ...(g.lineas?.includes(l) ? { tipo: "lineas" as const } : {}),
    ...(g.segundoEje?.includes(l) ? { eje2: true } : {}),
  }));
  const free = scatter || g.grafica === "histograma";
  if (categorias.length > (free ? L.chartRaw : L.chartPoints)) throw new SpecError(`${where}: tiene ${categorias.length} puntos (máximo ${free ? L.chartRaw : L.chartPoints}). Acota con «desde» y «hasta».`);
  if (isRound(g.grafica) && (g.series.length !== 1 || categorias.length > L.pieSlices)) throw new SpecError(`${where}: la ${g.grafica} lleva una sola serie y hasta ${L.pieSlices} porciones.`);
  if ((g.grafica === "histograma" || g.grafica === "cascada") && g.series.length !== 1) throw new SpecError(`${where}: el tipo ${g.grafica} lleva una sola serie.`);
  const first = sheet.columnas[colNumber(g.series[0]) - 1];
  const { hoja: _o, lineas: _l, segundoEje: _s, desde: _d, hasta: _h, ubicacion, ...own } = g;
  const numeric = NUMERIC.includes(first.formato);
  const base = resolveChart(
    { ...own, categorias, series, formato: g.formato ?? (numeric ? first.formato : undefined), decimales: g.decimales ?? (g.formato || !numeric ? undefined : first.decimales) },
    where,
    look,
  );
  if (g.segundoEje?.length) {
    const c2 = sheet.columnas[colNumber(g.segundoEje[0]) - 1];
    if (NUMERIC.includes(c2.formato)) base.formato2 = { formato: c2.formato, decimales: c2.decimales };
  }
  // Sin nombre propio, los ejes de una dispersión son los de sus columnas: sin ellos no se entiende.
  if (scatter) {
    base.ejeX ??= cat.titulo;
    if (g.series.length === 1) base.ejeY ??= first.titulo;
  }
  const at = ubicacion ? a1(ubicacion) : { col: width + 2, row: 2 };
  const aparte = g.grafica === "histograma" || g.grafica === "cascada" || (g.orden !== undefined && g.orden !== "original" && !scatter);
  return { ...base, rango: { categorias: g.categorias, series: g.series, desde, hasta, ...(sheet !== seen ? { hoja: sheet.nombre } : {}) }, ancla: { col: at.col, fila: at.row }, ...(aparte ? { aparte } : {}) };
}

/** Una fila normal de Excel mide 0,53 cm. */
const ROW_CM = 0.53;
/** Las gráficas sin lugar propio van a la derecha de la tabla, una debajo de otra, sin encimarse. */
export function placeCharts(sheet: SheetIR, fixed: (k: number) => boolean) {
  let row = 2;
  sheet.graficas.forEach((g, k) => {
    if (fixed(k)) return;
    g.ancla = { col: sheet.columnas.length ? sheet.columnas.length + 2 : 2, fila: row };
    row += Math.ceil((g.alto ?? 9.5) / ROW_CM) + 2;
  });
}

const sumChars = (v: unknown): number => (typeof v === "string" ? v.length : Array.isArray(v) ? v.reduce<number>((n, x) => n + sumChars(x), 0) : v && typeof v === "object" ? Object.values(v).reduce<number>((n, x) => n + sumChars(x), 0) : 0);

/** Tamaño en pixeles de cada imagen, por su clave (ver images/). */
export type Sizes = ReadonlyMap<string, { width: number; height: number }>;

const resolveImage = (i: ImageSpec, sizes?: Sizes): ImageIR => {
  const s = sizes?.get(i.archivo);
  return { ...i, px: s ? { w: s.width, h: s.height } : { w: 4, h: 3 } };
};
const without = <T extends { tipo: string }>({ tipo: _t, ...rest }: T) => rest as Omit<T, "tipo">;
const resolveDiagram = (d: DiagramSpec): DiagramIR => ({ ...d, enlaces: d.enlaces ?? [], grupos: d.grupos ?? [] });

/** El contenido final del documento; lanza SpecError si algo no cuadra o pasa de los límites. */
export function resolveDoc(spec: DocSpec, who: { author: string; today: string; sizes?: Sizes }): DocIR {
  const idioma: Lang = spec.idioma ?? "es";
  const cover = spec.portada ? { detalle: spec.portada === true ? [] : (spec.portada.detalle ?? []) } : null;
  // El fondo oscuro solo existe en PDF y HTML; en los demás formatos el tema deja sus colores vivos sobre papel blanco.
  const dark = spec.tema && spec.tema !== "claro" ? spec.tema : undefined;
  const theme = makeTheme({ principal: spec.colorPrincipal, colores: spec.colores ?? (spec.paleta ? [...PALETTES[spec.paleta as PaletteName]] : dark && !DARK_FORMATS.has(spec.formato) ? [...PALETTES.viva] : undefined), letra: spec.letra, ...(dark && DARK_FORMATS.has(spec.formato) ? { tono: dark } : {}) });
  const look: Look = { theme, lang: idioma };
  const ir: DocIR = { v: 1, formato: spec.formato, titulo: spec.titulo, ...(spec.subtitulo ? { subtitulo: spec.subtitulo } : {}), autor: who.author, idioma, fecha: who.today, portada: cover, tema: theme, autoria: spec.autoria ?? true, orientacion: spec.orientacion ?? "vertical", ...(spec.orientacion ? { orientacionPedida: true } : {}), ...(spec.paginasMax ? { paginasMax: spec.paginasMax } : {}), secciones: [], hojas: [], diapositivas: [] };
  let charts = 0;
  const chartLimit = () => {
    if (++charts > L.charts) throw new SpecError(`máximo ${L.charts} gráficas por documento.`);
  };

  if (spec.secciones) {
    let blocks = 0;
    ir.secciones = spec.secciones.map((s, i) => ({
      titulo: s.titulo,
      bloques: s.bloques.map((b, j): BlockIR => {
        if (++blocks > L.blocks) throw new SpecError(`máximo ${L.blocks} bloques por documento.`);
        const where = `Sección ${i + 1} «${s.titulo}», bloque ${j + 1}`;
        switch (b.tipo) {
          case "parrafo":
            return { tipo: "parrafo", texto: b.texto, estilo: b.estilo ?? "normal", ...(b.alinear ? { alinear: b.alinear } : {}) };
          case "subtitulo":
            return { tipo: "subtitulo", texto: b.texto };
          case "lista":
            return { tipo: "lista", items: b.items, ordenada: b.ordenada ?? false };
          case "tabla": {
            const { tipo: _t, ...t } = b;
            return { tipo: "tabla", ...resolveTable(t, where) };
          }
          case "grafica": {
            chartLimit();
            const { tipo: _t, ...c } = b;
            return { tipo: "grafica", ...resolveChart(c, where, look) };
          }
          case "salto":
            return { tipo: "salto" };
          case "imagen": {
            const { tipo: _t, ...i } = b;
            return { tipo: "imagen", ...resolveImage(i, who.sizes) };
          }
          case "diagrama": {
            const { tipo: _t, ...d } = b;
            return { tipo: "diagrama", ...resolveDiagram(d) };
          }
          case "firmas":
            return { tipo: "firmas", firmantes: b.firmantes.map((f) => { const s = f.firma ? who.sizes?.get(`firma:${f.firma}`) : undefined; return { ...f, ...(s ? { px: { w: s.width, h: s.height } } : {}) }; }) };
        }
      }),
    }));
  }

  if (spec.hojas) {
    ir.hojas = resolveSheets(spec.hojas, look);
    ir.hojas.forEach((h, i) => {
      const drawings = spec.hojas![i].dibujos ?? [];
      if (!drawings.length) return;
      // Sin celda propia, debajo de la última gráfica (o al lado de la tabla).
      let fila = Math.max(2, ...h.graficas.map((g) => g.ancla.fila + Math.ceil((g.alto ?? 9.5) / ROW_CM) + 2));
      h.dibujos = drawings.map(({ ubicacion, ...d }) => {
        const body = d.tipo === "imagen" ? { tipo: "imagen" as const, ...resolveImage(without(d), who.sizes) } : { tipo: "diagrama" as const, ...resolveDiagram(without(d)) };
        const at = ubicacion ? a1(ubicacion) : null;
        const ancla = at ? { col: at.col, fila: at.row } : { col: h.columnas.length ? h.columnas.length + 2 : 2, fila };
        if (!at) fila += Math.ceil((body.alto ?? 10) / ROW_CM) + 2;
        return { ...body, ancla };
      });
    });
    for (const s of ir.hojas) s.graficas.forEach(chartLimit);
    const cells = ir.hojas.reduce((n, s) => n + s.filas.length * s.columnas.length, 0);
    if (cells > L.totalCells) throw new SpecError(`el libro tiene ${cells} celdas (máximo ${L.totalCells}).`);
  }

  if (spec.diapositivas) {
    const slides: SlideIR[] = spec.diapositivas.map((s, i) => {
      const where = `Diapositiva ${i + 1}`;
      if (s.grafica) chartLimit();
      return {
        diseno: s.diseno ?? (s.cifras ? "cifra" : s.cita ? "cita" : s.columnas ? "dos_columnas" : "contenido"),
        titulo: s.titulo,
        ...(s.subtitulo ? { subtitulo: s.subtitulo } : {}),
        puntos: s.puntos ?? [],
        ...(s.tabla ? { tabla: resolveTable(s.tabla, where) } : {}),
        ...(s.grafica ? { grafica: resolveChart(s.grafica, where, look) } : {}),
        ...(s.diagrama ? { diagrama: resolveDiagram(s.diagrama) } : {}),
        ...(s.imagen ? { imagen: resolveImage(s.imagen, who.sizes) } : {}),
        ...pick(s, ["columnas", "cifras", "cita", "conclusion", "notas"]),
      };
    });
    // Sin una portada propia, la presentación abre con el título del documento.
    if (slides[0]?.diseno !== "portada") slides.unshift({ diseno: "portada", titulo: spec.titulo, ...(spec.subtitulo ? { subtitulo: spec.subtitulo } : {}), puntos: [] });
    if (slides.length > L.slides) throw new SpecError(`máximo ${L.slides} diapositivas.`);
    ir.diapositivas = slides;
  }

  const chars = sumChars(ir.secciones) + sumChars(ir.diapositivas);
  if (chars > L.totalChars) throw new SpecError(`el documento pasa de ${L.totalChars.toLocaleString("es-CO")} caracteres: divídelo en varios.`);
  if (sumChars(ir.hojas) > L.sheetChars) throw new SpecError(`el libro pasa de ${L.sheetChars.toLocaleString("es-CO")} caracteres: divídelo en varios.`);
  return ir;
}
