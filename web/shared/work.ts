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
 * En el lienzo, el flujo es un grafo (`grafo`): el disparador («inicio»), los pasos y los nodos **Si**, unidos por aristas. Un Si
 * reparte las HU o Tasks que le llegan (o, con un correo o un mensaje de Google Chat de disparador, mira el correo o el mensaje):
 * lo que cumple sigue por **Sí** y lo demás por **No**; una rama a la que no llega nada no corre. Un nodo puede tener varias
 * entradas (dos ramas que se juntan en un paso común): corre una vez, con lo que le llegue por cualquiera de ellas y sin repetir.
 * Sin vueltas: el grafo sale del disparador y siempre va hacia adelante. `pasos` sigue siendo la lista de acciones, en el orden
 * en que corren (el recorrido del grafo, cada nodo después de todos los que le llegan); cada nodo de paso dice cuál es la suya.
 *
 * Las guardadas con el modelo anterior («cuándo» + una sola acción en `hacer`) se leen y se aceptan igual: `upgradeDraft` las
 * pasa al modelo de pasos sin perder nada, y sin `grafo` los pasos quedan en fila, uno tras otro.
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
  /** Solo en un nodo Si con «cuando llegue un correo»: quién lo envía (nombre o correo) y el asunto contienen. */
  remitente: z.string().trim().max(LIMITS.emailChars, { error: MSG.tooLong(LIMITS.emailChars) }).optional(),
  asunto: z.string().trim().max(200, { error: MSG.tooLong(200) }).optional(),
  /** Solo en un nodo Si con un disparador de Google Chat: quién escribió (nombre o correo) y el mensaje contienen. */
  autor: z.string().trim().max(LIMITS.emailChars, { error: MSG.tooLong(LIMITS.emailChars) }).optional(),
  mensaje: z.string().trim().max(200, { error: MSG.tooLong(200) }).optional(),
});
export const EMPTY_CONDITIONS = conditionsSchema.parse({});
export type FlowConditions = z.infer<typeof conditionsSchema>;
/** ¿El Si mira el correo que llegó? ¿Y el mensaje de Google Chat? */
export const looksAtMail = (s: Partial<FlowConditions>) => Boolean(s.remitente || s.asunto);
export const looksAtChat = (s: Partial<FlowConditions>) => Boolean(s.autor || s.mensaje);
/** ¿Mira el correo o el mensaje que disparó el flujo (y no las HU o Tasks)? */
export const looksAtEvent = (s: Partial<FlowConditions>) => looksAtMail(s) || looksAtChat(s);
/** ¿Mira las HU o Tasks? */
export const looksAtItems = (s: Partial<FlowConditions>) => Boolean(s.items?.length || s.estados?.length || (s.fecha && s.fecha !== "cualquiera") || s.etiqueta || s.titulo || s.tipo || s.persona || s.proyecto || s.sprint);
/** Lo que trae el disparador para un Si que lo mira: el correo (quién y asunto) o el mensaje de Google Chat (quién y qué dice). */
export type FlowEvent = { remitente?: string; asunto?: string; autor?: string; mensaje?: string };
const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** ¿El correo o el mensaje cumple lo que mira el Si? Cada filtro es «contiene», sin mayúsculas ni tildes. */
export function eventMatches(s: Partial<FlowConditions>, ev: FlowEvent | undefined): boolean {
  if (!ev) return false;
  const has = (hay: string | undefined, needle: string | undefined) => !needle || norm(hay ?? "").includes(norm(needle));
  return has(ev.remitente, s.remitente) && has(ev.asunto, s.asunto) && has(ev.autor, s.autor) && has(ev.mensaje, s.mensaje);
}

