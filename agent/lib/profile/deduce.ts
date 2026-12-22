/**
 * Lo que Linky sabe de la persona sin preguntárselo, leído con su token de Azure: quién es, en qué proyecto trabaja, en
 * qué HU, qué etiqueta llevan sus Tasks y de qué trata su trabajo. Lo que Azure no dice queda sin valor. Solo lectura;
 * quien lo guarda es auto.ts.
 */
import { parseHuTitle } from "../azure/ceco.js";
import { createAzureReader, type AzureCredentials } from "../azure/http.js";
import { htmlToText } from "../azure/html.js";
import { HU_TYPE, assigneeOf, samePerson, type Identity } from "../azure/scope.js";
import { utcYmdDaysAgo } from "../planning/dates.js";
import type { AzureIdentity } from "../types.js";

export type AzureDeduction = {
  organizacion: string;
  nombre: string;
  /** Quién es, según el token. */
  identidad?: AzureIdentity;
  /** Proyecto de su actividad más reciente (lo último que cambió, creó o tiene asignado); sin actividad, solo si hay uno. */
  proyecto?: string;
  /** Los proyectos que puede elegir, primero donde trabaja. */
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
/** Con una sola Task no se sabe si su etiqueta es la de siempre. */
const MIN_TAGGED = 2;
/** Items recientes que se miran para saber en qué proyecto está. */
const RECENT = 50;
const CONTEXT_CHARS = 600;

const count = <T,>(list: T[]) => {
  const n = new Map<T, number>();
  for (const x of list) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
};
/** Nombre de la HU sin su código ni el sprint del final: la misma HU clonada en varios sprints cuenta una vez. */
const readable = (title: string) => (parseHuTitle(title)?.resto ?? title).replace(/_+/g, " ").replace(/[\s-]+(S|Sprint)[\s_-]?\d+\s*$/i, "").replace(/\s+/g, " ").trim();
const topics = (titles: string[]) => titles.map(readable).filter((t, i, all) => t && all.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i);

/** `project`: el que la persona ya tiene; lo demás (etiqueta, HU, contexto) se lee de él. */
export async function deduceFromAzure(input: { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch; project?: string; timeoutMs?: number }): Promise<AzureDeduction> {
  const az = createAzureReader(input);
  const [me, recentIds, ids, projects] = await Promise.all([
    az.connectionData().then((d) => d.authenticatedUser),
    az.wiqlIds("SELECT [System.Id] FROM WorkItems WHERE ([System.AssignedTo] = @Me OR [System.ChangedBy] = @Me OR [System.CreatedBy] = @Me) ORDER BY [System.ChangedDate] DESC", RECENT),
    az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.AssignedTo] = @Me AND [System.ChangedDate] >= '${utcYmdDaysAgo(DAYS)}' ORDER BY [System.ChangedDate] DESC`, MAX_TASKS),
    az.get<{ value: Array<{ name: string; description?: string }> }>("/_apis/projects?$top=300&api-version=7.1").then((r) => r.value, () => []),
  ]);
  const parts = Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
  const [tasks, recent] = await Promise.all([
    Promise.all(parts.map((p) => az.workItemsBatch(p, ["System.TeamProject", "System.Tags", "System.Parent"]))).then((r) => r.flat()),
    recentIds.length ? az.workItemsBatch(recentIds, ["System.TeamProject", "System.WorkItemType", "System.Title", "System.ChangedBy"]) : [],
  ]);
  recent.sort((a, b) => recentIds.indexOf(a.id) - recentIds.indexOf(b.id));

  const byProject = count(tasks.map((t) => String(t.fields["System.TeamProject"])));
  const worked = new Set(byProject.map(([n]) => n));
  // Lo último que cambió ella misma; si no, lo último suyo que cambió otra persona.
  const self: Identity = { id: me.id, uniqueName: me.properties?.Account?.$value, displayName: me.providerDisplayName };
  const last = recent.find((i) => samePerson(assigneeOf(i.fields["System.ChangedBy"]), self)) ?? recent[0];
  const proyecto = input.project ?? (last ? String(last.fields["System.TeamProject"]) : (byProject[0]?.[0] ?? (projects.length === 1 ? projects[0].name : undefined)));
  const own = tasks.filter((t) => t.fields["System.TeamProject"] === proyecto);
  const tags = count(own.flatMap((t) => String(t.fields["System.Tags"] ?? "").split(";").map((x) => x.trim()).filter(Boolean)));
  const parents = count(own.map((t) => Number(t.fields["System.Parent"])).filter((n) => n > 0)).slice(0, 8);
  const titles = parents.length ? await az.workItemsBatch(parents.map(([id]) => id), ["System.Title"]) : [];
  const parentHus = parents.flatMap(([id, n]) => {
    const t = titles.find((x) => x.id === id);
    return t ? [{ id, titulo: String(t.fields["System.Title"]), tusTasks: n }] : [];
  });
  // Quien no tiene Tasks propias (un líder): las HU que mueve.
  const hus = parentHus.length ? parentHus : recent.filter((i) => i.fields["System.TeamProject"] === proyecto && HU_TYPE.test(String(i.fields["System.WorkItemType"]))).slice(0, 8).map((i) => ({ id: i.id, titulo: String(i.fields["System.Title"]), tusTasks: 0 }));
  const description = htmlToText(projects.find((p) => p.name === proyecto)?.description ?? "").replace(/\s+/g, " ").trim();
  const contexto = description.length >= 30 ? description : hus.length ? `Trabaja en: ${topics(hus.map((h) => h.titulo)).slice(0, 5).join("; ")}.` : "";
  return {
    organizacion: az.organizationUrl,
    nombre: me.providerDisplayName ?? "",
    ...(me.id ? { identidad: { id: me.id, displayName: me.providerDisplayName ?? "", ...(me.properties?.Account?.$value ? { uniqueName: me.properties.Account.$value } : {}) } } : {}),
    ...(proyecto ? { proyecto } : {}),
    proyectos: [...byProject.map(([nombre, tusTasks]) => ({ nombre, tusTasks })), ...projects.filter((p) => !worked.has(p.name)).map((p) => ({ nombre: p.name, tusTasks: 0 })).sort((a, b) => a.nombre.localeCompare(b.nombre))],
    ...(tags[0] && tags[0][1] >= Math.max(MIN_TAGGED, own.length * COMMON_TAG) ? { etiqueta: tags[0][0] } : {}),
    etiquetas: tags.slice(0, 12).map(([nombre, tusTasks]) => ({ nombre, tusTasks })),
    hus,
    ...(contexto ? { contexto: contexto.slice(0, CONTEXT_CHARS) } : {}),
  };
}
