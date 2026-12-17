/**
 * Auditoría de accesos a secretos: qué proceso (cli, mcp, web) y, en la web, qué persona; qué secreto por nombre
 * lógico (azure.pat, ripor.session, google.calendar-ical…); acción (read, write, delete) y resultado (ok, missing, error).
 * Nunca el valor: el registro no tiene campo para él y el nombre sale de una lista fija (logicalSecretName).
 *
 * Destino de cada registro:
 * - el que fije setSecretAuditSink (la web lo pasa a su base de datos);
 * - si no, LINKY_SECRET_AUDIT_FILE (la web lo fija en cada llamada al CLI y luego lo pasa a su base);
 * - si no, secrets/access-log.jsonl en el directorio de datos de Linky (CLI y MCP en el equipo de la persona).
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { secretsDir } from "./paths.js";
import type { SecretStore } from "./secretStore.js";

export type SecretAction = "read" | "write" | "delete";
export type SecretResult = "ok" | "missing" | "error";
export type SecretActor = "cli" | "mcp" | "web";
export type SecretAccess = {
  at: number;
  actor: SecretActor;
  pid: number;
  /** Nombre lógico (ver logicalSecretName). */
  secret: string;
  action: SecretAction;
  result: SecretResult;
  /** Dónde vive: keyring, vault, env, file, session, derived. */
  backend: string;
  /** Persona dueña del secreto (solo en la web). */
  userId?: string;
};
export type SecretAuditSink = (e: SecretAccess) => void;

/** Secretos que conoce Linky. Un nombre es uno de estos, con un ámbito opcional (organización de Azure, servicio). */
export const SECRET_KINDS = ["azure.pat", "azure.web-session", "ripor.session", "google.calendar-ical", "google.account", "google.chat-webhook", "github.token", "web.master-key", "web.vault-key", "ai.api-key", "database.password", "other"] as const;
export const SECRET_NAME = new RegExp(`^(${SECRET_KINDS.map((k) => k.replace(/\./g, "\\.")).join("|")})(:[a-z0-9._-]{1,80})?$`);
const BACKEND = /^[a-z]{1,20}$/;
const ACTORS: readonly SecretActor[] = ["cli", "mcp", "web"];
const ACTIONS: readonly SecretAction[] = ["read", "write", "delete"];
const RESULTS: readonly SecretResult[] = ["ok", "missing", "error"];
/** Al pasar este tamaño, el registro local se rota a access-log.jsonl.1 (se conserva uno anterior). */
const LOCAL_LOG_MAX_BYTES = 512 * 1024;

const clean = (v: string) => v.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 80) || "-";

/**
 * Nombre lógico de una entrada del almacén. null: no se audita por sí sola (trozos de una sesión, que se auditan
 * una vez por su registro session.meta, y la prueba de disponibilidad del llavero de doctor).
 */
export function logicalSecretName(service: string, account: string): string | null {
  if (service === "linky-doctor" || /^session\.\d+$/.test(account)) return null;
  if (service === "linky-azure-devops") return account.startsWith("pat:") ? `azure.pat:${clean(account.slice(4))}` : "azure.pat";
  if (service === "linky-azure-web") return "azure.web-session";
  if (service.startsWith("linky-azure-web:")) return `azure.web-session:${clean(service.slice("linky-azure-web:".length))}`;
  if (service === "linky-ripor") return "ripor.session";
  if (service === "linky-google-calendar") return "google.calendar-ical";
  if (service === "linky-google-oauth") return "google.account";
  if (service === "linky-github") return `github.token:${clean(account)}`;
  if (service === "linky-web" && account === "master-key") return "web.master-key";
  return `other:${clean(service)}`;
}

export function secretActor(): SecretActor {
  const a = process.env.LINKY_SECRET_ACTOR?.trim() as SecretActor | undefined;
  return a && ACTORS.includes(a) ? a : "cli";
}

export function localSecretAuditFile(dataDir?: string): string {
  return path.join(secretsDir(dataDir), "access-log.jsonl");
}

/** Escritura síncrona: el registro queda aunque el proceso termine justo después. */
export function fileSecretAuditSink(file: string, maxBytes = LOCAL_LOG_MAX_BYTES): SecretAuditSink {
  return (e) => {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      if (statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
    } catch {
      // todavía no existe
    }
    appendFileSync(file, `${JSON.stringify(e)}\n`, { encoding: "utf8", mode: 0o600 });
  };
}

