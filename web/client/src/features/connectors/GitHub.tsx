/**
 * GitHub en Conectores: «Conectar con GitHub» con un código (la vía principal), un token como alterna, las cuentas conectadas y los
 * correos con que la persona hace commits. Linky solo lee.
 */
import { useEffect, useRef, useState } from "react";
import type { Connector, GitHubDeviceStart } from "../../../../shared/protocol";
import { Schemas, fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, SecretInput, StatusDot, Switch, useToast } from "../../ui/primitives";
import { Disconnect, Otherwise, Reveal } from "./Connectors";
import "../../styles/github.css";

const hostOf = (url: string) => (url.trim() ? new URL(url.trim()).host : "github.com");
const longDate = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric" });

/** «Conectar con GitHub»: el código grande, copiarlo, y esperar a que la persona autorice en GitHub. */
function DeviceConnect({ url, onDone }: { url: string; onDone: () => void }) {
  const [privados, setPrivados] = useState(false);
  const [code, setCode] = useState<GitHubDeviceStart | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const toast = useToast();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const check = (wait: number) => {
    timer.current = window.setTimeout(async () => {
      try {
        const r = await api.githubDeviceCheck(privados, url);
        if (r.state === "connected") {
          setCode(null);
          toast("ok", `GitHub conectado como ${r.account}.`);
          onDone();
          return;
        }
        check(r.interval);
      } catch (e) {
        setCode(null);
        setError((e as Error).message);
      }
    }, wait * 1000);
  };

  if (code) {
    return (
      <div className="gh-code" role="status">
        <p>En la página de GitHub que se abrió, escribe este código y autoriza:</p>
        <div className="gh-code__row">
          <output className="gh-code__value" aria-label="Código para GitHub">
            {code.code}
          </output>
          <Button
            size="sm"
            icon={copied ? "check" : "copy"}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(code.code);
                setCopied(true);
                setTimeout(() => setCopied(false), 2_000);
              } catch {
                toast("error", "El navegador no dejó copiar: escríbelo tal cual.");
              }
            }}
          >
            {copied ? "Copiado" : "Copiar código"}
          </Button>
        </div>
        <p className="login-action__hint">
          <Icon name="external" size={14} />{" "}
          <a href={code.url} target="_blank" rel="noopener noreferrer">
            ¿No se abrió? Abre {code.url.replace(/^https:\/\//, "")}
          </a>
          . Esperando tu autorización…
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            window.clearTimeout(timer.current);
            setCode(null);
          }}
        >
          Cancelar
        </Button>
      </div>
    );
  }
  return (
    <div className="form form--compact">
      <Switch checked={privados} onChange={setPrivados} label="Incluir repos privados" />
      <p className="login-action__hint">
        <Icon name="lock" size={14} /> {privados ? "Para lo privado GitHub solo ofrece un permiso que también permitiría escribir. Linky de todos modos solo lee." : "Solo tu perfil, tus correos verificados y lo público. Linky solo lee."}
      </p>
      {error && <p className="field__error">{error}</p>}
      <div className="form__actions">
        <Button
          variant="primary"
          icon="code"
          loading={busy}
          onClick={async () => {
            setError(null);
            // La página de GitHub se abre ya, con el clic (después la bloquearía el navegador); el código llega enseguida.
            window.open(`https://${hostOf(url)}/login/device`, "_blank", "noopener,noreferrer");
            setBusy(true);
            try {
              const r = await api.githubDevice(privados, url);
              setCode(r);
              check(r.interval);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Conectar con GitHub
        </Button>
      </div>
    </div>
  );
}

/** La alterna: un token (fine-grained o clásico) pegado con entrada oculta. */
function TokenConnect({ url, onDone }: { url: string; onDone: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const toast = useToast();
  const check = Schemas.githubToken.safeParse({ token, url });
  const errors = check.success ? {} : fieldErrors(check.error);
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
          const r = await api.connectGitHub(check.data.token, check.data.url);
          setToken("");
          setTouched(false);
          toast("ok", r.account ? `GitHub conectado como ${r.account}.` : "GitHub conectado.");
          onDone();
        } catch (err) {
          setServerError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field
        label="Token de GitHub"
        error={(touched ? errors.token : null) ?? serverError}
        hint={
          <>
            En GitHub: <em>Settings → Developer settings → Personal access tokens</em>. Fine-grained con <strong>Contents: read</strong> y <strong>Metadata: read</strong> en los repos que quieras (y <strong>Email addresses: read</strong>), o clásico con <strong>repo</strong> y <strong>user:email</strong>. Se guarda cifrado y no se vuelve a mostrar.
          </>
        }
      >
        {(id) => <SecretInput id={id} value={token} onChange={(v) => { setToken(v); setServerError(null); }} placeholder="Pega tu token" aria-invalid={touched && !!errors.token} />}
      </Field>
      <div className="form__actions">
        <Button type="submit" variant="primary" icon="lock" loading={busy}>
          Conectar de forma segura
        </Button>
      </div>
    </form>
  );
}

/** Correos con que la persona hace commits: los verificados de cada cuenta y los que agregue (un commit hecho con otro correo). */
function Emails({ onChanged }: { onChanged: () => void }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.githubEmails>>["accounts"] | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const load = () => api.githubEmails().then((r) => setList(r.accounts), (e: Error) => setError(e.message));
  useEffect(() => void load(), []);
  if (!list?.length) return error ? <p className="field__error">{error}</p> : null;
  const change = async (a: { login: string; host: string }, change: { add?: string; remove?: string }) => {
    try {
      await api.githubEmail({ ...a, ...change });
      setDraft((d) => ({ ...d, [a.login]: "" }));
      await load();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  return (
    <details className="gh-emails">
      <summary>Correos de tus commits</summary>
      {list.map((a) => (
        <div key={`${a.host}/${a.login}`} className="gh-emails__account">
          <p className="muted small">
            {a.login}: {a.emails.length ? a.emails.join(", ") : "GitHub no dejó leer sus correos"}
          </p>
          {a.extra.length > 0 && (
            <ul className="gh-emails__extra">
              {a.extra.map((e) => (
                <li key={e}>
                  {e}
                  <IconButton icon="x" size="sm" label={`Quitar ${e}`} onClick={() => void change(a, { remove: e })} />
                </li>
              ))}
            </ul>
          )}
          <form
            className="gh-emails__add"
            noValidate
            onSubmit={(ev) => {
              ev.preventDefault();
              const v = (draft[a.login] ?? "").trim();
              if (v) void change(a, { add: v });
            }}
          >
            <Input value={draft[a.login] ?? ""} onChange={(ev) => setDraft((d) => ({ ...d, [a.login]: ev.target.value }))} placeholder="Otro correo con que haces commits" inputMode="email" aria-label={`Agregar un correo a ${a.login}`} />
            <Button type="submit" size="sm" icon="plus">
              Agregar
            </Button>
          </form>
        </div>
      ))}
    </details>
  );
}

const STATE = { connected: "", expired: "Su acceso no funciona", unanswered: "No respondió" } as const;

export function GitHubSection({ c, onChanged }: { c: Connector; onChanged: () => void }) {
  const [url, setUrl] = useState("");
  const accounts = c.githubAccounts ?? [];
  const urlCheck = Schemas.githubUrl.safeParse(url);
  const enterprise = (
    <Otherwise label="Usar GitHub Enterprise">
      <Field label="Dirección de GitHub Enterprise" error={urlCheck.success ? null : urlCheck.error.issues[0]?.message} hint="Vacía: github.com.">
        {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.tu-empresa.com" inputMode="url" autoComplete="off" spellCheck={false} />}
      </Field>
    </Otherwise>
  );
  const target = urlCheck.success ? url : "";
  return (
    <>
      {accounts.length > 0 && (
        <ul className="orgs">
          {accounts.map((a) => (
            <li key={`${a.host}/${a.login}`}>
              <span className="orgs__main">
                <span className="orgs__name">
                  <StatusDot state={a.state === "connected" ? "connected" : "attention"} />
                  {a.login}
                  {a.host !== "github.com" && <span className="orgs__tag">{a.host}</span>}
                </span>
                <small>{[STATE[a.state], a.state === "connected" ? a.detail : undefined, a.expiresOn && `vence el ${longDate(a.expiresOn)}`].filter(Boolean).join(" · ")}</small>
              </span>
              <Disconnect size="sm" title={`Desconectar ${a.login}`} message="Linky borra el acceso de esta cuenta y deja de leer su GitHub. Para quitarlo también en GitHub: Settings → Applications." done={`${a.login} desconectada.`} run={() => api.disconnectGitHub(a.login, a.host)} onDone={onChanged} />
            </li>
          ))}
        </ul>
      )}
      {accounts.length > 0 && <Emails onChanged={onChanged} />}
      <Reveal label="Conectar otra cuenta" hidden={accounts.length > 0 && accounts.every((a) => a.state !== "expired")}>
        {/* El código es de la aplicación de Linky en github.com; con un GitHub Enterprise, token. */}
        {c.githubDevice && !target ? (
          <>
            <DeviceConnect url={target} onDone={onChanged} />
            <Otherwise label="Usar un token en su lugar">
              <TokenConnect url={target} onDone={onChanged} />
            </Otherwise>
          </>
        ) : (
          <TokenConnect url={target} onDone={onChanged} />
        )}
        {enterprise}
      </Reveal>
    </>
  );
}
