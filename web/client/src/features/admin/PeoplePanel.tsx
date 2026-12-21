/**
 * Personas (solo admin): crear cuentas con correo y contraseña inicial (sin enlaces), asignar el rol
 * (admin, líder o usuario), la persona a cargo y la etiqueta de Azure de cada líder, desactivar,
 * desbloquear, poner una contraseña nueva y ver la auditoría (acciones y accesos a secretos). El servidor vuelve a
 * validar el rol en cada ruta.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { passwordMessage, passwordMin, passwordProblem } from "../../../../shared/password";
import type { AdminReminder, AdminUser, AuditEntry, LoginAttemptEntry, LoginResult, SecretAccessEntry, SessionInfo } from "../../../../shared/protocol";
import { ASSIGNABLE_ROLES, ROLE_LABEL, leadsTeam, type AssignableRole } from "../../../../shared/roles";
import { MSG } from "../../../../shared/messages";
import { LIMITS, Schemas, fieldErrors, firstError } from "../../../../shared/schemas";
import { ApiError, api, type PersonPatch } from "../../api";
import { PersonHu } from "../azure/HuPermission";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, Overlay, PasswordInput, Select, Spinner, useConfirm, useToast } from "../../ui/primitives";
import { IncorporationPanel } from "./IncorporationPanel";
import { BridgePanel } from "./BridgePanel";
import { PlatformPanel } from "./PlatformPanel";

const SECRET: Record<string, string> = {
  "azure.pat": "Token de Azure DevOps",
  "azure.web-session": "Sesión web de Azure",
  "ripor.session": "Sesión de Ripor",
  "google.calendar-ical": "Dirección iCal de Calendar",
  "google.account": "Cuenta de Google",
  "google.chat-webhook": "Enlace de Google Chat",
  "web.master-key": "Clave maestra",
  "web.vault-key": "Clave de la bóveda",
  "ai.api-key": "Clave del proveedor de IA",
  "database.password": "Contraseña de la base",
};
const LOGIN: Record<LoginResult, string> = {
  entro: "Entró",
  clave: "Contraseña incorrecta",
  desconocida: "Correo sin cuenta",
  desactivada: "Cuenta desactivada",
  bloqueado: "En espera por varios intentos",
};
const ACTION: Record<SecretAccessEntry["action"], string> = { read: "Leer", write: "Escribir", delete: "Borrar" };
const RESULT: Record<SecretAccessEntry["result"], string> = { ok: "correcto", missing: "no existe", error: "error" };
/** "azure.pat:contoso" → "Token de Azure DevOps (contoso)". */
function secretLabel(name: string) {
  const [base, scope] = name.split(":", 2);
  const label = SECRET[base] ?? name;
  return scope && SECRET[base] ? `${label} (${scope})` : label;
}
/** "2026-11-04" → "4 nov". */
const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "UTC" });
const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const ROLE_OPTIONS = [...ASSIGNABLE_ROLES].reverse().map((r) => ({ value: r, label: ROLE_LABEL[r] }));
const NO_LEADER = "";

/** Líderes y admins activos que pueden tener a alguien a cargo (nunca la misma persona). */
const leaderOptions = (people: AdminUser[], selfId: string | null) => [
  { value: NO_LEADER, label: "Nadie" },
  ...people.filter((p) => !p.disabled && leadsTeam(p.role) && p.id !== selfId).map((p) => ({ value: p.id, label: `${p.name || p.email} (${ROLE_LABEL[p.role]})` })),
];

