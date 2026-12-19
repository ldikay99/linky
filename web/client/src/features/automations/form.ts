/**
 * El flujo como lo arma la persona en el editor: el mismo borrador que valida y guarda el servidor (shared/work.ts),
 * con lo que hace falta para empezar cada disparador y cada paso.
 */
import { ensureGraph } from "../../../../shared/flowGraph";
import { EMPTY_AI_RULES, EMPTY_CONDITIONS, aiRulesSchema, type AiRules, type AutomationDraft, type StepKind } from "../../../../shared/work";
import { EXAMPLE_TASK_CRITERIA } from "../messages/criteria";
import { stepWords } from "./words";

export type Draft = AutomationDraft;
export type DraftStep = Draft["pasos"][number];
export type DraftWhen = Draft["cuando"];
export type PickedItem = { id: number; titulo: string; estado: string };

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const splitTags = (s: string) => s.split(/[,;]/).map((t) => t.trim()).filter(Boolean);
/** Correos o enlaces escritos uno por línea, o separados por coma o punto y coma. */
export const splitList = (s: string) => s.split(/[\n,;]/).map((t) => t.trim()).filter(Boolean);

/** ¿Hay alguna regla escrita o un permiso distinto del de partida? */
export const hasRules = (r: AiRules) => Boolean(r.contexto.trim() || Object.values(r.formato).some((v) => (typeof v === "string" ? v.trim() : v)) || JSON.stringify(r.puede) !== JSON.stringify(EMPTY_AI_RULES.puede));
export const cloneRules = (r?: unknown): AiRules => {
  const p = aiRulesSchema.safeParse(r ?? {});
  return p.success ? p.data : structuredClone(EMPTY_AI_RULES);
};

const later = () => new Date(Date.now() + 60 * 60_000);

/** Un disparador nuevo, con lo que necesita para empezar. */
export function newTrigger(tipo: DraftWhen["tipo"], was?: DraftWhen): DraftWhen {
  const hora = was && "hora" in was && was.hora ? was.hora : `${pad(later().getHours())}:00`;
  switch (tipo) {
    case "una_vez":
      return { tipo, dia: ymd(later()), hora };
    case "semanal":
      return { tipo, dias: [1, 2, 3, 4, 5], hora, saltarFestivos: true };
    case "cambio":
      return { tipo, objeto: "task", persona: "yo", items: [], a: "entregado" };
    case "nueva":
      return { tipo, objeto: "task", persona: "yo" };
    case "sprint":
      return { tipo, momento: "inicia", hora: "08:00" };
    case "regla":
      return { tipo, reglas: ["A1"] };
    case "solicitud":
      return { tipo };
    case "chat":
      return { tipo, evento: "respuesta", hilo: "revision", de: "cualquiera", contiene: "" };
    case "archivo":
      return { tipo, archivos: [], carpeta: "" };
    case "correo":
      return { tipo, de: "", asunto: "", etiqueta: "" };
  }
}

