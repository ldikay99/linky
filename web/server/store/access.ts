/**
 * Acceso a las cuentas en la base (migración 0016): equipos conocidos de cada persona y registro de intentos de ingreso. El
 * mismo SQL sirve en los dos motores; las fechas van como epoch en ms. Se consulta antes de saber quién es la persona, así
 * que, como `users` y `sessions`, no lleva Row Level Security ni contenido.
 */
import { randomUUID } from "node:crypto";
import type { LoginResult } from "../../shared/protocol.js";

/** `ip`: la dirección real desde la que llegó; `device`: navegador y sistema en palabras, nunca la cabecera completa. */
export type LoginAttempt = { userId: string | null; result: LoginResult; ip: string; device: string };
export type LoginAttemptRow = LoginAttempt & { id: string; at: number };

export interface AccessStore {
  /** Un navegador en el que la persona ya entró (por el hash de su cookie). */
  knownDevice(userId: string, idHash: string): Promise<boolean>;
  countDevices(userId: string): Promise<number>;
  saveDevice(userId: string, idHash: string, label: string): Promise<void>;
  /** Olvida los equipos de la persona (menos `exceptHash`, si se indica). */
  forgetDevices(userId: string, exceptHash?: string): Promise<number>;

  addLoginAttempt(a: LoginAttempt): Promise<void>;
  /** Lo más reciente primero. */
  loginAttempts(limit: number): Promise<LoginAttemptRow[]>;
  purgeAccess(): Promise<void>;
}

const DEVICE_KEEP_MS = 400 * 86_400_000;
const ATTEMPT_KEEP_MS = 90 * 86_400_000;
/** Tope de filas: un ataque no llena la base. */
const ATTEMPT_MAX = 50_000;

type Row = Record<string, unknown>;
export type RunAccess = (sql: string, params: unknown[]) => Promise<{ rows: Row[]; count: number }>;

export function accessStore(run: RunAccess): AccessStore {
  return {
    knownDevice: async (userId, idHash) => (await run("UPDATE known_devices SET last_seen = $3 WHERE user_id = $1 AND id_hash = $2", [userId, idHash, Date.now()])).count === 1,
    countDevices: async (userId) => Number((await run("SELECT COUNT(*) AS n FROM known_devices WHERE user_id = $1", [userId])).rows[0].n),
    async saveDevice(userId, idHash, label) {
      await run("INSERT INTO known_devices (user_id, id_hash, label, created_at, last_seen) VALUES ($1, $2, $3, $4, $4) ON CONFLICT (user_id, id_hash) DO UPDATE SET last_seen = excluded.last_seen", [userId, idHash, label, Date.now()]);
    },
    forgetDevices: async (userId, exceptHash) => (await run("DELETE FROM known_devices WHERE user_id = $1 AND id_hash <> $2", [userId, exceptHash ?? ""])).count,

    async addLoginAttempt(a) {
      await run("INSERT INTO login_attempts (id, user_id, result, ip, device, at) VALUES ($1, $2, $3, $4, $5, $6)", [randomUUID(), a.userId, a.result, a.ip, a.device, Date.now()]);
    },
    loginAttempts: async (limit) =>
      (await run("SELECT * FROM login_attempts ORDER BY at DESC, id DESC LIMIT $1", [limit])).rows.map((r) => ({
        id: String(r.id),
        userId: r.user_id ? String(r.user_id) : null,
        result: r.result as LoginResult,
        ip: String(r.ip),
        device: String(r.device),
        at: Number(r.at),
      })),
    async purgeAccess() {
      const t = Date.now();
      await run("DELETE FROM known_devices WHERE last_seen < $1", [t - DEVICE_KEEP_MS]);
      await run("DELETE FROM login_attempts WHERE at < $1", [t - ATTEMPT_KEEP_MS]);
      await run("DELETE FROM login_attempts WHERE at < (SELECT at FROM login_attempts ORDER BY at DESC LIMIT 1 OFFSET $1)", [ATTEMPT_MAX]);
    },
  };
}
