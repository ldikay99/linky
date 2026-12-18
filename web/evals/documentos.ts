/**
 * Cuántas veces se equivoca un pedido de documentos antes de salir, con un modelo simulado (sin IA real ni red): el modelo repite
 * los intentos de evals/documentos-casos.ts por el mismo ciclo de herramientas que usa el chat (generateText) y para en el primero
 * que funciona. Por caso: errores, la herramienta que entregó y si la entrega cumple.
 *   npm --prefix web run eval:documentos
 * Lo usa también tests/documentos-pedidos.test.ts.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateText, jsonSchema, stepCountIs, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createFiles } from "../server/files/files.js";
import { DOCUMENT_TOOLS } from "../server/documents/index.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";
import { CASOS_DOCUMENTOS, type CasoDoc, type Entrega } from "./documentos-casos.js";

export type Medida = { nombre: string; errores: number; mensajes: string[]; entrego: string | null; cumple: boolean };

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

/** Corre cada caso en su conversación, con una base y unos archivos propios que se borran al terminar. */
export async function medirDocumentos(casos: CasoDoc[] = CASOS_DOCUMENTOS): Promise<Medida[]> {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-eval-docs-"));
  const store = await openStore(dir, new KeyRing(randomBytes(32)));
  try {
    const files = createFiles(dir, new KeyRing(randomBytes(32)), store);
    const user = await store.createUser("Ana Prueba", null, "usuario");
    const out: Medida[] = [];
    for (const caso of casos) {
      const conversationId = await store.createConversation(user.id, caso.nombre);
      const ctx: ToolContext = { user, conversationId, ws: {} as never, files, memory: createMemory(store, null), history: { messages: [], previews: {} } as never };
      for (const a of caso.antes ?? []) {
        const r = await runTool(a.herramienta, a.entrada, ctx);
        if (!r.ok) throw new Error(`«${caso.nombre}»: lo de antes no se pudo armar: ${r.text}`);
      }
      const mensajes: string[] = [];
      let entrega: Entrega | null = null;
      let paso = 0;
      // El modelo simulado: en cada vuelta, el intento siguiente; cuando uno funciona, contesta y termina.
      const model = new MockLanguageModelV4({
        doGenerate: async () => {
          const next = entrega ? null : caso.intentos[paso++];
          if (!next) return { content: [{ type: "text", text: "Listo." }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] } as never;
          return { content: [{ type: "tool-call", toolCallId: `c${paso}`, toolName: next.herramienta, input: JSON.stringify(next.entrada) }], finishReason: { unified: "tool-calls", raw: "tool-calls" }, usage, warnings: [] } as never;
        },
      });
      const tools = Object.fromEntries(
        DOCUMENT_TOOLS.map((t) => [
          t.name,
          tool({
            description: t.description,
            inputSchema: jsonSchema<Record<string, unknown>>(t.schema as never),
            execute: async (input: Record<string, unknown>) => {
              const r = await runTool(t.name, input, ctx);
              if (!r.ok) {
                mensajes.push(`${t.name}: ${r.text}`);
                return { error: r.text };
              }
              const resultado = JSON.parse(r.text) as Record<string, unknown>;
              const doc = typeof resultado.id === "string" ? await files.documentOf(user.id, resultado.id) : null;
              entrega = { herramienta: t.name, resultado, ...(doc?.body.spec ? { spec: doc.body.spec as Record<string, unknown> } : {}) };
              return resultado;
            },
          }),
        ]),
      );
      await generateText({ model, prompt: caso.pedido, tools, stopWhen: stepCountIs(caso.intentos.length + 1) });
      const e = entrega as Entrega | null;
      out.push({ nombre: caso.nombre, errores: mensajes.length, mensajes, entrego: e?.herramienta ?? null, cumple: e ? caso.bien(e) : false });
    }
    return out;
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const medidas = await medirDocumentos();
  for (const m of medidas) {
    console.log(`${m.cumple ? "✓" : "✗"} ${m.nombre}: ${m.errores} ${m.errores === 1 ? "error" : "errores"}, entregó ${m.entrego ?? "nada"}`);
    for (const t of m.mensajes) console.log(`    ${t.slice(0, 240)}`);
  }
  console.log(`errores en total: ${medidas.reduce((n, m) => n + m.errores, 0)} · casos que cumplen: ${medidas.filter((m) => m.cumple).length}/${medidas.length}`);
}
