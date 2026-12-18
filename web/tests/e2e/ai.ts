/**
 * Proveedores de IA simulados para las pruebas: las APIs (prueba de llave, saldo) con un fetch falso que solo acepta
 * las llaves de prueba, y modelos de ai/test por proveedor. Ninguna prueba gasta créditos ni sale a la red.
 */
import { MockEmbeddingModelV4, MockLanguageModelV4, MockTranscriptionModelV4 } from "ai/test";
import type { ProviderFactory } from "../../server/ai/hub.js";

export const KEYS = {
  openai: "sk-openai-prueba-1234567890abcdef",
  deepseek: "sk-deepseek-prueba-1234567890abcd",
  gemini: "AIzaPruebaGemini-1234567890abcdef",
  anthropic: "sk-ant-prueba-1234567890abcdefghij",
  /** Segundas llaves de proveedores que ya tienen una (varias conexiones por proveedor). */
  gemini2: "AIzaPruebaGemini2-1234567890abcde",
  deepseek2: "sk-deepseek-prueba2-1234567890abc",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Las APIs de los proveedores, simuladas: solo responden a las llaves de la prueba. */
export function fakeFetch(log: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    log.push(url);
    const h = new Headers(init?.headers);
    const auth = h.get("authorization") ?? h.get("x-api-key") ?? h.get("x-goog-api-key") ?? "";
    if (!Object.values(KEYS).some((k) => auth.endsWith(k))) return json(url.includes("googleapis") ? 400 : 401, { error: { message: "invalid key" } });
    if (url.startsWith("https://api.openai.com/v1/models")) return json(200, { data: [{ id: "gpt-6.2-sol" }, { id: "gpt-6.1-terra" }, { id: "text-embedding-3-small" }, { id: "gpt-4o-mini-transcribe" }] });
    if (url.startsWith("https://api.anthropic.com/v1/models")) return json(200, { data: [{ id: "claude-sonnet-5-5" }, { id: "claude-haiku-4-5" }] });
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      return json(200, { models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] }] });
    }
    if (url === "https://api.deepseek.com/models") return json(200, { data: [{ id: "deepseek-flash" }, { id: "deepseek-v4-pro" }] });
    if (url === "https://api.deepseek.com/user/balance") return json(200, { is_available: true, balance_infos: [{ currency: "USD", total_balance: "12.34", granted_balance: "0.00", topped_up_balance: "12.34" }] });
    return json(404, {});
  }) as typeof fetch;
}

const usage = (i: number, o: number) => ({ inputTokens: { total: i, noCache: i, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: o, text: o, reasoning: 0 } });
const stop = { unified: "stop" as const, raw: "stop" };

export type Call = { provider: string; name?: string; modelId: string; prompt: unknown };
/** Modelos simulados por proveedor; los de `down` (un proveedor o el nombre de una conexión) fallan como caídos. */
export function fakeFactory(calls: Call[], down = new Set<string>()): ProviderFactory {
  return (row) => {
    const p = row.provider;
    const fail = () => {
      if (down.has(p) || down.has(row.name)) throw Object.assign(new Error(`${p} caído`), { statusCode: 503 });
    };
    const chat = (modelId: string) =>
      new MockLanguageModelV4({
        provider: p,
        modelId,
        doGenerate: async (o) => {
          calls.push({ provider: p, name: row.name, modelId, prompt: o.prompt });
          fail();
          return { content: [{ type: "text", text: `respuesta de ${p}` }], finishReason: stop, usage: usage(10, 5), warnings: [] };
        },
        doStream: async (o) => {
          calls.push({ provider: p, name: row.name, modelId, prompt: o.prompt });
          fail();
          const parts = [{ type: "text-start", id: "a" }, { type: "text-delta", id: "a", delta: `respuesta de ${p}` }, { type: "text-end", id: "a" }, { type: "finish", finishReason: stop, usage: usage(100, 20) }];
          return { stream: new ReadableStream({ start: (c) => (parts.forEach((x) => c.enqueue(x as never)), c.close()) }) };
        },
      });
    const vectors = p === "openai" || p === "gemini";
    return {
      chat,
      ...(vectors ? { embed: (m: string) => new MockEmbeddingModelV4({ provider: p, modelId: m, doEmbed: async ({ values }) => ({ embeddings: values.map(() => [1, 0, 0]), usage: { tokens: 7 }, warnings: [] }) }) } : {}),
      ...(vectors
        ? {
            transcription: (m: string) =>
              new MockTranscriptionModelV4({
                doGenerate: async () => {
                  fail();
                  return { text: `dictado con ${p}`, segments: [], language: "es", durationInSeconds: 1, warnings: [], response: { timestamp: new Date(), modelId: m, headers: {} } };
                },
              }),
          }
        : {}),
    };
  };
}
