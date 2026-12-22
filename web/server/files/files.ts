/**
 * Adjuntos y evidencias de la persona, cifrados en reposo.
 * - Un archivo por adjunto, AES-256-GCM con la clave `files` de la persona (HKDF desde la maestra) y el id del adjunto
 *   como dato asociado. En disco: `files/<carpeta>/<blob>`, la carpeta derivada de la clave de la persona y el blob
 *   aleatorio; nombre, tipo, tamaño y huella van solo en el store (el nombre cifrado; la huella, HMAC de la persona).
 * - Escritura atómica (temporal + rename): un corte a mitad nunca deja un adjunto a medias con su nombre final.
 * - Cuota por persona (bytes y número de archivos), comprobada de forma atómica al registrar.
 * - Mantenimiento (al arrancar y cada hora): recifra los adjuntos del formato anterior (`files/<persona>/<id>.bin`),
 *   purga los vencidos y los que ninguna conversación usa, y borra del disco lo que no tiene registro.
 * Al recibir un archivo se valida por su contenido (sniff.ts): se rechazan los comprimidos y lo desconocido, y las
 * imágenes que la IA y Azure no leen (HEIC, AVIF, TIFF, BMP, ICO, RAW…) se convierten a JPEG o PNG antes de guardarlas.
 * Todo lo pesado corre en un hilo aparte con tiempo y memoria acotados (isolate.ts).
 * Vista previa y texto para el modelo de cada documento (Word, Excel, PowerPoint, OpenDocument, RTF, Apple, correos,
 * texto…): lo que se pudo leer y, tal cual, lo que no (extract/). PDF e imágenes van directo al modelo.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { ARCHIVE_EXT } from "../../shared/archives.js";
import { MSG } from "../../shared/messages.js";
import type { GridHit, PageInfo } from "../../shared/fileView.js";
import type { FileKind, FilePreview, FileVersion } from "../../shared/protocol.js";
import { documentPreview, versionPreview } from "../documents/index.js";
import { DECK_JS, hashOf } from "../documents/web/script.js";
import { documentText } from "../documents/text.js";
import { expected } from "../errors.js";
import { UnreadableError, type KeyRing } from "../security/crypto.js";
import { noteUnreadable } from "../store/unreadable.js";
import type { FileDoc, FileDocBody, FileQuota, FileRef, FileRow, FileUsage, Store } from "../store/db.js";
import { isUuid } from "../store/types.js";
import { createViews, type ViewReply } from "./views.js";
import { createVideos, videoNote } from "./video.js";
import { clockOf } from "../../shared/video.js";
import { USO_TOPES } from "../../shared/limits.js";
import { readTope } from "../uso/topes.js";
import { createIsolate, IsolateError, type IsolateOptions } from "./isolate.js";
import { extOf, inspect, nameFor, safeName } from "./sniff.js";
import { parseDelimited as parseDelimitedRows, readText } from "./extract/text.js";
import type { Converted, Derived, Failure, ImageFamily, JobResult } from "./extract/types.js";

import type { PdfImage, PdfRead } from "./extract/pdf.js";
import type { Query } from "./query/run.js";

export { parseDelimitedRows as parseDelimited };

/** Cuánto texto leído se guarda en memoria para no volver a procesar el archivo en cada turno (bytes aproximados). */
const DERIVED_CACHE_BYTES = 24 * 1024 * 1024;
/** Tablas de las hojas consultadas hace poco. */
const TABLES_CACHE_BYTES = 96 * 1024 * 1024;
/** Documentos que se leen por páginas o por tramos. */
const READABLE: ReadonlySet<FileKind> = new Set(["pdf", "word", "slides", "doc", "text", "html", "email"]);
/** Lo que se puede consultar fila por fila. */
const SHEETS = /^(xlsx|xls|ods|csv|tsv)$/;
/** Documentos que se leen al subirlos: así la persona sabe ya si el asistente podrá verlos. */
const EAGER: ReadonlySet<FileKind> = new Set(["word", "sheet", "slides", "doc", "email"]);

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BLOB = /^[0-9a-f]{64}$/;
const TMP = /^\.tmp-[0-9a-f]{24}$/;
const LEGACY_BLOB = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.bin$/i;

export type FilesOptions = {
  /** Tamaño máximo por adjunto. */
  maxUploadBytes?: number;
  /** Duración máxima de un video y de un audio mientras el admin no ponga otra. */
  videoSeconds?: number;
  audioSeconds?: number;
  /** Lo más largo que se manda a transcribir, mientras el admin no ponga otro. */
  transcribeSeconds?: number;
  /** Cuota por persona; sin ella no hay límite total. */
  quota?: FileQuota | null;
  /** Plazo de retención desde la carga (docs/DATOS-SENSIBLES.md: 12 meses). */
  retentionMs?: number;
  /** Tiempo que un adjunto sin conversación espera a que la persona envíe el mensaje. */
  orphanGraceMs?: number;
  /** Antigüedad mínima de un archivo del disco sin registro (o temporal) antes de borrarlo. */
  diskGraceMs?: number;
  /** Reloj (pruebas). */
  now?: () => number;
  /** Hilos de proceso de archivos: cuántos a la vez, tiempo y memoria máximos (pruebas). */
  isolate?: IsolateOptions;
};

/** Lo que se pudo leer de un adjunto. failure: no se pudo leer nada y por qué. */
export type Readable = { derived: Derived | null; failure?: Failure };

/** Un adjunto recién guardado; `note` dice qué hizo el servidor con él o qué no pudo leer. */
export type SavedFile = FileRow & { note?: string };

