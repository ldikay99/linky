/**
 * Respaldo y restauración lógicos de PostgreSQL, hechos con el mismo rol de la aplicación (sin superusuario ni BYPASSRLS,
 * y sin pg_dump dentro del contenedor de la web):
 * - Respaldo: una sola transacción REPEATABLE READ de solo lectura (foto consistente). Las tablas con Row Level
 *   Security se leen persona por persona, como lo hace la aplicación. Cada tabla sale como JSON exacto
 *   (row_to_json) en un .jsonl.gz: una línea `tabla<TAB>persona|-<TAB>[filas]` por cada tanda de 500 filas.
 * - Restauración: en una base o esquema VACÍO. Aplica las migraciones, carga las filas con json_populate_recordset
 *   (los tipos salen del propio esquema) en orden de llaves foráneas, y ajusta las secuencias.
 * El contenido de las personas ya va cifrado en las columnas: el archivo lo lleva cifrado y ninguna clave.
 * Alternativa de administración: pg_dump con el rol administrador del servidor (ver web/README.md).
 */
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import pg from "pg";
import { latestVersion, loadMigrations } from "../store/migrate.js";
import { connectionOptions, migratePostgres } from "../store/postgres.js";
import { isUuid, type DatabaseConfig } from "../store/types.js";
import { BackupError, type DbInspection } from "./types.js";

type Db = Pick<pg.PoolClient, "query">;
/** owner: columna de la persona dueña de cada fila (solo con Row Level Security). */
type Table = { name: string; rls: boolean; owner?: string };
type Row = Record<string, unknown>;

const BATCH = 500;
const q = pg.escapeIdentifier;

/** Tablas del esquema actual (sin schema_migrations) en un orden donde cada una va después de las que referencia. */
async function tablesOf(db: Db): Promise<Table[]> {
  const t = (
    await db.query(
      "SELECT c.relname AS name, c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname <> 'schema_migrations' ORDER BY c.relname",
    )
  ).rows as Array<{ name: string; rls: boolean }>;
  const fks = (
    await db.query(
      "SELECT cl.relname AS t, rf.relname AS ref FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_class rf ON rf.oid = k.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE k.contype = 'f' AND n.nspname = current_schema()",
    )
  ).rows as Array<{ t: string; ref: string }>;
  // Una fila puede verla más de una persona (una solicitud: quien la pide y quien la recibe). Su dueña es una sola: la de
  // `user_id` o, sin esa columna, la primera que apunta a `users`. Así cada fila se lee exactamente una vez.
  const owners = new Map(
    (
      await db.query(
        "SELECT DISTINCT ON (cl.relname) cl.relname AS t, a.attname AS col FROM pg_class cl JOIN pg_namespace n ON n.oid = cl.relnamespace JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum > 0 AND NOT a.attisdropped " +
          "WHERE n.nspname = current_schema() AND cl.relkind = 'r' AND cl.relrowsecurity AND (a.attname = 'user_id' OR EXISTS (SELECT 1 FROM pg_constraint k JOIN pg_class rf ON rf.oid = k.confrelid WHERE k.contype = 'f' AND k.conrelid = cl.oid AND rf.relname = 'users' AND k.conkey = ARRAY[a.attnum])) " +
          "ORDER BY cl.relname, (a.attname = 'user_id') DESC, a.attnum",
      )
    ).rows.map((r: Row) => [String(r.t), String(r.col)]),
  );
  const deps = new Map(t.map((x) => [x.name, new Set<string>()]));
  for (const f of fks) if (f.t !== f.ref) deps.get(f.t)?.add(f.ref);
  const ordered: Table[] = [];
  const done = new Set<string>();
  while (ordered.length < t.length) {
    const next = t.find((x) => !done.has(x.name) && [...deps.get(x.name)!].every((d) => done.has(d)));
    if (!next) throw new BackupError("Las tablas de la base tienen una dependencia circular que el respaldo no resuelve.");
    done.add(next.name);
    const owner = next.rls ? owners.get(next.name) : undefined;
    if (next.rls && !owner) throw new BackupError(`La tabla ${next.name} es por persona y no dice de quién es cada fila: el respaldo no la sabe leer.`);
    ordered.push({ name: next.name, rls: next.rls, owner });
  }
  return ordered;
}

/** Cada tabla en sus ámbitos de lectura: una vez entera, o una vez por persona si tiene Row Level Security. */
async function* scopes(db: Db, tables: Table[]): AsyncGenerator<{ table: Table; user: string | null }> {
  const users = (await db.query("SELECT id::text AS id FROM users ORDER BY id")).rows.map((r: Row) => String(r.id));
  for (const table of tables) {
    if (!table.rls) yield { table, user: null };
    else for (const user of users) yield { table, user };
  }
}

/** Las filas de un ámbito: todas o, en las tablas por persona, solo las que son suyas. */
const own = (t: Table) => (t.owner ? ` WHERE ${q(t.owner)} = linky_current_user()` : "");

const setUser = (db: Db, user: string | null) => (user ? db.query("SELECT set_config('linky.user_id', $1, true)", [user]) : Promise.resolve());

async function migration(db: Db): Promise<number> {
  return Number((await db.query("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")).rows[0].v);
}

