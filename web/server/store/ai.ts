/**
 * Conexiones de IA de la plataforma en la base, igual en SQLite y PostgreSQL (migraciones 0010 y 0019):
 * - cada conexión (hay varias por proveedor) lleva su llave cifrada con la clave de la plataforma (KeyRing, propósito
 *   ai-keys) y su AAD nombra a la conexión: una llave copiada a otra fila no abre. El orden de las filas es el orden de
 *   uso: la primera es la principal y las demás respaldan en ese orden;
 * - qué usa cada tarea (una fila) y el consumo de tokens por persona, día y conexión (solo conteos).
 */
import { randomBytes } from "node:crypto";
import type pg from "pg";
import type { DatabaseSync } from "node:sqlite";
import { AI_DEFAULT_SETTINGS, AI_PROVIDERS, aiSettingsSchema, type AiProvider, type AiPurpose, type AiSettings } from "../../shared/ai.js";
import { PLATFORM, UnreadableError, type KeyRing } from "../security/crypto.js";
import { noteUnreadable } from "./unreadable.js";

/** Llave del proveedor (o credenciales de la cuenta de servicio en Vertex). Nunca sale de la web. */
export type AiSecret = { apiKey?: string; credentials?: Record<string, unknown>; project?: string };
export type AiConnectionRow = {
  /** El nombre del proveedor en las conexiones que ya existían; `<proveedor>-<hex>` en las nuevas. */
  id: string;
  provider: AiProvider;
  name: string;
  secret: AiSecret;
  keyHint: string;
  location: string | null;
  model: string;
  models: string[];
  test: { ok: boolean; at: number; message: string } | null;
  updatedAt: number;
  updatedBy: string | null;
  /** La llave guardada no abre con la clave maestra actual: el proveedor no se usa y hay que volver a conectarlo. */
  unreadable?: true;
};
export type NewAiUsage = { userId: string; day: string; provider: string; model: string; connection?: string; purpose: AiPurpose; inputTokens: number; outputTokens: number; /** De los de entrada, los reutilizados de la caché del proveedor. */ cachedTokens?: number };
export type AiUsageEntry = NewAiUsage & { calls: number };

export interface AiStore {
  /** Conexiones en su orden de uso, con la llave descifrada (solo para el servidor). */
  aiConnections(): Promise<AiConnectionRow[]>;
  /** Crea la conexión al final del orden, o actualiza la que ya existe sin moverla. */
  saveAiConnection(row: Omit<AiConnectionRow, "updatedAt">): Promise<void>;
  deleteAiConnection(id: string): Promise<boolean>;
  /** Fija el orden de uso: lo que se nombra va primero y en ese orden; lo demás, detrás como estaba. */
  orderAiConnections(ids: string[]): Promise<void>;
  aiSettings(): Promise<AiSettings>;
  saveAiSettings(settings: AiSettings, by: string | null): Promise<void>;
  /** Cambia cada vez que cambia algo de lo anterior (otras instancias recargan sin reiniciar). */
  aiStamp(): Promise<string>;
  /** Suma una llamada al consumo de la persona en ese día, proveedor, modelo y uso. */
  addAiUsage(u: NewAiUsage): Promise<void>;
  aiUsage(sinceDay: string): Promise<AiUsageEntry[]>;
}

type Row = Record<string, unknown>;

/** La AAD de la llave de una conexión (la de las que venían de antes, con su id igual al proveedor, es la de siempre). */
export const aiConnectionAad = (id: string) => `ai-provider:${id}`;
const sealSecret = (keys: KeyRing, id: string, s: AiSecret) => keys.seal(PLATFORM, "ai-keys", aiConnectionAad(id), JSON.stringify(s));
const openSecret = (keys: KeyRing, id: string, b: Uint8Array) => JSON.parse(keys.open(PLATFORM, "ai-keys", aiConnectionAad(id), Buffer.from(b)).toString("utf8")) as AiSecret;
/** Id de una conexión nueva: el proveedor y un sufijo al azar. */
export const newAiConnectionId = (provider: AiProvider) => `${provider}-${randomBytes(4).toString("hex")}`;
/** Un id es de su proveedor si es su nombre (conexión anterior) o empieza con él y un guion. */
const idOfProvider = (id: string, provider: AiProvider) => id === provider || id.startsWith(`${provider}-`);
const isProvider = (v: unknown): v is AiProvider => AI_PROVIDERS.includes(v as AiProvider);
const tokens = (n: number) => Math.max(0, Math.round(Number.isFinite(n) ? n : 0));

function parseSettings(raw: unknown): AiSettings {
  const v = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  const r = aiSettingsSchema.safeParse({ ...AI_DEFAULT_SETTINGS, ...(v as object) });
  return r.success ? r.data : AI_DEFAULT_SETTINGS;
}

