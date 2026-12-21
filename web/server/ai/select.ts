/**
 * Qué herramientas y reglas ve el modelo en cada mensaje. Se buscan por vectores según lo que pide la persona, en vez de
 * mandarlas todas. Siempre van las reglas estrictas (system.ts), unas pocas herramientas de base y los nombres de las demás,
 * con `herramientas_buscar` para traer cualquiera: si la búsqueda no acierta, el modelo no se queda sin salida.
 *
 * Todo se agrega y nada se quita: lo que se trajo sigue a la vista, y las reglas viajan en el mensaje que las necesitó (parte
 * `rules`), no en las instrucciones. Así el comienzo se repite igual de un mensaje a otro y el proveedor lo reutiliza.
 * Esto no da permisos: el rol y la aprobación se revisan al ejecutar (linky/tools.ts).
 * Con Claude, el comienzo se marca para su caché (ver showOnly y ai/claude.ts); los demás proveedores lo reutilizan solos. Los
 * modelos de Claude que atan su razonamiento a la conversación reciben siempre todas las herramientas (ai/claudeChat.ts).
 */
import { cosineSimilarity, embedMany, wrapLanguageModel, type EmbeddingModel, type LanguageModel } from "ai";
import { tokens } from "../memory/terms.js";
import { CACHE } from "./claude.js";
import type { StoredHistory } from "../store/db.js";
import { sinComandos } from "../linky/sinComandos.js";
import { SECTIONS, sectionText } from "./knowledge.js";
import { createIndex, passages } from "./vectors.js";

export const FIND_TOOL = "herramientas_buscar";
/**
 * Las de registrar y revisar el día, y las de la memoria: siempre a la vista, en este orden. Pesan poco, y con ellas casi
 * ninguna conversación tiene que sumar herramientas (cada vez que se suma una, el proveedor vuelve a leer todo).
 */
export const BASE_TOOLS = [
  FIND_TOOL, "memoria_guardar", "memoria_borrar", "memoria_buscar", "otro_chat",
  "linky_day", "azure_find", "azure_item", "azure_hours", "azure_hours_apply", "report_hours", "ripor_month", "ripor_preview", "ripor_apply", "ripor_reconcile",
];
/** Cuántas se traen en el primer mensaje y en los siguientes; y hasta cuántas en total (al pasar, quedan las de este mensaje). */
const FIRST = 6, NEXT = 4, MAX_TOOLS = 34;
/** Una herramienta cuyo esquema pesa más que esto no entra por parecido: el modelo la pide por su nombre. */
const HEAVY_CHARS = 8_000;
/** Secciones por mensaje y lo que pueden ocupar; una que apenas se parece no se manda. */
const RULES = 2, RULE_CHARS = 4_500, RULE_FLOOR = 0.15;
/** Un mensaje corto se entiende con lo último que dijo el asistente. */
const SHORT = 4, TAIL_CHARS = 400;

export type ToolDoc = { name: string; label: string; description: string; /** Lo que ocupa su esquema. */ size: number };
/** Reglas que viajan con un mensaje de la persona (solo los ids: el texto se pone al enviar). */
export type RulesPart = { type: "rules"; ids: string[] };
export type Pairs = (name: string) => string[];

type Catalog = { names: string[]; heavy: Set<string>; tools: ReturnType<typeof createIndex>; docs: string[]; notes: Map<string, string[]>; nearest: Map<string, string> };
const rules = createIndex(SECTIONS.map((s) => passages(s.title, s.text)));
const ruleAt = new Map(SECTIONS.map((s, i) => [s.id, i]));
const catalogs = new Map<string, Catalog>();

/** Índice de las herramientas de un rol (las mismas para todas las personas de ese rol). */
function catalog(docs: ToolDoc[]): Catalog {
  const key = docs.map((d) => d.name).join(",");
  const hit = catalogs.get(key);
  if (hit) return hit;
  const texts = docs.map((d) => `${d.name.replaceAll("_", " ")}. ${d.label}. ${d.description}`);
  // Las reglas de cada herramienta: sus notas y la sección de las skills que más se le parece.
  const notes = new Map(docs.map((d) => [d.name, SECTIONS.filter((s) => s.tools?.includes(d.name)).map((s) => s.id)]));
  const nearest = new Map(
    docs.flatMap((d, i) => {
      const command = d.name.split("_").slice(0, 2).join(" ");
      const best = rules
        .scores(texts[i])
        .map((score, r) => ({ r, score: score + (SECTIONS[r].text.includes(command) ? 0.1 : 0) }))
        .filter(({ r }) => SECTIONS[r].id.includes("/"))
        .sort((a, b) => b.score - a.score)[0];
      return best && best.score > 0.2 ? [[d.name, SECTIONS[best.r].id] as const] : [];
    }),
  );
  const made = { names: docs.map((d) => d.name), heavy: new Set(docs.filter((d) => d.size > HEAVY_CHARS).map((d) => d.name)), tools: createIndex(docs.map((d) => passages(`${d.name.replaceAll("_", " ")}. ${d.label}`, d.description).map((x, i) => (i ? `${d.name.split("_")[0]} ${x}` : x)))), docs: texts, notes, nearest };
  catalogs.set(key, made);
  return made;
}

