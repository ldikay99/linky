/**
 * Lo que el asistente le pide a Linky: un documento descrito con datos, nunca con código ni HTML. Cada campo se valida
 * aquí (tipos, largos, rangos) antes de armar nada; lo que no encaja se rechaza con una frase que el asistente corrige.
 */
import { z } from "zod";
import { PALETTE_NAMES, parseColor } from "../../shared/colors.js";
import { DIAGRAM_KINDS, NODE_SHAPES } from "../../shared/diagram/index.js";
import { CHART_KINDS, CROPS, DOC_FORMATS, DOC_LIMITS as L, FONTS, LABEL_KINDS, LEGENDS, SLIDE_LAYOUTS, TEMAS, cellAreas, parseIsoDate } from "../../shared/documents.js";

const text = (max: number) => z.string({ error: "debe ser texto" }).trim().min(1, { error: "no puede estar vacío" }).max(max, { error: `máximo ${max} caracteres` });
const bool = z.boolean({ error: "debe ser verdadero o falso" });
const fmt = z.enum(["texto", "entero", "decimal", "moneda", "porcentaje", "fecha"], { error: "formato no válido (texto, entero, decimal, moneda, porcentaje o fecha)" });
const decimals = z.int({ error: "debe ser un entero" }).min(0).max(6);

const align = z.enum(["izquierda", "centro", "derecha"], { error: "debe ser izquierda, centro o derecha" });
/** Un color por nombre («verde», «gris claro») o por código (#RRGGBB): queda como RRGGBB. */
const color = z.string({ error: "debe ser un color" }).max(40).transform((raw, ctx) => {
  const c = parseColor(raw);
  if (c) return c;
  ctx.addIssue({ code: "custom", message: `no se reconoce el color «${raw}»: usa su código, por ejemplo #2E8B57` });
  return z.NEVER;
});
const colors = z.array(color).min(1, { error: "falta al menos un color" }).max(24, { error: "máximo 24 colores" });
const palette = z.enum(PALETTE_NAMES as [string, ...string[]], { error: `debe ser ${PALETTE_NAMES.join(", ")}` });
const cm = (min: number, max: number) => z.number({ error: "debe ser un número (centímetros)" }).min(min, { error: `mínimo ${min} cm` }).max(max, { error: `máximo ${max} cm` });

