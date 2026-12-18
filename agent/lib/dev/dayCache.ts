/**
 * Caché en disco de lo que una fuente devolvió para un día (sin secretos: commits y PR que la persona ya ve). Vale según cuándo
 * se guardó (`dayCacheMs`): un día cerrado hace más de dos días ya no cambia y no se vuelve a pedir.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { dayCacheMs } from "./github.js";

const file = (source: string, dateYmd: string, key: string, dataDir?: string) =>
  path.join(linkyDataDir(dataDir), "cache", "dev", `${source.replace(/[^a-z0-9._-]/gi, "_")}-${dateYmd}-${createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`);

/** Lo guardado de `source` para ese día con esa huella (repos, correos, reglas), o null si no hay o venció. */
export async function readDayCache<T>(source: string, dateYmd: string, key: string, timeZone: string, dataDir?: string, now = Date.now): Promise<T | null> {
  try {
    const j = JSON.parse(await readFile(file(source, dateYmd, key, dataDir), "utf8")) as { at: number; value: T };
    return now() - j.at > dayCacheMs(dateYmd, timeZone, j.at) ? null : j.value;
  } catch {
    return null;
  }
}

export async function writeDayCache<T>(source: string, dateYmd: string, key: string, value: T, dataDir?: string, now = Date.now): Promise<void> {
  const f = file(source, dateYmd, key, dataDir);
  try {
    await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
    await writeFile(f, JSON.stringify({ at: now(), value }), { mode: 0o600 });
  } catch {
    /* sin caché se vuelve a pedir la próxima vez */
  }
}
