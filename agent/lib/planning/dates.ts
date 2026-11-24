/**
 * Fechas civiles YYYY-MM-DD. "Hoy" se cuenta en la zona de la jornada (`workTimeZone`, Colombia por defecto),
 * no en la del equipo: un WSL, contenedor o servidor en UTC no cambia el día.
 */
import { workTimeZone } from "./schedule.js";

export const DAY_MS = 86_400_000;

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function isYmd(value: string): boolean {
  return YMD.test(value);
}

/** Valida el formato; `label` nombra el dato en el error (p. ej. "--date"). */
export function assertYmd(value: string, label = "Fecha"): string {
  if (!isYmd(value)) throw new Error(`${label} inválida: ${value} (formato YYYY-MM-DD).`);
  return value;
}

/** Año, mes y día de una fecha que existe en el calendario (2026-02-30 falla). */
export function parseYmd(ymd: string): { y: number; m: number; d: number } {
  if (!isYmd(ymd)) throw new Error(`Fecha inválida (use YYYY-MM-DD): ${ymd}`);
  const [y, m, d] = ymd.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw new Error(`Fecha inválida (día no existe): ${ymd}`);
  }
  return { y, m, d };
}

/** Días de `fromYmd` a `toYmd` (negativo si `toYmd` es anterior). */
export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY_MS);
}

/** Fecha civil de un instante en una zona IANA. */
export function ymdInTimeZone(at: Date | number, timeZone: string): string {
  // en-CA formatea como YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Hoy en la zona de la jornada. */
export function todayYmd(now: Date | number = new Date()): string {
  return ymdInTimeZone(now, workTimeZone());
}

/** Fecha UTC de hace `days` días (límite inferior de consultas a Azure, con margen de zona horaria). */
export function utcYmdDaysAgo(days: number, nowMs = Date.now()): string {
  return new Date(nowMs - days * DAY_MS).toISOString().slice(0, 10);
}

/** `ymd` desplazada `days` días (negativo hacia atrás), sin depender de la zona del equipo. */
export function shiftYmd(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
