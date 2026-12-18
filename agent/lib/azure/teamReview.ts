/**
 * «Revisión Azure» del equipo: las reglas del área (sprintRules.ts) sobre cada persona del área, en todos los proyectos
 * donde tiene Tasks, con el texto listo para Google Chat de cada mensaje:
 * - uno por persona con algo por corregir (agrupado por proyecto y sprint, y sus Tasks sin sprint);
 * - uno por líder con las Tasks de su etiqueta que están en Entregado y cumplen todas las reglas («Listas para cerrar»);
 * - uno general para todo el equipo.
 * Solo lectura, con la credencial y los permisos de quien la corre. Publicarla es aparte (`TeamReviewPublisher`): aquí
 * no se envía nada.
 *
 * Personas del área: las que tienen Tasks con la etiqueta de un líder en los últimos 60 días, el equipo de Azure del
 * proyecto del área (sin grupos ni los propios líderes) y las que se indiquen; menos las excluidas.
 * Consultas por lotes: unas pocas WIQL, lecturas de 200 en 200 y los comentarios solo de las Tasks entregadas.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { shiftYmd } from "../planning/dates.js";
import { linkyDataDir } from "../security/paths.js";
import { writePrivateJson } from "../storage/jsonFile.js";
import { createAzureReader, mapLimited, type AzureCredentials, type AzureReader } from "./http.js";
import { assigneeOf } from "./scope.js";
import { currentSprints, readTaskRows, toSprintTask, wiqlAsOf, type SprintInfo, type SprintTask } from "./sprint.js";
import { ddmm, deliveryDays, hasLeaderTag, isDelivered, isOpen, issuesLine, readUnsprintedTasks, taskIssues, type DeliveryDays, type TaskIssue } from "./sprintRules.js";
import { readEvidence } from "./taskEvidence.js";

export type ReviewPerson = { nombre: string; correo?: string };
export type ReviewLine = { id: number; titulo: string; estado: string; problemas: TaskIssue[] };
export type PersonSprint = {
  proyecto: string;
  sprint: string;
  inicio: string;
  fin: string;
  tasks: number;
  entregadas: ReviewLine[];
  alertas: ReviewLine[];
  e8: Pick<DeliveryDays, "sinEntrega" | "tarde">;
  e10: DeliveryDays["distinta"];
  a7: string[];
};
export type PersonReview = {
  persona: ReviewPerson;
  sprints: PersonSprint[];
  /** Tasks en Planeación o En Curso sin sprint, por proyecto y por problemas iguales. */
  sinSprint: Array<{ proyecto: string; grupos: Array<{ problemas: TaskIssue[]; tasks: Array<{ id: number; titulo: string }> }> }>;
  /** Sin ninguna Task en el sprint del área. */
  sinTareas?: { proyecto: string; sprint: string; inicio: string; fin: string; diasSinEntrega: string[] };
  /** Problemas por corregir (sin contar E10, que es informativa). */
  pendientes: number;
  /** Texto listo para Chat; null si no hay nada que decirle. */
  mensaje: string | null;
};
export type LeaderReview = {
  etiqueta: string;
  tareas: Array<{ proyecto: string; sprint: string; id: number; titulo: string; persona: string; /** E10, informativa. */ nota?: string }>;
  mensaje: string | null;
};
export type TeamReview = {
  hoy: string;
  etiquetasLider: string[];
  proyectoArea?: string;
  sprintArea?: { proyecto: string; nombre: string; inicio: string; fin: string };
  personas: PersonReview[];
  lideres: LeaderReview[];
  general: string;
  resumen: { personas: number; conPendientes: number; sinTareas: number; tareas: number; listasParaCerrar: number };
  avisos: string[];
};

/** Un mensaje para publicar (persona, líder o general), con su texto exacto. */
export type TeamReviewMessage = { tipo: "persona" | "lider" | "general"; destinatario?: { nombre: string; correo?: string; etiqueta?: string }; texto: string };

/** Quien publica la revisión (Google Chat u otro). Linky aún no publica sola: la revisión se genera y se muestra. */
export interface TeamReviewPublisher {
  publish(messages: TeamReviewMessage[], opts?: { hilo?: string }): Promise<Array<{ ok: boolean; detalle: string }>>;
}

