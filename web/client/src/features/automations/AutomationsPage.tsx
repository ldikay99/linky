/**
 * Automatizaciones, como páginas propias (sin nada encima): la lista (lo que espera permiso, las que hay con su estado y
 * las plantillas), el editor de cada una en su dirección (pestañas Editor y Corridas) y «Qué puede cada rol». Todo se dice
 * en palabras. Los cambios en Azure siguen el modo de permiso de la persona, salvo los que autorizó de antemano.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionInfo } from "../../../../shared/protocol";
import type { Automation, AutomationDraft, AutomationProblem, AutomationRun, AutomationTemplate, TemplatesView } from "../../../../shared/work";
import { api } from "../../api";
import { AUTO, cameFromApp, navigate, type Route } from "../../state/route";
import { useLive } from "../../state/useLive";
import { EmptyState } from "../../ui/brand";
import { Menu, type MenuItem } from "../../ui/floating";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Spinner, TextArea, useConfirm, useToast } from "../../ui/primitives";
import type { People } from "../messages/usePeople";
import { NotifyOffer, ago } from "../notices/Notices";
import type { Notices } from "../notices/useNotices";
import { ROLE_SUMMARY, ROLE_TABLE } from "./access";
import { AutomationEditor } from "./AutomationEditor";
import { toDraft, type Draft } from "./form";
import { RunDetail } from "./RunDetail";
import { TemplateList, type TemplateActions } from "./TemplateList";
import type { Automations } from "./useAutomations";
import { RUN_LABEL, flowWords, nextWords } from "./words";

const clean = (a: Automation): Draft => toDraft({ nombre: a.nombre, cuando: a.cuando, si: a.si, pasos: a.pasos, grafo: a.grafo, activa: a.activa, sinPreguntar: a.sinPreguntar, desde: a.desde, hasta: a.hasta });
/** ¿Se corre a mano? Las de un disparador de Azure o de solicitudes corren solas, salvo mantener el plan. */
export const manual = (a: Pick<Automation, "cuando" | "pasos">) => (["cambio", "nueva", "regla", "chat", "solicitud"].includes(a.cuando.tipo) ? a.pasos.every((p) => p.tipo === "plan") : true);
const ATTENTIVE: Partial<Record<Automation["cuando"]["tipo"], string>> = { solicitud: "Atenta a las solicitudes", cambio: "Atenta a los cambios de estado", nueva: "Atenta a lo nuevo", regla: "Atenta a las reglas del área", chat: "Atenta a Google Chat" };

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

type RowActions = { onEdit: () => void; onCopy: () => void; onTemplate: () => void; onRun: () => void; onToggle: (v: boolean) => void; onDelete: () => void; onOpenChat: (id: string) => void; onCanvas: (r: AutomationRun) => void; onFix?: (arreglo: AutomationProblem["arreglo"]) => void };

/** El botón que arregla cada cosa que le impide correr. */
const FIX_LABEL: Record<AutomationProblem["arreglo"], string> = { azure: "Completar ahora", google: "Conectar Google", hoja: "Vincular la hoja", chat: "Conectar Google Chat", ia: "Pedírsela al admin", editar: "Corregir en el editor" };
/** Lo que le impide correr: lo que dice el servidor o, si no lo trae, lo que falta de Azure. */
const problemsOf = (a: Automation): AutomationProblem[] => a.problemas ?? (a.falta ? [{ texto: a.falta, arreglo: "azure" }] : []);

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
    { id: "edit", label: "Abrir en el editor", icon: "pencil", onSelect: actions.onEdit },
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
      {problemsOf(a).map((p, i) => (
        <p key={i} className="hours-note hours-note--warn auto__missing">
          <Icon name="alert" size={14} />
          <span>No puede correr todavía. {p.texto}</span>
          {(p.arreglo === "editar" || actions.onFix) && (
            <Button size="sm" variant="secondary" onClick={() => (p.arreglo === "editar" ? actions.onEdit() : actions.onFix?.(p.arreglo))}>
              {FIX_LABEL[p.arreglo]}
            </Button>
          )}
        </p>
      ))}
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

