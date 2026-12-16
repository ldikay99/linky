/**
 * Adjuntos y evidencias de la persona, cifrados en reposo.
 * - Un archivo por adjunto, AES-256-GCM con la clave `files` de la persona (HKDF desde la maestra) y el id del adjunto
 *   como dato asociado. En disco: `files/<carpeta>/<blob>`, la carpeta derivada de la clave de la persona y el blob
 *   aleatorio; nombre, tipo, tamaño y huella van solo en el store (el nombre cifrado; la huella, HMAC de la persona).
 * - Escritura atómica (temporal + rename): un corte a mitad nunca deja un adjunto a medias con su nombre final.
 * - Cuota por persona (bytes y número de archivos), comprobada de forma atómica al registrar.
 * - Mantenimiento (al arrancar y cada hora): recifra los adjuntos del formato anterior (`files/<persona>/<id>.bin`),
 *   purga los vencidos y los que ninguna conversación usa, y borra del disco lo que no tiene registro.
 * Vista previa y extracción de texto para el modelo (Word, Excel, CSV, texto); PDF e imágenes van directo.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { MSG } from "../../shared/messages.js";
import type { FilePreview } from "../../shared/protocol.js";
import { documentPreview } from "../documents/index.js";
import { documentText } from "../documents/text.js";
import { expected } from "../errors.js";
import type { KeyRing } from "../security/crypto.js";
import type { FileQuota, FileRef, FileRow, FileUsage, Store } from "../store/db.js";
import { isUuid } from "../store/types.js";
import { safeName, sniff } from "./sniff.js";

const MAX_ROWS = 2000;
const MAX_COLS = 60;
const MAX_TEXT = 400_000;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BLOB = /^[0-9a-f]{64}$/;
const TMP = /^\.tmp-[0-9a-f]{24}$/;
const LEGACY_BLOB = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.bin$/i;

export type FilesOptions = {
  /** Tamaño máximo por adjunto. */
  maxUploadBytes?: number;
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
};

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

  async function save(userId: string, originalName: string, bytes: Buffer): Promise<FileRow> {
    if (!bytes.length) throw expected(MSG.fileMissing, 400);
    if (opts.maxUploadBytes && bytes.length > opts.maxUploadBytes) throw expected(MSG.fileTooBig(Math.round(opts.maxUploadBytes / 1024 / 1024)), 413);
    const kind = sniff(bytes, originalName);
    if (!kind) throw expected(MSG.fileType, 415);
    if (quota) {
      // Aviso rápido antes de cifrar; la comprobación que cuenta es la atómica de addFile.
      const usage = await store.fileUsage(userId);
      if (usage.files + 1 > quota.maxFiles) throw quotaError("files", usage, quota);
      if (usage.bytes + bytes.length > quota.maxBytes) throw quotaError("bytes", usage, quota);
    }
    const id = randomUUID();
    let name = safeName(originalName);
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
    return row;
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
  async function saveGenerated(userId: string, conversationId: string, base: string, ext: string, bytes: Buffer): Promise<{ row: FileRow; version: number }> {
    const run = async () => {
      const rows = await Promise.all((await store.conversationFiles(userId, conversationId)).map((id) => store.file(userId, id)));
      const version = Math.max(0, ...rows.flatMap((r) => (r ? [versionOf(r.name, base, ext) ?? 0] : []))) + 1;
      const row = await save(userId, version === 1 ? `${base}.${ext}` : `${base} v${version}.${ext}`, bytes);
      await store.linkFiles(userId, conversationId, [row.id]);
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

  async function openRow(row: FileRow): Promise<Buffer | null> {
    const [file, aad] = row.blob ? [blobPath(row.userId, row.blob), aadOf(row.id)] : [legacyPath(row.userId, row.id), legacyAad(row.id)];
    try {
      return keys.open(row.userId, "files", aad, await readFile(file));
    } catch (e) {
      if (isMissing(e)) return null;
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

  async function preview(userId: string, id: string): Promise<FilePreview | null> {
    const f = await read(userId, id);
    if (!f) return null;
    const { row, bytes } = f;
    // Un documento que armó Linky se muestra con su contenido real (tablas y gráficas), no convertido desde el archivo.
    const made = documentPreview(bytes, row.mediaType);
    if (made) return { kind: "document", doc: made };
    if (row.mediaType.endsWith("wordprocessingml.document")) {
      const mammoth = await import("mammoth");
      const { value } = await mammoth.convertToHtml({ buffer: bytes });
      return { kind: "html", html: value }; // el cliente lo sanea (DOMPurify) antes de mostrarlo
    }
    if (row.mediaType.endsWith("spreadsheetml.sheet")) return { kind: "sheet", sheets: await readSheets(bytes) };
    if (row.kind === "text") {
      const text = bytes.toString("utf8");
      if (row.mediaType === "text/csv" || row.mediaType === "text/tab-separated-values") {
        return { kind: "sheet", sheets: [parseDelimited(text, row.mediaType === "text/csv" ? "," : "\t", row.name)] };
      }
      return { kind: "text", text: text.slice(0, MAX_TEXT), language: path.extname(row.name).slice(1) || "txt", truncated: text.length > MAX_TEXT };
    }
    return { kind: "unsupported", reason: MSG.filePreview };
  }

  async function removeBlobs(userId: string, refs: FileRef[]) {
    for (const r of refs) await rm(r.blob ? blobPath(userId, r.blob) : legacyPath(userId, r.id), { force: true });
  }

  /** Borra todos los adjuntos cifrados de la persona (el registro lo borra el Store). */
  async function removeAll(userId: string) {
    await rm(dirOf(userId), { recursive: true, force: true });
    if (isUuid(userId)) await rm(legacyDir(userId), { recursive: true, force: true });
  }

  /** Al borrar una conversación: purga los adjuntos que usaba y que ya no usa ninguna otra. */
  async function releaseConversationFiles(userId: string, fileIds: string[]): Promise<number> {
    if (!fileIds.length) return 0;
    const t = now();
    const refs = await store.purgeFiles(userId, { orphanBefore: t + 1, expireBefore: t - retentionMs, only: fileIds });
    await removeBlobs(userId, refs);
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

  /** Texto para el modelo cuando el proveedor no lee el formato de forma nativa. */
  async function textFor(userId: string, id: string, limit = 60_000): Promise<string | null> {
    const p = await preview(userId, id);
    if (!p) return null;
    if (p.kind === "document") return documentText(p.doc).slice(0, limit);
    if (p.kind === "html") return p.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, limit);
    if (p.kind === "text") return p.text.slice(0, limit);
    if (p.kind === "sheet") {
      return p.sheets.map((s) => `# ${s.name}\n${s.rows.map((r) => r.join("\t")).join("\n")}`).join("\n\n").slice(0, limit);
    }
    return null;
  }

  return { save, saveGenerated, read, preview, textFor, removeAll, releaseConversationFiles, maintain };
}

async function readSheets(bytes: Buffer) {
  const { default: readExcelFile } = await import("read-excel-file/node");
  const sheets = (await readExcelFile(bytes)) as Array<{ sheet: string; data: unknown[][] }>;
  return sheets.slice(0, 30).map(({ sheet, data }) => ({
    name: sheet,
    rows: data.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map(cell)),
    truncated: data.length > MAX_ROWS,
  }));
}

function cell(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

/** CSV/TSV con comillas (RFC 4180) sin dependencias. */
export function parseDelimited(text: string, sep: string, name: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length <= MAX_ROWS; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row.slice(0, MAX_COLS));
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) rows.push([...row, field].slice(0, MAX_COLS));
  return { name, rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
}

export type Files = ReturnType<typeof createFiles>;
