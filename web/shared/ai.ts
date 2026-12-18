/**
 * Conexiones de IA que crea el administrador (varias por proveedor): catálogo, capacidades, validación y lo que ve el panel.
 * Igual en el servidor (que lo exige) y en la interfaz (que solo muestra lo permitido). Detalle en web/README.md.
 */
import { z } from "zod";

export const AI_PROVIDERS = ["openai", "anthropic", "gemini", "vertex", "deepseek"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_LABEL: Record<AiProvider, string> = { openai: "OpenAI", anthropic: "Anthropic (Claude)", gemini: "Gemini", vertex: "Vertex AI (Google Cloud)", deepseek: "DeepSeek" };

/**
 * Lo que cada proveedor hace por sí mismo. vision: lee imágenes; pdf: lee PDF; embed: vectores para la memoria;
 * dictation: transcribe audio; balance: informa el saldo por su API.
 */
export type AiCapability = "vision" | "pdf" | "embed" | "dictation" | "balance";
export const AI_CAPS: Record<AiProvider, readonly AiCapability[]> = {
  openai: ["vision", "pdf", "embed", "dictation"],
  anthropic: ["vision", "pdf"],
  gemini: ["vision", "pdf", "embed", "dictation"],
  vertex: ["vision", "pdf", "embed", "dictation"],
  deepseek: ["balance"],
};
export const hasCap = (p: AiProvider, c: AiCapability) => AI_CAPS[p].includes(c);

/** Modelo de conversación sugerido si el admin no elige otro. */
export const AI_DEFAULT_MODEL: Record<AiProvider, string> = {
  openai: "gpt-6.2-sol",
  anthropic: "claude-sonnet-5-5",
  gemini: "gemini-3.8-flash",
  vertex: "gemini-3.8-flash",
  deepseek: "deepseek-flash",
};
export const AI_EMBED_MODEL: Partial<Record<AiProvider, string>> = { openai: "text-embedding-3-small", gemini: "gemini-embedding-001", vertex: "text-embedding-005" };
export const AI_DICTATION_MODEL: Partial<Record<AiProvider, string>> = { openai: "gpt-4o-mini-transcribe", gemini: "gemini-3.5-transcribe", vertex: "gemini-2.5-flash" };

/** Orden de preferencia cuando la tarea está en «Automático» (el principal va primero si la tiene). */
export const AI_PREFERENCE: Record<"vision" | "embed" | "dictation", readonly AiProvider[]> = {
  vision: ["gemini", "openai", "anthropic", "vertex"],
  embed: ["openai", "gemini", "vertex"],
  dictation: ["openai", "gemini", "vertex"],
};

/** Para qué se usó la IA (consumo por persona). */
export const AI_PURPOSES = ["chat", "resumen", "adjuntos", "memoria", "dictado"] as const;
export type AiPurpose = (typeof AI_PURPOSES)[number];
export const AI_PURPOSE_LABEL: Record<AiPurpose, string> = { chat: "Conversación", resumen: "Resumen del contexto", adjuntos: "Lectura de adjuntos", memoria: "Memoria", dictado: "Dictado" };

export const AI_MSG = {
  keyRequired: "Pega la llave del proveedor.",
  keyFormat: "La llave no tiene el formato esperado.",
  vertexJson: "Pega el JSON completo de la cuenta de servicio de Google Cloud.",
  location: "Región inválida (por ejemplo us-central1).",
  model: "Nombre de modelo inválido.",
  notConnected: "Ese proveedor no está conectado.",
  noConnection: "Esa conexión no existe.",
  nameTaken: "Ya hay una conexión con ese nombre.",
  nameRequired: "Ponle un nombre a la conexión.",
  noCap: (what: string) => `Ese proveedor no puede ${what}.`,
  rejected: "El proveedor rechazó la llave. Revisa que esté completa y activa.",
  unreachable: "No se pudo comunicar con el proveedor. Revisa la conexión e inténtalo de nuevo.",
  unexpected: "El proveedor respondió algo inesperado. Inténtalo de nuevo.",
  noBalance: "Este proveedor no informa el saldo por su API; revísalo en su consola.",
  reconnect: "La llave guardada no abre con la clave maestra actual: vuelve a conectar este proveedor.",
} as const;

const modelId = z.string().trim().min(1, { error: AI_MSG.model }).max(120, { error: AI_MSG.model }).regex(/^[A-Za-z0-9._:/@-]+$/, { error: AI_MSG.model });
const apiKey = z.string({ error: AI_MSG.keyRequired }).trim().min(1, { error: AI_MSG.keyRequired }).max(400, { error: AI_MSG.keyFormat }).regex(/^[\x21-\x7e]{16,400}$/, { error: AI_MSG.keyFormat });

const connName = z.string({ error: AI_MSG.nameRequired }).trim().min(1, { error: AI_MSG.nameRequired }).max(60, { error: "El nombre admite hasta 60 caracteres." });

/** Agregar una conexión a un proveedor, o editar una (todo opcional al editar: solo cambia lo que llega). */
export const aiConnectSchema = z.object({
  /** Cómo se llama en el panel («Producción», «Pruebas»). Sin nombre, el del proveedor con su número. */
  name: connName.optional(),
  key: apiKey.optional(),
  /** Vertex: JSON de la cuenta de servicio (credenciales de Google Cloud). */
  credentials: z.string().trim().max(20_000, { error: AI_MSG.vertexJson }).optional(),
  location: z.string().trim().regex(/^[a-z]+-[a-z]+\d+$|^global$/, { error: AI_MSG.location }).optional(),
  model: modelId.optional(),
});
export type AiConnectInput = z.infer<typeof aiConnectSchema>;
export const aiAddSchema = aiConnectSchema.extend({ provider: z.enum(AI_PROVIDERS, { error: "Proveedor desconocido." }) });
export type AiAddInput = z.infer<typeof aiAddSchema>;

const provider = z.enum(AI_PROVIDERS);
/** Qué usa cada tarea en toda la plataforma. auto: el mejor conectado; none/browser: las herramientas internas. */
export const aiSettingsSchema = z.object({
  chat: provider.nullable(),
  vision: z.union([z.literal("auto"), z.literal("none"), provider]),
  embed: z.union([z.literal("auto"), z.literal("none"), provider]),
  dictation: z.union([z.literal("auto"), z.literal("browser"), provider]),
  /** Si el principal falla, el chat sigue con otro proveedor conectado. */
  fallback: z.boolean(),
});
export type AiSettings = z.infer<typeof aiSettingsSchema>;
export const AI_DEFAULT_SETTINGS: AiSettings = { chat: null, vision: "auto", embed: "auto", dictation: "auto", fallback: true };

/** Lo que el panel muestra de una conexión: nunca la llave, solo su comienzo enmascarado. */
export type AiConnectionView = {
  /** De la conexión (no del proveedor: puede haber varias del mismo). */
  id: string;
  provider: AiProvider;
  name: string;
  label: string;
  keyHint: string;
  location: string | null;
  model: string;
  models: string[];
  test: { ok: boolean; at: number; message: string } | null;
  capabilities: AiCapability[];
  updatedAt: number;
};

/** Quién hace cada tarea ahora, con el plan B si no hay ninguno. */
export type AiRoute = { provider: AiProvider | null; model: string | null; fallback: string; name?: string | null };
export type AiAdminView = {
  /** db: configurado en el panel. env: variables de entorno (mientras el panel no tenga conexiones). none: sin IA. */
  source: "db" | "env" | "none";
  env: { provider: string; model: string } | null;
  /** Algo que impide usar lo configurado (p. ej. llaves guardadas que no se pueden leer). */
  problem: string | null;
  /** En el orden de uso: la principal primero y las demás, de respaldo, detrás. */
  connections: AiConnectionView[];
  /** La conexión principal de la conversación. */
  main: string | null;
  settings: AiSettings;
  routes: { chat: AiRoute; vision: AiRoute; embed: AiRoute; dictation: AiRoute; backup: Array<{ id: string; name: string; provider: AiProvider }> };
};

export type AiBalance = { id: string; name: string; provider: AiProvider; label: string; available: boolean | null; balances: Array<{ currency: string; total: number }>; message: string | null };

export type AiUsageRow = { userId: string; name: string; calls: number; inputTokens: number; outputTokens: number; byProvider: Array<{ provider: string; model: string; calls: number; inputTokens: number; outputTokens: number }>; byPurpose: Array<{ purpose: AiPurpose; calls: number; tokens: number }> };
export type AiUsageReport = { days: number; since: string; people: AiUsageRow[]; connections: Array<{ id: string; name: string; provider: string; calls: number; inputTokens: number; outputTokens: number }>; totals: { calls: number; inputTokens: number; outputTokens: number } };
