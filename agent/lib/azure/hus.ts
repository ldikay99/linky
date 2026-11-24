/**
 * HU (User Stories) donde la persona puede colgar sus Tasks: las abiertas de los sprints donde trabajó
 * últimamente, con cuántas Tasks suyas tienen. Para quien no crea HU (las crea el scrum/líder), esto es
 * la lista de padres válidos; Linky nunca crea una HU por su cuenta.
 */
import { utcYmdDaysAgo } from "../planning/dates.js";
import { createAzureReader, type AzureCredentials } from "./http.js";

export type HuCandidate = { id: number; titulo: string; estado: string; sprint: string; proyecto: string; tusTasks: number; creadaPor: string; url: string };

const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const sprintName = (iterationPath: unknown) => String(iterationPath).split("\\").pop() ?? "";

export async function candidateParentHus(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  sinceDays?: number;
  fetchImpl?: typeof fetch;
}): Promise<HuCandidate[]> {
  const az = createAzureReader(input);
  const since = utcYmdDaysAgo(input.sinceDays ?? 45);

  // 1) Tasks recientes de la persona → sus HU padre e iteraciones (sprints).
  const mine = await az.wiqlIds(
    "SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' " +
      `AND ([System.AssignedTo] = @Me OR [System.CreatedBy] = @Me) AND [System.ChangedDate] >= '${since}'`,
  );
  if (!mine.length) return [];
  const tasks = await az.workItemsBatch(mine, ["System.Parent", "System.IterationPath"]);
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
  for (const p of new Set(details.map((d) => String(d.fields["System.TeamProject"])))) {
    const categories = await az.stateCategories(p, "User Story").catch(() => new Map<string, string>());
    closed.set(p, new Set([...categories].filter(([, c]) => /completed|removed/i.test(c)).map(([name]) => name)));
  }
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

/** "HU_080_ID_005_REFACTORIZACION…" → { codigo: "005", tipo: "ID", resto } */
export function parseHuTitle(title: string): { numero: string; tipo: string; codigo: string; resto: string } | undefined {
  const m = /^HU[_-]([\d.]+)_([A-Z]{2})_(\d{3})_(.*)$/.exec(title.trim());
  return m ? { numero: m[1], tipo: m[2], codigo: m[3], resto: m[4] } : undefined;
}

/**
 * Código de proyecto (CECO) usado en HU anteriores del mismo tema. Se valida ANTES de proponer una HU:
 * el código depende del proyecto y de la cuenta de la persona; nunca se asume.
 */
export async function projectCodesForTopic(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  topic: string;
  fetchImpl?: typeof fetch;
}): Promise<Array<{ codigo: string; hus: Array<{ id: number; titulo: string; sprint: string; estado: string }> }>> {
  const words = input.topic.split(/\s+/).filter((w) => w.length >= 3).slice(0, 4);
  if (!words.length) throw new Error("--topic necesita al menos una palabra de 3 letras (p. ej. PQRD).");
  const az = createAzureReader(input);
  const cond = words.map((w) => `[System.Title] CONTAINS ${wiqlText(w)}`).join(" AND ");
  const ids = await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'User Story' AND ${cond} ORDER BY [System.CreatedDate] DESC`);
  const items = await az.workItemsBatch(ids, ["System.Title", "System.IterationPath", "System.State"]);
  const by = new Map<string, Array<{ id: number; titulo: string; sprint: string; estado: string }>>();
  for (const w of items) {
    const titulo = String(w.fields["System.Title"]);
    const p = parseHuTitle(titulo);
    if (!p) continue;
    by.set(p.codigo, [...(by.get(p.codigo) ?? []), { id: w.id, titulo, sprint: sprintName(w.fields["System.IterationPath"]), estado: String(w.fields["System.State"]) }]);
  }
  return [...by.entries()].map(([codigo, hus]) => ({ codigo, hus })).sort((a, b) => b.hus.length - a.hus.length);
}
