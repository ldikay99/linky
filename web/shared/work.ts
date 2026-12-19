/**
 * Trabajo entre personas y en el tiempo: mensajes, automatizaciones y avisos. Los mismos esquemas validan lo que envía la
 * interfaz, lo que pide el asistente y lo que guarda el servidor.
 *
 * Una automatización es un flujo de pasos: **Cuando** (el disparador) → **Si** (condiciones opcionales sobre las HU y
 * Tasks) → **Entonces** (una o varias acciones, en orden). Cuando: una vez, ciertos días de la semana, cuando una HU o Task
 * cambia de estado, cuando aparece una nueva (asignada o creada), cuando empieza o termina un sprint, cuando una regla del
 * área se incumple, cuando cambia una hoja o un archivo de Drive, cuando llega un correo o cuando llega una solicitud del
 * equipo (líder). Las acciones salen de un catálogo (STEP_KINDS): Azure, hojas, Drive, correo, avisos e IA; cada una puede
 * usar los datos de la HU o Task del disparador ({numero}, {titulo}, {estado}, {persona}, {hu}) y los del flujo (el enlace del
 * archivo que dejó un paso anterior, el correo que llegó, la fila leída de una hoja) sin escribir expresiones.
 *
 * Las que usan IA (atender solicitudes y pedirle algo a Linky) llevan «Reglas para la IA»: qué sabe, qué puede tocar y qué formato
 * sigue. Las escribe quien la crea (el líder, en las de su equipo) y la IA las recibe tal cual, separadas de lo que escribe la persona.
 *
 * Las guardadas con el modelo anterior («cuándo» + una sola acción en `hacer`) se leen y se aceptan igual: `upgradeDraft` las
 * pasa al modelo de pasos sin perder nada.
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
/** Un archivo o una carpeta de Drive: su enlace, el nombre de una hoja vinculada, o el de un paso anterior ({archivo}, {carpeta}). */
const fileRef = text(500);
const hours = z.number({ error: "Las horas van como número." }).min(0, { error: "Las horas van como número." }).max(200, { error: "Son demasiadas horas." });
/** yo, equipo (líder: todo su equipo) o el correo de alguien del equipo. */
const who = z.string().trim().min(1).max(LIMITS.emailChars);

/** Si ese día no es laborable (sábado, domingo o festivo de Colombia), en palabras; si lo es, null. */
export function dayNote(ymd: string): string | null {
  const wd = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  if (wd === 6 || wd === 0) return `Ese día es ${wd === 6 ? "sábado" : "domingo"}: corre igual.`;
  const h = holidayName(ymd);
  return h ? `Ese día es festivo (${h}): corre igual.` : null;
}

export const WORK_PHASES = ["planeado", "en_curso", "entregado", "cerrado"] as const;
export type WorkPhase = (typeof WORK_PHASES)[number];

/** Reglas del área que miran una Task (las demás miran días o HU): «cuando se incumpla». */
export const RULE_TRIGGERS = {
  A1: "Task vencida: la entrega planeada ya pasó",
  A3: "Sigue en Planeado con el inicio ya pasado",
  A4: "Sin inicio o sin entrega planeada",
  A5: "Tiene entrega real sin estar entregada",
  E1: "Entregada sin evidencia",
  E2: "Entregada sin entrega real o sin horas reales",
  E5: "Entregada sin entrega planeada",
  MISMO_DIA: "Inicio y entrega planeada en días distintos",
  TARGET_SPRINT: "Entrega planeada fuera del sprint",
} as const;
export type RuleTrigger = keyof typeof RULE_TRIGGERS;
const ruleCode = z.enum(Object.keys(RULE_TRIGGERS) as [RuleTrigger, ...RuleTrigger[]], { error: "Elige una regla." });

