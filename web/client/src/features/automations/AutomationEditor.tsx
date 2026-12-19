/**
 * Editor de automatizaciones en un lienzo, como un flujo de n8n: el disparador, los pasos y los «Si» son nodos que se
 * arrastran y se conectan; un Si sigue por Sí y por No con caminos distintos. A la izquierda la paleta (Disparadores ·
 * Condiciones · Azure · Hojas y Drive · Google Chat · Correo · Avisos · IA), separada en «Sin IA» y «Con IA», con candado y
 * motivo en lo que el rol no permite. Al tocar un nodo, a la derecha su configuración en palabras y los datos de los nodos
 * anteriores. Arriba, el rol de quien edita y una frase con el flujo entero. «Ver qué haría ahora» y cada corrida del
 * historial se marcan sobre los nodos. En pantallas pequeñas (o si se pide) el flujo se ve como lista. Valida con el mismo
 * esquema del servidor y marca cada error en su nodo.
 */
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AzureBoard, SessionInfo } from "../../../../shared/protocol";
import type { SheetsView } from "../../../../shared/puente";
import type { AreaChatView } from "../../../../shared/areaChat";
import { roleCan } from "../../../../shared/roles";
import { fieldErrors } from "../../../../shared/schemas";
import { addIf, addStep, ancestors, connect, disconnect, endOfMain, graphFor, layout, moveNode, nodeAt, parentEdge, removeNode, setIf, type Anchor } from "../../../../shared/flowGraph";
import { CHAT_TOKENS, DRIVE_ROLES, DRIVE_ROLE_LABEL, EMPTY_CONDITIONS, FLOW_TOKENS, LINKY_DOC_LABEL, MAX_BRANCHES, MAX_STEPS, RULE_TRIGGERS, START, STEP_KINDS, STEP_TOKENS, automationSchema, dayNote, linearGraph, stepNeedsItems, stepWrites, walk, type AutomationConditions, type AutomationDraft, type AutomationPreview, type AutomationRun, type LinkyDoc, type NodeResult, type PersonRef, type RuleTrigger, type StepKind, type TemplateGap, type WorkPhase } from "../../../../shared/work";
import { ifWords } from "../../../../shared/flowWords";
import { api } from "../../api";
import { Menu, type MenuItem } from "../../ui/floating";
import { Icon, type IconName } from "../../ui/icons";
import { Button, Field, IconButton, Input, Overlay, Select, Spinner, Switch, TextArea } from "../../ui/primitives";
import { ago } from "../notices/Notices";
import { AiRulesFields } from "./AiRulesFields";
import { ROLE_SUMMARY, ROLE_TABLE, ifLock, stepLock, triggerLock, type AccessCtx, type Lock } from "./access";
import { PALETTE, STEP_ICON, TRIGGERS, choiceOf, groupOf, usesAi, type TriggerChoice } from "./catalog";
import { DRAG_TYPE, RESULT_LABEL, type CanvasEdge, type CanvasNode } from "./canvasTypes";
import { cloneRules, finalDraft, hasRules, newStep, newTrigger, splitList, splitTags, type Draft, type DraftStep, type DraftWhen, type PickedItem } from "./form";
import { DAYS, PHASES, RUN_LABEL, conditionsWords, flowWords, stepWords, whenWords } from "./words";

/** El lienzo pesa (su biblioteca): se carga solo al abrir el editor. */
const FlowCanvas = lazy(() => import("./FlowCanvas"));

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const MAX_SHOWN = 30;
const EVENT = new Set(["cambio", "nueva", "regla", "chat", "correo"]);
/** Pasos que eligen una hoja vinculada. */
const SHEET_STEPS = new Set<StepKind>(["hoja", "hoja_leer", "hoja_fila", "pestana"]);
/** Pasos que dejan un archivo (su enlace y su nombre) para los siguientes. */
const FILE_STEPS = new Set<StepKind>(["drive_crear", "drive_copiar", "drive_subir", "drive_buscar", "drive_carpeta", "drive_mover", "drive_renombrar"]);
/** A quién, además de correos: con su texto y si es solo para líder o solo con disparador de correo. */
const WHO: Array<{ value: string; label: string; leader?: boolean; mail?: boolean }> = [
  { value: "lider", label: "Mi líder" },
  { value: "equipo", label: "Todo mi equipo", leader: true },
  { value: "su_persona", label: "La persona de cada HU o Task" },
  { value: "remitente", label: "Quien escribió el correo", mail: true },
];
const isWho = (x: string) => WHO.some((o) => o.value === x);
const GAP_TEXT: Record<TemplateGap, string> = { dia: "elegir el día en que corre", hora: "la hora", carpeta: "la carpeta de Drive donde va", hoja: "la hoja o el archivo que mira" };
/** En pantallas pequeñas, el flujo se ve como lista. */
const NARROW = "(max-width: 760px)";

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

/** Botones de opción que se prenden y se apagan (varios a la vez). */
function Toggles<T extends string | number>({ label, value, options, onChange }: { label: string; value: T[]; options: Array<{ value: T; label: string }>; onChange: (v: T[]) => void }) {
  return (
    <div className="auto-presets" role="group" aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button key={String(o.value)} type="button" aria-pressed={on} className={on ? "is-on" : ""} onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Los datos de cada HU o Task (y los del flujo: el archivo de un paso anterior, el correo que llegó, la fila leída) que se pueden poner en un texto, con un clic. */
function Tokens({ onAdd, chat, flow = [] }: { onAdd: (t: string) => void; chat?: boolean; flow?: Array<[string, string]> }) {
  return (
    <div className="flow-tokens" role="group" aria-label="Datos de cada HU o Task">
      <span className="muted small">Poner:</span>
      {[...Object.entries({ ...(chat ? CHAT_TOKENS : {}), ...STEP_TOKENS }), ...flow].map(([t, label]) => (
        <button key={t} type="button" className="flow-token" onClick={() => onAdd(t)} aria-label={`Poner ${label.toLowerCase()}`}>
          {label}
        </button>
      ))}
    </div>
  );
}
/** Una lista escrita (correos o enlaces), uno por línea o separados por coma: lo escrito queda tal cual mientras se escribe. */
function ListArea({ id, value, onChange, placeholder, rows = 2 }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; rows?: number }) {
  const [raw, setRaw] = useState(value.join("\n"));
  const joined = value.join("\n");
  useEffect(() => {
    setRaw((r) => (splitList(r).join("\n") === joined ? r : joined));
  }, [joined]);
  return (
    <TextArea
      id={id}
      rows={rows}
      value={raw}
      placeholder={placeholder}
      onChange={(e) => {
        setRaw(e.target.value);
        onChange(splitList(e.target.value));
      }}
    />
  );
}

const addToken = (text: string | undefined, t: string) => `${(text ?? "").replace(/\s*$/, "")}${text?.trim() ? " " : ""}${t}`;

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

/** Lo que se ve sobre el lienzo: lo que haría ahora («Ver qué haría ahora») o una corrida del historial. */
type Overlaid = { tipo: "prueba"; preview: AutomationPreview } | { tipo: "corrida"; run: AutomationRun };

/** Arriba del editor: el rol de quien edita, lo que puede automatizar y la tabla de todos los roles. */
function RoleBar({ role }: { role: SessionInfo["user"]["role"] }) {
  const [table, setTable] = useState(false);
  const r = ROLE_SUMMARY[role];
  return (
    <section className="flow-role" aria-label="Tu rol">
      <Icon name="shield" size={16} />
      <p>
        <strong>Tu rol: {r.rol}.</strong> {r.texto}{" "}
        <button type="button" className="link-btn" onClick={() => setTable(true)}>
          Qué puede cada rol
        </button>
      </p>
      <Overlay open={table} onClose={() => setTable(false)} kind="modal" label="Qué puede cada rol">
        <div className="role-table">
          <header className="role-table__head">
            <h3>Qué puede automatizar cada rol</h3>
            <IconButton icon="x" label="Cerrar" onClick={() => setTable(false)} />
          </header>
          <div className="role-table__scroll">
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
          <p className="muted small">Lo que tu rol no permite sale en la paleta con candado y su motivo. Linky lo vuelve a revisar al guardar.</p>
        </div>
      </Overlay>
    </section>
  );
}

/** Un elemento de la paleta: se toca (va después del nodo elegido) o se arrastra al lienzo. Con candado, dice por qué no. */
function PaletteItem({ kind, icon, title, text, lock, ai, onPick, onLocked }: { kind: string; icon: IconName; title: string; text: string; lock: Lock; ai?: boolean; onPick: () => void; onLocked: (why: string) => void }) {
  return (
    <button
      type="button"
      className={`pal-item ${lock ? "is-locked" : ""} ${ai ? "is-ai" : ""}`}
      aria-disabled={lock ? true : undefined}
      aria-label={`${title}${lock ? ` (bloqueado: ${lock.etiqueta})` : ""}`}
      title={lock ? lock.motivo : text}
      draggable={!lock}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, kind);
        e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={() => (lock ? onLocked(lock.motivo) : onPick())}
    >
      <Icon name={lock ? "lock" : icon} size={15} />
      <span>
        <strong>
          {title}
          {ai && <span className="ai-badge">IA</span>}
        </strong>
        <span>{lock ? `${lock.etiqueta}: ${lock.motivo}` : text}</span>
      </span>
    </button>
  );
}

