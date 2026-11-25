/**
 * Persistencia de la web detrás de la interfaz Store (ver types.ts).
 * - Sin DATABASE_URL: SQLite en el directorio de datos (equipo de una persona, sin servicios extra).
 * - Con DATABASE_URL: PostgreSQL (servidor del área), con Row Level Security por persona.
 * En los dos, el esquema sale de migraciones versionadas aplicadas al arrancar y el contenido va cifrado por persona.
 */
import type { KeyRing } from "../security/crypto.js";
import type { MigrationResult } from "./migrate.js";
import type { DatabaseConfig, MemoryReindex, Store } from "./types.js";

export type * from "./types.js";
export { MEMORY_SEARCH_MAX } from "./types.js";

export type OpenedStore = Store & { migration: MigrationResult; warnings: string[]; reindexed: MemoryReindex };

/** Abre el almacén, aplica las migraciones e indexa la memoria que aún no tiene índice (idempotente). */
export async function openStore(dataDir: string, keys: KeyRing, database?: DatabaseConfig | null): Promise<OpenedStore> {
  let store: Store & { migration: MigrationResult; warnings: string[] };
  if (database) {
    const { openPostgresStore } = await import("./postgres.js");
    store = await openPostgresStore(database, keys);
  } else {
    const { openSqliteStore } = await import("./sqlite.js");
    store = { ...openSqliteStore(dataDir, keys), warnings: [] };
  }
  try {
    return Object.assign(store, { reindexed: await store.reindexMemories() });
  } catch (e) {
    await store.close().catch(() => undefined);
    throw e;
  }
}
