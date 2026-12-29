import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Connector, ConnectorId, ConnectorsResponse } from "../../../../shared/protocol";
import { MSG } from "../../../../shared/messages";
import { LIMITS, Schemas, fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { useGoogle } from "../../state/googlePage";
import { useSession } from "../../state/session";
import { EmptyState } from "../../ui/brand";
import { Icon, type IconName } from "../../ui/icons";
import { BridgeConnect, ChatSpace, Sheets } from "./Google";
import { GoogleAccounts } from "./GoogleAccounts";
import { AreaChatAccount } from "./AreaChat";
import { RiporButton } from "./RiporButton";
import { HuPermissionSection } from "../azure/HuPermission";
import { GitHubSection } from "./GitHub";
import { useEvidence } from "./Evidence";
import { AzureProfileSection, MeetingsSection, RiporSetupSection } from "./Profile";
import { Button, Field, IconButton, Input, Overlay, SecretInput, Spinner, StatusDot, Switch, useConfirm, useToast } from "../../ui/primitives";

const ICON: Record<Connector["id"], IconName> = { azure: "boards", google: "account", ripor: "clock", chat: "message", dev: "branch", github: "code" };
export const STATE_TEXT: Record<Connector["state"], string> = { connected: "Conectado", attention: "Revisar", disconnected: "Sin conectar", optional: "Opcional" };

const ORDER: ConnectorId[] = ["azure", "google", "ripor", "chat", "dev", "github"];
const NAME: Record<ConnectorId, string> = { azure: "Azure DevOps", google: "Google", ripor: "Ripor", chat: "Google Chat", dev: "Repositorios", github: "GitHub" };

/** Como se muestra: con la cuenta principal de Google bien y una adicional sin leer, el conector pide revisarse. */
const shownState = (c: Connector): Connector["state"] => (c.state === "connected" && c.googleExtras?.some((x) => x.state !== "connected") ? "attention" : c.state);

/**
 * Estado de los conectores. Cada uno se lee y se refresca por su lado: aparece apenas responde, y uno lento o caído no
 * retiene ni tapa a los demás.
 */
export function useConnectors() {
  const [items, setItems] = useState<Partial<Record<ConnectorId, Connector>>>({});
  const [busy, setBusy] = useState<ReadonlySet<ConnectorId>>(new Set());
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Solo cuenta la última lectura pedida de cada conector.
  const turn = useRef<Partial<Record<ConnectorId, number>>>({});

  const refresh = useCallback(async (ids: ConnectorId[] = ORDER, force = true) => {
    setError(null);
    setBusy((b) => new Set([...b, ...ids]));
    await Promise.all(
      ids.map(async (id) => {
        const mine = (turn.current[id] = (turn.current[id] ?? 0) + 1);
        try {
          const c = await api.connector(id, force);
          if (turn.current[id] === mine) setItems((x) => ({ ...x, [id]: c }));
        } catch (e) {
          if (turn.current[id] === mine) setError((e as Error).message);
        } finally {
          if (turn.current[id] === mine) setBusy((b) => new Set([...b].filter((x) => x !== id)));
        }
      }),
    );
  }, []);

  const load = useCallback(async () => {
    const notices = api.connectorNotices().then((r) => setProblems(r.problems), () => undefined);
    await Promise.all([refresh(ORDER, false), notices]);
  }, [refresh]);

  const data = useMemo<ConnectorsResponse | null>(() => {
    const connectors = ORDER.flatMap((id) => items[id] ?? []);
    return connectors.length ? { connectors, problems, checkedAt: Math.min(...connectors.map((c) => c.checkedAt ?? Date.now())) } : null;
  }, [items, problems]);
  const required = (["azure", "google", "ripor"] as const).map((id) => items[id]);
  const aggregate: Connector["state"] | "busy" = required.some((c) => c?.state === "disconnected")
    ? "disconnected"
    : data?.connectors.some((c) => shownState(c) === "attention")
      ? "attention"
      : required.some((c) => !c)
        ? "busy"
        : "connected";
  return { data, items, busy, error, load, refresh, aggregate };
}

const ORG_PREFIX = "https://dev.azure.com/";

export function AzureConnect({ onDone, onCancel, compact, primaryDefault = true }: { onDone?: () => void; onCancel?: () => void; compact?: boolean; /** Con otras organizaciones ya conectadas, la nueva no pasa a ser la principal sin que la persona lo pida. */ primaryDefault?: boolean }) {
  const [org, setOrg] = useState(ORG_PREFIX);
  const [pat, setPat] = useState("");
  const [primary, setPrimary] = useState(primaryDefault);
  // La primera organización viene llena con la del área: la persona solo pega su token (y la cambia si usa otra).
  useEffect(() => {
    if (!primaryDefault) return;
    let live = true;
    api.azureOrgDefault().then((r) => live && r.organizationUrl && setOrg((now) => (now === ORG_PREFIX ? r.organizationUrl! : now)), () => undefined);
    return () => {
      live = false;
    };
  }, [primaryDefault]);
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
      <Field label="Organización" error={touched.org ? errors.organizationUrl : null} hint="La dirección de tu organización en Azure DevOps. Cámbiala solo si usas otra.">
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
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
        )}
      </div>
    </form>
  );
}

