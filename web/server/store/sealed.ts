/**
 * Cifrado de cada columna con contenido de la persona, igual en SQLite y PostgreSQL.
 * La AAD (dato asociado) nombra la columna y el id del registro: un valor copiado a otra fila o columna no abre.
 * Cambiar estos textos deja ilegibles los datos ya guardados (y, en las huellas de la memoria, la deja sin índice).
 */
import type { KeyRing } from "../security/crypto.js";
import type { UiMessage } from "../../shared/protocol.js";
import { normalized, termCounts, tokens } from "../memory/terms.js";
import type { FileDocBody, MemoryKind, RequestBody, StoredHistory } from "./types.js";

/** Entrada del índice de la memoria de una fila: huellas de sus términos con su frecuencia, largo y huella de recuerdo. */
export type MemoryIndex = { terms: Buffer[]; tf: number[]; length: number; digest: Buffer | null };

export function sealer(keys: KeyRing) {
  const text = (aad: string) => ({
    seal: (userId: string, id: string, value: string) => keys.seal(userId, "data", `${aad}:${id}`, value),
    open: (userId: string, id: string, sealed: Uint8Array) => keys.open(userId, "data", `${aad}:${id}`, Buffer.from(sealed)).toString("utf8"),
  });
  const json = <T>(aad: string) => ({
    seal: (userId: string, id: string, value: T) => keys.sealJson(userId, `${aad}:${id}`, value),
    open: (userId: string, id: string, sealed: Uint8Array) => keys.openJson<T>(userId, `${aad}:${id}`, Buffer.from(sealed)),
  });
  return {
    title: text("conv-title"),
    transcript: json<UiMessage[]>("conv-transcript"),
    history: json<StoredHistory>("conv-history"),
    fileName: text("file-name"),
    fileDoc: json<FileDocBody>("file-doc"),
    memoryText: text("mem"),
    memoryVector: json<number[]>("mem-vec"),
    /** Con la clave de quien pide: quien la recibe la lee porque el servidor la abre con ese id. */
    requestBody: json<RequestBody>("leader-request"),
    requestReply: text("leader-request-reply"),
    approvalInput: json<Record<string, unknown>>("approval"),
    /** Huella de un término de la memoria (16 bytes): la misma palabra da la misma huella solo dentro de la persona. */
    memoryTerm: (userId: string, term: string) => Buffer.from(keys.mac(userId, "memory-mac", `term:${term}`).slice(0, 32), "hex"),
    /** Huella de un recuerdo normalizado (32 bytes), para no guardarlo dos veces sin descifrar los demás. */
    memoryDigest: (userId: string, normalized: string) => Buffer.from(keys.mac(userId, "memory-mac", `fact:${normalized}`), "hex"),
  };
}

export type Sealer = ReturnType<typeof sealer>;

/** Lo que el índice guarda de un texto de la memoria: solo huellas y conteos, nunca palabras. */
export function memoryIndex(s: Sealer, userId: string, kind: MemoryKind, text: string): MemoryIndex {
  const { counts, length } = termCounts(text);
  const terms: Buffer[] = [];
  const tf: number[] = [];
  for (const [term, n] of counts) {
    terms.push(s.memoryTerm(userId, term));
    tf.push(n);
  }
  return { terms, tf, length, digest: kind === "fact" ? s.memoryDigest(userId, normalized(text)) : null };
}

/** Huellas de los términos distintos de una consulta (hasta 32). */
export const queryTerms = (s: Sealer, userId: string, query: string) =>
  [...new Set(tokens(query))].slice(0, 32).map((t) => s.memoryTerm(userId, t));
