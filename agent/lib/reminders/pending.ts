/**
 * Regla única de "día pendiente" de los recordatorios del registro diario (CLI, MCP y web).
 * Pendiente = día laborable del mes en curso (lun–jue 8,5 h, vie 8 h; sin fines de semana ni festivos de Colombia)
 * cuyo registro en Ripor está incompleto (`ripor month`) o cuyas horas completadas en Azure no llegan a la jornada.
 * Una fuente que no se pudo leer no cuenta: no se avisa ni se da por completo lo que no se vio.
 */
import { shiftYmd } from "../planning/dates.js";
import { classifyMonth } from "../ripor/month.js";
import type { RiporScheduleConfig } from "../ripor/types.js";

export type PendingSource = "ripor" | "azure";

export type PendingDay = {
  fecha: string;
  dia: string;
  esperado: number;
  /** Horas leídas de cada fuente (ausente: fuente no leída). */
  ripor?: number;
  azure?: number;
  motivos: PendingSource[];
};

const round2 = (h: number) => Math.round(h * 100) / 100;

/**
 * Días pendientes del mes de `todayYmd`, del más antiguo al más reciente. Hoy solo cuenta con `includeToday`
 * (a la hora del recordatorio, la jornada de hoy ya terminó).
 */
export function findPendingDays(input: {
  todayYmd: string;
  includeToday: boolean;
  /** Horas por día leídas de cada fuente; `undefined` si la fuente no está conectada o no se pudo leer. */
  ripor?: Record<string, number>;
  azure?: Record<string, number>;
  schedule?: RiporScheduleConfig;
  extraHolidays?: string[];
}): PendingDay[] {
  const cutoff = input.includeToday ? input.todayYmd : shiftYmd(input.todayYmd, -1);
  const monthYm = input.todayYmd.slice(0, 7);
  if (cutoff.slice(0, 7) !== monthYm) return [];
  const classify = (hours: Record<string, number>) =>
    classifyMonth({
      monthYm,
      todayYmd: cutoff,
      reportedByDay: Object.fromEntries(Object.entries(hours).map(([d, h]) => [d, round2(h)])),
      schedule: input.schedule,
      extraHolidays: input.extraHolidays,
    }).dias;
  const ripor = input.ripor ? new Map(classify(input.ripor).map((d) => [d.fecha, d])) : undefined;
  const azure = input.azure ? new Map(classify(input.azure).map((d) => [d.fecha, d])) : undefined;
  const base = [...(ripor ?? azure ?? new Map()).values()];
  const out: PendingDay[] = [];
  for (const d of base) {
    const motivos: PendingSource[] = [];
    if (ripor && ["falta", "incompleto"].includes(ripor.get(d.fecha)!.estado)) motivos.push("ripor");
    if (azure && ["falta", "incompleto"].includes(azure.get(d.fecha)!.estado)) motivos.push("azure");
    if (!motivos.length) continue;
    out.push({
      fecha: d.fecha,
      dia: d.dia,
      esperado: d.esperado,
      ...(ripor ? { ripor: ripor.get(d.fecha)!.reportado } : {}),
      ...(azure ? { azure: azure.get(d.fecha)!.reportado } : {}),
      motivos,
    });
  }
  return out;
}

const SOURCE_NAME: Record<PendingSource, string> = { ripor: "Ripor", azure: "Azure" };
export const sourcesLabel = (m: PendingSource[]) => m.map((s) => SOURCE_NAME[s]).join(" y ");

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "lunes 2 de noviembre" (a partir de YYYY-MM-DD; sin Intl, para que no cambie con la versión de ICU del equipo). */
export function dayLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]} ${d} de ${MONTHS[m - 1]}`;
}

/** Texto del recordatorio de uno o varios días (sin contenido de los registros). */
export function reminderText(days: Array<Pick<PendingDay, "fecha" | "motivos">>): string {
  if (!days.length) return "Tu registro del mes está al día.";
  const list = days.map((d) => `${dayLabel(d.fecha)} (${sourcesLabel(d.motivos)})`).join(", ");
  return days.length === 1
    ? `Te falta registrar tu jornada del ${list}. Pídele a Linky que la prepare: tú apruebas antes de escribir.`
    : `Te falta registrar ${days.length} días de este mes: ${list}. Pídele a Linky que los prepare uno a uno: tú apruebas antes de escribir.`;
}

/** Pedido ya escrito para el chat de Linky al registrar un día pendiente. */
export function reminderPrompt(day: Pick<PendingDay, "fecha" | "motivos">): string {
  return `Registra mi jornada del ${dayLabel(day.fecha)} (${day.fecha}) en ${sourcesLabel(day.motivos)}: revisa lo que hice ese día y prepara el registro para que lo apruebe.`;
}