/** Lo que una automatización con IA puede crear o cambiar. Borrar, nunca. */
export const AI_CAN = { crearHu: "Crear HU", clonarHu: "Clonar una HU que ya existe", crearTask: "Crear Tasks en una HU que ya existe", pestana: "Crear la pestaña de la persona en el plan del área (desde la pestaña modelo)" } as const;
const longText = (max: number) => z.string().trim().max(max, { error: MSG.tooLong(max) }).default("");
/** Un texto que puede ir vacío (y no se guarda si no se dice). */
const optText = (max: number) => z.string().trim().max(max, { error: MSG.tooLong(max) }).optional();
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
  /**
   * Una HU nueva. Con `ceco` sale con el formato del área (agent/lib/azure/huArea.ts): `titulo` es su tema y Linky arma el título
   * con su consecutivo, la Feature del servicio y la etiqueta del líder. Cada campo puede usar los datos del flujo ({fila:CECO}…).
   */
  z.object({
    tipo: z.literal("crear_hu"),
    titulo: text(250).describe("Con ceco, el tema de la HU (el título lo arma Linky con el formato del área); sin ceco, el título tal cual. Puede usar datos del flujo, como {fila:Título}."),
    descripcion: z.string().trim().max(4_000, { error: MSG.tooLong(4_000) }).default(""),
    sprint: text(120).default("actual"),
    feature: item.optional(),
    ceco: optText(120).describe("CECO de la HU («421» o «421 - PROYECTO BALÚ», o {fila:CECO}): con él, la HU sale con el formato del área."),
    servicio: optText(300).describe("Servicio: el nombre o parte del nombre de su Feature, o su id (o {fila:Servicio}). Vacío: la Feature donde la persona suele tener sus HU."),
    persona: optText(LIMITS.emailChars).describe("A quién va: su correo o su nombre en Azure (o {fila:Correo}), aunque no esté en Linky. Vacío: a quien creó la automatización."),
    codigo: optText(20).describe("Código de servicio del título (dos letras), solo si la Feature aún no tiene HU que lo digan."),
    consecutivo: optText(20).describe("Consecutivo del título, solo si se fija (un número o {fila:…}). Vacío: Linky propone el que sigue."),
  }),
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
    /** leida: en la fila que leyó antes «Leer una fila» en esta misma hoja (p. ej. escribirle el número de la HU que se creó). */
    filas: z.enum(["buscar", "leida"]).optional().describe("buscar (por defecto): las filas de cada HU o Task, donde la columna de buscar las nombra. leida: la fila que leyó antes hoja_leer en esta misma hoja; buscar no hace falta."),
    /** Las filas: las que en esta columna (letra o título) contengan el texto. {numero}, {titulo} y {estado} son los de cada HU o Task. */
    buscar: z.object({ columna: z.string().trim().max(120, { error: MSG.tooLong(120) }).default(""), contiene: text(300).default("{numero}") }).default({ columna: "", contiene: "{numero}" }),
    poner: z.array(cellPut).min(1, { error: "Di qué poner." }).max(10, { error: MSG.invalid }),
  }).refine((s) => s.filas === "leida" || s.buscar.columna !== "", { error: MSG.required, path: ["buscar", "columna"] }),
  /** Líder: crear desde la pestaña modelo la pestaña de quien de su equipo aún no tiene (o de las personas elegidas). */
  z.object({ tipo: z.literal("pestanas"), personas: z.array(id).max(200).default([]) }),
  /**
   * Leer la primera fila que coincida: sus valores quedan para los pasos siguientes como {fila:Columna}. Con `vacia`, la primera
   * con esa columna vacía (y otros datos) que esta automatización aún no tomó: una fila nueva por atender.
   */
  z
    .object({
      tipo: z.literal("hoja_leer"),
      hoja: text(300),
      pestana: z.string().trim().max(120, { error: MSG.tooLong(120) }).default(""),
      buscar: z.object({
        columna: text(120),
        contiene: z.string().trim().max(300, { error: MSG.tooLong(300) }).default(""),
        vacia: z.boolean().optional().describe("true: la primera fila con esta columna vacía (y otros datos) que la automatización aún no tomó, como un pedido sin número de Azure. Una fila tomada no se repite mientras no cambie."),
      }),
    })
    .refine((s) => s.buscar.vacia || s.buscar.contiene !== "", { error: MSG.required, path: ["buscar", "contiene"] }),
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
    /** Lo que el líder quiere que se tenga en cuenta en las HU, en sus palabras. Opcional. */
    criterios: z.string().trim().max(4_000, { error: MSG.tooLong(4_000) }).default(""),
    /** Lo mismo para las Tasks. Opcional. */
    criteriosTask: z.string().trim().max(4_000, { error: MSG.tooLong(4_000) }).default(""),
    /** crear: una Task nueva queda en Azure sin esperar; todo lo demás, y con preparar también las Tasks, lo aprueba el líder. */
    modo: z.enum(["crear", "preparar"]).default("preparar"),
    /** De quién (vacío: cualquiera que le escriba). */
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
  crear_hu: { grupo: "Azure", titulo: "Crear una HU", texto: "Una HU nueva en el sprint que digas. Según tu rol o con «Puedo crear HU» en ese proyecto (si no, se la pides a tu líder).", escribe: "azure", lider: true },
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
  solicitud: { grupo: "IA", titulo: "Atender la solicitud", texto: "Entiende lo que te piden, lo busca en Azure y lo deja listo para tu permiso.", lider: true },
};
/** Datos del disparador que se pueden poner en un texto. */
export const STEP_TOKENS = { "{numero}": "Número", "{titulo}": "Título", "{estado}": "Estado", "{persona}": "Persona", "{hu}": "Su HU" } as const;
/** Los del mensaje de Google Chat que disparó el flujo. */
export const CHAT_TOKENS = { "{autor}": "Quién escribió", "{mensaje}": "Su mensaje" } as const;
/** Un texto con los datos del mensaje de Google Chat que disparó el flujo. */
export const fillMessage = (t: string, m?: { autor: string; texto: string }) => (m ? t.replace(/\{autor\}/g, m.autor).replace(/\{mensaje\}/g, m.texto.length > 300 ? `${m.texto.slice(0, 300)}…` : m.texto) : t);
/** Lo del mensaje de Google Chat que disparó el flujo, como datos del flujo: así llega a cualquier paso, no solo a los avisos y mensajes. */
export const chatData = (m?: { autor: string; texto: string }): Record<string, string> => (m ? { autor: m.autor, mensaje: fillMessage("{mensaje}", m) } : {});

