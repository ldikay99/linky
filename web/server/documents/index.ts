/**
 * Documentos de ofimática para el asistente: Word, Excel, PowerPoint, PDF, CSV y Markdown con tablas y gráficas. El asistente
 * manda el documento como datos (nunca código ni HTML) y el servidor lo valida y arma el archivo. El resultado queda como adjunto
 * cifrado de la persona en esa conversación (mismo almacén, cuota y borrado que los demás) y el chat muestra su tarjeta.
 */
import { DOC_FORMATS, DOC_LIMITS, fileBase, type DocFormat, type DocIR } from "../../shared/documents.js";
import type { Attachment, FileKind } from "../../shared/protocol.js";
import { expected, isExpected } from "../errors.js";
import type { Files } from "../files/files.js";
import type { UserRow } from "../store/db.js";
import { buildCsv } from "./csv.js";
import { buildXlsx } from "./excel.js";
import { buildMarkdown } from "./markdown.js";
import { readEmbedded } from "./ooxml.js";
import { buildPdf } from "./pdf.js";
import { buildPptx } from "./powerpoint.js";
import { SpecError, resolveDoc } from "./resolve.js";
import { SPEC_KEYS, describeIssues, docSpec, type DocSpec } from "./spec.js";
import { buildDocx } from "./word.js";

type Input = Record<string, unknown>;
export type DocOutcome = { ok: boolean; text: string };
/** Lo que la tarjeta del chat necesita de un documento recién creado. */
export type Delivered = { file: Attachment; version: number; format: DocFormat };
export type DocContext = { user: Pick<UserRow, "id" | "name" | "email">; conversationId: string; files: Files; deliver?: (d: Delivered) => void };

export const DOCUMENT_LABELS: Record<string, string> = {
  documento_crear: "Armando el documento",
  documento_leer: "Leyendo el documento",
};

const MEDIA: Record<DocFormat, { mediaType: string; kind: FileKind }> = {
  docx: { mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "word" },
  xlsx: { mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "sheet" },
  pptx: { mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "slides" },
  pdf: { mediaType: "application/pdf", kind: "pdf" },
  csv: { mediaType: "text/csv", kind: "text" },
  md: { mediaType: "text/markdown", kind: "text" },
};

// ---- lo que lee el modelo (esquema a mano: plano y sin uniones, para que cualquier proveedor lo entienda)

const str = (description: string) => ({ type: "string", description });

