/**
 * Reglas que el área revisa cada día en Azure sobre el sprint de la persona (lógica pura, testeable):
 *   E5  Tasks entregadas sin Target Date (no se pueden cerrar).
 *   A4  Tasks en Planeación o En Curso sin Target Date.
 *   E8  días hábiles ya pasados del sprint sin ninguna entrega real.
 *   A7  días hábiles que faltan del sprint sin ninguna Task planeada (Target Date) ese día.
 *   MISMO_DIA      Tasks con inicio (Start Date) y entrega planeada en días distintos.
 *   TARGET_SPRINT  Tasks con entrega planeada fuera de su sprint o en un día no hábil.
 *   ENTREGA_REAL   Tasks entregadas sin fecha de entrega real (si el proceso tiene el campo).
 * La regla CECO (código de las HU) está en cecoHus.ts. Días hábiles: lunes a viernes sin festivos de Colombia.
 * Cada hallazgo trae su arreglo exacto.
 */
import { shiftYmd } from "../planning/dates.js";
import type { AzureCredentials } from "./http.js";
import { readSprintTasks, type SprintSnapshot, type SprintTask } from "./sprint.js";
import { isBusinessDay } from "./targetDate.js";

export type AreaRuleCode = "E5" | "A4" | "E8" | "A7" | "MISMO_DIA" | "TARGET_SPRINT" | "ENTREGA_REAL" | "CECO";

/** Reglas del área, en el orden en que se informan. */
export const AREA_RULES: ReadonlyArray<{ codigo: AreaRuleCode; regla: string }> = [
  { codigo: "E5", regla: "Toda Task entregada tiene entrega planeada (Target Date); sin ella no se puede cerrar." },
  { codigo: "A4", regla: "Toda Task en Planeación o En Curso tiene entrega planeada (Target Date)." },
  { codigo: "E8", regla: "Cada día hábil ya pasado del sprint tiene al menos una entrega real." },
  { codigo: "A7", regla: "Cada día hábil que falta del sprint tiene al menos una Task planeada (Target Date) ese día." },
  { codigo: "MISMO_DIA", regla: "Inicio (Start Date) y entrega planeada (Target Date) de cada Task en el mismo día." },
  { codigo: "TARGET_SPRINT", regla: "La entrega planeada de cada Task cae en un día hábil dentro de su sprint." },
  { codigo: "ENTREGA_REAL", regla: "Toda Task entregada tiene fecha de entrega real (Custom.FechadeEntregaReal)." },
  { codigo: "CECO", regla: "Cada HU se titula HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>, con un solo centro de costo." },
];

export type SprintFinding = {
  codigo: Exclude<AreaRuleCode, "CECO">;
  nivel: "alta" | "media";
  mensaje: string;
  /** Tasks afectadas (E5, A4, MISMO_DIA, TARGET_SPRINT, ENTREGA_REAL). */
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
export const FIX_SAME_DAY =
  "npm run linky -- azure task target --sprint (herramienta azure_task_target): pone el inicio el mismo día de la entrega planeada, con vista previa y aprobación.";
export const FIX_DELIVERY_DATE =
  "Registra el día real de la entrega: npm run linky -- azure task preview --id <Task> --delivery-date <YYYY-MM-DD> (herramienta azure_task_preview). Si no se sabe, se le pregunta a la persona.";

/** Tasks que la persona todavía puede corregir: las cerradas (las cierra el líder) y removidas no cuentan. */
const editable = (t: SprintTask) => /proposed|inprogress|resolved/i.test(t.category);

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
        "Planea una Task por día: mueve la entrega de una existente con npm run linky -- azure task target --sprint --set <id>=<YYYY-MM-DD> (herramienta azure_task_target; el inicio se mueve con ella) o crea la Task con npm run linky -- azure task preview --parent <HU> … --target <YYYY-MM-DD> (herramienta azure_task_preview; empieza ese mismo día).",
    });
  }

  const split = tasks.filter((t) => editable(t) && t.start && t.target && t.start !== t.target);
  if (split.length) {
    out.push({
      codigo: "MISMO_DIA",
      nivel: "media",
      mensaje: `MISMO_DIA: inicio y entrega planeada en días distintos (${split.length} ${plural(split.length, "tarea", "tareas")}): ${split.map((t) => `#${t.id} (inicio ${ddmm(t.start!)}, entrega ${ddmm(t.target!)})`).join(", ")}.`,
      tasks: split.map((t) => t.id),
      sprint: label,
      arreglo: FIX_SAME_DAY,
    });
  }

  const misplaced = tasks
    .filter((t) => editable(t) && t.target)
    .map((t) => ({ t, why: t.target! < sprint.start || t.target! > sprint.finish ? "fuera del sprint" : !isBusinessDay(t.target!, holidays) ? "día no hábil" : "" }))
    .filter((x) => x.why);
  if (misplaced.length) {
    out.push({
      codigo: "TARGET_SPRINT",
      nivel: "media",
      mensaje: `TARGET_SPRINT: entrega planeada fuera del sprint (${ddmm(sprint.start)} a ${ddmm(sprint.finish)}) o en día no hábil (${misplaced.length} ${plural(misplaced.length, "tarea", "tareas")}): ${misplaced.map((x) => `#${x.t.id} (${ddmm(x.t.target!)}, ${x.why})`).join(", ")}.`,
      tasks: misplaced.map((x) => x.t.id),
      sprint: label,
      arreglo: `Elige un día hábil entre ${sprint.start} y ${sprint.finish}: npm run linky -- azure task target --sprint --set <id>=<YYYY-MM-DD> (herramienta azure_task_target). Si la persona trabajó ese fin de semana o festivo y lo pidió, se deja.`,
    });
  }

  if (snapshot.deliveryField !== false) {
    const undated = tasks.filter((t) => /resolved/i.test(t.category) && !t.delivered);
    if (undated.length) {
      out.push({
        codigo: "ENTREGA_REAL",
        nivel: "media",
        mensaje: `ENTREGA_REAL: tareas entregadas sin fecha de entrega real (${undated.length} ${plural(undated.length, "tarea", "tareas")}): ${undated.map((t) => `#${t.id}`).join(", ")}.`,
        tasks: undated.map((t) => t.id),
        sprint: label,
        arreglo: FIX_DELIVERY_DATE,
      });
    }
  }
  return out;
}

export type SprintRulesReport = {
  hallazgos: SprintFinding[];
  sprints: Array<{ proyecto: string; sprint: string; inicio: string; fin: string; tasks: number; entregaReal: boolean }>;
  avisos: string[];
};

/** Lee el sprint de la persona en Azure (por defecto el actual) y evalúa las reglas del área (solo lectura). */
export async function checkSprintRules(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  extraHolidays?: string[];
  projects?: string[];
  /** Nombre o ruta de un sprint; sin él, el que está en curso hoy. */
  sprint?: string;
  fetchImpl?: typeof fetch;
}): Promise<SprintRulesReport> {
  const { sprints, avisos } = await readSprintTasks(input);
  return {
    hallazgos: sprints.flatMap((snapshot) => evaluateSprintRules({ todayYmd: input.todayYmd, snapshot, extraHolidays: input.extraHolidays })),
    sprints: sprints.map((s) => ({ proyecto: s.sprint.project, sprint: s.sprint.name, inicio: s.sprint.start, fin: s.sprint.finish, tasks: s.tasks.length, entregaReal: s.deliveryField !== false })),
    avisos,
  };
}
