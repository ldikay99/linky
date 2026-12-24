/**
 * Almacenamiento en PostgreSQL (node-postgres): el del servidor del área. Mismo contrato y mismo cifrado que SQLite.
 * - Todo lo de la persona pasa por `asUser`: una transacción con la persona fijada (`linky.user_id`), así las
 *   políticas de Row Level Security de la base filtran aunque una consulta olvidara su `WHERE user_id`.
 * - Conexión fuera de loopback solo con TLS y verificación completa del certificado (verify-full).
 * - El esquema sale de las migraciones de migrations/postgres, aplicadas al arrancar con un candado de la base
 *   (dos instancias que arrancan a la vez no migran dos veces).
 */
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import pg from "pg";
import type { KeyRing } from "../security/crypto.js";
import { latestVersion, loadMigrations, pending, type Applied, type MigrationResult } from "./migrate.js";
import { BM25 } from "../memory/terms.js";
import { memoryIndex, queryTerms, sealer, type MemoryIndex } from "./sealed.js";
import { accessStore } from "./access.js";
import { readable, readableOne } from "./unreadable.js";
import { keyStore } from "./keyCheck.js";
import { postgresAiStore } from "./ai.js";
import { workStore, type Run } from "./work.js";
import { puenteStore } from "./puente.js";
import {
  huGrantsOf,
  MEMORY_SEARCH_MAX,
  THROTTLE_KEEP_MS,
  accountKeys,
  DEFAULT_REMINDER_HOUR,
  isUuid,
  type DatabaseConfig,
  type FileRow,
  type FileDoc,
  type FileUsage,
  type MemoryCandidate,
  type MemoryKind,
  type MemoryRow,
  type ReminderPrefs,
  type ReminderReason,
  type ReminderRow,
  type RequestRow,
  type Role,
  type SecretAccessRow,
  type Store,
  type StoredHistory,
  type UserRow,
} from "./types.js";

type Row = Record<string, unknown>;
const auditRow = (r: Row) => ({ id: Number(r.id), userId: r.user_id ? String(r.user_id) : null, action: String(r.action), detail: r.detail === null ? null : String(r.detail), at: (r.at as Date).getTime() });
type Db = Pick<pg.PoolClient, "query">;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
/** Errores de "todavía no está lista" (arranque del contenedor): se reintenta un rato antes de rendirse. */
const NOT_READY = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "57P03"]);
/** Filas de memoria que se indexan por transacción al arrancar. */
const REINDEX_BATCH = 200;

/**
 * Opciones de conexión a partir de la URL, con las reglas de transporte de docs/DATOS-SENSIBLES.md.
 * Se arman a mano (sin `connectionString`) para que ni `sslmode` en la URL ni variables PG* del entorno las debiliten.
 */
export function connectionOptions(cfg: DatabaseConfig): pg.PoolConfig {
  let u: URL;
  try {
    u = new URL(cfg.url);
  } catch {
    throw new Error("DATABASE_URL no es una URL válida (formato postgres://usuario@servidor:5432/base).");
  }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("DATABASE_URL debe empezar por postgres:// o postgresql://.");
  const socket = u.searchParams.get("host");
  const host = socket || decodeURIComponent(u.hostname).replace(/^\[|\]$/g, "");
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!host || !database) throw new Error("DATABASE_URL debe indicar el servidor y la base (postgres://usuario@servidor:5432/base).");
  const local = Boolean(socket?.startsWith("/")) || LOOPBACK.has(host);
  const mode = (u.searchParams.get("sslmode") ?? (local ? "disable" : "verify-full")).toLowerCase();
  if (mode !== "disable" && mode !== "verify-full") {
    throw new Error(`sslmode=${mode} no verifica el certificado y el nombre del servidor: usa verify-full (o disable en loopback).`);
  }
  if (mode === "disable" && !local && !cfg.allowPlaintext) {
    throw new Error("Fuera de loopback la conexión a PostgreSQL exige TLS con verificación del certificado (sslmode=verify-full).");
  }
  if (cfg.schema && !SCHEMA.test(cfg.schema)) throw new Error("Nombre de esquema inválido.");
  return {
    host,
    port: u.port ? Number(u.port) : 5432,
    database,
    user: decodeURIComponent(u.username) || undefined,
    password: cfg.password ?? (u.password ? decodeURIComponent(u.password) : undefined),
    // verify-full: cadena de confianza (rejectUnauthorized) y nombre del servidor (servername, o host si es una IP).
    ssl: mode === "verify-full" ? { rejectUnauthorized: true, ca: cfg.ca, ...(isIP(host) ? { host } : { servername: host }) } : false,
    application_name: "linky-web",
    options: cfg.schema ? `-c search_path=${cfg.schema}` : undefined,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForDatabase(pool: pg.Pool, maxMs: number) {
  const until = Date.now() + maxMs;
  for (;;) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (e) {
      const code = (e as { code?: string }).code ?? "";
      if (!NOT_READY.has(code) || Date.now() > until) throw new Error(`No se pudo conectar a PostgreSQL: ${(e as Error).message}`);
      await sleep(1_000);
    }
  }
}

/** Aplica las migraciones pendientes, cada una en su transacción, con un candado por esquema. */
export async function migratePostgres(pool: pg.Pool, schema?: string, dir?: string): Promise<MigrationResult> {
  const migrations = loadMigrations("postgres", dir);
  const c = await pool.connect();
  try {
    // El candado va primero (y por nombre de esquema): crear el esquema tampoco es seguro con dos instancias a la vez.
    const lock = `linky-web/migraciones/${schema ?? "predeterminado"}`;
    await c.query("SELECT pg_advisory_lock(hashtext($1))", [lock]);
    try {
      if (schema) await c.query(`CREATE SCHEMA IF NOT EXISTS ${pg.escapeIdentifier(schema)}`);
      await c.query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
      );
      const applied = (await c.query("SELECT version, name, checksum FROM schema_migrations ORDER BY version")).rows.map(
        (r: Row): Applied => ({ version: Number(r.version), name: String(r.name), checksum: String(r.checksum) }),
      );
      const todo = pending(migrations, applied);
      for (const m of todo) {
        await c.query("BEGIN");
        try {
          await c.query(m.sql);
          await c.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [m.version, m.name, m.checksum]);
          await c.query("COMMIT");
        } catch (e) {
          await c.query("ROLLBACK");
          throw new Error(`No se pudo aplicar la migración ${m.version} (${m.name}): ${(e as Error).message}`);
        }
      }
      return { applied: todo.map((m) => m.version), version: latestVersion(migrations), existing: false };
    } finally {
      await c.query("SELECT pg_advisory_unlock(hashtext($1))", [lock]);
    }
  } finally {
    c.release();
  }
}