// ---- vectores del proveedor (si hay): los textos se calculan una vez por modelo, por detrás
const remote = new Map<string, { at: number; ready: number[][] | null }>();
const RETRY_MS = 10 * 60_000;
function remoteVectors(model: EmbeddingModel | null, texts: string[], onUsage?: (tokens: number) => void): number[][] | null {
  if (!model) return null;
  const id = typeof model === "string" ? model : `${model.provider}:${model.modelId}`;
  const key = `${id}|${texts.length}|${texts[0]}|${texts.at(-1)}`;
  const hit = remote.get(key);
  if (hit && (hit.ready || Date.now() - hit.at < RETRY_MS)) return hit.ready;
  const slot: { at: number; ready: number[][] | null } = { at: Date.now(), ready: null };
  remote.set(key, slot);
  void embedMany({ model, values: texts, maxRetries: 1, abortSignal: AbortSignal.timeout(60_000) }).then(
    (r) => {
      slot.ready = r.embeddings;
      onUsage?.(r.usage?.tokens ?? 0);
    },
    () => undefined, // sin ellos se busca con los propios
  );
  return null;
}
const similar = (q: number[] | null, vecs: number[][] | null) => (q && vecs && vecs[0]?.length === q.length ? vecs.map((v) => cosineSimilarity(q, v)) : null);

type Message = { role: string; content: unknown };
const partsOf = (m?: Message) => (Array.isArray(m?.content) ? (m.content as Array<{ type?: string; text?: string; toolName?: string }>) : []);
const textOf = (m?: Message) => (typeof m?.content === "string" ? m.content : partsOf(m).map((p) => (p.type === "text" ? (p.text ?? "") : "")).join(" "));

/** Lo que pide la persona, para buscar con ello: su mensaje y, si es muy corto, lo último que dijo el asistente. */
export function queryOf(history: Pick<StoredHistory, "messages">): string {
  const msgs = history.messages as Message[];
  const last = msgs.findLastIndex((m) => m.role === "user");
  const asked = textOf(msgs[last]);
  if (tokens(asked).length >= SHORT) return asked.slice(0, 2_000);
  const said = textOf(msgs.slice(0, Math.max(0, last)).findLast((m) => m.role === "assistant" && textOf(m).trim()));
  return `${asked} ${said.slice(-TAIL_CHARS)}`.trim();
}

/** Las reglas escritas para el CLI traen sus comandos: en la web llegan al modelo como la herramienta equivalente (ver linky/sinComandos.ts). */
export const rulesText = (ids: string[]) => sinComandos(ids.flatMap((id) => (ruleAt.has(id) ? [sectionText(SECTIONS[ruleAt.get(id)!])] : [])).join("\n\n"));

export type Selection = {
  /** A la vista, en orden. */
  tools(): string[];
  /** Las que el modelo puede pedir (todas las de su rol). */
  names: string[];
  /** Trae por nombre o por lo que se necesita; devuelve lo que encontró. */
  find(need: string, wanted: string[]): { tools: string[]; rules: string };
  /** Pone a la vista lo que el modelo intentó usar. */
  open(names: string[]): void;
};

/**
 * `pairs`: las que van juntas (una vista previa y su permiso). `extra`: las que hacen falta por el estado de la conversación.
 * `vector`: el del mensaje, según el proveedor. Las reglas nuevas quedan en el último mensaje de la persona.
 */
