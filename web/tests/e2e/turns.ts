/** Modelo simulado que escribe cuando la prueba se lo pide: cada turno queda en `turns` (chats que siguen trabajando). */
import { MockLanguageModelV4 } from "ai/test";
import type { Ai } from "../../server/ai/providers.js";
import { revisor } from "../revisor.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

export type Turn = { say: (t: string) => void; call: (toolName: string, input: unknown) => void; end: () => void; aborted: boolean; prompt: string };

export function steppedAi(): { ai: Ai; turns: Turn[] } {
  const turns: Turn[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: revisor() as never,
    doStream: async ({ abortSignal, prompt }) => ({
      stream: new ReadableStream({
        start(c) {
          let open = false;
          let calls = 0;
          const close = () => {
            if (open) c.enqueue({ type: "text-end", id: "t" });
            open = false;
          };
          const turn: Turn = {
            prompt: JSON.stringify(prompt),
            aborted: false,
            say: (t) => {
              if (!open) c.enqueue({ type: "text-start", id: "t" });
              open = true;
              c.enqueue({ type: "text-delta", id: "t", delta: t });
            },
            call: (toolName, input) => {
              close();
              c.enqueue({ type: "tool-call", toolCallId: `c${turns.length}-${++calls}`, toolName, input: JSON.stringify(input) });
            },
            end: () => {
              close();
              const reason = calls ? "tool-calls" : "stop";
              c.enqueue({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
              c.close();
            },
          };
          abortSignal?.addEventListener("abort", () => {
            turn.aborted = true;
            c.error(abortSignal.reason ?? new Error("abort"));
          });
          turns.push(turn);
        },
      }) as never,
    }),
  });
  return { turns, ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null } };
}
