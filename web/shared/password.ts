/**
 * Política de contraseñas de la web, la misma en la interfaz y en el servidor.
 */
import { PASSWORD_MAX, PASSWORD_MIN, PASSWORD_MIN_ADMIN } from "./limits.js";
import { MSG } from "./messages.js";
import { isAdmin, type Role } from "./roles.js";

export { PASSWORD_MAX, PASSWORD_MIN, PASSWORD_MIN_ADMIN };

/** Largo mínimo según el rol de la cuenta. */
export const passwordMin = (role?: Role) => (role && isAdmin({ role }) ? PASSWORD_MIN_ADMIN : PASSWORD_MIN);

/** Contraseñas demasiado comunes (las más usadas en filtraciones, en español e inglés). */
const COMMON = new Set([
  "123456789012",
  "contraseña123",
  "contrasena123",
  "password1234",
  "passwordpassword",
  "qwertyuiopas",
  "administrador",
  "administrator",
  "iloveyou1234",
  "colombia1234",
  "bienvenido123",
  "linkylinky12",
  "12345678",
  "123456789",
  "1234567890",
  "87654321",
  "11223344",
  "password",
  "password1",
  "password123",
  "contraseña",
  "contrasena",
  "contraseña1",
  "contrasena1",
  "qwertyui",
  "qwerty123",
  "qwertyuiop",
  "asdfghjkl",
  "1q2w3e4r",
  "abcd1234",
  "abc12345",
  "iloveyou",
  "colombia",
  "colombia1",
  "colombia123",
  "bienvenido",
  "bienvenido1",
  "bienvenida",
  "temporal",
  "temporal1",
  "temporal123",
  "admin123",
  "admin1234",
  "linktic123",
  "linktic2026",
  "linky123",
  "linky1234",
  "diciembre2026",
  "diciembre",
]);

/**
 * Política mínima (NIST SP 800-63B): de 8 a 128 caracteres (12 para owner y admin), sin reglas de composición; no puede ser una contraseña común,
 * una repetición de pocos caracteres ni contener el correo o el nombre de la persona.
 * Devuelve el motivo del rechazo o null si se acepta.
 */
export function passwordProblem(password: string, who: { email?: string | null; name?: string | null; role?: Role } = {}): "corta" | "larga" | "comun" | "personal" | null {
  const p = password.normalize("NFKC");
  const chars = [...p];
  if (chars.length < passwordMin(who.role)) return "corta";
  if (chars.length > PASSWORD_MAX) return "larga";
  const lower = p.toLowerCase();
  if (COMMON.has(lower) || new Set(chars).size <= 3) return "comun";
  const parts = [who.email?.split("@")[0], ...(who.name ?? "").split(/\s+/)].map((s) => s?.trim().toLowerCase() ?? "").filter((s) => s.length >= 4);
  if (parts.some((s) => lower.includes(s))) return "personal";
  return null;
}

export const passwordMessage = (problem: NonNullable<ReturnType<typeof passwordProblem>>, role?: Role) =>
  ({ corta: MSG.passwordShort(passwordMin(role)), larga: MSG.passwordLong, comun: MSG.passwordCommon, personal: MSG.passwordPersonal })[problem];
