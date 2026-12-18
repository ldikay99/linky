/**
 * Proveedores de IA de la plataforma: los conecta el administrador en el panel (llaves cifradas en la base) y se
 * aplican sin reiniciar. Sin ninguno en la base, sigue la configuración por variables de entorno (createAi).
 *
 * Cada tarea usa lo mejor que haya conectado y tiene plan B:
 * - Conversación: el principal; si falla, el siguiente proveedor conectado (failover.ts).
 * - Imágenes y PDF: el principal si los lee; si no, otro con visión los lee y su lectura entra como texto;
 *   si ninguno puede, el texto que extrae Linky.
 * - Memoria: vectores del proveedor elegido (o el primero que los tenga); si no hay o fallan, búsqueda por palabras.
 *   No se mezclan vectores de dos proveedores: no son comparables entre sí.
 * - Dictado: el transcriptor del proveedor (y el siguiente si falla); sin ninguno, el dictado del navegador.
 * Cada llamada anota tokens por persona, día, proveedor, modelo y uso (ai_usage).
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText, transcribe as sdkTranscribe, type EmbeddingModel, type LanguageModel, type TranscriptionModel } from "ai";
import { recordSecretAccess } from "../../../agent/lib/security/secretAudit.js";
import {
  AI_CAPS,
  AI_DEFAULT_MODEL,
  AI_DEFAULT_SETTINGS,
  AI_DICTATION_MODEL,
  AI_EMBED_MODEL,
  AI_LABEL,
  AI_MSG,
  AI_PREFERENCE,
  AI_PROVIDERS,
  AI_PURPOSES,
  hasCap,
  type AiAdminView,
  type AiBalance,
  type AiConnectInput,
  type AiProvider,
  type AiPurpose,
  type AiRoute,
  type AiSettings,
  type AiUsageReport,
} from "../../shared/ai.js";
import { transcriptionOptions } from "../../shared/dictation.js";
import type { AiStatus } from "../../shared/protocol.js";
import { MSG } from "../../shared/messages.js";
import { todayIn } from "../chat/local.js";
import { expected } from "../errors.js";
import { readTopes } from "../uso/topes.js";
import type { Config } from "../config.js";
import type { AiProviderRow, AiSecret } from "../store/ai.js";
import type { Store } from "../store/db.js";
import { failoverModel, isV4, type Candidate } from "./failover.js";
import { balanceOf, keyHint, parseServiceAccount, testKey, type Fetch, type VertexToken } from "./keys.js";
import { createAi, nativeFile, type Ai, type AttachmentBytes } from "./providers.js";

/** Lo que ofrece un proveedor conectado (las pruebas pasan modelos falsos). */
export type ProviderKit = {
  chat(modelId: string): LanguageModel;
  embed?(modelId: string): EmbeddingModel;
  transcription?(modelId: string): TranscriptionModel;
};
export type ProviderFactory = (row: AiProviderRow) => ProviderKit;

export type AiHubDeps = {
  config: Config;
  store: Store;
  env?: NodeJS.ProcessEnv;
  /** La IA por variables de entorno; por defecto createAi(config, env). */
  base?: Ai;
  fetch?: Fetch;
  factory?: ProviderFactory;
  vertexToken?: VertexToken;
};

const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** Tipos que un proveedor con visión puede leer por Linky. */
export const readableByVision = (mediaType: string) => IMAGES.has(mediaType) || mediaType === "application/pdf";
/** ¿El proveedor lee este adjunto directo? */
export const providerReads = (p: AiProvider, mediaType: string) => (IMAGES.has(mediaType) ? hasCap(p, "vision") : mediaType === "application/pdf" ? hasCap(p, "pdf") : false);

const TZ = process.env.LINKY_TZ || "America/Bogota";
/** Tokens que cuenta cada segundo de audio transcrito. */
export const AUDIO_TOKENS_PER_SECOND = 32;
const READ_PROMPT =
  "Lee este adjunto. Primero copia todo el texto que se ve, tal cual. Luego describe en pocas líneas lo que muestra " +
  "(pantallas, tablas, gráficos, estados, fechas, números y nombres). Español. No inventes nada que no se vea.";
const READ_CACHE = 300;
/** Cada cuánto otra instancia revisa si cambió la configuración. */
const WATCH_MS = 30_000;