/** Cuándo corre (el disparador). Días de la semana: 1 lunes … 7 domingo. */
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
    /** Qué se mira: Tasks o HU del sprint en curso, de quién (yo, equipo o el correo de alguien del equipo), o unas elegidas. */
    objeto: z.enum(["task", "hu"]).default("task"),
    persona: who.default("yo"),
    items: z.array(item).max(100, { error: MSG.invalid }).default([]),
    /** A qué estado pasa y, si se dice, desde cuál. Sin `a`: cualquier cambio de estado, y también una nueva. */
    a: z.enum(WORK_PHASES, { error: "Elige a qué estado pasa." }).optional(),
    de: z.enum(WORK_PHASES).optional(),
  }),
  /** Cuando aparece una HU o Task nueva en el sprint en curso: se la asignaron o la crearon. */
  z.object({ tipo: z.literal("nueva"), objeto: z.enum(["task", "hu"]).default("task"), persona: who.default("yo") }),
  /** Cuando empieza (su primer día) o termina (su último día) un sprint, a esa hora. */
  z.object({ tipo: z.literal("sprint"), momento: z.enum(["inicia", "termina"]).default("inicia"), hora: hour }),
  /**
   * Cuando pasa algo en el espacio de Google Chat del área (lo lee la cuenta del área): alguien responde en un hilo, te
   * mencionan o escriben un mensaje nuevo. Una persona mira lo suyo (sus hilos y sus menciones); un líder puede mirar los hilos
   * de la «Revisión Azure» y solo lo que escribe su equipo. `contiene`: solo si el mensaje dice eso.
   */
  z.object({
    tipo: z.literal("chat"),
    evento: z.enum(["respuesta", "mencion", "mensaje"], { error: "Elige qué pasa en el espacio." }).default("respuesta"),
    hilo: z.enum(["revision", "mios", "cualquiera"]).default("revision"),
    de: z.enum(["cualquiera", "equipo"]).default("cualquiera"),
    contiene: z.string().trim().max(200, { error: MSG.tooLong(200) }).default(""),
  }),
  /** Cuando una Task propia empieza a incumplir una de estas reglas del área (la revisa cada tanto). */
  z.object({ tipo: z.literal("regla"), reglas: z.array(ruleCode).min(1, { error: "Elige al menos una regla." }).max(9).transform((r) => [...new Set(r)]) }),
  /**
   * Cuando cambia una hoja o un archivo de Drive (su versión), o cuando cambia o llega un archivo a una carpeta. El puente mira la
   * versión de cada uno cada pocos minutos; lo mismo no corre dos veces.
   */
  z
    .object({
      tipo: z.literal("archivo"),
      /** Hojas vinculadas (nombre o enlace) o enlaces de archivos de Drive. */
      archivos: z.array(fileRef).max(10, { error: "Hasta 10 archivos." }).default([]),
      /** O una carpeta de Drive (su enlace). */
      carpeta: z.string().trim().max(500, { error: MSG.tooLong(500) }).default(""),
    })
    .refine((w) => w.archivos.length > 0 || w.carpeta !== "", { error: "Di qué hoja, archivo o carpeta mirar.", path: ["archivos"] }),
  /** Cuando llega un correo que coincide con los filtros (remitente, asunto, etiqueta). Solo lee: asunto, remitente y etiquetas. */
  z
    .object({
      tipo: z.literal("correo"),
      de: z.string().trim().max(LIMITS.emailChars, { error: MSG.tooLong(LIMITS.emailChars) }).default(""),
      asunto: z.string().trim().max(200, { error: MSG.tooLong(200) }).default(""),
      etiqueta: z.string().trim().max(100, { error: MSG.tooLong(100) }).default(""),
    })
    .refine((w) => Boolean(w.de || w.asunto || w.etiqueta), { error: "Pon al menos un filtro: remitente, asunto o etiqueta.", path: ["de"] }),
]);

/** Fechas de un día: el día en que corre, el hábil siguiente o uno fijo. */
const dayRef = z.union([z.enum(["hoy", "siguiente_habil"]), day]);
export type DayRef = z.infer<typeof dayRef>;

/**
 * Si: a qué HU o Tasks se aplica. Con un disparador de Azure (cambio, nueva, regla), filtra las que lo dispararon; con uno
 * de hora o de sprint, son las que cumplan el día que corra (de quien diga `persona`, del sprint en curso si no dice otro).
 */
export const conditionsSchema = z.object({
  /** Unas elegidas. */
  items: z.array(item).max(100, { error: MSG.invalid }).default([]),
  tipo: z.enum(["task", "hu"]).optional(),
  /** Que estén en alguno de estos estados. */
  estados: z.array(z.enum(WORK_PHASES)).max(4).default([]),
  persona: who.optional(),
  proyecto: z.string().trim().max(120, { error: MSG.tooLong(120) }).optional(),
  /** actual, anterior, siguiente o el nombre de un sprint. */
  sprint: z.string().trim().max(120, { error: MSG.tooLong(120) }).optional(),
  etiqueta: tag.optional(),
  /** El título contiene. */
  titulo: z.string().trim().max(200, { error: MSG.tooLong(200) }).optional(),
  /** inicia_hoy y entrega_hoy miran el día en que corre; vencidas, entrega planeada de antes de hoy sin entregar. */
  fecha: z.enum(["inicia_hoy", "entrega_hoy", "vencidas", "cualquiera"]).default("cualquiera"),
});
export const EMPTY_CONDITIONS = conditionsSchema.parse({});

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


/** Un valor en una columna (letra o título). */
const cellPut = z.object({ columna: text(120), valor: z.string().trim().max(500, { error: MSG.tooLong(500) }) });
/** Cómo se comparte un archivo de Drive. */
export const DRIVE_ROLES = ["lector", "comentador", "editor"] as const;
export const DRIVE_ROLE_LABEL: Record<(typeof DRIVE_ROLES)[number], string> = { lector: "puede ver", comentador: "puede comentar", editor: "puede editar" };
/** Documentos que arma Linky para subir o adjuntar: tu informe de horas, el de tu equipo (líder) o la evidencia de cada Task. */
export const LINKY_DOCS = ["horas", "horas_equipo", "evidencia"] as const;
export type LinkyDoc = (typeof LINKY_DOCS)[number];
export const LINKY_DOC_LABEL: Record<LinkyDoc, string> = { horas: "Tu informe de horas del sprint", horas_equipo: "El informe de horas de tu equipo", evidencia: "La evidencia de cada Task" };

