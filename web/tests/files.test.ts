/**
 * Adjuntos y evidencias: cifrado en reposo por persona, aislamiento, cuota, limpieza y paso del formato anterior.
 * Corre en SQLite siempre y en PostgreSQL real con `npm run web:test:pg`.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, onTestFinished } from "vitest";
import { MSG } from "../shared/messages.js";
import type { UiMessage } from "../shared/protocol.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { createFiles, type FilesOptions } from "../server/files/files.js";
import { removeInside } from "../server/files/safeRemove.js";
import { createHttp } from "../server/http.js";
import type { Connectors } from "../server/linky/connectors.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import { registerRoutes } from "../server/routes.js";
import { KeyRing } from "../server/security/crypto.js";
import type { FileRow, Store, UserRow } from "../server/store/db.js";
import { migratePostgres } from "../server/store/postgres.js";
import { SQLITE_FILE, migrateSqlite } from "../server/store/sqlite.js";
import { fixture } from "./archivos-fixtures.js";
import { BACKENDS, closeTestStores, dropTestSchemas, newSchema, openTestStore, rawPool, type Backend, type TestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../server/store/migrations");
// Texto que no puede aparecer por casualidad en ids, hashes ni cifrados.
const SECRET = "Evidencia-Confidencial-Ñandú-Zeta";
const NAME = `Informe-${SECRET}.txt`;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BLOB = /^[0-9a-f]{64}$/;
const content = (extra = "") => Buffer.from(`${SECRET} contenido del adjunto ${extra}`);
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Todos los archivos bajo `dir`, con su ruta relativa. */
function walk(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p)];
  });
}
const filesDir = (t: TestStore) => path.join(t.dir, "files");

/** Carpeta temporal que se borra al terminar la prueba. */
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(backend: Backend, opts: FilesOptions = {}) {
  const t = await openTestStore(backend);
  let clock = Date.now();
  const files = createFiles(t.dir, t.keys, t.store, { now: () => clock, ...opts });
  const a = await t.store.createUser("A", null, "usuario");
  const b = await t.store.createUser("B", null, "usuario");
  return { t, files, a, b, advance: (ms: number) => void (clock += ms) };
}

