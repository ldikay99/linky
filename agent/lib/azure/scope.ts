/**
 * Alcance de las escrituras en Azure según el rol (ver docs/ROLES-Y-PERMISOS.md). Las lecturas no se recortan: muestran
 * lo que el token de la persona puede leer en Azure.
 *
 * La web lo fija por persona y lo pasa al CLI en la variable LINKY_ACCESS (el modelo no la puede tocar):
 * - usuario: escribe solo en lo asignado a su usuario de Azure; no cierra y crea HU solo en los proyectos donde tiene el
 *   permiso «Puedo crear HU» (`huProjects`, ver huPermission.ts).
 * - lider: además, en lo de su equipo, y puede crear HU (propias o para su equipo) y cerrar. Su equipo es lo que lleva su
 *   etiqueta (System.Tags, p. ej. «DAVIS DIAZ») o lo asignado a una persona que el admin puso a su cargo. Sin etiqueta
 *   puesta, la suya es la única etiqueta de líder del área que nombra a la persona o, si no hay, la del item que la
 *   nombra (ver teamTagOf): basta su token.
 * - admin y owner: lo mismo que un líder, con lo de todas las personas.
 *
 * Sin LINKY_ACCESS (CLI y MCP locales) no hay alcance: rigen el perfil y el PAT de la persona.
 * Una variable presente pero ilegible cuenta como `usuario` sin equipo (falla cerrado).
 */
import { LinkyError } from "../cli/output.js";

export const ROLES = ["owner", "admin", "lider", "usuario"] as const;
export type Role = (typeof ROLES)[number];

/**
 * teamTag: su etiqueta de equipo en Azure. team: correos de su equipo. tags (admin): las etiquetas de los líderes.
 * leaderTags (todos los roles): las etiquetas de líder válidas del área que definió el administrador (regla E7).
 * review (líder y admin): a quién no revisar y el proyecto del área en la «Revisión Azure» del equipo.
 * huProjects (todos los roles): proyectos donde la persona tiene activo «Puedo crear HU» (ya comprobado en Azure).
 */
export type WriteScope = { role: Role; teamTag?: string; team: string[]; tags?: string[]; leaderTags?: string[]; review?: { exclude: string[]; project?: string }; huProjects?: HuPlace[] };
/** Un proyecto de Azure: la organización (dirección o nombre) y el nombre del proyecto. */
export type HuPlace = { organizationUrl: string; project: string };
/** Usuario de la credencial (connectionData). */
export type Identity = { id?: string; uniqueName?: string; displayName?: string };

export const ACCESS_ENV = "LINKY_ACCESS";

export function parseScope(raw: string | undefined): WriteScope | null {
  if (raw === undefined || raw.trim() === "") return null;
  try {
    const v = JSON.parse(raw) as { role?: unknown; teamTag?: unknown; team?: unknown; tags?: unknown; leaderTags?: unknown; review?: { exclude?: unknown; project?: unknown }; huProjects?: unknown };
    const role = ROLES.includes(v.role as Role) ? (v.role as Role) : "usuario";
    const teamTag = role !== "usuario" && typeof v.teamTag === "string" && v.teamTag.trim() ? v.teamTag.trim() : undefined;
    const team = role !== "usuario" && Array.isArray(v.team) ? v.team.filter((x): x is string => typeof x === "string" && x.includes("@")) : [];
    const tags = (role === "admin" || role === "owner") && Array.isArray(v.tags) ? v.tags.filter((x): x is string => typeof x === "string" && Boolean(x.trim())) : [];
    const leaderTags = Array.isArray(v.leaderTags) ? v.leaderTags.filter((x): x is string => typeof x === "string" && Boolean(x.trim())).map((x) => x.trim()) : [];
    const r = role !== "usuario" && v.review && typeof v.review === "object" ? v.review : null;
    const review = r
      ? { exclude: Array.isArray(r.exclude) ? r.exclude.filter((x): x is string => typeof x === "string" && Boolean(x.trim())) : [], ...(typeof r.project === "string" && r.project.trim() ? { project: r.project.trim() } : {}) }
      : null;
    const huProjects = Array.isArray(v.huProjects) ? v.huProjects.filter(isPlace).map((x) => ({ organizationUrl: x.organizationUrl.trim(), project: x.project.trim() })) : [];
    return { role, teamTag, team, ...(tags.length ? { tags } : {}), ...(leaderTags.length ? { leaderTags } : {}), ...(review ? { review } : {}), ...(huProjects.length ? { huProjects } : {}) };
  } catch {
    return { role: "usuario", team: [] };
  }
}

const isPlace = (x: unknown): x is HuPlace =>
  Boolean(x) && typeof (x as HuPlace).organizationUrl === "string" && typeof (x as HuPlace).project === "string" && Boolean((x as HuPlace).organizationUrl.trim() && (x as HuPlace).project.trim());