/** «Qué puede cada rol»: una página normal, con el rol de quien la mira marcado. */
function RolesPage({ role, onBack, onToggleSidebar }: { role: SessionInfo["user"]["role"]; onBack: () => void; onToggleSidebar: () => void }) {
  const r = ROLE_SUMMARY[role];
  return (
    <main className="page" aria-label="Qué puede cada rol">
      <header className="page__head">
        <IconButton icon="sidebar" label="Abrir barra lateral" side="bottom" onClick={onToggleSidebar} className="chat__toggle" />
        <button type="button" className="crumb" onClick={onBack}>
          <Icon name="chevronLeft" size={14} /> Volver
        </button>
        <h1 className="page__title">Qué puede automatizar cada rol</h1>
      </header>
      <div className="page__scroll">
        <div className="page__body role-page">
          <p className="role-page__me">
            <span className="tag role-tag">Tu rol: {r.rol}</span> {r.texto}
          </p>
          <div className="role-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Qué</th>
                  <th scope="col" className={role === "usuario" ? "is-me" : ""}>Usuario</th>
                  <th scope="col" className={role === "lider" ? "is-me" : ""}>Líder</th>
                  <th scope="col" className={role === "admin" || role === "owner" ? "is-me" : ""}>Admin y dueño</th>
                </tr>
              </thead>
              <tbody>
                {ROLE_TABLE.map((row) => (
                  <tr key={row.que}>
                    <th scope="row">{row.que}</th>
                    {[row.usuario, row.lider, row.admin].map((v, i) => (
                      <td key={i} className={/^No\b/.test(v) ? "is-no" : "is-yes"}>
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Lo que tu rol no permite sale en la paleta del editor con candado y su motivo. Linky lo vuelve a revisar al guardar.</p>
        </div>
      </div>
    </main>
  );
}

/**
 * Lo que se edita: una automatización o, con `plantilla`, una plantilla propia (su descripción e ícono aparte). `key`: la
 * página a la que pertenece (el id, «nueva» o «plantilla:…»); `saved`: lo guardado, para saber si hay cambios. `desde`: la
 * plantilla que se está usando (al guardar, la automatización queda ligada a ella).
 */
type Editing = { key: string; id: string | null; draft: Draft; saved: string; plantilla?: { texto: string; icono: AutomationTemplate["icono"] }; desde?: { id: string; titulo: string; falta: boolean; faltan?: AutomationTemplate["falta"] }; vistas?: Automation["vistas"] };
type Page = Exclude<Route, { page: "chat" }>;

const keyOf = (r: Page): string | null => (r.page === "editor" ? (r.id ?? "nueva") : r.page === "plantilla" ? `plantilla:${r.id ?? "nueva"}` : null);
const fromAutomation = (a: Automation): Editing => {
  const draft = clean(a);
  return { key: a.id, id: a.id, draft, saved: JSON.stringify(draft), vistas: a.vistas };
};
/** Una nueva con lo que ya trae (vacía, de una plantilla, una copia o lo que llega de Azure): «sin guardar» es lo que cambie desde ahí. */
const fresh = (draft: Draft, extra: Partial<Editing> = {}): Editing => ({ key: "nueva", id: null, draft, saved: JSON.stringify(draft), ...extra });
const blank = (): Editing => fresh(toDraft(null));
/** Usar una plantilla: el editor lleno con ella (lo que falte se marca ahí). */
const fromTemplate = (t: AutomationTemplate): Editing => {
  const draft = toDraft({ ...t.draft, nombre: t.draft.nombre || t.titulo, activa: true });
  // Una que corre una vez y su hora ya pasó: el día queda por elegir.
  if (t.falta.includes("dia") && draft.cuando.tipo === "una_vez") draft.cuando = { ...draft.cuando, dia: "" };
  return fresh(draft, { desde: { id: t.id, titulo: t.titulo, falta: t.falta.length > 0, faltan: t.falta } });
};

export function AutomationsPage({
  route,
  session,
  automations,
  people,
  notices,
  onAsk,
  onOpenChat,
  initial = null,
  onSetup,
  onToggleSidebar,
}: {
  route: Page;
  session: SessionInfo;
  automations: Automations;
  people: People;
  notices: Notices;
  onAsk: (text: string) => void;
  onOpenChat: (id: string) => void;
  /** Un borrador que llega de otra parte (Azure, Mensajes): se abre en «nueva». `n` cambia con cada uno. */
  initial?: { draft: Partial<AutomationDraft>; n: number } | null;
  /** Abre donde se arregla lo que le impide correr: la configuración inicial de Azure, Conectores o la IA. */
  onSetup?: (arreglo: AutomationProblem["arreglo"]) => void;
  onToggleSidebar: () => void;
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
  const key = keyOf(route);

  useEffect(() => {
    void refresh();
    void loadTemplates();
  }, [refresh, loadTemplates]);
  useEffect(() => {
    if (route.page !== "lista") return;
    setEditing(null);
    setSaveError(null);
  }, [route.page]);

  // La dirección dice qué se edita: se arma en cuanto está lo que hace falta (la lista o las plantillas).
  useEffect(() => {
    if (!key || editing?.key === key) return;
    setSaveError(null);
    if (route.page === "editor" && !route.id) {
      if (!route.plantilla) return setEditing(blank());
      if (!templates) return;
      const t = templates.plantillas.find((x) => x.id === route.plantilla && !x.bloqueo);
      return setEditing(t ? fromTemplate(t) : blank());
    }
    if (route.page === "editor" && route.id) {
      if (!view) return;
      const a = view.automatizaciones.find((x) => x.id === route.id);
      if (a) return setEditing(fromAutomation(a));
      toast("error", "Esa automatización ya no existe.");
      return navigate(AUTO, { replace: true });
    }
    if (route.page === "plantilla") {
      if (!route.id) return setEditing(fresh(toDraft(null), { key, plantilla: { texto: "", icono: "bolt" } }));
      if (!templates) return;
      const t = templates.plantillas.find((x) => x.id === route.id && x.origen === "mia");
      if (!t) return navigate(AUTO, { replace: true });
      const draft = toDraft({ ...t.draft, nombre: t.titulo });
      setEditing({ key, id: t.id, draft, saved: JSON.stringify(draft), plantilla: { texto: t.texto, icono: t.icono } });
    }
  }, [key, editing?.key, route, view, templates, toast]);
  // Un borrador que llega de otra parte (después del de la dirección, para que gane).
  const initialN = initial?.n;
  useEffect(() => {
    if (!initial) return;
    setEditing(fresh(toDraft(initial.draft)));
    // Solo cuando llega uno nuevo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialN]);

  // Lo que espera permiso, de todas las que tienen algo pendiente.
  const pending = list.filter((a) => a.esperan > 0).map((a) => a.id).join(",");
  const loadWaiting = useCallback(async () => {
    const runs = await Promise.all(pending.split(",").filter(Boolean).map((id) => api.automationRuns(id).catch(() => [])));
    setWaiting(runs.flat().filter((r) => r.estado === "espera").sort((a, b) => b.creada - a.creada));
  }, [pending]);
  useEffect(() => {
    void loadWaiting();
  }, [loadWaiting]);
  useLive((e) => {
    if (e.tipo === "cambio" && e.de === "automatizaciones") void Promise.all([loadWaiting(), loadTemplates()]);
  });

  const attempt = async (k: string, fn: () => Promise<unknown>) => {
    setBusy(k);
    try {
      await fn();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  /** Abre el editor con algo ya armado (sin pasar por la dirección de una guardada). */
  const open = (e: Editing, to: Route) => {
    setSaveError(null);
    setEditing(e);
    navigate(to);
  };

  const save = async (d: AutomationDraft) => {
    if (!editing) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (editing.plantilla) {
        const body = { titulo: d.nombre, texto: editing.plantilla.texto.trim(), icono: editing.plantilla.icono, draft: d };
        await (editing.id ? api.updateTemplate(editing.id, body) : api.createTemplate(body));
        toast("ok", "Plantilla guardada.");
        await loadTemplates();
        navigate(AUTO);
        return;
      }
      const a = editing.id ? await api.updateAutomation(editing.id, d) : editing.desde ? await api.useTemplate(editing.desde.id, { draft: d }) : await api.createAutomation(d);
      if (editing.desde) {
        setMade(a.id);
        void loadTemplates();
      }
      // Se queda en el editor, ya con su dirección (como n8n).
      setEditing(fromAutomation(a));
      if (!editing.id) navigate({ page: "editor", id: a.id, tab: "editor" }, { replace: true });
      await refresh();
      if (problemsOf(a).length) await offerSetup(a);
      else toast("ok", a.proxima ? `Guardada. Corre ${nextWords(a.proxima)}.` : "Guardada.");
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** Guardada o activada con algo que le impide correr: se dice y se ofrece arreglarlo ya, con un clic. */
  const offerSetup = async (a: Automation) => {
    const [first, ...rest] = problemsOf(a);
    if (!first) return;
    const message = `«${a.nombre}» quedó guardada, pero no puede correr todavía. ${first.texto}${rest.length ? ` Y ${rest.length === 1 ? "una cosa más" : `${rest.length} cosas más`}: míralas en la lista.` : ""}`;
    if (first.arreglo !== "editar" && !onSetup) return toast("error", message);
    if (await confirm({ title: "Falta algo para que corra", message, confirmLabel: FIX_LABEL[first.arreglo] })) {
      if (first.arreglo === "editar") navigate({ page: "editor", id: a.id, tab: "editor" });
      else onSetup?.(first.arreglo);
    }
  };

  const decide = (r: AutomationRun, decision: "aplicar" | "descartar") =>
    attempt(r.id, async () => {
      const done = await api.decideRun(r.id, decision);
      setWaiting((w) => w.filter((x) => x.id !== r.id));
      if (done.estado === "fallida") toast("error", done.detalle[0] ?? "No se pudo aplicar.");
      else if (decision === "aplicar") toast("ok", "Listo, quedó aplicado.");
    });

  const runNow = async (a: Pick<Automation, "id" | "pasos">): Promise<AutomationRun | null> => {
    let out: AutomationRun | null = null;
    await attempt(a.id, async () => {
      const r = (out = await api.runAutomation(a.id));
      // Un recordatorio sale como aviso y lo que espera permiso aparece arriba: solo se dice lo demás.
      if (a.pasos.every((p) => p.tipo === "recordar") || r.estado === "espera") return;
      const said = r.detalle[0] ? `: ${r.detalle[0]}` : "";
      toast(r.estado === "fallida" ? "error" : "ok", r.estado === "corriendo" ? "En marcha: te avisa al terminar." : `${RUN_LABEL[r.estado]}${said.length > 120 ? `${said.slice(0, 120)}…` : said}`);
    });
    return out;
  };

  const remove = async (a: Automation) => {
    if (!(await confirm({ title: "Borrar la automatización", message: `«${a.nombre}» deja de correr y se borra su historial. Lo que ya cambió en Azure se queda como está.`, confirmLabel: "Borrar", tone: "danger" }))) return;
    await attempt(a.id, () => api.deleteAutomation(a.id));
  };

  const toggle = (a: Automation, v: boolean) =>
    attempt(a.id, async () => {
      await api.toggleAutomation(a.id, v);
      if (v && problemsOf(a).length) await offerSetup(a);
    });

  // Plantillas: usar abre el editor lleno con la plantilla; duplicar y editar abren el de la plantilla.
  const templateActions: TemplateActions = {
    onUse: (t) => open(fromTemplate(t), { page: "editor", id: null, plantilla: t.id, tab: "editor" }),
    onDuplicate: (t) => open(fresh(toDraft({ ...t.draft, nombre: `${t.titulo} (copia)` }), { key: "plantilla:nueva", plantilla: { texto: t.texto, icono: t.icono } }), { page: "plantilla", id: null }),
    onEdit: (t) => navigate({ page: "plantilla", id: t.id }),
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
  const everyone = (people.view?.hilos ?? []).map((t) => t.persona);
  const team = everyone.filter((p) => p.miEquipo && !p.porConfirmar);
  const nameOf = (id: string) => list.find((a) => a.id === id)?.nombre ?? "Automatización";
  const back = (to: Route = { page: "lista" }) => (cameFromApp() ? window.history.back() : navigate(to));

  if (route.page === "roles") return <RolesPage role={session.user.role} onBack={() => back()} onToggleSidebar={onToggleSidebar} />;

  if (key) {
    if (!editing || editing.key !== key)
      return (
        <main className="page flow-page" aria-label="Editor de automatización">
          <div className="center pad">{error ? <EmptyState compact size={44} title="No se pudieron leer" text={error} action={<Button onClick={() => void refresh()}>Intentar de nuevo</Button>} /> : <Spinner size={20} />}</div>
        </main>
      );
    const saved = editing.id && !editing.plantilla ? list.find((a) => a.id === editing.id) : undefined;
    const dirty = JSON.stringify(editing.draft) !== editing.saved;
    const tab = route.page === "editor" ? route.tab : "editor";
    return (
      <AutomationEditor
        key={editing.key}
        draft={editing.draft}
        onDraft={(draft) => setEditing((e) => (e ? { ...e, draft } : e))}
        dirty={dirty}
        picked={editing.vistas}
        editing={editing.id !== null}
        automationId={saved?.id}
        lastRun={saved?.ultima ? `${saved.ultima.id}:${saved.ultima.estado}` : ""}
        tab={tab}
        runId={route.page === "editor" ? route.corrida : undefined}
        onTab={(t, corrida) => saved && navigate({ page: "editor", id: saved.id, tab: t, ...(corrida ? { corrida } : {}) }, { replace: t === "corridas" && tab === "corridas" })}
        onRunNow={saved && manual(saved) ? () => runNow(saved) : undefined}
        running={Boolean(saved && (busy === saved.id || saved.ultima?.estado === "corriendo"))}
        onActive={(v) => {
          // Una guardada cambia en seguida (lo guardado también); una nueva, al guardarla.
          setEditing((e) => (e ? { ...e, draft: { ...e.draft, activa: v }, saved: saved ? JSON.stringify({ ...JSON.parse(e.saved), activa: v }) : e.saved } : e));
          if (saved) void toggle(saved, v);
        }}
        onDecide={async (runId, decision) => {
          const r = await api.decideRun(runId, decision);
          setWaiting((x) => x.filter((y) => y.id !== runId));
          await refresh();
          if (r.estado === "fallida") toast("error", r.detalle[0] ?? "No se pudo aplicar.");
          return r;
        }}
        onOpenChat={onOpenChat}
        onRoles={() => navigate({ page: "roles" })}
        onBack={async () => {
          if (dirty && !(await confirm({ title: "Salir sin guardar", message: `Los cambios de «${editing.draft.nombre.trim() || "esta automatización"}» no se guardaron.`, confirmLabel: "Salir sin guardar", tone: "danger" }))) return;
          navigate(AUTO);
        }}
        onToggleSidebar={onToggleSidebar}
        session={session}
        team={team}
        everyone={everyone}
        ai={view?.ia ?? session.ai.configured}
        saving={saving}
        serverError={saveError}
        onSave={(d) => void save(d)}
        template={editing.plantilla ? { texto: editing.plantilla.texto, onTexto: (texto) => setEditing((e) => (e?.plantilla ? { ...e, plantilla: { ...e.plantilla, texto } } : e)) } : undefined}
        from={editing.desde}
      />
    );
  }

  const focusId = route.page === "lista" ? route.ver : undefined;
  return (
    <main className="page auto-page" aria-label="Automatizaciones">
      <header className="page__head">
        <IconButton icon="sidebar" label="Abrir barra lateral" side="bottom" onClick={onToggleSidebar} className="chat__toggle" />
        <h1 className="page__title">
          <Icon name="bolt" size={15} /> Automatizaciones
        </h1>
        <span className="muted small page__sub">Linky lo hace cuando digas y te avisa.</span>
        <Button size="sm" variant="primary" icon="plus" onClick={() => open(blank(), { page: "editor", id: null, tab: "editor" })}>
          Nueva automatización
        </Button>
      </header>
      <div className="page__scroll">
        <div className="page__body">
          {list.length > 0 && <NotifyOffer notices={notices} why="Activa los avisos del navegador para enterarte aunque estés en otra ventana." />}
          {waiting.length > 0 && (
            <section className="auto-waiting" aria-label="Esperan tu permiso">
              <h3 className="work-h3">Esperan tu permiso</h3>
              {waiting.map((r) => (
                <Waiting key={r.id} run={r} name={nameOf(r.automatizacion)} busy={busy === r.id} onDecide={(d) => void decide(r, d)} onOpenChat={onOpenChat} />
              ))}
            </section>
          )}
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
                      onEdit: () => navigate({ page: "editor", id: a.id, tab: "editor" }),
                      onCopy: () => open(fresh({ ...clean(a), nombre: `${a.nombre} (copia)`, sinPreguntar: false }, { vistas: a.vistas }), { page: "editor", id: null, tab: "editor" }),
                      onTemplate: () =>
                        void attempt(a.id, async () => {
                          const t = await api.templateFrom(a.id);
                          toast("ok", `Guardada como plantilla «${t.titulo}».`);
                          await loadTemplates();
                        }),
                      onRun: () => void runNow(a),
                      onToggle: (v) => void toggle(a, v),
                      onFix: onSetup,
                      onDelete: () => void remove(a),
                      onOpenChat,
                      onCanvas: (r) => navigate({ page: "editor", id: a.id, tab: "corridas", corrida: r.id }),
                    }}
                  />
                ))}
              </section>
            )
          )}
          {templates && <TemplateList view={templates} busy={busy} actions={templateActions} />}
        </div>
      </div>
    </main>
  );
}
