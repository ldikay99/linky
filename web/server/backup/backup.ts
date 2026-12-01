/**
 * Respaldo de la web: la base y los adjuntos (y las bóvedas de secretos, ya cifradas) en una carpeta con fecha, con
 * manifiesto (fecha, tamaños, huella SHA-256 de cada archivo, filas por tabla), verificación al terminar, retención
 * y restauración con prueba. Lo cifrado sigue cifrado. La clave maestra NO va en el respaldo: se guarda aparte
 * (web/README.md, "Respaldos y restauración").
 *
 * Una carpeta `respaldo-<fecha>` solo existe si el respaldo terminó y verificó: se arma en `.en-curso-…` y se renombra.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { BackupItem, BackupRows } from "../../shared/protocol.js";
import { SQLITE_FILE } from "../store/sqlite.js";
import { dumpPostgres, restorePostgres, testRestorePostgres } from "./postgres.js";
import { dumpSqlite, inspectSqlite, restoreSqlite } from "./sqlite.js";
import { BackupError, BusyError, reasonOf, type BackupOptions, type DbInspection, type Estado, type Manifest, type ManifestFile, type Target } from "./types.js";

export { BackupError, reasonOf } from "./types.js";
export type { BackupOptions, Estado, Manifest, Target } from "./types.js";

const NAME = /^respaldo-\d{8}T\d{6}Z(-\d+)?$/;
const MANIFEST = "manifiesto.json";
const STATE = "estado.json";
const LOCK = ".bloqueo";
const LOCK_STALE_MS = 2 * 3600_000;
const NOT_INCLUDED = [
  "La clave maestra (LINKY_WEB_MASTER_KEY o su archivo): guárdala aparte; sin ella lo cifrado no se puede abrir.",
  "Las contraseñas de la base y la clave del proveedor de IA (secretos del despliegue).",
  "Perfiles de navegador y archivos temporales de las personas.",
];

const posix = (p: string) => p.split(path.sep).join("/");

/** Copia un archivo calculando su SHA-256 en la misma lectura. */
async function copyHashed(src: string, dest: string): Promise<{ bytes: number; sha256: string }> {
  await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
  const hash = createHash("sha256");
  let bytes = 0;
  await pipeline(
    createReadStream(src),
    new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        bytes += chunk.length;
        cb(null, chunk);
      },
    }),
    createWriteStream(dest, { mode: 0o600 }),
  );
  return { bytes, sha256: hash.digest("hex") };
}

async function hashFile(file: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** Archivos de una carpeta (rutas relativas), sin los temporales de escritura de los adjuntos. */
async function walk(root: string, rel = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? [] : Promise.reject(e)));
  const out: string[] = [];
  for (const e of entries) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...(await walk(root, r)));
    else if (e.isFile() && !e.name.startsWith(".tmp-")) out.push(r);
  }
  return out;
}

/** Carpetas de las bóvedas cifradas: users/<id>/linky/secrets/vault.json (modo multi). */
async function vaults(dataDir: string): Promise<Array<{ src: string; rel: string }>> {
  const users = path.join(dataDir, "users");
  const ids = await readdir(users).catch(() => [] as string[]);
  const found: Array<{ src: string; rel: string }> = [];
  for (const id of ids) {
    const src = path.join(users, id, "linky", "secrets", "vault.json");
    if (await stat(src).then((s) => s.isFile(), () => false)) found.push({ src, rel: posix(path.join(id, "vault.json")) });
  }
  return found;
}

/** Ruta del manifiesto dentro de la carpeta del respaldo, sin salir de ella (un manifiesto manipulado no escribe fuera). */
function inside(root: string, rel: string): string {
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) throw new BackupError("El manifiesto tiene una ruta que no corresponde.");
  const full = path.resolve(root, rel);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new BackupError("El manifiesto tiene una ruta que no corresponde.");
  return full;
}

export async function readManifest(dir: string): Promise<Manifest> {
  let m: Manifest;
  try {
    m = JSON.parse(await readFile(path.join(dir, MANIFEST), "utf8")) as Manifest;
  } catch {
    throw new BackupError("El respaldo no tiene un manifiesto legible.");
  }
  if (m?.formato !== 1 || !Array.isArray(m.archivos) || !m.base?.archivo || typeof m.filas !== "object") throw new BackupError("El manifiesto del respaldo no tiene el formato esperado.");
  return m;
}

