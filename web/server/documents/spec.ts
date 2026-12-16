/**
 * Lo que el asistente le pide a Linky: un documento descrito con datos, nunca con código ni HTML. Cada campo se valida
 * aquí (tipos, largos, rangos) antes de armar nada; lo que no encaja se rechaza con una frase que el asistente corrige.
 */
import { z } from "zod";
import { DOC_FORMATS, DOC_LIMITS as L } from "../../shared/documents.js";

const text = (max: number) => z.string({ error: "debe ser texto" }).trim().min(1, { error: "no puede estar vacío" }).max(max, { error: `máximo ${max} caracteres` });
const bool = z.boolean({ error: "debe ser verdadero o falso" });
const fmt = z.enum(["texto", "entero", "decimal", "moneda", "porcentaje", "fecha"], { error: "formato no válido (texto, entero, decimal, moneda, porcentaje o fecha)" });
const decimals = z.int({ error: "debe ser un entero" }).min(0).max(6);

const column = z
  .object({
    titulo: text(80),
    formato: fmt.optional(),
    decimales: decimals.optional(),
    alinear: z.enum(["izquierda", "centro", "derecha"]).optional(),
  })
  .strict();

const cell = z.union([z.string().max(2_000, { error: "una celda admite hasta 2000 caracteres" }), z.number({ error: "debe ser texto o número" }).finite({ error: "el número no es válido" })]).nullable();

const tableShape = {
  titulo: text(L.titleChars).optional(),
  columnas: z.array(column).min(1, { error: "falta al menos una columna" }).max(L.tableCols, { error: `máximo ${L.tableCols} columnas` }),
  filas: z.array(z.array(cell).max(L.sheetCols)).max(L.tableRows, { error: `máximo ${L.tableRows} filas` }),
  totales: bool.optional(),
  fuente: text(300).optional(),
};
const table = z.object(tableShape).strict();

const category = z.union([z.string(), z.number()]).transform(String).pipe(text(80));

const chartShape = {
  grafica: z.enum(["columnas", "barras", "lineas", "areas", "torta"], { error: "debe ser columnas, barras, lineas, areas o torta" }),
  titulo: text(L.titleChars).optional(),
  categorias: z.array(category).min(1, { error: "faltan las categorías" }).max(L.chartPoints, { error: `máximo ${L.chartPoints} categorías` }),
  series: z
    .array(z.object({ nombre: text(80), valores: z.array(z.number({ error: "los valores deben ser números" }).finite().nullable()).max(L.chartPoints) }).strict())
    .min(1, { error: "falta al menos una serie" })
    .max(L.chartSeries, { error: `máximo ${L.chartSeries} series` }),
  apilada: bool.optional(),
  formato: fmt.optional(),
  decimales: decimals.optional(),
  etiquetas: bool.optional(),
  ejeX: text(80).optional(),
  ejeY: text(80).optional(),
  fuente: text(300).optional(),
};
/** Lo que une los datos de una gráfica: un valor por categoría y las reglas de la torta. */
const chartRules = (c: { grafica: string; categorias: string[]; series: Array<{ nombre: string; valores: Array<number | null> }> }, ctx: z.RefinementCtx) => {
    c.series.forEach((s, i) => {
      if (s.valores.length !== c.categorias.length) ctx.addIssue({ code: "custom", path: ["series", i, "valores"], message: `la serie «${s.nombre}» tiene ${s.valores.length} valores y hay ${c.categorias.length} categorías: deben coincidir` });
    });
    if (c.grafica === "torta") {
      if (c.series.length !== 1) ctx.addIssue({ code: "custom", path: ["series"], message: "la torta lleva una sola serie" });
      if (c.categorias.length > L.pieSlices) ctx.addIssue({ code: "custom", path: ["categorias"], message: `la torta admite hasta ${L.pieSlices} porciones: agrupa las menores en «Otros»` });
      if (c.series[0]?.valores.some((v) => v !== null && v < 0)) ctx.addIssue({ code: "custom", path: ["series", 0, "valores"], message: "la torta no admite valores negativos" });
    }
};
const chart = z.object(chartShape).strict().superRefine(chartRules);

