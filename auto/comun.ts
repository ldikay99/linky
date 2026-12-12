/**
 * Automatización diaria de Rafael (242 manda, 453 espejo). Piezas comunes de la mañana y la tarde.
 * Nada aquí guarda secretos: Azure usa el PAT del llavero de Windows vía Linky.
 */
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveAzureAccess } from "#lib/cli/azureCmd.js";
import { azureAuthHeaders } from "#lib/azure/client.js";
import { isBusinessDay } from "#lib/azure/targetDate.js";

export const ME = "rafael.escalante@linktic.com";
export const TZ = "America/Bogota";
export const PROYECTOS = [
  { key: "242", name: "242 - INGENIERIA DE DATOS", planeacion: "1. En Planeacion", enCurso: "2. En Curso", final: "3. Entregado" },
  { key: "453", name: "453 - PROYECTO MONITOREO DE EQUIPOS CPE_2026", planeacion: "1. En Planeación", enCurso: "2. En Curso", final: "4. Cerrado" },
] as const;
export type Proyecto = (typeof PROYECTOS)[number];

export const AUTO_DIR = join(homedir(), ".linky", "auto");
mkdirSync(AUTO_DIR, { recursive: true });

export function hoyYmd(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
/** Fecha (yyyy-mm-dd, hora Colombia) de un campo de fecha de Azure. */
export function ymdDe(iso?: string): string | undefined {
  return iso ? hoyYmd(new Date(iso)) : undefined;
}
export const esHabil = (ymd: string) => isBusinessDay(ymd);

export function log(dia: string, etapa: string, linea: string): void {
  const t = new Intl.DateTimeFormat("es-CO", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
  appendFileSync(join(AUTO_DIR, `${dia}.log`), `[${t}] ${etapa}: ${linea}\n`);
  console.log(`${etapa}: ${linea}`);
}
export function guardarJson(nombre: string, data: unknown): string {
  const f = join(AUTO_DIR, nombre);
  writeFileSync(f, JSON.stringify(data, null, 1));
  return f;
}

export type Tarea = { proyecto: Proyecto; id: number; rev: number; titulo: string; descripcion: string; tags?: string; estado: string; inicio?: string; fin?: string; estimado?: number; padre?: number; url: string };

export async function azure() {
  const access = await resolveAzureAccess({});
  const base = access.organizationUrl;
  const h = { ...azureAuthHeaders(access.auth), accept: "application/json" };
  const wiql = async (q: string): Promise<number[]> => {
    const r = await fetch(`${base}/_apis/wit/wiql?api-version=7.1`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify({ query: q }) });
    if (!r.ok) throw new Error(`WIQL HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return ((await r.json()).workItems ?? []).map((x: any) => x.id);
  };
  const leer = async (p: Proyecto, ids: number[]): Promise<Tarea[]> => {
    const out: Tarea[] = [];
    for (let i = 0; i < ids.length; i += 150) {
      const r = await fetch(`${base}/_apis/wit/workitems?ids=${ids.slice(i, i + 150).join(",")}&$expand=relations&api-version=7.1`, { headers: h });
      if (!r.ok) throw new Error(`workitems HTTP ${r.status}`);
      for (const w of (await r.json()).value) {
        const f = w.fields;
        const padre = (w.relations ?? []).find((x: any) => x.rel === "System.LinkTypes.Hierarchy-Reverse")?.url.split("/").pop();
        out.push({ proyecto: p, id: w.id, rev: w.rev, titulo: f["System.Title"], descripcion: String(f["System.Description"] ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim(), tags: f["System.Tags"], estado: f["System.State"], inicio: ymdDe(f["Microsoft.VSTS.Scheduling.StartDate"]), fin: ymdDe(f["Microsoft.VSTS.Scheduling.TargetDate"]), estimado: f["Microsoft.VSTS.Scheduling.OriginalEstimate"], padre: padre ? Number(padre) : undefined, url: `${base}/${encodeURIComponent(p.name)}/_workitems/edit/${w.id}` });
      }
    }
    return out;
  };
  /** Mis Tasks de un proyecto en los estados dados (fechas se filtran en hora Colombia, no en WIQL). */
  const misTasks = async (p: Proyecto, estados: string[]) =>
    leer(p, await wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${p.name}' AND [System.WorkItemType] = 'Task' AND [System.AssignedTo] = '${ME}' AND [System.State] IN (${estados.map((s) => `'${s}'`).join(",")})`));
  const patch = async (t: Tarea, ops: any[]) => {
    const r = await fetch(`${base}/_apis/wit/workitems/${t.id}?api-version=7.1`, { method: "PATCH", headers: { ...h, "content-type": "application/json-patch+json" }, body: JSON.stringify([{ op: "test", path: "/rev", value: t.rev }, ...ops]) });
    if (!r.ok) throw new Error(`Task ${t.id} HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return r.json();
  };
  return { base, misTasks, patch };
}
