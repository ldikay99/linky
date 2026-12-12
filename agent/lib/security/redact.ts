/**
 * Texto de un error apto para mostrarse (salida JSON del CLI, stderr, respuesta MCP). Los errores de red de
 * Playwright y de fetch pueden traer cabeceras: se quitan las líneas con cookies o autorización y se enmascaran
 * credenciales sueltas (Basic/Bearer) y la clave de una dirección iCal secreta de Google Calendar.
 */
const SENSITIVE_LINE = /cookie|authorization|\bSID=|PSID/i;
const CREDENTIAL = /\b(Basic|Bearer)\s+[A-Za-z0-9+/=._~-]{8,}/gi;
const ICAL_KEY = /\bprivate-[A-Za-z0-9]{8,}/g;

export function safeErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message || e.name : String(e);
  return raw
    .split(/\r?\n/)
    .filter((line) => !SENSITIVE_LINE.test(line))
    .map((line) => line.replace(CREDENTIAL, "$1 [REDACTADO]").replace(ICAL_KEY, "private-[REDACTADO]"))
    .join("\n");
}

/** Primera línea segura del error (para listas de errores y avisos). */
export function errorLine(e: unknown, max = 300): string {
  return safeErrorText(e).split("\n")[0].slice(0, max);
}
