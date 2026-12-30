/**
 * Herramientas MCP de Linky: cada una traduce parámetros tipados a argumentos del CLI (ya probado).
 * Las de escritura exigen approved=true + snapshot: la IA debe mostrar el preview y tener el "sí" de la persona.
 */
import { DEFAULT_SAFE_INTENTS, rejectCloseIntents } from "../azure/states.js";
import { canClose, writeScope } from "../azure/scope.js";
import { dateFromWords, monthFromWords, todayYmd } from "../planning/dates.js";

type Prop = {
  type: string;
  description: string;
  enum?: string[];
  pattern?: string;
  items?: { type: string; properties?: Record<string, Prop>; required?: string[] };
  /** Objetos: forma de cada valor (p. ej. un enum). */
  additionalProperties?: { type: string; enum?: string[] } | boolean;
};
export type ToolDef = {
  name: string;
  description: string;
  properties: Record<string, Prop>;
  required?: string[];
  /** Usa el perfil de navegador compartido (se serializa con las demás que lo usan). */
  browser?: boolean;
  timeoutMs?: number;
  /** Regla del producto que se explica mejor que un tipo inválido (corre antes de validar los tipos). */
  check?: (p: Record<string, unknown>) => void;
  toArgs: (p: Record<string, unknown>) => string[];
};

const str = (description: string): Prop => ({ type: "string", description });
const bool = (description: string): Prop => ({ type: "boolean", description });
const num = (description: string): Prop => ({ type: "number", description });
const YMD = "^\\d{4}-\\d{2}-\\d{2}$";
const DATE: Prop = { type: "string", pattern: YMD, description: "Fecha YYYY-MM-DD (por defecto hoy en la zona de la jornada); «ayer» o «el lunes» también sirven." };
const DAY: Prop = {
  type: "object",
  description: "JSON del día: {date, partialDay?, activities[]} (formato en skills/linky-azure-boards/SKILL.md). Sin fechas en las descripciones.",
};