const block = z.discriminatedUnion(
  "tipo",
  [
    z.object({ tipo: z.literal("parrafo"), texto: text(L.textChars), estilo: z.enum(["normal", "destacado", "nota"]).optional() }).strict(),
    z.object({ tipo: z.literal("subtitulo"), texto: text(L.titleChars) }).strict(),
    z.object({ tipo: z.literal("lista"), items: z.array(text(1_000)).min(1).max(L.listItems, { error: `máximo ${L.listItems} elementos` }), ordenada: bool.optional() }).strict(),
    z.object({ tipo: z.literal("tabla"), ...tableShape }).strict(),
    z.object({ tipo: z.literal("grafica"), ...chartShape }).strict().superRefine(chartRules),
    z.object({ tipo: z.literal("salto") }).strict(),
  ],
  { error: "el tipo del bloque debe ser parrafo, subtitulo, lista, tabla, grafica o salto" },
);

const section = z.object({ titulo: text(L.titleChars), bloques: z.array(block).max(100, { error: "máximo 100 bloques por sección" }) }).strict();

const A1 = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
const colLetters = z.string().regex(/^[A-Z]{1,3}$/, { error: "debe ser la letra de la columna, por ejemplo A" });

const sheetChart = z
  .object({
    grafica: chartShape.grafica,
    titulo: text(L.titleChars).optional(),
    categorias: colLetters,
    series: z.array(colLetters).min(1).max(L.chartSeries),
    desde: z.int().min(2).max(L.sheetRows + 1).optional(),
    hasta: z.int().min(2).max(L.sheetRows + 1).optional(),
    ubicacion: z.string().regex(A1, { error: "debe ser una celda, por ejemplo H2" }).optional(),
    apilada: bool.optional(),
    formato: fmt.optional(),
    decimales: decimals.optional(),
    etiquetas: bool.optional(),
    ejeX: text(80).optional(),
    ejeY: text(80).optional(),
    fuente: text(300).optional(),
  })
  .strict();

const sheetName = text(L.sheetNameChars).refine((n) => !/[[\]:*?/\\]/.test(n) && !/^'|'$/.test(n), { error: "el nombre de la hoja no admite [ ] : * ? / \\ ni comillas al inicio o al final" });

const sheet = z
  .object({
    nombre: sheetName,
    columnas: z.array(column).min(1, { error: "falta al menos una columna" }).max(L.sheetCols, { error: `máximo ${L.sheetCols} columnas` }),
    filas: z.array(z.array(cell).max(L.sheetCols)).max(L.sheetRows, { error: `máximo ${L.sheetRows} filas` }),
    totales: bool.optional(),
    formulas: z.array(z.object({ celda: z.string().regex(A1, { error: "debe ser una celda, por ejemplo B7" }), formula: text(300) }).strict()).max(2_000, { error: "máximo 2000 fórmulas" }).optional(),
    graficas: z.array(sheetChart).max(6, { error: "máximo 6 gráficas por hoja" }).optional(),
  })
  .strict();

const slide = z
  .object({
    diseno: z.enum(["portada", "seccion", "contenido"]).optional(),
    titulo: text(120),
    subtitulo: text(200).optional(),
    puntos: z.array(text(300)).max(L.slideBullets, { error: `máximo ${L.slideBullets} puntos por diapositiva` }).optional(),
    tabla: table.optional(),
    grafica: chart.optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if (s.tabla && s.grafica) ctx.addIssue({ code: "custom", message: "una diapositiva lleva una tabla o una gráfica, no las dos: usa otra diapositiva" });
    if ((s.diseno === "portada" || s.diseno === "seccion") && (s.puntos?.length || s.tabla || s.grafica)) ctx.addIssue({ code: "custom", message: "las diapositivas de portada y de sección solo llevan título y subtítulo" });
    if (s.tabla && s.tabla.columnas.length > L.slideTableCols) ctx.addIssue({ code: "custom", path: ["tabla", "columnas"], message: `en una diapositiva caben ${L.slideTableCols} columnas` });
    if (s.tabla && s.tabla.filas.length > L.slideTableRows) ctx.addIssue({ code: "custom", path: ["tabla", "filas"], message: `en una diapositiva caben ${L.slideTableRows} filas: reparte la tabla en varias diapositivas` });
  });

