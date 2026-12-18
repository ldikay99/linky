/**
 * Proveedores de IA intercambiables por entorno (LINKY_AI_PROVIDER + LINKY_AI_MODEL).
 * Cada SDK lee su clave de su variable estándar; aquí solo se elige y se valida que exista.
 *
 *   openai     OPENAI_API_KEY
 *   anthropic  ANTHROPIC_API_KEY                         (Claude)
 *   google     GOOGLE_GENERATIVE_AI_API_KEY              (Gemini por AI Studio)
 *   vertex     GOOGLE_VERTEX_PROJECT + GOOGLE_VERTEX_LOCATION + credenciales de GCP (ADC)
 *   mistral    MISTRAL_API_KEY
 *   deepseek   DEEPSEEK_API_KEY
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import type { EmbeddingModel, LanguageModel, TranscriptionModel } from "ai";
import type { AiPurpose } from "../../shared/ai.js";
import type { AiStatus } from "../../shared/protocol.js";
import type { Config, ProviderId } from "../config.js";
import { effortFor, withEffort } from "./claude.js";

const DEFAULT_MODEL: Record<Exclude<ProviderId, "none">, string> = {
  openai: "gpt-6.2-sol",
  anthropic: "claude-sonnet-5-5",
  google: "gemini-3.8-flash",
  vertex: "gemini-3.8-flash",
  mistral: "mistral-large-latest",
  deepseek: "deepseek-flash",
};

const REQUIRED_ENV: Record<Exclude<ProviderId, "none">, string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY"],
  vertex: ["GOOGLE_VERTEX_PROJECT"],
  mistral: ["MISTRAL_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
};

/** Un adjunto para leerlo con otro proveedor. */
export type AttachmentBytes = { id: string; name: string; mediaType: string; bytes: Uint8Array };

/**
 * La IA de la web. Lo básico (modelo, transcriptor, embeddings) basta para las pruebas y para el modo por variables
 * de entorno; el resto lo agrega el hub de proveedores (ai/hub.ts) cuando el administrador los conecta en el panel.
 */
export type Ai = {
  status: AiStatus;
  model: LanguageModel | null;
  transcriber: TranscriptionModel | null;
  embedder: EmbeddingModel | null;
  problem: string | null;
  /** Modelo del chat para esta persona: anota su consumo y, si el principal falla, sigue con otro proveedor. */
  modelFor?: (userId: string, purpose: AiPurpose) => LanguageModel | null;
  /** ¿El modelo del chat lee este tipo de adjunto directo? */
  readsNatively?: (mediaType: string) => boolean;
  /** Lee una imagen o un PDF con otro proveedor que sí puede; null si ninguno pudo (plan B: el texto extraído). */
  readAttachment?: (userId: string, file: AttachmentBytes, signal?: AbortSignal) => Promise<string | null>;
  /** ¿Hay algún proveedor conectado que pueda leer este tipo con readAttachment? */
  sees?: (mediaType: string) => boolean;
  /** Dictado: server si hay un proveedor que transcribe; si no, el del navegador. */
  dictation?: "server" | "browser";
  /** Transcribe con el mejor proveedor disponible y, si falla, con el siguiente. */
  /** `seconds`: lo que dura, medido por Linky; cuenta en el consumo del día de la persona. */
  transcribe?: (userId: string, audio: Uint8Array, mediaType: string, context: string, signal: AbortSignal, seconds: number) => Promise<string>;
  /** Anota el consumo de los vectores de la memoria de la persona. */
  embedUsed?: (userId: string, tokens: number) => void;
};

const EMBED_DEFAULT: Record<"openai" | "google" | "vertex" | "mistral", string> = {
  openai: "text-embedding-3-small",
  google: "gemini-embedding-001",
  vertex: "text-embedding-005",
  mistral: "mistral-embed",
};

/** Modelo de embeddings para la memoria (null = búsqueda por palabras, sin enviar nada a un tercero). */
function createEmbedder(config: Config, env: NodeJS.ProcessEnv): EmbeddingModel | null {
  let p = config.embed.provider;
  if (p === "none") return null;
  if (p === "auto") {
    const ai = config.ai.provider;
    if (ai !== "openai" && ai !== "google" && ai !== "vertex" && ai !== "mistral") return null; // Claude y DeepSeek no tienen embeddings
    p = ai;
  }
  if (REQUIRED_ENV[p].some((k) => !env[k]?.trim())) return null;
  const id = config.embed.model ?? EMBED_DEFAULT[p];
  switch (p) {
    case "openai":
      return createOpenAI().embeddingModel(id);
    case "google":
      return createGoogleGenerativeAI().embeddingModel(id);
    case "vertex":
      return createVertex({ project: env.GOOGLE_VERTEX_PROJECT, location: env.GOOGLE_VERTEX_LOCATION ?? "us-central1" }).textEmbeddingModel(id);
    case "mistral":
      return createMistral().textEmbeddingModel(id);
  }
}

export function createAi(config: Config, env: NodeJS.ProcessEnv = process.env): Ai {
  const transcriber = config.stt.provider === "openai" && env.OPENAI_API_KEY ? createOpenAI().transcription(config.stt.model ?? "gpt-4o-mini-transcribe") : null;
  const embedder = createEmbedder(config, env);
  const provider = config.ai.provider;
  if (provider === "none") return { status: { configured: false, provider: null, model: null }, model: null, transcriber, embedder, problem: null };
  const missing = REQUIRED_ENV[provider].filter((k) => !env[k]?.trim());
  const modelId = config.ai.model ?? DEFAULT_MODEL[provider];
  if (missing.length) {
    return {
      status: { configured: false, provider, model: modelId },
      model: null,
      transcriber,
      embedder,
      problem: `Falta ${missing.join(", ")} para el proveedor ${provider}.`,
    };
  }
  const model: LanguageModel = (() => {
    switch (provider) {
      case "openai":
        return createOpenAI()(modelId);
      case "anthropic":
        return withEffort(createAnthropic()(modelId), effortFor(modelId, config.ai.effort));
      case "google":
        return createGoogleGenerativeAI()(modelId);
      case "vertex":
        return createVertex({ project: env.GOOGLE_VERTEX_PROJECT, location: env.GOOGLE_VERTEX_LOCATION ?? "us-central1" })(modelId);
      case "mistral":
        return createMistral()(modelId);
      case "deepseek":
        return createDeepSeek()(modelId);
    }
  })();
  return { status: { configured: true, provider, model: modelId }, model, transcriber, embedder, problem: null };
}

/** Qué formatos de adjunto lee cada proveedor de forma nativa (el resto va como texto extraído). */
export function nativeFile(provider: string | null, mediaType: string): boolean {
  const images = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  if (images.includes(mediaType)) return provider !== "deepseek";
  if (mediaType === "application/pdf") return provider === "anthropic" || provider === "google" || provider === "vertex" || provider === "openai";
  return false;
}
