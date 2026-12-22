/**
 * Mensajes entre las personas del área, uno a uno. Lo que se le pide al líder va como solicitud: una tarjeta con su
 * estado dentro del mismo chat, que él resuelve a mano, con Linky o con una automatización.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SessionInfo } from "../../../../shared/protocol";
import { LIMITS } from "../../../../shared/limits";
import { ROLE_LABEL, roleCan } from "../../../../shared/roles";
import type { AutomationDraft, LeaderRulesView, PeopleMessage, PeopleThread, PersonRef } from "../../../../shared/work";
import { AiRulesView } from "../automations/AiRulesFields";
import { api } from "../../api";
import { useLive } from "../../state/useLive";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Input, Overlay, Spinner, useToast } from "../../ui/primitives";
import { Avatar } from "../../ui/select";
import { NotifyOffer } from "../notices/Notices";
import type { Notices } from "../notices/useNotices";
import { ItemLink, TextWithItems, refsIn } from "./ItemPeek";
import type { People } from "./usePeople";

/** Con qué abrir el panel: una persona, un texto ya escrito o items de Azure. `solicitud` sin `para`: a su líder. */
export type MessageStart = { para?: string; texto?: string; items?: number[]; solicitud?: boolean };

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const time = (ms: number) => new Date(ms).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
const dayKey = (ms: number) => new Date(ms).toDateString();
function dayName(ms: number) {
  const key = dayKey(ms);
  if (key === dayKey(Date.now())) return "Hoy";
  if (key === dayKey(Date.now() - 86_400_000)) return "Ayer";
  return new Date(ms).toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
}
const shortWhen = (ms: number) => (dayKey(ms) === dayKey(Date.now()) ? time(ms) : new Date(ms).toLocaleDateString("es-CO", { day: "numeric", month: "short" }));

const STATE = { pendiente: "Pendiente", hecha: "Hecha", rechazada: "No aprobada", retirada: "Retirada" } as const;

