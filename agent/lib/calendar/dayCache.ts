/**
 * El día de Calendar leído con el navegador (3 a 5 s abriendo Chrome) se guarda unos minutos en la carpeta de la persona:
 * `day`, `azure hours` y `alerts` del mismo rato no vuelven a abrirlo. Se guarda lo leído, no la clasificación: cada
 * lectura vuelve a aplicar las reuniones que la persona confirmó o ignoró (un `calendar confirm` cuenta de inmediato).
 * El archivo va cifrado (AES-256-GCM) con una clave propia que vive en su almacén de secretos; sin almacén que la guarde
 * entre procesos, no se guarda nada.
 */
import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import type { SecretStore } from "../security/secretStore.js";
import { openSecret, sealSecret } from "../security/vaultStore.js";
import { withLock } from "../storage/fileLock.js";
import { writePrivateJson } from "../storage/jsonFile.js";
import type { CalendarDay } from "./export.js";
import { classifyEvent, type MeetingRules } from "./meetings.js";

/** Cuánto sirve un día leído. */
export const CALENDAR_DAY_CACHE_MS = 5 * 60_000;
const MAX_ENTRIES = 12;

type Entry = { key: string; at: number; day: CalendarDay };
type CacheFile = { v: 1; entries: Entry[] };

const fileOf = (dataDir?: string) => path.join(linkyDataDir(dataDir), "calendar-dia.json");
const SERVICE = "linky-calendar-dia", ACCOUNT = "clave", AAD = "calendar-dia";

/** La clave del archivo; `create` la hace si no existe. null: no hay dónde guardarla entre procesos. */
async function keyOf(store: SecretStore, create: boolean): Promise<Buffer | null> {
  if (store.backend === "session") return null;
  const saved = await store.get(SERVICE, ACCOUNT).catch(() => null);
  if (saved) return Buffer.from(saved, "base64");
  if (!create) return null;
  const key = randomBytes(32);
  await store.set(SERVICE, ACCOUNT, key.toString("base64"));
  return key;
}

/** Qué se pidió: el mismo día con otras opciones (otros días, todos los calendarios, solo la vista) o de otra cuenta es otra lectura. */
export function calendarCacheKey(input: { dateYmd: string; allCalendars?: boolean; timeZone?: string; mode?: string; otherDays?: string[]; account?: string }): string {
  return JSON.stringify([input.dateYmd, Boolean(input.allCalendars), input.timeZone ?? "", input.mode ?? "auto", [...(input.otherDays ?? [])].sort(), ...(input.account ? [input.account] : [])]);
}

/** Las reuniones según las reglas de ahora. */
function classify(day: CalendarDay, rules?: MeetingRules): CalendarDay {
  return {
    ...day,
    events: day.events.map((e) => ({ ...e, reunion: rules ? classifyEvent(e.title, rules) : null })),
    ...(day.otros ? { otros: day.otros.map((o) => classify(o, rules)) } : {}),
  };
}

/** Lo guardado; vacío si no hay archivo, no hay clave o no se puede abrir (otra clave, dañado). */
async function load(dataDir: string | undefined, key: Buffer | null): Promise<Entry[]> {
  if (!key) return [];
  try {
    const sealed = JSON.parse(await readFile(fileOf(dataDir), "utf8")) as { sellado?: string };
    const f = JSON.parse(openSecret(key, AAD, String(sealed.sellado))) as CacheFile;
    return f.v === 1 && Array.isArray(f.entries) ? f.entries : [];
  } catch {
    return [];
  }
}

/** El día guardado si se leyó hace menos de CALENDAR_DAY_CACHE_MS; null si no. */
export async function cachedCalendarDay(store: SecretStore, dataDir: string | undefined, key: string, rules: MeetingRules | undefined, now = Date.now()): Promise<CalendarDay | null> {
  const hit = (await load(dataDir, await keyOf(store, false))).find((e) => e.key === key && now - e.at >= 0 && now - e.at < CALENDAR_DAY_CACHE_MS);
  return hit ? classify(hit.day, rules) : null;
}

/** Guarda lo leído (sin clasificar) y descarta lo vencido. Si no se puede guardar, la lectura sigue igual. */
export async function rememberCalendarDay(store: SecretStore, dataDir: string | undefined, key: string, day: CalendarDay, now = Date.now()): Promise<void> {
  try {
    // Con varias cuentas se guardan casi a la vez: una no borra lo que acaba de guardar la otra.
    await withLock(fileOf(dataDir), async () => {
      const secret = await keyOf(store, true);
      if (!secret) return;
      const keep = (await load(dataDir, secret)).filter((e) => e.key !== key && now - e.at < CALENDAR_DAY_CACHE_MS);
      const entries = [{ key, at: now, day: classify(day, undefined) }, ...keep].slice(0, MAX_ENTRIES);
      await writePrivateJson(fileOf(dataDir), { sellado: sealSecret(secret, AAD, JSON.stringify({ v: 1, entries } satisfies CacheFile)) }, { space: 0 });
    });
  } catch {
    // Sin caché, la próxima consulta vuelve a abrir el navegador: nada más cambia.
  }
}

/** Olvida lo guardado (al desconectar una cuenta). */
export const forgetCalendarDays = (dataDir?: string): Promise<void> => rm(fileOf(dataDir), { force: true });
