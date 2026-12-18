/**
 * Plan de trabajo del área en la hoja del líder: el formato (qué columna es qué, cómo se reconoce un Hito y una Tarea, las semanas y
 * los códigos de estado) y la pestaña de cada persona, que el líder crea desde la pestaña modelo, renombra o borra. La persona solo
 * ve su pestaña: en ella cambia lo que quiera, y Linky la mantiene con sus HU y Tasks.
 */
import { useState } from "react";
import { PLAN_ROLES, PLAN_ROLE_LABEL, PLAN_STATES, PLAN_STATE_LABEL, PLAN_TEXTS, letterOf, planFormatSchema, weekDays, type PlanFormat, type PlanFormatInput, type PlanRole, type PlanState } from "../../../../shared/plan";
import type { SheetView, SheetsView } from "../../../../shared/puente";
import type { SessionInfo } from "../../../../shared/protocol";
import { fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, Select, Switch, useConfirm, useToast } from "../../ui/primitives";

type Texts = { tarea: string; observacion: string; hito: string; hitoObservacion: string };
type PlanForm = {
  modelo: string;
  encabezado: string;
  columnas: Record<PlanRole, string>;
  hito: string;
  tarea: string;
  conSemanas: boolean;
  semanas: { desde: string; hasta: string; lunes: string };
  estados: Record<PlanState, string>;
  textos: Texts;
};

const TEXT_LABEL: Record<keyof Texts, string> = { tarea: "Tarea de una Task", observacion: "Observación de una Task", hito: "Tarea de un Hito", hitoObservacion: "Observación de un Hito" };
const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short" });

function toPlanForm(f: PlanFormatInput | PlanFormat | undefined, modelo: number): PlanForm {
  const cols = Object.fromEntries(PLAN_ROLES.map((r) => [r, f?.columnas?.[r] ?? ""])) as Record<PlanRole, string>;
  return {
    modelo: String(f?.modelo ?? modelo),
    encabezado: String(f?.encabezado ?? 1),
    columnas: cols,
    hito: f?.hito ?? "Hito",
    tarea: f?.tarea ?? "Tareas",
    conSemanas: Boolean(f?.semanas),
    semanas: { desde: f?.semanas?.desde ?? "", hasta: f?.semanas?.hasta ?? "", lunes: f?.semanas?.lunes ?? "" },
    estados: { planeado: "1", en_curso: "3", terminado: "2", atrasado: "0", ...(f?.estados ?? {}) },
    textos: { ...PLAN_TEXTS, ...(f?.textos ?? {}) },
  };
}
function toFormato(p: PlanForm): PlanFormatInput {
  return {
    modelo: Number(p.modelo),
    encabezado: Number(p.encabezado),
    columnas: Object.fromEntries(Object.entries(p.columnas).filter(([, v]) => v)),
    hito: p.hito,
    tarea: p.tarea,
    semanas: p.conSemanas ? p.semanas : null,
    estados: p.estados,
    textos: p.textos,
  };
}

/** Lo que ve la persona de su pestaña del plan: solo lectura. */
export function PlanMine({ plan }: { plan: NonNullable<SheetView["plan"]> }) {
  const f = plan.formato;
  const cols = PLAN_ROLES.filter((r) => f.columnas[r]).map((r) => `${PLAN_ROLE_LABEL[r]} ${f.columnas[r]}`);
  return (
    <div className="plan-mine">
      <p>
        <Icon name="sheet" size={14} /> Tu pestaña del plan: <strong>«{plan.suya!.pestana}»</strong>. Linky la mantiene con tus HU y Tasks; tú puedes cambiar lo que quieras en ella.
      </p>
      <details className="sheets__changes">
        <summary>Formato que definió tu líder</summary>
        <ul className="plan-facts">
          <li>Columnas: {cols.join(" · ")}</li>
          <li>
            Tipo: «{f.hito}» para un Hito y «{f.tarea}» para una Tarea
          </li>
          {f.semanas && (
            <li>
              Semanas: de {f.semanas.desde} a {f.semanas.hasta}, desde el lunes {shortDay(f.semanas.lunes)}
            </li>
          )}
          <li>Estados por semana: {PLAN_STATES.map((s) => `${f.estados[s]} ${PLAN_STATE_LABEL[s].toLowerCase()}`).join(" · ")}</li>
        </ul>
      </details>
    </div>
  );
}

