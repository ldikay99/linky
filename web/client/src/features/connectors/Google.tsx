/**
 * Google en el servidor del área, sin navegador allá: conectar por el puente, las hojas de cálculo (con quién se comparte cada
 * pestaña o fila y lo último que se cambió) y el enlace del espacio de Google Chat.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SheetChange, SheetLimit, SheetView, SheetsView } from "../../../../shared/puente";
import { SheetSchemas } from "../../../../shared/puente";
import { roleCan } from "../../../../shared/roles";
import { fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { useGoogle } from "../../state/googlePage";
import { useSession } from "../../state/session";
import { PlanMine, PlanPanel } from "./PlanPanel";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, SecretInput, Select, Spinner, Switch, useConfirm, useToast } from "../../ui/primitives";

/**
 * Conecta o actualiza Google. La primera vez se abre una pestaña donde la persona acepta los permisos; después Linky lo mantiene
 * al día sola mientras está abierta y, si este navegador no la deja, con este mismo botón (ver state/googlePage.ts).
 */
export function BridgeConnect({ again, paused, onDone }: { again?: boolean; /** Ya está conectado: solo falta la pestaña de Google para ponerlo al día. */ paused?: boolean; onDone?: () => void }) {
  const google = useGoogle();
  const before = useRef(google.state);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const works = (s: typeof google.state) => s === "activo" || s === "conPestana";
    if (!works(before.current) && works(google.state)) done.current?.();
    before.current = google.state;
  }, [google.state]);
  const waiting = google.state === "abriendo";
  return (
    <div className="login-action">
      <Button variant="primary" icon={paused ? "refresh" : "external"} onClick={google.open}>
        {paused ? "Actualizar Google" : again ? "Volver a conectar Google" : "Conectar Google"}
      </Button>
      {waiting ? (
        <p className="login-action__hint" role="status">
          <Spinner size={13} />
          <span>{paused ? "Poniendo al día tu Google…" : "En la pestaña que se abrió, elige tu cuenta de la empresa y acepta los permisos. Esta pantalla se actualiza sola."}</span>
        </p>
      ) : paused ? (
        <p className="login-action__hint">Se abre una pestaña de Google: te dice si puedes cerrarla o si hay que dejarla abierta.</p>
      ) : (
        <p className="login-action__hint">Linky ve tus reuniones, de tus correos solo el asunto, las personas y la hora, y las hojas de cálculo que vincules. Lo desconectas cuando quieras.</p>
      )}
    </div>
  );
}

