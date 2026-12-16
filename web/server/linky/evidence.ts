/**
 * Copias descifradas de los adjuntos que se usan como evidencia (fotos de Tasks y del día).
 * - Viven en `scratch/evidence/<adjunto>/<nombre>` solo mientras dura el turno que las necesita: al terminar el turno se
 *   borran las que ese turno descifró, y al arrancar el servidor se borra cualquiera que haya quedado (un corte, un reinicio).
 * - El permiso de una Task se aplica en otro turno: antes de escribir, la copia se vuelve a descifrar del adjunto
 *   cifrado (`restore`), y se vuelve a borrar al terminar.
 * - Cada foto queda ligada a la Task o HU de su tarjeta (`EvidenceRef`): se ve y se edita antes de permitir.
 */
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Files } from "../files/files.js";
import { removeInside } from "../files/safeRemove.js";
import type { EvidenceRef } from "../store/types.js";
import { isUuid } from "../store/types.js";
import type { Workspace } from "./workspace.js";

export const evidenceRoot = (ws: Workspace) => path.join(ws.scratchDir, "evidence");

/** Descifra el adjunto de la persona en su carpeta de evidencias; `track` anota cuáles descifró este turno para borrarlas al terminar. */
export async function materialize(files: Files, userId: string, ws: Workspace, attachmentId: string, track?: Set<string>): Promise<(EvidenceRef & { mediaType: string }) | null> {
  const f = await files.read(userId, attachmentId);
  if (!f) return null;
  track?.add(f.row.id);
  const dir = path.join(evidenceRoot(ws), f.row.id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, f.row.name);
  await writeFile(file, f.bytes, { mode: 0o600 });
  return { id: f.row.id, name: f.row.name, path: file, mediaType: f.row.mediaType };
}

/** Las rutas que pidió el modelo, como fotos ligadas a un adjunto. Una ruta que no es de la carpeta de evidencias no cuenta. */
export function refsOf(ws: Workspace, paths: unknown): EvidenceRef[] {
  const root = evidenceRoot(ws);
  const out: EvidenceRef[] = [];
  for (const p of Array.isArray(paths) ? paths : []) {
    const rel = path.relative(root, path.resolve(String(p)));
    const [id, name, ...rest] = rel.split(path.sep);
    if (id && name && !rest.length && isUuid(id) && !out.some((r) => r.id === id)) out.push({ id, name, path: path.join(root, rel) });
  }
  return out;
}

/** Vuelve a descifrar las que falten (el turno anterior ya las borró). Devuelve las que no se pudieron restaurar. */
export async function restore(files: Files, userId: string, ws: Workspace, refs: EvidenceRef[], track?: Set<string>): Promise<EvidenceRef[]> {
  const lost: EvidenceRef[] = [];
  for (const r of refs) {
    if (await stat(r.path).then(() => true, () => false)) {
      track?.add(r.id);
      continue;
    }
    if (!(await materialize(files, userId, ws, r.id, track))) lost.push(r);
  }
  return lost;
}

/** Borra las copias descifradas que descifró el turno (al terminar). */
export async function clearEvidence(ws: Workspace, ids: Iterable<string>): Promise<void> {
  for (const id of ids) if (isUuid(id)) await rm(path.join(evidenceRoot(ws), id), { recursive: true, force: true, maxRetries: 3 });
}

/**
 * Al arrancar: ninguna copia descifrada sobrevive a un reinicio. Cubre el espacio de cada persona
 * (`users/<id>/scratch`) y el scratch de la dueña en modo single (`scratch/<id>`). Devuelve cuántas carpetas borró.
 */
export async function sweepEvidence(dataDir: string): Promise<number> {
  let n = 0;
  for (const [base, sub] of [["scratch", ["evidence"]], ["users", ["scratch", "evidence"]]] as const) {
    const names = await readdir(path.join(dataDir, base)).catch(() => []);
    for (const name of names) if (await removeInside(dataDir, path.join(base, name, ...sub)).catch(() => false)) n++;
  }
  return n;
}