const int = (description: string) => ({ type: "integer", description });
const bool = (description: string) => ({ type: "boolean", description });
const list = (items: unknown, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const FORMAT = ["texto", "entero", "decimal", "moneda", "porcentaje", "fecha"];
const column = object(
  {
    titulo: str("Encabezado de la columna."),
    formato: { type: "string", enum: FORMAT, description: "Cómo se ven los valores: texto, entero, decimal, moneda ($), porcentaje (el valor es una fracción: 0,153 se ve 15,3 %) o fecha (AAAA-MM-DD). Si no lo pones se deduce de los datos." },
    decimales: int("Decimales que se muestran (0 a 6)."),
    alinear: { type: "string", enum: ["izquierda", "centro", "derecha"], description: "Los números van a la derecha por defecto." },
  },
  ["titulo"],
);
const cell = { anyOf: [{ type: "string" }, { type: "number" }], description: "Texto o número (un número como número, no como texto). Vacío: cadena vacía." };
const tableProps = {
  titulo: str("Título corto de la tabla (se muestra encima)."),
  columnas: list(column, "Columnas, de izquierda a derecha."),
  filas: list(list(cell), "Una fila por elemento, con una celda por columna y en el mismo orden."),
  totales: bool("La última fila es de totales (se resalta)."),
  fuente: str("De dónde salen los datos (por ejemplo «Azure DevOps, sprint 21»)."),
};
const chartProps = {
  grafica: { type: "string", enum: ["columnas", "barras", "lineas", "areas", "torta"], description: "columnas (verticales), barras (horizontales), lineas, areas o torta (una sola serie)." },
  titulo: str("Título corto de la gráfica."),
  categorias: list({ type: "string" }, "Etiquetas del eje X (o las porciones de la torta)."),
  series: list(object({ nombre: str("Nombre de la serie."), valores: list({ type: "number" }, "Un valor por categoría, en el mismo orden.") }, ["nombre", "valores"]), "Una o más series (la torta, una)."),
  apilada: bool("Apilar las series (columnas, barras y áreas)."),
  formato: { type: "string", enum: FORMAT, description: "Formato de los valores del eje." },
  decimales: int("Decimales de los valores (0 a 6)."),
  etiquetas: bool("Mostrar el valor sobre cada punto."),
  ejeX: str("Nombre del eje de categorías."),
  ejeY: str("Nombre del eje de valores (con su unidad)."),
  fuente: str("De dónde salen los datos."),
};
const sheetChart = object(
  {
    grafica: chartProps.grafica,
    titulo: chartProps.titulo,
    categorias: str("Letra de la columna con las categorías, por ejemplo A."),
    series: list({ type: "string" }, "Letras de las columnas con los valores, por ejemplo [\"B\", \"C\"]."),
    desde: int("Primera fila de datos (2 por defecto: la 1 es el encabezado)."),
    hasta: int("Última fila de datos (la última, sin contar los totales, por defecto)."),
    ubicacion: str("Celda donde va la esquina de la gráfica, por ejemplo H2 (por defecto, a la derecha de la tabla)."),
    apilada: chartProps.apilada,
    formato: chartProps.formato,
    decimales: chartProps.decimales,
    etiquetas: chartProps.etiquetas,
    ejeX: chartProps.ejeX,
    ejeY: chartProps.ejeY,
    fuente: chartProps.fuente,
  },
  ["grafica", "categorias", "series"],
);

const block = object(
  {
    tipo: { type: "string", enum: ["parrafo", "subtitulo", "lista", "tabla", "grafica", "salto"], description: "parrafo, subtitulo, lista, tabla, grafica o salto (salto de página)." },
    texto: str("Texto del párrafo o del subtítulo. Admite **negrita** y *cursiva*."),
    estilo: { type: "string", enum: ["normal", "destacado", "nota"], description: "Solo para parrafo: destacado (recuadro azul) o nota (recuadro gris)." },
    items: list({ type: "string" }, "Elementos de la lista."),
    ordenada: bool("Lista numerada."),
    ...tableProps,
    ...chartProps,
  },
  ["tipo"],
);

const doc = {
  formato: { type: "string", enum: [...DOC_FORMATS], description: "docx (Word), xlsx (Excel), pptx (PowerPoint), pdf, csv o md (Markdown)." },
  titulo: str("Título del documento."),
  nombre: str("Nombre del archivo sin extensión (por defecto, el título)."),
  subtitulo: str("Subtítulo (docx, pdf, md y portada de pptx)."),
  idioma: { type: "string", enum: ["es", "en"], description: "Idioma del documento: números, fechas y rótulos (es por defecto)." },
  portada: object({ detalle: list({ type: "string" }, "Líneas bajo el título: para quién, periodo…") }),
  secciones: list(object({ titulo: str("Título de la sección."), bloques: list(block, "Contenido de la sección, en orden.") }, ["titulo", "bloques"]), "Para docx, pdf y md."),
  hojas: list(
    object(
      {
        nombre: str("Nombre de la hoja (hasta 31 caracteres, sin [ ] : * ? / \\)."),
        columnas: list(column, "Columnas: forman la fila 1 (encabezado)."),
        filas: tableProps.filas,
        totales: tableProps.totales,
        formulas: list(object({ celda: str("Celda, por ejemplo B7 (la fila 1 es el encabezado; los datos empiezan en la 2)."), formula: str("Fórmula como SUM(B2:B6) o B2*C2. Solo SUM, AVERAGE, MIN, MAX, COUNT, ROUND, ABS e IF, con celdas, rangos y números.") }, ["celda", "formula"]), "Fórmulas de la hoja; reemplazan el valor de esa celda."),
        graficas: list(sheetChart, "Gráficas nativas de Excel con los datos de la hoja."),
      },
      ["nombre", "columnas", "filas"],
    ),
    "Para xlsx y csv (csv, una sola hoja).",
  ),
  diapositivas: list(
    object(
      {
        diseno: { type: "string", enum: ["portada", "seccion", "contenido"], description: "contenido por defecto. La presentación abre con una portada con el título del documento." },
        titulo: str("Título de la diapositiva (una idea)."),
        subtitulo: str("Línea bajo el título."),
        puntos: list({ type: "string" }, "Puntos cortos (hasta 10)."),
        tabla: object(tableProps, ["columnas", "filas"]),
        grafica: object(chartProps, ["grafica", "categorias", "series"]),
      },
      ["titulo"],
    ),
    "Para pptx. Cada una lleva puntos, una tabla o una gráfica (no las dos últimas juntas).",
  ),
  separador: { type: "string", enum: [",", ";", "\t"], description: "Solo csv: separador de campos (coma por defecto)." },
};

export const DOCUMENT_TOOLS: Array<{ name: string; description: string; schema: Record<string, unknown> }> = [
  {
    name: "documento_crear",
    description:
      "Crea un documento para la persona y lo deja como adjunto de la conversación, con vista previa y descarga en el chat: Word (docx), Excel (xlsx), PowerPoint (pptx), PDF, CSV o Markdown, con tablas y gráficas (columnas, barras, líneas, áreas, torta). " +
      "Mandas el contenido como datos (título, secciones con párrafos, listas, tablas y gráficas; hojas con celdas, formatos y fórmulas; diapositivas); el servidor arma el archivo: nunca escribas código ni HTML. " +
      "Los datos salen de las herramientas o de la persona: no inventes cifras ni rellenes huecos; si falta un dato, pregúntalo, y cuando aplique pon la fuente (campo fuente de cada tabla o gráfica) y dila en tu respuesta. " +
      "Escribe el contenido completo en una sola llamada. Para corregir algo, llama de nuevo con el documento completo ya corregido (usa documento_leer si ya no tienes el contenido anterior): se crea otra versión y la anterior se conserva. " +
      "La interfaz muestra la tarjeta con Ver y Descargar: no pegues el contenido del documento en el chat; di en una o dos líneas qué incluye. El id que devuelve sirve con attachment_path para adjuntarlo a una Task.",
    schema: object(doc, ["formato", "titulo"]),
  },
  {
    name: "documento_leer",
    description: "Devuelve el contenido (como el que se mandó a documento_crear) de un documento Word, Excel o PowerPoint creado en esta conversación, o el texto de un CSV o Markdown, para corregirlo o seguirlo. No lee documentos que la persona subió.",
    schema: object({ id: str("ID del adjunto.") }, ["id"]),
  },
];
const NAMES = new Set(DOCUMENT_TOOLS.map((t) => t.name));
export const isDocumentTool = (name: string) => NAMES.has(name);

/** Los campos que describe el esquema del modelo, por nivel, para comprobar que no se desfasa de la validación. */
export const MODEL_KEYS = {
  doc: Object.keys(doc),
  column: Object.keys(column.properties),
  table: Object.keys(tableProps),
  chart: Object.keys(chartProps),
  sheet: Object.keys(((doc.hojas.items as { properties: Record<string, unknown> }).properties)),
  sheetChart: Object.keys(sheetChart.properties),
  slide: Object.keys(((doc.diapositivas.items as { properties: Record<string, unknown> }).properties)),
  section: Object.keys(((doc.secciones.items as { properties: Record<string, unknown> }).properties)),
  block: Object.keys(block.properties),
};
export { SPEC_KEYS };

// ---- armado

/** Armados a la vez: lo pesado hace fila en vez de apilarse y frenar al servidor. */
function createGate(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
const gate = createGate(DOC_LIMITS.concurrent);
const breathe = () => new Promise<void>((r) => setImmediate(r));

const TZ = () => process.env.LINKY_TZ || "America/Bogota";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ() }).format(new Date());

