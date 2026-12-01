import { sha256Hex } from "../security/hash.js";
import { idempotencyPath } from "../security/paths.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import type { ApplyPreview, PlannedChange } from "../types.js";

export type JournalStatus = "pending" | "completed" | "unknown" | "failed" | "reconciled";

export type JournalRecord = {
  key: string;
  status: JournalStatus;
  action: string;
  workItemId?: number;
  at: string;
  updatedAt: string;
  previewSnapshotHash: string;
  note?: string;
  /** Qué se esperaba escribir en un item existente: permite reconciliar updates y transiciones leyéndolo. */
  target?: { workItemId: number; fields?: Record<string, unknown>; toState?: string };
};

type Store = { records: JournalRecord[] };

/** Registro dañado: error (fail-closed). Tratarlo como vacío permitiría repetir escrituras ya hechas. */
const load = (dataDir?: string) => readJsonFileOr<Store>(idempotencyPath(dataDir), { records: [] });

const save = (store: Store, dataDir?: string) => writePrivateJson(idempotencyPath(dataDir), store);

export function buildClientKey(parts: Array<string | number | undefined>): string {
  return parts.filter((p) => p !== undefined && p !== "").join("::");
}

/** Hash canónico del preview (cambios) para congelar la aprobación. */
export function hashPreviewSnapshot(preview: Pick<ApplyPreview, "changes" | "generatedAt">): string {
  const canonical = JSON.stringify({
    generatedAt: preview.generatedAt,
    changes: preview.changes,
  });
  return sha256Hex(canonical);
}

export async function getJournal(key: string, dataDir?: string): Promise<JournalRecord | undefined> {
  const store = await load(dataDir);
  return store.records.find((r) => r.key === key);
}

export async function writeJournal(rec: JournalRecord, dataDir?: string): Promise<void> {
  const store = await load(dataDir);
  const idx = store.records.findIndex((r) => r.key === rec.key);
  if (idx >= 0) store.records[idx] = rec;
  else store.records.push(rec);
  await save(store, dataDir);
}

/**
 * Marca pending ANTES de la request. Si ya hay pending/unknown, fail-closed.
 */
export async function beginPending(args: {
  key: string;
  action: string;
  previewSnapshotHash: string;
  target?: JournalRecord["target"];
  dataDir?: string;
}): Promise<JournalRecord> {
  const existing = await getJournal(args.key, args.dataDir);
  if (existing?.status === "completed" || existing?.status === "reconciled") {
    return existing;
  }
  if (existing?.status === "pending" || existing?.status === "unknown") {
    throw new Error(
      `FAIL_CLOSED:${args.key}: estado journal=${existing.status}. ` +
        `No se reintenta automáticamente. Ejecute reconcileClientKey antes de continuar.`,
    );
  }
  const now = new Date().toISOString();
  const rec: JournalRecord = {
    key: args.key,
    status: "pending",
    action: args.action,
    at: existing?.at ?? now,
    updatedAt: now,
    previewSnapshotHash: args.previewSnapshotHash,
    target: args.target,
  };
  await writeJournal(rec, args.dataDir);
  return rec;
}

/** Cambia el estado de un registro existente (lo creó `beginPending`). */
async function transition(key: string, patch: Partial<JournalRecord>, dataDir?: string): Promise<void> {
  const existing = await getJournal(key, dataDir);
  if (!existing) throw new Error(`Journal missing for ${key}`);
  await writeJournal({ ...existing, ...patch, updatedAt: new Date().toISOString() }, dataDir);
}

export const markCompleted = (key: string, workItemId: number, dataDir?: string) => transition(key, { status: "completed", workItemId }, dataDir);

export const markUnknown = (key: string, note: string, dataDir?: string) => transition(key, { status: "unknown", note }, dataDir);

export const markFailed = (key: string, note: string, dataDir?: string) => transition(key, { status: "failed", note }, dataDir);

export async function markReconciled(key: string, workItemId: number, dataDir?: string): Promise<void> {
  const existing = await getJournal(key, dataDir);
  const now = new Date().toISOString();
  await writeJournal(
    {
      key,
      status: "reconciled",
      action: existing?.action ?? "reconcile",
      workItemId,
      at: existing?.at ?? now,
      updatedAt: now,
      previewSnapshotHash: existing?.previewSnapshotHash ?? "",
      note: "reconciled via marker/WIQL",
    },
    dataDir,
  );
}

export function isUncertainError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err);
  return (
    /SIMULATED_RESPONSE_LOSS|time-?out|ECONNRESET|socket|network|fetch failed|aborted|terminated|UND_ERR/i.test(msg) ||
    // 5xx: el servidor pudo haber escrito antes de fallar. JSON inválido: la respuesta llegó cortada.
    /HTTP 5\d\d|Unexpected (end|token)|is not valid JSON|JSON\.parse/i.test(msg) ||
    /respuesta falló|uncertain|unknown/i.test(msg)
  );
}

export type { PlannedChange };
