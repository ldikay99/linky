/**
 * Gestión completa de Azure con una sola aprobación: crear, clonar, cambiar, asignar, mover y cerrar HU y Tasks, y crear,
 * cambiar o borrar sprints. La persona describe todo lo que quiere en una lista de acciones; el preview las convierte en
 * pasos exactos (qué queda en cada campo) y `manageApply.ts` escribe solo eso.
 *
 * Qué puede cada rol (scope.ts): usuario, lo suyo (sus Tasks y refinar sus HU); líder, además lo de su equipo, crear y
 * clonar HU, cerrar y los sprints; admin y owner, todo. Se revisa aquí (para decirlo en el preview) y otra vez en el
 * cliente de Azure al escribir.
 */
import { isYmd, shiftYmd } from "../planning/dates.js";
import { sha256Hex } from "../security/hash.js";
import { errorLine } from "../security/redact.js";
import type { LinkyProfile, ProcessMeta } from "../types.js";
import { areaCecoFromProject, checkHuTitle, parseHuTitle } from "./ceco.js";
import { childWorkItemIds, createHttpAzureClient, type WorkItem } from "./client.js";
import { identityOf, isHu, meOf, phaseOf, type Phase } from "./explore.js";
import { pickWritableFields } from "./fields.js";
import { buildHuTitle, cecoCode, consecutiveFor, conventionOf, huName, leaderTagFor, leaderTagsOf, matchFeature, serviceCodeOf, serviceTagsOf, topicKey, usualFeature, withHuLeaderTag, type FeatureRef, type HuRef } from "./huArea.js";
import { createAzureReader, mapLimited, type AzureCredentials, type AzureReader, type WorkItemFields } from "./http.js";
import { assigneeOf, canClose, canCreateHu, outOfScope, samePerson, teamTagOf, writeProblem, type Identity, type WriteScope } from "./scope.js";
import { DELIVERY_DATE_REF, fieldYmd, isBusinessDay, START_DATE_REF, startDateAt, TARGET_DATE_REF, targetDateAt } from "./targetDate.js";
import { deliveryField } from "./taskRules.js";
import { checkTexts, coerce, mostCommon, plainText, resolveTaskState, textToHtml } from "./tasks.js";

export const ACTIONS = ["crear_hu", "crear_task", "clonar", "cambiar", "mover_pendientes", "crear_sprint", "cambiar_sprint", "borrar_sprint"] as const;

export type NewTask = { titulo: string; descripcion?: string; persona?: string; dia?: string; estimado?: number; campos?: Record<string, unknown> };
export type Action = {
  accion: (typeof ACTIONS)[number];
  /** Items a cambiar o clonar. */
  ids?: number[];
  titulo?: string;
  descripcion?: string;
  /** yo, correo o nombre completo; "nadie" deja sin asignar. */
  persona?: string;
  /** Otras formas de encontrar a esa persona en Azure (correo, nombre), en orden, por si `persona` no aparece. */
  persona_alternativas?: string[];
  /**
   * Al crear o clonar para alguien que puede no estar en Azure: si ninguna forma aparece (o no es de tu equipo), «nadie» lo
   * deja sin asignar y «yo» te lo asigna, con un aviso, en vez de bloquear. Sin esto, no encontrarla bloquea.
   */
  si_no_esta?: "nadie" | "yo";
  /** planeado | en_curso | entregado | cerrado, o el nombre exacto del estado. */
  estado?: string;
  /** Nombre, "actual" o "siguiente". */
  sprint?: string;
  /** HU bajo la que va la Task. */
  hu?: number;
  /** Feature bajo la que va una HU nueva. */
  feature?: number;
  /**
   * Formato del área (huArea.ts). CECO de la HU («421» o «421 - PROYECTO BALÚ»): con él, `titulo` es el tema y el título se
   * arma como las HU del proyecto, con su consecutivo, la Feature del servicio y la etiqueta del líder.
   */
  ceco?: string;
  /** Servicio: nombre o parte del nombre de su Feature, o su id. Sin él, la Feature donde la persona suele tener sus HU. */
  servicio?: string;
  /** Código de servicio del título (dos letras) si la Feature aún no tiene HU que lo digan. */
  tipo?: string;
  /** Consecutivo del título, si la persona lo fija; sin él, se propone. */
  consecutivo?: number;
  etiquetas?: string[];
  quitar_etiquetas?: string[];
  /** Otros campos por su nombre visible o su referencia. */
  campos?: Record<string, unknown>;
  comentario?: string;
  /** Con las Tasks: al clonar una HU las copia; al mover una HU de sprint, pasa las pendientes; al cerrarla, las cierra. */
  con_tasks?: boolean;
  tasks?: NewTask[];
  /** Día de la Task: inicio y entrega planeada. */
  dia?: string;
  estimado?: number;
  /** Horas completadas (total). */
  hechas?: number;
  /** Item de referencia para los campos del equipo al crear. */
  como?: number;
  nombre?: string;
  inicio?: string;
  fin?: string;
  /** Carpeta de iteraciones donde va el sprint (por defecto, la del sprint más reciente). */
  dentro_de?: string;
  desde?: string;
  hacia?: string;
};

export type SprintStep = { kind: "sprint_create" | "sprint_update" | "sprint_delete"; project: string; path: string; name?: string; start?: string; finish?: string; reclassify?: number; teams?: string[]; resumen: string };
export type CreateStep = { kind: "create"; project: string; type: string; fields: Record<string, unknown>; parentId?: number; parentStep?: number; resumen: string };
export type UpdateStep = { kind: "update"; id: number; project: string; rev: number; fields: Record<string, unknown>; parentId?: number; dropRelation?: number; resumen: string };
export type Step = SprintStep | CreateStep | UpdateStep;

export type ManagePreview = {
  version: 1;
  kind: "manage";
  organizationUrl: string;
  steps: Step[];
  mostrarAlUsuario: string[];
  avisos: string[];
  blockers: string[];
  /** A quién no se encontró en Azure (con `si_no_esta`): lo nuevo quedó sin asignar o a quien tiene la credencial. */
  sinPersona?: string[];
  createdAt: string;
  snapshotHash: string;
};

const MAX_STEPS = 150;
export const REF = {
  title: "System.Title",
  desc: "System.Description",
  state: "System.State",
  type: "System.WorkItemType",
  project: "System.TeamProject",
  parent: "System.Parent",
  tags: "System.Tags",
  assigned: "System.AssignedTo",
  iteration: "System.IterationPath",
  area: "System.AreaPath",
  history: "System.History",
  estimate: "Microsoft.VSTS.Scheduling.OriginalEstimate",
  completed: "Microsoft.VSTS.Scheduling.CompletedWork",
} as const;
/** Campos con su propia opción: no se aceptan dentro de `campos` para que no se salten sus reglas. */
const OWN_OPTION: string[] = [REF.state, REF.assigned, REF.iteration, REF.tags, REF.title, REF.desc, REF.parent, REF.history];
/** Lo que no se copia al clonar: lo pone Azure o pertenece al avance del original. */
const NOT_CLONED =
  /^(System\.(Id|Rev|State|Reason|WorkItemType|TeamProject|Parent|AreaId|IterationId|NodeName|AreaLevel\d|IterationLevel\d|\w+Date|\w+By|AuthorizedAs|PersonId|Watermark|BoardColumn\w*|BoardLane|CommentCount|History|\w+Count)|WEF_.*|Microsoft\.VSTS\.Common\.(StateChangeDate|Activated\w+|Resolved\w+|Closed\w+|StackRank|BacklogPriority)|Microsoft\.VSTS\.Scheduling\.(CompletedWork|RemainingWork|FinishDate))$/;

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
const compact = (s: string) => plain(s).replace(/[\s_-]+/g, "");
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const last = (p: unknown) => String(p ?? "").split("\\").pop() ?? "";
const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);
const splitTags = (v: unknown) => String(v ?? "").split(";").map((t) => t.trim()).filter(Boolean);
const pending = (f: Phase) => f === "planeado" || f === "en_curso";
const asHtml = (s: string) => (/<\w+[^>]*>/.test(s) ? s : textToHtml(s));
const str = (v: unknown) => String(v ?? "");

/** Texto corto que se repite en items de temas distintos (una marca del equipo, no el contenido de uno de ellos). */
export function placeholderOf(refs: WorkItem[], ref: string): { value: unknown; n: number } | undefined {
  const by = new Map<string, { value: unknown; n: number; topics: Set<string> }>();
  for (const r of refs) {
    const v = r.fields[ref];
    if (v === undefined || v === null || v === "" || plainText(v).length > 40) continue;
    const k = JSON.stringify(v);
    const e = by.get(k) ?? { value: v, n: 0, topics: new Set<string>() };
    e.n++;
    e.topics.add(topicKey(parseHuTitle(str(r.fields[REF.title]))?.resto ?? str(r.fields[REF.title])));
    by.set(k, e);
  }
  const best = [...by.values()].filter((e) => e.topics.size >= 2).sort((a, b) => b.n - a.n)[0];
  return best && { value: best.value, n: best.n };
}

export function hashManage(p: ManagePreview): string {
  const { snapshotHash: _omit, ...rest } = p;
  return sha256Hex(JSON.stringify(rest));
}

// ---------- sprints ----------

