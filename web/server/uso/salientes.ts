/** De dónde sale el texto completo de cada escritura: lo que guardó su vista previa, no el resumen (que va recortado). */
import { readFile } from "node:fs/promises";
import type { StoredHistory } from "../store/db.js";

const json = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

/** Lo que escribirá en Azure una propuesta guardada (Task suelta, cambios en lote o plan del día). null: no se pudo leer. */
export async function textosDeArchivo(file: string | undefined): Promise<unknown[] | null> {
  if (!file) return null;
  try {
    const p = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    return [p.fields, p.transition, p.comment, p.steps, p.changes, p.attachments, p.relations];
  } catch {
    return null;
  }
}

export async function textosDe(tool: string, input: Record<string, unknown>, history: StoredHistory, shown: unknown): Promise<unknown[]> {
  if (tool === "ripor_apply") return history.ripor?.op === "delete" ? [] : [history.ripor?.card.fields?.filter((f) => f.label !== "Antes").map((f) => f.value)];
  if (tool === "chat_send") return [json(history.previews.chat_draft ?? "")];
  if (tool === "hoja_aplicar") return [json(history.previews.hoja_preparar ?? "")];
  if (tool === "azure_day_apply") return (await textosDeArchivo(history.dayPreviewFile)) ?? [json(history.previews.azure_day_preview ?? "")];
  const card = history.taskCards?.[String(shown ?? input.snapshot ?? "")];
  if (card) return (await textosDeArchivo(card.file)) ?? [json(card.text)];
  const { shownPreview: _s, snapshot: _h, key: _k, summary: _r, ...rest } = input;
  return [rest];
}
