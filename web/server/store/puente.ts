/**
 * Puente de Google, hojas de cálculo, enlace de Google Chat y códigos de un solo uso en la base (migración 0017). El mismo SQL
 * sirve en los dos motores. Todo entra y sale en claro por aquí y se guarda cifrado con la clave de su dueña (lo compartido, con
 * la de quien comparte). De llaves y códigos solo llega la huella.
 */
import { randomUUID } from "node:crypto";
import type { BridgeEvent, BridgeMail } from "../../../agent/lib/google/bridge.js";
import type { BridgeMode, SheetBody, SheetShareBody } from "../../shared/puente.js";
import { PLATFORM, type KeyRing } from "../security/crypto.js";
import type { Run } from "./work.js";
import { readable, readableOne } from "./unreadable.js";

export type ConnectPurpose = "google" | "ripor";
export type BridgeBody = { cuenta: string; version: number; problemas: string[]; /** Sin él, directo. */ modo?: BridgeMode };
export type BridgeRow = { keyHash: string; body: BridgeBody; connectedAt: number; seenAt: number };
export type DataKind = "calendario" | "correo";
export type DayData = { calendario: BridgeEvent[]; correo: BridgeMail[] };
export type GoogleTaskKind = "hoja_info" | "hoja_leer" | "hoja_aplicar";
export type GoogleTaskStatus = "propuesta" | "pendiente" | "entregada" | "hecha" | "cambio" | "rechazada" | "incierta" | "vencida" | "fallida";
export type GoogleTaskRow = { id: string; kind: GoogleTaskKind; status: GoogleTaskStatus; body: Record<string, unknown>; result: Record<string, unknown> | null; createdAt: number; sentAt: number | null; settledAt: number | null };
export type SheetRow = { id: string; userId: string; body: SheetBody; updatedAt: number };
export type SheetShareRow = { id: string; sheetId: string; fromUser: string; toUser: string; body: SheetShareBody };
export type ChatSpaceBody = { url: string; name: string; team: boolean };

export interface PuenteStore {
  /** Reemplaza el código anterior de la persona para lo mismo. */
  putConnectCode(userId: string, purpose: ConnectPurpose, hash: string, expiresAt: number): Promise<void>;
  /** Gasta el código: true una sola vez y solo si sigue vigente. */
  takeConnectCode(userId: string, purpose: ConnectPurpose, hash: string): Promise<boolean>;

  bridge(userId: string): Promise<BridgeRow | null>;
  saveBridge(userId: string, keyHash: string, body: BridgeBody): Promise<void>;
  /** Sigue vivo: anota la hora y lo que falló. */
  touchBridge(userId: string, body: BridgeBody): Promise<void>;
  /** Borra la llave, lo leído, lo pendiente y los códigos. Las hojas vinculadas se conservan. */
  deleteBridge(userId: string): Promise<boolean>;
  bridgesConnected(userIds: string[]): Promise<number>;

  putGoogleDay<K extends DataKind>(userId: string, kind: K, day: string, items: DayData[K]): Promise<void>;
  googleDays<K extends DataKind>(userId: string, kind: K, days: string[]): Promise<Array<{ day: string; items: DayData[K]; readAt: number }>>;
  /** Cuándo se leyó cada día guardado. */
  googleDaysRead(userId: string, kind: DataKind): Promise<Map<string, number>>;

  addGoogleTask(userId: string, kind: GoogleTaskKind, status: GoogleTaskStatus, body: Record<string, unknown>): Promise<string>;
  googleTask(userId: string, id: string): Promise<GoogleTaskRow | null>;
  googleTasks(userId: string, where: { kind?: GoogleTaskKind; status: GoogleTaskStatus[]; limit?: number }): Promise<GoogleTaskRow[]>;
  /** Cambia el estado solo si sigue en `from`. Al quedar pendiente o entregada anota la hora (`sentAt`). */
  moveGoogleTask(userId: string, id: string, from: GoogleTaskStatus, to: GoogleTaskStatus, result?: Record<string, unknown>): Promise<boolean>;

