/**
 * Sugerencia de reporte Ripor a partir de la actividad real en Azure (punto de partida para la IA):
 * descripción breve, evidencia (HU padre más frecuente) y horas sustentadas. Nunca inventa trabajo:
 * si Azure no sustenta la jornada, lo marca para preguntar.
 */
import type { DayActivityReport } from "../azure/activity.js";
import { createAzureReader, type AzureCredentials } from "../azure/http.js";
import { RIPOR_DESCRIPTION_MAX_CHARS, RIPOR_DESCRIPTION_MIN_CHARS } from "./policy.js";
import { stripDates } from "../planning/noDates.js";

export type RiporSuggestion = {
  notes: string;
  evidence?: { url: string; title: string; reason: string };
  sustainedHours: number;
  expectedHours: number;
  warnings: string[];
};

/** "Revisar X - FastReportCRM" → grupo "FastReportCRM", texto "revisar X". */
function splitSuffix(title: string): { group?: string; text: string } {
  const m = /^(.*?)\s+-\s+([^-]{2,40})$/.exec(title.trim());
  const text = (m ? m[1] : title).trim();
  return { group: m?.[2]?.trim(), text: text.charAt(0).toLowerCase() + text.slice(1) };
}

export function buildRiporNotes(activity: DayActivityReport, maxChars = RIPOR_DESCRIPTION_MAX_CHARS): string {
  // Prioridad: entregadas/creadas ese día, luego el resto tocado. Solo Tasks/Bugs (trabajo concreto).
  const items = activity.items
    .filter((i) => /task|tarea|bug/i.test(i.type))
    .sort((a, b) => Number(b.stateChanges.length > 0 || b.createdToday) - Number(a.stateChanges.length > 0 || a.createdToday));
  const groups = new Map<string, string[]>();
  for (const i of items) {
    const { group, text } = splitSuffix(stripDates(i.title));
    const key = group ?? i.project;
    groups.set(key, [...(groups.get(key) ?? []), text]);
  }
  const render = (perGroup: number) =>
    [...groups.entries()]
      .map(([g, texts]) => {
        const shown = texts.slice(0, perGroup);
        const more = texts.length - shown.length;
        return `${g}: ${shown.join("; ")}${more > 0 ? ` y ${more} tarea(s) más` : ""}.`;
      })
      .join(" ");
  for (const perGroup of [Infinity, 6, 4, 3, 2, 1]) {
    const text = render(perGroup);
    if (text.length <= maxChars) return text;
  }
  return render(1).slice(0, maxChars - 1).trimEnd() + "…";
}

/** HU padre más frecuente entre las Tasks del día (evidencia que cubre todo el trabajo). */
export async function parentEvidence(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  activity: DayActivityReport;
  fetchImpl?: typeof fetch;
}): Promise<RiporSuggestion["evidence"]> {
  const tasks = input.activity.items.filter((i) => /task|tarea|bug/i.test(i.type));
  if (!tasks.length) return undefined;
  const az = createAzureReader(input);
  const ids = tasks.map((t) => t.id).slice(0, 200).join(",");
  const parents = await az.get<{ value: Array<{ id: number; fields: Record<string, unknown> }> }>(`/_apis/wit/workitems?ids=${ids}&fields=System.Parent&api-version=7.1`);
  const counts = new Map<number, number>();
  for (const v of parents.value) {
    const p = Number(v.fields["System.Parent"]);
    if (Number.isInteger(p) && p > 0) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best) {
    const t = tasks[0];
    return { url: t.url, title: t.title, reason: "Task principal del día (sin HU padre)" };
  }
  const hu = await az.get<{ fields: Record<string, unknown> }>(`/_apis/wit/workitems/${best[0]}?fields=System.Title,System.TeamProject&api-version=7.1`);
  const project = String(hu.fields["System.TeamProject"]);
  return {
    url: az.editUrl(project, best[0]),
    title: String(hu.fields["System.Title"]),
    reason: `HU padre de ${best[1]} de ${tasks.length} tarea(s) del día`,
  };
}

/** Las Tasks del día con su HU, sus etiquetas y sus horas: de ahí sale a qué proyecto de Ripor va cada una. */
export async function dayTasks(input: { organizationUrl: string; auth: AzureCredentials; activity: DayActivityReport; fetchImpl?: typeof fetch }) {
  const tasks = input.activity.items.filter((i) => /task|tarea|bug/i.test(i.type)).slice(0, 60);
  if (!tasks.length) return [];
  const az = createAzureReader(input);
  const own = new Map((await az.workItemsBatch(tasks.map((t) => t.id), ["System.Id", "System.Parent", "System.Tags"])).map((w) => [w.id, w.fields]));
  const parents = [...new Set([...own.values()].map((f) => Number(f["System.Parent"])).filter((n) => n > 0))];
  const hus = new Map(parents.length ? (await az.workItemsBatch(parents, ["System.Id", "System.Title", "System.Tags"])).map((w) => [w.id, w.fields]) : []);
  return tasks.map((t) => {
    const f = own.get(t.id) ?? {};
    const hu = hus.get(Number(f["System.Parent"]));
    return { id: t.id, titulo: t.title, horas: t.completedWorkDelta, etiquetas: String(f["System.Tags"] ?? ""), ...(hu ? { hu: Number(f["System.Parent"]), tituloHu: String(hu["System.Title"] ?? ""), etiquetasHu: String(hu["System.Tags"] ?? "") } : {}), url: t.url };
  });
}

export type DayTask = Awaited<ReturnType<typeof dayTasks>>[number];

/** La Task con más horas que va en ese proyecto de Ripor: su número («416 - …») está en las etiquetas o en el título de su HU. */
export function taskForProject(label: string, tasks: DayTask[]): DayTask | undefined {
  const n = /^\s*0*(\d+)/.exec(label)?.[1];
  if (!n) return undefined;
  const has = new RegExp(`(?<!\\d)0*${n}(?!\\d)`);
  return tasks.filter((t) => has.test(`${t.etiquetas} ${"tituloHu" in t ? `${t.tituloHu} ${t.etiquetasHu}` : ""}`)).sort((x, y) => (y.horas ?? 0) - (x.horas ?? 0))[0];
}

export function suggestionWarnings(s: Omit<RiporSuggestion, "warnings">): string[] {
  const w: string[] = [];
  if (s.notes.length < RIPOR_DESCRIPTION_MIN_CHARS) w.push(`Descripción corta (${s.notes.length}); completar con la persona (mínimo ${RIPOR_DESCRIPTION_MIN_CHARS}).`);
  if (!s.evidence) w.push("Sin evidencia en Azure ese día: pedir un enlace a la persona.");
  if (s.sustainedHours < s.expectedHours) {
    w.push(
      `Azure sustenta ${s.sustainedHours} h de ${s.expectedHours} h. No inventar: preguntar a la persona qué más hizo ` +
        "(reuniones de calendar day, soporte, etc.).",
    );
  }
  return w;
}
