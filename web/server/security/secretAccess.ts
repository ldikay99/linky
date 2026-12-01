/**
 * Auditoría de accesos a secretos en la web (tabla secret_access, la consulta el admin). Reúne:
 * - los del propio servidor: clave maestra, clave del proveedor de IA, contraseña de la base y clave de la bóveda de
 *   cada persona (que se deriva de la maestra);
 * - los de cada llamada al CLI: el proceso hijo los deja en un archivo propio (LINKY_SECRET_AUDIT_FILE) y al terminar
 *   se pasan a la base a nombre de la persona.
 * Lo que se registra antes de abrir la base (la clave maestra se lee primero) queda en espera y se escribe al abrirla.
 */
import { rm } from "node:fs/promises";
import { readSecretAuditFile, setSecretAuditSink, type SecretAccess } from "../../../agent/lib/security/secretAudit.js";
import type { NewSecretAccess, Store } from "../store/types.js";

/** Tope de la espera (sin base abierta); al pasarlo se descartan los más antiguos. */
const MAX_QUEUE = 10_000;
const BATCH = 500;

let store: Store | null = null;
let queue: NewSecretAccess[] = [];
let writing: Promise<void> = Promise.resolve();
let report: (e: Error) => void = () => undefined;

const toRow = (e: SecretAccess, userId?: string): NewSecretAccess => ({
  userId: userId ?? e.userId ?? null,
  actor: e.actor,
  pid: e.pid,
  secret: e.secret,
  action: e.action,
  result: e.result,
  backend: e.backend,
  at: e.at,
});

function enqueue(rows: NewSecretAccess[]): Promise<void> {
  queue.push(...rows);
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  return flush();
}

function flush(): Promise<void> {
  const s = store;
  if (!s) return writing;
  writing = writing.then(async () => {
    while (queue.length) {
      const batch = queue.splice(0, BATCH);
      await s.addSecretAccess(batch).catch((e: Error) => report(e));
    }
  });
  return writing;
}

/** Desde ahora, los accesos a secretos de este proceso (actor web) van a la auditoría de la web (en espera hasta abrir la base). */
export function startSecretAccessLog(): void {
  setSecretAuditSink((e) => void enqueue([toRow({ ...e, actor: "web" })]));
}

/** Base donde se escriben; escribe lo que estaba en espera. `onError` recibe fallos de escritura (sin valores). */
export async function attachSecretAccessLog(s: Store, onError?: (e: Error) => void): Promise<void> {
  store = s;
  if (onError) report = onError;
  await flush();
}

/** Pasa a la auditoría los accesos que dejó un proceso del CLI de la persona y borra el archivo. */
export async function ingestSecretAccessFile(userId: string, file: string): Promise<number> {
  const entries = await readSecretAuditFile(file);
  await rm(file, { force: true });
  if (entries.length) await enqueue(entries.map((e) => toRow(e, userId)));
  return entries.length;
}

/** Espera a que se escriba lo pendiente y suelta la base (al apagar el servidor). */
export async function stopSecretAccessLog(): Promise<void> {
  await flush();
  setSecretAuditSink(null);
  store = null;
}
