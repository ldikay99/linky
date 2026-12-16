/**
 * Memoria de Linky para cada persona (todo cifrado en la base):
 * - Recuerdos ("fact"): cómo trabajar para la persona (preferencias, etiquetas, a quién mencionar…), entre chats. Se
 *   guardan, cambian y borran mientras se conversa; cada uno lleva un id corto con el que el asistente lo señala.
 * - Fragmentos ("chunk"): cada turno de sus conversaciones, para buscar lo hablado antes.
 * La búsqueda por palabras (BM25) la hace la base sobre huellas HMAC de los términos, siempre dentro de la persona.
 * Con embeddings del proveedor, la similitud semántica se calcula aquí sobre candidatos acotados (los mejores por
 * palabras y los más recientes con vector): el vector va cifrado porque deja reconstruir el texto.
 */
import { randomUUID } from "node:crypto";
import { cosineSimilarity, embed, embedMany, type EmbeddingModel } from "ai";
import { tokens } from "./terms.js";
import { looksSecret } from "../../shared/schemas.js";
import type { MemoryKind, Store } from "../store/db.js";

export { bm25, tokens } from "./terms.js";

const CHUNK_CHARS = 1_500;
/** Resultados por búsqueda, como máximo. */
const MAX_K = 50;
/** Candidatos por palabras que se traen de la base por cada resultado pedido. */
const LEXICAL_PER_HIT = 4;
/** Filas recientes con vector que entran a la comparación semántica aunque no compartan palabras con la consulta. */
const RECENT_VECTORS = 300;

/** Con cuántas palabras en común dos recuerdos hablan de lo mismo (el asistente decide si uno reemplaza al otro). */
const ALIKE = 0.5;
/** Antes de contestar no se espera más que esto por el vector del mensaje: sin él se busca por palabras. */
const QUERY_VECTOR_MS = 2_500;

export type Fact = { id: string; text: string };
export type Remembered = { ok: boolean; id?: string; duplicate?: boolean; reason?: string; similar?: Fact[] };
/** Id corto que ve el asistente. */
export const shortId = (id: string) => id.slice(0, 8);

const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 1_000);
const problem = (text: string) => (text.length < 3 ? "vacío" : looksSecret(text) ? "secreto" : undefined);

