/**
 * Automatizaciones: lo que espera permiso, las que hay con su estado, puntos de partida y el editor. Todo se dice en
 * palabras. Los cambios en Azure siguen el modo de permiso de la persona, salvo los que autorizó de antemano.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionInfo } from "../../../../shared/protocol";
import type { Automation, AutomationDraft, AutomationRun, AutomationTemplate, TemplatesView } from "../../../../shared/work";
import { api } from "../../api";
import { useLive } from "../../state/useLive";
import { EmptyState } from "../../ui/brand";
import { Menu, type MenuItem } from "../../ui/floating";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Overlay, Spinner, TextArea, useConfirm, useToast } from "../../ui/primitives";
import { TextWithItems } from "../messages/ItemPeek";
import type { People } from "../messages/usePeople";
import { NotifyOffer, ago } from "../notices/Notices";
import type { Notices } from "../notices/useNotices";
import { AutomationEditor } from "./AutomationEditor";
import { ReviewMessage } from "../reports/ReviewPanel";
import { toDraft, type Draft } from "./form";
import { TemplateList, type TemplateActions } from "./TemplateList";
import type { Automations } from "./useAutomations";
import { RUN_LABEL, flowWords, nextWords } from "./words";

const clean = (a: Automation): Draft => toDraft({ nombre: a.nombre, cuando: a.cuando, si: a.si, pasos: a.pasos, grafo: a.grafo, activa: a.activa, sinPreguntar: a.sinPreguntar, desde: a.desde, hasta: a.hasta });
/** ¿Se corre a mano? Las de un disparador de Azure o de solicitudes corren solas, salvo mantener el plan. */
const manual = (a: Automation) => (["cambio", "nueva", "regla", "chat", "solicitud"].includes(a.cuando.tipo) ? a.pasos.every((p) => p.tipo === "plan") : true);
const ATTENTIVE: Partial<Record<Automation["cuando"]["tipo"], string>> = { solicitud: "Atenta a las solicitudes", cambio: "Atenta a los cambios de estado", nueva: "Atenta a lo nuevo", regla: "Atenta a las reglas del área", chat: "Atenta a Google Chat" };

function RunDetail({ run, onOpenChat }: { run: AutomationRun; onOpenChat: (id: string) => void }) {
  return (
    <>
      {run.persona && <p className="muted small">Solicitud de {run.persona}</p>}
      {run.detalle.length > 0 && (
        <ul className="auto-detail">
          {run.detalle.map((d, i) => (
            <li key={i}>
              <TextWithItems text={d} />
            </li>
          ))}
        </ul>
      )}
      {!!run.mensajes?.length && (
        <details className="review-run">
          <summary>Ver los {run.mensajes.length} mensajes</summary>
          {run.mensajes.map((m, i) => (
            <ReviewMessage key={i} para={m.para} texto={m.texto} />
          ))}
        </details>
      )}
      {run.conversacion && (
        <button type="button" className="reminder__more" onClick={() => onOpenChat(run.conversacion!)}>
          Abrir el chat
        </button>
      )}
    </>
  );
}

function Waiting({ run, name, busy, onDecide, onOpenChat }: { run: AutomationRun; name: string; busy: boolean; onDecide: (d: "aplicar" | "descartar") => void; onOpenChat: (id: string) => void }) {
  return (
    <article className="auto-wait">
      <header>
        <Icon name="shield" size={16} />
        <strong>{name}</strong>
        <time className="muted small">{ago(run.creada)}</time>
      </header>
      {run.porque && <p className="muted small">{run.porque}</p>}
      <RunDetail run={run} onOpenChat={onOpenChat} />
      <div className="work-actions">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDecide("descartar")}>
          No permitir
        </Button>
        <Button size="sm" variant="primary" loading={busy} onClick={() => onDecide("aplicar")}>
          Permitir
        </Button>
      </div>
    </article>
  );
}