export type Built = { bytes: Buffer; ir: DocIR; format: DocFormat };

/** Valida, resuelve y arma el archivo. Lanza un error esperado (con la frase para corregir) si el contenido no sirve. */
export async function buildDocument(input: unknown, who: { author: string; today?: string }): Promise<Built & { spec: DocSpec }> {
  const parsed = docSpec.safeParse(input);
  if (!parsed.success) throw expected(describeIssues(parsed.error), 422);
  const spec = parsed.data;
  return gate(async () => {
    const started = Date.now();
    const deadline = started + DOC_LIMITS.buildMs;
    let ir: DocIR;
    try {
      ir = resolveDoc(spec, { author: who.author, today: who.today ?? today() });
    } catch (e) {
      if (e instanceof SpecError) throw expected(e.message, 422);
      throw e;
    }
    await breathe();
    const created = new Date();
    const payload = { v: 1, autor: who.author, fecha: ir.fecha, spec };
    let bytes: Buffer;
    try {
      switch (spec.formato) {
        case "docx":
          bytes = buildDocx(ir, payload, created);
          break;
        case "xlsx":
          bytes = buildXlsx(ir, payload, created);
          break;
        case "pptx":
          bytes = buildPptx(ir, payload, created);
          break;
        case "pdf":
          bytes = await buildPdf(ir, created, deadline);
          break;
        case "csv":
          bytes = buildCsv(ir, spec.separador ?? ",");
          break;
        case "md":
          bytes = buildMarkdown(ir);
          break;
      }
    } catch (e) {
      if (e instanceof Error && e.message === "tiempo") throw expected("El documento tardó demasiado en armarse. Hazlo más corto o divídelo en varios.", 422);
      if (e instanceof Error && e.message === "demasiadas páginas") throw expected("El documento pasa de 400 páginas. Divídelo en varios.", 422);
      throw e;
    }
    if (Date.now() > deadline) throw expected("El documento tardó demasiado en armarse. Hazlo más corto o divídelo en varios.", 422);
    if (bytes.length > DOC_LIMITS.outputBytes) throw expected(`El archivo pesa más de ${Math.round(DOC_LIMITS.outputBytes / 1024 / 1024)} MB. Hazlo más corto o divídelo en varios.`, 422);
    return { bytes, ir, format: spec.formato, spec };
  });
}

