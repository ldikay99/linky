/**
 * Rol de cada persona hacia el CLI y su equipo (ver docs/ROLES-Y-PERMISOS.md).
 *
 * Un líder no necesita que nadie le configure nada: lee y escribe lo que su token puede en Azure. «Su equipo» solo filtra:
 * - En Azure, lo que lleva la etiqueta con su nombre («DAVIS DIAZ» en System.Tags, ver leaderTag).
 * - En Linky, quienes lo eligieron como su líder (`leaderId`, lo pone cada persona). Es lo único que le deja ver las horas
 *   de alguien.
 * El equipo de admin (y owner) son todas las personas activas.
 *
 * El CLI recibe el alcance en LINKY_ACCESS (ver agent/lib/azure/scope.ts); el modelo no puede tocar esa variable.
 */
import { nameTags } from "../../../agent/lib/azure/explore.js";
import { tagForNames } from "../../../agent/lib/azure/scope.js";
import { isAdmin, leadsTeam, type Role } from "../../shared/roles.js";
import { areaLeaderTags, reviewSettings } from "../review.js";
import type { Store, UserRow } from "../store/db.js";

/** Con `platformSetting`, también las etiquetas de líder válidas del área (regla E7). */
export type AccessStore = Pick<Store, "userById" | "listUsers"> & Partial<Pick<Store, "platformSetting">>;

/** Personas activas del equipo: las que eligieron a este líder, todas para admin, nadie para usuario. */
export async function teamOf(store: AccessStore, who: UserRow): Promise<UserRow[]> {
  if (!leadsTeam(who.role)) return [];
  return (await store.listUsers()).filter((u) => !u.disabledAt && u.id !== who.id && (isAdmin(who) || u.leaderId === who.id));
}

/**
 * La etiqueta de un líder (o admin) en Azure: la única del área que lo nombra (su nombre, su correo o su cuenta en Azure:
 * «DAVIS DIAZ» ↔ «Davis Díaz»). Sin ella, la que forma su nombre, si es una sola; con varias, ninguna: la decide lo que
 * haya en Azure (ver teamTagOf en agent/lib/azure/scope.ts).
 */
export function leaderTag(u: UserRow, leaderTags: string[]): string | null {
  if (!leadsTeam(u.role)) return null;
  const own = nameTags(u.name);
  return tagForNames(leaderTags, [u.name, u.email, u.azureAccount]) ?? (own.length === 1 ? own[0] : null);
}

/** Valor de LINKY_ACCESS para el CLI de la persona. Sin la cuenta (borrada o desactivada entre tanto), el más estrecho. */
export async function accessEnv(store: AccessStore | undefined, userId: string): Promise<string> {
  const u = store ? await store.userById(userId) : null;
  const role: Role = u && !u.disabledAt ? u.role : "usuario";
  // Sin cuenta activa, el alcance más estrecho: ni siquiera las etiquetas del área.
  const leaderTags = u && !u.disabledAt && store?.platformSetting ? await areaLeaderTags(store as Pick<Store, "platformSetting" | "listUsers">).catch(() => []) : [];
  // «Puedo crear HU»: solo los proyectos donde Azure ya lo permitió (los pendientes de comprobar no cuentan).
  const hu = u && !u.disabledAt ? (u.huProjects ?? []).filter((g) => g.estado === "activo").map((g) => ({ organizationUrl: g.org, project: g.proyecto })) : [];
  const area = { ...(leaderTags.length ? { leaderTags } : {}), ...(hu.length ? { huProjects: hu } : {}) };
  if (!u || !leadsTeam(role)) return JSON.stringify({ role, ...area });
  // Su correo de Linky y, si el admin la vinculó, su cuenta en Azure.
  const team = [...new Set((await teamOf(store!, u)).flatMap((m) => [m.email, m.azureAccount]).filter((e): e is string => Boolean(e)))];
  // Admin: las etiquetas de todos los líderes, para ver quién etiqueta a cada uno.
  const tags = isAdmin(u) ? [...new Set([...leaderTags, ...(await store!.listUsers()).filter((x) => !x.disabledAt && x.role === "lider").flatMap((x) => leaderTag(x, leaderTags) ?? [])])] : [];
  // Revisión Azure del equipo: a quién no revisar y el proyecto del área, iguales en el panel y en el chat.
  const s = store!.platformSetting ? await reviewSettings(store as Pick<Store, "platformSetting">).catch(() => null) : null;
  const review = s && (s.excluir.length || s.proyecto) ? { review: { exclude: s.excluir, ...(s.proyecto ? { project: s.proyecto } : {}) } } : {};
  const teamTag = leaderTag(u, leaderTags);
  return JSON.stringify({ role, ...(teamTag ? { teamTag } : {}), team, ...(tags.length ? { tags } : {}), ...area, ...review });
}

/** Lo que el asistente necesita saber del rol de la persona (ver ai/system.ts): su etiqueta en Azure y el líder que eligió. */
export type RoleInfo = { role: Role; etiqueta?: string; lider?: string };

export async function roleInfo(store: AccessStore, u: UserRow): Promise<RoleInfo> {
  const leader = u.leaderId ? await store.userById(u.leaderId) : null;
  const base = { role: u.role, ...(leader && !leader.disabledAt ? { lider: leader.name || leader.email || "" } : {}) };
  if (!leadsTeam(u.role)) return base;
  const tags = store.platformSetting ? await areaLeaderTags(store as Pick<Store, "platformSetting" | "listUsers">).catch(() => []) : [];
  const etiqueta = leaderTag(u, tags);
  return { ...base, ...(etiqueta ? { etiqueta } : {}) };
}
