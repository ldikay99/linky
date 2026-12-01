/**
 * Política de contraseñas de la web, la misma en la interfaz y en el servidor.
 */
import { PASSWORD_MAX, PASSWORD_MIN } from "./limits.js";
import { MSG } from "./messages.js";

export { PASSWORD_MAX, PASSWORD_MIN };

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
]);

/**
 * Política mínima (NIST SP 800-63B): largo de 12 a 128, sin reglas de composición; no puede ser una contraseña común,
 * una repetición de pocos caracteres ni contener el correo o el nombre de la persona.
 * Devuelve el motivo del rechazo o null si se acepta.
 */
export function passwordProblem(password: string, who: { email?: string | null; name?: string | null } = {}): "corta" | "larga" | "comun" | "personal" | null {
  const p = password.normalize("NFKC");
  const chars = [...p];
  if (chars.length < PASSWORD_MIN) return "corta";
  if (chars.length > PASSWORD_MAX) return "larga";
  const lower = p.toLowerCase();
  if (COMMON.has(lower) || new Set(chars).size <= 3) return "comun";
  const parts = [who.email?.split("@")[0], ...(who.name ?? "").split(/\s+/)].map((s) => s?.trim().toLowerCase() ?? "").filter((s) => s.length >= 4);
  if (parts.some((s) => lower.includes(s))) return "personal";
  return null;
}

export const passwordMessage = (problem: NonNullable<ReturnType<typeof passwordProblem>>) =>
  ({ corta: MSG.passwordShort, larga: MSG.passwordLong, comun: MSG.passwordCommon, personal: MSG.passwordPersonal })[problem];
