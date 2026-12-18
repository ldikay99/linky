/**
 * Claude (Anthropic): cuánto piensa cada modelo y el caché de lo que se repite.
 *
 * - Esfuerzo (`effort`): lo fija cada modelo por defecto (EFFORT) y se cambia por entorno con LINKY_AI_EFFORT: un nivel para
 *   todos («low») o por modelo («claude-sonnet-5-5=low,claude-opus-5-5=medium»). Solo se pone cuando quien llama no pidió
 *   otra cosa: las revisiones cortas piden `reasoning: "none"` y el SDK lo traduce a lo mínimo que acepta cada modelo.
 * - Caché: el chat marca el comienzo que se repite (herramientas de base e instrucciones generales, ver CACHE) y la
 *   conversación entera, para que el proveedor no vuelva a procesar ni a cobrar completo lo que ya leyó.
 */
import type { LanguageModelV4 } from "@ai-sdk/provider";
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

/** El modelo de Claude con su esfuerzo, salvo que la llamada pida otro razonamiento o su propio esfuerzo. */
export function withEffort(model: LanguageModelV4, effort: Effort | undefined): LanguageModelV4 {
  if (!effort) return model;
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const own = (params.providerOptions?.anthropic ?? {}) as Record<string, unknown>;
        // «provider-default» o nada: lo decide Linky; cualquier otro valor lo pidió quien llama.
        if ((params.reasoning !== undefined && params.reasoning !== "provider-default") || own.effort != null) return params;
        return { ...params, providerOptions: { ...params.providerOptions, anthropic: { ...own, effort } } };
      },
    },
  }) as LanguageModelV4;
}
