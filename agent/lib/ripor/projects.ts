/**
 * Proyectos de Ripor de la persona: puede estar en varios, cada uno con su dedicación, y repartir el día entre ellos. Los
 * IDs salen de la lista que Ripor le muestra o de sus reportes, nunca de ejemplos.
 */
import type { RiporCatalog, RiporHttpReport } from "./http/reports.js";
import type { RiporAreaProject, RiporProfile } from "./types.js";

export type RiporProjectReader = { catalog(): Promise<Pick<RiporCatalog, "areaProjects">>; reportsForDate(dateYmd: string): Promise<RiporHttpReport[]> };
type Listed = RiporCatalog["areaProjects"][number];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const hasIds = (p: Listed) => p.projectId !== undefined && p.analyticAccountId !== undefined && Boolean(p.code);
const areaProject = (p: Listed): RiporAreaProject => ({ label: p.label, projectId: p.projectId, analyticAccountId: p.analyticAccountId, code: p.code, verifiedFromUi: true });

/** El mismo proyecto puede venir partido (la cuenta por un lado y el proyecto por otro): se junta en uno. */
export function mergeProjects<T extends Listed>(list: T[]): T[] {
  const out: T[] = [];
  for (const p of list) {
    const same = out.find((x) => plain(x.label) === plain(p.label) || (p.analyticAccountId !== undefined && x.analyticAccountId === p.analyticAccountId));
    if (!same) out.push({ ...p });
    else for (const [k, v] of Object.entries(p)) if (v !== undefined && same[k as keyof T] === undefined) same[k as keyof T] = v as T[keyof T];
  }
  return out;
}

/** El proyecto de un reporte ya hecho, con sus IDs. */
export function projectOfReport(r: RiporHttpReport): RiporAreaProject | undefined {
  return r.projectName ? areaProject({ label: r.projectName, projectId: r.projectId, analyticAccountId: r.analyticAccountId, code: r.code }) : undefined;
}

/** Los que tiene asignados ese día, con su dedicación. */
export const assignedOn = (list: Listed[], dateYmd: string): Listed[] => list.filter((p) => p.dedication !== undefined && (!p.from || p.from <= dateYmd) && (!p.to || p.to >= dateYmd));

/** Los que calzan con lo que dijo la persona: el nombre, el código, el número («005») o parte del nombre («SGDEA»). */
export function matchProjects<T extends { label: string; code?: string }>(options: T[], asked: string): T[] {
  const q = plain(asked);
  if (!q) return [];
  const exact = options.filter((p) => plain(p.label) === q || (p.code && plain(p.code) === q));
  if (exact.length) return exact;
  const words = q.split(" ");
  const has = (p: T, w: string) => plain(p.label).split(" ").some((x) => (/^\d+$/.test(w) ? x === w : x.startsWith(w)));
  const all = options.filter((p) => words.every((w) => has(p, w)));
  if (all.length) return all;
  // «005 - CORE»: lo demás puede ser como lo llama su equipo; el número es el del proyecto.
  const numbers = words.filter((w) => /^\d{2,}$/.test(w));
  return numbers.length ? options.filter((p) => numbers.every((w) => has(p, w))) : [];
}

/** El proyecto que pidió la persona, con sus IDs, o qué opciones hay. `recentDays`: dónde buscarlo si Ripor ya no lo lista. */
export async function resolveProject(asked: string, profile: RiporProfile, reader: RiporProjectReader, dateYmd: string, recentDays: string[]): Promise<{ project: RiporAreaProject } | { error: string }> {
  const usual = profile.areaProject ? [profile.areaProject] : [];
  const listed = (await reader.catalog()).areaProjects;
  const all = mergeProjects<Listed>([...listed, ...usual]);
  const pick = (options: Listed[]) => {
    const found = matchProjects(options, asked);
    if (found.length <= 1) return found;
    // Varios calzan: manda el que tiene asignado ese día.
    const now = assignedOn(found, dateYmd);
    return now.length === 1 ? now : found;
  };
  let found = pick(all);
  if (found.length === 0 || (found.length === 1 && !hasIds(found[0]))) {
    for (let i = 0; i < recentDays.length && !(found.length === 1 && hasIds(found[0])); i += 7) {
      const week = (await Promise.all(recentDays.slice(i, i + 7).map((d) => reader.reportsForDate(d)))).flat().flatMap((r) => projectOfReport(r) ?? []);
      const seen = pick(mergeProjects<Listed>([...found, ...week]));
      if (seen.length === 1) found = seen;
    }
  }
  if (found.length === 1 && hasIds(found[0])) return { project: areaProject(found[0]) };
  const names = (l: Listed[]) => l.slice(0, 15).map((p) => `«${p.label}»`).join(", ") || "ninguno";
  if (found.length === 1) return { error: `Ripor muestra «${found[0].label}» sin sus datos para reportar. Los que sí se pueden usar: ${names(all.filter(hasIds))}.` };
  return { error: found.length ? `«${asked}» calza con varios proyectos de Ripor: ${names(found)}. ¿Cuál es?` : `Ripor no le muestra a la persona un proyecto «${asked}». Los suyos: ${names(all)}.` };
}
