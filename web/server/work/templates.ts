/**
 * Plantillas de automatización. Las de fábrica son datos del servidor: se ven y se usan, no se cambian ni se borran.
 * Las propias se guardan cifradas en la base; las de un líder pueden ser compartidas con su equipo, que las ve y las usa
 * (cada persona recibe una copia cifrada con la clave del líder). En la interfaz, «Usar» abre el editor lleno con la
 * plantilla: la persona la revisa, la cambia si quiere y al guardar queda su automatización (ligada a la plantilla). El
 * asistente la usa tal cual, con el día y la hora si le faltan.
 */
import type { FastifyInstance } from "fastify";
import { EXAMPLE_TASK_CRITERIA, exampleCriteria } from "../../shared/criteria.js";
import { leadsTeam, roleCan, type Tenancy } from "../../shared/roles.js";
import { STEP_KINDS, WorkSchemas, automationSchema, type AutomationDraft, type AutomationInput, type AutomationTemplate, type StepKind, type TemplateGap, type TemplatesView, TEMPLATE_ICONS } from "../../shared/work.js";
import type { Ai } from "../ai/providers.js";
import { expected } from "../errors.js";
import { parse } from "../http.js";
import type { Store, UserRow } from "../store/db.js";
import type { TemplateBody, TemplateRow } from "../store/work.js";
import type { AreaChat } from "./areaChat.js";
import type { Automations } from "./automations.js";
import type { Live } from "./live.js";
import { nextRun } from "./when.js";

type Icon = (typeof TEMPLATE_ICONS)[number];
/** `pide`: lo que la persona pone al usarla (la carpeta de Drive o la hoja que se mira); en el borrador va vacío. `persona`: solo para quien no lidera (el líder tiene la suya). */
type Factory = { id: string; icono: Icon; titulo: string; texto: string; leader?: boolean; persona?: boolean; ai?: boolean; multi?: boolean; /** Lee el espacio: solo si la cuenta del área está conectada. */ chat?: boolean; pide?: Array<"carpeta" | "hoja">; draft: AutomationDraft };

const week = { tipo: "semanal" as const, dias: [1, 2, 3, 4, 5], saltarFestivos: true };
const GONE = "Esa plantilla ya no existe.";
const MAX_PER_USER = 60;
const SYNC_MS = 5 * 60_000;

