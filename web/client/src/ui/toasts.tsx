/**
 * Avisos flotantes: una sola pila abajo a la derecha para los avisos cortos («Guardada.», un error) y los que llegan
 * (un mensaje, lo que hizo una automatización). Nunca a media pantalla ni sobre el cuadro de escribir: si este ocupa la
 * esquina, la pila queda justo encima. Se ven tres a la vez (dos en el teléfono) y el resto se agrupa en «+N avisos».
 * El mismo aviso otra vez renueva el que está en pantalla en vez de apilarse. Cada uno se cierra con su X (o Esc el
 * último), se va solo (éxito 4 s, error 8 s) salvo los que piden una decisión, y el tiempo se detiene con el mouse encima.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";

export type ToastTone = "info" | "ok" | "error";
export type ToastOptions = {
  /** El mismo `key` es el mismo aviso: se renueva en su lugar. Por defecto, el texto. */
  key?: string;
  title?: string;
  icon?: IconName;
  /** Se queda hasta que la persona lo atienda o lo cierre (decisiones, recordatorios). */
  sticky?: boolean;
  /** Aviso que llegó (mensaje, automatización): se abre con un clic en su texto. */
  onOpen?: () => void;
  /** Botones bajo el texto (p. ej. Permitir / No permitir). */
  actions?: ReactNode;
};
type Item = ToastOptions & { key: string; tone: ToastTone; text: string; ms: number; times: number; pinned: boolean };
type Show = (tone: ToastTone, text: string, options?: ToastOptions) => string;
type Toaster = { show: Show; dismiss: (key: string) => void; setMore: (open: (() => void) | null) => void };

const LIFE: Record<ToastTone, number> = { ok: 4_000, info: 5_000, error: 8_000 };
/** Lo que llega de afuera (un mensaje, una automatización) se lee con más calma. */
const NOTICE_MS = 8_000;
const KEEP = 30;
/** Lo que la pila no tapa: el cuadro de escribir del chat y el de Mensajes. */
const AVOID = ".composer, .talk__write";
const GAP = 8;

const ShowCtx = createContext<Show>(() => "");
const ToasterCtx = createContext<Toaster>({ show: () => "", dismiss: () => undefined, setMore: () => undefined });
/** `toast(tono, texto)`: el aviso corto de siempre. */
export const useToast = () => useContext(ShowCtx);
export const useToaster = () => useContext(ToasterCtx);

const phoneQuery = () => window.matchMedia("(max-width: 40em)");