/** Dónde escribe un paso: Azure, una hoja o Google Chat (la revisión, solo si se publica). */
export const stepWrites = (s: { tipo: StepKind; publicar?: boolean; donde?: string }) =>
  s.tipo === "revision" ? (s.publicar ? "chat" : undefined) : s.tipo === "sin_tasks" || s.tipo === "informe_horas" ? (s.donde === "chat" || s.donde === "ambos" ? "chat" : undefined) : STEP_KINDS[s.tipo].escribe;
/**
 * Datos del flujo: el archivo que dejó el disparador o un paso anterior (su enlace, nombre y carpeta), el correo que llegó (quién y
 * el asunto) y el día. Los de una fila leída van como {fila:Columna}.
 */
export const FLOW_TOKENS = { "{enlace}": "Enlace del archivo", "{nombre}": "Nombre del archivo", "{archivo}": "El archivo", "{carpeta}": "La carpeta", "{remitente}": "Quién escribió", "{asunto}": "Asunto del correo", "{hoy}": "Hoy" } as const;
/** Los datos del flujo en un texto. Lo que no está queda como se escribió. */
export const fillFlow = (template: string, data: Record<string, string>) => template.replace(/\{(enlace|nombre|archivo|carpeta|remitente|asunto|autor|mensaje|hoy|fila:[^{}]{1,120}|nueva:[a-z]{1,20})\}/g, (all, k: string) => data[k] ?? all);
/** ¿El texto usa un dato que deja un paso anterior o el disparador? */
export const usesFlow = (t: string) => /\{(enlace|nombre|archivo|carpeta|remitente|asunto|autor|mensaje|fila:[^{}]{1,120}|nueva:[a-z]{1,20})\}/.test(t);
/** Lo que creó en Azure un paso anterior (la primera HU o Task nueva): para escribirlo, p. ej., en la fila del pedido. */
export const NEW_TOKENS = { "{nueva:numero}": "Creada: número", "{nueva:titulo}": "Creada: título", "{nueva:sprint}": "Creada: sprint", "{nueva:estado}": "Creada: estado", "{nueva:etiquetas}": "Creada: etiquetas", "{nueva:enlace}": "Creada: enlace" } as const;
/** ¿El texto usa lo que creó un paso anterior? */
export const usesNew = (t: string) => /\{nueva:[a-z]{1,20}\}/.test(t);

/** Cuántos pasos y cuántos nodos Si puede tener un flujo. */
export const MAX_STEPS = 12;
export const MAX_BRANCHES = 4;

/** Disparadores que no traen HU ni Tasks: las de los pasos salen de las condiciones. */
const TIME = new Set(["una_vez", "semanal", "sprint", "archivo"]);
/** ¿El flujo trae a cuáles HU o Tasks sin que el disparador las dé? */
const narrowed = (s: z.infer<typeof conditionsSchema>) => Boolean(s.items.length || s.estados.length || s.fecha !== "cualquiera" || s.etiqueta || s.titulo);
/** ¿Este paso necesita HU o Tasks del flujo? También las necesita el que pone sus datos en un texto ({numero}, {titulo}…): sin ellas quedarían sin llenar. */
export const stepNeedsItems = (s: { tipo: StepKind; hu?: number; documento?: string; adjunto?: string; filas?: string }) =>
  (Boolean(STEP_KINDS[s.tipo].items) && !inReadRow(s)) || (s.tipo === "crear_task" && !s.hu) || (s.tipo === "drive_subir" && s.documento === "evidencia") || (s.tipo === "correo" && s.adjunto === "evidencia") || usesItem(itemText(s));
