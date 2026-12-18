/**
 * Trabajo entre personas y en el tiempo: mensajes, automatizaciones y avisos. Los mismos esquemas validan lo que envía la
 * interfaz, lo que pide el asistente y lo que guarda el servidor.
 *
 * Una automatización es «cuándo» + «qué hacer». Cuándo: un día y hora, ciertos días de la semana, cuando una HU o Task
 * cambia de estado o cuando llega una solicitud del equipo (líder). Qué hacer: recordar algo, cambiar HU y Tasks,
 * escribir en una hoja de cálculo, mantener la pestaña de la persona en el plan del área, crear las pestañas del plan (líder),
 * pedirle algo al asistente, atender la solicitud con los criterios del líder o armar la «Revisión Azure» del equipo.
 *
 * Las que usan IA (atender solicitudes y pedirle algo a Linky) llevan «Reglas para la IA»: qué sabe, qué puede tocar y qué formato
 * sigue. Las escribe quien la crea (el líder, en las de su equipo) y la IA las recibe tal cual, separadas de lo que escribe la persona.
 */
import { z } from "zod";
import { holidayName } from "../../agent/lib/ripor/holidays.js";
import { LIMITS } from "./limits.js";
import { MSG } from "./messages.js";

const id = z.uuid({ error: MSG.invalid });
const text = (max: number) => z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(max, { error: MSG.tooLong(max) });
const day = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, { error: "Elige un día." });
const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: MSG.hhmm });
const item = z.number({ error: MSG.invalid }).int({ error: MSG.invalid }).positive({ error: MSG.invalid }).max(2_147_483_647, { error: MSG.invalid });
const tag = z.string().trim().min(1).max(100, { error: MSG.tooLong(100) }).refine((v) => !v.includes(";"), { error: MSG.teamTag });

/** Si ese día no es laborable (sábado, domingo o festivo de Colombia), en palabras; si lo es, null. */
export function dayNote(ymd: string): string | null {
  const wd = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  if (wd === 6 || wd === 0) return `Ese día es ${wd === 6 ? "sábado" : "domingo"}: corre igual.`;
  const h = holidayName(ymd);
  return h ? `Ese día es festivo (${h}): corre igual.` : null;
}

export const WORK_PHASES = ["planeado", "en_curso", "entregado", "cerrado"] as const;
export type WorkPhase = (typeof WORK_PHASES)[number];

/** Días de la semana: 1 lunes … 7 domingo. */
export const whenSchema = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("una_vez"), dia: day, hora: hour }),
  z.object({
    tipo: z.literal("semanal"),
    dias: z.array(z.number().int().min(1).max(7)).min(1, { error: "Elige al menos un día." }).max(7).transform((d) => [...new Set(d)].sort()),
    hora: hour,
    /** Los festivos de Colombia se saltan. */
    saltarFestivos: z.boolean().default(true),
  }),
  z.object({ tipo: z.literal("solicitud") }),
  z.object({
    tipo: z.literal("cambio"),
    /** Qué se mira: Tasks o HU del sprint en curso, de quién (yo o el correo de alguien del equipo), o unas elegidas. */
    objeto: z.enum(["task", "hu"]).default("task"),
    persona: z.string().trim().min(1).max(LIMITS.emailChars).default("yo"),
    items: z.array(item).max(100, { error: MSG.invalid }).default([]),
    /** A qué estado pasa y, si se dice, desde cuál. Sin `a`: cualquier cambio de estado, y también una nueva. */
    a: z.enum(WORK_PHASES, { error: "Elige a qué estado pasa." }).optional(),
    de: z.enum(WORK_PHASES).optional(),
  }),
]);

