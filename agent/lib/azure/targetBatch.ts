/**
 * Arreglo en lote de la entrega planeada (Target Date) de las Tasks del sprint actual de la persona.
 * Preview con huella → la persona lo ve y aprueba → apply revalida la huella y la revisión de cada Task y escribe con
 * journal fail-closed. Por defecto la Target Date es el día de inicio de la Task a las 17:00 (22:00 UTC); con
 * `set` (id → YYYY-MM-DD) la persona fija otra, también en Tasks que ya tienen una.
 */
import { beginPending, buildClientKey, getJournal, isUncertainError, markCompleted, markFailed, markUnknown } from "../apply/idempotency.js";
import { isYmd, parseYmd } from "../planning/dates.js";
import { sha256Hex } from "../security/hash.js";
import { errorLine } from "../security/redact.js";
import { createHttpAzureClient } from "./client.js";
import type { AzureCredentials } from "./http.js";
import { readSprintTasks, type SprintTask } from "./sprint.js";
import { nonBusinessDayNote, TARGET_DATE_REF, targetDateAt } from "./targetDate.js";

export type TargetChange = {
  id: number;
  project: string;
  sprint: string;
  title: string;
  state: string;
  /** Revisión leída en el preview: si cambia, el apply no escribe esa Task. */
  rev: number;
  /** Target Date actual (YYYY-MM-DD) o null si está vacía. */
  antes: string | null;
  /** Target Date nueva (YYYY-MM-DD); se escribe a las 22:00 UTC (17:00 Colombia). */
  despues: string;
  origen: string;
};

export type TargetPreview = {
  version: 1;
  kind: "target";
  organizationUrl: string;
  changes: TargetChange[];
  mostrarAlUsuario: string[];
  avisos: string[];
  blockers: string[];
  createdAt: string;
  snapshotHash: string;
};

export type TargetApplyResult = { ok: boolean; resultados: Array<{ id: number; ok: boolean; detalle: string }> };

export function hashTargetPreview(p: TargetPreview): string {
  const { snapshotHash: _omit, ...rest } = p;
  return sha256Hex(JSON.stringify(rest));
}

/** `--set 123=2026-11-27,124=2026-11-30` → { 123: "2026-11-27", … }. */
export function parseTargetSet(raw: string | string[] | undefined): { set: Record<number, string>; errors: string[] } {
  const set: Record<number, string> = {};
  const errors: string[] = [];
  const parts = (Array.isArray(raw) ? raw : raw ? [raw] : []).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    const m = /^(\d+)=(\d{4}-\d{2}-\d{2})$/.exec(p);
    if (!m) {
      errors.push(`--set inválido: "${p}" (formato id=YYYY-MM-DD, p. ej. 4102=2026-11-27).`);
      continue;
    }
    try {
      parseYmd(m[2]);
      set[Number(m[1])] = m[2];
    } catch (e) {
      errors.push(`--set ${p}: ${(e as Error).message}`);
    }
  }
  return { set, errors };
}

export async function previewTargetFix(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  set?: Record<number, string>;
  setErrors?: string[];
  extraHolidays?: string[];
  projects?: string[];
  fetchImpl?: typeof fetch;
}): Promise<TargetPreview> {
  const blockers: string[] = [...(input.setErrors ?? [])];
  const avisos: string[] = [];
  const set = input.set ?? {};
  const { sprints, avisos: sprintAvisos } = await readSprintTasks(input);
  avisos.push(...sprintAvisos);
  if (!sprints.length) blockers.push("No se encontró un sprint actual con Tasks suyas en Azure.");

  const changes: TargetChange[] = [];
  const seen = new Set<number>();
  for (const { sprint, tasks } of sprints) {
    // El proceso debe tener el campo Target Date; si no, no hay nada que escribir.
    const client = createHttpAzureClient({ organizationUrl: input.organizationUrl, project: sprint.project, ...input.auth }, input.fetchImpl);
    const meta = await client.getProcessMeta("Task").catch(() => undefined);
    if (meta && !meta.fields.some((f) => f.referenceName === TARGET_DATE_REF)) {
      blockers.push(`El proceso de ${sprint.project} no tiene el campo Target Date (${TARGET_DATE_REF}).`);
      continue;
    }
    for (const t of tasks) {
      seen.add(t.id);
      const chosen = set[t.id];
      let despues: string | undefined;
      let origen = "";
      if (chosen) {
        despues = chosen;
        origen = "indicado";
      } else if (!t.target) {
        despues = defaultTarget(t);
        origen = t.start ? "día de inicio, 17:00" : t.delivered ? "día de entrega real, 17:00" : "";
        if (!despues) {
          avisos.push(`La Task #${t.id} no tiene fecha de inicio ni de entrega: indica su fecha con --set ${t.id}=YYYY-MM-DD.`);
          continue;
        }
      }
      if (!despues || despues === t.target) continue;
      changes.push({ id: t.id, project: t.project, sprint: sprint.name, title: t.title, state: t.state, rev: t.rev, antes: t.target ?? null, despues, origen });
      const note = nonBusinessDayNote(despues, `La entrega de #${t.id}`, input.extraHolidays);
      if (note) avisos.push(note);
      if (t.start && despues < t.start) avisos.push(`La entrega de #${t.id} (${despues}) es anterior a su inicio (${t.start}).`);
      if (despues < sprint.start || despues > sprint.finish) avisos.push(`La entrega de #${t.id} (${despues}) queda fuera del sprint ${sprint.name} (${sprint.start} a ${sprint.finish}).`);
    }
  }
  for (const id of Object.keys(set).map(Number)) if (!seen.has(id)) blockers.push(`La Task #${id} no está en el sprint actual de la persona: --set solo cambia Tasks del sprint.`);
  if (!changes.length && !blockers.length) avisos.push("Nada que arreglar: todas las Tasks del sprint tienen Target Date.");

  const mostrarAlUsuario = [
    ...sprints.map((s) => `Sprint ${s.sprint.name} (${s.sprint.project}): ${s.sprint.start} a ${s.sprint.finish}, ${s.tasks.length} Task(s) suyas.`),
    ...(changes.length ? [`Se pondrá la Target Date (entrega planeada, 17:00) en ${changes.length} Task(s):`] : []),
    ...changes.map((c) => `#${c.id} «${c.title}» (${c.state}): ${c.antes ?? "(vacía)"} → ${c.despues} (${c.origen})`),
  ];
  const preview: TargetPreview = {
    version: 1,
    kind: "target",
    organizationUrl: input.organizationUrl,
    changes,
    mostrarAlUsuario,
    avisos,
    blockers,
    createdAt: new Date().toISOString(),
    snapshotHash: "",
  };
  preview.snapshotHash = hashTargetPreview(preview);
  return preview;
}

