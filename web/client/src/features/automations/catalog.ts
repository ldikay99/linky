/**
 * El catálogo del editor: el ícono de cada paso, los disparadores y los grupos de la paleta (Disparadores · Condiciones ·
 * Azure · Hojas y Drive · Google Chat · Correo · Avisos · IA), cada uno con su color en el lienzo.
 */
import { STEP_KINDS, type StepKind } from "../../../../shared/work";
import type { IconName } from "../../ui/icons";
import type { DraftWhen } from "./form";

export const STEP_ICON: Record<StepKind, IconName> = {
  estado: "boards",
  entregar: "check",
  asignar: "account",
  mover: "arrowRight",
  fechas: "calendar",
  crear_task: "plus",
  crear_hu: "plus",
  clonar_hu: "copy",
  comentar: "message",
  etiquetar: "tag",
  cerrar: "check",
  cerrar_listas: "steps",
  crear_sprint: "calendar",
  plan: "rows",
  hoja: "sheet",
  pestanas: "sheet",
  hoja_leer: "search",
  hoja_fila: "rows",
  pestana: "copy",
  drive_crear: "fileText",
  drive_copiar: "copy",
  drive_mover: "arrowRight",
  drive_renombrar: "pencil",
  drive_compartir: "people",
  drive_subir: "folder",
  drive_buscar: "search",
  drive_carpeta: "folder",
  correo: "mail",
  recordar: "bell",
  sin_tasks: "people",
  informe_horas: "clock",
  mensaje: "chat",
  revision: "check",
  google_chat: "message",
  revisar_persona: "check",
  pedido: "spark",
  solicitud: "inbox",
};

export type TriggerChoice = "hora" | "cambio" | "nueva" | "sprint" | "regla" | "chat" | "archivo" | "correo" | "solicitud";
export const TRIGGERS: Array<{ id: TriggerChoice; icon: IconName; title: string; text: string; leader?: boolean }> = [
  { id: "hora", icon: "clock", title: "A una hora", text: "Una vez, o ciertos días de la semana (sin festivos)." },
  { id: "cambio", icon: "boards", title: "Cambia de estado", text: "Una HU o Task tuya o de tu equipo pasa a un estado." },
  { id: "nueva", icon: "plus", title: "Me asignan o crean una", text: "Aparece una HU o Task nueva en el sprint." },
  { id: "sprint", icon: "calendar", title: "Empieza o termina un sprint", text: "Su primer o último día, a la hora que digas." },
  { id: "regla", icon: "alert", title: "Se incumple una regla", text: "Una Task tuya se vence, queda sin fechas o sin evidencia." },
  { id: "chat", icon: "message", title: "Pasa algo en Google Chat", text: "Te responden en un hilo, te mencionan o escriben en el espacio del área." },
  { id: "archivo", icon: "sheet", title: "Cambia una hoja o un archivo", text: "Una hoja vinculada, un archivo o una carpeta de Drive." },
  { id: "correo", icon: "mail", title: "Llega un correo", text: "De alguien, con un asunto o con una etiqueta de tu Gmail." },
  { id: "solicitud", icon: "inbox", title: "Llega una solicitud", text: "Alguien de tu equipo te pide una HU o una Task.", leader: true },
];
export const choiceOf = (w: DraftWhen): TriggerChoice => (w.tipo === "una_vez" || w.tipo === "semanal" ? "hora" : w.tipo);

/** Los grupos de pasos en la paleta, en orden, y su tono en el lienzo. El de IA va aparte («Con IA»). */
export const PALETTE: Array<{ grupo: string; tone: string; icon: IconName; kinds: StepKind[] }> = [
  { grupo: "Azure", tone: "azure", icon: "boards", kinds: ["estado", "entregar", "asignar", "mover", "fechas", "crear_task", "crear_hu", "clonar_hu", "comentar", "etiquetar", "cerrar", "cerrar_listas", "crear_sprint"] },
  { grupo: "Hojas y Drive", tone: "drive", icon: "sheet", kinds: ["plan", "hoja", "hoja_leer", "hoja_fila", "pestana", "pestanas", "drive_crear", "drive_copiar", "drive_mover", "drive_renombrar", "drive_compartir", "drive_subir", "drive_buscar", "drive_carpeta"] },
  { grupo: "Google Chat", tone: "chat", icon: "message", kinds: ["google_chat", "revisar_persona", "revision"] },
  { grupo: "Correo", tone: "mail", icon: "mail", kinds: ["correo"] },
  { grupo: "Avisos", tone: "notice", icon: "bell", kinds: ["recordar", "sin_tasks", "informe_horas", "mensaje"] },
  { grupo: "IA", tone: "ai", icon: "spark", kinds: ["pedido", "solicitud"] },
];
const BY_KIND = new Map(PALETTE.flatMap((g) => g.kinds.map((k) => [k, g] as const)));
export const groupOf = (k: StepKind) => BY_KIND.get(k) ?? PALETTE[0];
/** ¿Usa IA? Los del grupo IA: siguen sus «Reglas para la IA». */
export const usesAi = (k: StepKind) => STEP_KINDS[k].grupo === "IA";