export const GENERAL_MESSAGE = "Favor no olvidar crear sus tareas !";
const CLOSING = "Cuando lo corrijas en Azure, responde en este hilo mencionando a tu líder.";
const NO_TASKS_HINT = "Registra tus tareas, en el proyecto donde trabajas, con su historia de usuario, Start Date, Target Date, estimación y la etiqueta de tu líder.";

const keyOf = (p: { nombre: string; correo?: string }) => (p.correo ?? p.nombre).trim().toLowerCase();
const sameTag = (a: string, b: string) => hasLeaderTag([a], [b]);
const words = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
/** ¿Es uno de los líderes? (su nombre lleva todas las palabras de su etiqueta: «Davis Diaz Mestra» y DAVIS DIAZ). */
export const isLeaderName = (nombre: string, leaderTags: string[]) => {
  const have = new Set(words(nombre));
  return leaderTags.some((t) => words(t).length > 0 && words(t).every((w) => have.has(w)));
};
const sprintHeader = (s: { proyecto: string; sprint: string; inicio: string; fin: string }) => `${s.proyecto} · ${s.sprint} (${ddmm(s.inicio)} al ${ddmm(s.fin)})`;

export type TeamReviewData = {
  todayYmd: string;
  leaderTags: string[];
  extraHolidays?: string[];
  /** Sprint actual de cada proyecto (las Tasks de otros sprints no entran). */
  sprints: SprintInfo[];
  /** Sprint del área: el que se le muestra a quien no tiene ninguna Task. */
  areaSprint?: SprintInfo;
  /** false: el proceso no tiene la fecha de entrega real. */
  deliveryField?: boolean;
  /** Tasks de las personas en los sprints actuales (con su asignado y, las entregadas, su evidencia). */
  tasks: SprintTask[];
  /** Tasks de las personas en Planeación o En Curso sin sprint. */
  unsprinted: SprintTask[];
  roster: ReviewPerson[];
  /** Líderes (etiquetas) a los que se les arma «Listas para cerrar»; por defecto, todas las válidas. */
  leaders?: string[];
  avisos?: string[];
};