/** Día de inicio de la Task; sin él, el de su entrega real. */
function defaultTarget(t: SprintTask): string | undefined {
  return t.start ?? t.delivered;
}

export async function applyTargetPreview(
  preview: TargetPreview,
  approval: { approved: boolean; snapshot?: string },
  ctx: { auth: AzureCredentials; fetchImpl?: typeof fetch; dataDir?: string },
): Promise<TargetApplyResult> {
  if (approval.approved !== true) throw new Error("Escritura sin aprobación: muestra el preview a la persona y aplica solo con su sí.");
  if (!approval.snapshot) throw new Error("Falta --snapshot (huella del preview aprobado).");
  if (hashTargetPreview(preview) !== preview.snapshotHash) throw new Error("El preview cambió después de generarse: genera uno nuevo y muéstralo de nuevo.");
  if (approval.snapshot !== preview.snapshotHash) throw new Error("La huella aprobada no coincide con este preview: genera uno nuevo y muéstralo de nuevo.");
  if (preview.blockers.length) throw new Error(`El preview tiene bloqueos: ${preview.blockers.join(" | ")}`);
  for (const c of preview.changes) if (!isYmd(c.despues)) throw new Error(`Fecha inválida en el preview (#${c.id}).`);

  const resultados: TargetApplyResult["resultados"] = [];
  for (const c of preview.changes) {
    const key = buildClientKey(["task-target", preview.organizationUrl, c.id, c.despues, `rev${c.rev}`]);
    const prev = await getJournal(key, ctx.dataDir);
    if (prev?.status === "completed" || prev?.status === "reconciled") {
      resultados.push({ id: c.id, ok: true, detalle: "ya aplicado (no se repite)" });
      continue;
    }
    if (prev?.status === "pending" || prev?.status === "unknown") {
      resultados.push({ id: c.id, ok: false, detalle: `una escritura anterior quedó incierta (${prev.status}): genera un preview nuevo para ver qué falta antes de repetir` });
      continue;
    }
    const client = createHttpAzureClient({ organizationUrl: preview.organizationUrl, project: c.project, ...ctx.auth }, ctx.fetchImpl);
    try {
      const current = await client.getWorkItem(c.id);
      if (current.rev !== c.rev) {
        resultados.push({ id: c.id, ok: false, detalle: `cambió desde el preview (revisión ${c.rev} → ${current.rev}): no se escribió; genera un preview nuevo` });
        continue;
      }
      await beginPending({ key, action: "task-target", previewSnapshotHash: preview.snapshotHash, dataDir: ctx.dataDir });
      try {
        await client.updateWorkItem(c.id, [{ op: "add", path: `/fields/${TARGET_DATE_REF}`, value: targetDateAt(c.despues) }], { ifMatchRev: c.rev });
        await markCompleted(key, c.id, ctx.dataDir);
        resultados.push({ id: c.id, ok: true, detalle: `Target Date ${c.antes ?? "(vacía)"} → ${c.despues}` });
      } catch (e) {
        const msg = errorLine(e);
        if (isUncertainError(e)) {
          await markUnknown(key, msg, ctx.dataDir);
          resultados.push({ id: c.id, ok: false, detalle: `respuesta incierta de Azure (${msg}): no se reintenta; genera un preview nuevo para ver si quedó` });
        } else {
          await markFailed(key, msg, ctx.dataDir);
          resultados.push({ id: c.id, ok: false, detalle: msg });
        }
      }
    } catch (e) {
      resultados.push({ id: c.id, ok: false, detalle: errorLine(e) });
    }
  }
  return { ok: resultados.every((r) => r.ok), resultados };
}
