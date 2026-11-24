/** Salida del CLI: stdout lleva solo JSON (lo leen la IA, el MCP y la web); avisos y bienvenida van por stderr. */
export function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}
