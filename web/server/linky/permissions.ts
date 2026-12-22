/**
 * Cuándo Linky pide permiso antes de escribir, según el modo que eligió la persona (docs/ROLES-Y-PERMISOS.md):
 * - Acceso total: solo para borrar.
 * - Normal: para borrar y para lo que tenga riesgo. Lo simple y reversible (crear una Task, pasarla a En Curso, poner su
 *   entrega planeada, cambiar un item suelto) se aplica sin preguntar.
 * Lo decide el servidor con la vista previa en la mano, nunca el modelo. Si algo no se puede leer o no está en la lista de
 * lo simple, se pide permiso.
 */
import { readFile } from "node:fs/promises";
import type { PermissionMode } from "../../shared/roles.js";
import type { StoredHistory } from "../store/db.js";

/** Lo que se guarda de la tarjeta para decidir y aplicar (ver taskCards en tools.ts). */
/** `ask` y `always`: ya se sabe si se pregunta (mensajes y automatizaciones, ver workTools.ts). */
export type Backing = { file?: string; assigned?: boolean; ask?: string | null; always?: boolean };

/** Estados a los que se avanza sin riesgo. Entregar, cerrar o cualquier otro se pregunta. */
const SAFE_STATE = /^(?:\S{1,2}\s*[.)-]\s*)?(?:en\s+)?(?:planead[oa]|planeaci[oó]n|curso|progreso|new|to do|nuevo|por hacer|active|activ[oa]|doing|in progress)$/i;
/** Campos que se cambian en una Task existente sin preguntar. */
const SAFE_FIELDS = new Set([
  "System.State",
  "System.Title",
  "System.Description",
  "System.Tags",
  "Microsoft.VSTS.Scheduling.StartDate",
  "Microsoft.VSTS.Scheduling.TargetDate",
  "Microsoft.VSTS.Scheduling.OriginalEstimate",
  "Microsoft.VSTS.Scheduling.RemainingWork",
]);

/** Avisos con consecuencias. Los demás son consejos de rutina para completar la Task (evidencia, campos vacíos). */
const SERIOUS = /Regla del área|sin asignar/i;

type TaskFile = { kind?: string; fields?: Record<string, unknown>; transition?: { to?: string; fields?: Record<string, unknown> }; avisos?: unknown[]; blockers?: unknown[] };

async function taskRisk(b: Backing): Promise<string | null> {
  if (!b.file) return "No se pudo revisar la vista previa.";
  let p: TaskFile;
  try {
    p = JSON.parse(await readFile(b.file, "utf8")) as TaskFile;
  } catch {
    return "No se pudo revisar la vista previa.";
  }
  const fields = { ...p.fields, ...p.transition?.fields };
  const state = String(p.transition?.to ?? p.fields?.["System.State"] ?? "").trim();
  if (state && !SAFE_STATE.test(state)) return `Cambia el estado a «${state}».`;
  if (Number(fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? 0) > 0) return "Registra horas completadas.";
  const serious = [...(p.blockers ?? []), ...(p.avisos ?? []).filter((a) => SERIOUS.test(String(a)))][0];
  if (serious) return String(serious).slice(0, 200);
  if (b.assigned) return "Se asigna a otra persona.";
  if (p.kind === "create") return null;
  if (p.kind !== "update") return "No se pudo revisar la vista previa.";
  if (Object.keys(fields).some((f) => !SAFE_FIELDS.has(f))) return "Cambia campos que no son de rutina.";
  return null;
}

type ManageFile = { steps?: Array<{ kind?: string; type?: string; fields?: Record<string, unknown>; parentId?: number }>; avisos?: unknown[] };

