/**
 * Todo lo que la persona necesita mirar en Azure, con su mismo token y solo lectura: buscar HU y Tasks, el detalle de un
 * item (campos, HU y Tasks relacionadas, comentarios, PR y commits), el tablero de un sprint y los PR y commits.
 *
 * Las lecturas muestran lo que el token de la persona puede leer: Azure es quien limita, no el rol. «Lo mío», «lo de mi
 * equipo» o una etiqueta son filtros que se piden; el rol (LINKY_ACCESS, ver scope.ts) solo decide qué se puede escribir y
 * de dónde sale «mi equipo» (su etiqueta y quienes lo eligieron en Linky).
 *
 * Nada exige el perfil: sin proyecto pedido ni en el perfil, el de sus items más recientes (ver defaultProject).
 */
import { LinkyError } from "../cli/output.js";
import { utcYmdDaysAgo } from "../planning/dates.js";
import { createAzureReader, mapLimited, type AzureCredentials, type AzureReader } from "./http.js";
import { assigneeOf, samePerson, seesEveryone, teamTagOf, type Identity, type WriteScope } from "./scope.js";
import { matchesSprint, projectIterations, sprintForDay, type SprintInfo } from "./sprint.js";
import { stateBaseName } from "./states.js";
import { DELIVERY_DATE_REF, fieldYmd, START_DATE_REF, TARGET_DATE_REF } from "./targetDate.js";

export type Access = { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch };

export type Row = {
  id: number;
  tipo: string;
  titulo: string;
  estado: string;
  /** planeado | en_curso | entregado | cerrado | removido (según la categoría del estado en el proceso). */
  fase: Phase;
  persona: string;
  correo?: string;
  sprint: string;
  etiquetas: string[];
  hu?: number;
  inicio?: string;
  entrega?: string;
  entregaReal?: string;
  estimado?: number;
  hechas?: number;
  proyecto: string;
  url: string;
};
export type Phase = "planeado" | "en_curso" | "entregado" | "cerrado" | "removido";

const BATCH = 200;
const MAX = 1000;
const FIELDS = [
  "System.Title",
  "System.State",
  "System.WorkItemType",
  "System.AssignedTo",
  "System.IterationPath",
  "System.TeamProject",
  "System.Tags",
  "System.Parent",
  START_DATE_REF,
  TARGET_DATE_REF,
  DELIVERY_DATE_REF,
  "Microsoft.VSTS.Scheduling.OriginalEstimate",
  "Microsoft.VSTS.Scheduling.CompletedWork",
];

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
export const isHu = (type: string) => /user story|historia|product backlog item|requirement|requerimiento/i.test(type);
const lastOf = (path: unknown) => String(path ?? "").split("\\").pop() ?? "";

/** Estado del proceso → fase común a todos los equipos. */
export function phaseOf(state: string, category: string | undefined): Phase {
  const base = stateBaseName(state);
  if (/removed/i.test(category ?? "") || /^(removed|removid[oa])$/.test(base)) return "removido";
  if (/completed/i.test(category ?? "") || /cerrad|closed|done/.test(base)) return "cerrado";
  if (/resolved/i.test(category ?? "") || /entregad/.test(base)) return "entregado";
  if (/inprogress/i.test(category ?? "") || /curso|progres|activ/.test(base)) return "en_curso";
  return "planeado";
}

/** Categoría de cada estado por proyecto y tipo, leída una vez. Si el proyecto no la deja leer, decide el nombre. */
export function stateReader(az: AzureReader) {
  const known = new Map<string, Promise<Map<string, string>>>();
  return (project: string, type: string) => {
    const key = `${project}\n${type}`;
    const p = known.get(key) ?? az.stateCategories(project, type).catch(() => new Map<string, string>());
    known.set(key, p);
    return p;
  };
}

export async function meOf(az: AzureReader): Promise<Identity> {
  const u = (await az.connectionData()).authenticatedUser;
  return { id: u.id, uniqueName: u.properties?.Account?.$value, displayName: u.providerDisplayName };
}

async function rowsOf(az: AzureReader, ids: number[]): Promise<Row[]> {
  const parts = Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, i) => ids.slice(i * BATCH, (i + 1) * BATCH));
  const items = (await Promise.all(parts.map((p) => az.workItemsBatch(p, FIELDS)))).flat();
  const states = stateReader(az);
  return Promise.all(
    items.map(async (i): Promise<Row> => {
      const f = i.fields;
      const proyecto = String(f["System.TeamProject"] ?? "");
      const tipo = String(f["System.WorkItemType"] ?? "");
      const estado = String(f["System.State"] ?? "");
      const who = assigneeOf(f["System.AssignedTo"]);
      const n = (ref: string) => (typeof f[ref] === "number" ? (f[ref] as number) : undefined);
      return {
        id: i.id,
        tipo,
        titulo: String(f["System.Title"] ?? ""),
        estado,
        fase: phaseOf(estado, (await states(proyecto, tipo)).get(estado)),
        persona: who?.displayName ?? who?.uniqueName ?? "Sin asignar",
        ...(who?.uniqueName ? { correo: who.uniqueName } : {}),
        sprint: lastOf(f["System.IterationPath"]),
        etiquetas: String(f["System.Tags"] ?? "").split(";").map((t) => t.trim()).filter(Boolean),
        ...(Number(f["System.Parent"]) > 0 ? { hu: Number(f["System.Parent"]) } : {}),
        inicio: fieldYmd(f[START_DATE_REF]),
        entrega: fieldYmd(f[TARGET_DATE_REF]),
        entregaReal: fieldYmd(f[DELIVERY_DATE_REF]),
        estimado: n("Microsoft.VSTS.Scheduling.OriginalEstimate"),
        hechas: n("Microsoft.VSTS.Scheduling.CompletedWork"),
        proyecto,
        url: az.editUrl(proyecto, i.id),
      };
    }),
  );
}

