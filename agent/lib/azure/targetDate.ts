/**
 * Fecha de entrega planeada de una Task (Target Date). El área la usa para cerrar Tasks entregadas y para saber
 * qué se entrega cada día: una Task sin ella no se puede cerrar. Por defecto es el día de su inicio al cierre de la
 * jornada (17:00 hora de Colombia = 22:00 UTC).
 */
import { isYmd, ymdInTimeZone } from "../planning/dates.js";
import { workTimeZone } from "../planning/schedule.js";
import { holidayName } from "../ripor/holidays.js";
import { isWorkday } from "../ripor/schedule.js";

export const TARGET_DATE_REF = "Microsoft.VSTS.Scheduling.TargetDate";
export const START_DATE_REF = "Microsoft.VSTS.Scheduling.StartDate";
export const DELIVERY_DATE_REF = "Custom.FechadeEntregaReal";

/** Valor de un campo de fecha de un día (Target Date y entrega real): 17:00 en Colombia (22:00 UTC), el mismo día en cualquier zona de América. */
export const targetDateAt = (ymd: string) => `${ymd}T22:00:00.000Z`;

/** Valor de la fecha de inicio de un día: mediodía UTC, así el día no se corre en ninguna zona de América. */
export const startDateAt = (ymd: string) => `${ymd}T12:00:00.000Z`;

/** Día civil (zona de la jornada) de un campo dateTime de Azure; undefined si está vacío o no es una fecha. */
export function fieldYmd(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (isYmd(value)) return value;
  const t = Date.parse(value);
  return Number.isNaN(t) ? undefined : ymdInTimeZone(t, workTimeZone());
}

/** Día hábil: lunes a viernes que no es festivo de Colombia. */
export function isBusinessDay(ymd: string, extraHolidays: string[] = []): boolean {
  return isWorkday(ymd) && !holidayName(ymd, extraHolidays);
}

/** Aviso si el día cae en fin de semana o festivo (la persona decide; no se bloquea). */
export function nonBusinessDayNote(ymd: string, label: string, extraHolidays: string[] = []): string | undefined {
  if (!isWorkday(ymd)) return `${label} (${ymd}) cae en fin de semana: el área cuenta solo días hábiles. Confirmar con la persona.`;
  const h = holidayName(ymd, extraHolidays);
  return h ? `${label} (${ymd}) es festivo en Colombia (${h}): el área cuenta solo días hábiles. Confirmar con la persona.` : undefined;
}