/** Las de fábrica: puntos de partida que sirven a cualquiera. «Usar» abre el editor ya lleno con ellas. */
export const FACTORY: Factory[] = [
  {
    id: "arrancar",
    icono: "play",
    titulo: "Arrancar mis Tasks del día",
    texto: "Cada mañana pasa a En curso las que empiezan hoy.",
    draft: { nombre: "Arrancar mis Tasks del día", cuando: { ...week, hora: "08:30" }, si: { tipo: "task", estados: ["planeado"], fecha: "inicia_hoy", persona: "yo" }, pasos: [{ tipo: "estado", a: "en_curso" }] },
  },
  {
    id: "entregar-dia",
    icono: "check",
    titulo: "Entregar las Tasks del día con aviso",
    texto: "A las 17:30, las que entregan hoy pasan a Entregado con su evidencia y te avisa.",
    draft: {
      nombre: "Entregar las Tasks del día",
      cuando: { ...week, hora: "17:30" },
      si: { tipo: "task", estados: ["en_curso"], fecha: "entrega_hoy", persona: "yo" },
      pasos: [
        { tipo: "entregar", evidencia: "Artefactos: {titulo}" },
        { tipo: "recordar", texto: "Entregué {numero} «{titulo}»: revisa que la evidencia y las horas reales estén completas." },
      ],
    },
  },
  {
    id: "vencida",
    icono: "bell",
    titulo: "Avisarme si una Task se vence",
    texto: "Cuando una Task tuya pase su entrega planeada sin entregar (regla A1), te avisa.",
    draft: { nombre: "Avisarme si una Task se vence", cuando: { tipo: "regla", reglas: ["A1"] }, pasos: [{ tipo: "recordar", texto: "La Task {numero} «{titulo}» se venció: entrégala o cambia su fecha." }] },
  },
  {
    id: "evidencia",
    icono: "bell",
    titulo: "Avisarme si falta evidencia",
    texto: "Cuando una Task entregada quede sin evidencia (regla E1), te avisa para que la subas.",
    draft: { nombre: "Avisarme si falta evidencia", cuando: { tipo: "regla", reglas: ["E1"] }, pasos: [{ tipo: "recordar", texto: "A la Task {numero} «{titulo}» le falta la evidencia: sube un enlace o una captura." }] },
  },
  {
    id: "entregar",
    icono: "check",
    titulo: "Recordarme entregar",
    texto: "A las 17:00, para cerrar el día con las Tasks al día.",
    draft: { nombre: "Recordarme entregar", cuando: { ...week, hora: "17:00" }, pasos: [{ tipo: "recordar", texto: "Revisa las Tasks con entrega hoy: sube la evidencia y pásalas a Entregado." }] },
  },
  {
    id: "registrar",
    icono: "bell",
    titulo: "Recordarme registrar el día",
    texto: "Antes de salir, para dejar Ripor y Azure completos.",
    draft: { nombre: "Recordarme registrar el día", cuando: { ...week, hora: "17:30" }, pasos: [{ tipo: "recordar", texto: "Registra tu día en Ripor y deja Azure al día." }] },
  },
  {
    id: "resumen",
    icono: "chat",
    titulo: "Resumen del sprint los lunes",
    texto: "Linky te dice cómo va y qué tienes para la semana.",
    ai: true,
    draft: { nombre: "Resumen del sprint", cuando: { tipo: "semanal", dias: [1], hora: "08:00", saltarFestivos: true }, pasos: [{ tipo: "pedido", texto: "Dime cómo va mi sprint: qué entregué, qué tengo en curso, qué está atrasado y qué me toca esta semana. Sin cambiar nada." }] },
  },
  {
    id: "plan",
    icono: "sheet",
    titulo: "Mantener mi pestaña del plan",
    texto: "Cuando cambian tus Tasks, Linky pone al día tu pestaña del plan del área.",
    draft: { nombre: "Mantener mi pestaña del plan", cuando: { tipo: "cambio", objeto: "task", persona: "yo" }, pasos: [{ tipo: "plan" }] },
  },
  {
    id: "clonar",
    icono: "boards",
    titulo: "Clonar mis HU al iniciar el sprint",
    texto: "El primer día de cada sprint, las HU que siguen abiertas del sprint anterior pasan al nuevo con sus Tasks pendientes.",
    leader: true,
    draft: {
      nombre: "Clonar mis HU al iniciar el sprint",
      cuando: { tipo: "sprint", momento: "inicia", hora: "08:00" },
      si: { tipo: "hu", estados: ["planeado", "en_curso"], persona: "yo", sprint: "anterior" },
      pasos: [{ tipo: "clonar_hu", sprint: "actual", conTasks: true }],
    },
  },
  {
    id: "solicitudes",
    icono: "inbox",
    titulo: "Atender solicitudes de mi equipo",
    texto: "Si la solicitud cumple tus criterios, Linky prepara o crea la HU o la Task.",
    leader: true,
    ai: true,
    multi: true,
    draft: { nombre: "Atender solicitudes de mi equipo", cuando: { tipo: "solicitud" }, pasos: [{ tipo: "solicitud", criterios: exampleCriteria(), criteriosTask: EXAMPLE_TASK_CRITERIA, modo: "preparar" }] },
  },
  {
    id: "pestanas",
    icono: "sheet",
    titulo: "Crear las pestañas del plan",
    texto: "Cada mañana, la pestaña de quien llegue a tu equipo, desde la pestaña modelo.",
    leader: true,
    draft: { nombre: "Crear las pestañas del plan", cuando: { ...week, hora: "07:30" }, pasos: [{ tipo: "pestanas" }] },
  },
  {
    id: "avisar-entregas",
    icono: "chat",
    titulo: "Avisar al espacio lo que entrego",
    texto: "Cuando una Task tuya pasa a Entregado, lo publica en el espacio de Google Chat de tu equipo.",
    draft: { nombre: "Avisar al espacio lo que entrego", cuando: { tipo: "cambio", objeto: "task", persona: "yo", a: "entregado" }, pasos: [{ tipo: "google_chat", texto: "Entregué la {numero} «{titulo}»." }] },
  },
  {
    id: "sin-tasks",
    icono: "bell",
    titulo: "Recordarme si no tengo Tasks hoy",
    texto: "Días hábiles a las 9:00: si no tienes ninguna Task para hoy en el sprint, te avisa.",
    draft: { nombre: "Recordarme si no tengo Tasks hoy", cuando: { ...week, hora: "09:00" }, pasos: [{ tipo: "sin_tasks", donde: "linky" }] },
  },
  {
    id: "mis-horas",
    icono: "clock",
    titulo: "Mi informe de horas de la semana",
    texto: "Los viernes a las 15:00: tus horas de Azure contra Ripor y contra la jornada, y qué días revisar.",
    draft: { nombre: "Mi informe de horas de la semana", cuando: { tipo: "semanal", dias: [5], hora: "15:00", saltarFestivos: true }, pasos: [{ tipo: "informe_horas", alcance: "yo", donde: "linky" }] },
  },
  {
    id: "sprint-siguiente",
    icono: "boards",
    titulo: "Crear el sprint siguiente y clonar las HU de mi equipo",
    texto: "El último día de cada sprint: crea el que sigue (si no existe) y copia ahí las HU abiertas de tu equipo con sus Tasks pendientes, con tu permiso.",
    leader: true,
    draft: {
      nombre: "Sprint siguiente con las HU del equipo",
      cuando: { tipo: "sprint", momento: "termina", hora: "16:00" },
      si: { tipo: "hu", estados: ["planeado", "en_curso"], persona: "equipo", sprint: "actual" },
      pasos: [{ tipo: "crear_sprint" }, { tipo: "clonar_hu", sprint: "siguiente", conTasks: true }],
    },
  },
  {
    id: "cerrar-listas",
    icono: "check",
    titulo: "Cerrar las listas para cerrar",
    texto: "Días hábiles a las 17:00: prepara el cierre de las Tasks de tu equipo entregadas que cumplen todas las reglas; las cierras con tu permiso.",
    leader: true,
    draft: { nombre: "Cerrar las listas para cerrar", cuando: { ...week, hora: "17:00" }, pasos: [{ tipo: "cerrar_listas" }] },
  },
  {
    id: "sin-tasks-equipo",
    icono: "bell",
    titulo: "Recordar a quien de mi equipo no tiene Tasks hoy",
    texto: "Días hábiles a las 9:30: un mensaje en Linky a cada quien sin Tasks para hoy y uno en el espacio mencionándoles.",
    leader: true,
    draft: { nombre: "Recordar a quien no tiene Tasks hoy", cuando: { ...week, hora: "09:30" }, pasos: [{ tipo: "sin_tasks", donde: "ambos" }] },
  },
  {
    id: "horas-equipo",
    icono: "clock",
    titulo: "Informe semanal de horas del equipo al espacio",
    texto: "Los viernes a las 16:00: las horas de cada persona de tu equipo, Azure contra Ripor y contra la jornada, en el espacio de Google Chat.",
    leader: true,
    draft: { nombre: "Informe semanal de horas del equipo", cuando: { tipo: "semanal", dias: [5], hora: "16:00", saltarFestivos: true }, pasos: [{ tipo: "informe_horas", alcance: "equipo", donde: "chat" }] },
  },
  {
    id: "solicitudes-chat",
    icono: "inbox",
    titulo: "Atender las solicitudes que me hacen en Google Chat",
    texto: "Cuando alguien de tu equipo te menciona en el espacio pidiendo una HU o una Task, Linky la revisa con tus criterios y le responde en Mensajes y en el hilo.",
    leader: true,
    ai: true,
    multi: true,
    chat: true,
    draft: { nombre: "Atender las solicitudes de Google Chat", cuando: { tipo: "chat", evento: "mencion", de: "equipo" }, pasos: [{ tipo: "solicitud", criterios: exampleCriteria(), criteriosTask: EXAMPLE_TASK_CRITERIA, modo: "preparar" }] },
  },
  {
    id: "revision-espacio",
    icono: "chat",
    titulo: "Revisión Azure del equipo al espacio cada mañana",
    texto: "Días hábiles a las 8:00, sin festivos: el mensaje de cada persona en su hilo, tus listas para cerrar y el general, en el espacio del equipo.",
    leader: true,
    draft: { nombre: "Revisión Azure del equipo al espacio", cuando: { ...week, hora: "08:00" }, pasos: [{ tipo: "revision", publicar: true }] },
  },
  {
    id: "confirmar-correccion",
    icono: "chat",
    titulo: "Confirmar en mi hilo cuando digo que ya corregí",
    texto: "Cuando escribes «corregí» en tu hilo de la Revisión Azure, Linky revisa tus reglas otra vez y te responde ahí si quedó al día o qué falta.",
    chat: true,
    draft: { nombre: "Confirmar en mi hilo cuando digo que ya corregí", cuando: { tipo: "chat", evento: "respuesta", hilo: "mios", contiene: "corregí" }, pasos: [{ tipo: "revisar_persona" }], sinPreguntar: true },
  },
  {
    id: "mencion",
    icono: "bell",
    titulo: "Avisarme cuando me mencionan en el espacio",
    texto: "Un aviso en Linky con quién te mencionó en Google Chat y qué dijo.",
    chat: true,
    draft: { nombre: "Avisarme cuando me mencionan", cuando: { tipo: "chat", evento: "mencion" }, pasos: [{ tipo: "recordar", texto: "{autor} te mencionó en Google Chat: {mensaje}" }] },
  },
  {
    id: "responder-revision",
    icono: "chat",
    titulo: "Responder en el hilo cuando alguien de mi equipo corrige",
    texto: "Cuando alguien de tu equipo responde en su hilo de la Revisión Azure, Linky vuelve a revisarle y le contesta ahí si quedó al día o qué le falta.",
    leader: true,
    chat: true,
    draft: { nombre: "Responder en el hilo de la revisión", cuando: { tipo: "chat", evento: "respuesta", hilo: "revision", de: "equipo" }, pasos: [{ tipo: "revisar_persona" }], sinPreguntar: true },
  },
  {
    id: "revision",
    icono: "check",
    titulo: "Revisión Azure del equipo",
    texto: "Cada mañana, el mensaje de cada persona y las listas para cerrar.",
    leader: true,
    draft: { nombre: "Revisión Azure del equipo", cuando: { ...week, hora: "08:00" }, pasos: [{ tipo: "revision" }] },
  },
  // ---- Drive, hojas y correo: la versión de cada persona y, cuando aplica, la del líder
  {
    id: "informe-horas-drive",
    icono: "folder",
    titulo: "Mi informe de horas a una carpeta de Drive",
    texto: "Cada viernes, tu informe de horas del sprint en PDF, en la carpeta que digas.",
    persona: true,
    pide: ["carpeta"],
    draft: { nombre: "Mi informe de horas a Drive", cuando: { tipo: "semanal", dias: [5], hora: "16:00", saltarFestivos: true }, pasos: [{ tipo: "drive_subir", documento: "horas", formato: "pdf", carpeta: "", nombre: "" }, { tipo: "recordar", texto: "Tu informe de horas quedó en Drive: {enlace}" }] },
  },
  {
    id: "informe-horas-equipo",
    icono: "folder",
    titulo: "Informe semanal de horas del equipo a una carpeta de Drive",
    texto: "Cada viernes, las horas de cada persona de tu equipo en Excel, en la carpeta del equipo, y te deja el enlace.",
    leader: true,
    pide: ["carpeta"],
    draft: { nombre: "Informe de horas del equipo a Drive", cuando: { tipo: "semanal", dias: [5], hora: "16:00", saltarFestivos: true }, pasos: [{ tipo: "drive_subir", documento: "horas_equipo", formato: "xlsx", carpeta: "", nombre: "" }, { tipo: "recordar", texto: "El informe de horas del equipo quedó en Drive: {enlace}" }] },
  },
  {
    id: "plan-al-entregar",
    icono: "sheet",
    titulo: "Actualizar el plan del área al entregar una Task",
    texto: "Cuando entregas una Task, Linky pone al día tu pestaña del plan del área (su semana queda en terminado).",
    draft: { nombre: "Actualizar el plan al entregar", cuando: { tipo: "cambio", objeto: "task", persona: "yo", items: [], a: "entregado" }, pasos: [{ tipo: "plan" }] },
  },
  {
    id: "plan-equipo-al-entregar",
    icono: "sheet",
    titulo: "Marcar en la hoja del equipo lo que entregan",
    texto: "Cuando alguien de tu equipo entrega una Task, en la fila con su número pone «Entregada» en la hoja que digas.",
    leader: true,
    pide: ["hoja"],
    draft: { nombre: "Marcar lo que entrega el equipo", cuando: { tipo: "cambio", objeto: "task", persona: "equipo", items: [], a: "entregado" }, pasos: [{ tipo: "hoja", hoja: "", pestana: "", buscar: { columna: "Task", contiene: "{numero}" }, poner: [{ columna: "Estado", valor: "Entregada" }] }] },
  },
  {
    id: "hu-desde-hoja",
    icono: "sheet",
    titulo: "Crear HU desde una hoja de pedidos",
    texto: "Cuando agregan un pedido en la hoja que digas, crea la HU con el formato del área (CECO, servicio y técnico de la fila) y escribe en la fila su número, título, sprint, estado y etiquetas.",
    leader: true,
    pide: ["hoja"],
    draft: {
      nombre: "HU desde la hoja de pedidos",
      cuando: { tipo: "archivo", archivos: [], carpeta: "" },
      pasos: [
        { tipo: "hoja_leer", hoja: "", pestana: "", buscar: { columna: "ID Azure", vacia: true } },
        { tipo: "crear_hu", titulo: "{fila:Título}", sprint: "actual", ceco: "{fila:CECO}", servicio: "{fila:Servicio}", persona: "{fila:Correo}", codigo: "{fila:Código}" },
        {
          tipo: "hoja",
          hoja: "",
          pestana: "",
          filas: "leida",
          poner: [
            { columna: "ID Azure", valor: "{nueva:numero}" },
            { columna: "Título HU", valor: "{nueva:titulo}" },
            { columna: "Sprint", valor: "{nueva:sprint}" },
            { columna: "Estado", valor: "{nueva:estado}" },
            { columna: "Etiqueta", valor: "{nueva:etiquetas}" },
          ],
        },
      ],
    },
  },
  {
    id: "evidencia-drive",
    icono: "folder",
    titulo: "Guardar la evidencia de cada Task entregada en Drive",
    texto: "Cuando entregas una Task, su evidencia queda en PDF en la carpeta que digas y el enlace en un comentario de la Task.",
    persona: true,
    pide: ["carpeta"],
    draft: { nombre: "Evidencia de mis Tasks a Drive", cuando: { tipo: "cambio", objeto: "task", persona: "yo", items: [], a: "entregado" }, pasos: [{ tipo: "drive_subir", documento: "evidencia", formato: "pdf", carpeta: "", nombre: "" }, { tipo: "comentar", texto: "Evidencia en Drive: {enlace}" }] },
  },
  {
    id: "evidencia-equipo-drive",
    icono: "folder",
    titulo: "Guardar la evidencia de lo que entrega el equipo en Drive",
    texto: "Cuando alguien de tu equipo entrega una Task, su evidencia queda en PDF en la carpeta del equipo.",
    leader: true,
    pide: ["carpeta"],
    draft: { nombre: "Evidencia del equipo a Drive", cuando: { tipo: "cambio", objeto: "task", persona: "equipo", items: [], a: "entregado" }, pasos: [{ tipo: "drive_subir", documento: "evidencia", formato: "pdf", carpeta: "", nombre: "" }] },
  },
  {
    id: "hoja-cambio",
    icono: "bell",
    titulo: "Avisarme cuando cambie una hoja",
    texto: "Cuando alguien cambie la hoja o el archivo que digas, te avisa con su enlace.",
    pide: ["hoja"],
    draft: { nombre: "Avisarme cuando cambie la hoja", cuando: { tipo: "archivo", archivos: [], carpeta: "" }, pasos: [{ tipo: "recordar", texto: "Cambió «{nombre}»: {enlace}" }] },
  },
  {
    id: "hoja-cambio-equipo",
    icono: "chat",
    titulo: "Avisarle a mi equipo cuando cambie una hoja",
    texto: "Cuando cambie la hoja que digas, le escribe a tu equipo con su enlace.",
    leader: true,
    multi: true,
    pide: ["hoja"],
    draft: { nombre: "Avisar al equipo cuando cambie la hoja", cuando: { tipo: "archivo", archivos: [], carpeta: "" }, pasos: [{ tipo: "mensaje", para: "equipo", texto: "Cambió «{nombre}»: {enlace}" }] },
  },
];

