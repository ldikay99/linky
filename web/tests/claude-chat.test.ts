/**
 * Claude con el razonamiento atado a la conversación (ai/claudeChat.ts): lo que Linky le envía a Anthropic, leído del
 * cuerpo de cada petición con un doble del proveedor (fetch simulado con respuestas en SSE, sin red ni créditos).
 * - `tools` es idéntico en todas las vueltas de un turno y entre turnos, aunque el asistente abra herramientas.
 * - Las instrucciones de arriba no cambian y los mensajes solo crecen: cada petición empieza con la anterior.
 * - Si Anthropic rechaza un bloque de razonamiento, se repite una sola vez con drop_block, queda con la conversación y
 *   en el registro.
 * - Los demás proveedores siguen como antes.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { StreamEvent } from "../shared/protocol.js";
import { withEffort } from "../server/ai/claude.js";
import { forOtherProvider } from "../server/ai/claudeChat.js";
import type { Ai } from "../server/ai/providers.js";
import { BASE_TOOLS, FIND_TOOL } from "../server/ai/select.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { createFiles } from "../server/files/files.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";

type Body = { tools: Array<Record<string, unknown> & { name: string }>; system: Array<{ text: string }>; messages: Array<{ role: string; content: Array<Record<string, unknown>> }>; thinking?: Record<string, unknown> };
type Block = { thinking: string } | { text: string } | { tool: string; input: unknown };
type Reply = { blocks: Block[]; transformations?: unknown[] } | { status: 400; message: string };

const MISMATCH = "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to \"drop_block\".";

/** Una respuesta de Anthropic en SSE: razonamiento con firma, texto y llamadas a herramientas. */
function sse(blocks: Block[], transformations?: unknown[]): Response {
  const ev = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev("message_start", { message: { id: "msg_x", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, ...(transformations ? { input_transformations: transformations } : {}) } });
  let tools = 0;
  blocks.forEach((b, index) => {
    if ("thinking" in b) {
      out += ev("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      out += ev("content_block_delta", { index, delta: { type: "signature_delta", signature: b.thinking } });
    } else if ("text" in b) {
      out += ev("content_block_start", { index, content_block: { type: "text", text: "" } });
      out += ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
    } else {
      out += ev("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++tools}${Math.random().toString(36).slice(2, 8)}`, name: b.tool, input: {} } });
      out += ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    out += ev("content_block_stop", { index });
  });
  out += ev("message_delta", { delta: { stop_reason: tools ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
  out += ev("message_stop", {});
  return new Response(out, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/**
 * El doble del proveedor. Las llamadas del chat (en streaming) guardan su cuerpo y cabecera y contestan lo que diga
 * `reply`; las revisiones cortas de uso (sin streaming) contestan que todo está bien.
 */
function anthropicDouble(reply: (body: Body, n: number) => Reply) {
  const bodies: Body[] = [];
  const betas: string[] = [];
  const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const raw = String(init?.body);
    const body = JSON.parse(raw) as Body & { stream?: boolean };
    if (!body.stream) {
      const clave = /Clave de esta consulta: (\w+)/.exec(raw)?.[1] ?? "";
      const message = { id: "msg_r", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: `clave: ${clave}\ncategoria: trabajo es` }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
      return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json" } });
    }
    bodies.push(body);
    betas.push(new Headers(init?.headers).get("anthropic-beta") ?? "");
    // Lo que Anthropic no acepta: un resultado con referencias y algo más, o un mensaje de sistema seguido de uno de la persona.
    const mixed = body.messages.some((m) => m.content.some((p) => p.type === "tool_result" && Array.isArray(p.content) && (p.content as Array<{ type: string }>).some((c) => c.type === "tool_reference") && (p.content as Array<{ type: string }>).some((c) => c.type !== "tool_reference")));
    const misplaced = body.messages.some((m, i) => m.role === "system" && body.messages[i + 1] && body.messages[i + 1].role !== "assistant");
    if (mixed || misplaced) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: mixed ? "Tool definitions/code execution functions cannot be mixed with other content" : "system message out of place" } }), { status: 400, headers: { "content-type": "application/json" } });
    const r = reply(body, bodies.length - 1);
    if ("status" in r) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: r.message } }), { status: r.status, headers: { "content-type": "application/json" } });
    return sse(r.blocks, r.transformations);
  }) as typeof globalThis.fetch;
  const model = withEffort(createAnthropic({ apiKey: "sk-ant-prueba-1234567890abcdefghij", fetch })("claude-sonnet-5-5"), "low");
  return { model, bodies, betas };
}

