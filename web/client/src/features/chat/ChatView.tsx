import { taskEvidenceOk } from "../../../../shared/evidence";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ApprovalPart, Attachment, NoticePart, PermissionMode, SessionInfo } from "../../../../shared/protocol";
import type { ChatState } from "../../state/useChat";
import { HelloMascot, Mascot } from "../../ui/brand";
import { Icon, type IconName } from "../../ui/icons";
import { COMPACT_QUERY, useMedia } from "../../ui/media";
import { IconButton, Spinner } from "../../ui/primitives";
import { Composer, type ComposerHandle } from "./Composer";
import { Message } from "./Messages";

const SUGGESTIONS: Array<{ icon: IconName; title: string; text: string }> = [
  { icon: "clock", title: "Revisa mi día", text: "Revisa todo lo que hice hoy y dime qué me falta registrar." },
  { icon: "calendar", title: "Días por registrar", text: "¿Qué días me faltan por registrar este mes?" },
  { icon: "boards", title: "Registrar en Azure", text: "Registra mi día de ayer en Azure con lo que hice." },
  { icon: "plug", title: "Mis conexiones", text: "Revisa el estado de mis conexiones." },
];

export function ChatView({ chat, session, onOpenFile, onAction, sidebarCollapsed, onToggleSidebar, banner, onMode }: { onMode: (m: PermissionMode) => void; banner?: ReactNode; chat: ChatState; session: SessionInfo; onOpenFile: (a: Attachment, all: Attachment[]) => void; onAction: (a: NonNullable<NoticePart["action"]>, chatId?: string) => void; sidebarCollapsed: boolean; onToggleSidebar: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const [stick, setStick] = useState(true);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const firstName = session.user.name.split(/\s+/)[0];

  const toBottom = useCallback((smooth = true) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  // Seguir el final mientras llega texto, salvo que la persona haya subido a leer. Sin animación: en cada tanda de texto
  // una animación nueva corta la anterior y la pantalla tiembla.
  useLayoutEffect(() => {
    if (stick) toBottom(false);
  }, [chat.messages, stick, toBottom, chat.busy]);

  useEffect(() => {
    setStick(true);
    requestAnimationFrame(() => toBottom(false));
    composer.current?.focus();
  }, [chat.activeId, toBottom]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  const empty = chat.messages.length === 0 && !chat.loading;
  const compact = useMedia(COMPACT_QUERY);
  const title = chat.conversations.find((c) => c.id === chat.activeId)?.title ?? "Nueva conversación";
  // Permiso pendiente más arriba en la conversación: se recuerda junto al cuadro de escribir hasta que se decida.
  const waiting = chat.messages.slice(0, -1).flatMap((m) => (m.parts ?? []).filter((p): p is ApprovalPart => p.type === "approval" && p.status === "pending"));
  const about = (p: ApprovalPart) => p.summary.find((l) => l.startsWith("Título: "))?.slice(8) ?? p.fields?.[0]?.value ?? p.summary[0] ?? "";
  const showWaiting = () => document.getElementById(`permiso-${waiting[0]?.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  const lastId = chat.messages[chat.messages.length - 1]?.id;
  // El visor pasa de un archivo a otro por toda la conversación, en el orden en que aparecieron.
  const messages = useRef(chat.messages);
  messages.current = chat.messages;
  const openFile = useCallback(
    (a: Attachment, near: Attachment[]) => {
      const seen = new Map<string, Attachment>();
      for (const m of messages.current) for (const f of [...(m.attachments ?? []), ...(m.parts ?? []).flatMap((p) => (p.type === "file" ? [p.file] : []))]) seen.set(f.id, f);
      onOpenFile(a, seen.has(a.id) ? [...seen.values()] : near);
    },
    [onOpenFile],
  );
  // Para las tarjetas de Tasks: las fotos de la conversación y las demás tarjetas que esperan permiso (a donde se puede pasar una foto).
  const evidence = useMemo(() => {
    const seen = new Set<string>();
    const photos = chat.messages.flatMap((m) => m.attachments ?? []).filter((a) => taskEvidenceOk(a.kind, a.name) && !seen.has(a.id) && seen.add(a.id));
    const cards = chat.messages.flatMap((m) => (m.parts ?? []).filter((p): p is ApprovalPart => p.type === "approval" && p.status === "pending" && p.evidence !== undefined));
    return { photos, cards };
  }, [chat.messages]);

  return (
    <main
      className="chat"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        composer.current?.addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {/* Barra superior delgada: el título del chat. El modelo no se muestra (lo elige y lo ve el administrador); solo se
          avisa si no hay IA. En un chat vacío no ocupa espacio en escritorio. */}
      <header className={`chat__header ${empty && session.ai.configured ? "is-bare" : ""}`}>
        {/* Solo en móvil: abre el cajón. En escritorio la barra se expande desde su propio logo. */}
        <IconButton icon="sidebar" label="Abrir barra lateral" side="bottom" onClick={onToggleSidebar} className="chat__toggle" />
        <h1 className="chat__title">{empty ? "" : title}</h1>
        {!session.ai.configured && (
          <div className="ai-pill" title="Sin proveedor de IA: modo de acciones directas">
            <span className="ai-pill__dot" />
            Acciones directas
          </div>
        )}
      </header>

      {banner}

      <div className="chat__scroll" ref={scroller} onScroll={onScroll}>
        {chat.loading && (
          <div className="chat__loading">
            <Spinner size={22} />
          </div>
        )}
        {empty ? (
          <section className="hello">
            <HelloMascot size={compact ? 72 : 96} />
            <h2 className="hello__title">{firstName ? `Hola, ${firstName}` : "Hola"}</h2>
            <p className="hello__sub">¿Qué registramos hoy? Puedes escribir, dictar o adjuntar evidencias.</p>
            <div className="hello__grid">
              {SUGGESTIONS.map((s, i) => (
                <button key={s.title} type="button" className="suggest" style={{ animationDelay: `${120 + i * 60}ms` }} onClick={() => void chat.send(s.text, [])}>
                  <span className="suggest__icon">
                    <Icon name={s.icon} size={18} />
                  </span>
                  <span className="suggest__title">{s.title}</span>
                  <span className="suggest__text">{s.text}</span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <div className="thread">
            {chat.messages.map((m) => (
              <Message key={m.id} m={m} last={m.id === lastId} streaming={chat.busy && m.id === lastId && m.role === "assistant"} busy={chat.busy} onDecide={chat.decide} onOpen={openFile} onAction={onAction} evidence={evidence} onEvidence={chat.editEvidence} />
            ))}
            {chat.busy && chat.messages[chat.messages.length - 1]?.role === "user" && (
              <div className="msg msg--assistant">
                <div className="msg__avatar">
                  <Mascot size={28} mood="thinking" decorative />
                </div>
                <div className="thinking" role="status" aria-label="Linky está pensando">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <button type="button" className={`to-bottom ${stick ? "" : "is-visible"}`} onClick={() => toBottom()} aria-label="Ir al final" tabIndex={stick ? -1 : 0}>
        <Icon name="arrowDown" size={16} />
      </button>

      <div className="chat__composer">
        {waiting.length > 0 && (
          <button type="button" className="waiting" onClick={showWaiting}>
            <Icon name="shield" size={15} />
            <span className="waiting__text">{waiting.length === 1 ? `Espera tu permiso: ${waiting[0].title}${about(waiting[0]) ? ` · ${about(waiting[0])}` : ""}` : `${waiting.length} permisos esperan tu decisión`}</span>
            <span className="waiting__go">Ver</span>
          </button>
        )}
        <Composer mode={session.user.permissionMode} onMode={onMode} ref={composer} owner={session.user.id} chatId={chat.activeId} visit={chat.visit} busy={chat.busy} onSend={chat.send} onStop={chat.stop} stt={session.stt} maxUploadMb={session.maxUploadMb} onOpen={(a) => onOpenFile(a, [a])} placeholder="Escribe o dicta lo que hiciste…" />
      </div>

      <div className={`dropzone ${dragging ? "is-active" : ""}`} aria-hidden={!dragging}>
        <div className="dropzone__card">
          <Icon name="paperclip" size={26} />
          <p>Suelta tus evidencias aquí</p>
          <span>Fotos, documentos, hojas, correos, audio y video</span>
        </div>
      </div>
    </main>
  );
}
