/**
 * Recordatorios del registro diario: franja al entrar al chat con el día pendiente y un botón que abre el chat de
 * Linky con el pedido ya escrito, y el panel donde cada persona los activa o apaga y elige la hora.
 * El servidor revisa con los conectores de la persona; aquí solo se leen y se piden revisiones (solo lectura).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReminderItem, ReminderView } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Overlay, Switch, useToast } from "../../ui/primitives";

const REFRESH_MS = 5 * 60_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SOURCE = { ripor: "Ripor", azure: "Azure" } as const;

export type RemindersState = ReturnType<typeof useReminders>;

export function useReminders() {
  const [view, setView] = useState<ReminderView | null>(null);
  const [checking, setChecking] = useState(false);
  const toast = useToast();

  const refresh = useCallback(async () => {
    try {
      setView(await api.reminders());
    } catch {
      /* sin conexión: se conserva lo último que se vio */
    }
  }, []);

  // Al entrar, al volver a la pestaña y cada pocos minutos (el servidor revisa por su cuenta a la hora elegida).
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      setView(await api.checkReminders());
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setChecking(false);
    }
  }, [toast]);

  const save = useCallback(
    async (patch: { enabled?: boolean; hour?: string }) => {
      try {
        setView(await api.setReminderSettings(patch));
      } catch (e) {
        toast("error", (e as Error).message);
        await refresh();
      }
    },
    [refresh, toast],
  );

  return { view, checking, refresh, check, save, count: view?.enabled ? view.reminders.length : 0 };
}

function Sources({ item }: { item: ReminderItem }) {
  return (
    <span className="reminder__tags">
      {item.reasons.map((r) => (
        <span key={r} className="tag tag--warn">
          {SOURCE[r]}
        </span>
      ))}
    </span>
  );
}

const SHOWN = 3;

/** Franja sobre el chat: solo aparece si hay días pendientes y desaparece sola cuando el día queda completo. */
export function ReminderBanner({ state, onRegister, onOpenSettings }: { state: RemindersState; onRegister: (prompt: string) => void; onOpenSettings: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const { view } = state;
  if (!view?.enabled || !view.reminders.length) return null;
  const items = expanded ? view.reminders : view.reminders.slice(0, SHOWN);
  const rest = view.reminders.length - items.length;
  const n = view.reminders.length;
  return (
    <section className="reminder" role="status" aria-label="Recordatorio del registro diario">
      <span className="reminder__icon">
        <Icon name="bell" size={18} />
      </span>
      <div className="reminder__body">
        <p className="reminder__title">{n === 1 ? `Te falta registrar el ${view.reminders[0].label}` : `Te faltan ${n} días por registrar este mes`}</p>
        <ul className="reminder__days">
          {items.map((r) => (
            <li key={r.id}>
              <span className="reminder__day">{r.label}</span>
              <Sources item={r} />
              <Button size="sm" variant="primary" icon="arrowRight" onClick={() => onRegister(r.prompt)}>
                Registrar con Linky
              </Button>
            </li>
          ))}
        </ul>
        {rest > 0 && (
          <button type="button" className="reminder__more" onClick={() => setExpanded(true)}>
            Ver {rest} más
          </button>
        )}
      </div>
      <div className="reminder__actions">
        <IconButton icon="refresh" size="sm" label="Revisar de nuevo" side="bottom" onClick={() => void state.check()} disabled={state.checking} />
        <IconButton icon="sliders" size="sm" label="Configurar recordatorios" side="bottom" onClick={onOpenSettings} />
      </div>
    </section>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Configuración de la persona: activar o apagar, hora del aviso y los días pendientes. */
export function ReminderPanel({ open, onClose, state, onRegister }: { open: boolean; onClose: () => void; state: RemindersState; onRegister: (prompt: string) => void }) {
  const { view } = state;
  const [hour, setHour] = useState(view?.hour ?? "18:00");
  const seen = useRef(view?.hour);
  // Si el servidor trae otra hora (otra pestaña, otro equipo), se actualiza el campo.
  useEffect(() => {
    if (view && view.hour !== seen.current) {
      seen.current = view.hour;
      setHour(view.hour);
    }
  }, [view]);
  useEffect(() => {
    if (open) void state.refresh();
  }, [open]);

  const changeHour = (v: string) => {
    setHour(v);
    if (HHMM.test(v) && v !== view?.hour) void state.save({ hour: v });
  };

  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Recordatorios">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Recordatorios</h2>
            <p className="sheet__sub">
              <Icon name="bell" size={13} /> Linky te avisa aquí cuando te falta registrar un día laborable en Ripor o Azure.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="sheet__body">
          {!view ? null : (
            <>
              <section className="reminder-settings">
                <Switch checked={view.enabled} onChange={(enabled) => void state.save({ enabled })} label="Avisarme si me falta registrar mi día" />
                <label className="reminder-settings__hour">
                  <span className="field__label">Hora del aviso</span>
                  <input className="input" type="time" value={hour} disabled={!view.enabled} onChange={(e) => changeHour(e.target.value)} aria-label="Hora del aviso" />
                </label>
                <p className="field__hint">
                  Se revisa a esta hora (hora de Colombia) los días laborables, con tus conexiones de Ripor y Azure. Los sábados, domingos y festivos no se exigen. Solo se lee: nada se registra sin que lo apruebes.
                </p>
              </section>
              {view.enabled && (
                <section className="reminder-list">
                  <header className="reminder-list__head">
                    <h3>Días pendientes</h3>
                    <Button size="sm" icon="refresh" loading={state.checking} onClick={() => void state.check()}>
                      Revisar ahora
                    </Button>
                  </header>
                  {view.reminders.length ? (
                    <ul className="reminder__days">
                      {view.reminders.map((r) => (
                        <li key={r.id}>
                          <span className="reminder__day">{r.label}</span>
                          <Sources item={r} />
                          <Button
                            size="sm"
                            variant="primary"
                            icon="arrowRight"
                            onClick={() => {
                              onClose();
                              onRegister(r.prompt);
                            }}
                          >
                            Registrar con Linky
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted small">{view.summary}</p>
                  )}
                  {view.checkedAt && <p className="muted small">Última revisión: {when(view.checkedAt)}</p>}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </Overlay>
  );
}
