/**
 * Centro de costo (CECO) de las HU leído de Azure: análisis para proponer el código de una HU nueva y regla del área
 * «HU con código mal formado o CECO que no corresponde». Solo lectura. La lógica de títulos está en ceco.ts.
 */
import { areaCecoFromProject, checkHuTitle, proposeCeco, type CecoProposal } from "./ceco.js";
import { candidateParentHus } from "./hus.js";
import { createAzureReader, type AzureCredentials } from "./http.js";

const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;

export type HuRow = { id: number; titulo: string; sprint: string; estado: string; proyecto: string };

/** HU del proyecto cuyo título empieza con HU_ (hasta 200, las más recientes primero). */
async function projectHus(az: ReturnType<typeof createAzureReader>, project: string | undefined): Promise<HuRow[]> {
  const ids = await az.wiqlIds(
    "SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'User Story' AND [System.Title] CONTAINS 'HU_'" +
      `${project ? ` AND [System.TeamProject] = ${wiqlText(project)}` : ""} ORDER BY [System.CreatedDate] DESC`,
  );
  const items = await az.workItemsBatch(ids, ["System.Title", "System.IterationPath", "System.State", "System.TeamProject"]);
  return items
    .map((w) => ({
      id: w.id,
      titulo: String(w.fields["System.Title"] ?? ""),
      sprint: String(w.fields["System.IterationPath"] ?? "").split("\\").pop() ?? "",
      estado: String(w.fields["System.State"] ?? ""),
      proyecto: String(w.fields["System.TeamProject"] ?? ""),
    }))
    .filter((h) => /^HU[_-]/i.test(h.titulo));
}

/** Código → cuántas HU bien formadas lo usan (las de código repetido no cuentan como referencia). */
function validCodeCounts(hus: HuRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const h of hus) {
    const c = checkHuTitle(h.titulo);
    if (c.formato && !c.problemas.some((p) => /Dos códigos/.test(p)) && c.codigo) counts.set(c.codigo, (counts.get(c.codigo) ?? 0) + 1);
  }
  return counts;
}

/** CECO que aparecen en otras HU (sin contar la propia). */
function knownFor(counts: Map<string, number>, h: HuRow): string[] {
  const own = checkHuTitle(h.titulo);
  const ownValid = own.formato && !own.problemas.some((p) => /Dos códigos/.test(p)) ? own.codigo : undefined;
  return [...counts].filter(([c, n]) => n - (c === ownValid ? 1 : 0) > 0).map(([c]) => c);
}

export type CecoReport = {
  proyecto?: string;
  codigoArea?: string;
  propuesta: CecoProposal;
  codigos: Array<{ codigo: string; hus: Array<{ id: number; titulo: string; sprint: string; estado: string }> }>;
  malformadas: Array<{ id: number; titulo: string; problemas: string[]; tituloCorregido?: string }>;
  avisos: string[];
};

/**
 * Código de proyecto (CECO) para una HU del tema. Se valida ANTES de proponer una HU: las HU previas malformadas
 * no cuentan; el trabajo interno del área usa el código del proyecto de Azure y el de cliente, el de sus HU previas.
 */