/**
 * «Lo de mi equipo» como filtro WIQL: lo suyo, lo que lleva su etiqueta (ver teamTagOf) y lo asignado
 * a quienes lo eligieron como líder. Admin y owner: todas las personas (sin condición). Con lo que falte, un aviso que lo dice.
 */
export function teamFilter(scope: WriteScope | null, me: Identity): { clause: string; etiqueta?: string; personas: number; aviso?: string } {
  if (!scope) throw new LinkyError("Aquí no hay un equipo definido: filtra por etiqueta o por persona.");
  if (seesEveryone(scope)) return { clause: "", personas: scope.team.length };
  const etiqueta = teamTagOf(scope, me);
  // Líder sin etiqueta: las que su nombre forma («Davis Diaz Mestra» → DAVIS DIAZ o DAVIS MESTRA), como hace el área.
  const porNombre = !etiqueta && scope.role !== "usuario" ? nameTags(me.displayName) : [];
  const tags = etiqueta ? [etiqueta] : porNombre;
  const parts = ["[System.AssignedTo] = @Me", ...tags.map((t) => `[System.Tags] CONTAINS ${quote(t)}`), ...(scope.team.length ? [`[System.AssignedTo] IN (${scope.team.map(quote).join(", ")})`] : [])];
  const aviso =
    scope.role === "usuario"
      ? "Es solo lo tuyo. Para ver lo de otras personas, filtra por su nombre o su etiqueta."
      : !etiqueta
        ? `Es lo tuyo${porNombre.length ? ` y lo que lleva una etiqueta con tu nombre (${porNombre.join(" o ")})` : ""}. Si tu etiqueta es otra, filtra por ella.`
        : undefined;
  return { clause: `(${parts.join(" OR ")})`, ...(etiqueta ? { etiqueta } : {}), personas: scope.team.length, ...(aviso ? { aviso } : {}) };
}

/** Las palabras de un nombre buscado (hasta 4, de 2 letras o más). */
const nameWords = (who: string) => who.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 4);
/** El item es de esa persona: todas las palabras pedidas están en su nombre o su correo, en cualquier orden. */
const namesPerson = (r: { persona: string; correo?: string | null }, who: string) => {
  const have = `${plain(r.persona)} ${plain(r.correo ?? "").replace(/[@._-]+/g, " ")}`;
  return nameWords(who).every((w) => have.includes(plain(w)));
};

/** Etiquetas de líder que forma un nombre: nombre + cada apellido posible, en mayúsculas y sin tildes, como se escriben en Azure («Davis Díaz Mestra» → DAVIS DIAZ, DAVIS MESTRA). */
export function nameTags(displayName: string | undefined): string[] {
  const w = String(displayName ?? "").normalize("NFD").replace(/[\u0300-\u0302\u0304-\u036f]/g, "").normalize("NFC").trim().toUpperCase().split(/\s+/).filter((x) => /\p{L}/u.test(x));
  if (w.length < 2) return [];
  return [...new Set(w.slice(1).map((x) => `${w[0]} ${x}`))];
}

/**
 * Proyecto por defecto sin pedirlo ni tenerlo en el perfil: el más frecuente entre los items recientes que la persona tiene
 * asignados, creó o cambió; sin ninguno, el único de la organización. Si no se puede saber, dice cuáles hay.
 */
export async function defaultProject(az: AzureReader): Promise<string> {
  const ids = await az.wiqlIds("SELECT [System.Id] FROM WorkItems WHERE ([System.AssignedTo] = @Me OR [System.ChangedBy] = @Me OR [System.CreatedBy] = @Me) ORDER BY [System.ChangedDate] DESC", 50);
  const items = await az.workItemsBatch(ids, ["System.TeamProject"]);
  const order = new Map(ids.map((id, i) => [id, i]));
  const count = new Map<string, { n: number; first: number }>();
  for (const i of items) {
    const p = String(i.fields["System.TeamProject"] ?? "");
    if (!p) continue;
    const c = count.get(p) ?? { n: 0, first: order.get(i.id) ?? 0 };
    c.n++;
    c.first = Math.min(c.first, order.get(i.id) ?? 0);
    count.set(p, c);
  }
  const best = [...count.entries()].sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first)[0]?.[0];
  if (best) return best;
  const names = (await az.get<{ value: Array<{ name: string }> }>("/_apis/projects?$top=500&api-version=7.1", 1)).value.map((p) => p.name);
  if (names.length === 1) return names[0];
  throw new LinkyError(`No sé en qué proyecto buscar: no tienes items en Azure que lo digan. Indica el proyecto${names.length ? ` (${names.slice(0, 12).join(", ")}${names.length > 12 ? "…" : ""})` : ""}.`);
}

