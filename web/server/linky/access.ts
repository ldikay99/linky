/**
 * Rol de área de cada persona hacia el CLI y su equipo (ver docs/ROLES-Y-PERMISOS.md).
 *
 * El equipo de un scrum o líder se define de dos formas, que se suman:
 * - En la web: las personas activas que el admin puso a su cargo (`leaderId`). Es lo único que decide qué ve de otras
 *   personas (informe de horas del equipo); nadie se agrega solo a un equipo.
 * - En Azure: los items que llevan su etiqueta (`teamTag` en System.Tags, p. ej. «DAVIS DIAZ»), además de los asignados
 *   a las personas de su equipo de la web. Ahí puede actualizar, cambiar de estado, cerrar o borrar.
 *
 * El CLI recibe el alcance en LINKY_ACCESS (ver agent/lib/azure/scope.ts); el modelo no puede tocar esa variable.
 */
import { leadsTeam, type Tenancy } from "../../shared/roles.js";
import type { Store, UserRow } from "../store/db.js";

export type AccessStore = Pick<Store, "userById" | "listUsers">;

/** Personas activas a cargo de un scrum o líder (vacío para usuario). */
export async function teamOf(store: AccessStore, leader: UserRow): Promise<UserRow[]> {
  if (!leadsTeam(leader.areaRole)) return [];
  return (await store.listUsers()).filter((u) => u.leaderId === leader.id && !u.disabledAt && u.id !== leader.id);
}

/**
 * Valor de LINKY_ACCESS para el CLI de la persona. Vacío en modo single (rige su perfil, como en el CLI). Sin la
 * cuenta (borrada entre tanto), el alcance más estrecho.
 */
export async function accessEnv(store: AccessStore | undefined, tenancy: Tenancy, userId: string): Promise<string> {
  if (tenancy !== "multi") return "";
  const u = store ? await store.userById(userId) : null;
  if (!u || u.disabledAt || !leadsTeam(u.areaRole)) return JSON.stringify({ role: u && !u.disabledAt ? u.areaRole : "usuario" });
  const team = (await teamOf(store!, u)).map((m) => m.email).filter((e): e is string => Boolean(e));
  return JSON.stringify({ role: u.areaRole, ...(u.teamTag ? { teamTag: u.teamTag } : {}), team });
}
