/**
 * Cifrado de todo lo que la web guarda (conversaciones, títulos, adjuntos, aprobaciones).
 * AES-256-GCM con una clave por persona y propósito derivada de la maestra (HKDF-SHA256);
 * el identificador del registro va como AAD, así un dato no se puede mover a otro registro.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { auditedSecretStore, recordSecretAccess } from "../../../agent/lib/security/secretAudit.js";
import { WEB_MASTER_KEY, createOsKeyringSecretStore } from "../../../agent/lib/security/secretStore.js";

const VERSION = 1;

/**
 * files-mac: huella (HMAC) de los adjuntos y nombre de su carpeta; separada de la clave que los cifra.
 * memory-mac: huellas de los términos de la memoria, para buscar en la base sin guardar las palabras.
 * ai-keys: llaves de los proveedores de IA de la plataforma (con el id PLATFORM, no el de una persona).
 */
export type Purpose = "data" | "files" | "files-mac" | "memory-mac" | "vault" | "ai-keys";

/** Dueño de lo que es de toda la plataforma (no de una persona) al derivar su clave. */
export const PLATFORM = "plataforma";

/**
 * Un dato cifrado que no abre con la clave actual: otra clave maestra o un dato dañado. Las lecturas de listas lo saltan
 * (store/unreadable.ts); cualquier otro error sigue siendo un error.
 */
export class UnreadableError extends Error {
  constructor(message = "El dato cifrado no abre con la clave maestra actual.") {
    super(message);
    this.name = "UnreadableError";
  }
}

export class KeyRing {
  readonly #master: Buffer;
  readonly #cache = new Map<string, Buffer>();

  constructor(master: Buffer) {
    if (master.length !== 32) throw new Error("La clave maestra debe ser de 32 bytes.");
    this.#master = master;
  }

  key(userId: string, purpose: Purpose): Buffer {
    const id = `${userId}:${purpose}`;
    let k = this.#cache.get(id);
    if (!k) {
      k = Buffer.from(hkdfSync("sha256", this.#master, Buffer.from(userId, "utf8"), `linky-web/${purpose}/v1`, 32));
      this.#cache.set(id, k);
    }
    return k;
  }

  seal(userId: string, purpose: Purpose, aad: string, plain: Buffer | string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key(userId, purpose), iv);
    c.setAAD(Buffer.from(aad, "utf8"));
    const body = Buffer.concat([c.update(typeof plain === "string" ? Buffer.from(plain, "utf8") : plain), c.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), body]);
  }

  open(userId: string, purpose: Purpose, aad: string, sealed: Buffer): Buffer {
    if (sealed[0] !== VERSION) throw new UnreadableError("Versión de cifrado desconocida.");
    const d = createDecipheriv("aes-256-gcm", this.key(userId, purpose), sealed.subarray(1, 13));
    d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(sealed.subarray(13, 29));
    try {
      return Buffer.concat([d.update(sealed.subarray(29)), d.final()]);
    } catch {
      throw new UnreadableError();
    }
  }

  /** HMAC-SHA256 en hexadecimal con la clave de la persona: huella que solo se puede calcular con su clave. */
  mac(userId: string, purpose: Purpose, value: Buffer | string): string {
    return createHmac("sha256", this.key(userId, purpose)).update(value).digest("hex");
  }

  sealJson(userId: string, aad: string, value: unknown): Buffer {
    return this.seal(userId, "data", aad, JSON.stringify(value));
  }

  openJson<T>(userId: string, aad: string, sealed: Buffer): T {
    return JSON.parse(this.open(userId, "data", aad, sealed).toString("utf8")) as T;
  }
}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export const sha256 = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Clave maestra y de dónde salió. `save` solo existe si el llavero no tenía ninguna: es una clave nueva que todavía no
 * se guardó. Se guarda únicamente si la base no tiene nada cifrado (ver store/keyCheck.ts): sobre datos existentes,
 * una clave nueva los dejaría ilegibles.
 */
export type MasterKey = { key: Buffer; source: "env" | "file" | "keyring"; save?: () => Promise<void> };

/**
 * Clave maestra: variable de entorno, archivo (secreto de Docker) o, en el equipo de la persona, el llavero del sistema.
 * Nunca se crea aquí: si el llavero no la tiene, llega una nueva sin guardar y la comprobación contra la base decide.
 * Pasa por el servicio de secretos de Linky: cada lectura o creación queda en la auditoría.
 */
export async function resolveMasterKey(fromEnv: string | undefined, source: "env" | "file" = "env"): Promise<MasterKey> {
  if (fromEnv) {
    const k = Buffer.from(fromEnv.trim(), "base64");
    recordSecretAccess("web.master-key", "read", k.length === 32 ? "ok" : "error", source);
    if (k.length !== 32) throw new Error("LINKY_WEB_MASTER_KEY debe ser de 32 bytes en base64.");
    return { key: k, source };
  }
  const keyring = auditedSecretStore(await createOsKeyringSecretStore());
  const stored = await keyring.get(WEB_MASTER_KEY.service, WEB_MASTER_KEY.account);
  if (stored) return { key: Buffer.from(stored, "base64"), source: "keyring" };
  const k = randomBytes(32);
  return { key: k, source: "keyring", save: () => keyring.set(WEB_MASTER_KEY.service, WEB_MASTER_KEY.account, k.toString("base64")) };
}
