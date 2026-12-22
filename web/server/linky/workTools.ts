/**
 * Mensajes y automatizaciones para el asistente. Leer no pide nada; enviar un mensaje, guardar y borrar una automatización
 * pasan por la tarjeta de permiso, que la arma el servidor con los datos ya validados (no con lo que diga el modelo).
 */
import { createHash } from "node:crypto";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import { z } from "zod";
import type { ApprovalCard } from "../../shared/protocol.js";
import { firstError } from "../../shared/schemas.js";
import { flowSentence } from "../../shared/flowWords.js";
import { WorkSchemas, automationFlowSchema, automationSchema } from "../../shared/work.js";
import { expected, isExpected } from "../errors.js";
import type { UserRow } from "../store/db.js";
import type { Work } from "../work/index.js";
import { describe, whenText } from "../work/when.js";
import { changesBetween, emptyPatch, ifLines, patchFlow, patchOf, stepLines, stripView } from "../work/patch.js";
import type { Automation, AutomationInput, AutomationRun } from "../../shared/work.js";

type Ctx = { user: UserRow; work?: Work };
type Input = Record<string, unknown>;
type Outcome = { ok: boolean; text: string; outcome?: string[] };
/** `ask`: por qué se pregunta en modo Normal (null: es de rutina). `always`: también en Acceso total. */
export type WorkCard = ApprovalCard & { key: string; backing: { ask: string | null; always?: boolean }; /** La huella de lo que muestra la tarjeta: al permitir, se aplica solo eso. */ shown?: string };