export async function projectCodesForTopic(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  topic: string;
  /** Proyecto de Azure del equipo (p. ej. «242 - INGENIERIA DE DATOS»). */
  project?: string;
  /** Producto propio del área (Linky, Vera…): no es de ningún cliente. */
  interno?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<CecoReport> {
  const words = input.topic.split(/\s+/).filter((w) => w.length >= 3).slice(0, 4);
  if (!words.length) throw new Error("--topic necesita al menos una palabra de 3 letras (p. ej. PQRD).");
  const az = createAzureReader(input);
  const hus = await projectHus(az, input.project);
  // El tema también se busca por texto, por si la HU quedó fuera de las 200 más recientes.
  const cond = words.map((w) => `[System.Title] CONTAINS ${wiqlText(w)}`).join(" AND ");
  const byTopic = await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'User Story' AND ${cond} ORDER BY [System.CreatedDate] DESC`);
  const extra = byTopic.filter((id) => !hus.some((h) => h.id === id));
  const more = await az.workItemsBatch(extra, ["System.Title", "System.IterationPath", "System.State", "System.TeamProject"]);
  const topicRows: HuRow[] = [
    ...hus.filter((h) => words.every((w) => h.titulo.toLowerCase().includes(w.toLowerCase()))),
    ...more.map((w) => ({ id: w.id, titulo: String(w.fields["System.Title"] ?? ""), sprint: String(w.fields["System.IterationPath"] ?? "").split("\\").pop() ?? "", estado: String(w.fields["System.State"] ?? ""), proyecto: String(w.fields["System.TeamProject"] ?? "") })),
  ];
  const project = input.project ?? topicRows[0]?.proyecto;
  const area = areaCecoFromProject(project);
  const counts = validCodeCounts(hus);

  const by = new Map<string, CecoReport["codigos"][number]["hus"]>();
  const previas: Array<{ codigo: string; id: number }> = [];
  const malformadas: CecoReport["malformadas"] = [];
  for (const h of topicRows) {
    const c = checkHuTitle(h.titulo, { area, conocidos: knownFor(counts, h) });
    const dup = c.problemas.some((p) => /Dos códigos|formato/.test(p));
    if (dup || !c.codigo) {
      malformadas.push({ id: h.id, titulo: h.titulo, problemas: c.problemas, tituloCorregido: c.corregido });
      continue;
    }
    if (c.problemas.length) malformadas.push({ id: h.id, titulo: h.titulo, problemas: c.problemas, tituloCorregido: c.corregido });
    previas.push({ codigo: c.codigo, id: h.id });
    by.set(c.codigo, [...(by.get(c.codigo) ?? []), { id: h.id, titulo: h.titulo, sprint: h.sprint, estado: h.estado }]);
  }

  const propuesta = proposeCeco({ area, interno: input.interno, previas });
  const avisos: string[] = [];
  if (malformadas.length) {
    avisos.push(
      `HU previas del tema con código mal formado o dudoso (no se usan como referencia): ${malformadas
        .map((m) => `#${m.id} «${m.titulo}»${m.tituloCorregido ? ` → ${m.tituloCorregido}` : ""}`)
        .join("; ")}.`,
    );
  }
  const distintos = [...by.keys()].filter((c) => area && c !== area);
  if (area && distintos.length && !input.interno) avisos.push(`Las HU previas del tema traen CECO ${distintos.join(", ")}, distinto al del área (${area}): vale solo si la HU es para ese cliente.`);
  if (!area) avisos.push("El proyecto de Azure no empieza con un código numérico: el CECO del área no se puede deducir; preguntarlo.");
  return {
    proyecto: project,
    codigoArea: area,
    propuesta,
    codigos: [...by.entries()].map(([codigo, h]) => ({ codigo, hus: h })).sort((a, b) => b.hus.length - a.hus.length),
    malformadas,
    avisos,
  };
}

export type HuCecoFinding = {
  codigo: "CECO";
  nivel: "media";
  mensaje: string;
  hus: Array<{ id: number; titulo: string; problemas: string[]; tituloCorregido?: string }>;
  arreglo: string;
};

/**
 * Regla del área: HU de la persona (abiertas en sus sprints) con código mal formado o CECO que no corresponde.
 * Solo lectura; Linky no edita HU por su cuenta.
 */
export async function checkHuCeco(input: { organizationUrl: string; auth: AzureCredentials; project?: string; fetchImpl?: typeof fetch }): Promise<HuCecoFinding[]> {
  const az = createAzureReader(input);
  // Las HU de cada proyecto se leen apenas se sabe en qué proyectos trabaja, a la vez que se buscan sus HU.
  const read = new Map<string, Promise<HuRow[]>>();
  const husOf = (p: string) => {
    const known = read.get(p) ?? read.set(p, projectHus(az, p)).get(p)!;
    known.catch(() => undefined);
    return known;
  };
  const onProjects = (list: string[]) => list.filter((p) => !input.project || p === input.project).forEach(husOf);
  const mine = (await candidateParentHus({ ...input, onProjects })).filter((h) => h.tusTasks > 0 && /^HU[_-]/i.test(h.titulo));
  if (!mine.length) return [];
  const projects = [...new Set(mine.map((h) => h.proyecto))].filter((p) => !input.project || p === input.project);
  const everyProject = await Promise.all(projects.map(husOf));
  const out: HuCecoFinding[] = [];
  for (const [i, p] of projects.entries()) {
    const all = everyProject[i];
    const counts = validCodeCounts(all);
    const area = areaCecoFromProject(p);
    const bad = mine
      .filter((h) => h.proyecto === p)
      .map((h) => ({ h, c: checkHuTitle(h.titulo, { area, conocidos: knownFor(counts, { id: h.id, titulo: h.titulo, sprint: h.sprint, estado: h.estado, proyecto: h.proyecto }) }) }))
      .filter(({ c }) => c.problemas.length);
    if (!bad.length) continue;
    out.push({
      codigo: "CECO",
      nivel: "media",
      mensaje: `HU con código mal formado o centro de costo que no corresponde (${p}): ${bad.map(({ h, c }) => `#${h.id} «${h.titulo}» — ${c.problemas.join(" ")}`).join(" | ")}`,
      hus: bad.map(({ h, c }) => ({ id: h.id, titulo: h.titulo, problemas: c.problemas, tituloCorregido: c.corregido })),
      arreglo:
        "Confirma el CECO con la persona (npm run linky -- azure ceco --topic \"<tema>\" [--internal] explica de dónde sale cada código) y corrige el título de la HU: si su política permite refinar HU, con vista previa y aprobación; si no, pídeselo al responsable con el título propuesto.",
    });
  }
  return out;
}
