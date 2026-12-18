/** El editor como lo llena la persona, y su paso a lo que valida y guarda el servidor (shared/work.ts). */
import { EMPTY_AI_RULES, aiRulesSchema, type AiRules, type Automation, type AutomationDraft, type WorkPhase } from "../../../../shared/work";
import { EXAMPLE_TASK_CRITERIA } from "../messages/criteria";
import { changeWords, doWords } from "./words";

export type Kind = AutomationDraft["hacer"]["tipo"];
export type PickedItem = { id: number; titulo: string; estado: string };
type Dated = "inicia_hoy" | "entrega_hoy" | "vencidas" | "cualquiera";

export type Form = {
  nombre: string;
  clase: Kind | null;
  texto: string;
  cuando: "una_vez" | "semanal" | "cambio";
  /** «Cuando cambie de estado»: qué se mira y a qué estado pasa (vacío: cualquier cambio, solo para el plan). */
  cambio: { objeto: "task" | "hu"; persona: string; a: WorkPhase | ""; de: WorkPhase | "" };
  /** Escribir en una hoja: dónde, qué filas y qué poner. */
  hoja: { hoja: string; pestana: string; columna: string; contiene: string; poner: Array<{ columna: string; valor: string }>; solo: WorkPhase | "" };
  dia: string;
  hora: string;
  dias: number[];
  saltarFestivos: boolean;
  que: "filtro" | "items";
  items: PickedItem[];
  filtro: { tipo: "task" | "hu"; estado: WorkPhase; fecha: Dated; persona: string };
  cambios: { estado: WorkPhase | ""; sprint: string; persona: string; etiquetas: string; comentario: string };
  sinPreguntar: boolean;
  desde: string;
  hasta: string;
  criterios: string;
  /** Atender también las Tasks que pidan para una HU que ya existe. */
  atiendeTasks: boolean;
  criteriosTask: string;
  modo: "crear" | "preparar";
  personas: string[];
  /** actual, siguiente o el nombre de un sprint. */
  sprint: string;
  etiquetas: string;
  conTasks: boolean;
  /** «Reglas para la IA» (atender solicitudes y pedirle algo a Linky). */
  reglas: AiRules;
  /** Crear las pestañas del plan: de quiénes (vacío: quien aún no tenga). */
  pestanasPersonas: string[];
  activa: boolean;
};

/** ¿Hay alguna regla escrita o un permiso distinto del de partida? */
export const hasRules = (r: AiRules) => Boolean(r.contexto.trim() || Object.values(r.formato).some((v) => (typeof v === "string" ? v.trim() : v)) || JSON.stringify(r.puede) !== JSON.stringify(EMPTY_AI_RULES.puede));
const cloneRules = (r?: unknown): AiRules => {
  const p = aiRulesSchema.safeParse(r ?? {});
  return p.success ? p.data : structuredClone(EMPTY_AI_RULES);
};

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const splitTags = (s: string) => s.split(/[,;]/).map((t) => t.trim()).filter(Boolean);

export function toForm(a?: Partial<AutomationDraft> | null, vistas: Automation["vistas"] = []): Form {
  const now = new Date(Date.now() + 60 * 60_000);
  const c = a?.cuando;
  const h = a?.hacer;
  const f: Form = {
    nombre: a?.nombre ?? "",
    clase: h?.tipo ?? null,
    texto: "",
    cuando: c?.tipo === "una_vez" ? "una_vez" : c?.tipo === "semanal" ? "semanal" : c?.tipo === "cambio" ? "cambio" : "una_vez",
    cambio: c?.tipo === "cambio" ? { objeto: c.objeto ?? "task", persona: c.persona ?? "yo", a: c.a ?? "", de: c.de ?? "" } : { objeto: "task", persona: "yo", a: "entregado", de: "" },
    hoja: { hoja: "", pestana: "", columna: "Observación", contiene: "{numero}", poner: [{ columna: "", valor: "" }], solo: "" },
    dia: c?.tipo === "una_vez" ? c.dia : ymd(now),
    hora: c && (c.tipo === "una_vez" || c.tipo === "semanal") ? c.hora : `${pad(now.getHours())}:00`,
    dias: c?.tipo === "semanal" ? [...c.dias] : [1, 2, 3, 4, 5],
    saltarFestivos: c?.tipo === "semanal" ? (c.saltarFestivos ?? true) : true,
    que: "filtro",
    items: [],
    filtro: { tipo: "task", estado: "planeado", fecha: "inicia_hoy", persona: "yo" },
    cambios: { estado: "en_curso", sprint: "", persona: "", etiquetas: "", comentario: "" },
    sinPreguntar: a?.sinPreguntar ?? false,
    desde: a?.desde ?? "",
    hasta: a?.hasta ?? "",
    criterios: "",
    atiendeTasks: false,
    criteriosTask: EXAMPLE_TASK_CRITERIA,
    modo: "preparar",
    personas: [],
    sprint: "actual",
    etiquetas: "",
    conTasks: false,
    reglas: cloneRules(h?.tipo === "solicitud" || h?.tipo === "pedido" ? h.reglas : undefined),
    pestanasPersonas: h?.tipo === "pestanas" ? [...(h.personas ?? [])] : [],
    activa: a?.activa ?? true,
  };
  if (h?.tipo === "recordar" || h?.tipo === "pedido") f.texto = h.texto;
  if (h?.tipo === "azure") f.cambios = { estado: h.cambios.estado ?? "", sprint: h.cambios.sprint ?? "", persona: h.cambios.persona ?? "", etiquetas: (h.cambios.etiquetas ?? []).join(", "), comentario: h.cambios.comentario ?? "" };
  if (h?.tipo === "hoja") f.hoja = { hoja: h.hoja, pestana: h.pestana ?? "", columna: h.buscar.columna, contiene: h.buscar.contiene ?? "{numero}", poner: h.poner.map((p) => ({ columna: p.columna, valor: p.valor })), solo: h.solo ?? "" };
  if ((h?.tipo === "azure" || h?.tipo === "hoja") && h.que) {
    if ("items" in h.que) {
      f.que = "items";
      f.items = h.que.items.map((id) => vistas.find((v) => v.id === id) ?? { id, titulo: "", estado: "" });
    } else f.filtro = { ...f.filtro, ...h.que.filtro };
  }
  if (h?.tipo === "solicitud") Object.assign(f, { criterios: h.criterios, atiendeTasks: Boolean(h.criteriosTask), criteriosTask: h.criteriosTask || EXAMPLE_TASK_CRITERIA, modo: h.modo ?? "preparar", personas: h.personas ?? [], sprint: h.sprint ?? "actual", etiquetas: (h.etiquetas ?? []).join(", "), conTasks: h.conTasks ?? false });
  return f;
}