  addSheet(userId: string, body: SheetBody): Promise<string>;
  saveSheet(userId: string, id: string, body: SheetBody): Promise<boolean>;
  sheets(userId: string): Promise<SheetRow[]>;
  deleteSheet(userId: string, id: string): Promise<boolean>;
  /** Reemplaza con quién se comparte una hoja propia. */
  setSheetShares(userId: string, sheetId: string, shares: Array<{ toUser: string; body: SheetShareBody }>): Promise<void>;
  /** Las que compartió y las que le comparten. */
  sheetShares(userId: string): Promise<SheetShareRow[]>;

  chatSpace(userId: string): Promise<ChatSpaceBody | null>;
  setChatSpace(userId: string, body: ChatSpaceBody | null): Promise<void>;

  platformSetting(name: string): Promise<string | null>;
  setPlatformSetting(name: string, value: string | null): Promise<void>;
  /** Un secreto de la plataforma (p. ej. la sesión de la cuenta del área), cifrado con la clave maestra. Ilegible: null. */
  platformSecret(name: string): Promise<string | null>;
  setPlatformSecret(name: string, value: string | null): Promise<void>;

  /** Retención: lo leído de Google, los cambios ya resueltos, las propuestas y los códigos viejos. */
  purgeGoogle(userId: string, now: number): Promise<void>;
}

