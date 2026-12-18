/**
 * Editor de una automatización, en el orden en que se piensa: qué quieres, cuándo, los detalles y cómo queda dicho en
 * palabras. Valida con el mismo esquema del servidor y pone cada error junto a su campo.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AzureBoard, SessionInfo } from "../../../../shared/protocol";
import type { SheetsView } from "../../../../shared/puente";
import { roleCan } from "../../../../shared/roles";
import { fieldErrors } from "../../../../shared/schemas";
import { automationSchema, dayNote, type AutomationDraft, type PersonRef, type WorkPhase } from "../../../../shared/work";
import { api } from "../../api";
import { Icon, type IconName } from "../../ui/icons";
import { Button, Field, Input, Select, Spinner, Switch, TextArea } from "../../ui/primitives";
import { AiRulesFields } from "./AiRulesFields";
import { toDraft, type Form, type Kind, type PickedItem } from "./form";
import { DAYS, PHASES, doWords, whenWords } from "./words";

const KINDS: Array<{ id: Kind; icon: IconName; title: string; text: string; leader?: boolean }> = [
  { id: "recordar", icon: "bell", title: "Recordarme algo", text: "Un aviso con el texto que escribas." },
  { id: "azure", icon: "boards", title: "Mover o cambiar HU y Tasks", text: "Estado, sprint, persona o etiquetas, a la hora que digas." },
  { id: "hoja", icon: "sheet", title: "Actualizar una hoja de cálculo", text: "Pone valores en las filas de cada HU o Task, sin IA." },
  { id: "plan", icon: "rows", title: "Mantener mi pestaña del plan", text: "Tu fila de cada Task bajo su HU y el estado de cada semana, sin IA." },
  { id: "pedido", icon: "chat", title: "Pedirle algo a Linky", text: "Un resumen, revisar algo o preparar tu registro." },
  { id: "solicitud", icon: "inbox", title: "Atender solicitudes de mi equipo", text: "Crear la HU o la Task cuando la solicitud cumpla tus criterios.", leader: true },
  { id: "revision", icon: "check", title: "Revisión Azure del equipo", text: "El mensaje de cada persona y las listas para cerrar, listos para Chat.", leader: true },
  { id: "pestanas", icon: "sheet", title: "Crear las pestañas del plan", text: "La pestaña de quien llegue a tu equipo, copiada de la pestaña modelo.", leader: true },
];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const MAX_SHOWN = 30;

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="auto-step" aria-label={title}>
      <h3>
        <span aria-hidden="true">{n}</span> {title}
      </h3>
      {children}
    </section>
  );
}

/** Un grupo de opciones con su título (sin un único campo al que apuntar). */
function Group({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field__label">{label}</span>
      {children}
      {hint && <p className="field__hint">{hint}</p>}
    </div>
  );
}