/** Revisa cada archivo contra el manifiesto (existe, tamaño, SHA-256). Devuelve los problemas; vacío = íntegro. */
export async function verifyFiles(dir: string, m: Manifest): Promise<string[]> {
  const problems: string[] = [];
  for (const f of m.archivos) {
    let full: string;
    try {
      full = inside(dir, f.grupo === "base" ? f.ruta : `${f.grupo}/${f.ruta}`);
    } catch (e) {
      problems.push((e as Error).message);
      continue;
    }
    const h = await hashFile(full).catch(() => null);
    if (!h) problems.push(`Falta un archivo del respaldo (${f.grupo}).`);
    else if (h.bytes !== f.bytes || h.sha256 !== f.sha256) problems.push(`Un archivo del respaldo no coincide con su huella (${f.grupo}).`);
  }
  return problems;
}

const sumRows = (filas: Record<string, number>) => Object.values(filas).reduce((a, b) => a + b, 0);

/** Filas clave para mostrar. */
export function keyRows(filas: Record<string, number>): BackupRows {
  return { usuarios: filas.users ?? 0, conversaciones: filas.conversations ?? 0, memorias: filas.memories ?? 0, adjuntos: filas.files ?? 0, total: sumRows(filas) };
}

function sameRows(a: Record<string, number>, b: Record<string, number>): string[] {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names].filter((n) => (a[n] ?? 0) !== (b[n] ?? 0)).sort();
}

const dbFile = (target: Target) => (target.kind === "sqlite" ? "base.sqlite" : "base.jsonl.gz");

// ---------------------------------------------------------------- estado y bloqueo

export async function readEstado(dir: string): Promise<Estado> {
  try {
    return JSON.parse(await readFile(path.join(dir, STATE), "utf8")) as Estado;
  } catch {
    return {};
  }
}

export async function writeEstado(dir: string, patch: Partial<Estado>): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const next = { ...(await readEstado(dir)), ...patch };
  const tmp = path.join(dir, `.estado-${randomBytes(6).toString("hex")}`);
  await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  await rename(tmp, path.join(dir, STATE));
}

async function lock(dir: string, now: number): Promise<() => Promise<void>> {
  const file = path.join(dir, LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const h = await open(file, "wx", 0o600);
      await h.writeFile(JSON.stringify({ pid: process.pid, at: now }));
      await h.close();
      return () => rm(file, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const held = await stat(file).catch(() => null);
      if (held && now - held.mtimeMs < LOCK_STALE_MS) throw new BusyError("Ya hay un respaldo en curso.");
      await rm(file, { force: true });
    }
  }
  throw new BusyError("Ya hay un respaldo en curso.");
}

// ---------------------------------------------------------------- listado

export async function listBackups(dir: string): Promise<Array<{ nombre: string; manifest: Manifest; at: number; bytes: number }>> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => NAME.test(n));
  const out: Array<{ nombre: string; manifest: Manifest; at: number; bytes: number }> = [];
  for (const nombre of names) {
    const manifest = await readManifest(path.join(dir, nombre)).catch(() => null);
    if (!manifest) continue;
    out.push({ nombre, manifest, at: Date.parse(manifest.creadoEn), bytes: manifest.archivos.reduce((a, f) => a + f.bytes, 0) });
  }
  return out.sort((a, b) => b.at - a.at || b.nombre.localeCompare(a.nombre));
}

export async function backupItems(dir: string): Promise<BackupItem[]> {
  return (await listBackups(dir)).map((b) => ({
    nombre: b.nombre,
    at: b.at,
    bytes: b.bytes,
    archivosAdjuntos: b.manifest.adjuntos.archivos,
    motor: b.manifest.motor,
    filas: keyRows(b.manifest.filas),
  }));
}

/** Deja los `retain` respaldos más nuevos y borra el resto, más los restos de respaldos que no terminaron. */
export async function applyRetention(dir: string, retain: number, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  const all = await listBackups(dir);
  for (const b of all.slice(retain)) {
    await rm(path.join(dir, b.nombre), { recursive: true, force: true });
    removed.push(b.nombre);
  }
  for (const n of await readdir(dir).catch(() => [] as string[])) {
    if (!n.startsWith(".en-curso-")) continue;
    const s = await stat(path.join(dir, n)).catch(() => null);
    if (s && now - s.mtimeMs > LOCK_STALE_MS) await rm(path.join(dir, n), { recursive: true, force: true });
  }
  return removed;
}

// ---------------------------------------------------------------- respaldo