const column = z
  .object({
    titulo: text(80),
    formato: fmt.optional(),
    decimales: decimals.optional(),
    alinear: align.optional(),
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

const number = z.number({ error: "los valores deben ser números" }).finite();
/** Lo que se puede decidir de una gráfica, igual en un documento, una diapositiva o una hoja. */
const chartLook = {
  grafica: z.enum(CHART_KINDS, { error: `debe ser ${CHART_KINDS.join(", ")}` }),
  titulo: text(L.titleChars).optional(),
  apilada: bool.optional(),
  porcentual: bool.optional(),
  orden: z.enum(["mayor", "menor", "nombre", "original"], { error: "debe ser mayor, menor, nombre u original" }).optional(),
  colores: colors.optional(),
  paleta: palette.optional(),
  leyenda: z.enum(LEGENDS, { error: `debe ser ${LEGENDS.join(", ")}` }).optional(),
  etiquetas: z.union([bool, z.enum([...LABEL_KINDS, "no"])], { error: `debe ser ${LABEL_KINDS.join(", ")} o no` }).optional(),
  formato: fmt.optional(),
  decimales: decimals.optional(),
  ejeX: text(80).optional(),
  ejeY: text(80).optional(),
  ejeY2: text(80).optional(),
  minimo: number.optional(),
  maximo: number.optional(),
  cuadricula: bool.optional(),
  intervalos: z.int().min(2).max(60).optional(),
  totales: z.array(category).max(L.chartPoints).optional(),
  ancho: cm(4, 60).optional(),
  alto: cm(3, 40).optional(),
  alinear: align.optional(),
  fuente: text(300).optional(),
};
const seriesKinds = z.enum(["columnas", "lineas", "areas"], { error: "debe ser columnas, lineas o areas" });

const chartShape = {
  ...chartLook,
  categorias: z.array(category).max(L.chartRaw, { error: `máximo ${L.chartPoints} categorías` }).optional(),
  series: z
    .array(z.object({ nombre: text(80), valores: z.array(number.nullable()).min(1).max(L.chartRaw), x: z.array(number).max(L.chartRaw).optional(), tipo: seriesKinds.optional(), eje2: bool.optional(), color: color.optional() }).strict())
    .min(1, { error: "falta al menos una serie" })
    .max(L.chartSeries, { error: `máximo ${L.chartSeries} series` }),
};
/** Lo que une los datos de una gráfica: un valor por categoría y lo que pide cada tipo. */
const chartRules = (c: { grafica: string; categorias?: string[]; series: Array<{ nombre: string; valores: Array<number | null>; x?: number[] }> }, ctx: z.RefinementCtx) => {
  const bad = (path: PropertyKey[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (c.grafica === "dispersion") {
    c.series.forEach((s, i) => {
      if (!s.x) bad(["series", i, "x"], `la serie «${s.nombre}» necesita «x»: un número por cada valor`);
      else if (s.x.length !== s.valores.length) bad(["series", i, "x"], `la serie «${s.nombre}» tiene ${s.x.length} valores de x y ${s.valores.length} de y: deben coincidir`);
    });
    return;
  }
  if (c.grafica === "histograma") {
    if (c.series.length !== 1) bad(["series"], "el histograma lleva una sola serie con los datos sueltos");
    return;
  }
  const n = c.categorias?.length ?? 0;
  if (!n) bad(["categorias"], "faltan las categorías");
  if (n > L.chartPoints) bad(["categorias"], `máximo ${L.chartPoints} categorías`);
  c.series.forEach((s, i) => {
    if (n && s.valores.length !== n) bad(["series", i, "valores"], `la serie «${s.nombre}» tiene ${s.valores.length} valores y hay ${n} categorías: deben coincidir`);
  });
  if (c.grafica === "cascada" && c.series.length !== 1) bad(["series"], "la cascada lleva una sola serie: lo que suma o resta cada categoría");
  if (c.grafica === "torta" || c.grafica === "dona") {
    if (c.series.length !== 1) bad(["series"], `la ${c.grafica} lleva una sola serie`);
    if (n > L.pieSlices) bad(["categorias"], `la ${c.grafica} admite hasta ${L.pieSlices} porciones: agrupa las menores en «Otros»`);
    if (c.series[0]?.valores.some((v) => v !== null && v < 0)) bad(["series", 0, "valores"], `la ${c.grafica} no admite valores negativos`);
  }
};
const chart = z.object(chartShape).strict().superRefine(chartRules);

// ---- imágenes, diagramas y firmas
const fileId = z.uuid({ error: "debe ser el id de un adjunto de la conversación" });
const imageShape = {
  archivo: fileId,
  ancho: cm(0.5, 60).optional(),
  alto: cm(0.5, 40).optional(),
  alinear: align.optional(),
  alrededor: bool.optional(),
  recorte: z.enum(Object.keys(CROPS) as [keyof typeof CROPS, ...Array<keyof typeof CROPS>], { error: `debe ser ${Object.keys(CROPS).join(", ")}` }).optional(),
  pie: text(300).optional(),
  alt: text(300).optional(),
};
const ref = z.string({ error: "falta el id" }).trim().min(1, { error: "falta el id" }).max(60);
const node = z
  .object({ id: ref, texto: text(300), forma: z.enum(NODE_SHAPES, { error: `debe ser ${NODE_SHAPES.join(", ")}` }).optional(), detalle: text(300).optional(), grupo: z.string().trim().max(80).optional(), color: color.optional(), campos: z.array(text(80)).max(40).optional(), inicio: text(40).optional(), fin: text(40).optional(), avance: z.number().min(0).max(100).optional() })
  .strict();
const link = z
  .object({ de: ref, a: ref, texto: z.string().trim().max(200).optional(), punteada: bool.optional(), deCard: z.string().trim().max(10).optional(), aCard: z.string().trim().max(10).optional(), sinFlecha: bool.optional(), color: color.optional() })
  .strict();
const diagramShape = {
  clase: z.enum(DIAGRAM_KINDS, { error: `debe ser ${DIAGRAM_KINDS.join(", ")} (una gráfica de barras, líneas o torta no es un diagrama: va con grafica, categorias y series)` }),
  titulo: text(L.titleChars).optional(),
  direccion: z.enum(["abajo", "derecha"], { error: "debe ser abajo o derecha" }).optional(),
  nodos: z.array(node, { error: (i) => (i.input === undefined ? 'faltan los nodos: [{"id": "a", "texto": "Recibir"}, {"id": "b", "texto": "Aprobar"}]' : "debe ser una lista de nodos {id, texto}") }).min(1, { error: "faltan los nodos" }).max(L.diagramNodes, { error: `máximo ${L.diagramNodes} nodos: divídelo en varios diagramas` }),
  enlaces: z.array(link).max(L.diagramNodes * 3).optional(),
  grupos: z.array(z.object({ id: ref, texto: text(80), color: color.optional() }).strict()).max(20).optional(),
  ancho: cm(4, 60).optional(),
  alto: cm(3, 40).optional(),
  alinear: align.optional(),
  fuente: text(300).optional(),
};
const DATED = new Set(["linea_de_tiempo", "gantt"]);
const diagramRules = (d: { clase: string; nodos: Array<{ id: string; inicio?: string; fin?: string }>; enlaces?: Array<{ de: string; a: string }> }, ctx: z.RefinementCtx) => {
  const bad = (path: PropertyKey[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const ids = new Set<string>();
  d.nodos.forEach((n, i) => {
    if (ids.has(n.id)) bad(["nodos", i, "id"], `el id «${n.id}» está repetido`);
    ids.add(n.id);
    if (d.clase === "gantt") {
      if (!n.inicio || !parseIsoDate(n.inicio)) bad(["nodos", i, "inicio"], "en un Gantt cada tarea lleva su fecha de inicio AAAA-MM-DD");
      else if (n.fin && (!parseIsoDate(n.fin) || n.fin < n.inicio)) bad(["nodos", i, "fin"], "debe ser una fecha AAAA-MM-DD igual o posterior al inicio");
    }
  });
  (d.enlaces ?? []).forEach((e, i) => {
    for (const k of ["de", "a"] as const) if (!ids.has(e[k])) bad(["enlaces", i, k], `no hay un nodo con id «${e[k]}»`);
  });
  if (!DATED.has(d.clase) && d.nodos.length > 1 && !d.enlaces?.length) bad(["enlaces"], "faltan los enlaces entre los nodos");
};
const diagram = z.object(diagramShape).strict().superRefine(diagramRules);
const image = z.object(imageShape).strict();
const signers = z.array(z.object({ nombre: text(120).optional(), cargo: text(120).optional(), fecha: text(40).optional(), firma: fileId.optional() }).strict()).min(1, { error: "falta al menos un firmante" }).max(12);

const block = z.discriminatedUnion(
  "tipo",
  [
    z.object({ tipo: z.literal("parrafo"), texto: text(L.textChars), estilo: z.enum(["normal", "destacado", "nota"]).optional(), alinear: z.enum(["izquierda", "centro", "derecha", "justificado"]).optional() }).strict(),
    z.object({ tipo: z.literal("subtitulo"), texto: text(L.titleChars) }).strict(),
    z.object({ tipo: z.literal("lista"), items: z.array(text(1_000)).min(1).max(L.listItems, { error: `máximo ${L.listItems} elementos` }), ordenada: bool.optional() }).strict(),
    z.object({ tipo: z.literal("tabla"), ...tableShape }).strict(),
    z.object({ tipo: z.literal("grafica"), ...chartShape }).strict().superRefine(chartRules),
    z.object({ tipo: z.literal("salto") }).strict(),
    z.object({ tipo: z.literal("imagen"), ...imageShape }).strict(),
    z.object({ tipo: z.literal("diagrama"), ...diagramShape }).strict().superRefine(diagramRules),
    z.object({ tipo: z.literal("firmas"), firmantes: signers }).strict(),
  ],
  { error: "el tipo del bloque debe ser parrafo, subtitulo, lista, tabla, grafica, diagrama, imagen, firmas o salto" },
);

const section = z.object({ titulo: z.string({ error: "debe ser texto" }).trim().max(L.titleChars).default(""), bloques: z.array(block).max(100, { error: "máximo 100 bloques por sección" }) }).strict();

const A1 = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
const colLetters = z.string().regex(/^[A-Z]{1,3}$/, { error: "debe ser la letra de la columna, por ejemplo A" });

const anchor = z.string().regex(A1, { error: "debe ser una celda, por ejemplo H2" }).optional();
const sheetChart = z
  .object({
    ...chartLook,
    categorias: colLetters,
    series: z.array(colLetters).min(1).max(L.chartSeries),
    lineas: z.array(colLetters).max(L.chartSeries).optional(),
    segundoEje: z.array(colLetters).max(L.chartSeries).optional(),
    hoja: text(L.sheetNameChars).optional(),
    desde: z.int().min(2).max(L.sheetRows + 1).optional(),
    hasta: z.int().min(2).max(L.sheetRows + 1).optional(),
    ubicacion: anchor,
  })
  .strict();

const sheetName = text(L.sheetNameChars).refine((n) => !/[[\]:*?/\\]/.test(n) && !/^'|'$/.test(n), { error: "el nombre de la hoja no admite [ ] : * ? / \\ ni comillas al inicio o al final" });

const sheet = z
  .object({
    nombre: sheetName,
    // Una hoja sin columnas sirve para poner solo gráficas (con los datos de otra).
    columnas: z.array(column).max(L.sheetCols, { error: `máximo ${L.sheetCols} columnas` }),
    filas: z.array(z.array(cell).max(L.sheetCols)).max(L.sheetRows, { error: `máximo ${L.sheetRows} filas` }),
    totales: bool.optional(),
    formulas: z.array(z.object({ celda: z.string().regex(A1, { error: "debe ser una celda, por ejemplo B7" }), formula: text(300) }).strict()).max(2_000, { error: "máximo 2000 fórmulas" }).optional(),
    graficas: z.array(sheetChart).max(6, { error: "máximo 6 gráficas por hoja" }).optional(),
    estilos: z
      .array(
        z
          .object({
            celdas: z.string({ error: "faltan las celdas, por ejemplo A2:D2" }).max(400).refine((v) => cellAreas(v) !== null, { error: "deben ser celdas como A2:D2, D:D (una columna) o 3:3 (una fila)" }),
            valor: z.union([text(200), z.number()]).optional(),
            fondo: color.nullable().optional(),
            color: color.nullable().optional(),
            negrita: bool.optional(),
          })
          .strict()
          .refine((s) => s.fondo !== undefined || s.color !== undefined || s.negrita !== undefined, { error: "falta fondo, color o negrita" }),
      )
      .max(500, { error: "máximo 500 estilos por hoja" })
      .optional(),
    dibujos: z
      .array(z.discriminatedUnion("tipo", [z.object({ tipo: z.literal("imagen"), ...imageShape, ubicacion: anchor }).strict(), z.object({ tipo: z.literal("diagrama"), ...diagramShape, ubicacion: anchor }).strict().superRefine(diagramRules)], { error: "el tipo debe ser imagen o diagrama" }))
      .max(12, { error: "máximo 12 imágenes o diagramas por hoja" })
      .optional(),
  })
  .strict();

const slide = z
  .object({
    diseno: z.enum(SLIDE_LAYOUTS, { error: `debe ser ${SLIDE_LAYOUTS.join(", ")}` }).optional(),
    titulo: text(120),
    subtitulo: text(200).optional(),
    puntos: z.array(text(300)).max(L.slideBullets, { error: `máximo ${L.slideBullets} puntos por diapositiva` }).optional(),
    tabla: table.optional(),
    grafica: chart.optional(),
    diagrama: diagram.optional(),
    imagen: image.optional(),
    columnas: z.array(z.object({ titulo: text(80).optional(), texto: text(600).optional(), puntos: z.array(text(300)).max(10).optional(), color: color.optional() }).strict()).min(2, { error: "van dos o tres columnas" }).max(3, { error: "van dos o tres columnas" }).optional(),
    cifras: z.array(z.object({ valor: text(24), texto: text(160), nota: text(160).optional(), color: color.optional() }).strict()).min(1).max(6, { error: "máximo 6 cifras por diapositiva" }).optional(),
    cita: z.object({ texto: text(500), autor: text(120).optional() }).strict().optional(),
    conclusion: text(240).optional(),
    notas: text(4_000).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const visuals = [s.tabla, s.grafica, s.diagrama, s.imagen].filter(Boolean).length;
    if (visuals > 1) ctx.addIssue({ code: "custom", message: "una diapositiva lleva una tabla, una gráfica, un diagrama o una imagen, no varias: usa otra diapositiva" });
    if (visuals && (s.columnas || s.cifras)) ctx.addIssue({ code: "custom", message: "las columnas o las cifras ya llenan la diapositiva: pon la tabla, gráfica, diagrama o imagen en otra" });
    if (s.diseno === "seccion" && (s.puntos?.length || (visuals && !s.imagen))) ctx.addIssue({ code: "custom", message: "una sección solo lleva título, subtítulo y, si acaso, una imagen" });
    if (s.diseno === "portada" && (s.puntos?.length || (visuals && !s.imagen))) ctx.addIssue({ code: "custom", message: "la portada y las secciones solo llevan título, subtítulo y, si acaso, una imagen" });
    if (s.diseno === "agenda" && !s.puntos?.length) ctx.addIssue({ code: "custom", path: ["puntos"], message: "la agenda lleva sus temas en «puntos»" });
    if ((s.diseno === "dos_columnas" || s.diseno === "comparacion") && !s.columnas) ctx.addIssue({ code: "custom", path: ["columnas"], message: `«${s.diseno}» lleva sus «columnas»` });
    if (s.diseno === "cifra" && !s.cifras) ctx.addIssue({ code: "custom", path: ["cifras"], message: "«cifra» lleva sus «cifras»: valor y lo que significa" });
    if (s.diseno === "imagen" && !s.imagen) ctx.addIssue({ code: "custom", path: ["imagen"], message: "«imagen» lleva la imagen que llena la lámina" });
    if (s.tabla && s.tabla.columnas.length > L.slideTableCols) ctx.addIssue({ code: "custom", path: ["tabla", "columnas"], message: `en una diapositiva caben ${L.slideTableCols} columnas` });
    if (s.tabla && s.tabla.filas.length > L.slideTableRows) ctx.addIssue({ code: "custom", path: ["tabla", "filas"], message: `en una diapositiva caben ${L.slideTableRows} filas: reparte la tabla en varias diapositivas` });
  });

export const docSpec = z
  .object({
    formato: z.enum(DOC_FORMATS, { error: "formato no válido (docx, xlsx, pptx, pdf, odt, ods, odp, csv, tsv, md, txt, html, rtf, json, jsonl, xml, png, jpg, webp o svg)" }),
    titulo: text(L.titleChars),
    nombre: text(L.nameChars).optional(),
    subtitulo: text(200).optional(),
    idioma: z.enum(["es", "en"]).optional(),
    colorPrincipal: color.optional(),
    colores: colors.optional(),
    paleta: palette.optional(),
    letra: z.enum(FONTS, { error: `debe ser ${FONTS.join(", ")}` }).optional(),
    tema: z.enum(TEMAS, { error: `debe ser ${TEMAS.join(", ")}` }).optional(),
    autoria: bool.optional(),
    orientacion: z.enum(["vertical", "horizontal"], { error: "debe ser vertical u horizontal" }).optional(),
    paginasMax: z.int().min(1).max(400).optional(),
    portada: z.union([z.literal(true), z.object({ detalle: z.array(text(200)).max(6).optional() }).strict()]).optional(),
    secciones: z.array(section).max(L.sections, { error: `máximo ${L.sections} secciones` }).optional(),
    hojas: z.array(sheet).max(L.sheets, { error: `máximo ${L.sheets} hojas` }).optional(),
    diapositivas: z.array(slide).max(L.slides, { error: `máximo ${L.slides} diapositivas` }).optional(),
    separador: z.enum([",", ";", "\t"]).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    // El contenido se describe una vez (secciones, hojas o diapositivas) y sirve para cualquier formato.
    const kinds = (["secciones", "hojas", "diapositivas"] as const).filter((k) => d[k]?.length);
    const areas = (d.hojas ?? []).reduce((n, h) => n + (h.estilos ?? []).reduce((m, s) => m + s.celdas.split(",").length, 0), 0);
    if (areas > L.styleAreas) ctx.addIssue({ code: "custom", path: ["hojas"], message: `los estilos nombran ${areas} zonas de celdas y el máximo es ${L.styleAreas}: usa rangos (A2:D40), columnas (D:D) o «valor» en vez de celda por celda` });
    if (kinds.length > 1) ctx.addIssue({ code: "custom", path: [kinds[1]], message: `el contenido va de una sola forma: «${kinds[0]}» o «${kinds[1]}», no las dos` });
    if (!kinds.length) ctx.addIssue({ code: "custom", path: [d.formato === "pptx" ? "diapositivas" : d.formato === "xlsx" || d.formato === "csv" ? "hojas" : "secciones"], message: "falta el contenido: secciones, hojas o diapositivas" });
    if (d.separador && d.formato !== "csv") ctx.addIssue({ code: "custom", path: ["separador"], message: "el separador es solo para CSV" });
  });

export type DocSpec = z.infer<typeof docSpec>;
export type SheetSpec = z.infer<typeof sheet>;
export type SlideSpec = z.infer<typeof slide>;
export type ChartSpec = z.infer<typeof chart>;
export type TableSpec = z.infer<typeof table>;
export type BlockSpec = z.infer<typeof block>;
export type DiagramSpec = z.infer<typeof diagram>;
export type ImageSpec = z.infer<typeof image>;

/** Nombres de los campos de cada objeto, para comprobar que el esquema que lee el modelo los describe todos. */
export const SPEC_KEYS = {
  doc: Object.keys(docSpec.shape),
  column: Object.keys(column.shape),
  table: Object.keys(tableShape),
  look: Object.keys(chartLook),
  chart: Object.keys(chartShape),
  series: Object.keys(chartShape.series.element.shape),
  diagram: Object.keys(diagramShape),
  node: Object.keys(node.shape),
  link: Object.keys(link.shape),
  image: Object.keys(imageShape),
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
      if (inner) out.push(where(i.path, inner.path, words(inner)));
      continue;
    }
    const line = where(i.path, [], words(i));
    if (!seen.has(line)) out.push(line);
    seen.add(line);
  }
  return [...new Set(out)].slice(0, max).join("; ");
}

/** Lo que espera cada tipo, dicho para corregirlo en una vuelta. */
const EXPECTED: Record<string, string> = { array: "una lista [ … ]", object: "un objeto { … }", string: "texto", number: "un número", int: "un número entero", boolean: "true o false" };
const words = (i: { code?: string; message: string; keys?: string[]; expected?: string; input?: unknown; values?: unknown[] }) => {
  if (i.code === "unrecognized_keys" && i.keys) return `no lleva ${i.keys.map((k) => `«${k}»`).join(", ")}: quítalo o usa el campo que corresponde`;
  // Los mensajes que zod trae de fábrica (en inglés) pasan a español con lo que falta o lo que se espera.
  if (i.code === "invalid_type" && /expected|invalid input/i.test(i.message)) return i.input === undefined ? `falta (es obligatorio: ${EXPECTED[i.expected ?? ""] ?? i.expected})` : `debe ser ${EXPECTED[i.expected ?? ""] ?? i.expected}`;
  if (i.code === "invalid_value" && /expected|invalid option/i.test(i.message) && i.values?.length) return `debe ser ${i.values.map(String).join(", ")}`;
  return i.message;
};

const where = (path: PropertyKey[], rest: PropertyKey[], message: string) => {
  const p = [...path, ...rest].map((k) => (typeof k === "number" ? `[${k + 1}]` : String(k))).join(".").replace(/\.\[/g, "[");
  return p ? `${p}: ${message}` : message;
};