/** ¿Escribe en la fila que leyó un paso anterior (y no en las de cada HU o Task)? */
export const inReadRow = (s: { tipo: StepKind; filas?: string }) => s.tipo === "hoja" && s.filas === "leida";
/** Lo de un paso que se llena con cada HU o Task: en la fila leída, solo lo que pone (su búsqueda no se usa). */
export const itemText = (s: { tipo: StepKind; filas?: string; poner?: unknown }) => JSON.stringify(inReadRow(s) ? s.poner : s);


// ---- el lienzo: nodos y aristas
/** El nodo del disparador. */
export const START = "inicio";
const nodeId = z.string({ error: MSG.invalid }).regex(/^[a-z0-9_-]{1,40}$/i, { error: MSG.invalid });
const coord = z.number({ error: MSG.invalid }).min(-100_000).max(100_000);
const ifNode = z.object({ id: nodeId, clase: z.literal("si"), si: conditionsSchema, x: coord.default(0), y: coord.default(0) });
const stepNode = z.object({ id: nodeId, clase: z.literal("paso"), paso: z.number({ error: MSG.invalid }).int().min(0).max(MAX_STEPS - 1), x: coord.default(0), y: coord.default(0) });
export const graphSchema = z.object({
  /** Dónde está el disparador en el lienzo. */
  inicio: z.object({ x: coord, y: coord }).default({ x: 0, y: 0 }),
  nodos: z.array(z.discriminatedUnion("clase", [ifNode, stepNode], { error: MSG.invalid })).max(MAX_STEPS + MAX_BRANCHES, { error: `Hasta ${MAX_STEPS} pasos y ${MAX_BRANCHES} «Si».` }),
  /** De un nodo (o del disparador) a otro. Las que salen de un Si dicen por cuál salida: sí o no. */
  aristas: z.array(z.object({ de: nodeId, a: nodeId, salida: z.enum(["si", "no"]).optional() })).max(MAX_STEPS + MAX_BRANCHES, { error: MSG.invalid }),
});
export type FlowGraph = z.infer<typeof graphSchema>;
export type FlowGraphInput = z.input<typeof graphSchema>;
export type GraphNode = FlowGraph["nodos"][number];
/** Los Si por los que pasa un camino y por cuál salida, desde el disparador. */
export type Branch = Array<{ nodo: string; si: z.infer<typeof conditionsSchema>; salida: "si" | "no" }>;
/** Separación de los nodos en el lienzo (cada nodo mide unos 180 × 56 px). */
export const GRID = { x: 240, y: 100 } as const;

type GraphLike = { inicio?: { x: number; y: number }; nodos: Array<{ id: string; clase: "si" | "paso"; paso?: number; si?: unknown; x?: number; y?: number }>; aristas: Array<{ de: string; a: string; salida?: "si" | "no" }> };
/** Los pasos en fila, uno tras otro (lo que se guardó sin lienzo). */
export const linearGraph = (n: number): FlowGraph => ({
  inicio: { x: 0, y: 0 },
  nodos: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, clase: "paso" as const, paso: i, x: (i + 1) * GRID.x, y: 0 })),
  aristas: Array.from({ length: n }, (_, i) => ({ de: i ? `p${i - 1}` : START, a: `p${i}` })),
});
/** Lo que sale de un nodo, en orden: el Sí antes que el No y, en cada uno, de arriba abajo. */
export function childrenOf<G extends GraphLike>(g: G, id: string): G["aristas"] {
  const at = (n: string) => g.nodos.find((x) => x.id === n);
  const rank = (e: { salida?: string }) => (e.salida === "no" ? 1 : 0);
  return g.aristas
    .map((e, k) => ({ e, k }))
    .filter(({ e }) => e.de === id)
    .sort((p, q) => rank(p.e) - rank(q.e) || (at(p.e.a)?.y ?? 0) - (at(q.e.a)?.y ?? 0) || p.k - q.k)
    .map(({ e }) => e) as G["aristas"];
}
/** Un camino, como clave: los Si y la salida por la que pasa. */
export const branchKey = (b: Branch) => b.map((x) => `${x.nodo}:${x.salida}`).join("/");
/** Lo que se alcanza desde el disparador (aunque haya vueltas). */
function reachable<G extends GraphLike>(g: G): Set<string> {
  const out = new Set<string>();
  const next = [START];
  while (next.length) {
    const id = next.pop()!;
    for (const e of g.aristas) if (e.de === id && !out.has(e.a) && g.nodos.some((n) => n.id === e.a)) (out.add(e.a), next.push(e.a));
  }
  return out;
}
/** Cuántos caminos distintos se guardan por nodo (con 4 Si no pasan de 16). */
const MAX_PATHS = 32;
/**
 * El recorrido desde el disparador: cada nodo al que se llega, en el orden en que corre (primero todo lo de una rama, después
 * la siguiente; un nodo con varias entradas, después de todas), con los caminos por los que le llega (`paths`: los Si y su
 * salida; `branch` es el primero) y su profundidad (la del camino más largo). Lo que no está conectado o queda en una vuelta
 * no aparece.
 */