export function select(history: StoredHistory, docs: ToolDoc[], opts: { pairs: Pairs; extra?: string[]; vector?: number[] | null; embedder?: EmbeddingModel | null; onUsage?: (tokens: number) => void }): Selection {
  const c = catalog(docs);
  const known = new Set(c.names);
  const query = queryOf(history);
  const toolVecs = remoteVectors(opts.embedder ?? null, c.docs, opts.onUsage);
  const ruleVecs = remoteVectors(opts.embedder ?? null, SECTIONS.map(sectionText), opts.onUsage);
  const q = opts.vector ?? null;
  const withPairs = (names: string[]) => merge(names.flatMap((n) => [n, ...opts.pairs(n)])).filter((n) => known.has(n));
  const found = (text: string, k: number, v: number[] | null) =>
    c.tools
      .search(text, k, similar(v, toolVecs))
      .map((r) => c.names[r.i])
      .filter((n) => !c.heavy.has(n));
  const foundRules = (text: string, v: number[] | null) => {
    const own = rules.scores(text);
    return rules.search(text, RULES, similar(v, ruleVecs)).flatMap((r) => (v || own[r.i] >= RULE_FLOOR ? [SECTIONS[r.i].id] : []));
  };
  /** Las notas de cada una y, de lo que escribe (donde una regla olvidada cuesta), también su sección de las skills. */
  const rulesOf = (names: string[]) => [...names.flatMap((n) => c.notes.get(n) ?? []), ...names.filter((n) => opts.pairs(n).length).slice(0, 2).flatMap((n) => c.nearest.get(n) ?? [])];
  const inView = () => new Set([...(history.rules ?? []), ...messageRules(history)]);

  const before = history.tools ?? [];
  const first = (history.messages as Message[]).filter((m) => m.role === "user").length <= 1;
  const hits = found(query, first ? FIRST : NEXT, q);
  // En el primer mensaje no hay nada que reutilizar; después, si la que más se parece ya está a la vista, no se suma ninguna.
  const ready = !first && (before.includes(hits[0]) || BASE_TOOLS.includes(hits[0]));
  const now = withPairs([...(opts.extra ?? []), ...(ready ? hits.slice(0, 1) : hits)]);
  let shown = merge([...BASE_TOOLS, ...before, ...now]).filter((n) => known.has(n));
  if (shown.length > MAX_TOOLS) shown = merge([...BASE_TOOLS, ...usedLately(history), ...now]).filter((n) => known.has(n));
  const keep = () => void (history.tools = shown.filter((n) => !BASE_TOOLS.includes(n)));
  keep();

  const asked = (history.messages as Message[]).findLast((m) => m.role === "user");
  if (asked && Array.isArray(asked.content) && !partsOf(asked).some((p) => p.type === "rules")) {
    const seen = inView();
    const ids = fit(merge([...rulesOf(now.filter((t) => !before.includes(t))), ...foundRules(query, q)]).filter((id) => !seen.has(id)));
    (asked.content as unknown[]).push({ type: "rules", ids } satisfies RulesPart);
  }

  return {
    tools: () => shown,
    names: c.names,
    find(need, wanted) {
      const text = `${need} ${wanted.join(" ").replaceAll("_", " ")}`;
      const exact = wanted.filter((n) => known.has(n));
      const tools = withPairs(exact.length ? exact : found(text, FIRST, null));
      const seen = inView();
      const ids = fit(merge([...rulesOf(tools), ...(exact.length ? [] : foundRules(text, null))]).filter((id) => !seen.has(id)));
      shown = merge([...shown, ...tools]);
      history.rules = merge([...(history.rules ?? []), ...ids]);
      keep();
      return { tools, rules: rulesText(ids) };
    },
    open(names) {
      shown = merge([...shown, ...withPairs(names)]);
      keep();
    },
  };
}

/**
 * El mismo modelo, que solo recibe las herramientas a la vista, en su orden. Las demás siguen existiendo: si el modelo llama a
 * una por su nombre, se ejecuta (con su rol y su permiso) sin gastar otra vuelta en pedirla.
 */
export function showOnly(model: LanguageModel, visible: () => string[]): LanguageModel {
  if (typeof model === "string") return model;
  return wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const at = new Map(visible().map((n, i) => [n, i]));
        const tools = params.tools?.filter((t) => at.has(t.name)).sort((a, b) => at.get(a.name)! - at.get(b.name)!);
        // Las de base van primero y son las mismas en todos los chats: su marca de caché las reutiliza entre conversaciones.
        const last = tools?.findLastIndex((t) => BASE_TOOLS.includes(t.name)) ?? -1;
        return { ...params, tools: tools?.map((t, i) => (i === last && t.type === "function" ? { ...t, providerOptions: { ...t.providerOptions, ...CACHE } } : t)) };
      },
    },
  });
}

/** Reglas que ya van en los mensajes que se envían (las de antes del corte de lo viejo ya no viajan: ver trimOldResults). */
const messageRules = (history: StoredHistory) =>
  (history.messages as Message[]).slice(Math.max(history.summarizedUpTo ?? 0, history.trimmedUpTo ?? 0)).flatMap((m) => partsOf(m).flatMap((p) => (p.type === "rules" ? ((p as unknown as RulesPart).ids ?? []) : [])));
const merge = (xs: string[]) => [...new Set(xs)];
const size = (ids: string[]) => ids.reduce((n, id) => n + SECTIONS[ruleAt.get(id)!].text.length, 0);
function fit(ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) if (size([...out, id]) <= RULE_CHARS) out.push(id);
  return out;
}
/** Las que se usaron en los últimos mensajes de la persona. */
function usedLately(history: StoredHistory): string[] {
  const msgs = history.messages as Message[];
  const from = msgs.map((m, i) => (m.role === "user" ? i : -1)).filter((i) => i >= 0).at(-3) ?? 0;
  return merge(msgs.slice(from).filter((m) => m.role === "assistant").flatMap((m) => partsOf(m).flatMap((p) => (p.type === "tool-call" && p.toolName ? [p.toolName] : []))));
}
