/**
 * Espacio de Linky de cada persona. En su propio equipo, owner usa su Linky de siempre
 * (~/.linky y su llavero), así todo lo que ya conectó en el CLI aparece en la web.
 * Las demás cuentas tienen cada una su directorio y su bóveda cifrada (clave derivada, nunca en disco).
 * Cada llamada al CLI deja sus accesos a secretos en un archivo propio que luego pasa a la auditoría de la web.
 */
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { forgetWarm, runCli, warmLimits } from "../../../agent/lib/mcp/server.js";
import { recordSecretAccess } from "../../../agent/lib/security/secretAudit.js";
import type { Config } from "../config.js";
import { removeInside } from "../files/safeRemove.js";
import type { KeyRing } from "../security/crypto.js";
import { ingestSecretAccessFile } from "../security/secretAccess.js";
import type { UserRow } from "../store/db.js";
import { accessEnv, type AccessStore } from "./access.js";
import { deniedIn, revokeDenied } from "./huPermission.js";
import type { Store } from "../store/db.js";
import { createSlots, defaultHosts, defaultSlots } from "./slots.js";

export type Workspace = {
  /** Persona dueña del espacio (a su nombre quedan los accesos a secretos). */
  userId: string;
  /** Directorio de datos de Linky de la persona. */
  linkyDir: string;
  /** Archivos temporales de la web (planes del día, evidencias descifradas para adjuntar). */
  scratchDir: string;
  env: Record<string, string>;
  /** Alcance del rol para el CLI (LINKY_ACCESS), leído en cada llamada: si el admin lo cambia, rige ya. */
  access?: () => Promise<string>;
  /** Lo que trajo el puente de Google, para los comandos que lo usan (ver puente/puente.ts). */
  google?: (args: string[]) => Promise<{ env: Record<string, string>; done: () => Promise<void> } | null>;
  /** Azure negó crear una HU en ese proyecto: se quita su «Puedo crear HU» ahí (ver huPermission.ts). */
  huDenied?: (place: { org: string; proyecto: string }) => Promise<unknown>;
};

/** `store`: para leer el rol en cada llamada al CLI (modo multi). Sin él, en multi rige el rol más estrecho. */
export function createWorkspaces(config: Config, keys: KeyRing, store?: AccessStore & Partial<Pick<Store, "updateUser" | "audit">>) {
  const cache = new Map<string, Workspace>();
  const access = (userId: string) => () => accessEnv(store, userId);
  const writable = store?.updateUser && store.audit ? (store as Pick<Store, "userById" | "updateUser" | "audit">) : null;
  /** Lo completa puente/index.ts al registrar sus rutas. */
  const extra: { google?: (ws: Workspace, args: string[]) => ReturnType<NonNullable<Workspace["google"]>> } = {};
  /** En un servidor para otras personas ningún comando abre un navegador. */
  const noBrowser: Record<string, string> = config.ownMachine ? {} : { LINKY_NO_BROWSER: "1" };

  /** Clave de la bóveda de la persona, derivada de la maestra (una vez por proceso: el espacio queda en caché). */
  function vaultKey(userId: string): string {
    recordSecretAccess("web.vault-key", "read", "ok", "derived", userId);
    return keys.key(userId, "vault").toString("base64");
  }

  /** Owner usa su ~/.linky de siempre (CLI y MCP incluidos): la web no es dueña de esa carpeta. */
  const usesOwnLinky = (user: UserRow) => config.ownMachine && user.role === "owner";

  /** La aplicación de Google de la empresa: cada comando la necesita para renovar el acceso de la persona. */
  const google: Record<string, string> = config.google ? { LINKY_GOOGLE_CLIENT_ID: config.google.id, LINKY_GOOGLE_CLIENT_SECRET: config.google.secret, LINKY_GOOGLE_DOMAIN: config.google.domain ?? "" } : {};

  function forUser(user: UserRow): Workspace {
    let ws = cache.get(user.id);
    if (ws) return ws;
    if (usesOwnLinky(user)) {
      const linkyDir = process.env.LINKY_DATA_DIR ? path.resolve(process.env.LINKY_DATA_DIR) : path.join(homedir(), ".linky");
      // Sin llavero del sistema (Docker, servidores): bóveda cifrada con clave derivada de la maestra.
      const env: Record<string, string> = config.secretBackend === "vault" ? { LINKY_SECRET_BACKEND: "vault", LINKY_VAULT_KEY: vaultKey(user.id) } : {};
      ws = { userId: user.id, linkyDir, scratchDir: path.join(config.dataDir, "scratch", user.id), env: { ...env, ...google, ...noBrowser }, access: access(user.id) };
    } else {
      const base = path.join(config.dataDir, "users", user.id);
      ws = {
        userId: user.id,
        linkyDir: path.join(base, "linky"),
        scratchDir: path.join(base, "scratch"),
        // La bóveda de la persona siempre: un LINKY_SECRET_BACKEND heredado del servidor no la reemplaza.
        env: { LINKY_DATA_DIR: path.join(base, "linky"), LINKY_SECRET_BACKEND: "vault", LINKY_VAULT_KEY: vaultKey(user.id), ...google, ...noBrowser },
        access: access(user.id),
      };
    }
    const mine = ws;
    mine.google = async (args) => (await extra.google?.(mine, args)) ?? null;
    if (writable) mine.huDenied = (place) => revokeDenied(writable, user.id, place);
    cache.set(user.id, ws);
    return ws;
  }

  /**
   * "Borrar mis datos" en disco. Con espacio propio en la web (`users/<id>`: modo multi y cuentas que no son owner)
   * se borra completo: bóveda, perfiles del navegador, previews, bitácora, adjuntos de reuniones y scratch. La dueña en
   * modo single conserva ~/.linky y sus credenciales: se borra solo lo que guarda la web (`scratch/<id>`).
   * Antes se cierran los navegadores de Linky de esa persona, y nada de ella corre mientras tanto (misma cola).
   */
  async function wipe(user: UserRow): Promise<"space" | "scratch"> {
    const own = usesOwnLinky(user);
    const ws = forUser(user);
    await serializedFor(user.id, async () => {
      await slots.idle(user.id, 30_000);
      if (!own && existsSync(path.join(ws.linkyDir, "browser-profiles"))) await cli(ws, ["cleanup"], { timeoutMs: 60_000 }).catch(() => null);
      forgetWarm(user.id);
      await removeInside(path.join(config.dataDir, own ? "scratch" : "users"), user.id);
    });
    return own ? "scratch" : "space";
  }

  return { forUser, wipe, extra };
}

