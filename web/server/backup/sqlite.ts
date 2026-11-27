/**
 * Respaldo y restauración de la base SQLite: copia consistente con VACUUM INTO (corre aunque la web esté escribiendo:
 * la copia es una foto única, sin WAL) y revisión de la copia (integrity_check y filas por tabla).
 * El contenido ya va cifrado por persona dentro de la base: la copia lo conserva cifrado y no lleva ninguna clave.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SQLITE_FILE } from "../store/sqlite.js";
import { BackupError, type DbInspection } from "./types.js";

type Row = Record<string, unknown>;

export function dumpSqlite(dataDir: string, out: string): void {
  const src = path.join(dataDir, SQLITE_FILE);
  if (!existsSync(src)) throw new BackupError("No hay base SQLite en el directorio de datos.");
  const db = new DatabaseSync(src);
  try {
    db.exec("PRAGMA busy_timeout = 15000");
    db.prepare("VACUUM INTO ?").run(out);
  } finally {
    db.close();
  }
}

/** Abre la copia en solo lectura: integridad, versión del esquema y filas de cada tabla. */
export function inspectSqlite(file: string): DbInspection {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    throw new BackupError("La copia de la base no se puede abrir.");
  }
  try {
    const check = (db.prepare("PRAGMA integrity_check").all() as Row[]).map((r) => String(r.integrity_check));
    if (check.length !== 1 || check[0] !== "ok") throw new BackupError("La copia de la base no pasa la revisión de integridad.");
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name").all() as Row[]).map((r) => String(r.name));
    const filas: Record<string, number> = {};
    for (const t of tables) filas[t] = Number((db.prepare(`SELECT COUNT(*) AS n FROM "${t.replaceAll('"', '""')}"`).get() as Row).n);
    const migracion = Number((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as Row).v ?? 0);
    return { filas, migracion };
  } catch (e) {
    if (e instanceof BackupError) throw e;
    throw new BackupError("La copia de la base está dañada o no tiene el esquema de Linky.");
  } finally {
    db.close();
  }
}

/** Copia la base respaldada a `destDir` (que no debe tener ya una base). */
export function restoreSqlite(file: string, destDir: string): string {
  const dest = path.join(destDir, SQLITE_FILE);
  if (existsSync(dest)) throw new BackupError("El destino ya tiene una base de Linky: elige una carpeta vacía.");
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  copyFileSync(file, dest);
  return dest;
}
