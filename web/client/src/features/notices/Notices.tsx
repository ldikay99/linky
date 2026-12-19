/**
 * Avisos: la tarjeta que aparece al llegar uno, la franja que ofrece activarlos en el navegador y el panel con los
 * recientes y la configuración (navegador, sonido y registro diario).
 */
import { useEffect, useRef, useState } from "react";
import type { Notice, NoticeKind } from "../../../../shared/work";
import { EmptyState } from "../../ui/brand";
import { Icon, type IconName } from "../../ui/icons";
import { Button, IconButton, Overlay, Switch, useToast, useToaster } from "../../ui/primitives";
import { ReminderSettings, type RemindersState } from "../reminders/Reminders";
import { noticeKey, saying, type Notices } from "./useNotices";

const ICON: Record<NoticeKind, IconName> = { mensaje: "chat", solicitud: "inbox", recordatorio: "bell", automatizacion: "bolt", cuenta: "shield" };

export function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60_000);
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const d = new Date(ms);
  const hour = d.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (ms >= today.getTime()) return hour;
  if (ms >= today.getTime() - 86_400_000) return `ayer, ${hour}`;
  return `${d.toLocaleDateString("es-CO", { day: "numeric", month: "short" })}, ${hour}`;
}

/** Permitir o no, desde el aviso, lo que una automatización dejó esperando. */
function Decide({ n, notices }: { n: Notice; notices: Notices }) {
  const toast = useToast();
  const [busy, setBusy] = useState<"aplicar" | "descartar" | null>(null);
  if (!n.ejecucion || n.leido) return null;
  const go = async (d: "aplicar" | "descartar") => {
    setBusy(d);
    try {
      const r = await notices.decide(n, d);
      if (d === "descartar") toast("ok", "Listo: no se hizo.");
      else if (r.estado === "hecha") toast("ok", "Listo, quedó aplicado.");
      else if (r.estado === "espera") toast("ok", "Linky preparó otra vista previa: te espera en Automatizaciones.");
      else toast("error", r.detalle[0] ?? "No se pudo aplicar.");
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <span className="notice__decide">
      <Button size="sm" variant="ghost" disabled={busy !== null} loading={busy === "descartar"} onClick={() => void go("descartar")}>
        No permitir
      </Button>
      <Button size="sm" variant="primary" disabled={busy !== null} loading={busy === "aplicar"} onClick={() => void go("aplicar")}>
        Permitir
      </Button>
    </span>
  );
}

/**
 * Lo que llega mientras la persona está en Linky sale en la misma pila que los demás avisos (ui/toasts.tsx). Lo que
 * espera permiso y los recordatorios se quedan hasta que los atienda o los cierre; los leídos en otra parte se quitan.
 */
export function NoticeToasts({ notices }: { notices: Notices }) {
  const { show, dismiss } = useToaster();
  const { onArrive, openNotice, view } = notices;
  const latest = useRef(notices);
  latest.current = notices;
  useEffect(
    () =>
      onArrive((n) => {
        const [title, text] = saying(n);
        show("info", text, {
          key: noticeKey(n),
          title,
          icon: ICON[n.clase],
          // El de prueba (sin enlace) se va solo como los demás.
          sticky: (n.clase === "recordatorio" && n.enlace !== null) || Boolean(n.ejecucion),
          onOpen: () => openNotice(n),
          actions: n.ejecucion ? <Decide n={n} notices={latest.current} /> : undefined,
        });
      }),
    [onArrive, openNotice, show],
  );
  useEffect(() => {
    for (const a of view?.avisos ?? []) if (a.leido) dismiss(noticeKey(a));
  }, [view, dismiss]);
  return null;
}

/** Franja que ofrece las notificaciones del navegador cuando ya hay algo que avisar. Se muestra hasta que decida. */
export function NotifyOffer({ notices, why }: { notices: Notices; why: string }) {
  if (notices.allowed !== "default" || notices.prefs.offered) return null;
  return (
    <div className="notify-offer">
      <Icon name="bell" size={17} />
      <p>{why}</p>
      <Button size="sm" variant="primary" onClick={() => void notices.enable()}>
        Activar avisos
      </Button>
      <Button size="sm" variant="ghost" onClick={() => notices.change({ offered: true })}>
        Ahora no
      </Button>
    </div>
  );
}

function BrowserSettings({ notices }: { notices: Notices }) {
  const { allowed, prefs, change, enable, test, recheck } = notices;
  const [busy, setBusy] = useState(false);
  return (
    <section className="reminder-settings" aria-label="Cómo te avisa Linky">
      <h3 className="work-h3">Cómo te avisa Linky</h3>
      {allowed === "default" && (
        <div className="notify-ask">
          <p className="field__hint">Con las notificaciones activas, el aviso te llega aunque estés en otra ventana. Linky tiene que estar abierta en una pestaña. El navegador te va a pedir permiso.</p>
          <Button size="sm" variant="primary" icon="bell" onClick={() => void enable()}>
            Activar notificaciones
          </Button>
        </div>
      )}
      {allowed === "denied" && (
        <div className="notify-ask">
          <p className="field__hint">
            El navegador tiene bloqueadas las notificaciones de Linky. Para activarlas: toca el ícono a la izquierda de la dirección, abre los permisos del sitio, pon Notificaciones en «Permitir» y recarga la página.
          </p>
          <Button size="sm" icon="refresh" onClick={recheck}>
            Ya las permití
          </Button>
        </div>
      )}
      {allowed === "unsupported" && <p className="field__hint">Este navegador no muestra notificaciones de Linky. Los avisos siguen llegando dentro de la página.</p>}
      {allowed === "granted" && <Switch checked={prefs.browser} onChange={(browser) => change({ browser })} label="Notificaciones del navegador" />}
      <Switch checked={prefs.sound} onChange={(sound) => change({ sound })} label="Sonido" />
      <div className="work-actions work-actions--start">
        <Button
          size="sm"
          icon="bell"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void test().finally(() => setBusy(false));
          }}
        >
          Probar aviso
        </Button>
      </div>
      <p className="field__hint">Si no ves la notificación, revisa que tu sistema no esté en modo «No molestar».</p>
    </section>
  );
}