function chunk(text: string): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > CHUNK_CHARS) {
    const cut = Math.max(rest.lastIndexOf("\n", CHUNK_CHARS), rest.lastIndexOf(". ", CHUNK_CHARS), CHUNK_CHARS * 0.6);
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export type MemoryHit = { id: string; kind: MemoryKind; conversationId: string | null; text: string; score: number; createdAt: number };

/**
 * `embedder`: el modelo de vectores, o una función que da el vigente (el admin puede cambiarlo sin reiniciar).
 * `onUsage`: anota los tokens de vectores de cada persona.
 */
export function createMemory(store: Store, embedder: EmbeddingModel | null | (() => EmbeddingModel | null), onUsage?: (userId: string, tokens: number) => void) {
  const current = typeof embedder === "function" ? embedder : () => embedder;
  async function vectors(userId: string, texts: string[]): Promise<Array<number[] | null>> {
    const model = current();
    if (!model || !texts.length) return texts.map(() => null);
    try {
      const r = await embedMany({ model, values: texts, maxRetries: 1, abortSignal: AbortSignal.timeout(30_000) });
      onUsage?.(userId, r.usage?.tokens ?? 0);
      return r.embeddings;
    } catch {
      return texts.map(() => null); // sin embeddings igual se guarda: la búsqueda cae a palabras
    }
  }

  /** Guarda un recuerdo de la persona. No guarda secretos ni duplica lo que ya sabe. */
  async function remember(userId: string, input: string): Promise<Remembered> {
    const text = clean(input);
    const reason = problem(text);
    if (reason) return { ok: false, reason };
    const dup = await store.findFact(userId, text);
    if (dup) return { ok: true, id: dup, duplicate: true };
    const words = new Set(tokens(text));
    const similar = (await store.memories(userId, "fact", 400)).filter((f) => {
      const other = new Set(tokens(f.text));
      const common = [...words].filter((w) => other.has(w)).length;
      return common && common / Math.min(words.size, other.size) >= ALIKE;
    });
    const [vector] = await vectors(userId, [text]);
    const id = randomUUID();
    await store.addMemory({ id, userId, kind: "fact", conversationId: null, text, vector });
    return { ok: true, id, ...(similar.length ? { similar: similar.slice(0, 3).map(({ id, text }) => ({ id, text })) } : {}) };
  }

  /** Un recuerdo de la persona por su id, completo o corto. null: no es suyo, no existe o el corto no alcanza. */
  async function fact(userId: string, id: string): Promise<Fact | null> {
    const key = id.trim().toLowerCase();
    if (key.length < 8) return null;
    const hits = (await store.memories(userId, "fact", 5_000)).filter((f) => f.id.startsWith(key));
    return hits.length === 1 ? { id: hits[0].id, text: hits[0].text } : null;
  }

  /** Cambia un recuerdo. `before`: cómo estaba. */
  async function change(userId: string, id: string, input: string): Promise<Remembered & { before?: string }> {
    const text = clean(input);
    const reason = problem(text);
    if (reason) return { ok: false, reason };
    const old = await fact(userId, id);
    if (!old) return { ok: false, reason: "no existe" };
    const [vector] = await vectors(userId, [text]);
    return (await store.updateFact(userId, old.id, text, vector)) ? { ok: true, id: old.id, before: old.text } : { ok: false, reason: "no existe" };
  }

  /** Olvida un recuerdo; devuelve lo que decía, o null si no es de la persona. */
  async function forget(userId: string, id: string): Promise<string | null> {
    const old = await fact(userId, id);
    return old && (await store.deleteMemory(userId, old.id)) ? old.text : null;
  }

  /** El vector de lo que pide la persona (una vez por mensaje: sirve para recuerdos, herramientas y reglas). */
  async function vectorOf(userId: string, text: string, ms = QUERY_VECTOR_MS): Promise<number[] | null> {
    const model = current();
    if (!model || !text.trim()) return null;
    try {
      const r = await embed({ model, value: text, maxRetries: 0, abortSignal: AbortSignal.timeout(ms) });
      onUsage?.(userId, r.usage?.tokens ?? 0);
      return r.embedding;
    } catch {
      return null;
    }
  }

  /** Indexa un turno (lo que pidió la persona y lo que respondió Linky) para encontrarlo después. */
  async function indexTurn(userId: string, conversationId: string, userText: string, assistantText: string) {
    const body = [userText && `Persona: ${userText}`, assistantText && `Linky: ${assistantText}`].filter(Boolean).join("\n").trim();
    if (body.length < 20 || looksSecret(body)) return;
    const parts = chunk(body).slice(0, 8);
    const vecs = await vectors(userId, parts);
    for (const [i, text] of parts.entries()) await store.addMemory({ id: randomUUID(), userId, kind: "chunk", conversationId, text, vector: vecs[i] });
  }

  async function search(userId: string, query: string, opts: { kind?: MemoryKind; k?: number; excludeConversation?: string; vector?: number[] | null } = {}): Promise<MemoryHit[]> {
    if (!query.trim()) return [];
    const k = Math.max(1, Math.min(MAX_K, Math.floor(opts.k ?? 6)));
    const q = opts.vector !== undefined ? opts.vector : await vectorOf(userId, query, 15_000);
    const rows = await store.searchMemories(userId, query, { kind: opts.kind, excludeConversation: opts.excludeConversation, limit: k * LEXICAL_PER_HIT, recent: q ? RECENT_VECTORS : 0 });
    if (!rows.length) return [];
    const semantic = q && rows.some((r) => r.vector?.length === q.length) ? rows.map((r) => (r.vector && r.vector.length === q.length ? cosineSimilarity(q, r.vector) : 0)) : null;
    const maxLex = Math.max(...rows.map((r) => r.lexical), 1e-9);
    return rows
      .map((r, i) => ({
        id: r.id,
        kind: r.kind,
        conversationId: r.conversationId,
        text: r.text,
        createdAt: r.createdAt,
        // Mezcla: significado (si hay) + palabras exactas (IDs de Tasks, nombres, códigos).
        score: semantic ? semantic[i] * 0.7 + (r.lexical / maxLex) * 0.3 : r.lexical,
      }))
      .filter((h) => h.score > (semantic ? 0.2 : 0))
      .sort((a, b) => b.score - a.score || b.createdAt - a.createdAt)
      .slice(0, k);
  }

  /**
   * Recuerdos para el contexto. Si caben todos, siempre en el mismo orden (las instrucciones no cambian entre mensajes); si
   * no, los relevantes a lo que se pide más los recientes, dentro del presupuesto.
   */
  async function contextFacts(userId: string, query: string, vector?: Promise<number[] | null>, budgetChars = 4_000): Promise<Fact[]> {
    const facts = (await store.memories(userId, "fact", 400)).map(({ id, text }) => ({ id, text }));
    if (facts.reduce((n, f) => n + f.text.length, 0) <= budgetChars) return facts.reverse();
    const ranked = query ? await search(userId, query, { kind: "fact", k: 20, vector: await vector }) : [];
    const ordered = new Map([...ranked, ...facts].map((f) => [f.id, { id: f.id, text: f.text }]));
    const out: Fact[] = [];
    let used = 0;
    for (const f of ordered.values()) {
      if (used + f.text.length > budgetChars) break;
      out.push(f);
      used += f.text.length;
    }
    return out;
  }

  return {
    remember,
    change,
    forget,
    vectorOf,
    indexTurn,
    search,
    contextFacts,
    get semantic() {
      return Boolean(current());
    },
  };
}

export type Memory = ReturnType<typeof createMemory>;
