/** Un modelo simulado que contesta las revisiones de uso (server/uso/revision.ts). Por defecto, todo está bien. */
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
    const text = tipo === "pedido" ? (r.pedido?.(prompt) ?? "trabajo es") : tipo === "salida" ? (r.salida?.(prompt) ?? "bien") : tipo === "recuerdos" ? (r.recuerdos?.(prompt) ?? "ninguno") : (r.otro?.(prompt, system) ?? "");
    return { content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, usage: usage(r.tokens ?? 1), warnings: [] } as never;
  };
}
