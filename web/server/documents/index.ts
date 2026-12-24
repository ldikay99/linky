/**
 * Documentos de ofimática para el asistente: los crea, los cambia de a una cosa, los pasa a otro formato y vuelve a una versión
 * anterior. El asistente manda datos (nunca código ni HTML) y el servidor los valida y arma el archivo. Cada resultado queda como
 * adjunto cifrado de la persona en esa conversación (mismo almacén, cuota y borrado que los demás), anotado como versión de su
 * documento, y el chat muestra su tarjeta.
 */
import { isDeepStrictEqual } from "node:util";
import { DOC_FORMATS, DOC_LIMITS, fileBase, type BlockIR, type DocFormat, type DocIR } from "../../shared/documents.js";
import type { Attachment, FileKind } from "../../shared/protocol.js";
import { expected, isExpected } from "../errors.js";
import type { Files } from "../files/files.js";
import type { FileDoc, FileDocBody, UserRow } from "../store/db.js";
import { buildDocument, contentOf, parseSpec, type Built } from "./build.js";
import { ACTIONS, applyChanges, type Change } from "./change.js";
import { changePdf, changeUploaded, contentUploaded, editsInPlace, fromTemplate, kindOf, mailOf, outlineUploaded, remade, type Edited, type Uploaded } from "./edit/index.js";
import { convertImage } from "./images/index.js";
import { buildEml, type MailDraft, type MailFile } from "./mail.js";
import { ODF_MIME } from "./odf/base.js";
import { readEmbedded } from "./ooxml.js";
import { outline, pieces, readPieces, same, titleOf } from "./pieces.js";
import { chartTable } from "./plain.js";
import { graficaDe, isChartRequest, relaxValues, temaDe } from "./lenient.js";
import { SpecError, resolveDoc } from "./resolve.js";
import { SPEC_KEYS, docSpec, type BlockSpec, type DocSpec } from "./spec.js";
import { DOCUMENT_TOOLS, MODEL_KEYS } from "./tools.js";
import { doubleCounts, ensureAllTotals } from "./totals.js";

export { DOCUMENT_TOOLS, MODEL_KEYS, SPEC_KEYS, buildDocument };
export type { Built };

type Input = Record<string, unknown>;
export type DocOutcome = { ok: boolean; text: string };
/** Lo que la tarjeta del chat necesita de un documento recién creado. */
export type Delivered = { file: Attachment; version: number; format: DocFormat; /** Páginas, hojas o láminas reales. */ size?: { unidad: string; n: number }; /** Qué cambió frente a la versión anterior. */ changes?: string[]; /** Una imagen de la persona en otro formato. */ photo?: true };
export type DocContext = { user: Pick<UserRow, "id" | "name" | "email">; conversationId: string; files: Files; deliver?: (d: Delivered) => void };

export const DOCUMENT_LABELS: Record<string, string> = {
  documento_crear: "Armando el documento",
  hoja_crear: "Armando la hoja de cálculo",
  presentacion_crear: "Armando la presentación",
  diagrama_crear: "Dibujando el diagrama",
  documento_cambiar: "Cambiando el documento",
  documento_leer: "Leyendo el documento",
  pdf_cambiar: "Trabajando el PDF",
  archivo_crear: "Escribiendo el archivo",
  correo_crear: "Escribiendo el borrador del correo",
};

const MEDIA: Record<DocFormat, { mediaType: string; kind: FileKind }> = {
  docx: { mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "word" },
  xlsx: { mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "sheet" },
  pptx: { mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "slides" },
  pdf: { mediaType: "application/pdf", kind: "pdf" },
  odt: { mediaType: ODF_MIME.odt, kind: "doc" },
  ods: { mediaType: ODF_MIME.ods, kind: "sheet" },
  odp: { mediaType: ODF_MIME.odp, kind: "slides" },
  csv: { mediaType: "text/csv", kind: "text" },
  tsv: { mediaType: "text/tab-separated-values", kind: "text" },
  md: { mediaType: "text/markdown", kind: "text" },
  txt: { mediaType: "text/plain", kind: "text" },
  html: { mediaType: "text/html", kind: "html" },
  rtf: { mediaType: "application/rtf", kind: "doc" },
  json: { mediaType: "application/json", kind: "text" },
  jsonl: { mediaType: "application/x-ndjson", kind: "text" },
  xml: { mediaType: "application/xml", kind: "text" },
  png: { mediaType: "image/png", kind: "image" },
  jpg: { mediaType: "image/jpeg", kind: "image" },
  webp: { mediaType: "image/webp", kind: "image" },
  svg: { mediaType: "image/svg+xml", kind: "image" },
};
export { MEDIA as DOCUMENT_MEDIA };

const NAMES = new Set(DOCUMENT_TOOLS.map((t) => t.name));
export const isDocumentTool = (name: string) => NAMES.has(name);
const EXTENSION = new RegExp(`\\.(${DOC_FORMATS.join("|")})$`, "i");
/** El formato de cada herramienta de crear, si el asistente no lo dice. */
const DEFAULT: Record<string, DocFormat> = { documento_crear: "docx", hoja_crear: "xlsx", presentacion_crear: "pptx", diagrama_crear: "png" };

const authorOf = (u: Pick<UserRow, "name" | "email">) => u.name.trim() || u.email?.split("@")[0] || "Autor";

/** La presentación abre con una portada: si no la trae, se agrega aquí para que las diapositivas se numeren como se ven. */
function withCover(spec: unknown): unknown {
  const s = spec as { titulo?: unknown; subtitulo?: unknown; diapositivas?: Array<{ diseno?: unknown }> };
  if (!s || !Array.isArray(s.diapositivas) || !s.diapositivas.length || s.diapositivas[0]?.diseno === "portada" || typeof s.titulo !== "string") return spec;
  return { ...s, diapositivas: [{ diseno: "portada", titulo: s.titulo.slice(0, 120), ...(typeof s.subtitulo === "string" && s.subtitulo ? { subtitulo: s.subtitulo } : {}) }, ...s.diapositivas] };
}

