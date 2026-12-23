/**
 * Estado del chat: conversaciones, mensajes del chat abierto y qué chats están trabajando. El trabajo corre en el
 * servidor: la interfaz solo lo mira. Cambiar de chat o recargar deja de mirar uno; al volver se engancha donde va.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, ConversationSummary, EvidenceEdit, StreamEvent, UiMessage } from "../../../shared/protocol";
import { MSG } from "../../../shared/messages";
import { ApiError, api, followChat, stream } from "../api";
import { forgetDictations } from "../features/chat/dictationStore";
import { applyEvent } from "./chatEvents";
import { isChatPath } from "./route";

export type ChatState = ReturnType<typeof useChat>;

/** Cada chat tiene su dirección: `/chat/<id>`; un chat nuevo, `/`. */
export const chatPath = (id: string | null) => (id ? `/chat/${id}` : "/");
export const chatIdFromPath = (path: string) => /^\/chat\/([0-9a-f-]{36})\/?$/i.exec(path)?.[1] ?? null;

/** Lo que llega en vivo se pinta por tandas: un texto largo no redibuja la pantalla en cada palabra. */
const PAINT_MS = 40;
/** Mientras haya chats trabajando fuera de la vista, cada cuánto se pregunta cuáles siguen. */
const POLL_MS = 2_500;
const RETRIES = 5;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const without = (s: ReadonlySet<string>, id: string) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : s);
const plus = (s: ReadonlySet<string>, id: string) => (s.has(id) ? s : new Set([...s, id]));

/** Lo que se está mirando: el turno del chat abierto. `id` llega con el primer evento si el chat es nuevo. */
type Viewing = { id: string | null; ctrl: AbortController; watching: boolean; stopAsked: boolean; queue: StreamEvent[]; timer: number };

