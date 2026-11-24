/**
 * Mensajes de inicio y cierre de jornada a partir de Azure DevOps.
 * Los estados se clasifican por CATEGORÍA del proceso (Proposed/InProgress/Resolved/Completed),
 * no por nombre, para que sirva con cualquier proceso. El texto sale de plantillas que cada persona
 * ajusta a su área (`chat template`).
 */
import { readDayActivity, type DayActivityReport } from "../azure/activity.js";
import { createAzureReader, type AzureCredentials, type AzureReader } from "../azure/http.js";
import { utcYmdDaysAgo } from "../planning/dates.js";

export type ChatTemplates = { inicio: string; cierre: string; item: string; vacio: string };

export const DEFAULT_CHAT_TEMPLATES: ChatTemplates = {
  inicio: "Buenos días 👋 Hoy ({fecha}) trabajaré en:\n{tareas}",
  cierre: "Cierre {fecha} ✅\nEntregado:\n{entregadas}\nEn curso:\n{en_curso}",
  item: "• #{id} {titulo}",
  vacio: "—",
};

export type TaskLine = { id: number; title: string; state: string; category: string; project: string; url: string; stateChangedAt?: string };

/**
 * Categoría de cada estado de Task por proyecto. Un proyecto cuyos estados no se pueden leer queda sin categorías:
 * sus Tasks no se listan (el mensaje no afirma estados que no se verificaron).
 */
async function taskStateCategories(az: AzureReader, projects: string[]): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  for (const project of projects) out.set(project, await az.stateCategories(project, "Task").catch(() => new Map<string, string>()));
  return out;
}

/** Tasks asignadas a la persona que siguen abiertas (Proposed / InProgress), recientes. */
export async function myOpenTasks(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  sinceDays?: number;
  fetchImpl?: typeof fetch;
}): Promise<TaskLine[]> {
  const az = createAzureReader(input);
  const since = utcYmdDaysAgo(input.sinceDays ?? 45);
  const ids = await az.wiqlIds(
    "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.WorkItemType] = 'Task' " +
      `AND [System.ChangedDate] >= '${since}' ORDER BY [System.ChangedDate] DESC`,
  );
  const batch = await az.workItemsBatch(ids, ["System.Title", "System.State", "System.TeamProject", "Microsoft.VSTS.Common.StateChangeDate"]);
  const cats = await taskStateCategories(az, [...new Set(batch.map((w) => String(w.fields["System.TeamProject"])))]);
  const lines = batch.map((w) => {
    const project = String(w.fields["System.TeamProject"]);
    const state = String(w.fields["System.State"]);
    const changedAt = w.fields["Microsoft.VSTS.Common.StateChangeDate"];
    return {
      id: w.id,
      title: String(w.fields["System.Title"]),
      state,
      category: cats.get(project)?.get(state) ?? "",
      project,
      url: az.editUrl(project, w.id),
      stateChangedAt: typeof changedAt === "string" ? changedAt : undefined,
    };
  });
  // En curso primero, luego planeación.
  return [...lines.filter((l) => l.category === "InProgress"), ...lines.filter((l) => l.category === "Proposed")];
}

/** Lo entregado/cerrado hoy por la persona (cambio de estado propio hoy a Resolved/Completed). */
export async function deliveredOn(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  dateYmd: string;
  /** Actividad ya leída (evita repetir las consultas). */
  day?: DayActivityReport;
  fetchImpl?: typeof fetch;
}): Promise<TaskLine[]> {
  const az = createAzureReader(input);
  const day = input.day ?? (await readDayActivity({ organizationUrl: az.organizationUrl, auth: input.auth, dateYmd: input.dateYmd, fetchImpl: input.fetchImpl }));
  const changed = day.items.filter((i) => i.type === "Task" && i.stateChanges.length);
  const cats = await taskStateCategories(az, [...new Set(changed.map((i) => i.project))]);
  return changed
    .map((i) => ({ id: i.id, title: i.title, state: i.state, category: cats.get(i.project)?.get(i.state) ?? "", project: i.project, url: i.url }))
    .filter((l) => l.category === "Resolved" || l.category === "Completed");
}


function fmtDate(dateYmd: string): string {
  const [, m, d] = dateYmd.split("-");
  return `${d}/${m}`;
}

type DayData = { dateYmd: string; tareas?: TaskLine[]; entregadas?: TaskLine[]; en_curso?: TaskLine[] };

function renderOnce(
  kind: "inicio" | "cierre",
  data: DayData,
  t: ChatTemplates,
  limits: { title: number; items: number },
): string {
  const cut = (s: string) => (s.length > limits.title ? s.slice(0, limits.title - 1).trimEnd() + "…" : s);
  const list = (items?: TaskLine[]) => {
    if (!items?.length) return t.vacio;
    const shown = items.slice(0, limits.items);
    const lines = shown.map((i) =>
      t.item.replace("{id}", String(i.id)).replace("{titulo}", cut(i.title)).replace("{estado}", i.state).replace("{url}", i.url),
    );
    if (items.length > shown.length) lines.push(`… y ${items.length - shown.length} más`);
    return lines.join("\n");
  };
  return (kind === "inicio" ? t.inicio : t.cierre)
    .replace("{fecha}", fmtDate(data.dateYmd))
    .replace("{tareas}", list(data.tareas))
    .replace("{entregadas}", list(data.entregadas))
    .replace("{en_curso}", list(data.en_curso))
    .trim();
}

/**
 * Renderiza con la plantilla de la persona. Si pasa de `maxChars`, acorta títulos y luego
 * agrupa ("… y N más"), conservando siempre el número de cada Task para rastrearla.
 */
export function renderDayMessage(
  kind: "inicio" | "cierre",
  data: DayData,
  templates: Partial<ChatTemplates> = {},
  maxChars = Number.POSITIVE_INFINITY,
): string {
  const t = { ...DEFAULT_CHAT_TEMPLATES, ...templates };
  let last = "";
  for (const items of [Infinity, 8, 5, 3, 1]) {
    for (const title of [Infinity, 60, 45, 30]) {
      last = renderOnce(kind, data, t, { title, items });
      if (last.length <= maxChars) return last;
    }
  }
  return last;
}