export const docSpec = z
  .object({
    formato: z.enum(DOC_FORMATS, { error: "formato no válido (docx, xlsx, pptx, pdf, csv o md)" }),
    titulo: text(L.titleChars),
    nombre: text(L.nameChars).optional(),
    subtitulo: text(200).optional(),
    idioma: z.enum(["es", "en"]).optional(),
    portada: z.union([z.literal(true), z.object({ detalle: z.array(text(200)).max(6).optional() }).strict()]).optional(),
    secciones: z.array(section).max(L.sections, { error: `máximo ${L.sections} secciones` }).optional(),
    hojas: z.array(sheet).max(L.sheets, { error: `máximo ${L.sheets} hojas` }).optional(),
    diapositivas: z.array(slide).max(L.slides, { error: `máximo ${L.slides} diapositivas` }).optional(),
    separador: z.enum([",", ";", "\t"]).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    const need = (key: "secciones" | "hojas" | "diapositivas", why: string) => {
      if (!d[key]?.length) ctx.addIssue({ code: "custom", path: [key], message: `${why} necesita «${key}»` });
    };
    const forbid = (key: "secciones" | "hojas" | "diapositivas", why: string) => {
      if (d[key]?.length) ctx.addIssue({ code: "custom", path: [key], message: `${why} no lleva «${key}»` });
    };
    const text = d.formato === "docx" || d.formato === "pdf" || d.formato === "md";
    const label = d.formato === "docx" ? "Word" : d.formato === "pdf" ? "PDF" : d.formato === "md" ? "Markdown" : d.formato === "xlsx" ? "Excel" : d.formato === "csv" ? "CSV" : "PowerPoint";
    if (text) {
      need("secciones", label);
      forbid("hojas", label);
      forbid("diapositivas", label);
    } else if (d.formato === "xlsx" || d.formato === "csv") {
      need("hojas", label);
      forbid("secciones", label);
      forbid("diapositivas", label);
      if (d.formato === "csv" && (d.hojas?.length ?? 0) > 1) ctx.addIssue({ code: "custom", path: ["hojas"], message: "un CSV es una sola tabla: manda una hoja o pide Excel" });
    } else {
      need("diapositivas", label);
      forbid("secciones", label);
      forbid("hojas", label);
    }
    if (d.separador && d.formato !== "csv") ctx.addIssue({ code: "custom", path: ["separador"], message: "el separador es solo para CSV" });
  });

export type DocSpec = z.infer<typeof docSpec>;
export type SheetSpec = z.infer<typeof sheet>;
export type SlideSpec = z.infer<typeof slide>;
export type ChartSpec = z.infer<typeof chart>;
export type TableSpec = z.infer<typeof table>;
export type BlockSpec = z.infer<typeof block>;

/** Nombres de los campos de cada objeto, para comprobar que el esquema que lee el modelo los describe todos. */
export const SPEC_KEYS = {
  doc: Object.keys(docSpec.shape),
  column: Object.keys(column.shape),
  table: Object.keys(tableShape),
  chart: Object.keys(chartShape),
  sheet: Object.keys(sheet.shape),
  sheetChart: Object.keys(sheetChart.shape),
  slide: Object.keys(slide.shape),
  section: Object.keys(section.shape),
};

/** Primer error de la validación, con la ruta del campo, en una frase. Hasta tres para que el asistente los corrija juntos. */
export function describeIssues(error: z.ZodError, max = 3): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const i of error.issues) {
    if (i.code === "invalid_union" && i.errors?.length) {
      // El bloque no encajó con ningún tipo: se muestran los errores del tipo que dijo ser.
      const inner = i.errors.flat()[0];
      if (inner) out.push(where(i.path, inner.path, inner.message));
      continue;
    }
    const line = where(i.path, [], i.message);
    if (!seen.has(line)) out.push(line);
    seen.add(line);
  }
  return [...new Set(out)].slice(0, max).join("; ");
}

const where = (path: PropertyKey[], rest: PropertyKey[], message: string) => {
  const p = [...path, ...rest].map((k) => (typeof k === "number" ? `[${k + 1}]` : String(k))).join(".").replace(/\.\[/g, "[");
  return p ? `${p}: ${message}` : message;
};