/** El sprint pedido (nombre o ruta) o, sin pedir uno, el de hoy. */
export async function resolveSprint(az: AzureReader, project: string, todayYmd: string, query?: string): Promise<{ sprint?: SprintInfo; all: SprintInfo[] }> {
  const all = await projectIterations(az, project);
  if (!query) return { sprint: sprintForDay(all, todayYmd), all };
  const found = all.filter((s) => matchesSprint(s, query) || plain(s.name).replace(/[\s_-]+/g, "") === plain(query).replace(/[\s_-]+/g, "")).sort((a, b) => b.start.localeCompare(a.start));
  if (!found[0]) {
    const near = all.filter((s) => s.finish >= utcYmdDaysAgo(60)).map((s) => s.name);
    throw new LinkyError(`${project} no tiene un sprint «${query}». Los de ahora: ${near.slice(-8).join(", ") || "ninguno con fechas"}.`);
  }
  return { sprint: found[0], all };
}

export type FindInput = {
  /** hu | task | todo (por defecto) o el nombre exacto de un tipo (Bug, Feature…). */
  tipo?: string;
  /** abiertos | planeado | en_curso | entregado | cerrado | todos, o el nombre exacto del estado. */
  estado?: string;
  /** yo, un correo o parte del nombre. Otra persona: solo líder (su equipo) y admin. */
  persona?: string;
  sprint?: string;
  etiqueta?: string;
  texto?: string;
  hu?: number;
  dias?: number;
  sin_asignar?: boolean;
  /** Lo de su equipo: lo suyo, lo que lleva su etiqueta y lo de quienes lo eligieron (ver teamFilter). */
  equipo?: boolean;
  /** Solo estos items, de cualquier tipo. */
  ids?: number[];
  limite?: number;
};

const PHASES: Record<string, Phase[]> = {
  abiertos: ["planeado", "en_curso", "entregado"],
  planeado: ["planeado"],
  en_curso: ["en_curso"],
  entregado: ["entregado"],
  cerrado: ["cerrado"],
  todos: ["planeado", "en_curso", "entregado", "cerrado"],
};

export async function findItems(input: FindInput & Access & { project?: string; scope: WriteScope | null; todayYmd: string }) {
  const az = createAzureReader(input);
  const me = await meOf(az);
  const limit = Math.min(Math.max(input.limite ?? 50, 1), 200);
  const t = plain(input.tipo ?? "");
  const ids = input.ids?.slice(0, 200).map(Number) ?? [];
  const type = !t || /^(todo|todos)$/.test(t) ? (ids.length ? "" : "[System.WorkItemType] IN ('User Story', 'Task')") : `[System.WorkItemType] = ${quote(/^(hu|historia)/.test(t) ? "User Story" : /^(task|tarea)/.test(t) ? "Task" : input.tipo!.trim())}`;
  const where = type ? [type] : [];
  const filtros: string[] = [];
  const avisos: string[] = [];
  const who = input.persona?.trim();
  const self = !who || /^(yo|me|mi|m[ií]o)$/i.test(who) || samePerson({ uniqueName: who }, me);
  if (input.sin_asignar) where.push("[System.AssignedTo] = ''");
  else if (who && self) where.push("[System.AssignedTo] = @Me");
  else if (who?.includes("@")) where.push(`[System.AssignedTo] = ${quote(who)}`);
  // Por nombre: Azure busca cada palabra («julian garcia» encuentra a «Julian David Gonzalez Garcia»), no los recientes.
  else if (who) for (const w of nameWords(who)) where.push(`[System.AssignedTo] CONTAINS ${quote(w)}`);
  if (who) filtros.push(`persona ${self ? "tú" : who}`);
  if (input.sin_asignar) filtros.push("sin asignar");
  let equipo: ReturnType<typeof teamFilter> | undefined;
  if (input.equipo) {
    equipo = teamFilter(input.scope, me);
    if (equipo.clause) where.push(equipo.clause);
    if (equipo.aviso) avisos.push(equipo.aviso);
    filtros.push(`tu equipo${equipo.etiqueta ? ` (etiqueta ${equipo.etiqueta})` : ""}`);
  }
  if (input.hu) where.push(`[System.Parent] = ${Number(input.hu)}`);
  if (ids.length) where.push(`[System.Id] IN (${ids.join(", ")})`);
  if (input.etiqueta) where.push(`[System.Tags] CONTAINS ${quote(input.etiqueta)}`);
  if (input.etiqueta) filtros.push(`etiqueta ${input.etiqueta}`);
  for (const w of (input.texto ?? "").split(/\s+/).filter(Boolean).slice(0, 6)) where.push(`[System.Title] CONTAINS ${quote(w)}`);
  if (input.texto) filtros.push(`título con «${input.texto}»`);
  let project = input.project;
  if (input.sprint) {
    // Sin proyecto pedido ni en el perfil: el de sus items más recientes.
    if (!project) {
      project = await defaultProject(az);
      avisos.push(`El sprint se buscó en ${project}, el proyecto de tus items más recientes; si es otro, indícalo.`);
    }
    const sprint = (await resolveSprint(az, project, input.todayYmd, /^(actual|este|current)$/i.test(input.sprint) ? undefined : input.sprint)).sprint;
    where.push(`[System.IterationPath] UNDER ${quote(sprint?.path ?? project)}`);
    filtros.push(sprint ? `sprint ${sprint.name} de ${project}` : `${project} (sin sprint en curso)`);
  }
  if (input.dias) where.push(`[System.ChangedDate] >= '${utcYmdDaysAgo(Math.min(Math.max(input.dias, 1), 730))}'`);
  if (project && !input.hu && !ids.length) where.push(`[System.TeamProject] = ${quote(project)}`);
  if (project && !input.sprint && !input.hu && !ids.length) filtros.push(`proyecto ${project}`);
  const run = async (extra: string[]) => az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE ${[...where, ...extra].join(" AND ") || "[System.Id] > 0"} ORDER BY [System.ChangedDate] DESC`, MAX);
  const found = await run([]);
  const wanted = PHASES[plain(input.estado ?? "").replace(/[\s-]+/g, "_")];
  if (input.estado) filtros.push(`estado ${input.estado}`);
  let rows = await rowsOf(az, found);
  rows = rows.filter((r) => (wanted ? wanted.includes(r.fase) : input.estado ? plain(r.estado) === plain(input.estado) || stateBaseName(r.estado) === plain(input.estado) : r.fase !== "removido"));
  if (who && !self && !who.includes("@")) rows = rows.filter((r) => namesPerson(r, who));
  // Los ids pedidos que no salen: se dice si existen (y no cumplen los filtros) o si el token no los puede leer.
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  let faltan: { otrosFiltros?: number[]; noVisibles?: number[] } | undefined;
  if (missing.length) {
    const exist = new Set(await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.Id] IN (${missing.join(", ")})`, 200));
    const otrosFiltros = missing.filter((id) => exist.has(id));
    const noVisibles = missing.filter((id) => !exist.has(id));
    faltan = { ...(otrosFiltros.length ? { otrosFiltros } : {}), ...(noVisibles.length ? { noVisibles } : {}) };
    const list = (xs: number[]) => xs.map((id) => `#${id}`).join(", ");
    const one = (xs: number[], si: string, no: string) => (xs.length === 1 ? si : no);
    if (otrosFiltros.length) avisos.push(`${list(otrosFiltros)} ${one(otrosFiltros, "existe pero no cumple", "existen pero no cumplen")} los filtros pedidos (${filtros.join(", ") || "tipo o estado"}): quita filtros para ${one(otrosFiltros, "verlo", "verlos")}.`);
    if (noVisibles.length) avisos.push(`${list(noVisibles)} no ${one(noVisibles, "aparece", "aparecen")} en ${az.organizationUrl}: no ${one(noVisibles, "existe", "existen")}, ${one(noVisibles, "está", "están")} en otra organización o tu token no ${one(noVisibles, "lo", "los")} puede leer.`);
  }
  return {
    total: rows.length,
    items: rows.slice(0, limit),
    recortado: rows.length > limit || found.length >= MAX,
    ...(project ? { proyecto: project } : {}),
    ...(equipo?.etiqueta ? { equipo: { etiqueta: equipo.etiqueta } } : {}),
    ...(faltan ? { faltan } : {}),
    ...(rows.length ? {} : { nota: `Nada coincide en lo que tu token puede leer con: ${filtros.join(", ") || "HU y Tasks no removidas"}.` }),
    ...(avisos.length ? { avisos } : {}),
  };
}