/** Un paso nuevo del catálogo, con lo que necesita para empezar. */
export function newStep(tipo: StepKind): DraftStep {
  switch (tipo) {
    case "estado":
      return { tipo, a: "en_curso" };
    case "entregar":
      return { tipo, evidencia: "" };
    case "asignar":
      return { tipo, persona: "yo" };
    case "mover":
      return { tipo, sprint: "siguiente" };
    case "fechas":
      return { tipo, dia: "hoy" };
    case "crear_task":
      return { tipo, titulo: "" };
    case "crear_hu":
      return { tipo, titulo: "", descripcion: "", sprint: "actual" };
    case "clonar_hu":
      return { tipo, sprint: "siguiente", conTasks: true };
    case "comentar":
      return { tipo, texto: "" };
    case "etiquetar":
      return { tipo, poner: [], quitar: [] };
    case "cerrar":
    case "plan":
    case "crear_sprint":
    case "cerrar_listas":
      return { tipo };
    case "sin_tasks":
      return { tipo, texto: "Hoy no tienes Tasks en Azure: créalas con su HU, fechas, horas y la etiqueta de tu líder.", donde: "linky" };
    case "informe_horas":
      return { tipo, alcance: "yo", donde: "linky" };
    case "revision":
      return { tipo, publicar: false };
    case "google_chat":
      return { tipo, texto: "", mencionar: false, hilo: "nuevo" };
    case "revisar_persona":
      return { tipo, alDia: "Quedó al día. ¡Gracias!" };
    case "hoja":
      return { tipo, hoja: "", pestana: "", buscar: { columna: "Observación", contiene: "{numero}" }, poner: [{ columna: "", valor: "" }] };
    case "pestanas":
      return { tipo, personas: [] };
    case "recordar":
      return { tipo, texto: "" };
    case "mensaje":
      return { tipo, para: "lider", texto: "" };
    case "pedido":
      return { tipo, texto: "" };
    case "hoja_leer":
      return { tipo, hoja: "", pestana: "", buscar: { columna: "", contiene: "{numero}" } };
    case "hoja_fila":
      return { tipo, hoja: "", pestana: "", valores: [{ columna: "", valor: "" }] };
    case "pestana":
      return { tipo, hoja: "", modelo: "", nombre: "" };
    case "drive_crear":
      return { tipo, plantilla: "", nombre: "", carpeta: "", reemplazos: [] };
    case "drive_copiar":
      return { tipo, archivo: "", nombre: "", carpeta: "" };
    case "drive_mover":
      return { tipo, archivo: "{archivo}", carpeta: "" };
    case "drive_renombrar":
      return { tipo, archivo: "{archivo}", nombre: "" };
    case "drive_compartir":
      return { tipo, archivo: "{archivo}", con: ["lider"], rol: "lector", avisar: false };
    case "drive_subir":
      return { tipo, documento: "horas", formato: "xlsx", carpeta: "", nombre: "" };
    case "drive_buscar":
      return { tipo, carpeta: "", nombre: "" };
    case "drive_carpeta":
      return { tipo, padre: "", nombre: "" };
    case "correo":
      return { tipo, para: ["lider"], cc: [], asunto: "", cuerpo: "", adjunto: "ninguno", formato: "pdf", como: "" };
    case "solicitud":
      return { tipo, criterios: "", criteriosTask: EXAMPLE_TASK_CRITERIA, modo: "preparar", personas: [], sprint: "actual", etiquetas: [], conTasks: false, sinCuenta: "nadie", reglas: structuredClone(EMPTY_AI_RULES) };
  }
}

/** Uno vacío: «a una hora, de lunes a viernes», solo el disparador en el lienzo y sin pasos todavía. */
export function emptyDraft(): Draft {
  return { nombre: "", cuando: newTrigger("semanal"), si: { ...EMPTY_CONDITIONS }, pasos: [], grafo: { inicio: { x: 0, y: 0 }, nodos: [], aristas: [] }, activa: true, sinPreguntar: false, desde: null, hasta: null };
}

/** Lo que llega de afuera (plantilla, otra parte de Linky o una guardada), listo para el editor y con su lienzo. */
export function toDraft(a?: Partial<Draft> | null): Draft {
  const base = emptyDraft();
  if (!a) return base;
  const { grafo, ...rest } = a;
  return ensureGraph({ ...base, ...rest, ...(grafo ? { grafo: structuredClone(grafo) } : { grafo: undefined }), si: { ...EMPTY_CONDITIONS, ...(a.si ?? {}) }, pasos: (a.pasos ?? []).map((p) => structuredClone(p)), cuando: a.cuando ?? base.cuando });
}

const NAMED: Partial<Record<StepKind, string>> = { solicitud: "Atender solicitudes de mi equipo", revision: "Revisión Azure del equipo", google_chat: "Publicar en Google Chat", plan: "Mantener mi pestaña del plan", pestanas: "Crear las pestañas del plan" };
/** Sin nombre escrito, lo dice su primer paso. */
export function autoName(d: Draft): string {
  const first = d.pasos[0];
  return (first ? (NAMED[first.tipo] ?? stepWords(first)) : "Automatización").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** Lo que se guarda: con nombre, sin condiciones vacías y sin pasos a medio llenar que el esquema rechazaría por vacíos. */
export function finalDraft(d: Draft): Draft {
  const si = Object.fromEntries(Object.entries(d.si ?? {}).filter(([, v]) => v !== "" && v !== undefined)) as Draft["si"];
  const out: Draft = { ...d, si, sinPreguntar: Boolean(d.sinPreguntar) };
  return out.nombre?.trim() ? { ...out, nombre: out.nombre.trim() } : { ...out, nombre: autoName(out) };
}