let current: WriteScope | null | undefined;
/** Alcance del proceso (se lee una vez de LINKY_ACCESS). */
export function writeScope(): WriteScope | null {
  if (current === undefined) current = parseScope(process.env[ACCESS_ENV]);
  return current;
}
/** Para pruebas: fija el alcance del proceso (undefined vuelve a leer la variable). */
export function setWriteScope(scope: WriteScope | null | undefined) {
  current = scope;
}

/** Admin y owner trabajan lo de todas las personas. */
export const seesEveryone = (s: WriteScope) => s.role === "admin" || s.role === "owner";
/** Organización comparable: «https://dev.azure.com/Org», «Org.visualstudio.com» u «Org» dan lo mismo. */
export function orgId(org: string): string {
  const s = org.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return (/^dev\.azure\.com\/([^/]+)/.exec(s) ?? /^([^./]+)\.visualstudio\.com/.exec(s))?.[1] ?? s;
}
const sameProject = (a: string, b: string) => norm(a) === norm(b);
/** El proyecto está en la lista (misma organización y mismo nombre). */
export const huPlaceIn = (list: HuPlace[] | undefined, where: Partial<HuPlace> | undefined) =>
  Boolean(where?.organizationUrl && where.project && list?.some((p) => orgId(p.organizationUrl) === orgId(where.organizationUrl!) && sameProject(p.project, where.project!)));

let localHu: HuPlace[] = [];
/** Proyectos con «Puedo crear HU» del CLI y el MCP locales (los carga el CLI de ~/.linky, ver huPermission.ts). */
export function setLocalHuProjects(list: HuPlace[]) {
  localHu = list;
}

/**
 * Crear HU: líder, admin y owner por su rol (owner y el CLI local, además, según su perfil); cualquiera en los proyectos
 * donde activó «Puedo crear HU» (`where`: dónde va la HU; sin él, en alguno).
 */
export function canCreateHu(s: WriteScope | null, profile: { huCreation?: string }, where?: Partial<HuPlace>): boolean {
  const granted = [...(s?.huProjects ?? []), ...(!s || s.role === "owner" ? localHu : [])];
  if (where ? huPlaceIn(granted, where) : granted.length > 0) return true;
  return !s || s.role === "owner" ? profile.huCreation !== "leader_or_third_party_only" : s.role !== "usuario";
}
export const canClose = (s: WriteScope | null) => Boolean(s && s.role !== "usuario");

const norm = (v: unknown) =>
  String(v ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .toLowerCase();

/** System.AssignedTo: objeto de identidad (REST) o texto ("Nombre <correo>", correo o nombre). */
export function assigneeOf(value: unknown): Identity | null {
  if (!value) return null;
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    return { id: o.id ? String(o.id) : undefined, uniqueName: o.uniqueName ? String(o.uniqueName) : undefined, displayName: o.displayName ? String(o.displayName) : undefined };
  }
  const s = String(value).trim();
  if (!s) return null;
  const m = /^(.*)<([^>]+)>\s*$/.exec(s);
  if (m) return { displayName: m[1].trim() || undefined, uniqueName: m[2].trim() };
  return s.includes("@") ? { uniqueName: s } : { displayName: s };
}

/** Misma persona: por id, por correo/usuario o, si a un lado le falta el usuario, por nombre. */
export function samePerson(a: Identity | null, b: Identity | null): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (a.uniqueName && b.uniqueName) return norm(a.uniqueName) === norm(b.uniqueName);
  if (a.id && b.id) return false;
  return Boolean(a.displayName && b.displayName && norm(a.displayName) === norm(b.displayName));
}

export const tagsOf = (fields: Record<string, unknown>) =>
  String(fields["System.Tags"] ?? "")
    .split(";")
    .map(norm)
    .filter(Boolean);

const who = (a: Identity | null) => a?.displayName || a?.uniqueName || "nadie";

const words = (s: string) => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * La etiqueta que nombra a la persona: entre las candidatas, la única cuyas palabras (al menos dos, sin tildes ni
 * mayúsculas) están todas en alguno de sus nombres («DAVIS DIAZ» ↔ «Davis Díaz Mestra» o «davis.diaz@…»). Con ninguna o
 * con varias, ninguna: no se adivina.
 */