/** Las imágenes de un documento salen de los adjuntos de la misma persona. */
const imagesOf = (files: Files, userId: string) => async (id: string) => {
  const f = await files.read(userId, id);
  return f && { name: f.row.name, mediaType: f.row.mediaType, bytes: f.bytes };
};

/**
 * Un diagrama solo es un documento de una pieza: así se cambia, se versiona y se pasa a otro formato como los demás. Si lo que llegó
 * son datos de una gráfica (categorías y series, o una clase que es un tipo de gráfica), se arma la gráfica y se avisa.
 */
function diagramDoc(input: Input, notes: string[]): Input {
  const { formato, nombre, colorPrincipal, letra, idioma, tema, paleta, ...d } = input;
  const look = Object.fromEntries(Object.entries({ nombre, colorPrincipal, letra, idioma, tema, paleta }).filter(([, v]) => v !== undefined));
  if (isChartRequest(d)) {
    const { clase, nodos: _n, enlaces: _e, grupos: _g, direccion: _d, tipo: _t, ...c } = d;
    const grafica = typeof c.grafica === "string" ? c.grafica : (graficaDe(clase) ?? "columnas");
    notes.push(`Llegaron datos de una gráfica a diagrama_crear: se armó como gráfica de ${graficaDe(grafica) ?? grafica}. En un documento va como bloque «grafica».`);
    return { formato, titulo: d.titulo, autoria: false, ...look, secciones: [{ titulo: "", bloques: [{ ...c, tipo: "grafica", grafica }] }] };
  }
  return { formato, titulo: d.titulo, autoria: false, ...look, secciones: [{ titulo: "", bloques: [{ tipo: "diagrama", ...d }] }] };
}

/** Cuánto da cada total de las hojas: así el asistente lo sabe sin volver a tocar ni leer el archivo. */
function totalsOf(ir: DocIR): { totales?: Record<string, Record<string, string | number>> } {
  const out: Record<string, Record<string, string | number>> = {};
  for (const h of (ir.hojas ?? []).filter((x) => x.totales).slice(0, 12)) {
    const last = (h.filas.at(-1) ?? []).slice(0, 26).flatMap((c, i) => {
      const v = c !== null && typeof c === "object" ? c.v : c;
      return typeof v === "number" ? [[h.columnas[i]?.titulo || String(i + 1), Math.round(v * 1e6) / 1e6] as const] : [];
    });
    if (last.length) out[h.nombre] = Object.fromEntries(last);
  }
  return Object.keys(out).length ? { totales: out } : {};
}

/** Guarda lo armado como versión del documento, muestra su tarjeta y le cuenta al asistente qué quedó. */
async function deliver(b: Built, ctx: DocContext, o: { name?: string; from?: FileDoc | null; changes: string[]; /** Sobre qué versión se trabajó, si no era la que se nombró. */ base?: string }): Promise<DocOutcome> {
  const base = fileBase((o.name ?? b.spec.nombre ?? b.spec.titulo).replace(EXTENSION, ""));
  const ids: Array<{ id: string; nombre: string; version: number }> = [];
  for (const f of b.files) {
    const body: FileDocBody = { v: 1, spec: b.spec, autor: b.ir.autor, fecha: b.ir.fecha, formato: b.format, cambios: o.changes, ...(b.measure ? { medida: b.measure } : {}), ...(Object.keys(b.sizes).length ? { imagenes: b.sizes } : {}) };
    const { row, version } = await ctx.files.saveGenerated(ctx.user.id, ctx.conversationId, f.part ? fileBase(`${base} - ${f.part}`) : base, b.format, f.bytes, { from: o.from ?? null, body });
    const file: Attachment = { id: row.id, name: row.name, mediaType: row.mediaType, kind: row.kind as FileKind, size: row.size };
    ctx.deliver?.({ file, version, format: b.format, ...(b.measure ? { size: b.measure } : {}), ...(o.changes.length ? { changes: o.changes.slice(0, 12) } : {}) });
    ids.push({ id: row.id, nombre: row.name, version });
  }
  const unit = b.measure && `${b.measure.n} ${b.measure.n === 1 ? b.measure.unidad : `${b.measure.unidad}s`}`;
  return {
    ok: true,
    text: JSON.stringify({ ...ids[0], ...(o.base ? { base: o.base } : {}), ...(ids.length > 1 ? { archivos: ids } : {}), formato: b.format, ...totalsOf(b.ir), tamano: unit ?? (/^(png|jpg|webp|svg)$/.test(b.format) ? "una imagen" : b.format === "odt" ? "las páginas las reparte el programa al abrirlo" : "sin páginas (es un archivo de texto)"), ...(o.changes.length ? { cambios: o.changes } : {}), ...(b.notes.length ? { avisos: b.notes } : {}), esquema: outline(b.spec, 60) }),
  };
}

type Opened = { id: string; name: string; doc: FileDoc | null; spec: DocSpec; who: { author: string; today?: string } };
/** El documento pedido, con su contenido: solo si lo armó Linky. */
async function open(ctx: DocContext, id: unknown): Promise<Opened> {
  const f = await openAny(ctx, id);
  if ("file" in f) throw expected(`«${f.file.name}» lo subió la persona o se editó por fuera: no tiene piezas que traer. Léelo y usa sus datos.`, 422);
  return f;
}

