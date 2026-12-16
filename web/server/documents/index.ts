/**
 * Documentos de ofimática para el asistente: los crea, los cambia de a una cosa, los pasa a otro formato y vuelve a una versión
 * anterior. El asistente manda datos (nunca código ni HTML) y el servidor los valida y arma el archivo. Cada resultado queda como
 * adjunto cifrado de la persona en esa conversación (mismo almacén, cuota y borrado que los demás), anotado como versión de su
 * documento, y el chat muestra su tarjeta.
 */
import { DOC_FORMATS, fileBase, type BlockIR, type DocFormat, type DocIR } from "../../shared/documents.js";
import type { Attachment, FileKind } from "../../shared/protocol.js";
import { expected, isExpected } from "../errors.js";
import type { Files } from "../files/files.js";
import type { FileDoc, FileDocBody, UserRow } from "../store/db.js";
import { buildDocument, contentOf, parseSpec, type Built } from "./build.js";
import { ACTIONS, applyChanges, type Change } from "./change.js";
import { readEmbedded } from "./ooxml.js";
import { outline, readPieces } from "./pieces.js";
import { chartTable } from "./plain.js";
import { SpecError } from "./resolve.js";
import { SPEC_KEYS, docSpec, type DocSpec } from "./spec.js";
import { DOCUMENT_TOOLS, MODEL_KEYS } from "./tools.js";
import { ensureAllTotals } from "./totals.js";

export { DOCUMENT_TOOLS, MODEL_KEYS, SPEC_KEYS, buildDocument };
export type { Built };

type Input = Record<string, unknown>;
export type DocOutcome = { ok: boolean; text: string };
/** Lo que la tarjeta del chat necesita de un documento recién creado. */
export type Delivered = { file: Attachment; version: number; format: DocFormat; /** Páginas, hojas o láminas reales. */ size?: { unidad: string; n: number }; /** Qué cambió frente a la versión anterior. */ changes?: string[] };
export type DocContext = { user: Pick<UserRow, "id" | "name" | "email">; conversationId: string; files: Files; deliver?: (d: Delivered) => void };

export const DOCUMENT_LABELS: Record<string, string> = {
  documento_crear: "Armando el documento",
  hoja_crear: "Armando la hoja de cálculo",
  presentacion_crear: "Armando la presentación",
  documento_cambiar: "Cambiando el documento",
  documento_leer: "Leyendo el documento",
};

const MEDIA: Record<DocFormat, { mediaType: string; kind: FileKind }> = {
  docx: { mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "word" },
  xlsx: { mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "sheet" },
  pptx: { mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "slides" },
  pdf: { mediaType: "application/pdf", kind: "pdf" },
  csv: { mediaType: "text/csv", kind: "text" },
  md: { mediaType: "text/markdown", kind: "text" },
  txt: { mediaType: "text/plain", kind: "text" },
  html: { mediaType: "text/plain", kind: "text" },
  rtf: { mediaType: "application/rtf", kind: "doc" },
  json: { mediaType: "application/json", kind: "text" },
  xml: { mediaType: "application/xml", kind: "text" },
};
export { MEDIA as DOCUMENT_MEDIA };

const NAMES = new Set(DOCUMENT_TOOLS.map((t) => t.name));
export const isDocumentTool = (name: string) => NAMES.has(name);
const EXTENSION = new RegExp(`\\.(${DOC_FORMATS.join("|")})$`, "i");
/** El formato de cada herramienta de crear, si el asistente no lo dice. */
const DEFAULT: Record<string, DocFormat> = { documento_crear: "docx", hoja_crear: "xlsx", presentacion_crear: "pptx" };

const authorOf = (u: Pick<UserRow, "name" | "email">) => u.name.trim() || u.email?.split("@")[0] || "Autor";

/** La presentación abre con una portada: si no la trae, se agrega aquí para que las diapositivas se numeren como se ven. */
function withCover(spec: unknown): unknown {
  const s = spec as { titulo?: unknown; subtitulo?: unknown; diapositivas?: Array<{ diseno?: unknown }> };
  if (!s || !Array.isArray(s.diapositivas) || !s.diapositivas.length || s.diapositivas[0]?.diseno === "portada" || typeof s.titulo !== "string") return spec;
  return { ...s, diapositivas: [{ diseno: "portada", titulo: s.titulo.slice(0, 120), ...(typeof s.subtitulo === "string" && s.subtitulo ? { subtitulo: s.subtitulo } : {}) }, ...s.diapositivas] };
}

