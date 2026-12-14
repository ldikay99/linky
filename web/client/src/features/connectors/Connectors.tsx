import { useCallback, useEffect, useState } from "react";
import type { Connector, ConnectorsResponse } from "../../../../shared/protocol";
import { MSG } from "../../../../shared/messages";
import { LIMITS, Schemas, fieldErrors } from "../../../../shared/schemas";
import { api, type AzureOrg } from "../../api";
import { useSession } from "../../state/session";
import { EmptyState } from "../../ui/brand";
import { Icon, type IconName } from "../../ui/icons";
import { Button, Field, IconButton, Input, Overlay, SecretInput, Spinner, StatusDot, Switch, useConfirm, useToast } from "../../ui/primitives";

const ICON: Record<Connector["id"], IconName> = { azure: "boards", google: "account", ripor: "clock", chat: "message", dev: "branch" };
export const STATE_TEXT: Record<Connector["state"], string> = { connected: "Conectado", attention: "Revisar", disconnected: "Sin conectar", optional: "Opcional" };

export function useConnectors() {
  const [data, setData] = useState<ConnectorsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.connectors(force));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  const aggregate = !data ? "busy" : data.connectors.some((c) => !c.optional && c.state === "disconnected") ? "disconnected" : data.connectors.some((c) => c.state === "attention") ? "attention" : "connected";
  return { data, loading, error, load, aggregate: aggregate as Connector["state"] | "busy" };
}