/** Pone en el borrador de una plantilla la carpeta o la hoja que pide (donde va vacía). */
export function withGaps(draft: AutomationDraft, extra: { carpeta?: string; hoja?: string }): AutomationDraft {
  const c = extra.carpeta?.trim(), h = extra.hoja?.trim();
  const cuando = draft.cuando.tipo === "archivo" && h && !draft.cuando.archivos?.length && !draft.cuando.carpeta ? { ...draft.cuando, archivos: [h] } : draft.cuando;
  const pasos = draft.pasos.map((p) => {
    const q = { ...p } as Record<string, unknown>;
    for (const k of ["carpeta", "padre"]) if (c && k in q && q[k] === "" && (p.tipo === "drive_subir" || p.tipo === "drive_mover" || p.tipo === "drive_carpeta")) q[k] = c;
    if (h && "hoja" in q && q.hoja === "") q.hoja = h;
    return q as typeof p;
  });
  return { ...draft, cuando, pasos };
}

const FACTORY_PREFIX = "fabrica:";
const nameOf = (u: UserRow) => u.name || u.email || "Sin nombre";

export type Templates = ReturnType<typeof createTemplates>;

export function createTemplates(deps: { store: Store; automations: Automations; live: Live; ai: Ai; tenancy: Tenancy; now?: () => number; area?: () => AreaChat | undefined }) {
  const { store, automations, live } = deps;
  const now = deps.now ?? Date.now;
  const synced = new Map<string, number>();
  const changed = (userId: string) => live.publish(userId, { tipo: "cambio", de: "automatizaciones" });
  /** Comparte con su equipo quien lo tiene en el servidor del área. */
  const shares = (u: UserRow) => deps.tenancy === "multi" && roleCan(u.role).teamView;

  /** Lo que hay que decir para usarla hoy. */
  const gaps = (d: AutomationInput): TemplateGap[] => (d.cuando.tipo === "una_vez" && nextRun(d, now()) === null ? ["dia", "hora"] : []);

  /** Lo de fábrica que esta persona puede usar (por su rol, el modo del servidor y si hay IA). */
  const fits = (f: Factory, area: boolean) => (!f.multi || deps.tenancy === "multi") && (!f.ai || Boolean(deps.ai.model)) && (!f.chat || area);
  function factoryFor(u: UserRow, area: boolean) {
    const can = roleCan(u.role);
    return FACTORY.filter((f) => (!f.leader || can.teamView) && (!f.persona || !can.teamView) && fits(f, area));
  }
  /** Las de líder que alguien sin equipo ve (con candado) para saber qué puede pedirle a su líder. */
  const leaderOnly = (u: UserRow, area: boolean) => (roleCan(u.role).teamView ? [] : FACTORY.filter((f) => f.leader && fits(f, area)));
  /** Para quién es una propia o compartida: de líder si usa algo que solo hace el líder. */
  const forWhom = (d: AutomationDraft): AutomationTemplate["para"] => (d.pasos.some((p) => STEP_KINDS[p.tipo].lider) || d.cuando.tipo === "solicitud" ? "lider" : "ti");

  /** Su equipo: a quien tiene a cargo; un admin, a todas las personas. */
  async function team(u: UserRow): Promise<string[]> {
    const can = roleCan(u.role);
    return (await store.listUsers()).filter((x) => x.id !== u.id && !x.disabledAt && (can.everyone || x.leaderId === u.id)).map((x) => x.id);
  }
  /** Las copias de su equipo quedan como la plantilla está hoy (y llegan a quien entró al equipo después). */
  async function syncShares(u: UserRow, t: TemplateRow) {
    const { compartida, ...copy } = t.body;
    await store.setTemplateShares(u.id, t.id, compartida && shares(u) ? await team(u) : [], copy);
  }

  async function list(u: UserRow): Promise<TemplatesView> {
    const [mine, received, autos] = await Promise.all([store.templates(u.id), store.templateShares(u.id), store.automations(u.id)]);
    const used = new Set(autos.map((a) => a.body.plantilla).filter(Boolean));
    // Quien entró a su equipo después también las recibe: se ponen al día cada pocos minutos, al mirarlas.
    if (shares(u) && now() - (synced.get(u.id) ?? 0) > SYNC_MS) {
      synced.set(u.id, now());
      for (const t of mine.filter((x) => x.body.compartida)) await syncShares(u, t);
    }
    const area = Boolean(await deps.area?.()?.ready());
    const out: AutomationTemplate[] = factoryFor(u, area).map((f) => {
      // La que pide una carpeta o una hoja no está completa hasta que la persona la pone.
      const falta = f.pide?.length ? [...f.pide] : gaps(automationSchema.parse(f.draft));
      return { id: `${FACTORY_PREFIX}${f.id}`, origen: "fabrica", titulo: f.titulo, texto: f.texto, icono: f.icono, draft: f.draft, falta, usada: used.has(`${FACTORY_PREFIX}${f.id}`), para: f.leader ? "lider" : "ti" };
    });
    for (const t of mine) out.push({ id: t.id, origen: "mia", titulo: t.body.titulo, texto: t.body.texto, icono: t.body.icono as Icon, draft: t.body.draft, compartida: t.body.compartida, falta: gaps(t.body.draft), usada: used.has(t.id), para: forWhom(t.body.draft) });
    // Solo vale lo que compartió quien sigue siendo su líder (o un admin).
    const people = new Map((await store.listUsers()).map((x) => [x.id, x]));
    for (const s of received) {
      const from = people.get(s.fromUser);
      if (!from || from.disabledAt || !(u.leaderId === from.id || (leadsTeam(from.role) && roleCan(from.role).everyone))) continue;
      out.push({ id: s.templateId, origen: "compartida", titulo: s.body.titulo, texto: s.body.texto, icono: s.body.icono as Icon, draft: s.body.draft, de: nameOf(from), falta: gaps(s.body.draft), usada: used.has(s.templateId), para: forWhom(s.body.draft) });
    }
    const locked: AutomationTemplate[] = leaderOnly(u, area).map((f) => ({ id: `${FACTORY_PREFIX}${f.id}`, origen: "fabrica", titulo: f.titulo, texto: f.texto, icono: f.icono, draft: f.draft, falta: [], usada: false, para: "lider", bloqueo: "Solo líder: la usa quien tiene equipo. Si te sirve, pídesela a tu líder." }));
    return { plantillas: out, comparte: shares(u), ...(locked.length ? { deLider: locked } : {}) };
  }

  /** Una que la persona puede usar: de fábrica, suya o compartida con ella. */
  async function find(u: UserRow, id: string): Promise<AutomationTemplate> {
    const t = (await list(u)).plantillas.find((x) => x.id === id);
    if (!t) throw expected(GONE, 404);
    return t;
  }
  async function mineRow(u: UserRow, id: string): Promise<TemplateRow> {
    const t = await store.template(u.id, id);
    if (!t) throw expected(id.startsWith(FACTORY_PREFIX) ? "Las plantillas de fábrica no se cambian: duplícala para hacer la tuya." : GONE, id.startsWith(FACTORY_PREFIX) ? 409 : 404);
    return t;
  }

  /** La automatización que crea, con lo que faltaba. */
  async function draftFor(u: UserRow, id: string, extra: { dia?: string; hora?: string; carpeta?: string; hoja?: string } = {}): Promise<{ template: AutomationTemplate; input: AutomationInput }> {
    const template = await find(u, id);
    if (template.falta.includes("carpeta") && !extra.carpeta?.trim()) throw expected("Di la carpeta de Drive (su enlace) donde va.", 409);
    if (template.falta.includes("hoja") && !extra.hoja?.trim()) throw expected("Di qué hoja o archivo de Drive (su nombre o enlace).", 409);
    const base = automationSchema.parse(withGaps(template.draft, extra));
    if (template.falta.includes("dia") && !(extra.dia && extra.hora)) throw expected("Di el día y la hora en que debe correr.", 409);
    const cuando = base.cuando.tipo === "una_vez" && extra.dia && extra.hora ? { ...base.cuando, dia: extra.dia, hora: extra.hora } : base.cuando.tipo !== "una_vez" && extra.hora && "hora" in base.cuando ? { ...base.cuando, hora: extra.hora } : base.cuando;
    return { template, input: automationSchema.parse({ ...base, cuando, activa: true }) };
  }

  /** La automatización de la persona, suya y ligada a la plantilla: la que revisó en el editor o la plantilla tal cual. */
  async function use(u: UserRow, id: string, extra: { dia?: string; hora?: string; carpeta?: string; hoja?: string; draft?: AutomationInput } = {}) {
    const input = extra.draft ? (await find(u, id), extra.draft) : (await draftFor(u, id, extra)).input;
    const a = await automations.save(u, input, undefined, id);
    await store.audit(u.id, "template.used", id.startsWith(FACTORY_PREFIX) ? id : "propia o compartida");
    changed(u.id);
    return a;
  }

  async function create(u: UserRow, body: Omit<TemplateBody, "compartida"> & { compartida?: boolean }): Promise<AutomationTemplate> {
    if ((await store.templates(u.id)).length >= MAX_PER_USER) throw expected(`Llegaste a ${MAX_PER_USER} plantillas: borra alguna que ya no uses.`, 409);
    if (body.compartida && !shares(u)) throw expected("Compartir plantillas es para quien tiene un equipo en el servidor del área.", 409);
    const id = await store.addTemplate(u.id, { ...body, compartida: Boolean(body.compartida) });
    const row = (await store.template(u.id, id))!;
    if (row.body.compartida) await syncShares(u, row);
    await store.audit(u.id, "template.saved", row.body.compartida ? "compartida" : "propia");
    changed(u.id);
    return find(u, id);
  }

  /** «Guardar como plantilla» una automatización propia. */
  async function fromAutomation(u: UserRow, automationId: string, titulo?: string, compartir = false): Promise<AutomationTemplate> {
    const a = await automations.one(u, automationId);
    const { nombre, cuando, si, pasos, sinPreguntar, desde, hasta } = a;
    const draft = automationSchema.parse({ nombre, cuando, si, pasos, sinPreguntar, desde, hasta, activa: true });
    return create(u, { titulo: titulo?.trim() || nombre, texto: "", icono: ICON_OF[pasos[0].tipo] ?? "bolt", draft, compartida: compartir });
  }

  async function update(u: UserRow, id: string, body: Omit<TemplateBody, "compartida">): Promise<AutomationTemplate> {
    const t = await mineRow(u, id);
    await store.updateTemplate(u.id, id, { ...body, compartida: t.body.compartida });
    await syncShares(u, (await store.template(u.id, id))!);
    await store.audit(u.id, "template.saved", "cambiada");
    changed(u.id);
    return find(u, id);
  }

  async function share(u: UserRow, id: string, compartir: boolean): Promise<AutomationTemplate> {
    if (compartir && !shares(u)) throw expected("Compartir plantillas es para quien tiene un equipo en el servidor del área.", 409);
    const t = await mineRow(u, id);
    await store.updateTemplate(u.id, id, { ...t.body, compartida: compartir });
    await syncShares(u, (await store.template(u.id, id))!);
    await store.audit(u.id, compartir ? "template.shared" : "template.unshared");
    changed(u.id);
    for (const to of await team(u)) changed(to);
    return find(u, id);
  }

  async function remove(u: UserRow, id: string): Promise<void> {
    await mineRow(u, id);
    if (!(await store.deleteTemplate(u.id, id))) throw expected(GONE, 404);
    await store.audit(u.id, "template.deleted");
    changed(u.id);
  }

  return {
    list,
    find,
    draftFor,
    use,
    create,
    fromAutomation,
    update,
    share,
    remove,
    register(app: FastifyInstance) {
      const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
      app.get("/api/automation-templates", perMinute(120), async (req) => list(req.user!));
      app.post("/api/automation-templates", perMinute(30), async (req, reply) => {
        const raw = (req.body ?? {}) as Record<string, unknown>;
        if ("automatizacion" in raw) {
          const b = parse(WorkSchemas.templateFrom, raw, reply);
          return b ? fromAutomation(req.user!, b.automatizacion, b.titulo, b.compartir) : undefined;
        }
        const b = parse(WorkSchemas.template, raw, reply);
        return b ? create(req.user!, b) : undefined;
      });
      app.put("/api/automation-templates/:id", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.templateId, req.params, reply);
        const b = p && parse(WorkSchemas.template, req.body, reply);
        return p && b ? update(req.user!, p.id, b) : undefined;
      });
      app.delete("/api/automation-templates/:id", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.templateId, req.params, reply);
        if (!p) return;
        await remove(req.user!, p.id);
        return { ok: true };
      });
      app.post("/api/automation-templates/:id/share", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.templateId, req.params, reply);
        const b = p && parse(WorkSchemas.templateShare, req.body, reply);
        return p && b ? share(req.user!, p.id, b.compartir) : undefined;
      });
      app.post("/api/automation-templates/:id/use", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.templateId, req.params, reply);
        const b = p && parse(WorkSchemas.templateUse, req.body ?? {}, reply);
        return p && b ? use(req.user!, p.id, b) : undefined;
      });
    },
  };
}

/** El ícono que le toca a una plantilla guardada desde una automatización. */
const ICON_OF: Partial<Record<StepKind, Icon>> = { recordar: "bell", mensaje: "chat", pedido: "chat", solicitud: "inbox", hoja: "sheet", revision: "check", google_chat: "chat", revisar_persona: "chat", sin_tasks: "bell", informe_horas: "clock", cerrar_listas: "check", crear_sprint: "boards", plan: "sheet", pestanas: "sheet", entregar: "check", estado: "boards", crear_task: "boards", crear_hu: "boards", clonar_hu: "boards", hoja_leer: "sheet", hoja_fila: "sheet", pestana: "sheet", drive_crear: "folder", drive_copiar: "folder", drive_mover: "folder", drive_renombrar: "folder", drive_compartir: "folder", drive_subir: "folder", drive_buscar: "folder", drive_carpeta: "folder", correo: "mail" };