/** `--nombre=valor`: un texto que empiece con "--" (p. ej. "--approve") nunca se lee como otra opción del CLI. */
function flag(args: string[], name: string, v: unknown) {
  if (v === undefined || v === null || v === "" || v === false) return;
  if (v === true) args.push(`--${name}`);
  else args.push(`--${name}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
}

function build(base: string[], p: Record<string, unknown>, map: Record<string, string>): string[] {
  const args = [...base];
  for (const [key, cli] of Object.entries(map)) {
    const v = p[key];
    if (Array.isArray(v)) for (const x of v) flag(args, cli, x);
    else flag(args, cli, v);
  }
  return args;
}

function requireApproval(p: Record<string, unknown>) {
  if (p.approved !== true) throw new Error("Escritura sin aprobación: muestra el preview a la persona y llama de nuevo con approved=true solo si dijo que sí.");
  if (typeof p.snapshot !== "string" || !p.snapshot) throw new Error("Falta snapshot (hash del preview aprobado).");
}

const DEFINITIONS: ToolDef[] = [
  { name: "linky_welcome", description: "Bienvenida de Linky (logo y créditos). Mostrarla tal cual la primera vez.", properties: {}, toArgs: () => ["welcome"] },
  { name: "linky_doctor", description: "Estado de todo lo conectado y el arreglo exacto de cada problema (incluye las reglas del área sobre el sprint actual). Úsalo primero ante cualquier error.", properties: {}, browser: true, toArgs: () => ["doctor"] },
  {
    name: "linky_day",
    description:
      "Todo el día en una llamada: jornada/festivos, actividad Azure, Tasks, reuniones (confirmadas o no), Ripor, desarrollo, borradores de chat y siguientes pasos. " +
      "Si una fuente no carga, el día sale igual: 'fuentes' dice cuál faltó y 'errores' por qué (null = no leído, no vacío).",
    properties: { date: DATE, all: bool("Todas las organizaciones Azure."), mail: bool("Incluir correos enviados (añade ~18 s).") },
    browser: true,
    timeoutMs: 270_000,
    toArgs: (p) => build(["day"], p, { date: "date", all: "all", mail: "mail" }),
  },
  { name: "linky_alerts", description: "Avisos proactivos: Ripor pendiente (hoy y mes), token de Azure (PAT) por vencer, Tasks estancadas, reglas del área sobre el sprint actual (E1, E2, E5, E7, E8, E10, A1, A3, A4, A5, A7, A8, MISMO_DIA, TARGET_SPRINT y CECO, cada una con su arreglo; el estado de cada regla está en report_rules), eventos sin clasificar, navegadores huérfanos.", properties: {}, browser: true, timeoutMs: 270_000, toArgs: () => ["alerts"] },
  {
    name: "linky_reminders",
    description:
      "Recordatorio del registro diario (solo lectura): días laborables del mes cuyo registro está incompleto en Ripor o cuyas horas completadas en Azure no llegan a la jornada, " +
      "con el motivo de cada uno y el texto del recordatorio. Hoy cuenta desde el fin de la jornada.",
    properties: { date: DATE, include_today: bool("Contar hoy aunque la jornada no haya terminado.") },
    browser: true,
    timeoutMs: 270_000,
    toArgs: (p) => build(["reminders"], p, { date: "date", include_today: "include-today" }),
  },
  { name: "linky_cleanup", description: "Cierra navegadores huérfanos de Linky (nunca el navegador personal).", properties: {}, toArgs: () => ["cleanup"] },
  { name: "linky_status", description: "Resumen del perfil de Linky: configurado o no, PAT presente (nunca su valor), recordatorio de vencimiento.", properties: {}, toArgs: () => ["status"] },
  {
    name: "linky_profile",
    description:
      "Perfil de la persona, que Linky arma solo desde Azure: proyecto principal, nombre, etiqueta de sus Tasks, de qué trata su trabajo y horario. Sin argumentos lo muestra; con deduce vuelve a leer Azure y dice qué proyectos y etiquetas hay para elegir. " +
      "Con set lo corrige, solo con lo que la persona pidió cambiar: eso Linky ya no lo vuelve a tocar. No le preguntes estos datos: si falta uno, sigue sin él. El permiso de crear HU no va aquí: es azure_hu_permission.",
    properties: {
      deduce: bool("Volver a leer Azure y completar lo que falte."),
      set: { type: "object", description: "Solo lo que cambia: {proyecto?, nombre?, etiqueta?, ocupacion?, contexto?, horario?: {lunesAJueves?, viernes?, almuerzo?: {start, end} en HH:mm} (solo la parte que cambia)}. proyecto, nombre o contexto vacíos vuelven a salir de Azure." },
    },
    toArgs: (p) => ["profile", ...(p.set && typeof p.set === "object" ? [`--set=${JSON.stringify(p.set)}`] : p.deduce ? ["--deduce"] : [])],
  },
  {
    name: "secrets_audit",
    description: "Registro de accesos a secretos de Linky (quién, qué secreto por nombre lógico, acción, resultado; nunca el valor). Solo lectura.",
    properties: { limit: num("Cantidad de accesos, del más reciente (1–1000, por defecto 50).") },
    toArgs: (p) => build(["secrets", "audit"], p, { limit: "limit" }),
  },

  // Flujo del día por JSON: plan → preview → (la persona aprueba) → apply → (si quedó incierto) reconcile.
  {
    name: "azure_day_plan",
    description: "Plan del día a partir del JSON del día (jornada, actividades, huecos y lo que falta preguntar). No escribe nada.",
    properties: { day: DAY },
    required: ["day"],
    toArgs: (p) => build(["plan"], p, { day: "day-json" }),
  },
  {
    name: "azure_day_preview",
    description:
      "Preview de crear o actualizar HU y Tasks del día en Azure a partir del JSON del día. Muestra 'humanSummary' a la persona; " +
      "con su sí, azure_day_apply con el snapshotHash. No escribe nada.",
    properties: {
      day: DAY,
      intents: {
        type: "object",
        description: "Estado por id de actividad. Linky no cierra work items: el cierre lo hace el líder del equipo.",
        additionalProperties: { type: "string", enum: [...DEFAULT_SAFE_INTENTS] },
      },
      allow_hu_create: bool("Permitir crear HU (solo si su política lo permite)."),
    },
    required: ["day"],
    timeoutMs: 300_000,
    check: (p) => rejectCloseIntents(p.intents, canClose(writeScope())),
    toArgs: (p) => build(["preview"], p, { day: "day-json", intents: "intents", allow_hu_create: "allow-hu-create" }),
  },
  {
    name: "azure_day_apply",
    description: "Escribe en Azure el último preview del día. SOLO tras el 'sí' explícito de la persona; si el preview cambió, se rechaza.",
    properties: { snapshot: str("snapshotHash del preview."), approved_by: str("Quién aprobó."), approved: bool("true solo si la persona aprobó.") },
    required: ["snapshot", "approved_by", "approved"],
    timeoutMs: 300_000,
    toArgs: (p) => {
      requireApproval(p);
      return build(["apply", "--approve"], p, { snapshot: "snapshot", approved_by: "by" });
    },
  },
  {
    name: "azure_day_reconcile",
    description: "Si azure_day_apply quedó incierto (respuesta perdida), verifica en Azure por su clave si la escritura se hizo antes de repetir.",
    properties: { key: str("clientKey de la escritura incierta (sale en el resultado de azure_day_apply).") },
    required: ["key"],
    toArgs: (p) => build(["reconcile"], p, { key: "key" }),
  },
  {
    name: "azure_day_drafts",
    description: "Borradores locales de los mensajes del día (inicio y cierre) a partir del JSON del día. No envía nada.",
    properties: { day: DAY },
    required: ["day"],
    toArgs: (p) => build(["drafts"], p, { day: "day-json" }),
  },

  { name: "ripor_month", description: "Días laborables del mes que faltan o están incompletos en Ripor (festivos y fines de semana no se exigen). Trae aparte lo que falta en Azure con la misma regla de linky_reminders: si preguntan por Ripor y en Azure falta algo, dilo.", properties: { month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "Mes YYYY-MM." }, suggest: bool("Sugerir reporte para cada día pendiente."), solo_ripor: bool("No leer Azure (más rápido): solo lo de Ripor.") }, timeoutMs: 300_000, toArgs: (p) => build(["ripor", "month"], p, { month: "month", suggest: "suggest", solo_ripor: "solo-ripor" }) },
  { name: "ripor_list", description: "Reportes de Ripor de un día.", properties: { date: DATE }, toArgs: (p) => build(["ripor", "list"], p, { date: "date" }) },
  { name: "ripor_suggest", description: "Sugerencia de reporte Ripor desde Azure: descripción breve (sin fechas), evidencia (HU padre o PR) y horas sustentadas. A quien está en varios proyectos de Ripor le trae también cada proyecto con su dedicación y sus Tasks del día con HU, etiquetas y horas, para repartirlo.", properties: { date: DATE }, toArgs: (p) => build(["ripor", "suggest"], p, { date: "date" }) },
  {
    name: "ripor_preview",
    description:
      "Preview de lo que se reporta en Ripor un día (crear o, con update, editar). Un reporte va en el proyecto de siempre o en el que se diga (proyecto); " +
      "si el día fue de varios proyectos, partes lleva un reporte por cada uno y la persona los aprueba juntos. auto=true completa con la sugerencia. " +
      "Un día puede quedar con menos horas que la jornada: se avisa y no impide guardar. Ripor recibe hasta 8,5 h de lunes a jueves y 8 h el viernes, sin fines de semana ni festivos; en Azure van todas las horas. Muestra 'mostrarAlUsuario' y los avisos a la persona antes de aplicar.",
    properties: {
      date: DATE,
      auto: bool("Completar descripción/evidencia/horas desde Azure."),
      notes: str("Descripción breve (50–500, en pasado, SIN fechas)."),
      evidence: { type: "array", items: { type: "string" }, description: "Enlace(s) de evidencia (preferir uno): su HU o Task, un Meet, un PR, un documento o el que dé la persona. Vacío: va el de su Azure de ese día." },
      hours: num("Horas (por defecto la jornada exacta)."),
      proyecto: str("Proyecto de Ripor si no es el de siempre: su nombre, código, número o parte del nombre."),
      partes: {
        type: "array",
        description: "El día repartido en varios proyectos: un reporte por cada uno, con sus horas.",
        items: {
          type: "object",
          properties: {
            proyecto: str("Proyecto de Ripor: nombre, código, número o parte del nombre."),
            horas: num("Horas de este reporte."),
            notas: str("Descripción breve de lo hecho en ese proyecto (50–500, en pasado, SIN fechas)."),
            evidencia: str("Un enlace que lo sustente. Vacío: va el único que dio la persona para el día o el de su Task de ese proyecto en Azure."),
          },
          required: ["proyecto", "horas", "notas"],
        },
      },
      sustained: num("Horas sustentadas en actividad real."),
      transporte: str("Transporte del día si cambia (label exacto)."),
      update: str("ID del reporte a editar."),
      under_hours: str("Motivo de jornada menor pedida explícitamente por la persona (requiere hours)."),
    },
    toArgs: (p) => build(["ripor", "preview"], { ...p, partes: Array.isArray(p.partes) && p.partes.length ? JSON.stringify(p.partes) : undefined }, { date: "date", auto: "auto", notes: "notes", evidence: "evidence", hours: "hours", proyecto: "project", partes: "partes", sustained: "sustained", transporte: "transporte", update: "update", under_hours: "under-hours" }),
  },
  {
    name: "ripor_apply",
    description: "Aplica el último preview de Ripor. SOLO tras el 'sí' explícito de la persona al preview mostrado.",
    properties: { snapshot: str("snapshotHash del preview."), approved_by: str("Quién aprobó."), approved: bool("true solo si la persona aprobó."), delete_confirmed: bool("Confirmación separada para borrar.") },
    required: ["snapshot", "approved_by", "approved"],
    toArgs: (p) => {
      requireApproval(p);
      return build(["ripor", "apply", "--approve"], p, { snapshot: "snapshot", approved_by: "by", delete_confirmed: "delete-confirmed" });
    },
  },
  { name: "ripor_delete_preview", description: "Preview para borrar un reporte (fecha + id). Borrar requiere luego ripor_apply con delete_confirmed.", properties: { date: DATE, id: str("ID del reporte.") }, required: ["date", "id"], toArgs: (p) => build(["ripor", "delete-preview"], p, { date: "date", id: "id" }) },
  { name: "ripor_reconcile", description: "Revisa operaciones Ripor inciertas; con id+status las marca tras verificar.", properties: { id: str("ID de journal."), status: { type: "string", enum: ["ok", "failed"], description: "Resultado verificado." } }, toArgs: (p) => build(["ripor", "reconcile"], p, { id: "id", status: "status" }) },

  { name: "ripor_status", description: "Perfil de Ripor (proyecto de siempre, los proyectos que tiene asignados con su dedicación, tarea y transporte por defecto, jornada), journal abierto y estado de la sesión.", properties: {}, toArgs: () => ["ripor", "status"] },
  { name: "ripor_session", description: "Sesión de Ripor guardada (presente, vencimiento, sin valores); con check=true la valida contra Ripor.", properties: { check: bool("Validar contra Ripor (renueva sin ventana si venció).") }, toArgs: (p) => build(["ripor", "session"], p, { check: "check" }) },
  {
    name: "ripor_check",
    description: "Verifica una observación de la UI de Ripor (modo navegador guiado, docs/BROWSER-MCP.md) contra las reglas: horas, descripción, evidencia, fecha.",
    properties: { input: { type: "object", description: "Observación local de la UI: {op, dateYmd, reportId?, fields…}. Nunca cookies." } },
    required: ["input"],
    toArgs: (p) => build(["ripor", "check"], p, { input: "input-json" }),
  },
  {
    name: "ripor_gate",
    description: "Compuerta antes de guardar en la UI de Ripor (modo navegador guiado): exige la aprobación de la persona y el hash de ripor_check.",
    properties: {
      input: { type: "object", description: "La misma observación verificada con ripor_check." },
      snapshot: str("snapshotHash que devolvió ripor_check."),
      approved_by: str("Quién aprobó."),
      approved: bool("true solo si la persona aprobó."),
      delete_confirmed: bool("Confirmación separada para borrar."),
    },
    required: ["input", "snapshot", "approved_by", "approved"],
    toArgs: (p) => {
      requireApproval(p);
      return build(["ripor", "gate", "--approve"], p, { input: "input-json", snapshot: "snapshot", approved_by: "by", delete_confirmed: "delete-confirmed" });
    },
  },

  { name: "azure_orgs", description: "Organizaciones Azure conectadas, cuál es la principal y su estado.", properties: {}, toArgs: () => ["azure", "orgs"] },
  { name: "azure_activity", description: "Lo que la persona hizo en Azure un día (work items cambiados, estados, horas, comentarios).", properties: { date: DATE, org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."), all: bool("Todas las organizaciones.") }, toArgs: (p) => build(["azure", "activity"], p, { date: "date", org: "org", all: "all" }) },
  { name: "azure_hus", description: "HU abiertas de sus sprints donde colgar Tasks (con cuántas Tasks suyas y quién la creó).", properties: { org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."), days: num("Días hacia atrás (por defecto 45).") }, toArgs: (p) => build(["azure", "hus"], p, { org: "org", days: "days" }) },
  {
    name: "azure_hu_permission",
    description:
      "«Puedo crear HU» de la persona por proyecto: con él crea, clona y refina sus HU sin pasar por el líder (siempre con vista previa y su aprobación). " +
      "activar: lo comprueba en Azure con su token sin crear nada (validateOnly) y, si Azure lo permite, lo activa; si no, dice por qué (sin permiso, campo obligatorio…) y se ofrece pedírsela al líder. " +
      "quitar: lo desactiva. estado (por defecto): dónde está activo. Es su configuración: no escribe en Azure; úsalo solo cuando la persona lo pide y confírmale lo que quedó.",
    properties: {
      action: { type: "string", enum: ["estado", "activar", "quitar"], description: "estado | activar | quitar." },
      project: str("Proyecto de Azure (por defecto el de su perfil)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    toArgs: (p) => build(["azure", "hu-permission", ...(p.action === "activar" ? ["--on"] : p.action === "quitar" ? ["--off"] : [])], p, { project: "project", org: "org" }),
  },
  {
    name: "azure_projects",
    description: "Proyectos de Azure que ve la persona en todas sus organizaciones conectadas, cuántas HU y Tasks tiene por entregar en cada uno y cuáles son. Úsalo cuando hable de otro proyecto o de todos. Solo lectura.",
    properties: { org: str("Solo esta organización (vacío = todas).") },
    toArgs: (p) => build(["azure", "projects"], p, { org: "org" }),
  },
  {
    name: "azure_find",
    description:
      "Busca HU y Tasks en Azure con estado, persona, sprint, fechas, horas, etiquetas y enlace, en todo lo que el token de la persona puede leer. team=true filtra lo de su equipo (lo suyo, lo que lleva la etiqueta con su nombre y lo de quienes lo eligieron como líder): para un líder, lo entregado de su equipo es lo que le toca cerrar. Si nada coincide o un id no aparece, la salida dice por qué. Solo lectura.",
    properties: {
      text: str("Palabras del título."),
      type: str("hu, task o el nombre del tipo (vacío = HU y Tasks)."),
      state: str("abiertos, planeado, en_curso, entregado, cerrado, todos o el nombre exacto del estado (vacío = todos)."),
      person: str("yo, correo o parte del nombre."),
      sprint: str("Nombre del sprint o «actual»."),
      tag: str("Etiqueta."),
      hu: str("ID de la HU, para ver sus Tasks."),
      ids: str("Solo estos IDs, separados por coma."),
      days: num("Solo lo cambiado en estos días."),
      unassigned: bool("Solo lo que no tiene persona."),
      team: bool("Solo lo de su equipo: lo suyo, lo que lleva la etiqueta con su nombre y lo de quienes lo eligieron como líder."),
      limit: num("Máximo de resultados (50 por defecto, hasta 200)."),
      all_projects: bool("Buscar en todos los proyectos de la organización."),
      project: str("Proyecto (por defecto el del perfil o, sin él, el de sus items más recientes)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    toArgs: (p) => build(["azure", "find"], p, { text: "text", type: "type", state: "state", person: "person", sprint: "sprint", tag: "tag", hu: "hu", ids: "ids", days: "days", unassigned: "unassigned", team: "team", limit: "limit", all_projects: "all-projects", project: "project", org: "org" }),
  },
  {
    name: "azure_item",
    description: "Todo de una HU o Task: cada campo lleno, sus Tasks, comentarios, y los PR y commits enlazados. Úsalo antes de refinar, clonar o cerrar. Solo lectura.",
    properties: { id: str("ID del item."), org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal.") },
    required: ["id"],
    toArgs: (p) => build(["azure", "item"], p, { id: "id", org: "org" }),
  },
  {
    name: "azure_board",
    description:
      "Tablero de un sprint: cada HU con sus Tasks, la carga de cada persona (abiertas, horas estimadas y hechas) y la lista de sprints con fechas, de todo lo que el token puede leer. person, tag y team filtran. Solo lectura.",
    properties: {
      sprint: str("Nombre del sprint (vacío = el actual; «todos» = el proyecto completo)."),
      person: str("Solo lo asignado a esta persona: correo o parte del nombre."),
      tag: str("Solo lo que lleva esta etiqueta."),
      team: bool("Solo lo de su equipo: lo suyo, lo que lleva la etiqueta con su nombre y lo de quienes lo eligieron como líder."),
      project: str("Proyecto (por defecto el del perfil o, sin él, el de sus items más recientes)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    toArgs: (p) => build(["azure", "board"], p, { sprint: "sprint", person: "person", tag: "tag", team: "team", project: "project", org: "org" }),
  },
  {
    name: "azure_code",
    description: "Código en Azure Repos de una persona: PR abiertos que creó, PR que le toca revisar (con el voto de cada quien) y sus commits. Con repo, además las ramas de ese repo donde subió cambios y la principal. De otra persona, lo que el token pueda leer. Solo lectura.",
    properties: { person: str("Correo de la persona (vacío = la de la sesión)."), days: num("Días hacia atrás para los commits (14 por defecto)."), all: bool("Incluir también los PR completados y abandonados."), project: str("Proyecto: nombre o parte única de él (por defecto el del perfil, el del repo o el de sus items más recientes)."), repo: str("Solo este repo (nombre): suma sus ramas, la principal y en cuáles subió cambios la persona."), org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal.") },
    timeoutMs: 180_000,
    toArgs: (p) => build(["azure", "code"], p, { person: "person", days: "days", all: "all", project: "project", repo: "repo", org: "org" }),
  },
  {
    name: "azure_manage_preview",
    description:
      "Propuesta para gestionar Azure en una sola aprobación: una lista de acciones sobre HU, Tasks y sprints. No escribe nada; muestra 'mostrarAlUsuario' y 'avisos', resuelve 'blockers', y aplica con azure_manage_apply. " +
      "Acciones (cada una es {accion, …}): " +
      "crear_hu {titulo, descripcion, persona, sprint, etiquetas, campos, feature (Feature padre), como (HU de ejemplo), tasks:[{titulo, descripcion, persona, dia, estimado, campos}]}; " +
      "con ceco (y servicio: nombre o parte de su Feature) titulo es el tema: el título con el formato de sus HU, el consecutivo, la Feature y la etiqueta del líder salen de Azure (consecutivo y tipo solo si la persona los fija); una acción crear_hu por HU, todas en el mismo preview; " +
      "crear_task {hu, titulo, descripcion, persona, dia, estimado, campos} o {hu, tasks:[…]}; " +
      "clonar {ids, titulo, sprint, persona, con_tasks}; " +
      "cambiar {ids, titulo, descripcion, persona, estado, sprint, hu, dia, estimado, hechas, etiquetas, quitar_etiquetas, campos, comentario, con_tasks}: solo lo que cambia; sirve para refinar, asignar, entregar, cerrar, mover de sprint o de HU; " +
      "mover_pendientes {desde, hacia, persona}: lo no entregado de un sprint a otro; " +
      "crear_sprint {nombre, inicio, fin, dentro_de}: sin datos sigue al último; cambiar_sprint {sprint, nombre, inicio, fin}; borrar_sprint {sprint}. " +
      "sprint acepta su nombre, «actual» o «siguiente»; persona, «yo», un correo o un nombre completo; campos, el nombre visible de cada campo. con_tasks incluye las Tasks de la HU. " +
      "HU, cierres y sprints: líder, admin u owner. Para una Task con evidencias usa azure_task_preview.",
    properties: {
      actions: { type: "array", items: { type: "object" }, description: "Acciones, en orden. Lo que una crea (un sprint) lo pueden usar las siguientes." },
      project: str("Proyecto (por defecto el del perfil)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    required: ["actions"],
    timeoutMs: 180_000,
    toArgs: (p) => ["azure", "manage", "preview", `--actions=${JSON.stringify(p.actions ?? [])}`, ...build([], p, { project: "project", org: "org" })],
  },
  {
    name: "azure_manage_apply",
    description: "Escribe en Azure la última propuesta de azure_manage_preview. SOLO tras el 'sí' explícito de la persona. Devuelve el resultado de cada cambio, con su enlace.",
    properties: { snapshot: str("snapshotHash de la propuesta."), approved: bool("true solo si la persona aprobó.") },
    required: ["snapshot", "approved"],
    timeoutMs: 300_000,
    toArgs: (p) => {
      requireApproval(p);
      return build(["azure", "manage", "apply", "--approve"], p, { snapshot: "snapshot" });
    },
  },
  {
    name: "azure_team",
    description:
      "Quién etiqueta a un líder en Azure: las HU y Tasks que llevan su etiqueta, agrupadas por persona, y quién de su equipo no tiene ninguna. Un líder ve la suya; un admin, la de todos los líderes. Solo lectura.",
    properties: { tag: str("Etiqueta a consultar (vacío = la tuya o, para un admin, las de todos los líderes)."), all: bool("true para incluir lo cerrado."), org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal.") },
    toArgs: (p) => build(["azure", "team"], p, { tag: "tag", all: "all", org: "org" }),
  },
  {
    name: "azure_ceco",
    description:
      "CECO a proponer para una HU (título HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>, un solo código): explica de dónde sale, avisa de HU previas con código malformado y propone el título corregido. " +
      "Producto propio del área (Linky, Vera): el CECO es el del proyecto de Azure (internal=true); el de cliente solo si la HU es para ese cliente. Validar antes de proponer una HU.",
    properties: {
      topic: str("Tema de la HU."),
      internal: bool("true si es trabajo interno del área (no es de ningún cliente)."),
      project: str("Proyecto de Azure (por defecto el del perfil)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    required: ["topic"],
    toArgs: (p) => build(["azure", "ceco"], p, { topic: "topic", internal: "internal", project: "project", org: "org" }),
  },
  {
    name: "azure_fields",
    description:
      "Cada campo que el equipo llena en un tipo (Task, User Story…), leído de items reales de referencia: obligatorio, valores permitidos, cuántos lo llenan y un ejemplo de formato. Usar ANTES de crear o refinar.",
    properties: { type: str("Tipo de work item (p. ej. Task, User Story)."), parent: num("HU cuyas hijas sirven de referencia."), like: str("IDs de referencia separados por coma."), org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal.") },
    toArgs: (p) => build(["azure", "fields"], p, { type: "type", parent: "parent", like: "like", org: "org" }),
  },
  {
    name: "azure_style",
    description:
      "Estilo de HU/Tasks aprobado por la persona. Sin argumentos lo muestra. Para guardar: SOLO tras proponer el formato y recibir su aprobación.",
    properties: {
      kind: { type: "string", enum: ["hu", "task"], description: "hu o task." },
      title: str("Formato del título."),
      description: str("Formato de la descripción."),
      example: str("Ejemplo aprobado."),
      mention: str("Responsable que su equipo menciona en la descripción (nombre o correo en Azure), si su estilo lo usa."),
    },
    toArgs: (p) => build(["azure", "style"], p, { kind: "kind", title: "title", description: "description", example: "example", mention: "mention" }),
  },
  {
    name: "azure_task_preview",
    description:
      "Preview de una Task: con parent crea una Task bajo esa HU (hereda Iteración/Área, completa Activity/SubActividad de sus hermanas, asigna, estilo aprobado y mención); " +
      "con id cambia su estado (planeado/en_curso/entregado), horas completadas y fecha de entrega real, y agrega evidencias. " +
      "Valida las reglas del área antes de aplicar (inicio y entrega planeada el mismo día y dentro del sprint, fecha de entrega real, código de la HU padre): cada 'Regla del área' trae su arreglo. " +
      "Antes de crear: azure_style y azure_fields. Muestra 'mostrarAlUsuario', 'avisos' y 'blockers' a la persona; lo que falte, pregúntalo.",
    properties: {
      parent: num("HU donde crear la Task (crear)."),
      id: num("Task a actualizar (estado, horas, evidencias)."),
      title: str("Título con el estilo aprobado, sin fechas."),
      description: str("Descripción breve (sin fechas ni mención a Linky)."),
      activity: str("Activity (valor permitido del proceso)."),
      subactivity: str("SubActividad u otro campo equivalente del equipo."),
      estimate: num("Estimación en horas (OriginalEstimate)."),
      completed: num("Horas completadas en total (CompletedWork)."),
      hours: num("Horas a sumar a las completadas (solo con id)."),
      start_date: { type: "string", pattern: YMD, description: "Fecha de inicio YYYY-MM-DD (por defecto el día del trabajo)." },
      target_date: { type: "string", pattern: YMD, description: "Entrega planeada (Target Date) YYYY-MM-DD: por defecto el día de inicio a las 17:00. Sin ella el área no puede cerrar la Task; al avanzar de estado una Task que no la tiene, se completa sola." },
      delivery_date: { type: "string", pattern: YMD, description: "Fecha de entrega real YYYY-MM-DD (por defecto el día del trabajo al pasar a entregado)." },
      date: DATE,
      tags: str("Etiquetas separadas por ;"),
      assigned_to: str("Asignado (por defecto la persona)."),
      fields: { type: "array", items: { type: "string" }, description: "Otros campos del equipo: Referencia=valor (p. ej. Custom.TicketAsociado=SOL-12)." },
      like: str("IDs de Tasks de referencia separados por coma."),
      mention: str("Responsable a mencionar (por defecto el del estilo aprobado)."),
      state: str("Estado: planeado | en_curso | entregado o el nombre exacto del proceso. Cerrar no se hace aquí."),
      evidence: str("Texto de la evidencia."),
      links: { type: "array", items: { type: "string" }, description: "Enlaces de evidencia." },
      commits: { type: "array", items: { type: "string" }, description: "Enlaces a commits." },
      images: { type: "array", items: { type: "string" }, description: "Rutas locales de imágenes, videos (mp4, mov, webm) o documentos (pdf, docx, xlsx, pptx, doc, xls, ppt, odt, ods, odp, csv): se suben como adjunto; las imágenes se ven en la descripción y los videos y documentos quedan con su enlace." },
      comment: str("Comentario para el historial (solo con id)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    timeoutMs: 180_000,
    toArgs: (p) =>
      build(["azure", "task", "preview"], p, {
        parent: "parent",
        id: "id",
        title: "title",
        description: "description",
        activity: "activity",
        subactivity: "subactivity",
        estimate: "estimate",
        completed: "completed",
        hours: "hours",
        start_date: "start-date",
        delivery_date: "delivery-date",
        target_date: "target",
        date: "date",
        tags: "tags",
        assigned_to: "assigned-to",
        fields: "field",
        like: "like",
        mention: "mention",
        state: "state",
        evidence: "evidence",
        links: "link",
        commits: "commit",
        images: "image",
        comment: "comment",
        org: "org",
      }),
  },
  {
    name: "azure_task_apply",
    description: "Escribe en Azure la última Task del preview (crear o actualizar). SOLO tras el 'sí' explícito de la persona; si el preview cambió, se rechaza.",
    properties: { snapshot: str("snapshotHash del preview."), approved: bool("true solo si la persona aprobó.") },
    required: ["snapshot", "approved"],
    timeoutMs: 180_000,
    toArgs: (p) => {
      requireApproval(p);
      return build(["azure", "task", "apply", "--approve"], p, { snapshot: "snapshot" });
    },
  },
  {
    name: "azure_task_target",
    description:
      "Preview del arreglo en lote de la entrega planeada (Target Date): a cada Task del sprint actual de la persona que no la tiene le pone el día de su inicio a las 17:00 " +
      "(con set fija otra fecha por Task) y pone el inicio el mismo día. Resuelve E5, A4 y MISMO_DIA. Muestra 'mostrarAlUsuario', 'avisos' y 'blockers'; aplicar con azure_task_target_apply.",
    properties: {
      sprint: bool("Siempre true: actúa sobre el sprint actual."),
      set: str("Fechas fijadas: id=YYYY-MM-DD,id=YYYY-MM-DD (también para Tasks que ya tienen una)."),
      org: str("Organización: su nombre (p. ej. Contoso) o dirección; por defecto la principal."),
    },
    required: ["sprint"],
    timeoutMs: 180_000,
    toArgs: (p) => build(["azure", "task", "target"], p, { sprint: "sprint", set: "set", org: "org" }),
  },
  {
    name: "azure_task_target_apply",
    description: "Escribe en Azure la Target Date del último preview de azure_task_target. SOLO tras el 'sí' explícito de la persona; si el preview o alguna Task cambió, se rechaza.",
    properties: { snapshot: str("snapshotHash del preview."), approved: bool("true solo si la persona aprobó.") },
    required: ["snapshot", "approved"],
    timeoutMs: 180_000,
    toArgs: (p) => {
      requireApproval(p);
      return build(["azure", "task", "target", "--sprint", "--approve"], p, { snapshot: "snapshot" });
    },
  },
  { name: "azure_task_reconcile", description: "Si azure_task_apply quedó incierto, verifica en Azure si la escritura se hizo antes de repetir.", properties: {}, toArgs: () => ["azure", "task", "reconcile"] },
  { name: "azure_hours", description: "Propuesta de horas completadas por Task del día (no inventa; solo reuniones confirmadas). Mostrar a la persona.", properties: { date: DATE, set: str("Horas fijadas: id=h,id=h (acepta 1,5)."), meetings_task: str("Task donde registrar las reuniones confirmadas.") }, browser: true, timeoutMs: 180_000, toArgs: (p) => build(["azure", "hours"], p, { date: "date", set: "set", meetings_task: "meetings-task" }) },
  {
    name: "azure_hours_apply",
    description: "Registra en Azure la última propuesta de horas. SOLO tras el 'sí' explícito de la persona.",
    properties: { snapshot: str("snapshotHash de la propuesta."), approved: bool("true solo si la persona aprobó.") },
    required: ["snapshot", "approved"],
    toArgs: (p) => {
      requireApproval(p);
      return build(["azure", "hours", "--apply", "--approve"], p, { snapshot: "snapshot" });
    },
  },
  {
    name: "report_hours",
    description:
      "Informe de horas de un sprint por día: completadas en Azure, reportadas en Ripor, esperadas según la jornada y diferencias (días faltantes o descuadrados). " +
      "Solo lectura; por defecto el sprint actual. Si Ripor no carga, sale con Azure y 'errores' dice por qué.",
    properties: { sprint: str("Nombre o ruta del sprint (por defecto el actual)."), org: str("Organización Azure (por defecto la principal).") },
    browser: true,
    timeoutMs: 270_000,
    toArgs: (p) => build(["report", "hours"], p, { sprint: "sprint", org: "org" }),
  },
  {
    name: "report_rules",
    description:
      "Informe de cumplimiento de las reglas del área sobre un sprint (por defecto el actual): entregadas E1 (evidencia), E2 (entrega real y horas reales), " +
      "E5 (entrega planeada), E7 (etiqueta de líder); E8 (entregas por día), E10 (informativa); abiertas A1 (vencidas), A3 (inicio pasado en planeación), " +
      "A4 (inicio y entrega planeada), A5 (entrega real sin entregar), A7 (días sin planear), A8 (sin sprint); MISMO_DIA, TARGET_SPRINT y CECO (código de las HU). " +
      "Cada regla con su estado (cumple, no cumple, no aplica, sin leer), lo afectado y el arreglo exacto. Solo lectura.",
    properties: {
      sprint: str("Nombre o ruta del sprint (por defecto el actual)."),
      org: str("Organización Azure (por defecto la principal)."),
      leader_tags: str("Etiquetas de líder válidas, separadas por coma (por defecto, las que definió el administrador)."),
    },
    timeoutMs: 180_000,
    toArgs: (p) => build(["report", "rules"], p, { sprint: "sprint", org: "org", leader_tags: "leader-tags" }),
  },
  {
    name: "report_team_review",
    description:
      "«Revisión Azure» de todo el equipo (líder: su equipo; admin: el área): por persona, en todos los proyectos donde tiene Tasks, lo que no cumple las reglas " +
      "del área agrupado por proyecto y sprint, sus Tasks sin sprint, «Listas para cerrar» por líder y el texto exacto de cada mensaje para Google Chat (mensajes). " +
      "Solo lectura: no publica nada.",
    properties: {
      leader_tags: str("Etiquetas de líder válidas, separadas por coma (por defecto, las que definió el administrador)."),
      project: str("Proyecto del área (por defecto, el que más Tasks etiquetadas tiene)."),
      sprint: str("Sprint del proyecto del área (por defecto el actual)."),
      tag: str("Solo el equipo de esta etiqueta de líder."),
      exclude: str("Correos o nombres que no se revisan, separados por coma (cuentas de servicio, personas que ya no están)."),
      date: { ...DATE, description: "Día de la revisión (por defecto hoy). Un día pasado ve Azure como estaba ese día a las 11:00 de Colombia." },
      as_of: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2})?$", description: "Revisión de un momento pasado: YYYY-MM-DDTHH:mm, hora de Colombia (solo el día: a las 11:00)." },
      fresh: bool("true para no usar la lectura de los últimos minutos."),
      org: str("Organización Azure (por defecto la principal)."),
    },
    timeoutMs: 270_000,
    toArgs: (p) => build(["report", "team-review"], p, { leader_tags: "leader-tags", project: "project", sprint: "sprint", tag: "tag", exclude: "exclude", date: "date", as_of: "as-of", fresh: "fresh", org: "org" }),
  },
  {
    name: "azure_delete",
    description:
      "Borra una HU o Task (va a la papelera). Sin approved muestra qué se borraría y su snapshotHash; con approved=true y ese snapshot lo envía a la papelera (solo si la persona lo pidió). Si el work item cambió o es otro, se rechaza.",
    properties: {
      id: num("ID del work item."),
      snapshot: str("snapshotHash del preview (con approved)."),
      approved: bool("true solo si la persona confirmó el borrado."),
    },
    required: ["id"],
    toArgs: (p) => {
      if (p.approved === true) requireApproval(p);
      return build(["azure", "delete"], p, { id: "id", approved: "approve", snapshot: "snapshot" });
    },
  },

  { name: "calendar_day", description: "Reuniones del día con Meet y adjuntos (grabaciones, notas, fotos); 'reunion' indica si la persona la confirmó; 'aviso' indica si salió de la vista del día (sin adjuntos) o si no se leyó una cuenta. Con varias cuentas de Google, 'cuentas' dice de cuáles viene cada una (la misma en dos calendarios sale una vez).", properties: { date: DATE }, browser: true, timeoutMs: 150_000, toArgs: (p) => build(["calendar", "day"], p, { date: "date" }) },
  { name: "calendar_meetings", description: "Eventos confirmados, sin confirmar e ignorados, de todas las cuentas de Google conectadas. Preguntar por los sin confirmar.", properties: { date: DATE }, browser: true, timeoutMs: 150_000, toArgs: (p) => build(["calendar", "meetings"], p, { date: "date" }) },
  { name: "calendar_confirm", description: "Marca un evento (por texto del título) como reunión de trabajo. Solo si la persona lo dijo.", properties: { title: str("Texto del título.") }, required: ["title"], toArgs: (p) => build(["calendar", "confirm"], p, { title: "title" }) },
  { name: "calendar_ignore", description: "Marca un evento (por texto del título) como evento general, no reunión.", properties: { title: str("Texto del título.") }, required: ["title"], toArgs: (p) => build(["calendar", "ignore"], p, { title: "title" }) },
  { name: "calendar_download", description: "Descarga adjuntos de reuniones a ~/.linky/evidence/<fecha>/ (Docs→PDF, fotos, chat).", properties: { date: DATE, event: str("Filtrar por texto del título."), only_images: bool("Solo fotos.") }, browser: true, timeoutMs: 300_000, toArgs: (p) => build(["calendar", "download"], p, { date: "date", event: "event", only_images: "only-images" }) },

  { name: "mail_day", description: "Correos del día (enviados por defecto) como evidencia, de todas las cuentas de Google conectadas (con varias, 'cuenta' dice de cuál). Solo lectura.", properties: { date: DATE, box: { type: "string", enum: ["sent", "received", "all"], description: "Bandeja." } }, browser: true, timeoutMs: 150_000, toArgs: (p) => build(["mail", "day"], { ...p, received: p.box === "received", all: p.box === "all" }, { date: "date", received: "received", all: "all" }) },
  { name: "dev_day", description: "Commits (con enlace, fuente y Tasks: AB# o el número de una Task del día) y PRs del día, de Azure Repos y de GitHub, sin repetir. privado=true: solo lo abre quien tenga acceso. Solo si la persona desarrolla.", properties: { date: DATE }, toArgs: (p) => build(["dev", "day"], p, { date: "date" }) },
  { name: "dev_repos", description: "Repos vinculados para evidencia de desarrollo (de Azure y, en el CLI, carpetas locales).", properties: {}, toArgs: () => ["dev", "repos"] },
  { name: "dev_azure", description: "Busca con el token de Azure los repos donde la persona subió cambios (últimos 60 días) y los vincula como evidencia. Con all=true solo lista todos los repos que su token ve, sin vincular.", properties: { all: bool("Solo listar todos los repos, sin vincular."), org: str("Organización: su nombre o dirección (por defecto todas las conectadas).") }, timeoutMs: 120_000, toArgs: (p) => build(["dev", "azure"], p, { all: "all", org: "org" }) },
  { name: "github_device", description: "«Conectar con GitHub»: sin check, devuelve el código corto y el enlace que la persona abre para autorizar; con check=true, revisa si ya autorizó (respeta el intervalo que devuelve). Ve todo lo de la cuenta, público y privado; Linky solo lee: nunca crea, cambia ni borra nada en GitHub. Varias cuentas por persona.", properties: { check: bool("Revisar si la persona ya autorizó."), url: str("Dirección de GitHub Enterprise (por defecto github.com).") }, toArgs: (p) => build(["github", "device"], p, { check: "check", url: "url" }) },
  { name: "github_status", description: "Cuentas de GitHub conectadas: si su acceso funciona, cuándo vence, si alcanza lo privado, lo que un token no alcanza y cuántas búsquedas quedan.", properties: {}, toArgs: () => ["github", "status"] },
  { name: "github_emails", description: "Correos con que la persona hace commits en cada cuenta de GitHub (los verificados y los que agregó). Con add o remove cambia los agregados: solo si la persona lo pidió.", properties: { account: str("Login de la cuenta (si hay varias)."), add: str("Correo a agregar."), remove: str("Correo a quitar.") }, toArgs: (p) => build(["github", "emails"], p, { account: "account", add: "add", remove: "remove" }) },
  {
    name: "dev_evidence",
    description:
      "Qué repos cuentan como evidencia del trabajo (Azure Repos y GitHub). Sin parámetros, la regla actual. Cuando la persona diga que un repo es personal o " +
      "cuáles son de trabajo, fíjalo aquí: dev_day, linky_day y azure_hours dejan fuera lo demás. Un repo va como «dueño/nombre», «nombre» o su dirección.",
    properties: {
      exclude: { type: "array", items: { type: "string" }, description: "Repos que no cuentan como evidencia (personales)." },
      include: { type: "array", items: { type: "string" }, description: "Repos que vuelven a contar." },
      only: { type: "array", items: { type: "string" }, description: "De GitHub, solo estos cuentan (reemplaza la lista); los de Azure ya son los vinculados." },
      all: bool("Todos vuelven a contar (borra las dos listas)."),
    },
    toArgs: (p) => build(["dev", "evidence"], p, { exclude: "exclude", include: "include", only: "only", all: "all" }),
  },
  { name: "dev_add", description: "Vincula un repo de Azure como evidencia (id, proyecto/nombre o nombre). Solo si la persona lo pidió.", properties: { repo: str("Id, proyecto/nombre o nombre del repo.") }, required: ["repo"], toArgs: (p) => build(["dev", "add"], p, { repo: "repo" }) },

  { name: "chat_status", description: "Chat de reporte configurado y sus plantillas (opcional: solo si el área reporta en Google Chat).", properties: {}, toArgs: () => ["chat", "status"] },
  {
    name: "google_status",
    description:
      "Las cuentas de Google de la persona: cuál es la principal y cuáles son adicionales o complementarias (de otra empresa, la personal), qué se lee de cada una, si funciona, cómo conectarla de nuevo ('arreglo') y cómo se agrega otra en esta instalación ('agregarOtra': cambia de un servidor a otro; míralo antes de explicarlo). " +
      "La principal es la que usan Ripor, Google Chat, Drive, las hojas y todo lo que se escribe; de las adicionales solo se lee.",
    properties: {},
    browser: true,
    toArgs: () => ["google", "status"],
  },
  {
    name: "google_disconnect",
    description:
      "Desconecta (desvincula, quita) UNA cuenta de Google adicional: Linky deja de leerla y borra su conexión; la principal y las demás siguen igual. Solo si la persona lo pidió. " +
      "Las conectadas salen en google_status. La principal no se desconecta aquí.",
    properties: { account: str("Correo de la cuenta adicional."), approved: bool("true solo si la persona pidió desconectar esa cuenta.") },
    required: ["account"],
    browser: true,
    toArgs: (p) => {
      if (p.approved !== true) throw new Error("Desconectar borra la conexión de esa cuenta: confirma con la persona cuál es y llama de nuevo con approved=true.");
      return build(["google", "disconnect"], { account: String(p.account ?? "").trim() || "sin correo" }, { account: "account" });
    },
  },
  { name: "chat_read", description: "Últimos mensajes del chat de reporte configurado.", properties: { limit: num("Cantidad (por defecto 15).") }, browser: true, toArgs: (p) => build(["chat", "read"], p, { limit: "limit" }) },
  {
    name: "chat_draft",
    description: "Borrador de inicio o cierre de jornada (desde Azure, con la plantilla del área) o texto propio. Mostrar a la persona.",
    properties: {
      kind: { type: "string", enum: ["inicio", "cierre"], description: "Tipo de mensaje." },
      date: DATE,
      text: str("Texto propio en lugar del generado."),
      to: str("URL de otra conversación de Google Chat (p. ej. para pedir una HU al líder). Por defecto, el chat de reporte."),
    },
    toArgs: (p) => build(["chat", "draft"], { ...p, inicio: p.kind === "inicio" && !p.text, cierre: p.kind === "cierre" && !p.text }, { inicio: "inicio", cierre: "cierre", date: "date", text: "text", to: "to" }),
  },
  {
    name: "chat_send",
    description: "Opcional (solo si el área reporta en Google Chat). Publica el último borrador en el chat. SOLO tras el 'sí' explícito de la persona al texto mostrado.",
    properties: { snapshot: str("snapshotHash del borrador."), approved: bool("true solo si la persona aprobó.") },
    required: ["snapshot", "approved"],
    browser: true,
    toArgs: (p) => {
      requireApproval(p);
      return build(["chat", "send", "--approve"], p, { snapshot: "snapshot" });
    },
  },
  {
    name: "chat_reconcile",
    description:
      "Envíos a Google Chat que quedaron inciertos: lee el chat de destino (como chat_read) y marca cada uno sent si está publicado o not_sent si no. " +
      "No publica nada; un not_sent se reenvía con chat_draft y chat_send con la aprobación de la persona. Si la lectura falla, sigue incierto.",
    properties: {
      id: str("snapshotHash del envío (por defecto, todos los inciertos)."),
      seen: { type: "string", enum: ["yes", "no"], description: "Si el chat no se puede leer: lo que dijo la persona al mirar si el mensaje está publicado." },
    },
    browser: true,
    timeoutMs: 180_000,
    toArgs: (p) => build(["chat", "reconcile"], p, { id: "id", seen: "seen" }),
  },
];

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const objectValuesOk = (prop: Prop, v: Record<string, unknown>) => {
  const each = typeof prop.additionalProperties === "object" ? prop.additionalProperties : undefined;
  return !each?.enum || Object.values(v).every((x) => each.enum!.includes(String(x)));
};

const isNumeric = (v: unknown) =>
  (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.replace(",", "."))));

/** Cada parámetro conocido con el tipo de su esquema; los desconocidos no llegan al CLI (`build` solo usa los suyos). */
function checkParams(t: ToolDef, p: Record<string, unknown>): void {
  for (const [key, v] of Object.entries(p)) {
    const prop = t.properties[key];
    if (!prop || v === undefined || v === null) continue;
    const ok =
      prop.type === "string" ? (typeof v === "string" || (typeof v === "number" && Number.isFinite(v) && !prop.enum && !prop.pattern)) && (!prop.enum || prop.enum.includes(String(v))) && (!prop.pattern || new RegExp(prop.pattern).test(String(v)))
      : prop.type === "number" ? isNumeric(v)
      : prop.type === "boolean" ? typeof v === "boolean"
      : prop.type === "array" ? Array.isArray(v) && v.every(prop.items?.type === "object" ? isPlainObject : (x) => typeof x === "string")
      : prop.type === "object" ? isPlainObject(v) && objectValuesOk(prop, v)
      : true;
    if (!ok) throw new Error(`Parámetro ${key} inválido en ${t.name}: se espera ${prop.enum ? prop.enum.join(" | ") : prop.pattern ? `${prop.type} con formato ${prop.pattern}` : prop.type}.`);
  }
}

const MONTH = "^\\d{4}-(0[1-9]|1[0-2])$";
/** Un número de work item como lo escribe una persona: «#123», «AB#123», «HU 123», «Task #123». */
const ID_KEYS = new Set(["id", "hu", "parent", "task", "meetings_task"]);
const ONE_ID = /^\s*(?:(?:ab|hu|task|tarea|bug)\s*)?#?\s*(\d+)\s*$/i;

/**
 * Lo que el asistente suele mandar distinto de como lo pide el esquema, ya en su forma: fechas en palabras («ayer», «el lunes»,
 * DD/MM/YYYY), meses («este mes», «diciembre») e ids con «#» o «AB#». Lo que no se entiende queda igual y la validación lo dice.
 */
export function normalizeParams(t: ToolDef, p: Record<string, unknown>, today = todayYmd()): Record<string, unknown> {
  const out: Record<string, unknown> = { ...p };
  for (const [key, v] of Object.entries(p)) {
    const prop = t.properties[key];
    if (!prop || typeof v !== "string") continue;
    if (prop.pattern === YMD) out[key] = dateFromWords(v, today) ?? v;
    else if (prop.pattern === MONTH) out[key] = monthFromWords(v, today) ?? v;
    else if ((prop.type === "number" || ID_KEYS.has(key)) && ONE_ID.test(v)) out[key] = ONE_ID.exec(v)![1];
    else if ((key === "ids" || key === "like") && v.split(/[,;\s]+/).filter(Boolean).every((x) => ONE_ID.test(x) || /^(ab|hu|task|tarea|bug)$/i.test(x))) out[key] = (v.match(/\d+/g) ?? []).join(",");
  }
  return out;
}

/** Herramientas con sus parámetros validados antes de armar los argumentos (lo usan el MCP y la web). */
export const TOOLS: ToolDef[] = DEFINITIONS.map((t) => ({
  ...t,
  toArgs: (raw) => {
    const p = normalizeParams(t, raw);
    t.check?.(p);
    checkParams(t, p);
    return t.toArgs(p);
  },
}));

export function jsonSchema(t: ToolDef) {
  return { type: "object", properties: t.properties, required: t.required ?? [], additionalProperties: false };
}
