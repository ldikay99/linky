/**
 * Horas completadas en Azure DevOps por día dentro de un sprint (solo lectura): para cada Task de la persona en el
 * sprint, los cambios de CompletedWork que ella hizo, atribuidos al día de trabajo (misma regla que la actividad del
 * día: si el cambio fija la fecha de inicio, cuenta para ese día).
 */
import { workTimeZone } from "../planning/schedule.js";
import { workDayOf, type Update } from "./activity.js";
import { createAzureReader, type AzureCredentials } from "./http.js";
import { projectIterations, readSprintTasks, type SprintInfo } from "./sprint.js";

const COMPLETED = "Microsoft.VSTS.Scheduling.CompletedWork";
const round2 = (n: number) => Math.round(n * 100) / 100;

export type SprintListItem = { nombre: string; proyecto: string; inicio: string; fin: string; actual: boolean };

export type SprintTaskHours = { id: number; title: string; project: string; state: string; horas: number; url: string };

export type SprintHours = {
  user: string;
  /** Sprint leído; con varios proyectos, el primero con el rango que cubre a todos. */
  sprint: SprintInfo;
  azureByDay: Record<string, number>;
  tasks: SprintTaskHours[];
  /** Sprints recientes de sus proyectos (el actual y los anteriores), del más nuevo al más antiguo. */
  sprintsDisponibles: SprintListItem[];
  avisos: string[];
};

export async function readSprintHours(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  /** Nombre o ruta del sprint; sin él, el actual. */
  sprint?: string;
  projects?: string[];
  timeZone?: string;
  fetchImpl?: typeof fetch;
}): Promise<SprintHours> {
  const timeZone = input.timeZone ?? workTimeZone();
  const az = createAzureReader(input);
  const me = (await az.connectionData()).authenticatedUser;
  const { sprints, avisos, projects } = await readSprintTasks(input);

  const list: SprintListItem[] = [];
  for (const p of projects) {
    try {
      for (const s of await projectIterations(az, p)) if (s.start <= input.todayYmd) list.push({ nombre: s.name, proyecto: p, inicio: s.start, fin: s.finish, actual: input.todayYmd <= s.finish });
    } catch {
      /* el aviso de readSprintTasks ya dice que no se leyeron los sprints de ese proyecto */
    }
  }
  const sprintsDisponibles = list.sort((a, b) => b.inicio.localeCompare(a.inicio)).slice(0, 12);

  if (!sprints.length) {
    throw new Error(avisos[0] ?? "No se encontró un sprint con Tasks asignadas a la persona.");
  }
  const start = sprints.map((s) => s.sprint.start).sort()[0];
  const finish = sprints.map((s) => s.sprint.finish).sort().at(-1)!;
  const sprint: SprintInfo = { ...sprints[0].sprint, start, finish };
  if (sprints.length > 1) avisos.push(`El sprint está en ${sprints.length} proyectos (${sprints.map((s) => s.sprint.project).join(", ")}): las horas se suman.`);

  const azureByDay: Record<string, number> = {};
  const tasks: SprintTaskHours[] = [];
  let outside = 0;
  for (const snap of sprints) {
    const all = snap.tasks;
    for (let i = 0; i < all.length; i += 6) {
      const chunk = all.slice(i, i + 6);
      const results = await Promise.all(chunk.map((t) => az.get<{ value: Update[] }>(`/_apis/wit/workItems/${t.id}/updates?api-version=7.1`)));
      chunk.forEach((t, k) => {
        let total = 0;
        for (const u of results[k].value) {
          const cw = u.fields?.[COMPLETED];
          if (u.revisedBy?.id !== me.id || cw?.newValue === undefined) continue;
          const delta = Number(cw.newValue ?? 0) - Number(cw.oldValue ?? 0);
          const day = workDayOf(u, timeZone);
          if (!day || !Number.isFinite(delta)) continue;
          if (day < start || day > finish) outside += delta;
          else {
            azureByDay[day] = round2((azureByDay[day] ?? 0) + delta);
            total += delta;
          }
        }
        if (total !== 0) tasks.push({ id: t.id, title: t.title, project: t.project, state: t.state, horas: round2(total), url: t.url });
      });
    }
  }
  if (Math.abs(outside) > 0.004) avisos.push(`${String(round2(outside)).replace(".", ",")} h de estas Tasks se registraron fuera de las fechas del sprint (${start} a ${finish}) y no cuentan en ningún día.`);
  tasks.sort((a, b) => b.horas - a.horas || a.id - b.id);
  return { user: me.providerDisplayName ?? "", sprint, azureByDay, tasks, sprintsDisponibles, avisos };
}
