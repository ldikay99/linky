/**
 * Almacenamiento en SQLite (node:sqlite, sin dependencias nativas extra): el predeterminado en el equipo de una persona.
 * Todo el contenido de la persona va cifrado (ver sealed.ts); en claro solo quedan ids, fechas y tipos.
 * El esquema sale de las migraciones de migrations/sqlite (ver migrate.ts).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { KeyRing } from "../security/crypto.js";
import { latestVersion, loadMigrations, pending, type Applied, type MigrationResult } from "./migrate.js";
import { BM25 } from "../memory/terms.js";
import { memoryIndex, queryTerms, sealer, type MemoryIndex } from "./sealed.js";
import { accessStore } from "./access.js";
import { readable, readableOne } from "./unreadable.js";
import { keyStore } from "./keyCheck.js";
import { sqliteAiStore } from "./ai.js";
import { workStore, type Run } from "./work.js";
import { puenteStore } from "./puente.js";
import {
  huGrantsOf,
  MEMORY_SEARCH_MAX,
  THROTTLE_KEEP_MS,
  accountKeys,
  DEFAULT_REMINDER_HOUR,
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
const auditRow = (r: Row) => ({ id: Number(r.id), userId: r.user_id ? String(r.user_id) : null, action: String(r.action), detail: r.detail === null ? null : String(r.detail), at: Number(r.at) });

export const SQLITE_FILE = "linky-web.db";

/** Aplica las migraciones pendientes. Una base creada antes de las migraciones se reconoce: 0001 no le cambia nada. */
export function migrateSqlite(db: DatabaseSync, dir?: string): MigrationResult {
  const migrations = loadMigrations("sqlite", dir);
  const existing = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get());
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)");
  const applied = (db.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all() as Row[]).map(
    (r): Applied => ({ version: Number(r.version), name: String(r.name), checksum: String(r.checksum) }),
  );
  const todo = pending(migrations, applied);
  for (const m of todo) {
    // Cada migración con su registro en la misma transacción: o queda completa o no queda.
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)").run(m.version, m.name, m.checksum, Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`No se pudo aplicar la migración ${m.version} (${m.name}): ${(e as Error).message}`);
    }
  }
  return { applied: todo.map((m) => m.version), version: latestVersion(migrations), existing: existing && applied.length === 0 };
}

