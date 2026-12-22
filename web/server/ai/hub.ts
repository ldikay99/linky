/**
 * Conexiones de IA de la plataforma: las crea el administrador en el panel (llaves cifradas en la base; varias por
 * proveedor, cada una con su nombre y su modelo) y se aplican sin reiniciar. Sin ninguna en la base, sigue la
 * configuración por variables de entorno (createAi).
 *
 * Cada tarea usa lo mejor que haya conectado y tiene plan B:
 * - Conversación: la conexión principal; si falla (llave rechazada, sin saldo o cuota, saturada, caída), la siguiente
 *   en el orden del panel, sea del mismo proveedor o de otro (failover.ts).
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
  type AiAddInput,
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
import { cuenta, readTopes } from "../uso/topes.js";
import type { Config } from "../config.js";
import { effortFor, withEffort, type Effort } from "./claude.js";
import { newAiConnectionId, type AiConnectionRow, type AiSecret } from "../store/ai.js";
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
export type ProviderFactory = (row: AiConnectionRow) => ProviderKit;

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

/** `effort`: lo que pide el entorno para Claude (LINKY_AI_EFFORT); sin eso, el de cada modelo (ai/claude.ts). */
export function defaultFactory(fetchImpl?: Fetch, effort: Array<[string, Effort]> = []): ProviderFactory {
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
        return { chat: (m) => withEffort(p(m), effortFor(m, effort)) };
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

type Dictator = { provider: AiProvider; modelId: string; model: TranscriptionModel; connection?: string };
type State = {
  source: "db" | "env" | "none";
  /** Las conexiones que se pueden usar, en su orden. */
  rows: AiConnectionRow[];
  /** Conectadas cuya llave no abre con la clave maestra actual: no se usan y el panel pide reconectarlas. */
  stale: AiConnectionRow[];
  /** Todas, en su orden (lo que muestra el panel). */
  all: AiConnectionRow[];
  /** La principal de la conversación. */
  mainId: string | null;
  settings: AiSettings;
  status: AiStatus;
  problem: string | null;
  chat: Candidate[];
  vision: Candidate[];
  embed: { provider: string; modelId: string; model: EmbeddingModel; connection?: string } | null;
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
  /** Agrega una conexión (se prueba antes de guardarla). */
  add(input: AiAddInput, by: string): Promise<{ ok: boolean; message: string; id?: string }>;
  /** Cambia nombre, llave o modelo de una conexión; con llave o región nuevas se prueba antes de reemplazar la guardada. */
  edit(id: string, input: AiConnectInput, by: string): Promise<{ ok: boolean; message: string }>;
  retest(id: string, by: string): Promise<{ ok: boolean; message: string }>;
  /** La pone primera en el orden de uso: la que responde la conversación, con las demás de respaldo. */
  makeMain(id: string, by: string): Promise<{ ok: boolean; message: string }>;
  remove(id: string): Promise<boolean>;
  saveSettings(s: AiSettings, by: string): Promise<{ ok: boolean; message: string }>;
  balances(): Promise<AiBalance[]>;
  usage(days: number): Promise<AiUsageReport>;
};

export const isAiHub = (ai: Ai): ai is AiHub => (ai as Partial<AiHub>).isHub === true;

export function createAiHub(deps: AiHubDeps): AiHub {
  const env = deps.env ?? process.env;
  const base = deps.base ?? createAi(deps.config, env);
  const factory = deps.factory ?? defaultFactory(deps.fetch, deps.config.ai.effort);
  const { store } = deps;
  const readCache = new Map<string, string>();
  let stamp = "";

  const record = (userId: string | null, purpose: AiPurpose, provider: string, model: string, input: number, output: number, connection?: string, cached = 0) => {
    if (!userId) return;
    void store.addAiUsage({ userId, day: todayIn(TZ), provider, model, connection, purpose, inputTokens: input, outputTokens: output, cachedTokens: cached }).catch(() => undefined);
  };

  function envState(): State {
    const provider = envName(base.status.provider);
    const model = base.model;
    const chat: Candidate[] = model && isV4(model) ? [{ provider, modelId: base.status.model ?? model.modelId, model, reads: (t) => nativeFile(base.status.provider, t) }] : [];
    return {
      source: base.status.configured || base.status.provider ? "env" : "none",
      rows: [],
      stale: [],
      all: [],
      mainId: null,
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

  function dbState(rows: AiConnectionRow[], settings: AiSettings): State {
    const kits = new Map<string, ProviderKit>();
    for (const r of rows) kits.set(r.id, factory(r));
    const connected = [...new Set(rows.map((r) => r.provider))];
    const main = rows.find((r) => r.provider === settings.chat) ?? rows[0];
    const cand = (r: AiConnectionRow): Candidate | null => {
      const m = kits.get(r.id)!.chat(r.model);
      return isV4(m) ? { provider: r.provider, modelId: r.model, connection: r.id, name: r.name, model: m, reads: (t) => providerReads(r.provider, t) } : null;
    };
    // La principal primero y las demás en su orden; sin respaldo, solo la principal.
    const order = [main, ...(settings.fallback ? rows.filter((r) => r !== main) : [])];
    const chat = order.map(cand).filter((c): c is Candidate => c !== null);
    /** Los proveedores que pueden esa tarea, con el elegido primero, y sus conexiones en su orden. */
    const able = (cap: "vision" | "embed" | "dictation", chosen: string) => {
      if (chosen === "none" || chosen === "browser") return [];
      const pref = AI_PREFERENCE[cap].filter((p) => connected.includes(p) && hasCap(p, cap));
      const first = AI_PROVIDERS.includes(chosen as AiProvider) && pref.includes(chosen as AiProvider) ? (chosen as AiProvider) : null;
      return (first ? [first, ...pref.filter((p) => p !== first)] : pref).flatMap((p) => rows.filter((r) => r.provider === p));
    };
    const vision = able("vision", settings.vision).map(cand).filter((c): c is Candidate => c !== null);
    const embedRow = able("embed", settings.embed)[0];
    const embedModel = embedRow ? kits.get(embedRow.id)!.embed?.(AI_EMBED_MODEL[embedRow.provider]!) : undefined;
    const dictation = able("dictation", settings.dictation)
      .map((r): Dictator | null => {
        const m = kits.get(r.id)!.transcription?.(AI_DICTATION_MODEL[r.provider]!);
        return m ? { provider: r.provider, modelId: AI_DICTATION_MODEL[r.provider]!, model: m, connection: r.id } : null;
      })
      .filter((d): d is Dictator => d !== null);
    return {
      source: "db",
      rows,
      stale: [],
      all: rows,
      mainId: main.id,
      settings: { ...settings, chat: main.provider },
      status: { configured: chat.length > 0, provider: main.provider, model: main.model },
      problem: null,
      chat,
      vision,
      embed: embedRow && embedModel ? { provider: embedRow.provider, modelId: AI_EMBED_MODEL[embedRow.provider]!, model: embedModel, connection: embedRow.id } : null,
      dictation,
      envTranscriber: null,
      reads: (t) => providerReads(main.provider, t),
    };
  }

  let state: State = envState();

  async function reload() {
    try {
      let all: AiConnectionRow[];
      let settings: AiSettings;
      [all, settings, stamp] = await Promise.all([store.aiConnections(), store.aiSettings(), store.aiStamp()]);
      const rows = all.filter((r) => !r.unreadable);
      const stale = all.filter((r) => r.unreadable);
      for (const r of all) recordSecretAccess(`ai.api-key:${r.id}`, "read", r.unreadable ? "error" : "ok", "db");
      state = rows.length ? dbState(rows, settings) : envState();
      if (stale.length) {
        const names = stale.map((r) => r.name).join(", ");
        const meanwhile = rows.length ? "" : " Mientras, se usa la configuración del entorno.";
        state = { ...state, stale, all, problem: `No se pudieron leer las conexiones de IA guardadas (${names}): su llave no abre con la clave maestra actual. Vuelve a conectarlas en este panel.${meanwhile}` };
      }
    } catch {
      // Llaves ilegibles (otra clave maestra), base caída o un proveedor que no arranca: sigue lo del entorno.
      state = { ...envState(), problem: "No se pudieron leer las conexiones de IA guardadas; se usa la configuración del entorno." };
    }
    readCache.clear();
  }

  const ready = reload();

  /** El chat (o el lector de adjuntos) para una persona: anota su consumo en ese uso. */
  function modelOf(chain: Candidate[], userId: string | null, purpose: AiPurpose): LanguageModel | null {
    if (!chain.length) return null;
    return failoverModel(chain, (c, u) => record(userId, purpose, c.provider, c.modelId, u.input, u.output, c.connection, u.cached));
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
      const today = (await store.aiUsage(todayIn(TZ))).reduce((n, r) => n + (r.userId === userId ? cuenta(r) : 0), 0);
      if (today + cost > diario) throw expected(MSG.transcribeDaily, 429);
    }
    const list: Array<{ provider: string; modelId: string; model: TranscriptionModel; connection?: string }> = state.dictation.length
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
        record(userId, "dictado", d.provider, d.modelId, cost, Math.ceil(r.text.length / 4), "connection" in d ? d.connection : undefined);
        return r.text;
      } catch (e) {
        if (signal.aborted) throw e;
        last = e;
      }
    }
    throw last;
  }

  function routeOf(chain: Array<{ provider: string; modelId: string; connection?: string }>, fallback: string): AiRoute {
    const c = chain[0];
    const name = c?.connection ? state.all.find((r) => r.id === c.connection)?.name : undefined;
    return { provider: c ? (c.provider as AiProvider) : null, model: c?.modelId ?? null, fallback, ...(name ? { name } : {}) };
  }

  async function view(): Promise<AiAdminView> {
    await ready;
    const s = state;
    const main = s.chat[0];
    return {
      source: s.source,
      env: base.status.provider ? { provider: envName(base.status.provider), model: base.status.model ?? "" } : null,
      problem: s.problem,
      connections: s.all.map((r) => ({
        id: r.id,
        provider: r.provider,
        name: r.name,
        label: AI_LABEL[r.provider],
        keyHint: r.keyHint,
        location: r.location,
        model: r.model,
        models: r.models.includes(r.model) ? r.models : [r.model, ...r.models],
        test: r.unreadable ? { ok: false, at: r.updatedAt, message: AI_MSG.reconnect } : r.test,
        capabilities: [...AI_CAPS[r.provider]],
        updatedAt: r.updatedAt,
      })),
      main: s.mainId,
      settings: s.settings,
      routes: {
        chat: routeOf(main ? [main] : [], "Acciones directas de Linky, sin asistente"),
        vision: routeOf(main && s.reads("image/png") ? [main] : s.vision, "El texto que Linky extrae de cada adjunto"),
        embed: routeOf(s.embed ? [s.embed] : [], "Búsqueda por palabras"),
        dictation: routeOf(s.dictation.length ? s.dictation : s.envTranscriber ? [{ provider: "openai", modelId: deps.config.stt.model ?? "gpt-4o-mini-transcribe" }] : [], "El dictado del navegador"),
        backup: s.chat.slice(1).map((c) => ({ id: c.connection ?? "", name: c.name ?? "", provider: c.provider as AiProvider })),
      },
    };
  }

  /** Arma el secreto con lo que llegó (o el guardado, si solo cambia el nombre, el modelo o la región). */
  function secretOf(provider: AiProvider, input: AiConnectInput, prev: AiConnectionRow | undefined): AiSecret | string {
    if (provider === "vertex") {
      if (input.credentials) return parseServiceAccount(input.credentials) ?? AI_MSG.vertexJson;
      return prev?.secret ?? AI_MSG.vertexJson;
    }
    if (input.key) return { apiKey: input.key };
    return prev?.secret ?? AI_MSG.keyRequired;
  }

  /** Las conexiones cuya llave abre: una ilegible no se usa (se reconecta con su llave). */
  const readableConnections = async () => (await store.aiConnections()).filter((r) => !r.unreadable);

  /** «Gemini», «Gemini 2»…: el primer nombre libre del proveedor. */
  function freeName(provider: AiProvider, taken: Set<string>) {
    for (let n = 1; ; n++) {
      const name = n === 1 ? AI_LABEL[provider] : `${AI_LABEL[provider]} ${n}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
  }

  /** Prueba lo que llegó y guarda la conexión (nueva si `prev` no existe, o la misma reemplazada). La guardada no se toca si la prueba falla. */
  async function write(provider: AiProvider, id: string, name: string, input: AiConnectInput, prev: AiConnectionRow | undefined, by: string) {
    const secret = secretOf(provider, input, prev);
    if (typeof secret === "string") return { ok: false, message: secret };
    const location = provider === "vertex" ? (input.location ?? prev?.location ?? "us-central1") : null;
    const fresh = Boolean(input.key || input.credentials) || location !== (prev?.location ?? null);
    const test = fresh || !prev ? await testKey(provider, secret, deps) : { ok: true, message: prev.test?.message ?? "", models: prev.models };
    if (!test.ok) {
      recordSecretAccess(`ai.api-key:${id}`, "write", "error", "db");
      return { ok: false, message: test.message };
    }
    const model = input.model ?? prev?.model ?? defaultModel(provider, test.models);
    if (input.model && test.models.length && !test.models.includes(input.model)) return { ok: false, message: "Ese modelo no está en la lista del proveedor." };
    await store.saveAiConnection({
      id,
      provider,
      name,
      secret,
      keyHint: keyHint(secret),
      location,
      model,
      models: test.models,
      test: fresh || !prev ? { ok: true, at: Date.now(), message: test.message } : prev.test,
      updatedBy: by,
    });
    if (fresh) recordSecretAccess(`ai.api-key:${id}`, "write", "ok", "db");
    return { ok: true, message: test.message };
  }

  async function add(input: AiAddInput, by: string) {
    await ready;
    const { provider, ...rest } = input;
    const taken = new Set((await store.aiConnections()).map((r) => r.name.toLowerCase()));
    if (rest.name && taken.has(rest.name.toLowerCase())) return { ok: false, message: AI_MSG.nameTaken };
    const id = newAiConnectionId(provider);
    const r = await write(provider, id, rest.name ?? freeName(provider, taken), rest, undefined, by);
    if (!r.ok) return r;
    // La primera que se conecta queda como principal.
    const settings = await store.aiSettings();
    if (!settings.chat) await store.saveAiSettings({ ...settings, chat: provider }, by);
    await reload();
    return { ...r, id };
  }

  async function edit(id: string, input: AiConnectInput, by: string) {
    await ready;
    const prev = (await store.aiConnections()).find((r) => r.id === id);
    if (!prev) return { ok: false, message: AI_MSG.noConnection };
    if (input.name && (await store.aiConnections()).some((r) => r.id !== id && r.name.toLowerCase() === input.name!.toLowerCase())) return { ok: false, message: AI_MSG.nameTaken };
    const usable = prev.unreadable ? undefined : prev;
    if (!usable && !input.key && !input.credentials) return { ok: false, message: AI_MSG.reconnect };
    const r = await write(prev.provider, id, input.name ?? prev.name, input, usable, by);
    if (r.ok) await reload();
    return r;
  }

  async function retest(id: string, by: string) {
    await ready;
    const prev = (await store.aiConnections()).find((r) => r.id === id);
    if (!prev) return { ok: false, message: AI_MSG.noConnection };
    if (prev.unreadable) return { ok: false, message: AI_MSG.reconnect };
    const test = await testKey(prev.provider, prev.secret, deps);
    await store.saveAiConnection({ ...prev, models: test.ok ? test.models : prev.models, test: { ok: test.ok, at: Date.now(), message: test.message }, updatedBy: by });
    await reload();
    return { ok: test.ok, message: test.message };
  }

  async function makeMain(id: string, by: string) {
    await ready;
    const row = (await readableConnections()).find((r) => r.id === id);
    if (!row) return { ok: false, message: AI_MSG.noConnection };
    await store.orderAiConnections([id]);
    const settings = await store.aiSettings();
    if (settings.chat !== row.provider) await store.saveAiSettings({ ...settings, chat: row.provider }, by);
    await reload();
    return { ok: true, message: `${row.name} es ahora la conexión principal.` };
  }

  async function remove(id: string) {
    await ready;
    const prev = (await store.aiConnections()).find((r) => r.id === id);
    const done = await store.deleteAiConnection(id);
    if (done && prev) {
      recordSecretAccess(`ai.api-key:${id}`, "delete", "ok", "db");
      const settings = await store.aiSettings();
      // Si era la última de su proveedor, la conversación deja de apuntarle: pasa a la primera que quede.
      if (settings.chat === prev.provider && !(await store.aiConnections()).some((r) => r.provider === prev.provider)) await store.saveAiSettings({ ...settings, chat: null }, null);
    }
    await reload();
    return done;
  }

  async function saveSettings(s: AiSettings, by: string) {
    await ready;
    const connected = (await readableConnections()).map((r) => r.provider);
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
    if (state.source === "db") return Promise.all(state.rows.map(async (r) => ({ ...(await balanceOf(r.provider, r.secret, deps)), id: r.id, name: r.name })));
    // Modo entorno: la llave del proveedor configurado, si su API informa el saldo (DeepSeek).
    const p = envName(base.status.provider) as AiProvider;
    if (!AI_PROVIDERS.includes(p)) return [];
    const k = p === "deepseek" ? env.DEEPSEEK_API_KEY?.trim() : undefined;
    const own = { id: "env", name: AI_LABEL[p] };
    if (hasCap(p, "balance") && !k) return [{ ...own, provider: p, label: AI_LABEL[p], available: null, balances: [], message: AI_MSG.notConnected }];
    return [{ ...own, ...(await balanceOf(p, { apiKey: k }, deps)) }];
  }

  async function usage(days: number): Promise<AiUsageReport> {
    const since = todayIn(TZ, -(days - 1));
    const rows = await store.aiUsage(since);
    const names = new Map((await store.listUsers()).map((u) => [u.id, u.name || u.email || ""]));
    const people = new Map<string, AiUsageReport["people"][number]>();
    const byConnection = new Map<string, AiUsageReport["connections"][number]>();
    const known = new Map((await store.aiConnections()).map((c) => [c.id, c]));
    for (const r of rows) {
      if (r.connection) {
        const c = byConnection.get(r.connection) ?? { id: r.connection, name: known.get(r.connection)?.name ?? "Conexión quitada", provider: r.provider, calls: 0, inputTokens: 0, outputTokens: 0 };
        c.calls += r.calls;
        c.inputTokens += r.inputTokens;
        c.outputTokens += r.outputTokens;
        byConnection.set(r.connection, c);
      }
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
    return { days, since, people: list, connections: [...byConnection.values()].sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)), totals };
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
    add,
    edit,
    retest,
    makeMain,
    remove,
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