function History({ a, onOpenChat, onCanvas }: { a: Automation; onOpenChat: (id: string) => void; onCanvas: (r: AutomationRun) => void }) {
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  useEffect(() => {
    let gone = false;
    api.automationRuns(a.id).then(
      (r) => !gone && setRuns(r),
      () => !gone && setRuns([]),
    );
    return () => {
      gone = true;
    };
  }, [a.id, a.ultima?.id, a.ultima?.estado]);
  if (!runs) return <Spinner size={16} />;
  if (!runs.length) return <p className="muted small">Aún no ha corrido.</p>;
  return (
    <ol className="auto-history" aria-label="Historial">
      {runs.map((r) => (
        <li key={r.id}>
          <p>
            <span className={`tag run-tag is-${r.estado}`}>{RUN_LABEL[r.estado]}</span>
            <time className="muted small">{ago(r.creada)}</time>
            {r.nodos && (
              <button type="button" className="reminder__more" onClick={() => onCanvas(r)} aria-label={`Ver en el lienzo la corrida de ${ago(r.creada)}`}>
                Ver en el lienzo
              </button>
            )}
          </p>
          <RunDetail run={r} onOpenChat={onOpenChat} />
        </li>
      ))}
    </ol>
  );
}

type RowActions = { onEdit: () => void; onCopy: () => void; onTemplate: () => void; onRun: () => void; onToggle: (v: boolean) => void; onDelete: () => void; onOpenChat: (id: string) => void; onCanvas: (r: AutomationRun) => void; onSetup?: () => void };

function Row({ a, focused, running, actions }: { a: Automation; focused: boolean; running: boolean; actions: RowActions }) {
  const [menu, setMenu] = useState(false);
  const [history, setHistory] = useState(focused);
  const more = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focused) return;
    setHistory(true);
    box.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const items: MenuItem[] = [
    { id: "edit", label: "Editar en el lienzo", icon: "pencil", onSelect: actions.onEdit },
    { id: "copy", label: "Duplicar", icon: "copy", onSelect: actions.onCopy },
    { id: "template", label: "Guardar como plantilla", icon: "bolt", onSelect: actions.onTemplate },
    { id: "history", label: history ? "Ocultar historial" : "Ver historial", icon: "clock", onSelect: () => setHistory((h) => !h) },
    { id: "sep", separator: true },
    { id: "del", label: "Borrar", icon: "trash", danger: true, onSelect: actions.onDelete },
  ];
  const last = a.ultima;
  return (
    <article ref={box} className={`auto ${a.activa ? "" : "is-off"} ${focused ? "is-focus" : ""}`} aria-label={a.nombre}>
      <header className="auto__head">
        <button type="button" className="auto__name" onClick={actions.onEdit}>
          {a.nombre}
        </button>
        <label className="switch">
          <input type="checkbox" checked={a.activa} onChange={(e) => actions.onToggle(e.target.checked)} aria-label={a.activa ? `Pausar ${a.nombre}` : `Activar ${a.nombre}`} />
          <span className="switch__track" aria-hidden="true">
            <span className="switch__thumb" />
          </span>
        </label>
      </header>
      <p className="auto__what">{flowWords(a)}</p>
      {a.falta && (
        <p className="hours-note hours-note--warn auto__missing">
          <Icon name="alert" size={14} />
          <span>No puede correr todavía. {a.falta}</span>
          {actions.onSetup && (
            <Button size="sm" variant="secondary" onClick={actions.onSetup}>
              Completar ahora
            </Button>
          )}
        </p>
      )}
      <footer className="auto__foot">
        <span className="muted small">
          {!a.activa ? "En pausa" : a.proxima ? `Próxima: ${nextWords(a.proxima)}` : (ATTENTIVE[a.cuando.tipo] ?? "Sin más fechas")}
          {a.sinPreguntar && " · Sin preguntar"}
        </span>
        {last && (
          <button type="button" className={`tag run-tag is-${last.estado}`} onClick={() => setHistory((h) => !h)} aria-expanded={history}>
            {RUN_LABEL[last.estado]} · {ago(last.creada)}
          </button>
        )}
        <span className="auto__actions">
          {manual(a) && <IconButton icon="play" size="sm" label="Ejecutar ahora" disabled={running} onClick={actions.onRun} />}
          <span ref={more}>
            <IconButton icon="more" size="sm" label={`Más acciones de ${a.nombre}`} tooltip={false} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} />
          </span>
        </span>
        <Menu anchor={more} open={menu} onClose={() => setMenu(false)} items={items} side="bottom" align="end" />
      </footer>
      {history && <History a={a} onOpenChat={actions.onOpenChat} onCanvas={actions.onCanvas} />}
    </article>
  );
}

/**
 * Lo que se edita: una automatización o, con `plantilla`, una plantilla propia (su descripción e ícono aparte). `desde`: la
 * plantilla que se está usando (al guardar, la automatización queda ligada a ella).
 */