export type BoardHu = Row & { tasks: Row[]; ajena?: boolean };
export type Board = {
  /** La cuenta dueña del token. */
  yo: { nombre: string; correo: string | null };
  proyecto: string;
  sprint: SprintInfo | null;
  /** Todo el proyecto, sin acotar a un sprint: porque se pidió o porque hoy no hay uno en curso. */
  completo: boolean;
  /** Había más de lo que se puede mostrar: es lo cambiado más recientemente. */
  recortado?: boolean;
  sprints: Array<{ nombre: string; ruta: string; inicio: string; fin: string; actual: boolean }>;
  personas: Array<{ nombre: string; correo?: string; hu: number; tasks: number; abiertas: number; estimado: number; hechas: number }>;
  hus: BoardHu[];
  /** Tasks cuya HU no está en el sprint o no se puede ver. */
  sueltas: Row[];
  /** Con el filtro de equipo: la etiqueta que se usó. */
  equipo?: { etiqueta: string };
  /** Lo que conviene saber para leerlo bien (p. ej., tablero vacío y por qué). */
  avisos?: string[];
};

/** Lo que se planea: fuera quedan los items de pruebas, que tienen su propio módulo en Azure. */
const PLANNED = "[System.WorkItemType] NOT IN ('Test Case', 'Test Suite', 'Test Plan', 'Shared Steps', 'Shared Parameter')";
const isWhole = (sprint: string | undefined) => /^todos?$/i.test(sprint?.trim() ?? "");

/**
 * El tablero de un sprint: cada HU con sus Tasks, y la carga por persona, de lo que el token puede leer. Con sprint «todos», o
 * si el proyecto no tiene un sprint en curso, es el proyecto completo. `persona`, `etiqueta` y `equipo` son filtros.
 */
