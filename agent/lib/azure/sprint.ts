/**
 * Sprint actual de la persona y sus Tasks (solo lectura): fechas de la iteración en Azure, y de cada Task su estado,
 * inicio, entrega planeada (Target Date) y entrega real. Lo usan las reglas del área (alerts/doctor) y el arreglo
 * en lote de Target Date (`azure task target --sprint`).
 */
import { isYmd, utcYmdDaysAgo } from "../planning/dates.js";
import { createAzureReader, type AzureCredentials } from "./http.js";
import { DELIVERY_DATE_REF, fieldYmd, START_DATE_REF, TARGET_DATE_REF } from "./targetDate.js";

export type SprintInfo = { project: string; name: string; path: string; start: string; finish: string };

export type SprintTask = {
  id: number;
  rev: number;
  title: string;
  state: string;
  /** Categoría del estado: Proposed, InProgress, Resolved, Completed, Removed. */
  category: string;
  project: string;
  iteration: string;
  /** Días civiles (zona de la jornada); undefined si el campo está vacío. */
  start?: string;
  target?: string;
  delivered?: string;
  url: string;
};

export type SprintSnapshot = {
  sprint: SprintInfo;
  tasks: SprintTask[];
  /** false si el proceso no tiene el campo de entrega real (Custom.FechadeEntregaReal): el equipo no lo usa. */
  deliveryField?: boolean;
};

type Node = { name: string; attributes?: { startDate?: string; finishDate?: string }; children?: Node[] };

const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const dateOnly = (v: unknown) => (typeof v === "string" && isYmd(v.slice(0, 10)) ? v.slice(0, 10) : undefined);

/** Iteraciones con fechas de un proyecto (ruta como la usan los work items: Proyecto\Sprint). */
export async function projectIterations(az: ReturnType<typeof createAzureReader>, project: string): Promise<SprintInfo[]> {
  const root = await az.get<Node>(`/${encodeURIComponent(project)}/_apis/wit/classificationnodes/iterations?$depth=6&api-version=7.1`);
  const out: SprintInfo[] = [];
  const walk = (n: Node, path: string) => {
    const start = dateOnly(n.attributes?.startDate);
    const finish = dateOnly(n.attributes?.finishDate);
    if (start && finish) out.push({ project, name: n.name, path, start, finish });
    for (const c of n.children ?? []) walk(c, `${path}\\${c.name}`);
  };
  walk(root, root.name || project);
  return out;
}

/** ¿La iteración es la pedida? Por nombre ("Sprint 12") o por ruta completa o final ("Proyecto\\Sprint 12"), sin mayúsculas. */
export function matchesSprint(s: SprintInfo, query: string): boolean {
  const q = query.trim().toLowerCase();
  return s.name.toLowerCase() === q || s.path.toLowerCase() === q || s.path.toLowerCase().endsWith(`\\${q}`);
}

/** Iteración (con fechas) de una ruta de work item; undefined si no está o no tiene fechas. */
export function sprintForPath(iterations: SprintInfo[], path: unknown): SprintInfo | undefined {
  const p = typeof path === "string" ? path.trim().toLowerCase() : "";
  return p ? iterations.find((s) => s.path.toLowerCase() === p) : undefined;
}

/** Iteración con fechas que contiene el día (la más específica si hay anidadas). */
export function sprintForDay(iterations: SprintInfo[], ymd: string): SprintInfo | undefined {
  return iterations
    .filter((s) => s.start <= ymd && ymd <= s.finish)
    .sort((a, b) => b.start.localeCompare(a.start) || a.finish.localeCompare(b.finish))[0];
}

/**
 * Sprint de cada proyecto: el pedido por nombre o ruta o, sin pedir uno, el que está en curso hoy (el más específico
 * si hay iteraciones anidadas).
 */
