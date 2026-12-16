/**
 * Cambiar la contraseña (modo multi). Al guardarla se cierran las sesiones de los demás equipos y esta sigue abierta.
 */
import { useState, type FormEvent } from "react";
import { MSG } from "../../../../shared/messages";
import { passwordMessage, passwordMin, passwordProblem } from "../../../../shared/password";
import type { Role } from "../../../../shared/roles";
import { Schemas, firstError } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Overlay, PasswordInput, useToast } from "../../ui/primitives";

export function PasswordDialog({ role, open, onClose }: { role: Role; open: boolean; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const close = () => {
    setCurrent("");
    setNext("");
    setConfirm("");
    setError(null);
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = Schemas.changePassword.safeParse({ current, next });
    if (!v.success) return setError(firstError(v.error));
    const problem = passwordProblem(next, { role });
    if (problem) return setError(passwordMessage(problem, role));
    if (next !== confirm) return setError(MSG.passwordMismatch);
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      toast("ok", "Contraseña cambiada. Se cerraron las sesiones de tus otros equipos.");
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay open={open} onClose={close} kind="modal" label="Cambiar contraseña">
      <form className="dialog" onSubmit={(e) => void submit(e)} noValidate>
        <header className="dialog__head">
          <h2>Cambiar contraseña</h2>
          <IconButton icon="x" label="Cerrar" type="button" onClick={close} />
        </header>
        <Field label="Contraseña actual">{(id) => <PasswordInput id={id} value={current} onChange={setCurrent} autoComplete="current-password" />}</Field>
        <Field label="Contraseña nueva" hint={`Mínimo ${passwordMin(role)} caracteres; no uses tu correo ni tu nombre.`}>
          {(id) => <PasswordInput id={id} value={next} onChange={setNext} autoComplete="new-password" />}
        </Field>
        <Field label="Repite la nueva">{(id) => <PasswordInput id={id} value={confirm} onChange={setConfirm} autoComplete="new-password" />}</Field>
        {error && (
          <p className="auth__error" role="alert">
            <Icon name="alert" size={15} /> {error}
          </p>
        )}
        <div className="dialog__actions">
          <Button variant="ghost" type="button" onClick={close}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" loading={busy}>
            Guardar
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
