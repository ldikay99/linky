/**
 * Lo hablado en otros chats de la misma persona: en cuál está y qué se dijo. Todo se pide a la base con el id de la persona de
 * la sesión: el chat de otra persona no existe aquí, aunque el modelo conociera su id.
 */
import type { UiMessage } from "../../shared/protocol.js";
import { createIndex } from "../ai/vectors.js";
import type { Store } from "../store/db.js";
import { shortId, type Memory, type MemoryHit } from "./memory.js";

const TURN_CHARS = 1_800, TURNS = 3;
const day = (ms: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(ms);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Recuerdos y fragmentos que responden a la consulta, cada uno con su chat. */
export async function searchEverywhere(memory: Memory, store: Store, userId: string, query: string, o: { current: string; timeZone: string }): Promise<string> {
  const [hits, chats] = await Promise.all([memory.search(userId, query, { k: 8, excludeConversation: o.current }), store.listConversations(userId)]);
  if (!hits.length) return "Sin resultados en la memoria.";
  const title = new Map(chats.map((c) => [c.id, c.title]));
  const from = (h: MemoryHit) =>
    h.kind === "fact" ? `recuerdo ${shortId(h.id)}` : h.conversationId && title.has(h.conversationId) ? `chat «${title.get(h.conversationId)}» ${shortId(h.conversationId)}` : "otro chat";
  return hits.map((h) => `- [${from(h)} · ${day(h.createdAt, o.timeZone)}] ${h.text}`).join("\n");
}

type Turn = { at: number; asked: string; said: string };
function turnsOf(messages: UiMessage[]): Turn[] {
  const out: Turn[] = [];
  for (const [i, m] of messages.entries()) {
    // Lo que no se atendió, con su respuesta, no llega al modelo tampoco por aquí.
    if (m.frenado || messages[i - 1]?.frenado) continue;
    if (m.role === "user") out.push({ at: m.createdAt, asked: [m.text, ...(m.attachments ?? []).map((a) => `[adjunto ${a.name}]`)].filter(Boolean).join(" "), said: "" });
    else {
      const said = (m.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n").trim();
      if (!out.length) out.push({ at: m.createdAt, asked: "", said: "" });
      out.at(-1)!.said = [out.at(-1)!.said, said].filter(Boolean).join("\n");
    }
  }
  return out.filter((t) => t.asked || t.said);
}

export type OtherChat = { id: string; title: string; text: string };

/** Lo que se dijo en otro chat de la persona sobre `query` (o lo último, si nada se parece). null: no es suyo o no existe. */
export async function readOtherChat(store: Store, userId: string, chat: string, query: string, o: { current: string; timeZone: string }): Promise<OtherChat | null> {
  const key = chat.trim().toLowerCase();
  const found = key.length < 8 ? [] : (await store.listConversations(userId)).filter((c) => c.id.startsWith(key) && c.id !== o.current);
  if (found.length !== 1) return null;
  const { id, title } = found[0];
  const c = await store.conversation(userId, id);
  if (!c) return null;
  const turns = turnsOf(c.transcript);
  const ranked = createIndex(turns.map((t) => `${t.asked}\n${t.said}`)).search(query, TURNS);
  const pick = ranked.length ? ranked.map((r) => r.i).sort((a, b) => a - b) : turns.map((_, i) => i).slice(-TURNS);
  const text = pick.map((i) => `[${day(turns[i].at, o.timeZone)}] Persona: ${clip(turns[i].asked, TURN_CHARS)}\nLinky: ${clip(turns[i].said, TURN_CHARS)}`).join("\n\n");
  return { id, title, text: text || "(sin mensajes)" };
}