/** Entonces: cada acción del catálogo. Las de Azure se aplican a cada HU o Task del flujo. */
export const stepSchema = z.discriminatedUnion("tipo", [
  // ---- Azure
  z.object({ tipo: z.literal("estado"), a: z.enum(WORK_PHASES, { error: "Elige el estado." }) }),
  /** Pasa a Entregado con su evidencia (un comentario) y sus horas reales. */
  z.object({ tipo: z.literal("entregar"), evidencia: z.string().trim().max(2_000, { error: MSG.tooLong(2_000) }).default(""), horas: hours.optional() }),
  z.object({ tipo: z.literal("asignar"), persona: text(LIMITS.emailChars) }),
  /** actual, siguiente o el nombre de un sprint. */
  z.object({ tipo: z.literal("mover"), sprint: text(120) }),
  z.object({ tipo: z.literal("fechas"), dia: dayRef.optional(), estimado: hours.optional(), hechas: hours.optional() }).refine((s) => s.dia !== undefined || s.estimado !== undefined || s.hechas !== undefined, { error: "Di qué fecha u horas poner." }),
  /** Una Task bajo una HU: la elegida, o la HU de cada item del flujo (la misma HU, o la de la Task). */
  z.object({ tipo: z.literal("crear_task"), titulo: text(250), hu: item.optional(), horas: hours.optional(), dia: dayRef.optional(), persona: z.string().trim().max(LIMITS.emailChars).optional() }),
  z.object({ tipo: z.literal("crear_hu"), titulo: text(250), descripcion: z.string().trim().max(4_000, { error: MSG.tooLong(4_000) }).default(""), sprint: text(120).default("actual"), feature: item.optional() }),
  /** La HU de cada item, copiada a otro sprint (con sus Tasks pendientes, si se dice). */
  z.object({ tipo: z.literal("clonar_hu"), sprint: text(120).default("siguiente"), conTasks: z.boolean().default(true) }),
  z.object({ tipo: z.literal("comentar"), texto: text(2_000) }),
  z.object({ tipo: z.literal("etiquetar"), poner: z.array(tag).max(10).default([]), quitar: z.array(tag).max(10).default([]) }).refine((s) => s.poner.length + s.quitar.length > 0, { error: "Di qué etiqueta poner o quitar." }),
  z.object({ tipo: z.literal("cerrar") }),
  /** Líder: el sprint que sigue al último, con la misma duración (si ya existe uno después del actual, no hace nada). */
  z.object({ tipo: z.literal("crear_sprint") }),
  /** Líder: cierra las Tasks de su etiqueta que están en Entregado y cumplen todas las reglas («Listas para cerrar»). Siempre con su permiso. */
  z.object({ tipo: z.literal("cerrar_listas") }),
  // ---- Hojas
  /** Mantener la pestaña propia del plan del área al día con las HU y Tasks (filas, estados por semana y número de Task). */
  z.object({ tipo: z.literal("plan") }),
  z.object({
    tipo: z.literal("hoja"),
    /** Una hoja vinculada o un Excel de Drive (nombre o enlace) y su pestaña. */
    hoja: text(300),
    pestana: z.string().trim().max(120, { error: MSG.tooLong(120) }).default(""),
    /** Solo las HU o Tasks que estén en este estado. */
    solo: z.enum(WORK_PHASES).optional(),
    /** Las filas: las que en esta columna (letra o título) contengan el texto. {numero}, {titulo} y {estado} son los de cada HU o Task. */
    buscar: z.object({ columna: text(120), contiene: text(300).default("{numero}") }),
    poner: z.array(cellPut).min(1, { error: "Di qué poner." }).max(10, { error: MSG.invalid }),
  }),
  /** Líder: crear desde la pestaña modelo la pestaña de quien de su equipo aún no tiene (o de las personas elegidas). */
  z.object({ tipo: z.literal("pestanas"), personas: z.array(id).max(200).default([]) }),
  /** Leer la primera fila que coincida: sus valores quedan para los pasos siguientes como {fila:Columna}. */
  z.object({ tipo: z.literal("hoja_leer"), hoja: text(300), pestana: z.string().trim().max(120, { error: MSG.tooLong(120) }).default(""), buscar: z.object({ columna: text(120), contiene: text(300) }) }),
  /** Una fila nueva al final (una por cada HU o Task si los valores usan sus datos). */
  z.object({ tipo: z.literal("hoja_fila"), hoja: text(300), pestana: z.string().trim().max(120, { error: MSG.tooLong(120) }).default(""), valores: z.array(cellPut).min(1, { error: "Di qué poner." }).max(20, { error: MSG.invalid }) }),
  /** Una pestaña nueva copiada de otra (la modelo), en una hoja que vinculaste tú. */
  z.object({ tipo: z.literal("pestana"), hoja: text(300), modelo: text(120), nombre: text(100) }),
  // ---- Drive
  /** Un archivo nuevo copiando una plantilla (Doc, Sheet o Excel), con los textos que se reemplazan en un Doc o una hoja. */
  z.object({ tipo: z.literal("drive_crear"), plantilla: fileRef, nombre: text(200), carpeta: z.string().trim().max(500).default(""), reemplazos: z.array(z.object({ buscar: text(100), poner: z.string().trim().max(1_000, { error: MSG.tooLong(1_000) }) })).max(20, { error: MSG.invalid }).default([]) }),
  z.object({ tipo: z.literal("drive_copiar"), archivo: fileRef, nombre: z.string().trim().max(200, { error: MSG.tooLong(200) }).default(""), carpeta: z.string().trim().max(500).default("") }),
  z.object({ tipo: z.literal("drive_mover"), archivo: fileRef.default("{archivo}"), carpeta: fileRef }),
  z.object({ tipo: z.literal("drive_renombrar"), archivo: fileRef.default("{archivo}"), nombre: text(200) }),
  /** Con su líder, la persona de cada HU o Task, compañeros del área por su correo; el líder, además, con su equipo y fuera de él. */
  z.object({ tipo: z.literal("drive_compartir"), archivo: fileRef.default("{archivo}"), con: z.array(text(LIMITS.emailChars)).min(1, { error: "Di con quién." }).max(50, { error: MSG.invalid }), rol: z.enum(DRIVE_ROLES).default("lector"), avisar: z.boolean().default(false) }),
  /** Un documento que arma Linky (informe de horas o evidencia de cada Task), subido a una carpeta. */
  z.object({ tipo: z.literal("drive_subir"), documento: z.enum(LINKY_DOCS, { error: "Elige qué documento." }), formato: z.enum(["xlsx", "pdf"]).default("xlsx"), carpeta: fileRef, nombre: z.string().trim().max(200, { error: MSG.tooLong(200) }).default("") }),
  /** Un archivo de una carpeta por su nombre: su enlace queda para los pasos siguientes. Solo lee. */
  z.object({ tipo: z.literal("drive_buscar"), carpeta: z.string().trim().max(500).default(""), nombre: text(200) }),
  /** Una carpeta dentro de otra (si ya hay una con ese nombre, se usa esa). */
  z.object({ tipo: z.literal("drive_carpeta"), padre: fileRef, nombre: text(200) }),
  // ---- Correo
  /** Un correo desde el Gmail de quien la creó (el líder, también como la dirección del área), con un adjunto que arma Linky. */
  z.object({
    tipo: z.literal("correo"),
    /** lider, equipo (líder), su_persona, remitente (quien escribió el correo que la disparó) o correos. */
    para: z.array(text(LIMITS.emailChars)).min(1, { error: "Di a quién." }).max(20, { error: MSG.invalid }),
    cc: z.array(text(LIMITS.emailChars)).max(20, { error: MSG.invalid }).default([]),
    asunto: text(250),
    cuerpo: text(10_000),
    adjunto: z.enum(["ninguno", ...LINKY_DOCS]).default("ninguno"),
    formato: z.enum(["xlsx", "pdf"]).default("pdf"),
    /** Enviar como (líder): la dirección del área configurada en su Gmail como «Enviar como». */
    como: z.string().trim().max(LIMITS.emailChars).default(""),
  }),
  // ---- Avisar
  z.object({ tipo: z.literal("recordar"), texto: text(500) }),
  /**
   * A quien no tiene ninguna Task para hoy (días hábiles): una persona, a sí misma; un líder, a cada quien de su equipo, por
   * Linky, en el espacio de Google Chat (mencionándoles) o por los dos.
   */
  z.object({ tipo: z.literal("sin_tasks"), texto: text(500).default("Hoy no tienes Tasks en Azure: créalas con su HU, fechas, horas y la etiqueta de tu líder."), donde: z.enum(["linky", "chat", "ambos"]).default("linky") }),
  /** Las horas de la semana (de lunes a hoy), Azure contra Ripor y contra la jornada: las suyas o las de su equipo (líder), en un aviso o en el espacio. */
  z.object({ tipo: z.literal("informe_horas"), alcance: z.enum(["yo", "equipo"]).default("yo"), donde: z.enum(["linky", "chat"]).default("linky") }),
  /** Un mensaje en Linky: a su líder, a todo su equipo (líder), a la persona de cada HU o Task, o a alguien elegido. */
  z.object({ tipo: z.literal("mensaje"), para: z.union([z.enum(["lider", "equipo", "su_persona"]), id], { error: "Elige a quién." }), texto: text(2_000) }),
  /**
   * «Revisión Azure» del equipo (líder y admin): se arma a su hora. `publicar`: cada mensaje va al espacio de Google Chat, el de
   * cada persona en su propio hilo; sin eso queda como vista previa.
   */
  z.object({ tipo: z.literal("revision"), publicar: z.boolean().default(false) }),
  /**
   * Un mensaje en el espacio de Google Chat: por el enlace del espacio (firmado con el nombre de quien lo programó) o, si está
   * conectada, con la cuenta del área. Si el texto usa los datos de cada HU o Task, uno por cada una. `mencionar`: a la persona
   * de cada HU o Task.
   */
  z.object({
    tipo: z.literal("google_chat"),
    texto: text(4_000),
    mencionar: z.boolean().default(false),
    /** responder: en el hilo del mensaje que disparó el flujo (con la cuenta del área). */
    hilo: z.enum(["nuevo", "responder"]).default("nuevo"),
  }),
  /**
   * Con «cuando alguien responde en el hilo»: vuelve a revisar las reglas del área de quien escribió (líder: alguien de su
   * equipo; persona: ella misma) y le responde en el hilo que quedó al día o lo que sigue faltando.
   */
  z.object({ tipo: z.literal("revisar_persona"), alDia: z.string().trim().max(500, { error: MSG.tooLong(500) }).default("Quedó al día. ¡Gracias!") }),
  // ---- IA
  z.object({ tipo: z.literal("pedido"), texto: text(4_000), reglas: aiRulesSchema.optional() }),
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
    /** Si no se encuentra a quien pidió en Azure: la HU o la Task queda sin asignar (nadie) o a nombre del líder. */
    sinCuenta: z.enum(["nadie", "lider"]).default("nadie"),
    reglas: aiRulesSchema.default(EMPTY_AI_RULES),
  }),
]);
export type AutomationStep = z.infer<typeof stepSchema>;
export type StepKind = AutomationStep["tipo"];

