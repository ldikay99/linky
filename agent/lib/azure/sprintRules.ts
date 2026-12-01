/**
 * Reglas que el área revisa cada día en Azure sobre el sprint de la persona (lógica pura, testeable):
 *   E5  Tasks entregadas sin Target Date (no se pueden cerrar).
 *   A4  Tasks en Planeación o En Curso sin Target Date.
 *   E8  días hábiles ya pasados del sprint sin ninguna entrega real.
 *   A7  días hábiles que faltan del sprint sin ninguna Task planeada (Target Date) ese día.
 * Días hábiles: lunes a viernes sin festivos de Colombia. Cada hallazgo trae su arreglo exacto.
 */
import { shiftYmd } from "../planning/dates.js";
import type { AzureCredentials } from "./http.js";
import { readSprintTasks, type SprintSnapshot } from "./sprint.js";
import { isBusinessDay } from "./targetDate.js";

export type SprintFinding = {
  codigo: "E5" | "A4" | "E8" | "A7";
  nivel: "alta" | "media";
  mensaje: string;
  /** Tasks afectadas (E5, A4). */
  tasks?: number[];
  /** Días afectados YYYY-MM-DD (E8, A7). */
  dias?: string[];
  sprint: string;
  arreglo: string;
};

const ddmm = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}`;
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Días hábiles de [from, to] (ambos incluidos). */
export function businessDays(from: string, to: string, extraHolidays: string[] = []): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = shiftYmd(d, 1)) if (isBusinessDay(d, extraHolidays)) out.push(d);
  return out;
}

export const FIX_TARGET = "npm run linky -- azure task target --sprint (herramienta azure_task_target; muestra la vista previa y se aplica con su aprobación)";

export function evaluateSprintRules(input: { todayYmd: string; snapshot: SprintSnapshot; extraHolidays?: string[] }): SprintFinding[] {
  const { todayYmd, snapshot } = input;
  const { sprint, tasks } = snapshot;
  const holidays = input.extraHolidays ?? [];
  const out: SprintFinding[] = [];
  const label = `${sprint.name} (${sprint.project})`;

  const delivered = tasks.filter((t) => /resolved/i.test(t.category) && !t.target);
  if (delivered.length) {
    out.push({
      codigo: "E5",
      nivel: "alta",
      mensaje: `Tareas entregadas que no se pueden cerrar — E5: sin entrega planeada (${delivered.length} ${plural(delivered.length, "tarea", "tareas")}): ${delivered.map((t) => `#${t.id}`).join(", ")}.`,
      tasks: delivered.map((t) => t.id),
      sprint: label,
      arreglo: FIX_TARGET,
    });
  }
  const open = tasks.filter((t) => /proposed|inprogress/i.test(t.category) && !t.target);
  if (open.length) {
    out.push({
      codigo: "A4",
      nivel: "media",
      mensaje: `Alertas en tareas en Planeación o En Curso — A4: falta entrega planeada (${open.length} ${plural(open.length, "tarea", "tareas")}): ${open.map((t) => `#${t.id}`).join(", ")}.`,
      tasks: open.map((t) => t.id),
      sprint: label,
      arreglo: FIX_TARGET,
    });
  }

  const deliveredDays = new Set(tasks.map((t) => t.delivered).filter((d): d is string => Boolean(d)));
  const lastPast = shiftYmd(todayYmd, -1);
  const noDelivery = businessDays(sprint.start, lastPast < sprint.finish ? lastPast : sprint.finish, holidays).filter((d) => !deliveredDays.has(d));
  if (noDelivery.length) {
    out.push({
      codigo: "E8",
      nivel: "media",
      mensaje: `E8: días hábiles sin ninguna entrega: ${noDelivery.map(ddmm).join(", ")}`,
      dias: noDelivery,
      sprint: label,
      arreglo:
        "Si ese día se entregó una Task, registra la entrega con su fecha real: npm run linky -- azure task preview --id <Task> --state entregado --delivery-date <YYYY-MM-DD> (herramienta azure_task_preview). Si no se entregó nada, no se inventa: se lo explica la persona al área.",
    });
  }

  const planned = new Set(tasks.map((t) => t.target).filter((d): d is string => Boolean(d)));
  const from = todayYmd > sprint.start ? todayYmd : sprint.start;
  const unplanned = businessDays(from, sprint.finish, holidays).filter((d) => !planned.has(d));
  if (unplanned.length) {
    out.push({
      codigo: "A7",
      nivel: "media",
      mensaje: `A7: días hábiles que faltan del sprint sin ninguna tarea planeada (Target Date): ${unplanned.map(ddmm).join(", ")}`,
      dias: unplanned,
      sprint: label,
      arreglo:
        "Planea una Task por día: mueve la entrega de una existente con npm run linky -- azure task target --sprint --set <id>=<YYYY-MM-DD> (herramienta azure_task_target) o crea la Task con npm run linky -- azure task preview --parent <HU> … --target <YYYY-MM-DD> (herramienta azure_task_preview).",
    });
  }
  return out;
}

export type SprintRulesReport = {
  hallazgos: SprintFinding[];
  sprints: Array<{ proyecto: string; sprint: string; inicio: string; fin: string; tasks: number }>;
  avisos: string[];
};

/** Lee el sprint actual de la persona en Azure y evalúa las reglas del área (solo lectura). */
export async function checkSprintRules(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  extraHolidays?: string[];
  projects?: string[];
  fetchImpl?: typeof fetch;
}): Promise<SprintRulesReport> {
  const { sprints, avisos } = await readSprintTasks(input);
  return {
    hallazgos: sprints.flatMap((snapshot) => evaluateSprintRules({ todayYmd: input.todayYmd, snapshot, extraHolidays: input.extraHolidays })),
    sprints: sprints.map((s) => ({ proyecto: s.sprint.project, sprint: s.sprint.name, inicio: s.sprint.start, fin: s.sprint.finish, tasks: s.tasks.length })),
    avisos,
  };
}
