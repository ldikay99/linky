/**
 * Informe de horas de un sprint por día (solo cálculo, sin red): lo completado en Azure DevOps, lo reportado en Ripor,
 * lo esperado según la jornada (lunes a jueves 8,5 h, viernes 8 h; sin fines de semana ni festivos de Colombia) y la
 * diferencia entre las dos fuentes.
 */
import { shiftYmd, daysBetweenYmd } from "../planning/dates.js";
import { holidayName } from "../ripor/holidays.js";
import { expectedHoursForDate, isWorkday } from "../ripor/schedule.js";
import type { RiporScheduleConfig } from "../ripor/types.js";

export type HoursDayState =
  /** Azure y Ripor iguales y con la jornada completa. */
  | "ok"
  /** Día laborable pasado sin horas en ninguna de las dos. */
  | "falta"
  /** Hay horas en Azure y ninguna en Ripor. */
  | "sin_ripor"
  /** Hay horas en Ripor y ninguna en Azure. */
  | "sin_azure"
  /** Azure y Ripor con horas distintas. */
  | "descuadre"
  /** Azure y Ripor iguales, pero menos que la jornada. */
  | "incompleto"
  /** Azure y Ripor iguales, pero más que la jornada. */
  | "exceso"
  /** Una de las fuentes no se pudo leer: el día no se puede comparar. */
  | "sin_lectura"
  | "festivo"
  | "fin de semana"
  /** Día no laborable con horas registradas. */
  | "extra"
  | "futuro";

export type HoursDay = {
  fecha: string;
  dia: string;
  estado: HoursDayState;
  esperado: number;
  /** Horas completadas en Azure ese día; null si Azure no se pudo leer. */
  azure: number | null;
  /** Horas reportadas en Ripor ese día; null si Ripor no se pudo leer. */
  ripor: number | null;
  /** Azure menos Ripor; null si falta una de las fuentes. */
  diferencia: number | null;
  festivo?: string;
};

export type HoursTotals = {
  /** Horas que la jornada exige desde el inicio del sprint hasta hoy. */
  esperado: number;
  /** Horas que la jornada exige en todo el sprint. */
  esperadoSprint: number;
  azure: number;
  ripor: number;
  /** Azure menos Ripor. */
  diferencia: number;
  /** Horas de la jornada que no están en Azure (días laborables hasta hoy). */
  faltanteAzure: number;
  /** Horas de la jornada que no están en Ripor (días laborables hasta hoy). */
  faltanteRipor: number;
};

export type HoursReportCore = {
  dias: HoursDay[];
  totales: HoursTotals;
  /** Fechas de los días que requieren atención (no están "ok", ni son no laborables o futuros). */
  diasConDiferencias: string[];
};

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const EPS = 0.005;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Estados que piden revisar el día. */
export const ATTENTION_STATES: readonly HoursDayState[] = ["falta", "sin_ripor", "sin_azure", "descuadre", "incompleto", "exceso", "sin_lectura", "extra"];

/** Fechas de `start` a `end` (ambas incluidas). */
export function daysInRange(start: string, end: string): string[] {
  const n = daysBetweenYmd(start, end);
  return n < 0 ? [] : Array.from({ length: n + 1 }, (_, i) => shiftYmd(start, i));
}

export function buildHoursReport(input: {
  /** Primer y último día del sprint (YYYY-MM-DD). */
  start: string;
  finish: string;
  todayYmd: string;
  /** Horas completadas en Azure por día; null si no se pudo leer. */
  azureByDay: Record<string, number> | null;
  /** Horas reportadas en Ripor por día; null si no se pudo leer. */
  riporByDay: Record<string, number> | null;
  schedule?: RiporScheduleConfig;
  extraHolidays?: string[];
}): HoursReportCore {
  const { azureByDay, riporByDay } = input;
  const dias: HoursDay[] = daysInRange(input.start, input.finish).map((fecha) => {
    const wd = new Date(`${fecha}T12:00:00Z`).getUTCDay();
    const festivo = isWorkday(fecha) ? holidayName(fecha, input.extraHolidays) : undefined;
    const laborable = isWorkday(fecha) && !festivo;
    const esperado = laborable ? expectedHoursForDate(fecha, input.schedule) : 0;
    const azure = azureByDay ? round2(azureByDay[fecha] ?? 0) : null;
    const ripor = riporByDay ? round2(riporByDay[fecha] ?? 0) : null;
    const diferencia = azure !== null && ripor !== null ? round2(azure - ripor) : null;
    const has = (h: number | null) => (h ?? 0) > EPS;
    let estado: HoursDayState;
    if (fecha > input.todayYmd) estado = has(azure) || has(ripor) ? "extra" : "futuro";
    else if (!laborable) estado = has(azure) || has(ripor) ? "extra" : festivo ? "festivo" : "fin de semana";
    else if (azure === null || ripor === null) estado = "sin_lectura";
    else if (!has(azure) && !has(ripor)) estado = "falta";
    else if (!has(ripor)) estado = "sin_ripor";
    else if (!has(azure)) estado = "sin_azure";
    else if (Math.abs(azure - ripor) > EPS) estado = "descuadre";
    else if (ripor + EPS < esperado) estado = "incompleto";
    else if (ripor > esperado + EPS) estado = "exceso";
    else estado = "ok";
    return { fecha, dia: DIAS[wd], estado, esperado, azure, ripor, diferencia, ...(festivo ? { festivo } : {}) };
  });

  const pasados = dias.filter((d) => d.fecha <= input.todayYmd);
  const sum = (list: HoursDay[], pick: (d: HoursDay) => number | null) => round2(list.reduce((s, d) => s + (pick(d) ?? 0), 0));
  const faltante = (pick: (d: HoursDay) => number | null) => round2(pasados.reduce((s, d) => s + (d.esperado > 0 ? Math.max(0, d.esperado - (pick(d) ?? 0)) : 0), 0));
  const azure = sum(dias, (d) => d.azure);
  const ripor = sum(dias, (d) => d.ripor);
  return {
    dias,
    totales: {
      esperado: sum(pasados, (d) => d.esperado),
      esperadoSprint: sum(dias, (d) => d.esperado),
      azure,
      ripor,
      diferencia: round2(azure - ripor),
      faltanteAzure: faltante((d) => d.azure),
      faltanteRipor: faltante((d) => d.ripor),
    },
    diasConDiferencias: dias.filter((d) => ATTENTION_STATES.includes(d.estado)).map((d) => d.fecha),
  };
}