/** El catálogo, por grupo y con lo que hace en palabras. `items`: se aplica a cada HU o Task del flujo. `lider`: solo líder y admin. */
export const STEP_KINDS: Record<StepKind, { grupo: "Azure" | "Hoja" | "Drive" | "Correo" | "Avisar" | "IA"; titulo: string; texto: string; items?: boolean; escribe?: "azure" | "hoja" | "drive" | "correo" | "chat"; lider?: boolean }> = {
  estado: { grupo: "Azure", titulo: "Cambiar el estado", texto: "Pasa cada HU o Task a Planeado, En curso o Entregado.", items: true, escribe: "azure" },
  entregar: { grupo: "Azure", titulo: "Entregar", texto: "Pasa a Entregado con su evidencia (un comentario) y sus horas reales.", items: true, escribe: "azure" },
  asignar: { grupo: "Azure", titulo: "Asignar", texto: "Se la asigna a ti o a alguien de tu equipo.", items: true, escribe: "azure" },
  mover: { grupo: "Azure", titulo: "Mover a otro sprint", texto: "Al siguiente o al que elijas; la entrega pasa al mismo día del nuevo sprint.", items: true, escribe: "azure" },
  fechas: { grupo: "Azure", titulo: "Cambiar fechas u horas", texto: "El día de inicio y entrega, las horas estimadas o las completadas.", items: true, escribe: "azure" },
  crear_task: { grupo: "Azure", titulo: "Crear una Task bajo su HU", texto: "Una Task nueva en la HU del item que disparó el flujo, o en la HU que elijas.", escribe: "azure" },
  crear_hu: { grupo: "Azure", titulo: "Crear una HU", texto: "Una HU nueva en el sprint que digas. Según tu rol (si no, se la pides a tu líder).", escribe: "azure", lider: true },
  clonar_hu: { grupo: "Azure", titulo: "Clonar la HU a otro sprint", texto: "Copia la HU (y sus Tasks pendientes) al sprint siguiente o al que elijas.", items: true, escribe: "azure", lider: true },
  comentar: { grupo: "Azure", titulo: "Comentar", texto: "Deja un comentario en cada HU o Task.", items: true, escribe: "azure" },
  etiquetar: { grupo: "Azure", titulo: "Poner o quitar etiquetas", texto: "Agrega o quita etiquetas en cada HU o Task.", items: true, escribe: "azure" },
  cerrar: { grupo: "Azure", titulo: "Cerrar", texto: "Pasa a Cerrado lo entregado y revisado.", items: true, escribe: "azure", lider: true },
  cerrar_listas: { grupo: "Azure", titulo: "Cerrar las listas para cerrar", texto: "Las Tasks de tu equipo entregadas que cumplen todas las reglas, siempre con tu permiso.", escribe: "azure", lider: true },
  crear_sprint: { grupo: "Azure", titulo: "Crear el sprint siguiente", texto: "Sigue al último, con su misma duración; si ya existe, no hace nada.", escribe: "azure", lider: true },
  plan: { grupo: "Hoja", titulo: "Poner al día mi pestaña del plan", texto: "Tu fila de cada Task bajo su HU, el estado de cada semana y el número de la Task.", escribe: "hoja" },
  hoja: { grupo: "Hoja", titulo: "Actualizar una hoja", texto: "En las filas de cada HU o Task, pone los valores que digas.", items: true, escribe: "hoja" },
  pestanas: { grupo: "Hoja", titulo: "Crear las pestañas del plan", texto: "La pestaña de quien llegue a tu equipo, copiada de la pestaña modelo.", escribe: "hoja", lider: true },
  hoja_leer: { grupo: "Hoja", titulo: "Leer una fila", texto: "Busca la fila (por número de Task, persona o lo que digas) y deja sus valores para los pasos siguientes." },
  hoja_fila: { grupo: "Hoja", titulo: "Agregar una fila", texto: "Una fila nueva al final de la pestaña con los valores que digas.", escribe: "hoja" },
  pestana: { grupo: "Hoja", titulo: "Crear una pestaña desde una modelo", texto: "Copia una pestaña de una hoja tuya con el nombre que digas.", escribe: "hoja" },
  drive_crear: { grupo: "Drive", titulo: "Crear un archivo desde una plantilla", texto: "Copia una plantilla (Doc, hoja o Excel) con su nombre y cambia los textos que digas.", escribe: "drive" },
  drive_copiar: { grupo: "Drive", titulo: "Copiar un archivo", texto: "Una copia, con otro nombre o en otra carpeta.", escribe: "drive" },
  drive_mover: { grupo: "Drive", titulo: "Mover a una carpeta", texto: "El archivo del paso anterior, o el que elijas, pasa a otra carpeta.", escribe: "drive" },
  drive_renombrar: { grupo: "Drive", titulo: "Renombrar", texto: "Le cambia el nombre a un archivo.", escribe: "drive" },
  drive_compartir: { grupo: "Drive", titulo: "Compartir", texto: "Con tu líder o compañeros del área; el líder, también con su equipo o fuera de él.", escribe: "drive" },
  drive_subir: { grupo: "Drive", titulo: "Subir un informe o evidencia", texto: "Arma tu informe de horas (o el de tu equipo) o la evidencia de cada Task y lo sube a una carpeta.", escribe: "drive" },
  drive_buscar: { grupo: "Drive", titulo: "Buscar un archivo y su enlace", texto: "Encuentra un archivo por su nombre; su enlace queda para los pasos siguientes." },
  drive_carpeta: { grupo: "Drive", titulo: "Crear una carpeta", texto: "Una carpeta dentro de otra; si ya existe, usa esa.", escribe: "drive" },
  correo: { grupo: "Correo", titulo: "Enviar un correo", texto: "Desde tu Gmail, con un texto tuyo y, si quieres, un informe o la evidencia adjunta.", escribe: "correo" },
  recordar: { grupo: "Avisar", titulo: "Recordarme", texto: "Un aviso para ti con el texto que escribas." },
  sin_tasks: { grupo: "Avisar", titulo: "Recordar a quien no tiene Tasks hoy", texto: "A ti o, si eres líder, a cada quien de tu equipo sin Tasks para hoy: por Linky o en el espacio." },
  informe_horas: { grupo: "Avisar", titulo: "Informe de horas de la semana", texto: "Azure contra Ripor y contra la jornada, tuyo o de tu equipo: en un aviso o en el espacio." },
  mensaje: { grupo: "Avisar", titulo: "Escribirle a alguien", texto: "Un mensaje en Linky a tu líder, a tu equipo, a la persona de cada HU o Task o a quien elijas." },
  google_chat: { grupo: "Avisar", titulo: "Publicar en Google Chat", texto: "Un mensaje en el espacio de tu equipo, por su enlace o con la cuenta del área (también en el hilo que lo disparó).", escribe: "chat" },
  revisar_persona: { grupo: "Avisar", titulo: "Volver a revisar y responder en el hilo", texto: "Revisa otra vez las reglas del área de quien escribió y le contesta en el hilo si quedó al día o qué sigue faltando.", escribe: "chat" },
  revision: { grupo: "Avisar", titulo: "Revisión Azure del equipo", texto: "El mensaje de cada persona y las listas para cerrar: para revisar o publicados en el espacio, cada persona en su hilo.", lider: true },
  pedido: { grupo: "IA", titulo: "Pedirle algo a Linky", texto: "Un resumen, revisar algo o preparar tu registro, con tus «Reglas para la IA»." },
  solicitud: { grupo: "IA", titulo: "Atender la solicitud", texto: "Si cumple tus criterios, prepara o crea la HU o la Task.", lider: true },
};
/** Datos del disparador que se pueden poner en un texto. */
export const STEP_TOKENS = { "{numero}": "Número", "{titulo}": "Título", "{estado}": "Estado", "{persona}": "Persona", "{hu}": "Su HU" } as const;
/** Los del mensaje de Google Chat que disparó el flujo. */
export const CHAT_TOKENS = { "{autor}": "Quién escribió", "{mensaje}": "Su mensaje" } as const;
/** Un texto con los datos del mensaje de Google Chat que disparó el flujo. */
export const fillMessage = (t: string, m?: { autor: string; texto: string }) => (m ? t.replace(/\{autor\}/g, m.autor).replace(/\{mensaje\}/g, m.texto.length > 300 ? `${m.texto.slice(0, 300)}…` : m.texto) : t);