type Node = { id: number; name: string; attributes?: { startDate?: string; finishDate?: string }; children?: Node[] };
/** `path` como en los work items: Proyecto\Carpeta\Sprint. Sin `parent`: la raíz del proyecto. */
export type Iteration = { id: number; name: string; path: string; parent?: string; parentId?: number; start?: string; finish?: string };

export async function iterationTree(az: AzureReader, project: string): Promise<Iteration[]> {
  const root = await az.get<Node>(`/${encodeURIComponent(project)}/_apis/wit/classificationnodes/iterations?$depth=8&api-version=7.1`);
  const out: Iteration[] = [];
  const walk = (n: Node, path: string, parent?: Iteration) => {
    const it: Iteration = { id: n.id, name: n.name, path, parent: parent?.path, parentId: parent?.id, start: n.attributes?.startDate?.slice(0, 10), finish: n.attributes?.finishDate?.slice(0, 10) };
    out.push(it);
    for (const c of n.children ?? []) walk(c, `${path}\\${c.name}`, it);
  };
  walk(root, root.name || project);
  return out;
}

function businessDays(start: string, finish: string, extra: string[]): string[] {
  const out: string[] = [];
  for (let d = start; d <= finish; d = shiftYmd(d, 1)) if (isBusinessDay(d, extra)) out.push(d);
  return out;
}

/** El mismo día hábil (primero, segundo…) en el sprint de destino; si el sprint ya va corriendo, nunca antes de hoy. */
export function sameDayIn(ymd: string | undefined, from: Iteration | undefined, to: Iteration | undefined, todayYmd: string, extra: string[] = []): string | undefined {
  if (!to?.start || !to.finish) return undefined;
  const all = businessDays(to.start, to.finish, extra);
  if (!all.length) return undefined;
  const i = ymd && from?.start && from.finish ? businessDays(from.start, from.finish, extra).filter((d) => d < ymd).length : 0;
  const day = all[Math.min(i, all.length - 1)];
  return day < todayYmd ? (all.find((d) => d >= todayYmd) ?? day) : day;
}

/** Equipos del proyecto que ya usan el sprint anterior: el nuevo se agrega a los mismos tableros. */
async function teamsUsing(az: AzureReader, project: string, sibling: string | undefined): Promise<string[]> {
  const p = encodeURIComponent(project);
  const teams = await az.get<{ value: Array<{ name: string }> }>(`/_apis/projects/${p}/teams?api-version=7.1`).then((r) => r.value.map((t) => t.name), () => [] as string[]);
  if (!sibling) return teams.slice(0, 1);
  const used = await mapLimited(teams, (t) =>
    az.get<{ value: Array<{ path: string }> }>(`/${p}/${encodeURIComponent(t)}/_apis/work/teamsettings/iterations?api-version=7.1`).then((r) => r.value.some((i) => i.path === sibling), () => false),
  );
  return teams.filter((_, i) => used[i]);
}

/** Un título que termina con el número de su sprint («… - S21») pasa al del sprint de la copia. */
function titleFor(title: string, from: string, to: string | undefined): string {
  const [a, b] = [/(\d+)$/.exec(from)?.[1], /(\d+)$/.exec(to ?? "")?.[1]];
  return a && b ? title.replace(new RegExp(`\\b(S|Sprint[ _-]?)${a}$`, "i"), `$1${b}`) : title;
}

