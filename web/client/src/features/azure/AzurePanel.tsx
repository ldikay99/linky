/**
 * Azure: el sprint con sus HU y Tasks, y todo lo que se puede hacer con ellas sin salir de Linky. Cada quien ve lo suyo;
 * un líder, también lo de su equipo, y un admin, todo. Todo cambio pasa por una vista previa que la persona aprueba.
 * Lo que su rol no hace (crear HU, cerrar, sprints) se lo pide a su líder en la pestaña Solicitudes.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AzureApplied, AzureBoard, AzureProposal, AzureRow, LeaderRequest, LeaderRequests, SessionInfo } from "../../../../shared/protocol";
import { asksLeader, roleCan } from "../../../../shared/roles";
import { LIMITS } from "../../../../shared/limits";
import { api } from "../../api";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, Overlay, Select, Spinner, TextArea, useToast } from "../../ui/primitives";

type Action = { accion: string } & Record<string, unknown>;
type Form = "hu" | "task" | "sprint" | "editar" | "mover" | "asignar" | "clonar" | "pedir";
type Can = ReturnType<typeof roleCan>;

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const short = (d?: string) => (d ? `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : "");
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const isTask = (r: AzureRow) => /task|tarea/i.test(r.tipo);
const PHASE: Record<AzureRow["fase"], string> = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado", removido: "Removido" };
const STATES = [
  { value: "planeado", label: "Planeado" },
  { value: "en_curso", label: "En curso" },
  { value: "entregado", label: "Entregado" },
];

// ---------- propuesta: lo que se va a escribir

function Proposal({ proposal, busy, onApply, onClose }: { proposal: AzureProposal; busy: boolean; onApply: () => void; onClose: () => void }) {
  const blocked = proposal.bloqueos.length > 0;
  const n = proposal.cambios.length;
  return (
    <div className="az-form">
      <h3>{blocked ? "Falta algo para poder hacerlo" : n ? `Así quedaría en Azure (${n} cambio${n === 1 ? "" : "s"})` : "No hay nada que cambiar"}</h3>
      {proposal.bloqueos.map((b) => (
        <p key={b} className="hours-note hours-note--warn">
          <Icon name="alert" size={14} /> {b}
        </p>
      ))}
      {proposal.avisos.map((b) => (
        <p key={b} className="hours-note">
          <Icon name="info" size={14} /> {b}
        </p>
      ))}
      {!blocked && n > 0 && (
        <ul className="az-changes">
          {proposal.cambios.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      )}
      <div className="az-form__actions">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {blocked || !n ? "Volver" : "Cancelar"}
        </Button>
        {!blocked && n > 0 && (
          <Button variant="primary" loading={busy} onClick={onApply} data-autofocus>
            Aplicar en Azure
          </Button>
        )}
      </div>
    </div>
  );
}

function Result({ result, onClose }: { result: AzureApplied; onClose: () => void }) {
  const bad = result.resultados.filter((r) => !r.ok).length;
  return (
    <div className="az-form">
      <h3>{bad ? `${result.resultados.length - bad} de ${result.resultados.length} cambios quedaron en Azure` : "Listo, quedó en Azure"}</h3>
      <ul className="az-changes">
        {result.resultados.map((r, i) => (
          <li key={i} className={r.ok ? "is-ok" : "is-bad"}>
            <Icon name={r.ok ? "check" : "alert"} size={14} />
            <span>
              {r.url && r.id ? (
                <a href={r.url} target="_blank" rel="noreferrer noopener">
                  #{r.id}
                </a>
              ) : null}{" "}
              {r.detalle}
            </span>
          </li>
        ))}
      </ul>
      <div className="az-form__actions">
        <Button variant="primary" onClick={onClose} data-autofocus>
          Cerrar
        </Button>
      </div>
    </div>
  );
}

// ---------- formularios

type FormProps = { board: AzureBoard; picked: AzureRow[]; can: Can; session: SessionInfo; busy: boolean; onSubmit: (a: Action[]) => void; onClose: () => void };

const TITLES: Record<Exclude<Form, "pedir">, string> = { hu: "Nueva HU", task: "Nueva Task", sprint: "Sprint", editar: "Editar", mover: "Mover de sprint", asignar: "Asignar", clonar: "Clonar" };

function ActionForm({ kind, board, picked, can, busy, onSubmit, onClose }: FormProps & { kind: Exclude<Form, "pedir"> }) {
  const one = picked.length === 1 ? picked[0] : undefined;
  const editing = kind === "editar" ? one : undefined;
  const pickedHu = picked.find((p) => !isTask(p));
  const next = board.sprints.find((s) => board.sprint && s.inicio > board.sprint.start)?.nombre;
  const [v, setV] = useState<Record<string, string>>({
    titulo: editing?.titulo ?? "",
    sprint: kind === "hu" ? (board.sprint?.name ?? "") : kind === "mover" || kind === "clonar" ? (next ?? board.sprint?.name ?? "") : "",
    hu: String(pickedHu?.id ?? board.hus[0]?.id ?? ""),
    dia: editing?.entrega ?? "",
    estimado: editing?.estimado !== undefined ? String(editing.estimado) : "",
    hechas: editing?.hechas !== undefined ? String(editing.hechas) : "",
    modo: "crear",
    con_tasks: "si",
  });
  const set = (k: string) => (value: string) => setV((x) => ({ ...x, [k]: value }));
  const input = (k: string, label: string, extra: Record<string, unknown> = {}, hint?: string) => (
    <Field label={label} hint={hint}>{(id) => <Input id={id} value={v[k] ?? ""} onChange={(e) => set(k)(e.target.value)} {...extra} />}</Field>
  );
  const sprintField = (label: string) => (
    <Field label={label}>
      {(id) => <Select id={id} value={v.sprint} onChange={set("sprint")} options={board.sprints.map((s) => ({ value: s.nombre, label: `${s.nombre}${s.actual ? " (actual)" : ""} · ${short(s.inicio)} a ${short(s.fin)}` }))} />}
    </Field>
  );
  const personField = (label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <>
          <Input id={id} value={v.persona ?? ""} onChange={(e) => set("persona")(e.target.value)} placeholder="Correo, o elige de la lista" list="az-personas" />
          <datalist id="az-personas">{board.personas.filter((p) => p.correo).map((p) => <option key={p.correo} value={p.correo}>{p.nombre}</option>)}</datalist>
        </>
      )}
    </Field>
  );
  const tasksField = (label: string) => (
    <Field label={label}>{(id) => <Select id={id} value={v.con_tasks} onChange={set("con_tasks")} options={[{ value: "si", label: "Sí" }, { value: "no", label: "No, solo la HU" }]} />}</Field>
  );
  const description = (hint?: string) => <Field label="Descripción" hint={hint}>{(id) => <TextArea id={id} rows={4} value={v.descripcion ?? ""} onChange={(e) => set("descripcion")(e.target.value)} />}</Field>;

  const ids = picked.map((p) => p.id);
  const n = (k: string) => (v[k]?.trim() ? Number(v[k].replace(",", ".")) : undefined);
  const t = (k: string) => v[k]?.trim() || undefined;
  const build = (): Action[] => {
    if (kind === "hu") return [{ accion: "crear_hu", titulo: t("titulo"), descripcion: t("descripcion"), persona: t("persona"), sprint: t("sprint") }];
    if (kind === "task") return [{ accion: "crear_task", hu: Number(v.hu), titulo: t("titulo"), descripcion: t("descripcion"), persona: can.teamWrites ? t("persona") : undefined, dia: t("dia"), estimado: n("estimado") }];
    if (kind === "mover") return [{ accion: "cambiar", ids, sprint: t("sprint"), con_tasks: v.con_tasks === "si" }];
    if (kind === "asignar") return [{ accion: "cambiar", ids, persona: t("persona") ?? "yo" }];
    if (kind === "clonar") return [{ accion: "clonar", ids, sprint: t("sprint"), titulo: one ? t("titulo") : undefined, persona: t("persona"), con_tasks: v.con_tasks === "si" }];
    if (kind === "sprint") {
      if (v.modo === "pendientes") return [{ accion: "mover_pendientes", desde: board.sprint?.name, hacia: t("sprint") }];
      if (v.modo === "borrar") return [{ accion: "borrar_sprint", sprint: t("sprint") }];
      const what = { nombre: t("nombre"), inicio: t("inicio"), fin: t("fin") };
      return [v.modo === "crear" ? { accion: "crear_sprint", ...what } : { accion: "cambiar_sprint", sprint: t("sprint"), ...what }];
    }
    const was = editing!;
    return [
      {
        accion: "cambiar",
        ids,
        titulo: t("titulo") !== was.titulo ? t("titulo") : undefined,
        descripcion: t("descripcion"),
        comentario: t("comentario"),
        ...(isTask(was) ? { dia: t("dia") !== was.entrega ? t("dia") : undefined, estimado: n("estimado") !== was.estimado ? n("estimado") : undefined, hechas: n("hechas") !== was.hechas ? n("hechas") : undefined } : {}),
      },
    ];
  };
  // Sin claves vacías: el núcleo toma cada una como un cambio pedido.
  const submit = () => onSubmit(build().map((a) => Object.fromEntries(Object.entries(a).filter(([, x]) => x !== undefined)) as Action));
  const modes = [
    { value: "crear", label: "Crear uno" },
    { value: "cambiar", label: "Cambiar nombre o fechas" },
    { value: "pendientes", label: `Pasar lo pendiente de ${board.sprint?.name ?? "este sprint"} a otro` },
    { value: "borrar", label: "Borrar uno vacío" },
  ];

  return (
    <form
      className="az-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3>
        {TITLES[kind]}
        {picked.length > 0 && !["hu", "task", "sprint"].includes(kind) && <span className="muted small"> {one ? `#${one.id} ${one.titulo}` : `${picked.length} items`}</span>}
      </h3>
      {kind === "task" && (
        <Field label="HU">{(id) => <Select id={id} value={v.hu} onChange={set("hu")} options={board.hus.filter((h) => h.fase !== "cerrado").map((h) => ({ value: String(h.id), label: `#${h.id} ${h.titulo}` }))} />}</Field>
      )}
      {(kind === "hu" || kind === "task" || kind === "editar") && input("titulo", "Título", { required: true, maxLength: 255 })}
      {(kind === "hu" || kind === "task") && description()}
      {kind === "editar" && description("Vacía, se queda la que tiene. Si escribes, la reemplaza.")}
      {kind === "clonar" && one && input("titulo", "Título", { maxLength: 255, placeholder: one.titulo }, "Vacío, conserva el del original.")}
      {(kind === "hu" || kind === "mover" || kind === "clonar") && sprintField("Sprint")}
      {(kind === "mover" || kind === "clonar") && pickedHu && tasksField(kind === "mover" ? "¿Mover también sus Tasks pendientes?" : "¿Clonar también sus Tasks?")}
      {kind === "asignar" && personField("Persona", "Vacío, queda asignado a ti.")}
      {(kind === "hu" || (kind === "task" && can.teamWrites)) && personField("Persona", "Vacío, queda asignada a ti.")}
      {kind === "clonar" && can.teamWrites && personField("Persona", "Vacío, conserva la del original.")}
      {(kind === "task" || (editing && isTask(editing))) && (
        <div className="az-row">
          {input("dia", "Día", { type: "date", min: board.sprint?.start, max: board.sprint?.finish })}
          {input("estimado", "Horas estimadas", { inputMode: "decimal" })}
          {editing && input("hechas", "Horas completadas", { inputMode: "decimal" })}
        </div>
      )}
      {kind === "editar" && <Field label="Comentario">{(id) => <TextArea id={id} rows={2} value={v.comentario ?? ""} onChange={(e) => set("comentario")(e.target.value)} />}</Field>}
      {kind === "sprint" && (
        <>
          <Field label="Qué hacer">{(id) => <Select id={id} value={v.modo} onChange={(m) => setV((x) => ({ ...x, modo: m, sprint: m === "cambiar" ? (board.sprint?.name ?? "") : (next ?? board.sprint?.name ?? "") }))} options={modes} />}</Field>
          {v.modo !== "crear" && sprintField(v.modo === "pendientes" ? "Pasarlo a" : "Sprint")}
          {(v.modo === "crear" || v.modo === "cambiar") && (
            <>
              {input("nombre", "Nombre", { maxLength: 80 }, v.modo === "crear" ? "Vacío, sigue la numeración del último." : "Vacío, no cambia.")}
              <div className="az-row">
                {input("inicio", "Inicio", { type: "date" })}
                {input("fin", "Fin", { type: "date" })}
              </div>
              {v.modo === "crear" && <p className="muted small">Sin fechas, empieza al terminar el último y dura lo mismo.</p>}
            </>
          )}
        </>
      )}
      <div className="az-form__actions">
        <Button variant="ghost" type="button" onClick={onClose} disabled={busy}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" loading={busy}>
          Ver cómo quedaría
        </Button>
      </div>
    </form>
  );
}

function AskForm({ lider, picked, busy, onSend, onClose }: { lider: string; picked: AzureRow[]; busy: boolean; onSend: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  return (
    <form
      className="az-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSend(text.trim());
      }}
    >
      <h3>Pedirle a {lider}</h3>
      {picked.length > 0 && <p className="muted small">Sobre {picked.map((p) => `#${p.id}`).join(", ")}</p>}
      <Field label="Qué necesitas">{(id) => <TextArea id={id} rows={4} maxLength={LIMITS.requestChars} value={text} onChange={(e) => setText(e.target.value)} placeholder="Una HU nueva, cerrar una actividad, reasignar…" />}</Field>
      <div className="az-form__actions">
        <Button variant="ghost" type="button" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" icon="send" loading={busy} disabled={!text.trim()}>
          Enviar
        </Button>
      </div>
    </form>
  );
}

// ---------- tablero

function ItemRow({ row, checked, onPick, child, dim }: { row: AzureRow; checked: boolean; onPick: () => void; child?: boolean; dim?: boolean }) {
  return (
    <div className={`az-item ${child ? "is-child" : ""} ${checked ? "is-picked" : ""} ${dim ? "is-dim" : ""}`}>
      <input type="checkbox" checked={checked} onChange={onPick} disabled={dim} aria-label={`Elegir #${row.id} ${row.titulo}`} />
      <div className="az-item__main">
        <p>
          <a href={row.url} target="_blank" rel="noreferrer noopener">
            #{row.id}
          </a>{" "}
          {row.titulo}
        </p>
        <p className="muted small">
          {[row.persona, row.entrega ? short(row.entrega) : "", row.hechas || row.estimado ? `${row.hechas ?? 0} de ${row.estimado ?? 0} h` : "", row.etiquetas.join(", ")].filter(Boolean).join(" · ")}
        </p>
      </div>
      <span className={`tag az-phase az-phase--${row.fase}`} title={row.estado}>
        {PHASE[row.fase]}
      </span>
    </div>
  );
}

function Requests({ data, busy, onSettle, onWork }: { data: LeaderRequests; busy: boolean; onSettle: (id: string, estado: "hecha" | "rechazada" | "retirada", respuesta?: string) => void; onWork: (r: LeaderRequest) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const when = (ms: number) => new Date(ms).toLocaleDateString("es", { day: "numeric", month: "short" });
  const card = (r: LeaderRequest, received: boolean): ReactNode => (
    <article key={r.id} className={`az-ask is-${r.estado}`}>
      <header>
        <strong>{r.persona}</strong>
        <span className="muted small">{when(r.creada)}</span>
        <span className="tag">{r.estado === "pendiente" ? "Pendiente" : r.estado === "hecha" ? "Hecha" : r.estado === "rechazada" ? "Rechazada" : "Retirada"}</span>
      </header>
      <p>{r.texto}</p>
      {r.items.length > 0 && <p className="muted small">Sobre {r.items.map((i) => `#${i}`).join(", ")}</p>}
      {r.respuesta && <p className="hours-note">{r.respuesta}</p>}
      {r.estado === "pendiente" && received && (
        <div className="az-ask__reply">
          <Input value={answers[r.id] ?? ""} maxLength={LIMITS.requestChars} placeholder="Respuesta (opcional)" aria-label={`Respuesta para ${r.persona}`} onChange={(e) => setAnswers((a) => ({ ...a, [r.id]: e.target.value }))} />
          <Button size="sm" icon="chat" onClick={() => onWork(r)}>
            Hacerlo en el chat
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onSettle(r.id, "rechazada", answers[r.id])}>
            Rechazar
          </Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onSettle(r.id, "hecha", answers[r.id])}>
            Marcar hecha
          </Button>
        </div>
      )}
      {r.estado === "pendiente" && !received && (
        <div className="az-ask__reply">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onSettle(r.id, "retirada")}>
            Retirar
          </Button>
        </div>
      )}
    </article>
  );
  if (!data.recibidas.length && !data.enviadas.length) return <EmptyState compact size={44} title="Sin solicitudes" text="Aquí se ve lo que tu equipo te pide y lo que tú le pides a tu líder." />;
  return (
    <>
      {data.recibidas.length > 0 && <h3 className="az-title">De tu equipo</h3>}
      {data.recibidas.map((r) => card(r, true))}
      {data.enviadas.length > 0 && <h3 className="az-title">Enviadas</h3>}
      {data.enviadas.map((r) => card(r, false))}
    </>
  );
}

export function AzurePanel({ open, onClose, session, onAsk, onPending }: { open: boolean; onClose: () => void; session: SessionInfo; onAsk: (text: string) => void; onPending: (n: number) => void }) {
  const can = roleCan(session.user.role);
  const multi = session.tenancy === "multi";
  const [tab, setTab] = useState<"sprint" | "solicitudes">("sprint");
  const [sprint, setSprint] = useState("");
  const [board, setBoard] = useState<AzureBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<LeaderRequests | null>(null);
  const [loading, setLoading] = useState(false);
  const [person, setPerson] = useState("");
  const [phase, setPhase] = useState("");
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [form, setForm] = useState<Form | null>(null);
  const [proposal, setProposal] = useState<AzureProposal | null>(null);
  const [result, setResult] = useState<AzureApplied | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setBoard(await api.azureBoard(sprint));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [sprint]);
  const loadRequests = useCallback(async () => {
    if (multi) setRequests(await api.requests().catch(() => null));
  }, [multi]);

  useEffect(() => {
    if (!open) return;
    setPicked(new Set());
    void load();
  }, [open, load]);
  // Al entrar y cada vez que se abre: la barra lateral avisa cuántas esperan.
  useEffect(() => {
    void loadRequests();
  }, [open, loadRequests]);

  const rows = useMemo(() => (board ? [...board.hus.flatMap((h) => [h as AzureRow, ...h.tasks]), ...board.sueltas] : []), [board]);
  const chosen = rows.filter((r) => picked.has(r.id));
  const filtering = Boolean(person || phase || text.trim());
  const match = (r: AzureRow) => (!person || (r.correo ?? r.persona) === person) && (!phase || r.fase === phase) && (!text.trim() || plain(`${r.id} ${r.titulo} ${r.etiquetas.join(" ")}`).includes(plain(text.trim())));
  const hus = (board?.hus ?? []).map((h) => ({ hu: h, tasks: h.tasks.filter(match), own: match(h) })).filter((x) => x.own || x.tasks.length);
  const loose = (board?.sueltas ?? []).filter(match);
  const pending = requests?.recibidas.filter((r) => r.estado === "pendiente").length ?? 0;

  useEffect(() => onPending(pending), [pending, onPending]);

  const toggle = (id: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const guard = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const propose = (acciones: Action[]) => guard(async () => setProposal(await api.azurePropose(acciones)));
  const apply = () =>
    guard(async () => {
      setResult(await api.azureApply(proposal!.snapshot));
      setForm(null);
      setPicked(new Set());
      void load();
    });
  const closeDialog = () => {
    // Desde una propuesta se vuelve al formulario con lo escrito; desde lo demás se cierra.
    if (proposal && form && !result) return setProposal(null);
    setForm(null);
    setProposal(null);
    setResult(null);
  };
  const settle = (id: string, estado: "hecha" | "rechazada" | "retirada", respuesta?: string) => guard(async () => setRequests(await api.settleRequest(id, estado, respuesta?.trim() || undefined)));
  const send = (texto: string) =>
    guard(async () => {
      const r = await api.sendRequest(texto, chosen.map((c) => c.id));
      toast("ok", `Solicitud enviada a ${r.lider}.`);
      setForm(null);
      setPicked(new Set());
      await loadRequests();
    });

  const ids = chosen.map((c) => c.id);
  const anyHu = chosen.some((c) => !isTask(c));
  const asks = asksLeader(session.user.role) && Boolean(requests?.lider);
  const dialog = form !== null || proposal !== null || result !== null;

  return (
    <Overlay open={open} onClose={onClose} kind="viewer" label="Azure">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Azure</h2>
            <p className="sheet__sub">
              <Icon name="boards" size={13} /> {can.everyone ? "HU y Tasks de todas las personas" : can.teamView ? "Tus HU y Tasks y las de tu equipo" : "Tus HU y Tasks"} en el sprint. Nada se escribe sin que veas antes cómo quedaría.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="refresh" label="Leer de nuevo" side="bottom" onClick={() => void (tab === "sprint" ? load() : loadRequests())} disabled={loading} />
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        {multi && (
          <div className="people-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "sprint"} className={tab === "sprint" ? "is-active" : ""} onClick={() => setTab("sprint")}>
              Sprint
            </button>
            <button type="button" role="tab" aria-selected={tab === "solicitudes"} className={tab === "solicitudes" ? "is-active" : ""} onClick={() => setTab("solicitudes")}>
              Solicitudes{pending > 0 ? ` (${pending})` : ""}
            </button>
          </div>
        )}
        {tab === "sprint" && (
          <div className="hours-bar az-bar">
            <Field label="Sprint">
              {(id) => <Select id={id} value={sprint || (board?.sprint?.name ?? "")} onChange={setSprint} options={(board?.sprints ?? []).map((s) => ({ value: s.nombre, label: `${s.nombre}${s.actual ? " (actual)" : ""}` }))} />}
            </Field>
            {can.teamView && (
              <Field label="Persona">
                {(id) => <Select id={id} value={person} onChange={setPerson} options={[{ value: "", label: "Todas" }, ...(board?.personas ?? []).map((p) => ({ value: p.correo ?? p.nombre, label: `${p.nombre} (${p.abiertas} por entregar)` }))]} />}
              </Field>
            )}
            <Field label="Estado">{(id) => <Select id={id} value={phase} onChange={setPhase} options={[{ value: "", label: "Todos" }, ...STATES, { value: "cerrado", label: "Cerrado" }]} />}</Field>
            <Field label="Buscar">{(id) => <Input id={id} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Título, número o etiqueta" />}</Field>
            <div className="az-new">
              {can.createHu && (
                <Button icon="plus" onClick={() => setForm("hu")} disabled={!board?.sprint}>
                  HU
                </Button>
              )}
              <Button icon="plus" onClick={() => setForm("task")} disabled={!board?.hus.length}>
                Task
              </Button>
              {can.teamWrites && (
                <Button icon="calendar" onClick={() => setForm("sprint")} disabled={!board}>
                  Sprints
                </Button>
              )}
              {asks && (
                <Button icon="send" onClick={() => setForm("pedir")}>
                  Pedir a {requests!.lider!.split(" ")[0]}
                </Button>
              )}
            </div>
          </div>
        )}
        <div className="sheet__body hours-body" aria-busy={loading}>
          {tab === "solicitudes" ? (
            requests ? (
              <Requests
                data={requests}
                busy={busy}
                onSettle={(id, e, r) => void settle(id, e, r)}
                onWork={(r) => {
                  onClose();
                  onAsk(`${r.persona}${r.correo ? ` (${r.correo})` : ""} me pidió: «${r.texto}»${r.items.length ? `, sobre ${r.items.map((i) => `#${i}`).join(", ")}` : ""}. Prepáralo y, cuando quede en Azure, marca la solicitud como hecha.`);
                }}
              />
            ) : (
              <div className="center pad">
                <Spinner size={20} />
              </div>
            )
          ) : error && !board ? (
            <EmptyState compact size={44} title="No se pudo leer Azure" text={error} action={<Button onClick={() => void load()}>Intentar de nuevo</Button>} />
          ) : !board ? (
            <div className="center pad">
              <Spinner size={20} />
              <span className="muted small">Leyendo el sprint en Azure.</span>
            </div>
          ) : (
            <>
              {board.sprint ? (
                <p className="hours-sprint">
                  <strong>{board.sprint.name}</strong> · {board.proyecto} · {short(board.sprint.start)} a {short(board.sprint.finish)} {loading && <Spinner size={13} />}
                </p>
              ) : (
                <EmptyState compact size={44} title="No hay un sprint en curso" text={can.teamWrites ? "Crea uno en Sprints o elige otro arriba." : "Elige otro sprint arriba."} />
              )}
              {hus.map(({ hu, tasks }) => (
                <section key={hu.id} className="az-hu" aria-label={`HU ${hu.id}`}>
                  <ItemRow row={hu} checked={picked.has(hu.id)} onPick={() => toggle(hu.id)} dim={hu.ajena} />
                  {tasks.map((t) => (
                    <ItemRow key={t.id} row={t} child checked={picked.has(t.id)} onPick={() => toggle(t.id)} />
                  ))}
                </section>
              ))}
              {loose.map((t) => (
                <section key={t.id} className="az-hu">
                  <ItemRow row={t} checked={picked.has(t.id)} onPick={() => toggle(t.id)} />
                </section>
              ))}
              {board.sprint && !hus.length && !loose.length && <EmptyState compact size={44} title={filtering ? "Nada coincide con el filtro" : "No hay HU ni Tasks en este sprint"} />}
            </>
          )}
        </div>
        {tab === "sprint" && chosen.length > 0 && (
          <div className="az-actions" role="toolbar" aria-label="Acciones sobre lo elegido">
            <span className="small">
              {chosen.length} elegido{chosen.length === 1 ? "" : "s"}
            </span>
            {chosen.length === 1 && (
              <Button size="sm" icon="pencil" onClick={() => setForm("editar")}>
                Editar
              </Button>
            )}
            {STATES.map((s) => (
              <Button key={s.value} size="sm" disabled={busy} onClick={() => void propose([{ accion: "cambiar", ids, estado: s.value }])}>
                {s.label}
              </Button>
            ))}
            {can.close && (
              <Button size="sm" icon="check" disabled={busy} onClick={() => void propose([{ accion: "cambiar", ids, estado: "cerrado", con_tasks: anyHu }])}>
                Cerrar
              </Button>
            )}
            <Button size="sm" icon="arrowRight" onClick={() => setForm("mover")}>
              Mover
            </Button>
            {can.teamWrites && (
              <Button size="sm" icon="account" onClick={() => setForm("asignar")}>
                Asignar
              </Button>
            )}
            {(can.createHu || !anyHu) && (
              <Button size="sm" icon="copy" onClick={() => setForm("clonar")}>
                Clonar
              </Button>
            )}
            {busy && <Spinner size={14} />}
            <IconButton icon="x" size="sm" label="Quitar selección" onClick={() => setPicked(new Set())} />
          </div>
        )}
      </div>
      <Overlay open={dialog} onClose={() => !busy && closeDialog()} label="Cambios en Azure">
        {result && <Result result={result} onClose={closeDialog} />}
        {!result && proposal && <Proposal proposal={proposal} busy={busy} onApply={() => void apply()} onClose={closeDialog} />}
        {form && form !== "pedir" && board && (
          <div hidden={Boolean(proposal || result)}>
            <ActionForm key={form} kind={form} board={board} picked={form === "hu" || form === "sprint" ? [] : chosen} can={can} session={session} busy={busy} onSubmit={(a) => void propose(a)} onClose={closeDialog} />
          </div>
        )}
        {form === "pedir" && requests?.lider && <AskForm lider={requests.lider} picked={chosen} busy={busy} onSend={(t) => void send(t)} onClose={closeDialog} />}
      </Overlay>
    </Overlay>
  );
}
