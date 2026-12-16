/**
 * Reglas de cuentas compartidas por el servidor y la herramienta de cuentas (cuentas.ts): bloqueo progresivo
 * por intentos fallidos y contraseñas iniciales. Sin enlaces de invitación: el admin crea la cuenta con una
 * contraseña inicial y la persona la cambia al entrar.
 */
import { randomToken, sha256 } from "./crypto.js";

/**
 * Bloqueo progresivo: desde el intento fallido número `threshold`, 1 minuto, y cada fallo siguiente lo duplica hasta
 * 1 hora. Se cuenta por separado:
 * - `account` (5): una cuenta desde una misma dirección, o desde un equipo en el que la persona ya entró.
 * - `ip` (50): una dirección con cualquier cuenta. Es alto porque una oficina entera sale por una sola.
 * - `spread` (50): una cuenta desde todas las direcciones nuevas, contra quien reparte los intentos. Cierra 15 minutos y
 *   vuelve a contar, así nadie deja a otra persona por fuera sin fin.
 * Un equipo conocido solo responde por sus propios fallos: lo que haga un tercero no lo bloquea.
 */
export const LOCKOUT = { account: 5, ip: 50, spread: 50, baseMs: 60_000, maxMs: 3600_000, spreadMs: 15 * 60_000 } as const;

export function lockMs(failures: number, threshold: number): number {
  if (failures < threshold) return 0;
  return Math.min(LOCKOUT.maxMs, LOCKOUT.baseMs * 2 ** Math.min(failures - threshold, 16));
}

/** Llaves de los intentos fallidos: hash del correo (exista o no la cuenta) y de la IP; nunca el valor en claro. */
export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const accountKey = (email: string) => `cuenta:${sha256(normalizeEmail(email))}`;
export const accountHash = (email: string) => sha256(normalizeEmail(email));
/** Con IPv6 cada persona recibe una red /64 entera: cuenta la red. Una IPv4 dentro de IPv6 es la misma IPv4. */
export function network(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("%")[0].toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
export const ipKey = (ip: string) => `ip:${sha256(network(ip))}`;
/** Cuenta desde una dirección, y cuenta desde un equipo conocido: las dos empiezan por la huella de la cuenta. */
export const pairKey = (email: string, ip: string) => `par:${accountHash(email).slice(0, 32)}${sha256(network(ip)).slice(0, 32)}`;
export const deviceKey = (email: string, device: string) => `equipo:${accountHash(email).slice(0, 32)}${sha256(device).slice(0, 32)}`;

/** «Chrome en Windows»: navegador y sistema en palabras. Lo que no se reconoce no se copia. */
export function deviceLabel(ua: string | undefined): string {
  const pick = (table: Array<[RegExp, string]>) => table.find(([re]) => re.test(ua ?? ""))?.[1];
  const browser = pick([[/Edg/, "Edge"], [/OPR\//, "Opera"], [/SamsungBrowser/, "Samsung Internet"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]);
  const system = pick([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
  return browser && system ? `${browser} en ${system}` : (browser ?? system ?? "Equipo sin identificar");
}

/** Contraseña inicial al azar (la usa la herramienta de cuentas): 20 caracteres, se muestra una vez. */
export const initialPassword = () => randomToken(15);