/** Una llave que no abre con la clave actual se marca (`unreadable`) en vez de tumbar la lista: el panel pide reconectarla. */
function toRow(keys: KeyRing, r: Row, num: (v: unknown) => number): AiConnectionRow | null {
  if (!isProvider(r.provider)) return null;
  const provider = r.provider;
  const id = String(r.id);
  if (!idOfProvider(id, provider)) return null;
  const models = typeof r.models === "string" ? (JSON.parse(r.models) as unknown) : r.models;
  let secret: AiSecret | null = null;
  try {
    secret = openSecret(keys, id, r.secret as Uint8Array);
  } catch (e) {
    if (!(e instanceof UnreadableError)) throw e;
    noteUnreadable("ai_connections", [id]);
  }
  return {
    id,
    provider,
    name: String(r.name),
    secret: secret ?? {},
    ...(secret ? {} : { unreadable: true as const }),
    keyHint: String(r.key_hint),
    location: r.location ? String(r.location) : null,
    model: String(r.model),
    models: Array.isArray(models) ? models.map(String) : [],
    test: r.test_at === null || r.test_at === undefined ? null : { ok: Boolean(r.test_ok), at: num(r.test_at), message: String(r.test_message ?? "") },
    updatedAt: num(r.updated_at),
    updatedBy: r.updated_by ? String(r.updated_by) : null,
  };
}

const toUsage = (r: Row): AiUsageEntry => ({
  userId: String(r.user_id),
  day: String(r.day),
  provider: String(r.provider),
  model: String(r.model),
  connection: String(r.connection ?? ""),
  purpose: r.purpose as AiPurpose,
  calls: Number(r.calls),
  inputTokens: Number(r.input_tokens),
  cachedTokens: Number(r.cached_tokens ?? 0),
  outputTokens: Number(r.output_tokens),
});

