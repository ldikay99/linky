/**
 * Mensajes y automatizaciones para el asistente. Leer no pide nada; enviar un mensaje, guardar y borrar una automatización
 * pasan por la tarjeta de permiso, que la arma el servidor con los datos ya validados (no con lo que diga el modelo).
 */
import { z } from "zod";
import type { ApprovalCard } from "../../shared/protocol.js";
import { firstError } from "../../shared/schemas.js";
import { flowSentence } from "../../shared/flowWords.js";
import { WorkSchemas, automationFlowSchema, automationSchema } from "../../shared/work.js";
import { expected, isExpected } from "../errors.js";
import type { UserRow } from "../store/db.js";
import type { Work } from "../work/index.js";
import { describe, whenText } from "../work/when.js";

type Ctx = { user: UserRow; work?: Work };
type Input = Record<string, unknown>;
type Outcome = { ok: boolean; text: string; outcome?: string[] };
/** `ask`: por qué se pregunta en modo Normal (null: es de rutina). `always`: también en Acceso total. */
export type WorkCard = ApprovalCard & { key: string; backing: { ask: string | null; always?: boolean } };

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
  automatizacion_borrar: "Borrar automatización",
  automatizacion_permitir: "Permitir lo que programaste",
  plantilla_usar: "Usar plantilla",
  plantilla_guardar: "Guardar como plantilla",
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
    description: "Automatizaciones de la persona: qué hace cada una, cuándo, su próxima vez y lo último que pasó. Con id, también su historial. Solo lectura.",
    schema: object({ id: str("ID de una automatización.") }),
  },
  {
    name: "automatizacion_guardar",
    description:
      "Crea o cambia una automatización: un flujo Cuando → Si → Entonces, el mismo que la persona ve y edita en el lienzo. cuando: una_vez, semanal, cambio (una HU o Task pasa a un estado), nueva (le asignan o aparece una), sprint (empieza o termina), regla (una Task empieza a incumplir A1, A4, E1…), chat (en el espacio de Google Chat, leído con la cuenta del área: respuesta en un hilo, mencion o mensaje; sus HU o Tasks son las que cita el mensaje), archivo (cambia una hoja vinculada, un archivo o algo en una carpeta de Drive), correo (llega uno con ese remitente, asunto o etiqueta; los números de Task del asunto son sus Tasks) o solicitud (líder). " +
      "si: a cuáles HU o Tasks (ids elegidos, o tipo, estados, persona, sprint, etiqueta, título y fecha: inicia_hoy, entrega_hoy, vencidas); con cambio, nueva o regla filtra las que lo dispararon; con hora o sprint son las que cumplan ese día y hace falta al menos una condición. " +
      "pasos: una o varias acciones en orden (estado, entregar, asignar, mover, fechas, crear_task, crear_hu, clonar_hu, comentar, etiquetar, cerrar, plan, hoja, hoja_leer, hoja_fila, pestana, pestanas, drive_crear, drive_copiar, drive_mover, drive_renombrar, drive_compartir, drive_subir, drive_buscar, drive_carpeta, correo, crear_sprint, cerrar_listas, recordar, mensaje, google_chat, revisar_persona, sin_tasks, informe_horas, revision, pedido, solicitud). google_chat publica en el espacio de Google Chat (con hilo responder, en el hilo del mensaje que la disparó); revisar_persona vuelve a revisar las reglas de quien respondió y le contesta en el hilo; sin_tasks recuerda a quien no tiene Tasks hoy; informe_horas da las horas de la semana, Azure contra Ripor; revision con publicar: la «Revisión Azure» del equipo al espacio, cada persona en su hilo; crear_sprint, cerrar_listas y el informe del equipo son del líder. Con chat, {autor} y {mensaje} son los del mensaje. En los textos, {numero}, {titulo}, {estado}, {persona} y {hu} son los de cada HU o Task; {enlace}, {nombre} y {archivo}, los del archivo del disparador o del paso anterior; {remitente} y {asunto}, los del correo que llegó; {fila:Columna}, lo leído con hoja_leer. " +
      "grafo (opcional, para ramas como en el lienzo): nodos {id, clase: si, si: condiciones como las de si} (reparte las HU o Tasks que le llegan: las que cumplen siguen por la salida si y las demás por no) o {id, clase: paso, paso: su número en pasos}; aristas {de: inicio (el disparador) o el id de un nodo, a: id, salida: si o no solo cuando sale de un Si}; cada nodo tiene una sola arista que le llega. Sin grafo, los pasos van en fila. " +
      "Usa ids reales. sinPreguntar (y modo crear en las solicitudes) solo si la persona dijo que se haga sin volver a preguntarle. Antes de guardar, automatizacion_probar muestra qué haría.",
    schema: automationJson,
  },
  {
    name: "automatizacion_probar",
    description: "Lo que haría ahora una automatización (la misma forma que automatizacion_guardar, sin id): qué HU o Tasks tocaría y cómo, con vistas previas reales que se descartan. No escribe nada.",
    schema: (() => {
      const { properties, ...rest } = automationJson;
      const { id: _id, ...props } = properties;
      return { ...rest, properties: props };
    })(),
  },
  { name: "automatizacion_borrar", description: "Borra una automatización de la persona. Para pausarla, automatizacion_guardar con activa en false.", schema: object({ id: str("ID de la automatización.") }, ["id"]) },
  { name: "automatizacion_ejecutar", description: "Corre ahora una automatización de la persona, sin esperar su hora. Un cambio en Azure pide permiso igual que a su hora.", schema: object({ id: str("ID de la automatización.") }, ["id"]) },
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
    schema: object({ automatizacion: str("ID de la automatización."), titulo: str("Nombre de la plantilla (vacío: el de la automatización)."), compartir: { type: "boolean", description: "Compartirla con su equipo." } }, ["automatizacion"]),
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
      const id = typeof input.id === "string" ? input.id.trim() : "";
      const all = await work.automations.list(user);
      const list = id ? all.automatizaciones.filter((a) => a.id === id) : all.automatizaciones;
      const historial = id && list.length ? await work.automations.runs(user, id) : undefined;
      const esperan = (await work.automations.waiting(user)).filter((r) => !id || r.automatizacion === id);
      return {
        ok: true,
        text: JSON.stringify({
          zona: all.zona,
          automatizaciones: list.map(({ vistas, ...a }) => ({ ...a, enPalabras: flowSentence(a, (d) => d), cuandoEnPalabras: whenText(a.cuando), proxima: a.proxima ? new Date(a.proxima).toISOString() : null, items: vistas })),
          ...(esperan.length ? { esperanPermiso: esperan.map((r) => ({ ejecucion: r.id, automatizacion: r.automatizacion, porque: r.porque, detalle: r.detalle, ...(r.persona ? { persona: r.persona } : {}) })) } : {}),
          ...(historial ? { historial } : {}),
        }),
      };
    }
    if (name === "plantillas") {
      const v = await work.templates.list(user);
      return {
        ok: true,
        text: JSON.stringify({
          puedeCompartir: v.comparte,
          plantillas: v.plantillas.map((t) => ({ id: t.id, origen: t.origen, titulo: t.titulo, texto: t.texto, queHace: queHace(t.draft), ...(t.de ? { de: t.de } : {}), ...(t.compartida ? { compartida: true } : {}), ...(t.falta.length ? { falta: t.falta } : {}), ...(t.usada ? { yaLaUsa: true } : {}) })),
        }),
      };
    }
    if (name === "automatizacion_probar") {
      const { id: _id, ...rest } = input;
      const p = automationSchema.safeParse(rest);
      if (!p.success) return { ok: false, text: `${p.error.issues[0].path.join(".")}: ${firstError(p.error)}` };
      return { ok: true, text: JSON.stringify({ enPalabras: flowSentence(p.data, (d) => d), ...(await work.automations.simulate(user, p.data)) }) };
    }
    if (name === "automatizacion_ejecutar") {
      const r = await work.automations.runNow(user, String(input.id ?? ""));
      return { ok: r.estado !== "fallida", text: JSON.stringify(r) };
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
      const a = await work.automations.one(user, String(input.id ?? ""));
      return { title, summary: describe(a), key: `automatizacion:${a.id}`, backing: { ask: "Es un borrado.", always: true } };
    }
    if (name === "plantilla_usar") {
      const { template, input: draft } = await work.templates.draftFor(user, String(input.id ?? ""), extraOf(input));
      return { title: `Usar plantilla: ${template.titulo}`, summary: describe(draft, await work.automations.names()), key: `plantilla:${template.id}`, backing: { ask: work.automations.unattended(draft) ? `Después escribirá en ${work.automations.unattendedWhere(draft)} sin volver a preguntarte.` : null } };
    }
    if (name === "plantilla_guardar") {
      const a = await work.automations.one(user, String(input.automatizacion ?? ""));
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
    if (!p.success) return blocked(`${p.error.issues[0].path.join(".")}: ${firstError(p.error)}`);
    if (id) await work.automations.one(user, String(id));
    return { title: id ? "Cambiar automatización" : title, summary: describe(p.data, await work.automations.names()), key: `automatizacion:${String(id || p.data.nombre.toLowerCase())}`, backing: { ask: work.automations.unattended(p.data) ? `Después escribirá en ${work.automations.unattendedWhere(p.data)} sin volver a preguntarte.` : p.data.pasos.some((x) => x.tipo === "mensaje") ? "Les escribirá a otras personas." : null } };
  } catch (e) {
    return blocked(message(e));
  }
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
      await work.automations.remove(user, String(input.id ?? ""));
      return { ok: true, text: "Automatización borrada.", outcome: ["Borrada"] };
    }
    if (name === "plantilla_usar") {
      const a = await work.templates.use(user, String(input.id ?? ""), extraOf(input));
      const next = a.proxima ? `Próxima vez: ${new Intl.DateTimeFormat("es-CO", { timeZone: (await work.automations.list(user)).zona, dateStyle: "full", timeStyle: "short" }).format(a.proxima)}` : "Activa";
      return { ok: true, text: JSON.stringify({ id: a.id, nombre: a.nombre, siguiente: next }), outcome: ["Creada y activa", next] };
    }
    if (name === "plantilla_guardar") {
      const t = await work.templates.fromAutomation(user, String(input.automatizacion ?? ""), typeof input.titulo === "string" ? input.titulo : undefined, input.compartir === true);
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
    const a = await work.automations.save(user, p.data, id ? String(id) : undefined);
    const next = !a.activa
      ? "Pausada"
      : a.proxima
        ? `Próxima vez: ${new Intl.DateTimeFormat("es-CO", { timeZone: (await work.automations.list(user)).zona, dateStyle: "full", timeStyle: "short" }).format(a.proxima)}`
        : a.cuando.tipo === "solicitud"
          ? "Activa: corre cuando llegue una solicitud"
          : "Activa: corre cuando pase lo que dice su «Cuando»";
    // Sin Azure listo no corre: se dice para que la persona lo complete.
    return { ok: true, text: JSON.stringify({ id: a.id, nombre: a.nombre, siguiente: next, ...(a.falta ? { falta: a.falta } : {}) }), outcome: ["Guardada", next, ...(a.falta ? [`No puede correr todavía. ${a.falta}`] : [])] };
  } catch (e) {
    return { ok: false, text: message(e) };
  }
}