/** Qué HU y Tasks: unas elegidas, o las que cumplan el filtro el día que corra. */
export const targetSchema = z.union([
  z.object({ items: z.array(item).min(1, { error: "Elige al menos una HU o Task." }).max(100, { error: MSG.invalid }) }),
  z.object({
    filtro: z.object({
      tipo: z.enum(["task", "hu"]).default("task"),
      /** En qué estado están ahora. */
      estado: z.enum(WORK_PHASES),
      /** inicia_hoy y entrega_hoy miran el día en que corre; vencidas, entrega planeada de antes de hoy. */
      fecha: z.enum(["inicia_hoy", "entrega_hoy", "vencidas", "cualquiera"]).default("cualquiera"),
      /** yo, o el correo de alguien del equipo. */
      persona: z.string().trim().min(1).max(LIMITS.emailChars).default("yo"),
    }),
  }),
]);

export const changesSchema = z
  .object({
    estado: z.enum(WORK_PHASES).optional(),
    sprint: text(120).optional(),
    persona: text(LIMITS.emailChars).optional(),
    etiquetas: z.array(tag).max(10).optional(),
    comentario: text(2_000).optional(),
  })
  .refine((c) => Object.values(c).some((v) => v !== undefined && (!Array.isArray(v) || v.length > 0)), { error: "Di qué debe cambiar." });

/** Lo que una automatización con IA puede crear o cambiar. Borrar, nunca. */
export const AI_CAN = { crearHu: "Crear HU", clonarHu: "Clonar una HU que ya existe", crearTask: "Crear Tasks en una HU que ya existe", pestana: "Crear la pestaña de la persona en el plan del área (desde la pestaña modelo)" } as const;
const longText = (max: number) => z.string().trim().max(max, { error: MSG.tooLong(max) }).default("");
/**
 * «Reglas para la IA»: lo que sabe (contexto del área), lo que puede tocar y el formato que sigue. Visibles para el equipo del líder
 * (solo lectura); la IA las recibe como reglas, nunca lo que escribe la persona.
 */
export const aiRulesSchema = z.object({
  contexto: longText(4_000),
  puede: z.object({ crearHu: z.boolean().default(true), clonarHu: z.boolean().default(false), crearTask: z.boolean().default(true), pestana: z.boolean().default(false) }).default({ crearHu: true, clonarHu: false, crearTask: true, pestana: false }),
  formato: z
    .object({
      /** Cómo se escribe el título de una HU (p. ej. HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>, que diga QUÉ se desarrolla). */
      tituloHu: longText(1_000),
      /** Centro de costo que lleva el título. */
      ceco: z.string().trim().max(20, { error: MSG.tooLong(20) }).default(""),
      /** La Feature bajo la que va la HU. */
      feature: z.number({ error: MSG.invalid }).int().positive().max(2_147_483_647).nullable().default(null),
      descripcionHu: longText(1_000),
      tituloTask: longText(1_000),
      /** Cómo se escriben las filas en la hoja del plan (además del formato que definió el líder en la hoja). */
      hoja: longText(1_000),
    })
    .default({ tituloHu: "", ceco: "", feature: null, descripcionHu: "", tituloTask: "", hoja: "" }),
});
export type AiRules = z.infer<typeof aiRulesSchema>;
export const EMPTY_AI_RULES: AiRules = aiRulesSchema.parse({});

