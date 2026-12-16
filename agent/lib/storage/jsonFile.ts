/**
 * Archivos JSON locales de Linky (perfil, registros, previews, journal, bóveda).
 *
 * - Lectura: sin BOM (PowerShell 5.1 lo antepone). Si el archivo no existe, `readJsonFileOr` devuelve el valor
 *   por defecto; si existe y está dañado, siempre falla con la ruta. Un journal o un registro de idempotencia
 *   dañado nunca se trata como vacío: eso permitiría repetir escrituras ya hechas.
 * - Escritura: carpeta 0700, archivo 0600 y reemplazo atómico (temporal + rename), así un corte a mitad de
 *   escritura no deja el archivo a medias.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const BOM = /^﻿/;
/** Windows: el antivirus o un lector pueden tener el destino abierto un instante. */
const RENAME_RETRYABLE = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 40;

const errCode = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code;

export class MissingFileError extends Error {
  constructor(readonly file: string) {
    super(`No existe el archivo ${file}.`);
    this.name = "MissingFileError";
  }
}

export function parseJsonText<T>(text: string, source: string): T {
  try {
    return JSON.parse(text.replace(BOM, "")) as T;
  } catch (e) {
    throw new Error(`${source} no es JSON válido (${(e as Error).message}). Corrígelo o restáuralo antes de seguir.`);
  }
}

export async function readJsonFile<T>(file: string): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if (errCode(e) === "ENOENT") throw new MissingFileError(file);
    throw new Error(`No se pudo leer ${file}: ${(e as Error).message}`);
  }
  return parseJsonText<T>(text, file);
}

export async function readJsonFileOr<T>(file: string, fallback: T): Promise<T> {
  try {
    return await readJsonFile<T>(file);
  } catch (e) {
    if (e instanceof MissingFileError) return fallback;
    throw e;
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      if (i >= RENAME_ATTEMPTS || !RENAME_RETRYABLE.has(errCode(e) ?? "")) throw e;
      await new Promise((r) => setTimeout(r, Math.min(50 * i, 200)));
    }
  }
}

/** Escribe `value` como JSON privado (0600) y atómico. `space` 0 deja el JSON compacto. */
export async function writePrivateJson(file: string, value: unknown, opts: { space?: number } = {}): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, opts.space ?? 2), { encoding: "utf8", mode: 0o600 });
    await renameWithRetry(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
