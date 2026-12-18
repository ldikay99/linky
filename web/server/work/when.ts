/** Cuándo corre una automatización, en la hora de la jornada (America/Bogota o LINKY_TZ), y cómo se dice en palabras. */
import { shiftYmd, ymdInTimeZone } from "../../../agent/lib/planning/dates.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import { holidayName } from "../../../agent/lib/ripor/holidays.js";
import { AI_CAN, dayNote, type AiRules, type AutomationInput, type AutomationTarget, type AutomationWhen, type WorkPhase } from "../../shared/work.js";

const DAYS = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados", "domingos"];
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

/** La próxima vez después de `after`, o null si ya no hay (o si no depende de la hora). */
export function nextRun(a: Pick<AutomationInput, "cuando" | "desde" | "hasta">, after: number): number | null {
  const w = a.cuando;
  if (w.tipo === "solicitud" || w.tipo === "cambio") return null;
  if (w.tipo === "una_vez") {
    const at = instantOf(w.dia, w.hora);
    return at > after && (!a.desde || w.dia >= a.desde) && (!a.hasta || w.dia <= a.hasta) ? at : null;
  }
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
const join = (l: string[]) => (l.length < 2 ? (l[0] ?? "") : `${l.slice(0, -1).join(", ")} y ${l[l.length - 1]}`);
const day = (ymd: string) => `${Number(ymd.slice(8))} de ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
export const PHASE_LABEL: Record<WorkPhase | "removido", string> = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado", removido: "Removido" };
const DATE = { inicia_hoy: " que empiezan ese día", entrega_hoy: " con entrega ese día", vencidas: " con la entrega vencida", cualquiera: "" };

/** Las HU o Tasks de un cambio, en palabras; sin `que`, las que cambiaron de estado. */
function targetText(q: AutomationTarget | undefined): string {
  if (!q) return "las que cambiaron";
  if ("items" in q) return join(q.items.map((i) => `#${i}`));
  return `${q.filtro.tipo === "hu" ? "Las HU" : "Las Tasks"} ${/^yo$/i.test(q.filtro.persona) ? "propias" : `de ${q.filtro.persona}`} en ${PHASE_LABEL[q.filtro.estado]}${DATE[q.filtro.fecha]}`;
}

export function whenText(w: AutomationWhen): string {
  if (w.tipo === "solicitud") return "Cuando alguien de tu equipo te haga una solicitud";
  if (w.tipo === "cambio") {
    const what = w.items.length ? join(w.items.map((i) => `#${i}`)) : `una ${w.objeto === "hu" ? "HU" : "Task"} ${/^yo$/i.test(w.persona) ? "tuya" : `de ${w.persona}`} del sprint en curso`;
    if (!w.a) return `Cuando ${w.items.length ? `${what} cambie de estado` : `cambie de estado o aparezca ${what}`}`;
    return `Cuando ${what} pase${w.de ? ` de ${PHASE_LABEL[w.de]}` : ""} a ${PHASE_LABEL[w.a]}`;
  }
  if (w.tipo === "una_vez") return `El ${day(w.dia)} a las ${w.hora}`;
  const days = w.dias.join() === "1,2,3,4,5" ? "De lunes a viernes" : w.dias.length === 7 ? "Todos los días" : `Los ${join(w.dias.map((d) => DAYS[d]))}`;
  return `${days} a las ${w.hora}${w.saltarFestivos ? ", menos los festivos" : ""}`;
}