/** Dónde escribe un paso: Azure, una hoja o Google Chat (la revisión, solo si se publica). */
export const stepWrites = (s: { tipo: StepKind; publicar?: boolean; donde?: string }) =>
  s.tipo === "revision" ? (s.publicar ? "chat" : undefined) : s.tipo === "sin_tasks" || s.tipo === "informe_horas" ? (s.donde === "chat" || s.donde === "ambos" ? "chat" : undefined) : STEP_KINDS[s.tipo].escribe;
/**
 * Datos del flujo: el archivo que dejó el disparador o un paso anterior (su enlace, nombre y carpeta), el correo que llegó (quién y
 * el asunto) y el día. Los de una fila leída van como {fila:Columna}.
 */
export const FLOW_TOKENS = { "{enlace}": "Enlace del archivo", "{nombre}": "Nombre del archivo", "{archivo}": "El archivo", "{carpeta}": "La carpeta", "{remitente}": "Quién escribió", "{asunto}": "Asunto del correo", "{hoy}": "Hoy" } as const;
/** Los datos del flujo en un texto. Lo que no está queda como se escribió. */
export const fillFlow = (template: string, data: Record<string, string>) => template.replace(/\{(enlace|nombre|archivo|carpeta|remitente|asunto|hoy|fila:[^{}]{1,120})\}/g, (all, k: string) => data[k] ?? all);
/** ¿El texto usa un dato que deja un paso anterior o el disparador? */
export const usesFlow = (t: string) => /\{(enlace|nombre|archivo|carpeta|remitente|asunto|fila:[^{}]{1,120})\}/.test(t);