export async function sprintBoard(input: Access & { project: string; sprint?: string; persona?: string; etiqueta?: string; equipo?: boolean; scope: WriteScope | null; todayYmd: string }): Promise<Board> {
  const az = createAzureReader(input);
  const whole = isWhole(input.sprint);
  const [found, me] = await Promise.all([resolveSprint(az, input.project, input.todayYmd, whole ? undefined : input.sprint), meOf(az)]);
  const sprint = whole ? undefined : found.sprint;
  const all = found.all;
  const from = utcYmdDaysAgo(120);
  const sprints = all
    .filter((s) => s.finish >= from || s === sprint)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((s) => ({ nombre: s.name, ruta: s.path, inicio: s.start, fin: s.finish, actual: s.start <= input.todayYmd && input.todayYmd <= s.finish }));
  const empty: Board = { yo: { nombre: me.displayName ?? "", correo: me.uniqueName ?? null }, proyecto: input.project, sprint: sprint ?? null, completo: !sprint, sprints, personas: [], hus: [], sueltas: [] };
  const team = input.equipo ? teamFilter(input.scope, me) : undefined;
  const clause = [team?.clause, input.etiqueta ? `[System.Tags] CONTAINS ${quote(input.etiqueta)}` : ""].filter(Boolean).join(" AND ");
  const what = sprint ? `[System.WorkItemType] IN ('User Story', 'Task') AND [System.IterationPath] = ${quote(sprint.path)}` : `[System.TeamProject] = ${quote(input.project)} AND ${PLANNED}`;
  let ids = await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE ${what}${clause ? ` AND ${clause}` : ""} ORDER BY ${sprint ? "[System.Id]" : "[System.ChangedDate] DESC"}`, MAX);
  const cut = ids.length >= MAX;
  // En un proyecto enorme entra lo más reciente y, siempre, lo de quien mira.
  if (cut) ids = [...new Set([...(await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE ${what} AND [System.AssignedTo] = @Me ORDER BY [System.ChangedDate] DESC`, MAX)), ...ids])];
  let rows = (await rowsOf(az, ids)).filter((r) => r.fase !== "removido");
  if (input.persona) rows = rows.filter((r) => namesPerson(r, input.persona!) || plain(r.correo ?? "") === plain(input.persona!));
  const hus = new Map<number, BoardHu>(rows.filter((r) => isHu(r.tipo)).map((r) => [r.id, { ...r, tasks: [] }]));
  const tasks = rows.filter((r) => !isHu(r.tipo));
  // Las HU de las Tasks visibles, aunque sean de otra persona: dan contexto (solo su encabezado).
  const missing = [...new Set(tasks.map((x) => x.hu).filter((x): x is number => Boolean(x) && !hus.has(x!)))];
  for (const r of await rowsOf(az, missing)) hus.set(r.id, { ...r, tasks: [], ajena: true });
  const sueltas: Row[] = [];
  for (const x of tasks) (x.hu && hus.get(x.hu) ? hus.get(x.hu)!.tasks : sueltas).push(x);
  const people = new Map<string, Board["personas"][number]>();
  for (const r of rows) {
    const p = people.get(r.correo ?? r.persona) ?? { nombre: r.persona, ...(r.correo ? { correo: r.correo } : {}), hu: 0, tasks: 0, abiertas: 0, estimado: 0, hechas: 0 };
    people.set(r.correo ?? r.persona, p);
    if (isHu(r.tipo)) p.hu++;
    else {
      p.tasks++;
      p.estimado = Number((p.estimado + (r.estimado ?? 0)).toFixed(2));
      p.hechas = Number((p.hechas + (r.hechas ?? 0)).toFixed(2));
      if (r.fase === "planeado" || r.fase === "en_curso") p.abiertas++;
    }
  }
  const avisos = [
    ...(team?.aviso ? [team.aviso] : []),
    ...(rows.length ? [] : [`Nada en ${sprint ? sprint.name : "el proyecto"} de ${input.project} con lo pedido${input.persona ? ` (persona ${input.persona})` : ""}${input.etiqueta ? ` (etiqueta ${input.etiqueta})` : ""}${team ? " (tu equipo)" : ""}, en lo que tu token puede leer.`]),
  ];
  return { ...empty, ...(cut ? { recortado: true } : {}), ...(team?.etiqueta ? { equipo: { etiqueta: team.etiqueta } } : {}), ...(avisos.length ? { avisos } : {}), personas: [...people.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)), hus: [...hus.values()].sort((a, b) => a.persona.localeCompare(b.persona) || a.id - b.id), sueltas };
}

export type ProjectRow = { proyecto: string; /** A nombre de la persona. */ abiertas: number; atrasadas: number; total: number };

