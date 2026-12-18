/**
 * Reglas que el área revisa cada día en Azure sobre el sprint (lógica pura, testeable). Las de Tasks entregadas (E) y
 * las de Tasks en Planeación o En Curso (A) usan los códigos del área:
 *   E1  entregada sin evidencia (ningún comentario ni la descripción con enlace, imagen o línea «Artefactos»).
 *   E2  entregada sin fecha de entrega real o sin horas reales (Completed Work).
 *   E5  entregada sin entrega planeada (Target Date): no se puede cerrar.
 *   E7  sin etiqueta de un líder del área (la lista la define el administrador).
 *   E8  días hábiles ya pasados del sprint sin ninguna entrega, y entregas registradas tarde en Azure.
 *   E10 entrega real distinta del día en que pasó a Entregado (informativo).
 *   A1  vencida: la entrega planeada ya pasó y no está entregada.
 *   A3  el inicio planeado ya pasó y sigue en planeación.
 *   A4  falta entrega planeada o inicio planeado.
 *   A5  tiene entrega real sin estar entregada.
 *   A7  días hábiles que faltan del sprint sin ninguna Task planeada (Target Date) ese día.
 *   A8  sin sprint asignado en su proyecto.
 * Y dos de Linky: MISMO_DIA (inicio y entrega planeada el mismo día) y TARGET_SPRINT (entrega planeada en un día hábil
 * del sprint). La regla CECO (código de las HU) está en cecoHus.ts. Días hábiles: lunes a viernes sin festivos de
 * Colombia; los días se cuentan en la zona de la jornada. Cada hallazgo trae su arreglo exacto.
 */
import { shiftYmd } from "../planning/dates.js";
import { createAzureReader, type AzureCredentials, type AzureReader } from "./http.js";
import { readSprintTasks, readTaskRows, toSprintTask, wiqlAsOf, type SprintSnapshot, type SprintTask } from "./sprint.js";
import { isBusinessDay } from "./targetDate.js";

export type AreaRuleCode = "E1" | "E2" | "E5" | "E7" | "E8" | "E10" | "A1" | "A3" | "A4" | "A5" | "A7" | "A8" | "MISMO_DIA" | "TARGET_SPRINT" | "CECO";

/** Reglas del área, en el orden en que se informan. */
export const AREA_RULES: ReadonlyArray<{ codigo: AreaRuleCode; regla: string }> = [
  { codigo: "E1", regla: "Toda Task entregada tiene evidencia: un comentario o la descripción con un enlace, una imagen o una línea «Artefactos»." },
  { codigo: "E2", regla: "Toda Task entregada tiene fecha de entrega real (Custom.FechadeEntregaReal) y horas reales (Completed Work)." },
  { codigo: "E5", regla: "Toda Task entregada tiene entrega planeada (Target Date); sin ella no se puede cerrar." },
  { codigo: "E7", regla: "Toda Task abierta o entregada lleva la etiqueta de un líder del área (la lista la define el administrador)." },
  { codigo: "E8", regla: "Cada día hábil ya pasado del sprint tiene al menos una entrega, pasada a Entregado en Azure ese mismo día." },
  { codigo: "E10", regla: "La fecha de entrega real coincide con el día en que la Task pasó a Entregado (informativo)." },
  { codigo: "A1", regla: "Ninguna Task en Planeación o En Curso tiene su entrega planeada ya pasada." },
  { codigo: "A3", regla: "Ninguna Task sigue en Planeación con su inicio planeado ya pasado." },
  { codigo: "A4", regla: "Toda Task en Planeación o En Curso tiene inicio y entrega planeada (Start Date y Target Date)." },
  { codigo: "A5", regla: "Solo las Tasks entregadas tienen fecha de entrega real." },
  { codigo: "A7", regla: "Cada día hábil que falta del sprint tiene al menos una Task planeada (Target Date) ese día." },
  { codigo: "A8", regla: "Toda Task en Planeación o En Curso está en un sprint de su proyecto." },
  { codigo: "MISMO_DIA", regla: "Inicio (Start Date) y entrega planeada (Target Date) de cada Task en el mismo día." },
  { codigo: "TARGET_SPRINT", regla: "La entrega planeada de cada Task cae en un día hábil dentro de su sprint." },
  { codigo: "CECO", regla: "Cada HU se titula HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>, con un solo centro de costo." },
];

