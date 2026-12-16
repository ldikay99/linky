/**
 * De lo que pidió el asistente al contenido final del documento: formatos de cada columna, fórmulas calculadas, gráficas
 * de las hojas con sus datos y valores por defecto. Todo lo que no cuadra (un texto en una columna numérica, una fórmula con
 * error, una gráfica con otro número de valores) se rechaza aquí, antes de armar el archivo, con una frase que dice dónde.
 */
import {
  DOC_LIMITS as L,
  colLetter,
  colNumber,
  defaultDecimals,
  formatValue,
  parseIsoDate,
  type Align,
  type BlockIR,
  type ChartIR,
  type ColIR,
  type DocIR,
  type Fmt,
  type Lang,
  type Scalar,
  type SheetCellIR,
  type SheetChartIR,
  type SheetIR,
  type SlideIR,
  type TableIR,
} from "../../shared/documents.js";
import { FormulaError, evaluate, parseFormula, refsOf, type Grid, type Parsed, type Value } from "./formula.js";
import type { ChartSpec, DocSpec, SheetSpec, TableSpec } from "./spec.js";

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

export function resolveChart(c: ChartSpec, where: string): ChartIR {
  const all = c.series.flatMap((s) => s.valores);
  if (c.grafica === "torta" && all.filter(isNum).every((v) => v === 0)) throw new SpecError(`${where}: la torta no tiene valores mayores que cero.`);
  return {
    grafica: c.grafica,
    ...(c.titulo ? { titulo: c.titulo } : {}),
    categorias: c.categorias,
    series: c.series.map((s) => ({ nombre: s.nombre, valores: s.valores })),
    apilada: c.apilada ?? false,
    ...chartFormat(all, c.formato, c.decimales),
    etiquetas: c.etiquetas ?? c.grafica === "torta",
    ...(c.ejeX ? { ejeX: c.ejeX } : {}),
    ...(c.ejeY ? { ejeY: c.ejeY } : {}),
    ...(c.fuente ? { fuente: c.fuente } : {}),
  };
}

/** Referencia A1 → columna y fila (desde 1). */
function a1(ref: string): { col: number; row: number } {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref)!;
  return { col: colNumber(m[1]), row: Number(m[2]) };
}

function resolveSheets(specs: SheetSpec[], lang: Lang): SheetIR[] {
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
  return drafts.map((d) => {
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
    const sheet: SheetIR = { nombre: d.spec.nombre, columnas: fixed, filas, totales: d.spec.totales ?? false, graficas: [] };
    sheet.graficas = (d.spec.graficas ?? []).map((g, k) => sheetChart(sheet, g, k, lang));
    return sheet;
  });
}

