/** Cuándo corre una automatización, en la hora de la jornada (America/Bogota o LINKY_TZ), y cómo se dice en palabras (tarjeta de permiso y asistente). */
import { shiftYmd, ymdInTimeZone } from "../../../agent/lib/planning/dates.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import { holidayName } from "../../../agent/lib/ripor/holidays.js";
import { conditionsWords, ifWords, rulesText, stepWords, whenWords } from "../../shared/flowWords.js";
import { dayNote, pathsOf, simplePaths, stepNeedsItems, stepWrites, type AutomationInput, type AutomationWhen, type WorkPhase } from "../../shared/work.js";

export { rulesText };

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
/** Más allá de esto no hay una próxima vez (p. ej. una vigencia que ya pasó). */
const HORIZON_DAYS = 400;

/** El instante de un día y hora locales. */
export function instantOf(ymd: string, hhmm: string, timeZone = workTimeZone()): number {
  const wall = Date.parse(`${ymd}T${hhmm}:00Z`);
  const clock = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" });
  const shown = (at: number) => Date.parse(`${clock.format(at).replace(" ", "T")}Z`);
  // La segunda pasada corrige el cambio de horario en las zonas que lo tienen.
  const first = wall - (shown(wall) - wall);
  return first - (shown(first) - wall);
}

/** 1 lunes … 7 domingo. */
const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay() || 7;

/** Los sprints del proyecto de la persona (para «cuando empiece o termine un sprint»). */
export type SprintDates = Array<{ nombre: string; inicio: string; fin: string }>;

/** La próxima vez después de `after`, o null si ya no hay (o si no depende de la hora). */
export function nextRun(a: Pick<AutomationInput, "cuando" | "desde" | "hasta"> & { sprints?: SprintDates }, after: number): number | null {
  const w = a.cuando;
  const inRange = (d: string) => (!a.desde || d >= a.desde) && (!a.hasta || d <= a.hasta);
  if (w.tipo === "una_vez") {
    const at = instantOf(w.dia, w.hora);
    return at > after && inRange(w.dia) ? at : null;
  }
  if (w.tipo === "sprint") {
    const days = [...new Set((a.sprints ?? []).map((s) => (w.momento === "termina" ? s.fin : s.inicio)))].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && inRange(d)).sort();
    for (const d of days) {
      const at = instantOf(d, w.hora);
      if (at > after) return at;
    }
    return null;
  }
  if (w.tipo !== "semanal") return null;
  const today = ymdInTimeZone(after, workTimeZone());
  let d = a.desde && a.desde > today ? a.desde : today;
  for (let i = 0; i < HORIZON_DAYS && (!a.hasta || d <= a.hasta); i++, d = shiftYmd(d, 1)) {
    if (!w.dias.includes(weekday(d)) || (w.saltarFestivos && holidayName(d))) continue;
    const at = instantOf(d, w.hora);
    if (at > after) return at;
  }
  return null;
}

/** ¿Está vigente en ese momento? */
export function inForce(a: Pick<AutomationInput, "desde" | "hasta">, at: number): boolean {
  const d = ymdInTimeZone(at, workTimeZone());
  return (!a.desde || d >= a.desde) && (!a.hasta || d <= a.hasta);
}

// ---- en palabras (para la tarjeta de permiso y para el asistente)
const day = (ymd: string) => `${Number(ymd.slice(8))} de ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
export const PHASE_LABEL: Record<WorkPhase | "removido", string> = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado", removido: "Removido" };

export const whenText = (w: AutomationWhen) => whenWords(w, day);

/** La automatización completa, una línea por cosa: es lo que la persona aprueba. */
export function describe(a: AutomationInput, nameOf: (id: string) => string | undefined = () => undefined): string[] {
  const out = [a.nombre, whenText(a.cuando)];
  const note = a.cuando.tipo === "una_vez" ? dayNote(a.cuando.dia) : null;
  if (note) out.push(note);
  const si = conditionsWords(a.si, a.cuando, a.pasos.some(stepNeedsItems));
  if (si) out.push(`Si: ${si}`);
  const paths = pathsOf(a);
  a.pasos.forEach((p, i) => {
    // Con ramas, cada paso dice por cuál va: «si están vencidas →» o «si no están vencidas →»; si le llegan varias, cada una.
    const via = simplePaths(paths[i] ?? [])
      .map((b) => b.map((c) => `${c.salida === "si" ? "si" : "si no"} ${ifWords(c.si)}`).join(", "))
      .join(" o ");
    out.push(`${a.pasos.length > 1 ? `${i + 1}. ` : ""}${via ? `${via} → ` : ""}${stepWords(p, day, nameOf)}`);
    if (p.tipo === "solicitud") {
      out.push(`Criterios: ${p.criterios}`);
      out.push(p.criteriosTask ? `Para una Task en una HU que ya existe: ${p.criteriosTask}` : "Una Task en una HU que ya existe la sigue atendiendo el líder");
      if (p.personas.length) out.push(`Solo de: ${p.personas.map((x) => nameOf(x) ?? "una persona").join(", ")}`);
      out.push(`En el sprint ${p.sprint}. Si falta algo, se lo pregunta a la persona.`);
      out.push(...rulesText(p.reglas));
    }
    if (p.tipo === "pedido" && p.reglas) out.push(...rulesText(p.reglas));
  });
  if (a.sinPreguntar && a.pasos.some(stepWrites)) out.push("Se aplica sin volver a preguntar");
  if (a.desde || a.hasta) out.push(`Vigente${a.desde ? ` desde el ${day(a.desde)}` : ""}${a.hasta ? ` hasta el ${day(a.hasta)}` : ""}`);
  return out;
}
