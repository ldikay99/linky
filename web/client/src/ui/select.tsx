/**
 * Lista desplegable de Linky: la misma en toda la app. El botón abre un panel en un portal, con buscador si hay muchas
 * opciones, teclado completo (flechas, Inicio, Fin, Enter, Escape, escribir para buscar) y una o varias selecciones.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { place } from "./floating";
import { Icon, type IconName } from "./icons";

export type Option<T extends string = string> = {
  value: T;
  label: string;
  /** Segunda línea. */
  detail?: string;
  /** Punto de color: sufijo de la clase opt__dot--… */
  dot?: string;
  /** Nombre del que salen las iniciales (vacío: nadie). */
  avatar?: string;
  icon?: IconName;
  /** Título bajo el que se agrupa (las opciones del mismo grupo van seguidas). */
  group?: string;
  disabled?: boolean;
};

type Base<T extends string> = {
  options: Array<Option<T>>;
  id?: string;
  /** Nombre para lectores de pantalla cuando no hay una etiqueta visible. */
  label?: string;
  placeholder?: string;
  /** Por defecto, con más de ocho opciones. */
  search?: boolean;
  disabled?: boolean;
  /** field: como un campo de formulario; chip: compacta, dentro de una fila o barra. */
  look?: "field" | "chip";
  className?: string;
  /** Contenido propio del botón. */
  trigger?: ReactNode;
  align?: "start" | "end";
  /** Opción hecha con lo que la persona escribió en el buscador (p. ej. un correo que no está en la lista). */
  custom?: (text: string) => Option | null;
};
export type DropdownProps<T extends string> = Base<T> & ({ multiple?: false; value: T; onChange: (v: T) => void } | { multiple: true; value: T[]; onChange: (v: T[]) => void });

const SEARCH_FROM = 9;
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const initialsOf = (name: string) =>
  name
    .split(/[\s.@]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0].toUpperCase())
    .join("");