/** Cambios de azure_manage: lo de un solo item y de rutina pasa; lo demás lo decide la persona. `borra` (borrar, crear o clonar una HU): en cualquier modo. */
async function manageRisk(b: Backing): Promise<{ borra?: boolean; why: string } | null> {
  let steps: NonNullable<ManageFile["steps"]>;
  let avisos: unknown[];
  try {
    const p = JSON.parse(await readFile(b.file ?? "", "utf8")) as ManageFile;
    steps = p.steps ?? [];
    avisos = p.avisos ?? [];
  } catch {
    return { why: "No se pudo revisar la vista previa." };
  }
  if (steps.some((s) => s.kind === "sprint_delete")) return { borra: true, why: "Es un borrado." };
  // Crear o clonar una HU siempre lo aprueba una persona, en cualquier modo: Linky la deja lista y ella da el permiso.
  if (steps.some((s) => s.kind === "create" && s.type !== "Task")) return { borra: true, why: "Crea o clona una HU: siempre con tu permiso." };
  if (steps.some((s) => s.kind?.startsWith("sprint"))) return { why: "Cambia los sprints del equipo." };
  if (steps.length !== 1) return { why: `Son ${steps.length} cambios a la vez.` };
  const [s] = steps;
  if (s.kind === "create" && s.type !== "Task") return { why: "Crea una HU." };
  if (s.kind === "create") return b.assigned ? { why: "Se asigna a otra persona." } : null;
  const fields = Object.keys(s.fields ?? {});
  const state = String(s.fields?.["System.State"] ?? "").trim();
  if (state && !SAFE_STATE.test(state)) return { why: `Cambia el estado a «${state}».` };
  if (fields.some((f) => !SAFE_FIELDS.has(f) && f !== "System.IterationPath" && f !== "System.History") || s.parentId) return { why: "Cambia campos que no son de rutina." };
  return avisos.length ? { why: String(avisos[0]).slice(0, 200) } : null;
}

/** Lo mismo para una propuesta de cambios que no viene del chat (panel de Azure, automatizaciones). null: es de rutina. */
export async function manageReason(mode: PermissionMode, file: string, actions: unknown): Promise<string | null> {
  const risk = await manageRisk({ file, assigned: /"persona":/.test(JSON.stringify(actions ?? "")) });
  return risk && (risk.borra || mode !== "total") ? risk.why : null;
}

/** Borrados: piden permiso siempre, en cualquier modo. */
const deletes = (tool: string, history: StoredHistory) => tool === "azure_delete_confirm" || (tool === "ripor_apply" && history.ripor?.op === "delete");

const RISK: Record<string, string> = {
  ripor_apply: "Queda en tu registro oficial de horas.",
  azure_hours_apply: "Registra horas completadas.",
  azure_day_apply: "Cambia varios items de Azure a la vez.",
  chat_send: "Lo leen otras personas.",
  hoja_aplicar: "Cambia una hoja de cálculo que pueden usar otras personas.",
};

/** Lo que dejó dicho la vista previa de la hoja: se pregunta en cualquier modo. */
function sheetAlways(preview: string | undefined): string | null {
  try {
    const { siempre } = JSON.parse(preview ?? "{}") as { siempre?: unknown };
    return typeof siempre === "string" ? siempre : null;
  } catch {
    return null;
  }
}

/** Por qué hay que pedir permiso para esta escritura, o null si se aplica sin preguntar. */
export async function askReason(mode: PermissionMode, tool: string, history: StoredHistory, backing: Backing): Promise<string | null> {
  if (backing.ask !== undefined) return mode === "total" && !backing.always ? null : backing.ask;
  if (deletes(tool, history)) return "Es un borrado.";
  if (tool === "hoja_aplicar") {
    const why = sheetAlways(history.previews.hoja_preparar);
    if (why) return why;
  }
  if (tool === "azure_manage_apply") {
    const risk = await manageRisk(backing);
    return risk && (risk.borra || mode !== "total") ? risk.why : null;
  }
  if (mode === "total") return null;
  if (tool === "azure_task_target_apply") return null;
  if (tool === "azure_task_apply") return taskRisk(backing);
  return RISK[tool] ?? "Es una escritura que no es de rutina.";
}
