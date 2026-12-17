/** El código del puente listo para copiar, con la dirección de esta Linky ya puesta (es lo único que cambia). */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { googleCouldReach } from "../../shared/puente.js";

export const PUENTE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../google/puente");
const PLACEHOLDER = "https://linky.example.com";

/** Lo que solo hace falta si Google llama a Linky: salir a internet y el activador de cada minuto. Sin eso, dos permisos menos. */
const DIRECT_SCOPES = ["https://www.googleapis.com/auth/script.external_request", "https://www.googleapis.com/auth/script.scriptapp"];

function manifestFor(text: string, direct: boolean): string {
  if (direct) return text;
  const { urlFetchWhitelist: _unused, ...m } = JSON.parse(text) as { oauthScopes: string[]; urlFetchWhitelist?: string[] };
  return `${JSON.stringify({ ...m, oauthScopes: m.oauthScopes.filter((s) => !DIRECT_SCOPES.includes(s)) }, null, 2)}\n`;
}

export async function bridgeFiles(origin: string): Promise<Array<{ nombre: string; contenido: string }>> {
  const file = async (nombre: string) => (await readFile(path.join(PUENTE_DIR, nombre), "utf8")).replace(/\r\n/g, "\n").replaceAll(PLACEHOLDER, origin);
  return [
    { nombre: "Puente.gs", contenido: await file("Puente.gs") },
    { nombre: "appsscript.json", contenido: manifestFor(await file("appsscript.json"), googleCouldReach(origin)) },
  ];
}
