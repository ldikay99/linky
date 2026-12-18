/**
 * Bóveda cifrada en archivo para servidores sin llavero del sistema (contenedores, multiusuario).
 * Cada valor va con AES-256-GCM y la clave del registro como AAD (no se pueden intercambiar valores).
 * La clave llega solo por entorno (LINKY_VAULT_KEY, 32 bytes en base64) y nunca se escribe a disco.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SecretStore } from "./secretStore.js";
import { withLock } from "../storage/fileLock.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";

const VERSION = "v1";

export function parseVaultKey(raw: string | undefined): Buffer | null {
  if (!raw?.trim()) return null;
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) throw new Error("LINKY_VAULT_KEY debe ser de 32 bytes en base64.");
  return key;
}

export function sealSecret(key: Buffer, name: string, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(name, "utf8"));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `${VERSION}.${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

export function openSecret(key: Buffer, name: string, sealed: string): string {
  const [v, b64] = sealed.split(".", 2);
  if (v !== VERSION || !b64) throw new Error("Formato de bóveda desconocido.");
  const raw = Buffer.from(b64, "base64");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(name, "utf8"));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

export function createVaultSecretStore(key: Buffer, file: string): SecretStore {
  const id = (service: string, account: string) => `${service}::${account}`;
  // Bóveda dañada: error. Tratarla como vacía haría que el siguiente `set` borrara los demás secretos.
  const load = () => readJsonFileOr<Record<string, string>>(file, {});
  const save = (data: Record<string, string>) => writePrivateJson(file, data, { space: 0 });
  return {
    backend: "vault",
    async set(service, account, secret) {
      const name = id(service, account);
      await withLock(file, async () => save({ ...(await load()), [name]: sealSecret(key, name, secret) }));
    },
    async get(service, account) {
      const name = id(service, account);
      const sealed = (await load())[name];
      if (!sealed) return null;
      try {
        return openSecret(key, name, sealed);
      } catch {
        // Cifrado con otra clave (la web cambió de clave maestra) o dañado: es como no tenerlo y la persona vuelve a
        // conectar; el `set` de entonces reemplaza solo esta entrada.
        return null;
      }
    },
    async delete(service, account) {
      await withLock(file, async () => {
        const data = await load();
        delete data[id(service, account)];
        await save(data);
      });
    },
  };
}
