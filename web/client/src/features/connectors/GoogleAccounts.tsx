/**
 * Las cuentas de Google de la persona: la principal y las adicionales, de solo lectura (Calendar y, según cómo se conecten, Gmail).
 * Sin ninguna adicional solo aparece el botón para agregarla.
 */
import { useState } from "react";
import type { Connector, GoogleExtraView } from "../../../../shared/protocol";
import { Schemas } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, useToast } from "../../ui/primitives";
import { useSession } from "../../state/session";
import { AccountRow, Disconnect, GoogleSignIn, Otherwise, PasteConnect, Reveal } from "./Connectors";

const EXTRA_STATE = { connected: "", expired: "Hay que volver a conectarla", unanswered: "No respondió" } as const;
const EXTRA_HELP = {
  expired: "Mientras tanto sus reuniones y correos no entran en tu día. Las demás cuentas siguen igual.",
  unanswered: "Google no respondió al revisar esta cuenta. Tu conexión sigue guardada: pulsa «Actualizar» en un momento.",
} as const;

/** Abre la ventana de Google de este equipo para esa cuenta y espera a que la persona termine. */
function useWindowLogin(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const login = async (email: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.loginGoogleExtra(email);
      toast("ok", `Cuenta de Google conectada: ${email}.`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, login };
}

const WINDOW_HINT = "Se abrió una ventana de Google en este equipo. Entra con esa cuenta; esta pantalla se actualiza sola.";

/** Volver a conectar una cuenta, de la misma forma en que estaba (también una que funciona: renueva su sesión, su permiso o su dirección). */
function Again({ x, onDone, onPaste }: { x: GoogleExtraView; onDone: () => void; onPaste: () => void }) {
  const { busy, error, login } = useWindowLogin(onDone);
  if (x.via === "google") return <GoogleSignIn extra size="sm" label="Volver a conectar" />;
  const down = x.state === "expired";
  return (
    <>
      <Button size="sm" variant={down ? "primary" : "ghost"} icon={down ? "refresh" : "pencil"} loading={busy} aria-label={`Volver a conectar ${x.email}`} onClick={() => (x.via === "ical" ? onPaste() : void login(x.email))}>
        Volver a conectar
      </Button>
      {(error || busy) && <small className={error ? "field__error" : undefined}>{error ?? WINDOW_HINT}</small>}
    </>
  );
}

function WindowForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState(false);
  const { busy, error, login } = useWindowLogin(onDone);
  const check = Schemas.googleExtra.safeParse({ email });
  return (
    <form
      className="form form--compact"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (check.success) void login(check.data.email);
      }}
    >
      <Field label="Correo de la otra cuenta" error={(touched && !check.success ? check.error.issues[0].message : null) ?? error} hint="Linky lee su calendario y sus correos del día. Ripor, Google Chat y todo lo que se escribe siguen con tu cuenta principal.">
        {(id) => <Input id={id} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => setTouched((t) => t || !!email)} placeholder="persona@example.com" />}
      </Field>
      <div className="form__actions">
        <Button type="submit" variant="primary" icon="external" loading={busy}>
          Iniciar sesión con esa cuenta
        </Button>
      </div>
      {busy && <p className="login-action__hint">{WINDOW_HINT}</p>}
    </form>
  );
}

/** Conectar otra: con su ventana, con «Continuar con Google» o solo el calendario, según dónde corre Linky. */
function AddAccount({ onDone }: { onDone: () => void }) {
  const session = useSession();
  const paste = <PasteConnect which="google" extra onDone={onDone} />;
  if (session?.interactiveLogin === false && !session.googleSignIn) {
    return (
      <>
        {paste}
        <p className="login-action__hint">
          <Icon name="info" size={14} /> De otra cuenta, aquí Linky lee el calendario: sus reuniones entran en tu día. Los correos y todo lo que se escribe van con tu cuenta principal.
        </p>
      </>
    );
  }
  return (
    <>
      {session?.interactiveLogin === false ? (
        <div className="login-action">
          <GoogleSignIn extra label="Continuar con otra cuenta de Google" />
          <p className="login-action__hint">Linky solo lee su Calendar y su Gmail. Todo lo que se escribe sigue con tu cuenta principal.</p>
        </div>
      ) : (
        <WindowForm onDone={onDone} />
      )}
      <Otherwise label="Conectar solo su calendario">{paste}</Otherwise>
    </>
  );
}

export function GoogleAccounts({ c, busy, onChanged }: { c: Connector; busy: boolean; onChanged: () => void }) {
  const [pasting, setPasting] = useState<string | null>(null);
  const extras = c.googleExtras ?? [];
  const done = () => {
    setPasting(null);
    onChanged();
  };
  if (c.state === "disconnected" && !extras.length) return null; // primero, la principal
  return (
    <>
      {extras.length > 0 && (
        <ul className="orgs" aria-label="Cuentas de Google">
          <AccountRow state={c.state === "connected" ? "connected" : "expired"} name={c.account ?? "Tu cuenta principal"} tag="Principal" detail={c.state === "connected" ? "Conectada" : (c.label ?? "Sin conectar")} actions={null} />
          {extras.map((x) => (
            <AccountRow
              key={x.email}
              state={x.state}
              name={x.email}
              tag="Solo lectura"
              detail={[EXTRA_STATE[x.state] || "Conectada", x.via === "ical" ? "solo Calendar" : "Calendar y Gmail"].join(" · ")}
              help={x.state === "connected" ? undefined : EXTRA_HELP[x.state]}
              actions={
                <>
                  {x.state !== "expired" && (
                    <Button size="sm" icon="refresh" loading={busy} aria-label={`Actualizar ${x.email}`} onClick={onChanged}>
                      Actualizar
                    </Button>
                  )}
                  <Again x={x} onDone={done} onPaste={() => setPasting(pasting === x.email ? null : x.email)} />
                  <Disconnect
                    size="sm"
                    title={`Desconectar ${x.email}`}
                    message="Linky deja de leer esta cuenta y borra su conexión. Tu cuenta principal y las demás siguen igual."
                    done={`${x.email} desconectada.`}
                    run={() => api.disconnectGoogleExtra(x.email)}
                    onDone={onChanged}
                  />
                </>
              }
              editor={
                pasting === x.email ? (
                  <div className="orgs__edit">
                    <PasteConnect which="google" extra onDone={done} />
                  </div>
                ) : undefined
              }
            />
          ))}
        </ul>
      )}
      <Reveal key={extras.length} label="Agregar otra cuenta de Google" hidden>
        <AddAccount onDone={done} />
      </Reveal>
    </>
  );
}