/** El documento pedido (o el último de la conversación): el que armó Linky, o el archivo de la persona tal cual. */
async function openAny(ctx: DocContext, id: unknown): Promise<Opened | { file: Uploaded; doc: FileDoc | null }> {
  const wanted = typeof id === "string" && id.trim() ? id.trim() : await ctx.files.lastDocument(ctx.user.id, ctx.conversationId);
  if (!wanted) throw expected("En esta conversación todavía no hay un documento creado. Si está en otro de sus chats, búscalo con memoria_buscar y usa su id: así conserva todo lo que tiene.", 404);
  const f = await ctx.files.read(ctx.user.id, wanted);
  if (!f) throw expected("Documento no encontrado.", 404);
  const doc = await ctx.files.documentOf(ctx.user.id, wanted);
  const own = docSpec.safeParse(doc?.body.spec);
  if (own.success) return { id: wanted, name: f.row.name, doc, spec: own.data, who: { author: doc!.body.autor ?? authorOf(ctx.user), today: doc!.body.fecha } };
  // Un documento anterior a las versiones, o uno de Linky que la persona volvió a subir sin cambios.
  const format = (["docx", "xlsx", "pptx"] as const).find((k) => MEDIA[k].mediaType === f.row.mediaType);
  const e = format && embedded(f.bytes, format);
  if (!e) return { file: { id: wanted, name: f.row.name, mediaType: f.row.mediaType, bytes: f.bytes }, doc };
  return { id: wanted, name: f.row.name, doc, spec: docSpec.parse(withCover(e.spec)), who: { author: e.autor, today: e.fecha } };
}

/** Campos de todo el documento que se pueden cambiar sueltos. */
const WHOLE = new Set(SPEC_KEYS.doc.filter((k) => !["formato", "nombre", "secciones", "hojas", "diapositivas"].includes(k)));
/** El aspecto de todo el documento, con su nombre o con otra palabra. */
const LOOK_FIELDS = new Set(["tema", "paleta", "estilo", "plantilla", "apariencia", "look", "theme", "style", "modo", "aspecto"]);

/** El nombre del documento sin la versión ni la extensión. */
const plainName = (name: string) => name.replace(EXTENSION, "").replace(/ v\d+$/, "");

/** Una pieza como bloque suelto, con sus datos dentro: sirve en otro documento o como imagen. */
function standalone(spec: DocSpec, ref: string, who: { author: string; today?: string }): BlockSpec {
  const all = pieces(spec);
  const p = all.get(ref.trim().toLowerCase()) ?? [...all.values()].find((x) => titleOf(x) && same(titleOf(x)!, ref));
  if (!p || p.kind === "doc" || p.kind === "seccion" || p.kind === "diapositiva") throw expected(`«${ref}» no es una gráfica, tabla, diagrama o imagen de ese documento.`, 422);
  if (p.kind === "bloque") return p.node;
  if (p.kind === "parte") return { tipo: p.slot, ...p.node } as BlockSpec;
  if (p.kind === "nodo") return { tipo: "diagrama", ...p.diagram };
  if (p.kind === "dibujo") {
    const { ubicacion: _u, ...d } = p.node;
    return d as BlockSpec;
  }
  const ir = resolveDoc(spec, { author: who.author, today: who.today ?? "2000-01-01" });
  const sheet = p.kind === "hoja" ? p.node : p.sheet;
  const h = ir.hojas[spec.hojas!.indexOf(sheet)];
  if (p.kind === "hoja") return { tipo: "tabla", titulo: h.nombre, columnas: h.columnas, filas: h.filas.map((r) => r.map((c) => (c !== null && typeof c === "object" ? c.v : c))), totales: h.totales };
  const { rango: _r, ancla: _a, aparte: _p, porPunto: _c, formato2: _f, etiqueta, etiquetas, totales, ...g } = h.graficas[sheet.graficas!.indexOf(p.node)];
  return { tipo: "grafica", ...g, ...(g.grafica === "histograma" ? { grafica: "columnas" as const } : {}), etiquetas: etiquetas ? (etiqueta ?? true) : false, ...(totales ? { totales: g.categorias.filter((_, i) => totales[i]) } : {}) };
}

/** Trae una pieza de otro documento de la persona (la que se diga, o su primera figura), con lo que se quiera cambiar encima. */
async function borrow(v: Record<string, unknown>, ctx: DocContext): Promise<Record<string, unknown>> {
  const { de, tipo: _t, ...over } = v;
  const source = de && typeof de === "object" ? (de as { id?: unknown; en?: unknown }) : { id: de, en: undefined };
  const id = String(source.id ?? "");
  const f = await ctx.files.read(ctx.user.id, id);
  if (!f) throw expected(`No hay un documento con id ${id} en esta cuenta.`, 404);
  const made = await ctx.files.documentOf(ctx.user.id, id);
  // Una imagen que subió la persona entra como imagen.
  if (!made && f.row.kind === "image") return { tipo: "imagen", archivo: id, ...over };
  const from = await open(ctx, id);
  const first = [...pieces(from.spec)].find(([, p]) => p.kind === "graficaHoja" || p.kind === "dibujo" || (p.kind === "parte" && p.slot !== "tabla") || (p.kind === "bloque" && (p.node.tipo === "diagrama" || p.node.tipo === "grafica" || p.node.tipo === "imagen"))) ?? [...pieces(from.spec)].find(([, p]) => p.kind === "hoja" || (p.kind === "bloque" && p.node.tipo === "tabla") || p.kind === "parte");
  const ref = typeof source.en === "string" && source.en.trim() ? source.en : first?.[0];
  if (!ref) throw expected(`«${f.row.name}» no tiene una figura o tabla que traer: di cuál con {"de": {"id", "en"}}.`, 422);
  return { ...(structuredClone(standalone(from.spec, ref, from.who)) as Record<string, unknown>), ...over };
}

/**
 * Un cambio va sobre la última versión aunque se nombre el archivo de una anterior: si no, lo que se cambió en medio se perdería sin
 * que nadie lo note. Para partir de una anterior está «volver».
 */
async function newest(ctx: DocContext, id: string): Promise<{ id: string; version: number } | null> {
  const all = await ctx.files.versions(ctx.user.id, id);
  const own = all.find((v) => v.id === id);
  const ext = (name = "") => name.split(".").pop();
  const last = all.filter((v) => ext(v.name) === ext(own?.name)).at(-1);
  return own && last && last.id !== id ? last : null;
}