function Choice<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }>; label: string }) {
  return (
    <div className="segment" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? "is-on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ItemPicker({ first, picked, onChange }: { /** El sprint en curso, ya leído. */ first: AzureBoard | null; picked: PickedItem[]; onChange: (p: PickedItem[]) => void }) {
  const [query, setQuery] = useState("");
  const [sprint, setSprint] = useState("");
  const [other, setOther] = useState<AzureBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!sprint) return;
    let gone = false;
    setOther(null);
    setError(null);
    api.azureBoard(sprint).then(
      (b) => !gone && setOther(b),
      (e) => !gone && setError((e as Error).message),
    );
    return () => {
      gone = true;
    };
  }, [sprint]);
  const board = sprint ? other : first;
  const rows = useMemo(() => (board ? [...board.hus.flatMap((h) => [...(h.ajena ? [] : [h]), ...h.tasks]), ...board.sueltas].filter((r) => r.fase !== "cerrado") : []), [board]);
  const q = plain(query.trim());
  const found = rows.filter((r) => !picked.some((p) => p.id === r.id) && (!q || plain(`${r.id} ${r.titulo} ${r.persona}`).includes(q)));
  return (
    <div className="picker">
      {picked.length > 0 && (
        <ul className="picker__chosen">
          {picked.map((p) => (
            <li key={p.id}>
              <span>
                <strong>#{p.id}</strong> {p.titulo} {p.estado && <span className="muted">· {p.estado}</span>}
              </span>
              <button type="button" className="chip-x" aria-label={`Quitar #${p.id}`} onClick={() => onChange(picked.filter((x) => x.id !== p.id))}>
                <Icon name="x" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {first && <Select id="picker-sprint" value={sprint || (first.sprint?.name ?? "")} onChange={setSprint} options={[...(first.sprint ? [] : [{ value: "", label: "Elige un sprint" }]), ...first.sprints.map((s) => ({ value: s.nombre, label: `${s.nombre}${s.actual ? " (actual)" : ""}` }))]} />}
      <label className="search">
        <Icon name="search" size={15} />
        <input type="search" placeholder="Buscar por título, número o persona" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar HU o Task" />
      </label>
      {error ? (
        <p className="field__error">{error}</p>
      ) : !board ? (
        <p className="muted small picker__loading">
          <Spinner size={14} /> Leyendo el sprint en Azure.
        </p>
      ) : (
        <ul className="picker__found">
          {found.slice(0, MAX_SHOWN).map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onChange([...picked, { id: r.id, titulo: r.titulo, estado: r.estado }])}>
                <Icon name="plus" size={14} />
                <span>
                  <strong>#{r.id}</strong> {r.titulo}
                  <span className="muted small">
                    {" "}
                    · {/task|tarea/i.test(r.tipo) ? "Task" : "HU"} · {PHASES[r.fase as WorkPhase] ?? r.estado} · {r.persona}
                  </span>
                </span>
              </button>
            </li>
          ))}
          {!found.length && <li className="muted small">{q ? "Nada coincide en este sprint." : "No hay nada por elegir en este sprint."}</li>}
        </ul>
      )}
    </div>
  );
}

export function AutomationEditor({ form: f, onForm, editing, session, team, ai, saving, serverError, onSave, onCancel, template, from }: {
  form: Form;
  onForm: (f: Form) => void;
  editing: boolean;
  session: SessionInfo;
  /** Personas a cargo (para elegir de quién atender solicitudes). */
  team: PersonRef[];
  /** Hay un proveedor de IA conectado. */
  ai: boolean;
  saving: boolean;
  serverError: string | null;
  onSave: (d: AutomationDraft) => void;
  onCancel: () => void;
  /** Se edita una plantilla: su descripción, y se guarda como plantilla (no corre). */
  template?: { texto: string; onTexto: (t: string) => void };
  /** Se está usando una plantilla: se dice de cuál y lo que le falta queda marcado desde el principio. */
  from?: { titulo: string; falta: boolean };
}) {
  const can = roleCan(session.user.role);
  const set = (patch: Partial<Form>) => onForm({ ...f, ...patch });
  const [errs, setErrs] = useState<Record<string, string>>(() => {
    if (!from?.falta || !f.clase) return {};
    const p = automationSchema.safeParse(toDraft(f));
    return p.success ? {} : fieldErrors(p.error);
  });
  const [board, setBoard] = useState<AzureBoard | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const body = useRef<HTMLFormElement>(null);

  const needsBoard = (f.clase === "azure" || f.clase === "solicitud" || f.clase === "hoja" || f.cuando === "cambio") && !board;
  const [sheets, setSheets] = useState<SheetsView | null>(null);
  const needsSheets = f.clase === "hoja" && !sheets;
  useEffect(() => {
    if (!needsSheets) return;
    let gone = false;
    api.sheets().then(
      (v) => !gone && setSheets(v),
      () => !gone && setSheets({ hojas: [], cambios: [], equipo: [], conectado: false }),
    );
    return () => {
      gone = true;
    };
  }, [needsSheets]);
  useEffect(() => {
    if (!needsBoard) return;
    let gone = false;
    api.azureBoard("").then(
      (b) => !gone && setBoard(b),
      (e) => !gone && setBoardError((e as Error).message),
    );
    return () => {
      gone = true;
    };
  }, [needsBoard]);

  const draft = f.clase ? toDraft(f) : null;
  const parsed = draft ? automationSchema.safeParse(draft) : null;
  const err = (...keys: string[]) => keys.map((k) => errs[k]).find(Boolean) ?? null;

  const submit = () => {
    if (!parsed) return;
    if (parsed.success) {
      setErrs({});
      return onSave(draft!);
    }
    setErrs(fieldErrors(parsed.error));
    requestAnimationFrame(() => body.current?.querySelector(".field__error")?.scrollIntoView({ block: "center" }));
  };

  const people = (board?.personas ?? []).filter((p) => p.correo && p.correo !== board?.yo.correo).map((p) => ({ value: p.correo!, label: p.nombre }));
  const withCurrent = (opts: Array<{ value: string; label: string }>, v: string) => (v && !opts.some((o) => o.value === v) ? [...opts, { value: v, label: v }] : opts);
  const phases = (Object.keys(PHASES) as WorkPhase[]).filter((p) => p !== "cerrado" || can.close).map((p) => ({ value: p, label: PHASES[p] }));
  const allPhases = (Object.keys(PHASES) as WorkPhase[]).map((p) => ({ value: p, label: PHASES[p] }));
  const sheet = sheets?.hojas.find((h) => h.titulo === f.hoja.hoja);
  const tab = sheet?.pestanas.find((p) => p.nombre === f.hoja.pestana) ?? (sheet?.pestanas.length === 1 ? sheet.pestanas[0] : undefined);
  const columns = (tab?.columnas ?? []).filter((c) => c.trim()).map((c) => ({ value: c, label: c }));
  const setHoja = (patch: Partial<Form["hoja"]>) => set({ hoja: { ...f.hoja, ...patch } });
  const column = (label: string, value: string, onChange: (v: string) => void, error?: string | null) => (
    <Field label={label} error={error} hint={columns.length ? undefined : "El título de la columna o su letra (O, P…)."}>
      {(id) => (columns.length ? <Select id={id} value={value} onChange={onChange} options={withCurrent([{ value: "", label: "Elige una columna" }, ...columns], value)} /> : <Input id={id} value={value} maxLength={120} onChange={(e) => onChange(e.target.value)} />)}
    </Field>
  );
  const sprints = (board?.sprints ?? []).map((s) => ({ value: s.nombre, label: `${s.nombre}${s.actual ? " (actual)" : ""}` }));

  const PRESETS: Array<{ id: string; label: string; on: boolean; apply: Partial<Form> }> = [
    { id: "arrancar", label: "Mis Tasks planeadas que empiezan ese día → En curso", on: f.filtro.estado === "planeado" && f.filtro.fecha === "inicia_hoy" && f.cambios.estado === "en_curso", apply: { filtro: { tipo: "task", estado: "planeado", fecha: "inicia_hoy", persona: "yo" }, cambios: { ...f.cambios, estado: "en_curso" } } },
    { id: "entregar", label: "Mis Tasks en curso con entrega ese día → Entregado", on: f.filtro.estado === "en_curso" && f.filtro.fecha === "entrega_hoy" && f.cambios.estado === "entregado", apply: { filtro: { tipo: "task", estado: "en_curso", fecha: "entrega_hoy", persona: "yo" }, cambios: { ...f.cambios, estado: "entregado" } } },
  ];

  /** A cuáles HU o Tasks: las que cumplan un filtro o unas elegidas; con «cuando cambie de estado», las que cambiaron. */
  const targets =
    f.cuando === "cambio" ? (
      <p className="field__hint">Se aplica a cada {f.cambio.objeto === "hu" ? "HU" : "Task"} que pase a «{f.cambio.a ? PHASES[f.cambio.a] : "otro estado"}».</p>
    ) : (
      <>
                <Choice label="Cuáles" value={f.que} onChange={(que) => set({ que })} options={[{ value: "filtro", label: "Las que cumplan" }, { value: "items", label: "Elegirlas yo" }]} />
                {f.que === "filtro" ? (
                  <>
                    <div className="auto-presets">
                      {PRESETS.map((p) => (
                        <button key={p.id} type="button" aria-pressed={p.on} className={p.on ? "is-on" : ""} onClick={() => set(p.apply)}>
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <div className="form-grid">
                      <Field label="Cuáles">{(id) => <Select id={id} value={f.filtro.tipo} onChange={(tipo) => set({ filtro: { ...f.filtro, tipo } })} options={[{ value: "task", label: "Tasks" }, { value: "hu", label: "HU" }]} />}</Field>
                      {can.teamWrites && <Field label="De quién">{(id) => <Select id={id} value={f.filtro.persona} onChange={(persona) => set({ filtro: { ...f.filtro, persona } })} options={withCurrent([{ value: "yo", label: "Mías" }, ...people], f.filtro.persona)} />}</Field>}
                      <Field label="Que estén">{(id) => <Select id={id} value={f.filtro.estado} onChange={(estado) => set({ filtro: { ...f.filtro, estado } })} options={(Object.keys(PHASES) as WorkPhase[]).filter((p) => p !== "cerrado").map((p) => ({ value: p, label: PHASES[p] }))} />}</Field>
                      <Field label="Y que">{(id) => <Select id={id} value={f.filtro.fecha} onChange={(fecha) => set({ filtro: { ...f.filtro, fecha } })} options={[{ value: "inicia_hoy", label: "Empiecen ese día" }, { value: "entrega_hoy", label: "Se entreguen ese día" }, { value: "vencidas", label: "Tengan la entrega vencida" }, { value: "cualquiera", label: "Tengan cualquier fecha" }]} />}</Field>
                    </div>
                  </>
                ) : (
                  <>
                    <ItemPicker first={board} picked={f.items} onChange={(items) => set({ items })} />
                    {err("hacer.que", "hacer.que.items") && <p className="field__error">Elige al menos una HU o Task.</p>}
                  </>
                )}
      </>
    );

  return (
    <form
      ref={body}
      className="auto-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {from && (
        <p className="auto-from" role="status">
          <Icon name="bolt" size={15} /> Desde la plantilla «{from.titulo}»: revísala, cambia lo que quieras y guárdala.{from.falta ? " Falta elegir el día en que corre." : ""}
        </p>
      )}
      <Step n={1} title="¿Qué quieres?">
        <div className="auto-kinds" role="radiogroup" aria-label="Qué quieres">
          {KINDS.filter((k) => !k.leader || (can.teamView && session.tenancy === "multi")).map((k) => (
            <button key={k.id} type="button" role="radio" aria-checked={f.clase === k.id} className={`auto-kind ${f.clase === k.id ? "is-on" : ""}`} onClick={() => (setErrs({}), set({ clase: k.id, ...(k.id === "plan" ? { cuando: "cambio" as const } : k.id === "pestanas" && f.cuando === "cambio" ? { cuando: "semanal" as const } : {}) }))}>
              <Icon name={k.icon} size={18} />
              <span>
                <strong>{k.title}</strong>
                <span>{k.text}</span>
              </span>
            </button>
          ))}
        </div>
      </Step>

      {f.clase && (
        <>
          {f.clase !== "solicitud" && (
            <Step n={2} title="¿Cuándo?">
              <Choice
                label="Cada cuánto"
                value={f.cuando}
                onChange={(cuando) => set({ cuando })}
                options={[{ value: "una_vez", label: "Una vez" }, { value: "semanal", label: "Se repite" }, ...(f.clase === "pestanas" ? [] : [{ value: "cambio" as const, label: f.clase === "plan" ? "Cuando cambien mis Tasks" : "Cuando cambie de estado" }])]}
              />
              {f.cuando === "cambio" && f.clase === "plan" && <p className="field__hint">Cuando una Task tuya del sprint cambie de estado o aparezca una nueva. Linky lo revisa cada pocos minutos, y en seguida si el cambio lo hizo Linky.</p>}
              {f.cuando === "cambio" && f.clase !== "plan" && (
                <>
                  <div className="form-grid">
                    <Field label="Qué mirar">{(id) => <Select id={id} value={f.cambio.objeto} onChange={(objeto) => set({ cambio: { ...f.cambio, objeto } })} options={[{ value: "task", label: "Tasks del sprint" }, { value: "hu", label: "HU del sprint" }]} />}</Field>
                    {can.teamView && <Field label="De quién">{(id) => <Select id={id} value={f.cambio.persona} onChange={(persona) => set({ cambio: { ...f.cambio, persona } })} options={withCurrent([{ value: "yo", label: "Mías" }, ...people], f.cambio.persona)} />}</Field>}
                    <Field label="Cuando pase de">{(id) => <Select id={id} value={f.cambio.de} onChange={(de) => set({ cambio: { ...f.cambio, de } })} options={[{ value: "", label: "Cualquier estado" }, ...allPhases]} />}</Field>
                    <Field label="A" error={err("cuando.a")}>{(id) => <Select id={id} value={f.cambio.a} onChange={(a) => set({ cambio: { ...f.cambio, a } })} options={[...(f.cambio.a ? [] : [{ value: "" as const, label: "Elige un estado" }]), ...allPhases]} />}</Field>
                  </div>
                  <p className="field__hint">Linky lo revisa cada pocos minutos, y en seguida si el cambio lo hizo Linky. Cada cambio corre una sola vez.</p>
                </>
              )}
              {f.cuando === "semanal" && (
                <div className="field">
                  <div className="auto-days" role="group" aria-label="Días">
                    {DAYS.map((d, i) => (
                      <button key={d} type="button" aria-pressed={f.dias.includes(i + 1)} aria-label={d} className={f.dias.includes(i + 1) ? "is-on" : ""} onClick={() => set({ dias: f.dias.includes(i + 1) ? f.dias.filter((x) => x !== i + 1) : [...f.dias, i + 1] })}>
                        {d.slice(0, 3)}
                      </button>
                    ))}
                    <Button size="sm" variant="ghost" type="button" onClick={() => set({ dias: [1, 2, 3, 4, 5] })}>
                      Lunes a viernes
                    </Button>
                  </div>
                  {err("cuando.dias") && <p className="field__error">{err("cuando.dias")}</p>}
                </div>
              )}
              {f.cuando !== "cambio" && (
              <div className="form-grid">
                {f.cuando === "una_vez" && (
                  <Field label="Día" error={err("cuando.dia")} hint={/^\d{4}-\d{2}-\d{2}$/.test(f.dia) ? dayNote(f.dia) : null}>
                    {(id) => <Input id={id} type="date" value={f.dia} onChange={(e) => set({ dia: e.target.value })} />}
                  </Field>
                )}
                <Field label="Hora" error={err("cuando.hora")}>{(id) => <Input id={id} type="time" value={f.hora} onChange={(e) => set({ hora: e.target.value })} />}</Field>
              </div>
              )}
              {f.cuando === "semanal" && <Switch checked={f.saltarFestivos} onChange={(saltarFestivos) => set({ saltarFestivos })} label="Saltar los festivos de Colombia" />}
            </Step>
          )}

          <Step n={f.clase === "solicitud" ? 2 : 3} title={f.clase === "azure" ? "¿Qué cambia?" : f.clase === "hoja" ? "¿Qué pone en la hoja?" : f.clase === "plan" ? "¿Qué hace en tu pestaña?" : f.clase === "pestanas" ? "¿De quiénes?" : f.clase === "solicitud" ? "¿Qué debe traer la solicitud?" : f.clase === "pedido" ? "¿Qué le pides?" : f.clase === "revision" ? "¿Qué arma?" : "¿Qué te recuerda?"}>
            {f.clase === "revision" && (
              <p className="muted small">
                Revisa en Azure las reglas del área para cada persona de tu equipo y deja el texto de cada mensaje (personas, listas para cerrar y el general) en esta
                automatización. Solo lee: no cambia nada en Azure y todavía no publica en Chat.
              </p>
            )}
            {f.clase === "plan" && (
              <>
                <div className="auto-flow">
                  <p>
                    <Icon name="rows" size={15} /> Si una Task tuya no tiene fila, la agrega bajo el Hito de su HU, con el formato y las fórmulas de las demás (y el Hito, si la HU es nueva).
                  </p>
                  <p>
                    <Icon name="calendar" size={15} /> Pone en cada semana el código de su estado (planeado, en curso, terminado o atrasado), los que definió tu líder.
                  </p>
                  <p>
                    <Icon name="tag" size={15} /> Escribe el número de la Task en Observación. Lo demás de tu pestaña no lo toca: lo puedes cambiar tú.
                  </p>
                </div>
                <div className="auto-ask">
                  <Switch checked={f.sinPreguntar} onChange={(sinPreguntar) => set({ sinPreguntar })} label="Aplicar sin preguntarme" />
                  <p className="field__hint">{f.sinPreguntar ? "Autorizas ahora estos cambios: se escriben en tu pestaña y te avisa qué quedó." : "Linky prepara la vista previa con cada fila y celda; si tu modo de permiso lo pide, la permites con un clic desde el aviso."}</p>
                </div>
              </>
            )}

            {f.clase === "pestanas" && (
              <>
                <Group label="Personas" hint={f.pestanasPersonas.length ? undefined : "Sin marcar a nadie, crea la de quien de tu equipo aún no tenga."}>
                  <div className="auto-presets">
                    {team.map((p) => {
                      const on = f.pestanasPersonas.includes(p.id);
                      return (
                        <button key={p.id} type="button" aria-pressed={on} className={on ? "is-on" : ""} onClick={() => set({ pestanasPersonas: on ? f.pestanasPersonas.filter((x) => x !== p.id) : [...f.pestanasPersonas, p.id] })}>
                          {p.nombre}
                        </button>
                      );
                    })}
                    {!team.length && <span className="muted small">Aún no tienes personas a cargo.</span>}
                  </div>
                </Group>
                <p className="field__hint">Cada pestaña es una copia de la pestaña modelo de tu hoja del plan, con el nombre de la persona, y se comparte solo con ella.</p>
                <div className="auto-ask">
                  <Switch checked={f.sinPreguntar} onChange={(sinPreguntar) => set({ sinPreguntar })} label="Aplicar sin preguntarme" />
                  <p className="field__hint">{f.sinPreguntar ? "Autorizas ahora crear esas pestañas: te avisa cuáles quedaron." : "Te llega un aviso con las pestañas que va a crear y las permites con un clic."}</p>
                </div>
              </>
            )}

            {(f.clase === "recordar" || f.clase === "pedido") && (
              <Field label={f.clase === "recordar" ? "Texto del aviso" : "Pedido"} error={err("hacer.texto")} hint={f.clase === "pedido" ? "Linky lo hace en un chat nuevo y te avisa al terminar. Si hay algo por escribir en Azure o Ripor, sigue tu modo de permiso." : undefined}>
                {(id) => <TextArea id={id} rows={f.clase === "pedido" ? 5 : 2} maxLength={f.clase === "pedido" ? 4000 : 500} value={f.texto} onChange={(e) => set({ texto: e.target.value })} placeholder={f.clase === "pedido" ? "Dime qué Tasks tengo atrasadas y qué me falta para entregarlas" : "Subir la evidencia de la Task"} />}
              </Field>
            )}
            {f.clase === "pedido" && (
              <details className="auto-more" open={Boolean(f.reglas.contexto || Object.values(f.reglas.formato).some(Boolean))}>
                <summary>Reglas para la IA</summary>
                <AiRulesFields value={f.reglas} onChange={(reglas) => set({ reglas })} />
              </details>
            )}

            {f.clase === "azure" && (
              <>
                {boardError && (
                  <p className="hours-note hours-note--warn">
                    <Icon name="alert" size={14} /> {boardError}
                  </p>
                )}
                {targets}
                <div className="form-grid">
                  <Field label="Pasar a" error={err("hacer.cambios")}>{(id) => <Select id={id} value={f.cambios.estado} onChange={(estado) => set({ cambios: { ...f.cambios, estado } })} options={[{ value: "", label: "No cambiar el estado" }, ...phases]} />}</Field>
                  <Field label="Mover al sprint">{(id) => <Select id={id} value={f.cambios.sprint} onChange={(sprint) => set({ cambios: { ...f.cambios, sprint } })} options={withCurrent([{ value: "", label: "No mover" }, { value: "siguiente", label: "El siguiente" }, ...sprints], f.cambios.sprint)} />}</Field>
                </div>
                <details className="auto-more" open={Boolean(f.cambios.persona || f.cambios.etiquetas || f.cambios.comentario)}>
                  <summary>Más cambios</summary>
                  <div className="form-grid">
                    {can.teamWrites && <Field label="Asignar a">{(id) => <Select id={id} value={f.cambios.persona} onChange={(persona) => set({ cambios: { ...f.cambios, persona } })} options={withCurrent([{ value: "", label: "No cambiar" }, { value: "yo", label: "Yo" }, ...people], f.cambios.persona)} />}</Field>}
                    <Field label="Agregar etiquetas" hint="Separadas por coma." error={Object.keys(errs).some((k) => k.startsWith("hacer.cambios.etiquetas")) ? "Revisa las etiquetas." : null}>{(id) => <Input id={id} value={f.cambios.etiquetas} onChange={(e) => set({ cambios: { ...f.cambios, etiquetas: e.target.value } })} />}</Field>
                  </div>
                  <Field label="Dejar un comentario">{(id) => <TextArea id={id} rows={2} maxLength={2000} value={f.cambios.comentario} onChange={(e) => set({ cambios: { ...f.cambios, comentario: e.target.value } })} />}</Field>
                </details>
                <div className="auto-ask">
                  <Switch checked={f.sinPreguntar} onChange={(sinPreguntar) => set({ sinPreguntar })} label="Aplicar sin preguntarme" />
                  <p className="field__hint">
                    {f.sinPreguntar
                      ? "Autorizas ahora este cambio exacto: a esa hora se aplica en Azure y te avisa qué quedó. Si algo no está como esperabas, no lo toca y te pregunta."
                      : "Si tu modo de permiso lo pide, te llega un aviso y lo apruebas con un clic. Nada se borra nunca solo."}
                  </p>
                </div>
              </>
            )}

            {f.clase === "hoja" && (
              <>
                {sheets && !sheets.hojas.length && (
                  <p className="hours-note hours-note--warn">
                    <Icon name="alert" size={14} /> Aún no tienes hojas vinculadas: vincúlala con su enlace en Conectores › Google › Hojas de cálculo.
                  </p>
                )}
                <div className="form-grid">
                  <Field label="Hoja" error={err("hacer.hoja")}>
                    {(id) => (sheets?.hojas.length ? <Select id={id} value={f.hoja.hoja} onChange={(hoja) => setHoja({ hoja, pestana: "" })} options={withCurrent([{ value: "", label: "Elige una hoja" }, ...sheets.hojas.map((h) => ({ value: h.titulo, label: h.titulo }))], f.hoja.hoja)} /> : <Input id={id} value={f.hoja.hoja} maxLength={300} onChange={(e) => setHoja({ hoja: e.target.value })} placeholder="Nombre o enlace de la hoja" />)}
                  </Field>
                  <Field label="Pestaña">
                    {(id) => (sheet ? <Select id={id} value={f.hoja.pestana} onChange={(pestana) => setHoja({ pestana })} options={withCurrent([{ value: "", label: sheet.pestanas.length > 1 ? "Elige una pestaña" : (sheet.pestanas[0]?.nombre ?? "La única") }, ...(sheet.pestanas.length > 1 ? sheet.pestanas.map((p) => ({ value: p.nombre, label: p.nombre })) : [])], f.hoja.pestana)} /> : <Input id={id} value={f.hoja.pestana} maxLength={120} onChange={(e) => setHoja({ pestana: e.target.value })} />)}
                  </Field>
                </div>
                {targets}
                <div className="form-grid">
                  <Field label="Solo si está en">{(id) => <Select id={id} value={f.hoja.solo} onChange={(solo) => setHoja({ solo })} options={[{ value: "", label: "Cualquier estado" }, ...allPhases]} />}</Field>
                </div>
                <div className="form-grid">
                  {column("Busca la fila donde la columna", f.hoja.columna, (columna) => setHoja({ columna }), err("hacer.buscar.columna"))}
                  <Field label="Contenga">{(id) => <Select id={id} value={f.hoja.contiene} onChange={(contiene) => setHoja({ contiene })} options={withCurrent([{ value: "{numero}", label: "Su número" }, { value: "{titulo}", label: "Su título" }], f.hoja.contiene)} />}</Field>
                </div>
                {f.hoja.poner.map((p, i) => (
                  <div className="form-grid" key={i}>
                    {column(i ? "Y en la columna" : "Pon en la columna", p.columna, (columna) => setHoja({ poner: f.hoja.poner.map((x, k) => (k === i ? { ...x, columna } : x)) }), i ? null : err("hacer.poner"))}
                    <Field label="El valor" hint={i ? undefined : "{numero}, {titulo} y {estado} se cambian por los de cada una."}>{(id) => <Input id={id} value={p.valor} maxLength={500} onChange={(e) => setHoja({ poner: f.hoja.poner.map((x, k) => (k === i ? { ...x, valor: e.target.value } : x)) })} />}</Field>
                  </div>
                ))}
                {f.hoja.poner.length < 3 && (
                  <Button size="sm" variant="ghost" type="button" icon="plus" onClick={() => setHoja({ poner: [...f.hoja.poner, { columna: "", valor: "" }] })}>
                    Otra columna
                  </Button>
                )}
                <div className="auto-ask">
                  <Switch checked={f.sinPreguntar} onChange={(sinPreguntar) => set({ sinPreguntar })} label="Aplicar sin preguntarme" />
                  <p className="field__hint">
                    {f.sinPreguntar ? "Autorizas ahora este cambio: se escribe en la hoja y te avisa qué quedó." : "Linky prepara la vista previa con el antes y el después de cada celda; si tu modo de permiso lo pide, la permites con un clic desde el aviso."}
                  </p>
                </div>
              </>
            )}

            {f.clase === "solicitud" && (
              <>
                {!ai && (
                  <p className="hours-note hours-note--warn">
                    <Icon name="alert" size={14} /> Necesita un proveedor de IA conectado. Sin él, las solicitudes te llegan para hacerlas a mano.
                  </p>
                )}
                <Field label="Tus criterios para una HU" error={err("hacer.criterios")} hint="Escríbelos como se los dirías a una persona.">
                  {(id) => <TextArea id={id} rows={8} maxLength={4000} value={f.criterios} onChange={(e) => set({ criterios: e.target.value })} />}
                </Field>
                <Switch checked={f.atiendeTasks} onChange={(atiendeTasks) => set({ atiendeTasks })} label="Atender también Tasks para una HU que ya existe" />
                {f.atiendeTasks && (
                  <Field label="Tus criterios para una Task" error={err("hacer.criteriosTask")} hint="La Task queda en la HU que diga la persona, si es de tu equipo y está abierta.">
                    {(id) => <TextArea id={id} rows={6} maxLength={4000} value={f.criteriosTask} onChange={(e) => set({ criteriosTask: e.target.value })} />}
                  </Field>
                )}
                <div className="auto-flow">
                  <p>
                    <Icon name="chat" size={15} /> Si falta algo, Linky se lo pregunta a la persona en el mismo chat y vuelve a revisar cuando responda.
                  </p>
                  <p>
                    <Icon name="check" size={15} /> {f.modo === "crear" ? "Si cumple, la crea a nombre de quien la pidió, le responde con el número y te avisa." : "Si cumple, te la deja lista y te avisa: la apruebas con un clic."}
                  </p>
                </div>
                <Group label="Cuando cumpla">
                  <Choice label="Cuando cumpla" value={f.modo} onChange={(modo) => set({ modo })} options={[{ value: "preparar", label: "Dejarla lista para que yo apruebe" }, { value: "crear", label: "Crearla en Azure" }]} />
                </Group>
                <Group label="De quién" hint={f.personas.length ? undefined : "Sin marcar a nadie, atiende a todo tu equipo."}>
                  <div className="auto-presets">
                      {team.map((p) => {
                        const on = f.personas.includes(p.id);
                        return (
                          <button key={p.id} type="button" aria-pressed={on} className={on ? "is-on" : ""} onClick={() => set({ personas: on ? f.personas.filter((x) => x !== p.id) : [...f.personas, p.id] })}>
                            {p.nombre}
                          </button>
                        );
                      })}
                      {!team.length && <span className="muted small">Aún no tienes personas a cargo.</span>}
                  </div>
                </Group>
                <Switch checked={f.conTasks} onChange={(conTasks) => set({ conTasks })} label="Con la HU, crear también las Tasks que describa" />
                <AiRulesFields
                  solicitud
                  value={f.reglas}
                  onChange={(reglas) => set({ reglas })}
                  extra={
                    <div className="form-grid">
                      <Field label="En qué sprint">{(id) => <Select id={id} value={f.sprint} onChange={(sprint) => set({ sprint })} options={withCurrent([{ value: "actual", label: "El que esté en curso" }, { value: "siguiente", label: "El siguiente" }, ...sprints], f.sprint)} />}</Field>
                      <Field label="Etiquetas" hint="Separadas por coma. Vacío, las de siempre." error={Object.keys(errs).some((k) => k.startsWith("hacer.etiquetas")) ? "Revisa las etiquetas." : null}>{(id) => <Input id={id} value={f.etiquetas} onChange={(e) => set({ etiquetas: e.target.value })} />}</Field>
                    </div>
                  }
                />
              </>
            )}
          </Step>

          <Step n={f.clase === "solicitud" ? 3 : 4} title="Antes de guardar">
            <Field label={template ? "Nombre de la plantilla" : "Nombre"} error={err("nombre")} hint="Opcional: si lo dejas vacío, Linky le pone uno.">
              {(id) => <Input id={id} maxLength={120} value={f.nombre} onChange={(e) => set({ nombre: e.target.value })} />}
            </Field>
            {template && (
              <Field label="Descripción" hint="Opcional: lo que se lee en la lista de plantillas.">
                {(id) => <Input id={id} maxLength={300} value={template.texto} onChange={(e) => template.onTexto(e.target.value)} />}
              </Field>
            )}
            {(f.clase === "solicitud" || f.cuando !== "una_vez") && (
              <details className="auto-more" open={Boolean(f.desde || f.hasta)}>
                <summary>{f.clase === "solicitud" ? "Solo entre unas fechas (por ejemplo, tus vacaciones)" : "Solo entre unas fechas"}</summary>
                <div className="form-grid">
                  <Field label="Desde" error={err("desde")}>{(id) => <Input id={id} type="date" value={f.desde} onChange={(e) => set({ desde: e.target.value })} />}</Field>
                  <Field label="Hasta" error={err("hasta")}>{(id) => <Input id={id} type="date" value={f.hasta} min={f.desde || undefined} onChange={(e) => set({ hasta: e.target.value })} />}</Field>
                </div>
              </details>
            )}
            {parsed?.success && (
              <div className="auto-words" role="status">
                <Icon name="bolt" size={16} />
                <p>
                  <strong>{whenWords(parsed.data.cuando)}.</strong> {doWords(parsed.data.hacer).replace(/\.+$/, "")}.
                  {(parsed.data.desde || parsed.data.hasta) && ` Vale${parsed.data.desde ? ` desde el ${parsed.data.desde}` : ""}${parsed.data.hasta ? ` hasta el ${parsed.data.hasta}` : ""}.`}
                </p>
              </div>
            )}
          </Step>
        </>
      )}

      {serverError && (
        <p className="hours-note hours-note--warn" role="alert">
          <Icon name="alert" size={14} /> {serverError}
        </p>
      )}
      <div className="work-actions auto-editor__foot">
        <Button variant="ghost" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" loading={saving} disabled={!f.clase}>
          {template ? "Guardar plantilla" : editing ? "Guardar cambios" : "Guardar y activar"}
        </Button>
      </div>
    </form>
  );
}