async function withClient<T>(cfg: DatabaseConfig, fn: (c: pg.PoolClient, pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ ...connectionOptions(cfg), max: 2, statement_timeout: 120_000 });
  pool.on("error", () => undefined);
  try {
    const c = await pool.connect();
    try {
      return await fn(c, pool);
    } finally {
      c.release();
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
}

export async function dumpPostgres(cfg: DatabaseConfig, out: string): Promise<DbInspection> {
  return withClient(cfg, async (c) => {
    const gz = createGzip();
    const written = pipeline(gz, createWriteStream(out, { mode: 0o600 }));
    written.catch(() => undefined);
    const put = async (line: string) => {
      if (!gz.write(line)) await once(gz, "drain");
    };
    const filas: Record<string, number> = {};
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const tables = await tablesOf(c);
      const mig = await migration(c);
      await put(`#linky-respaldo\t1\t${mig}\t${tables.map((t) => t.name).join(",")}\n`);
      for (const t of tables) filas[t.name] = 0;
      for await (const { table, user } of scopes(c, tables)) {
        await setUser(c, user);
        await c.query(`DECLARE linky_respaldo NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS j FROM ${q(table.name)} t${own(table)}`);
        for (;;) {
          const rows = (await c.query(`FETCH ${BATCH} FROM linky_respaldo`)).rows as Array<{ j: string }>;
          if (!rows.length) break;
          filas[table.name] += rows.length;
          await put(`${table.name}\t${user ?? "-"}\t[${rows.map((r) => r.j).join(",")}]\n`);
        }
        await c.query("CLOSE linky_respaldo");
      }
      await c.query("COMMIT");
      gz.end();
      await written;
      return { filas, migracion: mig };
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      gz.destroy();
      throw e;
    }
  });
}

/** Filas por tabla de una base ya restaurada. */
async function countRows(db: Db, tables: Table[]): Promise<Record<string, number>> {
  const filas: Record<string, number> = {};
  for (const t of tables) filas[t.name] = 0;
  for await (const { table, user } of scopes(db, tables)) {
    await setUser(db, user);
    filas[table.name] += Number((await db.query(`SELECT count(*) AS n FROM ${q(table.name)}${own(table)}`)).rows[0].n);
  }
  return filas;
}

/** Restaura el archivo en la base/esquema de `cfg`, que debe estar vacío. Devuelve lo que quedó cargado. */
export async function restorePostgres(cfg: DatabaseConfig, file: string, expectedMigration: number): Promise<DbInspection> {
  const latest = latestVersion(loadMigrations("postgres"));
  if (expectedMigration !== latest) {
    throw new BackupError(`El respaldo es del esquema ${expectedMigration} y esta Linky es del ${latest}: restáuralo con la versión de Linky con la que se hizo.`);
  }
  return withClient(cfg, async (c, pool) => {
    await migratePostgres(pool, cfg.schema);
    try {
      await c.query("BEGIN");
      const tables = await tablesOf(c);
      const known = new Set(tables.map((t) => t.name));
      // El destino debe estar vacío: nunca se mezcla con datos existentes (RLS: las tablas por persona cuelgan de users).
      for (const t of tables.filter((x) => !x.rls)) {
        if (Number((await c.query(`SELECT count(*) AS n FROM ${q(t.name)}`)).rows[0].n) > 0) {
          throw new BackupError("La base de destino ya tiene datos: restaura en una base o un esquema vacío.");
        }
      }
      const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
      let header = false;
      for await (const line of lines) {
        if (!line) continue;
        if (!header) {
          const [mark, version, mig] = line.split("\t");
          if (mark !== "#linky-respaldo" || version !== "1" || Number(mig) !== latest) throw new BackupError("El archivo de la base no tiene el formato esperado.");
          header = true;
          continue;
        }
        const [name, user, json] = line.split("\t");
        if (!known.has(name) || !json || (user !== "-" && !isUuid(user))) throw new BackupError("El archivo de la base tiene una línea que no corresponde al esquema.");
        await setUser(c, user === "-" ? null : user);
        await c.query(`INSERT INTO ${q(name)} OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_recordset(null::${q(name)}, $1::json)`, [json]);
      }
      if (!header) throw new BackupError("El archivo de la base está vacío.");
      // Secuencias (ids numéricos como los de auditoría) al máximo cargado, para que lo nuevo no choque con lo restaurado.
      const seqs = (
        await c.query(
          "SELECT table_name AS t, column_name AS col FROM information_schema.columns WHERE table_schema = current_schema() AND (column_default LIKE 'nextval(%' OR is_identity = 'YES')",
        )
      ).rows as Array<{ t: string; col: string }>;
      for (const s of seqs) {
        if (!known.has(s.t)) continue;
        await c.query(`SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${q(s.col)}) FROM ${q(s.t)}), 1), (SELECT MAX(${q(s.col)}) FROM ${q(s.t)}) IS NOT NULL)`, [`${q(s.t)}`, s.col]);
      }
      const filas = await countRows(c, tables);
      await c.query("COMMIT");
      return { filas, migracion: await migration(c) };
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      if (e instanceof BackupError) throw e;
      throw new BackupError("No se pudo cargar la base respaldada en el destino.", { cause: e });
    }
  });
}

/** Prueba de restauración: carga el respaldo en un esquema temporal, lo cuenta y lo borra. */
export async function testRestorePostgres(cfg: DatabaseConfig, file: string, expectedMigration: number, suffix: string): Promise<DbInspection> {
  const schema = `restauracion_${suffix}`;
  try {
    return await restorePostgres({ ...cfg, schema }, file, expectedMigration);
  } finally {
    const { schema: _ignored, ...base } = cfg;
    await withClient(base, (c) => c.query(`DROP SCHEMA IF EXISTS ${q(schema)} CASCADE`)).catch(() => undefined);
  }
}
