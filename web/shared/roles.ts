/**
 * Roles y lo que cada uno puede usar, iguales en el servidor (que lo exige con 403/409) y en la interfaz (que solo
 * muestra lo permitido). Detalle en docs/ROLES-Y-PERMISOS.md.
 */
export type Role = "owner" | "admin" | "member";
export type Tenancy = "single" | "multi";

/** La dueña del equipo (modo single) tiene los permisos de admin. */
export const isAdmin = (u: { role: Role }) => u.role === "admin" || u.role === "owner";

/** Personas (cuentas, auditoría y accesos a secretos): admin, y solo en modo multi (en single no hay otras cuentas). */
export const canManagePeople = (u: { role: Role }, tenancy: Tenancy) => tenancy === "multi" && isAdmin(u);

/**
 * Registrar repositorios lee carpetas del equipo donde corre el servidor: solo en modo single (el equipo de la persona).
 * En multi serían carpetas del servidor, no de la persona.
 */
export const canScanRepos = (tenancy: Tenancy) => tenancy === "single";
