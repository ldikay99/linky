/**
 * Lo que Linky dedujo de la persona, en la tarjeta de donde salió: proyecto, etiqueta, trabajo y horario (Azure), con qué
 * reporta (Ripor) y qué eventos son reuniones de trabajo (Google). Nada es obligatorio: está para verlo y corregirlo.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AzureProfile, AzureProfilePatch, MeetingItem, MeetingList, RiporDefaults } from "../../../../shared/protocol";
import { Schemas, fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, Spinner, TextArea, useToast } from "../../ui/primitives";
import { Dropdown, type Option } from "../../ui/select";

const WEEKS = 3;

/** Lee al abrirse; si falla, lo dice y deja reintentar. */
function useLoad<T>(read: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setData(null);
    setError(null);
    read().then(setData, (e) => setError((e as Error).message));
  }, [read]);
  useEffect(() => load(), [load]);
  return { data, setData, error, load };
}

function Section({ title, wait, error, onRetry, children }: { title: string; wait: string; error: string | null; onRetry: () => void; children?: ReactNode }) {
  return (
    <section className="hu-section" aria-label={title}>
      <h4>{title}</h4>
      {children ??
        (error ? (
          <>
            <div className="notice notice--error" role="alert">
              <Icon name="alert" size={16} />
              <span>{error}</span>
            </div>
            <div className="conn__row">
              <Button variant="ghost" size="sm" icon="refresh" onClick={onRetry}>
                Intentar de nuevo
              </Button>
            </div>
          </>
        ) : (
          <p className="muted small" role="status">
            <Spinner size={13} /> {wait}
          </p>
        ))}
    </section>
  );
}

const typed = (t: string): Option => ({ value: t, label: `Usar «${t}»` });
const withCurrent = (options: Option[], value: string) => (value && !options.some((o) => o.value === value) ? [{ value, label: value }, ...options] : options);
const tasks = (n: number) => (n ? `${n} ${n === 1 ? "Task tuya" : "Tasks tuyas"}` : undefined);

const EMPTY = { start: "", end: "" };
const formOf = (p: AzureProfile) => ({ project: p.project, tag: p.tag, occupation: p.occupation, context: p.context, schedule: { mondayToThursday: p.schedule.mondayToThursday, friday: p.schedule.friday, lunch: p.schedule.lunch ?? EMPTY } });
const DAYS = [
  ["mondayToThursday", "Lunes a jueves"],
  ["friday", "Viernes"],
  ["lunch", "Almuerzo"],
] as const;

