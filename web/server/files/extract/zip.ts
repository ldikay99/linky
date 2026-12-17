/**
 * Lectura acotada de ZIP (Office, OpenDocument y apps de Apple lo son por dentro).
 * - `listZip` lee solo el directorio central: nombres y tamaños declarados, sin descomprimir nada.
 * - `readParts` descomprime solo las partes pedidas y nunca más de lo que el directorio declara (fflate escribe en un
 *   búfer del tamaño declarado y recorta el resto), con tope por parte y en total: una bomba de descompresión no crece.
 */
import { unzipSync } from "fflate";
import { MAX_XML_PART, Rejected } from "./types.ts";

export type ZipEntry = { name: string; size: number; packed: number };
export type ZipListing = { entries: ZipEntry[]; total: number; truncated: boolean };

/** Más entradas o más bytes declarados que esto no es un documento: es un paquete (o una bomba). */
export const zipLimits = { entries: 20_000, total: 600 * 1024 * 1024, /** Veces que crece al descomprimirse, en partes de más de `grace` bytes. */ ratio: 200, grace: 16 * 1024 * 1024 };

class Enough extends Error {}

/** Directorio central. null si no es un ZIP válido (cabecera dañada, truncado). */
export function listZip(bytes: Uint8Array): ZipListing | null {
  const entries: ZipEntry[] = [];
  let total = 0;
  let truncated = false;
  try {
    unzipSync(bytes, {
      filter: (f) => {
        if (entries.length >= zipLimits.entries) {
          truncated = true;
          throw new Enough();
        }
        entries.push({ name: f.name, size: f.originalSize, packed: f.size });
        total += f.originalSize;
        return false;
      },
    });
  } catch (e) {
    if (!(e instanceof Enough)) return null;
  }
  return { entries, total, truncated };
}

/** Partes pedidas por nombre exacto o por función. Las que no existen no aparecen; el tope por parte es MAX_XML_PART. */
export function readParts(bytes: Uint8Array, want: (name: string) => boolean, maxPart = MAX_XML_PART, maxTotal = maxPart * 4): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  let total = 0;
  try {
    const files = unzipSync(bytes, {
      filter: (f) => {
        if (!want(f.name)) return false;
        if (f.originalSize > maxPart) throw new Rejected("heavy", `${f.name} declara ${f.originalSize} bytes`);
        total += f.originalSize;
        if (total > maxTotal) throw new Rejected("heavy", "las partes pedidas superan el total permitido");
        return true;
      },
    });
    for (const [name, data] of Object.entries(files)) out.set(name, data);
  } catch (e) {
    if (e instanceof Rejected) throw e;
    throw new Rejected("damaged", "ZIP ilegible");
  }
  return out;
}

export const utf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);