async function setup(model: Ai["model"]) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "linky-web-claude-"));
  const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
  const keys = new KeyRing(randomBytes(32));
  const store = await openStore(dataDir, keys);
  const ai: Ai = { status: { configured: true, provider: "anthropic", model: "claude-sonnet-5-5" }, model, transcriber: null, embedder: null, problem: null };
  const user = await store.createUser("Persona Prueba", null, "usuario");
  const deps: Deps = { config, ai, store, files: createFiles(dataDir, keys, store), workspaces: createWorkspaces(config, keys), memory: createMemory(store, null) };
  const conv = await store.createConversation(user.id, "Nueva conversación");
  const say = async (text: string) => {
    const events: StreamEvent[] = [];
    await runTurn(deps, user, conv, { kind: "message", text, attachments: [] }, (e) => events.push(e), new AbortController().signal);
    return events;
  };
  return { store, user, conv, say };
}

const textOf = (events: StreamEvent[]) => events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
const errors = (events: StreamEvent[]) => events.filter((e) => e.type === "part" && e.part.type === "notice" && e.part.tone === "error");
/** El asistente busca herramientas, usa una que no estaba a la vista y contesta. */
const opensTools = (n: number): Reply =>
  n % 3 === 0
    ? { blocks: [{ thinking: `firma-${n}` }, { text: "Busco lo que necesito." }, { tool: FIND_TOOL, input: { necesidad: "ver el tablero del sprint", nombres: ["azure_board"] } }] }
    : n % 3 === 1
      ? { blocks: [{ thinking: `firma-${n}` }, { tool: "permiso_retirar", input: { id: "no-existe" } }] }
      : { blocks: [{ thinking: `firma-${n}` }, { text: "La prueba salió bien." }] };

