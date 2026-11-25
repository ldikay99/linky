/**
 * Registro de envíos a Google Chat (`chat-sent.json`), uno por borrador: `unknown` se escribe ANTES de publicar y pasa
 * a `sent` solo cuando el mensaje se ve en el chat. Un `unknown` que queda es un envío incierto.
 */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";

export type SentLog = Array<{ snapshotHash: string; status: "sent" | "unknown"; at: string }>;

export const sentLogPath = (dataDir?: string) => path.join(linkyDataDir(dataDir), "chat-sent.json");

/** Registro dañado: error. Tratarlo como vacío permitiría reenviar un mensaje ya publicado. */
export async function loadSentLog(dataDir?: string): Promise<SentLog> {
  const file = sentLogPath(dataDir);
  const log = await readJsonFileOr<unknown>(file, []);
  if (!Array.isArray(log)) throw new Error(`${file} no es una lista de envíos. Corrígelo o restáuralo antes de seguir.`);
  return log as SentLog;
}

export async function appendSentLog(entry: SentLog[number], dataDir?: string): Promise<void> {
  const log = (await loadSentLog(dataDir)).filter((e) => e.snapshotHash !== entry.snapshotHash);
  log.push(entry);
  await writePrivateJson(sentLogPath(dataDir), log);
}

/** Envíos que quedaron sin verificar (se revisan con `chat read` antes de `chat send --resend`). */
export async function uncertainChatSends(dataDir?: string): Promise<number> {
  return (await loadSentLog(dataDir)).filter((e) => e?.status !== "sent").length;
}
