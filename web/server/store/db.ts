/**
 * Persistencia de la web detrás de la interfaz Store (ver types.ts).
 * - Sin DATABASE_URL: SQLite en el directorio de datos (equipo de una persona, sin servicios extra).
 * - Con DATABASE_URL: PostgreSQL (servidor del área), con Row Level Security por persona.
 * En los dos, el esquema sale de migraciones versionadas aplicadas al arrancar y el contenido va cifrado por persona.
 */
import path from "node:path";
import type { KeyRing, MasterKey } from "../security/crypto.js";
import { checkMasterKey, type KeyCheck } from "./keyCheck.js";
import type { MigrationResult } from "./migrate.js";
import type { DatabaseConfig, MemoryReindex, Store } from "./types.js";

export type * from "./types.js";
export { MEMORY_SEARCH_MAX } from "./types.js";

export type OpenedStore = Store & { migration: MigrationResult; warnings: string[]; reindexed: MemoryReindex; keyCheck: KeyCheck | null };

/**
 * Abre el almacén, aplica las migraciones e indexa la memoria que aún no tiene índice (idempotente). Con `master`
 * (el arranque y las herramientas de la web), antes comprueba que la clave es la de la base: si no, no abre (ver keyCheck.ts).
 */
export async function openStore(dataDir: string, keys: KeyRing, database?: DatabaseConfig | null, master?: MasterKey): Promise<OpenedStore> {
  let store: Store & { migration: MigrationResult; warnings: string[] };
  let where = "PostgreSQL";
  if (database) {
    const { openPostgresStore } = await import("./postgres.js");
    store = await openPostgresStore(database, keys);
  } else {
    const { openSqliteStore, SQLITE_FILE } = await import("./sqlite.js");
    store = { ...openSqliteStore(dataDir, keys), warnings: [] };
    where = path.join(dataDir, SQLITE_FILE);
  }
  try {
    const keyCheck = master ? await checkMasterKey(store, keys, master, { dataDir, where }) : null;
    return Object.assign(store, { keyCheck, reindexed: await store.reindexMemories() });
  } catch (e) {
    await store.close().catch(() => undefined);
    throw e;
  }
}
