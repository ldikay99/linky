/**
 * Claude 5.5 (Haiku, Sonnet, Opus): lo que Linky le envía a Anthropic, leído del cuerpo de la petición con un fetch simulado
 * (sin red ni créditos). Ninguna llamada lleva lo que esos modelos rechazan con 400 (temperatura, herramienta forzada, pensar
 * apagado, prefill), cada modelo lleva su esfuerzo y el chat marca su caché en lo que se repite.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText, jsonSchema, Output, tool, type LanguageModel } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CACHE, effortFor, parseEffort, withEffort } from "../server/ai/claude.js";
import { BASE_TOOLS, FIND_TOOL, showOnly } from "../server/ai/select.js";
import { systemParts, systemPrompt } from "../server/ai/system.js";
import { intencionDe } from "../server/uso/revision.js";

type Body = Record<string, unknown> & { tools?: Array<Record<string, unknown>>; system?: Array<Record<string, unknown>> };

function claude(modelId: string, effort = effortFor(modelId)): { model: LanguageModel; bodies: Body[] } {
  const bodies: Body[] = [];
  const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Body);
    const message = { id: "msg_1", type: "message", role: "assistant", model: modelId, content: [{ type: "text", text: "clave: x\ncategoria: trabajo es" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
    return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  const p = createAnthropic({ apiKey: "sk-ant-prueba-1234567890abcdefghij", fetch });
  return { model: withEffort(p(modelId), effort), bodies };
}

const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const noRejected = (b: Body) => {
  expect(b.temperature).toBeUndefined();
  expect(b.top_p).toBeUndefined();
  expect(b.top_k).toBeUndefined();
  expect((b.tool_choice as { type?: string } | undefined)?.type ?? "auto").toMatch(/^(auto|none)$/);
  expect((b.messages as Array<{ role: string }>).at(-1)?.role).toBe("user");
};

describe("Claude 5.5: lo que se envía", () => {
  it("el esfuerzo sale del modelo y el entorno lo cambia para todos o por modelo", () => {
    expect(effortFor("claude-sonnet-5-5")).toBe("low");
    expect(effortFor("claude-otro")).toBeUndefined();
    const env = parseEffort("medium, claude-opus-5-5=high, claude-haiku-5-5=nada");
    expect(effortFor("claude-opus-5-5", env)).toBe("high");
    expect(effortFor("claude-haiku-5-5", env)).toBe("medium");
    expect(parseEffort("")).toEqual([]);
  });

  it.each(MODELS)("%s: el chat lleva su esfuerzo y la caché en las herramientas de base, las instrucciones fijas y la conversación", async (id) => {
    const { model, bodies } = claude(id);
    const { fijo, resto } = systemParts({ userName: "Ana", today: "2026-12-18", timeZone: "America/Bogota", tools: ["azure_board"] });
    const tools = Object.fromEntries([...BASE_TOOLS.slice(0, 3), "azure_board"].map((n) => [n, tool({ description: n, inputSchema: jsonSchema<Record<string, unknown>>({ type: "object", properties: {} }) })]));
    await generateText({
      model: showOnly(model, () => [...BASE_TOOLS.slice(0, 3), "azure_board"]),
      system: [
        { role: "system", content: fijo, providerOptions: CACHE },
        { role: "system", content: resto },
      ],
      messages: [{ role: "user", content: "¿qué tengo en el sprint?" }],
      tools,
      temperature: 0,
      providerOptions: CACHE,
    });
    const b = bodies[0];
    noRejected(b);
    expect(b.output_config).toMatchObject({ effort: "low" });
    expect(b.thinking).toBeUndefined();
    expect(b.cache_control).toEqual({ type: "ephemeral" });
    expect(b.system!.map((s) => Boolean(s.cache_control))).toEqual([true, false]);
    expect(b.system!.map((s) => s.text).join("\n\n")).toBe(systemPrompt({ userName: "Ana", today: "2026-12-18", timeZone: "America/Bogota", tools: ["azure_board"] }));
    // La marca va en la última de base: lo que se suma en cada chat queda después.
    expect(b.tools!.map((t) => [t.name, Boolean(t.cache_control)])).toEqual([[FIND_TOOL, false], [BASE_TOOLS[1], false], [BASE_TOOLS[2], true], ["azure_board", false]]);
  });

  it.each(MODELS)("%s: la revisión corta pide no pensar sin el apagado que el modelo rechaza", async (id) => {
    const { model, bodies } = claude(id);
    await intencionDe(model, { texto: "registra mi día", antes: [], archivos: [] }, AbortSignal.timeout(5_000));
    const b = bodies[0];
    noRejected(b);
    const thinking = (b.thinking as { type?: string } | undefined)?.type;
    if (id === "claude-sonnet-5-5") expect(thinking).toBe("between_tools");
    else if (id === "claude-opus-5-5") expect([thinking, (b.output_config as { effort?: string } | undefined)?.effort]).toEqual([undefined, "low"]);
    else expect(thinking).toBe("disabled");
  });

  it.each(MODELS)("%s: una respuesta con forma (el revisor de solicitudes) no fuerza una herramienta", async (id) => {
    const { model, bodies } = claude(id);
    await generateText({ model, output: Output.object({ schema: z.object({ ok: z.boolean() }) }), prompt: "x" }).catch(() => undefined);
    const b = bodies[0];
    noRejected(b);
    expect(b.tools).toBeUndefined();
    expect((b.output_config as { format?: { type?: string } } | undefined)?.format?.type).toBe("json_schema");
  });
});
