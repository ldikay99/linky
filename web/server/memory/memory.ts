/**
 * Memoria de Linky para cada persona (todo cifrado en la base):
 * - Recuerdos ("fact"): cómo trabajar para la persona (preferencias, etiquetas, a quién mencionar…), entre chats.
 * - Fragmentos ("chunk"): cada turno de sus conversaciones, para buscar lo hablado antes.
 * La búsqueda por palabras (BM25) la hace la base sobre huellas HMAC de los términos, siempre dentro de la persona.
 * Con embeddings del proveedor, la similitud semántica se calcula aquí sobre candidatos acotados (los mejores por
 * palabras y los más recientes con vector): el vector va cifrado porque deja reconstruir el texto.
 */
import { randomUUID } from "node:crypto";
import { cosineSimilarity, embed, embedMany, type EmbeddingModel } from "ai";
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
  async function remember(userId: string, text: string): Promise<{ ok: boolean; id?: string; duplicate?: boolean; reason?: string }> {
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 1_000);
    if (clean.length < 3) return { ok: false, reason: "vacío" };
    if (looksSecret(clean)) return { ok: false, reason: "secreto" };
    const dup = await store.findFact(userId, clean);
    if (dup) return { ok: true, id: dup, duplicate: true };
    const [vector] = await vectors(userId, [clean]);
    const id = randomUUID();
    await store.addMemory({ id, userId, kind: "fact", conversationId: null, text: clean, vector });
    return { ok: true, id };
  }

  /** Indexa un turno (lo que pidió la persona y lo que respondió Linky) para encontrarlo después. */
  async function indexTurn(userId: string, conversationId: string, userText: string, assistantText: string) {
    const body = [userText && `Persona: ${userText}`, assistantText && `Linky: ${assistantText}`].filter(Boolean).join("\n").trim();
    if (body.length < 20 || looksSecret(body)) return;
    const parts = chunk(body).slice(0, 8);
    const vecs = await vectors(userId, parts);
    for (const [i, text] of parts.entries()) await store.addMemory({ id: randomUUID(), userId, kind: "chunk", conversationId, text, vector: vecs[i] });
  }

  async function search(userId: string, query: string, opts: { kind?: MemoryKind; k?: number; excludeConversation?: string } = {}): Promise<MemoryHit[]> {
    if (!query.trim()) return [];
    const k = Math.max(1, Math.min(MAX_K, Math.floor(opts.k ?? 6)));
    let q: number[] | null = null;
    const model = current();
    if (model) {
      try {
        const r = await embed({ model, value: query, maxRetries: 1, abortSignal: AbortSignal.timeout(15_000) });
        onUsage?.(userId, r.usage?.tokens ?? 0);
        q = r.embedding;
      } catch {
        q = null;
      }
    }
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

  /** Recuerdos para el contexto: los relevantes a lo que se pide más los recientes, dentro del presupuesto. */
  async function contextFacts(userId: string, query: string, budgetChars = 4_000): Promise<string[]> {
    const facts = await store.memories(userId, "fact", 400);
    if (!facts.length) return [];
    const ranked = query ? await search(userId, query, { kind: "fact", k: 20 }) : [];
    const ordered = [...ranked.map((h) => h.text), ...facts.map((f) => f.text)];
    const out: string[] = [];
    let used = 0;
    for (const t of new Set(ordered)) {
      if (used + t.length > budgetChars) break;
      out.push(t);
      used += t.length;
    }
    return out;
  }

  return {
    remember,
    indexTurn,
    search,
    contextFacts,
    get semantic() {
      return Boolean(current());
    },
  };
}

export type Memory = ReturnType<typeof createMemory>;
