/**
 * Google Calendar sin navegador: la dirección secreta en formato iCal del calendario de la persona.
 * Es una credencial (quien la tiene lee el calendario): vive en el almacén de secretos, no sale en errores ni en la
 * salida del CLI, y solo se piden direcciones https://calendar.google.com/calendar/ical/<calendario>/private-<clave>/basic.ics.
 */
import type { SecretStore } from "../security/secretStore.js";

export const ICAL_SECRET = { service: "linky-google-calendar", account: "ical" } as const;
/** Dirección para `calendar connect` sin terminal interactiva; se borra del entorno al leerla. */
export const ICAL_INPUT_ENV = "LINKY_CALENDAR_ICAL_INPUT";
export const ICAL_LIMITS = { timeoutMs: 30_000, maxBytes: 20 * 1024 * 1024 };

const HOST = "calendar.google.com";
const PATH = /^\/calendar\/ical\/([^/]{3,320})\/private-([A-Za-z0-9]{16,128})\/basic\.ics$/;
export const ICAL_INVALID = "No es la dirección secreta en formato iCal de Google Calendar (Configuración → tu calendario).";
const REVOKED = "La dirección iCal ya no funciona (se restableció o se borró): copia la nueva de Calendar y conéctala otra vez.";

export type IcalAddress = { url: string; calendarId: string };

/** Error de la lectura por iCal: su texto nunca lleva la dirección. */
export class IcalError extends Error {}

/** Valida la dirección (solo la secreta de Google Calendar: ni otro host, puerto, usuario, consulta ni ruta). */
export function parseIcalAddress(raw: string): IcalAddress {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new IcalError(ICAL_INVALID);
  }
  const m = PATH.exec(u.pathname);
  if (!m || u.protocol !== "https:" || u.hostname !== HOST || u.port || u.username || u.password || u.search || u.hash) throw new IcalError(ICAL_INVALID);
  let calendarId: string;
  try {
    calendarId = decodeURIComponent(m[1]);
  } catch {
    throw new IcalError(ICAL_INVALID);
  }
  return { url: `https://${HOST}${u.pathname}`, calendarId };
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const tooBig = () => new IcalError(`El calendario supera ${Math.round(maxBytes / 1048576)} MB y no se lee por iCal.`);
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooBig();
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Descarga el calendario (HTTPS GET, sin redirecciones, con tiempo y tamaño máximos). */
export async function fetchIcal(address: string, opts: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {}): Promise<string> {
  const { url } = parseIcalAddress(address);
  const signal = AbortSignal.timeout(opts.timeoutMs ?? ICAL_LIMITS.timeoutMs);
  try {
    const res = await (opts.fetch ?? fetch)(url, { redirect: "manual", signal, headers: { accept: "text/calendar" } });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      if ((res.status >= 300 && res.status < 500) || res.status === 0) throw new IcalError(REVOKED);
      throw new IcalError(`Google Calendar respondió HTTP ${res.status} a la dirección iCal; intenta más tarde.`);
    }
    const text = await readCapped(res, opts.maxBytes ?? ICAL_LIMITS.maxBytes);
    if (!/^﻿?BEGIN:VCALENDAR/.test(text)) throw new IcalError("La dirección iCal no devolvió un calendario.");
    return text;
  } catch (e) {
    if (e instanceof IcalError) throw e;
    throw new IcalError(signal.aborted ? "Google Calendar no respondió a tiempo a la dirección iCal." : "No se pudo leer la dirección iCal: sin conexión con Google Calendar.");
  }
}

/** ¿La dirección sigue entregando el calendario? Lee solo el comienzo, sin descargarlo completo. */
export async function probeIcal(address: string, doFetch: typeof fetch = fetch): Promise<void> {
  const { url } = parseIcalAddress(address);
  let res: Response;
  try {
    res = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { accept: "text/calendar" } });
  } catch {
    throw new IcalError("Google Calendar no respondió.");
  }
  const reader = res.body?.getReader();
  const head = res.ok ? Buffer.from((await reader?.read())?.value ?? []).toString("utf8") : "";
  await reader?.cancel().catch(() => undefined);
  if (res.status >= 300 && res.status < 500) throw new IcalError(REVOKED);
  if (!/^\uFEFF?BEGIN:VCALENDAR/.test(head)) throw new IcalError(`Google Calendar no entregó el calendario (HTTP ${res.status}).`);
}

/** Entrada del almacén: la dirección de la persona o, con `extra`, la de esa cuenta adicional. */
const entryOf = (extra?: string) => (extra ? `${ICAL_SECRET.account}:${extra}` : ICAL_SECRET.account);

export async function saveIcalAddress(store: SecretStore, raw: string, extra?: string): Promise<IcalAddress> {
  const address = parseIcalAddress(raw);
  await store.set(ICAL_SECRET.service, entryOf(extra), address.url);
  return address;
}

export async function loadIcalAddress(store: SecretStore, extra?: string): Promise<IcalAddress | null> {
  const stored = await store.get(ICAL_SECRET.service, entryOf(extra));
  if (!stored) return null;
  try {
    return parseIcalAddress(stored);
  } catch {
    return null;
  }
}

export async function clearIcalAddress(store: SecretStore, extra?: string): Promise<void> {
  await store.delete?.(ICAL_SECRET.service, entryOf(extra));
}
