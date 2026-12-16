/**
 * Pantallas de acceso: iniciar sesión con correo y contraseña (no hay registro: las cuentas las crean owner y admin) y, si la contraseña la puso quien administra Linky, cambiarla antes de seguir. Sin enlaces de invitación. Las reglas son las del servidor (shared/schemas.ts); los
 * errores llegan con el mismo texto.
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { MSG } from "../../../../shared/messages";
import { passwordMin, passwordProblem, passwordMessage } from "../../../../shared/password";
import type { Role } from "../../../../shared/roles";
import { Schemas, firstError } from "../../../../shared/schemas";
import { api } from "../../api";
import { Logotype, Mascot } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, PasswordInput } from "../../ui/primitives";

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
        <p className="auth__hint">¿No tienes cuenta u olvidaste tu contraseña? Pídela a quien administra Linky.</p>
      </form>
    </AuthCard>
  );
}

/** Primera entrada (o contraseña puesta por el admin): la persona la cambia por una que solo ella conoce. */
export function FirstPasswordScreen({ role, onDone, onLogout }: { role: Role; onDone: () => void; onLogout: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.changePassword.safeParse({ current, next: password });
    if (!v.success) return setError(firstError(v.error));
    const problem = passwordProblem(password, { role });
    if (problem) return setError(passwordMessage(problem, role));
    if (password !== confirm) return setError(MSG.passwordMismatch);
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Crea tu contraseña" subtitle="Cambia la contraseña con la que entraste por una que solo tú conozcas.">
      <form className="auth__form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Contraseña actual">{(id) => <PasswordInput id={id} value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />}</Field>
        <Field label="Contraseña nueva" hint={`Mínimo ${passwordMin(role)} caracteres. Una frase que solo tú conozcas funciona bien.`}>
          {(id) => <PasswordInput id={id} value={password} onChange={setPassword} autoComplete="new-password" />}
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
        <Button variant="ghost" size="md" type="button" onClick={onLogout}>
          Salir
        </Button>
      </form>
    </AuthCard>
  );
}