export function AzureConnect({ onDone, compact }: { onDone?: () => void; compact?: boolean }) {
  const [org, setOrg] = useState("https://dev.azure.com/");
  const [pat, setPat] = useState("");
  const [primary, setPrimary] = useState(true);
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState<{ org?: boolean; pat?: boolean }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const toast = useToast();
  // Mismas reglas que el servidor: si aquí es válido, allá también.
  const check = Schemas.azureConnect.safeParse({ organizationUrl: org, pat, primary });
  const errors = check.success ? {} : fieldErrors(check.error);
  return (
    <form
      className={`form ${compact ? "form--compact" : ""}`}
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setTouched({ org: true, pat: true });
        if (!check.success) return;
        setBusy(true);
        setServerError(null);
        try {
          const r = await api.connectAzure(check.data.organizationUrl, check.data.pat, check.data.primary);
          setPat("");
          setTouched({});
          toast("ok", r.user ? `Azure conectado como ${r.user}.` : "Azure conectado.");
          onDone?.();
        } catch (err) {
          setServerError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Organización" error={touched.org ? errors.organizationUrl : null} hint="La dirección de tu organización en Azure DevOps.">
        {(id) => <Input id={id} value={org} onChange={(e) => setOrg(e.target.value)} onBlur={() => setTouched((t) => ({ ...t, org: true }))} placeholder="https://dev.azure.com/tu-organizacion" inputMode="url" autoComplete="off" spellCheck={false} aria-invalid={touched.org && !!errors.organizationUrl} />}
      </Field>
      <Field
        label="Token personal (PAT)"
        error={(touched.pat ? errors.pat : null) ?? serverError}
        hint={
          <>
            Créalo en Azure: <em>User settings → Personal access tokens</em>, con <strong>Full access</strong> y <strong>90 días</strong>. Se guarda cifrado y no se vuelve a mostrar.
          </>
        }
      >
        {(id) => <SecretInput id={id} value={pat} onChange={(v) => { setPat(v); setServerError(null); }} onBlur={() => setTouched((t) => ({ ...t, pat: !!pat || t.pat }))} placeholder="Pega tu token" aria-invalid={touched.pat && !!errors.pat} />}
      </Field>
      <Switch checked={primary} onChange={setPrimary} label="Usar como organización principal" />
      <div className="form__actions">
        <Button type="submit" variant="primary" icon="lock" loading={busy}>
          Conectar de forma segura
        </Button>
      </div>
    </form>
  );
}

function AzureOrgs({ onChanged, refreshKey }: { onChanged: () => void; refreshKey: number }) {
  const [orgs, setOrgs] = useState<AzureOrg[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const load = useCallback(async () => {
    try {
      setOrgs((await api.azureOrgs()).orgs);
    } catch {
      setOrgs([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  if (!orgs?.length) return null;
  return (
    <ul className="orgs">
      {orgs.map((o) => {
        const name = o.organizationUrl.replace(/^https:\/\/(dev\.azure\.com\/)?/, "").replace(/\.visualstudio\.com\/?$/, "");
        return (
          <li key={o.organizationUrl}>
            <span className="orgs__name">
              {name}
              {o.primary && <span className="orgs__tag">Principal</span>}
            </span>
            <Button
              size="sm"
              variant="ghost"
              loading={busy === o.organizationUrl}
              onClick={async () => {
                const ok = await confirm({
                  title: `Desconectar ${name}`,
                  message: "Linky borra el token de esta organización de este equipo y deja de leerla. Puedes conectarla de nuevo cuando quieras.",
                  confirmLabel: "Desconectar",
                  tone: "danger",
                });
                if (!ok) return;
                setBusy(o.organizationUrl);
                try {
                  await api.disconnectAzure(o.organizationUrl);
                  toast("ok", `${name} desconectada.`);
                  await load();
                  onChanged();
                } catch (e) {
                  toast("error", (e as Error).message);
                } finally {
                  setBusy(null);
                }
              }}
            >
              Desconectar
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function LocalOnly({ text }: { text: string }) {
  return (
    <p className="login-action__hint">
      <Icon name="info" size={14} /> {text}
    </p>
  );
}

/** Sin ventana de inicio de sesión (servidor del área): la persona pega la sesión de Ripor o la dirección iCal. */
function PasteConnect({ which, onDone }: { which: "google" | "ripor"; onDone?: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const toast = useToast();
  const ripor = which === "ripor";
  const check = ripor ? Schemas.riporSession.safeParse({ session: value }) : Schemas.calendarIcal.safeParse({ address: value });
  const error = (touched && !check.success ? check.error.issues[0].message : null) ?? serverError;
  return (
    <form
      className="form form--compact"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setTouched(true);
        if (!check.success) return;
        setBusy(true);
        setServerError(null);
        try {
          await (ripor ? api.connectRipor(value.trim()) : api.connectCalendar(value.trim()));
          setValue("");
          setTouched(false);
          toast("ok", ripor ? "Ripor conectado." : "Calendar conectado.");
          onDone?.();
        } catch (err) {
          setServerError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field
        label={ripor ? "Sesión de Ripor" : "Dirección secreta de Calendar"}
        error={error}
        hint={
          ripor ? (
            <>
              Abre <em>ripor.co/u/horas</em> con tu sesión → F12 → Red → clic derecho en una petición → <em>Copiar como cURL</em>.
            </>
          ) : (
            <>
              En Calendar: <em>Configuración → tu calendario → Dirección secreta en formato iCal</em>.
            </>
          )
        }
      >
        {(id) => (
          <SecretInput
            id={id}
            value={value}
            onChange={(v) => {
              setValue(v);
              setServerError(null);
            }}
            onBlur={() => setTouched((t) => t || !!value)}
            placeholder={ripor ? "Pega lo copiado" : "https://calendar.google.com/calendar/ical/…"}
            aria-invalid={!!error}
          />
        )}
      </Field>
      <div className="form__actions">
        <Button type="submit" variant="primary" icon="lock" loading={busy}>
          {ripor ? "Conectar Ripor" : "Conectar Calendar"}
        </Button>
      </div>
    </form>
  );
}

function CalendarDisconnect({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  return (
    <Button
      variant="ghost"
      icon="logout"
      loading={busy}
      onClick={async () => {
        const ok = await confirm({
          title: "Desconectar Calendar",
          message: "Linky borra tu dirección iCal y deja de leer tu Calendar con ella. Para invalidarla del todo, restablécela en Google Calendar.",
          confirmLabel: "Desconectar",
          tone: "danger",
        });
        if (!ok) return;
        setBusy(true);
        try {
          await api.disconnectCalendar();
          toast("ok", "Calendar desconectado.");
          onDone();
        } catch (e) {
          toast("error", (e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      Desconectar Calendar
    </Button>
  );
}

export function LoginAction({ which, label, onDone }: { which: "google" | "ripor" | "chat"; label: string; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const session = useSession();
  if (session && !session.interactiveLogin) {
    if (which === "chat") return <LocalOnly text={MSG.chatLocalOnly} />;
    return (
      <>
        <PasteConnect which={which} onDone={onDone} />
        {which === "google" && <LocalOnly text={MSG.googleLocalOnly} />}
      </>
    );
  }
  return (
    <div className="login-action">
      <Button
        variant="primary"
        icon="external"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api.login(which);
            toast("ok", "Sesión iniciada.");
            onDone?.();
          } catch (e) {
            toast("error", (e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {label}
      </Button>
      {busy && <p className="login-action__hint">Se abrió una ventana de inicio de sesión en este equipo. Complétala ahí; esta pantalla se actualiza sola.</p>}
    </div>
  );
}

function LogoutAction({ which, onDone }: { which: "google" | "ripor"; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const name = which === "google" ? "Google" : "Ripor";
  return (
    <Button
      variant="ghost"
      icon="logout"
      loading={busy}
      onClick={async () => {
        const ok = await confirm({
          title: `Cerrar sesión de ${name}`,
          message:
            which === "google"
              ? "Linky deja de leer tu Calendar y Gmail, y de entrar a Ripor con tu cuenta. Puedes volver a iniciar sesión cuando quieras."
              : "Linky deja de registrar en Ripor hasta que vuelvas a iniciar sesión.",
          confirmLabel: "Cerrar sesión",
          tone: "danger",
        });
        if (!ok) return;
        setBusy(true);
        try {
          await api.logoutConnector(which);
          toast("ok", `Sesión de ${name} cerrada.`);
          onDone();
        } catch (e) {
          toast("error", (e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      Cerrar sesión
    </Button>
  );
}

type AzRepo = { id: string; nombre: string; proyecto: string; organizacion: string; url: string; vinculado?: boolean };
type DevData = { azure?: AzRepo[]; repos?: string[] };

/**
 * Repositorios: se buscan en Azure con el mismo token de la persona (sin carpetas ni rutas), así funciona igual en su
 * equipo, en un servidor o en Docker. Los repos locales que haya vinculado desde el CLI también se muestran.
 */
export function DevRepos({ onChange }: { onChange?: () => void }) {
  const [data, setData] = useState<DevData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const load = useCallback(async () => {
    try {
      const r = await api.devRepos();
      setData((r.data as DevData | null) ?? {});
    } catch (e) {
      setData({});
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const changed = async () => {
    await load();
    onChange?.();
  };
  const azure = data?.azure ?? [];
  const local = data?.repos ?? [];
  const remove = async (value: string, label: string) => {
    const ok = await confirm({ title: `Quitar ${label}`, message: "Sus commits dejan de usarse como evidencia. El repositorio no se toca.", confirmLabel: "Quitar", tone: "danger" });
    if (!ok) return;
    try {
      await api.devRemove(value);
      await changed();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  return (
    <div className="dev">
      <div className="dev__actions">
        <Button
          variant={azure.length ? "secondary" : "primary"}
          icon="search"
          loading={busy}
          onClick={async () => {
            setError(null);
            setBusy(true);
            try {
              const r = await api.devAzureFind();
              const found = ((r.data as { organizaciones?: Array<{ tuyos?: string[] }> } | null)?.organizaciones ?? []).reduce((n, o) => n + (o.tuyos?.length ?? 0), 0);
              toast("ok", found ? `Encontré ${found} repo${found === 1 ? "" : "s"} donde subiste cambios.` : "No encontré repos con cambios tuyos en los últimos 60 días. Puedes agregarlos a mano.");
              await changed();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Buscando en tus organizaciones de Azure…" : azure.length ? "Volver a buscar en Azure" : "Buscar mis repos en Azure"}
        </Button>
        <Button variant="ghost" icon="plus" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
          Agregar otro repo
        </Button>
      </div>
      <p className="login-action__hint">Linky usa tu conexión de Azure: busca los repos donde subiste cambios en los últimos 60 días. No hace falta clonar nada ni indicar carpetas.</p>
      {error && <p className="field__error">{error}</p>}
      {adding && <AddAzureRepo onAdded={changed} />}
      {data === null ? (
        <Spinner />
      ) : azure.length || local.length ? (
        <ul className="dev__list">
          {azure.map((r) => (
            <li key={r.id}>
              <Icon name="branch" size={15} />
              <span className="dev__name">
                <a href={r.url} target="_blank" rel="noreferrer noopener">
                  {r.nombre}
                </a>
                <small>
                  {r.proyecto} · {r.organizacion}
                </small>
              </span>
              <IconButton icon="x" size="sm" label="Quitar" onClick={() => void remove(r.id, r.nombre)} />
            </li>
          ))}
          {local.map((p) => {
            const name = p.split(/[\\/]/).pop() || p;
            return (
              <li key={p}>
                <Icon name="folder" size={15} />
                <span className="dev__name" title={p}>
                  {name}
                  <small>En tu equipo</small>
                </span>
                <IconButton icon="x" size="sm" label="Quitar" onClick={() => void remove(p, name)} />
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState compact size={44} title="Aún no hay repositorios" text="Búscalos en Azure: sus commits y PRs servirán de evidencia de tu día." />
      )}
    </div>
  );
}

/** Todos los repos que el token de la persona ve en Azure, con buscador, para vincular uno a mano. */
function AddAzureRepo({ onAdded }: { onAdded: () => Promise<void> }) {
  const [all, setAll] = useState<AzRepo[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => {
    api
      .devAzureAll()
      .then((r) => setAll((r.data as { repos?: AzRepo[] } | null)?.repos ?? []))
      .catch((e) => {
        setAll([]);
        setError((e as Error).message);
      });
  }, []);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (all ?? []).filter((r) => !r.vinculado && words.every((w) => `${r.nombre} ${r.proyecto} ${r.organizacion}`.toLowerCase().includes(w)));
  return (
    <div className="dev__add">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre del repo o del proyecto" aria-label="Buscar repositorio de Azure" spellCheck={false} maxLength={LIMITS.pathChars} autoFocus />
      {error && <p className="field__error">{error}</p>}
      {all === null ? (
        <Spinner />
      ) : (
        <ul className="dev__list dev__list--pick">
          {shown.slice(0, 40).map((r) => (
            <li key={r.id}>
              <Icon name="branch" size={15} />
              <span className="dev__name">
                {r.nombre}
                <small>
                  {r.proyecto} · {r.organizacion}
                </small>
              </span>
              <Button
                size="sm"
                icon="plus"
                loading={saving === r.id}
                onClick={async () => {
                  setSaving(r.id);
                  try {
                    await api.devAdd(r.id);
                    setAll((cur) => cur?.map((x) => (x.id === r.id ? { ...x, vinculado: true } : x)) ?? cur);
                    toast("ok", `${r.nombre} vinculado.`);
                    await onAdded();
                  } catch (e) {
                    toast("error", (e as Error).message);
                  } finally {
                    setSaving(null);
                  }
                }}
              >
                Vincular
              </Button>
            </li>
          ))}
          {!shown.length && <li className="dev__none">No hay repos que coincidan.</li>}
          {shown.length > 40 && <li className="dev__none">Hay {shown.length - 40} más: escribe para filtrar.</li>}
        </ul>
      )}
    </div>
  );
}

function ConnectorCard({ c, onChanged, onAsk, onProfile, refreshKey }: { c: Connector; onChanged: () => void; onAsk: (text: string) => void; onProfile: () => void; refreshKey: number }) {
  const [open, setOpen] = useState(c.state !== "connected" && !c.optional);
  const interactive = useSession()?.interactiveLogin !== false;
  return (
    <section className={`conn conn--${c.state} ${open ? "is-open" : ""}`}>
      <button type="button" className="conn__head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="conn__icon">
          <Icon name={ICON[c.id]} size={20} />
        </span>
        <span className="conn__meta">
          <span className="conn__name">{c.name}</span>
          <span className="conn__desc">{c.description}</span>
        </span>
        <span className={`pill pill--${c.state}`}>
          <StatusDot state={c.state} />
          {c.label ?? STATE_TEXT[c.state]}
        </span>
        <Icon name="chevronDown" size={16} className="conn__chev" />
      </button>
      <div className="conn__body">
        <div className="conn__inner">
          {!!c.details.length && (
            <ul className="conn__details">
              {c.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
          {/* El servidor solo manda arreglos que se hacen desde la web (los del CLI aquí son los botones de abajo). */}
          {c.fix && (
            <p className="conn__fix">
              <Icon name="info" size={14} /> {c.fix}
            </p>
          )}
          {c.id === "azure" && (
            <>
              {c.hasOrg && c.profileDone === false && (
                <div className="conn__row">
                  <Button variant="primary" icon="steps" onClick={onProfile}>
                    Configuración inicial
                  </Button>
                </div>
              )}
              <AzureOrgs onChanged={onChanged} refreshKey={refreshKey} />
              <AzureConnect compact onDone={onChanged} />
            </>
          )}
          {c.id === "google" &&
            (interactive ? (
              <div className="conn__row">
                <LoginAction which="google" label={c.state === "connected" ? "Volver a iniciar sesión" : "Iniciar sesión con Google"} onDone={onChanged} />
                {c.state === "connected" && <LogoutAction which="google" onDone={onChanged} />}
                {c.calendarIcal && <CalendarDisconnect onDone={onChanged} />}
              </div>
            ) : c.calendarIcal ? (
              <div className="login-action">
                <CalendarDisconnect onDone={onChanged} />
                <LocalOnly text={MSG.googleLocalOnly} />
              </div>
            ) : (
              <>
                <PasteConnect which="google" onDone={onChanged} />
                <LocalOnly text={MSG.googleLocalOnly} />
              </>
            ))}
          {c.id === "ripor" && !interactive && <PasteConnect which="ripor" onDone={onChanged} />}
          {c.id === "ripor" && (
            <div className="conn__row">
              {interactive && <LoginAction which="ripor" label={c.state === "connected" ? "Renovar sesión de Ripor" : "Iniciar sesión en Ripor"} onDone={onChanged} />}
              {c.state !== "disconnected" && <LogoutAction which="ripor" onDone={onChanged} />}
              <Button variant="ghost" icon="chat" onClick={() => onAsk("Ayúdame a configurar Ripor: lee mi catálogo y propón el proyecto de área, la tarea y el transporte.")}>
                Configurar con el asistente
              </Button>
            </div>
          )}
          {c.id === "chat" && <LoginAction which="chat" label={c.state === "connected" ? "Cambiar el chat de reporte" : "Conectar el chat de reporte"} onDone={onChanged} />}
          {c.id === "dev" && <DevRepos onChange={onChanged} />}
        </div>
      </div>
    </section>
  );
}

export function ConnectorsPanel({ open, onClose, state, onAsk, onProfile }: { open: boolean; onClose: () => void; state: ReturnType<typeof useConnectors>; onAsk: (text: string) => void; onProfile: () => void }) {
  const { data, loading, error, load } = state;
  const [refreshKey, setRefreshKey] = useState(0);
  // Una sola carga al abrir: si falla, el error queda a la vista y se reintenta con el botón (no en bucle).
  useEffect(() => {
    if (open && !data && !loading && !error) void load();
  }, [open, data, loading, error, load]);
  const changed = () => {
    setRefreshKey((k) => k + 1);
    void load(true);
  };
  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Conectores">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Conectores</h2>
            <p className="sheet__sub">
              <Icon name="lock" size={13} /> Tus credenciales se guardan cifradas y nunca se muestran de nuevo.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="refresh" label="Volver a revisar" side="bottom" onClick={changed} disabled={loading} className={loading ? "is-spinning" : ""} />
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="sheet__body">
          {error && (
            <div className="notice notice--error">
              <Icon name="alert" size={16} />
              <span>{error}</span>
            </div>
          )}
          {!data && loading && (
            <div className="skeletons">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton" style={{ animationDelay: `${i * 90}ms` }} />
              ))}
              <p className="muted center">Revisando tus conexiones…</p>
            </div>
          )}
          {data?.connectors.map((c) => (
            <ConnectorCard
              key={c.id}
              c={c}
              refreshKey={refreshKey}
              onChanged={changed}
              onProfile={() => {
                onClose();
                onProfile();
              }}
              onAsk={(t) => {
                onClose();
                onAsk(t);
              }}
            />
          ))}
          {!!data?.problems.length && (
            <section className="problems">
              <h3>Otros avisos</h3>
              <ul>
                {data.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </section>
          )}
          {data && <p className="muted small center">Revisado {new Date(data.checkedAt).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })}</p>}
        </div>
      </div>
    </Overlay>
  );
}