/** Arma la revisión (sin red). */
export function buildTeamReview(d: TeamReviewData): TeamReview {
  const ctx = { todayYmd: d.todayYmd, leaderTags: d.leaderTags, deliveryField: d.deliveryField };
  const people = new Map<string, ReviewPerson>();
  for (const p of d.roster) people.set(keyOf(p), p);
  for (const t of [...d.tasks, ...d.unsprinted]) {
    if (!t.assignee) continue;
    const known = people.get(keyOf(t.assignee));
    // Quien solo se conocía por su correo toma el nombre que tiene en Azure.
    if (!known || known.nombre === known.correo) people.set(keyOf(t.assignee), t.assignee);
  }

  const sprintOf = new Map(d.sprints.map((s) => [s.path.toLowerCase(), s]));
  const personas: PersonReview[] = [];
  for (const [key, persona] of people) {
    const mine = d.tasks.filter((t) => t.assignee && keyOf(t.assignee) === key);
    const sprints: PersonSprint[] = [];
    for (const path of [...new Set(mine.map((t) => t.iteration.toLowerCase()))]) {
      const sprint = sprintOf.get(path);
      if (!sprint) continue;
      const tasks = mine.filter((t) => t.iteration.toLowerCase() === path);
      const line = (t: SprintTask): ReviewLine => ({ id: t.id, titulo: t.title, estado: t.state, problemas: taskIssues(t, ctx) });
      const days = deliveryDays({ todayYmd: d.todayYmd, snapshot: { sprint, tasks }, extraHolidays: d.extraHolidays });
      sprints.push({
        proyecto: sprint.project,
        sprint: sprint.name,
        inicio: sprint.start,
        fin: sprint.finish,
        tasks: tasks.length,
        entregadas: tasks.filter(isDelivered).map(line).filter((l) => l.problemas.length),
        alertas: tasks.filter(isOpen).map(line).filter((l) => l.problemas.length),
        e8: { sinEntrega: days.sinEntrega, tarde: days.tarde },
        e10: days.distinta,
        a7: days.sinPlan,
      });
    }
    sprints.sort((a, b) => (a.proyecto === d.areaSprint?.project ? -1 : b.proyecto === d.areaSprint?.project ? 1 : a.proyecto.localeCompare(b.proyecto)));

    const loose = d.unsprinted.filter((t) => t.assignee && keyOf(t.assignee) === key);
    const sinSprint: PersonReview["sinSprint"] = [];
    for (const proyecto of [...new Set(loose.map((t) => t.project))].sort()) {
      const grupos = new Map<string, PersonReview["sinSprint"][number]["grupos"][number]>();
      for (const t of loose.filter((x) => x.project === proyecto).sort((a, b) => a.id - b.id)) {
        const problemas: TaskIssue[] = [{ codigo: "A8", texto: "tarea sin sprint asignado en el proyecto" }, ...taskIssues(t, ctx)];
        const k = issuesLine(problemas);
        const g = grupos.get(k) ?? { problemas, tasks: [] };
        g.tasks.push({ id: t.id, titulo: t.title });
        grupos.set(k, g);
      }
      sinSprint.push({ proyecto, grupos: [...grupos.values()] });
    }

    const area = d.areaSprint;
    // A un líder sin Tasks propias no se le pide registrar: él recibe «Listas para cerrar».
    const sinTareas =
      !sprints.length && area && !isLeaderName(persona.nombre, d.leaderTags)
        ? {
            proyecto: area.project,
            sprint: area.name,
            inicio: area.start,
            fin: area.finish,
            diasSinEntrega: deliveryDays({ todayYmd: d.todayYmd, snapshot: { sprint: area, tasks: [] }, extraHolidays: d.extraHolidays }).sinEntrega,
          }
        : undefined;
    const pendientes =
      sprints.reduce((n, s) => n + s.entregadas.length + s.alertas.length + s.e8.sinEntrega.length + s.e8.tarde.length + s.a7.length, 0) +
      sinSprint.reduce((n, p) => n + p.grupos.reduce((m, g) => m + g.tasks.length, 0), 0) +
      (sinTareas ? 1 : 0);
    const review: PersonReview = { persona, sprints, sinSprint, ...(sinTareas ? { sinTareas } : {}), pendientes, mensaje: null };
    review.mensaje = personMessage(review, d.todayYmd);
    personas.push(review);
  }
  personas.sort((a, b) => a.persona.nombre.localeCompare(b.persona.nombre, "es"));

  // Listas para cerrar: entregadas, con la evidencia leída y sin ningún problema.
  const leaders = d.leaders?.length ? d.leaders : d.leaderTags;
  const sprintName = new Map(d.sprints.map((s) => [s.path.toLowerCase(), s.name]));
  // Listas para cerrar: en Entregado, o cerradas el mismo día de la revisión (el líder pudo cerrar alguna antes de
  // publicarla), con la evidencia leída y sin ningún problema.
  const asDelivered = (t: SprintTask): SprintTask => ({ ...t, category: "Resolved" });
  const ready = d.tasks.filter((t) => (isDelivered(t) || (/completed/i.test(t.category) && t.closed === d.todayYmd && t.resolved)) && t.evidence && !taskIssues(asDelivered(t), ctx).length);
  const lideres: LeaderReview[] = leaders.map((etiqueta) => {
    const tareas = ready
      .filter((t) => (t.tags ?? []).some((x) => sameTag(x, etiqueta)))
      .map((t) => ({
        proyecto: t.project,
        sprint: sprintName.get(t.iteration.toLowerCase()) ?? t.iteration.split("\\").pop() ?? "",
        id: t.id,
        titulo: t.title,
        persona: t.assignee?.nombre ?? "Sin asignar",
        ...(t.delivered && t.resolved && t.delivered !== t.resolved ? { nota: `E10: puso ${ddmm(t.delivered)}, pasó a Entregado el ${ddmm(t.resolved)}` } : {}),
      }))
      .sort((a, b) => a.proyecto.localeCompare(b.proyecto) || a.sprint.localeCompare(b.sprint) || a.persona.localeCompare(b.persona, "es") || a.id - b.id);
    const r: LeaderReview = { etiqueta, tareas, mensaje: null };
    r.mensaje = leaderMessage(r, d.todayYmd);
    return r;
  });

  return {
    hoy: d.todayYmd,
    etiquetasLider: d.leaderTags,
    ...(d.areaSprint ? { proyectoArea: d.areaSprint.project, sprintArea: { proyecto: d.areaSprint.project, nombre: d.areaSprint.name, inicio: d.areaSprint.start, fin: d.areaSprint.finish } } : {}),
    personas,
    lideres,
    general: GENERAL_MESSAGE,
    resumen: {
      personas: personas.length,
      conPendientes: personas.filter((p) => p.pendientes > 0).length,
      sinTareas: personas.filter((p) => p.sinTareas).length,
      tareas: d.tasks.length + d.unsprinted.length,
      listasParaCerrar: lideres.reduce((n, l) => n + l.tareas.length, 0),
    },
    avisos: d.avisos ?? [],
  };
}

