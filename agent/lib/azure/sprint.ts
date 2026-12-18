/**
 * Sprint actual de la persona y sus Tasks (solo lectura): fechas de la iteración en Azure, y de cada Task su estado,
 * inicio, entrega planeada (Target Date) y entrega real. Lo usan las reglas del área (alerts/doctor) y el arreglo
 * en lote de Target Date (`azure task target --sprint`).
 */
import { isYmd, utcYmdDaysAgo } from "../planning/dates.js";
import { createAzureReader, type AzureCredentials, type WorkItemFields } from "./http.js";
import { DELIVERY_DATE_REF, fieldYmd, START_DATE_REF, TARGET_DATE_REF } from "./targetDate.js";
import { readEvidence, type TaskEvidence } from "./taskEvidence.js";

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
  /** Etiquetas (System.Tags), tal como están. */
  tags?: string[];
  /** Horas reales (Completed Work); undefined si está vacío. */
  completedWork?: number;
  /** Día en que pasó a Entregado (Resolved Date; si falta y está entregada, el último cambio de estado). */
  resolved?: string;
  /** Fecha y hora (ISO) de la entrega real y del paso a Entregado: miden si se registró tarde (E8, E10). */
  deliveredAt?: string;
  resolvedAt?: string;
  /** Día en que se cerró (Closed Date). */
  closed?: string;
  /** Evidencia de la entrega (solo se lee de las entregadas, si se pidió). */
  evidence?: TaskEvidence;
  /** Persona asignada. */
  assignee?: { nombre: string; correo?: string };
};

export type SprintSnapshot = {
  sprint: SprintInfo;
  tasks: SprintTask[];
  /** false si el proceso no tiene el campo de entrega real (Custom.FechadeEntregaReal): el equipo no lo usa. */
  deliveryField?: boolean;
};

type Node = { name: string; attributes?: { startDate?: string; finishDate?: string }; children?: Node[] };

const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** Campos de una Task que leen las reglas del área (sin la entrega real, que no todo proceso tiene). */
export const TASK_RULE_FIELDS = [
  "System.Title",
  "System.State",
  "System.TeamProject",
  "System.IterationPath",
  "System.AssignedTo",
  "System.Tags",
  START_DATE_REF,
  TARGET_DATE_REF,
  "Microsoft.VSTS.Scheduling.CompletedWork",
  "Microsoft.VSTS.Common.ResolvedDate",
  "Microsoft.VSTS.Common.StateChangeDate",
  "Microsoft.VSTS.Common.ClosedDate",
];

/** Una Task leída con TASK_RULE_FIELDS (y la entrega real, si vino). `category`: la de su estado en su proyecto. */
export function toSprintTask(w: WorkItemFields, category: string, url: string): SprintTask {
  const f = w.fields;
  const who = f["System.AssignedTo"] as { displayName?: string; uniqueName?: string } | string | undefined;
  const assignee = typeof who === "object" && who ? { nombre: who.displayName || who.uniqueName || "", ...(who.uniqueName ? { correo: who.uniqueName } : {}) } : typeof who === "string" && who ? { nombre: who } : undefined;
  const work = Number(f["Microsoft.VSTS.Scheduling.CompletedWork"]);
  const resolvedRaw = f["Microsoft.VSTS.Common.ResolvedDate"] ?? (/resolved/i.test(category) ? f["Microsoft.VSTS.Common.StateChangeDate"] : undefined);
  const resolved = fieldYmd(resolvedRaw);
  const iso = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);
  const deliveredAt = iso(f[DELIVERY_DATE_REF]);
  const resolvedAt = iso(resolvedRaw);
  return {
    id: w.id,
    rev: w.rev,
    title: String(f["System.Title"] ?? ""),
    state: String(f["System.State"] ?? ""),
    category,
    project: String(f["System.TeamProject"] ?? ""),
    iteration: String(f["System.IterationPath"] ?? ""),
    start: fieldYmd(f[START_DATE_REF]),
    target: fieldYmd(f[TARGET_DATE_REF]),
    delivered: fieldYmd(f[DELIVERY_DATE_REF]),
    url,
    tags: String(f["System.Tags"] ?? "")
      .split(";")
      .map((t) => t.trim())
      .filter(Boolean),
    ...(f["Microsoft.VSTS.Scheduling.CompletedWork"] != null && Number.isFinite(work) ? { completedWork: work } : {}),
    ...(resolved ? { resolved } : {}),
    ...(deliveredAt ? { deliveredAt } : {}),
    ...(resolvedAt ? { resolvedAt } : {}),
    ...(fieldYmd(f["Microsoft.VSTS.Common.ClosedDate"]) ? { closed: fieldYmd(f["Microsoft.VSTS.Common.ClosedDate"]) } : {}),
    ...(assignee?.nombre ? { assignee } : {}),
  };
}

/**
 * Lee en lotes de 200 con la entrega real; si el proceso no tiene ese campo, sin él (`deliveryField` false). Con `asOf`
 * (ISO), cada Task como estaba en ese momento.
 */
export async function readTaskRows(az: ReturnType<typeof createAzureReader>, ids: number[], fields: string[] = TASK_RULE_FIELDS, asOf?: string): Promise<{ rows: WorkItemFields[]; deliveryField: boolean }> {
  const parts = Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
  let deliveryField = true;
  const read = (withDelivery: boolean) => Promise.all(parts.map((p) => az.workItemsBatch(p, withDelivery ? [...fields, DELIVERY_DATE_REF] : fields, asOf))).then((r) => r.flat());
  // Un proceso sin el campo de entrega real rechaza la consulta con ese campo: se repite sin él.
  const rows = await read(true).catch(() => {
    deliveryField = false;
    return read(false);
  });
  return { rows, deliveryField };
}

/** Cláusula WIQL para consultar como estaba Azure en un momento (va al final, después de ORDER BY). */
export const wiqlAsOf = (asOf?: string) => (asOf ? ` ASOF '${new Date(asOf).toISOString()}'` : "");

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
  /** También la evidencia de las entregadas (comentarios y descripción). */
  withEvidence?: boolean;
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
      const { rows, deliveryField } = await readTaskRows(az, ids);
      const cats = await categories;
      const tasks = rows
        .map((w) => ({ ...toSprintTask(w, cats.get(String(w.fields["System.State"])) ?? "", az.editUrl(sprint.project, w.id)), project: sprint.project, iteration: sprint.path }))
        .filter((t) => !/removed/i.test(t.category));
      if (input.withEvidence) {
        const evidence = await readEvidence(az, sprint.project, tasks.filter((t) => /resolved/i.test(t.category)).map((t) => t.id));
        for (const t of tasks) if (evidence.has(t.id)) t.evidence = evidence.get(t.id);
      }
      return { sprint, tasks, deliveryField };
    }),
  );
  return { sprints: out, avisos, projects };
}