export function AutomationEditor({ draft: d, onDraft, editing, session, team, ai, saving, serverError, onSave, onCancel, template, from, picked: pickedStart = [], automationId, startRun = null, onDecide }: {
  draft: Draft;
  onDraft: (d: Draft) => void;
  editing: boolean;
  session: SessionInfo;
  /** Personas a cargo (para elegir de quién atender solicitudes, a quién escribir y de quién crear pestañas). */
  team: PersonRef[];
  /** Hay un proveedor de IA conectado. */
  ai: boolean;
  saving: boolean;
  serverError: string | null;
  onSave: (d: AutomationDraft) => void;
  onCancel: () => void;
  /** Se edita una plantilla: su descripción, y se guarda como plantilla (no corre). */
  template?: { texto: string; onTexto: (t: string) => void };
  /** Se está usando una plantilla: se dice de cuál y lo que le falta queda marcado desde el principio (`faltan`: qué). */
  from?: { titulo: string; falta: boolean; faltan?: TemplateGap[] };
  /** Las HU y Tasks elegidas, con su título (al editar una guardada). */
  picked?: PickedItem[];
  /** La guardada que se edita: su historial se puede ver sobre el lienzo. */
  automationId?: string;
  /** Una corrida que se abre ya marcada sobre el lienzo. */
  startRun?: AutomationRun | null;
  /** Permitir (o no) lo que espera permiso, desde el nodo que lo espera. */
  onDecide?: (runId: string, decision: "aplicar" | "descartar") => Promise<AutomationRun | void>;
}) {
  const can = roleCan(session.user.role);
  const multi = session.tenancy === "multi";
  const [overlay, setOverlay] = useState<Overlaid | null>(() => (startRun ? { tipo: "corrida", run: startRun } : null));
  const g = useMemo(() => graphFor(d), [d]);
  const set = (patch: Partial<Draft>) => {
    if (overlay?.tipo === "prueba") setOverlay(null);
    onDraft({ ...d, ...patch });
  };
  const setDraft = (next: Draft) => {
    if (overlay?.tipo === "prueba") setOverlay(null);
    onDraft(next);
  };
  const setWhen = (w: DraftWhen) => set({ cuando: w });
  const setSi = (patch: Partial<NonNullable<Draft["si"]>>) => set({ si: { ...d.si, ...patch } });
  const setStep = (i: number, patch: Record<string, unknown>) => set({ pasos: d.pasos.map((p, k) => (k === i ? ({ ...p, ...patch } as DraftStep) : p)) });
  const final = finalDraft(d);
  const parsed = automationSchema.safeParse(final);
  /** El nodo de cada paso (por su número) y el de cada error. */
  const stepNode = (i: number) => g.nodos.find((n) => n.clase === "paso" && n.paso === i)?.id ?? null;
  const nodeOfError = (key: string): string | null => {
    if (key.startsWith("cuando") || key === "si" || key.startsWith("si.")) return START;
    const step = key.match(/^pasos\.(\d+)/)?.[1];
    if (step !== undefined) return stepNode(Number(step));
    const k = key.match(/^grafo\.nodos\.(\d+)/)?.[1];
    return k !== undefined ? (g.nodos[Number(k)]?.id ?? null) : null;
  };
  const firstNode = (all: Record<string, string>) => Object.keys(all).map(nodeOfError).find((x) => x !== null) ?? null;
  // Vacía o con lo que le falta, empieza en el disparador (o en el nodo que lo pide); con un solo paso, en él.
  const [selected, setSelected] = useState<string | null>(() => (from?.falta && !parsed.success ? (firstNode(fieldErrors(parsed.error)) ?? START) : !d.pasos.length || from?.falta ? START : d.pasos.length === 1 ? stepNode(0) : null));
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia?.(NARROW).matches);
  const [mode, setMode] = useState<"lienzo" | "lista" | null>(null);
  const view = mode ?? (narrow ? "lista" : "lienzo");
  const [problem, setProblem] = useState<string | null>(null);
  /** Lo que se toque en la paleta va aquí (el «+» de un nodo, o su salida Sí o No); si no, después del nodo elegido. */
  const [addAfter, setAddAfter] = useState<Anchor | null>(null);
  const [paletteQuery, setPaletteQuery] = useState("");
  const pick = (id: string | null) => {
    setSelected(id);
    setAddAfter(null);
  };
  const [picked, setPicked] = useState<PickedItem[]>(() => (d.si?.items ?? []).map((id) => pickedStart.find((p) => p.id === id) ?? { id, titulo: "", estado: "" }));
  const [pickMode, setPickMode] = useState<"filtro" | "items">(() => ((d.si?.items ?? []).length ? "items" : "filtro"));
  const [board, setBoard] = useState<AzureBoard | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<SheetsView | null>(null);
  /** El espacio de Google Chat donde publica (null: sin conectar; undefined: aún no se sabe). */
  const [space, setSpace] = useState<{ nombre: string } | null | undefined>(undefined);
  /** La cuenta del área para Google Chat (lee el espacio y responde en los hilos). */
  const [area, setArea] = useState<AreaChatView["cuenta"] | undefined>(undefined);
  const [trying, setTrying] = useState(false);
  const [tryError, setTryError] = useState<string | null>(null);
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const [runsOpen, setRunsOpen] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const runsBtn = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLFormElement>(null);
  const [shown, setShown] = useState(() => Boolean(from?.falta));
  const errs: Record<string, string> = shown && !parsed.success ? fieldErrors(parsed.error) : {};
  const errOf = (prefix: string) => Object.entries(errs).find(([k]) => k === prefix || k.startsWith(`${prefix}.`))?.[1] ?? null;
  const err = (...keys: string[]) => keys.map((k) => errs[k]).find(Boolean) ?? null;
  /** El primer error de un nodo del lienzo. */
  const errOfNode = (id: string) => Object.entries(errs).find(([k]) => nodeOfError(k) === id)?.[1] ?? null;

  useEffect(() => {
    const m = window.matchMedia?.(NARROW);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    if (!problem) return;
    const t = setTimeout(() => setProblem(null), 6_000);
    return () => clearTimeout(t);
  }, [problem]);
  useEffect(() => {
    let gone = false;
    api.azureBoard("").then(
      (b) => !gone && setBoard(b),
      (e) => !gone && setBoardError((e as Error).message),
    );
    return () => {
      gone = true;
    };
  }, []);
  const needsSheets = (d.pasos.some((p) => SHEET_STEPS.has(p.tipo)) || d.cuando.tipo === "archivo") && !sheets;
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

  const needsArea = (d.cuando.tipo === "chat" || d.pasos.some((p) => p.tipo === "revisar_persona" || (p.tipo === "google_chat" && p.hilo === "responder"))) && area === undefined;
  useEffect(() => {
    if (!needsArea) return;
    let gone = false;
    api.areaChat().then(
      (v) => !gone && setArea(v.cuenta),
      () => !gone && setArea(null),
    );
    return () => {
      gone = true;
    };
  }, [needsArea]);
  const areaNote = area === null && (
    <p className="hours-note hours-note--warn">
      <Icon name="alert" size={14} /> Falta la cuenta del área para Google Chat: la conecta el admin o un líder en Conectores › Google Chat.
    </p>
  );
  const needsSpace = d.pasos.some((p) => stepWrites(p as never) === "chat") && space === undefined;
  useEffect(() => {
    if (!needsSpace) return;
    let gone = false;
    api.chatSpace().then(
      (v) => !gone && setSpace(v.espacio),
      () => !gone && setSpace(null),
    );
    return () => {
      gone = true;
    };
  }, [needsSpace]);
  const spaceNote = space === null && (
    <p className="hours-note hours-note--warn">
      <Icon name="alert" size={14} /> Aún no hay espacio de Google Chat: pega su enlace en Conectores › Google Chat, o pídele a tu líder que lo comparta con el equipo.
    </p>
  );
  const spaceHint = space ? `Se publica en «${space.nombre}» por su enlace, con tu nombre arriba.` : undefined;

  const people = (board?.personas ?? []).filter((p) => p.correo && p.correo !== board?.yo.correo).map((p) => ({ value: p.correo!, label: p.nombre }));
  const withCurrent = (opts: Array<{ value: string; label: string }>, v: string | undefined) => (v && !opts.some((o) => o.value === v) ? [...opts, { value: v, label: v }] : opts);
  const sprints = (board?.sprints ?? []).map((s) => ({ value: s.nombre, label: `${s.nombre}${s.actual ? " (actual)" : ""}` }));
  const phases = (Object.keys(PHASES) as WorkPhase[]).filter((p) => p !== "cerrado" || can.close).map((p) => ({ value: p, label: PHASES[p] }));
  const allPhases = (Object.keys(PHASES) as WorkPhase[]).map((p) => ({ value: p, label: PHASES[p] }));
  const nameOf = (id: string) => team.find((p) => p.id === id)?.nombre;
  const event = EVENT.has(d.cuando.tipo);
  const writes = d.pasos.some((p) => stepWrites(p as never));

  /** Abre la primera tarjeta con un error y lo muestra. */
  /** Elige el primer nodo con un error y lo muestra. */
  const showErrors = (all: Record<string, string>) => {
    setSelected(firstNode(all));
    requestAnimationFrame(() => body.current?.querySelector(".flow-inspector .field__error, .flow-inspector .flow-node-error")?.scrollIntoView({ block: "center" }));
  };
  const submit = () => {
    setShown(true);
    if (parsed.success) return onSave(final);
    showErrors(fieldErrors(parsed.error));
  };
  const tryIt = async () => {
    setShown(true);
    setTryError(null);
    setOverlay(null);
    if (!parsed.success) return showErrors(fieldErrors(parsed.error));
    setTrying(true);
    try {
      setOverlay({ tipo: "prueba", preview: await api.previewAutomation(final) });
    } catch (e) {
      setTryError((e as Error).message);
    } finally {
      setTrying(false);
    }
  };
  const loadRuns = async () => {
    if (!automationId) return;
    setRunsOpen(true);
    setRuns(null);
    setRuns(await api.automationRuns(automationId).catch(() => []));
  };
  const decide = async (decision: "aplicar" | "descartar") => {
    if (overlay?.tipo !== "corrida" || !onDecide) return;
    setDeciding(true);
    try {
      const r = await onDecide(overlay.run.id, decision);
      if (r) setOverlay({ tipo: "corrida", run: r });
    } finally {
      setDeciding(false);
    }
  };

  // ---- Cuando
  const choose = (c: TriggerChoice) => {
    if (c === choiceOf(d.cuando)) return setSelected(START);
    const w = c === "hora" ? newTrigger("semanal", d.cuando) : newTrigger(c, d.cuando);
    // Atender solicitudes va solo; al salir de «llega una solicitud», su paso se quita (y lo que solo va con Google Chat).
    if (c === "solicitud") {
      const next = layout({ ...d, cuando: w, pasos: [newStep("solicitud")], grafo: linearGraph(1) });
      setDraft(next);
      return setSelected(graphFor(next).nodos[0]?.id ?? START);
    }
    let next: Draft = { ...d, cuando: w };
    for (let i = d.pasos.length - 1; i >= 0; i--) {
      const p = d.pasos[i];
      if (p.tipo === "solicitud" || (c !== "chat" && p.tipo === "revisar_persona")) next = removeNode(next, stepNode(i) ?? "");
    }
    next = { ...next, pasos: next.pasos.map((p) => (c !== "chat" && p.tipo === "google_chat" && p.hilo === "responder" ? { ...p, hilo: "nuevo" as const } : p)) };
    setDraft(next);
    setSelected(START);
  };
  const w = d.cuando;
  const isLinked = (x: string) => Boolean(sheets?.hojas.some((h) => h.titulo === x));
  const whenFields = (
    <>
      <div className="auto-kinds flow-triggers" role="radiogroup" aria-label="Cuándo corre">
        {TRIGGERS.filter((t) => !t.leader || (can.teamView && multi)).map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={choiceOf(w) === t.id} className={`auto-kind ${choiceOf(w) === t.id ? "is-on" : ""}`} onClick={() => choose(t.id)}>
            <Icon name={t.icon} size={18} />
            <span>
              <strong>{t.title}</strong>
              <span>{t.text}</span>
            </span>
          </button>
        ))}
      </div>
      {(w.tipo === "una_vez" || w.tipo === "semanal") && (
        <>
          <Choice label="Cada cuánto" value={w.tipo} onChange={(t) => setWhen(newTrigger(t, w))} options={[{ value: "una_vez", label: "Una vez" }, { value: "semanal", label: "Se repite" }]} />
          {w.tipo === "semanal" && (
            <div className="field">
              <div className="auto-days" role="group" aria-label="Días">
                {DAYS.map((x, i) => (
                  <button key={x} type="button" aria-pressed={w.dias.includes(i + 1)} aria-label={x} className={w.dias.includes(i + 1) ? "is-on" : ""} onClick={() => setWhen({ ...w, dias: w.dias.includes(i + 1) ? w.dias.filter((y) => y !== i + 1) : [...w.dias, i + 1] })}>
                    {x.slice(0, 3)}
                  </button>
                ))}
                <Button size="sm" variant="ghost" type="button" onClick={() => setWhen({ ...w, dias: [1, 2, 3, 4, 5] })}>
                  Lunes a viernes
                </Button>
              </div>
              {err("cuando.dias") && <p className="field__error">{err("cuando.dias")}</p>}
            </div>
          )}
          <div className="form-grid">
            {w.tipo === "una_vez" && (
              <Field label="Día" error={err("cuando.dia")} hint={/^\d{4}-\d{2}-\d{2}$/.test(w.dia) ? dayNote(w.dia) : null}>
                {(id) => <Input id={id} type="date" value={w.dia} onChange={(e) => setWhen({ ...w, dia: e.target.value })} />}
              </Field>
            )}
            <Field label="Hora" error={err("cuando.hora")}>{(id) => <Input id={id} type="time" value={w.hora} onChange={(e) => setWhen({ ...w, hora: e.target.value })} />}</Field>
          </div>
          {w.tipo === "semanal" && <Switch checked={w.saltarFestivos !== false} onChange={(saltarFestivos) => setWhen({ ...w, saltarFestivos })} label="Saltar los festivos de Colombia" />}
        </>
      )}
      {(w.tipo === "cambio" || w.tipo === "nueva") && (
        <>
          <div className="form-grid">
            <Field label="Qué mirar">{(id) => <Select id={id} value={w.objeto ?? "task"} onChange={(objeto) => setWhen({ ...w, objeto })} options={[{ value: "task", label: "Tasks del sprint" }, { value: "hu", label: "HU del sprint" }]} />}</Field>
            {can.teamView && <Field label="De quién">{(id) => <Select id={id} value={w.persona ?? "yo"} onChange={(persona) => setWhen({ ...w, persona })} options={withCurrent([{ value: "yo", label: "Mías" }, { value: "equipo", label: "De mi equipo" }, ...people], w.persona)} />}</Field>}
            {w.tipo === "cambio" && <Field label="Cuando pase de">{(id) => <Select id={id} value={w.de ?? ""} onChange={(de) => setWhen({ ...w, de: de || undefined })} options={[{ value: "", label: "Cualquier estado" }, ...allPhases]} />}</Field>}
            {w.tipo === "cambio" && <Field label="A" error={err("cuando.a")}>{(id) => <Select id={id} value={w.a ?? ""} onChange={(a) => setWhen({ ...w, a: a || undefined })} options={[{ value: "", label: "Cualquier estado (o una nueva)" }, ...allPhases]} />}</Field>}
          </div>
          <p className="field__hint">Linky lo revisa cada pocos minutos, y en seguida si el cambio lo hizo Linky. Cada cambio corre una sola vez, con la HU o Task que lo disparó.</p>
        </>
      )}
      {w.tipo === "sprint" && (
        <div className="form-grid">
          <Field label="Cuándo">{(id) => <Select id={id} value={w.momento ?? "inicia"} onChange={(momento) => setWhen({ ...w, momento })} options={[{ value: "inicia", label: "El primer día del sprint" }, { value: "termina", label: "El último día del sprint" }]} />}</Field>
          <Field label="Hora" error={err("cuando.hora")}>{(id) => <Input id={id} type="time" value={w.hora} onChange={(e) => setWhen({ ...w, hora: e.target.value })} />}</Field>
        </div>
      )}
      {w.tipo === "regla" && (
        <Group label="Reglas del área" hint="Linky revisa tus Tasks del sprint cada media hora; corre con cada Task que empiece a incumplir una de ellas.">
          <Toggles label="Reglas del área" value={w.reglas as RuleTrigger[]} onChange={(reglas) => setWhen({ ...w, reglas })} options={(Object.keys(RULE_TRIGGERS) as RuleTrigger[]).map((k) => ({ value: k, label: `${k} · ${RULE_TRIGGERS[k]}` }))} />
          {err("cuando.reglas") && <p className="field__error">{err("cuando.reglas")}</p>}
        </Group>
      )}
      {w.tipo === "chat" && (
        <>
          {areaNote}
          <Group label="Qué pasa">
            <Choice label="Qué pasa" value={w.evento ?? "respuesta"} onChange={(evento) => setWhen({ ...w, evento })} options={[{ value: "respuesta", label: "Responden en un hilo" }, { value: "mencion", label: "Me mencionan" }, { value: "mensaje", label: "Escriben en el espacio" }]} />
          </Group>
          <div className="form-grid">
            {(w.evento ?? "respuesta") === "respuesta" &&
              (can.teamView ? (
                <Field label="En qué hilos">{(id) => <Select id={id} value={w.hilo ?? "revision"} onChange={(hilo) => setWhen({ ...w, hilo })} options={[{ value: "revision", label: "Los de la «Revisión Azure»" }, { value: "mios", label: "Los míos" }, { value: "cualquiera", label: "Cualquiera" }]} />}</Field>
              ) : null)}
            {can.teamView && <Field label="De quién">{(id) => <Select id={id} value={w.de ?? "cualquiera"} onChange={(de) => setWhen({ ...w, de })} options={[{ value: "cualquiera", label: "De cualquiera" }, { value: "equipo", label: "De mi equipo" }]} />}</Field>}
            <Field label="Solo si dice" error={err("cuando.contiene")} hint="Opcional: por ejemplo «corregí».">
              {(id) => <Input id={id} maxLength={200} value={w.contiene ?? ""} onChange={(e) => setWhen({ ...w, contiene: e.target.value })} />}
            </Field>
          </div>
          <p className="field__hint">
            {can.teamView ? "" : "Tus hilos: los que abriste, los que te mencionan o te hablan. "}Linky lee el espacio con la cuenta del área cada pocos minutos; cada mensaje corre una sola vez y nunca lo que escribiste tú o Linky. Las HU y Tasks que cite («#1234») son las del flujo.
          </p>
        </>
      )}
      {w.tipo === "archivo" && (
        <>
          {sheets && sheets.hojas.length > 0 && (
            <Group label="Hojas vinculadas">
              <Toggles label="Hojas vinculadas" value={(w.archivos ?? []).filter(isLinked)} onChange={(chosen) => setWhen({ ...w, archivos: [...chosen, ...(w.archivos ?? []).filter((x) => !isLinked(x))] })} options={sheets.hojas.map((h) => ({ value: h.titulo, label: h.titulo }))} />
            </Group>
          )}
          <Field label={sheets?.hojas.length ? "Otros archivos de Drive" : "Hojas o archivos de Drive"} error={err("cuando.archivos")} hint="Su enlace, uno por línea. Una hoja vinculada también va por su nombre.">
            {(id) => <ListArea id={id} value={(w.archivos ?? []).filter((x) => !isLinked(x))} onChange={(links) => setWhen({ ...w, archivos: [...(w.archivos ?? []).filter(isLinked), ...links] })} placeholder="https://docs.google.com/spreadsheets/d/…" />}
          </Field>
          <Field label="O una carpeta" hint="Opcional: su enlace. Corre cuando cambie o llegue un archivo a ella.">
            {(id) => <Input id={id} maxLength={500} value={w.carpeta ?? ""} onChange={(e) => setWhen({ ...w, carpeta: e.target.value })} placeholder="https://drive.google.com/drive/folders/…" />}
          </Field>
          <p className="field__hint">Linky mira su versión con tu Google cada pocos minutos; cada cambio corre una sola vez. En los pasos, «Nombre del archivo» y «Enlace del archivo» son los del que cambió.</p>
        </>
      )}
      {w.tipo === "correo" && (
        <>
          <div className="form-grid">
            <Field label="De" error={err("cuando.de")} hint="Su correo o parte de él.">{(id) => <Input id={id} maxLength={320} value={w.de ?? ""} onChange={(e) => setWhen({ ...w, de: e.target.value })} placeholder="mesa.ayuda@empresa.co" />}</Field>
            <Field label="El asunto contiene" error={err("cuando.asunto")}>{(id) => <Input id={id} maxLength={200} value={w.asunto ?? ""} onChange={(e) => setWhen({ ...w, asunto: e.target.value })} placeholder="Solicitud" />}</Field>
            <Field label="Con la etiqueta" error={err("cuando.etiqueta")} hint="Una etiqueta de tu Gmail.">{(id) => <Input id={id} maxLength={100} value={w.etiqueta ?? ""} onChange={(e) => setWhen({ ...w, etiqueta: e.target.value })} />}</Field>
          </div>
          <p className="field__hint">Solo lee el asunto, quién lo envía y sus etiquetas, nunca el contenido. Si el asunto trae el número de una HU o Task, los pasos se aplican a ella. Linky revisa tu correo cada pocos minutos; cada correo corre una sola vez.</p>
        </>
      )}
      {w.tipo === "solicitud" && <p className="field__hint">Corre cada vez que alguien de tu equipo te manda una solicitud en Mensajes. Su paso es atender la solicitud con tus criterios.</p>}
    </>
  );

  // ---- Si
  const si = { items: [] as number[], estados: [] as WorkPhase[], fecha: "cualquiera" as const, ...d.si };
  const chosen = pickMode === "items" && !event;
  const siFields = (
    <>
      {!event && (
        <Choice
          label="Cuáles"
          value={pickMode}
          onChange={(m) => {
            setPickMode(m);
            if (m === "filtro") {
              setPicked([]);
              setSi({ items: [] });
            }
          }}
          options={[{ value: "filtro", label: "Las que cumplan" }, { value: "items", label: "Elegirlas yo" }]}
        />
      )}
      {event && <p className="field__hint">Opcional: de las que disparen el flujo, solo las que cumplan esto.</p>}
      {chosen ? (
        <ItemPicker
          first={board}
          picked={picked}
          onChange={(p) => {
            setPicked(p);
            setSi({ items: p.map((x) => x.id) });
          }}
        />
      ) : (
        <>
          <div className="form-grid">
            <Field label="Qué">{(id) => <Select id={id} value={si.tipo ?? ""} onChange={(tipo) => setSi({ tipo: tipo || undefined })} options={[{ value: "", label: "HU y Tasks" }, { value: "task", label: "Tasks" }, { value: "hu", label: "HU" }]} />}</Field>
            <Field label="De quién">
              {(id) => <Select id={id} value={si.persona ?? (event ? "" : "yo")} onChange={(persona) => setSi({ persona: persona || undefined })} options={withCurrent([...(event ? [{ value: "", label: "De quien sea" }] : []), { value: "yo", label: "Mías" }, ...(can.teamView ? [{ value: "equipo", label: "De mi equipo" }, ...people] : [])], si.persona)} />}
            </Field>
            <Field label="Con fecha">
              {(id) => <Select id={id} value={si.fecha} onChange={(fecha) => setSi({ fecha })} options={[{ value: "cualquiera", label: "Cualquiera" }, { value: "inicia_hoy", label: "Empiezan ese día" }, { value: "entrega_hoy", label: "Entregan ese día" }, { value: "vencidas", label: "Vencidas" }]} />}
            </Field>
            <Field label="Del sprint">
              {(id) => <Select id={id} value={si.sprint ?? ""} onChange={(sprint) => setSi({ sprint: sprint || undefined })} options={withCurrent([{ value: "", label: event ? "El que sea" : "El que esté en curso" }, { value: "anterior", label: "El anterior" }, { value: "siguiente", label: "El siguiente" }, ...sprints], si.sprint)} />}
            </Field>
          </div>
          <Group label="En estado">
            <Toggles label="En estado" value={si.estados} onChange={(estados) => setSi({ estados })} options={allPhases} />
          </Group>
          <details className="auto-more" open={Boolean(si.etiqueta || si.titulo || si.proyecto)}>
            <summary>Más condiciones</summary>
            <div className="form-grid">
              <Field label="Con la etiqueta" error={err("si.etiqueta")}>{(id) => <Input id={id} maxLength={100} value={si.etiqueta ?? ""} onChange={(e) => setSi({ etiqueta: e.target.value || undefined })} />}</Field>
              <Field label="El título contiene">{(id) => <Input id={id} maxLength={200} value={si.titulo ?? ""} onChange={(e) => setSi({ titulo: e.target.value || undefined })} />}</Field>
              <Field label="Del proyecto">{(id) => <Input id={id} maxLength={120} value={si.proyecto ?? ""} onChange={(e) => setSi({ proyecto: e.target.value || undefined })} placeholder={board?.proyecto ?? ""} />}</Field>
            </div>
          </details>
        </>
      )}
      {errOf("si") && <p className="field__error">{errOf("si")}</p>}
    </>
  );

  // ---- Entonces: los campos de cada paso
  /** Los datos del flujo que un paso puede usar: los del disparador y los que dejan los pasos de antes. */
  /** Los pasos de los nodos anteriores a un paso en el lienzo (los que corren antes que él en su camino). */
  const stepsBefore = (i: number): DraftStep[] => {
    const id = stepNode(i);
    return (id ? ancestors(g, id) : []).flatMap((x) => {
      const n = nodeAt(g, x);
      return n?.clase === "paso" && d.pasos[n.paso] ? [d.pasos[n.paso]] : [];
    });
  };
  const flowTokens = (i: number): Array<[string, string]> => {
    const before = stepsBefore(i);
    const out: Array<[string, string]> = [];
    if (w.tipo === "archivo" || before.some((p) => FILE_STEPS.has(p.tipo))) out.push(["{enlace}", FLOW_TOKENS["{enlace}"]], ["{nombre}", FLOW_TOKENS["{nombre}"]]);
    if (w.tipo === "correo") out.push(["{remitente}", FLOW_TOKENS["{remitente}"]], ["{asunto}", FLOW_TOKENS["{asunto}"]]);
    for (const r of before) {
      if (r.tipo !== "hoja_leer") continue;
      const tab = sheets?.hojas.find((h) => h.titulo === r.hoja)?.pestanas.find((x) => !r.pestana || x.nombre === r.pestana);
      const cols = (tab?.columnas ?? []).filter((c) => c.trim()).slice(0, 8);
      if (cols.length) cols.forEach((c) => out.push([`{fila:${c}}`, `Fila: ${c}`]));
      else out.push(["{fila:Columna}", "Fila leída"]);
    }
    out.push(["{hoy}", FLOW_TOKENS["{hoy}"]]);
    return out.filter(([t], k) => out.findIndex(([x]) => x === t) === k);
  };
  /** Las hojas vinculadas: elegir una y su pestaña (o escribir su nombre o enlace si aún no hay). Sin `pestana`, solo la hoja. */
  const sheetPick = (p: { hoja: string; pestana?: string }, up: (patch: Record<string, unknown>) => void, e: (k: string) => string | null) => {
    const sheet = sheets?.hojas.find((h) => h.titulo === p.hoja);
    return (
      <>
        {sheets && !sheets.hojas.length && (
          <p className="hours-note hours-note--warn">
            <Icon name="alert" size={14} /> Aún no tienes hojas vinculadas: vincúlala con su enlace en Conectores › Google › Hojas de cálculo.
          </p>
        )}
        <div className="form-grid">
          <Field label="Hoja" error={e("hoja")}>
            {(id) => (sheets?.hojas.length ? <Select id={id} value={p.hoja} onChange={(hoja) => up({ hoja, ...(p.pestana !== undefined ? { pestana: "" } : {}) })} options={withCurrent([{ value: "", label: "Elige una hoja" }, ...sheets.hojas.map((h) => ({ value: h.titulo, label: h.titulo }))], p.hoja)} /> : <Input id={id} value={p.hoja} maxLength={300} onChange={(ev) => up({ hoja: ev.target.value })} placeholder="Nombre o enlace de la hoja" />)}
          </Field>
          {p.pestana !== undefined && (
            <Field label="Pestaña">
              {(id) => (sheet ? <Select id={id} value={p.pestana ?? ""} onChange={(pestana) => up({ pestana })} options={withCurrent([{ value: "", label: sheet.pestanas.length > 1 ? "Elige una pestaña" : (sheet.pestanas[0]?.nombre ?? "La única") }, ...(sheet.pestanas.length > 1 ? sheet.pestanas.map((x) => ({ value: x.nombre, label: x.nombre })) : [])], p.pestana)} /> : <Input id={id} value={p.pestana ?? ""} maxLength={120} onChange={(ev) => up({ pestana: ev.target.value })} />)}
            </Field>
          )}
        </div>
      </>
    );
  };
  /** Las columnas de la pestaña elegida, por su título. */
  const columnsOf = (p: { hoja: string; pestana?: string }) => {
    const sheet = sheets?.hojas.find((h) => h.titulo === p.hoja);
    const tab = sheet?.pestanas.find((x) => x.nombre === p.pestana) ?? (sheet?.pestanas.length === 1 ? sheet.pestanas[0] : undefined);
    return (tab?.columnas ?? []).filter((c) => c.trim()).map((c) => ({ value: c, label: c }));
  };
  const columnField = (columns: Array<{ value: string; label: string }>, label: string, value: string, onChange: (v: string) => void, error?: string | null) => (
    <Field label={label} error={error} hint={columns.length ? undefined : "El título de la columna o su letra (O, P…)."}>
      {(id) => (columns.length ? <Select id={id} value={value} onChange={onChange} options={withCurrent([{ value: "", label: "Elige una columna" }, ...columns], value)} /> : <Input id={id} value={value} maxLength={120} onChange={(ev) => onChange(ev.target.value)} />)}
    </Field>
  );

  const stepFields = (p: DraftStep, i: number) => {
    const e = (k: string) => (k ? err(`pasos.${i}.${k}`) : err(`pasos.${i}`));
    const up = (patch: Record<string, unknown>) => setStep(i, patch);
    const flow = flowTokens(i);
    const text = (label: string, key: string, value: string | undefined, opts: { rows?: number; max?: number; placeholder?: string; tokens?: boolean; hint?: string } = {}) => (
      <>
        <Field label={label} error={e(key)} hint={opts.hint}>
          {(id) => <TextArea id={id} rows={opts.rows ?? 2} maxLength={opts.max ?? 2000} value={value ?? ""} onChange={(ev) => up({ [key]: ev.target.value })} placeholder={opts.placeholder} />}
        </Field>
        {opts.tokens && <Tokens chat={w.tipo === "chat"} flow={flow} onAdd={(t) => up({ [key]: addToken(value, t) })} />}
      </>
    );
    /** Una línea de texto (nombre, asunto, enlace). */
    const line = (label: string, key: string, value: string | undefined, opts: { max?: number; placeholder?: string; tokens?: boolean; hint?: string } = {}) => (
      <>
        <Field label={label} error={e(key)} hint={opts.hint}>
          {(id) => <Input id={id} maxLength={opts.max ?? 500} value={value ?? ""} onChange={(ev) => up({ [key]: ev.target.value })} placeholder={opts.placeholder} />}
        </Field>
        {opts.tokens && <Tokens flow={flow} onAdd={(t) => up({ [key]: addToken(value, t) })} />}
      </>
    );
    /** Un archivo: el del paso anterior (o el que cambió) o uno por su enlace. */
    const fileField = (label: string, key: string, value: string | undefined) => (
      <>
        <Field label={label}>
          {(id) => <Select id={id} value={value === "{archivo}" ? "{archivo}" : "otro"} onChange={(v) => up({ [key]: v === "{archivo}" ? "{archivo}" : "" })} options={[{ value: "{archivo}", label: w.tipo === "archivo" && !stepsBefore(i).some((x) => FILE_STEPS.has(x.tipo)) ? "El que cambió" : "El del paso anterior" }, { value: "otro", label: "Otro, por su enlace" }]} />}
        </Field>
        {value !== "{archivo}" && line("Enlace del archivo", key, value, { placeholder: "https://docs.google.com/…" })}
      </>
    );
    const folderField = (key: string, value: string | undefined, opts: { label?: string; optional?: boolean } = {}) =>
      line(opts.label ?? "Carpeta", key, value, { placeholder: "https://drive.google.com/drive/folders/…", hint: opts.optional ? "Opcional: su enlace. Vacía, la misma del original (o tu unidad)." : "Su enlace. {carpeta} es la que creó un paso anterior." });
    /** A quién: líder, equipo, la persona de cada una, quien escribió, y correos. */
    const whoField = (label: string, key: string, value: string[], hint: string) => (
      <>
        <Group label={label}>
          <Toggles label={label} value={value.filter(isWho)} onChange={(chosen) => up({ [key]: [...chosen, ...value.filter((x) => !isWho(x))] })} options={WHO.filter((o) => (!o.leader || can.teamView) && (!o.mail || w.tipo === "correo")).map(({ value: v, label: l }) => ({ value: v, label: l }))} />
        </Group>
        <Field label="Y estos correos" error={e(key)} hint={hint}>
          {(id) => <ListArea id={id} value={value.filter((x) => !isWho(x))} onChange={(mails) => up({ [key]: [...value.filter(isWho), ...mails] })} placeholder="ana.perez@empresa.co" />}
        </Field>
      </>
    );
    const docs = (["horas", ...(can.teamView ? ["horas_equipo"] : []), "evidencia"] as LinkyDoc[]).map((x) => ({ value: x, label: LINKY_DOC_LABEL[x] }));
    const num = (label: string, key: string, value: number | undefined, hint?: string) => (
      <Field label={label} error={e(key)} hint={hint}>
        {(id) => <Input id={id} type="number" min={0} step={0.5} inputMode="decimal" value={value ?? ""} onChange={(ev) => up({ [key]: ev.target.value === "" ? undefined : Number(ev.target.value) })} />}
      </Field>
    );
    const dayPick = (label: string, value: string | undefined, none: string) => (
      <Field label={label} error={e("dia")}>
        {(id) => <Select id={id} value={value ?? ""} onChange={(dia) => up({ dia: dia || undefined })} options={withCurrent([{ value: "", label: none }, { value: "hoy", label: "El día en que corre" }, { value: "siguiente_habil", label: "El día hábil siguiente" }], value)} />}
      </Field>
    );
    switch (p.tipo) {
      case "estado":
        return <Field label="Pasar a" error={e("a")}>{(id) => <Select id={id} value={p.a} onChange={(a) => up({ a })} options={phases} />}</Field>;
      case "entregar":
        return (
          <>
            {text("Evidencia", "evidencia", p.evidencia, { placeholder: "Artefactos: el enlace o lo que se entregó", tokens: true, hint: "Queda como comentario en Azure. Un enlace o una línea «Artefactos» cuenta como evidencia." })}
            <div className="form-grid">{num("Horas reales", "horas", p.horas, "Opcional: las horas completadas.")}</div>
          </>
        );
      case "asignar":
        return can.teamWrites ? (
          <Field label="Asignar a" error={e("persona")}>{(id) => <Select id={id} value={p.persona} onChange={(persona) => up({ persona })} options={withCurrent([{ value: "yo", label: "A mí" }, ...people], p.persona)} />}</Field>
        ) : (
          <p className="field__hint">Con tu rol se asignan a ti.</p>
        );
      case "mover":
        return <Field label="Al sprint" error={e("sprint")}>{(id) => <Select id={id} value={p.sprint} onChange={(sprint) => up({ sprint })} options={withCurrent([{ value: "siguiente", label: "El siguiente" }, { value: "actual", label: "El que esté en curso" }, ...sprints], p.sprint)} />}</Field>;
      case "fechas":
        return (
          <>
            <div className="form-grid">
              {dayPick("Día de inicio y entrega", p.dia, "No cambiar")}
              {num("Horas estimadas", "estimado", p.estimado)}
              {num("Horas completadas", "hechas", p.hechas)}
            </div>
            {e("") && <p className="field__error">{e("")}</p>}
          </>
        );
      case "crear_task":
        return (
          <>
            <Field label="Título de la Task" error={e("titulo")}>{(id) => <Input id={id} maxLength={250} value={p.titulo} onChange={(ev) => up({ titulo: ev.target.value })} placeholder="Revisar {titulo}" />}</Field>
            <Tokens onAdd={(t) => up({ titulo: addToken(p.titulo, t) })} />
            <div className="form-grid">
              <Field label="En la HU" hint="Vacío: la HU de cada HU o Task del flujo.">{(id) => <Input id={id} type="number" min={1} value={p.hu ?? ""} onChange={(ev) => up({ hu: ev.target.value ? Number(ev.target.value) : undefined })} placeholder="Su HU" />}</Field>
              {num("Horas estimadas", "horas", p.horas)}
              {dayPick("Día", p.dia, "El de siempre")}
              {can.teamWrites && <Field label="Para">{(id) => <Select id={id} value={p.persona ?? ""} onChange={(persona) => up({ persona: persona || undefined })} options={withCurrent([{ value: "", label: "Para mí" }, ...people], p.persona)} />}</Field>}
            </div>
          </>
        );
      case "crear_hu":
        return (
          <>
            <Field label="Título de la HU" error={e("titulo")} hint="Con el formato de tu área (p. ej. HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>).">{(id) => <Input id={id} maxLength={250} value={p.titulo} onChange={(ev) => up({ titulo: ev.target.value })} />}</Field>
            {text("Descripción", "descripcion", p.descripcion, { rows: 3, max: 4000 })}
            <div className="form-grid">
              <Field label="En el sprint">{(id) => <Select id={id} value={p.sprint ?? "actual"} onChange={(sprint) => up({ sprint })} options={withCurrent([{ value: "actual", label: "El que esté en curso" }, { value: "siguiente", label: "El siguiente" }, ...sprints], p.sprint)} />}</Field>
              <Field label="Bajo la Feature" hint="Opcional.">{(id) => <Input id={id} type="number" min={1} value={p.feature ?? ""} onChange={(ev) => up({ feature: ev.target.value ? Number(ev.target.value) : undefined })} />}</Field>
            </div>
          </>
        );
      case "clonar_hu":
        return (
          <>
            <Field label="Al sprint" error={e("sprint")}>{(id) => <Select id={id} value={p.sprint ?? "siguiente"} onChange={(sprint) => up({ sprint })} options={withCurrent([{ value: "siguiente", label: "El siguiente" }, { value: "actual", label: "El que esté en curso" }, ...sprints], p.sprint)} />}</Field>
            <Switch checked={p.conTasks !== false} onChange={(conTasks) => up({ conTasks })} label="Con sus Tasks pendientes" />
            <p className="field__hint">Copia la HU de cada HU o Task del flujo; cada Task queda en el mismo día hábil del nuevo sprint.</p>
          </>
        );
      case "comentar":
        return text("Comentario", "texto", p.texto, { tokens: true, placeholder: "Revisado por {persona}" });
      case "etiquetar":
        return (
          <>
            <div className="form-grid">
              <Field label="Poner" hint="Separadas por coma." error={e("poner")}>{(id) => <Input id={id} value={(p.poner ?? []).join(", ")} onChange={(ev) => up({ poner: splitTags(ev.target.value) })} />}</Field>
              <Field label="Quitar" hint="Separadas por coma." error={e("quitar")}>{(id) => <Input id={id} value={(p.quitar ?? []).join(", ")} onChange={(ev) => up({ quitar: splitTags(ev.target.value) })} />}</Field>
            </div>
            {e("") && <p className="field__error">{e("")}</p>}
          </>
        );
      case "cerrar":
        return <p className="field__hint">Pasa a Cerrado cada HU o Task del flujo (lo entregado y revisado).</p>;
      case "cerrar_listas":
        return <p className="field__hint">Las de tu etiqueta que la «Revisión Azure» da como listas para cerrar: entregadas y cumpliendo todas las reglas. Prepara la vista previa y siempre espera tu permiso.</p>;
      case "crear_sprint":
        return <p className="field__hint">Sigue al último sprint del proyecto, con su misma duración y en su misma carpeta. Si ya existe uno después del actual, no crea otro. Después, «Clonar la HU» al sprint siguiente lleva las HU de tu equipo.</p>;
      case "sin_tasks":
        return (
          <>
            <p className="muted small">{can.teamView ? "Mira las Tasks del sprint de cada persona de tu equipo y le recuerda a quien no tenga ninguna para hoy." : "Mira tus Tasks del sprint y te avisa si no tienes ninguna para hoy."} Los sábados, domingos y festivos no recuerda.</p>
            {text("Texto", "texto", p.texto, { max: 500 })}
            <Group label="Dónde">
              <Choice label="Dónde" value={p.donde ?? "linky"} onChange={(donde) => up({ donde })} options={[{ value: "linky", label: can.teamView ? "Un mensaje en Linky" : "Un aviso para mí" }, { value: "chat", label: "En el espacio, mencionando" }, { value: "ambos", label: "Las dos" }]} />
            </Group>
            {p.donde && p.donde !== "linky" && spaceNote}
          </>
        );
      case "informe_horas":
        return (
          <>
            <p className="muted small">De lunes a hoy: las horas completadas en Azure, las de Ripor y las de la jornada, y los días por revisar. Solo lee.</p>
            <div className="form-grid">
              {can.teamView && <Field label="De quién">{(id) => <Select id={id} value={p.alcance ?? "yo"} onChange={(alcance) => up({ alcance })} options={[{ value: "yo", label: "Mías" }, { value: "equipo", label: "De mi equipo" }]} />}</Field>}
              <Field label="Dónde">{(id) => <Select id={id} value={p.donde ?? "linky"} onChange={(donde) => up({ donde })} options={[{ value: "linky", label: "Un aviso para mí" }, { value: "chat", label: "En el espacio de Google Chat" }]} />}</Field>
            </div>
            {p.donde === "chat" && spaceNote}
          </>
        );
      case "plan":
        return (
          <div className="auto-flow">
            <p>
              <Icon name="rows" size={15} /> Si una Task tuya no tiene fila, la agrega bajo el Hito de su HU, con el formato y las fórmulas de las demás.
            </p>
            <p>
              <Icon name="calendar" size={15} /> Pone en cada semana el código de su estado (planeado, en curso, terminado o atrasado), los que definió tu líder.
            </p>
            <p>
              <Icon name="tag" size={15} /> Escribe el número de la Task en Observación. Lo demás de tu pestaña no lo toca.
            </p>
          </div>
        );
      case "hoja": {
        const columns = columnsOf(p);
        const column = (label: string, value: string, onChange: (v: string) => void, error?: string | null) => columnField(columns, label, value, onChange, error);
        const buscar = { contiene: "{numero}", ...p.buscar };
        return (
          <>
            {sheetPick({ hoja: p.hoja, pestana: p.pestana ?? "" }, up, e)}
            <div className="form-grid">
              <Field label="Solo si está en">{(id) => <Select id={id} value={p.solo ?? ""} onChange={(solo) => up({ solo: solo || undefined })} options={[{ value: "", label: "Cualquier estado" }, ...allPhases]} />}</Field>
            </div>
            <div className="form-grid">
              {column("Busca la fila donde la columna", buscar.columna, (columna) => up({ buscar: { ...buscar, columna } }), e("buscar.columna"))}
              <Field label="Contenga">{(id) => <Select id={id} value={buscar.contiene} onChange={(contiene) => up({ buscar: { ...buscar, contiene } })} options={withCurrent([{ value: "{numero}", label: "Su número" }, { value: "{titulo}", label: "Su título" }], buscar.contiene)} />}</Field>
            </div>
            {p.poner.map((x, k) => (
              <div className="form-grid" key={k}>
                {column(k ? "Y en la columna" : "Pon en la columna", x.columna, (columna) => up({ poner: p.poner.map((y, j) => (j === k ? { ...y, columna } : y)) }), k ? null : e("poner"))}
                <Field label="El valor" hint={k ? undefined : "{numero}, {titulo} y {estado} se cambian por los de cada una."}>{(id) => <Input id={id} value={x.valor} maxLength={500} onChange={(ev) => up({ poner: p.poner.map((y, j) => (j === k ? { ...y, valor: ev.target.value } : y)) })} />}</Field>
              </div>
            ))}
            {p.poner.length < 3 && (
              <Button size="sm" variant="ghost" type="button" icon="plus" onClick={() => up({ poner: [...p.poner, { columna: "", valor: "" }] })}>
                Otra columna
              </Button>
            )}
          </>
        );
      }
      case "pestanas":
        return (
          <Group label="Personas" hint={(p.personas ?? []).length ? undefined : "Sin marcar a nadie, crea la de quien de tu equipo aún no tenga."}>
            <Toggles label="Personas" value={p.personas ?? []} onChange={(personas) => up({ personas })} options={team.map((x) => ({ value: x.id, label: x.nombre }))} />
            {!team.length && <span className="muted small">Aún no tienes personas a cargo.</span>}
          </Group>
        );
      case "hoja_leer": {
        const buscar = p.buscar;
        return (
          <>
            {sheetPick({ hoja: p.hoja, pestana: p.pestana ?? "" }, up, e)}
            <div className="form-grid">
              {columnField(columnsOf(p), "Busca la fila donde la columna", buscar.columna, (columna) => up({ buscar: { ...buscar, columna } }), e("buscar.columna"))}
              <Field label="Contenga" error={e("buscar.contiene")} hint="Un número de Task, el nombre de una persona o lo que digas.">{(id) => <Input id={id} maxLength={300} value={buscar.contiene} onChange={(ev) => up({ buscar: { ...buscar, contiene: ev.target.value } })} />}</Field>
            </div>
            <Tokens flow={flow} onAdd={(t) => up({ buscar: { ...buscar, contiene: addToken(buscar.contiene, t) } })} />
            <p className="field__hint">Solo lee. Los valores de esa fila quedan para los pasos siguientes («Fila: …» en sus textos).</p>
          </>
        );
      }
      case "hoja_fila": {
        const columns = columnsOf(p);
        return (
          <>
            {sheetPick({ hoja: p.hoja, pestana: p.pestana ?? "" }, up, e)}
            {p.valores.map((x, k) => (
              <div className="form-grid" key={k}>
                {columnField(columns, k ? "Y en la columna" : "En la columna", x.columna, (columna) => up({ valores: p.valores.map((y, j) => (j === k ? { ...y, columna } : y)) }), k ? null : e("valores"))}
                <Field label="El valor" hint={k ? undefined : "{numero}, {titulo}, {persona} y los datos del flujo se cambian por los suyos."}>{(id) => <Input id={id} value={x.valor} maxLength={500} onChange={(ev) => up({ valores: p.valores.map((y, j) => (j === k ? { ...y, valor: ev.target.value } : y)) })} />}</Field>
              </div>
            ))}
            {p.valores.length < 20 && (
              <Button size="sm" variant="ghost" type="button" icon="plus" onClick={() => up({ valores: [...p.valores, { columna: "", valor: "" }] })}>
                Otra columna
              </Button>
            )}
            <p className="field__hint">La fila va al final de la pestaña; una por cada HU o Task si los valores usan sus datos.</p>
          </>
        );
      }
      case "pestana": {
        const sheet = sheets?.hojas.find((h) => h.titulo === p.hoja);
        return (
          <>
            {sheetPick({ hoja: p.hoja }, up, e)}
            <div className="form-grid">
              <Field label="Pestaña modelo" error={e("modelo")}>
                {(id) => (sheet ? <Select id={id} value={p.modelo} onChange={(modelo) => up({ modelo })} options={withCurrent([{ value: "", label: "Elige la modelo" }, ...sheet.pestanas.map((x) => ({ value: x.nombre, label: x.nombre }))], p.modelo)} /> : <Input id={id} value={p.modelo} maxLength={120} onChange={(ev) => up({ modelo: ev.target.value })} />)}
              </Field>
            </div>
            {line("Nombre de la pestaña nueva", "nombre", p.nombre, { max: 100, tokens: true, placeholder: "Semana {hoy}" })}
            <p className="field__hint">En una hoja que vinculaste tú. Las pestañas del plan de cada persona las crea el líder con «Crear las pestañas del plan».</p>
          </>
        );
      }
      case "drive_crear":
        return (
          <>
            {line("Plantilla", "plantilla", p.plantilla, { placeholder: "https://docs.google.com/document/d/…", hint: "El enlace de un Doc, una hoja de Google o un Excel de Drive." })}
            {line("Nombre del archivo nuevo", "nombre", p.nombre, { max: 200, tokens: true, placeholder: "Acta {titulo}" })}
            {folderField("carpeta", p.carpeta, { optional: true })}
            <Group label="Textos que se reemplazan" hint="En un Doc o una hoja de Google: cada texto de la plantilla (como {{persona}}) se cambia por su valor.">
              {(p.reemplazos ?? []).map((x, k) => (
                <div className="form-grid" key={k}>
                  <Field label="Busca">{(id) => <Input id={id} maxLength={100} value={x.buscar} onChange={(ev) => up({ reemplazos: (p.reemplazos ?? []).map((y, j) => (j === k ? { ...y, buscar: ev.target.value } : y)) })} placeholder="{{persona}}" />}</Field>
                  <Field label="Pone">{(id) => <Input id={id} maxLength={1000} value={x.poner} onChange={(ev) => up({ reemplazos: (p.reemplazos ?? []).map((y, j) => (j === k ? { ...y, poner: ev.target.value } : y)) })} placeholder="{persona}" />}</Field>
                </div>
              ))}
              {(p.reemplazos ?? []).length < 20 && (
                <Button size="sm" variant="ghost" type="button" icon="plus" onClick={() => up({ reemplazos: [...(p.reemplazos ?? []), { buscar: "", poner: "" }] })}>
                  Otro texto
                </Button>
              )}
            </Group>
          </>
        );
      case "drive_copiar":
        return (
          <>
            {line("Archivo", "archivo", p.archivo, { placeholder: "https://docs.google.com/…", hint: "Su enlace. {archivo} es el del paso anterior." })}
            {line("Nombre de la copia", "nombre", p.nombre, { max: 200, tokens: true, hint: "Opcional: vacío, «Copia de» y su nombre." })}
            {folderField("carpeta", p.carpeta, { optional: true })}
          </>
        );
      case "drive_mover":
        return (
          <>
            {fileField("Qué archivo", "archivo", p.archivo)}
            {folderField("carpeta", p.carpeta, { label: "A la carpeta" })}
          </>
        );
      case "drive_renombrar":
        return (
          <>
            {fileField("Qué archivo", "archivo", p.archivo)}
            {line("Nombre nuevo", "nombre", p.nombre, { max: 200, tokens: true })}
          </>
        );
      case "drive_compartir":
        return (
          <>
            {fileField("Qué archivo", "archivo", p.archivo)}
            {whoField("Con", "con", p.con ?? [], can.teamView ? "Uno por línea. Puedes compartir fuera de tu equipo: siempre te pregunta antes." : "Compañeros de tu área, uno por línea. Fuera de tu equipo lo comparte tu líder.")}
            <Group label="Pueden">
              <Choice label="Pueden" value={p.rol ?? "lector"} onChange={(rol) => up({ rol })} options={DRIVE_ROLES.map((r) => ({ value: r, label: DRIVE_ROLE_LABEL[r].replace(/^puede /, "") }))} />
            </Group>
            <Switch checked={Boolean(p.avisar)} onChange={(avisar) => up({ avisar })} label="Avisarles por correo" />
          </>
        );
      case "drive_subir":
        return (
          <>
            <div className="form-grid">
              <Field label="Documento" error={e("documento")}>{(id) => <Select id={id} value={p.documento} onChange={(documento) => up({ documento })} options={withCurrent(docs, p.documento)} />}</Field>
              <Field label="Formato">{(id) => <Select id={id} value={p.formato ?? "xlsx"} onChange={(formato) => up({ formato })} options={[{ value: "xlsx", label: "Excel" }, { value: "pdf", label: "PDF" }]} />}</Field>
            </div>
            {folderField("carpeta", p.carpeta, { label: "A la carpeta" })}
            {line("Nombre", "nombre", p.nombre, { max: 200, tokens: true, hint: p.documento === "evidencia" ? "Opcional: vacío, el número y el título de cada Task." : "Opcional: vacío, el informe y su sprint." })}
            <p className="field__hint">{p.documento === "evidencia" ? "Uno por cada Task del flujo, con su evidencia, horas y enlaces de Azure." : "Lo arma Linky con las horas de Azure y Ripor, como en Informes."} Su enlace queda para los pasos siguientes.</p>
          </>
        );
      case "drive_buscar":
        return (
          <>
            {line("Nombre del archivo", "nombre", p.nombre, { max: 200, tokens: true, placeholder: "Plan de trabajo" })}
            {folderField("carpeta", p.carpeta, { label: "En la carpeta", optional: true })}
            <p className="field__hint">Solo lee. Su enlace y su nombre quedan para los pasos siguientes.</p>
          </>
        );
      case "drive_carpeta":
        return (
          <>
            {folderField("padre", p.padre, { label: "Dentro de la carpeta" })}
            {line("Nombre de la carpeta", "nombre", p.nombre, { max: 200, tokens: true, placeholder: "Entregas del sprint" })}
          </>
        );
      case "correo":
        return (
          <>
            {whoField("Para", "para", p.para ?? [], can.teamView ? "Uno por línea." : "Compañeros de tu área, uno por línea.")}
            <Field label="Con copia a" error={e("cc")} hint="Opcional, uno por línea.">
              {(id) => <ListArea id={id} value={p.cc ?? []} onChange={(cc) => up({ cc })} />}
            </Field>
            {line("Asunto", "asunto", p.asunto, { max: 250, tokens: true, placeholder: "Informe de horas del equipo" })}
            {text("Mensaje", "cuerpo", p.cuerpo, { rows: 5, max: 10000, tokens: true, placeholder: "Hola, adjunto el informe de la semana." })}
            <div className="form-grid">
              <Field label="Adjunto">{(id) => <Select id={id} value={p.adjunto ?? "ninguno"} onChange={(adjunto) => up({ adjunto })} options={withCurrent([{ value: "ninguno", label: "Sin adjunto" }, ...docs], p.adjunto)} />}</Field>
              {p.adjunto && p.adjunto !== "ninguno" && <Field label="Formato">{(id) => <Select id={id} value={p.formato ?? "pdf"} onChange={(formato) => up({ formato })} options={[{ value: "pdf", label: "PDF" }, { value: "xlsx", label: "Excel" }]} />}</Field>}
            </div>
            {can.teamView && line("Enviar como", "como", p.como, { max: 320, placeholder: "area.datos@empresa.co", hint: "Opcional: la dirección del área que tienes en Gmail como «Enviar como»." })}
            <p className="field__hint">Sale de tu Gmail. Antes de enviar te pide permiso, según tu modo.</p>
          </>
        );
      case "recordar":
        return text("Texto del aviso", "texto", p.texto, { max: 500, tokens: true, placeholder: "Subir la evidencia de {titulo}" });
      case "mensaje":
        return (
          <>
            <Field label="Para" error={e("para")}>
              {(id) => <Select id={id} value={p.para} onChange={(para) => up({ para })} options={[{ value: "lider", label: "Mi líder" }, ...(can.teamView ? [{ value: "equipo", label: "Todo mi equipo" }] : []), { value: "su_persona", label: "La persona de cada HU o Task" }, ...team.map((x) => ({ value: x.id, label: x.nombre }))]} />}
            </Field>
            {text("Mensaje", "texto", p.texto, { tokens: true, placeholder: "La Task {numero} «{titulo}» quedó en {estado}." })}
          </>
        );
      case "revision":
        return (
          <>
            <p className="muted small">Revisa en Azure las reglas del área para cada persona de tu equipo y arma cada mensaje: el de cada persona, tus listas para cerrar y el general. No cambia nada en Azure.</p>
            <Group label="Qué hace con los mensajes">
              <Choice label="Qué hace con los mensajes" value={p.publicar ? "si" : "no"} onChange={(v) => up({ publicar: v === "si" })} options={[{ value: "no", label: "Dejarlos para revisar" }, { value: "si", label: "Publicarlos en el espacio" }]} />
            </Group>
            {p.publicar && (
              <>
                {spaceNote}
                <p className="field__hint">{spaceHint ? `${spaceHint} ` : ""}Cada persona recibe el suyo en su propio hilo, para que responda ahí cuando corrija. Lo ya publicado ese día no se repite.</p>
              </>
            )}
          </>
        );
      case "google_chat":
        return (
          <>
            {p.hilo === "responder" ? areaNote : spaceNote}
            {w.tipo === "chat" && (
              <Group label="Dónde">
                <Choice label="Dónde" value={p.hilo ?? "nuevo"} onChange={(hilo) => up({ hilo })} options={[{ value: "responder", label: "En el hilo del mensaje" }, { value: "nuevo", label: "Un mensaje nuevo" }]} />
              </Group>
            )}
            {text("Mensaje", "texto", p.texto, { rows: 3, max: 4000, tokens: true, placeholder: w.tipo === "chat" ? "Gracias, {autor}: ya lo reviso." : "Entregué la {numero} «{titulo}».", hint: p.hilo === "responder" ? "Sale con la cuenta del área, con tu nombre arriba." : (spaceHint ?? "Si usa los datos de cada HU o Task, sale un mensaje por cada una.") })}
            <Switch checked={Boolean(p.mencionar)} onChange={(mencionar) => up({ mencionar })} label={w.tipo === "chat" ? "Mencionar a quien escribió" : "Mencionar a la persona de cada HU o Task"} />
          </>
        );
      case "revisar_persona":
        return (
          <>
            {areaNote}
            <p className="muted small">
              {can.teamView ? "Si quien escribió es de tu equipo, vuelve a armar su «Revisión Azure»; si eres tú, revisa tus reglas." : "Si quien escribió eres tú, vuelve a revisar tus reglas del área."} Le responde en el mismo hilo, mencionándole: que quedó al día o lo que sigue faltando. Solo lee Azure.
            </p>
            {text("Si quedó al día", "alDia", p.alDia, { max: 500, placeholder: "Quedó al día. ¡Gracias!" })}
          </>
        );
      case "pedido": {
        const reglas = cloneRules(p.reglas);
        return (
          <>
            {text("Pedido", "texto", p.texto, { rows: 5, max: 4000, placeholder: "Dime qué Tasks tengo atrasadas y qué me falta para entregarlas", hint: "Linky lo hace en un chat nuevo y te avisa al terminar. Si hay algo por escribir en Azure o Ripor, sigue tu modo de permiso." })}
            <details className="auto-more flow-ai-rules" open>
              <summary>
                Reglas para la IA <span className="ai-badge">IA</span>
              </summary>
              <AiRulesFields value={reglas} onChange={(r) => up({ reglas: hasRules(r) ? r : undefined })} />
            </details>
          </>
        );
      }
      case "solicitud":
        return (
          <>
            {!ai && (
              <p className="hours-note hours-note--warn">
                <Icon name="alert" size={14} /> Necesita un proveedor de IA conectado. Sin él, las solicitudes te llegan para hacerlas a mano.
              </p>
            )}
            {text("Tus criterios para una HU", "criterios", p.criterios, { rows: 8, max: 4000, hint: "Escríbelos como se los dirías a una persona." })}
            <Switch checked={Boolean(p.criteriosTask)} onChange={(v) => up({ criteriosTask: v ? "La HU donde va (su número) y qué se entrega cada día." : "" })} label="Atender también Tasks para una HU que ya existe" />
            {Boolean(p.criteriosTask) && text("Tus criterios para una Task", "criteriosTask", p.criteriosTask, { rows: 6, max: 4000, hint: "La Task queda en la HU que diga la persona, si es de tu equipo y está abierta." })}
            <Group label="Cuando cumpla">
              <Choice label="Cuando cumpla" value={p.modo ?? "preparar"} onChange={(modo) => up({ modo })} options={[{ value: "preparar", label: "Dejarla lista para que yo apruebe" }, { value: "crear", label: "Crearla en Azure" }]} />
            </Group>
            <Group label="Si no encuentro su cuenta en Azure" hint="Se busca por la cuenta en Azure que tenga en Personas, la de su configuración, su correo y su nombre.">
              <Choice label="Si no encuentro su cuenta en Azure" value={p.sinCuenta ?? "nadie"} onChange={(sinCuenta) => up({ sinCuenta })} options={[{ value: "nadie", label: "Crearla sin asignar" }, { value: "lider", label: "Crearla a mi nombre" }]} />
            </Group>
            <Group label="De quién" hint={(p.personas ?? []).length ? undefined : "Sin marcar a nadie, atiende a todo tu equipo."}>
              <Toggles label="De quién" value={p.personas ?? []} onChange={(personas) => up({ personas })} options={team.map((x) => ({ value: x.id, label: x.nombre }))} />
            </Group>
            <Switch checked={Boolean(p.conTasks)} onChange={(conTasks) => up({ conTasks })} label="Con la HU, crear también las Tasks que describa" />
            <AiRulesFields
              solicitud
              value={cloneRules(p.reglas)}
              onChange={(reglas) => up({ reglas })}
              extra={
                <div className="form-grid">
                  <Field label="En qué sprint">{(id) => <Select id={id} value={p.sprint ?? "actual"} onChange={(sprint) => up({ sprint })} options={withCurrent([{ value: "actual", label: "El que esté en curso" }, { value: "siguiente", label: "El siguiente" }, ...sprints], p.sprint)} />}</Field>
                  <Field label="Etiquetas" hint="Separadas por coma. Vacío, las de siempre." error={e("etiquetas")}>{(id) => <Input id={id} value={(p.etiquetas ?? []).join(", ")} onChange={(ev) => up({ etiquetas: splitTags(ev.target.value) })} />}</Field>
                </div>
              }
            />
          </>
        );
    }
  };

  // ---- el lienzo: agregar, quitar, conectar
  const onlyRequest = w.tipo === "solicitud";
  const ctx: AccessCtx = { role: session.user.role, multi, ai, when: w, steps: d.pasos.length };
  const ifs = g.nodos.filter((n) => n.clase === "si").length;
  /** Dónde va lo que se toca en la paleta: después del nodo elegido o, si no hay, al final del primer camino. */
  const anchorOf = (id: string | null): Anchor => {
    const n = id && id !== START ? nodeAt(g, id) : null;
    return n ? (n.clase === "si" ? { de: n.id, salida: "si" } : { de: n.id }) : endOfMain(g);
  };
  /** Agrega lo de la paleta: un disparador (lo cambia), un Si o un paso. `at`: donde se soltó en el lienzo (queda suelto). */
  const add = (kind: string, anchor: Anchor | null, at?: { x: number; y: number }) => {
    setProblem(null);
    if (kind.startsWith("cuando:")) {
      const lock = triggerLock(kind.slice(7), ctx);
      return lock ? setProblem(lock.motivo) : choose(kind.slice(7) as TriggerChoice);
    }
    if (kind === "si") {
      const lock = ifLock(ctx);
      if (lock) return setProblem(lock.motivo);
      if (ifs >= MAX_BRANCHES) return setProblem(`Hasta ${MAX_BRANCHES} «Si» por flujo.`);
      const r = addIf(d, at ? null : anchor, at);
      setDraft(r.draft);
      return pick(r.id);
    }
    const k = kind as StepKind;
    if (!STEP_KINDS[k]) return;
    const lock = stepLock(k, ctx);
    if (lock) return setProblem(lock.motivo);
    if (d.pasos.length >= MAX_STEPS) return setProblem(`Hasta ${MAX_STEPS} pasos por flujo.`);
    const r = addStep(d, newStep(k), at ? null : anchor, at);
    setDraft(r.draft);
    pick(r.id);
  };
  const target = addAfter ?? anchorOf(selected);
  const targetNode = target.de === START ? null : nodeAt(g, target.de);
  const targetName = !targetNode ? "el disparador" : `«${targetNode.clase === "si" ? "Si" : (STEP_KINDS[d.pasos[targetNode.paso]?.tipo]?.titulo ?? "el nodo")}»${target.salida ? ` (por ${target.salida === "si" ? "Sí" : "No"})` : ""}`;
  const remove = (id: string) => {
    if (id === START) return;
    setDraft(removeNode(d, id));
    pick(null);
  };
  const link = (de: string, to: string, salida?: "si" | "no") => {
    const r = connect(d, de, to, salida);
    if (typeof r === "string") return r;
    setDraft(r);
    return null;
  };
  const result = (id: string): NodeResult | undefined => (overlay?.tipo === "prueba" ? overlay.preview.nodos?.[id] : overlay?.run.nodos?.[id]);
  const trigger = TRIGGERS.find((t) => t.id === choiceOf(w));
  const items = d.pasos.some((p) => stepNeedsItems(p as never));
  const order = new Map(walk(g).filter((x) => x.node.clase === "paso").map((x, k) => [x.node.id, k + 1]));
  /** Lo que dice cada nodo en el lienzo y en la lista. */
  const nodeView = (id: string): CanvasNode => {
    if (id === START) {
      const who = onlyRequest ? "" : conditionsWords(d.si, w, items);
      return { id, kind: "inicio", x: g.inicio.x, y: g.inicio.y, group: "Disparador", tone: "trigger", icon: trigger?.icon ?? "clock", title: trigger?.title ?? "Cuando", summary: `${whenWords(w)}${who ? ` · ${who}` : ""}`, ai: false, error: errOfNode(START), result: result(START) };
    }
    const n = nodeAt(g, id)!;
    if (n.clase === "si") return { id, kind: "si", x: n.x, y: n.y, group: "Condición", tone: "if", icon: "branch", title: "Si", summary: ifWords(n.si), ai: false, error: errOfNode(id), result: result(id) };
    const p = d.pasos[n.paso];
    const grp = p ? groupOf(p.tipo) : PALETTE[0];
    return { id, kind: "paso", x: n.x, y: n.y, group: grp.grupo, tone: grp.tone, icon: p ? STEP_ICON[p.tipo] : "bolt", title: p ? STEP_KINDS[p.tipo].titulo : "Paso", summary: p ? stepWords(p, nameOf) : "", order: order.get(id), ai: p ? usesAi(p.tipo) : false, error: errOfNode(id), result: result(id) };
  };
  const canvasNodes = [nodeView(START), ...g.nodos.map((n) => nodeView(n.id))];
  const canvasEdges: CanvasEdge[] = g.aristas.map((e) => ({ ...e, result: result(e.a)?.estado }));
  const shape = `${g.nodos.map((n) => n.id).join(",")}|${g.aristas.map((e) => `${e.de}>${e.a}${e.salida ?? ""}`).join(",")}|${view}`;

  // ---- la paleta
  const q = plain(paletteQuery.trim());
  const hit = (...t: string[]) => !q || plain(t.join(" ")).includes(q);
  const paletteGroup = (grupo: (typeof PALETTE)[number]) => {
    const list = grupo.kinds.filter((k) => hit(STEP_KINDS[k].titulo, STEP_KINDS[k].texto, grupo.grupo));
    if (!list.length) return null;
    return (
      <div key={grupo.grupo} className={`pal-group tone-${grupo.tone}`} role="group" aria-label={grupo.grupo}>
        <h4>
          <Icon name={grupo.icon} size={14} /> {grupo.grupo}
        </h4>
        {list.map((k) => (
          <PaletteItem key={k} kind={k} icon={STEP_ICON[k]} title={STEP_KINDS[k].titulo} text={STEP_KINDS[k].texto} ai={usesAi(k)} lock={stepLock(k, ctx)} onPick={() => add(k, target)} onLocked={setProblem} />
        ))}
      </div>
    );
  };
  const triggers = TRIGGERS.filter((t) => hit(t.title, t.text));
  const palette = (
    <section className="flow-palette" aria-label="Catálogo de nodos">
      <label className="search">
        <Icon name="search" size={15} />
        <input type="search" placeholder="Buscar un nodo" value={paletteQuery} onChange={(e) => setPaletteQuery(e.target.value)} aria-label="Buscar un nodo" />
      </label>
      <p className="muted small pal-help" aria-live="polite">
        Toca uno y va después de {targetName}; o arrástralo al lienzo.
      </p>
      {triggers.length > 0 && (
        <div className="pal-group tone-trigger" role="group" aria-label="Disparadores">
          <h4>
            <Icon name="bolt" size={14} /> Disparadores <span className="muted">· uno por flujo</span>
          </h4>
          {triggers.map((t) => (
            <PaletteItem key={t.id} kind={`cuando:${t.id}`} icon={t.icon} title={t.title} text={choiceOf(w) === t.id ? "El de este flujo." : t.text} lock={triggerLock(t.id, ctx)} onPick={() => add(`cuando:${t.id}`, null)} onLocked={setProblem} />
          ))}
        </div>
      )}
      {hit("Si condición sí no rama") && (
        <div className="pal-group tone-if" role="group" aria-label="Condiciones">
          <h4>
            <Icon name="branch" size={14} /> Condiciones
          </h4>
          <PaletteItem kind="si" icon="branch" title="Si (Sí / No)" text="Reparte las HU o Tasks: las que cumplen siguen por Sí; las demás, por No." lock={ifLock(ctx)} onPick={() => add("si", target)} onLocked={setProblem} />
        </div>
      )}
      <h3 className="pal-section">
        Sin IA <span className="muted">· hacen siempre lo mismo</span>
      </h3>
      {PALETTE.filter((x) => x.tone !== "ai").map(paletteGroup)}
      <h3 className="pal-section is-ai">
        <Icon name="spark" size={14} /> Con IA <span className="muted">· siguen tus «Reglas para la IA»</span>
      </h3>
      {PALETTE.filter((x) => x.tone === "ai").map(paletteGroup)}
    </section>
  );

  // ---- el inspector: lo del nodo elegido
  const ifFields = (id: string, c: AutomationConditions) => {
    const up = (patch: Partial<AutomationConditions>) => setDraft(setIf(d, id, { ...c, ...patch }));
    return (
      <>
        <p className="field__hint">Reparte las HU o Tasks que le llegan: las que cumplen esto siguen por <strong>Sí</strong>; las demás, por <strong>No</strong>. Una rama a la que no llega ninguna no corre.</p>
        <div className="form-grid">
          <Field label="Qué">{(fid) => <Select id={fid} value={c.tipo ?? ""} onChange={(tipo) => up({ tipo: (tipo || undefined) as AutomationConditions["tipo"] })} options={[{ value: "", label: "HU y Tasks" }, { value: "task", label: "Tasks" }, { value: "hu", label: "HU" }]} />}</Field>
          <Field label="Con fecha">{(fid) => <Select id={fid} value={c.fecha} onChange={(fecha) => up({ fecha: fecha as AutomationConditions["fecha"] })} options={[{ value: "cualquiera", label: "Cualquiera" }, { value: "inicia_hoy", label: "Empiezan ese día" }, { value: "entrega_hoy", label: "Entregan ese día" }, { value: "vencidas", label: "Vencidas" }]} />}</Field>
          {can.teamView && (
            <Field label="De quién">{(fid) => <Select id={fid} value={c.persona ?? ""} onChange={(persona) => up({ persona: persona || undefined })} options={withCurrent([{ value: "", label: "De quien sea" }, { value: "yo", label: "Mías" }, ...people], c.persona)} />}</Field>
          )}
        </div>
        <Group label="En estado">
          <Toggles label="En estado" value={c.estados} onChange={(estados) => up({ estados })} options={allPhases} />
        </Group>
        <div className="form-grid">
          <Field label="Con la etiqueta">{(fid) => <Input id={fid} maxLength={100} value={c.etiqueta ?? ""} onChange={(e) => up({ etiqueta: e.target.value || undefined })} />}</Field>
          <Field label="El título contiene">{(fid) => <Input id={fid} maxLength={200} value={c.titulo ?? ""} onChange={(e) => up({ titulo: e.target.value || undefined })} />}</Field>
        </div>
      </>
    );
  };
  /** «Va después de»: conectar sin arrastrar (con teclado o en la lista). */
  const parentField = (id: string) => {
    const up = parentEdge(g, id);
    const below = new Set<string>();
    const mark = (x: string) => g.aristas.filter((e) => e.de === x).forEach((e) => (below.add(e.a), mark(e.a)));
    mark(id);
    const options = [
      { value: "", label: "Sin conectar" },
      { value: `${START}|`, label: `El disparador (${trigger?.title ?? "Cuando"})` },
      ...g.nodos
        .filter((n) => n.id !== id && !below.has(n.id))
        .flatMap((n) => {
          const v = nodeView(n.id);
          const name = `${v.kind === "si" ? "Si" : `${v.order ?? "·"}. ${v.title}`}`;
          return n.clase === "si" ? [{ value: `${n.id}|si`, label: `${name} › Sí` }, { value: `${n.id}|no`, label: `${name} › No` }] : [{ value: `${n.id}|`, label: name }];
        }),
    ];
    return (
      <Field label="Va después de" hint="También puedes unirlo arrastrando desde el punto de la derecha de otro nodo.">
        {(fid) => (
          <Select
            id={fid}
            value={up ? `${up.de}|${up.salida ?? ""}` : ""}
            onChange={(v) => {
              if (!v) return setDraft(disconnect(d, id));
              const [de, salida] = v.split("|");
              const why = link(de, id, (salida || undefined) as "si" | "no" | undefined);
              if (why) setProblem(why);
            }}
            options={options}
          />
        )}
      </Field>
    );
  };
  /** Los datos que un paso puede usar en sus textos: los de cada HU o Task, los del disparador y los de los nodos anteriores. */
  const dataOf = (i: number) => {
    const list: string[] = [...(w.tipo === "chat" ? Object.values(CHAT_TOKENS) : []), ...(items || event || picked.length ? Object.values(STEP_TOKENS) : []), ...flowTokens(i).map(([, l]) => l)];
    return (
      <section className="flow-data" aria-label="Datos que puedes usar">
        <span className="muted small">Datos del disparador y de los nodos anteriores:</span>
        <span className="flow-data__list">
          {[...new Set(list)].map((l) => (
            <span key={l} className="flow-data__item">
              {l}
            </span>
          ))}
        </span>
        <span className="muted small">Ponlos con un clic debajo de cada texto.</span>
      </section>
    );
  };
  const resultBox = (id: string) => {
    const r = result(id);
    if (!r) return null;
    const run = overlay?.tipo === "corrida" ? overlay.run : null;
    return (
      <section className={`flow-result is-${r.estado}`} aria-label={overlay?.tipo === "prueba" ? "Lo que haría" : "Lo que hizo"}>
        <h4>
          {overlay?.tipo === "prueba" ? "Si corriera ahora" : "En esta corrida"}: {RESULT_LABEL[r.estado]}
        </h4>
        {r.lineas.length > 0 && (
          <ul>
            {r.lineas.slice(0, 20).map((l, k) => (
              <li key={k}>{l}</li>
            ))}
          </ul>
        )}
        {r.estado === "espera" && run?.estado === "espera" && onDecide && (
          <div className="work-actions">
            <Button size="sm" variant="ghost" disabled={deciding} onClick={() => void decide("descartar")}>
              No permitir
            </Button>
            <Button size="sm" variant="primary" loading={deciding} onClick={() => void decide("aplicar")}>
              Permitir
            </Button>
          </div>
        )}
      </section>
    );
  };
  const settings = (
    <>
      <Field label={template ? "Nombre de la plantilla" : "Nombre"} error={err("nombre")} hint="Opcional: si lo dejas vacío, Linky le pone uno.">
        {(id) => <Input id={id} maxLength={120} value={d.nombre} onChange={(e) => set({ nombre: e.target.value })} />}
      </Field>
      {template && (
        <Field label="Descripción" hint="Opcional: lo que se lee en la lista de plantillas.">
          {(id) => <Input id={id} maxLength={300} value={template.texto} onChange={(e) => template.onTexto(e.target.value)} />}
        </Field>
      )}
      {writes && (
        <div className="auto-ask">
          <Switch checked={Boolean(d.sinPreguntar)} onChange={(sinPreguntar) => set({ sinPreguntar })} label="Aplicar sin preguntarme" />
          <p className="field__hint">
            {d.sinPreguntar
              ? "Autorizas ahora estos cambios exactos: se aplican y te avisa qué quedó. Si algo no está como esperabas, no lo toca y te pregunta."
              : "Linky prepara la vista previa; si tu modo de permiso lo pide, te llega un aviso y la permites con un clic. Nada se borra nunca solo."}
          </p>
        </div>
      )}
      {w.tipo !== "una_vez" && (
        <details className="auto-more" open={Boolean(d.desde || d.hasta)}>
          <summary>{onlyRequest ? "Solo entre unas fechas (por ejemplo, tus vacaciones)" : "Solo entre unas fechas"}</summary>
          <div className="form-grid">
            <Field label="Desde" error={err("desde")}>{(id) => <Input id={id} type="date" value={d.desde ?? ""} onChange={(e) => set({ desde: e.target.value || null })} />}</Field>
            <Field label="Hasta" error={err("hasta")}>{(id) => <Input id={id} type="date" value={d.hasta ?? ""} min={d.desde || undefined} onChange={(e) => set({ hasta: e.target.value || null })} />}</Field>
          </div>
        </details>
      )}
    </>
  );
  const sel = selected === START || (selected && nodeAt(g, selected)) ? selected : null;
  const selNode = sel && sel !== START ? nodeAt(g, sel) : null;
  const selStep = selNode?.clase === "paso" ? d.pasos[selNode.paso] : undefined;
  const inspector = (
    <aside className="flow-inspector" aria-label={sel ? "Configurar el nodo" : "Ajustes del flujo"}>
      {!sel ? (
        <>
          <header className="flow-inspector__head">
            <Icon name="sliders" size={16} />
            <div>
              <strong>Ajustes del flujo</strong>
              <span className="muted small">Toca un nodo del lienzo para configurarlo.</span>
            </div>
          </header>
          {settings}
          {errOf("pasos") && !d.pasos.length && <p className="field__error">{errOf("pasos")}</p>}
          {errOf("grafo") && <p className="field__error">{errOf("grafo")}</p>}
        </>
      ) : sel === START ? (
        <>
          <header className="flow-inspector__head tone-trigger">
            <Icon name={trigger?.icon ?? "clock"} size={16} />
            <div>
              <strong>Disparador · {trigger?.title}</strong>
              <span className="flow-noai">Sin IA: corre cuando pasa esto, siempre igual.</span>
            </div>
            <IconButton icon="x" size="sm" label="Cerrar la configuración" onClick={() => pick(null)} />
          </header>
          {resultBox(START)}
          {whenFields}
          {!onlyRequest && (
            <section className="flow-inspector__part" aria-label="Con cuáles HU o Tasks">
              <h4>{chosen ? "Las que elegiste" : event ? "Con cuáles (opcional)" : "Con cuáles HU o Tasks"}</h4>
              {siFields}
            </section>
          )}
        </>
      ) : selNode?.clase === "si" ? (
        <>
          <header className="flow-inspector__head tone-if">
            <Icon name="branch" size={16} />
            <div>
              <strong>Condición · Si</strong>
              <span className="flow-noai">Sin IA: hace siempre lo mismo.</span>
            </div>
            <IconButton icon="x" size="sm" label="Cerrar la configuración" onClick={() => pick(null)} />
          </header>
          {resultBox(selNode.id)}
          {errOfNode(selNode.id) && <p className="field__error flow-node-error">{errOfNode(selNode.id)}</p>}
          {ifFields(selNode.id, { ...EMPTY_CONDITIONS, ...selNode.si })}
          <div className="flow-exits">
            {(["si", "no"] as const).map((x) => (
              <Button key={x} size="sm" variant={addAfter?.de === selNode.id && addAfter.salida === x ? "secondary" : "ghost"} icon="plus" type="button" onClick={() => setAddAfter({ de: selNode.id, salida: x })}>
                Agregar por {x === "si" ? "Sí" : "No"} ({g.aristas.filter((e) => e.de === selNode.id && e.salida === x).length})
              </Button>
            ))}
          </div>
          {parentField(selNode.id)}
          <div className="work-actions work-actions--start">
            <Button size="sm" variant="ghost" icon="trash" type="button" onClick={() => remove(selNode.id)}>
              Quitar este Si
            </Button>
          </div>
        </>
      ) : selNode && selStep ? (
        <>
          <header className={`flow-inspector__head tone-${groupOf(selStep.tipo).tone}`}>
            <Icon name={STEP_ICON[selStep.tipo]} size={16} />
            <div>
              <strong>
                {groupOf(selStep.tipo).grupo} · {STEP_KINDS[selStep.tipo].titulo}
                {usesAi(selStep.tipo) && <span className="ai-badge">IA</span>}
              </strong>
              {usesAi(selStep.tipo) ? <span className="flow-ai">Con IA: decide con tus «Reglas para la IA» (abajo).</span> : <span className="flow-noai">Sin IA: hace siempre lo mismo.</span>}
            </div>
            <IconButton icon="x" size="sm" label="Cerrar la configuración" onClick={() => pick(null)} />
          </header>
          {resultBox(selNode.id)}
          {errOfNode(selNode.id) && !Object.keys(errs).some((k) => k.startsWith(`pasos.${selNode.paso}.`)) && <p className="field__error flow-node-error">{errOfNode(selNode.id)}</p>}
          <p className="field__hint flow-node__what">{STEP_KINDS[selStep.tipo].texto}</p>
          {dataOf(selNode.paso)}
          {stepFields(selStep, selNode.paso)}
          {!onlyRequest && parentField(selNode.id)}
          {!onlyRequest && (
            <div className="work-actions work-actions--start">
              <Button size="sm" variant="ghost" icon="trash" type="button" onClick={() => remove(selNode.id)}>
                Quitar este paso
              </Button>
            </div>
          )}
        </>
      ) : null}
    </aside>
  );

  // ---- la lista (teléfono, o si se pide): el mismo flujo, en orden y con sus ramas
  const listItem = (id: string, depth: number, via?: "si" | "no") => {
    const v = nodeView(id);
    return (
      <li key={id} className={`flow-li tone-${v.tone} ${sel === id ? "is-selected" : ""} ${v.error ? "has-error" : ""} ${v.result ? `run-${v.result.estado}` : ""}`} style={{ marginInlineStart: `${Math.min(depth, 6) * 1.1}rem` }}>
        {via && <span className={`flow-li__via is-${via}`}>{via === "si" ? "Sí" : "No"}</span>}
        <button type="button" className="flow-li__main" aria-pressed={sel === id} aria-label={`${v.kind === "inicio" ? "Disparador" : v.kind === "si" ? "Condición" : `Paso ${v.order ?? ""}`}: ${v.group} · ${v.title}. ${v.summary}`} onClick={() => pick(sel === id ? null : id)}>
          <Icon name={v.icon} size={15} />
          <span>
            <strong>
              {v.kind === "paso" && v.order ? `${v.order}. ` : ""}
              {v.title}
              {v.ai && <span className="ai-badge">IA</span>}
            </strong>
            <span>{v.summary}</span>
            {v.result && <span className={`fnode__result is-${v.result.estado}`}>{RESULT_LABEL[v.result.estado]}</span>}
            {v.error && <span className="fnode__error">{v.error}</span>}
          </span>
        </button>
      </li>
    );
  };
  const reached = walk(g);
  const loose = g.nodos.filter((n) => !reached.some((x) => x.node.id === n.id));
  const listView = (
    <ol className="flow-list" aria-label="Pasos del flujo">
      {listItem(START, 0)}
      {reached.map((x) => {
        const up = parentEdge(g, x.node.id);
        return listItem(x.node.id, x.depth, up?.salida);
      })}
      {loose.map((n) => listItem(n.id, 0))}
    </ol>
  );

  const banner = overlay && (
    <div className={`flow-banner is-${overlay.tipo}`} role="status">
      <Icon name={overlay.tipo === "prueba" ? "eye" : "clock"} size={15} />
      <p>
        {overlay.tipo === "prueba" ? (
          <>
            <strong>Si corriera ahora</strong>
            {overlay.preview.ejemplo ? " (con las que hoy cumplen, como si acabaran de dispararlo)" : ""}
            {overlay.preview.items.length > 0 ? `: con ${overlay.preview.items.length === 1 ? "esta" : `estas ${overlay.preview.items.length}`}, ${overlay.preview.items.slice(0, 6).map((x) => `#${x.id}`).join(", ")}.` : "."} No se escribió nada.
          </>
        ) : (
          <>
            <strong>Corrida de {ago(overlay.run.creada)}</strong>: {RUN_LABEL[overlay.run.estado]}.{overlay.run.nodos ? "" : " Es de antes del lienzo: su detalle está abajo."}
          </>
        )}
      </p>
      <IconButton icon="x" size="sm" label={overlay.tipo === "prueba" ? "Cerrar la prueba" : "Cerrar la corrida"} onClick={() => setOverlay(null)} />
    </div>
  );
  const runItems: MenuItem[] = runs === null ? [{ id: "cargando", label: "Leyendo el historial…", disabled: true, onSelect: () => undefined }] : runs.length ? runs.slice(0, 15).map((r) => ({ id: r.id, label: `${RUN_LABEL[r.estado]} · ${ago(r.creada)}`, detail: r.detalle[0]?.slice(0, 80), icon: r.estado === "hecha" ? "check" : r.estado === "fallida" ? "x" : r.estado === "espera" ? "shield" : "clock", onSelect: () => setOverlay({ tipo: "corrida", run: r }) })) : [{ id: "vacio", label: "Aún no ha corrido.", disabled: true, onSelect: () => undefined }];

  return (
    <form
      ref={body}
      className={`auto-editor flow-studio is-${view}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <RoleBar role={session.user.role} />
      {from && (
        <p className="auto-from" role="status">
          <Icon name="bolt" size={15} /> Desde la plantilla «{from.titulo}»: revísala, cambia lo que quieras y guárdala.{from.falta ? ` Falta ${(from.faltan?.length ? from.faltan.filter((x) => x !== "hora") : ["dia" as const]).map((x) => GAP_TEXT[x]).join(" y ")}.` : ""}
        </p>
      )}
      <div className="auto-words flow-sentence" role="status" aria-label="Qué hace">
        <Icon name="bolt" size={16} />
        <p>{d.pasos.length ? flowWords(d, nameOf) : `${whenWords(w)} → elige qué debe hacer en la paleta.`}</p>
      </div>
      {boardError && (
        <p className="hours-note hours-note--warn">
          <Icon name="alert" size={14} /> {boardError}
        </p>
      )}
      <div className="flow-toolbar" role="toolbar" aria-label="Herramientas del flujo">
        <Choice label="Ver como" value={view} onChange={(v) => setMode(v)} options={[{ value: "lienzo", label: "Lienzo" }, { value: "lista", label: "Lista" }]} />
        {!template && !onlyRequest && d.pasos.length > 0 && (
          <Button type="button" size="sm" variant="secondary" icon="eye" loading={trying} onClick={() => void tryIt()}>
            Ver qué haría ahora
          </Button>
        )}
        {automationId && (
          <span ref={runsBtn}>
            <Button type="button" size="sm" variant="ghost" icon="clock" aria-haspopup="menu" aria-expanded={runsOpen} onClick={() => (runsOpen ? setRunsOpen(false) : void loadRuns())}>
              Historial
            </Button>
          </span>
        )}
        <Menu anchor={runsBtn} open={runsOpen} onClose={() => setRunsOpen(false)} items={runItems} side="bottom" align="start" header={<span className="muted small">Ver una corrida sobre el lienzo</span>} />
        <span className="muted small flow-toolbar__hint">{view === "lienzo" ? "Arrastra los nodos; une un punto con otro para conectarlos; Supr quita el elegido." : "Toca un paso para configurarlo."}</span>
      </div>
      {tryError && (
        <p className="hours-note hours-note--warn" role="alert">
          <Icon name="alert" size={14} /> {tryError}
        </p>
      )}
      {problem && (
        <p className="hours-note hours-note--warn flow-problem" role="alert">
          <Icon name="lock" size={14} /> {problem}
        </p>
      )}
      <div className="flow-studio__body">
        {view === "lienzo" ? (
          <>
            {palette}
            <div className="flow-studio__canvas">
              {banner}
              <Suspense
                fallback={
                  <div className="center pad">
                    <Spinner size={20} />
                  </div>
                }
              >
                <FlowCanvas
                  nodes={canvasNodes}
                  edges={canvasEdges}
                  selected={sel}
                  fitKey={shape}
                  onSelect={pick}
                  onMove={(id, x, y) => onDraft(moveNode(d, id, x, y))}
                  onConnect={link}
                  onDisconnect={(to) => setDraft(disconnect(d, to))}
                  onRemove={remove}
                  onAdd={(id, salida) => {
                    setSelected(id);
                    setAddAfter({ de: id, ...(salida ? { salida } : {}) });
                    requestAnimationFrame(() => body.current?.querySelector<HTMLInputElement>(".flow-palette input[type=search]")?.focus());
                  }}
                  onDrop={(kind, x, y) => add(kind, null, { x, y })}
                  onLayout={() => onDraft(layout(d))}
                  onProblem={setProblem}
                />
              </Suspense>
            </div>
            {inspector}
          </>
        ) : (
          <div className="flow-studio__list">
            {banner}
            {listView}
            {inspector}
            <details className="auto-more flow-list__add" open={!d.pasos.length}>
              <summary>Agregar un nodo</summary>
              {palette}
            </details>
          </div>
        )}
      </div>
      {overlay?.tipo === "corrida" && !overlay.run.nodos && overlay.run.detalle.length > 0 && (
        <ul className="auto-detail">
          {overlay.run.detalle.map((l, k) => (
            <li key={k}>{l}</li>
          ))}
        </ul>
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
        <Button variant="primary" type="submit" loading={saving} disabled={!d.pasos.length}>
          {template ? "Guardar plantilla" : editing ? "Guardar cambios" : "Guardar y activar"}
        </Button>
      </div>
    </form>
  );
}