let installed: SecretAuditSink | null = null;

/** Fija el destino de los registros de este proceso (la web, las pruebas). null vuelve al predeterminado. */
export function setSecretAuditSink(sink: SecretAuditSink | null): void {
  installed = sink;
}

function currentSink(): SecretAuditSink {
  if (installed) return installed;
  const file = process.env.LINKY_SECRET_AUDIT_FILE?.trim();
  return fileSecretAuditSink(file || localSecretAuditFile());
}

/** Registra un acceso. La auditoría nunca impide usar el secreto: si el destino falla, el acceso sigue. */
export function recordSecretAccess(secret: string, action: SecretAction, result: SecretResult, backend: string, userId?: string): void {
  if (!SECRET_NAME.test(secret) || !BACKEND.test(backend)) throw new Error("Nombre de secreto o almacén inválido para la auditoría.");
  const e: SecretAccess = { at: Date.now(), actor: secretActor(), pid: process.pid, secret, action, result, backend, ...(userId ? { userId } : {}) };
  try {
    currentSink()(e);
  } catch {
    // sin destino disponible (disco lleno, permisos): no se bloquea el trabajo de la persona
  }
}

/** Valida un registro leído de un archivo; cualquier campo de más o fuera de formato lo descarta. */
export function parseSecretAccess(raw: unknown): SecretAccess | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const allowed = new Set(["at", "actor", "pid", "secret", "action", "result", "backend", "userId"]);
  if (Object.keys(o).some((k) => !allowed.has(k))) return null;
  if (typeof o.at !== "number" || !Number.isFinite(o.at)) return null;
  if (typeof o.pid !== "number" || !Number.isInteger(o.pid) || o.pid < 0) return null;
  if (!ACTORS.includes(o.actor as SecretActor) || !ACTIONS.includes(o.action as SecretAction) || !RESULTS.includes(o.result as SecretResult)) return null;
  if (typeof o.secret !== "string" || !SECRET_NAME.test(o.secret)) return null;
  if (typeof o.backend !== "string" || !BACKEND.test(o.backend)) return null;
  if (o.userId !== undefined && (typeof o.userId !== "string" || !/^[0-9a-f-]{1,64}$/i.test(o.userId))) return null;
  return o as SecretAccess;
}

/** Lee un registro JSONL (lo más reciente al final); ignora líneas dañadas. */
export async function readSecretAuditFile(file: string): Promise<SecretAccess[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const out: SecretAccess[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = parseSecretAccess(JSON.parse(line));
      if (e) out.push(e);
    } catch {
      // línea incompleta
    }
  }
  return out;
}

const RAW = new WeakMap<SecretStore, SecretStore>();

/** El almacén sin auditoría, para lecturas internas que no son un acceso (p. ej. ver cuántos trozos había). */
export function rawSecretStore(store: SecretStore): SecretStore {
  return RAW.get(store) ?? store;
}

/** Envuelve un almacén para que cada lectura, escritura y borrado quede en la auditoría. */
export function auditedSecretStore(store: SecretStore): SecretStore {
  if (RAW.has(store)) return store;
  const name = logicalSecretName;
  const audited: SecretStore = {
    backend: store.backend,
    async set(service, account, secret) {
      const n = name(service, account);
      try {
        await store.set(service, account, secret);
      } catch (e) {
        if (n) recordSecretAccess(n, "write", "error", store.backend);
        throw e;
      }
      if (n) recordSecretAccess(n, "write", "ok", store.backend);
    },
    async get(service, account) {
      const n = name(service, account);
      let value: string | null;
      try {
        value = await store.get(service, account);
      } catch (e) {
        if (n) recordSecretAccess(n, "read", "error", store.backend);
        throw e;
      }
      if (n) recordSecretAccess(n, "read", value == null ? "missing" : "ok", store.backend);
      return value;
    },
  };
  if (store.delete) {
    const del = store.delete.bind(store);
    audited.delete = async (service, account) => {
      const n = name(service, account);
      try {
        await del(service, account);
      } catch (e) {
        if (n) recordSecretAccess(n, "delete", "error", store.backend);
        throw e;
      }
      if (n) recordSecretAccess(n, "delete", "ok", store.backend);
    };
  }
  RAW.set(audited, store);
  return audited;
}
