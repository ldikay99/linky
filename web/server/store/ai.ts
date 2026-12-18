/**
 * Proveedores de IA de la plataforma en la base, igual en SQLite y PostgreSQL (migración 0010):
 * - la llave de cada proveedor va cifrada con la clave de la plataforma (KeyRing, propósito ai-keys) y su AAD nombra
 *   al proveedor: una llave copiada a otra fila no abre;
 * - qué usa cada tarea (una fila) y el consumo de tokens por persona y día (solo conteos).
 */
import type pg from "pg";
import type { DatabaseSync } from "node:sqlite";
import { AI_DEFAULT_SETTINGS, AI_PROVIDERS, aiSettingsSchema, type AiProvider, type AiPurpose, type AiSettings } from "../../shared/ai.js";
import { PLATFORM, UnreadableError, type KeyRing } from "../security/crypto.js";
import { noteUnreadable } from "./unreadable.js";

/** Llave del proveedor (o credenciales de la cuenta de servicio en Vertex). Nunca sale de la web. */
export type AiSecret = { apiKey?: string; credentials?: Record<string, unknown>; project?: string };
export type AiProviderRow = {
  provider: AiProvider;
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
export type NewAiUsage = { userId: string; day: string; provider: string; model: string; purpose: AiPurpose; inputTokens: number; outputTokens: number };
export type AiUsageEntry = NewAiUsage & { calls: number };

export interface AiStore {
  /** Proveedores conectados, con la llave descifrada (solo para el servidor). */
  aiProviders(): Promise<AiProviderRow[]>;
  saveAiProvider(row: Omit<AiProviderRow, "updatedAt">): Promise<void>;
  deleteAiProvider(provider: AiProvider): Promise<boolean>;
  aiSettings(): Promise<AiSettings>;
  saveAiSettings(settings: AiSettings, by: string | null): Promise<void>;
  /** Cambia cada vez que cambia algo de lo anterior (otras instancias recargan sin reiniciar). */
  aiStamp(): Promise<string>;
  /** Suma una llamada al consumo de la persona en ese día, proveedor, modelo y uso. */
  addAiUsage(u: NewAiUsage): Promise<void>;
  aiUsage(sinceDay: string): Promise<AiUsageEntry[]>;
}

type Row = Record<string, unknown>;

const aad = (p: string) => `ai-provider:${p}`;
const sealSecret = (keys: KeyRing, p: AiProvider, s: AiSecret) => keys.seal(PLATFORM, "ai-keys", aad(p), JSON.stringify(s));
const openSecret = (keys: KeyRing, p: AiProvider, b: Uint8Array) => JSON.parse(keys.open(PLATFORM, "ai-keys", aad(p), Buffer.from(b)).toString("utf8")) as AiSecret;
const isProvider = (v: unknown): v is AiProvider => AI_PROVIDERS.includes(v as AiProvider);
const tokens = (n: number) => Math.max(0, Math.round(Number.isFinite(n) ? n : 0));

function parseSettings(raw: unknown): AiSettings {
  const v = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  const r = aiSettingsSchema.safeParse({ ...AI_DEFAULT_SETTINGS, ...(v as object) });
  return r.success ? r.data : AI_DEFAULT_SETTINGS;
}

/** Una llave que no abre con la clave actual se marca (`unreadable`) en vez de tumbar la lista: el panel pide reconectarla. */
function toRow(keys: KeyRing, r: Row, num: (v: unknown) => number): AiProviderRow | null {
  if (!isProvider(r.provider)) return null;
  const provider = r.provider;
  const models = typeof r.models === "string" ? (JSON.parse(r.models) as unknown) : r.models;
  let secret: AiSecret | null = null;
  try {
    secret = openSecret(keys, provider, r.secret as Uint8Array);
  } catch (e) {
    if (!(e instanceof UnreadableError)) throw e;
    noteUnreadable("ai_providers", [provider]);
  }
  return {
    provider,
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
  purpose: r.purpose as AiPurpose,
  calls: Number(r.calls),
  inputTokens: Number(r.input_tokens),
  outputTokens: Number(r.output_tokens),
});

export function sqliteAiStore(db: DatabaseSync, keys: KeyRing): AiStore {
  return {
    async aiProviders() {
      return (db.prepare("SELECT * FROM ai_providers ORDER BY provider").all() as Row[]).map((r) => toRow(keys, r, Number)).filter((r): r is AiProviderRow => r !== null);
    },
    async saveAiProvider(p) {
      db.prepare(
        `INSERT INTO ai_providers (provider, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET secret = excluded.secret, key_hint = excluded.key_hint, location = excluded.location, model = excluded.model,
           models = excluded.models, test_ok = excluded.test_ok, test_at = excluded.test_at, test_message = excluded.test_message,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      ).run(
        p.provider,
        sealSecret(keys, p.provider, p.secret),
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
    async deleteAiProvider(provider) {
      return Number(db.prepare("DELETE FROM ai_providers WHERE provider = ?").run(provider).changes) > 0;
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
      const p = db.prepare("SELECT count(*) AS n, COALESCE(max(updated_at), 0) AS t FROM ai_providers").get() as Row;
      const s = db.prepare("SELECT COALESCE(max(updated_at), 0) AS t FROM ai_settings").get() as Row;
      return `${Number(p.n)}:${Number(p.t)}:${Number(s.t)}`;
    },
    async addAiUsage(u) {
      db.prepare(
        `INSERT INTO ai_usage (user_id, day, provider, model, purpose, calls, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(user_id, day, provider, model, purpose) DO UPDATE SET calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`,
      ).run(u.userId, u.day, u.provider.slice(0, 40), u.model.slice(0, 120), u.purpose, tokens(u.inputTokens), tokens(u.outputTokens));
    },
    async aiUsage(sinceDay) {
      return (db.prepare("SELECT * FROM ai_usage WHERE day >= ? ORDER BY day").all(sinceDay) as Row[]).map(toUsage);
    },
  };
}

export function postgresAiStore(pool: pg.Pool, keys: KeyRing): AiStore {
  const ms = (v: unknown) => (v instanceof Date ? v.getTime() : Number(v));
  return {
    async aiProviders() {
      return ((await pool.query("SELECT * FROM ai_providers ORDER BY provider")).rows as Row[]).map((r) => toRow(keys, r, ms)).filter((r): r is AiProviderRow => r !== null);
    },
    async saveAiProvider(p) {
      await pool.query(
        `INSERT INTO ai_providers (provider, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, now(), $10)
         ON CONFLICT (provider) DO UPDATE SET secret = excluded.secret, key_hint = excluded.key_hint, location = excluded.location, model = excluded.model,
           models = excluded.models, test_ok = excluded.test_ok, test_at = excluded.test_at, test_message = excluded.test_message,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [
          p.provider,
          sealSecret(keys, p.provider, p.secret),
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
    async deleteAiProvider(provider) {
      return ((await pool.query("DELETE FROM ai_providers WHERE provider = $1", [provider])).rowCount ?? 0) > 0;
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
          "SELECT (SELECT count(*) FROM ai_providers) AS n, (SELECT COALESCE(max(updated_at), 'epoch') FROM ai_providers) AS p, (SELECT COALESCE(max(updated_at), 'epoch') FROM ai_settings) AS s",
        )
      ).rows[0] as Row;
      return `${Number(r.n)}:${ms(r.p)}:${ms(r.s)}`;
    },
    async addAiUsage(u) {
      await pool.query(
        `INSERT INTO ai_usage (user_id, day, provider, model, purpose, calls, input_tokens, output_tokens) VALUES ($1, $2, $3, $4, $5, 1, $6, $7)
         ON CONFLICT (user_id, day, provider, model, purpose) DO UPDATE SET calls = ai_usage.calls + 1, input_tokens = ai_usage.input_tokens + excluded.input_tokens, output_tokens = ai_usage.output_tokens + excluded.output_tokens`,
        [u.userId, u.day, u.provider.slice(0, 40), u.model.slice(0, 120), u.purpose, tokens(u.inputTokens), tokens(u.outputTokens)],
      );
    },
    async aiUsage(sinceDay) {
      return ((await pool.query("SELECT * FROM ai_usage WHERE day >= $1 ORDER BY day", [sinceDay])).rows as Row[]).map(toUsage);
    },
  };
}