export async function createBackup(target: Target, opts: BackupOptions): Promise<{ nombre: string; manifest: Manifest; retirados: string[] }> {
  const now = opts.now ?? Date.now;
  const started = now();
  await mkdir(opts.dir, { recursive: true, mode: 0o700 });
  const unlock = await lock(opts.dir, started);
  let work: string | null = null;
  try {
    const stamp = new Date(started).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    let nombre = `respaldo-${stamp}`;
    for (let n = 2; await stat(path.join(opts.dir, nombre)).then(() => true, () => false); n++) nombre = `respaldo-${stamp}-${n}`;
    work = path.join(opts.dir, `.en-curso-${nombre}`);
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true, mode: 0o700 });

    // Base
    const archivo = dbFile(target);
    const dbPath = path.join(work, archivo);
    const inspected: DbInspection =
      target.kind === "sqlite"
        ? (dumpSqlite(target.dataDir, dbPath), inspectSqlite(dbPath))
        : await dumpPostgres(target.database, dbPath);
    const archivos: ManifestFile[] = [];
    const dbHash = await hashFile(dbPath);
    archivos.push({ grupo: "base", ruta: archivo, ...dbHash });

    // Adjuntos (archivos cifrados de files/) y bóvedas cifradas
    for (const rel of (await walk(path.join(target.dataDir, "files"))).sort()) {
      archivos.push({ grupo: "adjuntos", ruta: posix(rel), ...(await copyHashed(path.join(target.dataDir, "files", rel), path.join(work, "adjuntos", rel))) });
    }
    for (const v of (await vaults(target.dataDir)).sort((a, b) => a.rel.localeCompare(b.rel))) {
      archivos.push({ grupo: "boveda", ruta: v.rel, ...(await copyHashed(v.src, path.join(work, "boveda", v.rel))) });
    }

    const attachments = archivos.filter((f) => f.grupo === "adjuntos");
    const manifest: Manifest = {
      formato: 1,
      creadoEn: new Date(started).toISOString(),
      duracionMs: 0,
      motor: target.kind,
      migracion: inspected.migracion,
      filas: inspected.filas,
      base: { archivo, bytes: dbHash.bytes, sha256: dbHash.sha256 },
      adjuntos: { archivos: attachments.length, bytes: attachments.reduce((a, f) => a + f.bytes, 0) },
      boveda: { archivos: archivos.filter((f) => f.grupo === "boveda").length },
      archivos,
      noIncluye: NOT_INCLUDED,
    };
    manifest.duracionMs = now() - started;
    await writeFile(path.join(work, MANIFEST), JSON.stringify(manifest, null, 2), { mode: 0o600 });

    // Verificación al terminar: huellas de todo lo copiado y, de la base, integridad y filas contra el manifiesto.
    const problems = await verifyFiles(work, manifest);
    if (target.kind === "sqlite") {
      const again = inspectSqlite(dbPath);
      const diff = sameRows(again.filas, manifest.filas);
      if (diff.length) problems.push("Las filas de la copia no coinciden con las que se contaron al copiarla.");
    }
    if (problems.length) throw new BackupError(`El respaldo no pasó la verificación: ${problems[0]}`);

    await rename(work, path.join(opts.dir, nombre));
    work = null;
    const retirados = await applyRetention(opts.dir, opts.retain, now());
    return { nombre, manifest, retirados };
  } finally {
    if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined);
    await unlock().catch(() => undefined);
  }
}

// ---------------------------------------------------------------- restauración