const stale = (later: { version: number }, id: string) => `se cambió la última versión (${later.version}), no la del id ${id}; para partir de una anterior usa «volver»`;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.LINKY_TZ || "America/Bogota" }).format(new Date());

/** Guarda el archivo cambiado de la persona como versión nueva del suyo. */
async function deliverEdited(r: Edited, file: Uploaded | null, ctx: DocContext, o: { name?: string; base?: string; correo?: MailDraft } = {}): Promise<DocOutcome> {
  const base = fileBase((o.name ?? file!.name).replace(/\.[a-z0-9]{1,8}$/i, "").replace(/ v\d+$/, ""));
  const own = file && file.name.toLowerCase().endsWith(`.${r.ext}`) ? await ctx.files.adopt(ctx.user.id, file.id) : null;
  const made: Array<{ id: string; nombre: string; version: number }> = [];
  for (const f of r.files) {
    const body: FileDocBody = { v: 1, autor: authorOf(ctx.user), fecha: today(), formato: r.ext, cambios: r.done, ...(r.size && !f.part ? { medida: r.size } : {}), ...(o.correo ? { correo: o.correo } : {}) };
    // Las partes de un archivo dividido son archivos nuevos, no versiones suyas.
    const { row, version } = await ctx.files.saveGenerated(ctx.user.id, ctx.conversationId, f.part ? fileBase(`${base} - ${f.part}`) : base, r.ext, f.bytes, { from: f.part ? null : own, body });
    ctx.deliver?.({ file: { id: row.id, name: row.name, mediaType: row.mediaType, kind: row.kind as FileKind, size: row.size }, version, format: r.ext as DocFormat, ...(row.kind === "image" ? { photo: true as const } : {}), ...(r.size && !f.part ? { size: r.size } : {}), ...(r.done.length ? { changes: r.done.slice(0, 12) } : {}) });
    made.push({ id: row.id, nombre: row.name, version });
  }
  const outline = r.outline.join("\n");
  return { ok: true, text: JSON.stringify({ ...made[0], formato: r.ext, ...(made.length > 1 ? { archivos: made } : {}), ...(o.base ? { base: o.base } : {}), ...(r.size ? { tamano: `${r.size.n} ${r.size.unidad}${r.size.n === 1 ? "" : "s"}` } : {}), ...(r.done.length ? { cambios: r.done } : {}), ...(r.notes.length ? { avisos: r.notes } : {}), ...(outline ? { esquema: outline.slice(0, 6_000) } : {}) }) };
}

/** Pone el id de cada imagen en su lugar; una que no se pudo guardar sale del documento. */
function placeImages(x: unknown, ids: Map<string, string>): void {
  if (Array.isArray(x)) {
    for (let i = x.length - 1; i >= 0; i--) {
      const b = x[i] as { tipo?: unknown; archivo?: unknown } | null;
      if (b?.tipo === "imagen" && String(b.archivo).startsWith("@") && !ids.has(String(b.archivo))) x.splice(i, 1);
      else placeImages(x[i], ids);
    }
    return;
  }
  if (!x || typeof x !== "object") return;
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    if (k === "imagen" && v && typeof v === "object" && String((v as { archivo?: unknown }).archivo).startsWith("@") && !ids.has(String((v as { archivo?: unknown }).archivo))) delete (x as Record<string, unknown>)[k];
    else if (k === "archivo" && typeof v === "string" && ids.has(v)) (x as Record<string, unknown>)[k] = ids.get(v);
    else placeImages(v, ids);
  }
}

/** El contenido del archivo de la persona como documento de Linky. Sus imágenes quedan como adjuntos: así se puede seguir cambiando. */
async function theirSpec(f: Uploaded, format: DocFormat, ctx: DocContext, save = true): Promise<{ spec: Record<string, unknown>; lost: string[] }> {
  const { spec, lost, images } = await contentUploaded(f, format);
  const ids = new Map<string, string>();
  for (const [i, x] of images.entries()) {
    if (!save) {
      ids.set(`@${i + 1}`, "00000000-0000-4000-8000-000000000000");
      continue;
    }
    const row = await ctx.files.save(ctx.user.id, x.name.split("/").pop()!, Buffer.from(x.bytes)).catch((e: unknown) => {
      if (!isExpected(e)) throw e;
      lost.push("una imagen");
      return null;
    });
    if (row) ids.set(`@${i + 1}`, row.id);
  }
  if (save && ids.size) await ctx.files.link(ctx.user.id, ctx.conversationId, [...ids.values()]);
  placeImages(spec, ids);
  return { spec: (Array.isArray(spec.diapositivas) ? withCover(spec) : spec) as Record<string, unknown>, lost };
}

const IMAGE_TO: Partial<Record<DocFormat, "png" | "jpeg" | "webp">> = { png: "png", jpg: "jpeg", webp: "webp" };