export function walk<G extends GraphLike>(g: G): Array<{ node: G["nodos"][number]; branch: Branch; paths: Branch[]; depth: number }> {
  const out: Array<{ node: G["nodos"][number]; branch: Branch; paths: Branch[]; depth: number }> = [];
  const reach = reachable(g);
  // Cada nodo espera a que lleguen todas sus entradas (las que vienen de algo alcanzable).
  const left = new Map<string, number>();
  for (const e of g.aristas) if ((e.de === START || reach.has(e.de)) && reach.has(e.a)) left.set(e.a, (left.get(e.a) ?? 0) + 1);
  const paths = new Map<string, Branch[]>([[START, [[]]]]);
  const depth = new Map<string, number>([[START, 0]]);
  const go = (id: string) => {
    const from = g.nodos.find((x) => x.id === id);
    for (const e of childrenOf(g, id)) {
      const node = g.nodos.find((x) => x.id === e.a);
      if (!node || !reach.has(node.id) || !left.get(node.id)) continue;
      const step: Branch = from?.clase === "si" ? [{ nodo: from.id, si: (from.si ?? {}) as Branch[number]["si"], salida: e.salida === "no" ? "no" : "si" }] : [];
      const have = paths.get(node.id) ?? [];
      for (const b of paths.get(id) ?? []) {
        const p = [...b, ...step];
        if (have.length < MAX_PATHS && !have.some((h) => branchKey(h) === branchKey(p))) have.push(p);
      }
      paths.set(node.id, have);
      depth.set(node.id, Math.max(depth.get(node.id) ?? 0, (depth.get(id) ?? 0) + 1));
      const k = left.get(node.id)! - 1;
      left.set(node.id, k);
      if (k) continue;
      out.push({ node, branch: have[0] ?? [], paths: have, depth: depth.get(node.id)! });
      go(node.id);
    }
  };
  go(START);
  return out;
}

/** ¿El Si dice qué mira? */
const saysSomething = (s: z.infer<typeof conditionsSchema>) => looksAtItems(s) || looksAtEvent(s);

/**
 * Ordena el lienzo de izquierda a derecha: cada nivel en su columna y cada rama en su fila (el Sí arriba del No); cada nodo
 * va a la altura de su primer camino, así la fila principal queda recta. Un nodo con varias entradas va a la derecha de todas,
 * en la fila de la última rama que llega a él. Lo suelto va debajo de todo.
 */
export function layoutGraph(g: FlowGraph): FlowGraph {
  const order = walk(g);
  const depthOf = new Map(order.map((x) => [x.node.id, x.depth]));
  const left = new Map<string, number>();
  for (const e of g.aristas) if ((e.de === START || depthOf.has(e.de)) && depthOf.has(e.a)) left.set(e.a, (left.get(e.a) ?? 0) + 1);
  const pos = new Map<string, { x: number; y: number }>();
  let row = 0;
  const place = (id: string): number => {
    const x = (id === START ? 0 : (depthOf.get(id) ?? 0)) * GRID.x;
    pos.set(id, { x, y: 0 });
    const ys: number[] = [];
    for (const e of childrenOf(g, id)) {
      if (pos.has(e.a) || !left.get(e.a)) continue;
      const k = left.get(e.a)! - 1;
      left.set(e.a, k);
      if (!k) ys.push(place(e.a));
    }
    const y = ys.length ? ys[0] : row++ * GRID.y;
    pos.set(id, { x, y });
    return y;
  };
  place(START);
  let loose = 0;
  for (const n of g.nodos) if (!pos.has(n.id)) pos.set(n.id, { x: (loose++ + 1) * GRID.x, y: (row + 1) * GRID.y });
  return { inicio: pos.get(START) ?? { x: 0, y: 0 }, nodos: g.nodos.map((n) => ({ ...n, ...(pos.get(n.id) ?? { x: n.x, y: n.y }) })), aristas: g.aristas };
}
/** Con su lugar en el lienzo: lo que llega sin él (el asistente no los pone) se ordena solo. */
export const placed = (g: FlowGraph): FlowGraph => (g.nodos.length && [g.inicio, ...g.nodos].every((p) => !p.x && !p.y) ? layoutGraph(g) : g);