export function defaultFactory(fetchImpl?: Fetch): ProviderFactory {
  return (row) => {
    const k = row.secret.apiKey;
    const f = fetchImpl ? { fetch: fetchImpl } : {};
    switch (row.provider) {
      case "openai": {
        const p = createOpenAI({ apiKey: k, ...f });
        return { chat: (m) => p(m), embed: (m) => p.embeddingModel(m), transcription: (m) => p.transcription(m) };
      }
      case "anthropic": {
        const p = createAnthropic({ apiKey: k, ...f });
        return { chat: (m) => p(m) };
      }
      case "gemini": {
        const p = createGoogleGenerativeAI({ apiKey: k, ...f });
        return { chat: (m) => p(m), embed: (m) => p.embeddingModel(m), transcription: (m) => p.transcription(m) };
      }
      case "vertex": {
        const p = createVertex({
          project: String(row.secret.project ?? ""),
          location: row.location ?? "us-central1",
          googleAuthOptions: { credentials: row.secret.credentials as never, scopes: ["https://www.googleapis.com/auth/cloud-platform"] },
          ...f,
        });
        return { chat: (m) => p(m), embed: (m) => p.textEmbeddingModel(m), transcription: (m) => p.transcription(m) };
      }
      case "deepseek": {
        const p = createDeepSeek({ apiKey: k, ...f });
        return { chat: (m) => p(m) };
      }
    }
  };
}

/** Nombre del proveedor del entorno con el del panel (Google por AI Studio es Gemini). */
const envName = (p: string | null) => (p === "google" ? "gemini" : (p ?? ""));

type Dictator = { provider: AiProvider; modelId: string; model: TranscriptionModel };
type State = {
  source: "db" | "env" | "none";
  rows: AiProviderRow[];
  /** Conectados cuya llave no abre con la clave maestra actual: no se usan y el panel pide reconectarlos. */
  stale: AiProviderRow[];
  settings: AiSettings;
  status: AiStatus;
  problem: string | null;
  chat: Candidate[];
  vision: Candidate[];
  embed: { provider: string; modelId: string; model: EmbeddingModel } | null;
  dictation: Dictator[];
  envTranscriber: TranscriptionModel | null;
  reads: (mediaType: string) => boolean;
};

export type AiHub = Ai & {
  readonly isHub: true;
  ready: Promise<void>;
  reload(): Promise<void>;
  /** Revisa cada tanto si otra instancia cambió la configuración (servidor con varias instancias). */
  watch(): () => void;
  view(): Promise<AiAdminView>;
  connect(provider: AiProvider, input: AiConnectInput, by: string): Promise<{ ok: boolean; message: string }>;
  retest(provider: AiProvider, by: string): Promise<{ ok: boolean; message: string }>;
  disconnect(provider: AiProvider): Promise<boolean>;
  saveSettings(s: AiSettings, by: string): Promise<{ ok: boolean; message: string }>;
  balances(): Promise<AiBalance[]>;
  usage(days: number): Promise<AiUsageReport>;
};

export const isAiHub = (ai: Ai): ai is AiHub => (ai as Partial<AiHub>).isHub === true;