/** Un cambio sobre el archivo de la persona: en su sitio, conservando su diseño, o rehecho en otro formato. */
async function changeTheirs(input: Input, named: Uploaded, ctx: DocContext): Promise<DocOutcome> {
  const later = await newest(ctx, named.id);
  const next = later ? await openAny(ctx, later.id) : null;
  const file = next && "file" in next ? next.file : named;
  const base = later ? stale(later, named.id) : undefined;
  const back = typeof input.volver === "number" ? Math.trunc(input.volver) : 0;
  const changes = (Array.isArray(input.cambios) ? input.cambios : []) as Change[];
  for (const [i, c] of changes.entries()) if (!c || !(ACTIONS as readonly string[]).includes(c.accion)) throw expected(`cambio ${i + 1}: «accion» debe ser ${ACTIONS.join(", ")}.`, 422);
  const who = { author: authorOf(ctx.user), today: today(), image: imagesOf(ctx.files, ctx.user.id) };
  const done: string[] = [];
  let now = file;
  if (back > 0) {
    const old = await ctx.files.olderVersion(ctx.user.id, file.id, back);
    const f = old && (await ctx.files.read(ctx.user.id, old.fileId));
    if (!old || !f) throw expected("No hay una versión anterior de ese archivo.", 422);
    now = { ...file, bytes: f.bytes };
    done.push(`Se volvió a la versión ${old.version}`);
  }
  const ext = file.name.split(".").pop()!.toLowerCase();
  const format = typeof input.formato === "string" && (DOC_FORMATS as readonly string[]).includes(input.formato) ? (input.formato as DocFormat) : null;
  const rename = typeof input.nombre === "string" && input.nombre.trim() ? { name: input.nombre.trim() } : {};
  let r: Edited | null = null;
  // Un Office viejo, o un OpenDocument con un cambio de fondo, se rehace con su contenido y sobre eso se cambia.
  const target = remade(file);
  if (changes.length && target && !editsInPlace(file, changes)) {
    for (const c of changes) if (c.accion === "agregar" && c.valores?.de && !c.valores.nodo) c.valores = await borrow(c.valores, ctx);
    const to = format ?? target;
    const { spec, lost } = await theirSpec(now, to, ctx);
    const next = applyChanges(ensureAllTotals(parseSpec(spec)), changes);
    const built = await buildDocument(next.spec, who);
    built.notes.push(`«${file.name}» ${to === ext ? "se rehízo con su contenido" : `es ${ext}, un formato que no se puede escribir: se entrega en ${to} con su contenido`}. No se conservan ${["la letra, los colores y los espacios originales", ...lost].join(", ")}. Díselo a la persona.`);
    return deliver(built, ctx, { name: rename.name ?? plainName(file.name.replace(/\.[a-z0-9]{1,8}$/i, "")), from: to === ext ? await ctx.files.adopt(ctx.user.id, file.id) : null, changes: [...done, ...next.done, ...(to === ext ? [] : [`Formato: de ${ext} a ${to}`])], ...(base ? { base } : {}) });
  }
  const image = kindOf(file);
  if (image && "image" in image && format && IMAGE_TO[format]) {
    if (changes.length) throw expected("El dibujo de una imagen no se edita: solo su formato.", 422);
    const out = await convertImage(now.bytes, file.name, { to: IMAGE_TO[format]! });
    return deliverEdited({ ext: format, files: [{ bytes: out.bytes }], done: [`Formato: de ${ext} a ${format}`], outline: [], notes: [`${out.width} × ${out.height} pixeles.`] }, file, ctx, rename);
  }
  if (changes.length) {
    for (const c of changes) if (c.accion === "agregar" && c.valores?.de && !c.valores.nodo) c.valores = await borrow(c.valores, ctx);
    r = await changeUploaded(now, changes, who);
    now = { ...now, bytes: r.files[0].bytes };
  }
  if (format && format !== ext && !(format === "html" && ext === "htm")) {
    const { spec, lost } = await theirSpec(now, format, ctx);
    const built = await buildDocument(ensureAllTotals(parseSpec(spec)), who);
    built.notes.push(`Se rehízo con el contenido de «${file.name}»: el diseño original (letra, colores, espacios) no se conserva${lost.length ? `, y no pasaron ${lost.join(", ")}` : ""}. Díselo a la persona.`);
    return deliver(built, ctx, { name: typeof input.nombre === "string" && input.nombre.trim() ? input.nombre.trim() : file.name.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/ v\d+$/, ""), changes: [...done, ...(r?.done ?? []), `Formato: de ${ext} a ${format}`] });
  }
  if (!r && !done.length && !input.nombre) throw expected("Di qué cambia: «cambios», «formato», «volver» o «nombre».", 422);
  const out: Edited = { ext, files: [{ bytes: now.bytes }], outline: r?.outline ?? [], ...(r?.size ? { size: r.size } : {}), notes: r?.notes ?? [], done: [...done, ...(r?.done ?? [])] };
  return deliverEdited(out, file, ctx, { ...(typeof input.nombre === "string" && input.nombre.trim() ? { name: input.nombre.trim() } : {}), ...(base ? { base } : {}) });
}

