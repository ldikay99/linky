/**
 * Escrituras inciertas de la persona ("incertidumbre = parar", AGENTS.md): las que el núcleo dejó sin confirmar en su
 * bitácora de Ripor (`ripor-journal.json`) y en la de Azure (`idempotency.json`). Mientras haya alguna, lo que borre
 * ese rastro se bloquea hasta conciliarla (`ripor reconcile`, `azure task reconcile`). Google Chat no lleva bitácora.
 */
import { readFile } from "node:fs/promises";
import { loadRiporJournal } from "../../../agent/lib/ripor/journal.js";
import { idempotencyPath } from "../../../agent/lib/security/paths.js";

const OPEN = new Set(["pending", "unknown"]);

export type UncertainWrites = { ripor: number; azure: number };

/** Igual que el núcleo (apply/idempotency.ts): sin archivo o ilegible, no hay registros. */
async function azureOpen(linkyDir: string): Promise<number> {
  try {
    const records = (JSON.parse(await readFile(idempotencyPath(linkyDir), "utf8")) as { records?: Array<{ status?: string }> }).records;
    return Array.isArray(records) ? records.filter((r) => OPEN.has(String(r?.status))).length : 0;
  } catch {
    return 0;
  }
}

export async function uncertainWrites(linkyDir: string): Promise<UncertainWrites> {
  const [ripor, azure] = await Promise.all([loadRiporJournal(linkyDir).then((e) => e.filter((x) => OPEN.has(x.status)).length), azureOpen(linkyDir)]);
  return { ripor, azure };
}