/** La automatización completa, una línea por cosa: es lo que la persona aprueba. */
export function describe(a: AutomationInput, nameOf: (id: string) => string | undefined = () => undefined): string[] {
  const out = [a.nombre, whenText(a.cuando)];
  const note = a.cuando.tipo === "una_vez" ? dayNote(a.cuando.dia) : null;
  if (note) out.push(note);
  const h = a.hacer;
  if (h.tipo === "recordar") out.push(`Recordar: ${h.texto}`);
  else if (h.tipo === "pedido") out.push(`Pedirle a Linky: ${h.texto}`);
  else if (h.tipo === "plan") out.push("Mantener tu pestaña del plan del área al día con tus HU y Tasks: la fila de cada Task bajo su HU, el estado de cada semana y el número de la Task");
  else if (h.tipo === "pestanas") out.push(`Crear desde la pestaña modelo la pestaña del plan de ${h.personas.length ? join(h.personas.map((p) => nameOf(p) ?? "una persona")) : "quien de tu equipo aún no tenga"}`);
  else if (h.tipo === "revision") out.push("Armar la «Revisión Azure» del equipo: el mensaje de cada persona, las listas para cerrar y el general (vista previa; no se publica)");
  else if (h.tipo === "solicitud") {
    out.push(`Si la solicitud cumple los criterios, ${h.modo === "crear" ? "crear la HU en Azure" : "dejar lista la HU para que la apruebes"}${h.conTasks ? " con sus Tasks" : ""} en el sprint ${h.sprint}. Si falta algo, preguntárselo a la persona.`);
    out.push(`Criterios: ${h.criterios}`);
    out.push(h.criteriosTask ? `Para una Task en una HU que ya existe: ${h.criteriosTask}` : "Una Task en una HU que ya existe la sigue atendiendo el líder");
    if (h.personas.length) out.push(`Solo de: ${join(h.personas.map((p) => nameOf(p) ?? "una persona"))}`);
    out.push(...rulesText(h.reglas));
  } else if (h.tipo === "hoja") {
    out.push(`En la hoja «${h.hoja}»${h.pestana ? `, pestaña «${h.pestana}»` : ""}, por cada una de ${targetText(h.que)}${h.solo ? ` que esté en ${PHASE_LABEL[h.solo]}` : ""}: en las filas donde «${h.buscar.columna}» contenga «${h.buscar.contiene}», poner ${join(h.poner.map((p) => `«${p.columna}» = «${p.valor}»`))}`);
  } else {
    const c = h.cambios;
    const what = targetText(h.que);
    const changes = [
      c.estado ? `pasar a ${PHASE_LABEL[c.estado]}` : "",
      c.sprint ? `mover al sprint ${c.sprint}` : "",
      c.persona ? `asignar a ${c.persona}` : "",
      c.etiquetas?.length ? `etiquetar ${c.etiquetas.join(", ")}` : "",
      c.comentario ? `comentar «${c.comentario}»` : "",
    ].filter(Boolean);
    out.push(`${what}: ${join(changes)}`);
  }
  if (h.tipo === "pedido" && h.reglas) out.push(...rulesText(h.reglas));
  if (a.sinPreguntar && (h.tipo === "azure" || h.tipo === "hoja" || h.tipo === "plan" || h.tipo === "pestanas")) out.push("Se aplica sin volver a preguntar");
  if (a.desde || a.hasta) out.push(`Vigente${a.desde ? ` desde el ${day(a.desde)}` : ""}${a.hasta ? ` hasta el ${day(a.hasta)}` : ""}`);
  return out;
}

/** Las «Reglas para la IA» en palabras. */
export function rulesText(r: AiRules): string[] {
  const out: string[] = [];
  const can = (Object.keys(AI_CAN) as Array<keyof typeof AI_CAN>).filter((k) => r.puede[k]).map((k) => AI_CAN[k].toLowerCase());
  out.push(`La IA puede: ${can.length ? join(can) : "nada sin ti"}; nunca borra`);
  if (r.contexto) out.push(`Lo que sabe: ${r.contexto}`);
  const f = r.formato;
  if (f.tituloHu) out.push(`Título de la HU: ${f.tituloHu}`);
  if (f.ceco) out.push(`CECO: ${f.ceco}`);
  if (f.feature) out.push(`Feature: #${f.feature}`);
  if (f.descripcionHu) out.push(`Descripción de la HU: ${f.descripcionHu}`);
  if (f.tituloTask) out.push(`Título de la Task: ${f.tituloTask}`);
  if (f.hoja) out.push(`Filas de la hoja: ${f.hoja}`);
  return out;
}