async function change(input: Input, ctx: DocContext): Promise<DocOutcome> {
  const named = await openAny(ctx, input.id);
  if ("file" in named) return changeTheirs(input, named.file, ctx);
  const later = await newest(ctx, named.id);
  const from = later ? await open(ctx, later.id) : named;
  const relaxedNotes: string[] = [];
  const wholeLook: Record<string, unknown> = {};
  const changes = (Array.isArray(input.cambios) ? input.cambios : []).map((c: Change, i: number) => {
    if (!c || c.accion !== "poner" || !c.valores || typeof c.valores !== "object") return c;
    const onDoc = !c.en || c.en.trim().toLowerCase() === "doc";
    const r = relaxValues(c.valores, onDoc, ` (cambio ${i + 1})`);
    relaxedNotes.push(...r.notes);
    // El aspecto pedido sobre una pieza («la gráfica, tipo glass») es el tema de todo el documento: la pieza se queda con su paleta.
    const tema = onDoc ? null : Object.entries(c.valores).filter(([k]) => LOOK_FIELDS.has(k) && !(k === "estilo" && ["normal", "destacado", "nota"].includes(String(c.valores![k])))).map(([, v]) => temaDe(v)).find((t) => t && t !== "claro");
    if (tema) wholeLook.tema = tema;
    return { ...c, valores: r.value };
  }) as Change[];
  // Un campo de todo el documento puesto junto a «formato» (las páginas, el color, el tema) es un cambio del documento; también
  // el aspecto dicho con otra palabra (estilo, plantilla).
  const top = relaxValues(Object.fromEntries(Object.entries(input).filter(([k]) => LOOK_FIELDS.has(k))), true, "");
  relaxedNotes.push(...top.notes);
  const loose = Object.entries({ ...wholeLook, ...Object.fromEntries(Object.entries(input).filter(([k]) => !LOOK_FIELDS.has(k))), ...top.value }).filter(([k]) => WHOLE.has(k));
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
    for (const c of changes) if (c.accion === "agregar" && c.valores?.de && !c.valores.nodo) c.valores = await borrow(c.valores, ctx);
    const before = new Set(doubleCounts(spec));
    const r = applyChanges(spec, changes);
    const wrong = doubleCounts(r.spec).filter((x) => !before.has(x));
    if (wrong.length) throw expected(wrong.slice(0, 5).join(" "), 422);
    // Pedir lo que ya está no es una versión nueva: la persona vería dos archivos iguales.
    if (!back && !input.formato && !input.solo && !input.nombre && isDeepStrictEqual(r.spec, spec)) {
      const ir = resolveDoc(spec, { author: from.who.author, today: from.who.today ?? today() });
      return { ok: true, text: JSON.stringify({ id: from.id, nombre: from.name, sinCambios: "Ya estaba así: es el mismo archivo y no se guardó otra versión.", ...totalsOf(ir), ...(relaxedNotes.length ? { avisos: relaxedNotes } : {}), esquema: outline(spec) }) };
    }
    spec = r.spec;
    done.push(...r.done);
  }
  const format = typeof input.formato === "string" && (DOC_FORMATS as readonly string[]).includes(input.formato) ? (input.formato as DocFormat) : spec.formato;
  if (format !== spec.formato) {
    done.push(`Formato: de ${spec.formato} a ${format}`);
    spec = { ...spec, formato: format };
    if (format !== "csv") delete spec.separador;
  }
  if (typeof input.solo === "string" && input.solo.trim()) {
    const piece = standalone(spec, input.solo, from.who);
    const title = (piece as { titulo?: string }).titulo;
    done.push(`Solo ${title ? `«${title}»` : input.solo.trim()}`);
    spec = { ...spec, formato: format, titulo: title ?? spec.titulo, autoria: false, secciones: [{ titulo: "", bloques: [piece] }] };
    for (const k of ["hojas", "diapositivas", "portada", "subtitulo", "separador"] as const) delete spec[k];
  }
  if (!done.length && !input.nombre) throw expected("Di qué cambia: «cambios», «formato», «volver» o «nombre».", 422);
  const name = typeof input.nombre === "string" && input.nombre.trim() ? input.nombre.trim() : plainName(from.name);
  if (input.nombre) spec = { ...spec, nombre: fileBase(name) };
  const b = await buildDocument(spec, { ...from.who, image: imagesOf(ctx.files, ctx.user.id) });
  b.notes.unshift(...relaxedNotes);
  return deliver(b, ctx, { name, from: back > 0 && source ? { ...source, fileId: source.fromId ?? source.fileId } : (from.doc ?? null), changes: done, ...(later ? { base: stale(later, named.id) } : {}) });
}