/** Lo que el esquema no deja pasar del lienzo: cada error con el nodo (o el paso) al que apunta. */
export function graphIssues(g: FlowGraph, steps: number): Array<{ path: Array<string | number>; message: string }> {
  const out: Array<{ path: Array<string | number>; message: string }> = [];
  const pathOf = (id: string): Array<string | number> => {
    const k = g.nodos.findIndex((n) => n.id === id);
    const n = g.nodos[k];
    return n?.clase === "paso" ? ["pasos", n.paso] : ["grafo", "nodos", k];
  };
  const ids = new Set<string>();
  g.nodos.forEach((n, k) => {
    if (n.id === START || ids.has(n.id)) out.push({ path: ["grafo", "nodos", k, "id"], message: "Dos nodos con el mismo nombre interno." });
    ids.add(n.id);
  });
  const used = new Map<number, number>();
  for (const n of g.nodos) if (n.clase === "paso") used.set(n.paso, (used.get(n.paso) ?? 0) + 1);
  for (let i = 0; i < steps; i++) if (used.get(i) !== 1) out.push({ path: ["pasos", i], message: used.get(i) ? "Ese paso está dos veces en el lienzo." : "Ese paso no está en el lienzo." });
  for (const [i] of used) if (i >= steps) out.push({ path: ["grafo", "nodos"], message: "Un nodo apunta a un paso que no existe." });
  const edges = new Set<string>();
  g.aristas.forEach((e, k) => {
    const from = e.de === START ? null : g.nodos.find((n) => n.id === e.de);
    if ((e.de !== START && !from) || !ids.has(e.a)) return out.push({ path: ["grafo", "aristas", k], message: "Una conexión apunta a un nodo que ya no está." });
    if (from?.clase === "si" && !e.salida) out.push({ path: pathOf(e.a), message: "Desde un «Si», conecta por su salida Sí o No." });
    if (from?.clase !== "si" && e.salida) out.push({ path: pathOf(e.a), message: "Solo un «Si» tiene salidas Sí y No." });
    const key = `${e.de}>${e.a}:${e.salida ?? ""}`;
    if (edges.has(key)) out.push({ path: pathOf(e.a), message: "Esa conexión está dos veces." });
    edges.add(key);
  });
  const reached = new Set(walk(g).map((x) => x.node.id));
  const reach = reachable(g);
  for (const n of g.nodos) {
    if (reach.has(n.id) && !reached.has(n.id)) out.push({ path: pathOf(n.id), message: "Así el flujo daría una vuelta: conecta siempre hacia adelante." });
    else if (!reached.has(n.id)) out.push({ path: pathOf(n.id), message: "Conéctalo a un nodo anterior (o al disparador) para que corra." });
    if (n.clase === "si") {
      if (!saysSomething(n.si)) out.push({ path: ["grafo", "nodos", g.nodos.indexOf(n), "si"], message: "Di qué mira este «Si»: un estado, una fecha, una etiqueta, el título…" });
      if (!g.aristas.some((e) => e.de === n.id)) out.push({ path: ["grafo", "nodos", g.nodos.indexOf(n)], message: "Conecta algo a su salida Sí o No." });
    }
  }
  return out;
}

/**
 * El flujo listo para guardar: con su grafo (en fila si no traía) y los pasos en el orden en que corren. Lo suelto que no
 * llega del disparador queda al final, tal cual (el esquema ya lo marcó).
 */
export function withGraph<T extends { pasos: unknown[]; grafo?: FlowGraph }>(a: T): T & { grafo: FlowGraph } {
  if (!a.grafo) return { ...a, grafo: linearGraph(a.pasos.length) };
  const grafo = placed(a.grafo);
  const order = walk(grafo).flatMap((x) => (x.node.clase === "paso" ? [x.node.paso] : []));
  const rest = a.pasos.map((_, i) => i).filter((i) => !order.includes(i));
  const all = [...order, ...rest].filter((i, k, xs) => i < a.pasos.length && xs.indexOf(i) === k);
  const to = new Map(all.map((old, i) => [old, i]));
  return { ...a, pasos: all.map((i) => a.pasos[i]), grafo: { ...grafo, nodos: grafo.nodos.map((n) => (n.clase === "paso" && to.has(n.paso) ? { ...n, paso: to.get(n.paso)! } : n)) } };
}
/** El grafo de lo guardado (lo de antes del lienzo, en fila). */
export const graphOf = (a: { pasos: unknown[]; grafo?: FlowGraph }): FlowGraph => a.grafo ?? linearGraph(a.pasos.length);
/** La rama de cada paso, por su número: los Si por los que pasa (en un paso con varias entradas, el primer camino). */
export function branchesOf(a: { pasos: unknown[]; grafo?: FlowGraph }): Branch[] {
  return pathsOf(a).map((ps) => ps[0] ?? []);
}
/** Los caminos por los que le llega algo a cada paso, por su número (más de uno si dos ramas se juntan en él). */
export function pathsOf(a: { pasos: unknown[]; grafo?: FlowGraph }): Branch[][] {
  const out: Branch[][] = a.pasos.map(() => [[]]);
  for (const x of walk(graphOf(a))) if (x.node.clase === "paso" && x.node.paso < out.length) out[x.node.paso] = x.paths;
  return out;
}
/**
 * Los caminos en palabras más cortas: dos que solo difieren en la salida de su último Si (el Sí y el No que se juntan) son el
 * camino de antes de ese Si. Vacío si llega siempre, pase lo que pase en los Si.
 */
