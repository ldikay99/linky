/**
 * Las preguntas de la configuración inicial. Cada una propone lo que Linky ya leyó (Azure, Ripor, Calendar) y la persona
 * confirma o corrige; solo se escribe lo que no se puede saber.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Connector, MeetingItem, OnboardingDeduction, OnboardingSchedule, RiporDeduction } from "../../../../shared/protocol";
import { Schemas, fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Isotype } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, Select, Spinner, TextArea } from "../../ui/primitives";
import { DevRepos, LoginAction } from "../connectors/Connectors";
import { GitHubSection } from "../connectors/GitHub";

const DEFAULT_SCHEDULE: OnboardingSchedule = { mondayToThursday: { start: "08:30", end: "18:00" }, friday: { start: "08:00", end: "17:00" }, lunchStart: "12:45", lunchEnd: "13:45" };
/** Semanas de calendario que se leen para clasificar las reuniones. */
const WEEKS = 3;

const hour = (hhmm: string) => new Date(`2026-01-01T${hhmm}:00`).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" });
export const scheduleText = (s: OnboardingSchedule) =>
  `Lunes a jueves de ${hour(s.mondayToThursday.start)} a ${hour(s.mondayToThursday.end)}, viernes de ${hour(s.friday.start)} a ${hour(s.friday.end)}, con almuerzo de ${hour(s.lunchStart)} a ${hour(s.lunchEnd)}`;

/** Lo que dice Linky en esta pregunta y, debajo, cómo responder. */
export function Ask({ title, children, controls }: { title: string; children?: ReactNode; controls?: ReactNode }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus({ preventScroll: true }), []);
  return (
    <section className="ask">
      <span className="ask__who" aria-hidden="true">
        <Isotype size={30} />
      </span>
      <div className="ask__body">
        <div className="ask__bubble">
          <h2 ref={head} tabIndex={-1}>
            {title}
          </h2>
          {children}
        </div>
        {controls && <div className="ask__controls">{controls}</div>}
      </div>
    </section>
  );
}

export function Failed({ text }: { text: string }) {
  return (
    <div className="notice notice--error">
      <Icon name="alert" size={16} />
      <span>{text}</span>
    </div>
  );
}

export const Looking = ({ text }: { text: string }) => (
  <Ask title={text}>
    <Spinner />
  </Ask>
);

