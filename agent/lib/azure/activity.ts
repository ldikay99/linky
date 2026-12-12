/**
 * Actividad real de la persona en un día (todos los proyectos de la organización):
 * work items que ELLA cambió ese día, con cambios de estado, horas completadas y comentarios.
 * Fuente para la descripción breve de Ripor. Solo lectura.
 */
import { assertYmd, shiftYmd, ymdInTimeZone } from "../planning/dates.js";
import { workTimeZone } from "../planning/schedule.js";
import { htmlToText } from "./html.js";
import { createAzureReader, type AzureCredentials } from "./http.js";

export type DayActivityItem = {
  id: number;
  title: string;
  type: string;
  project: string;
  state: string;
  url: string;
  createdToday: boolean;
  stateChanges: string[];
  completedWorkDelta: number;
  comments: string[];
  changedAt: string[];
};

export type DayActivityReport = {
  dateYmd: string;
  timeZone: string;
  user: string;
  items: DayActivityItem[];
  completedWorkHours: number;
};

export type Update = {
  id: number;
  rev?: number;
  revisedBy?: { id?: string; displayName?: string; uniqueName?: string };
  fields?: Record<string, { oldValue?: unknown; newValue?: unknown }>;
};

/**
 * Día de trabajo de un cambio: si el mismo cambio fija la fecha de inicio (trabajo registrado después, p. ej. la Task
 * del jueves creada el viernes), cuenta para ese día; si no, para el día en que se hizo el cambio.
 */
export function workDayOf(u: Update, timeZone: string): string | undefined {
  const changed = u.fields?.["System.ChangedDate"]?.newValue;
  if (typeof changed !== "string") return undefined;
  const start = u.fields?.["Microsoft.VSTS.Scheduling.StartDate"]?.newValue;
  return ymdInTimeZone(new Date(typeof start === "string" && !Number.isNaN(Date.parse(start)) ? start : changed), timeZone);
}

export async function readDayActivity(input: {
  organizationUrl: string;
  auth: AzureCredentials;
  dateYmd: string;
  timeZone?: string;
  fetchImpl?: typeof fetch;
}): Promise<DayActivityReport> {
  assertYmd(input.dateYmd);
  const timeZone = input.timeZone ?? workTimeZone();
  const az = createAzureReader(input);
  const me = (await az.connectionData()).authenticatedUser;

  // Margen de un día antes por diferencias de zona horaria; se filtra exacto después. Sin tope superior: el trabajo
  // de este día pudo registrarse días después (con su fecha de inicio).
  const since = shiftYmd(input.dateYmd, -1);
  const ids = await az.wiqlIds(
    "SELECT [System.Id] FROM WorkItems WHERE " +
      "([System.AssignedTo] = @Me OR [System.ChangedBy] EVER @Me OR [System.CreatedBy] = @Me) " +
      `AND [System.ChangedDate] >= '${since}' ORDER BY [System.ChangedDate] DESC`,
  );
  if (!ids.length) {
    return { dateYmd: input.dateYmd, timeZone, user: me.providerDisplayName ?? "", items: [], completedWorkHours: 0 };
  }

  const batch = await az.workItemsBatch(ids, ["System.Id", "System.Title", "System.WorkItemType", "System.State", "System.TeamProject"]);

  const items: DayActivityItem[] = [];
  // Historial de cambios en paralelo (de a 6) para que la consulta del día sea rápida.
  const updatesById = new Map<number, Update[]>();
  for (let i = 0; i < batch.length; i += 6) {
    const chunk = batch.slice(i, i + 6);
    const results = await Promise.all(
      chunk.map((wi) => az.get<{ value: Update[] }>(`/_apis/wit/workItems/${wi.id}/updates?api-version=7.1`)),
    );
    chunk.forEach((wi, k) => updatesById.set(wi.id, results[k].value));
  }
  const workDay = (u: Update) => workDayOf(u, timeZone);
  for (const wi of batch) {
    const mine = (updatesById.get(wi.id) ?? []).filter((u) => u.revisedBy?.id === me.id && workDay(u) === input.dateYmd);
    if (!mine.length) continue;
    const project = String(wi.fields["System.TeamProject"] ?? "");
    const item: DayActivityItem = {
      id: wi.id,
      title: String(wi.fields["System.Title"] ?? ""),
      type: String(wi.fields["System.WorkItemType"] ?? ""),
      project,
      state: String(wi.fields["System.State"] ?? ""),
      url: az.editUrl(project, wi.id),
      createdToday: mine.some((u) => u.rev === 1),
      stateChanges: [],
      completedWorkDelta: 0,
      comments: [],
      changedAt: [],
    };
    for (const u of mine) {
      const f = u.fields ?? {};
      item.changedAt.push(String(f["System.ChangedDate"]?.newValue));
      const st = f["System.State"];
      if (st?.newValue !== undefined) item.stateChanges.push(`${st.oldValue ?? "∅"} → ${st.newValue}`);
      const cw = f["Microsoft.VSTS.Scheduling.CompletedWork"];
      if (cw?.newValue !== undefined) item.completedWorkDelta += Number(cw.newValue ?? 0) - Number(cw.oldValue ?? 0);
      const hist = f["System.History"]?.newValue;
      if (typeof hist === "string" && hist.trim()) item.comments.push(htmlToText(hist).slice(0, 300));
    }
    items.push(item);
  }

  return {
    dateYmd: input.dateYmd,
    timeZone,
    user: me.providerDisplayName ?? "",
    items,
    completedWorkHours: Math.round(items.reduce((s, i) => s + i.completedWorkDelta, 0) * 100) / 100,
  };
}
