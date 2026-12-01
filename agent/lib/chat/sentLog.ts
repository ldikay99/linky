/**
 * Registro de envíos a Google Chat (`chat-sent.json`), uno por borrador: `unknown` se escribe ANTES de publicar (con el
 * destino y el texto, para poder conciliarlo) y pasa a `sent` cuando el mensaje se ve en el chat. Un `unknown` que
 * queda es un envío incierto: `chat reconcile` lo marca `sent` o `not_sent` leyendo el chat, y el texto se borra.
 */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";

export type SentStatus = "sent" | "unknown" | "not_sent";
export type SentEntry = {
  snapshotHash: string;
  status: SentStatus;
  at: string;
  /** Conversación de destino. */
  targetUrl?: string;
  /** Texto del mensaje: solo mientras el envío está incierto. */
  text?: string;
  /** Mensajes con el mismo comienzo que ya había en el chat justo antes de publicar. */
  matchesBefore?: number;
};
export type SentLog = SentEntry[];

const RESOLVED = new Set<string>(["sent", "not_sent"]);

export const sentLogPath = (dataDir?: string) => path.join(linkyDataDir(dataDir), "chat-sent.json");

/** Registro dañado: error. Tratarlo como vacío permitiría reenviar un mensaje ya publicado. */
export async function loadSentLog(dataDir?: string): Promise<SentLog> {
  const file = sentLogPath(dataDir);
  const log = await readJsonFileOr<unknown>(file, []);
  if (!Array.isArray(log)) throw new Error(`${file} no es una lista de envíos. Corrígelo o restáuralo antes de seguir.`);
  return log as SentLog;
}

/** Reemplaza la entrada de ese borrador. Al resolverse (sent / not_sent) no se guarda el texto. */
export async function appendSentLog(entry: SentEntry, dataDir?: string): Promise<void> {
  const log = (await loadSentLog(dataDir)).filter((e) => e.snapshotHash !== entry.snapshotHash);
  log.push(RESOLVED.has(entry.status) ? { ...entry, text: undefined, matchesBefore: undefined } : entry);
  await writePrivateJson(sentLogPath(dataDir), log);
}

export async function updateSentEntry(snapshotHash: string, patch: Partial<SentEntry>, dataDir?: string): Promise<void> {
  const log = await loadSentLog(dataDir);
  const row = log.find((e) => e.snapshotHash === snapshotHash);
  if (!row) return;
  Object.assign(row, patch);
  await writePrivateJson(sentLogPath(dataDir), log);
}

/** Inciertos: todo lo que no esté resuelto (un estado desconocido también cuenta, fail-closed). */
export const isUncertain = (e: SentEntry | undefined) => !RESOLVED.has(String(e?.status));

/** Envíos que quedaron sin verificar (se concilian con `chat reconcile`). */
export async function uncertainChatSends(dataDir?: string): Promise<number> {
  return (await loadSentLog(dataDir)).filter(isUncertain).length;
}

/** Comienzo del mensaje con el que se reconoce en el chat (el mismo al verificar el envío y al conciliar). */
export function messageProbe(text: string): string {
  return text.split("\n").find((l) => l.trim().length > 8)?.trim().slice(0, 40) ?? text.slice(0, 40);
}