export async function currentSprints(
  az: ReturnType<typeof createAzureReader>,
  projects: string[],
  todayYmd: string,
  query?: string,
): Promise<{ sprints: SprintInfo[]; avisos: string[] }> {
  const sprints: SprintInfo[] = [];
  const avisos: string[] = [];
  const iterations = await Promise.all(projects.map((p) => projectIterations(az, p).then((all) => ({ all }), (error: Error) => ({ error }))));
  for (const [i, p] of projects.entries()) {
    const read = iterations[i];
    if ("error" in read) {
      avisos.push(`No se pudieron leer los sprints de ${p}: ${read.error.message}`);
      continue;
    }
    const all = read.all;
    const found = query ? all.filter((s) => matchesSprint(s, query)) : all.filter((s) => s.start <= todayYmd && todayYmd <= s.finish);
    const best = found.sort((a, b) => b.start.localeCompare(a.start) || a.finish.localeCompare(b.finish))[0];
    if (best) sprints.push(best);
    else avisos.push(query ? `El proyecto ${p} no tiene un sprint llamado ${query}.` : `El proyecto ${p} no tiene un sprint con fechas que incluya hoy (${todayYmd}).`);
  }
  return { sprints, avisos };
}

/**
 * Sprint (por defecto el actual) de la persona con sus Tasks. Proyectos: los indicados o, si no, los de sus Tasks recientes.
 * Las Tasks removidas no cuentan.
 */
export async function readSprintTasks(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  projects?: string[];
  /** Nombre o ruta de un sprint; sin él, el que está en curso hoy. */
  sprint?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ sprints: SprintSnapshot[]; avisos: string[]; projects: string[] }> {
  const az = createAzureReader(input);
  let projects = [...new Set(input.projects ?? [])];
  if (!projects.length) {
    const recent = await az.wiqlIds(
      "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.WorkItemType] = 'Task' " +
        `AND [System.ChangedDate] >= '${utcYmdDaysAgo(60)}' ORDER BY [System.ChangedDate] DESC`,
    );
    const batch = await az.workItemsBatch(recent, ["System.TeamProject"]);
    projects = [...new Set(batch.map((w) => String(w.fields["System.TeamProject"] ?? "")).filter(Boolean))];
  }
  const { sprints, avisos } = await currentSprints(az, projects, input.todayYmd, input.sprint);
  // Cada sprint (uno por proyecto) a la vez, y en cada uno los estados del proyecto mientras se leen sus Tasks.
  const out = await Promise.all(
    sprints.map(async (sprint): Promise<SprintSnapshot> => {
      const categories = az.stateCategories(sprint.project, "Task").catch(() => new Map<string, string>());
      const ids = await az.wiqlIds(
        "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.WorkItemType] = 'Task' " +
          `AND [System.IterationPath] = ${wiqlText(sprint.path)} ORDER BY [System.Id]`,
      );
      const core = ["System.Title", "System.State", "System.TeamProject", "System.IterationPath", START_DATE_REF, TARGET_DATE_REF];
      // Un proceso sin el campo de entrega real rechaza la consulta con ese campo: se repite sin él.
      let deliveryField = true;
      const rows = await az.workItemsBatch(ids, [...core, DELIVERY_DATE_REF]).catch(() => {
        deliveryField = false;
        return az.workItemsBatch(ids, core);
      });
      const cats = await categories;
      const tasks = rows
        .map<SprintTask>((w) => ({
          id: w.id,
          rev: w.rev,
          title: String(w.fields["System.Title"] ?? ""),
          state: String(w.fields["System.State"] ?? ""),
          category: cats.get(String(w.fields["System.State"])) ?? "",
          project: sprint.project,
          iteration: sprint.path,
          start: fieldYmd(w.fields[START_DATE_REF]),
          target: fieldYmd(w.fields[TARGET_DATE_REF]),
          delivered: fieldYmd(w.fields[DELIVERY_DATE_REF]),
          url: az.editUrl(sprint.project, w.id),
        }))
        .filter((t) => !/removed/i.test(t.category));
      return { sprint, tasks, deliveryField };
    }),
  );
  return { sprints: out, avisos, projects };
}