/** Guarda lo armado como versión del documento, muestra su tarjeta y le cuenta al asistente qué quedó. */
async function deliver(b: Built, ctx: DocContext, o: { name?: string; from?: FileDoc | null; changes: string[] }): Promise<DocOutcome> {
  const base = fileBase((o.name ?? b.spec.nombre ?? b.spec.titulo).replace(EXTENSION, ""));
  const ids: Array<{ id: string; nombre: string; version: number }> = [];
  for (const f of b.files) {
    const body: FileDocBody = { v: 1, spec: b.spec, autor: b.ir.autor, fecha: b.ir.fecha, formato: b.format, cambios: o.changes, ...(b.measure ? { medida: b.measure } : {}) };
    const { row, version } = await ctx.files.saveGenerated(ctx.user.id, ctx.conversationId, f.part ? fileBase(`${base} - ${f.part}`) : base, b.format, f.bytes, { from: o.from ?? null, body });
    const file: Attachment = { id: row.id, name: row.name, mediaType: row.mediaType, kind: row.kind as FileKind, size: row.size };
    ctx.deliver?.({ file, version, format: b.format, ...(b.measure ? { size: b.measure } : {}), ...(o.changes.length ? { changes: o.changes.slice(0, 12) } : {}) });
    ids.push({ id: row.id, nombre: row.name, version });
  }
  const unit = b.measure && `${b.measure.n} ${b.measure.n === 1 ? b.measure.unidad : `${b.measure.unidad}s`}`;
  return {
    ok: true,
    text: JSON.stringify({ ...ids[0], ...(ids.length > 1 ? { archivos: ids } : {}), formato: b.format, tamano: unit ?? "sin páginas (es un archivo de texto)", ...(o.changes.length ? { cambios: o.changes } : {}), ...(b.notes.length ? { avisos: b.notes } : {}), esquema: outline(b.spec, 60) }),
  };
}

/** El documento pedido (o el último de la conversación) con su contenido, si lo armó Linky. */
async function open(ctx: DocContext, id: unknown): Promise<{ id: string; name: string; doc: FileDoc | null; spec: DocSpec; who: { author: string; today?: string } }> {
  const wanted = typeof id === "string" && id.trim() ? id.trim() : await ctx.files.lastDocument(ctx.user.id, ctx.conversationId);
  if (!wanted) throw expected("En esta conversación todavía no hay un documento creado.", 404);
  const f = await ctx.files.read(ctx.user.id, wanted);
  if (!f) throw expected("Documento no encontrado.", 404);
  const doc = await ctx.files.documentOf(ctx.user.id, wanted);
  const own = docSpec.safeParse(doc?.body.spec);
  if (own.success) return { id: wanted, name: f.row.name, doc, spec: own.data, who: { author: doc!.body.autor ?? authorOf(ctx.user), today: doc!.body.fecha } };
  // Un documento anterior a las versiones, o uno de Linky que la persona volvió a subir sin cambios.
  const format = (["docx", "xlsx", "pptx"] as const).find((k) => MEDIA[k].mediaType === f.row.mediaType);
  const e = format && embedded(f.bytes, format);
  if (!e) throw expected(`«${f.row.name}» no es un documento creado aquí: lo subió la persona o se editó por fuera.`, 422);
  return { id: wanted, name: f.row.name, doc, spec: docSpec.parse(withCover(e.spec)), who: { author: e.autor, today: e.fecha } };
}

/** Campos de todo el documento que se pueden cambiar sueltos. */
const WHOLE = new Set(SPEC_KEYS.doc.filter((k) => !["formato", "nombre", "secciones", "hojas", "diapositivas"].includes(k)));

/** El nombre del documento sin la versión ni la extensión. */
const plainName = (name: string) => name.replace(EXTENSION, "").replace(/ v\d+$/, "");

async function change(input: Input, ctx: DocContext): Promise<DocOutcome> {
  const from = await open(ctx, input.id);
  const changes = [...(Array.isArray(input.cambios) ? input.cambios : [])] as Change[];
  // Un campo de todo el documento puesto junto a «formato» (las páginas, el color) es un cambio del documento.
  const loose = Object.entries(input).filter(([k]) => WHOLE.has(k));
  if (loose.length) changes.push({ accion: "poner", en: "doc", valores: Object.fromEntries(loose) });
  for (const [i, c] of changes.entries()) if (!c || !(ACTIONS as readonly string[]).includes(c.accion)) throw expected(`cambio ${i + 1}: «accion» debe ser ${ACTIONS.join(", ")}.`, 422);
  let spec = from.spec;
  let source = from.doc;
  const done: string[] = [];
  const back = typeof input.volver === "number" ? Math.trunc(input.volver) : 0;
  if (back > 0) {
    const old = await ctx.files.olderVersion(ctx.user.id, from.id, back);
    const parsed = docSpec.safeParse(old?.body.spec);
    if (!old || !parsed.success) throw expected("No hay una versión anterior de ese documento.", 422);
    spec = parsed.data;
    // La versión restaurada sigue la historia de la que se restauró: volver otra vez va a la de antes de esa.
    source = old;
    done.push(`Se volvió a la versión ${old.version}`);
  }
  if (changes.length) {
    const r = applyChanges(spec, changes);
    spec = r.spec;
    done.push(...r.done);
  }
  const format = typeof input.formato === "string" && (DOC_FORMATS as readonly string[]).includes(input.formato) ? (input.formato as DocFormat) : spec.formato;
  if (format !== spec.formato) {
    done.push(`Formato: de ${spec.formato} a ${format}`);
    spec = { ...spec, formato: format };
    if (format !== "csv") delete spec.separador;
  }
  if (!done.length && !input.nombre) throw expected("Di qué cambia: «cambios», «formato», «volver» o «nombre».", 422);
  const name = typeof input.nombre === "string" && input.nombre.trim() ? input.nombre.trim() : plainName(from.name);
  if (input.nombre) spec = { ...spec, nombre: fileBase(name) };
  const b = await buildDocument(spec, from.who);
  return deliver(b, ctx, { name, from: back > 0 && source ? { ...source, fileId: source.fromId ?? source.fileId } : (from.doc ?? null), changes: done });
}

