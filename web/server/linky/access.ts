/**
 * Rol de cada persona hacia el CLI y su equipo (ver docs/ROLES-Y-PERMISOS.md).
 *
 * El equipo de un líder se define de dos formas, que se suman:
 * - En la web: las personas activas que el admin puso a su cargo (`leaderId`). Es lo único que decide qué ve de otras
 *   personas (informe de horas del equipo); nadie se agrega solo a un equipo.
 * - En Azure: los items que llevan su etiqueta (`teamTag` en System.Tags, p. ej. «DAVIS DIAZ»), además de los asignados
 *   a las personas de su equipo de la web. Ahí puede actualizar, cambiar de estado, cerrar o borrar.
 * El equipo de admin (y owner) son todas las personas activas, sin más condición.
 *
 * Un líder sin etiqueta puesta usa la única etiqueta de líder del área (las que anotó el admin y las de los demás líderes)
 * que lo nombra, si ningún otro líder la tiene (ver deducedTeamTag). Las lecturas en Azure no dependen de esto: muestran
 * lo que su token puede leer; la etiqueta decide lo que escribe y qué es «su equipo».
 *
 * El CLI recibe el alcance en LINKY_ACCESS (ver agent/lib/azure/scope.ts); el modelo no puede tocar esa variable.
 */
import { tagForNames } from "../../../agent/lib/azure/scope.js";
import { isAdmin, leadsTeam, type Role } from "../../shared/roles.js";
import { areaLeaderTags, reviewSettings } from "../review.js";
import type { Store, UserRow } from "../store/db.js";

/** Con `platformSetting`, también las etiquetas de líder válidas del área (regla E7). */
export type AccessStore = Pick<Store, "userById" | "listUsers"> & Partial<Pick<Store, "platformSetting">>;

/** Personas activas del equipo: las que tiene a cargo un líder, todas para admin, nadie para usuario. */
export async function teamOf(store: AccessStore, who: UserRow): Promise<UserRow[]> {
  if (!leadsTeam(who.role)) return [];
  return (await store.listUsers()).filter((u) => !u.disabledAt && u.id !== who.id && (isAdmin(who) || u.leaderId === who.id));
}

/**
 * Etiqueta de equipo de un líder (o admin) que no la tiene puesta: entre las etiquetas de líder del área que ningún otro
 * líder tiene, la única que nombra a la persona (su nombre, su correo o su cuenta en Azure: «DAVIS DIAZ» ↔ «Davis Díaz»).
 * Sin una sola, ninguna: el admin la pone en Personas.
 */
export function deducedTeamTag(u: UserRow, users: UserRow[], leaderTags: string[]): string | null {
  if (!leadsTeam(u.role) || u.teamTag) return null;
  const taken = new Set(users.filter((x) => x.id !== u.id && !x.disabledAt && x.teamTag).map((x) => x.teamTag!.trim().toLowerCase()));
  return tagForNames(leaderTags.filter((t) => !taken.has(t.trim().toLowerCase())), [u.name, u.email, u.azureAccount]) ?? null;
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
  const tags = isAdmin(u) ? (await store!.listUsers()).filter((x) => !x.disabledAt && x.teamTag && x.id !== u.id).map((x) => x.teamTag!) : [];
  // Revisión Azure del equipo: a quién no revisar y el proyecto del área, iguales en el panel y en el chat.
  const s = store!.platformSetting ? await reviewSettings(store as Pick<Store, "platformSetting">).catch(() => null) : null;
  const review = s && (s.excluir.length || s.proyecto) ? { review: { exclude: s.excluir, ...(s.proyecto ? { project: s.proyecto } : {}) } } : {};
  const teamTag = u.teamTag ?? deducedTeamTag(u, await store!.listUsers(), leaderTags);
  return JSON.stringify({ role, ...(teamTag ? { teamTag } : {}), team, ...(tags.length ? { tags } : {}), ...area, ...review });
}

/** Lo que el asistente necesita saber del rol de la persona (ver ai/system.ts): su equipo, su etiqueta y su líder. */
export type RoleInfo = { role: Role; etiqueta?: string; etiquetaDeducida?: boolean; aCargo: string[]; lider?: string };

export async function roleInfo(store: AccessStore, u: UserRow): Promise<RoleInfo> {
  const users = await store.listUsers();
  const leader = u.leaderId ? users.find((x) => x.id === u.leaderId && !x.disabledAt) : undefined;
  const base = { role: u.role, ...(leader ? { lider: leader.name || leader.email || "" } : {}) };
  if (!leadsTeam(u.role)) return { ...base, aCargo: [] };
  const aCargo = isAdmin(u) ? [] : (await teamOf(store, u)).map((m) => m.name || m.email || "").filter(Boolean);
  const tags = store.platformSetting ? await areaLeaderTags(store as Pick<Store, "platformSetting" | "listUsers">).catch(() => []) : [];
  const deduced = u.teamTag ? null : deducedTeamTag(u, users, tags);
  return { ...base, aCargo, ...(u.teamTag ? { etiqueta: u.teamTag } : deduced ? { etiqueta: deduced, etiquetaDeducida: true } : {}) };
}
