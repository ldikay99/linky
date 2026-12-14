/**
 * Reglas de cuentas compartidas por el servidor y la herramienta de cuentas (cuentas.ts): bloqueo progresivo
 * por intentos fallidos y contraseñas iniciales. Sin enlaces de invitación: el admin crea la cuenta con una
 * contraseña inicial y la persona la cambia al entrar.
 */
import { randomToken, sha256 } from "./crypto.js";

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
export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const accountKey = (email: string) => `cuenta:${sha256(normalizeEmail(email))}`;
export const ipKey = (ip: string) => `ip:${sha256(ip)}`;

/** Contraseña inicial al azar (la usa la herramienta de cuentas): 20 caracteres, se muestra una vez. */
export const initialPassword = () => randomToken(15);