/** Rol, persona a cargo, etiqueta de Azure y cuenta en Azure de una cuenta. `fixed`: su propia cuenta u owner, que aquí no cambian de rol. */
function RoleEditor({ person, people, fixed, onSave }: { person: AdminUser; people: AdminUser[]; fixed: boolean; onSave: (patch: PersonPatch) => Promise<void> }) {
  const [role, setRole] = useState(person.role);
  const [leaderId, setLeaderId] = useState(person.leaderId ?? NO_LEADER);
  const [teamTag, setTeamTag] = useState(person.teamTag ?? "");
  const [azure, setAzure] = useState(person.azureAccount ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = role !== person.role || leaderId !== (person.leaderId ?? NO_LEADER) || (leadsTeam(role) && teamTag.trim() !== (person.teamTag ?? "")) || azure.trim() !== (person.azureAccount ?? "");
  const save = async () => {
    setBusy(true);
    await onSave({ ...(role !== person.role ? { role: role as AssignableRole } : {}), leaderId: leaderId || null, ...(leadsTeam(role) ? { teamTag: teamTag.trim() || null } : {}), azureAccount: azure.trim() || null });
    setBusy(false);
  };
  return (
    <div className="person__area form-grid form-grid--go">
      <Field label="Rol">{(id) => (fixed ? <Input id={id} readOnly value={ROLE_LABEL[role]} /> : <Select id={id} value={role as AssignableRole} onChange={setRole} options={ROLE_OPTIONS} />)}</Field>
      <Field label="A cargo de">{(id) => <Select id={id} value={leaderId} onChange={setLeaderId} options={leaderOptions(people, person.id)} />}</Field>
      {leadsTeam(role) && (
        <Field label="Etiqueta en Azure" hint={!person.teamTag && person.teamTagDeducida ? `Sin ponerla, Linky usa ${person.teamTagDeducida} porque lo nombra. Escríbela para confirmarla.` : undefined}>
          {(id) => <Input id={id} value={teamTag} maxLength={LIMITS.teamTagChars} placeholder={person.teamTagDeducida ?? "La de sus Tasks"} onChange={(e) => setTeamTag(e.target.value)} />}
        </Field>
      )}
      <Field label="Cuenta en Azure" hint="Solo si en Azure usa otro correo: ahí se le asigna lo que su líder crea por ella.">
        {(id) => <Input id={id} value={azure} maxLength={200} placeholder={person.email ?? "correo@empresa.com"} onChange={(e) => setAzure(e.target.value)} />}
      </Field>
      <div className="form-go">
        <Button variant="secondary" icon="check" disabled={!dirty} loading={busy} onClick={() => void save()}>
          Guardar
        </Button>
      </div>
    </div>
  );
}

/** Nombre y correo de una cuenta. */
function PersonData({ person, onSave, onCancel }: { person: AdminUser; onSave: (patch: PersonPatch) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(person.name);
  const [email, setEmail] = useState(person.email ?? "");
  const [busy, setBusy] = useState(false);
  const check = Schemas.patchUser.safeParse({ name, email });
  const dirty = name.trim() !== person.name || email.trim().toLowerCase() !== (person.email ?? "");
  return (
    <form
      className="person__area form-grid form-grid--go"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!check.success || !dirty) return;
        setBusy(true);
        await onSave({ name: check.data.name, email: check.data.email });
        setBusy(false);
      }}
    >
      <Field label="Nombre" error={name.trim() ? null : MSG.required}>{(id) => <Input id={id} value={name} maxLength={LIMITS.nameChars} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Correo" error={check.success || !email ? null : MSG.emailInvalid}>{(id) => <Input id={id} type="email" value={email} maxLength={LIMITS.emailChars} onChange={(e) => setEmail(e.target.value)} />}</Field>
      <div className="form-go">
        <Button type="submit" variant="secondary" icon="check" disabled={!check.success || !dirty} loading={busy}>
          Guardar datos
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

/** Contraseña nueva que pone el admin (la persona la cambia al entrar). */
function PasswordReset({ person, onDone }: { person: AdminUser; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.resetPassword.safeParse({ password });
    if (!v.success) return setError(firstError(v.error));
    const problem = passwordProblem(password, person);
    if (problem) return setError(passwordMessage(problem, person.role));
    setBusy(true);
    try {
      await api.resetPassword(person.id, v.data.password);
      toast("ok", "Contraseña nueva guardada. Entrégala solo a esa persona: la cambiará al entrar.");
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="person__reset form-grid form-grid--go" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={`Contraseña nueva para ${person.name || person.email}`} error={error ?? undefined} hint={`Mínimo ${passwordMin(person.role)} caracteres. La cambiará al entrar.`}>
        {(id) => <PasswordInput id={id} value={password} onChange={setPassword} autoComplete="new-password" />}
      </Field>
      <div className="form-go">
        <Button variant="ghost" type="button" onClick={onDone}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" loading={busy}>
          Guardar
        </Button>
      </div>
    </form>
  );
}

const EMPTY_FORM = { name: "", email: "", role: "usuario" as AssignableRole, password: "", leaderId: NO_LEADER, teamTag: "" };

export function PeoplePanel({ open, onClose, session }: { open: boolean; onClose: () => void; session: SessionInfo }) {
  const [people, setPeople] = useState<AdminUser[] | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [logins, setLogins] = useState<LoginAttemptEntry[] | null>(null);
  const [secrets, setSecrets] = useState<SecretAccessEntry[] | null>(null);
  const [reminders, setReminders] = useState<AdminReminder[] | null>(null);
  const [tab, setTab] = useState<"people" | "onboarding" | "daily" | "logins" | "audit" | "secrets" | "platform">("people");
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState<string | null>(null);
  const [editingData, setEditingData] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setPeople(await api.people());
    } catch (e) {
      setPeople([]);
      toast("error", (e as Error).message);
    }
  }, [toast]);

  // Cada pestaña carga lo suyo al abrirla; si falla, queda vacía con el aviso (no un cargando sin fin).
  useEffect(() => {
    if (!open) return;
    const fail = (e: Error) => toast("error", e.message);
    if (tab === "people") void load();
    if (tab === "daily") void api.adminReminders().then(setReminders, (e: Error) => (setReminders([]), fail(e)));
    if (tab === "logins") void api.logins().then(setLogins, (e: Error) => (setLogins([]), fail(e)));
    if (tab === "audit") void api.audit().then(setAudit, (e: Error) => (setAudit([]), fail(e)));
    if (tab === "secrets") void api.secretAccess().then(setSecrets, (e: Error) => (setSecrets([]), fail(e)));
  }, [open, tab, load, toast]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast("ok", ok);
      await load();
      return true;
    } catch (e) {
      toast("error", (e as Error).message);
      return false;
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.newUser.safeParse({ ...form, leaderId: form.leaderId || null, teamTag: leadsTeam(form.role) ? form.teamTag : null });
    if (!v.success) return setErrors(fieldErrors(v.error));
    setErrors({});
    setBusy(true);
    try {
      await api.addPerson(v.data);
      toast("ok", `Cuenta creada para ${v.data.email}. Entrégale su contraseña inicial: la cambiará al entrar.`);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      // Correo ya usado (409): junto al campo. Cualquier otro error, como aviso.
      if (err instanceof ApiError && err.status === 409) setErrors({ email: err.message });
      else toast("error", (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Personas">
      <div className="sheet people-sheet">
        <header className="sheet__head">
          <div>
            <h2>Personas</h2>
            <p className="sheet__sub">
              <Icon name="shield" size={13} /> Cuentas, roles y accesos. No ves conversaciones, memoria, adjuntos ni tokens de nadie.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="people-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "people"} className={tab === "people" ? "is-active" : ""} onClick={() => setTab("people")}>
            Cuentas
          </button>
          <button type="button" role="tab" aria-selected={tab === "onboarding"} className={tab === "onboarding" ? "is-active" : ""} onClick={() => setTab("onboarding")}>
            Incorporación
          </button>
          <button type="button" role="tab" aria-selected={tab === "daily"} className={tab === "daily" ? "is-active" : ""} onClick={() => setTab("daily")}>
            Registro diario
          </button>
          <button type="button" role="tab" aria-selected={tab === "logins"} className={tab === "logins" ? "is-active" : ""} onClick={() => setTab("logins")}>
            Ingresos
          </button>
          <button type="button" role="tab" aria-selected={tab === "audit"} className={tab === "audit" ? "is-active" : ""} onClick={() => setTab("audit")}>
            Auditoría
          </button>
          <button type="button" role="tab" aria-selected={tab === "secrets"} className={tab === "secrets" ? "is-active" : ""} onClick={() => setTab("secrets")}>
            Secretos
          </button>
          <button type="button" role="tab" aria-selected={tab === "platform"} className={tab === "platform" ? "is-active" : ""} onClick={() => setTab("platform")}>
            Plataforma
          </button>
        </div>
        <div className="sheet__body">
          {tab === "platform" ? (
            <>
              <PlatformPanel active={open} />
              <BridgePanel active={open} />
            </>
          ) : tab === "onboarding" ? (
            <IncorporationPanel active={open} />
          ) : tab === "people" ? (
            <>
              <form className="people-add" onSubmit={(e) => void create(e)} noValidate>
                <div className="form-grid form-grid--3">
                <Field label="Nombre" error={errors.name}>
                  {(id) => <Input id={id} value={form.name} maxLength={LIMITS.nameChars} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
                </Field>
                <Field label="Correo (usuario)" error={errors.email}>
                  {(id) => <Input id={id} type="email" value={form.email} maxLength={LIMITS.emailChars} autoComplete="off" onChange={(e) => setForm({ ...form, email: e.target.value })} />}
                </Field>
                <Field label="Contraseña inicial" error={errors.password} hint={`Mínimo ${passwordMin(form.role)} caracteres`}>
                  {(id) => <PasswordInput id={id} value={form.password} onChange={(password) => setForm({ ...form, password })} autoComplete="new-password" />}
                </Field>
                </div>
                <div className="form-grid form-grid--go">
                <Field label="Rol">{(id) => <Select id={id} value={form.role} onChange={(role) => setForm({ ...form, role })} options={ROLE_OPTIONS} />}</Field>
                <Field label="A cargo de" error={errors.leaderId}>
                  {(id) => <Select id={id} value={form.leaderId} onChange={(leaderId) => setForm({ ...form, leaderId })} options={leaderOptions(people ?? [], null)} />}
                </Field>
                {leadsTeam(form.role) && (
                  <Field label="Etiqueta en Azure" error={errors.teamTag}>
                    {(id) => <Input id={id} value={form.teamTag} maxLength={LIMITS.teamTagChars} placeholder="La de sus Tasks" onChange={(e) => setForm({ ...form, teamTag: e.target.value })} />}
                  </Field>
                )}
                <div className="form-go">
                  <Button variant="primary" icon="plus" type="submit" loading={busy}>
                    Crear cuenta
                  </Button>
                </div>
                </div>
              </form>
              {people === null ? (
                <div className="center pad">
                  <Spinner size={20} />
                </div>
              ) : (
                <ul className="people-list">
                  {people.map((p) => {
                    const self = p.id === session.user.id;
                    const fixed = self || p.role === "owner";
                    const locked = p.lockedUntil && p.lockedUntil > Date.now();
                    const leader = p.leaderId ? people.find((x) => x.id === p.leaderId) : undefined;
                    return (
                      <li key={p.id} className={`person ${p.disabled ? "is-disabled" : ""}`}>
                        <div className="person__meta">
                          <span className="person__name">
                            {p.name || p.email || "(sin nombre)"} {self && <span className="muted small">(tú)</span>}
                          </span>
                          <span className="person__sub">{p.email ?? "sin correo"}</span>
                          <span className="person__tags">
                            <span className="tag">{ROLE_LABEL[p.role]}</span>
                            {p.teamTag && <span className="tag">Etiqueta: {p.teamTag}</span>}
                            {leadsTeam(p.role) && !p.teamTag && (p.teamTagDeducida ? <span className="tag" title="Sin etiqueta puesta: Linky usa la etiqueta de líder del área que lo nombra.">Etiqueta deducida: {p.teamTagDeducida}</span> : <span className="tag tag--warn" title="Sin ella, lo que su equipo etiqueta no cuenta como de su equipo al escribir en Azure.">Líder sin etiqueta de equipo</span>)}
                            {p.azureAccount && <span className="tag">En Azure: {p.azureAccount}</span>}
                            {!leadsTeam(p.role) && p.huProjects.some((g) => g.estado === "activo") && <span className="tag">Crea sus HU</span>}
                            {leader && <span className="tag">A cargo de {leader.name || leader.email}</span>}
                            {p.disabled && <span className="tag tag--warn">Desactivada</span>}
                            {!p.disabled && !p.hasPassword && <span className="tag">Sin contraseña</span>}
                            {!p.disabled && p.mustChangePassword && <span className="tag">Debe cambiar su contraseña</span>}
                            {locked && <span className="tag tag--warn">Bloqueada hasta {when(p.lockedUntil!)}</span>}
                          </span>
                        </div>
                        <div className="person__actions">
                          {locked && (
                            <Button size="sm" icon="lock" onClick={() => void act(() => api.unlockPerson(p.id), "Cuenta desbloqueada.")}>
                              Desbloquear
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" icon="pencil" aria-label={`Editar datos de ${p.name || p.email}`} aria-expanded={editingData === p.id} onClick={() => setEditingData(editingData === p.id ? null : p.id)}>
                            Editar datos
                          </Button>
                          {!p.disabled && p.email && !self && (
                            <Button size="sm" icon="lock" onClick={() => setResetting(resetting === p.id ? null : p.id)}>
                              Contraseña nueva
                            </Button>
                          )}
                          {!fixed && (
                            <Button
                              size="sm"
                              variant={p.disabled ? "secondary" : "danger"}
                              onClick={async () => {
                                if (!p.disabled) {
                                  const ok = await confirm({
                                    title: "Desactivar cuenta",
                                    message: `${p.name || p.email} no podrá entrar y se cerrarán sus sesiones. Sus datos no se borran. Pídele que revoque su token de Azure DevOps y cierre Ripor y Google.`,
                                    confirmLabel: "Desactivar",
                                    tone: "danger",
                                  });
                                  if (!ok) return;
                                }
                                await act(() => api.updatePerson(p.id, { disabled: !p.disabled }), p.disabled ? "Cuenta reactivada." : "Cuenta desactivada.");
                              }}
                            >
                              {p.disabled ? "Reactivar" : "Desactivar"}
                            </Button>
                          )}
                        </div>
                        <RoleEditor key={`${p.id}:${p.role}:${p.leaderId}:${p.teamTag}:${p.azureAccount}`} person={p} people={people} fixed={fixed} onSave={async (patch) => void (await act(() => api.updatePerson(p.id, patch), "Cuenta actualizada."))} />
                        {!p.disabled && !leadsTeam(p.role) && <PersonHu id={p.id} nombre={p.name || p.email || "esta persona"} porRol={false} proyectos={p.huProjects} onChanged={() => void load()} />}
                        {editingData === p.id && <PersonData person={p} onCancel={() => setEditingData(null)} onSave={async (patch) => { if (await act(() => api.updatePerson(p.id, patch), "Datos actualizados.")) setEditingData(null); }} />}
                        {resetting === p.id && <PasswordReset person={p} onDone={() => (setResetting(null), void load())} />}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : tab === "daily" ? (
            reminders === null ? (
              <div className="center pad">
                <Spinner size={20} />
              </div>
            ) : (
              <ul className="people-list" aria-label="Días pendientes por persona">
                {reminders.map((r) => (
                  <li key={r.userId} className="person">
                    <div className="person__meta">
                      <span className="person__name">{r.name || "(sin nombre)"}</span>
                      <span className="person__sub">
                        {!r.enabled ? "Recordatorios apagados" : r.count ? r.days.map(shortDay).join(", ") : "Al día"}
                        {r.enabled && r.checkedAt ? ` · revisado ${when(r.checkedAt)}` : ""}
                      </span>
                    </div>
                    <div className="person__actions">
                      {!r.enabled ? <span className="tag">Apagados</span> : r.count ? <span className="tag tag--warn">{r.count} día{r.count === 1 ? "" : "s"} pendiente{r.count === 1 ? "" : "s"}</span> : <span className="tag">Al día</span>}
                    </div>
                  </li>
                ))}
                {!reminders.length && (
                  <li className="audit-list__empty">
                    <EmptyState compact size={44} title="Sin personas" text="Aquí ves quién tiene días laborables por registrar. Solo el conteo y los días, nunca el contenido de sus registros." />
                  </li>
                )}
              </ul>
            )
          ) : tab === "logins" ? (
            logins === null ? (
              <div className="center pad">
                <Spinner size={20} />
              </div>
            ) : (
              <ul className="audit-list" aria-label="Intentos de ingreso">
                {logins.map((a) => (
                  <li key={a.id}>
                    <span className="audit-list__at">{when(a.at)}</span>
                    <span className="audit-list__action">{a.result === "entro" ? LOGIN[a.result] : <span className="tag tag--warn">{LOGIN[a.result]}</span>}</span>
                    <span className="audit-list__who">{a.who ?? "nadie de Linky"}</span>
                    <span className="audit-list__detail">
                      {a.device} · {a.ip}
                    </span>
                  </li>
                ))}
                {!logins.length && (
                  <li className="audit-list__empty">
                    <EmptyState compact size={44} title="Sin ingresos registrados" text="Aquí aparece cada vez que alguien entra o lo intenta: quién, cuándo y desde dónde." />
                  </li>
                )}
              </ul>
            )
          ) : tab === "secrets" ? (
            secrets === null ? (
              <div className="center pad">
                <Spinner size={20} />
              </div>
            ) : (
              <ul className="audit-list" aria-label="Accesos a secretos">
                {secrets.map((a) => (
                  <li key={a.id}>
                    <span className="audit-list__at">{when(a.at)}</span>
                    <span className="audit-list__action">
                      {ACTION[a.action]} · {secretLabel(a.secret)}
                    </span>
                    <span className="audit-list__who">{a.who ?? (a.userId ? "cuenta borrada" : "equipo")}</span>
                    <span className="audit-list__detail">
                      {a.result === "error" ? <span className="tag tag--warn">{RESULT[a.result]}</span> : RESULT[a.result]} · {a.actor}
                      {a.pid !== null ? ` #${a.pid}` : ""} · {a.backend}
                    </span>
                  </li>
                ))}
                {!secrets.length && (
                  <li className="audit-list__empty">
                    <EmptyState compact size={44} title="Sin accesos a secretos" text="Aquí aparece cada lectura o cambio de un secreto: quién, cuándo y desde dónde, nunca su valor." />
                  </li>
                )}
              </ul>
            )
          ) : audit === null ? (
            <div className="center pad">
              <Spinner size={20} />
            </div>
          ) : (
            <ul className="audit-list">
              {audit.map((a) => (
                <li key={a.id}>
                  <span className="audit-list__at">{when(a.at)}</span>
                  <span className="audit-list__action">{a.action}</span>
                  <span className="audit-list__who">{a.who ?? (a.userId ? "cuenta borrada" : "sistema")}</span>
                  {a.detail && <span className="audit-list__detail">{a.detail}</span>}
                </li>
              ))}
              {!audit.length && (
                <li className="audit-list__empty">
                  <EmptyState compact size={44} title="Sin actividad registrada" text="Aquí aparecen los accesos, los cambios de cuentas y las aprobaciones de escrituras." />
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
    </Overlay>
  );
}
