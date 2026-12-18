/** Una automatización dicha en palabras: cuándo corre y qué hace. */
import type { AutomationChanges, AutomationDo, AutomationDraft, AutomationTarget, AutomationWhen, RunStatus, WorkPhase } from "../../../../shared/work";

type WhenDraft = AutomationDraft["cuando"];
type DoDraft = AutomationDraft["hacer"];

export const PHASES: Record<WorkPhase, string> = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado" };
export const DAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] as const;
export const RUN_LABEL: Record<RunStatus, string> = { corriendo: "En curso", hecha: "Hecha", espera: "Espera tu permiso", nada: "Nada que cambiar", fallida: "No se pudo", omitida: "No corrió", descartada: "No permitida" };

const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`);
const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n).trim()}…` : s);
const isWeek = (d: number[]) => d.length === 5 && [1, 2, 3, 4, 5].every((x) => d.includes(x));

const otherYear = (d: Date) => (d.getFullYear() === new Date().getFullYear() ? {} : ({ year: "numeric" } as const));
export const dayWords = (ymd: string) => {
  const d = new Date(`${ymd}T12:00:00`);
  return d.toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", ...otherYear(d) });
};

export function whenWords(w: AutomationWhen | WhenDraft): string {
  if (w.tipo === "solicitud") return "Cuando llegue una solicitud de tu equipo";
  if (w.tipo === "una_vez") return `El ${dayWords(w.dia)} a las ${w.hora}`;
  if (w.tipo === "cambio") {
    const items = w.items ?? [];
    const what = items.length ? `la ${list(items.map((i) => `#${i}`))}` : `una ${w.objeto === "hu" ? "HU" : "Task"} ${!w.persona || w.persona === "yo" ? "tuya" : `de ${w.persona}`}`;
    if (!w.a) return items.length ? `Cuando ${what} cambie de estado` : `Cuando cambie de estado o aparezca ${w.objeto === "hu" ? "una HU" : "una Task"} ${!w.persona || w.persona === "yo" ? "tuya" : `de ${w.persona}`}`;
    return `Cuando ${what} pase${w.de ? ` de «${PHASES[w.de]}»` : ""} a «${PHASES[w.a]}»`;
  }
  const dias = [...w.dias].sort();
  const days = dias.length === 7 ? "Todos los días" : isWeek(dias) ? "De lunes a viernes" : `Cada ${list(dias.map((d) => DAYS[d - 1]))}`;
  return `${days} a las ${w.hora}${w.saltarFestivos === false ? "" : ", menos festivos"}`;
}

const FASES: Record<WorkPhase, string> = { planeado: "planeadas", en_curso: "en curso", entregado: "entregadas", cerrado: "cerradas" };

export function targetWords(t: AutomationTarget | Extract<DoDraft, { tipo: "azure" }>["que"]): string {
  if (!t) return "las que cambiaron";
  if ("items" in t) return t.items.length > 4 ? `${t.items.length} HU o Tasks elegidas` : `${t.items.length > 1 ? "las" : "la"} ${list(t.items.map((i) => `#${i}`))}`;
  const f = { tipo: "task" as const, fecha: "cualquiera" as const, persona: "yo", ...t.filtro };
  const what = f.tipo === "hu" ? "HU" : "Tasks";
  const whose = f.persona === "yo" ? `tus ${what}` : `las ${what} de ${f.persona}`;
  const when = { inicia_hoy: " que empiezan ese día", entrega_hoy: " con entrega ese día", vencidas: " con la entrega vencida", cualquiera: "" }[f.fecha];
  return `${whose} ${FASES[f.estado]}${when}`;
}

export function changeWords(c: AutomationChanges): string {
  const out = [];
  if (c.estado) out.push(`pasa a «${PHASES[c.estado]}»`);
  if (c.sprint) out.push(`mueve al sprint ${c.sprint}`);
  if (c.persona) out.push(`asigna a ${c.persona === "yo" ? "ti" : c.persona}`);
  if (c.etiquetas?.length) out.push(`pone la etiqueta ${list(c.etiquetas)}`);
  if (c.comentario) out.push(`comenta «${clip(c.comentario, 60)}»`);
  const s = list(out);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function doWords(h: AutomationDo | DoDraft): string {
  if (h.tipo === "recordar") return `Te recuerda: ${clip(h.texto)}`;
  if (h.tipo === "pedido") return `Le pide a Linky: ${clip(h.texto)}`;
  if (h.tipo === "azure") return `${changeWords(h.cambios)} ${targetWords(h.que)}`;
  if (h.tipo === "plan") return "Mantiene tu pestaña del plan del área: la fila de cada Task bajo su HU, el estado de cada semana y el número de la Task";
  if (h.tipo === "pestanas") return `Crea desde la pestaña modelo la pestaña del plan de ${h.personas?.length ? `${h.personas.length} ${h.personas.length === 1 ? "persona elegida" : "personas elegidas"}` : "quien de tu equipo aún no tenga"}`;
  if (h.tipo === "revision") return "Arma la «Revisión Azure» de tu equipo: el mensaje de cada persona y las listas para cerrar (vista previa; no publica)";
  if (h.tipo === "hoja") {
    const put = list(h.poner.map((p) => `«${p.columna}» en ${p.valor ? `«${clip(p.valor, 40)}»` : "blanco"}`));
    return `En la hoja «${h.hoja}»${h.pestana ? ` (${h.pestana})` : ""}, para ${targetWords(h.que)}${h.solo ? ` en «${PHASES[h.solo]}»` : ""}: en las filas donde «${h.buscar.columna}» tenga ${h.buscar.contiene ?? "{numero}"}, pone ${put}`.replace(/\{numero\}/g, "su número").replace(/\{titulo\}/g, "su título").replace(/\{estado\}/g, "su estado");
  }
  return h.modo === "crear" ? `Revisa la solicitud con tus criterios y, si los cumple, crea la HU${h.criteriosTask ? " o la Task" : ""} en Azure` : `Revisa la solicitud con tus criterios y, si los cumple, te deja la HU${h.criteriosTask ? " o la Task" : ""} lista para aprobar`;
}

export const nextWords = (ms: number) => {
  const d = new Date(ms);
  const hour = d.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  return `${days === 0 ? "hoy" : days === 1 ? "mañana" : d.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short", ...otherYear(d) })}, ${hour}`;
};
