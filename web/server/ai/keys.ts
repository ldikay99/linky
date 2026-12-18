/**
 * Probar la llave de un proveedor y consultar su saldo, sin gastar tokens: la prueba lista sus modelos (lo que también
 * llena el selector del panel) y el saldo sale de la API del proveedor cuando la tiene (DeepSeek).
 * Nunca se registra ni se devuelve la llave: solo su comienzo enmascarado.
 */
import { AI_LABEL, AI_MSG, hasCap, type AiBalance, type AiProvider } from "../../shared/ai.js";
import type { AiSecret } from "../store/ai.js";

export type Fetch = typeof fetch;
export type KeyTest = { ok: boolean; message: string; models: string[] };
/** Token de acceso de Google Cloud para una cuenta de servicio (valida las credenciales de Vertex). */
export type VertexToken = (credentials: Record<string, unknown>) => Promise<string>;

const TIMEOUT_MS = 15_000;
const VERTEX_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"];

/** Comienzo de la llave, enmascarado: suficiente para reconocerla, nunca para usarla. */
export function keyHint(secret: AiSecret): string {
  if (secret.credentials) return `Cuenta de servicio de ${String(secret.project ?? secret.credentials.project_id ?? "Google Cloud")}`;
  const k = secret.apiKey ?? "";
  return `${k.slice(0, Math.min(5, Math.floor(k.length / 4)))}••••••`;
}

/** JSON de una cuenta de servicio de Google Cloud, o null si no lo es. */
export function parseServiceAccount(raw: string): { credentials: Record<string, unknown>; project: string } | null {
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    if (j.type !== "service_account" || typeof j.client_email !== "string" || typeof j.private_key !== "string" || typeof j.project_id !== "string") return null;
    return { credentials: { type: j.type, project_id: j.project_id, client_email: j.client_email, private_key: j.private_key, private_key_id: j.private_key_id, client_id: j.client_id, token_uri: j.token_uri }, project: j.project_id };
  } catch {
    return null;
  }
}

export const defaultVertexToken: VertexToken = async (credentials) => {
  const { GoogleAuth } = await import("google-auth-library");
  const auth = new GoogleAuth({ credentials: credentials as never, scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  const token = await auth.getAccessToken();
  if (!token) throw Object.assign(new Error("sin token"), { status: 401 });
  return token;
};

async function getJson(f: Fetch, url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const r = await f(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = await r.json().catch(() => null);
  return { status: r.status, body };
}

const fail = (status: number): KeyTest => ({ ok: false, message: status === 401 || status === 403 ? AI_MSG.rejected : status >= 500 || status === 429 ? AI_MSG.unreachable : AI_MSG.unexpected, models: [] });
const ids = (list: unknown, key = "id") => (Array.isArray(list) ? list.map((m) => String((m as Record<string, unknown>)[key] ?? "")).filter(Boolean) : []);
const CHAT = /^(gpt-|o\d|chatgpt-)/;
const NOT_CHAT = /(audio|realtime|tts|transcribe|image|search|embedding|instruct)/;

/** Prueba la llave pidiendo la lista de modelos (no consume tokens). */
export async function testKey(provider: AiProvider, secret: AiSecret, deps: { fetch?: Fetch; vertexToken?: VertexToken } = {}): Promise<KeyTest> {
  const f = deps.fetch ?? fetch;
  try {
    switch (provider) {
      case "openai": {
        const r = await getJson(f, "https://api.openai.com/v1/models", { Authorization: `Bearer ${secret.apiKey}` });
        if (r.status !== 200) return fail(r.status);
        const models = ids((r.body as { data?: unknown })?.data).filter((m) => CHAT.test(m) && !NOT_CHAT.test(m));
        return { ok: true, message: `Llave válida: ${models.length} modelos de conversación disponibles.`, models };
      }
      case "anthropic": {
        const r = await getJson(f, "https://api.anthropic.com/v1/models?limit=100", { "x-api-key": secret.apiKey ?? "", "anthropic-version": "2023-06-01" });
        if (r.status !== 200) return fail(r.status);
        const models = ids((r.body as { data?: unknown })?.data);
        return { ok: true, message: `Llave válida: ${models.length} modelos disponibles.`, models };
      }
      case "gemini": {
        const r = await getJson(f, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { "x-goog-api-key": secret.apiKey ?? "" });
        if (r.status !== 200) return fail(r.status === 400 ? 401 : r.status); // Google responde 400 a una llave inválida
        const list = ((r.body as { models?: unknown })?.models ?? []) as Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        const models = list.filter((m) => m.supportedGenerationMethods?.includes("generateContent")).map((m) => String(m.name ?? "").replace(/^models\//, "")).filter((m) => m.startsWith("gemini"));
        return { ok: true, message: `Llave válida: ${models.length} modelos de conversación disponibles.`, models };
      }
      case "deepseek": {
        const r = await getJson(f, "https://api.deepseek.com/models", { Authorization: `Bearer ${secret.apiKey}` });
        if (r.status !== 200) return fail(r.status);
        const models = ids((r.body as { data?: unknown })?.data);
        return { ok: true, message: `Llave válida: ${models.length} modelos disponibles.`, models };
      }
      case "vertex": {
        if (!secret.credentials) return { ok: false, message: AI_MSG.vertexJson, models: [] };
        await (deps.vertexToken ?? defaultVertexToken)(secret.credentials);
        return { ok: true, message: "Credenciales válidas de la cuenta de servicio.", models: VERTEX_MODELS };
      }
    }
  } catch (e) {
    const status = (e as { status?: number; response?: { status?: number } }).status ?? (e as { response?: { status?: number } }).response?.status;
    if (status === 400 || status === 401 || status === 403) return fail(401);
    return { ok: false, message: AI_MSG.unreachable, models: [] };
  }
}

/** Saldo del proveedor si su API lo informa (DeepSeek); si no, el aviso para revisarlo en su consola. */
export async function balanceOf(provider: AiProvider, secret: AiSecret, deps: { fetch?: Fetch } = {}): Promise<Omit<AiBalance, "id" | "name">> {
  const base = { provider, label: AI_LABEL[provider] };
  if (!hasCap(provider, "balance")) return { ...base, available: null, balances: [], message: AI_MSG.noBalance };
  try {
    const r = await getJson(deps.fetch ?? fetch, "https://api.deepseek.com/user/balance", { Authorization: `Bearer ${secret.apiKey}` });
    if (r.status !== 200) return { ...base, available: null, balances: [], message: fail(r.status).message };
    const b = r.body as { is_available?: boolean; balance_infos?: Array<{ currency?: string; total_balance?: string | number }> };
    const balances = (b.balance_infos ?? []).map((x) => ({ currency: String(x.currency ?? ""), total: Number(x.total_balance ?? 0) })).filter((x) => x.currency && Number.isFinite(x.total));
    return { ...base, available: Boolean(b.is_available), balances, message: null };
  } catch {
    return { ...base, available: null, balances: [], message: AI_MSG.unreachable };
  }
}
