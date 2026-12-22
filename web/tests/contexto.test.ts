/**
 * Contexto con el modelo simulado (casos de web/evals/contexto-casos.ts): en cada turno el modelo recibe el tema activo de la
 * conversación (el archivo y el repo de los que se viene hablando), la regla de seguir el hilo y los recuerdos de la persona
 * con la de aplicarlos también a lo que traen las herramientas. Lo que el modelo hace con eso lo mide eval:contexto.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { activeTopic } from "../server/chat/topic.js";
import { createFiles } from "../server/files/files.js";
import { createMemory } from "../server/memory/memory.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";
import { CASOS_CONTEXTO, historiaDe } from "../evals/contexto-casos.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const answer = () => ({
  stream: new ReadableStream({
    start(c) {
      for (const p of [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Listo." }, { type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage }]) c.enqueue(p);
      c.close();
    },
  }),
});

/** El texto de las instrucciones que recibió el modelo en su última llamada. */
const systemOf = (model: MockLanguageModelV4) => {
  const prompt = model.doStreamCalls.at(-1)!.prompt as Array<{ role: string; content: unknown }>;
  return prompt.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n");
};

describe("contexto: el tema de la conversación y los recuerdos llegan al modelo", () => {
  for (const caso of CASOS_CONTEXTO) {
    it(caso.nombre, async () => {
      const dataDir = await mkdtemp(path.join(tmpdir(), "linky-contexto-"));
      const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
      const keys = new KeyRing(randomBytes(32));
      const store = await openStore(dataDir, keys);
      const files = createFiles(dataDir, keys, store);
      const model = new MockLanguageModelV4({ doStream: async () => answer() as never });
      const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
      const user = await store.createUser("Persona Prueba", null, "usuario");
      const memory = createMemory(store, null);
      const deps: Deps = { config, ai, store, files, workspaces: createWorkspaces(config, keys), memory };
      for (const r of caso.recuerdos ?? []) await memory.remember(user.id, r);
      const adjuntos: Record<string, { id: string; mediaType: string }> = {};
      for (const t of caso.antes) if (t.adjunto) adjuntos[t.adjunto.nombre] = await files.save(user.id, t.adjunto.nombre, Buffer.from(t.adjunto.contenido));
      const conv = await store.createConversation(user.id, "Nueva conversación");
      const c = (await store.conversation(user.id, conv))!;
      await store.saveConversation(user.id, conv, { transcript: c.transcript, history: { ...c.history, messages: historiaDe(caso, adjuntos) } });

      await runTurn(deps, user, conv, { kind: "message", text: caso.pregunta, attachments: [] }, () => undefined, new AbortController().signal);
      const system = systemOf(model);
      expect(system).toContain("Sigue el hilo");
      expect(system).toContain("también a lo que");
      const topic = system.split("Tema activo de esta conversación")[1] ?? "";
      for (const t of caso.espera.tema ?? []) expect(topic).toContain(t);
      if (!caso.espera.tema) expect(topic).toBe("");
      for (const r of caso.espera.recuerdos ?? []) expect(system).toContain(r);
    });
  }

  it("una conversación de cientos de miles de tokens viaja completa; si al modelo no le cabe, se resume y sigue sin que la persona haga nada", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "linky-contexto-"));
    const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
    const keys = new KeyRing(randomBytes(32));
    const store = await openStore(dataDir, keys);
    const user = await store.createUser("Persona Prueba", null, "usuario");
    // 40 turnos de 40.000 caracteres: 1.600.000, cerca de medio millón de tokens.
    const messages = Array.from({ length: 80 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: `turno ${i} ${"dato ".repeat(4_000)}` }] }));
    const run = async (modelId: string, doStream: (o: { prompt: unknown }) => Promise<unknown>) => {
      const model = new MockLanguageModelV4({ modelId, doStream: doStream as never, doGenerate: async () => ({ content: [{ type: "text", text: "RESUMEN DE LO ANTERIOR" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }) as never });
      const ai: Ai = { status: { configured: true, provider: "anthropic", model: modelId }, model, transcriber: null, embedder: null, problem: null };
      const deps: Deps = { config, ai, store, files: createFiles(dataDir, keys, store), workspaces: createWorkspaces(config, keys), memory: createMemory(store, null) };
      const conv = await store.createConversation(user.id, "Larga");
      const c = (await store.conversation(user.id, conv))!;
      await store.saveConversation(user.id, conv, { transcript: c.transcript, history: { ...c.history, messages: structuredClone(messages) as never } });
      await runTurn(deps, user, conv, { kind: "message", text: "¿qué te dije al comienzo?", attachments: [] }, () => undefined, new AbortController().signal);
      return { model, saved: (await store.conversation(user.id, conv))! };
    };
    const big = await run("grande", async () => answer());
    expect(big.model.doStreamCalls).toHaveLength(1);
    expect(JSON.stringify(big.model.doStreamCalls[0].prompt)).toContain("turno 0 dato");
    expect(big.saved.history.summary).toBeUndefined();

    const small = await run("chico", async (o) => {
      if (JSON.stringify(o.prompt).length > 700_000) throw Object.assign(new Error("prompt is too long: 520000 tokens > 200000 maximum"), { statusCode: 400 });
      return answer();
    });
    expect(small.saved.history.summary).toContain("RESUMEN DE LO ANTERIOR");
    expect(small.saved.transcript.at(-1)!.parts!.filter((p) => p.type !== "tool")).toMatchObject([{ type: "text", text: "Listo." }]);
  });

  it("el tema es lo último: primero lo más reciente, sin contenido de archivos ni resultados, y con tope", () => {
    const msgs = [
      { role: "user", content: [{ type: "attachment", id: "a", name: "viejo.pdf", mediaType: "application/pdf" }] },
      ...Array.from({ length: 6 }, (_, i) => ({ role: "assistant", content: [{ type: "tool-call", toolCallId: `c${i}`, toolName: "azure_item", input: { id: String(100 + i) } }] })),
      { role: "user", content: [{ type: "text", text: "y este" }, { type: "attachment", id: "b", name: "nuevo <b>.html", mediaType: "text/html" }] },
    ];
    expect(activeTopic(msgs)).toEqual(["el archivo adjunto «nuevo b .html»", "azure_item (item 105)", "azure_item (item 104)", "azure_item (item 103)"]);
    expect(activeTopic(msgs, msgs.length)).toEqual([]);
  });
});
