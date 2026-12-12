/**
 * Arma el estado de los recordatorios del registro diario a partir de lectores inyectados (Ripor y Azure), de modo
 * que la regla se pruebe sin servicios reales. Solo lectura: nada escribe en Azure ni en Ripor.
 */
import { shiftYmd } from "../planning/dates.js";
import { holidayName } from "../ripor/holidays.js";
import { monthDays } from "../ripor/month.js";
import { isWorkday } from "../ripor/schedule.js";
import type { RiporScheduleConfig } from "../ripor/types.js";
import { findPendingDays, reminderText, type PendingDay } from "./pending.js";

/** ok: leída; sin_conectar: la persona no la tiene configurada; error: falló (ver `errores`). */
export type SourceState = "ok" | "sin_conectar" | "error";

/** Lector de una fuente: horas registradas por cada día pedido. `null`: la fuente no está conectada. */
export type HoursReader = ((days: string[]) => Promise<Record<string, number>>) | null;

export type RemindersResult = {
  fecha: string;
  incluyeHoy: boolean;
  fuentes: { ripor: SourceState; azure: SourceState };
  errores: Record<string, string>;
  diasPendientes: PendingDay[];
  texto: string;
};

export async function collectReminders(input: {
  todayYmd: string;
  includeToday: boolean;
  ripor: HoursReader;
  azure: HoursReader;
  schedule?: RiporScheduleConfig;
  extraHolidays?: string[];
  /** Redacta el error de una fuente (sin credenciales) para `errores`. */
  describeError?: (e: unknown) => string;
}): Promise<RemindersResult> {
  const cutoff = input.includeToday ? input.todayYmd : shiftYmd(input.todayYmd, -1);
  const days = monthDays(input.todayYmd.slice(0, 7)).filter((d) => d <= cutoff && isWorkday(d) && !holidayName(d, input.extraHolidays));
  const describe = input.describeError ?? ((e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160));
  const errores: Record<string, string> = {};
  const read = async (name: "ripor" | "azure", reader: HoursReader): Promise<{ state: SourceState; hours?: Record<string, number> }> => {
    if (!reader) return { state: "sin_conectar" };
    try {
      return { state: "ok", hours: days.length ? await reader(days) : {} };
    } catch (e) {
      errores[name] = describe(e);
      return { state: "error" };
    }
  };
  const [ripor, azure] = await Promise.all([read("ripor", input.ripor), read("azure", input.azure)]);
  const diasPendientes = findPendingDays({
    todayYmd: input.todayYmd,
    includeToday: input.includeToday,
    ripor: ripor.hours,
    azure: azure.hours,
    schedule: input.schedule,
    extraHolidays: input.extraHolidays,
  });
  return {
    fecha: input.todayYmd,
    incluyeHoy: input.includeToday,
    fuentes: { ripor: ripor.state, azure: azure.state },
    errores,
    diasPendientes,
    texto: ripor.state === "ok" || azure.state === "ok" ? reminderText(diasPendientes) : "No se pudo revisar tu registro: Ripor y Azure no están conectados o no respondieron.",
  };
}
