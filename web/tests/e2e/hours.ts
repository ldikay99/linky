/**
 * Datos de las pruebas del informe de horas con el CLI real: un sprint pasado y fijo (16 al 27 de noviembre de 2026; el
 * 16 es festivo) y uno que contiene hoy, con las horas de la persona en Azure y Ripor simulados por día.
 */
import { shiftYmd, todayYmd } from "../../../agent/lib/planning/dates.js";
import { world, type World } from "./day.js";
import { ME, riporRawReport } from "./fakes.js";

const COMPLETED = "Microsoft.VSTS.Scheduling.CompletedWork";
export const PAST = { name: "Sprint 11", start: "2026-11-16", finish: "2026-11-27" };

/** Horas que la persona registró en una Task ese día (cambio de CompletedWork de `from` a `to`). */
function hours(w: World, taskId: number, day: string, from: number, to: number) {
  const item = w.azure.items.get(taskId)!;
  item.updates.push({
    id: item.updates.length + 1,
    rev: item.rev + item.updates.length + 1,
    revisedBy: ME,
    fields: { "System.ChangedDate": { newValue: `${day}T15:00:00Z` }, [COMPLETED]: { oldValue: from, newValue: to } },
  });
}

/** Reporte de Ripor de la persona ese día. */
let riporId = 9000;
const ripor = (w: World, day: string, h: number) => void w.ripor.reports.push(riporRawReport(riporId++, day, h, "Trabajo del día en el tablero", "https://dev.azure.com/OrgPrueba", "trabajo_remoto"));

export async function sprintWorld(opts: Parameters<typeof world>[2] = {}) {
  const t = todayYmd();
  const w = await world("2026-11-25", "2026-11-24", { ...opts, sprints: [PAST, { name: "Sprint 12", start: shiftYmd(t, -3), finish: shiftYmd(t, 10) }] });
  // Azure: horas de la persona por día en sus Tasks 501 y 502 (un cambio de otra persona no cuenta).
  hours(w, 501, "2026-11-17", 0, 8.5); // mar 17: 8,5
  hours(w, 501, "2026-11-18", 8.5, 14.5); // mié 18: 6 + 2,5
  hours(w, 502, "2026-11-18", 0, 2.5);
  hours(w, 502, "2026-11-19", 2.5, 11); // jue 19: 8,5
  hours(w, 502, "2026-11-20", 11, 19); // vie 20: 8
  hours(w, 501, "2026-11-23", 14.5, 17); // lun 23: 2,5 (en Ripor 8,5: descuadre)
  hours(w, 501, "2026-11-25", 17, 25.5); // mié 25: 8,5 (sin Ripor)
  hours(w, 502, "2026-11-27", 19, 27); // vie 27: 8
  w.azure.items.get(501)!.updates.push({ id: 99, rev: 99, revisedBy: { id: "0f6c1d2e-0000-4000-8000-0000000000b2", displayName: "Otra Persona" }, fields: { "System.ChangedDate": { newValue: "2026-11-24T15:00:00Z" }, [COMPLETED]: { oldValue: 0, newValue: 40 } } });
  // Ripor: lo reportado por día.
  for (const [d, h] of [["2026-11-17", 8.5], ["2026-11-18", 8.5], ["2026-11-19", 8.5], ["2026-11-20", 8], ["2026-11-23", 8.5], ["2026-11-26", 8.5], ["2026-11-27", 8]] as const) ripor(w, d, h);
  w.azure.hits.length = 0;
  w.ripor.hits.length = 0;
  return w;
}