async function read(input: Input, ctx: DocContext): Promise<DocOutcome> {
  const d = await openAny(ctx, input.id);
  const refs = Array.isArray(input.en) ? input.en.map(String) : [];
  if ("file" in d) {
    const later = await newest(ctx, d.file.id);
    const to = remade(d.file);
    const own = { id: d.file.id, nombre: d.file.name, ...(later ? { ultimaVersion: later.id } : {}) };
    if (to) {
      const spec = ensureAllTotals(parseSpec((await theirSpec(d.file, to, ctx, false)).spec));
      const content = refs.includes("doc") ? { contenido: spec } : refs.length ? { contenido: readPieces(spec, refs) } : {};
      return { ok: true, text: JSON.stringify({ ...own, titulo: spec.titulo, esquema: outline(spec), ...content }).slice(0, 120_000) };
    }
    return { ok: true, text: JSON.stringify({ ...own, esquema: (await outlineUploaded(d.file, refs)).join("\n") }).slice(0, 60_000) };
  }
  const versions = await ctx.files.versions(ctx.user.id, d.id);
  const later = await newest(ctx, d.id);
  const content = refs.includes("doc") ? { contenido: d.spec } : refs.length ? { contenido: readPieces(d.spec, refs) } : {};
  return {
    ok: true,
    text: JSON.stringify({
      id: d.id,
      nombre: d.name,
      ...(later ? { ultimaVersion: later.id } : {}),
      titulo: d.spec.titulo,
      ...(d.doc?.body.medida ? { tamano: d.doc.body.medida } : {}),
      ...(d.spec.hojas ? totalsOf(resolveDoc(d.spec, { author: d.who.author, today: d.who.today ?? today() })) : {}),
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
    if (name === "archivo_crear") return await plainFile(input, ctx);
    if (name === "correo_crear") return await mail(input, ctx);
    if (name === "pdf_cambiar") {
      const f = await openPdf(ctx, input.id);
      return await deliverEdited(await changePdf(f, Array.isArray(input.pasos) ? (input.pasos as Input[]) : [], imagesOf(ctx.files, ctx.user.id)), f, ctx, typeof input.nombre === "string" && input.nombre.trim() ? { name: input.nombre.trim() } : {});
    }
    // «plantilla» es el id de una presentación subida; una palabra («glass», «moderna») es el aspecto y la entiende lenient.ts.
    if (name === "presentacion_crear" && typeof input.plantilla === "string" && /^[0-9a-f-]{36}$/i.test(input.plantilla.trim())) {
      const t = await openAny(ctx, input.plantilla);
      if (!("file" in t)) throw expected("Esa presentación la creó Linky: cámbiala con documento_cambiar.", 422);
      const deck = withCover(input) as { titulo?: unknown; nombre?: unknown; diapositivas?: Array<Record<string, unknown>> };
      const r = await fromTemplate(t.file, deck.diapositivas ?? [], { author: authorOf(ctx.user), today: today(), image: imagesOf(ctx.files, ctx.user.id) });
      return await deliverEdited(r, null, ctx, { name: String(deck.nombre ?? deck.titulo ?? "Presentación") });
    }
    const asked = { ...input, formato: input.formato ?? DEFAULT[name] };
    if (Array.isArray(input.secciones)) for (const s of input.secciones as Array<{ bloques?: unknown }>) if (Array.isArray(s?.bloques)) s.bloques = await Promise.all(s.bloques.map((b: Record<string, unknown>) => (b?.de ? borrow(b, ctx) : b)));
    if (Array.isArray(input.diapositivas)) for (const s of input.diapositivas as Array<Record<string, unknown>>) for (const k of ["diagrama", "grafica", "imagen"]) {
      const v = s?.[k] as Record<string, unknown> | undefined;
      if (v?.de) {
        const { tipo: _t, ...piece } = await borrow(v, ctx);
        s[k] = piece;
      }
    }
    const notes: string[] = [];
    const spec = ensureAllTotals(parseSpec(name === "diagrama_crear" ? diagramDoc(asked, notes) : withCover(asked), notes));
    // Un total que cuenta dos veces no se entrega: se dice la fórmula que cuadra.
    const wrong = doubleCounts(spec);
    if (wrong.length) throw expected(wrong.slice(0, 5).join(" "), 422);
    const b = await buildDocument(spec, { image: imagesOf(ctx.files, ctx.user.id), author: authorOf(ctx.user) });
    b.notes.unshift(...notes.filter((n) => !b.notes.includes(n)));
    return await deliver(b, ctx, { changes: [] });
  } catch (e) {
    if (isExpected(e)) return { ok: false, text: e.message };
    if (e instanceof SpecError) return { ok: false, text: e.message };
    throw e;
  }
}

/** Lo que no se escribe como texto suelto: programas y accesos que el sistema abre solo, comprimidos y los que tienen su herramienta. */
const RUNS = new Set("exe dll com scr pif msi msp cpl hta lnk url desktop jse vbe wsf wsh jar apk app dmg".split(" "));
/** Formatos que no son texto: con texto adentro serían un archivo roto. */
const BINARY = new Set("pages numbers key msg pdf heic heif avif tif tiff bmp ico gif raw cr2 cr3 nef arw dng orf rw2 raf mp3 wav m4a m4b aac ogg oga opus flac aiff amr mid midi mp4 m4v mov avi mkv mka webm wmv wma flv mpg mpeg 3gp ts ogv docm dotx dotm xlsm xltx xltm xlsb pptm potx ppsx ott ots otp dot xlt pot pps".split(" "));
const PACKED = new Set("zip rar 7z tar gz tgz bz2 xz zst cab iso".split(" "));
const OWN_TOOL: Record<string, string> = { ...Object.fromEntries(["docx", "doc", "odt", "pdf", "rtf"].map((x) => [x, "documento_crear"])), ...Object.fromEntries(["xlsx", "xls", "ods", "csv", "tsv"].map((x) => [x, "hoja_crear"])), ...Object.fromEntries(["pptx", "ppt", "odp"].map((x) => [x, "presentacion_crear"])), ...Object.fromEntries(["png", "jpg", "jpeg", "webp", "gif"].map((x) => [x, "diagrama_crear"])), eml: "correo_crear", msg: "correo_crear" };

/** Código, configuración, datos o texto con su extensión, tal como se escribió. Se descarga y se ve como texto: aquí nunca se ejecuta. */
async function plainFile(input: Input, ctx: DocContext): Promise<DocOutcome> {
  const raw = String(input.nombre ?? "").split(/[\\/]/).pop()!.trim();
  const m = /^(.+)\.([a-z0-9_+-]{1,8})$/i.exec(raw);
  const content = typeof input.contenido === "string" ? input.contenido : "";
  if (!m) throw expected("«nombre» lleva la extensión del archivo, por ejemplo consulta.sql o config.yaml.", 422);
  const ext = m[2].toLowerCase();
  if (RUNS.has(ext)) throw expected(`No se crean archivos .${ext}: el sistema los abre como programa. Si es código, usa la extensión de su lenguaje.`, 422);
  if (PACKED.has(ext)) throw expected("No se crean comprimidos: entrega cada archivo por separado.", 422);
  if (BINARY.has(ext)) throw expected(`Un .${ext} no es un archivo de texto: no se escribe así.`, 422);
  if (OWN_TOOL[ext]) throw expected(`Un .${ext} se crea con ${OWN_TOOL[ext]}.`, 422);
  if (!content.trim()) throw expected("«contenido» está vacío.", 422);
  if (content.length > DOC_LIMITS.totalChars) throw expected(`El archivo pasa de ${DOC_LIMITS.totalChars.toLocaleString("es-CO")} caracteres: divídelo en varios.`, 422);
  const notes: string[] = [];
  // Una página hecha a mano con muchos desenfoques se ve lenta en equipos sin tarjeta de video.
  const blurs = /^html?$/.test(ext) ? (content.match(/backdrop-filter\s*:\s*blur|filter\s*:\s*blur/gi) ?? []).length : 0;
  if (blurs >= 3) notes.push(`La página lleva ${blurs} desenfoques (backdrop-filter o filter: blur): pesan al abrirla y al moverla. El mismo aspecto, liviano: documento_crear o documento_cambiar con tema «vidrio».`);
  if (ext === "json" || ext === "jsonl") {
    try {
      for (const l of ext === "json" ? [content] : content.split(/\r?\n/).filter((x) => x.trim())) JSON.parse(l);
    } catch (e) {
      throw expected(`El contenido no es un ${ext.toUpperCase()} válido: ${(e as Error).message.slice(0, 160)}`, 422);
    }
  }
  return deliverEdited({ ext, files: [{ bytes: Buffer.from(content, "utf8") }], done: [], outline: [`${content.split(/\r?\n/).length} renglones`], notes }, null, ctx, { name: `${m[1]}.${ext}` });
}

/** Un borrador de correo (.eml). Con `id`, parte de uno que ya está en la conversación y cambia solo lo que se manda. */
async function mail(input: Input, ctx: DocContext): Promise<DocOutcome> {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[,;]\s*(?=[^,;]*@)/) : []).map((x) => x.trim()).filter(Boolean);
  let before: MailDraft = { asunto: "", texto: "" };
  let from: Uploaded | null = null;
  const notes = ["Es un borrador: no se envió. La persona lo descarga, lo abre en su correo, lo revisa y lo envía."];
  if (typeof input.id === "string" && input.id.trim()) {
    const o = await openAny(ctx, input.id);
    if (!("file" in o)) throw expected(`«${o.name}» no es un correo.`, 422);
    from = o.file;
    if (o.doc?.body.correo) before = o.doc.body.correo;
    else {
      const m = await mailOf(o.file);
      const get = (k: string) => m.head.find(([a]) => a === k)?.[1] ?? "";
      before = { para: list(get("Para")), cc: list(get("Cc")), asunto: get("Asunto"), texto: m.text };
      if (m.files.length) notes.push(`Los adjuntos de «${o.file.name}» no pasaron (${m.files.map((x) => x.name).join(", ").slice(0, 300)}): para llevarlos, la persona los adjunta en el chat.`);
    }
  }
  const pick = (k: "para" | "cc" | "cco" | "adjuntos") => (input[k] === undefined ? before[k] : list(input[k]));
  const draft: MailDraft = { asunto: typeof input.asunto === "string" ? input.asunto : before.asunto, texto: typeof input.texto === "string" ? input.texto : before.texto, ...Object.fromEntries((["para", "cc", "cco", "adjuntos"] as const).flatMap((k) => (pick(k)?.length ? [[k, pick(k)]] : []))) };
  const files: MailFile[] = [];
  for (const id of draft.adjuntos ?? []) {
    const f = await ctx.files.read(ctx.user.id, id);
    if (!f) throw expected(`No está el adjunto ${id}: usa el id de un archivo de esta cuenta.`, 422);
    files.push({ name: f.row.name, mediaType: f.row.mediaType, bytes: f.bytes });
  }
  if (!draft.para?.length) notes.push("No lleva destinatario: dile que lo escriba al abrirlo.");
  const bytes = buildEml(draft, files);
  const same = from && /\.eml$/i.test(from.name) ? from : null;
  const done = same ? (["para", "cc", "cco", "asunto", "texto", "adjuntos"] as const).filter((k) => input[k] !== undefined).map((k) => `Cambió ${{ para: "el destinatario", cc: "la copia", cco: "la copia oculta", asunto: "el asunto", texto: "el texto", adjuntos: "los adjuntos" }[k]}`) : [];
  const name = typeof input.nombre === "string" && input.nombre.trim() ? input.nombre.trim() : same ? same.name : draft.asunto || "Borrador";
  return deliverEdited({ ext: "eml", files: [{ bytes }], done, outline: [`Para: ${draft.para?.join(", ") ?? "(sin destinatario)"}`, `Asunto: ${draft.asunto}`, ...files.map((f) => `Adjunto: ${f.name}`)], notes }, same, ctx, { name: same ? name : `${name.replace(/\.eml$/i, "")}.eml`, correo: draft });
}