/** Lo leído de Google se borra a los 7 días; el historial de cambios en hojas, a los 30; una propuesta sin aplicar, al día. */
export const KEEP_READ_MS = 7 * 86_400_000;
const KEEP_CHANGES_MS = 30 * 86_400_000;
const KEEP_DRAFTS_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Sin persona: los ajustes de la plataforma no tienen dueña ni RLS. */
const NOBODY = "00000000-0000-0000-0000-000000000000";
type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function puenteStore(run: Run, keys: KeyRing): PuenteStore {
  const json = <T>(aad: string) => ({
    seal: (userId: string, id: string, value: T) => keys.sealJson(userId, `${aad}:${id}`, value),
    open: (userId: string, id: string, sealed: unknown) => keys.openJson<T>(userId, `${aad}:${id}`, Buffer.from(sealed as Uint8Array)),
  });
  const bridge = json<BridgeBody>("google-bridge");
  const day = json<unknown[]>("google-data");
  const task = json<Record<string, unknown>>("google-task");
  const result = json<Record<string, unknown>>("google-task-result");
  const sheet = json<SheetBody>("sheet");
  const share = json<SheetShareBody>("sheet-share");
  const space = json<ChatSpaceBody>("chat-space");
  const toTask = (userId: string, r: Row): GoogleTaskRow => {
    const id = String(r.id);
    return { id, kind: r.kind as GoogleTaskKind, status: r.status as GoogleTaskStatus, body: task.open(userId, id, r.body), result: r.result ? result.open(userId, id, r.result) : null, createdAt: Number(r.created_at), sentAt: num(r.sent_at), settledAt: num(r.settled_at) };
  };
  const list = (items: unknown[], from: number) => items.map((_, i) => `$${i + from}`).join(", ");
  const OPEN = new Set<GoogleTaskStatus>(["propuesta", "pendiente", "entregada"]);

  return {
    async putConnectCode(userId, purpose, hash, expiresAt) {
      await run(userId, "INSERT INTO connect_codes (user_id, purpose, code_hash, expires_at) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, purpose) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at", [userId, purpose, hash, expiresAt]);
    },
    takeConnectCode: async (userId, purpose, hash) => UUID.test(userId) && (await run(userId, "DELETE FROM connect_codes WHERE user_id = $1 AND purpose = $2 AND code_hash = $3 AND expires_at > $4", [userId, purpose, hash, Date.now()])).count === 1,

    async bridge(userId) {
      if (!UUID.test(userId)) return null;
      const r = (await run(userId, "SELECT * FROM google_bridges WHERE user_id = $1", [userId])).rows[0];
      // Sin abrir con la clave actual cuenta como no enlazado: la persona vuelve a conectar y la fila se reemplaza.
      return readableOne("google_bridges", r, (r) => ({ keyHash: String(r.key_hash), body: bridge.open(userId, userId, r.body), connectedAt: Number(r.connected_at), seenAt: Number(r.seen_at) }), () => userId);
    },
    async saveBridge(userId, keyHash, body) {
      await run(userId, "INSERT INTO google_bridges (user_id, key_hash, body, connected_at, seen_at) VALUES ($1, $2, $3, $4, $4) ON CONFLICT (user_id) DO UPDATE SET key_hash = excluded.key_hash, body = excluded.body, connected_at = excluded.connected_at, seen_at = excluded.seen_at", [userId, keyHash, bridge.seal(userId, userId, body), Date.now()]);
    },
    async touchBridge(userId, body) {
      await run(userId, "UPDATE google_bridges SET seen_at = $2, body = $3 WHERE user_id = $1", [userId, Date.now(), bridge.seal(userId, userId, body)]);
    },
    async deleteBridge(userId) {
      const had = (await run(userId, "DELETE FROM google_bridges WHERE user_id = $1", [userId])).count === 1;
      await run(userId, "DELETE FROM google_data WHERE user_id = $1", [userId]);
      await run(userId, "DELETE FROM google_tasks WHERE user_id = $1 AND status NOT IN ('hecha', 'entregada', 'incierta')", [userId]);
      await run(userId, "DELETE FROM connect_codes WHERE user_id = $1 AND purpose = 'google'", [userId]);
      return had;
    },
    async bridgesConnected(userIds) {
      let n = 0;
      for (const id of userIds) n += (await run(id, "SELECT 1 AS uno FROM google_bridges WHERE user_id = $1", [id])).rows.length;
      return n;
    },

    async putGoogleDay(userId, kind, ymd, items) {
      await run(userId, "INSERT INTO google_data (user_id, kind, day, body, read_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, kind, day) DO UPDATE SET body = excluded.body, read_at = excluded.read_at", [userId, kind, ymd, day.seal(userId, `${kind}:${ymd}`, items), Date.now()]);
    },
    async googleDays(userId, kind, days) {
      if (!days.length) return [];
      const { rows } = await run(userId, `SELECT * FROM google_data WHERE user_id = $1 AND kind = $2 AND day IN (${list(days, 3)})`, [userId, kind, ...days]);
      return readable("google_data", rows, (r) => ({ day: String(r.day), items: day.open(userId, `${kind}:${String(r.day)}`, r.body) as never, readAt: Number(r.read_at) }), (r) => `${userId}:${kind}:${String(r.day)}`);
    },
    googleDaysRead: async (userId, kind) => new Map((await run(userId, "SELECT day, read_at FROM google_data WHERE user_id = $1 AND kind = $2", [userId, kind])).rows.map((r) => [String(r.day), Number(r.read_at)])),

    async addGoogleTask(userId, kind, status, body) {
      const id = randomUUID();
      await run(userId, "INSERT INTO google_tasks (id, user_id, kind, status, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [id, userId, kind, status, task.seal(userId, id, body), Date.now()]);
      return id;
    },
    async googleTask(userId, id) {
      if (!UUID.test(id)) return null;
      const r = (await run(userId, "SELECT * FROM google_tasks WHERE user_id = $1 AND id = $2", [userId, id])).rows[0];
      return readableOne("google_tasks", r, (r) => toTask(userId, r));
    },
    async googleTasks(userId, { kind, status, limit = 20 }) {
      const params: unknown[] = [userId, limit, ...status];
      const only = kind ? ` AND kind = $${params.push(kind)}` : "";
      return readable("google_tasks", (await run(userId, `SELECT * FROM google_tasks WHERE user_id = $1 AND status IN (${list(status, 3)})${only} ORDER BY created_at DESC LIMIT $2`, params)).rows, (r) => toTask(userId, r));
    },
    async moveGoogleTask(userId, id, from, to, value) {
      if (!UUID.test(id)) return false;
      const params: unknown[] = [userId, id, from, to, Date.now()];
      const set = `${to === "pendiente" || to === "entregada" ? ", sent_at = $5" : OPEN.has(to) ? "" : ", settled_at = $5"}${value ? `, result = $${params.push(result.seal(userId, id, value))}` : ""}`;
      // Todos los parámetros se usan: PostgreSQL no acepta uno de más.
      return (await run(userId, `UPDATE google_tasks SET status = $4${set} WHERE user_id = $1 AND id = $2 AND status = $3 AND created_at <= $5`, params)).count === 1;
    },

    async addSheet(userId, body) {
      const id = randomUUID(), at = Date.now();
      await run(userId, "INSERT INTO sheets (id, user_id, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)", [id, userId, sheet.seal(userId, id, body), at]);
      return id;
    },
    saveSheet: async (userId, id, body) => UUID.test(id) && (await run(userId, "UPDATE sheets SET body = $3, updated_at = $4 WHERE user_id = $1 AND id = $2", [userId, id, sheet.seal(userId, id, body), Date.now()])).count === 1,
    sheets: async (userId) => readable("sheets", (await run(userId, "SELECT * FROM sheets WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100", [userId])).rows, (r) => ({ id: String(r.id), userId, body: sheet.open(userId, String(r.id), r.body), updatedAt: Number(r.updated_at) })),
    deleteSheet: async (userId, id) => UUID.test(id) && (await run(userId, "DELETE FROM sheets WHERE user_id = $1 AND id = $2", [userId, id])).count === 1,
    async setSheetShares(userId, sheetId, shares) {
      await run(userId, "DELETE FROM sheet_shares WHERE from_user = $1 AND sheet_id = $2", [userId, sheetId]);
      for (const s of shares) {
        const id = randomUUID();
        await run(userId, "INSERT INTO sheet_shares (id, sheet_id, from_user, to_user, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [id, sheetId, userId, s.toUser, share.seal(userId, id, s.body), Date.now()]);
      }
    },
    sheetShares: async (userId) =>
      readable("sheet_shares", (await run(userId, "SELECT * FROM sheet_shares WHERE from_user = $1 OR to_user = $1 ORDER BY created_at DESC LIMIT 1000", [userId])).rows, (r) => ({ id: String(r.id), sheetId: String(r.sheet_id), fromUser: String(r.from_user), toUser: String(r.to_user), body: share.open(String(r.from_user), String(r.id), r.body) })),

    async chatSpace(userId) {
      const r = (await run(userId, "SELECT body FROM chat_spaces WHERE user_id = $1", [userId])).rows[0];
      // Sin abrir con la clave actual: sin enlace, hasta que la persona lo vuelva a poner.
      return readableOne("chat_spaces", r, (r) => space.open(userId, userId, r.body), () => userId);
    },
    async setChatSpace(userId, body) {
      if (!body) return void (await run(userId, "DELETE FROM chat_spaces WHERE user_id = $1", [userId]));
      await run(userId, "INSERT INTO chat_spaces (user_id, body, updated_at) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at", [userId, space.seal(userId, userId, body), Date.now()]);
    },

    async platformSetting(name) {
      const r = (await run(NOBODY, "SELECT value FROM platform_settings WHERE name = $1", [name])).rows[0];
      return r ? String(r.value) : null;
    },
    async platformSecret(name) {
      const r = (await run(NOBODY, "SELECT value FROM platform_settings WHERE name = $1", [`secreto:${name}`])).rows[0];
      if (!r) return null;
      try {
        return keys.open(PLATFORM, "vault", `plataforma:${name}`, Buffer.from(String(r.value), "base64")).toString("utf8");
      } catch {
        return null; // otra clave maestra: como si no estuviera
      }
    },
    async setPlatformSecret(name, value) {
      if (value === null) return void (await run(NOBODY, "DELETE FROM platform_settings WHERE name = $1", [`secreto:${name}`]));
      const sealed = keys.seal(PLATFORM, "vault", `plataforma:${name}`, value).toString("base64");
      await run(NOBODY, "INSERT INTO platform_settings (name, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", [`secreto:${name}`, sealed, Date.now()]);
    },
    async setPlatformSetting(name, value) {
      if (value === null) return void (await run(NOBODY, "DELETE FROM platform_settings WHERE name = $1", [name]));
      await run(NOBODY, "INSERT INTO platform_settings (name, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", [name, value, Date.now()]);
    },

    async purgeGoogle(userId, now) {
      await run(userId, "DELETE FROM google_data WHERE user_id = $1 AND read_at < $2", [userId, now - KEEP_READ_MS]);
      await run(userId, "DELETE FROM google_tasks WHERE user_id = $1 AND ((kind = 'hoja_aplicar' AND status NOT IN ('propuesta', 'pendiente', 'entregada', 'incierta') AND created_at < $2) OR ((kind <> 'hoja_aplicar' OR status = 'propuesta') AND created_at < $3))", [userId, now - KEEP_CHANGES_MS, now - KEEP_DRAFTS_MS]);
      await run(userId, "DELETE FROM connect_codes WHERE user_id = $1 AND expires_at < $2", [userId, now]);
    },
  };
}