export function ProjectStep({ d, value, onAnswer }: { d: OnboardingDeduction; value?: string; onAnswer: (project: string) => void }) {
  const guess = value || d.project;
  const [other, setOther] = useState(!guess);
  const [q, setQ] = useState("");
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = d.projects.filter((p) => words.every((w) => p.name.toLowerCase().includes(w)));
  const tasks = d.projects.find((p) => p.name === guess)?.tasks ?? 0;
  if (!other && guess) {
    return (
      <Ask
        title={`¿Trabajas en «${guess}»?`}
        controls={
          <>
            <Button variant="primary" icon="check" onClick={() => onAnswer(guess)}>
              Sí, ese es
            </Button>
            <Button variant="ghost" onClick={() => setOther(true)}>
              Es otro
            </Button>
          </>
        }
      >
        <p>{tasks ? `Ahí tienes ${tasks === 1 ? "una Task" : `${tasks} Tasks`} de los últimos meses.` : "Es el proyecto que tu cuenta puede ver."}</p>
        {!!d.hus.length && guess === d.project && (
          <ul className="ask__list">
            {d.hus.slice(0, 3).map((h) => (
              <li key={h.id}>{h.title}</li>
            ))}
          </ul>
        )}
      </Ask>
    );
  }
  return (
    <Ask title="¿En qué proyecto trabajas?">
      {d.projects.length > 6 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre" aria-label="Buscar proyecto" />}
      <ul className="ask__options">
        {shown.slice(0, 30).map((p) => (
          <li key={p.name}>
            <button type="button" onClick={() => onAnswer(p.name)}>
              <span>{p.name}</span>
              {p.tasks > 0 && <small>{p.tasks === 1 ? "1 Task tuya" : `${p.tasks} Tasks tuyas`}</small>}
            </button>
          </li>
        ))}
      </ul>
      {!shown.length && <p>{d.projects.length ? "Ningún proyecto coincide." : "Tu token no deja ver proyectos. Pídele acceso a quien administra tu Azure."}</p>}
    </Ask>
  );
}

export function TagStep({ d, value, onAnswer }: { d: OnboardingDeduction; value?: string; onAnswer: (tag: string) => void }) {
  const guess = value || d.tag;
  const [other, setOther] = useState(!guess);
  const [text, setText] = useState("");
  const none = (
    <Button type="button" variant="ghost" onClick={() => onAnswer("")}>
      No usamos etiqueta
    </Button>
  );
  if (!other && guess) {
    return (
      <Ask
        title={`¿«${guess}» es la etiqueta de tu líder?`}
        controls={
          <>
            <Button variant="primary" icon="check" onClick={() => onAnswer(guess)}>
              Sí, esa es
            </Button>
            <Button variant="ghost" onClick={() => setOther(true)}>
              Es otra
            </Button>
            {none}
          </>
        }
      >
        <p>La pongo en tus Tasks nuevas para que tu líder las encuentre.</p>
      </Ask>
    );
  }
  return (
    <Ask title="¿Qué etiqueta de Azure usa tu líder para ver tus Tasks?">
      {!!d.tags.length && (
        <ul className="ask__options">
          {d.tags.map((t) => (
            <li key={t.name}>
              <button type="button" onClick={() => onAnswer(t.name)}>
                <span>{t.name}</span>
                <small>{t.tasks === 1 ? "En 1 Task" : `En ${t.tasks} Tasks`}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="ask__inline"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) onAnswer(text.trim());
        }}
      >
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Escribe otra" aria-label="Etiqueta de tu líder" maxLength={120} />
        <Button type="submit" variant="primary" disabled={!text.trim()}>
          Usar esta
        </Button>
        {none}
      </form>
    </Ask>
  );
}

export function WorkStep({ occupation, context, deduced, onAnswer }: { occupation?: string; context?: string; deduced?: string; onAnswer: (v: { occupation: string; context: string }) => void }) {
  const [job, setJob] = useState(occupation ?? "");
  const [about, setAbout] = useState(context || deduced || "");
  const [tried, setTried] = useState(false);
  const missing = (v: string) => (tried && !v.trim() ? "Escríbelo en pocas palabras." : null);
  return (
    <Ask title="¿A qué te dedicas?">
      <p>Con esto redacto tus HU y Tasks a tu medida.</p>
      <form
        className="form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (job.trim() && about.trim()) onAnswer({ occupation: job.trim(), context: about.trim() });
        }}
      >
        <Field label="Tu trabajo" error={missing(job)}>
          {(id) => <Input id={id} value={job} onChange={(e) => setJob(e.target.value)} placeholder="Analista de datos, desarrollo, coordinación…" maxLength={300} />}
        </Field>
        <Field label="En qué estás trabajando" error={missing(about)} hint={!context && deduced ? "Esto lo saqué de tu Azure. Corrígelo si hace falta." : undefined}>
          {(id) => <TextArea id={id} rows={3} value={about} onChange={(e) => setAbout(e.target.value)} maxLength={1200} placeholder="Una o dos frases sobre el proyecto." />}
        </Field>
        <div className="ask__controls">
          <Button type="submit" variant="primary" icon="check">
            Continuar
          </Button>
        </div>
      </form>
    </Ask>
  );
}

export function ScheduleStep({ value, onAnswer }: { value?: OnboardingSchedule; onAnswer: (s: OnboardingSchedule) => void }) {
  const [s, setS] = useState(value ?? DEFAULT_SCHEDULE);
  const [edit, setEdit] = useState(false);
  const check = Schemas.onboardingDraft.safeParse({ schedule: s });
  const errs: Record<string, string> = check.success ? {} : fieldErrors(check.error);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = (label: string, key: string, v: string, set: (v: string) => void) => (
    <Field label={label} error={errs[`schedule.${key}`] ?? null}>
      {(id) => <Input id={id} type="time" value={v} onChange={(e) => set(e.target.value)} />}
    </Field>
  );
  return (
    <Ask
      title={edit ? "¿Cuál es tu horario?" : "¿Este es tu horario?"}
      controls={
        <>
          <Button variant="primary" icon="check" disabled={!check.success} onClick={() => onAnswer(s)}>
            {edit ? "Usar este horario" : "Sí, ese es"}
          </Button>
          {!edit && (
            <Button variant="ghost" onClick={() => setEdit(true)}>
              Cambiarlo
            </Button>
          )}
        </>
      }
    >
      {edit ? (
        <div className="ask__times">
          {time("Lun–Jue entrada", "mondayToThursday.start", s.mondayToThursday.start, (v) => setS({ ...s, mondayToThursday: { ...s.mondayToThursday, start: v } }))}
          {time("Lun–Jue salida", "mondayToThursday.end", s.mondayToThursday.end, (v) => setS({ ...s, mondayToThursday: { ...s.mondayToThursday, end: v } }))}
          {time("Viernes entrada", "friday.start", s.friday.start, (v) => setS({ ...s, friday: { ...s.friday, start: v } }))}
          {time("Viernes salida", "friday.end", s.friday.end, (v) => setS({ ...s, friday: { ...s.friday, end: v } }))}
          {time("Almuerzo desde", "lunchStart", s.lunchStart, (v) => setS({ ...s, lunchStart: v }))}
          {time("Almuerzo hasta", "lunchEnd", s.lunchEnd, (v) => setS({ ...s, lunchEnd: v }))}
        </div>
      ) : (
        <p>{scheduleText(s)}</p>
      )}
      {zone !== "America/Bogota" && <p>Uso la hora de tu equipo: {zone.replace(/_/g, " ")}.</p>}
    </Ask>
  );
}

/** Primero la sesión; con ella, el proyecto, la tarea y el transporte de su último día reportado, para confirmar. */
export function RiporStep({ c, onChanged, onLater }: { c: Connector; onChanged: () => void; onLater: () => void }) {
  const [d, setD] = useState<RiporDeduction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const signedIn = c.riporSession === true;
  const load = useCallback(() => {
    setError(null);
    api.riporDeduced().then(
      (r) => {
        setD(r);
        setEdit(!r.date || !r.project || !r.task || !r.transport);
      },
      (e) => setError((e as Error).message),
    );
  }, []);
  useEffect(() => {
    if (signedIn) load();
  }, [signedIn, load]);
  const later = (
    <Button variant="ghost" onClick={onLater}>
      Ahora no
    </Button>
  );
  if (!signedIn) {
    return (
      <Ask title="Conecta Ripor para registrar tus horas" controls={later}>
        {c.error && <Failed text={c.error} />}
        <p>Entras una vez y después la sesión se renueva sola.</p>
        <LoginAction which="ripor" label="Iniciar sesión en Ripor" onDone={onChanged} />
      </Ask>
    );
  }
  if (error) {
    return (
      <Ask
        title="Algo falló con Ripor"
        controls={
          <>
            <Button icon="refresh" onClick={load}>
              Intentar de nuevo
            </Button>
            {later}
          </>
        }
      >
        <Failed text={error} />
      </Ask>
    );
  }
  if (!d) return <Looking text="Estoy mirando tu último día en Ripor…" />;
  const pick = (label: string, key: "project" | "task" | "transport", options: string[]) => (
    <Field label={label}>
      {(id) => <Select id={id} value={d[key]} onChange={(v) => setD({ ...d, [key]: v })} options={[...(d[key] ? [] : [{ value: "", label: "Elige uno" }]), ...options.map((o) => ({ value: o, label: o }))]} />}
    </Field>
  );
  const save = async () => {
    setBusy(true);
    try {
      await api.saveRiporSetup({ project: d.project, task: d.task, transport: d.transport });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Ask
      title={edit ? "¿Con qué registro tus horas en Ripor?" : "¿Registro tus horas igual que la última vez?"}
      controls={
        <>
          <Button variant="primary" icon="check" loading={busy} disabled={!d.project || !d.task || !d.transport} onClick={() => void save()}>
            {edit ? "Usar esto" : "Sí, igual"}
          </Button>
          {edit ? (
            later
          ) : (
            <Button variant="ghost" onClick={() => setEdit(true)}>
              Cambiar algo
            </Button>
          )}
        </>
      }
    >
      {edit ? (
        <div className="form">
          {pick("Proyecto de área", "project", d.projects)}
          {pick("Tarea", "task", d.tasks)}
          {pick("Cómo vas al trabajo", "transport", d.transports)}
        </div>
      ) : (
        <dl className="ask__facts">
          {[
            ["Proyecto", d.project],
            ["Tarea", d.task],
            ["Transporte", d.transport],
          ].map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </Ask>
  );
}

export function MeetingsStep({ onDone }: { onDone: () => void }) {
  const [items, setItems] = useState<MeetingItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setItems(null);
    setError(null);
    try {
      const r = await api.meetings(WEEKS);
      setItems(r.items);
      setError(r.error ?? null);
    } catch (e) {
      setItems([]);
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const classify = async (title: string, action: "confirm" | "ignore") => {
    const before = items?.find((x) => x.title === title)?.status ?? "pending";
    const mark = (status: MeetingItem["status"]) => setItems((xs) => xs?.map((x) => (x.title === title ? { ...x, status } : x)) ?? null);
    setError(null);
    mark(action === "confirm" ? "confirmed" : "ignored");
    try {
      await api.classifyMeeting(title, action);
    } catch (e) {
      mark(before); // no quedó guardado: vuelve a como estaba
      setError((e as Error).message);
    }
  };
  if (!items) return <Looking text="Estoy leyendo tu calendario de las últimas semanas…" />;
  return (
    <Ask
      title={items.length ? "¿Cuáles de estos eventos son reuniones de trabajo?" : error ? "No pude leer tu calendario" : "No tienes eventos en las últimas semanas"}
      controls={
        <>
          <Button variant="primary" icon="check" onClick={onDone}>
            Continuar
          </Button>
          {error && !items.length && (
            <Button variant="ghost" icon="refresh" onClick={() => void load()}>
              Intentar de nuevo
            </Button>
          )}
        </>
      }
    >
      {error && <Failed text={error} />}
      <p>{items.length ? "Solo esas cuentan como horas. Las que dejes sin marcar te las pregunto cuando aparezcan." : "Cuando tengas reuniones, te pregunto cuáles cuentan como trabajo."}</p>
      {!!items.length && (
        <ul className="meetings__list">
          {items.map((m) => (
            <li key={m.title} className={`meeting meeting--${m.status}`}>
              <span className="meeting__title">
                {m.title}
                {(m.times ?? 1) > 1 && <small> · {m.times} veces</small>}
              </span>
              <div className="seg" role="group" aria-label={m.title}>
                <button type="button" aria-pressed={m.status === "confirmed"} className={m.status === "confirmed" ? "is-on" : ""} onClick={() => void classify(m.title, "confirm")}>
                  De trabajo
                </button>
                <button type="button" aria-pressed={m.status === "ignored"} className={m.status === "ignored" ? "is-on" : ""} onClick={() => void classify(m.title, "ignore")}>
                  No cuenta
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Ask>
  );
}

export function DevStep({ connected, github, onChanged, onDone }: { connected: boolean; github?: Connector; onChanged: () => void; onDone: () => void }) {
  const [yes, setYes] = useState(connected);
  return (
    <Ask
      title={yes ? "Elige los repositorios donde trabajas" : "¿Programas?"}
      controls={
        yes ? (
          <Button variant="primary" icon="check" onClick={onDone}>
            Continuar
          </Button>
        ) : (
          <>
            <Button variant="primary" onClick={() => setYes(true)}>
              Sí
            </Button>
            <Button variant="ghost" onClick={onDone}>
              No
            </Button>
          </>
        )
      }
    >
      {yes ? (
        <>
          <h3 className="ask__sub">Azure Repos</h3>
          <DevRepos onChange={onChanged} />
          <h3 className="ask__sub">GitHub</h3>
          <p className="muted small">De tu empresa o personal, en tus repos o en los de otros. Puedes conectar varias cuentas.</p>
          {github ? <GitHubSection c={github} onChanged={onChanged} /> : <Spinner />}
        </>
      ) : (
        <p>Si subes código a Azure Repos o a GitHub, uso tus commits y PR como evidencia de tu día.</p>
      )}
    </Ask>
  );
}
