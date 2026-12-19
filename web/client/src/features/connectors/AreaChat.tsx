/**
 * «Cuenta del área para Google Chat», en el conector de Google Chat, aparte del enlace de cada persona. Por la Google Chat API:
 * el admin pone el cliente OAuth de Google Cloud (si no viene del servidor), un admin o líder conecta la cuenta (Google la
 * autoriza una vez y vuelve a Linky) y elige el espacio; se prueba y se desconecta aquí. En el equipo de una persona sin cliente
 * OAuth, también con el navegador de Linky. Los demás ven si está y qué permite.
 */
import { useCallback, useEffect, useState } from "react";
import { AreaChatSchemas, type AreaChatView } from "../../../../shared/areaChat";
import { fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, SecretInput, Select, Spinner, useToast } from "../../ui/primitives";
import { Disconnect } from "./Connectors";

/** Hace cuánto, en palabras (sin fechas). */
const ago = (ms: number) => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? "hoy" : days === 1 ? "ayer" : `hace ${days} días`;
};
type Busy = "guardar" | "probar" | "entrar" | "cliente" | "conectar" | "espacios" | null;

export function AreaChatAccount() {
  const [view, setView] = useState<AreaChatView | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ enlace: "", nombre: "" });
  const [client, setClient] = useState({ id: "", secreto: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Busy>(null);
  const [spaces, setSpaces] = useState<Array<{ name: string; nombre: string }> | null>(null);
  const [tested, setTested] = useState<Awaited<ReturnType<typeof api.testAreaChat>> | null>(null);
  const toast = useToast();
  const load = useCallback(() => api.areaChat().then(setView, (e: Error) => toast("error", e.message)), [toast]);
  useEffect(() => void load(), [load]);
  const needSpaces = Boolean(view?.modo === "api" && view.autorizada && (!view.cuenta || editing) && view.puede && !spaces);
  useEffect(() => {
    if (!needSpaces) return;
    api.areaChatSpaces().then(
      (r) => setSpaces(r.espacios),
      (e: Error) => {
        setSpaces([]);
        toast("error", e.message);
      },
    );
  }, [needSpaces, toast]);
  if (!view) return <Spinner />;
  const c = view.cuenta;
  const act = async (which: NonNullable<Busy>, work: () => Promise<unknown>) => {
    setBusy(which);
    try {
      await work();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const saveSpace = (enlace: string, nombre: string) => {
    const p = AreaChatSchemas.account.safeParse({ enlace, nombre });
    if (!p.success) return setErrors(fieldErrors(p.error));
    setErrors({});
    void act("guardar", async () => {
      setView(await api.setAreaChat(p.data));
      setEditing(false);
      setTested(null);
      toast("ok", "Espacio guardado: pruébalo.");
    });
  };

  /** Elegir el espacio: de la lista de la cuenta (API) o pegando su dirección (navegador). */
  const spaceForm =
    view.modo === "api" ? (
      <div className="form form--compact">
        {!spaces ? (
          <p className="muted small">
            <Spinner size={14} /> Leyendo los espacios de la cuenta del área.
          </p>
        ) : (
          <Field label="Espacio de Google Chat" error={errors.enlace} hint={spaces.length ? "Los espacios donde está la cuenta del área." : "La cuenta del área no está en ningún espacio: agrégala al del equipo."}>
            {(id) => (
              <Select
                id={id}
                value={form.enlace}
                onChange={(enlace) => setForm({ enlace, nombre: spaces.find((s) => s.name === enlace)?.nombre ?? "" })}
                options={[{ value: "", label: "Elige el espacio" }, ...spaces.map((s) => ({ value: s.name, label: s.nombre }))]}
              />
            )}
          </Field>
        )}
        <div className="form__actions">
          {c && (
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancelar
            </Button>
          )}
          <Button variant="primary" icon="check" loading={busy === "guardar"} disabled={!form.enlace} onClick={() => saveSpace(form.enlace, form.nombre)}>
            Usar este espacio
          </Button>
        </div>
      </div>
    ) : (
      <form
        className="form form--compact"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          saveSpace(form.enlace, form.nombre);
        }}
      >
        <Field label="Dirección del espacio" error={errors.enlace} hint="Abre el espacio en Google Chat con la cuenta del área y copia la dirección del navegador.">
          {(id) => <Input id={id} value={form.enlace} maxLength={500} onChange={(e) => setForm({ ...form, enlace: e.target.value })} placeholder="https://chat.google.com/room/…" aria-invalid={!!errors.enlace} />}
        </Field>
        <Field label="Nombre del espacio" error={errors.nombre}>
          {(id) => <Input id={id} value={form.nombre} maxLength={80} onChange={(e) => setForm({ ...form, nombre: e.target.value })} aria-invalid={!!errors.nombre} />}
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

  /** Admin: el cliente OAuth de Google Cloud. */
  const clientForm = (
    <form
      className="form form--compact"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const p = AreaChatSchemas.client.safeParse(client);
        if (!p.success) return setErrors(fieldErrors(p.error));
        setErrors({});
        void act("cliente", async () => {
          setView(await api.setAreaChatClient(p.data));
          setClient({ id: "", secreto: "" });
          toast("ok", "Cliente OAuth guardado: ahora conecta la cuenta del área.");
        });
      }}
    >
      <p className="muted small">
        Del proyecto de Google Cloud de la empresa, con la Google Chat API habilitada (pasos en la guía de administración). En el cliente OAuth, registra esta dirección de regreso: <code>{view.cliente.redireccion}</code>
      </p>
      <Field label="ID de cliente" error={errors.id}>
        {(id) => <Input id={id} value={client.id} maxLength={250} onChange={(e) => setClient({ ...client, id: e.target.value })} placeholder="….apps.googleusercontent.com" aria-invalid={!!errors.id} />}
      </Field>
      <Field label="Secreto del cliente" error={errors.secreto}>
        {(id) => <SecretInput id={id} value={client.secreto} onChange={(secreto) => setClient({ ...client, secreto })} aria-invalid={!!errors.secreto} />}
      </Field>
      <div className="form__actions">
        <Button type="submit" variant="primary" icon="lock" loading={busy === "cliente"}>
          Guardar el cliente OAuth
        </Button>
      </div>
    </form>
  );

  const connect = (
    <Button variant="primary" icon="account" loading={busy === "conectar"} onClick={() => void act("conectar", async () => void (window.location.href = (await api.areaChatStart()).url))}>
      {view.autorizada ? "Conectar otra vez con Google" : "Conectar la cuenta del área"}
    </Button>
  );

  let body;
  if (!view.modo) {
    // Sin cliente OAuth (y sin navegador, en el servidor).
    body = (
      <>
        <p className="muted small">Una cuenta de Google del área (no la tuya) que lee el espacio del equipo y escribe en él con hilos y menciones, por la Google Chat API. Sin ella, se publica solo por el enlace del espacio.</p>
        {view.admin ? clientForm : <p className="muted small">Falta que el admin configure el cliente OAuth de Google Cloud en este conector.</p>}
      </>
    );
  } else if (view.modo === "api" && !view.autorizada) {
    body = (
      <>
        <p className="muted small">Entra con la cuenta del área (no la tuya) y acepta los permisos de Google Chat: Linky guarda el permiso cifrado y desde ahí lee el espacio y responde en sus hilos, sin navegador. Debe ser miembro del espacio del equipo.</p>
        {view.cliente.desde === "google" && <p className="muted small">Usa el cliente OAuth de «Continuar con Google»: en su proyecto deben estar habilitada la Google Chat API y registrada la dirección de regreso <code>{view.cliente.redireccion}</code>.</p>}
        {view.cliente.desde === "entorno" && <p className="muted small">El cliente OAuth viene de la configuración del servidor. Dirección de regreso registrada en Google Cloud: <code>{view.cliente.redireccion}</code></p>}
        {view.puede ? <div className="conn__row">{connect}</div> : <p className="muted small">La conecta el admin o un líder.</p>}
        {view.admin && view.cliente.desde === "panel" && (
          <div className="conn__row">
            <Disconnect label="Quitar el cliente OAuth" size="sm" title="Quitar el cliente OAuth" message="Linky deja de poder conectar la cuenta del área por la Google Chat API hasta que pongas otro." done="Cliente OAuth quitado." run={api.removeAreaChatClient} onDone={() => void load()} />
          </div>
        )}
      </>
    );
  } else if (!c || (editing && view.puede)) {
    body = (
      <>
        {view.modo === "api" && <p className="muted small">Conectada con {view.autorizada?.correo ?? "la cuenta del área"}. Elige el espacio del equipo.</p>}
        {view.modo === "navegador" && !c && <p className="muted small">En este equipo y sin cliente OAuth, Linky usa su navegador: pega la dirección del espacio e inicia sesión con la cuenta del área.</p>}
        {view.puede ? spaceForm : <p className="muted small">La conecta el admin o un líder.</p>}
      </>
    );
  } else {
    body = (
      <div className="login-action">
        <p className="login-action__hint">
          «{c.espacio}»{c.correo ? `, con ${c.correo}` : ""}
          {view.modo === "api" ? ", por la Google Chat API" : ", con el navegador de este equipo"}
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
            <Button variant="secondary" icon="refresh" loading={busy === "probar"} onClick={() => void act("probar", async () => (setTested(await api.testAreaChat()), await load()))}>
              Probar
            </Button>
            {view.ventana && (
              <Button variant="ghost" icon="account" loading={busy === "entrar"} disabled={c.entrando} onClick={() => void act("entrar", async () => setView(await api.loginAreaChat()))}>
                Iniciar sesión
              </Button>
            )}
            {view.modo === "api" && c.problema && connect}
            <Button
              variant="ghost"
              icon="pencil"
              onClick={() => {
                setForm({ enlace: c.enlace, nombre: c.espacio });
                setSpaces(null);
                setEditing(true);
              }}
            >
              Cambiar espacio
            </Button>
            <Disconnect title="Desconectar la cuenta del área" message="Linky deja de leer el espacio y de escribir en él con esa cuenta, quita su permiso en Google y lo borra. Las automatizaciones que responden en Google Chat se detienen hasta conectarla otra vez." done="Cuenta del área desconectada." run={api.removeAreaChat} onDone={() => void load()} />
          </div>
        )}
        {!view.puede && <p className="muted small">Tus automatizaciones pueden usarla para lo tuyo: recibir lo que te responden o te mencionan en el espacio y contestar en el hilo.</p>}
      </div>
    );
  }

  return (
    <section className="sheets area-chat" aria-label="Cuenta del área para Google Chat">
      <h4>Cuenta del área para Google Chat</h4>
      {body}
    </section>
  );
}