type Editing = { id: string | null; draft: Draft; plantilla?: { texto: string; icono: AutomationTemplate["icono"] }; desde?: { id: string; titulo: string; falta: boolean; faltan?: AutomationTemplate["falta"] }; vistas?: Automation["vistas"]; /** Una corrida que se abre marcada sobre el lienzo. */ run?: AutomationRun };

export function AutomationsPanel({
  open,
  onClose,
  session,
  automations,
  people,
  notices,
  onAsk,
  onOpenChat,
  initial = null,
  focusId,
  editId,
  onSetup,
}: {
  open: boolean;
  onClose: () => void;
  session: SessionInfo;
  automations: Automations;
  people: People;
  notices: Notices;
  onAsk: (text: string) => void;
  onOpenChat: (id: string) => void;
  /** Con un borrador, el panel se abre en el editor. */
  initial?: Partial<AutomationDraft> | null;
  focusId?: string;
  /** Abre esa automatización en el lienzo (p. ej. la que acaba de crear el asistente). */
  editId?: string;
  /** Abre la configuración inicial de Azure (proyecto, rol y horario). */
  onSetup?: () => void;
}) {
  const { view, error, refresh } = automations;
  const [editing, setEditing] = useState<Editing | null>(null);
  const [waiting, setWaiting] = useState<AutomationRun[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [wish, setWish] = useState("");
  const [templates, setTemplates] = useState<TemplatesView | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const loadTemplates = useCallback(() => api.automationTemplates().then(setTemplates, () => setTemplates({ plantillas: [], comparte: false })), []);
  const toast = useToast();
  const confirm = useConfirm();
  const list = view?.automatizaciones ?? [];

  const edit = (e: Editing | null) => {
    setSaveError(null);
    setEditing(e);
  };
  useEffect(() => {
    if (!open) return;
    void refresh();
    setWish("");
    setSaveError(null);
    setEditing(initial ? { id: null, draft: toDraft(initial) } : null);
  }, [open, initial, refresh]);

  // La que pidió abrir el chat, en cuanto está en la lista.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!open) opened.current = null;
    if (!open || !editId || opened.current === editId) return;
    const a = view?.automatizaciones.find((x) => x.id === editId);
    if (!a) return;
    opened.current = editId;
    setEditing({ id: a.id, draft: clean(a), vistas: a.vistas });
  }, [open, editId, view]);

  // Lo que espera permiso, de todas las que tienen algo pendiente.
  const pending = list.filter((a) => a.esperan > 0).map((a) => a.id).join(",");
  const loadWaiting = useCallback(async () => {
    const runs = await Promise.all(pending.split(",").filter(Boolean).map((id) => api.automationRuns(id).catch(() => [])));
    setWaiting(runs.flat().filter((r) => r.estado === "espera").sort((a, b) => b.creada - a.creada));
  }, [pending]);
  useEffect(() => {
    if (open) void loadWaiting();
  }, [open, loadWaiting]);
  useEffect(() => {
    if (open) void loadTemplates();
  }, [open, loadTemplates]);
  useLive((e) => {
    if (open && e.tipo === "cambio" && e.de === "automatizaciones") void Promise.all([loadWaiting(), loadTemplates()]);
  });

  const attempt = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const save = async (d: AutomationDraft) => {
    setSaving(true);
    setSaveError(null);
    try {
      if (editing?.plantilla) {
        const body = { titulo: d.nombre, texto: editing.plantilla.texto.trim(), icono: editing.plantilla.icono, draft: d };
        await (editing.id ? api.updateTemplate(editing.id, body) : api.createTemplate(body));
        setEditing(null);
        toast("ok", "Plantilla guardada.");
        await loadTemplates();
        return;
      }
      const a = editing?.id ? await api.updateAutomation(editing.id, d) : editing?.desde ? await api.useTemplate(editing.desde.id, { draft: d }) : await api.createAutomation(d);
      if (editing?.desde) {
        setMade(a.id);
        void loadTemplates();
      }
      setEditing(null);
      await refresh();
      if (a.falta) await offerSetup(a);
      else toast("ok", a.proxima ? `Guardada. Corre ${nextWords(a.proxima)}.` : "Guardada.");
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** Guardada o activada sin Azure listo: se dice y se ofrece completarlo ya. */
  const offerSetup = async (a: Automation) => {
    const message = `«${a.nombre}» quedó guardada, pero no puede correr todavía. ${a.falta}`;
    if (!onSetup) return toast("error", message);
    if (await confirm({ title: "Falta configurar Azure", message, confirmLabel: "Completar ahora" })) onSetup();
  };

  const decide = (r: AutomationRun, decision: "aplicar" | "descartar") =>
    attempt(r.id, async () => {
      const done = await api.decideRun(r.id, decision);
      setWaiting((w) => w.filter((x) => x.id !== r.id));
      if (done.estado === "fallida") toast("error", done.detalle[0] ?? "No se pudo aplicar.");
      else if (decision === "aplicar") toast("ok", "Listo, quedó aplicado.");
    });

  const run = (a: Automation) =>
    attempt(a.id, async () => {
      const r = await api.runAutomation(a.id);
      // Un recordatorio sale como aviso y lo que espera permiso aparece arriba: solo se dice lo demás.
      if (a.pasos.every((p) => p.tipo === "recordar") || r.estado === "espera") return;
      const said = r.detalle[0] ? `: ${r.detalle[0]}` : "";
      toast(r.estado === "fallida" ? "error" : "ok", r.estado === "corriendo" ? "En marcha: te avisa al terminar." : `${RUN_LABEL[r.estado]}${said.length > 120 ? `${said.slice(0, 120)}…` : said}`);
    });

  const remove = async (a: Automation) => {
    if (!(await confirm({ title: "Borrar la automatización", message: `«${a.nombre}» deja de correr y se borra su historial. Lo que ya cambió en Azure se queda como está.`, confirmLabel: "Borrar", tone: "danger" }))) return;
    await attempt(a.id, () => api.deleteAutomation(a.id));
  };

  // Plantillas: usar abre el editor lleno con la plantilla (lo que falte se marca ahí); duplicar y editar abren el de la plantilla.
  const templateActions: TemplateActions = {
    onUse: (t) => {
      const draft = toDraft({ ...t.draft, nombre: t.draft.nombre || t.titulo, activa: true });
      // Una que corre una vez y su hora ya pasó: el día queda por elegir.
      if (t.falta.includes("dia") && draft.cuando.tipo === "una_vez") draft.cuando = { ...draft.cuando, dia: "" };
      // La carpeta de Drive o la hoja que pide va vacía en el borrador: el editor la marca como pendiente.
      edit({ id: null, draft, desde: { id: t.id, titulo: t.titulo, falta: t.falta.length > 0, faltan: t.falta } });
    },
    onDuplicate: (t) => edit({ id: null, draft: toDraft({ ...t.draft, nombre: `${t.titulo} (copia)` }), plantilla: { texto: t.texto, icono: t.icono } }),
    onEdit: (t) => edit({ id: t.id, draft: toDraft({ ...t.draft, nombre: t.titulo }), plantilla: { texto: t.texto, icono: t.icono } }),
    onShare: (t, compartir) =>
      void attempt(t.id, async () => {
        await api.shareTemplate(t.id, compartir);
        toast("ok", compartir ? "Tu equipo ya la ve y la puede usar." : "Dejaste de compartirla.");
        await loadTemplates();
      }),
    onDelete: async (t) => {
      if (!(await confirm({ title: "Borrar la plantilla", message: `«${t.titulo}» se borra${t.compartida ? " y tu equipo deja de verla" : ""}. Las automatizaciones creadas con ella se quedan.`, confirmLabel: "Borrar", tone: "danger" }))) return;
      await attempt(t.id, async () => {
        await api.deleteTemplate(t.id);
        await loadTemplates();
      });
    },
  };
  const team = (people.view?.hilos ?? []).map((t) => t.persona).filter((p) => p.miEquipo);
  const nameOf = (id: string) => list.find((a) => a.id === id)?.nombre ?? "Automatización";

  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Automatizaciones">
      <div className={`sheet auto-sheet ${editing ? "auto-sheet--canvas" : ""}`}>
        <header className="sheet__head">
          <div>
            <h2 tabIndex={-1} data-autofocus>
              {editing ? (editing.plantilla ? (editing.id ? "Editar plantilla" : "Nueva plantilla") : editing.id ? "Editar automatización" : "Nueva automatización") : "Automatizaciones"}
            </h2>
            <p className="sheet__sub">
              <Icon name="bolt" size={13} /> {editing ? "Arma el flujo en el lienzo: el disparador, los pasos y las condiciones Sí o No." : "Linky lo hace a la hora que digas y te avisa."}
            </p>
          </div>
          <div className="sheet__actions">
            {editing && <IconButton icon="chevronLeft" label="Volver a la lista" side="bottom" onClick={() => edit(null)} />}
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="sheet__body">
          {editing ? (
            <AutomationEditor
              key={editing.id ?? editing.desde?.id ?? "nueva"}
              draft={editing.draft}
              onDraft={(draft) => setEditing({ ...editing, draft })}
              picked={editing.vistas}
              editing={editing.id !== null}
              automationId={editing.id && !editing.plantilla ? editing.id : undefined}
              startRun={editing.run}
              onDecide={async (runId, decision) => {
                const r = await api.decideRun(runId, decision);
                setWaiting((x) => x.filter((y) => y.id !== runId));
                await refresh();
                if (r.estado === "fallida") toast("error", r.detalle[0] ?? "No se pudo aplicar.");
                return r;
              }}
              session={session}
              team={team}
              ai={view?.ia ?? session.ai.configured}
              saving={saving}
              serverError={saveError}
              onSave={(d) => void save(d)}
              onCancel={() => edit(null)}
              template={editing.plantilla ? { texto: editing.plantilla.texto, onTexto: (texto) => setEditing({ ...editing, plantilla: { ...editing.plantilla!, texto } }) } : undefined}
              from={editing.desde}
            />
          ) : (
            <>
              {list.length > 0 && <NotifyOffer notices={notices} why="Activa los avisos del navegador para enterarte aunque estés en otra ventana." />}
              {waiting.length > 0 && (
                <section className="auto-waiting" aria-label="Esperan tu permiso">
                  <h3 className="work-h3">Esperan tu permiso</h3>
                  {waiting.map((r) => (
                    <Waiting key={r.id} run={r} name={nameOf(r.automatizacion)} busy={busy === r.id} onDecide={(d) => void decide(r, d)} onOpenChat={onOpenChat} />
                  ))}
                </section>
              )}
              <div className="auto-new">
                <Button variant="primary" icon="plus" onClick={() => edit({ id: null, draft: toDraft(null) })}>
                  Nueva automatización
                </Button>
              </div>
              {view?.ia && (
                <form
                  className="auto-wish"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (wish.trim()) onAsk(`Crea una automatización: ${wish.trim()}`);
                  }}
                >
                  <TextArea rows={2} maxLength={2000} value={wish} onChange={(e) => setWish(e.target.value)} aria-label="Describe la automatización" placeholder="O descríbela: cada viernes a las 5, entrega mis Tasks en curso que vencen hoy y pon 2 en mi pestaña" />
                  <Button size="sm" type="submit" icon="chat" disabled={!wish.trim()}>
                    Que Linky la cree
                  </Button>
                </form>
              )}
              {!view ? (
                error ? (
                  <EmptyState compact size={44} title="No se pudieron leer" text={error} action={<Button onClick={() => void refresh()}>Intentar de nuevo</Button>} />
                ) : (
                  <div className="center pad">
                    <Spinner size={20} />
                  </div>
                )
              ) : (
                list.length > 0 && (
                  <section className="auto-list" aria-label="Tus automatizaciones">
                    <h3 className="work-h3">Las tuyas</h3>
                    {list.map((a) => (
                      <Row
                        key={a.id}
                        a={a}
                        focused={a.id === focusId || a.id === made}
                        running={busy === a.id || a.ultima?.estado === "corriendo"}
                        actions={{
                          onEdit: () => edit({ id: a.id, draft: clean(a), vistas: a.vistas }),
                          onCopy: () => edit({ id: null, draft: { ...clean(a), nombre: `${a.nombre} (copia)`, sinPreguntar: false }, vistas: a.vistas }),
                          onTemplate: () =>
                            void attempt(a.id, async () => {
                              const t = await api.templateFrom(a.id);
                              toast("ok", `Guardada como plantilla «${t.titulo}».`);
                              await loadTemplates();
                            }),
                          onRun: () => void run(a),
                          onToggle: (v) =>
                            void attempt(a.id, async () => {
                              await api.toggleAutomation(a.id, v);
                              if (v && a.falta) await offerSetup(a);
                            }),
                          onSetup,
                          onDelete: () => void remove(a),
                          onOpenChat,
                          onCanvas: (r) => edit({ id: a.id, draft: clean(a), vistas: a.vistas, run: r }),
                        }}
                      />
                    ))}
                  </section>
                )
              )}
              {templates && <TemplateList view={templates} busy={busy} actions={templateActions} />}
            </>
          )}
        </div>
      </div>
    </Overlay>
  );
}