function Row({ n, onOpen, notices }: { n: Notice; onOpen: () => void; notices: Notices }) {
  return (
    <li>
      <button type="button" className={`notice-row ${n.leido ? "" : "is-new"}`} onClick={onOpen}>
        <span className="notice__icon">
          <Icon name={ICON[n.clase]} size={16} />
        </span>
        <span className="notice__text">
          <strong>{saying(n)[0]}</strong>
          <span>{saying(n)[1]}</span>
        </span>
        <time dateTime={new Date(n.creado).toISOString()}>{ago(n.creado)}</time>
        {!n.leido && <span className="sr-only">Sin leer</span>}
      </button>
      <Decide n={n} notices={notices} />
    </li>
  );
}

const SHOWN = 8;

export function NoticesPanel({ open, onClose, notices, reminders, onRegister }: { open: boolean; onClose: () => void; notices: Notices; reminders: RemindersState; onRegister: (prompt: string) => void }) {
  const { view, refresh, read, openNotice, unread, recheck } = notices;
  const [all, setAll] = useState(false);
  const refreshReminders = reminders.refresh;
  useEffect(() => {
    if (!open) return;
    setAll(false);
    recheck();
    void refresh();
    void refreshReminders();
  }, [open, refresh, refreshReminders, recheck]);
  const list = view?.avisos ?? [];
  const shown = all ? list : list.slice(0, SHOWN);
  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Avisos">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Avisos</h2>
            <p className="sheet__sub">
              <Icon name="bell" size={13} /> Mensajes, recordatorios y lo que hicieron tus automatizaciones.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="sheet__body">
          <section className="notice-list" aria-label="Recientes">
            <header className="reminder-list__head">
              <h3>Recientes</h3>
              {unread > 0 && (
                <Button size="sm" variant="ghost" icon="check" onClick={() => void read()}>
                  Marcar todo como leído
                </Button>
              )}
            </header>
            {list.length ? (
              <ul>
                {shown.map((n) => (
                  <Row key={n.id} n={n} notices={notices} onOpen={() => (n.enlace ? (onClose(), openNotice(n)) : openNotice(n))} />
                ))}
              </ul>
            ) : (
              <EmptyState compact size={44} title="Sin avisos" text="Aquí quedan los que te lleguen, aunque no estés mirando." />
            )}
            {list.length > shown.length && (
              <button type="button" className="reminder__more" onClick={() => setAll(true)}>
                Ver {list.length - shown.length} más
              </button>
            )}
          </section>
          <BrowserSettings notices={notices} />
          <ReminderSettings
            state={reminders}
            onRegister={(p) => {
              onClose();
              onRegister(p);
            }}
          />
        </div>
      </div>
    </Overlay>
  );
}
