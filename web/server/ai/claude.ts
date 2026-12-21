/**
 * Claude (Anthropic): cuánto piensa cada modelo y el caché de lo que se repite.
 *
 * - Esfuerzo (`effort`): lo fija cada modelo por defecto (EFFORT) y se cambia por entorno con LINKY_AI_EFFORT: un nivel para
 *   todos («low») o por modelo («claude-sonnet-5-5=low,claude-opus-5-5=medium»). Solo se pone cuando quien llama no pidió
 *   otra cosa: las revisiones cortas piden `reasoning: "none"` y el SDK lo traduce a lo mínimo que acepta cada modelo.
 * - Caché: el chat marca el comienzo que se repite (herramientas de base e instrucciones generales, ver CACHE) y la
 *   conversación entera, para que el proveedor no vuelva a procesar ni a cobrar completo lo que ya leyó.
 * - Razonamiento atado a la conversación (ver ai/claudeChat.ts): si aun así Anthropic rechaza un bloque de razonamiento
 *   porque lo que iba antes cambió, la llamada se repite una sola vez pidiéndole que lo descarte (DROP_BLOCK). El chat lo
 *   ve en la respuesta, lo guarda con la conversación y lo deja en el registro.
 */
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { wrapLanguageModel } from "ai";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Por defecto, por modelo (el primero cuyo nombre empieza igual). Sin entrada, el del proveedor. */
export const EFFORT: Array<[prefix: string, effort: Effort]> = [
  ["claude-haiku-5-5", "low"],
  ["claude-sonnet-5-5", "low"],
  ["claude-opus-5-5", "low"],
];

/** Marca de caché de Anthropic (5 minutos). */
export const CACHE = { anthropic: { cacheControl: { type: "ephemeral" as const } } };

/** LINKY_AI_EFFORT: «low» para todos, o «modelo=nivel» separados por comas. Lo que no se entiende se ignora. */
export function parseEffort(raw: string | undefined): Array<[string, Effort]> {
  const out: Array<[string, Effort]> = [];
  for (const part of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [a, b] = part.includes("=") ? part.split("=").map((s) => s.trim()) : ["", part];
    if ((EFFORTS as readonly string[]).includes(b)) out.push([a, b as Effort]);
  }
  return out;
}

/** El esfuerzo de un modelo: lo del entorno primero (por modelo, luego para todos), luego EFFORT. */
export function effortFor(modelId: string, overrides: Array<[string, Effort]> = []): Effort | undefined {
  const own = overrides.find(([p]) => p && modelId.startsWith(p)) ?? overrides.find(([p]) => !p);
  return own?.[1] ?? EFFORT.find(([p]) => modelId.startsWith(p))?.[1];
}

/** Pensamiento que descarta los bloques de razonamiento que ya no calzan con la conversación, en vez de rechazar la llamada. */
export const DROP_BLOCK = { type: "adaptive" as const, blockBinding: { prefixMismatchBehavior: "drop_block" as const } };

/** Anthropic rechazó un bloque de razonamiento porque lo que iba antes de él cambió (400 «bound to a different conversation»). */
export function isBindingMismatch(e: unknown): boolean {
  const err = e as { statusCode?: number; message?: string; responseBody?: unknown };
  return err?.statusCode === 400 && /bound to a different conversation|prefix_binding_mismatch/i.test(`${err.message ?? ""} ${String(err.responseBody ?? "")}`);
}

/** La misma llamada, pidiendo descartar lo que no calza; solo si quien llama no eligió su propio pensamiento. */
function withDrop(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions | null {
  const own = (params.providerOptions?.anthropic ?? {}) as Record<string, unknown>;
  if ((params.reasoning !== undefined && params.reasoning !== "provider-default") || (own.thinking as { blockBinding?: unknown } | undefined)?.blockBinding) return null;
  if (own.thinking && (own.thinking as { type?: string }).type !== "adaptive") return null;
  return { ...params, providerOptions: { ...params.providerOptions, anthropic: { ...own, thinking: DROP_BLOCK } } };
}

/**
 * El modelo de Claude con su esfuerzo (salvo que la llamada pida otro razonamiento o su propio esfuerzo) y la red de
 * seguridad del razonamiento: un 400 por un bloque que ya no calza se repite una vez con DROP_BLOCK.
 */
export function withEffort(model: LanguageModelV4, effort: Effort | undefined): LanguageModelV4 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const own = (params.providerOptions?.anthropic ?? {}) as Record<string, unknown>;
        // «provider-default» o nada: lo decide Linky; cualquier otro valor lo pidió quien llama.
        if (!effort || (params.reasoning !== undefined && params.reasoning !== "provider-default") || own.effort != null) return params;
        return { ...params, providerOptions: { ...params.providerOptions, anthropic: { ...own, effort } } };
      },
      wrapGenerate: async ({ doGenerate, params, model: m }) => {
        try {
          return await doGenerate();
        } catch (e) {
          const again = isBindingMismatch(e) ? withDrop(params) : null;
          if (!again) throw e;
          return m.doGenerate(again);
        }
      },
      wrapStream: async ({ doStream, params, model: m }) => {
        try {
          return await doStream();
        } catch (e) {
          const again = isBindingMismatch(e) ? withDrop(params) : null;
          if (!again) throw e;
          return m.doStream(again);
        }
      },
    },
  }) as LanguageModelV4;
}
