/**
 * Recordatorios del registro diario: franja al entrar al chat con el día pendiente y un botón que abre el chat de
 * Linky con el pedido ya escrito, y su parte en el panel de avisos: activarlos o apagarlos y elegir la hora.
 * El servidor revisa con los conectores de la persona; aquí solo se leen y se piden revisiones (solo lectura).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReminderItem, ReminderView } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { useLatest } from "../../state/useLatest";
import { useLive } from "../../state/useLive";
import { Button, IconButton, Switch, useToast } from "../../ui/primitives";

const REFRESH_MS = 5 * 60_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SOURCE = { ripor: "Ripor", azure: "Azure" } as const;

export type RemindersState = ReturnType<typeof useReminders>;

export function useReminders() {
  const [view, setView] = useState<ReminderView | null>(null);
  const [checking, setChecking] = useState(false);
  const toast = useToast();
  const latest = useLatest();

  const refresh = useCallback(async () => {
    try {
      await latest(api.reminders(), setView);
    } catch {
      /* sin conexión: se conserva lo último que se vio */
    }
  }, [latest]);

  useLive((e) => {
    if (e.tipo === "reconectado" || (e.tipo === "cambio" && e.de === "recordatorios")) void refresh();
  });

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
      await latest(api.checkReminders(), setView);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setChecking(false);
    }
  }, [latest, toast]);

  const save = useCallback(
    async (patch: { enabled?: boolean; hour?: string }) => {
      try {
        await latest(api.setReminderSettings(patch), setView);
      } catch (e) {
        toast("error", (e as Error).message);
        await refresh();
      }
    },
    [latest, refresh, toast],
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

const HIDE_KEY = "linky.recordatorios.oculto";
/** El día de hoy en el equipo de la persona (AAAA-MM-DD). */
const localDay = () => new Date().toLocaleDateString("en-CA");
/** Qué días y de qué fuente: si cambia, lo que se ocultó ya no es lo mismo y la franja vuelve. */
const keyOf = (items: ReminderItem[]) => items.map((r) => `${r.day}:${r.reasons.join("+")}`).join(",");

function hiddenKey(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(HIDE_KEY) ?? "null") as { day?: string; key?: string } | null;
    return v?.day === localDay() ? (v.key ?? null) : null;
  } catch {
    return null;
  }
}

/** Las fuentes de todos los días juntas ("Azure", "Ripor y Azure"), en el orden de siempre. */
function allSources(items: ReminderItem[]): string {
  const set = new Set(items.flatMap((r) => r.reasons));
  return (["ripor", "azure"] as const).filter((s) => set.has(s)).map((s) => SOURCE[s]).join(" y ");
}

/**
 * Franja sobre el chat: una sola línea discreta («2 días por registrar · Azure») que no empuja la conversación. Al pulsarla
 * se abre encima, con cada día y su botón. Se oculta por hoy y vuelve si cambian los días pendientes; desaparece sola
 * cuando el día queda completo.
 */
export function ReminderBanner({ state, onRegister, onOpenSettings }: { state: RemindersState; onRegister: (prompt: string) => void; onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState<string | null>(hiddenKey);
  const root = useRef<HTMLElement>(null);
  const { view } = state;
  const shown = Boolean(view?.enabled && view.reminders.length);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  if (!view || !shown) return null;
  const key = keyOf(view.reminders);
  if (hidden === key) return null;
  const n = view.reminders.length;
  const hide = () => {
    try {
      localStorage.setItem(HIDE_KEY, JSON.stringify({ day: localDay(), key }));
    } catch {
      /* sin almacenamiento: se oculta solo mientras la página siga abierta */
    }
    setOpen(false);
    setHidden(key);
  };
  const title = n === 1 ? `Falta registrar el ${view.reminders[0].label}` : `${n} días por registrar`;
  return (
    <section ref={root} className={`reminder ${open ? "is-open" : ""}`} role="status" aria-label="Recordatorio del registro diario">
      <div className="reminder__bar">
        <span className="reminder__icon">
          <Icon name="bell" size={14} />
        </span>
        <button type="button" className="reminder__summary" aria-expanded={open} aria-label={`Ver los días por registrar: ${title}`} onClick={() => setOpen((v) => !v)}>
          <span className="reminder__title">{title}</span>
          <span className="reminder__where">{allSources(view.reminders)}</span>
          <span className="reminder__chev">
            <Icon name="chevronDown" size={14} />
          </span>
        </button>
        <IconButton icon="x" size="sm" label="Ocultar por hoy" side="bottom" onClick={hide} />
      </div>
      {open && (
        <div className="reminder__pop">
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
                    setOpen(false);
                    onRegister(r.prompt);
                  }}
                >
                  Registrar con Linky
                </Button>
              </li>
            ))}
          </ul>
          <div className="reminder__foot">
            <span className="reminder__checked">{view.checkedAt ? `Revisado ${when(view.checkedAt)}` : ""}</span>
            <Button size="sm" variant="ghost" icon="refresh" loading={state.checking} onClick={() => void state.check()}>
              Revisar de nuevo
            </Button>
            <Button size="sm" variant="ghost" icon="sliders" onClick={() => (setOpen(false), onOpenSettings())}>
              Configurar
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** La hora elegida dicha con a. m. o p. m., para que no se confunda la mañana con la noche. */
export function nextText(hour: string, timeZone: string, now = new Date()): string {
  const [h, m] = hour.split(":").map(Number);
  const words = `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return clock < hour ? `Hoy te avisa a las ${words} si falta algo.` : `Te avisa a las ${words}; la de hoy ya pasó.`;
}

/** Configuración de la persona: activar o apagar, hora del aviso y los días pendientes. */
export function ReminderSettings({ state, onRegister }: { state: RemindersState; onRegister: (prompt: string) => void }) {
  const { view } = state;
  const [hour, setHour] = useState(view?.hour ?? "18:00");
  const seen = useRef(view?.hour);
  const saving = useRef<number | undefined>(undefined);
  // Si el servidor trae otra hora (otra pestaña, otro equipo), se actualiza el campo.
  useEffect(() => {
    if (view && view.hour !== seen.current) {
      seen.current = view.hour;
      setHour(view.hour);
    }
  }, [view]);
  if (!view) return null;

  const changeHour = (v: string) => {
    setHour(v);
    // Se guarda al terminar de escribir: a medias, «8:4…» no es una hora que la persona haya elegido.
    window.clearTimeout(saving.current);
    if (HHMM.test(v) && v !== view.hour) saving.current = window.setTimeout(() => void state.save({ hour: v }), 900);
  };

  return (
    <>
      <section className="reminder-settings" aria-label="Registro diario">
        <h3 className="work-h3">Registro diario</h3>
        <Switch checked={view.enabled} onChange={(enabled) => void state.save({ enabled })} label="Avisarme si me falta registrar mi día" />
        <label className="reminder-settings__hour">
          <span className="field__label">Hora del aviso</span>
          <input className="input" type="time" value={hour} disabled={!view.enabled} onChange={(e) => changeHour(e.target.value)} aria-label="Hora del aviso" />
        </label>
        <p className="field__hint">
          {view.enabled && HHMM.test(hour) && <strong>{nextText(hour, view.timezone)} </strong>}
          Los días laborables, a esta hora (hora de Colombia), Linky revisa Ripor y Azure y te avisa si falta algo. Sábados, domingos y festivos no se exigen. Solo se lee: nada se registra sin que lo apruebes.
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
                  <Button size="sm" variant="primary" icon="arrowRight" onClick={() => onRegister(r.prompt)}>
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
  );
}