const bullet = (l: { id: number; titulo: string }, rest: string) => `• #${l.id} ${l.titulo} — ${rest}`;

/** Mensaje de una persona, como lo publica el área. null si no hay nada (ni E10 informativa). */
export function personMessage(p: PersonReview, todayYmd: string): string | null {
  const lines: string[] = [`@${p.persona.nombre}  Revisión Azure (${ddmm(todayYmd)})`];
  let any = false;
  for (const s of p.sprints) {
    const body: string[] = [];
    if (s.entregadas.length) body.push("Tareas entregadas que no se pueden cerrar:", ...s.entregadas.map((l) => bullet(l, issuesLine(l.problemas))));
    if (s.alertas.length) body.push("Alertas en tareas en Planeación o En Curso:", ...s.alertas.map((l) => bullet(l, issuesLine(l.problemas))));
    if (s.e10.length) {
      body.push(
        "E10 Fecha de entrega real distinta del día en que la pasaste a Entregado (informativo; para medir cuenta el día en que la pasaste a Entregado):",
        ...s.e10.map((e) => bullet(e, `pusiste ${ddmm(e.puso)}, la pasaste a Entregado el ${ddmm(e.pasadaEl)}`)),
      );
    }
    if (s.e8.sinEntrega.length) body.push(`E8 Días hábiles sin ninguna entrega: ${s.e8.sinEntrega.map(ddmm).join(", ")}`);
    if (s.e8.tarde.length) {
      body.push(
        "E8 Entregas registradas tarde (el día cuenta como entregado, pero la pasaste a Entregado en Azure después):",
        ...s.e8.tarde.map((d) => `• ${ddmm(d.dia)}: ${d.tasks.map((t) => `#${t.id} ${t.titulo} — la pasaste a Entregado el ${ddmm(t.pasadaEl)}`).join("; ")}`),
      );
    }
    if (s.a7.length) body.push(`A7 Días hábiles que faltan del sprint sin ninguna tarea planeada (Target Date): ${s.a7.map(ddmm).join(", ")}`);
    if (!body.length) continue;
    any = true;
    lines.push(sprintHeader(s), ...body);
  }
  if (p.sinTareas) {
    any = true;
    const s = p.sinTareas;
    lines.push(
      sprintHeader(s),
      `No tienes ninguna tarea registrada en este sprint. Se te notifica porque todo el equipo debe tener al menos una entrega cada día hábil (regla E8).${s.diasSinEntrega.length ? ` Días hábiles sin entrega: ${s.diasSinEntrega.map(ddmm).join(", ")}.` : ""}`,
      NO_TASKS_HINT,
    );
  }
  for (const s of p.sinSprint) {
    any = true;
    lines.push(`${s.proyecto} · tareas sin sprint asignado — ubícalas en el sprint que corresponda.`);
    for (const g of s.grupos) {
      lines.push(g.tasks.length === 1 ? bullet(g.tasks[0], issuesLine(g.problemas)) : `• ${g.tasks.length} tareas — ${issuesLine(g.problemas)}: ${g.tasks.map((t) => `#${t.id}`).join(", ")}`);
    }
  }
  if (!any) return null;
  lines.push(CLOSING);
  return lines.join("\n");
}

/** «Listas para cerrar» de un líder; null si no tiene ninguna. */
export function leaderMessage(l: LeaderReview, todayYmd: string): string | null {
  if (!l.tareas.length) return null;
  const n = l.tareas.length;
  const lines = [`Listas para cerrar (${ddmm(todayYmd)}) — ${n === 1 ? "Esta tarea con tu etiqueta está en Entregado y cumple" : `Estas ${n} tareas con tu etiqueta están en Entregado y cumplen`} todas las reglas:`];
  let group = "";
  for (const t of l.tareas) {
    const g = `${t.proyecto} · ${t.sprint}`;
    if (g !== group) lines.push((group = g));
    lines.push(`• #${t.id} ${t.titulo} — ${t.persona}${t.nota ? ` (${t.nota})` : ""}`);
  }
  return lines.join("\n");
}

/** Los mensajes a publicar, en orden: personas, líderes y el general. */
export function reviewMessages(r: TeamReview): TeamReviewMessage[] {
  return [
    ...r.personas.filter((p) => p.mensaje).map((p) => ({ tipo: "persona" as const, destinatario: p.persona, texto: p.mensaje! })),
    ...r.lideres.filter((l) => l.mensaje).map((l) => ({ tipo: "lider" as const, destinatario: { nombre: l.etiqueta, etiqueta: l.etiqueta }, texto: l.mensaje! })),
    { tipo: "general" as const, texto: r.general },
  ];
}

// ---- lectura en Azure

const wiqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const chunks = <T>(l: T[], n: number) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, (i + 1) * n));
/** Correos por consulta WIQL (el texto de la consulta tiene tope). */
const PEOPLE_PER_QUERY = 40;
const TAGGED_DAYS = 60;
const RECENT_DAYS = 45;

