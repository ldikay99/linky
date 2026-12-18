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

const WEEKDAYS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const EN_WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const plainText = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/\s+/g, " ");
const pad = (n: number) => String(n).padStart(2, "0");
const real = (y: number, m: number, d: number): string | null => {
  const ymd = `${y}-${pad(m)}-${pad(d)}`;
  try {
    parseYmd(ymd);
    return ymd;
  } catch {
    return null;
  }
};

/**
 * Una fecha como la escribe una persona (o el asistente que la copia): YYYY-MM-DD, con hora (ISO), DD/MM/YYYY, «hoy», «ayer»,
 * «anteayer», «mañana», un día de la semana («el lunes», «lunes pasado»: el último que ya pasó, hoy si es ese día) o «17 de
 * diciembre» (de este año). Devuelve YYYY-MM-DD, o null si no se entiende.
 */
export function dateFromWords(raw: string, today: string): string | null {
  const t = plainText(raw).replace(/^(el|la|del|este|esta)\s+/, "");
  if (isYmd(t)) return t;
  let m = /^(\d{4})-(\d{2})-(\d{2})[t ]/.exec(t);
  if (m) return real(+m[1], +m[2], +m[3]);
  m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(t);
  if (m) return real(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return real(+m[3], +m[2], +m[1]);
  if (t === "hoy" || t === "today") return today;
  if (t === "ayer" || t === "yesterday") return shiftYmd(today, -1);
  if (t === "anteayer" || t === "antier" || t === "antes de ayer") return shiftYmd(today, -2);
  if (t === "manana" || t === "tomorrow") return shiftYmd(today, 1);
  const w = t.replace(/\s+(pasado|anterior)$/, "").replace(/^(last|past)\s+/, "");
  const wd = WEEKDAYS.indexOf(w) >= 0 ? WEEKDAYS.indexOf(w) : EN_WEEKDAYS.indexOf(w);
  if (wd >= 0) {
    const now = new Date(`${today}T12:00:00Z`).getUTCDay();
    const back = (now - wd + 7) % 7 || (w !== t ? 7 : 0);
    return shiftYmd(today, -back);
  }
  m = /^(\d{1,2}) de ([a-z]+)(?: de (\d{4}))?$/.exec(t);
  if (m && MONTHS.includes(m[2])) return real(m[3] ? +m[3] : +today.slice(0, 4), MONTHS.indexOf(m[2]) + 1, +m[1]);
  return null;
}

/** Un mes como lo escribe una persona: YYYY-MM, una fecha de ese mes, «este mes», «el mes pasado» o su nombre (de este año). */
export function monthFromWords(raw: string, today: string): string | null {
  const t = plainText(raw).replace(/^(el|en)\s+/, "");
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(t)) return t;
  if (t === "este mes" || t === "mes actual" || t === "this month") return today.slice(0, 7);
  if (t === "mes pasado" || t === "mes anterior" || t === "last month") {
    const [y, mo] = today.split("-").map(Number);
    return mo === 1 ? `${y - 1}-12` : `${y}-${pad(mo - 1)}`;
  }
  const m = /^([a-z]+)(?: de (\d{4}))?$/.exec(t);
  if (m && MONTHS.includes(m[1])) return `${m[2] ?? today.slice(0, 4)}-${pad(MONTHS.indexOf(m[1]) + 1)}`;
  const d = dateFromWords(raw, today);
  return d ? d.slice(0, 7) : null;
}