export function useChat(onError: (message: string) => void) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  // El chat de la dirección se abre al cargar (ver el efecto de abajo).
  const [activeId, setActiveId] = useState<string | null>(() => chatIdFromPath(window.location.pathname));
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set());
  /** Terminaron mientras la persona miraba otro chat. */
  const [unseen, setUnseen] = useState<ReadonlySet<string>>(new Set());
  const activeRef = useRef<string | null>(activeId);
  /** Sube al abrir un chat; no cuando un chat nuevo recibe su id. */
  const [visit, setVisit] = useState(0);
  const viewing = useRef<Viewing | null>(null);
  const workingRef = useRef(working);
  workingRef.current = working;

  const activate = useCallback((id: string | null) => {
    activeRef.current = id;
    setActiveId(id);
    if (id) setUnseen((s) => without(s, id));
  }, []);

  /** Deja al día qué chats trabajan; los que terminaron fuera de la vista quedan marcados. */
  const syncWorking = useCallback((ids: string[]) => {
    const seen = activeRef.current;
    const ended = [...workingRef.current].filter((id) => !ids.includes(id) && id !== seen);
    if (ended.length) setUnseen((s) => new Set([...s, ...ended]));
    const same = ids.length === workingRef.current.size && ids.every((id) => workingRef.current.has(id));
    if (!same) setWorking(new Set(ids));
    return ended.length > 0;
  }, []);

  /** Sube con cada cambio hecho aquí: una lista pedida antes de ese cambio ya no sirve y se vuelve a pedir. */
  const changes = useRef(0);
  const refreshList = useCallback(async () => {
    try {
      let list: ConversationSummary[];
      let asked: number;
      do {
        asked = changes.current;
        list = await api.conversations();
      } while (asked !== changes.current);
      setConversations(list);
      syncWorking(list.filter((c) => c.working).map((c) => c.id));
    } catch {
      // Se lee sola (al entrar, al terminar un turno, con cada sondeo): si falla se conserva la última, sin avisar. Lo
      // que la persona hizo y falló ya lo avisa quien lo hizo.
    }
  }, [syncWorking]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  // Chats trabajando fuera de la vista: se pregunta cada poco hasta que terminen.
  const away = [...working].some((id) => id !== activeId);
  useEffect(() => {
    if (!away) return;
    const t = window.setInterval(() => {
      void api.workingChats().then(
        (r) => syncWorking(r.ids) && void refreshList(),
        () => undefined,
      );
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [away, refreshList, syncWorking]);

  /** Deja de mirar el turno del chat abierto; en el servidor sigue. */
  const leave = useCallback(() => {
    const v = viewing.current;
    if (!v) return;
    viewing.current = null;
    v.watching = false;
    window.clearTimeout(v.timer);
    // Sin id todavía, el servidor puede no haber recibido el mensaje: se corta al llegar su primer evento.
    if (v.id) v.ctrl.abort();
    setBusy(false);
  }, []);

  /** Mira un turno hasta que termine: `begin` abre la conexión y, si se cae, se vuelve a enganchar. */
  const view = useCallback(
    async (id: string | null, begin: (on: (e: StreamEvent) => void, signal: AbortSignal) => Promise<boolean>) => {
      leave();
      const v: Viewing = { id, ctrl: new AbortController(), watching: true, stopAsked: false, queue: [], timer: 0 };
      viewing.current = v;
      setBusy(true);
      if (id) setWorking((s) => plus(s, id));
      const paint = () => {
        window.clearTimeout(v.timer);
        v.timer = 0;
        const events = v.queue.splice(0);
        if (events.length && v.watching) setMessages((ms) => events.reduce(applyEvent, ms));
      };
      const on = (e: StreamEvent) => {
        if (e.type === "conversation") {
          v.id = e.id;
          changes.current++;
          setConversations((cs) => [{ id: e.id, title: e.title, updatedAt: Date.now(), working: true }, ...cs.filter((c) => c.id !== e.id)]);
          setWorking((s) => plus(s, e.id));
          if (!v.watching) return v.ctrl.abort();
          activate(e.id);
          if (v.stopAsked) void api.stopChat(e.id).catch(() => undefined);
          return;
        }
        if (!v.watching || e.type === "done") return;
        v.queue.push(e);
        v.timer ||= window.setTimeout(paint, PAINT_MS);
      };
      let finished = false;
      let failure: unknown = null;
      for (let attempt = 0; !finished && v.watching; attempt++) {
        try {
          finished = await (attempt === 0 ? begin(on, v.ctrl.signal) : followChat(v.id!, on, v.ctrl.signal));
          failure = null;
        } catch (e) {
          failure = e;
          if (e instanceof ApiError && e.status > 0) break; // el servidor respondió que no
        }
        // Se cayó la conexión a mitad: el turno sigue en el servidor. Se vuelve a enganchar.
        if (finished || !v.watching) break;
        if (!v.id || attempt >= RETRIES) {
          failure ??= new ApiError(MSG.network, 0);
          break;
        }
        await wait(Math.min(8_000, 500 * 2 ** attempt));
      }
      if (!v.watching) {
        void refreshList();
        return null;
      }
      paint();
      viewing.current = null;
      setBusy(false);
      if (v.id) setWorking((s) => without(s, v.id!));
      void refreshList();
      return failure;
    },
    [activate, leave, refreshList],
  );

  const open = useCallback(
    async (id: string | null) => {
      leave();
      activate(id);
      setVisit((n) => n + 1);
      setMessages([]);
      if (!id) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const c = await api.conversation(id);
        if (activeRef.current !== id) return;
        setMessages(c.messages);
        setLoading(false);
        if (c.working) void view(id, (on, signal) => followChat(id, on, signal));
      } catch (e) {
        if (activeRef.current !== id) return;
        setLoading(false);
        onError((e as Error).message);
        // Una dirección de un chat que no existe (o de otra persona) vuelve a un chat nuevo.
        if (e instanceof ApiError && e.status === 404) activate(null);
      }
    },
    [activate, leave, onError, view],
  );

  // Al cargar, la dirección dice qué chat abrir; atrás y adelante del navegador cambian de chat.
  useEffect(() => {
    const fromUrl = chatIdFromPath(window.location.pathname);
    if (fromUrl) void open(fromUrl);
    else if (window.location.pathname.startsWith("/chat")) window.history.replaceState(null, "", "/" + window.location.search + window.location.hash);
    const onPop = () => {
      // Las demás páginas (automatizaciones) no cambian de chat.
      if (!isChatPath(window.location.pathname)) return;
      const id = chatIdFromPath(window.location.pathname);
      if (id !== activeRef.current) void open(id);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [open]);

  // La dirección sigue al chat abierto. Un chat nuevo que recibe su id reemplaza «/» en vez de sumar otra entrada.
  useEffect(() => {
    const want = chatPath(activeId);
    if (window.location.pathname === want || !isChatPath(window.location.pathname)) return;
    const keep = window.location.search + window.location.hash;
    if (window.location.pathname === "/") window.history.replaceState(null, "", want + keep);
    else window.history.pushState(null, "", want + keep);
  }, [activeId]);

  /** Envía en el chat abierto. Devuelve false si no se envió (el texto se queda en el cuadro de escribir). */
  const send = useCallback(
    async (text: string, attachments: Attachment[]): Promise<boolean> => {
      if (viewing.current) {
        onError(MSG.busyConversation);
        return false;
      }
      const id = activeRef.current;
      const mine: UiMessage = { id: crypto.randomUUID(), role: "user", createdAt: Date.now(), text, attachments };
      setMessages((ms) => [...ms, mine]);
      const failure = await view(id, (on, signal) => stream({ kind: "message", conversationId: id ?? undefined, text, attachmentIds: attachments.map((a) => a.id) }, on, signal));
      if (!failure) return true;
      onError(failure instanceof ApiError ? failure.message : MSG.network);
      // No llegó a empezar (sin cupo, sin conexión): el mensaje vuelve al cuadro de escribir.
      const rejected = failure instanceof ApiError && failure.status > 0;
      if (rejected || activeRef.current === null) {
        setMessages((ms) => ms.filter((m) => m !== mine));
        return false;
      }
      return true;
    },
    [onError, view],
  );

  /** Abre una conversación nueva con el pedido ya escrito (p. ej. desde un recordatorio). */
  const ask = useCallback(
    async (text: string) => {
      leave();
      activate(null);
      setVisit((n) => n + 1);
      setMessages([]);
      await send(text, []);
    },
    [activate, leave, send],
  );

  const decide = useCallback(
    async (approvalId: string, approve: boolean) => {
      const id = activeRef.current;
      if (viewing.current || !id) return;
      const failure = await view(id, (on, signal) => stream({ kind: "approval", conversationId: id, approvalId, approve }, on, signal));
      if (failure) onError(failure instanceof ApiError ? failure.message : MSG.network);
    },
    [onError, view],
  );

  /** Cambia una foto de evidencia en la tarjeta de permiso de una Task; lo que cambió reemplaza a esas tarjetas. */
  const editEvidence = useCallback(
    async (approvalId: string, change: EvidenceEdit) => {
      try {
        const { parts } = await api.editEvidence(approvalId, change);
        setMessages((ms) => ms.map((m) => (m.parts ? { ...m, parts: m.parts.map((p) => (p.type === "approval" ? (parts.find((x) => x.id === p.id) ?? p) : p)) } : m)));
      } catch (e) {
        onError(e instanceof ApiError ? e.message : MSG.network);
      }
    },
    [onError],
  );

  const stop = useCallback(() => {
    const v = viewing.current;
    if (!v) return;
    v.stopAsked = true;
    if (v.id) void api.stopChat(v.id).catch((e: Error) => onError(e.message));
  }, [onError]);

  // Renombrar y borrar se ven al instante; si el servidor no lo guardó, la lista vuelve a la suya.
  const rename = useCallback(
    async (id: string, title: string) => {
      changes.current++;
      setConversations((cs) => cs.map((c) => (c.id === id ? { ...c, title } : c)));
      await api.rename(id, title).catch((e: Error) => {
        onError(e.message);
        void refreshList();
      });
    },
    [onError, refreshList],
  );

  const remove = useCallback(
    async (id: string) => {
      changes.current++;
      setConversations((cs) => cs.filter((c) => c.id !== id));
      setWorking((s) => without(s, id));
      if (activeRef.current === id) void open(null);
      await api.remove(id).then(() => forgetDictations(id), (e: Error) => onError(e.message));
      void refreshList();
    },
    [onError, open, refreshList],
  );

  /** Tras borrar el historial: chat vacío y lista recargada desde el servidor. */
  const clearAll = useCallback(async () => {
    leave();
    activate(null);
    setVisit((n) => n + 1);
    setMessages([]);
    setUnseen(new Set());
    await refreshList();
    forgetDictations(); // al final: el dictado del chat abierto se guarda al salir de él
  }, [activate, leave, refreshList]);

  return useMemo(
    () => ({ conversations, activeId, visit, messages, busy, loading, working, unseen, open, send, ask, decide, editEvidence, stop, rename, remove, clearAll }),
    [conversations, activeId, visit, messages, busy, loading, working, unseen, open, send, ask, decide, editEvidence, stop, rename, remove, clearAll],
  );
}
