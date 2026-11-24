/** Huellas SHA-256 de Linky: snapshot de previews (aprobación), claves de idempotencia y bytes de adjuntos. */
import { createHash } from "node:crypto";

/** SHA-256 en hexadecimal, recortado a `length` caracteres (64 = completo). */
export function sha256Hex(data: string | Uint8Array, length = 64): string {
  return createHash("sha256").update(data).digest("hex").slice(0, length);
}

/** Huella del JSON de un valor (el orden de las claves cuenta: se calcula sobre el mismo objeto que se guarda). */
export function jsonHash(value: unknown, length = 32): string {
  return sha256Hex(JSON.stringify(value), length);
}
