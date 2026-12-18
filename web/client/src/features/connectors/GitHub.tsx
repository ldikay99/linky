/**
 * GitHub en Conectores: «Conectar con GitHub» con un código (la vía principal), un token como alterna, las cuentas conectadas y los
 * correos con que la persona hace commits. Linky solo lee.
 */
import { useEffect, useRef, useState } from "react";
import type { Connector, GitHubDeviceStart } from "../../../../shared/protocol";
import { Schemas, fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, SecretInput, useToast } from "../../ui/primitives";
import { AccountRow, Disconnect, Otherwise } from "./Connectors";
import { EvidenceRepos, useEvidence } from "./Evidence";
import "../../styles/github.css";

const hostOf = (url: string) => (url.trim() ? new URL(url.trim()).host : "github.com");
const longDate = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric" });

/** «Conectar con GitHub»: el código grande, copiarlo, y esperar a que la persona autorice en GitHub. */
function DeviceConnect({ url, onDone }: { url: string; onDone: () => void }) {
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
        const r = await api.githubDeviceCheck(url);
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
      <p className="login-action__hint">Linky ve lo de tu cuenta: tus repos, los de otras personas y los de tus organizaciones, públicos y privados.</p>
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
              const r = await api.githubDevice(url);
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
            En GitHub: <em>Settings → Developer settings → Personal access tokens</em>. Fine-grained con <strong>Contents: read</strong> y <strong>Metadata: read</strong> en los repos que quieras (y <strong>Email addresses: read</strong>), o clásico con <strong>repo</strong>, <strong>read:org</strong> y <strong>user:email</strong>. Linky ve lo que el token permita. Se guarda cifrado y no se vuelve a mostrar.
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
const HELP = {
  expired: "El acceso venció o lo revocaron. Usa «Cambiar acceso» para conectarla de nuevo.",
  unanswered: "GitHub no respondió al revisar esta cuenta. Tu acceso sigue guardado: prueba «Revisar de nuevo» y, si sigue igual, «Cambiar acceso».",
} as const;

/** Conectar una cuenta (nueva o para reemplazar el acceso de una conectada): código de la aplicación o token. */
function ConnectOptions({ c, url, onDone, onCancel, again }: { c: Connector; url: string; onDone: () => void; onCancel?: () => void; again?: string }) {
  return (
    <div className={again ? "orgs__edit" : undefined}>
      {again && <p className="login-action__hint">Conecta de nuevo {again}: el acceso nuevo reemplaza al anterior. Si entras con otra cuenta, queda como una cuenta más.</p>}
      {/* El código es de la aplicación de Linky en github.com; con un GitHub Enterprise, token. */}
      {c.githubDevice && !url ? (
        <>
          <DeviceConnect url={url} onDone={onDone} />
          <Otherwise label="Usar un token en su lugar">
            <TokenConnect url={url} onDone={onDone} />
          </Otherwise>
        </>
      ) : (
        <TokenConnect url={url} onDone={onDone} />
      )}
      {onCancel && (
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancelar
        </Button>
      )}
    </div>
  );
}

export function GitHubSection({ c, onChanged }: { c: Connector; onChanged: () => void }) {
  const [url, setUrl] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const accounts = c.githubAccounts ?? [];
  const evidence = useEvidence();
  const urlCheck = Schemas.githubUrl.safeParse(url);
  const enterprise = (
    <Otherwise label="Usar GitHub Enterprise">
      <Field label="Dirección de GitHub Enterprise" error={urlCheck.success ? null : urlCheck.error.issues[0]?.message} hint="Vacía: github.com.">
        {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.tu-empresa.com" inputMode="url" autoComplete="off" spellCheck={false} />}
      </Field>
    </Otherwise>
  );
  const target = urlCheck.success ? url : "";
  const done = () => {
    setEditing(null);
    setAdding(false);
    onChanged();
  };
  return (
    <>
      <p className="login-action__hint gh-readonly">
        <Icon name="lock" size={14} />
        <span>Linky solo lee: nunca crea, cambia ni borra nada en GitHub.</span>
      </p>
      {accounts.length > 0 && (
        <ul className="orgs">
          {accounts.map((a) => {
            const key = `${a.host}/${a.login}`;
            return (
              <AccountRow
                key={key}
                state={a.state}
                name={a.login}
                tag={a.host !== "github.com" ? a.host : undefined}
                detail={[STATE[a.state], a.state === "connected" ? a.detail : undefined, a.expiresOn && `vence el ${longDate(a.expiresOn)}`].filter(Boolean).join(" · ")}
                help={a.state === "connected" ? undefined : HELP[a.state]}
                actions={
                  <>
                    {a.state === "unanswered" && (
                      <Button size="sm" icon="refresh" onClick={onChanged}>
                        Revisar de nuevo
                      </Button>
                    )}
                    <Button size="sm" variant={a.state === "expired" ? "primary" : "ghost"} icon="pencil" aria-label={`Cambiar acceso de ${a.login}`} aria-expanded={editing === key} onClick={() => setEditing(editing === key ? null : key)}>
                      Cambiar acceso
                    </Button>
                    <Disconnect size="sm" title={`Desconectar ${a.login}`} message="Linky borra el acceso de esta cuenta y deja de leer su GitHub. Para quitarlo también en GitHub: Settings → Applications." done={`${a.login} desconectada.`} run={() => api.disconnectGitHub(a.login, a.host)} onDone={onChanged} />
                  </>
                }
                editor={editing === key ? <ConnectOptions c={c} url={a.host === "github.com" ? "" : `https://${a.host}`} onDone={done} onCancel={() => setEditing(null)} again={`la cuenta ${a.login}`} /> : undefined}
              />
            );
          })}
        </ul>
      )}
      {accounts.length > 0 && <Emails onChanged={onChanged} />}
      {accounts.length > 0 && <EvidenceRepos evidence={evidence} />}
      {accounts.length === 0 || adding ? (
        <>
          <ConnectOptions c={c} url={target} onDone={done} onCancel={accounts.length ? () => setAdding(false) : undefined} />
          {enterprise}
        </>
      ) : (
        <div className="conn__row">
          <Button variant="ghost" icon="plus" onClick={() => setAdding(true)}>
            Agregar cuenta
          </Button>
        </div>
      )}
    </>
  );
}
