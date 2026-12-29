/**
 * Cuentas de Google adicionales (la de otra empresa, la personal), SOLO LECTURA: de cada una Linky lee el calendario y, si la
 * conexión lo permite, los correos. Ripor, Google Chat, Drive y toda escritura siguen usando únicamente la cuenta principal.
 *
 * - `navegador`: su propio perfil del navegador de Linky (`browser-profiles/google-<id>`), aparte del principal.
 * - `google`: «Continuar con Google» (OAuth), con su propio permiso en el almacén de secretos.
 * - `ical`: la dirección secreta de su calendario, también en el almacén. No trae correos.
 *
 * Aquí solo va lo que no es secreto: el correo, la forma y cuándo se conectó. Sin este archivo no hay cuentas adicionales y todo
 * funciona como siempre.
 */
import path from "node:path";
import { GoogleReadError } from "../browser/googleRead.js";
import { errorLine } from "../security/redact.js";
import { linkyDataDir } from "../security/paths.js";
import { withLock } from "../storage/fileLock.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";

export type ExtraVia = "navegador" | "google" | "ical";
export type GoogleExtra = { email: string; via: ExtraVia; connectedAt: string };
type Registry = { version: 1; accounts: GoogleExtra[] };

/** Una cuenta adicional que no se pudo leer: se avisa cuál y se sigue con las demás. */
export type ExtraFailure = { cuenta: string; motivo: string };

const registryFile = (dataDir?: string) => path.join(linkyDataDir(dataDir), "google-cuentas.json");
const EMAIL = /^[^\s@/\\"'<>]{1,200}@[^\s@/\\"'<>]+\.[^\s@/\\"'<>]{2,}$/;

/** Correo normalizado; con otra cosa, un error claro. */
export function accountEmail(raw: string | undefined): string {
  const email = raw?.trim().toLowerCase() ?? "";
  if (!EMAIL.test(email)) throw new Error("Indica el correo de la cuenta adicional: --account persona@example.com");
  return email;
}

export async function loadGoogleExtras(dataDir?: string): Promise<GoogleExtra[]> {
  return (await readJsonFileOr<Registry>(registryFile(dataDir), { version: 1, accounts: [] })).accounts ?? [];
}

const change = (fn: (accounts: GoogleExtra[]) => GoogleExtra[], dataDir?: string) =>
  withLock(registryFile(dataDir), async () => writePrivateJson(registryFile(dataDir), { version: 1, accounts: fn(await loadGoogleExtras(dataDir)) } satisfies Registry));

/** Registra la cuenta (si ya estaba, con su forma nueva y en su mismo lugar). */
export const saveGoogleExtra = (email: string, via: ExtraVia, dataDir?: string) =>
  change((all) => {
    const mine: GoogleExtra = { email, via, connectedAt: new Date().toISOString() };
    return all.some((x) => x.email === email) ? all.map((x) => (x.email === email ? mine : x)) : [...all, mine];
  }, dataDir);

export const forgetGoogleExtra = (email: string, dataDir?: string) => change((all) => all.filter((x) => x.email !== email), dataDir);

export const readsMail = (x: Pick<GoogleExtra, "via">): boolean => x.via !== "ical";

/** Cómo se vuelve a conectar una cuenta: en la web, el panel; en el equipo, el comando exacto. */
export function extraFix(x: Pick<GoogleExtra, "email" | "via">): string {
  if (process.env.LINKY_SECRET_ACTOR === "web" || x.via === "google") return "vuelve a conectarla en Conectores › Google";
  return x.via === "ical" ? "copia la dirección nueva y ejecuta: npm run linky -- calendar connect --extra" : `ejecuta: npm run linky -- google login --account ${x.email}`;
}

/** Por qué no se leyó, sin repetir el arreglo de la cuenta principal que traen los errores del navegador. */
export function extraFailure(x: GoogleExtra, e: unknown): ExtraFailure {
  const expired = e instanceof GoogleReadError && e.kind === "sesion";
  return { cuenta: x.email, motivo: expired ? `su sesión de Google venció o se cerró: ${extraFix(x)}` : errorLine(e, 200).replace(/\s*Reintenta en unos minutos\.$/, "").replace(/\.$/, "") };
}
