/**
 * Contrato de salida del CLI (lo leen la IA por MCP, la web y quien lo ejecuta a mano):
 *
 * - stdout lleva siempre UN objeto JSON. Avisos de progreso y la bienvenida del onboarding van por stderr.
 *   Única excepción: `welcome` imprime el logo tal cual (se muestra dentro de un bloque de código).
 * - Éxito: el objeto del comando. Claves comunes con el mismo nombre en todos los comandos:
 *     avisos     string[]  lo que la persona debe saber, no impide seguir
 *     blockers   string[]  lo que impide aplicar (código de salida 1)
 *     errores    fuentes que no cargaron (objeto o lista) cuando el resto sí
 *     siguiente  string    el paso o comando exacto que sigue
 *     nota / mensaje       texto informativo
 * - Error: `{ "ok": false, "error": "<qué pasó y cómo arreglarlo>", "siguiente"?: "<comando exacto>" }` y código 1.
 * - Ayuda: `{ "uso": "<texto>" }`; subcomando desconocido: error con `uso`.
 */
import { safeErrorText } from "../security/redact.js";

export function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

/** Error esperado con el comando exacto que lo arregla. */
export class LinkyError extends Error {
  constructor(
    message: string,
    readonly siguiente?: string,
  ) {
    super(message);
    this.name = "LinkyError";
  }
}

/** Primer comando de Linky citado en un mensaje (hasta el punto, paréntesis, " o " o "→" que lo cierra). */
const COMMAND_IN_TEXT = /npm run linky -- (?:(?![.;)](?:\s|$)|\s+o\s|\s+\(|\s+→)[^\n])+/;

export type CliErrorOutput = { ok: false; error: string; siguiente?: string; uso?: string };

/** Forma JSON de un error: mensaje sin datos sensibles y, si lo hay, el comando que lo arregla. */
export function errorOutput(e: unknown): CliErrorOutput {
  const error = safeErrorText(e).trim() || "Error desconocido.";
  const siguiente = e instanceof LinkyError && e.siguiente ? e.siguiente : COMMAND_IN_TEXT.exec(error)?.[0]?.trim();
  return siguiente ? { ok: false, error, siguiente } : { ok: false, error };
}

export function printError(e: unknown): void {
  printJson(errorOutput(e));
  process.exitCode = 1;
}

/** Ayuda de un comando. Con un subcomando desconocido es un error (código 1). */
export function printUsage(uso: string, unknownSub?: string): void {
  if (unknownSub) {
    printJson({ ok: false, error: `Comando desconocido: ${unknownSub}. Revisa el uso.`, uso } satisfies CliErrorOutput);
    process.exitCode = 1;
  } else printJson({ uso });
}