const toneOf = (name: string) => [...plain(name)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 6;

export function Avatar({ name, me, size = "md" }: { name: string; me?: boolean; size?: "sm" | "md" }) {
  return (
    <span className={`avatar avatar--${size} ${me ? "is-me" : name ? `avatar--t${toneOf(name)}` : "is-empty"}`} aria-hidden="true">
      {name ? initialsOf(name) : <Icon name="account" size={size === "sm" ? 11 : 13} />}
    </span>
  );
}

function Mark({ o, size }: { o: Option; size: "sm" | "md" }) {
  if (o.dot) return <span className={`opt__dot opt__dot--${o.dot}`} aria-hidden="true" />;
  if (o.avatar !== undefined) return <Avatar name={o.avatar} me={o.label === "Yo"} size={size} />;
  return o.icon ? <Icon name={o.icon} size={15} /> : null;
}

export function Dropdown<T extends string>(props: DropdownProps<T>) {
  const { options, id, label, placeholder = "Elegir", disabled, look = "field", className = "", trigger, align = "start", custom } = props;
  const withSearch = props.search ?? (options.length >= SEARCH_FROM || Boolean(custom));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ x: number; y: number; min: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useId();

  const chosen = new Set<string>(props.multiple ? props.value : [props.value]);
  const shown = useMemo((): Option[] => {
    const q = plain(query.trim());
    const hits: Option[] = q ? options.filter((o) => plain(`${o.label} ${o.detail ?? ""}`).includes(q)) : options;
    const extra = q && custom ? custom(query.trim()) : null;
    return extra && !hits.some((o) => o.value === extra.value) ? [...hits, extra] : hits;
  }, [options, query, custom]);

  const close = useCallback((back = true) => {
    setOpen(false);
    setQuery("");
    setPos(null);
    if (back) button.current?.focus();
  }, []);

  const show = () => {
    const first = options.findIndex((o) => chosen.has(o.value));
    setActive(first >= 0 ? first : Math.max(0, options.findIndex((o) => !o.disabled)));
    setOpen(true);
  };

  const pick = (o: Option | undefined) => {
    if (!o || o.disabled) return;
    const value = o.value as T;
    if (props.multiple) return props.onChange(chosen.has(value) ? props.value.filter((v) => v !== value) : [...props.value, value]);
    close();
    if (value !== props.value) props.onChange(value);
  };

  const locate = useCallback(() => {
    if (!button.current || !panel.current) return;
    const a = button.current.getBoundingClientRect();
    const p = place(a, Math.max(panel.current.offsetWidth, a.width), panel.current.offsetHeight, "bottom", 6, align);
    setPos({ x: p.x, y: p.y, min: a.width });
  }, [align]);
  useLayoutEffect(() => {
    if (open) locate();
  }, [open, locate, shown.length]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    const onScroll = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) locate();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", locate);
    // En pantallas táctiles el buscador no abre el teclado hasta que la persona lo toca.
    const frame = requestAnimationFrame(() => (withSearch && !window.matchMedia("(hover: none)").matches ? input.current : list.current)?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", locate);
    };
  }, [open, close, locate, withSearch]);

  const placed = pos !== null;
  useEffect(() => {
    if (open) list.current?.querySelector(".opt.is-active")?.scrollIntoView({ block: "nearest" });
  }, [open, active, placed]);

  const move = (from: number, step: number) => {
    for (let i = from; i >= 0 && i < shown.length; i += step) if (!shown[i].disabled) return setActive(i);
  };

  const onKey = (e: KeyboardEvent) => {
    const inInput = e.target === input.current;
    const act: Record<string, (() => void) | undefined> = {
      ArrowDown: () => move(active + 1, 1),
      ArrowUp: () => move(active - 1, -1),
      Enter: () => pick(shown[active]),
      Escape: () => close(),
      Tab: () => close(),
      ...(inInput ? {} : { Home: () => move(0, 1), End: () => move(shown.length - 1, -1), " ": () => pick(shown[active]) }),
    };
    if (act[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      return act[e.key]!();
    }
    if (inInput || e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = typed.current;
    t.text = e.timeStamp - t.at < 700 ? t.text + plain(e.key) : plain(e.key);
    t.at = e.timeStamp;
    const hit = shown.findIndex((o) => !o.disabled && plain(o.label).startsWith(t.text));
    if (hit >= 0) setActive(hit);
  };

  const picked = options.filter((o) => chosen.has(o.value));
  const many = props.multiple && picked.length > 1;
  const one: Option | null = picked[0] ?? (!props.multiple && props.value && custom ? custom(props.value) : null);
  const text = many ? `${picked.length} elegidos` : one?.label;
  const optionId = (i: number) => `${listId}-${i}`;
  const current = shown[active] ? optionId(active) : undefined;

  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={label}
        disabled={disabled}
        className={`dd dd--${look} ${open ? "is-open" : ""} ${text ? "" : "is-empty"} ${className}`}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          // Recién abierta, las teclas aún llegan al botón: se atienden igual.
          if (open) return onKey(e);
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          show();
        }}
      >
        {trigger ?? (
          <>
            {one && !many && <Mark o={one} size="sm" />}
            <span className="dd__text">{text ?? placeholder}</span>
          </>
        )}
        <Icon name="chevronDown" size={look === "chip" ? 13 : 16} className="dd__chevron" />
      </button>
      {open &&
        createPortal(
          <div ref={panel} className={`listbox ${pos ? "is-visible" : ""}`} style={pos ? { transform: `translate(${pos.x}px, ${pos.y}px)`, minWidth: pos.min } : undefined} onKeyDown={onKey}>
            {withSearch && (
              <label className="listbox__search">
                <Icon name="search" size={14} />
                <input
                  ref={input}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActive(0);
                  }}
                  placeholder={custom ? "Buscar o escribir un correo" : "Buscar"}
                  aria-label="Buscar en la lista"
                  aria-controls={listId}
                  aria-activedescendant={current}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            )}
            <div ref={list} id={listId} role="listbox" aria-label={label ?? "Opciones"} aria-multiselectable={props.multiple || undefined} aria-activedescendant={current} tabIndex={-1} className="listbox__items">
              {shown.map((o, i) => (
                <div key={o.value} role="presentation">
                  {o.group && o.group !== shown[i - 1]?.group && <p className="listbox__group">{o.group}</p>}
                  <div
                    id={optionId(i)}
                    role="option"
                    aria-selected={chosen.has(o.value)}
                    aria-disabled={o.disabled || undefined}
                    className={`opt ${i === active ? "is-active" : ""}`}
                    onPointerMove={() => i !== active && !o.disabled && setActive(i)}
                    onClick={() => pick(o)}
                  >
                    {props.multiple && <span className={`opt__box ${chosen.has(o.value) ? "is-on" : ""}`}>{chosen.has(o.value) && <Icon name="check" size={12} strokeWidth={2.4} />}</span>}
                    <Mark o={o} size="md" />
                    <span className="opt__text">
                      {o.label}
                      {o.detail && <span className="opt__detail">{o.detail}</span>}
                    </span>
                    {!props.multiple && chosen.has(o.value) && <Icon name="check" size={15} />}
                  </div>
                </div>
              ))}
              {!shown.length && <p className="listbox__none">Nada coincide.</p>}
            </div>
            {props.multiple && props.value.length > 0 && (
              <button type="button" className="listbox__clear" onClick={() => props.onChange([])}>
                Quitar todos
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
