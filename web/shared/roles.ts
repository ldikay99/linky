/**
 * Roles y lo que cada uno puede usar, iguales en el servidor (que lo exige con 403/409) y en la interfaz (que solo
 * muestra lo permitido). Detalle en docs/ROLES-Y-PERMISOS.md.
 *
 * Una sola escala, de más a menos:
 * - owner: quien instaló Linky en su equipo (modo single). Puede lo mismo que admin; ninguna otra cuenta lo cambia.
 * - admin: gestiona las cuentas y ve y trabaja lo de todas las personas.
 * - lider: ve y trabaja en Azure todo lo que su token permite, sin configurar nada en Linky.
 * - usuario: solo lo suyo.
 */
export const ROLES = ["owner", "admin", "lider", "usuario"] as const;
export type Role = (typeof ROLES)[number];
export type Tenancy = "single" | "multi";
/** Modo de permiso de cada persona: normal (pide para borrar y para lo riesgoso) o total (solo para borrar). */
export const PERMISSION_MODES = ["normal", "total"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** Los que el admin asigna (owner no se asigna: es quien instaló). */
export const ASSIGNABLE_ROLES = ["admin", "lider", "usuario"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", lider: "Líder", usuario: "Usuario" };

/** Owner tiene los permisos de admin. */
export const isAdmin = (u: { role: Role }) => u.role === "admin" || u.role === "owner";

/** Personas (cuentas, auditoría y accesos a secretos): admin, y solo en modo multi (en single no hay otras cuentas). */
export const canManagePeople = (u: { role: Role }, tenancy: Tenancy) => tenancy === "multi" && isAdmin(u);

/** Trabaja lo de otras personas en Azure (lo que su token permita): todos menos usuario. */
export const leadsTeam = (r: Role) => r !== "usuario";

/** Lo que permite cada rol en Azure y en la web. */
export const roleCan = (r: Role) => ({
  /** Crear HU, propias o para alguien de su equipo (usuario: elige una HU existente). */
  createHu: leadsTeam(r),
  /** Cerrar HU y Tasks (las propias y las de su equipo). */
  close: leadsTeam(r),
  /** Escribir en items de su equipo, además de los suyos. */
  teamWrites: leadsTeam(r),
  /** Ver las horas de su equipo y quién lo etiqueta en Azure. */
  teamView: leadsTeam(r),
  /** Su equipo son todas las personas. */
  everyone: isAdmin({ role: r }),
});

/** Pide a su líder lo que su rol no hace (HU, cierres, sprints): todos menos admin y owner, que ya lo hacen. */
/** Cualquier rol puede pedirle a un líder (el suyo o el que elija). */
export const asksLeader = (_r: Role) => true;

/** Herramientas del chat que no recibe un usuario (las de equipo). */
export const TEAM_TOOLS = ["equipo_horas", "azure_team", "report_team_review"] as const;