/** El PDF (o la imagen que entra como página) sobre el que se trabaja: el que se diga, o el último de la conversación. */
async function openPdf(ctx: DocContext, id: unknown): Promise<Uploaded> {
  const wanted = typeof id === "string" && id.trim() ? id.trim() : await ctx.files.lastDocument(ctx.user.id, ctx.conversationId);
  const f = wanted ? await ctx.files.read(ctx.user.id, wanted) : null;
  if (!f) throw expected(wanted ? "Documento no encontrado." : "Di el id del PDF.", 404);
  return { id: wanted!, name: f.row.name, mediaType: f.row.mediaType, bytes: f.bytes };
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
const SHOWN = new Set(["docx", "xlsx", "pptx", "html", "rtf", "odt", "ods", "odp"]);

/** La vista previa de un archivo anotado como versión de un documento. null: ese formato se muestra desde el archivo. */
export function versionPreview(d: FileDoc): DocIR | null {
  const p = docSpec.safeParse(d.body.spec);
  if (!p.success || !SHOWN.has(p.data.formato)) return null;
  try {
    const ir = contentOf(p.data, { author: d.body.autor ?? "", today: d.body.fecha ?? "", sizes: new Map(Object.entries(d.body.imagenes ?? {})) });
    // Un RTF lleva las gráficas como la tabla de sus datos: se muestra lo que tiene.
    if (p.data.formato !== "rtf") return ir;
    const plain = (b: BlockIR): BlockIR => (b.tipo === "grafica" ? { tipo: "tabla", ...(b.titulo ? { titulo: b.titulo } : {}), ...chartTable(b, ir.idioma), ...(b.fuente ? { fuente: b.fuente } : {}) } : b);
    return { ...ir, secciones: ir.secciones.map((s) => ({ ...s, bloques: s.bloques.map(plain) })) };
  } catch {
    return null;
  }
}

/** El mismo documento en otro formato para descargarlo una vez, sin crear otra versión. null: no es de la persona o no lo armó Linky. */
export async function exportDocument(files: Files, user: Pick<UserRow, "id" | "name" | "email">, id: string, format: DocFormat): Promise<{ name: string; mediaType: string; bytes: Buffer } | null> {
  const [f, d] = await Promise.all([files.read(user.id, id), files.documentOf(user.id, id)]);
  const p = docSpec.safeParse(d?.body.spec);
  if (!f || !d || !p.success) return null;
  const b = await buildDocument({ ...p.data, formato: format, ...(format === "csv" ? {} : { separador: undefined }) }, { author: d.body.autor ?? authorOf(user), today: d.body.fecha, image: imagesOf(files, user.id) });
  return { name: `${plainName(f.row.name)}.${format}`, mediaType: MEDIA[format].mediaType, bytes: b.bytes };
}
