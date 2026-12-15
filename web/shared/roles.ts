/**
 * Roles y lo que cada uno puede usar, iguales en el servidor (que lo exige con 403/409) y en la interfaz (que solo
 * muestra lo permitido). Detalle en docs/ROLES-Y-PERMISOS.md.
 *
 * Dos ejes:
 * - Rol de plataforma (owner, admin, member): qué administra en la web.
 * - Rol de área (usuario, scrum, lider): qué hace en Azure y qué ve de su equipo. Solo lo asigna el admin y rige en
 *   modo multi; en modo single la persona es su propia admin y rige su perfil, como en el CLI.
 */
export type Role = "owner" | "admin" | "member";
export type Tenancy = "single" | "multi";
/** Modo de permiso de cada persona: normal (pide para borrar y para lo riesgoso) o total (solo para borrar). */
export const PERMISSION_MODES = ["normal", "total"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const AREA_ROLES = ["usuario", "scrum", "lider"] as const;
export type AreaRole = (typeof AREA_ROLES)[number];

export const AREA_ROLE_LABEL: Record<AreaRole, string> = { usuario: "Usuario", scrum: "Scrum", lider: "Líder" };

/** La dueña del equipo (modo single) tiene los permisos de admin. */
export const isAdmin = (u: { role: Role }) => u.role === "admin" || u.role === "owner";

/** Personas (cuentas, auditoría y accesos a secretos): admin, y solo en modo multi (en single no hay otras cuentas). */
export const canManagePeople = (u: { role: Role }, tenancy: Tenancy) => tenancy === "multi" && isAdmin(u);

/** Scrum y líder tienen equipo: lo que lleva su etiqueta en Azure y las personas que el admin puso a su cargo. */
export const leadsTeam = (r: AreaRole) => r === "scrum" || r === "lider";

/** Lo que permite cada rol de área en Azure y en la web. */
export const areaCan = (r: AreaRole) => ({
  /** Crear HU (usuario: elige una HU existente). */
  createHu: leadsTeam(r),
  /** Cerrar HU y Tasks (las propias y las de su equipo). */
  close: leadsTeam(r),
  /** Escribir en items de su equipo, además de los suyos. */
  teamWrites: leadsTeam(r),
  /** Ver el informe de horas de su equipo (solo de su equipo). */
  teamView: leadsTeam(r),
});

/** Rol de área que rige: en modo single no hay rol de área (null: rige el perfil, como en el CLI). */
export const effectiveAreaRole = (u: { areaRole: AreaRole }, tenancy: Tenancy): AreaRole | null => (tenancy === "multi" ? u.areaRole : null);

/** Herramientas del chat que solo reciben scrum y líder (las de su equipo). */
export const TEAM_TOOLS = ["equipo_horas"] as const;