function usePhone() {
  const [phone, setPhone] = useState(() => phoneQuery().matches);
  useEffect(() => {
    const q = phoneQuery();
    const on = () => setPhone(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return phone;
}

/** Algo más en pantalla ya atiende Esc (un panel, un menú, el inspector del editor o un campo con texto). */
function escTaken(e: KeyboardEvent): boolean {
  if (document.querySelector('[aria-modal="true"], .menu.is-visible, .listbox.is-visible, .flow-inspector')) return true;
  const t = e.target as HTMLElement | null;
  return Boolean(t && (t.isContentEditable || ((t.tagName === "INPUT" || t.tagName === "TEXTAREA") && (t as HTMLInputElement).value)));
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const [paused, setPaused] = useState(false);
  const [lift, setLift] = useState<number | null>(null);
  const phone = usePhone();
  const more = useRef<(() => void) | null>(null);
  const [canMore, setCanMore] = useState(false);
  const stack = useRef<HTMLElement>(null);
  /** Cuándo se va cada uno (`due`) y cuánto le quedaba al pausar (`left`). */
  const clock = useRef(new Map<string, { due: number; left: number }>());
  const pausedRef = useRef(false);

  const show = useCallback<Show>((tone, text, o = {}) => {
    const key = o.key ?? text;
    const ms = o.sticky ? 0 : o.onOpen || o.actions ? NOTICE_MS : LIFE[tone];
    clock.current.set(key, { due: Date.now() + ms, left: ms });
    setItems((list) => {
      const before = list.find((x) => x.key === key);
      const next = [...list.filter((x) => x.key !== key), { ...o, key, tone, text, ms, times: (before?.times ?? 0) + 1, pinned: before?.pinned ?? false }];
      // Un tope por si algo insiste: se van primero los más viejos que no esperan nada.
      while (next.length > KEEP) next.splice(Math.max(0, next.findIndex((x) => x.ms > 0)), 1);
      return next;
    });
    return key;
  }, []);

  const dismiss = useCallback((key: string) => {
    clock.current.delete(key);
    setItems((list) => (list.some((x) => x.key === key) ? list.filter((x) => x.key !== key) : list));
  }, []);

  const setMore = useCallback((open: (() => void) | null) => {
    more.current = open;
    setCanMore(Boolean(open));
  }, []);

  // Pausa: lo que le quedaba a cada uno se guarda y se retoma al salir.
  useEffect(() => {
    pausedRef.current = paused;
    const now = Date.now();
    for (const c of clock.current.values()) {
      if (paused) c.left = Math.max(0, c.due - now);
      else c.due = now + c.left;
    }
  }, [paused]);

  // Se van solos los que vencen, de a uno, con el reloj del más próximo.
  useEffect(() => {
    if (paused) return;
    const timed = items.filter((x) => x.ms > 0 && !x.pinned);
    if (!timed.length) return;
    const next = Math.min(...timed.map((x) => clock.current.get(x.key)?.due ?? 0));
    const t = window.setTimeout(() => {
      const now = Date.now() + 20;
      setItems((list) =>
        list.filter((x) => {
          const stays = x.ms === 0 || x.pinned || (clock.current.get(x.key)?.due ?? 0) > now;
          if (!stays) clock.current.delete(x.key);
          return stays;
        }),
      );
    }, Math.max(0, next - Date.now()));
    return () => window.clearTimeout(t);
  }, [items, paused]);

  // Sin avisos, nada que pausar (el mouse pudo salir mientras el último se iba).
  useEffect(() => {
    if (!items.length) setPaused(false);
  }, [items.length]);

  // Esc cierra el último, si nada más en pantalla lo estaba usando.
  useEffect(() => {
    if (!items.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const inside = Boolean(stack.current?.contains(document.activeElement));
      if (!inside && escTaken(e)) return;
      // Después de los demás: si alguno ya la usó (p. ej. cancelar el dictado), no se cierra nada.
      window.setTimeout(() => {
        if (e.defaultPrevented && !inside) return;
        setItems((list) => {
          const last = list[list.length - 1];
          if (last) clock.current.delete(last.key);
          return list.slice(0, -1);
        });
      }, 0);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length]);

  // Encima del cuadro de escribir si este ocupa la esquina; si no, en la esquina.
  useLayoutEffect(() => {
    if (!items.length) return;
    const box = stack.current;
    if (!box) return;
    const measure = () => {
      const b = box.getBoundingClientRect();
      const scope: ParentNode = document.querySelector(".overlay.is-open") ?? document;
      let need = 0;
      for (const el of scope.querySelectorAll<HTMLElement>(AVOID)) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || r.top >= window.innerHeight || r.right <= b.left || r.left >= b.right) continue;
        need = Math.max(need, window.innerHeight - r.top + GAP);
      }
      setLift(need || null);
    };
    measure();
    const watch = new ResizeObserver(measure);
    for (const el of document.querySelectorAll<HTMLElement>(AVOID)) watch.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [items.length]);

  const pin = useCallback((key: string) => setItems((list) => list.map((x) => (x.key === key ? { ...x, pinned: true } : x))), []);
  const toaster = useMemo(() => ({ show, dismiss, setMore }), [show, dismiss, setMore]);
  const max = phone ? 2 : 3;
  const shown = items.slice(-max);
  const hidden = items.length - shown.length;

  return (
    <ToasterCtx.Provider value={toaster}>
      <ShowCtx.Provider value={show}>
        {children}
        {createPortal(
          <section
            ref={stack}
            className="toasts"
            aria-label="Avisos recientes"
            style={lift ? { bottom: `${lift}px` } : undefined}
            onMouseEnter={() => setPaused(true)}
            onMouseLeave={() => setPaused(false)}
            onFocus={() => setPaused(true)}
            onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(":hover") && setPaused(false)}
          >
            {hidden > 0 &&
              (canMore ? (
                <button type="button" className="toasts__more" onClick={() => more.current?.()}>
                  +{hidden} {hidden === 1 ? "aviso" : "avisos"}
                </button>
              ) : (
                <span className="toasts__more">
                  +{hidden} {hidden === 1 ? "aviso" : "avisos"}
                </span>
              ))}
            <ol className="toasts__list" aria-live="polite">
              {shown.map((it) => (
                <ToastView key={it.key} item={it} onClose={() => dismiss(it.key)} onPin={() => pin(it.key)} />
              ))}
            </ol>
          </section>,
          document.body,
        )}
      </ShowCtx.Provider>
    </ToasterCtx.Provider>
  );
}

const ICON: Record<ToastTone, IconName> = { error: "alert", ok: "check", info: "info" };

function ToastView({ item, onClose, onPin }: { item: Item; onClose: () => void; onPin: () => void }) {
  const text = useRef<HTMLSpanElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  // «ver más» solo si el texto no cabe en sus dos líneas.
  useLayoutEffect(() => {
    const el = text.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [item.text, item.title, open]);
  const notice = Boolean(item.onOpen || item.actions);
  const body = (
    <>
      <span className="toast__icon">
        <Icon name={item.icon ?? ICON[item.tone]} size={notice ? 16 : 15} />
      </span>
      <span className="toast__text">
        {item.title && <strong>{item.title}</strong>}
        <span ref={text} className={open ? "is-open" : undefined}>
          {item.text}
        </span>
      </span>
    </>
  );
  return (
    <li className={notice ? `notice-card toast-card toast-card--${item.tone}` : `toast toast-card toast--${item.tone}`} role={item.tone === "error" ? "alert" : "status"}>
      <div className="toast__row">
        {item.onOpen ? (
          <button type="button" className="toast__main notice-card__open" onClick={item.onOpen}>
            {body}
          </button>
        ) : (
          <div className="toast__main">{body}</div>
        )}
        {item.times > 1 && (
          <span className="toast__times" aria-label={`${item.times} veces`}>
            ×{item.times}
          </span>
        )}
        <button type="button" className="toast__close" aria-label="Cerrar aviso" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {long && (
        <button
          type="button"
          className="toast__expand"
          aria-expanded={open}
          onClick={() => {
            setOpen((o) => !o);
            onPin();
          }}
        >
          {open ? "ver menos" : "ver más"}
        </button>
      )}
      {item.actions && <div className="toast__actions">{item.actions}</div>}
    </li>
  );
}