/** El siguiente día entre semana después del fin de un sprint. */
function nextWeekday(ymd: string): string {
  let d = shiftYmd(ymd, 1);
  while ([0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = shiftYmd(d, 1);
  return d;
}
const spanDays = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

// ---------- preview ----------

export type ManageContext = {
  organizationUrl: string;
  auth: AzureCredentials;
  fetchImpl?: typeof fetch;
  project?: string;
  scope: WriteScope | null;
  profile?: LinkyProfile | null;
  todayYmd: string;
  extraHolidays?: string[];
};

/** Lo que impide una acción, dicho para la persona. */
class Blocked extends Error {}

type Pending = { step: UpdateStep; item: WorkItem; tags: string[]; notas: string[] };

export async function previewManage(actions: Action[], ctx: ManageContext): Promise<ManagePreview> {
  const az = createAzureReader(ctx);
  const me = await meOf(az);
  const { scope, todayYmd } = ctx;
  const extra = ctx.extraHolidays ?? [];
  const avisos: string[] = [];
  const blockers: string[] = [];
  const steps: Step[] = [];
  const updates = new Map<number, Pending>();
  const sinHoras = new Set<number>();
  const sinEntrega = new Set<number>();

  // Cada dato de Azure se lee una vez aunque varias acciones lo pidan.
  const once = <K, V>(load: (k: K) => Promise<V>) => {
    const known = new Map<K, Promise<V>>();
    return (k: K) => {
      const p = known.get(k) ?? load(k);
      known.set(k, p);
      return p;
    };
  };
  const tree = once((p: string) => iterationTree(az, p));
  const metaOf = once((key: string) => {
    const [p, type] = key.split("\n");
    return createHttpAzureClient({ organizationUrl: ctx.organizationUrl, project: p, ...ctx.auth }, ctx.fetchImpl).getProcessMeta(type);
  });
  const meta = (p: string, type: string) => metaOf(`${p}\n${type}`);
  const read = once(async (id: number) => {
    if (!Number.isInteger(id) || id <= 0) throw new Blocked(`«${String(id)}» no es un id de Azure.`);
    try {
      return await az.get<WorkItem>(`/_apis/wit/workitems/${id}?$expand=relations&api-version=7.1`);
    } catch (e) {
      throw new Blocked(`#${id}: no se pudo leer en Azure (${errorLine(e)}).`);
    }
  });
  const readAll = async (ids: number[]) => (await mapLimited(ids, (i) => read(i).catch(() => null))).filter((x): x is WorkItem => Boolean(x));
  const names = new Map<string, string>();
  const sinPersona: string[] = [];
  const lookUp = once(async (q: string) => {
    try {
      const who = await identityOf(az, q);
      if (who.uniqueName && who.displayName) names.set(plain(who.uniqueName), who.displayName);
      return who;
    } catch (e) {
      throw new Blocked(errorLine(e));
    }
  });
  const person = (raw: string): Promise<Identity> => {
    const q = raw.trim().replace(/^@/, "");
    const self = /^(yo|me|mi|m[ií]o|m[ií]a)$/i.test(q) || samePerson({ uniqueName: q }, me) || samePerson({ displayName: q }, me);
    return self ? Promise.resolve(me) : lookUp(q);
  };
  const nameOf = (who: Identity | null) => {
    if (!who) return "nadie";
    if (samePerson(who, me)) return me.displayName ?? me.uniqueName ?? "ti";
    return who.displayName ?? names.get(plain(who.uniqueName ?? "")) ?? who.uniqueName ?? "nadie";
  };
  const account = (who: Identity) => who.uniqueName ?? who.displayName ?? "";

  const needProject = () => {
    if (!ctx.project) throw new Blocked("No sé en qué proyecto de Azure va: no tienes items asignados que lo digan. Indica el proyecto.");
    return ctx.project;
  };
  const typeOf = (w: WorkItem) => str(w.fields[REF.type]);
  const projectOf = (w: WorkItem) => str(w.fields[REF.project]);
  const phase = async (w: WorkItem) => {
    const st = str(w.fields[REF.state]);
    return phaseOf(st, (await meta(projectOf(w), typeOf(w))).states.find((s) => s.name === st)?.category);
  };
  const sprintOf = async (project: string, path: unknown) => (await tree(project)).find((s) => plain(s.path) === plain(str(path)));
  const findSprint = async (p: string, q: string): Promise<Iteration> => {
    const all = await tree(p);
    const dated = all.filter((s) => s.parent && s.start && s.finish).sort((a, b) => a.start!.localeCompare(b.start!));
    if (/^(actual|este|en curso|current)$/.test(plain(q))) {
      const now = dated.filter((s) => s.start! <= todayYmd && todayYmd <= s.finish!).pop();
      if (now) return now;
      // Hay proyectos que no trabajan por sprints: ahí todo va en la raíz del proyecto.
      const root = dated.length ? undefined : all.find((s) => !s.parent);
      if (root) return root;
      throw new Blocked(`${p} no tiene un sprint en curso hoy.`);
    }
    if (/^(siguiente|proximo|next)$/.test(plain(q))) {
      const next = dated.find((s) => s.start! > todayYmd);
      if (next) return next;
      throw new Blocked(`${p} no tiene un sprint después del actual: hay que crearlo.`);
    }
    const hits = all.filter((s) => s.parent && (plain(s.path) === plain(q) || compact(s.name) === compact(q))).sort((a, b) => (b.start ?? "").localeCompare(a.start ?? ""));
    if (hits[0]) return hits[0];
    throw new Blocked(`No existe el sprint «${q}» en ${p}. Los últimos: ${dated.slice(-5).map((s) => s.name).join(", ") || "ninguno"}.`);
  };

  const texts = (list: Array<[string, string | undefined]>) => checkTexts(list, blockers);
  const otherFields = (m: ProcessMeta, campos: Record<string, unknown> | undefined): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(campos ?? {})) {
      const f = m.fields.find((x) => plain(x.referenceName) === plain(key)) ?? m.fields.find((x) => compact(x.name) === compact(key)) ?? m.fields.find((x) => compact(last(x.referenceName.replace(/\./g, "\\"))) === compact(key));
      if (!f) throw new Blocked(`El campo «${key}» no existe en ${m.workItemType}.`);
      if (OWN_OPTION.includes(f.referenceName)) throw new Blocked(`${f.name} se cambia con su propia opción, no dentro de campos.`);
      if (f.readOnly) throw new Blocked(`${f.name} es de solo lectura en Azure.`);
      if (f.allowedValues?.length && v !== "" && !f.allowedValues.includes(str(v))) throw new Blocked(`${f.name}: «${str(v)}» no es un valor permitido (${f.allowedValues.join(" / ")}).`);
      const isDate = /date/i.test(f.type);
      if (typeof v === "string" && !isDate) texts([[f.name, v]]);
      if (isDate && typeof v === "string" && isYmd(v)) out[f.referenceName] = targetDateAt(v);
      else if (/html/i.test(f.type) && typeof v === "string") out[f.referenceName] = asHtml(v);
      else out[f.referenceName] = coerce(m, f.referenceName, v);
    }
    return out;
  };
  /** Regla del área: inicio y entrega planeada el mismo día, dentro del sprint de la Task. */
  const dayFields = (m: ProcessMeta, day: string, sprint: Iteration | undefined, label: string): Record<string, unknown> => {
    if (!isYmd(day)) throw new Blocked(`${label}: el día va como YYYY-MM-DD.`);
    if (sprint?.start && sprint.finish && (day < sprint.start || day > sprint.finish)) throw new Blocked(`${label}: ${day} queda fuera de ${sprint.name} (${sprint.start} a ${sprint.finish}).`);
    if (!isBusinessDay(day, extra)) avisos.push(`${label}: ${day} no es día hábil.`);
    const has = (r: string) => m.fields.some((f) => f.referenceName === r);
    return { ...(has(START_DATE_REF) ? { [START_DATE_REF]: startDateAt(day) } : {}), ...(has(TARGET_DATE_REF) ? { [TARGET_DATE_REF]: targetDateAt(day) } : {}) };
  };
  /**
   * Lo que un líder deja a alguien de su equipo lleva su etiqueta: así lo sigue viendo. `forTeam`: es para su equipo aunque no
   * se sepa su cuenta. `leaders`: si ya lleva una de estas etiquetas de líder, no se le suma otra.
   */
  const withTeamTag = (who: Identity | null, tags: string[], forTeam = false, leaders: string[] = []) => {
    if (tags.some((t) => leaders.some((l) => plain(l) === plain(t)))) return tags;
    const tag = scope?.role === "lider" ? teamTagOf(scope, me) : undefined;
    const atMyCharge = forTeam || (who?.uniqueName && scope?.team.some((e) => plain(e) === plain(who.uniqueName!)));
    return tag && atMyCharge && !tags.some((t) => plain(t) === plain(tag)) ? [...tags, tag] : tags;
  };
  /** ¿Se le puede asignar algo nuevo que lleve estas etiquetas? (el alcance del rol, como al escribir). */
  const assignable = (who: Identity, tags: string[]) =>
    !scope || !writeProblem(scope, me, { kind: "create", type: "Task", patch: [{ op: "add", path: `/fields/${REF.assigned}`, value: account(who) }, { op: "add", path: `/fields/${REF.tags}`, value: tags.join("; ") }] });
  const NOT_FOUND = /^No encontré a «|coincide con \d+ personas en Azure/;
  /**
   * A quién va lo nuevo. Sin `si_no_esta`, como siempre: la persona o, sin ella, `porDefecto`. Con `si_no_esta`, la primera
   * forma de la persona que aparece en Azure y es de tu equipo; si ninguna, nadie o tú, con un aviso (y `sinPersona`).
   */
  const assigneeFor = async (a: Action, porDefecto: Identity | null | undefined, what: string): Promise<Identity | null | undefined> => {
    if (!a.persona?.trim()) return porDefecto;
    if (!a.si_no_esta) return person(a.persona);
    const tags = withTeamTag(null, a.etiquetas ?? [], true);
    const tries = [...new Set([a.persona, ...(a.persona_alternativas ?? [])].map((x) => x.trim()).filter(Boolean))];
    let outside: string | null = null;
    for (const q of tries) {
      const who = await person(q).catch((e: unknown) => {
        if (e instanceof Blocked && NOT_FOUND.test(e.message)) return null;
        throw e;
      });
      if (!who) continue;
      if (assignable(who, tags)) return who;
      outside ??= who.displayName ?? who.uniqueName ?? q;
    }
    const fallback = a.si_no_esta === "yo" ? me : null;
    sinPersona.push(a.persona.trim());
    const why = outside ? `${outside} está en Azure pero no figura en tu equipo` : `No encontré a ${a.persona.trim()} en Azure`;
    avisos.push(`${why}: ${what} queda ${fallback ? `asignada a ${nameOf(me)}` : "sin asignar"}.`);
    return fallback;
  };
  const allowed = (problem: string | null) => {
    if (problem) throw new Blocked(`Fuera de tu alcance: ${problem}`);
  };
  const leaderOnly = (what: string) => {
    if (scope?.role === "usuario") throw new Blocked(`${what} le corresponde a tu líder: puedes pedírselo.`);
  };
  /** Crear o clonar HU en ese proyecto: por su rol, o con «Puedo crear HU» activo ahí. */
  const mayCreateHu = (what: string, project: string) => {
    if (canCreateHu(scope, { huCreation: ctx.profile?.huCreation }, { organizationUrl: ctx.organizationUrl, project })) return;
    throw new Blocked(
      scope?.role === "usuario"
        ? `${what} en «${project}» le corresponde a tu líder: puedes pedírselo o, si en Azure sí puedes crear HU en ese proyecto, activar «Puedo crear HU» (Linky lo comprueba sin crear nada).`
        : "Según tu perfil, las HU las crea tu líder: puedes pedírsela o activar «Puedo crear HU» en este proyecto.",
    );
  };
  const warnTitle = (title: string, project: string) => {
    if (!/^HU[_-]/i.test(title.trim())) return;
    const c = checkHuTitle(title, { area: areaCecoFromProject(project) });
    for (const p of c.problemas.filter((x) => /Dos códigos|formato/.test(x))) avisos.push(`Título de la HU: ${p}${c.corregido ? ` Corregido sería «${c.corregido}».` : ""}`);
  };
  const warnTwins = async (project: string, type: string, title: string) => {
    const ids = await az
      .wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = ${quote(project)} AND [System.WorkItemType] = ${quote(type)} AND [System.Title] = ${quote(title)} ORDER BY [System.Id] DESC`, 3)
      .catch(() => []);
    if (ids.length) avisos.push(`Ya existe ${ids.map((i) => `#${i}`).join(", ")} con el título «${clip(title, 80)}»: confirma que quieres otra.`);
  };
  const tasksUnder = async (hu: WorkItem | undefined, like?: number) => (await readAll([...(like ? [like] : []), ...(hu ? childWorkItemIds(hu).slice(0, 6) : [])])).filter((x) => !isHu(typeOf(x)));

  /** Arma un item nuevo. Lo obligatorio que nadie indicó sale de lo que su equipo ya usa (y el preview lo dice). */
  const create = async (c: { project: string; type: string; fields: Record<string, unknown>; refs: WorkItem[]; parentId?: number; parentStep?: number; verbo?: string; origen?: string[] }): Promise<number> => {
    const m = await meta(c.project, c.type);
    const title = str(c.fields[REF.title]);
    const desired = Object.fromEntries(Object.entries(c.fields).filter(([, v]) => v !== undefined && v !== null && v !== ""));
    const heredado: string[] = [];
    for (const f of m.fields) {
      if (!f.required || f.readOnly || desired[f.referenceName] !== undefined || f.defaultValue != null || /^System\./.test(f.referenceName) || /date/i.test(f.type)) continue;
      // Un texto libre solo se hereda si es una marca corta que el equipo repite en temas distintos (p. ej. «Refinar!»): el
      // contenido de otra HU, o el de sus copias de un sprint a otro, no es de esta.
      const free = !f.allowedValues?.length && /string|html|plain/i.test(f.type);
      const common = free ? placeholderOf(c.refs, f.referenceName) : mostCommon(c.refs, f.referenceName);
      if (!common) continue;
      desired[f.referenceName] = common.value;
      heredado.push(`${f.name}: ${clip(plainText(common.value), 60)}`);
    }
    // Un texto obligatorio que nadie indicó ni el equipo repite: «Refinar!», la marca del área para completarlo al refinar.
    // No se bloquea por eso: Azure solo exige que no esté vacío.
    for (const f of m.fields) {
      if (!f.required || f.readOnly || desired[f.referenceName] !== undefined || f.defaultValue != null || /^System\./.test(f.referenceName) || /date/i.test(f.type)) continue;
      if (f.allowedValues?.length || !/string|html|plain/i.test(f.type)) continue;
      desired[f.referenceName] = "Refinar!";
      heredado.push(`${f.name}: Refinar! (complétalo al refinar)`);
    }
    const picked = pickWritableFields(m, desired);
    if (picked.missingRequired.length) {
      throw new Blocked(`«${clip(title, 80)}»: falta ${picked.missingRequired.map((r) => m.fields.find((f) => f.referenceName === r)?.name ?? r).join(", ")}, obligatorio en su proceso.`);
    }
    if (picked.skipped.length) avisos.push(`«${clip(title, 60)}» queda sin ${picked.skipped.join("; ")}.`);
    const patch = Object.entries(picked.applied).map(([k, value]) => ({ op: "add", path: `/fields/${k}`, value }));
    if (scope) allowed(writeProblem(scope, me, { kind: "create", type: c.type, patch, where: { organizationUrl: ctx.organizationUrl, project: c.project } }));
    const day = fieldYmd(picked.applied[TARGET_DATE_REF]);
    const hours = picked.applied[REF.estimate];
    const details = [
      c.parentId ? `bajo #${c.parentId}` : "",
      `asignada a ${nameOf(assigneeOf(picked.applied[REF.assigned]))}`,
      `en ${last(picked.applied[REF.iteration]) || c.project}`,
      day ? `para el ${day}` : "",
      typeof hours === "number" ? `${hours} h estimadas` : "",
      picked.applied[REF.tags] ? `etiquetas ${str(picked.applied[REF.tags])}` : "",
      heredado.length ? `como las demás del equipo: ${heredado.join(", ")}` : "",
      ...(c.origen ?? []),
    ].filter(Boolean);
    steps.push({ kind: "create", project: c.project, type: c.type, fields: picked.applied, parentId: c.parentId, parentStep: c.parentStep, resumen: `${c.parentStep !== undefined ? "↳ " : ""}${c.verbo ?? "Crear"} ${isHu(c.type) ? "HU" : c.type} «${title}»: ${details.join(", ")}` });
    return steps.length - 1;
  };

  const newTask = async (t: NewTask, hu: { project: string; path: string; area: unknown; refs: WorkItem[]; id?: number; step?: number; etiquetas?: string[]; forTeam?: boolean; lideres?: string[]; etiquetasHu?: string[] }, porDefecto: Identity | null) => {
    const title = t.titulo?.trim();
    if (!title) throw new Blocked("Cada Task necesita su título.");
    texts([["El título", title], ["La descripción", t.descripcion]]);
    const m = await meta(hu.project, "Task");
    const who = t.persona ? await person(t.persona) : porDefecto;
    const sprint = await sprintOf(hu.project, hu.path);
    const day = t.dia ?? sameDayIn(undefined, undefined, sprint, todayYmd, extra) ?? todayYmd;
    if (!t.dia) avisos.push(`«${clip(title, 60)}» no tiene día indicado: queda para el ${day}.`);
    await create({
      project: hu.project,
      type: "Task",
      refs: hu.refs,
      parentId: hu.id,
      parentStep: hu.step,
      fields: {
        ...(ctx.profile?.azure.taskFieldDefaults ?? {}),
        [REF.title]: title,
        [REF.desc]: t.descripcion?.trim() ? asHtml(t.descripcion) : undefined,
        [REF.assigned]: who ? account(who) : undefined,
        [REF.iteration]: hu.path,
        [REF.area]: hu.area,
        [REF.tags]: withHuLeaderTag(withTeamTag(who, hu.etiquetas ?? ctx.profile?.azure.defaultTags ?? [], hu.forTeam, hu.lideres), hu.etiquetasHu ?? [], hu.lideres ?? []).join("; "),
        [REF.estimate]: t.estimado,
        ...dayFields(m, day, sprint, `«${clip(title, 60)}»`),
        ...otherFields(m, t.campos),
      },
    });
  };

  /** Suma cambios a un item: dos acciones sobre el mismo quedan en una sola escritura. */
  const change = async (id: number, a: Partial<Action>, moveTo?: Iteration): Promise<{ item: WorkItem; hu: boolean; closes: boolean }> => {
    const item = await read(id);
    const project = projectOf(item);
    const hu = isHu(typeOf(item));
    const m = await meta(project, typeOf(item));
    const has = (ref: string) => m.fields.some((x) => x.referenceName === ref);
    if (scope) allowed(outOfScope(scope, me, id, item.fields));
    const e: Pending = updates.get(id) ?? { step: { kind: "update", id, project, rev: item.rev, fields: {}, resumen: "" }, item, tags: splitTags(item.fields[REF.tags]), notas: [] };
    const f = e.step.fields;
    const now = (ref: string) => f[ref] ?? item.fields[ref];
    const state = str(item.fields[REF.state]);
    const was = await phase(item);
    let closes = false;

    if (a.titulo?.trim() && a.titulo.trim() !== item.fields[REF.title]) {
      texts([["El título", a.titulo]]);
      if (hu) warnTitle(a.titulo, project);
      f[REF.title] = a.titulo.trim();
      e.notas.push(`título → «${a.titulo.trim()}»`);
    }
    if (a.descripcion?.trim()) {
      texts([["La descripción", a.descripcion]]);
      f[REF.desc] = asHtml(a.descripcion);
      e.notas.push(`descripción nueva (reemplaza la actual): ${clip(plainText(f[REF.desc]), 300)}`);
    }
    if (a.persona) {
      const who = /^(nadie|ninguno|sin asignar)$/.test(plain(a.persona)) ? null : await person(a.persona);
      f[REF.assigned] = who ? account(who) : "";
      e.tags = withTeamTag(who, e.tags);
      e.notas.push(`asignada a ${nameOf(assigneeOf(item.fields[REF.assigned]))} → ${nameOf(who)}`);
    }
    if (a.etiquetas?.length || a.quitar_etiquetas?.length) {
      const drop = new Set((a.quitar_etiquetas ?? []).map(plain));
      e.tags = [...e.tags.filter((t) => !drop.has(plain(t))), ...(a.etiquetas ?? []).filter((t) => !e.tags.some((x) => plain(x) === plain(t)))];
    }
    if (e.tags.join("; ") !== splitTags(item.fields[REF.tags]).join("; ")) f[REF.tags] = e.tags.join("; ");

    const to = moveTo ?? (a.sprint ? await findSprint(project, a.sprint) : undefined);
    if (to && plain(to.path) !== plain(str(now(REF.iteration)))) {
      const from = await sprintOf(project, item.fields[REF.iteration]);
      f[REF.iteration] = to.path;
      e.notas.push(`${last(item.fields[REF.iteration])} → ${to.name}`);
      const day = fieldYmd(now(TARGET_DATE_REF)) ?? fieldYmd(now(START_DATE_REF));
      // La entrega planeada va dentro del sprint: pasa al mismo día hábil del nuevo.
      const next = !hu && !a.dia && pending(was) && day && to.start && to.finish && (day < to.start || day > to.finish) ? sameDayIn(day, from, to, todayYmd, extra) : undefined;
      if (next) {
        Object.assign(f, dayFields(m, next, to, `#${id}`));
        e.notas.push(`del ${day} al ${next}`);
      }
      if (!pending(was)) avisos.push(`#${id} ya está ${state}: moverla cambia el sprint donde cuenta.`);
    }
    if (a.dia) {
      if (hu) throw new Blocked(`#${id} es una HU: el día va en sus Tasks.`);
      Object.assign(f, dayFields(m, a.dia, to ?? (await sprintOf(project, now(REF.iteration))), `#${id}`));
      e.notas.push(`día ${fieldYmd(item.fields[TARGET_DATE_REF]) ?? "(vacío)"} → ${a.dia}`);
    }
    for (const [v, ref, label] of [[a.estimado, REF.estimate, "horas estimadas"], [a.hechas, REF.completed, "horas completadas"]] as const) {
      if (v === undefined) continue;
      if (!Number.isFinite(Number(v)) || Number(v) < 0) throw new Blocked(`#${id}: las ${label} van como número.`);
      if (!has(ref)) throw new Blocked(`${typeOf(item)} no tiene ${label}.`);
      f[ref] = Number(v);
      e.notas.push(`${label} ${Number(item.fields[ref] ?? 0)} → ${Number(v)}`);
    }
    for (const [ref, v] of Object.entries(otherFields(m, a.campos))) {
      f[ref] = v;
      e.notas.push(`${m.fields.find((x) => x.referenceName === ref)?.name ?? ref} → ${clip(plainText(v))}`);
    }
    if (a.hu && Number(item.fields[REF.parent]) !== a.hu) {
      if (hu) throw new Blocked(`#${id} es una HU: solo las Tasks van bajo una HU.`);
      const parent = await read(a.hu);
      if (!isHu(typeOf(parent))) throw new Blocked(`#${a.hu} no es una HU.`);
      const i = (item.relations ?? []).findIndex((r) => r.rel === "System.LinkTypes.Hierarchy-Reverse");
      e.step.parentId = a.hu;
      if (i >= 0) e.step.dropRelation = i;
      e.notas.push(`de ${item.fields[REF.parent] ? `la HU #${str(item.fields[REF.parent])}` : "ninguna HU"} a la HU #${a.hu} «${clip(str(parent.fields[REF.title]), 80)}»`);
    }
    if (a.comentario?.trim()) {
      texts([["El comentario", a.comentario]]);
      f[REF.history] = textToHtml(a.comentario);
      e.notas.push(`comentario: ${clip(a.comentario.trim(), 300)}`);
    }
    if (a.estado) {
      const r = resolveTaskState(m, a.estado, canClose(scope));
      if (r.error) throw new Blocked(scope?.role === "usuario" && /cierre/.test(r.error) ? `#${id}: cerrar le corresponde a tu líder; puedes pedírselo.` : `#${id}: ${r.error}`);
      if (r.state === state) avisos.push(`#${id} ya está ${state}.`);
      else if (r.state) {
        const next = phaseOf(r.state, m.states.find((s) => s.name === r.state)?.category);
        closes = next === "cerrado";
        f[REF.state] = r.state;
        e.notas.push(`${state} → ${r.state}`);
        if (!pending(was) && pending(next)) avisos.push(`#${id} ya estaba ${state}: esto la vuelve a abrir.`);
        if (!hu && has(TARGET_DATE_REF) && !fieldYmd(now(TARGET_DATE_REF))) {
          const day = fieldYmd(now(START_DATE_REF)) ?? todayYmd;
          f[TARGET_DATE_REF] = targetDateAt(day);
          if (has(START_DATE_REF) && !fieldYmd(now(START_DATE_REF))) f[START_DATE_REF] = startDateAt(day);
          e.notas.push(`entrega planeada ${day} (estaba vacía)`);
        }
        const df = deliveryField(m);
        if (df && r.delivered && !fieldYmd(now(df.referenceName))) {
          f[df.referenceName] = targetDateAt(todayYmd);
          e.notas.push(`${df.name} ${todayYmd}`);
        }
        if (!hu && closes && df && !fieldYmd(now(df.referenceName))) sinEntrega.add(id);
        if (!hu && (r.delivered || closes) && !Number(now(REF.completed))) sinHoras.add(id);
      }
    }
    const patch = Object.entries({ ...f, [REF.tags]: e.tags.join("; ") }).map(([k, value]) => ({ op: "add", path: `/fields/${k}`, value }));
    if (scope) allowed(writeProblem(scope, me, { kind: "update", id, fields: item.fields, patch }));
    if (Object.keys(f).length || e.step.parentId) updates.set(id, e);
    return { item, hu, closes };
  };

  // ---------- HU con el formato del área (huArea.ts): lo que sus HU en Azure dicen ----------

  const HU_FIELDS = [REF.title, REF.iteration, REF.tags, REF.assigned, "System.CreatedBy", REF.parent, REF.type];
  const chunks = (ids: number[]) => Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
  const batch = async (ids: number[], fields: string[]) => {
    const rows = new Map((await mapLimited(chunks(ids), (p) => az.workItemsBatch(p, fields))).flat().map((w) => [w.id, w] as const));
    return ids.flatMap((id) => (rows.has(id) ? [rows.get(id)!] : [])) as WorkItemFields[];
  };
  const huRefs = async (ids: number[]): Promise<HuRef[]> =>
    (await batch(ids, HU_FIELDS))
      .filter((w) => isHu(str(w.fields[REF.type])))
      .map((w) => ({
        id: w.id,
        title: str(w.fields[REF.title]),
        iteration: str(w.fields[REF.iteration]),
        tags: splitTags(w.fields[REF.tags]),
        assigned: assigneeOf(w.fields[REF.assigned]),
        createdBy: assigneeOf(w.fields["System.CreatedBy"]),
        parent: Number(w.fields[REF.parent]) || undefined,
      }));
  /** HU de una consulta (clave: «tope\nWIQL»), de la más nueva a la más vieja. */
  const husWhere = once(async (key: string) => {
    const i = key.indexOf("\n");
    const ids = await az.wiqlIds(key.slice(i + 1), Number(key.slice(0, i))).catch(() => [] as number[]);
    return huRefs(ids.sort((x, y) => y - x));
  });
  const huQuery = (project: string, type: string, more = "") => `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = ${quote(project)} AND [System.WorkItemType] = ${quote(type)}${more} ORDER BY [System.Id] DESC`;
  const recentHus = (project: string, type: string) => husWhere(`60\n${huQuery(project, type)}`);
  const personHus = (project: string, type: string, who: Identity | null) => (who?.uniqueName ? husWhere(`40\n${huQuery(project, type, ` AND [System.AssignedTo] = ${quote(who.uniqueName)}`)}`) : Promise.resolve([] as HuRef[]));
  const codeHus = (project: string, type: string, folder: string, tipo: string) =>
    husWhere(`2000\n${huQuery(project, type, ` AND [System.IterationPath] UNDER ${quote(folder)} AND [System.Title] CONTAINS ${quote(`_${tipo}_`)}`)}`);
  const featureHus = once(async (id: number) => huRefs(childWorkItemIds(await read(id)).slice(0, 40)));
  /** Features abiertas del proyecto: cada una es un servicio. */
  const featuresOf = once(async (project: string): Promise<Array<FeatureRef & { iteration: string }>> => {
    const ids = await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = ${quote(project)} AND [System.WorkItemType] = 'Feature' ORDER BY [System.Id] DESC`, 300).catch(() => [] as number[]);
    const [rows, cats] = await Promise.all([batch(ids, [REF.title, REF.state, REF.assigned, REF.iteration]), az.stateCategories(project, "Feature").catch(() => new Map<string, string>())]);
    return rows
      .filter((w) => !["Completed", "Removed"].includes(cats.get(str(w.fields[REF.state])) ?? ""))
      .map((w) => ({ id: w.id, title: str(w.fields[REF.title]), owner: assigneeOf(w.fields[REF.assigned]), iteration: str(w.fields[REF.iteration]) }));
  });
  /** Las Features de la carpeta de sprints de la HU (las del año); si ninguna está ahí, todas. */
  const featuresIn = async (project: string, folder: string) => {
    const all = await featuresOf(project);
    const here = all.filter((f) => plain(f.iteration) === plain(folder) || plain(f.iteration).startsWith(`${plain(folder)}\\`));
    return here.length ? here : all;
  };
  const listFeatures = (fs: FeatureRef[]) => fs.slice(0, 20).map((f) => `#${f.id} ${f.title}`).join(", ");
  const topCodes = (hus: HuRef[], part: "codigo" | "tipo") => {
    const n = new Map<string, number>();
    for (const h of hus) {
      const c = parseHuTitle(h.title)?.[part];
      if (c) n.set(c, (n.get(c) ?? 0) + 1);
    }
    return [...n].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([c, k]) => `${c} (${k})`).join(", ");
  };
  /** Consecutivos ya usados en esta misma propuesta, por proyecto y código: dos HU nuevas no llevan el mismo. */
  const reservados = new Map<string, Set<number>>();
  /** Etiquetas de líder que ya conoce Linky: las del administrador, la del rol y la del perfil. */
  const knownLeaderTags = () => [...(scope?.leaderTags ?? []), ...(scope?.tags ?? []), ...(scope ? [teamTagOf(scope, me)] : []), ctx.profile?.responsibility?.responsibleTag].filter((t): t is string => Boolean(t?.trim()));

  /** Las etiquetas de líder que valen para las Tasks de una HU: las conocidas y, si la HU no lleva ninguna, las que nombran a quien lleva su servicio. */
  const leadersOfHu = async (hu: WorkItem): Promise<string[]> => {
    const known = knownLeaderTags();
    const tags = splitTags(hu.fields[REF.tags]);
    if (!tags.length || tags.some((t) => known.some((k) => plain(k) === plain(t)))) return known;
    const [recent, features] = await Promise.all([recentHus(projectOf(hu), typeOf(hu)), featuresOf(projectOf(hu))]);
    return leaderTagsOf([...recent, ...(await huRefs([hu.id]))], features, known);
  };

  type AreaPlan = { title: string; feature?: number; tags: string[]; leaderTag?: string; leaderOrigen?: string; origen: string[]; lideres: string[] };
  /**
   * Arma la HU como las del área: con `ceco`, `servicio`, `tipo` o `consecutivo` (o un título que ya trae el formato), el
   * título, la Feature, el código de servicio, el consecutivo y las etiquetas salen de sus HU en Azure. Lo que no se pueda
   * deducir bloquea si se pidió el formato; con solo un título con formato, queda en avisos.
   */
  const areaHu = async (a: Action, c: { project: string; type: string; title: string; who: Identity | null; sprint: Iteration }): Promise<AreaPlan | null> => {
    const parsed = parseHuTitle(c.title);
    const explicit = Boolean(a.ceco?.trim() || a.servicio?.trim() || a.tipo?.trim() || a.consecutivo !== undefined);
    const recent = await recentHus(c.project, c.type);
    if (!explicit && !parsed) {
      const conv = conventionOf(recent.map((h) => h.title));
      if (conv.formato) avisos.push(`Las HU de ${c.project} se titulan como «${conv.ejemplo}»: con su CECO, Linky arma el título de «${clip(c.title, 60)}» con su consecutivo, la Feature del servicio y la etiqueta del líder.`);
      return null;
    }
    const label = clip(c.title, 60);
    const missing: string[] = [];
    const origen: string[] = [];
    const folder = c.sprint.parent ?? c.sprint.path;
    const [features, mine] = await Promise.all([featuresIn(c.project, folder), personHus(c.project, c.type, c.who)]);
    const tipoAsked = a.tipo?.trim().toUpperCase() || parsed?.tipo;
    if (tipoAsked && !/^[A-Z]{2}$/.test(tipoAsked)) throw new Blocked(`«${a.tipo}» no es un código de servicio: son dos letras${topCodes(recent, "tipo") ? `, como ${topCodes(recent, "tipo")}` : ""}.`);

    let feature: FeatureRef | undefined;
    if (a.feature) {
      const f = await read(a.feature);
      feature = { id: a.feature, title: str(f.fields[REF.title]), owner: assigneeOf(f.fields[REF.assigned]) };
    } else if (a.servicio?.trim()) {
      // Primero entre las del año; si ninguna calza, entre todas las abiertas.
      let m = matchFeature(features, a.servicio);
      if (!m.opciones.length) m = matchFeature(await featuresOf(c.project), a.servicio);
      if (!m.feature) {
        throw new Blocked(
          m.opciones.length > 1
            ? `«${a.servicio}» calza con varias Features de ${c.project}: ${listFeatures(m.opciones)}. ¿Cuál es?`
            : `Ninguna Feature abierta de ${c.project} es «${a.servicio}». Las abiertas: ${listFeatures(features) || "ninguna"}.`,
        );
      }
      feature = m.feature;
    } else {
      const u = usualFeature(mine, features, tipoAsked);
      if (u) {
        feature = u.feature;
        avisos.push(`«${label}» va bajo #${u.feature.id} ${u.feature.title}, donde ${nameOf(c.who)} tiene ${u.n} de sus últimas ${u.de} HU: si es de otro servicio, dilo.`);
      } else missing.push(`el servicio (su Feature${features.length ? `: ${listFeatures(features)}` : ""})`);
    }

    const servicio = feature ? await featureHus(feature.id) : [];
    const code = serviceCodeOf(servicio);
    if (tipoAsked && code && code.tipo !== tipoAsked) avisos.push(`Las HU de #${feature!.id} ${feature!.title} usan el código ${code.tipo} y «${label}» lleva ${tipoAsked}.`);
    const tipo = tipoAsked ?? code?.tipo;
    if (!tipo && feature) missing.push(`el código de servicio (las HU de #${feature.id} ${feature.title} aún no lo traen${topCodes(recent, "tipo") ? `; en el proyecto se usan ${topCodes(recent, "tipo")}` : ""})`);
    if (a.ceco?.trim() && !cecoCode(a.ceco)) throw new Blocked(`«${a.ceco}» no trae un CECO de tres dígitos (p. ej. el ${topCodes(mine, "codigo").split(" ")[0] || "de sus HU"}).`);
    const ceco = cecoCode(a.ceco) ?? parsed?.codigo;
    if (!ceco) missing.push(`el CECO${topCodes(mine, "codigo") ? ` (sus HU recientes usan ${topCodes(mine, "codigo")})` : ""}`);
    if (missing.length) {
      const msg = `Para «${label}» falta ${missing.join(" y ")}.`;
      if (explicit) throw new Blocked(msg);
      avisos.push(msg);
    }

    let title = c.title;
    let hus: HuRef[] = [];
    if (tipo && ceco && (explicit || !parsed)) {
      const conv = conventionOf((servicio.length >= 3 ? servicio : recent).map((h) => h.title));
      hus = await codeHus(c.project, c.type, folder, tipo);
      const nombre = parsed ? parsed.resto : huName(c.title.replace(/^HU\s*(de|:|-)?\s+/i, ""), conv);
      const key = `${c.project}\n${tipo}`;
      const used = reservados.get(key) ?? new Set<number>();
      let cons: { numero: number; razon: string; continua?: number };
      if (a.consecutivo !== undefined) {
        if (!Number.isInteger(Number(a.consecutivo)) || Number(a.consecutivo) < 0) throw new Blocked(`El consecutivo de «${label}» va como número entero.`);
        cons = { numero: Number(a.consecutivo), razon: "el que indicaste" };
      } else if (parsed && /^\d+$/.test(parsed.numero)) cons = { numero: Number(parsed.numero), razon: "el del título" };
      else cons = consecutiveFor({ hus, tipo, ceco, nombre, carpeta: last(folder), reservados: used });
      if (!cons.continua) used.add(cons.numero);
      reservados.set(key, used);
      title = buildHuTitle(conv, cons.numero, tipo, ceco, nombre);
      if (a.consecutivo === undefined && !parsed) avisos.push(`«${clip(title, 70)}»: consecutivo ${String(cons.numero).padStart(conv.digitos, "0")}, ${cons.razon}. En el área hay números repetidos entre HU: confírmalo o di otro.`);
      const known = new Set([...hus, ...recent, ...mine, ...servicio].flatMap((h) => parseHuTitle(h.title)?.codigo ?? []));
      if (!known.has(ceco) && ceco !== areaCecoFromProject(c.project)) avisos.push(`El CECO ${ceco} de «${clip(title, 70)}» no aparece en otras HU de ${c.project}: confírmalo.`);
    }
    if (feature) origen.push(`Feature #${feature.id} ${feature.title}${code ? ` (código ${code.tipo})` : ""}`);

    const lideres = leaderTagsOf([...recent, ...servicio, ...mine], features, knownLeaderTags());
    const given = a.etiquetas ?? [];
    const hasLeader = given.some((t) => lideres.some((l) => plain(l) === plain(t)));
    const lt = hasLeader ? undefined : leaderTagFor({ candidatas: lideres, persona: mine, servicio, feature });
    // El código de otro servicio no es etiqueta de este.
    const seen = [...hus, ...recent, ...mine, ...servicio];
    const otherCodes = new Set(seen.flatMap((h) => parseHuTitle(h.title)?.tipo ?? []).filter((t) => t !== tipo).map(plain));
    const fresh = (list: string[], before: string[]) => list.filter((t) => !otherCodes.has(plain(t)) && !before.some((g) => plain(g) === plain(t)));
    const extra = feature ? fresh(serviceTagsOf(servicio, lideres), given) : [];
    const sameCeco = ceco && tipo ? [...new Map(seen.map((h) => [h.id, h])).values()].filter((h) => parseHuTitle(h.title)?.codigo === ceco && parseHuTitle(h.title)?.tipo === tipo).sort((x, y) => y.id - x.id) : [];
    const cecoTags = fresh(serviceTagsOf(sameCeco, lideres), [...given, ...extra]);
    if (lt?.tag) origen.push(`etiqueta ${lt.tag}: ${lt.origen}`);
    if (extra.length) origen.push(`${extra.join(", ")}: la llevan la mayoría de las HU de ${feature!.title}`);
    if (cecoTags.length) origen.push(`${cecoTags.join(", ")}: la llevan la mayoría de las HU ${tipo} del CECO ${ceco}`);
    const tags = [...new Map([...given, ...(lt?.tag ? [lt.tag] : []), ...extra, ...cecoTags].map((t) => [plain(t), t.trim()])).values()];
    return { title, feature: feature?.id, tags, leaderTag: lt?.tag ?? (hasLeader ? given.find((t) => lideres.some((l) => plain(l) === plain(t))) : undefined), leaderOrigen: lt?.origen, origen, lideres };
  };

  /** Crear una HU, con sus Tasks si vienen. */
  const crearHu = async (a: Action) => {
    const asked = a.titulo?.trim();
    if (!asked) throw new Blocked("Falta el título de la HU.");
    texts([["El título", asked], ["La descripción", a.descripcion]]);
    const like = a.como ? await read(a.como) : undefined;
    const project = like ? projectOf(like) : needProject();
    mayCreateHu("Crear una HU", project);
    const type = like && isHu(typeOf(like)) ? typeOf(like) : "User Story";
    const [m, who, sprint] = await Promise.all([meta(project, type), assigneeFor(a, me, "la HU").then((x) => x ?? null), findSprint(project, a.sprint ?? "actual")]);
    const plan = await areaHu(a, { project, type, title: asked, who, sprint });
    const title = plan?.title ?? asked;
    if (plan) texts([["El título", title]]);
    // Con la etiqueta de líder que traen sus HU, esa; sin ninguna, la de quien la pide (si es líder): es para su equipo.
    const forTeam = Boolean(a.si_no_esta) || Boolean(plan && !plan.leaderTag);
    const mine = scope?.role === "lider" ? teamTagOf(scope, me) : undefined;
    if (plan?.leaderTag && mine && plain(plan.leaderTag) !== plain(mine) && who && !samePerson(who, me) && !scope?.team.some((e) => plain(e) === plain(who.uniqueName ?? ""))) {
      avisos.push(
        `${nameOf(who)} trabaja con la etiqueta «${plan.leaderTag}» (${plan.leaderOrigen ?? "la que indicaste"}), no con la tuya («${mine}»): la HU va con «${plan.leaderTag}». Si es de tu equipo, dilo y va con la tuya.`,
      );
    }
    warnTitle(title, project);
    await warnTwins(project, type, title);
    if (!a.descripcion?.trim()) avisos.push(`La HU «${clip(title, 60)}» queda sin descripción.`);
    // Lo obligatorio que nadie indicó se toma de las HU recientes del mismo servicio (su Feature) y del proyecto.
    const sameService = plan?.feature && !like ? await readAll(childWorkItemIds(await read(plan.feature)).slice(0, 12)).then((l) => l.filter((x) => isHu(typeOf(x)))) : [];
    const recent = like
      ? [like]
      : [...new Map([...sameService, ...(await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = ${quote(project)} AND [System.WorkItemType] = ${quote(type)} ORDER BY [System.Id] DESC`, sameService.length ? 15 : 5).then(readAll, () => []))].map((w) => [w.id, w])).values()];
    const area = like?.fields[REF.area] ?? mostCommon(recent, REF.area)?.value;
    if (a.feature && /user story|historia|task|tarea/i.test(typeOf(await read(a.feature)))) throw new Blocked(`#${a.feature} no es una Feature: la HU va bajo una Feature.`);
    const tags = plan ? withTeamTag(who, plan.tags, forTeam, plan.lideres) : withTeamTag(who, a.etiquetas ?? ctx.profile?.azure.defaultTags ?? [], forTeam);
    if (plan && !tags.some((t) => plan.lideres.some((l) => plain(l) === plain(t)))) avisos.push(`«${clip(title, 60)}» queda sin etiqueta de líder (${plan.leaderOrigen ?? "no se encontró"}): dila si su equipo la usa.`);
    const step = await create({
      project,
      type,
      parentId: a.feature ?? plan?.feature,
      refs: recent,
      origen: plan?.origen,
      fields: {
        [REF.title]: title,
        [REF.desc]: a.descripcion?.trim() ? asHtml(a.descripcion) : undefined,
        [REF.assigned]: who ? account(who) : undefined,
        [REF.iteration]: sprint.path,
        [REF.area]: area,
        [REF.tags]: tags.join("; "),
        ...otherFields(m, a.campos),
      },
    });
    if (!a.tasks?.length) return;
    const refs = (await Promise.all(recent.slice(0, 5).map((r) => tasksUnder(r)))).flat().slice(0, 12);
    // Sus Tasks llevan la misma etiqueta de líder que la HU.
    const taskTags = plan?.leaderTag ? [...new Set([...(a.etiquetas ?? []), plan.leaderTag])] : a.etiquetas;
    for (const t of a.tasks) await newTask(t, { project, path: sprint.path, area, refs, step, etiquetas: taskTags, forTeam, lideres: plan?.lideres }, who);
  };

  const crearTask = async (a: Action) => {
    if (!a.hu) throw new Blocked("Falta la HU donde va la Task.");
    const hu = await read(a.hu);
    if (!isHu(typeOf(hu))) throw new Blocked(`#${a.hu} no es una HU.`);
    if (["cerrado", "removido"].includes(await phase(hu))) throw new Blocked(`La HU #${a.hu} está ${str(hu.fields[REF.state])}: elige una abierta.`);
    const project = projectOf(hu);
    const path = a.sprint ? (await findSprint(project, a.sprint)).path : str(hu.fields[REF.iteration]);
    const who = (await assigneeFor(a, me, (a.tasks?.length ?? 1) > 1 ? "cada Task" : "la Task")) ?? null;
    const list: NewTask[] = a.tasks?.length ? a.tasks : [{ titulo: a.titulo ?? "", descripcion: a.descripcion, dia: a.dia, estimado: a.estimado, campos: a.campos }];
    const refs = await tasksUnder(hu, a.como);
    // Sus Tasks llevan la etiqueta de líder de la HU, salvo que ya lleven otra.
    const etiquetasHu = splitTags(hu.fields[REF.tags]);
    const lideres = await leadersOfHu(hu);
    for (const t of list) await newTask(t, { project, path, area: hu.fields[REF.area], refs, id: a.hu, etiquetas: a.etiquetas, forTeam: Boolean(a.si_no_esta), lideres, etiquetasHu }, who);
  };

  const clonar = async (a: Action) => {
    if (!a.ids?.length) throw new Blocked("Falta el id de lo que se va a clonar.");
    if (a.titulo && a.ids.length > 1) throw new Blocked("Con un título nuevo se clona de a uno.");
    const who = await assigneeFor(a, undefined, "la copia");
    for (const id of a.ids) {
      const src = await read(id);
      const project = projectOf(src);
      const hu = isHu(typeOf(src));
      if (hu) mayCreateHu("Clonar una HU", project);
      if (scope) allowed(outOfScope(scope, me, id, src.fields));
      const to = a.sprint ? await findSprint(project, a.sprint) : undefined;
      const copy = async (w: WorkItem): Promise<Record<string, unknown>> => {
        const m = await meta(project, typeOf(w));
        const delivered = deliveryField(m)?.referenceName ?? DELIVERY_DATE_REF;
        const fields: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(w.fields)) {
          const f = m.fields.find((x) => x.referenceName === k);
          if (!f || f.readOnly || k === delivered || NOT_CLONED.test(k)) continue;
          // La marca oculta identifica al original: la copia lleva la suya.
          fields[k] = typeof v === "string" ? v.replace(/<!--(?:ref|linky:k)=[0-9a-f]+-->/g, "") : v && typeof v === "object" ? account(assigneeOf(v) ?? {}) : v;
        }
        const from = assigneeOf(w.fields[REF.assigned]);
        if (from?.uniqueName && from.displayName) names.set(plain(from.uniqueName), from.displayName);
        if (to) fields[REF.iteration] = to.path;
        if (who) fields[REF.assigned] = account(who);
        else if (who === null) delete fields[REF.assigned];
        const drop = new Set((a.quitar_etiquetas ?? []).map(plain));
        fields[REF.tags] = [...new Set(withTeamTag(who === undefined ? from : who, [...splitTags(fields[REF.tags]), ...(a.etiquetas ?? [])], Boolean(a.si_no_esta)))].filter((t) => !drop.has(plain(t))).join("; ");
        if (!isHu(typeOf(w))) {
          const sprint = await sprintOf(project, fields[REF.iteration]);
          const day = a.dia ?? sameDayIn(fieldYmd(w.fields[TARGET_DATE_REF]) ?? fieldYmd(w.fields[START_DATE_REF]), await sprintOf(project, w.fields[REF.iteration]), sprint, todayYmd, extra);
          if (day) Object.assign(fields, dayFields(m, day, sprint, `Copia de #${w.id}`));
        }
        return fields;
      };
      texts([["El título", a.titulo], ["La descripción", a.descripcion]]);
      const original = str(src.fields[REF.title]);
      const title = a.titulo?.trim() || titleFor(original, last(src.fields[REF.iteration]), to?.name);
      if (hu) warnTitle(title, project);
      if (title === original) avisos.push(`La copia de #${id} conserva el título del original.`);
      const fields = { ...(await copy(src)), [REF.title]: title, ...(a.descripcion ? { [REF.desc]: asHtml(a.descripcion) } : {}), ...otherFields(await meta(project, typeOf(src)), a.campos) };
      const parentId = (!hu && a.hu) || Number(src.fields[REF.parent]) || undefined;
      const step = await create({ project, type: typeOf(src), fields, refs: [src], parentId, verbo: `Clonar #${id} como` });
      if (!hu || !a.con_tasks) continue;
      for (const k of await readAll(childWorkItemIds(src).reverse())) {
        if ((await phase(k)) === "removido") continue;
        await create({ project, type: typeOf(k), fields: await copy(k), refs: [k], parentStep: step, verbo: `Clonar #${k.id} como` });
      }
    }
  };

  const cambiar = async (a: Action) => {
    if (!a.ids?.length) throw new Blocked("Faltan los ids de lo que se va a cambiar.");
    if (a.titulo && a.ids.length > 1) throw new Blocked("El título se cambia de a uno.");
    await mapLimited(a.ids, (i) => read(i).catch(() => null)); // se leen juntos; los errores salen abajo, con su id
    for (const id of a.ids) {
      const { item, hu, closes } = await change(id, a);
      if (!hu || (!closes && !a.sprint)) continue;
      const open: WorkItem[] = [];
      for (const k of await readAll(childWorkItemIds(item))) {
        const ph = await phase(k);
        if (closes ? ph !== "cerrado" && ph !== "removido" : pending(ph)) open.push(k);
      }
      if (!open.length) continue;
      const list = open.slice(0, 6).map((k) => `#${k.id}`).join(", ");
      if (a.con_tasks) {
        const to = closes ? undefined : await findSprint(projectOf(item), a.sprint!);
        for (const k of open) await change(k.id, closes ? { estado: "cerrado" } : {}, to);
      } else if (closes) avisos.push(`La HU #${id} tiene ${open.length} Task(s) sin cerrar (${list}): ¿se cierran también?`);
      else avisos.push(`La HU #${id} tiene ${open.length} Task(s) pendientes (${list}) que se quedan en su sprint: ¿se mueven también?`);
    }
  };

  const moverPendientes = async (a: Action) => {
    const project = needProject();
    const from = await findSprint(project, a.desde ?? "actual");
    const to = await findSprint(project, a.hacia ?? a.sprint ?? "siguiente");
    if (from.path === to.path) throw new Blocked("El sprint de origen y el de destino son el mismo.");
    const who = a.persona ? await person(a.persona) : scope?.role === "usuario" ? me : undefined;
    const ids = await az.wiqlIds(
      `SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] IN ('User Story', 'Task') AND [System.IterationPath] = ${quote(from.path)}${who ? ` AND [System.AssignedTo] = ${quote(account(who))}` : ""} ORDER BY [System.Id]`,
      500,
    );
    let moved = 0;
    let others = 0;
    for (const item of await readAll(ids)) {
      if (!pending(await phase(item))) continue;
      if (scope && outOfScope(scope, me, item.id, item.fields)) others++;
      else {
        await change(item.id, {}, to);
        moved++;
      }
    }
    if (others) avisos.push(`${others} pendiente(s) de otras personas se quedan en ${from.name}: no son de tu equipo.`);
    if (!moved) avisos.push(`No hay nada pendiente en ${from.name}${who ? ` de ${nameOf(who)}` : ""}.`);
  };

  const crearSprint = async (a: Action) => {
    leaderOnly("Crear un sprint");
    const project = needProject();
    const all = await tree(project);
    const dated = all.filter((s) => s.parent && s.start && s.finish).sort((x, y) => x.finish!.localeCompare(y.finish!));
    const prev = dated[dated.length - 1];
    const num = /^(.*?)(\d+)$/.exec(prev?.name ?? "");
    // Sin nombre o fechas, sigue al último con la misma duración.
    const name = a.nombre?.trim() || (num ? `${num[1]}${String(Number(num[2]) + 1).padStart(num[2].length, "0")}` : "");
    const start = a.inicio ?? (prev ? nextWeekday(prev.finish!) : undefined);
    const finish = a.fin ?? (start && prev ? shiftYmd(start, spanDays(prev.start!, prev.finish!)) : undefined);
    if (!name) throw new Blocked("Falta el nombre del sprint.");
    if (/[\\/$?*:"&<>#%|+]/.test(name)) throw new Blocked(`Azure no acepta los símbolos de «${name}» en el nombre de un sprint.`);
    if (!start || !finish) throw new Blocked("Faltan el inicio y el fin del sprint.");
    if (!isYmd(start) || !isYmd(finish)) throw new Blocked("Las fechas del sprint van como YYYY-MM-DD.");
    if (start > finish) throw new Blocked(`El sprint empezaría (${start}) después de terminar (${finish}).`);
    const root = all[0];
    let folder = prev?.parent ?? root.path;
    if (a.dentro_de?.trim()) {
      const wanted = a.dentro_de.trim();
      const hit = all.find((s) => plain(s.path) === plain(wanted) || plain(s.name) === plain(wanted));
      folder = hit?.path ?? `${root.path}\\${wanted}`;
      if (!hit) {
        steps.push({ kind: "sprint_create", project, path: root.path, name: wanted, resumen: `Crear la carpeta de sprints «${wanted}»` });
        all.push({ id: 0, name: wanted, path: folder, parent: root.path });
      }
    }
    if (all.some((s) => s.parent === folder && compact(s.name) === compact(name))) throw new Blocked(`Ya existe ${name} en «${last(folder)}».`);
    const clash = dated.filter((s) => s.parent === folder && start <= s.finish! && s.start! <= finish);
    if (clash.length) avisos.push(`${name} se cruza con ${clash.map((s) => `${s.name} (${s.start} a ${s.finish})`).join(", ")}.`);
    const year = /\b(20\d{2})\b/.exec(last(folder))?.[1];
    if (year && !start.startsWith(year)) avisos.push(`${name} empieza en ${start.slice(0, 4)} y queda en «${last(folder)}»: si va en otra carpeta, dilo.`);
    const teams = await teamsUsing(az, project, prev?.path);
    steps.push({ kind: "sprint_create", project, path: folder, name, start, finish, teams, resumen: `Crear el sprint ${name} en «${last(folder)}»: del ${start} al ${finish}, ${businessDays(start, finish, extra).length} días hábiles${teams.length ? `, en el tablero de ${teams.join(", ")}` : ""}` });
    all.push({ id: 0, name, path: `${folder}\\${name}`, parent: folder, start, finish });
  };

  const cambiarSprint = async (a: Action) => {
    leaderOnly("Cambiar un sprint");
    const project = needProject();
    const s = await findSprint(project, a.sprint ?? "actual");
    const name = a.nombre?.trim();
    const start = a.inicio ?? s.start;
    const finish = a.fin ?? s.finish;
    if (!name && !a.inicio && !a.fin) throw new Blocked("Di qué cambia del sprint: el nombre, el inicio o el fin.");
    if ((start && !isYmd(start)) || (finish && !isYmd(finish))) throw new Blocked("Las fechas del sprint van como YYYY-MM-DD.");
    if (Boolean(start) !== Boolean(finish)) throw new Blocked("El sprint necesita inicio y fin.");
    if (start && finish && start > finish) throw new Blocked(`El sprint empezaría (${start}) después de terminar (${finish}).`);
    const peers = (await tree(project)).filter((x) => x !== s && x.parent === s.parent);
    if (name && peers.some((x) => compact(x.name) === compact(name))) throw new Blocked(`Ya existe ${name}.`);
    const clash = start && finish ? peers.filter((x) => x.start && x.finish && start <= x.finish && x.start <= finish) : [];
    if (clash.length) avisos.push(`${name ?? s.name} se cruza con ${clash.map((x) => `${x.name} (${x.start} a ${x.finish})`).join(", ")}.`);
    const dates = start !== s.start || finish !== s.finish;
    if (dates) {
      const out = await az
        .wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' AND [System.IterationPath] = ${quote(s.path)} AND ([${TARGET_DATE_REF}] < '${start}' OR [${TARGET_DATE_REF}] > '${finish}')`)
        .catch(() => []);
      if (out.length) avisos.push(`${out.length} Task(s) de ${s.name} quedarían con su entrega fuera de las fechas nuevas.`);
    }
    steps.push({ kind: "sprint_update", project, path: s.path, ...(name ? { name } : {}), start, finish, resumen: `Cambiar ${s.name}: ${[name ? `se llamará ${name}` : "", dates ? `del ${s.start ?? "?"} al ${s.finish ?? "?"} → del ${start} al ${finish}` : ""].filter(Boolean).join("; ")}` });
  };

  const borrarSprint = async (a: Action) => {
    leaderOnly("Borrar un sprint");
    const project = needProject();
    if (!a.sprint) throw new Blocked("Di qué sprint se borra.");
    const s = await findSprint(project, a.sprint);
    const used = await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.IterationPath] UNDER ${quote(s.path)}`, 5);
    if (used.length) throw new Blocked(`${s.name} tiene HU o Tasks (${used.map((i) => `#${i}`).join(", ")}): muévelas a otro sprint antes de borrarlo.`);
    if (!s.parentId) throw new Blocked(`No se puede borrar ${s.name}.`);
    steps.push({ kind: "sprint_delete", project, path: s.path, reclassify: s.parentId, resumen: `Borrar el sprint ${s.name}${s.start ? ` (${s.start} a ${s.finish})` : ""}, que está vacío` });
  };

  const run: Record<Action["accion"], (a: Action) => Promise<void>> = {
    crear_hu: crearHu,
    crear_task: crearTask,
    clonar,
    cambiar,
    mover_pendientes: moverPendientes,
    crear_sprint: crearSprint,
    cambiar_sprint: cambiarSprint,
    borrar_sprint: borrarSprint,
  };

  if (!actions.length) blockers.push("No hay acciones.");
  for (const [i, a] of actions.entries()) {
    if (!ACTIONS.includes(a?.accion)) {
      blockers.push(`Acción ${i + 1}: «${str(a?.accion)}» no existe. Hay ${ACTIONS.join(", ")}.`);
      continue;
    }
    try {
      await run[a.accion](a);
    } catch (e) {
      blockers.push(e instanceof Blocked ? e.message : errorLine(e));
    }
  }
  for (const { step, item, notas } of updates.values()) {
    if (step.fields[REF.tags] !== undefined) notas.push(`etiquetas ${splitTags(item.fields[REF.tags]).join("; ") || "ninguna"} → ${str(step.fields[REF.tags]) || "ninguna"}`);
    step.resumen = `#${step.id} «${clip(str(item.fields[REF.title]), 90)}»: ${notas.join("; ")}`;
    steps.push(step);
  }
  const ids = (s: Set<number>) => [...s].map((i) => `#${i}`).join(", ");
  if (sinHoras.size) avisos.push(`Sin horas completadas: ${ids(sinHoras)}.`);
  if (sinEntrega.size) avisos.push(`Sin fecha de entrega real (el área no cuenta esa entrega): ${ids(sinEntrega)}.`);
  if (!steps.length && !blockers.length) avisos.push("No hay nada que cambiar.");
  if (steps.length > MAX_STEPS) blockers.push(`Son ${steps.length} cambios: hazlos en partes de hasta ${MAX_STEPS}.`);
  const preview: ManagePreview = {
    version: 1,
    kind: "manage",
    organizationUrl: ctx.organizationUrl,
    steps,
    mostrarAlUsuario: steps.map((s) => s.resumen),
    avisos: [...new Set(avisos)],
    blockers: [...new Set(blockers)],
    ...(sinPersona.length ? { sinPersona: [...new Set(sinPersona)] } : {}),
    createdAt: new Date().toISOString(),
    snapshotHash: "",
  };
  // Pasa por JSON antes de la huella: así coincide con la del archivo guardado (sin claves undefined).
  const saved = JSON.parse(JSON.stringify(preview)) as ManagePreview;
  saved.snapshotHash = hashManage(saved);
  return saved;
}
