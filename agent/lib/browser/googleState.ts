/**
 * Última sesión de Google vista en el perfil de Linky. Comprobarla abre un navegador (varios segundos); cada comando que
 * ya lo abrió la anota aquí, y el diagnóstico rápido (`doctor --no-browser`) la lee sin abrir nada. Solo sí o no, cuándo y con qué correo.
 * Cada cuenta adicional (`account`) tiene su propio perfil y su propio archivo: lo que pasa con ella no cambia lo que se sabe de la principal.
 */
import { rm } from "node:fs/promises";
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import { accountId } from "./paths.js";

export type GoogleState = { ok: boolean; at: string; cuenta?: string };

const file = (dataDir?: string, account?: string) => path.join(linkyDataDir(dataDir), account ? `google-session-${accountId(account)}.json` : "google-session.json");

/** Sin `cuenta`, se conserva la que ya se conocía mientras la sesión siga activa. */
export async function rememberGoogleSession(ok: boolean, dataDir?: string, cuenta?: string, account?: string): Promise<void> {
  const known = ok ? (cuenta ?? (await lastGoogleSession(dataDir, account))?.cuenta) : undefined;
  await writePrivateJson(file(dataDir, account), { ok, at: new Date().toISOString(), ...(known ? { cuenta: known } : {}) } satisfies GoogleState).catch(() => undefined);
}

export async function lastGoogleSession(dataDir?: string, account?: string): Promise<GoogleState | null> {
  const s = await readJsonFile<GoogleState>(file(dataDir, account)).catch(() => null);
  return s && typeof s.ok === "boolean" ? s : null;
}

export const forgetGoogleSession = (dataDir: string | undefined, account: string): Promise<void> => rm(file(dataDir, account), { force: true });