export function openSqliteStore(dataDir: string, keys: KeyRing): Store & { migration: MigrationResult } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, SQLITE_FILE));
  // Por conexión y fuera de transacción (no pueden ir en una migración).
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const migration = migrateSqlite(db);
  const sealed = sealer(keys);
  const now = () => Date.now();
  const buf = (v: unknown) => v as Uint8Array;

  const toUser = (r: Row): UserRow => ({
    id: String(r.id),
    name: String(r.name),
    email: r.email ? String(r.email) : null,
    role: r.role as Role,
    leaderId: r.chosen_leader_id ? String(r.chosen_leader_id) : null,
    leaderConfirmed: Boolean(r.chosen_leader_id && r.leader_confirmed),
    azureAccount: r.azure_account ? String(r.azure_account) : null,
    mustChangePassword: Number(r.must_change_password) === 1,
    permissionMode: r.permission_mode === "total" ? "total" : "normal",
    huProjects: huGrantsOf(r.hu_projects),
    createdAt: Number(r.created_at),
    disabledAt: r.disabled_at === null || r.disabled_at === undefined ? null : Number(r.disabled_at),
  });

  function userById(id: string): UserRow | null {
    const r = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
    return r ? toUser(r) : null;
  }
  const toFile = (userId: string, r: Row): FileRow => ({
    id: String(r.id),
    userId,
    name: sealed.fileName.open(userId, String(r.id), buf(r.name)),
    mediaType: String(r.media_type),
    kind: String(r.kind),
    size: Number(r.size),
    blob: r.blob ? String(r.blob) : null,
    digest: r.digest ? String(r.digest) : null,
    createdAt: Number(r.created_at),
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

  function fileUsage(userId: string): FileUsage {
    const r = db.prepare("SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS n FROM files WHERE user_id = ?").get(userId) as Row;
    return { bytes: Number(r.bytes), files: Number(r.n) };
  }
  const toMemory = (userId: string, r: Row): MemoryRow => ({
    id: String(r.id),
    kind: r.kind as MemoryKind,
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    text: sealed.memoryText.open(userId, String(r.id), buf(r.text)),
    vector: r.vector ? sealed.memoryVector.open(userId, String(r.id), buf(r.vector)) : null,
    createdAt: Number(r.created_at),
  });
  function writeTerms(userId: string, id: string, idx: MemoryIndex) {
    const insert = db.prepare("INSERT OR IGNORE INTO memory_terms (memory_id, user_id, term, tf) VALUES (?, ?, ?, ?)");
    idx.terms.forEach((term, i) => insert.run(id, userId, term, idx.tf[i]));
  }
  const cap = (n: number | undefined) => Math.max(0, Math.min(MEMORY_SEARCH_MAX, Math.floor(n ?? 0)));

  /** Ejecuta en una transacción (BEGIN IMMEDIATE: nadie más escribe entre la comprobación y la escritura). */
  function tx<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  const toReminderPrefs = (r: Row | undefined): ReminderPrefs => ({
    enabled: r ? Number(r.enabled) === 1 : true,
    hour: r ? String(r.hour) : DEFAULT_REMINDER_HOUR,
    lastRunDay: r?.last_run_day ? String(r.last_run_day) : null,
    lastCheckedAt: r?.last_checked_at === null || r?.last_checked_at === undefined ? null : Number(r.last_checked_at),
  });
  const reasonsText = (r: ReminderReason[]) => (["ripor", "azure"] as const).filter((x) => r.includes(x)).join(",");
  const reminderPrefs = (userId: string) => toReminderPrefs(db.prepare("SELECT * FROM reminder_prefs WHERE user_id = ?").get(userId) as Row | undefined);

  function deleteSession(idHash: string) {
    db.prepare("DELETE FROM sessions WHERE id_hash = ?").run(idHash);
  }

  const run: Run = async (_userId, sql, params) => {
    const st = db.prepare(sql.replace(/\$(\d+)/g, "?$1"));
    if (/^SELECT/.test(sql)) return { rows: st.all(...(params as string[])) as Row[], count: 0 };
    return { rows: [], count: Number(st.run(...(params as string[])).changes) };
  };

  const access = accessStore(async (sql, params) => {
    const st = db.prepare(sql.replace(/\$(\d+)/g, "?$1"));
    if (/^SELECT/.test(sql)) return { rows: st.all(...(params as string[])) as Row[], count: 0 };
    return { rows: [], count: Number(st.run(...(params as string[])).changes) };
  });

  const store: Store & { migration: MigrationResult } = {
    ...access,
    backend: "sqlite",
    migration,
    close: async () => db.close(),
    ...sqliteAiStore(db, keys),
    ...workStore(run, keys),
    ...puenteStore(run, keys),
    ...keyStore(run, keys),

    async audit(userId, action, detail) {
      db.prepare("INSERT INTO audit (user_id, action, detail, at) VALUES (?, ?, ?, ?)").run(userId, action, detail ?? null, now());
    },

    async auditEntries(limit) {
      return (db.prepare("SELECT id, user_id, action, detail, at FROM audit ORDER BY at DESC, id DESC LIMIT ?").all(limit) as Row[]).map(auditRow);
    },

    async auditOf(actions, limit) {
      if (!actions.length) return [];
      return (db.prepare(`SELECT id, user_id, action, detail, at FROM audit WHERE action IN (${actions.map(() => "?").join(", ")}) ORDER BY at DESC, id DESC LIMIT ?`).all(...actions, limit) as Row[]).map(auditRow);
    },

    async usersWithAudit(actions) {
      if (!actions.length) return new Set();
      const rows = db.prepare(`SELECT DISTINCT user_id FROM audit WHERE user_id IS NOT NULL AND action IN (${actions.map(() => "?").join(", ")})`).all(...actions) as Row[];
      return new Set(rows.map((r) => String(r.user_id)));
    },

    async addSecretAccess(entries) {
      if (!entries.length) return;
      const ins = db.prepare("INSERT INTO secret_access (user_id, actor, pid, secret, action, result, backend, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      tx(() => {
        for (const e of entries) ins.run(e.userId, e.actor, e.pid, e.secret, e.action, e.result, e.backend, e.at);
      });
    },

    async secretAccessEntries(limit) {
      return (db.prepare("SELECT * FROM secret_access ORDER BY at DESC, id DESC LIMIT ?").all(limit) as Row[]).map((r) => ({
        id: Number(r.id),
        userId: r.user_id ? String(r.user_id) : null,
        actor: r.actor as SecretAccessRow["actor"],
        pid: r.pid === null ? null : Number(r.pid),
        secret: String(r.secret),
        action: r.action as SecretAccessRow["action"],
        result: r.result as SecretAccessRow["result"],
        backend: String(r.backend),
        at: Number(r.at),
      }));
    },

    // ---- usuarios
    userIds: async () => (db.prepare("SELECT id FROM users").all() as Row[]).map((r) => String(r.id)),
    userById: async (id) => userById(id),
    async userByEmail(email) {
      const r = db.prepare("SELECT * FROM users WHERE lower(email) = lower(?)").get(email) as Row | undefined;
      return r ? toUser(r) : null;
    },
    async listUsers() {
      return (db.prepare("SELECT * FROM users ORDER BY created_at").all() as Row[]).map(toUser);
    },
    async owner() {
      const r = db.prepare("SELECT * FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1").get() as Row | undefined;
      return r ? toUser(r) : null;
    },
    async createUser(name, email, role) {
      const id = randomUUID();
      db.prepare("INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, email?.toLowerCase() ?? null, role, now());
      return userById(id)!;
    },
    async confirmLeader(id, leaderId, yes) {
      return db.prepare(`UPDATE users SET ${yes ? "leader_confirmed = 1" : "leader_confirmed = 0, chosen_leader_id = NULL"} WHERE id = ? AND chosen_leader_id = ?`).run(id, leaderId).changes > 0;
    },
    async updateUser(id, patch) {
      if (patch.name) db.prepare("UPDATE users SET name = ? WHERE id = ?").run(patch.name, id);
      if (patch.email !== undefined) db.prepare("UPDATE users SET email = ? WHERE id = ?").run(patch.email?.toLowerCase() ?? null, id);
      if (patch.role) db.prepare("UPDATE users SET role = ? WHERE id = ?").run(patch.role, id);
      if (patch.disabledAt !== undefined) db.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(patch.disabledAt, id);
      if (patch.leaderId !== undefined) db.prepare("UPDATE users SET leader_confirmed = CASE WHEN chosen_leader_id IS ? THEN leader_confirmed ELSE 0 END, chosen_leader_id = ? WHERE id = ?").run(patch.leaderId, patch.leaderId, id);
      if (patch.leaderConfirmed !== undefined) db.prepare("UPDATE users SET leader_confirmed = ? WHERE id = ?").run(patch.leaderConfirmed ? 1 : 0, id);
      if (patch.azureAccount !== undefined) db.prepare("UPDATE users SET azure_account = ? WHERE id = ?").run(patch.azureAccount, id);
      if (patch.huProjects !== undefined) db.prepare("UPDATE users SET hu_projects = ? WHERE id = ?").run(JSON.stringify(patch.huProjects), id);
      if (patch.permissionMode) db.prepare("UPDATE users SET permission_mode = ? WHERE id = ?").run(patch.permissionMode, id);
      if (patch.mustChangePassword !== undefined) db.prepare("UPDATE users SET must_change_password = ? WHERE id = ?").run(patch.mustChangePassword ? 1 : 0, id);
    },

    // ---- contraseñas e intentos fallidos
    async passwordHash(userId) {
      const r = db.prepare("SELECT password_hash FROM credentials WHERE user_id = ?").get(userId) as Row | undefined;
      return r ? String(r.password_hash) : null;
    },
    async setPassword(userId, hash) {
      db.prepare("INSERT INTO credentials (user_id, password_hash, changed_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET password_hash = excluded.password_hash, changed_at = excluded.changed_at").run(
        userId,
        hash,
        now(),
      );
    },
    async throttle(key) {
      const r = db.prepare("SELECT failures, last_failure_at, locked_until FROM auth_throttle WHERE key = ?").get(key) as Row | undefined;
      return r ? { failures: Number(r.failures), lastFailureAt: Number(r.last_failure_at), lockedUntil: r.locked_until === null ? null : Number(r.locked_until) } : null;
    },
    async addFailure(key, resetMs) {
      const t = now();
      // Un solo INSERT … ON CONFLICT: dos intentos simultáneos suman los dos.
      const r = db
        .prepare(
          "INSERT INTO auth_throttle (key, failures, last_failure_at) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET failures = CASE WHEN auth_throttle.last_failure_at < ? THEN 1 ELSE auth_throttle.failures + 1 END, last_failure_at = excluded.last_failure_at RETURNING failures",
        )
        .get(key, t, t - resetMs) as Row;
      return Number(r.failures);
    },
    async lockThrottle(key, until) {
      db.prepare("UPDATE auth_throttle SET locked_until = ? WHERE key = ?").run(until, key);
    },
    async clearThrottle(key) {
      db.prepare("DELETE FROM auth_throttle WHERE key = ?").run(key);
    },
    async accountThrottle(hash) {
      const r = db.prepare("SELECT SUM(CASE WHEN key LIKE 'par:%' THEN 0 ELSE failures END) AS failures, MAX(last_failure_at) AS last, MAX(locked_until) AS until FROM auth_throttle WHERE key = ? OR key LIKE ? OR key LIKE ?").get(...accountKeys(hash)) as Row;
      return r.last === null ? null : { failures: Number(r.failures), lastFailureAt: Number(r.last), lockedUntil: r.until === null ? null : Number(r.until) };
    },
    async clearAccountThrottle(hash) {
      db.prepare("DELETE FROM auth_throttle WHERE key = ? OR key LIKE ? OR key LIKE ?").run(...accountKeys(hash));
    },

    // ---- sesiones
    async createSession(idHash, userId, csrfHash, ttlMs) {
      const t = now();
      db.prepare("INSERT INTO sessions (id_hash, user_id, csrf_hash, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)").run(idHash, userId, csrfHash, t, t + ttlMs, t);
    },
    async session(idHash, idleMs) {
      const r = db.prepare("SELECT user_id, csrf_hash, expires_at, last_seen FROM sessions WHERE id_hash = ?").get(idHash) as Row | undefined;
      if (!r) return null;
      const t = now();
      if (Number(r.expires_at) < t || Number(r.last_seen) < t - idleMs) {
        deleteSession(idHash);
        return null;
      }
      db.prepare("UPDATE sessions SET last_seen = ? WHERE id_hash = ?").run(t, idHash);
      return { userId: String(r.user_id), csrfHash: String(r.csrf_hash), expiresAt: Number(r.expires_at), lastSeen: t };
    },
    deleteSession: async (idHash) => deleteSession(idHash),
    async deleteSessions(userId, exceptHash) {
      return Number(db.prepare("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?").run(userId, exceptHash ?? "").changes);
    },
    async purgeExpired(idleMs) {
      const t = now();
      db.prepare("DELETE FROM sessions WHERE expires_at < ? OR last_seen < ?").run(t, t - idleMs);
      db.prepare("DELETE FROM auth_throttle WHERE last_failure_at < ? AND (locked_until IS NULL OR locked_until < ?)").run(t - THROTTLE_KEEP_MS, t);
      await access.purgeAccess();
    },

    // ---- conversaciones
    async listConversations(userId) {
      const rows = db.prepare("SELECT id, title, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200").all(userId) as Row[];
      return readable("conversations", rows, (r) => ({ id: String(r.id), title: sealed.title.open(userId, String(r.id), buf(r.title)), updatedAt: Number(r.updated_at) }));
    },
    async createConversation(userId, title) {
      const id = randomUUID();
      const t = now();
      db.prepare("INSERT INTO conversations (id, user_id, title, transcript, history, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        id,
        userId,
        sealed.title.seal(userId, id, title),
        sealed.transcript.seal(userId, id, []),
        sealed.history.seal(userId, id, { messages: [], previews: {} } satisfies StoredHistory),
        t,
        t,
      );
      return id;
    },
    async conversation(userId, id) {
      const r = db.prepare("SELECT * FROM conversations WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
      return readableOne("conversations", r, (r) => ({
        title: sealed.title.open(userId, id, buf(r.title)),
        transcript: sealed.transcript.open(userId, id, buf(r.transcript)),
        history: sealed.history.open(userId, id, buf(r.history)),
        updatedAt: Number(r.updated_at),
      }));
    },
    async saveConversation(userId, id, data) {
      db.prepare("UPDATE conversations SET transcript = ?, history = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
        sealed.transcript.seal(userId, id, data.transcript),
        sealed.history.seal(userId, id, data.history),
        now(),
        id,
        userId,
      );
    },
    async renameConversation(userId, id, title) {
      const r = db.prepare("UPDATE conversations SET title = ? WHERE id = ? AND user_id = ?").run(sealed.title.seal(userId, id, title), id, userId);
      return Number(r.changes) === 1;
    },
    async deleteConversation(userId, id) {
      return Number(db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(id, userId).changes) === 1;
    },
    conversationIds: async (userId) => (db.prepare("SELECT id FROM conversations WHERE user_id = ?").all(userId) as Row[]).map((r) => String(r.id)),
    async deleteUserData(userId) {
      db.exec("BEGIN");
      try {
        // La memoria primero: los fragmentos de conversación se contarían como borrados en cascada sin aparecer aquí.
        // Su índice de términos se iría en cascada; se borra explícito para no depender de ella.
        db.prepare("DELETE FROM memory_terms WHERE user_id = ?").run(userId);
        const memories = Number(db.prepare("DELETE FROM memories WHERE user_id = ?").run(userId).changes);
        const conversations = Number(db.prepare("DELETE FROM conversations WHERE user_id = ?").run(userId).changes);
        const files = Number(db.prepare("DELETE FROM files WHERE user_id = ?").run(userId).changes);
        db.prepare("DELETE FROM reminders WHERE user_id = ?").run(userId);
        db.prepare("DELETE FROM reminder_prefs WHERE user_id = ?").run(userId);
        db.prepare("DELETE FROM leader_requests WHERE from_user = ?").run(userId);
        for (const t of ["automation_runs", "automations", "automation_templates", "notices"]) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(userId);
        db.prepare("DELETE FROM people_messages WHERE from_user = ?").run(userId);
        for (const t of ["connect_codes", "google_bridges", "google_data", "google_tasks", "sheets", "chat_spaces"]) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(userId);
        db.exec("COMMIT");
        return { conversations, memories, files };
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    // ---- archivos
    async addFile(f, quota) {
      return tx(() => {
        if (quota) {
          const usage = fileUsage(f.userId);
          if (usage.files + 1 > quota.maxFiles) return { ok: false, exceeded: "files", usage } as const;
          if (usage.bytes + f.size > quota.maxBytes) return { ok: false, exceeded: "bytes", usage } as const;
        }
        db.prepare("INSERT INTO files (id, user_id, name, media_type, kind, size, blob, digest, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)").run(
          f.id,
          f.userId,
          sealed.fileName.seal(f.userId, f.id, f.name),
          f.mediaType,
          f.kind,
          f.size,
          f.blob,
          f.digest,
          f.createdAt,
        );
        return { ok: true } as const;
      });
    },
    async file(userId, id) {
      const r = db.prepare("SELECT * FROM files WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
      return readableOne("files", r, (r) => toFile(userId, r));
    },
    fileUsage: async (userId) => fileUsage(userId),
    async linkFiles(userId, conversationId, fileIds) {
      if (!fileIds.length) return 0;
      const r = db
        .prepare(
          `INSERT OR IGNORE INTO file_links (file_id, conversation_id, user_id, created_at)
           SELECT f.id, c.id, f.user_id, ? FROM files f JOIN conversations c ON c.id = ? AND c.user_id = f.user_id
           WHERE f.user_id = ? AND f.id IN (SELECT value FROM json_each(?))`,
        )
        .run(now(), conversationId, userId, JSON.stringify(fileIds));
      return Number(r.changes);
    },
    conversationFiles: async (userId, conversationId) =>
      (db.prepare("SELECT file_id FROM file_links WHERE user_id = ? AND conversation_id = ?").all(userId, conversationId) as Row[]).map((r) => String(r.file_id)),
    linkedFiles: async (userId, o) =>
      readable(
        "files",
        db
          .prepare(
            `SELECT f.*, l.conversation_id, coalesce(d.root_id, f.id) AS root_id, coalesce(d.version, 1) AS version
             FROM file_links l JOIN files f ON f.id = l.file_id AND f.user_id = l.user_id LEFT JOIN file_docs d ON d.file_id = f.id AND d.user_id = f.user_id
             WHERE l.user_id = $user AND ($chat IS NULL OR l.conversation_id = $chat) ORDER BY f.created_at DESC, coalesce(d.version, 1) DESC, f.id LIMIT $limit`,
          )
          .all({ $user: userId, $chat: o.conversationId ?? null, $limit: o.limit }) as Row[],
        (r) => ({ ...toFile(userId, r), conversationId: String(r.conversation_id), rootId: String(r.root_id), version: Number(r.version) }),
      ),
    async addFileDoc(d) {
      db.prepare("INSERT INTO file_docs (file_id, user_id, root_id, from_id, version, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(d.fileId, d.userId, d.rootId, d.fromId, d.version, sealed.fileDoc.seal(d.userId, d.fileId, d.body), d.createdAt);
    },
    async fileDoc(userId, fileId) {
      const r = db.prepare("SELECT * FROM file_docs WHERE user_id = ? AND file_id = ?").get(userId, fileId) as Row | undefined;
      return readableOne("file_docs", r, (r) => toDoc(userId, r), docKey);
    },
    fileVersions: async (userId, rootId) => readable("file_docs", db.prepare("SELECT * FROM file_docs WHERE user_id = ? AND root_id = ? ORDER BY created_at, version").all(userId, rootId) as Row[], (r) => toDoc(userId, r), docKey),
    async purgeFiles(userId, rule) {
      const only = rule.only ? " AND id IN (SELECT value FROM json_each(?))" : "";
      const params: Array<string | number> = [userId, rule.expireBefore, rule.orphanBefore];
      if (rule.only) params.push(JSON.stringify(rule.only));
      const rows = db
        .prepare(
          `DELETE FROM files WHERE user_id = ? AND (created_at < ? OR (blob IS NOT NULL AND keep_unlinked = 0 AND created_at < ?
             AND NOT EXISTS (SELECT 1 FROM file_links l WHERE l.file_id = files.id)))${only} RETURNING id, blob`,
        )
        .all(...params) as Row[];
      return rows.map((r) => ({ id: String(r.id), blob: r.blob ? String(r.blob) : null }));
    },
    legacyFiles: async (userId) => readable("files", db.prepare("SELECT * FROM files WHERE user_id = ? AND blob IS NULL").all(userId) as Row[], (r) => toFile(userId, r)),
    async upgradeFile(userId, id, blob, digest, keepUnlinked) {
      const r = db
        .prepare("UPDATE files SET blob = ?, digest = ?, sha256 = NULL, keep_unlinked = ? WHERE id = ? AND user_id = ? AND blob IS NULL")
        .run(blob, digest, keepUnlinked ? 1 : 0, id, userId);
      return Number(r.changes) === 1;
    },
    fileBlobs: async (userId) => (db.prepare("SELECT blob FROM files WHERE user_id = ? AND blob IS NOT NULL").all(userId) as Row[]).map((r) => String(r.blob)),

    // ---- memoria
    async addMemory(m) {
      const idx = memoryIndex(sealed, m.userId, m.kind, m.text);
      tx(() => {
        db.prepare("INSERT INTO memories (id, user_id, kind, conversation_id, text, vector, created_at, terms, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
          m.id,
          m.userId,
          m.kind,
          m.conversationId,
          sealed.memoryText.seal(m.userId, m.id, m.text),
          m.vector ? sealed.memoryVector.seal(m.userId, m.id, m.vector) : null,
          now(),
          idx.length,
          idx.digest,
        );
        writeTerms(m.userId, m.id, idx);
      });
    },
    async updateFact(userId, id, text, vector) {
      const idx = memoryIndex(sealed, userId, "fact", text);
      let ok = false;
      tx(() => {
        ok =
          Number(
            db
              .prepare("UPDATE memories SET text = ?, vector = ?, created_at = ?, terms = ?, digest = ? WHERE id = ? AND user_id = ? AND kind = 'fact'")
              .run(sealed.memoryText.seal(userId, id, text), vector ? sealed.memoryVector.seal(userId, id, vector) : null, now(), idx.length, idx.digest, id, userId).changes,
          ) === 1;
        if (!ok) return;
        db.prepare("DELETE FROM memory_terms WHERE memory_id = ? AND user_id = ?").run(id, userId);
        writeTerms(userId, id, idx);
      });
      return ok;
    },
    async memories(userId, kind, limit = 5000) {
      const rows = (
        kind
          ? db.prepare("SELECT * FROM memories WHERE user_id = ? AND kind = ? ORDER BY created_at DESC LIMIT ?").all(userId, kind, limit)
          : db.prepare("SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit)
      ) as Row[];
      return readable("memories", rows, (r) => toMemory(userId, r));
    },
    async searchMemories(userId, query, opts) {
      const terms = queryTerms(sealed, userId, query);
      const limit = cap(opts.limit);
      const recent = cap(opts.recent);
      if ((!terms.length || !limit) && !recent) return [];
      const params = { user: userId, kind: opts.kind ?? null, exclude: opts.excludeConversation ?? null };
      const filter = "m.user_id = $user AND ($kind IS NULL OR m.kind = $kind) AND ($exclude IS NULL OR m.conversation_id IS NOT $exclude)";
      const { k1, b } = BM25;
      const out: MemoryCandidate[] = [];
      if (terms.length && limit) {
        // La misma consulta BM25 que en PostgreSQL (ver postgres.ts).
        const rows = db
          .prepare(
            `WITH q(term) AS (SELECT unhex(value) FROM json_each($terms)), stats AS (
               SELECT count(*) * 1.0 AS n, COALESCE(NULLIF(avg(m.terms), 0), 1) * 1.0 AS avgdl FROM memories m WHERE ${filter} AND m.terms IS NOT NULL
             ), hits AS (
               SELECT t.memory_id, t.term, t.tf * 1.0 AS tf, m.terms * 1.0 AS len
               FROM memory_terms t JOIN memories m ON m.id = t.memory_id
               WHERE t.user_id = $user AND t.term IN (SELECT term FROM q) AND ${filter} AND m.terms IS NOT NULL
             ), df AS (
               SELECT term, count(*) * 1.0 AS df FROM hits GROUP BY term
             ), scored AS (
               SELECT h.memory_id, sum(ln(1 + (s.n - df.df + 0.5) / (df.df + 0.5)) * (h.tf * ${k1 + 1}) / (h.tf + ${k1} * (1 - ${b} + ${b} * h.len / s.avgdl))) AS score
               FROM hits h JOIN df USING (term) CROSS JOIN stats s GROUP BY h.memory_id
             )
             SELECT m.*, sc.score FROM scored sc JOIN memories m ON m.id = sc.memory_id AND m.user_id = $user
             ORDER BY sc.score DESC, m.created_at DESC, m.id LIMIT $limit OFFSET $offset`,
          )
          .all({ ...params, terms: JSON.stringify(terms.map((t) => t.toString("hex"))), limit, offset: Math.max(0, Math.floor(opts.offset ?? 0)) }) as Row[];
        out.push(...readable("memories", rows, (r) => ({ ...toMemory(userId, r), lexical: Number(r.score) })));
      }
      if (recent) {
        const seen = new Set(out.map((c) => c.id));
        const rows = db.prepare(`SELECT m.* FROM memories m WHERE ${filter} AND m.vector IS NOT NULL ORDER BY m.created_at DESC, m.id LIMIT $recent`).all({ ...params, recent }) as Row[];
        out.push(...readable("memories", rows.filter((r) => !seen.has(String(r.id))), (r) => ({ ...toMemory(userId, r), lexical: 0 })));
      }
      return out;
    },
    async findFact(userId, text) {
      const digest = memoryIndex(sealed, userId, "fact", text).digest;
      const r = db.prepare("SELECT id FROM memories WHERE user_id = ? AND digest = ? ORDER BY created_at LIMIT 1").get(userId, digest) as Row | undefined;
      return r ? String(r.id) : null;
    },
    async reindexMemories() {
      let indexed = 0;
      let failed = 0;
      let after = "";
      for (;;) {
        const rows = db.prepare("SELECT id, user_id, kind, text FROM memories WHERE terms IS NULL AND id > ? ORDER BY id LIMIT 200").all(after) as Row[];
        tx(() => {
          for (const r of rows) {
            const id = String(r.id);
            const userId = String(r.user_id);
            after = id;
            let idx: MemoryIndex;
            try {
              idx = memoryIndex(sealed, userId, r.kind as MemoryKind, sealed.memoryText.open(userId, id, buf(r.text)));
            } catch {
              failed++; // no se descifra: queda sin índice y se reintenta en el próximo arranque
              continue;
            }
            db.prepare("DELETE FROM memory_terms WHERE memory_id = ?").run(id);
            writeTerms(userId, id, idx);
            db.prepare("UPDATE memories SET terms = ?, digest = ? WHERE id = ?").run(idx.length, idx.digest, id);
            indexed++;
          }
        });
        if (rows.length < 200) break;
      }
      return { indexed, failed };
    },
    async countMemories(userId, kind) {
      return Number((db.prepare("SELECT COUNT(*) AS n FROM memories WHERE user_id = ? AND kind = ?").get(userId, kind) as Row).n);
    },
    async deleteMemory(userId, id) {
      return Number(db.prepare("DELETE FROM memories WHERE id = ? AND user_id = ? AND kind = 'fact'").run(id, userId).changes) === 1;
    },
    async deleteMemories(userId, kind) {
      return Number(db.prepare("DELETE FROM memories WHERE user_id = ? AND kind = ?").run(userId, kind).changes);
    },

    // ---- aprobaciones
    async addApproval(a) {
      db.prepare("INSERT INTO approvals (id, user_id, conversation_id, tool_call_id, tool_name, input, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)").run(
        a.id,
        a.userId,
        a.conversationId,
        a.toolCallId,
        a.toolName,
        sealed.approvalInput.seal(a.userId, a.id, a.input),
        now(),
      );
    },
    async approval(userId, id) {
      const r = db.prepare("SELECT * FROM approvals WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
      return readableOne("approvals", r, (r) => ({
        id,
        userId,
        conversationId: String(r.conversation_id),
        toolCallId: String(r.tool_call_id),
        toolName: String(r.tool_name),
        input: sealed.approvalInput.open(userId, id, buf(r.input)),
        status: String(r.status),
      }));
    },
    async updateApproval(userId, id, input) {
      const r = db.prepare("UPDATE approvals SET input = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(sealed.approvalInput.seal(userId, id, input), id, userId);
      return Number(r.changes) === 1;
    },
    async settleApproval(userId, id, status) {
      const r = db.prepare("UPDATE approvals SET status = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(status, id, userId);
      return Number(r.changes) === 1;
    },
    async pendingApprovals(userId, conversationId) {
      return (db.prepare("SELECT id FROM approvals WHERE user_id = ? AND conversation_id = ? AND status = 'pending'").all(userId, conversationId) as Row[]).map((r) => String(r.id));
    },

    // ---- recordatorios del registro diario
    async reminderPrefs(userId) {
      return reminderPrefs(userId);
    },
    async setReminderPrefs(userId, patch) {
      const cur = reminderPrefs(userId);
      db.prepare(
        "INSERT INTO reminder_prefs (user_id, enabled, hour) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET last_run_day = CASE WHEN hour = excluded.hour THEN last_run_day END, last_checked_at = CASE WHEN hour = excluded.hour THEN last_checked_at END, enabled = excluded.enabled, hour = excluded.hour",
      ).run(userId, (patch.enabled ?? cur.enabled) ? 1 : 0, patch.hour ?? cur.hour);
      return reminderPrefs(userId);
    },
    async addRequest(r) {
      const id = randomUUID();
      db.prepare("INSERT INTO leader_requests (id, from_user, to_user, body, created_at) VALUES (?, ?, ?, ?, ?)").run(id, r.fromUser, r.toUser, sealed.requestBody.seal(r.fromUser, id, { text: r.text, items: r.items }), now());
      return id;
    },
    async requests(userId, box, limit = 100) {
      const rows = db.prepare(`SELECT * FROM leader_requests WHERE ${box === "recibidas" ? "to_user" : "from_user"} = ? ORDER BY status <> 'pendiente', created_at DESC LIMIT ?`).all(userId, limit) as Row[];
      return readable("leader_requests", rows, (r): RequestRow => {
        const [id, fromUser] = [String(r.id), String(r.from_user)];
        return {
          id,
          fromUser,
          toUser: String(r.to_user),
          ...sealed.requestBody.open(fromUser, id, buf(r.body)),
          reply: r.reply ? sealed.requestReply.open(fromUser, id, buf(r.reply)) : null,
          status: r.status as RequestRow["status"],
          createdAt: Number(r.created_at),
          resolvedAt: r.resolved_at ? Number(r.resolved_at) : null,
        };
      });
    },
    async settleRequest(userId, id, status, reply) {
      const who = status === "retirada" ? "from_user" : "to_user";
      const row = db.prepare(`SELECT from_user FROM leader_requests WHERE id = ? AND ${who} = ? AND status = 'pendiente'`).get(id, userId) as Row | undefined;
      if (!row) return false;
      const answer = reply ? sealed.requestReply.seal(String(row.from_user), id, reply) : null;
      return Number(db.prepare("UPDATE leader_requests SET status = ?, reply = ?, resolved_at = ? WHERE id = ? AND status = 'pendiente'").run(status, answer, now(), id).changes) === 1;
    },

    async reminders(userId) {
      return (db.prepare("SELECT id, day, reasons, created_at FROM reminders WHERE user_id = ? ORDER BY day").all(userId) as Row[]).map(
        (r): ReminderRow => ({ id: String(r.id), day: String(r.day), reasons: String(r.reasons).split(",") as ReminderReason[], createdAt: Number(r.created_at) }),
      );
    },
    async syncReminders(userId, sync) {
      return tx(() => {
        const existing = new Set((db.prepare("SELECT day FROM reminders WHERE user_id = ?").all(userId) as Row[]).map((r) => String(r.day)));
        const wanted = new Set(sync.pending.map((p) => p.day));
        let created = 0;
        for (const p of sync.pending) {
          if (!existing.has(p.day)) created++;
          db.prepare("INSERT INTO reminders (id, user_id, day, reasons, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET reasons = excluded.reasons").run(
            randomUUID(),
            userId,
            p.day,
            reasonsText(p.reasons),
            now(),
          );
        }
        let resolved = 0;
        if (sync.resolve) {
          for (const day of existing) {
            if (wanted.has(day)) continue;
            db.prepare("DELETE FROM reminders WHERE user_id = ? AND day = ?").run(userId, day);
            resolved++;
          }
        }
        db.prepare(
          "INSERT INTO reminder_prefs (user_id, last_checked_at, last_run_day) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET last_checked_at = excluded.last_checked_at, last_run_day = COALESCE(excluded.last_run_day, last_run_day)",
        ).run(userId, sync.checkedAt, sync.runDay);
        return { created, resolved };
      });
    },
    async clearReminders(userId) {
      return Number(db.prepare("DELETE FROM reminders WHERE user_id = ?").run(userId).changes);
    },
  };
  return store;
}
