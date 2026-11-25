/**
 * Escrituras inciertas de la persona ("incertidumbre = parar", AGENTS.md): las que el núcleo dejó sin confirmar en su
 * bitácora de Ripor (`ripor-journal.json`), en la de Azure (`idempotency.json`) y en el registro de envíos a Google
 * Chat (`chat-sent.json`, que marca el envío como incierto antes de publicar). Mientras haya alguna, lo que borre ese
 * rastro se bloquea hasta conciliarla (`ripor reconcile`, `azure task reconcile`, `chat reconcile`).
 * Un registro dañado o ilegible cuenta como una escritura incierta: no se puede saber qué quedó pendiente.
 */
import { uncertainChatSends } from "../../../agent/lib/chat/sentLog.js";
import { loadRiporJournal } from "../../../agent/lib/ripor/journal.js";
import { idempotencyPath } from "../../../agent/lib/security/paths.js";
import { readJsonFileOr } from "../../../agent/lib/storage/jsonFile.js";

const OPEN = new Set(["pending", "unknown"]);

export type UncertainWrites = { ripor: number; azure: number; chat: number };

/** Igual que el núcleo (apply/idempotency.ts): sin archivo no hay registros; dañado, falla. */
async function azureOpen(linkyDir: string): Promise<number> {
  const records = (await readJsonFileOr<{ records?: unknown }>(idempotencyPath(linkyDir), { records: [] }))?.records;
  if (!Array.isArray(records)) throw new Error("idempotency.json sin lista de registros.");
  return records.filter((r) => OPEN.has(String((r as { status?: unknown })?.status))).length;
}

/** Un registro dañado o ilegible cuenta como una escritura incierta (fail-closed), nunca como cero. */
const failClosed = (count: Promise<number>) => count.catch(() => 1);

export async function uncertainWrites(linkyDir: string): Promise<UncertainWrites> {
  const [ripor, azure, chat] = await Promise.all([
    failClosed(loadRiporJournal(linkyDir).then((e) => e.filter((x) => OPEN.has(String(x?.status))).length)),
    failClosed(azureOpen(linkyDir)),
    failClosed(uncertainChatSends(linkyDir)),
  ]);
  return { ripor, azure, chat };
}
