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
 * El CLI recibe el alcance en LINKY_ACCESS (ver agent/lib/azure/scope.ts); el modelo no puede tocar esa variable.
 */
import { isAdmin, leadsTeam, type Role } from "../../shared/roles.js";
import type { Store, UserRow } from "../store/db.js";

export type AccessStore = Pick<Store, "userById" | "listUsers">;

/** Personas activas del equipo: las que tiene a cargo un líder, todas para admin, nadie para usuario. */
export async function teamOf(store: AccessStore, who: UserRow): Promise<UserRow[]> {
  if (!leadsTeam(who.role)) return [];
  return (await store.listUsers()).filter((u) => !u.disabledAt && u.id !== who.id && (isAdmin(who) || u.leaderId === who.id));
}

/** Valor de LINKY_ACCESS para el CLI de la persona. Sin la cuenta (borrada o desactivada entre tanto), el más estrecho. */
export async function accessEnv(store: AccessStore | undefined, userId: string): Promise<string> {
  const u = store ? await store.userById(userId) : null;
  const role: Role = u && !u.disabledAt ? u.role : "usuario";
  if (!u || !leadsTeam(role)) return JSON.stringify({ role });
  const team = (await teamOf(store!, u)).map((m) => m.email).filter((e): e is string => Boolean(e));
  // Admin: las etiquetas de todos los líderes, para ver quién etiqueta a cada uno.
  const tags = isAdmin(u) ? (await store!.listUsers()).filter((x) => !x.disabledAt && x.teamTag && x.id !== u.id).map((x) => x.teamTag!) : [];
  return JSON.stringify({ role, ...(u.teamTag ? { teamTag: u.teamTag } : {}), team, ...(tags.length ? { tags } : {}) });
}