/** Los proyectos que el token ve en una organización, con lo que la persona tiene en cada uno y lo que le falta entregar. */
export async function orgProjects(input: Access & { todayYmd: string }): Promise<{ proyectos: ProjectRow[]; pendientes: Row[] }> {
  const az = createAzureReader(input);
  const [list, ids] = await Promise.all([
    az.get<{ value: Array<{ name: string }> }>("/_apis/projects?$top=500&stateFilter=wellFormed&api-version=7.1"),
    az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND ${PLANNED} ORDER BY [System.ChangedDate] DESC`, MAX),
  ]);
  const mine = (await rowsOf(az, ids)).filter((r) => r.fase !== "removido");
  const pendientes = mine.filter((r) => r.fase === "planeado" || r.fase === "en_curso").sort((a, b) => (a.entrega ?? "9999").localeCompare(b.entrega ?? "9999") || a.id - b.id);
  const proyectos = [...new Set([...list.value.map((p) => p.name), ...mine.map((r) => r.proyecto)])].map((proyecto) => {
    const open = pendientes.filter((r) => r.proyecto === proyecto);
    return { proyecto, abiertas: open.length, atrasadas: open.filter((r) => r.entrega && r.entrega < input.todayYmd).length, total: mine.filter((r) => r.proyecto === proyecto).length };
  });
  return { proyectos: proyectos.sort((a, b) => b.abiertas - a.abiertas || b.total - a.total || a.proyecto.localeCompare(b.proyecto)), pendientes };
}

/** HTML de Azure → texto legible. */
export function htmlText(v: unknown, max = 4000): string {
  const s = String(v ?? "")
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const SKIP = /^(System\.(Id|Rev|Title|State|WorkItemType|AssignedTo|IterationPath|TeamProject|Tags|Parent|AreaId|IterationId|NodeName|AreaLevel\d|IterationLevel\d|AuthorizedDate|AuthorizedAs|RevisedDate|PersonId|Watermark|BoardColumn|BoardColumnDone|BoardLane|CommentCount|Reason|ChangedBy|ChangedDate|CreatedBy|CreatedDate)|WEF_|Custom\.definition_|Microsoft\.VSTS\.Common\.(StateChangeDate|Activated|Resolved|Closed))/;

/** Detalle de un item: todo lo lleno, su HU, sus Tasks, comentarios, y los PR y commits enlazados. */
export async function itemDetail(input: Access & { id: number; scope?: WriteScope | null }) {
  const az = createAzureReader(input);
  const item = await az.get<{ id: number; fields: Record<string, unknown>; relations?: Array<{ rel: string; url: string; attributes?: { name?: string } }> }>(`/_apis/wit/workitems/${input.id}?$expand=relations&api-version=7.1`);
  const [row] = await rowsOf(az, [input.id]);
  if (!row) throw new LinkyError(`#${input.id} no existe o tu token no lo puede ver.`);
  const kids = (item.relations ?? []).filter((r) => r.rel === "System.LinkTypes.Hierarchy-Forward").map((r) => Number(r.url.split("/").pop()));
  const children = kids.length ? await rowsOf(az, kids) : [];
  const meta = await az
    .get<{ value: Array<{ referenceName: string; name: string }> }>(`/${encodeURIComponent(row.proyecto)}/_apis/wit/workitemtypes/${encodeURIComponent(row.tipo)}/fields?api-version=7.1`)
    .catch(() => ({ value: [] }));
  const names = new Map(meta.value.map((f) => [f.referenceName, f.name]));
  const campos = Object.entries(item.fields)
    .filter(([ref, v]) => !SKIP.test(ref) && v !== null && v !== "" && v !== false)
    .map(([ref, v]) => ({ campo: names.get(ref) ?? ref, referencia: ref, valor: typeof v === "object" ? (assigneeOf(v)?.displayName ?? JSON.stringify(v)) : htmlText(v) }));
  const [comentarios, codigo] = await Promise.all([
    az
      .get<{ comments: Array<{ text?: string; createdBy?: { displayName?: string }; createdDate?: string }> }>(`/${encodeURIComponent(row.proyecto)}/_apis/wit/workItems/${input.id}/comments?$top=20&api-version=7.1-preview.4`)
      .then((r) => r.comments.map((c) => ({ de: c.createdBy?.displayName ?? "", dia: c.createdDate?.slice(0, 10) ?? "", texto: htmlText(c.text, 1000) })))
      .catch(() => []),
    linkedCode(az, item.relations ?? []),
  ]);
  return {
    ...row,
    creadaPor: assigneeOf(item.fields["System.CreatedBy"])?.displayName ?? "",
    campos,
    tasks: children,
    comentarios,
    ...codigo,
    adjuntos: (item.relations ?? []).filter((r) => r.rel === "AttachedFile").map((r) => r.attributes?.name ?? "adjunto"),
    enlaces: (item.relations ?? []).filter((r) => r.rel === "Hyperlink").map((r) => r.url),
  };
}

/** PR y commits enlazados al item (relaciones «ArtifactLink» de Azure Repos). */
async function linkedCode(az: AzureReader, relations: Array<{ rel: string; url: string }>) {
  const prs: Array<{ project: string; repo: string; id: string }> = [];
  const commits: Array<{ sha: string; url: string }> = [];
  for (const r of relations) {
    const m = /^vstfs:\/\/\/Git\/(PullRequestId|Commit)\/(.+)$/i.exec(r.url);
    if (!m) continue;
    const [project, repo, id] = decodeURIComponent(m[2]).split("/");
    if (!id) continue;
    if (/commit/i.test(m[1])) commits.push({ sha: id.slice(0, 8), url: `${az.organizationUrl}/${project}/_git/${repo}/commit/${id}` });
    else prs.push({ project, repo, id });
  }
  return {
    prs: await mapLimited(prs.slice(0, 20), async (p) => {
      const url = `${az.organizationUrl}/${p.project}/_git/${p.repo}/pullrequest/${p.id}`;
      const d = await az.get<{ title: string; status: string; createdBy?: { displayName?: string } }>(`/_apis/git/pullrequests/${p.id}?api-version=7.1`).catch(() => null);
      return { id: Number(p.id), titulo: d?.title ?? "", estado: d?.status ?? "", de: d?.createdBy?.displayName ?? "", url };
    }),
    commits: commits.slice(0, 50),
  };
}

export type CodeInput = Access & {
  projects: string[];
  /** Vacío: la persona. Otra: su correo o su nombre (lo que el token pueda leer). */
  persona?: string;
  dias: number;
  /** abiertos (por defecto) | todos. */
  estado?: string;
  /** Solo este repo (nombre): además, sus ramas, la principal y en cuáles subió cambios la persona. */
  repo?: string;
  scope?: WriteScope | null;
};

type RepoApi = { id: string; name: string; isDisabled?: boolean; defaultBranch?: string; project?: { name: string } };
const branchName = (ref?: string) => (ref ?? "").replace(/^refs\/heads\//, "");

/** El repo nombrado entre los de un proyecto: igual (sin mayúsculas) o, si no, el único que lo contiene. */
export function pickRepo<T extends { name: string }>(repos: T[], wanted: string): T[] {
  const w = wanted.trim().toLowerCase().replace(/^.*\/_git\//, "").replace(/\.git$/, "").split("/").pop()!;
  const same = repos.filter((r) => r.name.toLowerCase() === w);
  if (same.length) return same;
  return repos.filter((r) => r.name.toLowerCase().includes(w));
}

/** El proyecto nombrado entre los de la organización: igual, o el único que empieza o contiene lo pedido («004», «sgdea»). */
export async function resolveProjectName(input: Access, wanted: string): Promise<string> {
  const w = wanted.trim().toLowerCase();
  let names: string[];
  try {
    names = (await createAzureReader(input).get<{ value: Array<{ name: string }> }>("/_apis/projects?$top=500&api-version=7.1", 1)).value.map((p) => p.name);
  } catch {
    return wanted; // sin la lista, se usa tal cual y Azure dirá si no existe
  }
  const exact = names.find((n) => n.toLowerCase() === w);
  if (exact) return exact;
  const starts = names.filter((n) => n.toLowerCase().startsWith(w));
  if (starts.length === 1) return starts[0];
  const has = names.filter((n) => n.toLowerCase().includes(w));
  if (has.length === 1) return has[0];
  if (has.length > 1) throw new LinkyError(`«${wanted}» coincide con varios proyectos: ${has.slice(0, 8).join(", ")}. Usa el nombre completo.`);
  throw new LinkyError(`No hay un proyecto «${wanted}» en ${input.organizationUrl}. Proyectos: ${names.slice(0, 12).join(", ")}${names.length > 12 ? "…" : ""}.`);
}

/** Proyectos donde está un repo con ese nombre (buscado en toda la organización). */
export async function projectsOfRepo(input: Access, wanted: string): Promise<string[]> {
  const all = (await createAzureReader(input).get<{ value: RepoApi[] }>("/_apis/git/repositories?api-version=7.1")).value.filter((r) => !r.isDisabled);
  const found = pickRepo(all, wanted);
  if (!found.length) throw new LinkyError(`No encontré el repo «${wanted}» en ${input.organizationUrl}.`);
  return [...new Set(found.map((r) => r.project?.name ?? ""))].filter(Boolean);
}

type PrApi = { pullRequestId: number; title: string; status: string; isDraft?: boolean; creationDate: string; closedDate?: string; sourceRefName: string; targetRefName: string; repository: { id: string; name: string }; createdBy?: { displayName?: string }; reviewers?: Array<{ displayName?: string; vote: number }> };
const VOTE: Record<string, string> = { "10": "aprobó", "5": "aprobó con sugerencias", "0": "sin votar", "-5": "espera cambios", "-10": "rechazó" };

/** PR de una persona (los que creó y los que le toca revisar) y sus commits, en los proyectos indicados. */
export async function personCode(input: CodeInput) {
  const az = createAzureReader(input);
  const me = await meOf(az);
  let who: Identity = me;
  const asked = input.persona?.trim();
  if (asked && !/^(yo|me)$/i.test(asked) && !samePerson({ uniqueName: asked }, me)) {
    who = await identityOf(az, asked);
  }
  const from = new Date(Date.now() - input.dias * 86_400_000).toISOString();
  const status = plain(input.estado ?? "").startsWith("todo") ? "all" : "active";
  const perProject = await mapLimited(input.projects, async (project) => {
    const p = encodeURIComponent(project);
    const list = (by: "creatorId" | "reviewerId") =>
      az.get<{ value: PrApi[] }>(`/${p}/_apis/git/pullrequests?searchCriteria.${by}=${who.id}&searchCriteria.status=${status}&$top=100&api-version=7.1`).then((r) => r.value, () => [] as PrApi[]);
    const [allMine, allReview, allRepos] = await Promise.all([
      list("creatorId"),
      list("reviewerId"),
      az.get<{ value: RepoApi[] }>(`/${p}/_apis/git/repositories?api-version=7.1`).then((r) => r.value.filter((x) => !x.isDisabled), () => [] as RepoApi[]),
    ]);
    const repos = input.repo ? pickRepo(allRepos, input.repo) : allRepos;
    const inRepo = (x: PrApi) => repos.some((r) => r.id === x.repository.id || r.name === x.repository.name);
    const mine = input.repo ? allMine.filter(inRepo) : allMine;
    const review = input.repo ? allReview.filter(inRepo) : allReview;
    const pr = (x: PrApi) => ({
      id: x.pullRequestId,
      titulo: x.title,
      estado: x.isDraft ? "borrador" : x.status === "active" ? "abierto" : x.status === "completed" ? "completado" : "abandonado",
      repo: x.repository.name,
      proyecto: project,
      ramas: `${x.sourceRefName.replace("refs/heads/", "")} → ${x.targetRefName.replace("refs/heads/", "")}`,
      de: x.createdBy?.displayName ?? "",
      creado: x.creationDate.slice(0, 10),
      revisores: (x.reviewers ?? []).map((r) => `${r.displayName ?? ""}: ${VOTE[String(r.vote)] ?? "sin votar"}`),
      url: `${az.organizationUrl}/${p}/_git/${encodeURIComponent(x.repository.name)}/pullrequest/${x.pullRequestId}`,
    });
    const recent = (x: PrApi) => status === "active" || (x.closedDate ?? x.creationDate) >= from;
    const commits = who.uniqueName
      ? (
          await mapLimited(repos, (r) =>
            az
              .get<{ value: Array<{ commitId: string; comment: string; author: { date: string } }> }>(`/${p}/_apis/git/repositories/${r.id}/commits?searchCriteria.author=${encodeURIComponent(who.uniqueName!)}&searchCriteria.fromDate=${from}&searchCriteria.$top=50&api-version=7.1`, 1)
              .then((c) => c.value.map((x) => ({ sha: x.commitId.slice(0, 8), mensaje: x.comment.split("\n")[0], dia: x.author.date.slice(0, 10), repo: r.name, url: `${az.organizationUrl}/${p}/_git/${encodeURIComponent(r.name)}/commit/${x.commitId}` })), () => []),
          )
        ).flat()
      : [];
    // Con un repo pedido: sus ramas, la principal y en cuáles subió cambios la persona (por sus pushes del periodo).
    const ramas = input.repo
      ? await mapLimited(repos, async (r) => {
          const pushes = await az
            .get<{ value: Array<{ date: string; refUpdates?: Array<{ name: string }> }> }>(`/${p}/_apis/git/repositories/${r.id}/pushes?searchCriteria.pusherId=${who.id}&searchCriteria.fromDate=${from}&searchCriteria.includeRefUpdates=true&$top=200&api-version=7.1`, 1)
            .then((x) => x.value, () => []);
          const byBranch = new Map<string, { rama: string; pushes: number; ultimo: string }>();
          for (const push of pushes)
            for (const u of push.refUpdates ?? []) {
              if (!u.name.startsWith("refs/heads/")) continue;
              const b = byBranch.get(u.name) ?? { rama: branchName(u.name), pushes: 0, ultimo: "" };
              b.pushes++;
              if (push.date > b.ultimo) b.ultimo = push.date.slice(0, 10);
              byBranch.set(u.name, b);
            }
          const targets = [...new Set(allMine.filter((x) => x.repository.id === r.id).map((x) => branchName(x.targetRefName)))];
          return { repo: r.name, proyecto: project, ramaPrincipal: branchName(r.defaultBranch), ramasDondeSubio: [...byBranch.values()].sort((a, b) => b.ultimo.localeCompare(a.ultimo)), destinosDeSusPr: targets };
        })
      : [];
    return { creados: mine.filter(recent).map(pr), porRevisar: review.filter((x) => x.status === "active").map(pr), commits, ramas };
  });
  const ramas = perProject.flatMap((x) => x.ramas);
  if (input.repo && !ramas.length) throw new LinkyError(`No encontré el repo «${input.repo}» en ${input.projects.join(", ")}.`);
  return {
    persona: who.displayName ?? who.uniqueName ?? "",
    ...(input.repo ? { repos: ramas, nota: "ramaPrincipal es la rama por defecto del repo; destinosDeSusPr, a dónde integró sus cambios. La de despliegue suele ser una de esas: dilo así si no hay más datos." } : {}),
    creados: perProject.flatMap((x) => x.creados),
    porRevisar: perProject.flatMap((x) => x.porRevisar),
    commits: perProject.flatMap((x) => x.commits).sort((a, b) => b.dia.localeCompare(a.dia)).slice(0, 100),
  };
}

/** Una persona de la organización por su correo o su nombre completo. */
export async function identityOf(az: AzureReader, query: string): Promise<Identity> {
  const u = new URL(az.organizationUrl);
  const base = u.hostname === "dev.azure.com" ? `https://vssps.dev.azure.com${u.pathname.replace(/\/$/, "")}` : `https://${u.hostname.split(".")[0]}.vssps.visualstudio.com`;
  const r = await az.get<{ value?: Array<{ id: string; providerDisplayName?: string; customDisplayName?: string; properties?: { Mail?: { $value?: string }; Account?: { $value?: string } } }> }>(
    `${base}/_apis/identities?searchFilter=General&filterValue=${encodeURIComponent(query.trim())}&queryMembership=None&api-version=7.1`,
    1,
  );
  const found = (r.value ?? []).filter((x) => x.properties?.Mail?.$value || x.properties?.Account?.$value);
  if (found.length !== 1) throw new LinkyError(found.length ? `«${query}» coincide con ${found.length} personas en Azure: usa su correo.` : `No encontré a «${query}» en Azure: usa su correo tal como está en la organización.`);
  const p = found[0].properties!;
  return { id: found[0].id, uniqueName: p.Account?.$value?.includes("@") ? p.Account.$value : p.Mail?.$value, displayName: found[0].customDisplayName || found[0].providerDisplayName };
}