/** Columnas de un adjunto como las ve alguien con acceso directo a la base (en PostgreSQL, con la persona fijada). */
async function rawFile(t: TestStore, userId: string, id: string): Promise<Record<string, unknown> | undefined> {
  if (t.backend === "sqlite") {
    const db = new DatabaseSync(path.join(t.dir, SQLITE_FILE));
    try {
      return db.prepare("SELECT * FROM files WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    } finally {
      db.close();
    }
  }
  return asPerson(t, userId, async (q) => (await q("SELECT * FROM files WHERE id = $1", [id])).rows[0]);
}

type Q = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
async function asPerson<T>(t: TestStore, userId: string | null, fn: (q: Q) => Promise<T>): Promise<T> {
  const pool = rawPool(t.schema);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    if (userId) await c.query("SELECT set_config('linky.user_id', $1, true)", [userId]);
    const out = await fn((sql, params) => c.query(sql, params));
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

describe.each(BACKENDS)("adjuntos en %s", (backend) => {
  it("cifrado en reposo: nada en claro en disco, nombre opaco, metadatos solo en el store y huella HMAC", async () => {
    const { t, files, a, b } = await setup(backend);
    const bytes = content();
    const row = await files.save(a.id, NAME, bytes);
    expect(row.blob).toMatch(BLOB);
    expect(row.digest).toMatch(BLOB);
    expect(row.digest).not.toBe(sha256(bytes));

    const onDisk = walk(filesDir(t));
    expect(onDisk).toHaveLength(1);
    const [dir, blob] = onDisk[0].split(path.sep);
    expect(dir).toMatch(BLOB);
    expect(blob).toBe(row.blob);
    const raw = readFileSync(path.join(filesDir(t), onDisk[0]));
    for (const leak of [a.id, row.id, NAME, "Informe", ".txt", "text/plain"]) expect(onDisk[0]).not.toContain(leak);
    for (const leak of [SECRET, NAME, sha256(bytes), row.digest!, "text/plain"]) expect(raw.includes(Buffer.from(leak))).toBe(false);

    // En la base: nombre cifrado, huella HMAC y ninguna SHA-256 en claro.
    const r = await rawFile(t, a.id, row.id);
    expect(r).toMatchObject({ blob: row.blob, digest: row.digest, sha256: null, media_type: "text/plain" });
    expect(Number(r!.size)).toBe(bytes.length);
    expect(Buffer.from(r!.name as Uint8Array).includes(Buffer.from(SECRET))).toBe(false);

    expect((await files.read(a.id, row.id))?.bytes.equals(bytes)).toBe(true);
    expect(await files.textFor(a.id, row.id)).toContain(SECRET);

    // La misma foto de otra persona: otra carpeta, otro blob y otra huella (no se puede cruzar quién subió qué).
    const other = await files.save(b.id, NAME, bytes);
    expect(other.digest).not.toBe(row.digest);
    expect(walk(filesDir(t)).map((p) => p.split(path.sep)[0])).toEqual(expect.arrayContaining([dir]));
    expect(new Set(walk(filesDir(t)).map((p) => p.split(path.sep)[0])).size).toBe(2);

    // Un byte alterado no abre: no se entrega (como si no estuviera) y no tumba a quien lo pide.
    raw[raw.length - 1] ^= 1;
    writeFileSync(path.join(filesDir(t), onDisk[0]), raw);
    expect(await files.read(a.id, row.id)).toBeNull();
  });

  it("aislamiento: otra persona no lee, no enlaza ni purga los adjuntos ajenos", async () => {
    const { t, files, a, b } = await setup(backend);
    const fa = await files.save(a.id, NAME, content("de A"));
    const convA = await t.store.createConversation(a.id, "de A");
    const convB = await t.store.createConversation(b.id, "de B");
    expect(await files.read(b.id, fa.id)).toBeNull();
    expect(await files.preview(b.id, fa.id)).toBeNull();
    expect(await files.textFor(b.id, fa.id)).toBeNull();
    expect(await t.store.linkFiles(b.id, convB, [fa.id])).toBe(0);
    expect(await t.store.linkFiles(b.id, convA, [fa.id])).toBe(0);
    expect(await t.store.linkFiles(a.id, convB, [fa.id])).toBe(0); // conversación de otra persona
    expect(await files.releaseConversationFiles(b.id, [fa.id])).toBe(0);
    expect(await t.store.fileUsage(b.id)).toEqual({ bytes: 0, files: 0 });
    expect(await t.store.linkFiles(a.id, convA, [fa.id])).toBe(1);
    expect((await files.read(a.id, fa.id))?.row.name).toBe(NAME);

    if (backend === "postgres") {
      // RLS: sin persona fijada no se ve nada; como B, nada de A.
      for (const who of [null, b.id]) {
        for (const table of ["files", "file_links"]) {
          expect((await asPerson(t, who, (q) => q(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n).toBe(0);
        }
      }
      expect((await asPerson(t, b.id, (q) => q("DELETE FROM files WHERE id = $1", [fa.id]))).rowCount).toBe(0);
      await expect(
        asPerson(t, b.id, (q) => q("INSERT INTO file_links (file_id, conversation_id, user_id) VALUES ($1, $2, $3)", [fa.id, convA, a.id])),
      ).rejects.toThrow(/row-level security/);
      expect((await asPerson(t, a.id, (q) => q("SELECT count(*)::int AS n FROM file_links"))).rows[0].n).toBe(1);
    }
  });

  it("la base recibe todos los tipos de adjunto que la web reconoce", async () => {
    const { t, files, a } = await setup(backend);
    const samples: Array<[string, Buffer, string]> = [
      ["nota.rtf", Buffer.from("{\\rtf1\\ansi hola}"), "doc"],
      ["correo.eml", Buffer.from("From: a@ejemplo.com\r\nTo: b@ejemplo.com\r\nSubject: Hola\r\n\r\nTexto"), "email"],
      ["voz.aiff", fixture("voz.aiff"), "audio"],
      ["clip.webm", fixture("grabado.webm"), "video"],
    ];
    for (const [name, bytes, kind] of samples) {
      const saved = await files.save(a.id, name, bytes);
      expect((await t.store.file(a.id, saved.id))?.kind, name).toBe(kind);
    }
  });

  it("cuota por persona: espacio total y número de archivos, con error claro y sin dejar rastro en disco", async () => {
    const { t, files, a, b } = await setup(backend, { quota: { maxBytes: 100, maxFiles: 2 }, maxUploadBytes: 80 });
    const sixty = Buffer.from("x".repeat(60));
    await files.save(a.id, "uno.txt", sixty);
    const over = await files.save(a.id, "dos.txt", sixty).catch((e: Error & { statusCode?: number }) => e);
    expect(over).toMatchObject({ statusCode: 413, message: MSG.fileQuotaBytes("1 KB", "1 KB") });
    expect((over as Error).message).toMatch(/^No hay espacio para este adjunto/);
    await files.save(b.id, "de-b.txt", sixty); // la cuota es de cada persona
    await files.save(a.id, "tres.txt", Buffer.from("y".repeat(10)));
    await expect(files.save(a.id, "cuatro.txt", Buffer.from("z"))).rejects.toMatchObject({ statusCode: 422, message: MSG.fileQuotaCount(2) });
    await expect(files.save(a.id, "grande.txt", Buffer.from("g".repeat(81)))).rejects.toMatchObject({ statusCode: 413, message: MSG.fileTooBig(0) });
    expect(await t.store.fileUsage(a.id)).toEqual({ bytes: 70, files: 2 });
    expect(walk(filesDir(t))).toHaveLength(3); // A: 2, B: 1; lo rechazado no quedó en disco
  });

  it("cuota atómica: cargas simultáneas no la sobrepasan", async () => {
    const { t, a } = await setup(backend);
    const row = (): FileRow => ({
      id: randomUUID(),
      userId: a.id,
      name: "a.txt",
      mediaType: "text/plain",
      kind: "text",
      size: 10,
      blob: randomBytes(32).toString("hex"),
      digest: randomBytes(32).toString("hex"),
      createdAt: Date.now(),
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => t.store.addFile(row(), { maxBytes: 1_000, maxFiles: 3 })));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, exceeded: "files", usage: { files: 3, bytes: 30 } });
    expect(await t.store.fileUsage(a.id)).toEqual({ bytes: 30, files: 3 });
  });

  it("limpieza: huérfanos tras la espera, vencidos por plazo y los de una conversación borrada; idempotente", async () => {
    const { t, files, a, advance } = await setup(backend);
    const conv = await t.store.createConversation(a.id, "uno");
    const conv2 = await t.store.createConversation(a.id, "dos");
    const linked = await files.save(a.id, "usado.txt", content("1"));
    const orphan = await files.save(a.id, "sin-enviar.txt", content("2"));
    const shared = await files.save(a.id, "en-dos.txt", content("3"));
    await t.store.linkFiles(a.id, conv, [linked.id, shared.id]);
    await t.store.linkFiles(a.id, conv2, [shared.id]);
    expect(await t.store.conversationFiles(a.id, conv)).toHaveLength(2);

    // Recién cargado y sin enviar: espera a que la persona envíe el mensaje.
    expect(await files.maintain()).toMatchObject({ purged: 0, swept: 0, failed: 0 });
    advance(25 * HOUR);
    expect(await files.maintain()).toMatchObject({ purged: 1, failed: 0 });
    expect(await files.read(a.id, orphan.id)).toBeNull();
    expect(walk(filesDir(t)).some((p) => p.endsWith(orphan.blob!))).toBe(false);

    // Borrar la conversación borra lo que solo ella usaba.
    const used = await t.store.conversationFiles(a.id, conv);
    expect(await t.store.deleteConversation(a.id, conv)).toBe(true);
    expect(await files.releaseConversationFiles(a.id, used)).toBe(1);
    expect(await files.read(a.id, linked.id)).toBeNull();
    expect((await files.read(a.id, shared.id))?.bytes.equals(content("3"))).toBe(true);

    // Plazo de retención: aunque una conversación lo use.
    advance(366 * DAY);
    expect(await files.maintain()).toMatchObject({ purged: 1, failed: 0 });
    expect(await files.read(a.id, shared.id)).toBeNull();
    expect(await files.maintain()).toEqual({ users: 2, upgraded: 0, missing: 0, failed: 0, purged: 0, swept: 0 });
    expect(walk(filesDir(t))).toEqual([]);
    expect(await t.store.fileUsage(a.id)).toEqual({ bytes: 0, files: 0 });
  });

  it("disco: borra temporales a medio escribir y blobs sin registro, no toca lo ajeno y una escritura fallida no deja rastro", async () => {
    const { t, files, a, advance } = await setup(backend);
    const kept = await files.save(a.id, "queda.txt", content());
    const dir = path.join(filesDir(t), walk(filesDir(t))[0].split(path.sep)[0]);
    writeFileSync(path.join(dir, `.tmp-${randomBytes(12).toString("hex")}`), "a medias");
    writeFileSync(path.join(dir, randomBytes(32).toString("hex")), "sin registro");
    writeFileSync(path.join(dir, "notas.txt"), "ajeno");
    expect((await files.maintain()).swept).toBe(0); // recientes: podrían estar escribiéndose
    advance(2 * HOUR);
    expect((await files.maintain()).swept).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([kept.blob, "notas.txt"].sort());
    expect((await files.read(a.id, kept.id))?.bytes.equals(content())).toBe(true);

    // Si el registro falla después de escribir, el archivo cifrado se borra.
    const broken: Store = Object.create(t.store, { addFile: { value: async () => Promise.reject(new Error("base caída")) } });
    const failing = createFiles(t.dir, t.keys, broken);
    await expect(failing.save(a.id, "falla.txt", content("x"))).rejects.toThrow("base caída");
    expect(readdirSync(dir).sort()).toEqual([kept.blob, "notas.txt"].sort());
  });

  it("borrar mis datos: registros y archivos de la persona, sin tocar los de otra", async () => {
    const { t, files, a, b } = await setup(backend);
    const fa = await files.save(a.id, "a.txt", content("a"));
    await files.save(a.id, "a2.txt", content("a2"));
    const fb = await files.save(b.id, "b.txt", content("b"));
    expect(await t.store.deleteUserData(a.id)).toEqual({ conversations: 0, memories: 0, files: 2 });
    await files.removeAll(a.id);
    expect(await files.read(a.id, fa.id)).toBeNull();
    expect(walk(filesDir(t))).toEqual([expect.stringContaining(fb.blob!)]);
    expect((await files.read(b.id, fb.id))?.bytes.equals(content("b"))).toBe(true);
    expect(await files.maintain()).toMatchObject({ purged: 0, swept: 0, failed: 0 });
  });

  it("formato anterior: una instalación en la versión 2 se pone al día sin perder adjuntos", async () => {
    // Base en la versión 2 (antes de esta migración), con adjuntos como los guardaba la versión anterior.
    const dir = mkdtempSync(path.join(tmpdir(), "linky-files-v2-"));
    const keys = new KeyRing(randomBytes(32));
    const otherKey = new KeyRing(randomBytes(32));
    const v2 = mkdtempSync(path.join(tmpdir(), `linky-mig-${backend}-v2-`));
    for (const f of readdirSync(path.join(MIGRATIONS, backend)).filter((n) => /^000[12]_/.test(n))) cpSync(path.join(MIGRATIONS, backend, f), path.join(v2, f));
    const userId = randomUUID();
    const convId = randomUUID();
    const t0 = Date.now() - 30 * DAY;
    const legacy = {
      shown: { id: randomUUID(), bytes: content("en la conversación") },
      onlyHistory: { id: randomUUID(), bytes: content("solo en el historial") },
      unused: { id: randomUUID(), bytes: content("nunca enviado") },
      foreignKey: { id: randomUUID(), bytes: content("otra clave") },
      lost: { id: randomUUID(), bytes: content("sin archivo") },
    };
    const transcript: UiMessage[] = [
      { id: randomUUID(), role: "user", createdAt: t0, text: "foto", attachments: [{ id: legacy.shown.id, name: "foto.txt", mediaType: "text/plain", kind: "text", size: 1 }] },
    ];
    const history = {
      messages: [
        { role: "user", content: [{ type: "attachment", id: legacy.shown.id, name: "foto.txt", mediaType: "text/plain" }] },
        { role: "user", content: [{ type: "attachment", id: legacy.onlyHistory.id, name: "otra.txt", mediaType: "text/plain" }] },
      ],
      previews: {},
    };
    const conv = [convId, userId, keys.seal(userId, "data", `conv-title:${convId}`, "De antes"), keys.sealJson(userId, `conv-transcript:${convId}`, transcript), keys.sealJson(userId, `conv-history:${convId}`, history)];
    const fileRows = Object.values(legacy).map((f) => [f.id, userId, keys.seal(userId, "data", `file-name:${f.id}`, `${f.id}.txt`), "text/plain", "text", f.bytes.length, sha256(f.bytes)]);

    let schema: string | undefined;
    if (backend === "sqlite") {
      const db = new DatabaseSync(path.join(dir, SQLITE_FILE));
      try {
        db.exec("PRAGMA foreign_keys = ON;");
        expect(migrateSqlite(db, v2).version).toBe(2);
        db.prepare("INSERT INTO users (id, name, email, role, onboarded, created_at) VALUES (?, 'Dueña', NULL, 'owner', 1, ?)").run(userId, t0);
        db.prepare("INSERT INTO conversations (id, user_id, title, transcript, history, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(...(conv as [string, string, Buffer, Buffer, Buffer]), t0, t0);
        for (const r of fileRows) db.prepare("INSERT INTO files (id, user_id, name, media_type, kind, size, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(...(r as [string, string, Buffer, string, string, number, string]), t0);
      } finally {
        db.close();
      }
    } else {
      schema = newSchema();
      const pool = rawPool(schema);
      try {
        expect((await migratePostgres(pool, schema, v2)).version).toBe(2);
        await pool.query("INSERT INTO users (id, name, role, onboarded, created_at) VALUES ($1, 'Dueña', 'owner', true, $2)", [userId, new Date(t0)]);
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          await c.query("SELECT set_config('linky.user_id', $1, true)", [userId]);
          await c.query("INSERT INTO conversations (id, user_id, title, transcript, history, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)", [...conv, new Date(t0)]);
          for (const r of fileRows) await c.query("INSERT INTO files (id, user_id, name, media_type, kind, size, sha256, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [...r, new Date(t0)]);
          await c.query("COMMIT");
        } finally {
          c.release();
        }
      } finally {
        await pool.end();
      }
    }
    // Disco del formato anterior: files/<persona>/<id>.bin con AAD file:<id>.
    const oldDir = path.join(dir, "files", userId);
    mkdirSync(oldDir, { recursive: true });
    for (const f of [legacy.shown, legacy.onlyHistory, legacy.unused]) writeFileSync(path.join(oldDir, `${f.id}.bin`), keys.seal(userId, "files", `file:${f.id}`, f.bytes));
    writeFileSync(path.join(oldDir, `${legacy.foreignKey.id}.bin`), otherKey.seal(userId, "files", `file:${legacy.foreignKey.id}`, legacy.foreignKey.bytes));
    const leftover = path.join(oldDir, `${randomUUID()}.bin`); // archivo viejo sin registro
    writeFileSync(leftover, "x");

    const t = await openTestStore(backend, { dir, keys, schema });
    expect(t.store.migration.applied).toContain(3);
    const files = createFiles(dir, keys, t.store, { now: () => Date.now() + 2 * HOUR });
    // Antes de recifrar se lee en el formato anterior.
    expect((await files.read(userId, legacy.shown.id))?.bytes.equals(legacy.shown.bytes)).toBe(true);
    expect(await t.store.legacyFiles(userId)).toHaveLength(5);

    const m = await files.maintain();
    // Recifra los tres legibles (también el que ninguna conversación usa: no se borra como huérfano); el de otra clave y
    // el que no tiene archivo quedan tal cual; el archivo viejo sin registro se borra.
    expect(m).toEqual({ users: 1, upgraded: 3, missing: 1, failed: 1, purged: 0, swept: 1 });
    for (const f of [legacy.shown, legacy.onlyHistory, legacy.unused]) {
      const got = await files.read(userId, f.id);
      expect(got?.bytes.equals(f.bytes)).toBe(true);
      expect(got?.row.blob).toMatch(BLOB);
      expect(await rawFile(t, userId, f.id)).toMatchObject({ sha256: null, digest: got?.row.digest });
    }
    expect((await t.store.conversationFiles(userId, convId)).sort()).toEqual([legacy.shown.id, legacy.onlyHistory.id].sort());
    expect(existsSync(leftover)).toBe(false);
    // Lo que no se pudo abrir sigue intacto, con su registro, para cuando vuelva la clave correcta.
    expect(readdirSync(oldDir)).toEqual([`${legacy.foreignKey.id}.bin`]);
    expect((await t.store.legacyFiles(userId)).map((f) => f.id).sort()).toEqual([legacy.foreignKey.id, legacy.lost.id].sort());

    // Segunda pasada: no repite nada.
    expect(await files.maintain()).toMatchObject({ upgraded: 0, purged: 0, swept: 0 });
    expect(walk(path.join(dir, "files")).filter((p) => !p.startsWith(userId))).toHaveLength(3);

    // Al vencer el plazo (12 meses desde la carga) se borra todo, también lo que no se pudo recifrar.
    const later = createFiles(dir, keys, t.store, { now: () => t0 + 366 * DAY });
    expect(await later.maintain()).toMatchObject({ purged: 5, failed: 1 });
    expect(walk(path.join(dir, "files"))).toEqual([]);
    expect(await t.store.fileUsage(userId)).toEqual({ bytes: 0, files: 0 });
    rmSync(v2, { recursive: true, force: true });
  });
});

describe.each(BACKENDS)("rutas de adjuntos en %s", (backend) => {
  /** La web con sus rutas reales; la persona de cada petición sale de una cabecera de prueba. */
  async function web(env: Record<string, string> = {}) {
    const t = await openTestStore(backend);
    const config = loadConfig({ LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single", ...env });
    const files = createFiles(t.dir, t.keys, t.store, { maxUploadBytes: config.maxUploadBytes, ...config.files });
    const ai: Ai = { status: { configured: false, provider: null, model: null }, model: null, transcriber: null, embedder: null, problem: null };
    const users = new Map<string, UserRow>();
    for (const name of ["A", "B"]) {
      const u = await t.store.createUser(name, null, "usuario");
      users.set(name, u);
    }
    // El mismo servidor endurecido del arranque (límites, manejador de errores); la persona sale de una cabecera.
    const app = await createHttp(config, { logger: false });
    app.addHook("onRequest", async (req) => {
      req.user = users.get(String(req.headers["x-persona"]));
    });
    registerRoutes(app, { config, ai, store: t.store, files, workspaces: createWorkspaces(config, t.keys), memory: createMemory(t.store, null) }, { forget: () => undefined } as unknown as Connectors);
    const upload = (who: string, name: string, body: Buffer) => {
      const boundary = `----linky${randomBytes(8).toString("hex")}`;
      const payload = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        body,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({ method: "POST", url: "/api/files", headers: { "x-persona": who, "content-type": `multipart/form-data; boundary=${boundary}` }, payload });
    };
    return { t, app, config, upload, a: users.get("A")!, b: users.get("B")! };
  }

  it("carga, lectura solo por su dueña, enlace al enviar y borrado con la conversación y con mis datos", async () => {
    const { t, app, upload, a, b } = await web();
    const up = await upload("A", "evidencia.txt", content());
    expect(up.statusCode).toBe(200);
    const { id } = up.json() as { id: string };
    expect((await app.inject({ method: "GET", url: `/api/files/${id}`, headers: { "x-persona": "B" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/files/${id}/preview`, headers: { "x-persona": "B" } })).statusCode).toBe(404);
    const got = await app.inject({ method: "GET", url: `/api/files/${id}`, headers: { "x-persona": "A" } });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(content())).toBe(true);
    // B no puede enviar el adjunto de A.
    const foreign = await app.inject({ method: "POST", url: "/api/chat", headers: { "x-persona": "B" }, payload: { kind: "message", text: "mira", attachmentIds: [id] } });
    expect(foreign.statusCode).toBe(404);

    const sent = await app.inject({ method: "POST", url: "/api/chat", headers: { "x-persona": "A" }, payload: { kind: "message", text: "Te comparto la foto", attachmentIds: [id] } });
    expect(sent.statusCode).toBe(200);
    const conversationId = (sent.body.split("\n").map((l) => (l.startsWith("data: ") ? JSON.parse(l.slice(6)) : null)).find((e) => e?.type === "conversation") as { id: string }).id;
    expect(await t.store.conversationFiles(a.id, conversationId)).toEqual([id]);

    expect((await app.inject({ method: "DELETE", url: `/api/conversations/${conversationId}`, headers: { "x-persona": "A" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/files/${id}`, headers: { "x-persona": "A" } })).statusCode).toBe(404);
    expect(walk(filesDir(t))).toEqual([]);

    const again = (await upload("A", "otra.txt", content("2"))).json() as { id: string };
    await upload("B", "de-b.txt", content("b"));
    await t.store.addMemory({ id: randomUUID(), userId: a.id, kind: "fact", conversationId: null, text: "A usa la etiqueta X", vector: [0.1, 0.2] });
    await t.store.addMemory({ id: randomUUID(), userId: b.id, kind: "fact", conversationId: null, text: "B usa la etiqueta Y", vector: [0.3, 0.4] });
    const del = await app.inject({ method: "DELETE", url: "/api/me/data", headers: { "x-persona": "A" } });
    expect(del.json()).toMatchObject({ ok: true, files: 1, memories: 1 });
    expect(await t.store.memories(a.id)).toEqual([]);
    expect((await t.store.memories(b.id)).map((m) => m.text)).toEqual(["B usa la etiqueta Y"]);
    expect((await app.inject({ method: "GET", url: `/api/files/${again.id}`, headers: { "x-persona": "A" } })).statusCode).toBe(404);
    expect(walk(filesDir(t))).toHaveLength(1); // queda solo el de B
  });

  it("cuota: 413 por espacio y 422 por número de archivos, con el mensaje en español", async () => {
    const { upload } = await web({ LINKY_WEB_FILE_QUOTA_MB: "1", LINKY_WEB_FILE_QUOTA_COUNT: "2" });
    const big = Buffer.from("x".repeat(700 * 1024));
    expect((await upload("A", "uno.txt", big)).statusCode).toBe(200);
    const space = await upload("A", "dos.txt", big);
    expect(space.statusCode).toBe(413);
    expect(space.json().error).toBe(MSG.fileQuotaBytes("700 KB", "1 MB"));
    expect((await upload("A", "tres.txt", content())).statusCode).toBe(200);
    const count = await upload("A", "cuatro.txt", content());
    expect(count.statusCode).toBe(422);
    expect(count.json().error).toBe(MSG.fileQuotaCount(2));
    expect((await upload("B", "de-b.txt", big)).statusCode).toBe(200);
  });

  it("borrar mis datos deja sin nada a la persona (base y espacio de Linky en disco) y a la otra intacta", async () => {
    const { t, app, upload, a, b } = await web();
    const outside = tempDir("linky-fuera-");
    writeFileSync(path.join(outside, "no-tocar.txt"), "de otro");
    // Espacio de cada persona como lo deja el CLI: bóveda, preview, bitácora, adjuntos de reuniones, scratch y un enlace
    // a una carpeta ajena (no se sigue).
    for (const u of [a, b]) {
      const base = path.join(t.dir, "users", u.id);
      mkdirSync(path.join(base, "linky", "evidence", "2026-11-24"), { recursive: true });
      mkdirSync(path.join(base, "scratch", "evidence"), { recursive: true });
      writeFileSync(path.join(base, "linky", "vault.json"), "{}");
      writeFileSync(path.join(base, "linky", "last-preview.json"), "{}");
      writeFileSync(path.join(base, "linky", "ripor-journal.json"), "[]");
      writeFileSync(path.join(base, "linky", "evidence", "2026-11-24", "foto.png"), "png");
      writeFileSync(path.join(base, "scratch", "preview-1.json"), "{}");
      symlinkSync(outside, path.join(base, "linky", "enlace"), "junction");
      await t.store.createConversation(u.id, `de ${u.name}`);
      await t.store.addMemory({ id: randomUUID(), userId: u.id, kind: "fact", conversationId: null, text: `recuerdo de ${u.name}`, vector: [0.1] });
      expect((await upload(u.name, "nota.txt", content(u.name))).statusCode).toBe(200);
    }
    const before = walk(path.join(t.dir, "users", b.id));
    const del = await app.inject({ method: "DELETE", url: "/api/me/data", headers: { "x-persona": "A" } });
    expect(del.json()).toEqual({ ok: true, conversations: 1, memories: 1, files: 1, space: "space" });
    expect(existsSync(path.join(t.dir, "users", a.id))).toBe(false);
    expect(await t.store.listConversations(a.id)).toEqual([]);
    expect(await t.store.memories(a.id)).toEqual([]);
    expect(await t.store.fileUsage(a.id)).toEqual({ bytes: 0, files: 0 });
    // B y la carpeta ajena, intactas.
    expect(walk(path.join(t.dir, "users", b.id))).toEqual(before);
    expect(readFileSync(path.join(outside, "no-tocar.txt"), "utf8")).toBe("de otro");
    expect((await t.store.listConversations(b.id)).map((c) => c.title)).toEqual(["de B"]);
    expect(await t.store.memories(b.id)).toHaveLength(1);
    expect((await t.store.fileUsage(b.id)).files).toBe(1);
  });

  it("con escrituras inciertas sin conciliar (Ripor, Azure o Google Chat) o un registro dañado no se borra nada; conciliadas, sí", async () => {
    const { t, app, a } = await web();
    const linky = path.join(t.dir, "users", a.id, "linky");
    mkdirSync(linky, { recursive: true });
    const ripor = (status: string) =>
      writeFileSync(path.join(linky, "ripor-journal.json"), JSON.stringify([{ id: "j1", at: "2026-11-24T15:00:00.000Z", op: "create", dateYmd: "2026-11-24", status }]));
    const azure = (status: string) =>
      writeFileSync(path.join(linky, "idempotency.json"), JSON.stringify({ records: [{ key: "k1", status, action: "create", at: "", updatedAt: "", previewSnapshotHash: "h" }] }));
    const as = (method: "GET" | "DELETE") => app.inject({ method, url: "/api/me/data", headers: { "x-persona": "A" } });
    await t.store.createConversation(a.id, "de A");
    await t.store.addMemory({ id: randomUUID(), userId: a.id, kind: "fact", conversationId: null, text: "recuerdo de A", vector: null });
    const untouched = async () => {
      expect(await t.store.listConversations(a.id)).toHaveLength(1);
      expect(await t.store.memories(a.id)).toHaveLength(1);
      expect(existsSync(path.join(linky, "ripor-journal.json"))).toBe(true);
    };

    ripor("unknown");
    azure("completed");
    expect((await as("GET")).json()).toEqual({ uncertain: 1 });
    const blocked = await as("DELETE");
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toEqual({ error: MSG.deleteUncertain(1), code: "uncertain" });
    await untouched();

    ripor("ok");
    azure("pending");
    expect((await as("DELETE")).statusCode).toBe(409);
    await untouched();

    // Registro de Azure dañado o con otra forma: cuenta como incierto (no se sabe qué quedó pendiente).
    writeFileSync(path.join(linky, "idempotency.json"), "{roto");
    expect((await as("GET")).json()).toEqual({ uncertain: 1 });
    expect((await as("DELETE")).statusCode).toBe(409);
    writeFileSync(path.join(linky, "idempotency.json"), JSON.stringify({ records: "no-es-lista" }));
    expect((await as("GET")).json()).toEqual({ uncertain: 1 });
    // Journal de Ripor dañado: igual.
    azure("reconciled");
    writeFileSync(path.join(linky, "ripor-journal.json"), "{roto");
    expect((await as("GET")).json()).toEqual({ uncertain: 1 });
    ripor("ok");

    // Envío a Google Chat incierto (el núcleo lo marca unknown antes de publicar) y registro de chat dañado.
    const chat = (log: string) => writeFileSync(path.join(linky, "chat-sent.json"), log);
    chat(JSON.stringify([{ snapshotHash: "c1", status: "sent", at: "" }, { snapshotHash: "c2", status: "unknown", at: "" }]));
    expect((await as("GET")).json()).toEqual({ uncertain: 1 });
    expect((await as("DELETE")).statusCode).toBe(409);
    await untouched();
    chat("{roto");
    expect((await as("GET")).json()).toEqual({ uncertain: 1 });
    // chat reconcile lo marcó "not_sent" (no estaba publicado): ya no es incierto.
    chat(JSON.stringify([{ snapshotHash: "c1", status: "sent", at: "" }, { snapshotHash: "c2", status: "not_sent", at: "" }]));

    // Conciliadas (ripor reconcile, azure task reconcile, chat reconcile): se borra todo.
    expect((await as("GET")).json()).toEqual({ uncertain: 0 });
    expect((await as("DELETE")).json()).toMatchObject({ ok: true, conversations: 1, memories: 1, space: "space" });
    expect(existsSync(path.join(t.dir, "users", a.id))).toBe(false);
    expect((await t.store.auditEntries(50)).map((e) => e.action)).toEqual(expect.arrayContaining(["data.delete.blocked", "data.deleted"]));
  });

  it("la dueña en modo single conserva su ~/.linky y sus credenciales: se borra solo lo que guarda la web", async () => {
    const { t, config } = await web();
    const owner = await t.store.createUser("Dueña", null, "owner");
    const linky = tempDir("linky-duena-");
    writeFileSync(path.join(linky, "vault.json"), "{}");
    const previous = process.env.LINKY_DATA_DIR;
    process.env.LINKY_DATA_DIR = linky;
    try {
      const workspaces = createWorkspaces(config, t.keys);
      const ws = workspaces.forUser(owner);
      expect(ws.linkyDir).toBe(path.resolve(linky));
      mkdirSync(path.join(ws.scratchDir, "evidence"), { recursive: true });
      writeFileSync(path.join(ws.scratchDir, "preview-1.json"), "{}");
      expect(await workspaces.wipe(owner)).toBe("scratch");
      expect(existsSync(ws.scratchDir)).toBe(false);
      expect(readFileSync(path.join(linky, "vault.json"), "utf8")).toBe("{}");
    } finally {
      if (previous === undefined) delete process.env.LINKY_DATA_DIR;
      else process.env.LINKY_DATA_DIR = previous;
    }
  });

  it("un error interno al guardar responde 500 con el mensaje genérico, sin rutas ni textos del sistema", async () => {
    const { t, upload } = await web();
    t.store.addFile = async () => {
      throw new Error("EACCES: permission denied, open 'C:\\datos\\linky-web\\files\\abc'");
    };
    const r = await upload("A", "nota.txt", content());
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: MSG.internal });
    expect(r.body).not.toMatch(/EACCES|datos|files/);
  });
});

describe("borrado seguro de la carpeta de una persona", () => {
  it("nunca borra fuera de la raíz: ni rutas relativas, ni la raíz, ni el destino de un enlace", async () => {
    const root = tempDir("linky-raiz-");
    const outside = tempDir("linky-fuera-");
    writeFileSync(path.join(outside, "no-tocar.txt"), "x");
    await expect(removeInside(root, "../fuera")).rejects.toThrow(/fuera de la carpeta/);
    await expect(removeInside(root, path.dirname(root))).rejects.toThrow(/fuera de la carpeta/);
    await expect(removeInside(root, ".")).rejects.toThrow(/fuera de la carpeta/);
    expect(await removeInside(root, "no-existe")).toBe(false);
    // La carpeta de la persona es un enlace: se quita el enlace, no su destino.
    symlinkSync(outside, path.join(root, "persona-enlace"), "junction");
    expect(await removeInside(root, "persona-enlace")).toBe(true);
    expect(() => lstatSync(path.join(root, "persona-enlace"))).toThrow();
    expect(existsSync(path.join(outside, "no-tocar.txt"))).toBe(true);
    // Un enlace dentro de la carpeta: se borra la carpeta, el destino queda.
    mkdirSync(path.join(root, "persona", "sub"), { recursive: true });
    writeFileSync(path.join(root, "persona", "sub", "a.txt"), "a");
    symlinkSync(outside, path.join(root, "persona", "sub", "enlace"), "junction");
    expect(await removeInside(root, "persona")).toBe(true);
    expect(existsSync(path.join(root, "persona"))).toBe(false);
    expect(existsSync(path.join(outside, "no-tocar.txt"))).toBe(true);
    // Una carpeta intermedia enlazada que lleva fuera de la raíz: no se borra nada.
    symlinkSync(outside, path.join(root, "intermedia"), "junction");
    await expect(removeInside(root, path.join("intermedia", "no-tocar.txt"))).rejects.toThrow(/fuera de la carpeta/);
    expect(existsSync(path.join(outside, "no-tocar.txt"))).toBe(true);
  });
});

describe("configuración de adjuntos", () => {
  it("cuota, retención y espera de huérfanos por entorno, con los valores documentados por defecto", () => {
    expect(loadConfig({}).files).toEqual({ videoSeconds: 180, audioSeconds: 1800, transcribeSeconds: 600, quota: { maxBytes: 2048 * 1024 * 1024, maxFiles: 5000 }, retentionMs: 365 * DAY, orphanGraceMs: DAY });
    const c = loadConfig({ LINKY_WEB_FILE_QUOTA_MB: "10", LINKY_WEB_FILE_QUOTA_COUNT: "7", LINKY_WEB_FILE_RETENTION_DAYS: "30", LINKY_WEB_FILE_ORPHAN_HOURS: "2" });
    expect(c.files).toEqual({ videoSeconds: 180, audioSeconds: 1800, transcribeSeconds: 600, quota: { maxBytes: 10 * 1024 * 1024, maxFiles: 7 }, retentionMs: 30 * DAY, orphanGraceMs: 2 * HOUR });
    expect(() => loadConfig({ LINKY_WEB_FILE_QUOTA_COUNT: "0" })).toThrow();
  });

  it("la huella HMAC es estable, distinta por persona y por propósito", () => {
    const keys = new KeyRing(randomBytes(32));
    expect(keys.mac("u1", "files-mac", "x")).toBe(keys.mac("u1", "files-mac", "x"));
    expect(keys.mac("u1", "files-mac", "x")).not.toBe(keys.mac("u2", "files-mac", "x"));
    expect(keys.mac("u1", "files-mac", "x")).not.toBe(keys.mac("u1", "files", "x"));
  });
});
