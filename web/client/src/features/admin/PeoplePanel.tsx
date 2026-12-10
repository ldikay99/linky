/**
 * Personas (solo admin): crear cuentas con enlace de activación, cambiar rol, desactivar, desbloquear, dar un enlace
 * para una contraseña nueva y ver la auditoría (acciones y accesos a secretos). El servidor vuelve a validar el rol en cada ruta.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AccountLink, AdminReminder, AdminUser, AuditEntry, SecretAccessEntry, SessionInfo } from "../../../../shared/protocol";
import { LIMITS, Schemas, fieldErrors } from "../../../../shared/schemas";
import { ApiError, api } from "../../api";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, Overlay, Select, Spinner, useConfirm, useToast } from "../../ui/primitives";
import { IncorporationPanel } from "./IncorporationPanel";
import { PlatformPanel } from "./PlatformPanel";

const ROLE: Record<AdminUser["role"], string> = { owner: "Dueña", admin: "Admin", member: "Miembro" };
const SECRET: Record<string, string> = {
  "azure.pat": "Token de Azure DevOps",
  "azure.web-session": "Sesión web de Azure",
  "ripor.session": "Sesión de Ripor",
  "google.calendar-ical": "Dirección iCal de Calendar",
  "web.master-key": "Clave maestra",
  "web.vault-key": "Clave de la bóveda",
  "ai.api-key": "Clave del proveedor de IA",
  "database.password": "Contraseña de la base",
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

function LinkBox({ data, onClose }: { data: AccountLink; onClose: () => void }) {
  const toast = useToast();
  return (
    <div className="people-link" role="status">
      <p>
        <strong>Enlace para {data.user.email}</strong> · vence {when(data.expiresAt)} · sirve una vez. Entrégalo solo a esa persona: con él crea su contraseña.
      </p>
      <div className="people-link__row">
        <Input readOnly value={data.link} onFocus={(e) => e.currentTarget.select()} aria-label="Enlace de activación" />
        <Button
          size="sm"
          icon="copy"
          onClick={() =>
            void navigator.clipboard.writeText(data.link).then(
              () => toast("ok", "Enlace copiado."),
              () => toast("error", "No se pudo copiar. Selecciona el enlace y cópialo."),
            )
          }
        >
          Copiar
        </Button>
        <IconButton icon="x" size="sm" label="Ocultar enlace" onClick={onClose} />
      </div>
    </div>
  );
}

export function PeoplePanel({ open, onClose, session }: { open: boolean; onClose: () => void; session: SessionInfo }) {
  const [people, setPeople] = useState<AdminUser[] | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [secrets, setSecrets] = useState<SecretAccessEntry[] | null>(null);
  const [reminders, setReminders] = useState<AdminReminder[] | null>(null);
  const [tab, setTab] = useState<"people" | "onboarding" | "daily" | "audit" | "secrets" | "platform">("people");
  const [form, setForm] = useState({ name: "", email: "", role: "member" as "admin" | "member" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<AccountLink | null>(null);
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
    if (tab === "audit") void api.audit().then(setAudit, (e: Error) => (setAudit([]), fail(e)));
    if (tab === "secrets") void api.secretAccess().then(setSecrets, (e: Error) => (setSecrets([]), fail(e)));
  }, [open, tab, load, toast]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast("ok", ok);
      await load();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.newUser.safeParse(form);
    if (!v.success) return setErrors(fieldErrors(v.error));
    setErrors({});
    setBusy(true);
    try {
      const r = await api.addPerson(v.data.name, v.data.email, v.data.role);
      setLink(r);
      setForm({ name: "", email: "", role: "member" });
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
      <div className="sheet">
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
            <PlatformPanel active={open} />
          ) : tab === "onboarding" ? (
            <IncorporationPanel active={open} />
          ) : tab === "people" ? (
            <>
              <form className="people-add" onSubmit={(e) => void create(e)} noValidate>
                <Field label="Nombre" error={errors.name}>
                  {(id) => <Input id={id} value={form.name} maxLength={LIMITS.nameChars} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
                </Field>
                <Field label="Correo" error={errors.email}>
                  {(id) => <Input id={id} type="email" value={form.email} maxLength={LIMITS.emailChars} onChange={(e) => setForm({ ...form, email: e.target.value })} />}
                </Field>
                <Field label="Rol">
                  {(id) => (
                    <Select
                      id={id}
                      value={form.role}
                      onChange={(role) => setForm({ ...form, role })}
                      options={[
                        { value: "member", label: "Miembro" },
                        { value: "admin", label: "Admin" },
                      ]}
                    />
                  )}
                </Field>
                <Button variant="primary" size="md" icon="plus" type="submit" loading={busy}>
                  Crear cuenta
                </Button>
              </form>
              {link && <LinkBox data={link} onClose={() => setLink(null)} />}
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
                    return (
                      <li key={p.id} className={`person ${p.disabled ? "is-disabled" : ""}`}>
                        <div className="person__meta">
                          <span className="person__name">
                            {p.name || p.email || "(sin nombre)"} {self && <span className="muted small">(tú)</span>}
                          </span>
                          <span className="person__sub">{p.email ?? "sin correo"}</span>
                          <span className="person__tags">
                            <span className="tag">{ROLE[p.role]}</span>
                            {p.disabled && <span className="tag tag--warn">Desactivada</span>}
                            {!p.disabled && !p.hasPassword && <span className="tag">Sin activar</span>}
                            {locked && <span className="tag tag--warn">Bloqueada hasta {when(p.lockedUntil!)}</span>}
                          </span>
                        </div>
                        <div className="person__actions">
                          {locked && (
                            <Button size="sm" icon="lock" onClick={() => void act(() => api.unlockPerson(p.id), "Cuenta desbloqueada.")}>
                              Desbloquear
                            </Button>
                          )}
                          {!p.disabled && p.email && (
                            <Button
                              size="sm"
                              icon="refresh"
                              onClick={async () => {
                                try {
                                  setLink(await api.personLink(p.id));
                                } catch (e) {
                                  toast("error", (e as Error).message);
                                }
                              }}
                            >
                              Enlace nuevo
                            </Button>
                          )}
                          {!fixed && (
                            <Button size="sm" variant="ghost" onClick={() => void act(() => api.updatePerson(p.id, { role: p.role === "admin" ? "member" : "admin" }), "Rol actualizado.")}>
                              {p.role === "admin" ? "Hacer miembro" : "Hacer admin"}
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