describe("Claude con el razonamiento atado a la conversación", () => {
  it("tools e instrucciones idénticos en cada vuelta y entre turnos; los mensajes solo crecen", async () => {
    const { model, bodies } = anthropicDouble((_b, n) => opensTools(n));
    const { say, store, user, conv } = await setup(model);
    const first = await say("revisa el tablero del sprint");
    expect(errors(first)).toEqual([]);
    // Lo de antes y lo de después de las herramientas, aparte.
    const said = (await store.conversation(user.id, conv))!.transcript[1].parts!.flatMap((p) => (p.type === "text" ? [p.text] : []));
    expect(said).toEqual(["Busco lo que necesito.", "La prueba salió bien."]);
    const second = await say("y ahora mis reuniones de ayer");
    expect(errors(second)).toEqual([]);
    expect(bodies).toHaveLength(6);

    // Las mismas herramientas, byte a byte, en las 6 llamadas: todas las del rol, las de base a la vista y las demás diferidas.
    for (const b of bodies) expect(JSON.stringify(b.tools)).toBe(JSON.stringify(bodies[0].tools));
    const names = bodies[0].tools.map((t) => t.name);
    expect(names.slice(0, BASE_TOOLS.length)).toEqual(BASE_TOOLS);
    expect(names).toContain("azure_board");
    expect(bodies[0].tools.filter((t) => !t.defer_loading).map((t) => t.name)).toEqual(BASE_TOOLS);
    expect(bodies[0].tools.filter((t) => t.cache_control).map((t) => t.name)).toEqual([BASE_TOOLS.at(-1)]);
    // Arriba solo lo fijo, igual siempre.
    for (const b of bodies) expect(b.system).toEqual(bodies[0].system);
    expect(bodies[0].system).toHaveLength(1);

    // Cada petición empieza exactamente con la anterior: nada enviado se reescribe, y el razonamiento vuelve tal cual.
    for (let i = 1; i < bodies.length; i++) expect(bodies[i].messages.slice(0, bodies[i - 1].messages.length)).toEqual(bodies[i - 1].messages);
    const sent = JSON.stringify(bodies.at(-1)!.messages);
    for (const s of ["firma-0", "firma-1", "firma-2", "firma-3", "firma-4"]) expect(sent).toContain(s);

    // Lo de la persona y las herramientas del pedido van en un mensaje de sistema después de su mensaje.
    const m = bodies[0].messages;
    expect(m.map((x) => x.role)).toEqual(["user", "system"]);
    expect(JSON.stringify(m[1].content)).toContain("Persona Prueba");
    // La herramienta que trajo la búsqueda vuelve como referencia, sola en su resultado; su texto, en un mensaje de sistema detrás.
    const [result, after] = bodies[1].messages.slice(-2);
    const found = result.content.find((p) => p.type === "tool_result") as { content: Array<{ type: string; tool_name?: string }> };
    expect(found.content).toEqual([{ type: "tool_reference", tool_name: "azure_board" }]);
    expect(after.role).toBe("system");
    expect(JSON.stringify(after.content)).toContain("Ya puedes usar: azure_board.");

    // En el historial guardado quedan los mensajes de sistema y el razonamiento.
    const saved = (await store.conversation(user.id, conv))!;
    expect((saved.history.messages as Array<{ role: string }>).filter((x) => x.role === "system").length).toBeGreaterThanOrEqual(1);
    expect(saved.history.dropThinking).toBeUndefined();
  });

  it("un rechazo del razonamiento se repite una sola vez con drop_block, queda con la conversación y en el registro", async () => {
    // La cuarta petición (primera vuelta del segundo turno) llega con un bloque que Anthropic ya no acepta.
    const dropped = [{ type: "thinking_dropped", path: "messages.1.content.0", reason: "prefix_binding_mismatch" }];
    const script: Reply[] = [opensTools(0), opensTools(1), opensTools(2), { status: 400, message: MISMATCH }, { ...opensTools(3), transformations: dropped }, opensTools(4), opensTools(5), opensTools(5)];
    const { model, bodies, betas } = anthropicDouble((_b, n) => script[n]);
    const rejected = () => bodies.filter((_b, n) => "status" in script[n]).length;
    const { say, store, user, conv } = await setup(model);
    expect(errors(await say("revisa el tablero del sprint"))).toEqual([]);
    const second = await say("y ahora mis reuniones de ayer");
    expect(errors(second)).toEqual([]);
    expect(rejected()).toBe(1);
    // La repetición y todo lo que sigue en la conversación piden descartar lo que no calce; antes, nada lo pedía.
    for (const b of bodies.slice(0, 4)) expect(b.thinking).toBeUndefined();
    for (const b of bodies.slice(4)) expect(b.thinking).toEqual({ type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } });
    for (const h of betas.slice(4)) expect(h).toContain("thinking-binding-controls-2026-08-01");
    // Las herramientas siguen idénticas aun en la repetición.
    for (const b of bodies) expect(JSON.stringify(b.tools)).toBe(JSON.stringify(bodies[0].tools));

    const saved = (await store.conversation(user.id, conv))!;
    expect(saved.history.dropThinking).toEqual(["messages.1.content.0"]);
    const log = await store.auditOf(["ai.razonamiento_descartado"], 10);
    expect(log).toHaveLength(1);

    // El turno siguiente lo pide desde la primera llamada y no hay otro rechazo.
    const before = bodies.length;
    expect(errors(await say("gracias"))).toEqual([]);
    expect(bodies[before].thinking).toEqual({ type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } });
    expect(rejected()).toBe(1);
  });
});