/** Avisos de configuración que no impiden arrancar pero debilitan el aislamiento. */
async function roleWarnings(pool: pg.Pool): Promise<string[]> {
  const r = (await pool.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")).rows[0] as Row | undefined;
  if (r && (r.rolsuper || r.rolbypassrls)) {
    return ["La web se conecta a PostgreSQL con un rol superusuario o con BYPASSRLS: el aislamiento por persona (RLS) no aplica. Usa el rol de la aplicación (ver web/README.md)."];
  }
  return [];
}

export async function openPostgresStore(cfg: DatabaseConfig, keys: KeyRing, opts: { waitMs?: number } = {}): Promise<Store & { migration: MigrationResult; warnings: string[] }> {
  const pool = new pg.Pool(connectionOptions(cfg));
  // Un cliente inactivo que pierde la conexión (reinicio de la base) no debe tumbar el proceso: la próxima consulta falla y se informa.
  pool.on("error", () => undefined);
  let migration: MigrationResult;
  let warnings: string[];
  try {
    await waitForDatabase(pool, opts.waitMs ?? 30_000);
    migration = await migratePostgres(pool, cfg.schema);
    warnings = await roleWarnings(pool);
  } catch (e) {
    await pool.end().catch(() => undefined);
    throw e;
  }
  const sealed = sealer(keys);
  const at = (ms = Date.now()) => new Date(ms);
  const ms = (v: unknown) => (v as Date).getTime();
  const buf = (v: unknown) => v as Uint8Array;

  /** Operación sobre los datos de una persona: transacción con la persona fijada para Row Level Security. */
  async function asUser<T>(userId: string, fn: (db: Db) => Promise<T>): Promise<T> {
    if (!isUuid(userId)) throw new Error("Id de persona inválido.");
    const c = await pool.connect();
    let broken = false;
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('linky.user_id', $1, true)", [userId]);
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {
        broken = true;
      });
      throw e;
    } finally {
      c.release(broken);
    }
  }

  const runAs: Run = (userId, sql, params) => asUser(userId, async (db) => { const r = await db.query(sql, params); return { rows: r.rows as Row[], count: r.rowCount ?? 0 }; });

  const toUser = (r: Row): UserRow => ({
    id: String(r.id),
    name: String(r.name),
    email: r.email ? String(r.email) : null,
    role: r.role as Role,
    leaderId: r.chosen_leader_id ? String(r.chosen_leader_id) : null,
    leaderConfirmed: Boolean(r.chosen_leader_id && r.leader_confirmed),
    azureAccount: r.azure_account ? String(r.azure_account) : null,
    mustChangePassword: Boolean(r.must_change_password),
    permissionMode: r.permission_mode === "total" ? "total" : "normal",
    huProjects: huGrantsOf(r.hu_projects),
    createdAt: ms(r.created_at),
    disabledAt: r.disabled_at ? ms(r.disabled_at) : null,
  });

  const toFile = (userId: string, r: Row): FileRow => ({
    id: String(r.id),
    userId,
    name: sealed.fileName.open(userId, String(r.id), buf(r.name)),
    mediaType: String(r.media_type),
    kind: String(r.kind),
    size: Number(r.size),
    blob: r.blob ? String(r.blob) : null,
    digest: r.digest ? String(r.digest) : null,
    createdAt: ms(r.created_at),
  });
  const docKey = (r: Row) => String(r.file_id);
  const toDoc = (userId: string, r: Row): FileDoc => ({
    fileId: String(r.file_id),
    userId,
    rootId: String(r.root_id),
    fromId: r.from_id === null ? null : String(r.from_id),
    version: Number(r.version),
    body: sealed.fileDoc.open(userId, String(r.file_id), buf(r.body)),
    createdAt: Number(r.created_at),
  });

  async function fileUsage(db: Db, userId: string): Promise<FileUsage> {
    const r = (await db.query("SELECT COALESCE(sum(size), 0)::bigint AS bytes, count(*)::int AS n FROM files WHERE user_id = $1", [userId])).rows[0] as Row;
    return { bytes: Number(r.bytes), files: Number(r.n) };
  }
  const uuids = (ids: string[]) => ids.filter(isUuid);

  const toMemory = (userId: string, r: Row): MemoryRow => ({
    id: String(r.id),
    kind: r.kind as MemoryKind,
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    text: sealed.memoryText.open(userId, String(r.id), buf(r.text)),
    vector: r.vector ? sealed.memoryVector.open(userId, String(r.id), buf(r.vector)) : null,
    createdAt: ms(r.created_at),
  });
  async function writeTerms(db: Db, userId: string, id: string, idx: MemoryIndex) {
    if (!idx.terms.length) return;
    await db.query("INSERT INTO memory_terms (memory_id, user_id, term, tf) SELECT $1, $2, t, f FROM unnest($3::bytea[], $4::int[]) AS u(t, f) ON CONFLICT DO NOTHING", [
      id,
      userId,
      idx.terms,
      idx.tf,
    ]);
  }
  const cap = (n: number | undefined) => Math.max(0, Math.min(MEMORY_SEARCH_MAX, Math.floor(n ?? 0)));

  const toReminderPrefs = (r: Row | undefined): ReminderPrefs => ({
    enabled: r ? Boolean(r.enabled) : true,
    hour: r ? String(r.hour) : DEFAULT_REMINDER_HOUR,
    lastRunDay: r?.last_run_day ? String(r.last_run_day) : null,
    lastCheckedAt: r?.last_checked_at ? ms(r.last_checked_at) : null,
  });
  const reasonsText = (r: ReminderReason[]) => (["ripor", "azure"] as const).filter((x) => r.includes(x)).join(",");
  const readReminderPrefs = async (db: Db, userId: string) => toReminderPrefs((await db.query("SELECT * FROM reminder_prefs WHERE user_id = $1", [userId])).rows[0] as Row | undefined);

  async function deleteSession(idHash: string) {
    await pool.query("DELETE FROM sessions WHERE id_hash = $1", [idHash]);
  }

  const access = accessStore(async (sql, params) => {
    const r = await pool.query(sql, params);
    return { rows: r.rows as Row[], count: r.rowCount ?? 0 };
  });

  return {
    ...access,
    backend: "postgres",
    migration,
    warnings,
    close: () => pool.end(),
    ...postgresAiStore(pool, keys),
    ...workStore(runAs, keys),
    ...puenteStore(runAs, keys),
    ...keyStore(runAs, keys),

    async audit(userId, action, detail) {
      await pool.query("INSERT INTO audit (user_id, action, detail, at) VALUES ($1, $2, $3, $4)", [userId && isUuid(userId) ? userId : null, action, detail ?? null, at()]);
    },

    async auditEntries(limit) {
      return ((await pool.query("SELECT id, user_id, action, detail, at FROM audit ORDER BY at DESC, id DESC LIMIT $1", [limit])).rows as Row[]).map(auditRow);
    },

    async auditOf(actions, limit) {
      if (!actions.length) return [];
      return ((await pool.query("SELECT id, user_id, action, detail, at FROM audit WHERE action = ANY($1::text[]) ORDER BY at DESC, id DESC LIMIT $2", [actions, limit])).rows as Row[]).map(auditRow);
    },

    async usersWithAudit(actions) {
      if (!actions.length) return new Set();
      const rows = (await pool.query("SELECT DISTINCT user_id FROM audit WHERE user_id IS NOT NULL AND action = ANY($1::text[])", [actions])).rows as Row[];
      return new Set(rows.map((r) => String(r.user_id)));
    },

    async addSecretAccess(entries) {
      if (!entries.length) return;
      const cols = ["user_id", "actor", "pid", "secret", "action", "result", "backend", "at"];
      const values: unknown[] = [];
      const rows = entries.map((e, i) => {
        values.push(e.userId && isUuid(e.userId) ? e.userId : null, e.actor, e.pid, e.secret, e.action, e.result, e.backend, at(e.at));
        return `(${cols.map((_, j) => `$${i * cols.length + j + 1}`).join(", ")})`;
      });
      await pool.query(`INSERT INTO secret_access (${cols.join(", ")}) VALUES ${rows.join(", ")}`, values);
    },

    async secretAccessEntries(limit) {
      return ((await pool.query("SELECT * FROM secret_access ORDER BY at DESC, id DESC LIMIT $1", [limit])).rows as Row[]).map((r) => ({
        id: Number(r.id),
        userId: r.user_id ? String(r.user_id) : null,
        actor: r.actor as SecretAccessRow["actor"],
        pid: r.pid === null ? null : Number(r.pid),
        secret: String(r.secret),
        action: r.action as SecretAccessRow["action"],
        result: r.result as SecretAccessRow["result"],
        backend: String(r.backend),
        at: ms(r.at),
      }));
    },

    // ---- usuarios
    userIds: async () => ((await pool.query("SELECT id FROM users")).rows as Row[]).map((r) => String(r.id)),
    async userById(id) {
      if (!isUuid(id)) return null;
      const r = (await pool.query("SELECT * FROM users WHERE id = $1", [id])).rows[0] as Row | undefined;
      return r ? toUser(r) : null;
    },
    async userByEmail(email) {
      const r = (await pool.query("SELECT * FROM users WHERE lower(email) = lower($1)", [email])).rows[0] as Row | undefined;
      return r ? toUser(r) : null;
    },
    async listUsers() {
      return ((await pool.query("SELECT * FROM users ORDER BY created_at")).rows as Row[]).map(toUser);
    },
    async owner() {
      const r = (await pool.query("SELECT * FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1")).rows[0] as Row | undefined;
      return r ? toUser(r) : null;
    },
    async createUser(name, email, role) {
      const r = (
        await pool.query("INSERT INTO users (id, name, email, role, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING *", [randomUUID(), name, email?.toLowerCase() ?? null, role, at()])
      ).rows[0] as Row;
      return toUser(r);
    },
    async confirmLeader(id, leaderId, yes) {
      if (!isUuid(id)) return false;
      return ((await pool.query(`UPDATE users SET ${yes ? "leader_confirmed = true" : "leader_confirmed = false, chosen_leader_id = NULL"} WHERE id = $1 AND chosen_leader_id = $2`, [id, leaderId])).rowCount ?? 0) > 0;
    },
    async updateUser(id, patch) {
      if (!isUuid(id)) return;
      if (patch.name) await pool.query("UPDATE users SET name = $1 WHERE id = $2", [patch.name, id]);
      if (patch.email !== undefined) await pool.query("UPDATE users SET email = $1 WHERE id = $2", [patch.email?.toLowerCase() ?? null, id]);
      if (patch.role) await pool.query("UPDATE users SET role = $1 WHERE id = $2", [patch.role, id]);
      if (patch.disabledAt !== undefined) await pool.query("UPDATE users SET disabled_at = $1 WHERE id = $2", [patch.disabledAt === null ? null : at(patch.disabledAt), id]);
      if (patch.leaderId !== undefined) await pool.query("UPDATE users SET leader_confirmed = leader_confirmed AND chosen_leader_id IS NOT DISTINCT FROM $1::uuid, chosen_leader_id = $1::uuid WHERE id = $2", [patch.leaderId && isUuid(patch.leaderId) ? patch.leaderId : null, id]);
      if (patch.leaderConfirmed !== undefined) await pool.query("UPDATE users SET leader_confirmed = $1 WHERE id = $2", [patch.leaderConfirmed, id]);
      if (patch.azureAccount !== undefined) await pool.query("UPDATE users SET azure_account = $1 WHERE id = $2", [patch.azureAccount, id]);
      if (patch.huProjects !== undefined) await pool.query("UPDATE users SET hu_projects = $1 WHERE id = $2", [JSON.stringify(patch.huProjects), id]);
      if (patch.permissionMode) await pool.query("UPDATE users SET permission_mode = $1 WHERE id = $2", [patch.permissionMode, id]);
      if (patch.mustChangePassword !== undefined) await pool.query("UPDATE users SET must_change_password = $1 WHERE id = $2", [patch.mustChangePassword, id]);
    },

    // ---- contraseñas e intentos fallidos
    async passwordHash(userId) {
      if (!isUuid(userId)) return null;
      const r = (await pool.query("SELECT password_hash FROM credentials WHERE user_id = $1", [userId])).rows[0] as Row | undefined;
      return r ? String(r.password_hash) : null;
    },
    async setPassword(userId, hash) {
      await pool.query(
        "INSERT INTO credentials (user_id, password_hash, changed_at) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET password_hash = excluded.password_hash, changed_at = excluded.changed_at",
        [userId, hash, at()],
      );
    },
    async throttle(key) {
      const r = (await pool.query("SELECT failures, last_failure_at, locked_until FROM auth_throttle WHERE key = $1", [key])).rows[0] as Row | undefined;
      return r ? { failures: Number(r.failures), lastFailureAt: ms(r.last_failure_at), lockedUntil: r.locked_until ? ms(r.locked_until) : null } : null;
    },
    async addFailure(key, resetMs) {
      const t = Date.now();
      // Un solo INSERT … ON CONFLICT: dos intentos simultáneos suman los dos.
      const r = (
        await pool.query(
          "INSERT INTO auth_throttle (key, failures, last_failure_at) VALUES ($1, 1, $2) ON CONFLICT (key) DO UPDATE SET failures = CASE WHEN auth_throttle.last_failure_at < $3 THEN 1 ELSE auth_throttle.failures + 1 END, last_failure_at = excluded.last_failure_at RETURNING failures",
          [key, at(t), at(t - resetMs)],
        )
      ).rows[0] as Row;
      return Number(r.failures);
    },
    async lockThrottle(key, until) {
      await pool.query("UPDATE auth_throttle SET locked_until = $1 WHERE key = $2", [at(until), key]);
    },
    async clearThrottle(key) {
      await pool.query("DELETE FROM auth_throttle WHERE key = $1", [key]);
    },
    async accountThrottle(hash) {
      const r = (await pool.query("SELECT SUM(CASE WHEN key LIKE 'par:%' THEN 0 ELSE failures END) AS failures, MAX(last_failure_at) AS last, MAX(locked_until) AS until FROM auth_throttle WHERE key = $1 OR key LIKE $2 OR key LIKE $3", accountKeys(hash))).rows[0] as Row;
      return r.last === null ? null : { failures: Number(r.failures), lastFailureAt: ms(r.last), lockedUntil: r.until === null ? null : ms(r.until) };
    },
    async clearAccountThrottle(hash) {
      await pool.query("DELETE FROM auth_throttle WHERE key = $1 OR key LIKE $2 OR key LIKE $3", accountKeys(hash));
    },

    // ---- sesiones
    async createSession(idHash, userId, csrfHash, ttlMs) {
      const t = Date.now();
      await pool.query("INSERT INTO sessions (id_hash, user_id, csrf_hash, created_at, expires_at, last_seen) VALUES ($1, $2, $3, $4, $5, $4)", [idHash, userId, csrfHash, at(t), at(t + ttlMs)]);
    },
    async session(idHash, idleMs) {
      const t = Date.now();
      const r = (
        await pool.query("UPDATE sessions SET last_seen = $2 WHERE id_hash = $1 AND expires_at >= $2 AND last_seen >= $3 RETURNING user_id, csrf_hash, expires_at, last_seen", [idHash, at(t), at(t - idleMs)])
      ).rows[0] as Row | undefined;
      if (r) return { userId: String(r.user_id), csrfHash: String(r.csrf_hash), expiresAt: ms(r.expires_at), lastSeen: ms(r.last_seen) };
      // No existe, venció o quedó inactiva: se borra (si existía).
      await deleteSession(idHash);
      return null;
    },
    deleteSession,
    async deleteSessions(userId, exceptHash) {
      if (!isUuid(userId)) return 0;
      return (await pool.query("DELETE FROM sessions WHERE user_id = $1 AND id_hash <> $2", [userId, exceptHash ?? ""])).rowCount ?? 0;
    },
    async purgeExpired(idleMs) {
      const t = Date.now();
      await pool.query("DELETE FROM sessions WHERE expires_at < $1 OR last_seen < $2", [at(t), at(t - idleMs)]);
      await pool.query("DELETE FROM auth_throttle WHERE last_failure_at < $1 AND (locked_until IS NULL OR locked_until < $2)", [at(t - THROTTLE_KEEP_MS), at(t)]);
      await access.purgeAccess();
    },

    // ---- conversaciones
    listConversations: (userId) =>
      asUser(userId, async (db) => {
        const rows = (await db.query("SELECT id, title, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200", [userId])).rows as Row[];
        return readable("conversations", rows, (r) => ({ id: String(r.id), title: sealed.title.open(userId, String(r.id), buf(r.title)), updatedAt: ms(r.updated_at) }));
      }),
    createConversation: (userId, title) =>
      asUser(userId, async (db) => {
        const id = randomUUID();
        const t = at();
        await db.query("INSERT INTO conversations (id, user_id, title, transcript, history, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)", [
          id,
          userId,
          sealed.title.seal(userId, id, title),
          sealed.transcript.seal(userId, id, []),
          sealed.history.seal(userId, id, { messages: [], previews: {} } satisfies StoredHistory),
          t,
        ]);
        return id;
      }),
    async conversation(userId, id) {
      if (!isUuid(id)) return null;
      return asUser(userId, async (db) => {
        const r = (await db.query("SELECT title, transcript, history, updated_at FROM conversations WHERE id = $1 AND user_id = $2", [id, userId])).rows[0] as Row | undefined;
        return readableOne(
          "conversations",
          r,
          (r) => ({
            title: sealed.title.open(userId, id, buf(r.title)),
            transcript: sealed.transcript.open(userId, id, buf(r.transcript)),
            history: sealed.history.open(userId, id, buf(r.history)),
            updatedAt: ms(r.updated_at),
          }),
          () => id,
        );
      });
    },
    async saveConversation(userId, id, data) {
      if (!isUuid(id)) return;
      await asUser(userId, (db) =>
        db.query("UPDATE conversations SET transcript = $1, history = $2, updated_at = $3 WHERE id = $4 AND user_id = $5", [
          sealed.transcript.seal(userId, id, data.transcript),
          sealed.history.seal(userId, id, data.history),
          at(),
          id,
          userId,
        ]),
      );
    },
    async renameConversation(userId, id, title) {
      if (!isUuid(id)) return false;
      const r = await asUser(userId, (db) => db.query("UPDATE conversations SET title = $1 WHERE id = $2 AND user_id = $3", [sealed.title.seal(userId, id, title), id, userId]));
      return r.rowCount === 1;
    },
    async deleteConversation(userId, id) {
      if (!isUuid(id)) return false;
      const r = await asUser(userId, (db) => db.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [id, userId]));
      return r.rowCount === 1;
    },
    conversationIds: (userId) =>
      asUser(userId, async (db) => ((await db.query("SELECT id FROM conversations WHERE user_id = $1", [userId])).rows as Row[]).map((r) => String(r.id))),
    deleteUserData: (userId) =>
      asUser(userId, async (db) => {
        // La memoria primero: los fragmentos de conversación se contarían como borrados en cascada sin aparecer aquí.
        // Su índice de términos se iría en cascada; se borra explícito para no depender de ella.
        await db.query("DELETE FROM memory_terms WHERE user_id = $1", [userId]);
        const memories = (await db.query("DELETE FROM memories WHERE user_id = $1", [userId])).rowCount ?? 0;
        const conversations = (await db.query("DELETE FROM conversations WHERE user_id = $1", [userId])).rowCount ?? 0;
        const files = (await db.query("DELETE FROM files WHERE user_id = $1", [userId])).rowCount ?? 0;
        await db.query("DELETE FROM reminders WHERE user_id = $1", [userId]);
        await db.query("DELETE FROM reminder_prefs WHERE user_id = $1", [userId]);
        await db.query("DELETE FROM leader_requests WHERE from_user = $1", [userId]);
        for (const t of ["automation_runs", "automations", "automation_templates", "notices"]) await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
        await db.query("DELETE FROM people_messages WHERE from_user = $1", [userId]);
        for (const t of ["connect_codes", "google_bridges", "google_data", "google_tasks", "sheets", "chat_spaces"]) await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
        return { conversations, memories, files };
      }),

    // ---- archivos
    addFile: (f, quota) =>
      asUser(f.userId, async (db) => {
        if (quota) {
          // Candado de la persona hasta el fin de la transacción: dos cargas a la vez no pasan juntas la cuota.
          await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`linky-web/adjuntos/${f.userId}`]);
          const usage = await fileUsage(db, f.userId);
          if (usage.files + 1 > quota.maxFiles) return { ok: false, exceeded: "files", usage } as const;
          if (usage.bytes + f.size > quota.maxBytes) return { ok: false, exceeded: "bytes", usage } as const;
        }
        await db.query("INSERT INTO files (id, user_id, name, media_type, kind, size, blob, digest, sha256, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9)", [
          f.id,
          f.userId,
          sealed.fileName.seal(f.userId, f.id, f.name),
          f.mediaType,
          f.kind,
          f.size,
          f.blob,
          f.digest,
          at(f.createdAt),
        ]);
        return { ok: true } as const;
      }),
    async file(userId, id) {
      if (!isUuid(id)) return null;
      return asUser(userId, async (db) => {
        const r = (await db.query("SELECT * FROM files WHERE id = $1 AND user_id = $2", [id, userId])).rows[0] as Row | undefined;
        return readableOne("files", r, (r) => toFile(userId, r));
      });
    },
    fileUsage: (userId) => asUser(userId, (db) => fileUsage(db, userId)),
    async linkFiles(userId, conversationId, fileIds) {
      const ids = uuids(fileIds);
      if (!ids.length || !isUuid(conversationId)) return 0;
      const r = await asUser(userId, (db) =>
        db.query(
          `INSERT INTO file_links (file_id, conversation_id, user_id, created_at)
           SELECT f.id, c.id, f.user_id, now() FROM files f JOIN conversations c ON c.id = $2 AND c.user_id = f.user_id
           WHERE f.user_id = $1 AND f.id = ANY($3::uuid[])
           ON CONFLICT DO NOTHING`,
          [userId, conversationId, ids],
        ),
      );
      return r.rowCount ?? 0;
    },
    async conversationFiles(userId, conversationId) {
      if (!isUuid(conversationId)) return [];
      return asUser(userId, async (db) =>
        ((await db.query("SELECT file_id FROM file_links WHERE user_id = $1 AND conversation_id = $2", [userId, conversationId])).rows as Row[]).map((r) => String(r.file_id)),
      );
    },
    async linkedFiles(userId, o) {
      if (o.conversationId !== undefined && !isUuid(o.conversationId)) return [];
      return asUser(userId, async (db) =>
        readable(
          "files",
          (
            await db.query(
              `SELECT f.*, l.conversation_id, coalesce(d.root_id, f.id) AS root_id, coalesce(d.version, 1) AS version
               FROM file_links l JOIN files f ON f.id = l.file_id AND f.user_id = l.user_id LEFT JOIN file_docs d ON d.file_id = f.id AND d.user_id = f.user_id
               WHERE l.user_id = $1 AND ($2::uuid IS NULL OR l.conversation_id = $2) ORDER BY f.created_at DESC, coalesce(d.version, 1) DESC, f.id LIMIT $3`,
              [userId, o.conversationId ?? null, o.limit],
            )
          ).rows as Row[],
          (r) => ({ ...toFile(userId, r), conversationId: String(r.conversation_id), rootId: String(r.root_id), version: Number(r.version) }),
        ),
      );
    },
    async addFileDoc(d) {
      await asUser(d.userId, (db) =>
        db.query("INSERT INTO file_docs (file_id, user_id, root_id, from_id, version, body, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [d.fileId, d.userId, d.rootId, d.fromId, d.version, sealed.fileDoc.seal(d.userId, d.fileId, d.body), d.createdAt]),
      );
    },
    async fileDoc(userId, fileId) {
      if (!isUuid(fileId)) return null;
      return asUser(userId, async (db) => {
        const r = (await db.query("SELECT * FROM file_docs WHERE user_id = $1 AND file_id = $2", [userId, fileId])).rows[0] as Row | undefined;
        return readableOne("file_docs", r, (r) => toDoc(userId, r), docKey);
      });
    },
    async fileVersions(userId, rootId) {
      if (!isUuid(rootId)) return [];
      return asUser(userId, async (db) => readable("file_docs", (await db.query("SELECT * FROM file_docs WHERE user_id = $1 AND root_id = $2 ORDER BY created_at, version", [userId, rootId])).rows as Row[], (r) => toDoc(userId, r), docKey));
    },
    async purgeFiles(userId, rule) {
      const only = rule.only ? uuids(rule.only) : null;
      if (only && !only.length) return [];
      const params: unknown[] = [userId, at(rule.expireBefore), at(rule.orphanBefore)];
      if (only) params.push(only);
      const rows = await asUser(userId, async (db) =>
        (
          await db.query(
            `DELETE FROM files f WHERE f.user_id = $1 AND (f.created_at < $2 OR (f.blob IS NOT NULL AND NOT f.keep_unlinked AND f.created_at < $3
               AND NOT EXISTS (SELECT 1 FROM file_links l WHERE l.file_id = f.id AND l.user_id = f.user_id)))${only ? " AND f.id = ANY($4::uuid[])" : ""}
             RETURNING f.id, f.blob`,
            params,
          )
        ).rows as Row[],
      );
      return rows.map((r) => ({ id: String(r.id), blob: r.blob ? String(r.blob) : null }));
    },
    legacyFiles: (userId) =>
      asUser(userId, async (db) => readable("files", (await db.query("SELECT * FROM files WHERE user_id = $1 AND blob IS NULL", [userId])).rows as Row[], (r) => toFile(userId, r))),
    async upgradeFile(userId, id, blob, digest, keepUnlinked) {
      if (!isUuid(id)) return false;
      const r = await asUser(userId, (db) =>
        db.query("UPDATE files SET blob = $1, digest = $2, sha256 = NULL, keep_unlinked = $3 WHERE id = $4 AND user_id = $5 AND blob IS NULL", [
          blob,
          digest,
          keepUnlinked,
          id,
          userId,
        ]),
      );
      return r.rowCount === 1;
    },
    fileBlobs: (userId) =>
      asUser(userId, async (db) => ((await db.query("SELECT blob FROM files WHERE user_id = $1 AND blob IS NOT NULL", [userId])).rows as Row[]).map((r) => String(r.blob))),

    // ---- memoria
    async addMemory(m) {
      const idx = memoryIndex(sealed, m.userId, m.kind, m.text);
      await asUser(m.userId, async (db) => {
        await db.query("INSERT INTO memories (id, user_id, kind, conversation_id, text, vector, created_at, terms, digest) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
          m.id,
          m.userId,
          m.kind,
          m.conversationId,
          sealed.memoryText.seal(m.userId, m.id, m.text),
          m.vector ? sealed.memoryVector.seal(m.userId, m.id, m.vector) : null,
          at(),
          idx.length,
          idx.digest,
        ]);
        await writeTerms(db, m.userId, m.id, idx);
      });
    },
    async updateFact(userId, id, text, vector) {
      if (!isUuid(id)) return false;
      const idx = memoryIndex(sealed, userId, "fact", text);
      return asUser(userId, async (db) => {
        const r = await db.query("UPDATE memories SET text = $1, vector = $2, created_at = $3, terms = $4, digest = $5 WHERE id = $6 AND user_id = $7 AND kind = 'fact'", [
          sealed.memoryText.seal(userId, id, text),
          vector ? sealed.memoryVector.seal(userId, id, vector) : null,
          at(),
          idx.length,
          idx.digest,
          id,
          userId,
        ]);
        if (r.rowCount !== 1) return false;
        await db.query("DELETE FROM memory_terms WHERE memory_id = $1 AND user_id = $2", [id, userId]);
        await writeTerms(db, userId, id, idx);
        return true;
      });
    },
    memories: (userId, kind, limit = 5000) =>
      asUser(userId, async (db) => {
        const rows = (
          kind
            ? await db.query("SELECT * FROM memories WHERE user_id = $1 AND kind = $2 ORDER BY created_at DESC LIMIT $3", [userId, kind, limit])
            : await db.query("SELECT * FROM memories WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2", [userId, limit])
        ).rows as Row[];
        return readable("memories", rows, (r) => toMemory(userId, r));
      }),
    async searchMemories(userId, query, opts) {
      const terms = queryTerms(sealed, userId, query);
      const limit = cap(opts.limit);
      const recent = cap(opts.recent);
      if ((!terms.length || !limit) && !recent) return [];
      const kind = opts.kind ?? null;
      const exclude = opts.excludeConversation && isUuid(opts.excludeConversation) ? opts.excludeConversation : null;
      const filter = "m.user_id = $1 AND ($2::text IS NULL OR m.kind = $2) AND ($3::uuid IS NULL OR m.conversation_id IS DISTINCT FROM $3)";
      const { k1, b } = BM25;
      return asUser(userId, async (db) => {
        const out: MemoryCandidate[] = [];
        if (terms.length && limit) {
          // BM25 sobre las huellas: N y largo promedio de las filas que cumplen el filtro, en cuántas está cada término
          // de la consulta y el puntaje de cada fila que contiene alguno. Solo esas filas salen de la base.
          const rows = (
            await db.query(
              `WITH stats AS (
                 SELECT count(*)::float8 AS n, COALESCE(NULLIF(avg(m.terms), 0), 1)::float8 AS avgdl FROM memories m WHERE ${filter} AND m.terms IS NOT NULL
               ), hits AS (
                 SELECT t.memory_id, t.term, t.tf::float8 AS tf, m.terms::float8 AS len
                 FROM memory_terms t JOIN memories m ON m.id = t.memory_id AND m.user_id = t.user_id
                 WHERE t.user_id = $1 AND t.term = ANY($4::bytea[]) AND ${filter} AND m.terms IS NOT NULL
               ), df AS (
                 SELECT term, count(*)::float8 AS df FROM hits GROUP BY term
               ), scored AS (
                 SELECT h.memory_id, sum(ln(1 + (s.n - df.df + 0.5) / (df.df + 0.5)) * (h.tf * ${k1 + 1}) / (h.tf + ${k1} * (1 - ${b} + ${b} * h.len / s.avgdl))) AS score
                 FROM hits h JOIN df USING (term) CROSS JOIN stats s GROUP BY h.memory_id
               )
               SELECT m.*, sc.score FROM scored sc JOIN memories m ON m.id = sc.memory_id AND m.user_id = $1
               ORDER BY sc.score DESC, m.created_at DESC, m.id LIMIT $5 OFFSET $6`,
              [userId, kind, exclude, terms, limit, Math.max(0, Math.floor(opts.offset ?? 0))],
            )
          ).rows as Row[];
          out.push(...readable("memories", rows, (r) => ({ ...toMemory(userId, r), lexical: Number(r.score) })));
        }
        if (recent) {
          const seen = new Set(out.map((c) => c.id));
          const rows = (await db.query(`SELECT m.* FROM memories m WHERE ${filter} AND m.vector IS NOT NULL ORDER BY m.created_at DESC, m.id LIMIT $4`, [userId, kind, exclude, recent]))
            .rows as Row[];
          out.push(...readable("memories", rows.filter((r) => !seen.has(String(r.id))), (r) => ({ ...toMemory(userId, r), lexical: 0 })));
        }
        return out;
      });
    },
    findFact: (userId, text) =>
      asUser(userId, async (db) => {
        const digest = memoryIndex(sealed, userId, "fact", text).digest;
        const r = (await db.query("SELECT id FROM memories WHERE user_id = $1 AND digest = $2 ORDER BY created_at LIMIT 1", [userId, digest])).rows[0] as Row | undefined;
        return r ? String(r.id) : null;
      }),
    async reindexMemories() {
      let indexed = 0;
      let failed = 0;
      for (const userId of ((await pool.query("SELECT id FROM users")).rows as Row[]).map((r) => String(r.id))) {
        let after = "00000000-0000-0000-0000-000000000000";
        for (;;) {
          // Por tandas y con SKIP LOCKED: dos instancias que arrancan a la vez no indexan la misma fila.
          const n = await asUser(userId, async (db) => {
            const rows = (
              await db.query("SELECT id, kind, text FROM memories WHERE user_id = $1 AND terms IS NULL AND id > $2 ORDER BY id LIMIT $3 FOR UPDATE SKIP LOCKED", [userId, after, REINDEX_BATCH])
            ).rows as Row[];
            for (const r of rows) {
              const id = String(r.id);
              after = id;
              let idx: MemoryIndex;
              try {
                idx = memoryIndex(sealed, userId, r.kind as MemoryKind, sealed.memoryText.open(userId, id, buf(r.text)));
              } catch {
                failed++; // no se descifra: queda sin índice y se reintenta en el próximo arranque
                continue;
              }
              await db.query("DELETE FROM memory_terms WHERE memory_id = $1 AND user_id = $2", [id, userId]);
              await writeTerms(db, userId, id, idx);
              await db.query("UPDATE memories SET terms = $1, digest = $2 WHERE id = $3 AND user_id = $4", [idx.length, idx.digest, id, userId]);
              indexed++;
            }
            return rows.length;
          });
          if (n < REINDEX_BATCH) break;
        }
      }
      return { indexed, failed };
    },
    countMemories: (userId, kind) =>
      asUser(userId, async (db) => Number((await db.query("SELECT count(*) AS n FROM memories WHERE user_id = $1 AND kind = $2", [userId, kind])).rows[0].n)),
    async deleteMemory(userId, id) {
      if (!isUuid(id)) return false;
      const r = await asUser(userId, (db) => db.query("DELETE FROM memories WHERE id = $1 AND user_id = $2 AND kind = 'fact'", [id, userId]));
      return r.rowCount === 1;
    },
    deleteMemories: (userId, kind) => asUser(userId, async (db) => (await db.query("DELETE FROM memories WHERE user_id = $1 AND kind = $2", [userId, kind])).rowCount ?? 0),

    // ---- aprobaciones
    async addApproval(a) {
      await asUser(a.userId, (db) =>
        db.query("INSERT INTO approvals (id, user_id, conversation_id, tool_call_id, tool_name, input, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)", [
          a.id,
          a.userId,
          a.conversationId,
          a.toolCallId,
          a.toolName,
          sealed.approvalInput.seal(a.userId, a.id, a.input),
          at(),
        ]),
      );
    },
    async approval(userId, id) {
      if (!isUuid(id)) return null;
      return asUser(userId, async (db) => {
        const r = (await db.query("SELECT * FROM approvals WHERE id = $1 AND user_id = $2", [id, userId])).rows[0] as Row | undefined;
        return readableOne("approvals", r, (r) => ({
          id,
          userId,
          conversationId: String(r.conversation_id),
          toolCallId: String(r.tool_call_id),
          toolName: String(r.tool_name),
          input: sealed.approvalInput.open(userId, id, buf(r.input)),
          status: String(r.status),
        }));
      });
    },
    async updateApproval(userId, id, input) {
      if (!isUuid(id)) return false;
      const r = await asUser(userId, (db) => db.query("UPDATE approvals SET input = $1 WHERE id = $2 AND user_id = $3 AND status = 'pending'", [sealed.approvalInput.seal(userId, id, input), id, userId]));
      return r.rowCount === 1;
    },
    async settleApproval(userId, id, status) {
      if (!isUuid(id)) return false;
      const r = await asUser(userId, (db) => db.query("UPDATE approvals SET status = $1 WHERE id = $2 AND user_id = $3 AND status = 'pending'", [status, id, userId]));
      return r.rowCount === 1;
    },
    async pendingApprovals(userId, conversationId) {
      if (!isUuid(conversationId)) return [];
      return asUser(userId, async (db) =>
        ((await db.query("SELECT id FROM approvals WHERE user_id = $1 AND conversation_id = $2 AND status = 'pending'", [userId, conversationId])).rows as Row[]).map((r) => String(r.id)),
      );
    },

    // ---- recordatorios del registro diario
    reminderPrefs: (userId) => asUser(userId, (db) => readReminderPrefs(db, userId)),
    setReminderPrefs: (userId, patch) =>
      asUser(userId, async (db) => {
        const cur = await readReminderPrefs(db, userId);
        await db.query(
          "INSERT INTO reminder_prefs (user_id, enabled, hour) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET last_run_day = CASE WHEN reminder_prefs.hour = excluded.hour THEN reminder_prefs.last_run_day END, last_checked_at = CASE WHEN reminder_prefs.hour = excluded.hour THEN reminder_prefs.last_checked_at END, enabled = excluded.enabled, hour = excluded.hour",
          [userId, patch.enabled ?? cur.enabled, patch.hour ?? cur.hour],
        );
        return readReminderPrefs(db, userId);
      }),
    reminders: (userId) =>
      asUser(userId, async (db) =>
        ((await db.query("SELECT id, day, reasons, created_at FROM reminders WHERE user_id = $1 ORDER BY day", [userId])).rows as Row[]).map(
          (r): ReminderRow => ({ id: String(r.id), day: String(r.day), reasons: String(r.reasons).split(",") as ReminderReason[], createdAt: ms(r.created_at) }),
        ),
      ),
    addRequest: (r) =>
      asUser(r.fromUser, async (db) => {
        const id = randomUUID();
        await db.query("INSERT INTO leader_requests (id, from_user, to_user, body, created_at) VALUES ($1, $2, $3, $4, $5)", [id, r.fromUser, r.toUser, sealed.requestBody.seal(r.fromUser, id, { text: r.text, items: r.items }), at()]);
        return id;
      }),
    requests: (userId, box, limit = 100) =>
      asUser(userId, async (db) => {
        const { rows } = await db.query(`SELECT * FROM leader_requests WHERE ${box === "recibidas" ? "to_user" : "from_user"} = $1 ORDER BY status <> 'pendiente', created_at DESC LIMIT $2`, [userId, limit]);
        return readable("leader_requests", rows as Row[], (r): RequestRow => {
          const [id, fromUser] = [String(r.id), String(r.from_user)];
          return {
            id,
            fromUser,
            toUser: String(r.to_user),
            ...sealed.requestBody.open(fromUser, id, buf(r.body)),
            reply: r.reply ? sealed.requestReply.open(fromUser, id, buf(r.reply)) : null,
            status: r.status as RequestRow["status"],
            createdAt: ms(r.created_at),
            resolvedAt: r.resolved_at ? ms(r.resolved_at) : null,
          };
        });
      }),
    settleRequest: async (userId, id, status, reply) => {
      if (!isUuid(id)) return false;
      const who = status === "retirada" ? "from_user" : "to_user";
      return asUser(userId, async (db) => {
        const row = (await db.query(`SELECT from_user FROM leader_requests WHERE id = $1 AND ${who} = $2 AND status = 'pendiente' FOR UPDATE`, [id, userId])).rows[0] as Row | undefined;
        if (!row) return false;
        const answer = reply ? sealed.requestReply.seal(String(row.from_user), id, reply) : null;
        await db.query("UPDATE leader_requests SET status = $1, reply = $2, resolved_at = $3 WHERE id = $4", [status, answer, at(), id]);
        return true;
      });
    },

    syncReminders: (userId, sync) =>
      asUser(userId, async (db) => {
        // Candado de la persona: dos revisiones a la vez (programada y manual) no se pisan.
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`linky-web/recordatorios/${userId}`]);
        const existing = new Set(((await db.query("SELECT day FROM reminders WHERE user_id = $1", [userId])).rows as Row[]).map((r) => String(r.day)));
        const wanted = new Set(sync.pending.map((p) => p.day));
        let created = 0;
        for (const p of sync.pending) {
          if (!existing.has(p.day)) created++;
          await db.query("INSERT INTO reminders (id, user_id, day, reasons, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, day) DO UPDATE SET reasons = excluded.reasons", [
            randomUUID(),
            userId,
            p.day,
            reasonsText(p.reasons),
            at(),
          ]);
        }
        let resolved = 0;
        if (sync.resolve) {
          for (const day of existing) {
            if (wanted.has(day)) continue;
            await db.query("DELETE FROM reminders WHERE user_id = $1 AND day = $2", [userId, day]);
            resolved++;
          }
        }
        await db.query(
          "INSERT INTO reminder_prefs (user_id, last_checked_at, last_run_day) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET last_checked_at = excluded.last_checked_at, last_run_day = COALESCE(excluded.last_run_day, reminder_prefs.last_run_day)",
          [userId, at(sync.checkedAt), sync.runDay],
        );
        return { created, resolved };
      }),
    clearReminders: (userId) => asUser(userId, async (db) => (await db.query("DELETE FROM reminders WHERE user_id = $1", [userId])).rowCount ?? 0),
  };
}