/** Sin nombre escrito, lo dice lo que hace. */
export function autoName(d: AutomationDraft): string {
  const h = d.hacer;
  const s =
    h.tipo === "azure"
      ? changeWords(h.cambios)
      : h.tipo === "solicitud"
        ? "Atender solicitudes de mi equipo"
        : h.tipo === "revision"
          ? "Revisión Azure del equipo"
          : h.tipo === "hoja"
            ? `Actualizar la hoja ${h.hoja}`
            : h.tipo === "plan"
              ? "Mantener mi pestaña del plan"
              : h.tipo === "pestanas"
                ? "Crear las pestañas del plan"
                : h.texto;
  return (s || doWords(h)).replace(/\s+/g, " ").trim().slice(0, 80);
}

export function toDraft(f: Form): AutomationDraft {
  // Con «cuando cambie de estado», lo que cambia son las que cambiaron: no se eligen aparte.
  const que = f.cuando === "cambio" ? undefined : f.que === "items" ? { items: f.items.map((i) => i.id) } : { filtro: f.filtro };
  const hacer: AutomationDraft["hacer"] =
    f.clase === "azure"
      ? {
          tipo: "azure",
          que,
          cambios: {
            ...(f.cambios.estado ? { estado: f.cambios.estado } : {}),
            ...(f.cambios.sprint.trim() ? { sprint: f.cambios.sprint.trim() } : {}),
            ...(f.cambios.persona.trim() ? { persona: f.cambios.persona.trim() } : {}),
            ...(splitTags(f.cambios.etiquetas).length ? { etiquetas: splitTags(f.cambios.etiquetas) } : {}),
            ...(f.cambios.comentario.trim() ? { comentario: f.cambios.comentario.trim() } : {}),
          },
        }
      : f.clase === "solicitud"
        ? { tipo: "solicitud", criterios: f.criterios, criteriosTask: f.atiendeTasks ? f.criteriosTask : "", modo: f.modo, personas: f.personas, sprint: f.sprint, etiquetas: splitTags(f.etiquetas), conTasks: f.conTasks, reglas: f.reglas }
        : f.clase === "revision"
          ? { tipo: "revision" }
          : f.clase === "plan"
            ? { tipo: "plan" }
            : f.clase === "pestanas"
              ? { tipo: "pestanas", personas: f.pestanasPersonas }
          : f.clase === "hoja"
            ? {
                tipo: "hoja",
                hoja: f.hoja.hoja,
                pestana: f.hoja.pestana,
                que,
                ...(f.hoja.solo ? { solo: f.hoja.solo } : {}),
                buscar: { columna: f.hoja.columna, contiene: f.hoja.contiene || "{numero}" },
                poner: f.hoja.poner.filter((p) => p.columna.trim()),
              }
            : f.clase === "pedido"
              ? { tipo: "pedido", texto: f.texto, ...(hasRules(f.reglas) ? { reglas: f.reglas } : {}) }
              : { tipo: "recordar", texto: f.texto };
  const draft: AutomationDraft = {
    nombre: f.nombre.trim(),
    cuando:
      f.clase === "solicitud"
        ? { tipo: "solicitud" }
        : f.cuando === "cambio" && f.clase === "plan"
          ? { tipo: "cambio", objeto: "task", persona: "yo" }
          : f.cuando === "cambio"
            ? { tipo: "cambio", objeto: f.cambio.objeto, persona: f.cambio.persona, ...(f.cambio.a ? { a: f.cambio.a } : {}), ...(f.cambio.de ? { de: f.cambio.de } : {}) }
          : f.cuando === "una_vez"
            ? { tipo: "una_vez", dia: f.dia, hora: f.hora }
            : { tipo: "semanal", dias: f.dias, hora: f.hora, saltarFestivos: f.saltarFestivos },
    hacer,
    activa: f.activa,
    sinPreguntar: (f.clase === "azure" || f.clase === "hoja" || f.clase === "plan" || f.clase === "pestanas") && f.sinPreguntar,
    desde: f.desde || null,
    hasta: f.hasta || null,
  };
  return draft.nombre ? draft : { ...draft, nombre: autoName(draft) };
}
