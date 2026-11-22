/**
 * Pantallas de acceso (modo multi): iniciar sesión y fijar la contraseña con el enlace de un solo uso.
 * Las reglas son las del servidor (shared/schemas.ts); los errores llegan con el mismo texto.
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { MSG } from "../../../../shared/messages";
import { PASSWORD_MIN } from "../../../../shared/password";
import { Schemas, firstError } from "../../../../shared/schemas";
import { api } from "../../api";
import { Logotype, Mascot } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, Input } from "../../ui/primitives";

function AuthCard({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <main className="auth">
      <div className="auth__card">
        <div className="auth__brand">
          <Mascot size={72} />
          <Logotype size={24} />
        </div>
        <h1 className="auth__title">{title}</h1>
        <p className="auth__sub">{subtitle}</p>
        {children}
      </div>
      <p className="auth__foot">
        <Icon name="lock" size={13} /> Tus datos se guardan cifrados y solo tú los ves.
      </p>
    </main>
  );
}

/** Contraseña con botón para mostrarla; con autocompletado del gestor de contraseñas del navegador. */
function PasswordInput({ id, value, onChange, autoComplete, autoFocus }: { id: string; value: string; onChange: (v: string) => void; autoComplete: "current-password" | "new-password"; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="secret">
      <input id={id} className="input" type={show ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} autoFocus={autoFocus} spellCheck={false} autoCapitalize="off" maxLength={512} />
      <button type="button" className="secret__toggle" onClick={() => setShow((s) => !s)} aria-label={show ? "Ocultar contraseña" : "Mostrar contraseña"}>
        <Icon name={show ? "eyeOff" : "eye"} size={16} />
      </button>
    </div>
  );
}

export function LoginScreen({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.login.safeParse({ email, password });
    if (!v.success) return setError(firstError(v.error));
    setBusy(true);
    setError(null);
    try {
      await api.signIn(v.data.email, v.data.password);
      setPassword("");
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Inicia sesión" subtitle="Entra con el correo y la contraseña de tu cuenta de Linky.">
      <form className="auth__form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Correo">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus inputMode="email" maxLength={320} />}</Field>
        <Field label="Contraseña">{(id) => <PasswordInput id={id} value={password} onChange={setPassword} autoComplete="current-password" />}</Field>
        {error && (
          <p className="auth__error" role="alert">
            <Icon name="alert" size={15} /> {error}
          </p>
        )}
        <Button variant="primary" size="lg" type="submit" loading={busy} className="auth__submit">
          Entrar
        </Button>
        <p className="auth__hint">¿Olvidaste tu contraseña? Pide un enlace nuevo a quien administra Linky en tu área.</p>
      </form>
    </AuthCard>
  );
}

export function AcceptInviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.acceptInvite.safeParse({ token, password });
    if (!v.success) return setError(firstError(v.error));
    if (password !== confirm) return setError(MSG.passwordMismatch);
    setBusy(true);
    setError(null);
    try {
      await api.acceptInvite(token, password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Crea tu contraseña" subtitle="Con ella entras a Linky desde ahora. El enlace sirve una sola vez.">
      <form className="auth__form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Contraseña nueva" hint={`Mínimo ${PASSWORD_MIN} caracteres. Una frase que solo tú conozcas funciona bien.`}>
          {(id) => <PasswordInput id={id} value={password} onChange={setPassword} autoComplete="new-password" autoFocus />}
        </Field>
        <Field label="Repítela">{(id) => <PasswordInput id={id} value={confirm} onChange={setConfirm} autoComplete="new-password" />}</Field>
        {error && (
          <p className="auth__error" role="alert">
            <Icon name="alert" size={15} /> {error}
          </p>
        )}
        <Button variant="primary" size="lg" type="submit" loading={busy} className="auth__submit">
          Guardar y entrar
        </Button>
      </form>
    </AuthCard>
  );
}
