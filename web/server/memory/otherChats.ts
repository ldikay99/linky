/**
 * Lo hablado en otros chats de la misma persona: en cuál está, qué se dijo y qué archivos quedaron ahí, con su id para seguir
 * trabajando sobre ellos en vez de rehacerlos con lo que se recuerda. Todo se pide a la base con el id de la persona de
 * la sesión: el chat de otra persona no existe aquí, aunque el modelo conociera su id.
 */
import type { UiMessage } from "../../shared/protocol.js";
import { createIndex } from "../ai/vectors.js";
import type { LinkedFile, Store } from "../store/db.js";
import { shortId, type Memory, type MemoryHit } from "./memory.js";

const TURN_CHARS = 1_800, TURNS = 3;
const day = (ms: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(ms);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ---- archivos de otros chats
/** Enlaces que se miran, archivos que se cuentan de un chat y los que se muestran al buscar en todos. */
const SCAN = 400, CHAT_FILES = 12, FOUND_FILES = 5;
const KIND: Record<string, string> = { sheet: "hoja de cálculo Excel", word: "documento Word", doc: "documento", slides: "presentación PowerPoint", pdf: "PDF", image: "imagen", video: "video", audio: "audio" };
const FILES_HEAD = "se leen y se cambian con su id, sin rehacerlos";

/** Un documento con varias versiones es uno solo: queda la última (llegan de la más reciente a la más vieja). */
function latest(files: LinkedFile[]): LinkedFile[] {
  const seen = new Set<string>();
  return files.filter((f) => {
    const key = `${f.rootId}.${f.name.split(".").pop()!.toLowerCase()}`;
    return !seen.has(key) && Boolean(seen.add(key));
  });
}
/** Los adjuntos de un mensaje que no se atendió tampoco llegan al modelo por aquí. */
const held = (messages: UiMessage[]) => new Set(messages.flatMap((m) => (m.frenado ? (m.attachments ?? []).map((a) => a.id) : [])));
const fileLine = (f: LinkedFile, timeZone: string, chat = "") => `- «${f.name}» id=${f.id} · ${KIND[f.kind] ?? "archivo"}${chat} · ${day(f.createdAt, timeZone)}`;

/** Los archivos de otros chats que se parecen a la consulta. Uno que ya se trabaja en este no se repite. */
async function findFiles(store: Store, userId: string, query: string, current: string, title: Map<string, string>): Promise<LinkedFile[]> {
  const all = await store.linkedFiles(userId, { limit: SCAN });
  const here = new Set(all.flatMap((f) => (f.conversationId === current ? [f.rootId] : [])));
  const others = latest(all.filter((f) => !here.has(f.rootId) && title.has(f.conversationId)));
  const found = createIndex(others.map((f) => `${f.name.replace(/[._-]+/g, " ")}. ${KIND[f.kind] ?? ""}. ${title.get(f.conversationId)}`)).search(query, FOUND_FILES).map((r) => others[r.i]);
  const chats = new Map(await Promise.all([...new Set(found.map((f) => f.conversationId))].map(async (id) => [id, held((await store.conversation(userId, id))?.transcript ?? [])] as const)));
  return found.filter((f) => !chats.get(f.conversationId)!.has(f.id));
}

/** Recuerdos, fragmentos y archivos que responden a la consulta, cada uno con su chat. */
export async function searchEverywhere(memory: Memory, store: Store, userId: string, query: string, o: { current: string; timeZone: string }): Promise<string> {
  const [hits, chats] = await Promise.all([memory.search(userId, query, { k: 8, excludeConversation: o.current }), store.listConversations(userId)]);
  const title = new Map(chats.map((c) => [c.id, c.title]));
  const files = await findFiles(store, userId, query, o.current, title);
  if (!hits.length && !files.length) return "Sin resultados en la memoria.";
  const from = (h: MemoryHit) =>
    h.kind === "fact" ? `recuerdo ${shortId(h.id)}` : h.conversationId && title.has(h.conversationId) ? `chat «${title.get(h.conversationId)}» ${shortId(h.conversationId)}` : "otro chat";
  const chatOf = (f: LinkedFile) => ` · chat «${title.get(f.conversationId)}» ${shortId(f.conversationId)}`;
  return [
    ...hits.map((h) => `- [${from(h)} · ${day(h.createdAt, o.timeZone)}] ${h.text}`),
    ...(files.length ? [`Archivos en otros chats (${FILES_HEAD}):`, ...files.map((f) => fileLine(f, o.timeZone, chatOf(f)))] : []),
  ].join("\n");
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

/** Lo que se dijo en otro chat de la persona sobre `query` (o lo último, si nada se parece) y los archivos que hay en él. null: no es suyo o no existe. */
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
  const out = held(c.transcript);
  // Los documentos antes que las fotos: son los que se siguen trabajando.
  const files = latest(await store.linkedFiles(userId, { conversationId: id, limit: SCAN })).filter((f) => !out.has(f.id)).sort((a, b) => Number(a.kind === "image") - Number(b.kind === "image"));
  const more = files.length - CHAT_FILES;
  const list = files.length ? `\n\nArchivos de ese chat (${FILES_HEAD}):\n${files.slice(0, CHAT_FILES).map((f) => fileLine(f, o.timeZone)).join("\n")}${more > 0 ? `\n(y ${more} más: búscalos por su nombre)` : ""}` : "";
  return { id, title, text: (text || "(sin mensajes)") + list };
}
