/**
 * Conciliación de envíos inciertos a Google Chat, sin publicar nada: lee la conversación de destino (la misma lectura
 * de `chat read`) y busca el mensaje por su comienzo, como lo verifica `chat send`. Si hay más mensajes así que los que
 * había justo antes de publicar, quedó `sent`; si no, `not_sent` (se reenvía con su aprobación normal). Si la lectura
 * falla o no trae mensajes, el envío sigue incierto.
 */
import { readJsonFile } from "../storage/jsonFile.js";
import { appendSentLog, isUncertain, loadSentLog, messageProbe, type SentEntry } from "./sentLog.js";

export type ReadChat = (url: string) => Promise<string[]>;
type Draft = { text: string; targetUrl: string; snapshotHash: string };

export type ChatReconcileResult = {
  ok: boolean;
  conciliados: Array<{ id: string; estado: "sent" | "not_sent"; destino: string }>;
  inciertos: Array<{ id: string; error: string; siguiente?: string }>;
};

/** Texto y destino del envío: los guardados al publicar o, en registros anteriores, los del borrador con esa huella. */
async function messageOf(entry: SentEntry, draftFile?: string): Promise<{ text: string; targetUrl: string } | undefined> {
  if (entry.text && entry.targetUrl) return { text: entry.text, targetUrl: entry.targetUrl };
  if (!draftFile) return undefined;
  const draft = await readJsonFile<Draft>(draftFile).catch(() => undefined);
  return draft?.snapshotHash === entry.snapshotHash && draft.text && draft.targetUrl ? { text: draft.text, targetUrl: draft.targetUrl } : undefined;
}

export async function reconcileChatSends(opts: { read: ReadChat; id?: string; draftFile?: string; dataDir?: string }): Promise<ChatReconcileResult> {
  const pending = (await loadSentLog(opts.dataDir)).filter((e) => isUncertain(e) && (!opts.id || e.snapshotHash === opts.id || (opts.id.length >= 8 && e.snapshotHash.startsWith(opts.id))));
  const result: ChatReconcileResult = { ok: true, conciliados: [], inciertos: [] };
  // Una lectura por conversación.
  const reads = new Map<string, Promise<string[]>>();
  for (const entry of pending) {
    const id = entry.snapshotHash;
    const msg = await messageOf(entry, opts.draftFile);
    if (!msg) {
      result.inciertos.push({
        id,
        error: "Sin el texto ni el destino de este envío: indica el borrador que se envió.",
        siguiente: `npm run linky -- chat reconcile --id ${id} --draft <borrador>`,
      });
      continue;
    }
    if (!reads.has(msg.targetUrl)) reads.set(msg.targetUrl, opts.read(msg.targetUrl));
    let messages: string[];
    try {
      messages = await reads.get(msg.targetUrl)!;
    } catch (e) {
      result.inciertos.push({ id, error: `No se pudo leer el chat: ${(e as Error).message}`, siguiente: "npm run linky -- doctor" });
      continue;
    }
    if (!messages.length) {
      result.inciertos.push({ id, error: "La lectura del chat no trajo mensajes: sigue incierto.", siguiente: "npm run linky -- chat read" });
      continue;
    }
    const probe = messageProbe(msg.text);
    const found = messages.filter((m) => m.includes(probe)).length;
    const estado = found > (entry.matchesBefore ?? 0) ? "sent" : "not_sent";
    await appendSentLog({ snapshotHash: id, status: estado, at: new Date().toISOString(), targetUrl: msg.targetUrl }, opts.dataDir);
    result.conciliados.push({ id, estado, destino: msg.targetUrl });
  }
  result.ok = result.inciertos.length === 0;
  return result;
}
