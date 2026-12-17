/** Un modelo simulado que contesta las revisiones de uso (server/uso/revision.ts). Por defecto, todo está bien. `pedido` y `salida` dicen solo la categoría. */
const usage = (n: number) => ({ inputTokens: { total: n, noCache: n, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } });

export type Revisa = { pedido?: (prompt: string) => string; salida?: (prompt: string) => string; recuerdos?: (prompt: string) => string; otro?: (prompt: string, system: string) => string; tokens?: number };
export type Vista = { tipo: "pedido" | "salida" | "recuerdos" | "otro"; prompt: string };

/** doGenerate para MockLanguageModelV4. `vistas` junta lo que se le preguntó, en orden. */
export function revisor(r: Revisa = {}, vistas: Vista[] = []) {
  return async (o: { prompt: Array<{ role: string; content: unknown }> }) => {
    const system = String(o.prompt.find((m) => m.role === "system")?.content ?? "");
    const prompt = o.prompt.filter((m) => m.role === "user").flatMap((m) => m.content as Array<{ text?: string }>).map((p) => p.text ?? "").join("\n");
    const tipo = /Clasificas el último mensaje/.test(system) ? "pedido" : /Revisas un texto que está por/.test(system) ? "salida" : /guarda recuerdos/.test(system) ? "recuerdos" : "otro";
    vistas.push({ tipo, prompt });
    // Con la clave de la consulta y en el formato exacto, como contesta un proveedor; «!» al comienzo: la respuesta tal cual.
    const clave = /Clave de esta consulta: (\w+)/.exec(prompt)?.[1] ?? "";
    const forma = (dicho: string, campo: string) => (dicho.startsWith("!") ? dicho.slice(1) : `clave: ${clave}\n${campo}: ${dicho}`);
    const text =
      tipo === "pedido"
        ? forma(r.pedido?.(prompt) ?? "trabajo es", "categoria")
        : tipo === "salida"
          ? forma(r.salida?.(prompt) ?? "bien", "veredicto")
          : tipo === "recuerdos"
            ? (r.recuerdos?.(prompt) ?? "ninguno")
            : (r.otro?.(prompt, system) ?? "");
    return { content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, usage: usage(r.tokens ?? 1), warnings: [] } as never;
  };
}