export function simplePaths(ps: Branch[]): Branch[] {
  let list = ps.map((p) => [...p]);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < list.length && !changed; i++)
      for (let j = i + 1; j < list.length && !changed; j++) {
        const [p, q] = [list[i], list[j]];
        if (!p.length || p.length !== q.length || branchKey(p.slice(0, -1)) !== branchKey(q.slice(0, -1)) || p[p.length - 1].nodo !== q[q.length - 1].nodo || p[p.length - 1].salida === q[q.length - 1].salida) continue;
        list = [...list.filter((_, k) => k !== i && k !== j), p.slice(0, -1)];
        changed = true;
      }
    const keys = list.map(branchKey);
    list = list.filter((p, k) => keys.indexOf(branchKey(p)) === k);
  }
  return list.some((p) => !p.length) ? [] : list;
}
/** El nodo de cada paso, por su número. */
export const nodeOfStep = (a: { pasos: unknown[]; grafo?: FlowGraph }): string[] => {
  const g = graphOf(a);
  return a.pasos.map((_, i) => g.nodos.find((n) => n.clase === "paso" && n.paso === i)?.id ?? `p${i}`);
};
/** ¿Tiene algún Si? */
export const hasBranches = (a: { grafo?: FlowGraph }) => Boolean(a.grafo?.nodos.some((n) => n.clase === "si"));

