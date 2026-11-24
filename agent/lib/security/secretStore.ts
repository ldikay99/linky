/**
 * Servicio único de secretos de Linky: tokens de Azure DevOps, sesiones de Ripor y de Azure, y la clave maestra de la web.
 * Nunca plaintext en disco. Preferido: keyring OS (@napi-rs/keyring); en servidores, la bóveda cifrada (LINKY_VAULT_KEY).
 * Alternativa explícita: env LINKY_AZURE_PAT o sesión en memoria.
 * openSecretStore es la entrada para el resto del código: cada acceso queda en la auditoría (ver secretAudit.ts).
 */
import path from "node:path";
import { secretsDir } from "./paths.js";
import { auditedSecretStore } from "./secretAudit.js";
import { createVaultSecretStore, parseVaultKey } from "./vaultStore.js";

export type SecretBackend = "keyring" | "env" | "session" | "vault";

/** Secretos que no van en el almacén de la persona sino en el del equipo (llavero del sistema, sin espacio de nombres). */
export const WEB_MASTER_KEY = { service: "linky-web", account: "master-key" } as const;

export type SecretStore = {
  backend: SecretBackend;
  set(service: string, account: string, secret: string): Promise<void>;
  get(service: string, account: string): Promise<string | null>;
  delete?(service: string, account: string): Promise<void>;
};

const sessionMap = new Map<string, string>();
function sessionKey(service: string, account: string): string {
  return `${service}::${account}`;
}

export function createSessionSecretStore(): SecretStore {
  return {
    backend: "session",
    async set(service, account, secret) {
      sessionMap.set(sessionKey(service, account), secret);
    },
    async get(service, account) {
      return sessionMap.get(sessionKey(service, account)) ?? null;
    },
    async delete(service, account) {
      sessionMap.delete(sessionKey(service, account));
    },
  };
}

export function createEnvSecretStore(envName = "LINKY_AZURE_PAT"): SecretStore {
  return {
    backend: "env",
    async set(_service, _account, secret) {
      process.env[envName] = secret;
    },
    async get() {
      const v = process.env[envName]?.trim();
      return v || null;
    },
    async delete() {
      delete process.env[envName];
    },
  };
}

/**
 * Almacén persistente por defecto. Con LINKY_VAULT_KEY (servidores sin llavero, p. ej. la web multiusuario)
 * usa la bóveda cifrada del directorio de datos; si no, el llavero del sistema. LINKY_SECRET_NAMESPACE
 * separa los secretos de cada persona cuando varias comparten el mismo llavero.
 */
export async function createKeyringSecretStore(): Promise<SecretStore> {
  const vaultKey = parseVaultKey(process.env.LINKY_VAULT_KEY);
  if (vaultKey) return createVaultSecretStore(vaultKey, path.join(secretsDir(), "vault.json"));
  return createOsKeyringSecretStore(process.env.LINKY_SECRET_NAMESPACE?.trim());
}

/** Llavero del sistema; `namespace` antepone un prefijo al servicio. */
export async function createOsKeyringSecretStore(namespace?: string): Promise<SecretStore> {
  const { Entry } = await import("@napi-rs/keyring");
  const svc = (service: string) => (namespace ? `${namespace}/${service}` : service);
  return {
    backend: "keyring",
    async set(service, account, secret) {
      const entry = new Entry(svc(service), account);
      entry.setPassword(secret);
    },
    async get(service, account) {
      try {
        const entry = new Entry(svc(service), account);
        return entry.getPassword();
      } catch {
        return null;
      }
    },
    async delete(service, account) {
      try {
        const entry = new Entry(svc(service), account);
        entry.deletePassword();
      } catch {
        // ignore missing
      }
    },
  };
}

/**
 * Almacén de secretos de la persona, con auditoría de cada acceso. session: memoria del proceso; env: lectura de
 * variables (LINKY_AZURE_PAT, LINKY_RIPOR_COOKIE) y lo demás en memoria; por defecto, bóveda o llavero del sistema.
 */
export async function openSecretStore(backend?: SecretBackend): Promise<SecretStore> {
  const chosen = backend ?? (process.env.LINKY_SECRET_BACKEND as SecretBackend | undefined);
  if (chosen === "session" || chosen === "env") return auditedSecretStore(createSessionSecretStore());
  try {
    return auditedSecretStore(await createKeyringSecretStore());
  } catch (e) {
    throw new Error(
      `Keyring no disponible (${(e as Error).message}). Use LINKY_SECRET_BACKEND=session o LINKY_RIPOR_COOKIE. Nunca archivo plaintext.`,
    );
  }
}

/** Fake inyectable para tests: no toca disco ni OS keyring. */
export function createFakeSecretStore(initial?: Record<string, string>): SecretStore & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    backend: "session",
    async set(service, account, secret) {
      map.set(sessionKey(service, account), secret);
    },
    async get(service, account) {
      return map.get(sessionKey(service, account)) ?? null;
    },
    async delete(service, account) {
      map.delete(sessionKey(service, account));
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

export function clearSessionSecretsForTests(): void {
  sessionMap.clear();
}