export function createAiHub(deps: AiHubDeps): AiHub {
  const env = deps.env ?? process.env;
  const base = deps.base ?? createAi(deps.config, env);
  const factory = deps.factory ?? defaultFactory(deps.fetch);
  const { store } = deps;
  const readCache = new Map<string, string>();
  let stamp = "";

  const record = (userId: string | null, purpose: AiPurpose, provider: string, model: string, input: number, output: number) => {
    if (!userId) return;
    void store.addAiUsage({ userId, day: todayIn(TZ), provider, model, purpose, inputTokens: input, outputTokens: output }).catch(() => undefined);
  };

  function envState(): State {
    const provider = envName(base.status.provider);
    const model = base.model;
    const chat: Candidate[] = model && isV4(model) ? [{ provider, modelId: base.status.model ?? model.modelId, model, reads: (t) => nativeFile(base.status.provider, t) }] : [];
    return {
      source: base.status.configured || base.status.provider ? "env" : "none",
      rows: [],
      stale: [],
      settings: AI_DEFAULT_SETTINGS,
      status: base.status,
      problem: base.problem,
      chat,
      // Con un solo proveedor, por entorno, el del chat también lee las hojas escaneadas si ve imágenes.
      vision: chat.filter((c) => c.reads("image/jpeg")),
      embed: base.embedder ? { provider: envName(deps.config.embed.provider === "auto" ? base.status.provider : deps.config.embed.provider), modelId: deps.config.embed.model ?? "", model: base.embedder } : null,
      dictation: [],
      envTranscriber: base.transcriber,
      reads: (t) => nativeFile(base.status.provider, t),
    };
  }

  function dbState(rows: AiProviderRow[], settings: AiSettings): State {
    const kits = new Map<AiProvider, ProviderKit>();
    for (const r of rows) kits.set(r.provider, factory(r));
    const connected = rows.map((r) => r.provider);
    const row = (p: AiProvider) => rows.find((r) => r.provider === p)!;
    const cand = (p: AiProvider): Candidate | null => {
      const m = kits.get(p)!.chat(row(p).model);
      return isV4(m) ? { provider: p, modelId: row(p).model, model: m, reads: (t) => providerReads(p, t) } : null;
    };
    const main = settings.chat && connected.includes(settings.chat) ? settings.chat : connected[0];
    const order = [main, ...connected.filter((p) => p !== main && settings.fallback)];
    const chat = order.map(cand).filter((c): c is Candidate => c !== null);
    const able = (cap: "vision" | "embed" | "dictation", chosen: string) => {
      if (chosen === "none" || chosen === "browser") return [];
      const pref = AI_PREFERENCE[cap].filter((p) => connected.includes(p) && hasCap(p, cap));
      const first = AI_PROVIDERS.includes(chosen as AiProvider) && pref.includes(chosen as AiProvider) ? (chosen as AiProvider) : null;
      return first ? [first, ...pref.filter((p) => p !== first)] : pref;
    };
    const vision = able("vision", settings.vision).map(cand).filter((c): c is Candidate => c !== null);
    const embedP = able("embed", settings.embed)[0];
    const embedModel = embedP ? kits.get(embedP)!.embed?.(AI_EMBED_MODEL[embedP]!) : undefined;
    const dictation = able("dictation", settings.dictation)
      .map((p): Dictator | null => {
        const m = kits.get(p)!.transcription?.(AI_DICTATION_MODEL[p]!);
        return m ? { provider: p, modelId: AI_DICTATION_MODEL[p]!, model: m } : null;
      })
      .filter((d): d is Dictator => d !== null);
    return {
      source: "db",
      rows,
      stale: [],
      settings: { ...settings, chat: main },
      status: { configured: chat.length > 0, provider: main, model: row(main).model },
      problem: null,
      chat,
      vision,
      embed: embedP && embedModel ? { provider: embedP, modelId: AI_EMBED_MODEL[embedP]!, model: embedModel } : null,
      dictation,
      envTranscriber: null,
      reads: (t) => providerReads(main, t),
    };
  }

  let state: State = envState();

  async function reload() {
    try {
      let all: AiProviderRow[];
      let settings: AiSettings;
      [all, settings, stamp] = await Promise.all([store.aiProviders(), store.aiSettings(), store.aiStamp()]);
      const rows = all.filter((r) => !r.unreadable);
      const stale = all.filter((r) => r.unreadable);
      for (const r of all) recordSecretAccess(`ai.api-key:${r.provider}`, "read", r.unreadable ? "error" : "ok", "db");
      state = rows.length ? dbState(rows, settings) : envState();
      if (stale.length) {
        const names = stale.map((r) => AI_LABEL[r.provider]).join(", ");
        const meanwhile = rows.length ? "" : " Mientras, se usa la configuración del entorno.";
        state = { ...state, stale, problem: `No se pudieron leer los proveedores de IA guardados (${names}): su llave no abre con la clave maestra actual. Vuelve a conectarlos en este panel.${meanwhile}` };
      }
    } catch {
      // Llaves ilegibles (otra clave maestra), base caída o un proveedor que no arranca: sigue lo del entorno.
      state = { ...envState(), problem: "No se pudieron leer los proveedores de IA guardados; se usa la configuración del entorno." };
    }
    readCache.clear();
  }

  const ready = reload();

  /** El chat (o el lector de adjuntos) para una persona: anota su consumo en ese uso. */
  function modelOf(chain: Candidate[], userId: string | null, purpose: AiPurpose): LanguageModel | null {
    if (!chain.length) return null;
    return failoverModel(chain, (c, u) => record(userId, purpose, c.provider, c.modelId, u.input, u.output));
  }

  async function readAttachment(userId: string, file: AttachmentBytes, signal?: AbortSignal): Promise<string | null> {
    const key = `${userId}:${file.id}`;
    const hit = readCache.get(key);
    if (hit) return hit;
    const chain = state.vision.filter((c) => c.reads(file.mediaType));
    if (!chain.length) return null;
    try {
      const r = await generateText({
        model: modelOf(chain, userId, "adjuntos")!,
        messages: [{ role: "user", content: [{ type: "text", text: READ_PROMPT }, { type: "file", data: file.bytes, mediaType: file.mediaType, filename: file.name }] }],
        maxOutputTokens: 2_000,
        maxRetries: 1,
        abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
      });
      const text = r.text.trim();
      if (!text) return null;
      if (readCache.size >= READ_CACHE) readCache.delete(readCache.keys().next().value!);
      readCache.set(key, text);
      return text;
    } catch {
      return null; // plan B: el texto que extrae Linky
    }
  }

  /**
   * El tipo de audio lo detecta cada SDK por su contenido. Los proveedores no dicen cuántos tokens gastó un audio: cuenta lo que dura, a
   * 32 tokens por segundo (lo que documenta Gemini), y si con eso la persona pasa de su tope del día, no se transcribe.
   */
  async function transcribe(userId: string, audio: Uint8Array, _mediaType: string, context: string, signal: AbortSignal, seconds: number): Promise<string> {
    const cost = Math.ceil(Math.max(0, seconds) * AUDIO_TOKENS_PER_SECOND);
    const { diario } = await readTopes(store, deps.config.ai.topes);
    if (diario > 0) {
      const today = (await store.aiUsage(todayIn(TZ))).reduce((n, r) => n + (r.userId === userId ? r.inputTokens + r.outputTokens : 0), 0);
      if (today + cost > diario) throw expected(MSG.transcribeDaily, 429);
    }
    const list: Array<{ provider: string; modelId: string; model: TranscriptionModel }> = state.dictation.length
      ? state.dictation
      : state.envTranscriber
        ? [{ provider: "openai", modelId: deps.config.stt.model ?? "gpt-4o-mini-transcribe", model: state.envTranscriber }]
        : [];
    let last: unknown = new Error(AI_MSG.unreachable);
    for (const d of list) {
      try {
        const r = await sdkTranscribe({
          model: d.model,
          audio,
          providerOptions: d.provider === "openai" ? { openai: transcriptionOptions(context) } : {},
          abortSignal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        });
        record(userId, "dictado", d.provider, d.modelId, cost, Math.ceil(r.text.length / 4));
        return r.text;
      } catch (e) {
        if (signal.aborted) throw e;
        last = e;
      }
    }
    throw last;
  }

  function routeOf(chain: Array<{ provider: string; modelId: string }>, fallback: string): AiRoute {
    const c = chain[0];
    return { provider: c ? (c.provider as AiProvider) : null, model: c?.modelId ?? null, fallback };
  }

  async function view(): Promise<AiAdminView> {
    await ready;
    const s = state;
    const main = s.chat[0];
    return {
      source: s.source,
      env: base.status.provider ? { provider: envName(base.status.provider), model: base.status.model ?? "" } : null,
      problem: s.problem,
      providers: [...s.rows, ...s.stale].map((r) => ({
        id: r.provider,
        label: AI_LABEL[r.provider],
        keyHint: r.keyHint,
        location: r.location,
        model: r.model,
        models: r.models.includes(r.model) ? r.models : [r.model, ...r.models],
        test: r.unreadable ? { ok: false, at: r.updatedAt, message: AI_MSG.reconnect } : r.test,
        capabilities: [...AI_CAPS[r.provider]],
        updatedAt: r.updatedAt,
      })),
      settings: s.settings,
      routes: {
        chat: routeOf(main ? [main] : [], "Acciones directas de Linky, sin asistente"),
        vision: routeOf(main && s.reads("image/png") ? [main] : s.vision, "El texto que Linky extrae de cada adjunto"),
        embed: routeOf(s.embed ? [s.embed] : [], "Búsqueda por palabras"),
        dictation: routeOf(s.dictation.length ? s.dictation : s.envTranscriber ? [{ provider: "openai", modelId: deps.config.stt.model ?? "gpt-4o-mini-transcribe" }] : [], "El dictado del navegador"),
        backup: s.chat.slice(1).map((c) => c.provider as AiProvider),
      },
    };
  }

  /** Arma el secreto con lo que llegó (o el guardado, si solo cambia el modelo o la región). */
  function secretOf(provider: AiProvider, input: AiConnectInput, prev: AiProviderRow | undefined): AiSecret | string {
    if (provider === "vertex") {
      if (input.credentials) return parseServiceAccount(input.credentials) ?? AI_MSG.vertexJson;
      return prev?.secret ?? AI_MSG.vertexJson;
    }
    if (input.key) return { apiKey: input.key };
    return prev?.secret ?? AI_MSG.keyRequired;
  }

  /** Los conectados cuya llave abre: uno ilegible cuenta como no conectado (se reconecta con su llave). */
  const readableProviders = async () => (await store.aiProviders()).filter((r) => !r.unreadable);

  async function connect(provider: AiProvider, input: AiConnectInput, by: string) {
    await ready;
    const prev = (await readableProviders()).find((r) => r.provider === provider);
    const secret = secretOf(provider, input, prev);
    if (typeof secret === "string") return { ok: false, message: secret };
    const location = provider === "vertex" ? (input.location ?? prev?.location ?? "us-central1") : null;
    const fresh = Boolean(input.key || input.credentials) || location !== (prev?.location ?? null);
    const test = fresh || !prev ? await testKey(provider, secret, deps) : { ok: true, message: prev.test?.message ?? "", models: prev.models };
    if (!test.ok) {
      recordSecretAccess(`ai.api-key:${provider}`, "write", "error", "db");
      return { ok: false, message: test.message };
    }
    const model = input.model ?? prev?.model ?? defaultModel(provider, test.models);
    if (input.model && test.models.length && !test.models.includes(input.model)) return { ok: false, message: "Ese modelo no está en la lista del proveedor." };
    await store.saveAiProvider({
      provider,
      secret,
      keyHint: keyHint(secret),
      location,
      model,
      models: test.models,
      test: fresh || !prev ? { ok: true, at: Date.now(), message: test.message } : prev.test,
      updatedBy: by,
    });
    if (fresh) recordSecretAccess(`ai.api-key:${provider}`, "write", "ok", "db");
    // El primero que se conecta queda como principal.
    const settings = await store.aiSettings();
    if (!settings.chat) await store.saveAiSettings({ ...settings, chat: provider }, by);
    await reload();
    return { ok: true, message: test.message };
  }

  async function retest(provider: AiProvider, by: string) {
    await ready;
    const prev = (await store.aiProviders()).find((r) => r.provider === provider);
    if (!prev) return { ok: false, message: AI_MSG.notConnected };
    if (prev.unreadable) return { ok: false, message: AI_MSG.reconnect };
    const test = await testKey(provider, prev.secret, deps);
    await store.saveAiProvider({ ...prev, models: test.ok ? test.models : prev.models, test: { ok: test.ok, at: Date.now(), message: test.message }, updatedBy: by });
    await reload();
    return { ok: test.ok, message: test.message };
  }

  async function disconnect(provider: AiProvider) {
    await ready;
    const done = await store.deleteAiProvider(provider);
    if (done) {
      recordSecretAccess(`ai.api-key:${provider}`, "delete", "ok", "db");
      const settings = await store.aiSettings();
      if (settings.chat === provider) await store.saveAiSettings({ ...settings, chat: null }, null);
    }
    await reload();
    return done;
  }

  async function saveSettings(s: AiSettings, by: string) {
    await ready;
    const connected = (await readableProviders()).map((r) => r.provider);
    const check = (v: string, cap: "vision" | "embed" | "dictation", what: string) =>
      AI_PROVIDERS.includes(v as AiProvider) ? (!connected.includes(v as AiProvider) ? AI_MSG.notConnected : !hasCap(v as AiProvider, cap) ? AI_MSG.noCap(what) : null) : null;
    const problem =
      (s.chat && !connected.includes(s.chat) ? AI_MSG.notConnected : null) ??
      check(s.vision, "vision", "leer imágenes") ??
      check(s.embed, "embed", "crear vectores") ??
      check(s.dictation, "dictation", "transcribir audio");
    if (problem) return { ok: false, message: problem };
    await store.saveAiSettings(s, by);
    await reload();
    return { ok: true, message: "Guardado. Ya lo usa toda la plataforma." };
  }

  async function balances(): Promise<AiBalance[]> {
    await ready;
    if (state.source === "db") return Promise.all(state.rows.map((r) => balanceOf(r.provider, r.secret, deps)));
    // Modo entorno: la llave del proveedor configurado, si su API informa el saldo (DeepSeek).
    const p = envName(base.status.provider) as AiProvider;
    if (!AI_PROVIDERS.includes(p)) return [];
    const k = p === "deepseek" ? env.DEEPSEEK_API_KEY?.trim() : undefined;
    if (hasCap(p, "balance") && !k) return [{ provider: p, label: AI_LABEL[p], available: null, balances: [], message: AI_MSG.notConnected }];
    return [await balanceOf(p, { apiKey: k }, deps)];
  }

  async function usage(days: number): Promise<AiUsageReport> {
    const since = todayIn(TZ, -(days - 1));
    const rows = await store.aiUsage(since);
    const names = new Map((await store.listUsers()).map((u) => [u.id, u.name || u.email || ""]));
    const people = new Map<string, AiUsageReport["people"][number]>();
    for (const r of rows) {
      const p = people.get(r.userId) ?? { userId: r.userId, name: names.get(r.userId) ?? "", calls: 0, inputTokens: 0, outputTokens: 0, byProvider: [], byPurpose: [] };
      p.calls += r.calls;
      p.inputTokens += r.inputTokens;
      p.outputTokens += r.outputTokens;
      const bp = p.byProvider.find((x) => x.provider === r.provider && x.model === r.model);
      if (bp) Object.assign(bp, { calls: bp.calls + r.calls, inputTokens: bp.inputTokens + r.inputTokens, outputTokens: bp.outputTokens + r.outputTokens });
      else p.byProvider.push({ provider: r.provider, model: r.model, calls: r.calls, inputTokens: r.inputTokens, outputTokens: r.outputTokens });
      const pu = p.byPurpose.find((x) => x.purpose === r.purpose);
      if (pu) Object.assign(pu, { calls: pu.calls + r.calls, tokens: pu.tokens + r.inputTokens + r.outputTokens });
      else p.byPurpose.push({ purpose: r.purpose, calls: r.calls, tokens: r.inputTokens + r.outputTokens });
      people.set(r.userId, p);
    }
    const list = [...people.values()].sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
    for (const p of list) p.byPurpose.sort((a, b) => AI_PURPOSES.indexOf(a.purpose) - AI_PURPOSES.indexOf(b.purpose));
    const totals = list.reduce((t, p) => ({ calls: t.calls + p.calls, inputTokens: t.inputTokens + p.inputTokens, outputTokens: t.outputTokens + p.outputTokens }), { calls: 0, inputTokens: 0, outputTokens: 0 });
    return { days, since, people: list, totals };
  }

  function watch() {
    const t = setInterval(() => {
      void store
        .aiStamp()
        .then((s) => (s !== stamp ? reload() : undefined))
        .catch(() => undefined);
    }, WATCH_MS);
    t.unref();
    return () => clearInterval(t);
  }

  return {
    isHub: true,
    ready,
    reload,
    watch,
    view,
    connect,
    retest,
    disconnect,
    saveSettings,
    balances,
    usage,
    get status() {
      return state.status;
    },
    get problem() {
      return state.problem;
    },
    get model() {
      return modelOf(state.chat, null, "chat") ?? (state.source === "db" ? null : base.model);
    },
    get transcriber() {
      return state.dictation[0]?.model ?? state.envTranscriber;
    },
    get embedder() {
      return state.embed?.model ?? null;
    },
    get dictation() {
      return state.dictation.length || state.envTranscriber ? ("server" as const) : ("browser" as const);
    },
    modelFor: (userId, purpose) => modelOf(state.chat, userId, purpose) ?? (state.source === "db" ? null : base.model),
    readsNatively: (t) => state.reads(t),
    readAttachment,
    sees: (t) => state.vision.some((c) => c.reads(t)),
    transcribe,
    embedUsed: (userId, tokens) => state.embed && record(userId, "memoria", state.embed.provider, state.embed.modelId, tokens, 0),
  };
}

/** El sugerido si el proveedor lo ofrece (o si no dio lista); si no, el primero de su lista. */
function defaultModel(provider: AiProvider, models: string[]) {
  return models.includes(AI_DEFAULT_MODEL[provider]) || !models.length ? AI_DEFAULT_MODEL[provider] : models[0];
}