function ThreadRow({ t, active, onOpen }: { t: PeopleThread; active: boolean; onOpen: () => void }) {
  const p = t.persona;
  const last = t.ultimo;
  return (
    <li>
      <button type="button" className={`talker ${active ? "is-active" : ""} ${t.sinLeer ? "is-new" : ""}`} aria-current={active} onClick={onOpen}>
        <Avatar name={p.nombre} />
        <span className="talker__main">
          <span className="talker__name">
            <strong>{p.nombre}</strong>
            {p.miLider ? <span className="tag tag--soft">Tu líder</span> : p.miEquipo ? <span className="tag tag--soft">Tu equipo</span> : null}
          </span>
          <span className="talker__last">{last ? `${last.para === p.id ? "Tú: " : ""}${last.solicitud ? "Solicitud: " : ""}${last.texto}` : ROLE_LABEL[p.rol]}</span>
        </span>
        <span className="talker__side">
          {last && <time>{shortWhen(last.creado)}</time>}
          {t.sinLeer > 0 && (
            <span className="nav-btn__count" aria-label={`${t.sinLeer} sin leer`}>
              {t.sinLeer}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

type RequestActions = {
  busy: boolean;
  canAutomate: boolean;
  onSettle: (m: PeopleMessage, estado: "hecha" | "rechazada" | "retirada", respuesta?: string) => void;
  onWork: (m: PeopleMessage) => void;
  onAutomate: (m: PeopleMessage) => void;
};

function RequestCard({ m, mine, actions }: { m: PeopleMessage; mine: boolean; actions: RequestActions }) {
  const [answer, setAnswer] = useState("");
  const r = m.solicitud!;
  const open = r.estado === "pendiente";
  return (
    <>
      <header className="request__head">
        <Icon name="inbox" size={15} />
        <strong>Solicitud</strong>
        <span className={`tag request__state is-${r.estado}`}>{STATE[r.estado]}</span>
      </header>
      <p>
        <TextWithItems text={m.texto} />
      </p>
      {r.respuesta && (
        <p className="request__answer">
          <TextWithItems text={r.respuesta} />
        </p>
      )}
      {open && mine && (
        <div className="request__actions">
          <Button size="sm" variant="ghost" disabled={actions.busy} onClick={() => actions.onSettle(m, "retirada")}>
            Retirar
          </Button>
        </div>
      )}
      {open && !mine && (
        <>
          <div className="request__actions">
            <Button size="sm" variant="primary" icon="chat" onClick={() => actions.onWork(m)}>
              Hacerlo con Linky
            </Button>
            {actions.canAutomate && (
              <Button size="sm" icon="bolt" onClick={() => actions.onAutomate(m)}>
                Automatizar
              </Button>
            )}
          </div>
          <div className="request__close">
            <Input value={answer} maxLength={LIMITS.requestChars} placeholder="Respuesta (opcional)" aria-label="Respuesta a la solicitud" onChange={(e) => setAnswer(e.target.value)} />
            <Button size="sm" variant="ghost" disabled={actions.busy} onClick={() => actions.onSettle(m, "rechazada", answer)}>
              Rechazar
            </Button>
            <Button size="sm" disabled={actions.busy} onClick={() => actions.onSettle(m, "hecha", answer)}>
              Marcar hecha
            </Button>
          </div>
        </>
      )}
    </>
  );
}

function Bubble({ m, me, actions }: { m: PeopleMessage; me: string; actions: RequestActions }) {
  const mine = m.de === me;
  const loose = m.items.filter((i) => !refsIn(m.texto).includes(i));
  return (
    <div className={`said ${mine ? "is-mine" : ""} ${m.solicitud ? "is-request" : ""}`}>
      <div className="said__bubble">
        {m.solicitud ? (
          <RequestCard m={m} mine={mine} actions={actions} />
        ) : (
          <p>
            <TextWithItems text={m.texto} />
          </p>
        )}
        {loose.length > 0 && (
          <p className="said__items">
            {loose.map((i) => (
              <ItemLink key={i} id={i} />
            ))}
          </p>
        )}
      </div>
      <p className="said__meta">
        {m.automatico && (
          <span className="said__auto">
            <Icon name="bolt" size={11} /> Automático
          </span>
        )}
        <time>{time(m.creado)}</time>
        {mine && <span>{m.leido ? "Leído" : "Enviado"}</span>}
      </p>
    </div>
  );
}

function Conversation({
  person,
  session,
  start,
  onStarted,
  onBack,
  onAsk,
  onAutomate,
  onChanged,
}: {
  person: PersonRef;
  session: SessionInfo;
  start: MessageStart | null;
  onStarted: () => void;
  onBack: () => void;
  onAsk: (text: string) => void;
  onAutomate: (draft: Partial<AutomationDraft>) => void;
  onChanged: () => void;
}) {
  const me = session.user.id;
  const other = person.id;
  const [list, setList] = useState<PeopleMessage[] | null>(null);
  const [more, setMore] = useState(false);
  /** Una regla de su líder revisa las solicitudes al llegar. */
  const [attended, setAttended] = useState(false);
  const [rules, setRules] = useState<LeaderRulesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [items, setItems] = useState<number[]>([]);
  const [asRequest, setAsRequest] = useState(false);
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  /** Distancia al final antes de cambiar la lista: abajo se sigue abajo; al cargar anteriores no salta. */
  const keep = useRef<number | "end">("end");
  const toast = useToast();

  // Lo que venía escrito se usa una vez: volver a abrir el chat no lo repite.
  // A cualquier líder (o admin) se le puede enviar una solicitud, sea o no el propio.
  const miLider = person.miLider || person.rol !== "usuario";
  useEffect(() => {
    if (!start) return;
    setText(start.texto ?? "");
    setItems(start.items ?? []);
    setAsRequest(Boolean(start.solicitud && miLider));
    onStarted();
  }, [start, miLider, onStarted]);
  useEffect(() => {
    if (window.matchMedia("(hover: hover)").matches) input.current?.focus();
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api.peopleMessages(other);
      keep.current = "end";
      setAttended(Boolean(r.atiende));
      setRules(r.reglas ?? null);
      setList((old) => {
        // Se conservan los anteriores que ya había cargado.
        const first = r.mensajes[0]?.creado ?? Infinity;
        const older = (old ?? []).filter((m) => m.creado < first);
        if (!older.length) setMore(r.hayMas);
        return [...older, ...r.mensajes];
      });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [other]);
  useEffect(() => void load(), [load]);

  const loadOlder = async () => {
    if (!list?.length) return;
    try {
      const r = await api.peopleMessages(other, list[0].creado);
      const el = scroller.current;
      keep.current = el ? el.scrollHeight - el.scrollTop : "end";
      setMore(r.hayMas);
      setList((l) => [...r.mensajes, ...(l ?? [])]);
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = keep.current === "end" ? el.scrollHeight : el.scrollHeight - keep.current;
    keep.current = "end";
  }, [list]);

  const add = (m: PeopleMessage) => setList((l) => (!l ? l : l.some((x) => x.id === m.id) ? l.map((x) => (x.id === m.id ? m : x)) : [...l, m]));
  useLive((e) => {
    if (e.tipo === "mensaje" && e.con === other) add(e.mensaje);
    else if (e.tipo === "leido" && e.por === other) setList((l) => l && l.map((m) => (m.de === me ? { ...m, leido: true } : m)));
    else if (e.tipo === "reconectado" || (e.tipo === "cambio" && e.de === "mensajes")) void load();
  });

  // Lo recibido queda leído cuando la persona lo tiene delante.
  const unread = list?.some((m) => m.para === me && !m.leido) ?? false;
  useEffect(() => {
    if (!unread) return;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      void api.readMessages(other).then(onChanged, () => undefined);
      setList((l) => l && l.map((m) => (m.para === me ? { ...m, leido: true } : m)));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [unread, other, me, onChanged]);

  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      // Las que ya nombra el texto van ahí; aparte, solo las demás.
      const named = refsIn(value);
      add(await api.sendMessage(other, value, items.filter((i) => !named.includes(i)).slice(0, 20), asRequest));
      setText("");
      setItems([]);
      setAsRequest(false);
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  const settle = async (m: PeopleMessage, estado: "hecha" | "rechazada" | "retirada", respuesta?: string) => {
    setBusy(true);
    try {
      await api.settleRequest(m.solicitud!.id, estado, respuesta?.trim() || undefined);
      await load();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Quién es su líder lo decide la persona, aquí; el líder confirma si es de su equipo. */
  const relate = async (change: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await change();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const actions: RequestActions = {
    busy,
    canAutomate: roleCan(session.user.role).teamView,
    onSettle: (m, e, r) => void settle(m, e, r),
    onWork: (m) =>
      onAsk(
        `${person.nombre}${person.correo ? ` (${person.correo})` : ""} me pidió: «${m.texto}»${m.items.length ? `, sobre ${m.items.map((i) => `#${i}`).join(", ")}` : ""}. Prepáralo y, cuando quede en Azure, marca la solicitud como hecha.`,
      ),
    onAutomate: (m) => onAutomate({ nombre: "Atender lo que me piden", cuando: { tipo: "solicitud" }, pasos: [{ tipo: "solicitud", criterios: "" }] }),
  };

  return (
    <section className="talk" aria-label={`Chat con ${person.nombre}`}>
      <header className="talk__head">
        <IconButton icon="chevronLeft" label="Volver a las personas" className="talk__back" onClick={onBack} />
        <Avatar name={person.nombre} />
        <div className="talk__who">
          <strong>{person.nombre}</strong>
          <span className="muted small">{person.miLider ? "Tu líder" : person.miEquipo ? "Te eligió como líder" : ROLE_LABEL[person.rol]}</span>
        </div>
        {person.rol !== "usuario" && !person.miEquipo && (
          <Button
            size="sm"
            variant="ghost"
            icon={person.miLider ? "x" : "check"}
            disabled={busy}
            title={person.miLider ? "Deja de ver tus horas y ya no recibe tus solicitudes por defecto." : "Le llegan tus solicitudes por defecto y puede ver tus horas."}
            onClick={() => void relate(() => api.chooseLeader(person.miLider ? null : other))}
          >
            {person.miLider ? "Ya no es mi líder" : "Es mi líder"}
          </Button>
        )}
        {person.miEquipo && (
          <>
            {person.porConfirmar && (
              <Button size="sm" variant="ghost" icon="check" disabled={busy} title="Le llega lo que compartes con tu equipo: hojas, plantillas y tu espacio de Chat." onClick={() => void relate(() => api.confirmTeam(other, true))}>
                Es de mi equipo
              </Button>
            )}
            <Button size="sm" variant="ghost" icon="x" disabled={busy} title="Deja de tenerte como su líder." onClick={() => void relate(() => api.confirmTeam(other, false))}>
              No es de mi equipo
            </Button>
          </>
        )}
      </header>
      <div className="talk__list" ref={scroller} role="log" aria-label="Mensajes">
        {error && !list ? (
          <EmptyState compact size={44} title="No se pudo abrir el chat" text={error} action={<Button onClick={() => void load()}>Intentar de nuevo</Button>} />
        ) : !list ? (
          <div className="center pad">
            <Spinner size={20} />
          </div>
        ) : !list.length ? (
          <EmptyState compact size={44} title={`Escríbele a ${person.nombre.split(" ")[0]}`} text={person.miLider ? "Si necesitas una HU, una Task, un cierre o un cambio que hace tu líder, envíalo como solicitud: queda con su estado." : "Escribe #123 para mencionar una HU o Task."} />
        ) : (
          <>
            {more && (
              <button type="button" className="reminder__more talk__more" onClick={() => void loadOlder()}>
                Ver mensajes anteriores
              </button>
            )}
            {list.map((m, i) => (
              <Fragment key={m.id}>
                {(i === 0 || dayKey(list[i - 1].creado) !== dayKey(m.creado)) && <p className="talk__day">{dayName(m.creado)}</p>}
                <Bubble m={m} me={me} actions={actions} />
              </Fragment>
            ))}
          </>
        )}
      </div>
      {attended && (
        <p className="talk__attended">
          <Icon name="chat" size={14} /> Linky atiende lo que le pides a {person.nombre}: lo deja listo para que solo dé el permiso y te avisa cuando quede.
        </p>
      )}
      {attended && rules && <LeaderRules rules={rules} />}
      <form
        className="talk__write"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {items.length > 0 && (
          <p className="talk__items">
            Sobre{" "}
            {items.map((i) => (
              <button key={i} type="button" className="chip-x" onClick={() => setItems((l) => l.filter((x) => x !== i))} aria-label={`Quitar #${i}`}>
                #{i} <Icon name="x" size={11} />
              </button>
            ))}
          </p>
        )}
        {miLider && (
        <div className="talk__send">
            <div className="segment" role="radiogroup" aria-label="Cómo enviarlo">
              <button type="button" role="radio" aria-checked={!asRequest} className={asRequest ? "" : "is-on"} onClick={() => setAsRequest(false)}>
                Mensaje
              </button>
              <button type="button" role="radio" aria-checked={asRequest} className={asRequest ? "is-on" : ""} onClick={() => setAsRequest(true)}>
                Solicitud
              </button>
            </div>
          <span className="muted small talk__hint">{asRequest ? "Queda pendiente hasta que se resuelva." : ""}</span>
        </div>
        )}
        <div className="talk__box">
        <textarea
          ref={input}
          className="input input--area"
          rows={asRequest ? 3 : 2}
          value={text}
          maxLength={LIMITS.requestChars}
          aria-label={`Mensaje para ${person.nombre}`}
          placeholder={asRequest ? "Di qué necesitas" : "Escribe un mensaje"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send();
          }}
        />
          <Button variant="primary" type="submit" icon="send" aria-label={asRequest ? "Enviar solicitud" : undefined} loading={busy} disabled={!text.trim()}>
            Enviar
          </Button>
        </div>
      </form>
    </section>
  );
}

export function MessagesPanel({
  open,
  onClose,
  session,
  people,
  notices,
  start,
  onPerson,
  onAsk,
  onAutomate,
}: {
  open: boolean;
  onClose: () => void;
  session: SessionInfo;
  people: People;
  notices: Notices;
  start: MessageStart | null;
  /** Con quién tiene abierto el chat (null: ninguno), para no avisarle de lo que ya está viendo. */
  onPerson: (id: string | null) => void;
  onAsk: (text: string) => void;
  onAutomate: (draft: Partial<AutomationDraft>) => void;
}) {
  const { view, error, refresh } = people;
  const [active, setActive] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<MessageStart | null>(null);
  const threads = view?.hilos ?? [];
  const leader = threads.find((t) => t.persona.miLider)?.persona.id ?? null;

  useEffect(() => {
    if (!open) return;
    void refresh();
    setQuery("");
    setPending(start);
    if (start?.para) setActive(start.para);
  }, [open, start, refresh]);
  // «A su líder» se resuelve cuando ya se sabe quién es.
  useEffect(() => {
    if (open && pending && !pending.para && leader) {
      setPending({ ...pending, para: leader });
      setActive(leader);
    }
  }, [open, pending, leader]);

  const started = useCallback(() => setPending(null), []);
  const person = threads.find((t) => t.persona.id === active)?.persona ?? null;
  const shown = open && person ? person.id : null;
  useEffect(() => onPerson(shown), [shown, onPerson]);

  const found = useMemo(() => {
    const q = plain(query.trim());
    return q ? threads.filter((t) => plain(`${t.persona.nombre} ${t.persona.correo ?? ""}`).includes(q)) : threads;
  }, [threads, query]);
  const talked = found.filter((t) => t.ultimo);
  const rest = found.filter((t) => !t.ultimo).sort((a, b) => Number(b.persona.miLider) - Number(a.persona.miLider) || Number(b.persona.miEquipo) - Number(a.persona.miEquipo));
  const row = (t: PeopleThread) => <ThreadRow key={t.persona.id} t={t} active={t.persona.id === active} onOpen={() => setActive(t.persona.id)} />;

  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Mensajes">
      <div className="sheet work-wide">
        <header className="sheet__head">
          <div>
            <h2>Mensajes</h2>
            <p className="sheet__sub">
              <Icon name="lock" size={13} /> Entre las personas del área. Solo los ven quien escribe y quien recibe.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <NotifyOffer notices={notices} why="Activa los avisos para enterarte de los mensajes aunque estés en otra ventana." />
        <div className={`talks ${person ? "has-person" : ""}`}>
          <nav className="talks__people" aria-label="Personas">
            <label className="search">
              <Icon name="search" size={15} />
              <input type="search" placeholder="Buscar persona" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar persona" />
            </label>
            {!view ? (
              error ? (
                <EmptyState compact size={44} title="No se pudo leer" text={error} action={<Button onClick={() => void refresh()}>Intentar de nuevo</Button>} />
              ) : (
                <div className="center pad">
                  <Spinner size={18} />
                </div>
              )
            ) : !threads.length ? (
              <EmptyState compact size={44} title="Aún no hay más personas" text="Cuando el admin cree otras cuentas, aparecen aquí." />
            ) : (
              <>
                {talked.length > 0 && <ul>{talked.map(row)}</ul>}
                {rest.length > 0 && (
                  <>
                    {talked.length > 0 && <h3 className="work-h3">Otras personas</h3>}
                    <ul>{rest.map(row)}</ul>
                  </>
                )}
                {!found.length && <p className="muted small pad">Nadie coincide con «{query.trim()}».</p>}
              </>
            )}
          </nav>
          {person ? (
            <Conversation
              key={person.id}
              person={person}
              session={session}
              start={pending?.para === person.id ? pending : null}
              onStarted={started}
              onBack={() => setActive(null)}
              onAsk={onAsk}
              onAutomate={onAutomate}
              onChanged={() => void refresh()}
            />
          ) : (
            <div className="talk talk--empty">
              <EmptyState compact size={56} title="Elige una persona" text="Pídele algo a tu líder, coordina una Task o responde a tu equipo." />
            </div>
          )}
        </div>
      </div>
    </Overlay>
  );
}

/** Las reglas con que su líder revisa sus solicitudes: solo lectura. */
function LeaderRules({ rules }: { rules: LeaderRulesView }) {
  return (
    <details className="talk__rules">
      <summary>
        <Icon name="shield" size={14} /> Cómo atiende tus solicitudes
      </summary>
      <dl className="ai-rules ai-rules--view">
        {rules.criterios && (
          <>
            <dt>Sobre las HU</dt>
            <dd>{rules.criterios}</dd>
          </>
        )}
        {rules.criteriosTask && (
          <>
            <dt>Sobre las Tasks</dt>
            <dd>{rules.criteriosTask}</dd>
          </>
        )}
        <dt>Sprint</dt>
        <dd>{rules.sprint === "actual" ? "El que esté en curso" : rules.sprint === "siguiente" ? "El siguiente" : rules.sprint}</dd>
        {!!rules.etiquetas.length && (
          <>
            <dt>Etiquetas</dt>
            <dd>{rules.etiquetas.join(", ")}</dd>
          </>
        )}
      </dl>
      <AiRulesView value={rules.reglas} />
    </details>
  );
}
