/**
 * Alcance de escritura en Azure según el rol de área (ver docs/ROLES-Y-PERMISOS.md).
 *
 * La web en modo multi lo fija por persona y lo pasa al CLI en la variable LINKY_ACCESS (el modelo no la puede tocar):
 * - usuario: escribe solo en lo asignado a su usuario de Azure; no crea HU ni cierra.
 * - scrum y lider: además, en lo de su equipo, y pueden crear HU y cerrar. Su equipo es lo que lleva su etiqueta
 *   (System.Tags, p. ej. «DAVIS DIAZ») o lo asignado a una persona que el admin puso a su cargo.
 *
 * Sin LINKY_ACCESS (CLI y MCP locales, web en modo single) no hay alcance: rigen el perfil y el PAT de la persona.
 * Una variable presente pero ilegible cuenta como `usuario` sin equipo (falla cerrado).
 */
import { LinkyError } from "../cli/output.js";

export const AREA_ROLES = ["usuario", "scrum", "lider"] as const;
export type AreaRole = (typeof AREA_ROLES)[number];

/** teamTag: etiqueta de Azure del scrum o líder. team: correos de las personas a su cargo. */
export type WriteScope = { role: AreaRole; teamTag?: string; team: string[] };
/** Usuario de la credencial (connectionData). */
export type Identity = { id?: string; uniqueName?: string; displayName?: string };

export const ACCESS_ENV = "LINKY_ACCESS";

export function parseScope(raw: string | undefined): WriteScope | null {
  if (raw === undefined || raw.trim() === "") return null;
  try {
    const v = JSON.parse(raw) as { role?: unknown; teamTag?: unknown; team?: unknown };
    const role = AREA_ROLES.includes(v.role as AreaRole) ? (v.role as AreaRole) : "usuario";
    const teamTag = role !== "usuario" && typeof v.teamTag === "string" && v.teamTag.trim() ? v.teamTag.trim() : undefined;
    const team = role !== "usuario" && Array.isArray(v.team) ? v.team.filter((x): x is string => typeof x === "string" && x.includes("@")) : [];
    return { role, teamTag, team };
  } catch {
    return { role: "usuario", team: [] };
  }
}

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

export const canCreateHu = (s: WriteScope) => s.role !== "usuario";
export const canClose = (s: WriteScope | null) => s?.role === "scrum" || s?.role === "lider";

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

/** Por qué este item queda fuera del alcance (null: se puede escribir). */
export function outOfScope(scope: WriteScope, me: Identity, id: number, fields: Record<string, unknown>): string | null {
  const assignee = assigneeOf(fields["System.AssignedTo"]);
  if (samePerson(assignee, me)) return null;
  if (scope.role !== "usuario") {
    if (scope.teamTag && tagsOf(fields).includes(norm(scope.teamTag))) return null;
    const team = new Set(scope.team.map(norm));
    if (assignee?.uniqueName && team.has(norm(assignee.uniqueName))) return null;
    return `#${id} está asignado a ${who(assignee)} y no lleva tu etiqueta${scope.teamTag ? ` (${scope.teamTag})` : ""}: solo cambias lo tuyo y lo de tu equipo.`;
  }
  return `#${id} está asignado a ${who(assignee)}: solo cambias lo que está asignado a ti.`;
}

export function assertInScope(scope: WriteScope | null, me: Identity, id: number, fields: Record<string, unknown>) {
  if (!scope) return;
  const problem = outOfScope(scope, me, id, fields);
  if (problem) throw new LinkyError(`Fuera de tu alcance: ${problem}`);
}

const HU_TYPE = /user story|historia|product backlog item|requirement|requerimiento/i;
const CLOSE_STATE = /^(closed|done|completed|complete|removed|cerrad[oa]|removid[oa]|finalizad[oa])$/i;
const stateBase = (name: string) => name.trim().replace(/^[0-9A-Za-z]{1,2}\s*[.)\-]\s+/, "");

type Patch = Array<{ op: string; path: string; value?: unknown }>;
const fieldIn = (patch: Patch, ref: string) => patch.find((p) => p.op !== "test" && p.path === `/fields/${ref}`)?.value;

/** Revisión al escribir (la hace el cliente de Azure antes de cada creación o cambio). */
export function writeProblem(
  scope: WriteScope,
  me: Identity,
  op: { kind: "create"; type: string; patch: Patch } | { kind: "update"; id: number; patch: Patch; fields: Record<string, unknown> },
): string | null {
  const state = fieldIn(op.patch, "System.State");
  if (typeof state === "string" && CLOSE_STATE.test(stateBase(state)) && !canClose(scope)) return `cerrar (${state}) lo hace el scrum o el líder del equipo.`;
  if (op.kind === "create") {
    if (HU_TYPE.test(op.type) && !canCreateHu(scope)) return "las HU las crea el scrum o el líder del equipo; elige una HU existente.";
    const assigned = assigneeOf(fieldIn(op.patch, "System.AssignedTo"));
    if (scope.role === "usuario" && assigned && !samePerson(assigned, me)) return `una Task tuya va asignada a ti, no a ${who(assigned)}.`;
    return null;
  }
  return outOfScope(scope, me, op.id, op.fields);
}