export function sqliteAiStore(db: DatabaseSync, keys: KeyRing): AiStore {
  return {
    async aiConnections() {
      return (db.prepare("SELECT * FROM ai_connections ORDER BY position, id").all() as Row[]).map((r) => toRow(keys, r, Number)).filter((r): r is AiConnectionRow => r !== null);
    },
    async saveAiConnection(p) {
      db.prepare(
        `INSERT INTO ai_connections (id, provider, name, position, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by)
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM ai_connections), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, secret = excluded.secret, key_hint = excluded.key_hint, location = excluded.location, model = excluded.model,
           models = excluded.models, test_ok = excluded.test_ok, test_at = excluded.test_at, test_message = excluded.test_message,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      ).run(
        p.id,
        p.provider,
        p.name,
        sealSecret(keys, p.id, p.secret),
        p.keyHint,
        p.location,
        p.model,
        JSON.stringify(p.models),
        p.test ? (p.test.ok ? 1 : 0) : null,
        p.test?.at ?? null,
        p.test?.message ?? null,
        Date.now(),
        p.updatedBy,
      );
    },
    async deleteAiConnection(id) {
      return Number(db.prepare("DELETE FROM ai_connections WHERE id = ?").run(id).changes) > 0;
    },
    async orderAiConnections(ids) {
      const rest = (db.prepare("SELECT id FROM ai_connections ORDER BY position, id").all() as Row[]).map((r) => String(r.id));
      const order = [...new Set([...ids, ...rest])].filter((id) => rest.includes(id));
      const now = Date.now();
      db.exec("BEGIN IMMEDIATE");
      try {
        const up = db.prepare("UPDATE ai_connections SET position = ?, updated_at = ? WHERE id = ? AND position <> ?");
        order.forEach((id, i) => up.run(i, now, id, i));
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    async aiSettings() {
      const r = db.prepare("SELECT settings FROM ai_settings WHERE id = 1").get() as Row | undefined;
      return r ? parseSettings(r.settings) : AI_DEFAULT_SETTINGS;
    },
    async saveAiSettings(settings, by) {
      db.prepare(
        "INSERT INTO ai_settings (id, settings, updated_at, updated_by) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
      ).run(JSON.stringify(settings), Date.now(), by);
    },
    async aiStamp() {
      const p = db.prepare("SELECT count(*) AS n, COALESCE(max(updated_at), 0) AS t FROM ai_connections").get() as Row;
      const s = db.prepare("SELECT COALESCE(max(updated_at), 0) AS t FROM ai_settings").get() as Row;
      return `${Number(p.n)}:${Number(p.t)}:${Number(s.t)}`;
    },
    async addAiUsage(u) {
      db.prepare(
        `INSERT INTO ai_usage (user_id, day, provider, model, connection, purpose, calls, input_tokens, output_tokens, cached_tokens) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(user_id, day, provider, model, connection, purpose) DO UPDATE SET calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens, cached_tokens = cached_tokens + excluded.cached_tokens`,
      ).run(u.userId, u.day, u.provider.slice(0, 40), u.model.slice(0, 120), (u.connection ?? "").slice(0, 80), u.purpose, tokens(u.inputTokens), tokens(u.outputTokens), tokens(u.cachedTokens ?? 0));
    },
    async aiUsage(sinceDay) {
      return (db.prepare("SELECT * FROM ai_usage WHERE day >= ? ORDER BY day").all(sinceDay) as Row[]).map(toUsage);
    },
  };
}

export function postgresAiStore(pool: pg.Pool, keys: KeyRing): AiStore {
  const ms = (v: unknown) => (v instanceof Date ? v.getTime() : Number(v));
  return {
    async aiConnections() {
      return ((await pool.query("SELECT * FROM ai_connections ORDER BY position, id")).rows as Row[]).map((r) => toRow(keys, r, ms)).filter((r): r is AiConnectionRow => r !== null);
    },
    async saveAiConnection(p) {
      await pool.query(
        `INSERT INTO ai_connections (id, provider, name, position, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by)
         VALUES ($1, $2, $3, (SELECT COALESCE(MAX(position) + 1, 0) FROM ai_connections), $4, $5, $6, $7, $8::jsonb, $9, $10, $11, now(), $12)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, secret = excluded.secret, key_hint = excluded.key_hint, location = excluded.location, model = excluded.model,
           models = excluded.models, test_ok = excluded.test_ok, test_at = excluded.test_at, test_message = excluded.test_message,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [
          p.id,
          p.provider,
          p.name,
          sealSecret(keys, p.id, p.secret),
          p.keyHint,
          p.location,
          p.model,
          JSON.stringify(p.models),
          p.test ? p.test.ok : null,
          p.test ? new Date(p.test.at) : null,
          p.test?.message ?? null,
          p.updatedBy,
        ],
      );
    },
    async deleteAiConnection(id) {
      return ((await pool.query("DELETE FROM ai_connections WHERE id = $1", [id])).rowCount ?? 0) > 0;
    },
    async orderAiConnections(ids) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const rest = ((await c.query("SELECT id FROM ai_connections ORDER BY position, id FOR UPDATE")).rows as Row[]).map((r) => String(r.id));
        const order = [...new Set([...ids, ...rest])].filter((id) => rest.includes(id));
        for (const [i, id] of order.entries()) await c.query("UPDATE ai_connections SET position = $1, updated_at = now() WHERE id = $2 AND position <> $1", [i, id]);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    },
    async aiSettings() {
      const r = (await pool.query("SELECT settings FROM ai_settings WHERE id = 1")).rows[0] as Row | undefined;
      return r ? parseSettings(r.settings) : AI_DEFAULT_SETTINGS;
    },
    async saveAiSettings(settings, by) {
      await pool.query(
        "INSERT INTO ai_settings (id, settings, updated_at, updated_by) VALUES (1, $1::jsonb, now(), $2) ON CONFLICT (id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
        [JSON.stringify(settings), by],
      );
    },
    async aiStamp() {
      const r = (
        await pool.query(
          "SELECT (SELECT count(*) FROM ai_connections) AS n, (SELECT COALESCE(max(updated_at), 'epoch') FROM ai_connections) AS p, (SELECT COALESCE(max(updated_at), 'epoch') FROM ai_settings) AS s",
        )
      ).rows[0] as Row;
      return `${Number(r.n)}:${ms(r.p)}:${ms(r.s)}`;
    },
    async addAiUsage(u) {
      await pool.query(
        `INSERT INTO ai_usage (user_id, day, provider, model, connection, purpose, calls, input_tokens, output_tokens, cached_tokens) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9)
         ON CONFLICT (user_id, day, provider, model, connection, purpose) DO UPDATE SET calls = ai_usage.calls + 1, input_tokens = ai_usage.input_tokens + excluded.input_tokens, output_tokens = ai_usage.output_tokens + excluded.output_tokens, cached_tokens = ai_usage.cached_tokens + excluded.cached_tokens`,
        [u.userId, u.day, u.provider.slice(0, 40), u.model.slice(0, 120), (u.connection ?? "").slice(0, 80), u.purpose, tokens(u.inputTokens), tokens(u.outputTokens), tokens(u.cachedTokens ?? 0)],
      );
    },
    async aiUsage(sinceDay) {
      return ((await pool.query("SELECT * FROM ai_usage WHERE day >= $1 ORDER BY day", [sinceDay])).rows as Row[]).map(toUsage);
    },
  };
}
