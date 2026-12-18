/**
 * Evidencia de una Task entregada (regla E1 del área): algún comentario o la descripción tiene un enlace, una imagen o
 * una línea «Artefactos». Las menciones a personas (@Nombre) no son enlaces. Solo lectura.
 */
import { mapLimited, type AzureReader } from "./http.js";

export type TaskEvidence = { ok: boolean; comentarios: number };

/** Enlaces de mención de Azure (`<a href="#" data-vss-mention=…>`): no cuentan como evidencia. */
const MENTION = /<a\b[^>]*data-vss-mention[^>]*>[\s\S]*?<\/a>/gi;
const IMAGE = /<img\b[^>]*\bsrc\s*=/i;
const LINK = /\bhttps?:\/\/[^\s"'<>]+/i;

const plain = (html: string) =>
  html
    .replace(/<(br|\/div|\/p|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");

/** ¿El texto (HTML o plano) es evidencia? */
export function isEvidence(text: string | undefined | null): boolean {
  if (!text) return false;
  const html = text.replace(MENTION, "");
  if (IMAGE.test(html) || LINK.test(html)) return true;
  return plain(html)
    .split("\n")
    .some((l) => /^\s*[-*•]?\s*artefactos?\b/i.test(l));
}

/**
 * Evidencia de cada Task (comentarios y descripción). Si una no se puede leer, no aparece en el resultado. Con `asOf`
 * (ISO), solo lo que existía en ese momento.
 */
export async function readEvidence(az: AzureReader, project: string, ids: number[], asOf?: string): Promise<Map<number, TaskEvidence>> {
  const out = new Map<number, TaskEvidence>();
  if (!ids.length) return out;
  const desc = new Map<number, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const rows = await az.workItemsBatch(ids.slice(i, i + 200), ["System.Description"], asOf).catch(() => []);
    for (const r of rows) desc.set(r.id, String(r.fields["System.Description"] ?? ""));
  }
  await mapLimited(ids, async (id) => {
    const r = await az
      .get<{ comments?: Array<{ text?: string; createdDate?: string }> }>(`/${encodeURIComponent(project)}/_apis/wit/workItems/${id}/comments?api-version=7.1-preview.4&$top=200`)
      .catch(() => null);
    if (!r) return;
    const cut = asOf ? Date.parse(asOf) : Infinity;
    const comments = (r.comments ?? []).filter((c) => !c.createdDate || Date.parse(c.createdDate) <= cut).map((c) => c.text ?? "");
    out.set(id, { ok: isEvidence(desc.get(id)) || comments.some(isEvidence), comentarios: comments.length });
  });
  return out;
}