const str = (description: string) => ({ type: "string", description });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const automationJson = (() => {
  const { $schema: _s, ...json } = z.toJSONSchema(automationFlowSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown> & { properties: Record<string, unknown> };
  return { ...json, properties: { id: str("ID de la que se cambia (vacío = una nueva). Al cambiarla, manda la automatización completa."), ...json.properties } };
})();

export const WORK_LABELS: Record<string, string> = {
  mensajes: "Leyendo tus mensajes",
  mensaje_enviar: "Enviando un mensaje",
  automatizaciones: "Revisando tus automatizaciones",
  automatizacion_guardar: "Guardando la automatización",
  automatizacion_cambiar: "Cambiando la automatización",
  automatizacion_activar: "Activando o pausando la automatización",
  automatizacion_duplicar: "Duplicando la automatización",
  automatizacion_corridas: "Revisando cómo le fue a la automatización",
  automatizacion_borrar: "Borrando la automatización",
  automatizacion_ejecutar: "Ejecutando la automatización",
  automatizacion_permitir: "Decidiendo lo que espera tu permiso",
  automatizacion_probar: "Viendo qué haría la automatización",
  plantillas: "Revisando las plantillas",
  plantilla_usar: "Creando la automatización desde la plantilla",
  plantilla_guardar: "Guardando la plantilla",
};

export const WORK_APPROVALS: Record<string, string> = {
  mensaje_enviar: "Enviar mensaje",
  automatizacion_guardar: "Guardar automatización",
  automatizacion_cambiar: "Cambiar automatización",
  automatizacion_activar: "Activar o pausar automatización",
  automatizacion_duplicar: "Duplicar automatización",
  automatizacion_borrar: "Borrar automatización",
  automatizacion_permitir: "Permitir lo que programaste",
  plantilla_usar: "Usar plantilla",
  plantilla_guardar: "Guardar como plantilla",
};

/** Las que van juntas: quien mira sus automatizaciones casi siempre quiere cambiarlas, pausarlas o ver por qué fallaron. */
export const WORK_PAIRS: Record<string, string[]> = {
  automatizaciones: ["automatizacion_cambiar", "automatizacion_activar", "automatizacion_corridas"],
  automatizacion_cambiar: ["automatizaciones"],
  automatizacion_corridas: ["automatizacion_cambiar", "automatizacion_ejecutar"],
};

export const WORK_TOOLS: Array<{ name: string; description: string; schema: Record<string, unknown> }> = [
  {
    name: "mensajes",
    description: "Mensajes de la persona con otras personas de Linky (su líder, su equipo, compañeros). Sin persona: con quién puede hablar, lo último de cada chat y lo que falta por leer. Solo lectura.",
    schema: object({ persona: str("Nombre, correo o «mi líder». Vacío = todos los chats.") }),
  },
  {
    name: "mensaje_enviar",
    description: "Le escribe a otra persona de Linky a nombre de quien conversa, solo cuando lo pide. Para pedirle al líder una HU o un cambio que su rol no hace, lider_pedir.",
    schema: object({ persona: str("Nombre, correo o «mi líder»."), texto: str("El mensaje, listo para enviar."), items: { type: "array", items: { type: "number" }, description: "HU o Tasks de las que habla." } }, ["persona", "texto"]),
  },
  {
    name: "automatizaciones",
    description: "Las automatizaciones de la persona: qué hace cada una (sus pasos numerados), cuándo, si está activa, su próxima vez, cómo le fue la última vez y lo que le impide correr. Con equipo (líder): las de su equipo que usan sus plantillas o le escriben. Solo lectura.",
    schema: object({ automatizacion: str("Nombre o ID de una (vacío: todas)."), equipo: { type: "boolean", description: "Líder: las de su equipo que le tocan." } }),
  },
  {
    name: "automatizacion_corridas",
    description: "Cómo le fue a una automatización cada vez que corrió: qué hizo cada paso y, si falló o espera, por qué y cómo se arregla. Sin automatizacion: lo último que falló en cualquiera de las suyas. Para «¿por qué falló mi automatización?». Solo lectura.",
    schema: object({ automatizacion: str("Nombre o ID (vacío: las que fallaron, de todas)."), solo: { type: "string", enum: ["todas", "fallidas"], description: "fallidas: solo las que no se hicieron." } }),
  },
  {
    name: "automatizacion_cambiar",
    description:
      "Cambia una automatización guardada, solo en lo que se pide (la tarjeta muestra antes → después): nombre, cuándo (p. ej. {hora:\"16:00\"}), condiciones, agregar, quitar o cambiar pasos (por su número en automatizaciones), las condiciones de un «Si», sus «Reglas para la IA», activa, sinPreguntar y vigencia.",
    schema: object(
      {
        automatizacion: str("Nombre o ID."),
        nombre: str("Nombre nuevo."),
        cuando: { type: "object", description: "Solo lo que cambia del disparador: {hora:\"16:00\"}, {dias:[1,2,3,4,5]}, {dia:\"2027-01-15\"}. Con otro tipo, el disparador completo como en automatizacion_guardar." },
        si: { type: "object", description: "Solo las condiciones que cambian (estados, fecha, tipo, persona, etiqueta, titulo, sprint, items); null quita una." },
        agregar: {
          type: "array",
          description: "Pasos nuevos. Sin despuesDe, al final.",
          items: { type: "object", properties: { paso: { type: "object", description: "El paso como en automatizacion_guardar: {tipo:\"google_chat\", texto:\"…\"}, {tipo:\"recordar\", texto:\"…\"}…" }, despuesDe: { type: "number", description: "Número del paso tras el que va (0: justo después del disparador)." }, despuesDeSi: { type: "number", description: "Número del «Si» tras el que va." }, rama: { type: "string", enum: ["si", "no"] } }, required: ["paso"] },
        },
        quitar: { type: "array", items: { type: "string" }, description: "Números de los pasos que se quitan (\"2\"), o su tipo si hay uno solo (\"comentar\")." },
        cambiar: { type: "array", description: "Pasos que cambian.", items: { type: "object", properties: { paso: { type: "string", description: "Su número (\"2\"), o su tipo si hay uno solo." }, con: { type: "object", description: "Solo los campos que cambian: {texto:\"…\"}, {a:\"entregado\"}…" } }, required: ["paso", "con"] } },
        siNodo: { type: "array", description: "Condiciones de un «Si» del flujo.", items: { type: "object", properties: { si: { type: "number", description: "Número del «Si» (1 el primero)." }, con: { type: "object" } }, required: ["si", "con"] } },
        reglas: { type: "object", description: "«Reglas para la IA» de su paso con IA, solo lo que cambia: {contexto, puede:{crearHu,clonarHu,crearTask,pestana}, formato:{tituloHu,ceco,feature,descripcionHu,tituloTask,hoja}}." },
        activa: { type: "boolean" },
        sinPreguntar: { type: "boolean", description: "Aplicar sin preguntarme: solo si la persona lo pidió." },
        desde: str("Desde qué día corre (YYYY-MM-DD); «ninguna» la quita."),
        hasta: str("Hasta qué día corre (YYYY-MM-DD); «ninguna» la quita."),
      },
      ["automatizacion"],
    ),
  },
  { name: "automatizacion_activar", description: "Pausa o vuelve a activar una automatización de la persona.", schema: object({ automatizacion: str("Nombre o ID."), activa: { type: "boolean", description: "false: pausarla; true: activarla." } }, ["automatizacion", "activa"]) },
  { name: "automatizacion_duplicar", description: "Copia una automatización de la persona; la copia queda en pausa para revisarla y cambiarla.", schema: object({ automatizacion: str("Nombre o ID."), nombre: str("Nombre de la copia (vacío: «… (copia)»).") }, ["automatizacion"]) },
  {
    name: "automatizacion_guardar",
    description:
      "Crea una automatización nueva (para cambiar una guardada, automatizacion_cambiar): un flujo Cuando → Si → Entonces, el mismo que la persona ve y edita en el lienzo. cuando: una_vez, semanal, cambio (una HU o Task pasa a un estado), nueva (le asignan o aparece una), sprint (empieza o termina), regla (una Task empieza a incumplir A1, A4, E1…), chat (en el espacio de Google Chat, leído con la cuenta del área: respuesta en un hilo, mencion o mensaje; sus HU o Tasks son las que cita el mensaje), archivo (cambia una hoja vinculada, un archivo o algo en una carpeta de Drive), correo (llega uno con ese remitente, asunto o etiqueta; los números de Task del asunto son sus Tasks) o solicitud (líder: cuando alguien le escribe o le pide algo en Mensajes de Linky; su paso solicitud entiende el pedido, busca en Azure y deja lista la creación, copia, cambio, asignación, cierre o borrado para que el líder solo lo apruebe, y le responde a quien pidió; no necesita criterios ni nada configurado en las personas). " +
      "si: a cuáles HU o Tasks (ids elegidos, o tipo, estados, persona, sprint, etiqueta, título y fecha: inicia_hoy, entrega_hoy, vencidas); con cambio, nueva o regla filtra las que lo dispararon; con hora o sprint son las que cumplan ese día y hace falta al menos una condición. " +
      "pasos: una o varias acciones en orden (estado, entregar, asignar, mover, fechas, crear_task, crear_hu, clonar_hu, comentar, etiquetar, cerrar, plan, hoja, hoja_leer, hoja_fila, pestana, pestanas, drive_crear, drive_copiar, drive_mover, drive_renombrar, drive_compartir, drive_subir, drive_buscar, drive_carpeta, correo, crear_sprint, cerrar_listas, recordar, mensaje, google_chat, revisar_persona, sin_tasks, informe_horas, revision, pedido, solicitud). google_chat publica en el espacio de Google Chat (con hilo responder, en el hilo del mensaje que la disparó); revisar_persona vuelve a revisar las reglas de quien respondió y le contesta en el hilo; sin_tasks recuerda a quien no tiene Tasks hoy; informe_horas da las horas de la semana, Azure contra Ripor; revision con publicar: la «Revisión Azure» del equipo al espacio, cada persona en su hilo; crear_sprint, cerrar_listas y el informe del equipo son del líder. Con chat, {autor} y {mensaje} son los del mensaje. En los textos, {numero}, {titulo}, {estado}, {persona} y {hu} son los de cada HU o Task; {enlace}, {nombre} y {archivo}, los del archivo del disparador o del paso anterior; {remitente} y {asunto}, los del correo que llegó; {fila:Columna}, lo leído con hoja_leer; {nueva:numero}, {nueva:titulo}, {nueva:sprint}, {nueva:estado} y {nueva:etiquetas}, lo que creó en Azure un paso anterior. " +
      "grafo (opcional, para ramas como en el lienzo): nodos {id, clase: si, si: condiciones como las de si} (reparte las HU o Tasks que le llegan: las que cumplen siguen por la salida si y las demás por no; con correo, en vez de eso puede mirar el correo con remitente y asunto, y con chat el mensaje con autor y mensaje, cada uno «contiene», y todo sigue por si o por no) o {id, clase: paso, paso: su número en pasos}; aristas {de: inicio (el disparador) o el id de un nodo, a: id, salida: si o no solo cuando sale de un Si}; un nodo puede tener varias aristas que le llegan (dos ramas que se juntan: corre una vez, con lo de las dos), sin vueltas. Sin grafo, los pasos van en fila. " +
      "Usa ids reales. sinPreguntar (y modo crear en las solicitudes, que deja crear sin esperar las Tasks nuevas) solo si la persona dijo que se haga sin volver a preguntarle. Antes de guardar, automatizacion_probar muestra qué haría.",
    schema: automationJson,
  },
  {
    name: "automatizacion_probar",
    description: "Lo que haría ahora una automatización: una guardada (automatizacion, su nombre) o una nueva (la misma forma que automatizacion_guardar). Qué HU o Tasks tocaría y cómo, con vistas previas reales que se descartan. No escribe nada.",
    schema: (() => {
      const { properties, required: _r, ...rest } = automationJson as typeof automationJson & { required?: string[] };
      const { id: _id, ...props } = properties;
      return { ...rest, properties: { automatizacion: str("Nombre o ID de una guardada (entonces no mandes lo demás)."), ...props } };
    })(),
  },
  { name: "automatizacion_borrar", description: "Borra una automatización de la persona (siempre con su permiso). Para dejar de usarla un tiempo, automatizacion_activar.", schema: object({ automatizacion: str("Nombre o ID.") }, ["automatizacion"]) },
  { name: "automatizacion_ejecutar", description: "Corre ahora una automatización de la persona, sin esperar su hora. Un cambio en Azure pide permiso igual que a su hora.", schema: object({ automatizacion: str("Nombre o ID.") }, ["automatizacion"]) },
  {
    name: "automatizacion_permitir",
    description: "Decide una ejecución que espera permiso (las lista automatizaciones en esperanPermiso): aplicar escribe en Azure lo que muestra, descartar la deja sin hacer. Solo cuando la persona lo pide.",
    schema: object({ ejecucion: str("ID de la ejecución que espera permiso."), decision: { type: "string", enum: ["aplicar", "descartar"], description: "aplicar o descartar." } }, ["ejecucion", "decision"]),
  },
  {
    name: "plantillas",
    description: "Plantillas de automatización que la persona puede usar: de fábrica, las suyas y las que le compartió su líder, con lo que hace cada una y lo que falta para usarla. Solo lectura.",
    schema: object({}),
  },
  {
    name: "plantilla_usar",
    description: "Crea con una plantilla la automatización de la persona, ya configurada y activa (queda suya y la puede cambiar). Si la plantilla dice que falta el día y la hora, la carpeta de Drive o la hoja, pregúntalos y mándalos.",
    schema: object({ id: str("ID de la plantilla (de plantillas)."), dia: str("YYYY-MM-DD, solo si falta."), hora: str("HH:MM, solo si falta o si la persona pide otra hora."), carpeta: str("Enlace de la carpeta de Drive, solo si falta."), hoja: str("Nombre o enlace de la hoja o archivo, solo si falta.") }, ["id"]),
  },
  {
    name: "plantilla_guardar",
    description: "Guarda como plantilla propia una automatización de la persona, para usarla otra vez. compartir (solo líder o admin): su equipo la ve y la usa, sin cambiarla.",
    schema: object({ automatizacion: str("Nombre o ID de la automatización."), titulo: str("Nombre de la plantilla (vacío: el de la automatización)."), compartir: { type: "boolean", description: "Compartirla con su equipo." } }, ["automatizacion"]),
  },
];
const NAMES = new Set(WORK_TOOLS.map((t) => t.name));
export const isWorkTool = (name: string) => NAMES.has(name);
/** Sin otras personas (modo single) no hay mensajes; un turno lanzado por una automatización no maneja automatizaciones. */
export function workToolAllowed(name: string, work: Work | undefined, multi: boolean): boolean {
  if (!work) return false;
  return name.startsWith("mensaje") ? multi : !work.scheduled || name === "automatizaciones" || name === "plantillas";
}

/** Lo que hace una plantilla, en palabras; la que pide una carpeta o una hoja aún no está completa: se dice su flujo. */
const queHace = (draft: unknown) => {
  const p = automationSchema.safeParse(draft);
  return p.success ? describe(p.data).slice(1) : [flowSentence(draft as Parameters<typeof flowSentence>[0], (d) => d)];
};

/** El día y la hora que la persona dijo para una plantilla (los demás campos no se toman del modelo). */
const extraOf = (input: Input) => {
  const p = WorkSchemas.templateUse.safeParse({ ...(typeof input.dia === "string" && input.dia ? { dia: input.dia } : {}), ...(typeof input.hora === "string" && input.hora ? { hora: input.hora } : {}), ...(typeof input.carpeta === "string" && input.carpeta ? { carpeta: input.carpeta } : {}), ...(typeof input.hoja === "string" && input.hoja ? { hoja: input.hoja } : {}) });
  if (!p.success) throw expected(firstError(p.error), 400);
  return p.data;
};

const OFF: Outcome = { ok: false, text: "Esta herramienta no está disponible aquí." };
/** La automatización de la que se habla: por nombre o por id (los modelos mandan una u otra). */
const refOf = (input: Input) => String(input.automatizacion ?? input.id ?? "").trim();
const RUN_WORDS: Record<AutomationRun["estado"], string> = { corriendo: "En curso", hecha: "Hecha", espera: "Espera tu permiso", nada: "Nada que cambiar", fallida: "No se pudo", omitida: "No corrió", descartada: "No permitida" };
/** El primer error del esquema, con el paso al que apunta: «Paso 2 (texto): …». */
function issueText(e: z.ZodError): string {
  const i = e.issues[0];
  const [head, n, field] = i.path;
  const where = head === "pasos" && typeof n === "number" ? `Paso ${n + 1}${typeof field === "string" ? ` (${field})` : ""}` : i.path.join(".");
  return `${where ? `${where}: ` : ""}${firstError(e)}`;
}
/** La hora en la zona de la jornada, corta. */
const at = (ms: number, zona: string) => new Intl.DateTimeFormat("es-CO", { timeZone: zona, dateStyle: "medium", timeStyle: "short" }).format(ms);
/** Lo que queda después de un cambio pedido en el chat: validado igual que en el editor. */
async function changed(ctx: Ctx, input: Input): Promise<{ id: string; before: AutomationInput; after: AutomationInput; lines: string[]; hash: string }> {
  const work = ctx.work!;
  const a = await work.automations.byName(ctx.user, refOf(input));
  const before = automationSchema.parse(stripView(a.body as AutomationInput));
  const patch = patchOf(input);
  if (emptyPatch(patch)) throw expected("No dijiste qué cambiar: nombre, cuándo, condiciones, pasos, reglas, activa o sin preguntar.", 400);
  const p = automationSchema.safeParse(patchFlow(before, patch));
  if (!p.success) throw expected(issueText(p.error), 400);
  await work.automations.validate(ctx.user, p.data);
  const lines = changesBetween(before, p.data, await work.automations.names());
  if (!lines.length) throw expected("Con eso queda igual que antes: no hay nada que cambiar.", 400);
  return { id: a.id, before, after: p.data, lines, hash: createHash("sha256").update(JSON.stringify([a.id, before, p.data])).digest("hex") };
}
/** Cuándo corre después de guardarla, en palabras. */
function nextWords(a: { activa: boolean; proxima: number | null; cuando: AutomationInput["cuando"] }) {
  if (!a.activa) return "En pausa";
  if (a.proxima) return `Próxima vez: ${new Intl.DateTimeFormat("es-CO", { timeZone: workTimeZone(), dateStyle: "full", timeStyle: "short" }).format(a.proxima)}`;
  return a.cuando.tipo === "solicitud" ? "Activa: corre cuando llegue una solicitud" : "Activa: corre cuando pase lo que dice su «Cuando»";
}
const message = (e: unknown) => {
  if (isExpected(e)) return (e as Error).message;
  throw e;
};

export async function runWorkTool(name: string, input: Input, ctx: Ctx): Promise<Outcome> {
  const { work, user } = ctx;
  if (!work) return OFF;
  try {
    if (name === "mensajes") {
      const who = typeof input.persona === "string" ? input.persona.trim() : "";
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
      if (!who) {
        const t = await work.people.threads(user);
        return { ok: true, text: JSON.stringify({ sinLeer: t.sinLeer, personas: t.hilos.map((h) => ({ nombre: h.persona.nombre, correo: h.persona.correo, rol: h.persona.rol, ...(h.persona.miLider ? { esTuLider: true } : {}), ...(h.persona.miEquipo ? { esDeTuEquipo: true } : {}), sinLeer: h.sinLeer, ...(h.ultimo ? { ultimo: { texto: h.ultimo.texto.slice(0, 200), utc: day(h.ultimo.creado) } } : {}) })) }) };
      }
      const other = await work.people.find(user, who);
      const c = await work.people.conversation(user, other.id);
      return { ok: true, text: JSON.stringify({ con: c.persona.nombre, mensajes: c.mensajes.slice(-30).map((m) => ({ de: m.de === user.id ? "la persona" : c.persona.nombre, texto: m.texto, utc: day(m.creado), ...(m.items.length ? { items: m.items } : {}), ...(m.solicitud ? { solicitud: m.solicitud } : {}), ...(m.automatico ? { automatico: true } : {}) })) }) };
    }
    if (name === "automatizaciones") {
      const ref = refOf(input);
      const id = ref ? (await work.automations.byName(user, ref)).id : "";
      const all = await work.automations.list(user);
      const list = id ? all.automatizaciones.filter((a) => a.id === id) : all.automatizaciones;
      const historial = id && list.length ? (await work.automations.runs(user, id)).slice(0, 10).map((r) => ({ ejecucion: r.id, estado: RUN_WORDS[r.estado], cuando: at(r.creada, all.zona), detalle: r.detalle.slice(0, 4) })) : undefined;
      const esperan = (await work.automations.waiting(user)).filter((r) => !id || r.automatizacion === id);
      const nameOf = await work.automations.names();
      const equipo = input.equipo === true ? await work.automations.teamList(user) : undefined;
      return {
        ok: true,
        text: JSON.stringify({
          zona: all.zona,
          ia: all.ia,
          automatizaciones: list.map(({ vistas, ultima, problemas, falta: _f, ...a }) => ({
            id: a.id,
            nombre: a.nombre,
            activa: a.activa,
            enPalabras: flowSentence(a, (d) => d, nameOf),
            cuando: whenText(a.cuando),
            pasos: stepLines(a, nameOf),
            ...(ifLines(a).length ? { condicionesSi: ifLines(a) } : {}),
            ...(a.sinPreguntar ? { sinPreguntar: true } : {}),
            proxima: a.proxima ? at(a.proxima, all.zona) : null,
            ultima: ultima ? { estado: RUN_WORDS[ultima.estado], cuando: at(ultima.creada, all.zona), detalle: ultima.detalle.slice(0, 3) } : null,
            ...(problemas?.length ? { noPuedeCorrer: problemas.map((x) => x.texto) } : {}),
            // Con pocas (o una), también sus campos: así se cambia el que es (p. ej. publicar en la revisión) y no se agrega otro paso.
            ...(id || list.length <= 10 ? { definicion: { cuando: a.cuando, si: a.si, pasos: a.pasos } } : {}),
            ...(id ? { items: vistas } : {}),
          })),
          ...(esperan.length ? { esperanPermiso: esperan.map((r) => ({ ejecucion: r.id, automatizacion: r.automatizacion, porque: r.porque, detalle: r.detalle, ...(r.persona ? { persona: r.persona } : {}) })) } : {}),
          ...(historial ? { historial } : {}),
          ...(equipo ? { equipo: equipo.map((e) => ({ ...e, ultima: e.ultima ? { estado: RUN_WORDS[e.ultima.estado], detalle: e.ultima.detalle, cuando: at(e.ultima.cuando, all.zona) } : null })) } : {}),
        }),
      };
    }
    if (name === "automatizacion_corridas" && !refOf(input)) {
      // «¿Por qué falló mi automatización?» sin decir cuál: lo último que no se hizo, en cualquiera de las suyas.
      const zona = workTimeZone();
      const all = (await work.automations.list(user)).automatizaciones;
      const bad = (await Promise.all(all.map(async (a) => (await work.automations.runs(user, a.id)).filter((r) => r.estado === "fallida" || r.estado === "omitida" || r.estado === "espera").map((r) => ({ a, r }))))).flat();
      const list = bad.sort((x, y) => y.r.creada - x.r.creada).slice(0, 6);
      return {
        ok: true,
        text: JSON.stringify({
          corridas: list.map(({ a, r }) => {
            const d = work.automations.diagnose(r, a);
            return { automatizacion: a.nombre, ejecucion: r.id, estado: RUN_WORDS[r.estado], cuando: at(r.creada, zona), detalle: r.detalle.slice(0, 6), ...(d ? { porQue: d.porque, comoArreglarla: d.arreglo, ...(d.pasos.length ? { pasos: d.pasos } : {}) } : {}), ...(a.problemas?.length ? { hoyNoPuedeCorrer: a.problemas } : {}) };
          }),
          ...(list.length ? {} : { nota: "Ninguna de sus automatizaciones tiene corridas fallidas ni pendientes." }),
        }),
      };
    }
    if (name === "automatizacion_corridas") {
      const a = await work.automations.byName(user, refOf(input));
      const view = await work.automations.one(user, a.id);
      const zona = workTimeZone();
      const all = await work.automations.runs(user, a.id);
      const list = (input.solo === "fallidas" ? all.filter((r) => r.estado === "fallida" || r.estado === "omitida" || r.estado === "espera") : all).slice(0, 8);
      return {
        ok: true,
        text: JSON.stringify({
          automatizacion: { id: a.id, nombre: view.nombre, activa: view.activa, pasos: stepLines(view, await work.automations.names()) },
          ...(view.problemas?.length ? { hoyNoPuedeCorrer: view.problemas } : {}),
          corridas: list.map((r) => {
            const d = work.automations.diagnose(r, view);
            return { ejecucion: r.id, estado: RUN_WORDS[r.estado], cuando: at(r.creada, zona), detalle: r.detalle.slice(0, 6), ...(d ? { porQue: d.porque, comoArreglarla: d.arreglo, ...(d.pasos.length ? { pasos: d.pasos } : {}) } : {}) };
          }),
          ...(list.length ? {} : { nota: input.solo === "fallidas" ? "No tiene corridas fallidas." : "Aún no ha corrido." }),
        }),
      };
    }
    if (name === "plantillas") {
      const v = await work.templates.list(user);
      return {
        ok: true,
        text: JSON.stringify({
          puedeCompartir: v.comparte,
          plantillas: v.plantillas.map((t) => ({ id: t.id, para: t.para, origen: t.origen, titulo: t.titulo, texto: t.texto, queHace: queHace(t.draft), ...(t.de ? { de: t.de } : {}), ...(t.compartida ? { compartida: true } : {}), ...(t.falta.length ? { falta: t.falta } : {}), ...(t.usada ? { yaLaUsa: true } : {}) })),
        }),
      };
    }
    if (name === "automatizacion_probar") {
      const { id: _id, automatizacion, ...rest } = input;
      // Una guardada, por su nombre; o una nueva, completa.
      const saved = typeof automatizacion === "string" && automatizacion.trim() && !rest.pasos ? await work.automations.byName(user, automatizacion) : null;
      const p = automationSchema.safeParse(saved ? stripView(saved.body as AutomationInput) : rest);
      if (!p.success) return { ok: false, text: issueText(p.error) };
      const out = await work.automations.simulate(user, p.data);
      const problemas = await work.automations.problems(user, p.data);
      return { ok: true, text: JSON.stringify({ enPalabras: flowSentence(p.data, (d) => d), ...out, ...(problemas.length ? { noPodraCorrer: problemas.map((x) => x.texto) } : {}) }) };
    }
    if (name === "automatizacion_ejecutar") {
      const a = await work.automations.byName(user, refOf(input));
      const r = await work.automations.runNow(user, a.id);
      const d = work.automations.diagnose(r, a.body);
      return { ok: r.estado !== "fallida", text: JSON.stringify({ estado: RUN_WORDS[r.estado], detalle: r.detalle, ...(r.porque ? { porque: r.porque } : {}), ...(d && r.estado === "fallida" ? { comoArreglarla: d.arreglo } : {}) }) };
    }
  } catch (e) {
    return { ok: false, text: message(e) };
  }
  return { ok: false, text: "Esta escritura requiere la aprobación de la persona." };
}

/** La tarjeta de permiso, con los datos validados. `blocked` lo lee el modelo y corrige. */
export async function workCard(name: string, input: Input, ctx: Ctx): Promise<WorkCard> {
  const title = WORK_APPROVALS[name];
  const blocked = (why: string): WorkCard => ({ title, summary: [], blocked: why, key: name, backing: { ask: null } });
  const { work, user } = ctx;
  if (!work) return blocked(OFF.text);
  try {
    if (name === "mensaje_enviar") {
      const p = WorkSchemas.message.safeParse({ texto: input.texto, items: input.items ?? [] });
      if (!p.success) return blocked(firstError(p.error));
      const to = await work.people.find(user, String(input.persona ?? ""));
      return { title, summary: [p.data.texto], fields: [{ label: "Para", value: `${to.name || to.email}` }, ...(p.data.items.length ? [{ label: "Sobre", value: p.data.items.map((i) => `#${i}`).join(", ") }] : [])], key: `${name}:${to.id}`, backing: { ask: "Lo lee otra persona." } };
    }
    if (name === "automatizacion_borrar") {
      const a = await work.automations.one(user, (await work.automations.byName(user, refOf(input))).id);
      return { title: `Borrar «${a.nombre}»`, summary: [...describe(a).slice(1), "Deja de correr y se borra su historial. Lo que ya hizo se queda como está."], key: `automatizacion:${a.id}`, backing: { ask: "Es un borrado.", always: true } };
    }
    if (name === "automatizacion_cambiar") {
      const c = await changed(ctx, input);
      const problemas = await work.automations.problems(user, c.after);
      const unattended = work.automations.unattended(c.after) && !work.automations.unattended(c.before);
      return {
        title: `Cambiar «${c.before.nombre}»`,
        summary: c.lines,
        ...(problemas.length ? { warnings: problemas.map((x) => `No podrá correr todavía: ${x.texto}`) } : {}),
        shown: c.hash,
        key: `automatizacion:${c.id}`,
        backing: { ask: unattended ? `Después escribirá en ${work.automations.unattendedWhere(c.after)} sin volver a preguntarte.` : "Cambia cómo corre tu automatización." },
      };
    }
    if (name === "automatizacion_activar") {
      const a = await work.automations.one(user, (await work.automations.byName(user, refOf(input))).id);
      const on = input.activa === true;
      if (a.activa === on) return blocked(on ? `«${a.nombre}» ya está activa.` : `«${a.nombre}» ya está en pausa.`);
      return {
        title: `${on ? "Activar" : "Pausar"} «${a.nombre}»`,
        summary: [on ? "En pausa → activa" : "Activa → en pausa", whenText(a.cuando), ...(on ? [] : ["No corre hasta que la vuelvas a activar; lo que pase mientras tanto no la dispara."])],
        ...(on && a.problemas?.length ? { warnings: a.problemas.map((x) => `No podrá correr todavía: ${x.texto}`) } : {}),
        key: `automatizacion:${a.id}`,
        backing: { ask: on ? "Vuelve a correr sola." : "Deja de correr hasta que la actives." },
      };
    }
    if (name === "automatizacion_duplicar") {
      const a = await work.automations.one(user, (await work.automations.byName(user, refOf(input))).id);
      const nombre = typeof input.nombre === "string" && input.nombre.trim() ? input.nombre.trim() : `${a.nombre} (copia)`;
      return { title: `Duplicar «${a.nombre}»`, summary: [`Copia «${nombre}», en pausa: revísala, cámbiala y actívala`, ...describe(a).slice(1).filter((l) => l !== "Se aplica sin volver a preguntar")], key: `automatizacion-copia:${a.id}`, backing: { ask: null } };
    }
    if (name === "plantilla_usar") {
      const { template, input: draft } = await work.templates.draftFor(user, String(input.id ?? ""), extraOf(input));
      return { title: `Usar plantilla: ${template.titulo}`, summary: describe(draft, await work.automations.names()), key: `plantilla:${template.id}`, backing: { ask: work.automations.unattended(draft) ? `Después escribirá en ${work.automations.unattendedWhere(draft)} sin volver a preguntarte.` : null } };
    }
    if (name === "plantilla_guardar") {
      const a = await work.automations.one(user, (await work.automations.byName(user, refOf(input))).id);
      const compartir = input.compartir === true;
      const titulo = typeof input.titulo === "string" && input.titulo.trim() ? input.titulo.trim() : a.nombre;
      return { title, summary: [`Plantilla «${titulo}»`, ...describe(a).slice(1), ...(compartir ? ["Compartida con tu equipo: la ven y la usan, no la cambian"] : [])], key: `plantilla-de:${a.id}`, backing: { ask: compartir ? "La verá y la podrá usar tu equipo." : null } };
    }
    if (name === "automatizacion_permitir") {
      const { run, automation } = await work.automations.waitingOne(user, String(input.ejecucion ?? ""));
      const apply = input.decision === "aplicar";
      if (!apply && input.decision !== "descartar") return blocked("decision: aplicar o descartar.");
      return {
        // Sin `fields`, la tarjeta muestra cada línea de lo que hará; el porqué va en su subtítulo.
        title: `${apply ? "Permitir" : "No permitir"}: ${automation.nombre}`,
        summary: [...run.detalle, ...(run.persona ? [`Solicitud de ${run.persona}`] : [])],
        key: `automatizacion-ejecucion:${run.id}`,
        // Permitirla es justo lo que quedó pendiente: se pregunta en cualquier modo.
        backing: apply ? { ask: run.porque ?? "Escribe en Azure.", always: true } : { ask: null },
      };
    }
    const { id, ...rest } = input;
    const p = automationSchema.safeParse(rest);
    if (!p.success) return blocked(issueText(p.error));
    // Lo que su rol no permite o el servidor no tiene se dice aquí, antes de permitirla, y no al guardar.
    await work.automations.validate(user, p.data);
    const nameOf = await work.automations.names();
    const before = id ? await work.automations.byName(user, String(id)) : null;
    const problemas = await work.automations.problems(user, p.data);
    const warnings = problemas.length ? { warnings: problemas.map((x) => `No podrá correr todavía: ${x.texto}`) } : {};
    const ask = work.automations.unattended(p.data) ? `Después escribirá en ${work.automations.unattendedWhere(p.data)} sin volver a preguntarte.` : p.data.pasos.some((x) => x.tipo === "mensaje") ? "Les escribirá a otras personas." : null;
    if (before) {
      const lines = changesBetween(automationSchema.parse(stripView(before.body as AutomationInput)), p.data, nameOf);
      return { title: `Cambiar «${before.body.nombre}»`, summary: lines.length ? lines : ["Queda igual que antes."], ...warnings, key: `automatizacion:${before.id}`, backing: { ask: ask ?? "Cambia cómo corre tu automatización." } };
    }
    return { title, summary: describe(p.data, nameOf), ...warnings, key: `automatizacion:${p.data.nombre.toLowerCase()}`, backing: { ask } };
  } catch (e) {
    return blocked(message(e));
  }
}

/** Lo que queda después de guardarla: cuándo corre y lo que le impide correr (con dónde se arregla). El id abre el editor. */
function saved(a: Automation, head: string[]): Outcome {
  const next = nextWords(a);
  const problemas = a.problemas ?? [];
  return {
    ok: true,
    text: JSON.stringify({ id: a.id, nombre: a.nombre, siguiente: next, ...(problemas.length ? { noPuedeCorrer: problemas } : {}), ...(a.falta ? { falta: a.falta } : {}) }),
    outcome: [...head, next, ...problemas.map((x) => `No puede correr todavía. ${x.texto}`)],
  };
}

/** Aplica lo que la persona permitió. */
export async function applyWork(name: string, input: Input, ctx: Ctx): Promise<Outcome> {
  const { work, user } = ctx;
  if (!work) return OFF;
  try {
    if (name === "mensaje_enviar") {
      const p = WorkSchemas.message.safeParse({ texto: input.texto, items: input.items ?? [] });
      if (!p.success) return { ok: false, text: firstError(p.error) };
      const to = await work.people.find(user, String(input.persona ?? ""));
      await work.people.send(user, to.id, p.data.texto, p.data.items);
      return { ok: true, text: `Mensaje enviado a ${to.name || to.email}.`, outcome: [`Enviado a ${to.name || to.email}`] };
    }
    if (name === "automatizacion_borrar") {
      const a = await work.automations.byName(user, refOf(input));
      await work.automations.remove(user, a.id);
      return { ok: true, text: `Automatización «${a.body.nombre}» borrada.`, outcome: ["Borrada"] };
    }
    if (name === "automatizacion_cambiar") {
      const c = await changed(ctx, input);
      // Se aplica exactamente lo que mostró la tarjeta: si la automatización cambió desde entonces, no se toca.
      if (typeof input.shownPreview === "string" && input.shownPreview !== c.hash) return { ok: false, text: "La automatización cambió desde la tarjeta; no se cambió nada. Pide el cambio otra vez." };
      const a = await work.automations.save(user, c.after, c.id);
      return saved(a, ["Cambiada", ...c.lines.slice(0, 3)]);
    }
    if (name === "automatizacion_activar") {
      const a = await work.automations.toggle(user, (await work.automations.byName(user, refOf(input))).id, input.activa === true);
      return saved(a, [a.activa ? "Activa" : "En pausa"]);
    }
    if (name === "automatizacion_duplicar") {
      const from = await work.automations.byName(user, refOf(input));
      const a = await work.automations.duplicate(user, from.id, typeof input.nombre === "string" ? input.nombre : undefined);
      return saved(a, [`Copia «${a.nombre}» creada, en pausa`]);
    }
    if (name === "plantilla_usar") {
      const a = await work.templates.use(user, String(input.id ?? ""), extraOf(input));
      const next = a.proxima ? `Próxima vez: ${new Intl.DateTimeFormat("es-CO", { timeZone: (await work.automations.list(user)).zona, dateStyle: "full", timeStyle: "short" }).format(a.proxima)}` : "Activa";
      return { ok: true, text: JSON.stringify({ id: a.id, nombre: a.nombre, siguiente: next }), outcome: ["Creada y activa", next] };
    }
    if (name === "plantilla_guardar") {
      const t = await work.templates.fromAutomation(user, (await work.automations.byName(user, refOf(input))).id, typeof input.titulo === "string" ? input.titulo : undefined, input.compartir === true);
      return { ok: true, text: JSON.stringify({ id: t.id, titulo: t.titulo, compartida: Boolean(t.compartida) }), outcome: [`Plantilla «${t.titulo}» guardada`, ...(t.compartida ? ["Compartida con tu equipo"] : [])] };
    }
    if (name === "automatizacion_permitir") {
      const decision = input.decision === "aplicar" ? "aplicar" : "descartar";
      const r = await work.automations.settle(user, String(input.ejecucion ?? ""), decision);
      return { ok: r.estado !== "fallida", text: JSON.stringify(r), outcome: decision === "aplicar" ? r.detalle : ["No se hizo"] };
    }
    const { id, ...rest } = input;
    const p = automationSchema.safeParse(rest);
    if (!p.success) return { ok: false, text: firstError(p.error) };
    const a = await work.automations.save(user, p.data, id ? (await work.automations.byName(user, String(id))).id : undefined);
    return saved(a, ["Guardada"]);
  } catch (e) {
    return { ok: false, text: message(e) };
  }
}
