/**
 * Errores del CLI de Linky convertidos en mensajes para la persona: primera línea útil, sin rutas, trazas ni comandos
 * (en la web, lo que el CLI pide ejecutar se hace con botones).
 */
import { MSG } from "../../shared/messages.js";

/** Instrucciones del CLI ("ejecuta npm run linky -- …"): en la web se usan botones. */
export const CLI_HINT = /npm run|linky --/;

/** Mensaje corto y seguro a partir de un error del CLI: primera línea útil, sin rutas, trazas ni comandos. */
export function cliError(text: string): string {
  if (/Tiempo agotado/.test(text)) return MSG.timeout;
  let line = "";
  try {
    const j = JSON.parse(text) as { error?: string; errors?: string[] };
    line = j.error ?? j.errors?.[0] ?? "";
  } catch {
    line = text.split("\n").find((l) => l.trim() && !/^\s+at /.test(l)) ?? "";
  }
  line = line
    .replace(/^(Error|TypeError|RangeError):\s*/, "")
    .replace(/[A-Za-z]:\\[^\s"']+|\/(?:home|Users|tmp|app|data|var)\/[^\s"']+/g, "…") // rutas internas
    // Instrucciones del CLI ("ejecuta npm run linky -- …"): en la web se usan botones.
    .replace(/\s*[:;,(]?\s*(?:ejecuta|corre|usa|run)?\s*(?:primero\s*)?(?:npm run|linky --)[^.)]*[.)]?/gi, "")
    .trim();
  if (!line) return MSG.internal;
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
}