async function read(input: Input, ctx: DocContext): Promise<DocOutcome> {
  const d = await open(ctx, input.id);
  const refs = Array.isArray(input.en) ? input.en.map(String) : [];
  const versions = await ctx.files.versions(ctx.user.id, d.id);
  const content = refs.includes("doc") ? { contenido: d.spec } : refs.length ? { contenido: readPieces(d.spec, refs) } : {};
  return {
    ok: true,
    text: JSON.stringify({
      id: d.id,
      nombre: d.name,
      titulo: d.spec.titulo,
      ...(d.doc?.body.medida ? { tamano: d.doc.body.medida } : {}),
      esquema: outline(d.spec),
      ...content,
      ...(versions.length > 1 ? { versiones: versions.slice(-12).map((v) => ({ id: v.id, nombre: v.name, cambios: v.changes })) } : {}),
    }).slice(0, 120_000),
  };
}

export async function runDocumentTool(name: string, input: Input, ctx: DocContext): Promise<DocOutcome> {
  try {
    if (name === "documento_cambiar") return await change(input, ctx);
    if (name === "documento_leer") return await read(input, ctx);
    const spec = ensureAllTotals(parseSpec(withCover({ ...input, formato: input.formato ?? DEFAULT[name] })));
    const b = await buildDocument(spec, { author: authorOf(ctx.user) });
    return await deliver(b, ctx, { changes: [] });
  } catch (e) {
    if (isExpected(e)) return { ok: false, text: e.message };
    if (e instanceof SpecError) return { ok: false, text: e.message };
    throw e;
  }
}

/** La copia del pedido que viaja en un Word, Excel o PowerPoint, si el archivo sigue siendo el original. */
function embedded(bytes: Uint8Array, format: "docx" | "xlsx" | "pptx"): { spec: DocSpec; autor: string; fecha: string } | null {
  const payload = readEmbedded(bytes, format)?.payload as { autor?: unknown; fecha?: unknown; spec?: unknown } | undefined;
  if (!payload || typeof payload.autor !== "string" || typeof payload.fecha !== "string") return null;
  const p = docSpec.safeParse(payload.spec);
  return p.success && p.data.formato === format ? { spec: p.data, autor: payload.autor, fecha: payload.fecha } : null;
}

/** La vista previa de un Word, Excel o PowerPoint de Linky desde su propia copia. null: no es de Linky o se editó. */
export function documentPreview(bytes: Uint8Array, mediaType: string): DocIR | null {
  const format = (["docx", "xlsx", "pptx"] as const).find((k) => MEDIA[k].mediaType === mediaType);
  const e = format && embedded(bytes, format);
  if (!e) return null;
  try {
    return contentOf(e.spec, { author: e.autor, today: e.fecha });
  } catch {
    return null;
  }
}

/** Formatos que se muestran desde su contenido; los de datos y texto se muestran como son, y el PDF con su visor. */
const SHOWN = new Set(["docx", "xlsx", "pptx", "html", "rtf"]);

/** La vista previa de un archivo anotado como versión de un documento. null: ese formato se muestra desde el archivo. */
export function versionPreview(d: FileDoc): DocIR | null {
  const p = docSpec.safeParse(d.body.spec);
  if (!p.success || !SHOWN.has(p.data.formato)) return null;
  try {
    const ir = contentOf(p.data, { author: d.body.autor ?? "", today: d.body.fecha ?? "" });
    // Un RTF lleva las gráficas como la tabla de sus datos: se muestra lo que tiene.
    if (p.data.formato !== "rtf") return ir;
    const plain = (b: BlockIR): BlockIR => (b.tipo === "grafica" ? { tipo: "tabla", ...(b.titulo ? { titulo: b.titulo } : {}), ...chartTable(b, ir.idioma), ...(b.fuente ? { fuente: b.fuente } : {}) } : b);
    return { ...ir, secciones: ir.secciones.map((s) => ({ ...s, bloques: s.bloques.map(plain) })) };
  } catch {
    return null;
  }
}