const flow = z
  .object({
    nombre: text(120),
    cuando: whenSchema,
    si: conditionsSchema.default(EMPTY_CONDITIONS),
    pasos: z.array(stepSchema).min(1, { error: "Agrega al menos un paso." }).max(MAX_STEPS, { error: `Hasta ${MAX_STEPS} pasos.` }),
    /** El lienzo: dónde va cada nodo y cómo se conectan (con ramas Sí/No). Sin él, los pasos van en fila. */
    grafo: graphSchema.optional(),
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
      if (a.cuando.tipo !== "chat" && texts.some((t) => /\{(autor|mensaje)\}/.test(t))) ctx.addIssue({ code: "custom", message: "{autor} y {mensaje} son del mensaje de Google Chat que dispara el flujo: van con un disparador de Google Chat.", path: at(i) });
      if (p.tipo === "correo" && p.para.some((x) => /^remitente$/i.test(x)) && a.cuando.tipo !== "correo") ctx.addIssue({ code: "custom", message: "Responderle a quien escribió va con «cuando llegue un correo».", path: at(i) });
      // Lo que deja otro paso existe solo si ese paso corre antes.
      const before = kinds.slice(0, i);
      if (texts.some(usesNew) && !before.some((k) => k === "crear_hu" || k === "crear_task" || k === "clonar_hu")) ctx.addIssue({ code: "custom", message: "{nueva:…} es lo que crea en Azure un paso anterior (crear una HU o una Task, o clonar): ponlo después de ese paso.", path: at(i) });
      if (inReadRow(p) && !before.includes("hoja_leer")) ctx.addIssue({ code: "custom", message: "Escribir en la fila leída va después de «Leer una fila».", path: at(i) });
    });
    if (a.cuando.tipo === "cambio" && !a.cuando.a && writes) ctx.addIssue({ code: "custom", message: "Elige a qué estado pasa.", path: ["cuando", "a"] });
    // Con ramas, lo que va después de un Si ya dice a cuáles: las que cumplen (o no) su condición.
    const paths = a.grafo ? pathsOf(a) : [];
    if (TIME.has(a.cuando.tipo) && a.pasos.some((p, i) => stepNeedsItems(p) && !(paths[i] ?? [[]]).every((b) => b.length)) && !narrowed(a.si)) ctx.addIssue({ code: "custom", message: "Di a cuáles HU o Tasks: elige unas o pon al menos una condición (estado, fecha, etiqueta o título), aquí o en un «Si» antes del paso.", path: ["si"] });
    if (a.desde && a.hasta && a.desde > a.hasta) ctx.addIssue({ code: "custom", message: "La fecha final va después de la inicial.", path: ["hasta"] });
    // El correo o el mensaje solo se miran en un Si, con su disparador y sin mezclarlos con las HU o Tasks.
    if (looksAtEvent(a.si)) ctx.addIssue({ code: "custom", message: "El correo o el mensaje se miran en un «Si» del lienzo; aquí van las HU o Tasks.", path: ["si"] });
    (a.grafo?.nodos ?? []).forEach((n, k) => {
      if (n.clase !== "si") return;
      const path = ["grafo", "nodos", k, "si"];
      if (looksAtMail(n.si) && a.cuando.tipo !== "correo") ctx.addIssue({ code: "custom", message: "El remitente y el asunto son del correo que llega: van con «cuando llegue un correo».", path });
      if (looksAtChat(n.si) && a.cuando.tipo !== "chat") ctx.addIssue({ code: "custom", message: "Quién escribió y el mensaje son de Google Chat: van con «cuando pase algo en Google Chat».", path });
      if (looksAtEvent(n.si) && looksAtItems(n.si)) ctx.addIssue({ code: "custom", message: "Un «Si» mira el correo (o el mensaje) o las HU y Tasks, no las dos: pon dos «Si» seguidos.", path });
    });
    if (a.grafo) {
      for (const issue of graphIssues(a.grafo, a.pasos.length)) ctx.addIssue({ code: "custom", ...issue });
      if ((a.cuando.tipo === "solicitud" || kinds.includes("solicitud")) && hasBranches(a)) ctx.addIssue({ code: "custom", message: "Atender la solicitud va solo, sin «Si».", path: ["grafo"] });
    }
  })
  .transform((a) => withGraph(a));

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
  if (u === (stored as unknown) && isObj(u) && "pasos" in u && isObj(u.si) && isObj(u.grafo)) return stored;
  const p = flow.safeParse(u);
  if (p.success) return { ...u, ...p.data } as T;
  // Lo que ya no valida (p. ej. una regla nueva) se conserva; sus pasos quedan en fila en el lienzo.
  const pasos = Array.isArray(u.pasos) ? u.pasos : [];
  return { ...u, si: { ...EMPTY_CONDITIONS, ...(isObj(u.si) ? u.si : {}) }, pasos, grafo: isObj(u.grafo) ? u.grafo : linearGraph(pasos.length) } as T;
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
  /** Lo mismo, sobre el lienzo: lo que haría cada nodo, por su id («inicio» es el disparador). */
  nodos: Record<string, NodeResult>;
};
/** Lo que hizo (o haría) un nodo del lienzo: hecha, espera permiso, nada que hacer, no se pudo u omitida (su rama no corrió). */
export type NodeResult = { estado: "hecha" | "espera" | "nada" | "fallida" | "omitida" | "descartada"; lineas: string[] };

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
  /** Lo que hizo cada nodo del lienzo, por su id: para verla sobre el flujo. */
  nodos?: Record<string, NodeResult>;
  creada: number;
  resuelta: number | null;
};
/**
 * Lo que impide que corra (un conector sin conectar, una hoja sin vincular, un enlace que no es de Drive, sin IA) y dónde se
 * arregla: azure (su conexión y configuración inicial), google, hoja (Conectores › Google › Hojas de cálculo), chat (el espacio o
 * la cuenta del área), ia (la conecta el admin) o editar (un dato del flujo).
 */
export type AutomationProblem = { texto: string; arreglo: "azure" | "google" | "hoja" | "chat" | "ia" | "editar" };
export type Automation = AutomationInput & {
  id: string;
  /** Lo que le falta a su dueña para que los pasos de Azure puedan correr (p. ej. la configuración inicial). */
  falta?: string;
  /** Todo lo que hoy le impide correr, con su arreglo (incluye lo de `falta`). */
  problemas?: AutomationProblem[];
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
  /** Para quién es: cualquiera («Para ti») o quien tiene equipo («Para líder»). */
  para: "ti" | "lider";
  /** Por qué no la puede usar quien mira (p. ej. «Solo líder»): se ve, pero no se usa. */
  bloqueo?: string;
};
export type TemplatesView = {
  plantillas: AutomationTemplate[];
  /** Puede compartir las suyas con su equipo. */
  comparte: boolean;
  /** Las de líder que quien no tiene equipo ve con candado (no las usa: sabe qué pedirle a su líder). */
  deLider?: AutomationTemplate[];
};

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
  /** Eligió como líder a quien mira. */
  miEquipo: boolean;
  /** Lo eligió, pero quien mira aún no confirma que es de su equipo. */
  porConfirmar?: boolean;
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
