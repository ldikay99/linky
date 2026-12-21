/**
 * Quién etiqueta a un líder en Azure: los work items que llevan su etiqueta (System.Tags), agrupados por la persona
 * asignada, y quién de su equipo no tiene ninguno. Solo lectura.
 *
 * Es una lectura: cualquier etiqueta que se pida, en lo que el token puede leer. Sin pedir una, la del rol (LINKY_ACCESS,
 * ver scope.ts): un líder, la suya; admin y owner, las de todos los líderes. Un usuario no tiene equipo que revisar.
 */
import { LinkyError } from "../cli/output.js";
import { createAzureReader, type AzureCredentials } from "./http.js";
import { nameTags } from "./explore.js";
import { assigneeOf, seesEveryone, tagForNames, type Identity, type WriteScope } from "./scope.js";

export type TaggedItem = { id: number; tipo: string; titulo: string; estado: string; sprint: string; url: string };
export type TaggedPerson = { nombre: string; correo?: string; hu: number; tasks: number; items: TaggedItem[] };
export type TeamTag = { etiqueta: string; personas: TaggedPerson[]; /** Correos de su equipo sin ningún item con la etiqueta. */ sinEtiquetar: string[]; recortado: boolean };

/** Cambios más recientes que se miran por etiqueta (incluye lo cerrado, que se filtra después). */
const TOP = 1000, BATCH = 200;
const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Etiquetas que puede consultar, según su rol. */
export function tagsToRead(scope: WriteScope | null, asked?: string, me?: Identity | null): string[] {
  const tag = asked?.trim();
  if (scope?.role === "usuario") throw new LinkyError("Ver quién etiqueta a un líder es de los roles líder y admin.");
  if (tag?.includes(";")) throw new LinkyError("Una etiqueta no lleva «;»: consulta una a la vez.");
  if (tag) return [tag];
  if (scope && !seesEveryone(scope)) {
    const own = scope.teamTag ?? tagForNames(scope.leaderTags, [me?.displayName, me?.uniqueName]);
    if (own) return [own];
    // Sin etiqueta puesta: las que forma su nombre (basta su token).
    const byName = nameTags(me?.displayName);
    if (byName.length) return byName;
    throw new LinkyError("No sé tu etiqueta de líder: indica la etiqueta que quieres ver.");
  }
  const all = [...(scope?.teamTag ? [scope.teamTag] : []), ...(scope?.tags ?? [])];
  const unique = all.filter((t, i) => all.findIndex((x) => same(x, t)) === i);
  if (!unique.length) throw new LinkyError("Indica la etiqueta con --tag (la que el equipo pone en sus HU y Tasks).");
  return unique;
}

export async function whoTags(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  tags: string[];
  /** Correos del equipo, para decir quién no etiqueta. */
  team?: string[];
  /** También lo cerrado. */
  all?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<TeamTag[]> {
  const az = createAzureReader(input);
  const closed = new Map<string, Promise<Set<string>>>();
  /** Estados de cierre de un tipo; si el proyecto no deja leerlos, no se filtra. */
  const closedOf = (project: string, type: string) => {
    const key = `${project}\n${type}`;
    const known = closed.get(key);
    if (known) return known;
    const p = az.stateCategories(project, type).then(
      (m) => new Set([...m].filter(([, c]) => /completed|removed/i.test(c)).map(([n]) => n)),
      () => new Set<string>(),
    );
    closed.set(key, p);
    return p;
  };
  const out: TeamTag[] = [];
  for (const etiqueta of input.tags) {
    const ids = await az.wiqlIds(
      `SELECT [System.Id] FROM WorkItems WHERE [System.Tags] CONTAINS ${wiqlText(etiqueta)} AND [System.WorkItemType] IN ('User Story', 'Task') ORDER BY [System.ChangedDate] DESC`,
      TOP,
    );
    const fields = ["System.Title", "System.State", "System.WorkItemType", "System.IterationPath", "System.TeamProject", "System.AssignedTo", "System.Tags"];
    const parts = Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, i) => ids.slice(i * BATCH, (i + 1) * BATCH));
    const rows = (await Promise.all(parts.map((p) => az.workItemsBatch(p, fields)))).flat();
    const people = new Map<string, TaggedPerson>();
    for (const r of rows) {
      // CONTAINS también trae etiquetas que solo la incluyen: cuenta la etiqueta completa.
      if (!String(r.fields["System.Tags"] ?? "").split(";").some((t) => same(t, etiqueta))) continue;
      const project = String(r.fields["System.TeamProject"]);
      const tipo = String(r.fields["System.WorkItemType"]);
      const estado = String(r.fields["System.State"]);
      if (!input.all && (await closedOf(project, tipo)).has(estado)) continue;
      const who = assigneeOf(r.fields["System.AssignedTo"]);
      const key = (who?.uniqueName ?? who?.displayName ?? "").toLowerCase();
      const p = people.get(key) ?? { nombre: who?.displayName ?? who?.uniqueName ?? "Sin asignar", ...(who?.uniqueName ? { correo: who.uniqueName } : {}), hu: 0, tasks: 0, items: [] };
      people.set(key, p);
      if (tipo === "Task") p.tasks++;
      else p.hu++;
      p.items.push({ id: r.id, tipo, titulo: String(r.fields["System.Title"]), estado, sprint: String(r.fields["System.IterationPath"] ?? "").split("\\").pop() ?? "", url: az.editUrl(project, r.id) });
    }
    out.push({
      etiqueta,
      personas: [...people.values()].sort((a, b) => b.hu + b.tasks - (a.hu + a.tasks) || a.nombre.localeCompare(b.nombre)),
      sinEtiquetar: (input.team ?? []).filter((e) => !people.has(e.toLowerCase())),
      recortado: ids.length >= TOP,
    });
  }
  return out;
}