export function AzureProfileSection({ onChanged }: { onChanged: () => void }) {
  const { data, setData, error, load } = useLoad(api.azureProfile);
  const toast = useToast();
  const [form, setForm] = useState<ReturnType<typeof formOf> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(data ? formOf(data) : null), [data]);
  const title = "Lo que Linky sabe de tu trabajo";
  if (!data || !form) return <Section title={title} wait="Leyendo tu trabajo en Azure…" error={error} onRetry={load} />;

  // Solo se manda lo que cambió: eso queda como lo puso la persona y Linky no lo vuelve a tocar.
  const saved = formOf(data);
  const patch = Object.fromEntries(Object.entries(form).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k as keyof typeof saved]))) as AzureProfilePatch;
  const dirty = Object.keys(patch).length > 0;
  const save = async () => {
    const parsed = Schemas.azureProfile.safeParse(patch);
    setErrors(parsed.success ? {} : fieldErrors(parsed.error));
    if (!parsed.success) return;
    setBusy(true);
    try {
      const next = await api.saveAzureProfile(patch);
      setData({ ...next, projects: data.projects, tags: data.tags });
      toast("ok", "Guardado.");
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  return (
    <Section title={title} wait="" error={null} onRetry={load}>
      <p className="muted small">Sale de tu trabajo en Azure. Corrige solo lo que no sea así: lo que cambies aquí, Linky no lo vuelve a tocar.</p>
      {data.notice && <p className="muted small">{data.notice}</p>}
      <div className="form-grid">
        <Field label="Proyecto principal" error={errors.project}>
          {(id) => <Dropdown id={id} value={form.project} onChange={(project) => set({ project })} placeholder="Sin definir" custom={typed} options={withCurrent(data.projects.map((p) => ({ value: p.name, label: p.name, detail: tasks(p.tasks) })), form.project)} />}
        </Field>
        <Field label="Etiqueta de tus Tasks" error={errors.tag}>
          {(id) => <Dropdown id={id} value={form.tag} onChange={(tag) => set({ tag })} custom={typed} options={[{ value: "", label: "Ninguna" }, ...withCurrent(data.tags.map((t) => ({ value: t.name, label: t.name, detail: tasks(t.tasks) })), form.tag)]} />}
        </Field>
      </div>
      <Field label="A qué te dedicas (opcional)" error={errors.occupation}>
        {(id) => <Input id={id} value={form.occupation} maxLength={300} onChange={(e) => set({ occupation: e.target.value })} />}
      </Field>
      <Field label="De qué trata tu trabajo" error={errors.context}>
        {(id) => <TextArea id={id} rows={3} value={form.context} maxLength={1200} onChange={(e) => set({ context: e.target.value })} />}
      </Field>
      {DAYS.map(([k, label]) => (
        <div key={k} className="form-grid">
          {(["start", "end"] as const).map((edge) => (
            <Field key={edge} label={`${label}: ${edge === "start" ? "desde" : "hasta"}`} error={errors[`schedule.${k}.${edge}`]}>
              {(id) => <Input id={id} type="time" value={form.schedule[k][edge]} onChange={(e) => set({ schedule: { ...form.schedule, [k]: { ...form.schedule[k], [edge]: e.target.value } } })} />}
            </Field>
          ))}
        </div>
      ))}
      <div className="conn__row">
        <Button variant="primary" icon="check" loading={busy} disabled={!dirty} onClick={() => void save()}>
          Guardar cambios
        </Button>
      </div>
    </Section>
  );
}

const RIPOR_FIELDS = [
  ["project", "projects", "Proyecto de área"],
  ["task", "tasks", "Tarea"],
  ["transport", "transports", "Transporte"],
] as const;

export function RiporSetupSection({ onChanged }: { onChanged: () => void }) {
  const { data, error, load } = useLoad<RiporDefaults>(api.riporSetup);
  const toast = useToast();
  const [form, setForm] = useState({ project: "", task: "", transport: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setForm({ project: data.project, task: data.task, transport: data.transport });
  }, [data]);
  const title = "Con qué reportas en Ripor";
  if (!data) return <Section title={title} wait="Leyendo tu último día reportado…" error={error} onRetry={load} />;
  const ready = Boolean(form.project && form.task && form.transport);
  const save = async () => {
    setBusy(true);
    try {
      await api.saveRiporSetup(form);
      toast("ok", "Guardado.");
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={title} wait="" error={null} onRetry={load}>
      <p className="muted small">{data.date ? "Sale de tu último día reportado. Cámbialo solo si ahora reportas con otra cosa." : "No tienes un día reportado reciente: elige con qué reportas."}</p>
      {RIPOR_FIELDS.map(([k, list, label]) => (
        <Field key={k} label={label}>
          {(id) => <Dropdown id={id} value={form[k]} onChange={(v) => setForm({ ...form, [k]: v })} options={withCurrent(data[list].map((v) => ({ value: v, label: v })), form[k])} />}
        </Field>
      ))}
      <div className="conn__row">
        <Button variant="primary" icon="check" loading={busy} disabled={!ready} onClick={() => void save()}>
          Guardar
        </Button>
      </div>
    </Section>
  );
}

const readMeetings = () => api.meetings(WEEKS).then((r) => (r.error && !r.items.length ? Promise.reject(new Error(r.error)) : r));

export function MeetingsSection() {
  const { data, setData, error, load } = useLoad<MeetingList>(readMeetings);
  const toast = useToast();
  const title = "Tus reuniones de trabajo";
  if (!data) return <Section title={title} wait="Leyendo tu calendario de las últimas semanas…" error={error} onRetry={load} />;
  const { items, notice } = data;
  const classify = async (m: MeetingItem, action: "confirm" | "ignore") => {
    const mark = (status: MeetingItem["status"]) => setData((d) => d && { ...d, items: d.items.map((x) => (x.title === m.title ? { ...x, status } : x)) });
    mark(action === "confirm" ? "confirmed" : "ignored");
    try {
      await api.classifyMeeting(m.title, action);
    } catch (e) {
      mark(m.status); // no quedó guardado: vuelve a como estaba
      toast("error", (e as Error).message);
    }
  };
  return (
    <Section title={title} wait="" error={null} onRetry={load}>
      {notice && (
        <div className="notice notice--error">
          <Icon name="alert" size={16} />
          <span>{notice}</span>
        </div>
      )}
      <p className="muted small">{items.length ? "Solo las de trabajo cuentan como horas. Las que dejes sin marcar te las pregunta cuando aparezcan en tu día." : notice ? "Sin eventos en las cuentas que sí se leyeron." : "No tienes eventos en las últimas semanas."}</p>
      {!!items.length && (
        <ul className="meetings__list">
          {items.map((m) => (
            <li key={m.title} className={`meeting meeting--${m.status}`}>
              <span className="meeting__title">
                {m.title}
                {(m.times ?? 1) > 1 && <small> · {m.times} veces</small>}
                {m.accounts && <small> · {m.accounts.join(" y ")}</small>}
              </span>
              <div className="seg" role="group" aria-label={m.title}>
                <button type="button" aria-pressed={m.status === "confirmed"} className={m.status === "confirmed" ? "is-on" : ""} onClick={() => void classify(m, "confirm")}>
                  De trabajo
                </button>
                <button type="button" aria-pressed={m.status === "ignored"} className={m.status === "ignored" ? "is-on" : ""} onClick={() => void classify(m, "ignore")}>
                  No cuenta
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
