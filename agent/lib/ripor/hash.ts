import { sha256Hex } from "../security/hash.js";

/** Huella del preview de Ripor; `undefined` cuenta como `null` para que el JSON guardado dé la misma huella. */
export function riporSnapshotHash(payload: unknown): string {
  return sha256Hex(JSON.stringify(payload, (_k, v) => (v === undefined ? null : v)), 32);
}
