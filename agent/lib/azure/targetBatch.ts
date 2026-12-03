/**
 * Arreglo en lote de la entrega planeada (Target Date) de las Tasks del sprint actual de la persona.
 * Preview con huella → la persona lo ve y aprueba → apply revalida la huella y la revisión de cada Task y escribe con
 * journal fail-closed. Por defecto la Target Date es el día de inicio de la Task a las 17:00 (22:00 UTC); con
 * `set` (id → YYYY-MM-DD) la persona fija otra, también en Tasks que ya tienen una. Regla del área: el inicio
 * (Start Date) queda el mismo día de la entrega planeada; las Tasks con los dos en días distintos también se alinean.
 * Una fecha indicada fuera del sprint bloquea; una por defecto fuera del sprint se omite con aviso.
 */
import { beginPending, buildClientKey, getJournal, isUncertainError, markCompleted, markFailed, markUnknown } from "../apply/idempotency.js";
import { isYmd, parseYmd } from "../planning/dates.js";
import { sha256Hex } from "../security/hash.js";
import { errorLine } from "../security/redact.js";
import { createHttpAzureClient, type JsonPatch } from "./client.js";
import type { AzureCredentials } from "./http.js";
import { readSprintTasks, type SprintTask } from "./sprint.js";
import { nonBusinessDayNote, START_DATE_REF, startDateAt, TARGET_DATE_REF, targetDateAt } from "./targetDate.js";
import { ruleNote } from "./taskRules.js";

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
  /** Inicio actual (null si vacío) y el nuevo, el día de la entrega planeada; ausentes si el inicio no cambia. */
  inicioAntes?: string | null;
  inicioDespues?: string;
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
    // Regla del área: inicio y entrega planeada el mismo día. Si el proceso tiene Start Date, se mueve con la entrega.
    const hasStart = !meta || meta.fields.some((f) => f.referenceName === START_DATE_REF);
    const outside = (d: string) => d < sprint.start || d > sprint.finish;
    for (const t of tasks) {
      seen.add(t.id);
      const chosen = set[t.id];
      let despues: string | undefined;
      let origen = "";
      if (chosen) {
        despues = chosen;
        origen = "indicado";
        if (outside(chosen)) {
          blockers.push(
            ruleNote(
              "TARGET_SPRINT",
              `--set ${t.id}=${chosen} queda fuera del sprint ${sprint.name} (${sprint.start} a ${sprint.finish}); el área no la vería en ese sprint.`,
              `un día hábil entre ${sprint.start} y ${sprint.finish} (--set ${t.id}=<YYYY-MM-DD>), o mover la Task al sprint de ese día en Azure.`,
            ),
          );
          continue;
        }
      } else if (!t.target) {
        despues = defaultTarget(t);
        origen = t.start ? "día de inicio, 17:00" : t.delivered ? "día de entrega real, 17:00" : "";
        if (!despues) {
          avisos.push(`La Task #${t.id} no tiene fecha de inicio ni de entrega: indica su fecha con --set ${t.id}=YYYY-MM-DD.`);
          continue;
        }
        if (outside(despues)) {
          avisos.push(
            ruleNote(
              "TARGET_SPRINT",
              `#${t.id} empezó el ${despues}, fuera del sprint ${sprint.name} (${sprint.start} a ${sprint.finish}): no se le pone esa entrega planeada.`,
              `indica el día con --set ${t.id}=<YYYY-MM-DD entre ${sprint.start} y ${sprint.finish}>.`,
            ),
          );
          continue;
        }
      } else if (hasStart && t.start !== t.target && /proposed|inprogress|resolved/i.test(t.category)) {
        // Ya tiene entrega planeada, pero el inicio quedó en otro día: solo se mueve el inicio.
        despues = t.target;
        origen = "ya planeada";
      }
      if (!despues) continue;
      const moveStart = hasStart && t.start !== despues;
      if (despues === t.target && !moveStart) continue;
      changes.push({
        id: t.id,
        project: t.project,
        sprint: sprint.name,
        title: t.title,
        state: t.state,
        rev: t.rev,
        antes: t.target ?? null,
        despues,
        origen,
        ...(moveStart ? { inicioAntes: t.start ?? null, inicioDespues: despues } : {}),
      });
      const note = nonBusinessDayNote(despues, `La entrega de #${t.id}`, input.extraHolidays);
      if (note) avisos.push(note);
    }
  }
  for (const id of Object.keys(set).map(Number)) if (!seen.has(id)) blockers.push(`La Task #${id} no está en el sprint actual de la persona: --set solo cambia Tasks del sprint.`);
  if (!changes.length && !blockers.length) avisos.push("Nada que arreglar: todas las Tasks del sprint tienen Target Date y el inicio el mismo día.");

  const mostrarAlUsuario = [
    ...sprints.map((s) => `Sprint ${s.sprint.name} (${s.sprint.project}): ${s.sprint.start} a ${s.sprint.finish}, ${s.tasks.length} Task(s) suyas.`),
    ...(changes.length ? [`Se pondrá la Target Date (entrega planeada, 17:00) en ${changes.length} Task(s), con el inicio el mismo día:`] : []),
    ...changes.map(
      (c) =>
        `#${c.id} «${c.title}» (${c.state}): ${c.antes === c.despues ? `entrega ${c.despues} sin cambio` : `${c.antes ?? "(vacía)"} → ${c.despues} (${c.origen})`}${c.inicioDespues ? `; inicio ${c.inicioAntes ?? "(vacío)"} → ${c.inicioDespues}` : ""}`,
    ),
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
  for (const c of preview.changes) {
    if (!isYmd(c.despues) || (c.inicioDespues !== undefined && !isYmd(c.inicioDespues))) throw new Error(`Fecha inválida en el preview (#${c.id}).`);
  }

  const resultados: TargetApplyResult["resultados"] = [];
  for (const c of preview.changes) {
    const key = buildClientKey(["task-target", preview.organizationUrl, c.id, c.despues, ...(c.inicioDespues ? [`inicio${c.inicioDespues}`] : []), `rev${c.rev}`]);
    const patch: JsonPatch = [];
    if (c.antes !== c.despues) patch.push({ op: "add", path: `/fields/${TARGET_DATE_REF}`, value: targetDateAt(c.despues) });
    if (c.inicioDespues) patch.push({ op: "add", path: `/fields/${START_DATE_REF}`, value: startDateAt(c.inicioDespues) });
    const detalle = [
      ...(c.antes !== c.despues ? [`Target Date ${c.antes ?? "(vacía)"} → ${c.despues}`] : []),
      ...(c.inicioDespues ? [`Start Date ${c.inicioAntes ?? "(vacía)"} → ${c.inicioDespues}`] : []),
    ].join("; ");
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
        await client.updateWorkItem(c.id, patch, { ifMatchRev: c.rev });
        await markCompleted(key, c.id, ctx.dataDir);
        resultados.push({ id: c.id, ok: true, detalle });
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