/** Procesos del CLI a la vez en todo el servidor (LINKY_WEB_MAX_PROCESOS; por defecto, dos por núcleo). */
const MAX_PROCESSES = Number(process.env.LINKY_WEB_MAX_PROCESOS) || defaultSlots();
const slots = createSlots(MAX_PROCESSES);
warmLimits({ max: defaultHosts(MAX_PROCESSES), spares: Math.max(1, Math.min(4, MAX_PROCESSES >> 2)) });

/** Cola por persona para las herramientas que usan su perfil de navegador (una a la vez). */
const queues = new Map<string, Promise<unknown>>();
export function serializedFor<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(userId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  queues.set(userId, next.catch(() => undefined));
  return next;
}

export type CliResult = { ok: boolean; text: string; json: unknown | null; timedOut: boolean };

export async function cli(ws: Workspace, args: string[], opts: { timeoutMs?: number; env?: Record<string, string>; signal?: AbortSignal; waitsForPerson?: boolean } = {}): Promise<CliResult> {
  await mkdir(ws.scratchDir, { recursive: true, mode: 0o700 });
  const auditFile = path.join(ws.scratchDir, `${randomUUID()}.secretos.jsonl`);
  // Siempre se fija (vacío = sin rol): un LINKY_ACCESS del proceso del servidor no se hereda.
  const google = (await ws.google?.(args)) ?? null;
  const env = { ...ws.env, ...google?.env, ...opts.env, LINKY_ACCESS: ws.access ? await ws.access() : "", LINKY_SECRET_ACTOR: "web", LINKY_SECRET_AUDIT_FILE: auditFile };
  let r: Awaited<ReturnType<typeof runCli>>;
  try {
    const launch = () => runCli(args, opts.timeoutMs ?? 120_000, { env, signal: opts.signal, ...(opts.waitsForPerson ? {} : { owner: ws.userId }) });
    // Un inicio de sesión espera minutos a la persona sin gastar nada: no ocupa cupo ni un proceso caliente.
    r = await (opts.waitsForPerson ? launch() : slots.run(ws.userId, launch));
  } finally {
    await google?.done();
    await ingestSecretAccessFile(ws.userId, auditFile).catch(() => 0);
  }
  const text = (r.stdout.trim() || r.stderr.trim() || "(sin salida)").slice(0, 200_000);
  let json: unknown | null = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  if (r.timedOut) return { ok: false, text: "Tiempo agotado; el proceso se cerró por completo.", json: null, timedOut: true };
  // Chat, panel o automatización: si Azure negó crear una HU, «Puedo crear HU» se quita ahí mismo.
  const denied = ws.huDenied && text.includes("permisoHuRetirado") ? deniedIn(text) : null;
  if (denied) await ws.huDenied!(denied).catch(() => false);
  return { ok: r.code === 0, text, json, timedOut: false };
}

/** Escribe un JSON temporal en el espacio de la persona (sin secretos) y lo borra al terminar. */
export async function withTempJson<T>(ws: Workspace, value: unknown, fn: (file: string) => Promise<T>, keep = false): Promise<T> {
  await mkdir(ws.scratchDir, { recursive: true, mode: 0o700 });
  const file = path.join(ws.scratchDir, `${randomUUID()}.json`);
  await writeFile(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  try {
    return await fn(file);
  } finally {
    if (!keep) await rm(file, { force: true });
  }
}