/** Cuántos pasos puede tener un flujo. */
export const MAX_STEPS = 8;

/** Disparadores que no traen HU ni Tasks: las de los pasos salen de las condiciones. */
const TIME = new Set(["una_vez", "semanal", "sprint", "archivo"]);
/** ¿El flujo trae a cuáles HU o Tasks sin que el disparador las dé? */
const narrowed = (s: z.infer<typeof conditionsSchema>) => Boolean(s.items.length || s.estados.length || s.fecha !== "cualquiera" || s.etiqueta || s.titulo);
/** ¿Este paso necesita HU o Tasks del flujo? */
export const stepNeedsItems = (s: { tipo: StepKind; hu?: number; documento?: string; adjunto?: string }) => Boolean(STEP_KINDS[s.tipo].items) || (s.tipo === "crear_task" && !s.hu) || (s.tipo === "drive_subir" && s.documento === "evidencia") || (s.tipo === "correo" && s.adjunto === "evidencia");

const flow = z
  .object({
    nombre: text(120),
    cuando: whenSchema,
    si: conditionsSchema.default(EMPTY_CONDITIONS),
    pasos: z.array(stepSchema).min(1, { error: "Agrega al menos un paso." }).max(MAX_STEPS, { error: `Hasta ${MAX_STEPS} pasos.` }),
    activa: z.boolean().default(true),
    /** La persona autorizó de antemano estos cambios exactos (Azure u hoja): se aplican sin preguntar aunque su modo sea Normal. */
    sinPreguntar: z.boolean().default(false),
    /** Vigencia (p. ej. los días que el líder no está). */
    desde: day.nullable().default(null),
    hasta: day.nullable().default(null),
  })
  .superRefine((a, ctx) => {
    const kinds = a.pasos.map((p) => p.tipo);
    const at = (i: number) => ["pasos", i];
    if (a.cuando.tipo === "solicitud" && (kinds.length !== 1 || kinds[0] !== "solicitud")) ctx.addIssue({ code: "custom", message: "Con «cuando llegue una solicitud», el paso es atender la solicitud.", path: ["pasos"] });
    if (a.cuando.tipo === "chat" && kinds.includes("solicitud") && kinds.length !== 1) ctx.addIssue({ code: "custom", message: "Atender la solicitud va solo: responde en el hilo por su cuenta.", path: ["pasos"] });
    a.pasos.forEach((p, i) => {
      if (p.tipo === "revisar_persona" && (a.cuando.tipo !== "chat" || a.cuando.evento !== "respuesta")) ctx.addIssue({ code: "custom", message: "Volver a revisar va con «cuando alguien responde en un hilo».", path: at(i) });
      if (p.tipo === "google_chat" && p.hilo === "responder" && a.cuando.tipo !== "chat") ctx.addIssue({ code: "custom", message: "Responder en el hilo va con un disparador de Google Chat.", path: at(i) });
    });
    kinds.forEach((k, i) => {
      if (k === "solicitud" && a.cuando.tipo !== "solicitud" && a.cuando.tipo !== "chat") ctx.addIssue({ code: "custom", message: "Atender solicitudes va con «cuando llegue una solicitud» o con un disparador de Google Chat.", path: ["cuando"] });
      if (k === "plan" && a.cuando.tipo === "cambio" && (!/^yo$/i.test(a.cuando.persona) || a.cuando.items.length || a.cuando.objeto !== "task")) ctx.addIssue({ code: "custom", message: "Tu pestaña del plan se mantiene con tus Tasks: deja «cuando cambie una Task tuya».", path: at(i) });
    });
    const writes = a.pasos.some((p) => STEP_KINDS[p.tipo].escribe === "azure" || p.tipo === "hoja");
    // Un dato del correo solo existe si lo disparó un correo.
    a.pasos.forEach((p, i) => {
      const texts = Object.values(p).flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap((x) => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x).filter((y): y is string => typeof y === "string") : [])) : []));
      if (a.cuando.tipo !== "correo" && texts.some((t) => /\{(remitente|asunto)\}/.test(t))) ctx.addIssue({ code: "custom", message: "{remitente} y {asunto} son del correo que llega: van con «cuando llegue un correo».", path: at(i) });
      if (p.tipo === "correo" && p.para.some((x) => /^remitente$/i.test(x)) && a.cuando.tipo !== "correo") ctx.addIssue({ code: "custom", message: "Responderle a quien escribió va con «cuando llegue un correo».", path: at(i) });
    });
    if (a.cuando.tipo === "cambio" && !a.cuando.a && writes) ctx.addIssue({ code: "custom", message: "Elige a qué estado pasa.", path: ["cuando", "a"] });
    if (TIME.has(a.cuando.tipo) && a.pasos.some(stepNeedsItems) && !narrowed(a.si)) ctx.addIssue({ code: "custom", message: "Di a cuáles HU o Tasks: elige unas o pon al menos una condición (estado, fecha, etiqueta o título).", path: ["si"] });
    if (a.desde && a.hasta && a.desde > a.hasta) ctx.addIssue({ code: "custom", message: "La fecha final va después de la inicial.", path: ["hasta"] });
  });

