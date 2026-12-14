/**
 * Modelo de lenguaje con plan B: prueba el principal y, si la llamada falla (llave rechazada, saturado, caído, sin red),
 * sigue con el siguiente proveedor conectado. Anota el consumo de tokens del que respondió.
 * Un adjunto que el proveedor de respaldo no lee directo se le pasa como un aviso de texto (no rompe la llamada).
 */
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Prompt, LanguageModelV4StreamPart, LanguageModelV4Usage } from "@ai-sdk/provider";

export type Candidate = { provider: string; modelId: string; model: LanguageModelV4; reads: (mediaType: string) => boolean };
export type Used = { input: number; output: number };
export type UsageSink = (c: Candidate, used: Used) => void;

export const usageOf = (u: LanguageModelV4Usage | undefined): Used => ({ input: u?.inputTokens?.total ?? 0, output: u?.outputTokens?.total ?? 0 });

const aborted = (e: unknown, opts: LanguageModelV4CallOptions) => Boolean(opts.abortSignal?.aborted) || (e as Error)?.name === "AbortError";

/** Los adjuntos que este proveedor no lee directo van como un aviso de texto. */
export function adaptPrompt(prompt: LanguageModelV4Prompt, reads: (mediaType: string) => boolean): LanguageModelV4Prompt {
  return prompt.map((m) => {
    if (m.role !== "user") return m;
    return {
      ...m,
      content: m.content.map((p) => (p.type === "file" && !reads(p.mediaType) ? { type: "text" as const, text: `[Adjunto ${p.filename ?? ""}: este proveedor no lo lee directo.]` } : p)),
    };
  });
}

/** Un modelo con la interfaz del AI SDK que reparte cada llamada entre los candidatos, en orden. */
export function failoverModel(chain: Candidate[], onUsage: UsageSink, onFail?: (c: Candidate, e: unknown) => void): LanguageModelV4 {
  if (!chain.length) throw new Error("Sin modelos.");
  const first = chain[0];
  const options = (c: Candidate, opts: LanguageModelV4CallOptions, i: number): LanguageModelV4CallOptions => (i === 0 ? opts : { ...opts, prompt: adaptPrompt(opts.prompt, c.reads) });
  return {
    specificationVersion: "v4",
    provider: first.model.provider,
    modelId: first.model.modelId,
    // Los adjuntos viajan como bytes: ningún proveedor tiene que descargar URLs.
    supportedUrls: {},
    async doGenerate(opts) {
      let last: unknown;
      for (const [i, c] of chain.entries()) {
        try {
          const r = await c.model.doGenerate(options(c, opts, i));
          onUsage(c, usageOf(r.usage));
          return r;
        } catch (e) {
          if (aborted(e, opts)) throw e;
          onFail?.(c, e);
          last = e;
        }
      }
      throw last;
    },
    async doStream(opts) {
      let last: unknown;
      for (const [i, c] of chain.entries()) {
        try {
          const r = await c.model.doStream(options(c, opts, i));
          const stream = r.stream.pipeThrough(
            new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
              transform(part, ctl) {
                if (part.type === "finish") onUsage(c, usageOf(part.usage));
                ctl.enqueue(part);
              },
            }),
          );
          return { ...r, stream };
        } catch (e) {
          if (aborted(e, opts)) throw e;
          onFail?.(c, e);
          last = e;
        }
      }
      throw last;
    },
  };
}

/** ¿Es un modelo de la versión de interfaz que se puede envolver? (los de los SDK actuales y los de prueba). */
export const isV4 = (m: unknown): m is LanguageModelV4 => typeof m === "object" && m !== null && (m as { specificationVersion?: string }).specificationVersion === "v4";