/** Personas del equipo predeterminado de un proyecto (sin grupos). */
async function teamMembers(az: AzureReader, project: string): Promise<ReviewPerson[]> {
  const p = await az.get<{ defaultTeam?: { id: string } }>(`/_apis/projects/${encodeURIComponent(project)}?api-version=7.1`);
  if (!p.defaultTeam?.id) return [];
  const r = await az.get<{ value: Array<{ identity?: { displayName?: string; uniqueName?: string; isContainer?: boolean } }> }>(
    `/_apis/projects/${encodeURIComponent(project)}/teams/${encodeURIComponent(p.defaultTeam.id)}/members?api-version=7.1&$top=1000`,
  );
  return r.value
    .map((m) => m.identity)
    .filter((i): i is { displayName?: string; uniqueName: string } => Boolean(i?.uniqueName && i.uniqueName.includes("@") && !i.isContainer))
    .map((i) => ({ nombre: i.displayName || i.uniqueName, correo: i.uniqueName }));
}

async function wiqlByPeople(az: AzureReader, emails: string[], where: (inList: string) => string): Promise<number[]> {
  const parts = await Promise.all(chunks(emails, PEOPLE_PER_QUERY).map((c) => az.wiqlIds(where(`IN (${c.map(wiqlText).join(", ")})`), 20000)));
  return [...new Set(parts.flat())];
}

export type TeamReviewInput = {
  organizationUrl: string;
  auth: AzureCredentials;
  todayYmd: string;
  /** Etiquetas de líder válidas del área (las define el administrador). */
  leaderTags: string[];
  extraHolidays?: string[];
  /** Proyecto del área (su sprint se le muestra a quien no tiene Tasks); por defecto, el que más Tasks etiquetadas tiene. */
  areaProject?: string;
  /** Sprint del proyecto del área por nombre o ruta; sin él, el actual. */
  sprint?: string;
  /** Solo el equipo de este líder (personas con Tasks de su etiqueta) y solo su lista para cerrar. */
  onlyTag?: string;
  /** Correos que también son del equipo (aunque aún no tengan Tasks etiquetadas). */
  people?: string[];
  /** Correos o nombres que no se revisan (cuentas de servicio, personas que ya no están). */
  exclude?: string[];
  /** false: no sumar el equipo de Azure del proyecto del área. */
  azureTeam?: boolean;
  /** Revisión de un momento pasado (ISO): Azure como estaba entonces, sin hechos posteriores. */
  asOf?: string;
  fetchImpl?: typeof fetch;
};