function sheetChart(sheet: SheetIR, g: NonNullable<SheetSpec["graficas"]>[number], index: number, lang: Lang): SheetChartIR {
  const where = `Hoja «${sheet.nombre}», gráfica ${index + 1}`;
  const width = sheet.columnas.length;
  const letters = [g.categorias, ...g.series];
  for (const l of letters) if (colNumber(l) < 1 || colNumber(l) > width) throw new SpecError(`${where}: la columna ${l} no existe (la hoja tiene ${width}, hasta ${colLetter(width)}).`);
  const last = sheet.filas.length + 1 - (sheet.totales ? 1 : 0);
  const desde = g.desde ?? 2;
  const hasta = g.hasta ?? last;
  if (hasta < desde) throw new SpecError(`${where}: no hay filas de datos para graficar.`);
  if (hasta > sheet.filas.length + 1) throw new SpecError(`${where}: «hasta» es ${hasta} y la hoja llega a la fila ${sheet.filas.length + 1}.`);
  const value = (c: number, row: number): Scalar => {
    const x = sheet.filas[row - 2]?.[c - 1] ?? null;
    return x !== null && typeof x === "object" ? x.v : x;
  };
  const catCol = colNumber(g.categorias);
  const cat = sheet.columnas[catCol - 1];
  const categorias = Array.from({ length: hasta - desde + 1 }, (_, i) => {
    const v = value(catCol, desde + i);
    return v === null ? "" : formatValue(v, cat.formato === "fecha" ? "fecha" : "texto", 0, lang);
  });
  const series = g.series.map((l) => {
    const c = colNumber(l);
    return {
      nombre: sheet.columnas[c - 1].titulo,
      valores: Array.from({ length: hasta - desde + 1 }, (_, i) => {
        const v = value(c, desde + i);
        if (v !== null && v !== "" && !isNum(v)) throw new SpecError(`${where}: la columna ${l} (${sheet.columnas[c - 1].titulo}) tiene texto en la fila ${desde + i}; las series deben ser números.`);
        return v === "" ? null : (v as number | null);
      }),
    };
  });
  if (categorias.length > L.chartPoints) throw new SpecError(`${where}: tiene ${categorias.length} puntos (máximo ${L.chartPoints}). Acota con «desde» y «hasta».`);
  if (g.grafica === "torta" && (g.series.length !== 1 || categorias.length > L.pieSlices)) throw new SpecError(`${where}: la torta lleva una sola serie y hasta ${L.pieSlices} porciones.`);
  const first = sheet.columnas[colNumber(g.series[0]) - 1];
  const base = resolveChart({ grafica: g.grafica, ...(g.titulo ? { titulo: g.titulo } : {}), categorias, series, apilada: g.apilada, formato: g.formato ?? (NUMERIC.includes(first.formato) ? first.formato : undefined), decimales: g.decimales ?? (g.formato || !NUMERIC.includes(first.formato) ? undefined : first.decimales), etiquetas: g.etiquetas, ejeX: g.ejeX, ejeY: g.ejeY, fuente: g.fuente }, where);
  const at = g.ubicacion ? a1(g.ubicacion) : { col: width + 2, row: 2 + index * 19 };
  return { ...base, rango: { categorias: g.categorias, series: g.series, desde, hasta }, ancla: { col: at.col, fila: at.row } };
}

const sumChars = (v: unknown): number => (typeof v === "string" ? v.length : Array.isArray(v) ? v.reduce<number>((n, x) => n + sumChars(x), 0) : v && typeof v === "object" ? Object.values(v).reduce<number>((n, x) => n + sumChars(x), 0) : 0);

/** El contenido final del documento; lanza SpecError si algo no cuadra o pasa de los límites. */
export function resolveDoc(spec: DocSpec, who: { author: string; today: string }): DocIR {
  const idioma: Lang = spec.idioma ?? "es";
  const cover = spec.portada ? { detalle: spec.portada === true ? [] : (spec.portada.detalle ?? []) } : null;
  const ir: DocIR = { v: 1, formato: spec.formato, titulo: spec.titulo, ...(spec.subtitulo ? { subtitulo: spec.subtitulo } : {}), autor: who.author, idioma, fecha: who.today, portada: cover, secciones: [], hojas: [], diapositivas: [] };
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
            return { tipo: "parrafo", texto: b.texto, estilo: b.estilo ?? "normal" };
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
            return { tipo: "grafica", ...resolveChart(c, where) };
          }
          case "salto":
            return { tipo: "salto" };
        }
      }),
    }));
  }

  if (spec.hojas) {
    ir.hojas = resolveSheets(spec.hojas, idioma);
    for (const s of ir.hojas) s.graficas.forEach(chartLimit);
    const cells = ir.hojas.reduce((n, s) => n + s.filas.length * s.columnas.length, 0);
    if (cells > L.totalCells) throw new SpecError(`el libro tiene ${cells} celdas (máximo ${L.totalCells}).`);
  }

  if (spec.diapositivas) {
    const slides: SlideIR[] = spec.diapositivas.map((s, i) => {
      const where = `Diapositiva ${i + 1}`;
      if (s.grafica) chartLimit();
      return {
        diseno: s.diseno ?? "contenido",
        titulo: s.titulo,
        ...(s.subtitulo ? { subtitulo: s.subtitulo } : {}),
        puntos: s.puntos ?? [],
        ...(s.tabla ? { tabla: resolveTable(s.tabla, where) } : {}),
        ...(s.grafica ? { grafica: resolveChart(s.grafica, where) } : {}),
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