const limitText = (l: SheetLimit) => (l.tipo === "todo" ? "toda la pestaña" : `filas con ${l.columna} = ${l.valor}`);
const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Hojas vinculadas y últimos cambios. */
export function Sheets() {
  const [view, setView] = useState<SheetsView | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const load = useCallback(async () => {
    try {
      setView(await api.sheets());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);
  if (!view) return error ? <p className="field__error">{error}</p> : <Spinner />;
  return (
    <section className="sheets">
      <h4>Hojas de cálculo</h4>
      <form
        className="form-grid form-grid--go"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const p = SheetSchemas.link.safeParse({ enlace: link });
          if (!p.success) return setError(p.error.issues[0].message);
          setBusy(true);
          setError(null);
          try {
            const s = await api.linkSheet(p.data.enlace);
            toast("ok", `«${s.titulo}» vinculada.`);
            setLink("");
            await load();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Enlace de la hoja" error={error} hint={busy ? "Leyendo la hoja: puede tardar hasta un minuto; de noche y en fin de semana, hasta tres." : "Pégalo como aparece en el navegador: una hoja de Google o un Excel (.xlsx) guardado en Drive, que se edita en su sitio. Linky solo escribe lo que apruebes."}>
          {(id) => (
            <Input
              id={id}
              value={link}
              onChange={(e) => {
                setLink(e.target.value);
                setError(null);
              }}
              placeholder="https://docs.google.com/spreadsheets/d/…"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error}
            />
          )}
        </Field>
        <div className="form-go">
          <Button type="submit" loading={busy}>
            Vincular
          </Button>
        </div>
      </form>
      {!!view.hojas.length && (
        <ul className="sheets__list">
          {view.hojas.map((h) => (
            <SheetItem key={h.id} sheet={h} team={view.equipo} onChanged={load} />
          ))}
        </ul>
      )}
      {!!view.cambios.length && (
        <details className="sheets__changes">
          <summary>Últimos cambios</summary>
          <ul>
            {view.cambios.map((c) => (
              <ChangeItem key={c.id} change={c} onChanged={load} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function SheetItem({ sheet, team, onChanged }: { sheet: SheetView; team: SheetsView["equipo"]; onChanged: () => Promise<void> }) {
  const [sharing, setSharing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const session = useSession();
  const leads = Boolean(session && roleCan(session.user.role).teamView && !sheet.de);
  const confirm = useConfirm();
  const toast = useToast();
  const unlink = async () => {
    if (!(await confirm({ title: `Quitar «${sheet.titulo}»`, message: "Linky deja de leerla y de escribir en ella, también para las personas con quienes la compartiste. La hoja no se toca.", confirmLabel: "Quitar", tone: "danger" }))) return;
    try {
      await api.unlinkSheet(sheet.id);
      await onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const people = sheet.personas?.length ?? 0;
  const about = `${sheet.excel ? "Excel en Drive · " : ""}${sheet.plan?.personas ? "Plan del área · " : ""}${sheet.de ? `De ${sheet.de} · ${sheet.pestanas.map((p) => `${p.nombre}: ${limitText(p.limite)}`).join(" · ")}` : `${count(sheet.pestanas.length, "pestaña", "pestañas")}${people ? ` · con ${count(people, "persona", "personas")}` : ""}`}`;
  return (
    <li className="sheets__item">
      <div className="sheets__head">
        <Icon name="sheet" size={16} />
        <span className="dev__name">
          <a href={sheet.enlace} target="_blank" rel="noreferrer noopener">
            {sheet.titulo}
          </a>
          <small>{about}</small>
        </span>
        {leads && (
          <Button size="sm" variant="ghost" icon="rows" aria-expanded={planning} onClick={() => (setPlanning((v) => !v), setSharing(false))}>
            Plan del área
          </Button>
        )}
        {!sheet.de && !!team.length && (
          <Button size="sm" variant="ghost" icon="people" aria-expanded={sharing} onClick={() => (setSharing((v) => !v), setPlanning(false))}>
            Equipo
          </Button>
        )}
        {!sheet.de && <IconButton icon="x" size="sm" label="Quitar" onClick={() => void unlink()} />}
      </div>
      {sheet.plan?.suya && <PlanMine plan={sheet.plan} />}
      {planning && session && <PlanPanel sheet={sheet} team={team} session={session} onChanged={onChanged} />}
      {sharing && <Shares sheet={sheet} team={team} onChanged={onChanged} />}
    </li>
  );
}

type Share = { persona: string; gid: number; limite: SheetLimit };

/** Con quién se comparte: una pestaña completa o las filas donde una columna tiene su nombre. */
function Shares({ sheet, team, onChanged }: { sheet: SheetView; team: SheetsView["equipo"]; onChanged: () => Promise<void> }) {
  const tabs = sheet.pestanas;
  const [list, setList] = useState<Share[]>((sheet.personas ?? []).filter((p) => team.some((t) => t.id === p.persona)).map(({ persona, gid, limite }) => ({ persona, gid, limite })));
  const [persona, setPersona] = useState(team[0]?.id ?? "");
  const [gid, setGid] = useState(String(tabs[0]?.gid ?? ""));
  const [columna, setColumna] = useState("");
  const [valor, setValor] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tab = tabs.find((t) => String(t.gid) === gid) ?? tabs[0];
  const nameOf = (id: string) => team.find((t) => t.id === id)?.nombre ?? "";
  const save = async (next: Share[]) => {
    const p = SheetSchemas.shares.safeParse({ personas: next.map((s) => ({ ...s, encabezado: tabs.find((t) => t.gid === s.gid)?.encabezado ?? 0 })) });
    if (!p.success) return setError(p.error.issues[0].message);
    setBusy(true);
    setError(null);
    try {
      await api.shareSheet(sheet.id, p.data);
      setList(next);
      setValor("");
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!tab) return null;
  const limite: SheetLimit = columna ? { tipo: "filas", columna, valor: valor.trim() } : { tipo: "todo" };
  const columns = [...new Set(tab.columnas.filter((c) => c.trim()))];
  return (
    <div className="sheets__share">
      {!!list.length && (
        <ul className="orgs">
          {list.map((s, i) => (
            <li key={`${s.persona}-${s.gid}-${i}`}>
              <span className="orgs__main">
                <span className="orgs__name">{nameOf(s.persona)}</span>
                <small>
                  {tabs.find((t) => t.gid === s.gid)?.nombre}: {limitText(s.limite)}
                </small>
              </span>
              <IconButton icon="x" size="sm" label={`Dejar de compartir con ${nameOf(s.persona)}`} disabled={busy} onClick={() => void save(list.filter((_, j) => j !== i))} />
            </li>
          ))}
        </ul>
      )}
      <form
        className="form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save([...list.filter((s) => s.persona !== persona || s.gid !== tab.gid), { persona, gid: tab.gid, limite }]);
        }}
      >
        <div className="form-grid">
          <Field label="Persona">{(id) => <Select id={id} value={persona} onChange={setPersona} options={team.map((t) => ({ value: t.id, label: t.nombre }))} />}</Field>
          <Field label="Pestaña">
            {(id) => (
              <Select
                id={id}
                value={gid}
                onChange={(v) => {
                  setGid(v);
                  setColumna("");
                }}
                options={tabs.map((t) => ({ value: String(t.gid), label: t.nombre }))}
              />
            )}
          </Field>
          <Field label="Qué puede cambiar">
            {(id) => <Select id={id} value={columna} onChange={setColumna} options={[{ value: "", label: "Toda la pestaña" }, ...columns.map((c) => ({ value: c, label: `Solo sus filas, según «${c}»` }))]} />}
          </Field>
          {columna && (
            <Field label="Su nombre en la hoja" hint={`Como aparece en «${columna}».`}>
              {(id) => <Input id={id} value={valor} onChange={(e) => setValor(e.target.value)} placeholder={nameOf(persona)} />}
            </Field>
          )}
        </div>
        {error && <p className="field__error">{error}</p>}
        <div className="form__actions">
          <Button type="submit" loading={busy}>
            Compartir
          </Button>
        </div>
      </form>
      <p className="login-action__hint">La persona también necesita permiso para editar la hoja en Google.</p>
    </div>
  );
}

function ChangeItem({ change, onChanged }: { change: SheetChange; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const undo = () =>
    run(async () => {
      const p = await api.undoSheetChange(change.id);
      if (!(await confirm({ title: "Deshacer este cambio", message: p.resumen.slice(1).join("; "), confirmLabel: "Deshacer" }))) return;
      await api.applySheetChange(p.id, p.snapshotHash);
      toast("ok", "La hoja volvió a como estaba.");
    });
  return (
    <li>
      <span className="dev__name">
        {change.detalle.slice(0, 3).join(" · ")}
        {change.detalle.length > 3 ? ` y ${change.detalle.length - 3} más` : ""}
        <small>{[change.estado, `${change.hoja}, ${change.pestana}`, when(change.creado), change.motivo].filter(Boolean).join(" · ")}</small>
        {!!change.verificado?.length && <small>Comprobado en Drive: {change.verificado.slice(0, 5).join(" · ")}{change.verificado.length > 5 ? ` y ${change.verificado.length - 5} más` : ""}</small>}
      </span>
      {change.deshacer && (
        <Button size="sm" variant="ghost" loading={busy} onClick={() => void undo()}>
          Deshacer
        </Button>
      )}
      {change.porConfirmar && (
        <span className="conn__row">
          <Button size="sm" loading={busy} onClick={() => void run(() => api.confirmSheetChange(change.id, true))}>
            Sí quedó
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.confirmSheetChange(change.id, false))}>
            No quedó
          </Button>
        </span>
      )}
    </li>
  );
}

/** Enlace del espacio de Google Chat: el propio o el que puso el líder para su equipo. */
export function ChatSpace({ onDone }: { onDone: () => void }) {
  const [space, setSpace] = useState<Awaited<ReturnType<typeof api.chatSpace>> | null>(null);
  const [form, setForm] = useState({ enlace: "", nombre: "", equipo: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const load = useCallback(() => api.chatSpace().then(setSpace, (e: Error) => toast("error", e.message)), [toast]);
  useEffect(() => void load(), [load]);
  if (!space) return <Spinner />;
  const s = space.espacio;
  const change = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast("ok", done);
      setForm({ enlace: "", nombre: "", equipo: false });
      setOpen(false);
      await load();
      onDone();
    } catch (e) {
      setErrors({ enlace: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  if (s && !open) {
    return (
      <div className="login-action">
        <p className="login-action__hint">
          {s.propio ? `Linky escribe en «${s.nombre}» con tu nombre${s.equipo ? ", y tu equipo también" : ""}.` : `Tu líder conectó «${s.nombre}» para el equipo: Linky escribe ahí con tu nombre.`} No puede leer los mensajes.
        </p>
        <div className="conn__row">
          <Button variant="ghost" icon="pencil" onClick={() => setOpen(true)}>
            Cambiar espacio
          </Button>
          {s.propio && (
            <Button variant="ghost" icon="logout" loading={busy} onClick={() => void change(api.removeChatSpace, "Google Chat desconectado.")}>
              Desconectar
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <form
      className="form form--compact"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const p = SheetSchemas.chatSpace.safeParse(form);
        if (!p.success) return setErrors(fieldErrors(p.error));
        setErrors({});
        void change(() => api.setChatSpace(p.data), "Google Chat conectado.");
      }}
    >
      <Field label="Enlace del espacio" error={errors.enlace} hint="En Google Chat, abre el espacio › Apps e integraciones › Webhooks › Agregar, y copia el enlace.">
        {(id) => <SecretInput id={id} value={form.enlace} onChange={(enlace) => setForm({ ...form, enlace })} placeholder="https://chat.googleapis.com/v1/spaces/…" aria-invalid={!!errors.enlace} />}
      </Field>
      <Field label="Nombre del espacio" error={errors.nombre}>
        {(id) => <Input id={id} value={form.nombre} maxLength={80} onChange={(e) => setForm({ ...form, nombre: e.target.value })} aria-invalid={!!errors.nombre} />}
      </Field>
      {space.puedeCompartir && <Switch checked={form.equipo} onChange={(equipo) => setForm({ ...form, equipo })} label="Que también lo use mi equipo" />}
      <div className="form__actions">
        {open && (
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
        )}
        <Button type="submit" variant="primary" icon="lock" loading={busy}>
          Conectar Google Chat
        </Button>
      </div>
    </form>
  );
}
