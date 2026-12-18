/**
 * La persona cambia una foto de evidencia en la tarjeta de permiso de una Task, antes de permitir: la quita, la pasa a otra
 * Task (o HU) que también espera permiso, o agrega una foto de la conversación. La vista previa de cada tarjeta tocada
 * se rehace con sus fotos nuevas (otra huella), y el permiso sigue siendo el mismo: se permite lo que la tarjeta muestra.
 */
import { taskEvidenceOk } from "../../shared/evidence.js";
import { MSG } from "../../shared/messages.js";
import type { ApprovalPart, EvidenceEdit, FileKind } from "../../shared/protocol.js";
import { expected } from "../errors.js";
import type { Files } from "../files/files.js";
import type { Memory } from "../memory/memory.js";
import type { ApprovalRow, Store, TaskCard, UserRow } from "../store/db.js";
import { clearEvidence, materialize } from "./evidence.js";
import { approvalCard, rebuildTaskCard, type ToolContext } from "./tools.js";
import type { createWorkspaces } from "./workspace.js";

export type EvidenceDeps = { store: Store; files: Files; workspaces: ReturnType<typeof createWorkspaces>; memory: Memory };

const TOOL = "azure_task_apply";

export async function editEvidence(deps: EvidenceDeps, user: UserRow, approvalId: string, change: EvidenceEdit): Promise<ApprovalPart[]> {
  const { store } = deps;
  const row = await store.approval(user.id, approvalId);
  if (!row || row.toolName !== TOOL) throw expected(MSG.approvalNotFound, 404);
  if (row.status !== "pending") throw expected(MSG.approvalDone, 409);
  const conv = await store.conversation(user.id, row.conversationId);
  if (!conv) throw expected(MSG.conversationNotFound, 404);
  const { transcript, history } = conv;
  const ws = deps.workspaces.forUser(user);
  const evidenceUsed = new Set<string>();
  const ctx: ToolContext = { user, conversationId: row.conversationId, ws, files: deps.files, memory: deps.memory, history, evidenceUsed };

  const cardOf = (r: ApprovalRow): TaskCard | undefined => history.taskCards?.[String(r.input.shownPreview)];
  const own = cardOf(row);
  if (!own?.evidence) throw expected(MSG.evidenceNoCard, 409);

  // El destino: otra tarjeta pendiente de esta conversación, esta misma (agregar) o ninguna (quitar).
  let dest: ApprovalRow | null = null;
  let source: ApprovalRow | null = row;
  if (change.to === approvalId) {
    source = null;
    dest = row;
  } else if (change.to) {
    dest = await store.approval(user.id, change.to);
    if (!dest || dest.toolName !== TOOL || dest.conversationId !== row.conversationId || dest.status !== "pending" || !cardOf(dest)?.evidence) throw expected(MSG.evidenceNoCard, 404);
  }
  const has = (c: TaskCard | undefined) => Boolean(c?.evidence?.some((e) => e.id === change.attachmentId));
  if (source && !has(own)) throw expected(MSG.evidencePhotoMissing, 404);
  if (dest) {
    // Solo fotos de esta conversación: nunca un adjunto ajeno ni de otro chat.
    if (!(await store.conversationFiles(user.id, row.conversationId)).includes(change.attachmentId)) throw expected(MSG.fileNotFound, 404);
    const f = await store.file(user.id, change.attachmentId);
    if (!f || !taskEvidenceOk(f.kind as FileKind, f.name)) throw expected(MSG.evidenceOnlyImages, 422);
  }

  try {
    const touched: Array<[ApprovalRow, string[]]> = [];
    if (source) touched.push([source, own.evidence.filter((e) => e.id !== change.attachmentId).map((e) => e.path)]);
    if (dest && !has(cardOf(dest))) {
      const m = await materialize(deps.files, user.id, ws, change.attachmentId, evidenceUsed);
      if (!m) throw expected(MSG.fileNotFound, 404);
      touched.push([dest, [...cardOf(dest)!.evidence!.map((e) => e.path), m.path]]);
    }
    // Primero se rehacen todas; si alguna falla no se cambia ninguna.
    const built: Array<{ row: ApprovalRow; hash: string }> = [];
    for (const [r, images] of touched) {
      const res = await rebuildTaskCard(ctx, String(r.input.shownPreview), images);
      if (!res.ok) throw expected(MSG.evidenceRebuild(res.text.slice(0, 300)), 422);
      built.push({ row: r, hash: res.hash });
    }
    const parts: ApprovalPart[] = [];
    for (const { row: r, hash } of built) {
      const { shown: _s, key: _k, backing: _b, ...card } = approvalCard(TOOL, history, { snapshot: hash });
      await store.updateApproval(user.id, r.id, { ...r.input, shownPreview: hash, ...(r.input.snapshot !== undefined ? { snapshot: hash } : {}), summary: card.summary[0] ?? "" });
      const part = transcript.flatMap((m) => m.parts ?? []).find((p): p is ApprovalPart => p.type === "approval" && p.id === r.id);
      if (part) {
        Object.assign(part, card);
        if (!card.evidence) delete part.evidence;
        parts.push(part);
      }
    }
    await store.saveConversation(user.id, row.conversationId, { transcript, history });
    await store.audit(user.id, "approval.evidence", change.to === null ? "quitar" : change.to === approvalId ? "agregar" : "mover");
    return parts;
  } finally {
    // Las copias descifradas de esta edición no quedan (se vuelven a descifrar al permitir).
    await clearEvidence(ws, evidenceUsed).catch(() => undefined);
  }
}
