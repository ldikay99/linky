/** El código del puente listo para copiar, con la dirección de esta Linky ya puesta (es lo único que cambia). */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PUENTE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../google/puente");
const PLACEHOLDER = "https://linky.example.com";

export async function bridgeFiles(origin: string): Promise<Array<{ nombre: string; contenido: string }>> {
  return Promise.all(["Puente.gs", "appsscript.json"].map(async (nombre) => ({ nombre, contenido: (await readFile(path.join(PUENTE_DIR, nombre), "utf8")).replace(/\r\n/g, "\n").replaceAll(PLACEHOLDER, origin) })));
}