/** Cambiar el token de una organización ya conectada: se comprueba con Azure antes de reemplazar el guardado. */
function AzureTokenForm({ org, onDone, onCancel }: { org: OrgView; onDone: () => void; onCancel: () => void }) {
  const [pat, setPat] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const toast = useToast();
  const check = Schemas.azureConnect.safeParse({ organizationUrl: org.organizationUrl, pat, primary: org.primary });
  const errors = check.success ? {} : fieldErrors(check.error);
  return (
    <form
      className="form form--compact orgs__edit"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setTouched(true);
        if (!check.success) return;
        setBusy(true);
        setServerError(null);
        try {
          await api.connectAzure(check.data.organizationUrl, check.data.pat, org.primary);
          setPat("");
          toast("ok", `Token de ${org.name} actualizado.`);
          onDone();
        } catch (err) {
          setServerError(`${(err as Error).message} Tu token anterior sigue guardado.`);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field
        label={`Token nuevo para ${org.name}`}
        error={(touched ? errors.pat : null) ?? serverError}
        hint={
          <>
            Créalo en Azure: <em>User settings → Personal access tokens</em>, con <strong>Full access</strong> y <strong>90 días</strong>. Linky lo prueba antes de reemplazar el actual.
          </>
        }
      >
        {(id) => <SecretInput id={id} value={pat} onChange={(v) => { setPat(v); setServerError(null); }} placeholder="Pega el token nuevo" aria-invalid={!!((touched ? errors.pat : null) ?? serverError)} autoFocus />}
      </Field>
      <div className="form__actions">
        <Button type="submit" variant="primary" icon="lock" loading={busy}>
          Probar y guardar
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

const longDate = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric" });

/** Desconectar, siempre con confirmación y diciendo qué deja de funcionar. */
export function Disconnect({ title, message, done, run, onDone, label = "Desconectar", size }: { title: string; message: string; done: string; run: () => Promise<unknown>; onDone: () => void; label?: string; size?: "sm" }) {
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  return (
    <Button
      variant="ghost"
      size={size}
      icon={size ? undefined : "logout"}
      loading={busy}
      onClick={async () => {
        if (!(await confirm({ title, message, confirmLabel: "Desconectar", tone: "danger" }))) return;
        setBusy(true);
        try {
          await run();
          toast("ok", done);
          onDone();
        } catch (e) {
          toast("error", (e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </Button>
  );
}

type OrgView = NonNullable<Connector["orgs"]>[number];
const ORG_STATE = { connected: "", expired: "El token no funciona", unanswered: "No respondió" } as const;
const ORG_HELP = {
  expired: "El token venció o lo revocaron. Crea uno nuevo en Azure y pégalo en «Cambiar token».",
  unanswered: "Azure no respondió al revisar esta organización. Tu token sigue guardado: prueba «Revisar de nuevo» y, si sigue igual, «Cambiar token».",
} as const;

/** Una cuenta o conexión de una lista: su estado y, a la derecha, sus acciones (Cambiar · Hacer principal · Desconectar). */
export function AccountRow({ state, name, tag, detail, help, actions, editor }: { state: "connected" | "expired" | "unanswered"; name: string; tag?: string; detail?: string; help?: string; actions: ReactNode; editor?: ReactNode }) {
  return (
    <li className="orgs__item">
      <span className="orgs__main">
        <span className="orgs__name">
          <StatusDot state={state === "connected" ? "connected" : "attention"} />
          {name}
          {tag && <span className="orgs__tag">{tag}</span>}
        </span>
        {detail && <small>{detail}</small>}
        {help && <small className="orgs__help">{help}</small>}
      </span>
      <span className="orgs__actions">{actions}</span>
      {editor}
    </li>
  );
}

/** Las organizaciones de Azure: cada una con sus acciones, y siempre un botón para agregar otra. */
function AzureOrgs({ orgs, onChanged, onRecheck, rechecking }: { orgs: OrgView[]; onChanged: () => void; onRecheck: () => void; rechecking: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const done = () => {
    setEditing(null);
    setAdding(false);
    onChanged();
  };
  return (
    <>
      {orgs.length > 0 && (
        <ul className="orgs">
          {orgs.map((o) => (
            <AccountRow
              key={o.organizationUrl}
              state={o.state}
              name={o.name}
              tag={o.primary ? "Principal" : undefined}
              detail={[ORG_STATE[o.state], o.account, o.expiresOn && `vence el ${longDate(o.expiresOn)}`].filter(Boolean).join(" · ")}
              help={o.state === "connected" ? undefined : ORG_HELP[o.state]}
              actions={
                <>
                  {o.state === "unanswered" && (
                    <Button size="sm" icon="refresh" loading={rechecking} onClick={onRecheck}>
                      Revisar de nuevo
                    </Button>
                  )}
                  <Button size="sm" variant={o.state === "expired" ? "primary" : "ghost"} icon="pencil" aria-label={`Cambiar token de ${o.name}`} aria-expanded={editing === o.organizationUrl} onClick={() => setEditing(editing === o.organizationUrl ? null : o.organizationUrl)}>
                    Cambiar token
                  </Button>
                  {!o.primary && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="check"
                      aria-label={`Hacer principal a ${o.name}`}
                      loading={busy === o.organizationUrl}
                      onClick={async () => {
                        setBusy(o.organizationUrl);
                        try {
                          await api.setAzurePrimary(o.organizationUrl);
                          toast("ok", `${o.name} es ahora tu organización principal.`);
                          onChanged();
                        } catch (e) {
                          toast("error", (e as Error).message);
                        } finally {
                          setBusy(null);
                        }
                      }}
                    >
                      Hacer principal
                    </Button>
                  )}
                  <Disconnect
                    size="sm"
                    title={`Desconectar ${o.name}`}
                    message={`Linky borra el token de esta organización y deja de leerla.${o.primary && orgs.length > 1 ? " La principal pasa a ser otra de las conectadas." : ""} Puedes conectarla de nuevo cuando quieras.`}
                    done={`${o.name} desconectada.`}
                    run={() => api.disconnectAzure(o.organizationUrl)}
                    onDone={onChanged}
                  />
                </>
              }
              editor={editing === o.organizationUrl ? <AzureTokenForm org={o} onDone={done} onCancel={() => setEditing(null)} /> : undefined}
            />
          ))}
        </ul>
      )}
      {orgs.length === 0 || adding ? (
        <AzureConnect compact primaryDefault={orgs.length === 0} onDone={done} onCancel={orgs.length ? () => setAdding(false) : undefined} />
      ) : (
        <div className="conn__row">
          <Button variant="ghost" icon="plus" onClick={() => setAdding(true)}>
            Agregar organización
          </Button>
        </div>
      )}
    </>
  );
}

function LocalOnly({ text }: { text: string }) {
  return (
    <p className="login-action__hint">
      <Icon name="info" size={14} /> {text}
    </p>
  );
}

/** La otra manera de conectar, a la vista solo si la piden. */
export function Otherwise({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="steps">
      <summary>{label}</summary>
      {children}
    </details>
  );
}

/** Ripor en el servidor: el botón de favoritos y, si no se puede, pegar la sesión. */
function RiporConnect({ onDone }: { onDone?: () => void }) {
  return (
    <>
      <RiporButton onDone={onDone} />
      <Otherwise label="No puedo usar la barra de favoritos">
        <PasteConnect which="ripor" onDone={onDone} />
      </Otherwise>
    </>
  );
}

/** Sin ventana de inicio de sesión (servidor del área): la persona pega la sesión de Ripor o la dirección iCal. `extra`: la de otra cuenta. */
export function PasteConnect({ which, extra, onDone }: { which: "google" | "ripor"; extra?: boolean; onDone?: () => void }) {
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
          await (ripor ? api.connectRipor(value.trim()) : extra ? api.connectExtraCalendar(value.trim()) : api.connectCalendar(value.trim()));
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
        label={ripor ? "Sesión de Ripor" : extra ? "Dirección secreta del otro calendario" : "Dirección secreta de Calendar"}
        error={error}
        hint={
          ripor ? (
            <>
              En una ventana de incógnito entra a <em>ripor.co/u/horas</em> → F12 → pestaña <em>Red</em> → recarga la página → clic derecho en la primera línea → <em>Copiar › Copiar como cURL</em>. Pégalo aquí y cierra esa ventana sin cerrar sesión.
            </>
          ) : (
            <>
              En Calendar{extra ? ", con la otra cuenta" : ""}: <em>Configuración → tu calendario → Dirección secreta en formato iCal</em>.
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
          {ripor ? "Conectar con lo pegado" : "Conectar Calendar"}
        </Button>
      </div>
    </form>
  );
}

/** Va a Google y vuelve a esta misma página ya conectado (ver googleReturn.ts). `extra`: para una cuenta adicional; `label`, su texto. */
export function GoogleSignIn({ again, quiet, extra, label, size }: { again?: boolean; quiet?: boolean; extra?: boolean; label?: string; size?: "sm" }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Button
      variant={quiet ? "ghost" : "primary"}
      size={size}
      icon="external"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          window.location.assign((await api.googleStart(extra)).url);
        } catch (e) {
          toast("error", (e as Error).message);
          setBusy(false);
        }
      }}
    >
      {label ?? (again ? "Volver a conectar Google" : "Continuar con Google")}
    </Button>
  );
}

export function LoginAction({ which, label, onDone }: { which: "google" | "ripor" | "chat"; label: string; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const session = useSession();
  if (session && !session.interactiveLogin) {
    if (which === "chat") return <ChatSpace onDone={() => onDone?.()} />;
    if (which === "ripor") return <RiporConnect onDone={onDone} />;
    if (session.googleSignIn) {
      return (
        <div className="login-action">
          <GoogleSignIn />
          <p className="login-action__hint">Linky solo puede leer tu Calendar y tu Gmail. Lo desconectas cuando quieras.</p>
        </div>
      );
    }
    if (session.googleBridge) {
      return (
        <>
          <BridgeConnect onDone={onDone} />
          <Otherwise label="Conectar solo el calendario">
            <PasteConnect which="google" onDone={onDone} />
          </Otherwise>
        </>
      );
    }
    return (
      <>
        <PasteConnect which="google" onDone={onDone} />
        <LocalOnly text={MSG.googleLocalOnly} />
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

type AzRepo = { id: string; nombre: string; proyecto: string; organizacion: string; url: string; vinculado?: boolean; evidencia?: boolean };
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
  const evidence = useEvidence();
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
              <Switch
                checked={r.evidencia !== false}
                label="Evidencia"
                onChange={async (on) => {
                  const ok = await evidence.change(on ? { include: r.nombre } : { exclude: r.nombre }, on ? `${r.nombre} vuelve a contar como evidencia.` : `${r.nombre} ya no se usa como evidencia.`);
                  if (ok) await changed();
                }}
              />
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

/** Qué deja de funcionar al desconectar cada uno. */
const LOGOUT: Record<"google" | "ripor" | "chat", { title: string; message: string; done: string }> = {
  google: { title: "Desconectar Google", message: "Linky deja de leer tu Calendar y tu Gmail con tu sesión, y de renovar Ripor con tu cuenta. Puedes volver a iniciar sesión cuando quieras.", done: "Google desconectado." },
  ripor: { title: "Desconectar Ripor", message: "Linky deja de registrar en Ripor hasta que vuelvas a iniciar sesión.", done: "Ripor desconectado." },
  chat: { title: "Desconectar Google Chat", message: "Linky deja de leer el chat de reporte y de escribir en él. El formato de tus mensajes se conserva.", done: "Google Chat desconectado." },
};

/** Cuenta, vencimiento y última revisión: lo mismo en todos los conectores. */
function Facts({ c }: { c: Connector }) {
  const facts = [
    c.account && c.id !== "azure" ? [c.id === "chat" ? "Chat" : "Cuenta", c.account] : null,
    c.checkedAt ? ["Última revisión", new Date(c.checkedAt).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" })] : null,
  ].filter((x) => x !== null);
  return facts.length ? (
    <dl className="conn__facts">
      {facts.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  ) : null;
}

/** El formulario de conectar, a la vista si hace falta; con todo conectado, detrás de un botón. */
export function Reveal({ label, icon = "plus", hidden, children }: { label: string; icon?: IconName; hidden: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  if (!hidden || shown) return <>{children}</>;
  return (
    <div className="conn__row">
      <Button variant="ghost" icon={icon} onClick={() => setShown(true)}>
        {label}
      </Button>
    </div>
  );
}

function ConnectorCard({ c, busy, onChanged }: { c: Connector; busy: boolean; onChanged: (ids: ConnectorId[]) => void }) {
  const shown = shownState(c);
  const [open, setOpen] = useState(shown !== "connected" && !c.optional);
  const session = useSession();
  const interactive = session?.interactiveLogin !== false;
  const signIn = !interactive && session?.googleSignIn === true;
  const google = useGoogle();
  const bridge = !interactive && !signIn && session?.googleBridge === true;
  const changed = () => onChanged([c.id]);
  const connected = c.state !== "disconnected" && c.state !== "optional";
  /** Con más cuentas, el botón de abajo dice que es el de la principal; cada adicional tiene el suyo en la lista. */
  const mainOnly = c.googleExtras ? { label: "Desconectar la principal" } : {};
  const logout = (which: "google" | "ripor" | "chat") => <Disconnect {...LOGOUT[which]} {...mainOnly} run={() => api.logoutConnector(which)} onDone={() => onChanged(which === "google" ? ["google", "ripor", "chat"] : [which])} />;
  return (
    <section className={`conn conn--${shown} ${open ? "is-open" : ""}`} aria-busy={busy}>
      <button type="button" className="conn__head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="conn__icon">
          <Icon name={ICON[c.id]} size={20} />
        </span>
        <span className="conn__meta">
          <span className="conn__name">{c.name}</span>
          <span className="conn__desc">{(connected && c.account) || c.description}</span>
        </span>
        <span className={`pill pill--${shown}`}>
          <StatusDot state={busy ? "busy" : shown} />
          {busy ? "Revisando…" : (c.label ?? STATE_TEXT[shown])}
        </span>
        <Icon name="chevronDown" size={16} className="conn__chev" />
      </button>
      <div className="conn__body">
        <div className="conn__inner">
          {c.error ? (
            <div className="notice notice--error">
              <Icon name="alert" size={16} />
              <span>{c.error}</span>
            </div>
          ) : c.parts ? null : (
            !!c.details.length && (
              <ul className="conn__details">
                {c.details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )
          )}
          {c.parts && (
            <ul className="conn__parts">
              {c.parts.map((p) => (
                <li key={p.name}>
                  <StatusDot state={p.state} />
                  <span>{p.name}</span>
                  <small>{p.text}</small>
                </li>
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
              <AzureOrgs orgs={c.orgs ?? []} onChanged={() => onChanged(["azure", "dev"])} onRecheck={changed} rechecking={busy} />
              {c.hasOrg && (
                <Reveal label="Ver tu proyecto, etiqueta y horario" icon="sliders" hidden>
                  <AzureProfileSection onChanged={changed} />
                </Reveal>
              )}
              {c.hasOrg && <HuPermissionSection />}
            </>
          )}
          {c.id === "google" && (
            <>
              {interactive ? (
                <div className="conn__row">
                  <LoginAction which="google" label={c.googleSession ? "Volver a iniciar sesión" : "Iniciar sesión con Google"} onDone={() => onChanged(["google", "ripor", "chat"])} />
                </div>
              ) : signIn ? (
                <div className="conn__row">
                  <GoogleSignIn again={c.googleAccount} quiet={c.googleAccount && !c.error} />
                </div>
              ) : bridge ? (
                <>
                  {!c.googleBridge || c.error || (c.googleByBrowser && google.state === "falta") ? (
                    <BridgeConnect again={c.googleBridge} paused={c.googleByBrowser && (!c.error || c.label === "Por actualizar")} onDone={changed} />
                  ) : (
                    <Reveal label="Volver a conectar Google" hidden>
                      <BridgeConnect again onDone={changed} />
                    </Reveal>
                  )}
                  {c.googleByBrowser && !c.error && google.state !== "falta" && <p className="login-action__hint">{google.state === "conPestana" ? "Se actualiza mientras tienes Linky y la pestaña de Google abiertas." : "Se actualiza solo mientras tienes Linky abierta."}</p>}
                  {!c.googleBridge && !c.calendarIcal && (
                    <Otherwise label="Conectar solo el calendario">
                      <PasteConnect which="google" onDone={changed} />
                    </Otherwise>
                  )}
                  {c.googleBridge && <Sheets />}
                </>
              ) : (
                !c.calendarIcal || c.error ? (
                  <PasteConnect which="google" onDone={changed} />
                ) : (
                  <Reveal label="Cambiar la dirección iCal" hidden>
                    <PasteConnect which="google" onDone={changed} />
                  </Reveal>
                )
              )}
              {!interactive && !signIn && !bridge && <LocalOnly text={MSG.googleLocalOnly} />}
              <GoogleAccounts c={c} busy={busy} onChanged={changed} />
              {(c.googleSession || c.googleAccount || c.googleBridge || c.calendarIcal) && (
                <Reveal label="Elegir tus reuniones de trabajo" icon="calendar" hidden>
                  <MeetingsSection />
                </Reveal>
              )}
            </>
          )}
          {c.id === "ripor" && !interactive && (
            <Reveal label="Cambiar la sesión" hidden={c.riporSession === true || c.label === "Sin respuesta"}>
              <RiporConnect onDone={changed} />
            </Reveal>
          )}
          {c.id === "ripor" && interactive && (
            <div className="conn__row">
              <LoginAction which="ripor" label={c.account ? "Renovar sesión de Ripor" : "Iniciar sesión en Ripor"} onDone={changed} />
            </div>
          )}
          {c.id === "ripor" && c.riporSession && (
            <Reveal key={c.label ?? "lista"} label="Ver con qué proyecto, tarea y transporte reportas" icon="sliders" hidden={c.label !== "Elige tu proyecto"}>
              <RiporSetupSection onChanged={changed} />
            </Reveal>
          )}
          {c.id === "chat" && <LoginAction which="chat" label={c.account || c.state === "connected" ? "Cambiar el chat de reporte" : "Conectar el chat de reporte"} onDone={changed} />}
          {c.id === "chat" && <AreaChatAccount />}
          {c.id === "dev" && <DevRepos onChange={changed} />}
          {c.id === "github" && <GitHubSection c={c} onChanged={changed} />}
          <footer className="conn__foot">
            <Facts c={c} />
            <div className="conn__row">
              <Button variant="ghost" size="sm" icon="refresh" loading={busy} onClick={changed}>
                Revisar
              </Button>
              {c.id === "google" && c.googleSession && logout("google")}
              {c.id === "google" && c.googleAccount && <Disconnect {...LOGOUT.google} {...mainOnly} run={api.googleDisconnect} onDone={changed} />}
              {c.id === "google" && c.googleBridge && (
                <Disconnect {...mainOnly} title="Desconectar Google" message="Linky deja de leer tu calendario, tus correos y tus hojas de cálculo, y borra lo que había leído. Para quitar también el permiso en Google, entra a myaccount.google.com/permissions." done="Google desconectado." run={() => api.bridgeDisconnect().then(google.reset)} onDone={changed} />
              )}
              {c.id === "google" && c.calendarIcal && (
                <Disconnect
                  label={c.googleSession || c.googleAccount || c.googleBridge ? "Desconectar dirección iCal" : (mainOnly.label ?? "Desconectar")}
                  title="Desconectar Calendar"
                  message="Linky borra tu dirección iCal y deja de leer tu Calendar con ella. Para invalidarla del todo, restablécela en Google Calendar."
                  done="Calendar desconectado."
                  run={api.disconnectCalendar}
                  onDone={changed}
                />
              )}
              {c.id === "ripor" && c.account && logout("ripor")}
              {c.id === "chat" && connected && interactive && logout("chat")}
              {c.id === "dev" && connected && (
                <Disconnect title="Desconectar repositorios" message="Se quitan todos los repositorios vinculados y sus commits dejan de usarse como evidencia. En Azure no se toca nada." done="Repositorios desconectados." run={api.devDisconnect} onDone={changed} />
              )}
            </div>
          </footer>
        </div>
      </div>
    </section>
  );
}

export function ConnectorsPanel({ open, onClose, state }: { open: boolean; onClose: () => void; state: ReturnType<typeof useConnectors> }) {
  const { data, items, busy, error, refresh } = state;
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
            <IconButton icon="refresh" label="Revisar todos" side="bottom" onClick={() => void refresh()} disabled={busy.size > 0} className={busy.size ? "is-spinning" : ""} />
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
          {ORDER.map((id) => {
            const c = items[id];
            if (!c) {
              return busy.has(id) ? (
                <div key={id} className="conn conn--loading" aria-busy="true">
                  <div className="conn__head">
                    <span className="conn__icon">
                      <Icon name={ICON[id]} size={20} />
                    </span>
                    <span className="conn__meta">
                      <span className="conn__name">{NAME[id]}</span>
                      <span className="conn__desc">Revisando tu conexión…</span>
                    </span>
                    <Spinner />
                  </div>
                </div>
              ) : null;
            }
            return <ConnectorCard key={id} c={c} busy={busy.has(id)} onChanged={(ids) => void refresh(ids)} />;
          })}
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
        </div>
      </div>
    </Overlay>
  );
}
