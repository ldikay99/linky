/**
 * HU (User Stories) donde la persona puede colgar sus Tasks: las abiertas de los sprints donde trabajó
 * últimamente, con cuántas Tasks suyas tienen. Para quien no crea HU (las crea el líder), esto es
 * la lista de padres válidos; Linky nunca crea una HU por su cuenta.
 */
import { utcYmdDaysAgo } from "../planning/dates.js";
import { parseHuTitle } from "./ceco.js";
import { createAzureReader, type AzureCredentials } from "./http.js";

export { parseHuTitle };

export type HuCandidate = { id: number; titulo: string; estado: string; sprint: string; proyecto: string; tusTasks: number; creadaPor: string; url: string };

const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const sprintName = (iterationPath: unknown) => String(iterationPath).split("\\").pop() ?? "";

export async function candidateParentHus(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  sinceDays?: number;
  fetchImpl?: typeof fetch;
  /** Proyectos de sus Tasks recientes, apenas se conocen (para adelantar otras lecturas de esos proyectos). */
  onProjects?: (projects: string[]) => void;
}): Promise<HuCandidate[]> {
  const az = createAzureReader(input);
  const since = utcYmdDaysAgo(input.sinceDays ?? 45);
  // Estados de la HU por proyecto: se piden apenas se sabe el proyecto, mientras se buscan las HU.
  const states = new Map<string, Promise<Map<string, string>>>();
  const statesOf = (p: string) => states.get(p) ?? states.set(p, az.stateCategories(p, "User Story").catch(() => new Map<string, string>())).get(p)!;

  // 1) Tasks recientes de la persona → sus HU padre e iteraciones (sprints).
  const mine = await az.wiqlIds(
    "SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' " +
      `AND ([System.AssignedTo] = @Me OR [System.CreatedBy] = @Me) AND [System.ChangedDate] >= '${since}'`,
  );
  if (!mine.length) return [];
  const tasks = await az.workItemsBatch(mine, ["System.Parent", "System.IterationPath", "System.TeamProject"]);
  const taskProjects = [...new Set(tasks.map((t) => t.fields["System.TeamProject"]).filter((p): p is string => typeof p === "string" && p !== ""))];
  taskProjects.forEach(statesOf);
  input.onProjects?.(taskProjects);
  const myCount = new Map<number, number>();
  const iterations = new Set<string>();
  for (const t of tasks) {
    const p = Number(t.fields["System.Parent"]);
    if (Number.isInteger(p) && p > 0) myCount.set(p, (myCount.get(p) ?? 0) + 1);
    if (typeof t.fields["System.IterationPath"] === "string") iterations.add(t.fields["System.IterationPath"]);
  }

  // 2) HU de esos sprints + las HU padre de sus Tasks.
  const ids = new Set<number>(myCount.keys());
  if (iterations.size) {
    const list = [...iterations].map(wiqlText).join(", ");
    for (const id of await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'User Story' AND [System.IterationPath] IN (${list})`)) {
      ids.add(id);
    }
  }
  if (!ids.size) return [];
  const details = await az.workItemsBatch([...ids], ["System.Title", "System.State", "System.IterationPath", "System.TeamProject", "System.CreatedBy", "System.WorkItemType"]);

  // 3) Solo HU abiertas (categoría del estado ≠ Completed/Removed), por proyecto. Si un proyecto no deja leer
  // sus estados, sus HU se listan sin ese filtro (la persona elige y el preview de la Task vuelve a verificarlo).
  const closed = new Map<string, Set<string>>();
  const projects = [...new Set(details.map((d) => String(d.fields["System.TeamProject"])))];
  const categories = await Promise.all(projects.map(statesOf));
  projects.forEach((p, i) => closed.set(p, new Set([...categories[i]].filter(([, c]) => /completed|removed/i.test(c)).map(([name]) => name))));
  return details
    .filter((d) => d.fields["System.WorkItemType"] === "User Story")
    .filter((d) => !closed.get(String(d.fields["System.TeamProject"]))?.has(String(d.fields["System.State"])))
    .map((d) => {
      const proyecto = String(d.fields["System.TeamProject"]);
      const creator = d.fields["System.CreatedBy"] as { displayName?: string } | string | undefined;
      return {
        id: d.id,
        titulo: String(d.fields["System.Title"]),
        estado: String(d.fields["System.State"]),
        sprint: sprintName(d.fields["System.IterationPath"]),
        proyecto,
        tusTasks: myCount.get(d.id) ?? 0,
        creadaPor: typeof creator === "string" ? creator : creator?.displayName ?? "",
        url: az.editUrl(proyecto, d.id),
      };
    })
    .sort((a, b) => b.tusTasks - a.tusTasks || b.id - a.id)
    .slice(0, 30);
}

