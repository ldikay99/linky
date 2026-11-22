/**
 * Reglas de cuentas compartidas por el servidor y la herramienta de cuentas (cuentas.ts): roles, bloqueo progresivo
 * por intentos fallidos y enlaces de un solo uso para activar la cuenta o fijar una contraseña nueva.
 */
import type { Config } from "../config.js";
import type { Store, UserRow } from "../store/db.js";
import { randomToken, sha256 } from "./crypto.js";

/** La dueña del equipo (modo single) tiene los permisos de admin. */
export const isAdmin = (u: Pick<UserRow, "role">) => u.role === "admin" || u.role === "owner";

/**
 * Bloqueo progresivo: desde el intento fallido número `threshold`, 1 minuto, y cada fallo siguiente lo duplica hasta
 * 1 hora. Por cuenta desde el 5.º; por IP desde el 20.º (una IP puede ser la salida de toda una oficina).
 */
export const LOCKOUT = { account: 5, ip: 20, baseMs: 60_000, maxMs: 3600_000 } as const;

export function lockMs(failures: number, threshold: number): number {
  if (failures < threshold) return 0;
  return Math.min(LOCKOUT.maxMs, LOCKOUT.baseMs * 2 ** Math.min(failures - threshold, 16));
}

/** Llaves de los intentos fallidos: hash del correo (exista o no la cuenta) y de la IP; nunca el valor en claro. */
export const accountKey = (email: string) => `cuenta:${sha256(email.trim().toLowerCase())}`;
export const ipKey = (ip: string) => `ip:${sha256(ip)}`;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Enlace de un solo uso para fijar la contraseña. El token va después de `#`: el navegador no lo envía al servidor
 * al abrir la página ni en el Referer. Invalida los enlaces anteriores de la persona.
 */
export async function issueLink(config: Pick<Config, "publicUrl" | "inviteMs">, store: Store, userId: string) {
  const token = randomToken(32);
  await store.deleteInvites(userId);
  await store.createInvite(sha256(token), userId, config.inviteMs);
  return { link: `${config.publicUrl.replace(/\/$/, "")}/#invitacion=${token}`, expiresAt: Date.now() + config.inviteMs };
}