export function tagForNames(candidates: string[] | undefined, names: Array<string | null | undefined>): string | undefined {
  const sets = names.filter((n): n is string => Boolean(n?.trim())).map((n) => new Set(words(n.includes("@") ? n.split("@")[0] : n)));
  const found = [...new Map((candidates ?? []).map((t) => [norm(t), t.trim()])).values()].filter((t) => {
    const w = words(t);
    return w.length >= 2 && sets.some((s) => w.every((x) => s.has(x)));
  });
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Su etiqueta de equipo: la que puso el admin o, sin ella, la etiqueta de líder del área que la nombra en Azure. Con
 * `itemTags`, si aún no hay etiqueta, la del item que la nombra («DAVIS DIAZ» en un item de su equipo): así un líder
 * con solo su token trabaja lo de su equipo sin que nadie configure nada.
 */
export function teamTagOf(scope: WriteScope, me: Identity | null, itemTags?: unknown): string | undefined {
  if (scope.role === "usuario") return undefined;
  const names = [me?.displayName, me?.uniqueName];
  return scope.teamTag ?? tagForNames(scope.leaderTags, names) ?? (itemTags === undefined ? undefined : tagForNames(rawTags(itemTags), names));
}
const rawTags = (v: unknown) =>
  String(v ?? "")
    .split(";")
    .map((t) => t.trim())
    .filter(Boolean);
const NO_TAG = "no tienes etiqueta de equipo en Linky (el admin la pone en Personas)";

/** Por qué este item queda fuera del alcance (null: se puede escribir). */
export function outOfScope(scope: WriteScope, me: Identity, id: number, fields: Record<string, unknown>): string | null {
  const assignee = assigneeOf(fields["System.AssignedTo"]);
  if (seesEveryone(scope) || samePerson(assignee, me)) return null;
  if (scope.role !== "usuario") {
    const tag = teamTagOf(scope, me, fields["System.Tags"]);
    if (tag && tagsOf(fields).includes(norm(tag))) return null;
    const team = new Set(scope.team.map(norm));
    if (assignee?.uniqueName && team.has(norm(assignee.uniqueName))) return null;
    return tag
      ? `#${id} está asignado a ${who(assignee)} y no lleva tu etiqueta (${tag}): solo cambias lo tuyo y lo de tu equipo.`
      : `#${id} está asignado a ${who(assignee)}, que no está a tu cargo, y ${NO_TAG}: solo cambias lo tuyo y lo de tu equipo.`;
  }
  return `#${id} está asignado a ${who(assignee)}: solo cambias lo que está asignado a ti.`;
}

export function assertInScope(scope: WriteScope | null, me: Identity, id: number, fields: Record<string, unknown>) {
  if (!scope) return;
  const problem = outOfScope(scope, me, id, fields);
  if (problem) throw new LinkyError(`Fuera de tu alcance: ${problem}`);
}

export const HU_TYPE = /user story|historia|product backlog item|requirement|requerimiento/i;
/** Sin «Puedo crear HU» en ese proyecto: lo que se le dice a la persona. */
export const HU_BY_LEADER = "las HU de este proyecto las crea tu líder: elige una HU existente, pídesela o, si en Azure sí puedes crearlas, activa «Puedo crear HU» en este proyecto.";
const CLOSE_STATE = /^(closed|done|completed|complete|removed|cerrad[oa]|removid[oa]|finalizad[oa])$/i;
const stateBase = (name: string) => name.trim().replace(/^[0-9A-Za-z]{1,2}\s*[.)\-]\s+/, "");

type Patch = Array<{ op: string; path: string; value?: unknown }>;
const fieldIn = (patch: Patch, ref: string) => patch.find((p) => p.op !== "test" && p.path === `/fields/${ref}`)?.value;

/** Revisión al escribir (la hace el cliente de Azure antes de cada creación o cambio). */
export function writeProblem(
  scope: WriteScope,
  me: Identity,
  op: { kind: "create"; type: string; patch: Patch; where?: HuPlace } | { kind: "update"; id: number; patch: Patch; fields: Record<string, unknown> },
): string | null {
  const state = fieldIn(op.patch, "System.State");
  if (typeof state === "string" && CLOSE_STATE.test(stateBase(state)) && !canClose(scope)) return `cerrar (${state}) lo hace el líder del equipo.`;
  if (op.kind === "create") {
    if (HU_TYPE.test(op.type) && scope.role === "usuario" && !huPlaceIn(scope.huProjects, op.where)) return HU_BY_LEADER;
    return assignProblem(scope, me, op.patch, { "System.Tags": fieldIn(op.patch, "System.Tags") });
  }
  const outside = outOfScope(scope, me, op.id, op.fields);
  if (outside) return outside;
  const was = assigneeOf(op.fields["System.AssignedTo"]);
  const now = assigneeOf(fieldIn(op.patch, "System.AssignedTo"));
  if (now && samePerson(was, now)) return null;
  return assignProblem(scope, me, op.patch, { "System.Tags": fieldIn(op.patch, "System.Tags") ?? op.fields["System.Tags"] });
}

/** A quién puede asignar: un usuario, a sí mismo; un líder, a sí mismo o a su equipo (a su cargo, o con su etiqueta en el item). */
function assignProblem(scope: WriteScope, me: Identity, patch: Patch, tags: Record<string, unknown>): string | null {
  const assigned = assigneeOf(fieldIn(patch, "System.AssignedTo"));
  if (!assigned || seesEveryone(scope) || samePerson(assigned, me)) return null;
  if (scope.role === "usuario") return `una Task tuya va asignada a ti, no a ${who(assigned)}.`;
  if (!assigned.uniqueName || scope.team.some((e) => norm(e) === norm(assigned.uniqueName))) return null;
  const tag = teamTagOf(scope, me, tags["System.Tags"]);
  if (tag && tagsOf(tags).includes(norm(tag))) return null;
  return `${who(assigned)} no es de tu equipo: asígnalo a alguien a tu cargo o ponle tu etiqueta${tag ? ` (${tag})` : ` (${NO_TAG})`}.`;
}