const authorOf = (u: Pick<UserRow, "name" | "email">) => u.name.trim() || u.email?.split("@")[0] || "Autor";

export async function runDocumentTool(name: string, input: Input, ctx: DocContext): Promise<DocOutcome> {
  try {
    if (name === "documento_crear") {
      const b = await buildDocument(input, { author: authorOf(ctx.user) });
      // Si el nombre ya trae la extensión no se repite («Informe.docx» no pasa a «Informe.docx.docx»).
      const base = fileBase((b.spec.nombre ?? b.spec.titulo).replace(/\.(docx|xlsx|pptx|pdf|csv|md)$/i, ""));
      const { row, version } = await ctx.files.saveGenerated(ctx.user.id, ctx.conversationId, base, b.format, b.bytes);
      const file: Attachment = { id: row.id, name: row.name, mediaType: row.mediaType, kind: row.kind as FileKind, size: row.size };
      ctx.deliver?.({ file, version, format: b.format });
      return { ok: true, text: JSON.stringify({ id: row.id, nombre: row.name, formato: b.format, bytes: row.size, version, aviso: "La interfaz ya muestra la tarjeta con Ver y Descargar. No repitas el contenido en el chat." }) };
    }
    const f = await ctx.files.read(ctx.user.id, String(input.id ?? ""));
    if (!f) return { ok: false, text: "Documento no encontrado." };
    const fmt = (Object.keys(MEDIA) as DocFormat[]).find((k) => MEDIA[k].mediaType === f.row.mediaType);
    if (fmt === "csv" || fmt === "md") return { ok: true, text: f.bytes.toString("utf8").slice(0, 60_000) };
    if (fmt === "docx" || fmt === "xlsx" || fmt === "pptx") {
      const spec = embeddedSpec(f.bytes, fmt);
      if (spec) return { ok: true, text: JSON.stringify(spec).slice(0, 120_000) };
    }
    return { ok: false, text: "Solo puedo leer lo que se creó con documento_crear (Word, Excel, PowerPoint, CSV o Markdown). Para otro archivo, pídelo como adjunto." };
  } catch (e) {
    if (isExpected(e)) return { ok: false, text: e.message };
    throw e;
  }
}

/** El pedido que armó un documento, si el archivo sigue siendo el original. */
function embeddedSpec(bytes: Uint8Array, format: "docx" | "xlsx" | "pptx"): DocSpec | null {
  const e = readEmbedded(bytes, format);
  const spec = (e?.payload as { spec?: unknown } | undefined)?.spec;
  const p = docSpec.safeParse(spec);
  return p.success && p.data.formato === format ? p.data : null;
}

/** La vista previa de un documento de Linky (Word, Excel o PowerPoint): su contenido ya resuelto. null: no es de Linky o se editó. */
export function documentPreview(bytes: Uint8Array, mediaType: string): DocIR | null {
  const format = (["docx", "xlsx", "pptx"] as const).find((k) => MEDIA[k].mediaType === mediaType);
  if (!format) return null;
  const e = readEmbedded(bytes, format);
  const payload = e?.payload as { autor?: unknown; fecha?: unknown; spec?: unknown } | undefined;
  if (!payload || typeof payload.autor !== "string" || typeof payload.fecha !== "string") return null;
  const p = docSpec.safeParse(payload.spec);
  if (!p.success || p.data.formato !== format) return null;
  try {
    return resolveDoc(p.data, { author: payload.autor, today: payload.fecha });
  } catch {
    return null;
  }
}

export { MEDIA as DOCUMENT_MEDIA };