// ---- del modelo anterior («cuándo» + una sola acción en `hacer`) al de pasos
type Loose = Record<string, unknown>;
const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);
/** Las condiciones de lo que antes era `que` (unas elegidas o un filtro). */
function conditionsOf(que: unknown): Loose {
  if (!isObj(que)) return {};
  if (Array.isArray(que.items)) return { items: que.items };
  const f = isObj(que.filtro) ? que.filtro : {};
  return { ...(f.tipo ? { tipo: f.tipo } : { tipo: "task" }), ...(f.estado ? { estados: [f.estado] } : {}), ...(f.fecha ? { fecha: f.fecha } : {}), persona: f.persona ?? "yo" };
}
/** Los pasos de lo que antes era un cambio en Azure: uno por cada cosa que cambiaba. */
function changeSteps(c: Loose): Loose[] {
  const out: Loose[] = [];
  if (c.estado) out.push({ tipo: "estado", a: c.estado });
  if (c.sprint) out.push({ tipo: "mover", sprint: c.sprint });
  if (c.persona) out.push({ tipo: "asignar", persona: c.persona });
  if (Array.isArray(c.etiquetas) && c.etiquetas.length) out.push({ tipo: "etiquetar", poner: c.etiquetas });
  if (c.comentario) out.push({ tipo: "comentar", texto: c.comentario });
  return out;
}
/**
 * Una automatización (o el borrador de una plantilla) del modelo anterior, en el de pasos. Lo que ya está en pasos pasa
 * igual. No valida: lo hace el esquema después.
 */
