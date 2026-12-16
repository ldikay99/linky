/**
 * Lo que el onboarding puede saber sin preguntarlo, leído con el token de Azure de la persona: quién es, en qué proyecto
 * trabaja, en qué HU, qué etiqueta llevan sus Tasks (la de su líder) y de qué trata su trabajo. Son propuestas: la persona
 * las confirma o las cambia antes de guardarlas. Solo lectura.
 */
import { parseHuTitle } from "../azure/ceco.js";
import { createAzureReader, type AzureCredentials } from "../azure/http.js";
import { htmlToText } from "../azure/html.js";
import { utcYmdDaysAgo } from "../planning/dates.js";

export type AzureDeduction = {
  organizacion: string;
  nombre: string;
  correo?: string;
  /** Proyecto con más Tasks suyas; sin Tasks recientes, solo si hay uno. */
  proyecto?: string;
  /** Los demás proyectos que puede elegir, primero donde trabaja. */
  proyectos: Array<{ nombre: string; tusTasks: number }>;
  /** Etiqueta que llevan la mayoría de sus Tasks del proyecto. */
  etiqueta?: string;
  etiquetas: Array<{ nombre: string; tusTasks: number }>;
  /** HU donde tiene Tasks, de la más a la menos trabajada. */
  hus: Array<{ id: number; titulo: string; tusTasks: number }>;
  /** De qué trata su trabajo, con las palabras de Azure: la descripción del proyecto o sus HU. */
  contexto?: string;
};

const DAYS = 90;
const MAX_TASKS = 400;
/** Una etiqueta se propone si la lleva al menos esta parte de sus Tasks. */
const COMMON_TAG = 0.5;
const CONTEXT_CHARS = 600;

const count = <T,>(list: T[]) => {
  const n = new Map<T, number>();
  for (const x of list) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
};
/** Nombre de la HU sin su código ni el sprint del final: la misma HU clonada en varios sprints cuenta una vez. */
const readable = (title: string) => (parseHuTitle(title)?.resto ?? title).replace(/_+/g, " ").replace(/[\s-]+(S|Sprint)[\s_-]?\d+\s*$/i, "").replace(/\s+/g, " ").trim();
const topics = (titles: string[]) => titles.map(readable).filter((t, i, all) => t && all.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i);

export async function deduceFromAzure(input: { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch }): Promise<AzureDeduction> {
  const az = createAzureReader(input);
  const [me, ids, projects] = await Promise.all([
    az.connectionData().then((d) => d.authenticatedUser),
    az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.AssignedTo] = @Me AND [System.ChangedDate] >= '${utcYmdDaysAgo(DAYS)}' ORDER BY [System.ChangedDate] DESC`, MAX_TASKS),
    az.get<{ value: Array<{ name: string; description?: string }> }>("/_apis/projects?$top=300&api-version=7.1").then((r) => r.value, () => []),
  ]);
  const parts = Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
  const tasks = (await Promise.all(parts.map((p) => az.workItemsBatch(p, ["System.TeamProject", "System.Tags", "System.Parent"])))).flat();

  const byProject = count(tasks.map((t) => String(t.fields["System.TeamProject"])));
  const worked = new Set(byProject.map(([n]) => n));
  const proyecto = byProject[0]?.[0] ?? (projects.length === 1 ? projects[0].name : undefined);
  const own = tasks.filter((t) => t.fields["System.TeamProject"] === proyecto);
  const tags = count(own.flatMap((t) => String(t.fields["System.Tags"] ?? "").split(";").map((x) => x.trim()).filter(Boolean)));
  const parents = count(own.map((t) => Number(t.fields["System.Parent"])).filter((n) => n > 0)).slice(0, 8);
  const titles = parents.length ? await az.workItemsBatch(parents.map(([id]) => id), ["System.Title"]) : [];
  const hus = parents.flatMap(([id, n]) => {
    const t = titles.find((x) => x.id === id);
    return t ? [{ id, titulo: String(t.fields["System.Title"]), tusTasks: n }] : [];
  });
  const description = htmlToText(projects.find((p) => p.name === proyecto)?.description ?? "").replace(/\s+/g, " ").trim();
  const contexto = description.length >= 30 ? description : hus.length ? `Trabaja en: ${topics(hus.map((h) => h.titulo)).slice(0, 5).join("; ")}.` : "";
  return {
    organizacion: az.organizationUrl,
    nombre: me.providerDisplayName ?? "",
    ...(me.properties?.Account?.$value?.includes("@") ? { correo: me.properties.Account.$value } : {}),
    ...(proyecto ? { proyecto } : {}),
    proyectos: [...byProject.map(([nombre, tusTasks]) => ({ nombre, tusTasks })), ...projects.filter((p) => !worked.has(p.name)).map((p) => ({ nombre: p.name, tusTasks: 0 })).sort((a, b) => a.nombre.localeCompare(b.nombre))],
    ...(tags[0] && tags[0][1] >= own.length * COMMON_TAG ? { etiqueta: tags[0][0] } : {}),
    etiquetas: tags.slice(0, 12).map(([nombre, tusTasks]) => ({ nombre, tusTasks })),
    hus,
    ...(contexto ? { contexto: contexto.slice(0, CONTEXT_CHARS) } : {}),
  };
}