export type SprintFinding = {
  codigo: Exclude<AreaRuleCode, "CECO">;
  nivel: "alta" | "media" | "info";
  mensaje: string;
  /** Tasks afectadas. */
  tasks?: number[];
  /** Días afectados YYYY-MM-DD (E8, A7). */
  dias?: string[];
  sprint: string;
  arreglo: string;
};

/** Un problema de una Task, con el texto que usa el área («E2: falta entrega real»). */
export type TaskIssue = { codigo: AreaRuleCode; texto: string };

export const ddmm = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}`;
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
  "Registra el día real de la entrega y las horas reales: npm run linky -- azure task preview --id <Task> --delivery-date <YYYY-MM-DD> --completed <h> (herramienta azure_task_preview). Si no se sabe, se le pregunta a la persona.";
const FIX_EVIDENCE =
  "Agrega la evidencia de la entrega: npm run linky -- azure task preview --id <Task> --link <url> | --image <captura> | --evidence \"Artefactos: …\" (herramienta azure_task_preview). Si no hay evidencia, se le pregunta a la persona; nunca se inventa.";
const FIX_LEADER_TAG = "Pon la etiqueta del líder: npm run linky -- azure manage preview con la acción cambiar y tags (herramienta azure_manage_preview), con vista previa y aprobación.";
const FIX_OVERDUE =
  "Si ya se entregó, pásala a Entregado con su fecha real: npm run linky -- azure task preview --id <Task> --state entregado --delivery-date <YYYY-MM-DD>; si no, muévela a un día que viene con npm run linky -- azure task target --sprint --set <id>=<YYYY-MM-DD>.";
const FIX_STARTED = "Si ya empezó, pásala a En Curso: npm run linky -- azure task preview --id <Task> --state en_curso; si no, mueve su inicio y entrega con npm run linky -- azure task target --sprint --set <id>=<YYYY-MM-DD>.";
const FIX_EARLY_DELIVERY = "Si ya se entregó, pásala a Entregado (npm run linky -- azure task preview --id <Task> --state entregado); si no, quita la fecha de entrega real.";
const FIX_NO_SPRINT = "Ubícala en el sprint que corresponda: npm run linky -- azure manage preview con la acción mover (herramienta azure_manage_preview), con vista previa y aprobación.";

export const isDelivered = (t: SprintTask) => /resolved/i.test(t.category);
export const isOpen = (t: SprintTask) => /proposed|inprogress/i.test(t.category);
const isDone = (t: SprintTask) => /resolved|completed/i.test(t.category);
/** Tasks que la persona todavía puede corregir: las cerradas (las cierra el líder) y removidas no cuentan. */
const editable = (t: SprintTask) => isOpen(t) || isDelivered(t);

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** ¿Lleva la etiqueta de alguno de los líderes? (sin mayúsculas ni tildes). */
export const hasLeaderTag = (tags: string[] | undefined, leaderTags: string[]) => {
  const valid = new Set(leaderTags.map(norm));
  return (tags ?? []).some((t) => valid.has(norm(t)));
};

export type IssueContext = {
  todayYmd: string;
  /** Etiquetas de líder válidas; sin ellas E7 no se evalúa. */
  leaderTags?: string[];
  /** false: el proceso no tiene la fecha de entrega real (E2 solo mira las horas; A5 no aplica). */
  deliveryField?: boolean;
};

/** Problemas de una Task según su estado, en el orden en que los informa el área. */
export function taskIssues(t: SprintTask, ctx: IssueContext): TaskIssue[] {
  const out: TaskIssue[] = [];
  const e7 = (): TaskIssue[] =>
    ctx.leaderTags?.length && !hasLeaderTag(t.tags, ctx.leaderTags) ? [{ codigo: "E7", texto: `sin etiqueta de líder válida (${ctx.leaderTags.join(", ")})` }] : [];
  if (isDelivered(t)) {
    if (t.evidence && !t.evidence.ok) {
      const n = t.evidence.comentarios;
      out.push({ codigo: "E1", texto: n ? `sin evidencia (${n} comentario(s) sin enlace, imagen ni línea Artefactos)` : "sin evidencia (sin comentarios con enlace, imagen ni línea Artefactos)" });
    }
    const noDate = ctx.deliveryField !== false && !t.delivered;
    const noHours = !(t.completedWork && t.completedWork > 0);
    if (noDate || noHours) out.push({ codigo: "E2", texto: noDate && noHours ? "falta entrega real y horas reales" : noDate ? "falta entrega real" : "faltan horas reales" });
    if (!t.target) out.push({ codigo: "E5", texto: "falta entrega planeada" });
    out.push(...e7());
    return out;
  }
  if (!isOpen(t)) return out;
  if (t.target && t.target < ctx.todayYmd) out.push({ codigo: "A1", texto: `vencida: entrega planeada ${t.target}, sigue en ${t.state}` });
  if (/proposed/i.test(t.category) && t.start && t.start < ctx.todayYmd) out.push({ codigo: "A3", texto: `inicio planeado ${t.start} ya pasó y sigue en planeación` });
  const missing = [...(t.target ? [] : ["entrega planeada"]), ...(t.start ? [] : ["inicio planeado"])];
  if (missing.length) out.push({ codigo: "A4", texto: `falta ${missing.join(", ")}` });
  if (t.delivered && ctx.deliveryField !== false) out.push({ codigo: "A5", texto: `tiene entrega real ${t.delivered} sin estar entregada` });
  out.push(...e7());
  return out;
}

/** Línea de los problemas de una Task: «E1: …; E2: …». */
export const issuesLine = (issues: TaskIssue[]) => issues.map((i) => `${i.codigo}: ${i.texto}`).join("; ");

export type DeliveryDays = {
  /** E8: días hábiles ya pasados sin ninguna entrega. */
  sinEntrega: string[];
  /** E8: días que solo cuentan por entregas pasadas a Entregado después de ese día. */
  tarde: Array<{ dia: string; tasks: Array<{ id: number; titulo: string; pasadaEl: string }> }>;
  /** E10: entrega real distinta del día en que pasó a Entregado, en días que ya tenían otra entrega a tiempo. */
  distinta: Array<{ id: number; titulo: string; puso: string; pasadaEl: string }>;
  /** A7: días hábiles que faltan sin ninguna Task planeada. */
  sinPlan: string[];
};

/** Pasar a Entregado hasta 24 horas después de la fecha y hora de la entrega real es a tiempo (criterio del área). */
export const LATE_MS = 24 * 3_600_000;

/** Fecha y hora de un día sin hora: 17:00 de Colombia, como Linky escribe la entrega real. */
const at = (iso: string | undefined, ymd: string | undefined) => (iso ? Date.parse(iso) : ymd ? Date.parse(`${ymd}T22:00:00Z`) : NaN);

/**
 * Cuánto después de su entrega real pasó a Entregado (ms); NaN si falta alguna de las dos. Negativo: la pasó antes.
 */
export const registrationDelay = (t: SprintTask) => at(t.resolvedAt, t.resolved) - at(t.deliveredAt, t.delivered);

/**
 * Entregas por día del sprint, como las cuenta el área:
 * - Una entrega cuenta el día de su fecha de entrega real (sin ella, el día en que pasó a Entregado).
 * - Es «a tiempo» si pasó a Entregado hasta 24 h después de la fecha y hora de su entrega real.
 * - Día sin ninguna entrega: E8. Día cubierto solo por entregas tardías: cuenta, pero va en «registradas tarde» (E8)
 *   con una sola Task, la primera que se pasó a Entregado. Las demás tardías de ese día no se repiten.
 * - Tardía en un día que ya tenía otra a tiempo (o fuera de los días hábiles ya pasados): E10, informativa.
 */
export function deliveryDays(input: { todayYmd: string; snapshot: SprintSnapshot; extraHolidays?: string[] }): DeliveryDays {
  const { todayYmd, snapshot } = input;
  const { sprint, tasks } = snapshot;
  const holidays = input.extraHolidays ?? [];
  const done = tasks.filter(isDone);
  const dayOf = (t: SprintTask) => t.delivered ?? t.resolved;
  const differs = (t: SprintTask) => {
    const d = registrationDelay(t);
    return Boolean(t.delivered && t.resolved && t.delivered !== t.resolved) && Math.abs(d) > LATE_MS;
  };
  const isLate = (t: SprintTask) => differs(t) && registrationDelay(t) > 0;
  const counted = new Set(done.map(dayOf).filter((d): d is string => Boolean(d)));
  const onTime = new Set(done.filter((t) => !isLate(t)).map(dayOf).filter((d): d is string => Boolean(d)));
  const lastPast = shiftYmd(todayYmd, -1);
  const past = businessDays(sprint.start, lastPast < sprint.finish ? lastPast : sprint.finish, holidays);
  const pastSet = new Set(past);

  // Días cubiertos solo por entregas tardías: la primera que se pasó a Entregado.
  const lateDay = (t: SprintTask) => isLate(t) && pastSet.has(t.delivered!) && !onTime.has(t.delivered!);
  const first = new Map<string, SprintTask>();
  for (const t of done.filter(lateDay)) {
    const f = first.get(t.delivered!);
    if (!f || at(t.resolvedAt, t.resolved) < at(f.resolvedAt, f.resolved) || (at(t.resolvedAt, t.resolved) === at(f.resolvedAt, f.resolved) && t.id < f.id)) first.set(t.delivered!, t);
  }
  const planned = new Set(tasks.map((t) => t.target).filter((d): d is string => Boolean(d)));
  const from = todayYmd > sprint.start ? todayYmd : sprint.start;
  return {
    sinEntrega: past.filter((d) => !counted.has(d)),
    tarde: [...first]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dia, t]) => ({ dia, tasks: [{ id: t.id, titulo: t.title, pasadaEl: t.resolved! }] })),
    distinta: done
      .filter((t) => differs(t) && !lateDay(t))
      .sort((a, b) => a.id - b.id)
      .map((t) => ({ id: t.id, titulo: t.title, puso: t.delivered!, pasadaEl: t.resolved! })),
    sinPlan: businessDays(from, sprint.finish, holidays).filter((d) => !planned.has(d)),
  };
}

/** Encabezado, etiqueta y arreglo de cada regla por Task, para el informe agregado. */
const TASK_RULES: Array<{ codigo: SprintFinding["codigo"]; nivel: SprintFinding["nivel"]; grupo: string; resumen: string; arreglo: string }> = [
  { codigo: "E1", nivel: "alta", grupo: "Tareas entregadas que no se pueden cerrar", resumen: "sin evidencia", arreglo: FIX_EVIDENCE },
  { codigo: "E2", nivel: "alta", grupo: "Tareas entregadas que no se pueden cerrar", resumen: "falta entrega real u horas reales", arreglo: FIX_DELIVERY_DATE },
  { codigo: "E5", nivel: "alta", grupo: "Tareas entregadas que no se pueden cerrar", resumen: "sin entrega planeada", arreglo: FIX_TARGET },
  { codigo: "E7", nivel: "media", grupo: "Tareas sin la etiqueta de su líder", resumen: "sin etiqueta de líder válida", arreglo: FIX_LEADER_TAG },
  { codigo: "A1", nivel: "media", grupo: "Alertas en tareas en Planeación o En Curso", resumen: "vencidas", arreglo: FIX_OVERDUE },
  { codigo: "A3", nivel: "media", grupo: "Alertas en tareas en Planeación o En Curso", resumen: "inicio planeado ya pasado y siguen en planeación", arreglo: FIX_STARTED },
  { codigo: "A4", nivel: "media", grupo: "Alertas en tareas en Planeación o En Curso", resumen: "falta entrega planeada o inicio planeado", arreglo: FIX_TARGET },
  { codigo: "A5", nivel: "media", grupo: "Alertas en tareas en Planeación o En Curso", resumen: "tienen entrega real sin estar entregadas", arreglo: FIX_EARLY_DELIVERY },
];

export function evaluateSprintRules(input: { todayYmd: string; snapshot: SprintSnapshot; extraHolidays?: string[]; leaderTags?: string[] }): SprintFinding[] {
  const { todayYmd, snapshot } = input;
  const { sprint, tasks } = snapshot;
  const holidays = input.extraHolidays ?? [];
  const out: SprintFinding[] = [];
  const label = `${sprint.name} (${sprint.project})`;
  const ctx: IssueContext = { todayYmd, leaderTags: input.leaderTags, deliveryField: snapshot.deliveryField };
  const issues = new Map(tasks.map((t) => [t.id, taskIssues(t, ctx)]));

  for (const r of TASK_RULES) {
    const hit = tasks.flatMap((t) => issues.get(t.id)!.filter((i) => i.codigo === r.codigo).map((i) => ({ t, i })));
    if (!hit.length) continue;
    // «sin evidencia (2 comentario(s) …)» bajo el resumen «sin evidencia» se dice una sola vez.
    const inner = (t: string) => (t.startsWith(`${r.resumen} (`) && t.endsWith(")") ? t.slice(r.resumen.length + 2, -1) : t);
    const detail = (x: (typeof hit)[number]) => (x.i.texto === r.resumen || r.codigo === "E5" || r.codigo === "E7" ? `#${x.t.id}` : `#${x.t.id} (${inner(x.i.texto)})`);
    out.push({
      codigo: r.codigo,
      nivel: r.nivel,
      mensaje: `${r.grupo} — ${r.codigo}: ${r.resumen} (${hit.length} ${plural(hit.length, "tarea", "tareas")}): ${hit.map(detail).join(", ")}.`,
      tasks: hit.map((x) => x.t.id),
      sprint: label,
      arreglo: r.arreglo,
    });
  }

  const days = deliveryDays({ todayYmd, snapshot, extraHolidays: holidays });
  if (days.sinEntrega.length || days.tarde.length) {
    const parts = [
      ...(days.sinEntrega.length ? [`días hábiles sin ninguna entrega: ${days.sinEntrega.map(ddmm).join(", ")}`] : []),
      ...(days.tarde.length ? [`entregas registradas tarde: ${days.tarde.map((d) => `${ddmm(d.dia)} (${d.tasks.map((t) => `#${t.id}, pasada a Entregado el ${ddmm(t.pasadaEl)}`).join("; ")})`).join(", ")}`] : []),
    ];
    out.push({
      codigo: "E8",
      nivel: "media",
      mensaje: `E8: ${parts.join("; ")}`,
      ...(days.sinEntrega.length ? { dias: days.sinEntrega } : {}),
      ...(days.tarde.length ? { tasks: days.tarde.flatMap((d) => d.tasks.map((t) => t.id)) } : {}),
      sprint: label,
      arreglo:
        "Si ese día se entregó una Task, registra la entrega con su fecha real: npm run linky -- azure task preview --id <Task> --state entregado --delivery-date <YYYY-MM-DD> (herramienta azure_task_preview); en adelante, pásala a Entregado el mismo día. Si no se entregó nada, no se inventa: se lo explica la persona al área.",
    });
  }
  if (days.distinta.length) {
    out.push({
      codigo: "E10",
      nivel: "info",
      mensaje: `E10: fecha de entrega real distinta del día en que pasó a Entregado (informativo): ${days.distinta.map((d) => `#${d.id} (puso ${ddmm(d.puso)}, pasada a Entregado el ${ddmm(d.pasadaEl)})`).join(", ")}.`,
      tasks: days.distinta.map((d) => d.id),
      sprint: label,
      arreglo: "Informativo: para medir cuenta el día en que pasó a Entregado. En adelante, pásala a Entregado el mismo día de la entrega.",
    });
  }
  if (days.sinPlan.length) {
    out.push({
      codigo: "A7",
      nivel: "media",
      mensaje: `A7: días hábiles que faltan del sprint sin ninguna tarea planeada (Target Date): ${days.sinPlan.map(ddmm).join(", ")}`,
      dias: days.sinPlan,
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
  return out;
}

/** A8: Tasks en Planeación o En Curso que están en la raíz de su proyecto (sin sprint), agrupadas por proyecto. */
export function unsprintedFindings(tasks: SprintTask[]): SprintFinding[] {
  const open = tasks.filter(isOpen);
  const projects = [...new Set(open.map((t) => t.project))];
  return projects.map((p) => {
    const ids = open.filter((t) => t.project === p).map((t) => t.id);
    return {
      codigo: "A8" as const,
      nivel: "media" as const,
      mensaje: `A8: tareas sin sprint asignado en ${p} (${ids.length} ${plural(ids.length, "tarea", "tareas")}): ${ids.map((id) => `#${id}`).join(", ")}.`,
      tasks: ids,
      sprint: `${p} (sin sprint)`,
      arreglo: FIX_NO_SPRINT,
    };
  });
}


/**
 * Tasks sin sprint (en la raíz de iteraciones de su proyecto) de quien se indique, sin cerrar ni removidas, creadas o
 * cambiadas desde `sinceYmd` (el inicio del sprint actual: una Task vieja olvidada en la raíz de otro proyecto no es
 * trabajo del sprint, como no la reporta el área). `assigned`: condición WIQL sobre System.AssignedTo («= @Me» o
 * «IN ('a@x', …)»). Con `asOf`, como estaba Azure en ese momento.
 */
export async function readUnsprintedTasks(az: AzureReader, assigned: string, opts: { sinceYmd: string; asOf?: string }): Promise<SprintTask[]> {
  const ids = await az.wiqlIds(
    `SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] ${assigned} AND [System.WorkItemType] = 'Task' AND [System.IterationLevel2] = '' ` +
      `AND [System.ChangedDate] >= '${opts.sinceYmd}' ORDER BY [System.Id]${wiqlAsOf(opts.asOf)}`,
    2000,
  );
  if (!ids.length) return [];
  const { rows } = await readTaskRows(az, ids, undefined, opts.asOf);
  const cats = new Map<string, Promise<Map<string, string>>>();
  const catOf = (p: string) => {
    if (!cats.has(p)) cats.set(p, az.stateCategories(p, "Task").catch(() => new Map<string, string>()));
    return cats.get(p)!;
  };
  const out: SprintTask[] = [];
  for (const w of rows) {
    const project = String(w.fields["System.TeamProject"] ?? "");
    const cat = (await catOf(project)).get(String(w.fields["System.State"])) ?? "";
    out.push(toSprintTask(w, cat, az.editUrl(project, w.id)));
  }
  return out.filter(isOpen);
}

export type SprintRulesReport = {
  hallazgos: SprintFinding[];
  sprints: Array<{ proyecto: string; sprint: string; inicio: string; fin: string; tasks: number; entregaReal: boolean }>;
  avisos: string[];
  /** Reglas que no se pudieron evaluar y por qué. */
  sinEvaluar: Partial<Record<AreaRuleCode, string>>;
};

export const NO_LEADER_TAGS = "Falta la lista de etiquetas de líder del área: --leader-tags \"NOMBRE LÍDER,…\" (en la web la define el administrador).";

/** Lee el sprint de la persona en Azure (por defecto el actual) y evalúa las reglas del área (solo lectura). */
export async function checkSprintRules(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  extraHolidays?: string[];
  projects?: string[];
  /** Nombre o ruta de un sprint; sin él, el que está en curso hoy. */
  sprint?: string;
  /** Etiquetas de líder válidas (E7); sin ellas, E7 queda sin evaluar. */
  leaderTags?: string[];
  fetchImpl?: typeof fetch;
}): Promise<SprintRulesReport> {
  const az = createAzureReader(input);
  const sinEvaluar: SprintRulesReport["sinEvaluar"] = {};
  if (!input.leaderTags?.length) sinEvaluar.E7 = NO_LEADER_TAGS;
  const { sprints, avisos } = await readSprintTasks({ ...input, withEvidence: true });
  // Sin sprint: lo creado o cambiado desde el inicio de su sprint actual (sin sprint, las dos últimas semanas).
  const sinceYmd = sprints.map((s) => s.sprint.start).sort()[0] ?? shiftYmd(input.todayYmd, -14);
  const unsprinted = await readUnsprintedTasks(az, "= @Me", { sinceYmd }).catch((e: Error) => {
    sinEvaluar.A8 = `No se pudieron leer las Tasks sin sprint: ${e.message}`;
    return [];
  });
  return {
    hallazgos: [...sprints.flatMap((snapshot) => evaluateSprintRules({ todayYmd: input.todayYmd, snapshot, extraHolidays: input.extraHolidays, leaderTags: input.leaderTags })), ...unsprintedFindings(unsprinted)],
    sprints: sprints.map((s) => ({ proyecto: s.sprint.project, sprint: s.sprint.name, inicio: s.sprint.start, fin: s.sprint.finish, tasks: s.tasks.length, entregaReal: s.deliveryField !== false })),
    avisos,
    sinEvaluar,
  };
}