/** Lee lo necesario en Azure y arma la revisión. */
export async function readTeamReview(input: TeamReviewInput): Promise<TeamReview> {
  const az = createAzureReader(input);
  const avisos: string[] = [];
  const tags = input.onlyTag ? [input.onlyTag] : input.leaderTags;
  if (!tags.length) throw new Error("Falta la lista de etiquetas de líder del área (--leader-tags).");
  const { asOf } = input;
  const ASOF = wiqlAsOf(asOf);
  const since = (days: number) => shiftYmd(input.todayYmd, -days);

  // 1. Personas del área: quienes tienen Tasks con la etiqueta de un líder.
  const tagged = await az.wiqlIds(
    `SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND (${tags.map((t) => `[System.Tags] CONTAINS ${wiqlText(t)}`).join(" OR ")}) ` +
      `AND [System.ChangedDate] >= '${since(TAGGED_DAYS)}' ORDER BY [System.ChangedDate] DESC${ASOF}`,
    20000,
  );
  const taggedRows = (await mapLimited(chunks(tagged, 200), (c) => az.workItemsBatch(c, ["System.AssignedTo", "System.Tags", "System.TeamProject"], asOf))).flat();
  const roster = new Map<string, ReviewPerson>();
  const projectCount = new Map<string, number>();
  for (const r of taggedRows) {
    // CONTAINS también trae etiquetas que solo la incluyen: cuenta la etiqueta completa.
    const rowTags = String(r.fields["System.Tags"] ?? "").split(";");
    if (!rowTags.some((x) => tags.some((t) => sameTag(x, t)))) continue;
    const p = String(r.fields["System.TeamProject"] ?? "");
    projectCount.set(p, (projectCount.get(p) ?? 0) + 1);
    const who = assigneeOf(r.fields["System.AssignedTo"]);
    if (!who?.uniqueName) continue;
    roster.set(who.uniqueName.toLowerCase(), { nombre: who.displayName || who.uniqueName, correo: who.uniqueName });
  }
  const areaProject = input.areaProject ?? [...projectCount].sort((a, b) => b[1] - a[1])[0]?.[0];
  // El equipo de Azure del proyecto del área: también quien aún no etiqueta a su líder o no tiene Tasks (el de un líder
  // es solo el suyo: de ahí salen únicamente los nombres).
  const members =
    areaProject && input.azureTeam !== false ? await teamMembers(az, areaProject).catch((e: Error) => (avisos.push(`No se pudo leer el equipo de ${areaProject}: ${e.message}`), [] as ReviewPerson[])) : [];
  if (!input.onlyTag) for (const m of members) if (!roster.has(m.correo!.toLowerCase())) roster.set(m.correo!.toLowerCase(), m);
  for (const e of input.people ?? []) {
    if (!e.includes("@") || roster.has(e.toLowerCase())) continue;
    roster.set(e.toLowerCase(), members.find((m) => m.correo!.toLowerCase() === e.toLowerCase()) ?? { nombre: e, correo: e });
  }
  const excluded = new Set((input.exclude ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean));
  for (const [k, p] of roster) if (excluded.has(k) || excluded.has(p.nombre.toLowerCase())) roster.delete(k);
  const emails = [...roster.keys()];
  if (!emails.length) {
    return buildTeamReview({ todayYmd: input.todayYmd, leaderTags: input.leaderTags, sprints: [], tasks: [], unsprinted: [], roster: [], leaders: tags, avisos: [`Nadie tiene Tasks con la etiqueta ${tags.join(", ")} en los últimos ${TAGGED_DAYS} días.`] });
  }

  // 2. Proyectos donde trabajan y su sprint actual.
  const recent = await wiqlByPeople(az, emails, (inList) => `SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.AssignedTo] ${inList} AND [System.ChangedDate] >= '${since(RECENT_DAYS)}' ORDER BY [System.Id]${ASOF}`);
  const recentRows = (await mapLimited(chunks(recent, 200), (c) => az.workItemsBatch(c, ["System.TeamProject"], asOf))).flat();
  const projects = [...new Set([...(areaProject ? [areaProject] : []), ...recentRows.map((r) => String(r.fields["System.TeamProject"] ?? "")).filter(Boolean)])];
  const [area, others] = await Promise.all([
    areaProject ? currentSprints(az, [areaProject], input.todayYmd, input.sprint) : Promise.resolve({ sprints: [], avisos: [] }),
    currentSprints(az, projects.filter((p) => p !== areaProject), input.todayYmd),
  ]);
  avisos.push(...area.avisos, ...others.avisos.filter((a) => !/no tiene un sprint con fechas/.test(a)));
  const sprints = [...area.sprints, ...others.sprints];

  // 3. Sus Tasks en esos sprints y las que no tienen sprint, creadas o cambiadas desde el inicio del sprint del área.
  const sinceYmd = area.sprints[0]?.start ?? since(14);
  const [inSprint, unsprinted] = await Promise.all([
    sprints.length
      ? wiqlByPeople(
          az,
          emails,
          (inList) => `SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.AssignedTo] ${inList} AND [System.IterationPath] IN (${sprints.map((s) => wiqlText(s.path)).join(", ")}) ORDER BY [System.Id]${ASOF}`,
        )
      : Promise.resolve([]),
    Promise.all(chunks(emails, PEOPLE_PER_QUERY).map((c) => readUnsprintedTasks(az, `IN (${c.map(wiqlText).join(", ")})`, { sinceYmd, asOf }))).then((l) => l.flat()),
  ]);
  const { rows, deliveryField } = await readTaskRows(az, inSprint, undefined, asOf);
  const cats = new Map<string, Map<string, string>>();
  await mapLimited([...new Set(rows.map((r) => String(r.fields["System.TeamProject"] ?? "")))], async (p) => {
    cats.set(p, await az.stateCategories(p, "Task").catch(() => new Map<string, string>()));
  });
  const tasks = rows
    .map((w) => {
      const p = String(w.fields["System.TeamProject"] ?? "");
      return toSprintTask(w, cats.get(p)?.get(String(w.fields["System.State"])) ?? "", az.editUrl(p, w.id));
    })
    .filter((t) => !/removed/i.test(t.category));

  // 4. Evidencia de las entregadas y de las cerradas el día de la revisión (comentarios y descripción).
  const delivered = tasks.filter((t) => isDelivered(t) || (/completed/i.test(t.category) && t.closed === input.todayYmd));
  for (const p of [...new Set(delivered.map((t) => t.project))]) {
    const ev = await readEvidence(az, p, delivered.filter((t) => t.project === p).map((t) => t.id), asOf);
    for (const t of delivered) if (t.project === p && ev.has(t.id)) t.evidence = ev.get(t.id);
  }
  const unread = delivered.filter((t) => !t.evidence).length;
  if (unread) avisos.push(`No se pudo leer la evidencia de ${unread} Task(s) entregada(s): no entran en «Listas para cerrar».`);

  return buildTeamReview({
    todayYmd: input.todayYmd,
    leaderTags: input.leaderTags,
    extraHolidays: input.extraHolidays,
    sprints,
    areaSprint: area.sprints[0],
    deliveryField,
    tasks,
    unsprinted,
    roster: [...roster.values()],
    leaders: tags,
    avisos,
  });
}

/** Caché corta en la carpeta de datos (la revisión se pide varias veces seguidas: vista previa, automatización). */
export async function cachedTeamReview(input: TeamReviewInput & { dataDir?: string; force?: boolean; ttlMs?: number; now?: number }, read = readTeamReview): Promise<TeamReview & { cache?: string }> {
  const { dataDir, force, ttlMs = 5 * 60_000, now = Date.now(), auth: _auth, fetchImpl, ...rest } = input;
  const key = createHash("sha256").update(JSON.stringify(rest)).digest("hex").slice(0, 24);
  const file = path.join(linkyDataDir(dataDir), "cache", "revision-equipo", `${key}.json`);
  if (!force && !fetchImpl) {
    const hit = await readFile(file, "utf8")
      .then((t) => JSON.parse(t) as { at: number; review: TeamReview })
      .catch(() => null);
    if (hit && now - hit.at >= 0 && now - hit.at < ttlMs) return { ...hit.review, cache: new Date(hit.at).toISOString() };
  }
  const review = await read(input);
  if (!fetchImpl) {
    await mkdir(path.dirname(file), { recursive: true });
    await writePrivateJson(file, { at: now, review });
  }
  return review;
}