export const doSchema = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("recordar"), texto: text(500) }),
  /** `que`: a cuáles; con «cuando cambie de estado», las que cambiaron. */
  z.object({ tipo: z.literal("azure"), que: targetSchema.optional(), cambios: changesSchema }),
  z.object({
    tipo: z.literal("hoja"),
    /** Una hoja vinculada (nombre o enlace) y su pestaña. */
    hoja: text(300),
    pestana: z.string().trim().max(120, { error: MSG.tooLong(120) }).default(""),
    que: targetSchema.optional(),
    /** Solo las HU o Tasks que estén en este estado. */
    solo: z.enum(WORK_PHASES).optional(),
    /** Las filas: las que en esta columna (letra o título) contengan el texto. {numero}, {titulo} y {estado} son los de cada HU o Task. */
    buscar: z.object({ columna: text(120), contiene: text(300).default("{numero}") }),
    poner: z.array(z.object({ columna: text(120), valor: z.string().trim().max(500, { error: MSG.tooLong(500) }) })).min(1, { error: "Di qué poner." }).max(10, { error: MSG.invalid }),
  }),
  z.object({ tipo: z.literal("pedido"), texto: text(4_000), reglas: aiRulesSchema.optional() }),
  /** Mantener la pestaña propia del plan del área al día con las HU y Tasks (filas, estados por semana y número de Task). */
  z.object({ tipo: z.literal("plan") }),
  /** Líder: crear desde la pestaña modelo la pestaña de quien de su equipo aún no tiene (o de las personas elegidas). */
  z.object({ tipo: z.literal("pestanas"), personas: z.array(id).max(200).default([]) }),
  /** «Revisión Azure» del equipo (líder y admin): se arma a su hora y queda como vista previa; aún no se publica. */
  z.object({ tipo: z.literal("revision") }),
  z.object({
    tipo: z.literal("solicitud"),
    /** Lo que debe traer una solicitud para convertirse en HU, en palabras del líder. */
    criterios: text(4_000),
    /** Lo que debe decir para crear una Task en una HU que ya existe. Vacío: esas solicitudes las atiende el líder. */
    criteriosTask: z.string().trim().max(4_000, { error: MSG.tooLong(4_000) }).default(""),
    /** crear: la HU queda en Azure; preparar: queda lista y el líder la aprueba. */
    modo: z.enum(["crear", "preparar"]).default("preparar"),
    /** De quién (vacío: todo su equipo). */
    personas: z.array(id).max(200).default([]),
    /** actual, siguiente o el nombre de un sprint. */
    sprint: text(120).default("actual"),
    etiquetas: z.array(tag).max(10).default([]),
    /** Crear también las Tasks que la solicitud describa. */
    conTasks: z.boolean().default(false),
    reglas: aiRulesSchema.default(EMPTY_AI_RULES),
  }),
]);

export const automationSchema = z
  .object({
    nombre: text(120),
    cuando: whenSchema,
    hacer: doSchema,
    activa: z.boolean().default(true),
    /** La persona autorizó de antemano este cambio exacto (Azure u hoja): se aplica sin preguntar aunque su modo sea Normal. */
    sinPreguntar: z.boolean().default(false),
    /** Vigencia (p. ej. los días que el líder no está). */
    desde: day.nullable().default(null),
    hasta: day.nullable().default(null),
  })
  .refine((a) => (a.cuando.tipo === "solicitud") === (a.hacer.tipo === "solicitud"), { error: "Atender solicitudes va con «cuando llegue una solicitud».", path: ["cuando"] })
  .refine((a) => a.cuando.tipo !== "cambio" || Boolean(a.cuando.a) || a.hacer.tipo === "plan", { error: "Elige a qué estado pasa.", path: ["cuando", "a"] })
  .refine((a) => a.cuando.tipo === "cambio" || (a.hacer.tipo !== "azure" && a.hacer.tipo !== "hoja") || Boolean(a.hacer.que), { error: "Elige al menos una HU o Task.", path: ["hacer", "que"] })
  .refine((a) => !a.desde || !a.hasta || a.desde <= a.hasta, { error: "La fecha final va después de la inicial.", path: ["hasta"] });