describe("los demás proveedores no cambian", () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const stream = (parts: unknown[]) => ({ stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) });
  const fin = (r: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });

  it("solo las herramientas a la vista, las instrucciones en dos partes y ningún mensaje de sistema en medio", async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      provider: "openai.responses",
      modelId: "gpt-6.2-sol",
      doStream: async () =>
        stream(
          n++ === 0
            ? [{ type: "text-start", id: "a" }, { type: "text-delta", id: "a", delta: "Busco." }, { type: "text-end", id: "a" }, { type: "tool-call", toolCallId: "f1", toolName: FIND_TOOL, input: JSON.stringify({ necesidad: "tablero", nombres: ["azure_board"] }) }, fin("tool-calls")]
            : [{ type: "text-start", id: "b" }, { type: "text-delta", id: "b", delta: "Listo." }, { type: "text-end", id: "b" }, fin("stop")],
        ) as never,
    });
    const { say } = await setup(model);
    const events = await say("hola, ¿cómo vas?");
    expect(textOf(events)).toBe("Busco.\n\nListo.");
    const [a, b] = model.doStreamCalls;
    expect(a.tools!.length).toBeLessThan(40);
    expect(a.tools!.some((t) => t.name === "azure_board")).toBe(false);
    expect(b.tools!.some((t) => t.name === "azure_board")).toBe(true);
    for (const call of [a, b]) {
      expect(call.prompt.filter((m) => m.role === "system")).toHaveLength(2);
      expect(call.prompt.findIndex((m) => m.role !== "system")).toBe(2);
      expect(call.tools!.some((t) => t.type === "function" && t.providerOptions?.anthropic?.deferLoading)).toBe(false);
      expect(JSON.stringify(call.prompt)).not.toContain("tool-reference");
    }
  });

  it("el plan B de un chat de Claude recibe solo lo que está a la vista, sin mensajes de sistema en medio ni referencias", () => {
    const fn = (name: string, deferLoading?: boolean) => ({ type: "function" as const, name, inputSchema: { type: "object" as const }, ...(deferLoading ? { providerOptions: { anthropic: { deferLoading } } } : {}) });
    const opts: LanguageModelV4CallOptions = {
      prompt: [
        { role: "system", content: "fijo" },
        { role: "user", content: [{ type: "text", text: "hola" }] },
        { role: "system", content: "Persona: Ana.", providerOptions: { anthropic: { toolChanges: [{ type: "tool_addition", toolName: "calendar_day" }] }, linky: { contexto: true } } },
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "f1", toolName: FIND_TOOL, input: "{}" }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "f1", toolName: FIND_TOOL, output: { type: "content", value: [{ type: "custom", providerOptions: { anthropic: { type: "tool-reference", toolName: "azure_board" } } }] } }] },
        { role: "system", content: "Ya puedes usar: azure_board.\n\nReglas del tablero.", providerOptions: { linky: { buscar: true } } },
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "f2", toolName: FIND_TOOL, input: "{}" }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "f2", toolName: FIND_TOOL, output: { type: "content", value: [{ type: "custom", providerOptions: { anthropic: { type: "tool-reference", toolName: "ripor_list" } } }] } }] },
        { role: "user", content: [{ type: "text", text: "Ya puedes usar: ripor_list.", providerOptions: { linky: { buscar: true } } }, { type: "text", text: "sigue" }] },
      ],
      tools: [fn(FIND_TOOL), fn("calendar_day", true), fn("azure_board", true), fn("ripor_list", true)],
    };
    const other = forOtherProvider(opts);
    expect(other.tools!.map((t) => t.name)).toEqual([FIND_TOOL, "calendar_day", "azure_board", "ripor_list"]);
    expect(other.prompt.map((m) => m.role)).toEqual(["system", "system", "user", "assistant", "tool", "assistant", "tool", "user"]);
    expect(other.prompt[1]).toEqual({ role: "system", content: "Persona: Ana." });
    // El texto de cada búsqueda vuelve a su resultado.
    const results = other.prompt.flatMap((m) => (m.role === "tool" ? m.content : [])).map((p) => (p.type === "tool-result" ? p.output : null));
    expect(results).toEqual([{ type: "text", value: "Ya puedes usar: azure_board.\n\nReglas del tablero." }, { type: "text", value: "Ya puedes usar: ripor_list." }]);
    expect(other.prompt.at(-1)).toEqual({ role: "user", content: [{ type: "text", text: "sigue" }] });
    expect(JSON.stringify(other.prompt)).not.toContain("tool-reference");
    // Sin nada de Claude, queda igual.
    const plain: LanguageModelV4CallOptions = { prompt: [{ role: "system", content: "x" }, { role: "user", content: [{ type: "text", text: "hola" }] }], tools: [fn(FIND_TOOL)] };
    expect(forOtherProvider(plain)).toBe(plain);
  });
});