export type Maintenance = { users: number; upgraded: number; missing: number; failed: number; purged: number; swept: number };

const isMissing = (e: unknown) => (e as { code?: string }).code === "ENOENT";
const listDir = (dir: string) => readdir(dir).catch((e: unknown) => (isMissing(e) ? null : Promise.reject(e)));

/** Tamaño legible en español (KB por debajo de 1 MB). */
export function formatSize(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  if (mb < 1) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  return `${mb.toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB`;
}

export function createFiles(dataDir: string, keys: KeyRing, store: Store, opts: FilesOptions = {}) {
  const root = path.join(dataDir, "files");
  const now = opts.now ?? Date.now;
  const retentionMs = opts.retentionMs ?? 365 * DAY;
  const orphanGraceMs = opts.orphanGraceMs ?? DAY;
  const diskGraceMs = opts.diskGraceMs ?? HOUR;
  const quota = opts.quota ?? null;
  const isolate = createIsolate(opts.isolate);
  const views = createViews(isolate);
  /** Cuánto puede durar un video: lo que puso el admin o, si no lo ha cambiado, lo del servidor. */
  const videoSeconds = () => readTope(store, "video", opts.videoSeconds ?? USO_TOPES.video.def);
  const audioSeconds = () => readTope(store, "audio", opts.audioSeconds ?? USO_TOPES.audio.def);
  const videos = createVideos(isolate, videoSeconds, audioSeconds);

  /** Carpeta de la persona: no revela su id y solo se calcula con su clave. */
  const dirOf = (userId: string) => path.join(root, keys.mac(userId, "files-mac", "carpeta-de-adjuntos"));
  const blobPath = (userId: string, blob: string) => {
    if (!BLOB.test(blob)) throw new Error("Nombre de adjunto inválido.");
    return path.join(dirOf(userId), blob);
  };
  const aadOf = (id: string) => `file-blob:${id}`;
  // Formato anterior: carpeta con el id de la persona y archivo con el id del adjunto.
  const legacyDir = (userId: string) => {
    if (!isUuid(userId)) throw new Error("Id de persona inválido.");
    return path.join(root, userId);
  };
  const legacyPath = (userId: string, id: string) => {
    if (!isUuid(id)) throw new Error("Id de adjunto inválido.");
    return path.join(legacyDir(userId), `${id}.bin`);
  };
  const legacyAad = (id: string) => `file:${id}`;
  const digestOf = (userId: string, bytes: Buffer) => keys.mac(userId, "files-mac", bytes);
  const newBlob = () => randomBytes(32).toString("hex");

  /** Temporal en la misma carpeta, sincronizado a disco, y rename: el nombre final solo existe completo. */
  async function writeAtomic(file: string, data: Buffer) {
    const dir = path.dirname(file);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.tmp-${randomBytes(12).toString("hex")}`);
    try {
      const h = await open(tmp, "wx", 0o600);
      try {
        await h.writeFile(data);
        await h.sync();
      } finally {
        await h.close();
      }
      await rename(tmp, file);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  function quotaError(exceeded: "bytes" | "files", usage: FileUsage, q: FileQuota) {
    return exceeded === "files" ? expected(MSG.fileQuotaCount(q.maxFiles), 422) : expected(MSG.fileQuotaBytes(formatSize(usage.bytes), formatSize(q.maxBytes)), 413);
  }

  /** El trabajo pesado va en un hilo aparte; si se cuelga, se queda sin memoria o muere, la persona recibe un mensaje claro. */
  async function work(job: { op: "convert"; bytes: Uint8Array; family: ImageFamily; fromExt: string } | { op: "derive"; bytes: Uint8Array; ext: string; mediaType: string; name: string }): Promise<JobResult | "heavy" | "damaged"> {
    try {
      return await isolate.run<JobResult>(job);
    } catch (e) {
      if (e instanceof IsolateError) return e.reason === "crash" ? "damaged" : "heavy";
      throw e;
    }
  }

  async function convert(name: string, bytes: Buffer, family: ImageFamily, fromExt: string): Promise<Converted> {
    const r = await work({ op: "convert", bytes, family, fromExt });
    if (r === "heavy") throw expected(MSG.fileHeavy(name), 413);
    if (r === "damaged") throw expected(MSG.fileDamaged(name), 422);
    if (!("converted" in r)) {
      const failure = r.ok ? "damaged" : r.failure;
      throw expected(failure === "heavy" ? MSG.fileHeavy(name) : failure === "unsupported" ? MSG.fileUnreadable(name) : MSG.fileDamaged(name), failure === "heavy" ? 413 : 422);
    }
    return r.converted;
  }

  async function save(userId: string, originalName: string, input: Buffer): Promise<SavedFile> {
    if (!input.length) throw expected(MSG.fileMissing, 400);
    if (opts.maxUploadBytes && input.length > opts.maxUploadBytes) throw expected(MSG.fileTooBig(Math.round(opts.maxUploadBytes / 1024 / 1024)), 413);
    const label = safeName(originalName);
    const verdict = inspect(input, originalName);
    if (!verdict.ok) {
      if (verdict.why === "archive") {
        const ext = extOf(originalName);
        throw expected(MSG.fileArchive(label, verdict.label ?? "zip", ext && ext !== "zip" && !(ARCHIVE_EXT as readonly string[]).includes(ext) ? ext : undefined), 415);
      }
      if (verdict.why === "bomb") throw expected(MSG.fileBomb(label), 413);
      if (verdict.why === "damaged") throw expected(MSG.fileDamaged(label), 422);
      throw expected(verdict.why === "empty" ? MSG.fileMissing : MSG.fileType, verdict.why === "empty" ? 400 : 415);
    }
    let kind = verdict.file;
    let bytes: Buffer = input;
    let note: string | undefined;
    let name = nameFor(label, kind);
    if (kind.convert) {
      // HEIC, AVIF, TIFF, BMP, ICO y RAW no los leen ni la IA ni Azure: se guarda la copia en JPEG o PNG.
      const c = await convert(label, input, kind.convert, extOf(originalName));
      bytes = Buffer.from(c.bytes.buffer, c.bytes.byteOffset, c.bytes.byteLength);
      kind = { mediaType: c.mediaType, kind: "image", ext: c.ext };
      name = nameFor(label, kind);
      note = c.note;
    }
    let seconds: number | null = null;
    if (kind.kind === "video") {
      ({ bytes, seconds } = await videos.check(label, input));
      note = videoNote(seconds);
    } else if (kind.kind === "audio") {
      seconds = await videos.checkAudio(label, input);
      note = clockOf(seconds);
    }
    if (quota) {
      // Aviso rápido antes de cifrar; la comprobación que cuenta es la atómica de addFile.
      const usage = await store.fileUsage(userId);
      if (usage.files + 1 > quota.maxFiles) throw quotaError("files", usage, quota);
      if (usage.bytes + bytes.length > quota.maxBytes) throw quotaError("bytes", usage, quota);
    }
    const id = randomUUID();
    if (!/\.[a-z0-9]{1,8}$/i.test(name)) name = `${name}.${kind.ext}`;
    const blob = newBlob();
    const file = blobPath(userId, blob);
    await writeAtomic(file, keys.seal(userId, "files", aadOf(id), bytes));
    const row: FileRow = { id, userId, name, mediaType: kind.mediaType, kind: kind.kind, size: bytes.length, blob, digest: digestOf(userId, bytes), createdAt: now() };
    try {
      const r = await store.addFile(row, quota ?? undefined);
      if (!r.ok) throw quotaError(r.exceeded, r.usage, quota!);
    } catch (e) {
      await rm(file, { force: true });
      throw e;
    }
    if (seconds !== null) videos.remember(`${userId}:${id}`, seconds);
    // Lo que el asistente podrá leer, a la vista desde el primer momento.
    if (EAGER.has(row.kind as FileKind)) {
      const r = await readable(row, bytes).catch(() => null);
      if (r && !r.derived) note = [note, r.failure === "heavy" ? MSG.fileHeavy(name) : MSG.fileUnseen].filter(Boolean).join(". ");
      else if (r?.derived && !hasContent(r.derived)) note = [note, MSG.fileUnseen].filter(Boolean).join(". ");
    }
    return note ? { ...row, note } : row;
  }

  /** Un documento de la misma conversación con el mismo nombre es otra versión: «Informe.docx», «Informe v2.docx»… */
  const versionOf = (name: string, base: string, ext: string): number | null => {
    const quoted = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`^${quoted}(?: v(\\d+))?\\.${ext}$`, "i").exec(name);
    return m ? Number(m[1] ?? 1) : null;
  };
  const generating = new Map<string, Promise<unknown>>();

  /**
   * Guarda un documento creado por Linky como adjunto de la conversación (mismo cifrado, cuota y borrado que los demás). Si ya
   * hay uno con ese nombre, queda como la versión siguiente y el anterior no se toca.
   */
  async function saveGenerated(userId: string, conversationId: string, base: string, ext: string, bytes: Buffer, doc?: { from: (Pick<FileDoc, "fileId" | "rootId"> & { version?: number }) | null; body: FileDocBody }): Promise<{ row: FileRow; version: number }> {
    const run = async () => {
      const rows = await Promise.all((await store.conversationFiles(userId, conversationId)).map((id) => store.file(userId, id)));
      const alike = rows.flatMap((r) => (r ? [{ id: r.id, n: versionOf(r.name, base, ext) ?? 0 }] : [])).sort((a, b) => b.n - a.n);
      // Un archivo subido en otra conversación es la versión 1 aunque aquí no haya otro con su nombre.
      const before = doc?.from?.version ? await store.file(userId, doc.from.fileId) : null;
      const version = Math.max(alike[0]?.n ?? 0, before && versionOf(before.name, base, ext) ? doc!.from!.version! : 0) + 1;
      const row = await save(userId, version === 1 ? `${base}.${ext}` : `${base} v${version}.${ext}`, bytes);
      await store.linkFiles(userId, conversationId, [row.id]);
      if (doc) {
        // Uno nuevo con el nombre de otro de la conversación sigue su historia, aunque se haya escrito de nuevo.
        const from = doc.from ?? (alike[0]?.n ? await store.fileDoc(userId, alike[0].id) : null);
        await store.addFileDoc({ fileId: row.id, userId, rootId: from?.rootId ?? row.id, fromId: from?.fileId ?? null, version, body: doc.body, createdAt: now() });
      }
      return { row, version };
    };
    // Dos documentos del mismo nombre pedidos a la vez toman versiones distintas, no la misma.
    const key = `${userId}:${conversationId}`;
    const next = (generating.get(key) ?? Promise.resolve()).catch(() => undefined).then(run);
    generating.set(key, next);
    try {
      return await next;
    } finally {
      if (generating.get(key) === next) generating.delete(key);
    }
  }

  const link = (userId: string, conversationId: string, ids: string[]) => store.linkFiles(userId, conversationId, ids);

  /** El archivo que subió la persona pasa a ser la primera versión de un documento: así se puede volver a él. */
  async function adopt(userId: string, id: string, drive?: FileDocBody["drive"]): Promise<FileDoc> {
    const known = await store.fileDoc(userId, id);
    if (known) return known;
    const row = await store.file(userId, id);
    if (!row) throw expected(MSG.fileMissing, 404);
    const doc: FileDoc = { fileId: id, userId, rootId: id, fromId: null, version: 1, body: { v: 1, formato: extOf(row.name) ?? "", cambios: [], ...(drive ? { drive } : {}) }, createdAt: row.createdAt };
    await store.addFileDoc(doc);
    return doc;
  }

  /** El archivo como versión de un documento (null: lo subió la persona). */
  const documentOf = (userId: string, id: string) => store.fileDoc(userId, id);

  /** El último documento que se armó en la conversación. */
  async function lastDocument(userId: string, conversationId: string): Promise<string | null> {
    const docs = await Promise.all((await store.conversationFiles(userId, conversationId)).map((id) => store.fileDoc(userId, id)));
    return docs.filter((d) => d !== null).sort((a, b) => b.createdAt - a.createdAt || b.version - a.version)[0]?.fileId ?? null;
  }

  /** La versión de `steps` pasos atrás, siguiendo de cuál salió cada una. */
  async function olderVersion(userId: string, id: string, steps: number): Promise<FileDoc | null> {
    let d = await store.fileDoc(userId, id);
    for (let i = 0; i < steps && d; i++) d = d.fromId ? await store.fileDoc(userId, d.fromId) : null;
    return d;
  }

  /** Las versiones del documento de un archivo, de la primera a la última, con lo que cambió en cada una. */
  async function versions(userId: string, id: string): Promise<FileVersion[]> {
    const d = await store.fileDoc(userId, id);
    if (!d) return [];
    const all = await store.fileVersions(userId, d.rootId);
    const rows = await Promise.all(all.map((v) => store.file(userId, v.fileId)));
    return all.flatMap((v, i) => {
      const row = rows[i];
      return row ? [{ id: v.fileId, name: row.name, mediaType: row.mediaType, kind: row.kind as FileKind, size: row.size, version: v.version, at: v.createdAt, changes: v.body.cambios, ...(v.body.medida ? { pages: v.body.medida } : {}) }] : [];
    });
  }

  async function openRow(row: FileRow): Promise<Buffer | null> {
    const [file, aad] = row.blob ? [blobPath(row.userId, row.blob), aadOf(row.id)] : [legacyPath(row.userId, row.id), legacyAad(row.id)];
    try {
      return keys.open(row.userId, "files", aad, await readFile(file));
    } catch (e) {
      if (isMissing(e)) return null;
      // Cifrado con otra clave maestra: no está para quien lo pide (404), y queda en el registro una vez.
      if (e instanceof UnreadableError) return (noteUnreadable("adjuntos (contenido)", [row.id]), null);
      throw e;
    }
  }

  /** Solo la persona dueña: el store filtra por persona (y en PostgreSQL, además, Row Level Security). */
  async function read(userId: string, id: string): Promise<{ row: FileRow; bytes: Buffer } | null> {
    let row = await store.file(userId, id);
    if (!row) return null;
    let bytes = await openRow(row);
    if (!bytes && !row.blob) {
      // Se recifró mientras tanto: el registro ya apunta al formato actual.
      row = await store.file(userId, id);
      bytes = row ? await openRow(row) : null;
    }
    return row && bytes ? { row, bytes } : null;
  }

  // ---- PDF por páginas: el texto queda en memoria; las imágenes de las hojas escaneadas se dibujan al pedirlas
  const pdfs = new Map<string, PdfRead>();
  const pdfBusy = new Map<string, Promise<PdfRead | null>>();
  async function pdf(userId: string, id: string): Promise<PdfRead | null> {
    const key = `${userId}:${id}`;
    const hit = pdfs.get(key);
    if (hit) return hit;
    let p = pdfBusy.get(key);
    if (!p) {
      p = (async () => {
        const f = await read(userId, id);
        if (!f) return null;
        const r = await isolate.run<JobResult>({ op: "pdf", bytes: f.bytes }, { timeoutMs: 60_000 }).catch(() => null);
        if (!r?.ok || !("pdf" in r)) return null;
        pdfs.set(key, r.pdf);
        let total = 0;
        for (const [k, v] of [...pdfs].reverse()) {
          total += v.pages.reduce((n, x) => n + x.text.length * 2, 0);
          if (total > DERIVED_CACHE_BYTES && k !== key) pdfs.delete(k);
        }
        return r.pdf;
      })().finally(() => pdfBusy.delete(key));
      pdfBusy.set(key, p);
    }
    return p;
  }
  async function pdfImages(userId: string, id: string, pages: number[]): Promise<PdfImage[]> {
    const f = await read(userId, id);
    if (!f || !pages.length) return [];
    const r = await isolate.run<JobResult>({ op: "pdf", bytes: f.bytes, draw: pages }, { timeoutMs: 60_000 });
    return r.ok && "images" in r ? r.images : [];
  }
  /** Cuánto pesa (0: no existe), sin abrirlo. */
  const sizeOfFile = async (userId: string, id: string) => (await store.file(userId, id))?.size ?? 0;
  /** De un video o un audio, cuánto dura y cuánto pesa (de un video, es lo único que se le cuenta al asistente). null: no es suyo o no existe. */
  async function videoFacts(userId: string, id: string): Promise<{ seconds: number | null; size: number } | null> {
    const row = await store.file(userId, id);
    return row && { seconds: await videos.seconds(`${userId}:${id}`, () => openRow(row), row.kind === "audio"), size: row.size };
  }
  /** El nombre y el tipo de un archivo de la persona, o el último documento que subió en la conversación. */
  async function refOf(userId: string, conversationId: string, id?: string): Promise<{ id: string; name: string; mediaType: string } | null> {
    if (id) {
      const row = await store.file(userId, id);
      return row && { id: row.id, name: row.name, mediaType: row.mediaType };
    }
    const rows = await Promise.all((await store.conversationFiles(userId, conversationId)).map((f) => store.file(userId, f)));
    const last = rows.filter((r) => r !== null && READABLE.has(r.kind as FileKind)).sort((a, b) => b!.createdAt - a!.createdAt)[0];
    return last ? { id: last.id, name: last.name, mediaType: last.mediaType } : null;
  }

  // ---- hojas consultadas completas: sus tablas quedan en memoria (nunca en disco) para la siguiente pregunta
  const tables = new Map<string, Uint8Array>();
  const keepTables = (key: string, t: Uint8Array | undefined) => {
    if (!t || t.byteLength > TABLES_CACHE_BYTES / 2) return;
    tables.delete(key);
    tables.set(key, t);
    let total = [...tables.values()].reduce((n, x) => n + x.byteLength, 0);
    for (const [k, v] of tables) {
      if (total <= TABLES_CACHE_BYTES || k === key) break;
      tables.delete(k);
      total -= v.byteLength;
    }
  };
  async function sheetSource(userId: string, id: string) {
    const row = await store.file(userId, id);
    if (!row) throw expected(MSG.fileNotFound, 404);
    const ext = canonicalExt(row);
    if (!SHEETS.test(ext)) throw expected(`«${row.name}» no es una hoja de cálculo que se pueda consultar.`, 422);
    const key = `${userId}:${id}`;
    const hit = tables.get(key);
    const bytes = hit ?? (await openRow(row));
    if (!bytes) throw expected(MSG.fileNotFound, 404);
    return { key, row, bytes: hit ? hit.slice() : bytes, ext, name: row.name, ready: Boolean(hit) };
  }
  type Asked = Extract<JobResult, { answer: string }>;
  async function askSheet(userId: string, id: string, what: { query?: Query; budget?: number }, otherId?: string): Promise<Asked | { ok: false; failure: Failure | "question"; detail?: string }> {
    const main = await sheetSource(userId, id);
    const other = otherId && otherId !== id ? await sheetSource(userId, otherId) : undefined;
    const plainSource = (s: typeof main) => ({ bytes: s.bytes, ext: s.ext, name: s.name, ready: s.ready });
    try {
      const r = await isolate.run<JobResult>({ op: "query", ...plainSource(main), ...what, ...(other ? { other: plainSource(other) } : {}) }, { timeoutMs: 60_000 });
      if (r.ok && "answer" in r) {
        keepTables(main.key, r.tables);
        if (other) keepTables(other.key, r.otherTables);
        return r;
      }
      return r.ok ? { ok: false, failure: "damaged" } : r;
    } catch (e) {
      if (e instanceof IsolateError) return { ok: false, failure: e.reason === "crash" ? "damaged" : "heavy" };
      throw e;
    }
  }
  /** Una consulta sobre todas las filas (ver query/run.ts). El texto es lo que lee el asistente. */
  async function query(userId: string, id: string, q: Query, otherId?: string): Promise<{ ok: boolean; text: string }> {
    const r = await askSheet(userId, id, { query: q }, otherId);
    if (r.ok) return { ok: true, text: r.answer };
    return { ok: false, text: r.failure === "question" ? r.detail! : r.failure === "heavy" ? "La hoja es demasiado pesada para consultarla: no se obtuvo ningún resultado. Pide una versión más pequeña o dividida." : "No se pudo leer la hoja: parece dañada o protegida con contraseña." };
  }
  /** De qué trata una hoja: completa si es corta; si no, sus columnas y un ejemplo. null: no se pudo leer. */
  async function sheetBrief(userId: string, id: string, budget: number): Promise<{ text: string; whole: boolean } | null> {
    const key = `${userId}:${id}:${budget}`;
    const hit = briefs.get(key);
    if (hit) return hit;
    const r = await askSheet(userId, id, { budget }).catch(() => null);
    if (!r?.ok) return null;
    const brief = { text: r.answer, whole: Boolean(r.whole) };
    if (briefs.size >= 200) briefs.delete(briefs.keys().next().value!);
    briefs.set(key, brief);
    return brief;
  }
  const briefs = new Map<string, { text: string; whole: boolean }>();
  /** La última hoja de la conversación (la subió la persona o la armó Linky). */
  async function lastSheet(userId: string, conversationId: string): Promise<string | null> {
    const rows = await Promise.all((await store.conversationFiles(userId, conversationId)).map((f) => store.file(userId, f)));
    return rows.filter((r) => r !== null && SHEETS.test(canonicalExt(r))).sort((a, b) => b!.createdAt - a!.createdAt)[0]?.id ?? null;
  }

  // ---- lo que se puede leer de cada adjunto (se calcula una vez y queda en memoria; nunca en disco sin cifrar)
  const cache = new Map<string, { value: Readable; size: number }>();
  const inflight = new Map<string, Promise<Readable>>();
  let cached = 0;

  const sizeOf = (d: Derived) =>
    (d.text?.length ?? 0) * 2 + (d.html?.length ?? 0) * 2 + (d.preview?.bytes.byteLength ?? 0) + (d.sheets ?? []).reduce((n, sh) => n + sh.rows.reduce((m, r) => m + r.length * 24, 0), 0) + 256;

  /** Tiene algo que el asistente pueda leer (texto, hojas, html o vista previa). */
  const hasContent = (d: Derived) => Boolean(d.text?.trim() || d.html || d.sheets?.some((sh) => sh.rows.some((r) => r.some(Boolean))) || d.preview);

  async function compute(row: FileRow, bytes: Buffer): Promise<Readable> {
    // El texto corriente no necesita un hilo aparte: es decodificar bytes ya acotados por el tamaño máximo.
    if (row.kind === "text" && !/^(csv|tsv|svg|html?)$/.test(extOf(row.name)) && row.mediaType !== "image/svg+xml") return { derived: readText(bytes) };
    const r = await work({ op: "derive", bytes, ext: canonicalExt(row), mediaType: row.mediaType, name: row.name });
    if (r === "heavy") return { derived: null, failure: "heavy" };
    if (r === "damaged") return { derived: null, failure: "damaged" };
    if ("derived" in r) return { derived: r.derived };
    return { derived: null, failure: r.ok || r.failure === "question" ? "damaged" : r.failure };
  }

  /** La extensión canónica que pide el lector: la del contenido, que quedó en el nombre al guardar. */
  const canonicalExt = (row: FileRow) => {
    const ext = extOf(row.name);
    const known: Record<string, string> = { "application/msword": "doc", "application/vnd.ms-excel": "xls", "application/vnd.ms-powerpoint": "ppt", "application/vnd.ms-outlook": "msg", "message/rfc822": "eml", "application/rtf": "rtf" };
    if (known[row.mediaType]) return known[row.mediaType];
    if (row.mediaType.endsWith("wordprocessingml.document")) return "docx";
    if (row.mediaType.endsWith("spreadsheetml.sheet")) return "xlsx";
    if (row.mediaType.endsWith("presentationml.presentation")) return "pptx";
    if (row.mediaType.includes("opendocument.text")) return "odt";
    if (row.mediaType.includes("opendocument.spreadsheet")) return "ods";
    if (row.mediaType.includes("opendocument.presentation")) return "odp";
    if (row.mediaType.includes("binary.macroEnabled")) return "xlsb";
    if (row.mediaType.startsWith("application/vnd.apple.")) return row.mediaType.endsWith("keynote") ? "key" : row.mediaType.endsWith("numbers") ? "numbers" : "pages";
    if (row.mediaType === "image/svg+xml") return "svg";
    return ext;
  };

  async function readable(row: FileRow, bytes?: Buffer): Promise<Readable> {
    const key = `${row.userId}:${row.id}`;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit); // más reciente
      return hit.value;
    }
    let p = inflight.get(key);
    if (!p) {
      p = (async () => {
        const data = bytes ?? (await openRow(row));
        if (!data) return { derived: null, failure: "damaged" as const };
        // Lo que armó Linky se lee de su propio contenido: con los datos de las gráficas, que el archivo no trae como texto.
        const made = documentPreview(data, row.mediaType);
        const value: Readable = made ? { derived: { text: documentText(made), notes: [] } } : await compute(row, data);
        const size = value.derived ? sizeOf(value.derived) : 256;
        cache.set(key, { value, size });
        cached += size;
        for (const [k, v] of cache) {
          if (cached <= DERIVED_CACHE_BYTES || k === key) break;
          cache.delete(k);
          cached -= v.size;
        }
        return value;
      })().finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  }

  /** Lo que se pudo leer del adjunto de la persona (null si no es suyo o no existe). */
  async function derived(userId: string, id: string): Promise<Readable | null> {
    const row = await store.file(userId, id);
    return row ? readable(row) : null;
  }

  const forget = (userId: string, ids: string[]) => {
    for (const id of ids) {
      views.forget(`${userId}:${id}`);
      videos.forget(`${userId}:${id}`);
      pages.delete(`${userId}:${id}`);
      tables.delete(`${userId}:${id}`);
      pdfs.delete(`${userId}:${id}`);
      for (const k of briefs.keys()) if (k.startsWith(`${userId}:${id}:`)) briefs.delete(k);
      const v = cache.get(`${userId}:${id}`);
      if (v) cached -= v.size;
      cache.delete(`${userId}:${id}`);
    }
  };

  async function preview(userId: string, id: string): Promise<FilePreview | null> {
    const row = await store.file(userId, id);
    if (!row) return null;
    const bytes = await openRow(row);
    if (!bytes) return null;
    // Un documento que armó Linky se muestra con su contenido real (tablas y gráficas), no convertido desde el archivo.
    const own = await store.fileDoc(userId, id);
    const made = (own && versionPreview(own)) ?? documentPreview(bytes, row.mediaType);
    if (made) return { kind: "document", doc: made };
    if (row.kind === "image" || row.kind === "pdf") return { kind: "unsupported", reason: MSG.filePreview };
    if (row.kind === "audio" || row.kind === "video") return { kind: "unsupported", reason: MSG.filePreview };
    const r = await readable(row, bytes);
    const d = r.derived;
    if (!d) return { kind: "unsupported", reason: r.failure === "heavy" ? MSG.fileHeavy(row.name) : MSG.fileOpen };
    if (d.html) return { kind: "html", html: d.html }; // el cliente lo sanea (DOMPurify) antes de mostrarlo
    if (d.sheets?.length) return { kind: "sheet", sheets: d.sheets };
    if (d.text) return { kind: "text", text: d.text, language: row.kind === "text" || row.kind === "html" ? extOf(row.name) || "txt" : "txt", truncated: Boolean(d.truncated) };
    if (d.preview?.mediaType.startsWith("image/")) return { kind: "image", mediaType: d.preview.mediaType, base64: Buffer.from(d.preview.bytes).toString("base64"), note: d.notes.join(" ") };
    return { kind: "unsupported", reason: d.notes[0] ?? MSG.filePreview };
  }

  /** Páginas HTML ya preparadas para verse: la interfaz las pide dos o tres veces seguidas. */
  const pages = new Map<string, { info: PageInfo; html: string; used: number }>();
  const pagesBusy = new Map<string, Promise<{ info: PageInfo; html: string } | null>>();
  /** Un HTML listo para su marco aislado. null: no es de la persona, no existe o no es una página. */
  async function page(userId: string, id: string): Promise<{ info: PageInfo; html: string } | null> {
    const row = await store.file(userId, id);
    if (!row || !/^html?$/.test(extOf(row.name))) return null;
    const key = `${userId}:${id}`;
    const hit = pages.get(key);
    if (hit) {
      hit.used = now();
      return hit;
    }
    // Lo que se sabe de la página y la página misma se piden a la vez: se prepara una sola vez para las dos.
    let busy = pagesBusy.get(key);
    if (!busy) {
      busy = (async () => {
        const bytes = await openRow(row);
        if (!bytes) return null;
        const r = await isolate.run<JobResult>({ op: "page", bytes, trusted: hashOf(DECK_JS) }, { timeoutMs: 30_000 }).catch((e: unknown) => {
          if (e instanceof IsolateError) throw expected(e.reason === "crash" ? MSG.fileOpen : MSG.fileViewHeavy, 422);
          throw e;
        });
        if (!r.ok || !("page" in r)) throw expected(MSG.fileOpen, 422);
        pages.set(key, { ...r.page, used: now() });
        for (const [k, v] of pages) if (k !== key && (now() - v.used > 10 * 60_000 || pages.size > 12)) pages.delete(k);
        return r.page;
      })().finally(() => pagesBusy.delete(key));
      pagesBusy.set(key, busy);
    }
    return busy;
  }

  /** Una parte de la vista fiel del archivo (ver shared/fileView.ts). null: no es suyo, no existe o no hay esa parte. */
  async function view(userId: string, id: string, part: string): Promise<ViewReply | null> {
    const row = await store.file(userId, id);
    if (!row) return null;
    return views.part(`${userId}:${id}`, part, async () => {
      const bytes = await openRow(row);
      return bytes ? { bytes, ext: canonicalExt(row) } : null;
    });
  }
  /** Dónde está un texto en las hojas o en las líneas del archivo, también en lo que la interfaz aún no ha pedido. */
  async function findIn(userId: string, id: string, text: string): Promise<{ hits: GridHit[]; more: boolean } | null> {
    const row = await store.file(userId, id);
    if (!row) return null;
    return views.find(`${userId}:${id}`, text, async () => {
      const bytes = await openRow(row);
      return bytes ? { bytes, ext: canonicalExt(row) } : null;
    });
  }

  async function removeBlobs(userId: string, refs: FileRef[]) {
    for (const r of refs) await rm(r.blob ? blobPath(userId, r.blob) : legacyPath(userId, r.id), { force: true });
  }

  /** Borra todos los adjuntos cifrados de la persona (el registro lo borra el Store). */
  async function removeAll(userId: string) {
    forget(userId, [...cache.keys()].filter((k) => k.startsWith(`${userId}:`)).map((k) => k.slice(userId.length + 1)));
    views.forgetAll(`${userId}:`);
    for (const k of pages.keys()) if (k.startsWith(`${userId}:`)) pages.delete(k);
    for (const m of [tables, briefs, pdfs]) for (const k of [...m.keys()]) if (k.startsWith(`${userId}:`)) m.delete(k);
    await rm(dirOf(userId), { recursive: true, force: true });
    if (isUuid(userId)) await rm(legacyDir(userId), { recursive: true, force: true });
  }

  /** Al borrar una conversación: purga los adjuntos que usaba y que ya no usa ninguna otra. */
  async function releaseConversationFiles(userId: string, fileIds: string[]): Promise<number> {
    if (!fileIds.length) return 0;
    const t = now();
    const refs = await store.purgeFiles(userId, { orphanBefore: t + 1, expireBefore: t - retentionMs, only: fileIds });
    await removeBlobs(userId, refs);
    forget(userId, fileIds);
    return refs.length;
  }

  /** Archivo del disco con la antigüedad mínima para borrarlo si no tiene registro. */
  async function stale(file: string) {
    const st = await stat(file).catch(() => null);
    return Boolean(st?.isFile() && now() - st.mtimeMs >= diskGraceMs);
  }

  /** Borra de la carpeta de la persona los temporales abandonados y los blobs sin registro. No toca nombres ajenos. */
  async function sweepDir(userId: string): Promise<number> {
    const dir = dirOf(userId);
    const names = await listDir(dir);
    if (!names) return 0;
    // Los registros se leen después de listar: a un blob recién escrito y aún sin registro lo protege su antigüedad.
    const known = new Set(await store.fileBlobs(userId));
    let n = 0;
    for (const name of names) {
      if (known.has(name) || !(BLOB.test(name) || TMP.test(name))) continue;
      const file = path.join(dir, name);
      if (await stale(file)) {
        await rm(file, { force: true });
        n++;
      }
    }
    return n;
  }

  /** Carpeta del formato anterior: quedan solo los archivos aún sin recifrar; vacía, se borra. */
  async function sweepLegacyDir(userId: string, pendingIds: Set<string>): Promise<number> {
    if (!isUuid(userId)) return 0;
    const dir = legacyDir(userId);
    const names = await listDir(dir);
    if (!names) return 0;
    let n = 0;
    for (const name of names) {
      const m = LEGACY_BLOB.exec(name);
      if (!m || pendingIds.has(m[1].toLowerCase())) continue;
      const file = path.join(dir, name);
      if (await stale(file)) {
        await rm(file, { force: true });
        n++;
      }
    }
    if (!(await readdir(dir)).length) await rmdir(dir).catch(() => undefined);
    return n;
  }

  /** Recifra un adjunto del formato anterior. Si otra instancia se adelantó, descarta su copia. */
  async function upgradeOne(row: FileRow, keepUnlinked: boolean): Promise<"upgraded" | "missing" | "skipped"> {
    let sealed: Buffer;
    try {
      sealed = await readFile(legacyPath(row.userId, row.id));
    } catch (e) {
      if (isMissing(e)) return "missing";
      throw e;
    }
    const bytes = keys.open(row.userId, "files", legacyAad(row.id), sealed);
    const blob = newBlob();
    const file = blobPath(row.userId, blob);
    await writeAtomic(file, keys.seal(row.userId, "files", aadOf(row.id), bytes));
    if (!(await store.upgradeFile(row.userId, row.id, blob, digestOf(row.userId, bytes), keepUnlinked))) {
      await rm(file, { force: true });
      return "skipped";
    }
    await rm(legacyPath(row.userId, row.id), { force: true });
    return "upgraded";
  }

  /**
   * Formato anterior → actual, sin pérdida: primero enlaza cada adjunto con las conversaciones que lo muestran y luego
   * lo recifra. Los que ninguna conversación usa (conversación borrada antes de existir los enlaces, o nunca enviados)
   * se recifran con keep_unlinked: se borran por plazo, no como huérfanos. Un archivo que no abre (otra clave maestra)
   * queda tal cual, con su registro.
   */
  async function upgradeUser(userId: string, out: Maintenance) {
    const legacy = await store.legacyFiles(userId);
    const pendingIds = new Set<string>();
    if (legacy.length) {
      const wanted = new Set(legacy.map((f) => f.id));
      const used = new Set<string>();
      for (const cid of await store.conversationIds(userId)) {
        const conv = await store.conversation(userId, cid).catch(() => null);
        if (!conv) continue;
        // Lo que ve la persona y el historial del modelo (un turno sin respuesta solo queda en el historial).
        const shown = conv.transcript.flatMap((m) => (m.attachments ?? []).map((a) => a.id));
        const sent = conv.history.messages.flatMap((m) => {
          const content = (m as { content?: unknown }).content;
          return Array.isArray(content) ? content.filter((p): p is { type: "attachment"; id: string } => p?.type === "attachment" && typeof p.id === "string").map((p) => p.id) : [];
        });
        const ids = new Set([...shown, ...sent].filter((id) => wanted.has(id)));
        if (ids.size) await store.linkFiles(userId, cid, [...ids]);
        for (const id of ids) used.add(id);
      }
      for (const row of legacy) {
        const r = await upgradeOne(row, !used.has(row.id)).catch(() => "failed" as const);
        if (r === "upgraded") out.upgraded++;
        else if (r === "missing") out.missing++;
        else if (r === "failed") out.failed++;
        if (r === "missing" || r === "failed") pendingIds.add(row.id.toLowerCase());
      }
    }
    out.swept += await sweepLegacyDir(userId, pendingIds);
  }

  async function cleanUser(userId: string, out: Maintenance) {
    const t = now();
    const refs = await store.purgeFiles(userId, { orphanBefore: t - orphanGraceMs, expireBefore: t - retentionMs });
    await removeBlobs(userId, refs);
    out.purged += refs.length;
    out.swept += await sweepDir(userId);
  }

  let running: Promise<Maintenance> | null = null;
  /** Recifrado y limpieza de todas las personas. Idempotente; dos llamadas a la vez comparten la misma pasada. */
  function maintain(): Promise<Maintenance> {
    running ??= (async () => {
      const out: Maintenance = { users: 0, upgraded: 0, missing: 0, failed: 0, purged: 0, swept: 0 };
      for (const userId of await store.userIds()) {
        out.users++;
        try {
          await upgradeUser(userId, out);
          await cleanUser(userId, out);
        } catch {
          out.failed++;
        }
      }
      return out;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  /** Texto del adjunto para el modelo cuando el proveedor no lo lee directo (null: nada que leer). */
  async function textFor(userId: string, id: string, limit = 60_000): Promise<string | null> {
    const r = await derived(userId, id);
    return r?.derived ? plainOf(r.derived, limit) : null;
  }

  return { save, saveGenerated, link, adopt, documentOf, lastDocument, olderVersion, versions, read, preview, page, view, findIn, query, sheetBrief, lastSheet, pdf, pdfImages, sizeOf: sizeOfFile, videoFacts, videoSeconds, measureAudio: videos.audioSeconds, transcribeLimit: () => readTope(store, "transcripcion", opts.transcribeSeconds ?? USO_TOPES.transcripcion.def), refOf, textFor, derived, forget, removeAll, releaseConversationFiles, maintain };
}

/** Texto corrido de lo leído: el texto, las hojas (una línea por fila) o el HTML sin etiquetas. */
export function plainOf(d: Derived, limit: number): string | null {
  const parts: string[] = [];
  if (d.text) parts.push(d.text);
  else if (d.html) parts.push(d.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
  if (d.sheets?.length) parts.push(d.sheets.map((s) => `# ${s.name}\n${s.rows.map((r) => r.join("\t")).join("\n")}`).join("\n\n"));
  const text = parts.join("\n\n").trim();
  return text ? text.slice(0, limit) : null;
}

export type Files = ReturnType<typeof createFiles>;