/** El plan del área para el líder: formato y pestañas de cada persona. */
export function PlanPanel({ sheet, team, session, onChanged }: { sheet: SheetView; team: SheetsView["equipo"]; session: SessionInfo; onChanged: () => Promise<void> }) {
  const plan = sheet.plan;
  const tabs = sheet.pestanas;
  const [form, setForm] = useState<PlanForm>(() => toPlanForm(plan?.formato, tabs[0]?.gid ?? 0));
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [avisos, setAvisos] = useState<string[]>([]);
  const [titles, setTitles] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const model = tabs.find((t) => String(t.gid) === form.modelo);
  const heads = titles ?? model?.columnas ?? [];
  const width = Math.max(heads.length, 12);
  const columnOptions = [{ value: "", label: "No está" }, ...Array.from({ length: width }, (_, i) => ({ value: letterOf(i + 1), label: `${letterOf(i + 1)}${heads[i]?.trim() ? ` · ${heads[i].trim()}` : ""}` }))];
  const set = (patch: Partial<PlanForm>) => setForm({ ...form, ...patch });
  const err = (...keys: string[]) => keys.map((k) => errs[k] ?? Object.entries(errs).find(([e]) => e.startsWith(`${k}.`))?.[1]).find(Boolean) ?? null;

  const run = async (what: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    setError(null);
    try {
      await work();
      if (done) toast("ok", done);
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const suggest = () =>
    run("sugerir", async () => {
      const s = await api.suggestPlan(sheet.id, Number(form.modelo));
      setForm(toPlanForm({ ...s.formato, hito: form.hito, tarea: form.tarea, estados: form.estados, textos: form.textos }, Number(form.modelo)));
      setTitles(s.columnas);
      setAvisos(s.avisos);
      setErrs({});
    });
  const save = () => {
    const p = planFormatSchema.safeParse(toFormato(form));
    if (!p.success) return setErrs(fieldErrors(p.error));
    setErrs({});
    void run("guardar", () => api.savePlan(sheet.id, p.data), "Formato del plan guardado.");
  };
  const removePlan = async () => {
    if (!(await confirm({ title: "Quitar el plan del área", message: "La hoja y sus pestañas no se tocan. Las personas dejan de ver su pestaña en Linky y Linky deja de mantenerlas.", confirmLabel: "Quitar el plan", tone: "danger" }))) return;
    await run("quitar", () => api.removePlan(sheet.id), "Plan quitado.");
  };

  const weeks = form.conSemanas && /^\d{4}-\d{2}-\d{2}$/.test(form.semanas.lunes) && form.semanas.desde && form.semanas.hasta ? weekDays({ semanas: form.semanas } as PlanFormat) : [];

  const format = (
    <div className="plan-format">
      <div className="form-grid">
        <Field label="Pestaña modelo" hint="De ella sale la pestaña de cada persona.">
          {(id) => <Select id={id} value={form.modelo} onChange={(modelo) => (setTitles(null), set({ modelo }))} options={tabs.map((t) => ({ value: String(t.gid), label: t.nombre }))} />}
        </Field>
        <div className="form-go">
          <Button type="button" variant="ghost" icon="bolt" loading={busy === "sugerir"} onClick={() => void suggest()}>
            Proponer formato
          </Button>
        </div>
        <Field label="Fila de títulos" error={err("encabezado")}>
          {(id) => <Input id={id} type="number" min={1} max={100} value={form.encabezado} onChange={(e) => set({ encabezado: e.target.value })} />}
        </Field>
      </div>
      {!!avisos.length && (
        <ul className="plan-facts" role="status">
          {avisos.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      <fieldset className="plan-group">
        <legend>Qué columna es qué</legend>
        <div className="form-grid">
          {PLAN_ROLES.map((r) => (
            <Field key={r} label={PLAN_ROLE_LABEL[r]} error={r === "tipo" || r === "observacion" ? err("columnas") : null}>
              {(id) => <Select id={id} value={form.columnas[r]} onChange={(v) => set({ columnas: { ...form.columnas, [r]: v } })} options={columnOptions} />}
            </Field>
          ))}
        </div>
      </fieldset>
      <fieldset className="plan-group">
        <legend>Hito y Tarea</legend>
        <div className="form-grid">
          <Field label="La columna Tipo dice, en un Hito" error={err("hito")}>{(id) => <Input id={id} maxLength={40} value={form.hito} onChange={(e) => set({ hito: e.target.value })} />}</Field>
          <Field label="Y en una Tarea" error={err("tarea")}>{(id) => <Input id={id} maxLength={40} value={form.tarea} onChange={(e) => set({ tarea: e.target.value })} />}</Field>
        </div>
        <p className="field__hint">Cada HU es un Hito (su número va en Observación) y cada Task, una Tarea debajo de su Hito.</p>
      </fieldset>
      <fieldset className="plan-group">
        <legend>Semanas</legend>
        <Switch checked={form.conSemanas} onChange={(conSemanas) => set({ conSemanas })} label="La pestaña tiene columnas de semanas" />
        {form.conSemanas && (
          <div className="form-grid">
            <Field label="Primera semana" error={err("semanas")}>{(id) => <Select id={id} value={form.semanas.desde} onChange={(desde) => set({ semanas: { ...form.semanas, desde } })} options={columnOptions} />}</Field>
            <Field label="Última semana">{(id) => <Select id={id} value={form.semanas.hasta} onChange={(hasta) => set({ semanas: { ...form.semanas, hasta } })} options={columnOptions} />}</Field>
            <Field label="Lunes de la primera" error={err("semanas.lunes")}>{(id) => <Input id={id} type="date" value={form.semanas.lunes} onChange={(e) => set({ semanas: { ...form.semanas, lunes: e.target.value } })} />}</Field>
          </div>
        )}
        {!!weeks.length && (
          <p className="field__hint">
            {weeks
              .slice(0, 5)
              .map((w) => `${w.columna}: ${shortDay(w.lunes)}`)
              .join(" · ")}
            {weeks.length > 5 ? ` y ${weeks.length - 5} más` : ""}
          </p>
        )}
        <div className="form-grid plan-codes">
          {PLAN_STATES.map((s) => (
            <Field key={s} label={PLAN_STATE_LABEL[s]} error={s === "planeado" ? err("estados") : null}>
              {(id) => <Input id={id} maxLength={10} value={form.estados[s]} onChange={(e) => set({ estados: { ...form.estados, [s]: e.target.value } })} />}
            </Field>
          ))}
        </div>
      </fieldset>
      <details className="auto-more">
        <summary>Más: lo que escribe Linky en una fila nueva</summary>
        <div className="form-grid">
          {(Object.keys(TEXT_LABEL) as Array<keyof Texts>).map((k) => (
            <Field key={k} label={TEXT_LABEL[k]} hint={k === "tarea" ? "{numero} y {titulo}: los de la Task o la HU." : undefined}>
              {(id) => <Input id={id} maxLength={300} value={form.textos[k]} onChange={(e) => set({ textos: { ...form.textos, [k]: e.target.value } })} />}
            </Field>
          ))}
        </div>
      </details>
      <div className="form__actions">
        {plan && (
          <Button type="button" variant="ghost" loading={busy === "quitar"} onClick={() => void removePlan()}>
            Quitar plan
          </Button>
        )}
        <Button type="button" variant="primary" loading={busy === "guardar"} onClick={save}>
          Guardar formato
        </Button>
      </div>
    </div>
  );

  return (
    <div className="sheets__share plan-panel" aria-label="Plan del área">
      <p className="login-action__hint">
        Las columnas le dicen a Linky dónde escribir sin errores. En su pestaña, cada persona puede cambiar lo que quiera; crear, renombrar y borrar pestañas es solo tuyo.
      </p>
      {plan ? (
        <>
          <PlanPeople sheet={sheet} team={team} session={session} busy={busy} run={run} />
          <details className="auto-more">
            <summary>Formato del plan</summary>
            {format}
          </details>
        </>
      ) : (
        format
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** La pestaña de cada persona: crear desde la modelo, renombrar y borrar. */
function PlanPeople({ sheet, team, session, busy, run }: { sheet: SheetView; team: SheetsView["equipo"]; session: SessionInfo; busy: string | null; run: (what: string, work: () => Promise<unknown>, done?: string) => Promise<void> }) {
  const plan = sheet.plan!;
  const confirm = useConfirm();
  const people = [{ id: session.user.id, nombre: `${session.user.name || "Yo"} (tú)` }, ...team];
  const without = people.filter((p) => !(plan.personas ?? []).some((x) => x.persona === p.id));
  const firstName = (id: string) => (people.find((p) => p.id === id)?.nombre ?? "").replace(/\s*\(tú\)$/, "").split(" ")[0] ?? "";
  const [persona, setPersona] = useState(without[0]?.id ?? "");
  const [nombre, setNombre] = useState(firstName(without[0]?.id ?? ""));
  const [renaming, setRenaming] = useState<{ gid: number; nombre: string } | null>(null);
  const pick = (id: string) => {
    setPersona(id);
    setNombre(firstName(id));
  };
  const remove = async (gid: number, pestana: string, quien: string) => {
    if (!(await confirm({ title: `Borrar la pestaña «${pestana}»`, message: `Se borra la pestaña en la hoja y ${quien} deja de verla. No se puede deshacer desde Linky.`, confirmLabel: "Borrar pestaña", tone: "danger" }))) return;
    await run(`borrar-${gid}`, () => api.planTab(sheet.id, { accion: "borrar", gid }), `Pestaña «${pestana}» borrada.`);
  };
  return (
    <>
      {(plan.personas ?? []).length > 0 ? (
        <ul className="orgs" aria-label="Pestañas del plan">
          {plan.personas!.map((p) => (
            <li key={p.gid}>
              {renaming?.gid === p.gid ? (
                <form
                  className="conn__row plan-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(`renombrar-${p.gid}`, () => api.planTab(sheet.id, { accion: "renombrar", gid: p.gid, nombre: renaming.nombre.trim() }), "Pestaña renombrada.").then(() => setRenaming(null));
                  }}
                >
                  <Input aria-label={`Nuevo nombre de la pestaña de ${p.nombre}`} maxLength={31} value={renaming.nombre} onChange={(e) => setRenaming({ ...renaming, nombre: e.target.value })} autoFocus />
                  <Button size="sm" type="submit" loading={busy === `renombrar-${p.gid}`}>
                    Guardar
                  </Button>
                  <Button size="sm" variant="ghost" type="button" onClick={() => setRenaming(null)}>
                    Cancelar
                  </Button>
                </form>
              ) : (
                <>
                  <span className="orgs__main">
                    <span className="orgs__name">{p.nombre}</span>
                    <small>Pestaña «{p.pestana}»</small>
                  </span>
                  <IconButton icon="pencil" size="sm" label={`Renombrar la pestaña de ${p.nombre}`} disabled={Boolean(busy)} onClick={() => setRenaming({ gid: p.gid, nombre: p.pestana })} />
                  <IconButton icon="trash" size="sm" label={`Borrar la pestaña de ${p.nombre}`} disabled={Boolean(busy)} onClick={() => void remove(p.gid, p.pestana, p.nombre)} />
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Aún nadie tiene su pestaña.</p>
      )}
      {without.length > 0 && (
        <form
          className="form"
          noValidate
          aria-label="Crear la pestaña de una persona"
          onSubmit={(e) => {
            e.preventDefault();
            void run("crear", () => api.planTab(sheet.id, { accion: "crear", persona, nombre: nombre.trim() }), `Pestaña «${nombre.trim()}» creada y compartida.`).then(() => {
              const next = without.find((p) => p.id !== persona);
              pick(next?.id ?? "");
            });
          }}
        >
          <h5 className="plan-title">Crear la pestaña de una persona</h5>
          <div className="form-grid">
            <Field label="Persona">{(id) => <Select id={id} value={persona} onChange={pick} options={without.map((p) => ({ value: p.id, label: p.nombre }))} />}</Field>
            <Field label="Nombre de la pestaña" hint="Copia de la pestaña modelo, con su formato y sus fórmulas.">
              {(id) => <Input id={id} maxLength={31} value={nombre} onChange={(e) => setNombre(e.target.value)} />}
            </Field>
          </div>
          <div className="form__actions">
            <Button type="submit" variant="primary" icon="plus" loading={busy === "crear"} disabled={!persona || !nombre.trim()}>
              Crear pestaña
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