async function loadDb(target: Target, dir: string, m: Manifest, into: { dataDir?: string; testId?: string }): Promise<DbInspection> {
  const file = inside(dir, m.base.archivo);
  if (m.motor !== target.kind) throw new BackupError(`El respaldo es de ${m.motor} y este servidor usa ${target.kind}.`);
  if (target.kind === "sqlite") {
    const tmp = into.dataDir ?? (await mkdtemp(path.join(tmpdir(), "linky-prueba-")));
    try {
      restoreSqlite(file, tmp);
      return inspectSqlite(path.join(tmp, SQLITE_FILE));
    } finally {
      if (!into.dataDir) await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return into.testId ? testRestorePostgres(target.database, file, m.migracion, into.testId) : restorePostgres(target.database, file, m.migracion);
}

function checkRows(m: Manifest, got: DbInspection) {
  if (got.migracion !== m.migracion) throw new BackupError("La base restaurada no tiene la versión de esquema del respaldo.");
  const diff = sameRows(got.filas, m.filas);
  if (diff.length) throw new BackupError(`La base restaurada no tiene las mismas filas que el respaldo (${diff.join(", ")}).`);
}

/** Resuelve la carpeta de un respaldo: su nombre dentro de `dir` o una ruta a la carpeta. */
export function resolveBackup(dir: string, from: string): string {
  return path.resolve(NAME.test(from) ? path.join(dir, from) : from);
}

/**
 * Prueba de restauración: verifica las huellas, restaura la base en un lugar temporal (carpeta o esquema propio),
 * la abre y cuenta las filas contra el manifiesto. No toca la base en uso.
 */
export async function testRestore(target: Target, backupDir: string, now: () => number = Date.now) {
  const started = now();
  const m = await readManifest(backupDir);
  const problems = await verifyFiles(backupDir, m);
  if (problems.length) throw new BackupError(`El respaldo está dañado: ${problems[0]}`);
  const got = await loadDb(target, backupDir, m, { testId: randomBytes(5).toString("hex") });
  checkRows(m, got);
  return { filas: keyRows(got.filas), duracionMs: now() - started };
}

/** Restaura el respaldo en `destDir` (adjuntos y bóvedas) y en la base indicada; todo se verifica. */
export async function restoreBackup(target: Target, backupDir: string, destDir: string) {
  const m = await readManifest(backupDir);
  const problems = await verifyFiles(backupDir, m);
  if (problems.length) throw new BackupError(`El respaldo está dañado: ${problems[0]}`);
  const files = m.archivos.filter((f) => f.grupo !== "base");
  for (const f of files) {
    // Nunca sobre un archivo existente del destino.
    if (await stat(inside(destDir, restoredPath(f))).then(() => true, () => false)) throw new BackupError("El destino ya tiene adjuntos o bóvedas: elige una carpeta vacía.");
  }
  const got = await loadDb(target, backupDir, m, { dataDir: destDir });
  checkRows(m, got);
  for (const f of files) {
    const copied = await copyHashed(inside(backupDir, `${f.grupo}/${f.ruta}`), inside(destDir, restoredPath(f)));
    if (copied.sha256 !== f.sha256) throw new BackupError("Un archivo restaurado no coincide con su huella.");
  }
  return { filas: keyRows(got.filas), adjuntos: m.adjuntos.archivos, boveda: m.boveda.archivos };
}

/** Dónde queda cada archivo respaldado en un directorio de datos. */
function restoredPath(f: ManifestFile): string {
  if (f.grupo === "adjuntos") return `files/${f.ruta}`;
  const [id, name] = f.ruta.split("/");
  return `users/${id}/linky/secrets/${name}`;
}

// ---------------------------------------------------------------- ciclo completo

export type CycleResult = {
  respaldo: { ok: true; nombre: string; bytes: number; duracionMs: number; retirados: string[] } | { ok: false; error: string };
  prueba: { ok: true; nombre: string; filas: BackupRows; duracionMs: number } | { ok: false; error: string } | null;
};

/** Respaldo + prueba de restauración del respaldo nuevo, dejando el resultado de cada uno en estado.json. */
export async function runCycle(target: Target, opts: BackupOptions, log?: (e: unknown, what: string) => void): Promise<CycleResult> {
  const now = opts.now ?? Date.now;
  const t0 = now();
  let made: Awaited<ReturnType<typeof createBackup>>;
  try {
    made = await createBackup(target, opts);
  } catch (e) {
    const error = reasonOf(e);
    // Otro respaldo en curso (otro proceso): no es una falla, no se registra.
    if (e instanceof BusyError) return { respaldo: { ok: false, error }, prueba: null };
    log?.(e, "el respaldo");
    await writeEstado(opts.dir, { ultimoRespaldo: { at: t0, ok: false, nombre: null, bytes: null, duracionMs: now() - t0, error } }).catch(() => undefined);
    return { respaldo: { ok: false, error }, prueba: null };
  }
  const bytes = made.manifest.archivos.reduce((a, f) => a + f.bytes, 0);
  await writeEstado(opts.dir, { ultimoRespaldo: { at: t0, ok: true, nombre: made.nombre, bytes, duracionMs: made.manifest.duracionMs, error: null } }).catch(() => undefined);
  const respaldo = { ok: true as const, nombre: made.nombre, bytes, duracionMs: made.manifest.duracionMs, retirados: made.retirados };
  return { respaldo, prueba: await runTest(target, opts, made.nombre, log) };
}

/** Prueba de restauración de un respaldo (el más reciente si no se indica) y su registro en estado.json. */
export async function runTest(target: Target, opts: BackupOptions, nombre?: string, log?: (e: unknown, what: string) => void): Promise<NonNullable<CycleResult["prueba"]>> {
  const now = opts.now ?? Date.now;
  const t0 = now();
  let name = nombre ?? null;
  try {
    name ??= (await listBackups(opts.dir))[0]?.nombre ?? null;
    if (!name) throw new BackupError("No hay respaldos para probar.");
    const r = await testRestore(target, path.join(opts.dir, name), now);
    await writeEstado(opts.dir, { ultimaPrueba: { at: t0, ok: true, nombre: name, filas: r.filas, duracionMs: r.duracionMs, error: null } });
    return { ok: true, nombre: name, filas: r.filas, duracionMs: r.duracionMs };
  } catch (e) {
    log?.(e, "la prueba de restauración");
    const error = reasonOf(e);
    await writeEstado(opts.dir, { ultimaPrueba: { at: t0, ok: false, nombre: name, filas: null, duracionMs: now() - t0, error } }).catch(() => undefined);
    return { ok: false, error };
  }
}
