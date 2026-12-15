/**
 * Última sesión de Google vista en el perfil de Linky. Comprobarla abre un navegador (varios segundos); cada comando que
 * ya lo abrió la anota aquí, y el diagnóstico rápido (`doctor --no-browser`) la lee sin abrir nada. Solo sí o no y cuándo.
 */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { readJsonFile, writePrivateJson } from "../storage/jsonFile.js";

export type GoogleState = { ok: boolean; at: string };

const file = (dataDir?: string) => path.join(linkyDataDir(dataDir), "google-session.json");

export const rememberGoogleSession = (ok: boolean, dataDir?: string) => writePrivateJson(file(dataDir), { ok, at: new Date().toISOString() } satisfies GoogleState).catch(() => undefined);

export async function lastGoogleSession(dataDir?: string): Promise<GoogleState | null> {
  const s = await readJsonFile<GoogleState>(file(dataDir)).catch(() => null);
  return s && typeof s.ok === "boolean" ? s : null;
}