/** Íconos de una plantilla (los de la interfaz). */
export const TEMPLATE_ICONS = ["bolt", "play", "check", "bell", "chat", "inbox", "boards", "sheet", "clock"] as const;
/** Id de una plantilla: una de fábrica (`fabrica:…`) o una guardada en la base. */
const templateId = z.string().regex(/^(fabrica:[a-z0-9-]{1,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, { error: MSG.invalid });

/** Una plantilla propia: cómo se llama, qué dice y la automatización que crea al usarla. */
export const templateSchema = z.object({
  titulo: text(120),
  texto: z.string().trim().max(300, { error: MSG.tooLong(300) }).default(""),
  icono: z.enum(TEMPLATE_ICONS).default("bolt"),
  draft: automationSchema,
});

export const WorkSchemas = {
  automation: automationSchema,
  automationActive: z.object({ activa: z.boolean({ error: MSG.invalid }) }),
  runDecision: z.object({ decision: z.enum(["aplicar", "descartar"], { error: MSG.invalid }) }),
  message: z.object({ texto: text(LIMITS.requestChars), items: z.array(item).max(20, { error: MSG.invalid }).default([]), solicitud: z.boolean().default(false) }),
  messagesQuery: z.object({ before: z.coerce.number().int().positive().optional() }),
  noticesRead: z.object({ ids: z.array(id).max(200).optional() }),
  byId: z.object({ id }),
  template: templateSchema,
  /** Guardar como plantilla una automatización propia. */
  templateFrom: z.object({ automatizacion: id, titulo: text(120).optional(), compartir: z.boolean().default(false) }),
  templateId: z.object({ id: templateId }),
  templateShare: z.object({ compartir: z.boolean({ error: MSG.invalid }) }),
  /**
   * Usarla: la automatización como la dejó la persona en el editor (`draft`, que parte de la plantilla), o la plantilla tal
   * cual con lo que le falte (el día y la hora de una que corre una vez; así la usa el asistente).
   */
  templateUse: z.object({ dia: day.optional(), hora: hour.optional(), draft: automationSchema.optional() }).default({}),
};

export type AutomationWhen = z.infer<typeof whenSchema>;
export type AutomationTarget = z.infer<typeof targetSchema>;
export type AutomationChanges = z.infer<typeof changesSchema>;
export type AutomationDo = z.infer<typeof doSchema>;
/** Lo que hace a cada HU o Task una regla de hoja: {numero}, {titulo} y {estado} por los suyos. */
export const fillItem = (template: string, it: { id: number; titulo: string; estado: string }) => template.replace(/\{numero\}/g, String(it.id)).replace(/\{titulo\}/g, it.titulo).replace(/\{estado\}/g, it.estado);

/** Lo que envía la interfaz (los valores por defecto se pueden omitir). */
export type AutomationDraft = z.input<typeof automationSchema>;
export type AutomationInput = z.infer<typeof automationSchema>;

/**
 * hecha: se hizo · espera: pide permiso · nada: no había qué cambiar · omitida: Linky estaba apagado a esa hora ·
 * descartada: la persona no la permitió.
 */
export type RunStatus = "corriendo" | "hecha" | "espera" | "nada" | "fallida" | "omitida" | "descartada";
export type AutomationRun = {
  id: string;
  automatizacion: string;
  estado: RunStatus;
  /** Qué pasó o qué espera permiso, una línea por cosa. */
  detalle: string[];
  /** Por qué pide permiso. */
  porque?: string;
  /** Chat donde quedó el trabajo del asistente. */
  conversacion?: string;
  /** De quién era la solicitud atendida. */
  persona?: string;
  /** Revisión Azure del equipo: el texto de cada mensaje, como se publicaría. */
  mensajes?: Array<{ para: string; texto: string }>;
  creada: number;
  resuelta: number | null;
};
export type Automation = AutomationInput & {
  id: string;
  /** Las HU y Tasks elegidas como estaban al guardarla: si ya no están así, se pregunta antes de cambiarlas. */
  vistas: Array<{ id: number; titulo: string; estado: string; fase: WorkPhase | "removido"; /** A quién estaba asignada. */ persona?: string }>;
  proxima: number | null;
  ultima: AutomationRun | null;
  /** Ejecuciones que esperan permiso. */
  esperan: number;
  creada: number;
};
/** De dónde viene: de fábrica (no se cambia ni se borra), propia o compartida por su líder. */
export type TemplateOrigin = "fabrica" | "mia" | "compartida";
/** Lo que hay que decir para usarla: una que corre una vez y su hora ya pasó pide el día y la hora. */
export type TemplateGap = "dia" | "hora";
export type AutomationTemplate = {
  id: string;
  origen: TemplateOrigin;
  titulo: string;
  texto: string;
  icono: (typeof TEMPLATE_ICONS)[number];
  draft: AutomationDraft;
  /** Propia: la ve y usa su equipo. */
  compartida?: boolean;
  /** Compartida: quién la compartió. */
  de?: string;
  falta: TemplateGap[];
  /** Ya tiene una automatización creada con ella. */
  usada: boolean;
};
export type TemplatesView = { plantillas: AutomationTemplate[]; /** Puede compartir las suyas con su equipo. */ comparte: boolean };

export type AutomationsView = { automatizaciones: Automation[]; zona: string; /** Hay un proveedor de IA conectado. */ ia: boolean };
/** Las reglas con que el líder atiende las solicitudes de quien mira (solo lectura). */
export type LeaderRulesView = { automatizacion: string; criterios: string; criteriosTask: string; modo: "crear" | "preparar"; sprint: string; etiquetas: string[]; reglas: AiRules };

// ---- personas y mensajes
export type PersonRef = {
  id: string;
  nombre: string;
  correo: string | null;
  rol: "owner" | "admin" | "lider" | "usuario";
  /** A quien le llegan las solicitudes de quien mira. */
  miLider: boolean;
  /** Está a cargo de quien mira. */
  miEquipo: boolean;
};
export type PeopleMessage = {
  id: string;
  de: string;
  para: string;
  texto: string;
  items: number[];
  /** La escribió el asistente en nombre de la persona (p. ej. al atender una solicitud). */
  automatico: boolean;
  /** Es una solicitud al líder: con su estado al día. */
  solicitud?: { id: string; estado: "pendiente" | "hecha" | "rechazada" | "retirada"; respuesta: string | null };
  creado: number;
  leido: boolean;
};
export type PeopleThread = { persona: PersonRef; ultimo: PeopleMessage | null; sinLeer: number };
export type PeopleView = {
  /** Chats con mensajes, del más reciente al más antiguo, y después el resto de personas por nombre. */
  hilos: PeopleThread[];
  sinLeer: number;
};
/** `atiende`: es el líder de quien mira y tiene una regla activa que revisa sus solicitudes al llegar. */
export type PeopleConversation = { persona: PersonRef; mensajes: PeopleMessage[]; hayMas: boolean; atiende?: boolean; /** Con `atiende`: las reglas con que se revisan sus solicitudes. */ reglas?: LeaderRulesView };

// ---- avisos
export type NoticeKind = "mensaje" | "solicitud" | "recordatorio" | "automatizacion" | "cuenta";
/** A dónde lleva el aviso al tocarlo. */
export type NoticeLink =
  | { tipo: "mensajes"; persona: string }
  | { tipo: "automatizacion"; id: string }
  | { tipo: "chat"; id: string }
  | { tipo: "recordatorios" }
  | { tipo: "conectores" };
/** `ejecucion`: lo que espera permiso: se permite desde el mismo aviso. */
export type Notice = { id: string; clase: NoticeKind; titulo: string; texto: string; enlace: NoticeLink | null; creado: number; leido: boolean; ejecucion?: string };
export type NoticesView = { avisos: Notice[]; sinLeer: number };

/** Lo que llega en vivo a la persona (GET /api/live, SSE). Salvo el aviso y el mensaje, solo dice qué volver a leer. */
export type LiveEvent =
  | { tipo: "aviso"; aviso: Notice }
  | { tipo: "mensaje"; con: string; mensaje: PeopleMessage }
  | { tipo: "leido"; por: string }
  | { tipo: "cambio"; de: "mensajes" | "automatizaciones" | "recordatorios" | "avisos" | "google" };