export function upgradeDraft(v: unknown): unknown {
  if (!isObj(v) || "pasos" in v || !isObj(v.hacer)) return v;
  const { hacer, ...rest } = v;
  const { tipo, que, cambios, ...own } = hacer;
  if (tipo === "azure") return { ...rest, si: conditionsOf(que), pasos: changeSteps(isObj(cambios) ? cambios : {}) };
  if (tipo === "hoja") return { ...rest, si: conditionsOf(que), pasos: [{ tipo: "hoja", ...own }] };
  return { ...rest, pasos: [{ tipo, ...own }] };
}

/**
 * Lo guardado (automatización o borrador de plantilla), siempre en pasos y con sus valores por defecto; lo demás que guarda
 * el servidor junto a ella (lo visto, los estados) se conserva.
 */
export function upgradeStored<T>(stored: T): T {
  const u = upgradeDraft(stored) as Loose;
  if (u === (stored as unknown) && isObj(u) && "pasos" in u && isObj(u.si)) return stored;
  const p = flow.safeParse(u);
  return (p.success ? { ...u, ...p.data } : { ...u, si: { ...EMPTY_CONDITIONS, ...(isObj(u.si) ? u.si : {}) }, pasos: Array.isArray(u.pasos) ? u.pasos : [] }) as T;
}

/** La automatización: un flujo de pasos. También acepta (y pasa a pasos) una del modelo anterior. */
export const automationSchema = z.preprocess(upgradeDraft, flow);
/** El mismo esquema sin la conversión del modelo anterior: es lo que ve el asistente. */
export const automationFlowSchema = flow;

/** Íconos de una plantilla (los de la interfaz). */
export const TEMPLATE_ICONS = ["bolt", "play", "check", "bell", "chat", "inbox", "boards", "sheet", "clock", "folder", "mail"] as const;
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
  templateUse: z.object({ dia: day.optional(), hora: hour.optional(), carpeta: z.string().trim().max(500).optional(), hoja: z.string().trim().max(500).optional(), draft: automationSchema.optional() }).default({}),
};

export type AutomationWhen = z.infer<typeof whenSchema>;
export type AutomationConditions = z.infer<typeof conditionsSchema>;
/** Los datos de cada HU o Task en un texto: {numero}, {titulo}, {estado}, {persona} y {hu} por los suyos. */
export const fillItem = (template: string, it: { id: number; titulo: string; estado: string; persona?: string; hu?: number }) =>
  template
    .replace(/\{numero\}/g, String(it.id))
    .replace(/\{titulo\}/g, it.titulo)
    .replace(/\{estado\}/g, it.estado)
    .replace(/\{persona\}/g, it.persona ?? "")
    .replace(/\{hu\}/g, it.hu ? `#${it.hu}` : "");
/** ¿El texto usa datos de cada HU o Task? */
export const usesItem = (t: string) => /\{(numero|titulo|estado|persona|hu)\}/.test(t);

/** Lo que envía la interfaz (los valores por defecto se pueden omitir). */
export type AutomationDraft = z.input<typeof flow>;
export type AutomationInput = z.infer<typeof flow>;
/** Lo que haría ahora, sin escribir nada («Ver qué haría ahora»). */
export type AutomationPreview = {
  /** Las HU o Tasks con que corrió la prueba. */
  items: Array<{ id: number; titulo: string; estado: string }>;
  /** Con un disparador de Azure: se probó con las que hoy cumplen las condiciones, como si acabaran de dispararlo. */
  ejemplo: boolean;
  pasos: Array<{ titulo: string; lineas: string[]; aviso?: string }>;
};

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
  /** Lo que le falta a su dueña para que los pasos de Azure puedan correr (p. ej. la configuración inicial). */
  falta?: string;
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
/** Lo que hay que decir para usarla: una que corre una vez y su hora ya pasó pide el día y la hora; otras, la carpeta de Drive o la hoja. */
export type TemplateGap = "dia" | "hora" | "carpeta" | "hoja";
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
