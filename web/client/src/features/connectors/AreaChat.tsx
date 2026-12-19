/**
 * «Cuenta del área para Google Chat», en el conector de Google Chat: la configura el admin o un líder (agregar, editar, probar,
 * iniciar sesión y desconectar), aparte del enlace de cada persona. Los demás ven si está y qué permite.
 */
import { useCallback, useEffect, useState } from "react";
import { AreaChatSchemas, type AreaChatView } from "../../../../shared/areaChat";
import { fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, Spinner, useToast } from "../../ui/primitives";
import { Disconnect } from "./Connectors";

/** Hace cuánto, en palabras (sin fechas). */
const ago = (ms: number) => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? "hoy" : days === 1 ? "ayer" : `hace ${days} días`;
};

export function AreaChatAccount() {
  const [view, setView] = useState<AreaChatView | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ enlace: "", nombre: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"guardar" | "probar" | "entrar" | null>(null);
  const [tested, setTested] = useState<Awaited<ReturnType<typeof api.testAreaChat>> | null>(null);
  const toast = useToast();
  const load = useCallback(() => api.areaChat().then(setView, (e: Error) => toast("error", e.message)), [toast]);
  useEffect(() => void load(), [load]);
  if (!view) return <Spinner />;
  const c = view.cuenta;
  const act = async (which: "guardar" | "probar" | "entrar", work: () => Promise<unknown>) => {
    setBusy(which);
    try {
      await work();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const save = () => {
    const p = AreaChatSchemas.account.safeParse(form);
    if (!p.success) return setErrors(fieldErrors(p.error));
    setErrors({});
    void act("guardar", async () => {
      setView(await api.setAreaChat(p.data));
      setEditing(false);
      setTested(null);
      toast("ok", c ? "Cuenta del área actualizada." : "Espacio guardado: ahora inicia sesión con la cuenta del área y pruébala.");
    });
  };
  const form_ = (
    <form
      className="form form--compact"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field label="Dirección del espacio" error={errors.enlace} hint="Abre el espacio en Google Chat con la cuenta del área y copia la dirección del navegador.">
        {(id) => <Input id={id} value={form.enlace} maxLength={500} onChange={(e) => setForm({ ...form, enlace: e.target.value })} placeholder="https://chat.google.com/room/…" aria-invalid={!!errors.enlace} />}
      </Field>
      <Field label="Nombre del espacio" error={errors.nombre}>
        {(id) => <Input id={id} value={form.nombre} maxLength={80} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Revisión Azure del área" aria-invalid={!!errors.nombre} />}
      </Field>
      <div className="form__actions">
        {c && (
          <Button variant="ghost" onClick={() => setEditing(false)}>
            Cancelar
          </Button>
        )}
        <Button type="submit" variant="primary" icon="lock" loading={busy === "guardar"}>
          {c ? "Guardar cambios" : "Conectar la cuenta del área"}
        </Button>
      </div>
    </form>
  );

  return (
    <section className="sheets area-chat" aria-label="Cuenta del área para Google Chat">
      <h4>Cuenta del área para Google Chat</h4>
      {!c ? (
        <>
          <p className="muted small">Una cuenta de Google del área (no la tuya) que lee el espacio del equipo y escribe en él con hilos y menciones. Con ella, las automatizaciones responden en el hilo cuando alguien escribe. Sin ella, se publica solo por el enlace del espacio.</p>
          {!view.navegador && (
            <p className="hours-note hours-note--warn">
              <Icon name="alert" size={14} /> Este Linky no abre navegadores: la cuenta del área se usa en un Linky con Chrome o Edge (el de tu equipo, o un servidor con navegador).
            </p>
          )}
          {view.puede ? form_ : <p className="muted small">La conecta el admin o un líder.</p>}
        </>
      ) : editing && view.puede ? (
        form_
      ) : (
        <div className="login-action">
          <p className="login-action__hint">
            «{c.espacio}»{c.correo ? `, con ${c.correo}` : ""}
            {c.conectadaPor ? `. La conectó ${c.conectadaPor}` : ""}.{c.probada ? ` Probada ${ago(c.probada)}.` : " Aún no se ha probado."}
          </p>
          {c.problema && (
            <p className="hours-note hours-note--warn" role="alert">
              <Icon name="alert" size={14} /> {c.problema}
            </p>
          )}
          {c.entrando && <p className="muted small">Se abrió una ventana para iniciar sesión con la cuenta del área: entra, abre el espacio y ciérrala.</p>}
          {tested && (
            <p className={`hours-note ${tested.ok ? "" : "hours-note--warn"}`} role="status">
              <Icon name={tested.ok ? "check" : "alert"} size={14} /> {tested.ok ? `Funciona: ${tested.correo ? `${tested.correo} ` : ""}ve ${tested.mensajes} ${tested.mensajes === 1 ? "mensaje" : "mensajes"} en el espacio.` : (tested.problema ?? "No funcionó.")}
            </p>
          )}
          {view.puede && (
            <div className="conn__row">
              <Button variant="secondary" icon="refresh" loading={busy === "probar"} disabled={!view.navegador} onClick={() => void act("probar", async () => (setTested(await api.testAreaChat()), await load()))}>
                Probar
              </Button>
              {view.ventana && (
                <Button variant="ghost" icon="account" loading={busy === "entrar"} disabled={c.entrando} onClick={() => void act("entrar", async () => setView(await api.loginAreaChat()))}>
                  Iniciar sesión
                </Button>
              )}
              <Button
                variant="ghost"
                icon="pencil"
                onClick={() => {
                  setForm({ enlace: c.enlace, nombre: c.espacio });
                  setEditing(true);
                }}
              >
                Editar
              </Button>
              <Disconnect title="Desconectar la cuenta del área" message="Linky deja de leer el espacio y de escribir en él con esa cuenta, y borra su sesión de este Linky. Las automatizaciones que responden en Google Chat se detienen hasta conectarla otra vez." done="Cuenta del área desconectada." run={api.removeAreaChat} onDone={() => void load()} />
            </div>
          )}
          {!view.puede && <p className="muted small">Tus automatizaciones pueden usarla para lo tuyo: recibir lo que te responden o te mencionan en el espacio y contestar en el hilo.</p>}
        </div>
      )}
    </section>
  );
}
