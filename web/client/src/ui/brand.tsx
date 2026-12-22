/**
 * Identidad de Linky.
 * - Isotipo: el trazo en "L" (la jornada que avanza) que remata en un anillo (el enlace que la registra).
 * - Logotipo: la palabra "Linky" con ajuste óptico propio.
 * - Imagotipo: isotipo + logotipo.
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function Isotype({ size = 32, animated = false, tile = true }: { size?: number; animated?: boolean; tile?: boolean }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={animated ? "iso iso--animated" : "iso"} role="img" aria-label="Linky">
      <defs>
        <linearGradient id={`t${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: "var(--brand-tile-1)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-tile-2)" }} />
        </linearGradient>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--brand-ink-1)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-ink-2)" }} />
        </linearGradient>
        <radialGradient id={`g${id}`} cx="0.3" cy="0.2" r="0.9">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.16" />
          <stop offset="0.6" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {tile && (
        <>
          <rect width="64" height="64" rx="17" fill={`url(#t${id})`} />
          <rect width="64" height="64" rx="17" fill={`url(#g${id})`} />
          <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="16.25" fill="none" stroke="#fff" strokeOpacity="0.09" strokeWidth="1.5" />
        </>
      )}
      <path className="iso__stem" d="M22 16v24a8 8 0 0 0 8 8h12" fill="none" stroke={tile ? `url(#s${id})` : "currentColor"} strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round" pathLength={1} />
      <circle className="iso__ring" cx="43" cy="21" r="6" fill="none" stroke={tile ? `url(#s${id})` : "currentColor"} strokeWidth="5" pathLength={1} />
    </svg>
  );
}

export type MascotMood = "idle" | "thinking";

/**
 * Linky, la mascota de LinkTIC, redibujada en la paleta oscura de la interfaz (grises; el pico claro es el acento).
 * Lleva su propio fondo, así se lee igual sobre cualquier superficie.
 * - `idle`: guiña cada pocos segundos y se inclina al pasar el puntero.
 * - `thinking`: mira hacia arriba y se balancea despacio (mientras el asistente prepara la respuesta).
 * Sin movimiento si la persona lo prefiere. `decorative` la oculta a los lectores de pantalla cuando un texto al lado
 * ya dice lo mismo (estados vacíos, avatar).
 */
export function Mascot({ size = 96, label = "Linky, la mascota de LinkTIC", mood = "idle", decorative = false }: { size?: number; label?: string; mood?: MascotMood; decorative?: boolean }) {
  const id = useId().replace(/:/g, "");
  const a11y = decorative ? { "aria-hidden": true, focusable: false } : { role: "img", "aria-label": label };
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" className={`mascot mascot--${mood}`} {...a11y}>
      <defs>
        <linearGradient id={`h${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--mascot-head-1)" }} />
          <stop offset="0.38" style={{ stopColor: "var(--mascot-head-2)" }} />
          <stop offset="1" style={{ stopColor: "var(--mascot-head-3)" }} />
        </linearGradient>
        <linearGradient id={`b${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: "var(--mascot-beak-1)" }} />
          <stop offset="1" style={{ stopColor: "var(--mascot-beak-2)" }} />
        </linearGradient>
        <radialGradient id={`s${id}`} cx="0.35" cy="0.18" r="0.7">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.14" />
          <stop offset="0.6" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <clipPath id={`c${id}`}>
          <circle cx="60" cy="60" r="56" />
        </clipPath>
      </defs>
      <circle cx="60" cy="60" r="56" style={{ fill: "var(--mascot-bg)" }} />
      <circle cx="60" cy="60" r="55.4" fill="none" stroke="#ffffff" strokeOpacity="0.07" strokeWidth="1.2" />
      <g clipPath={`url(#c${id})`}>
        <g className="mascot__bird">
          <g className="mascot__wing">
            <path d="M97 74 C110 84 116 102 112 122 L90 122 C93 104 93 88 97 74 Z" style={{ fill: "var(--mascot-crest-1)" }} />
            <path d="M97 74 C104 80 108 88 110 98 C104 92 99 90 95 90 Z" style={{ fill: "var(--mascot-crest-2)" }} />
          </g>
          <path d="M20 122 V64 C20 34 38 16 60 16 C82 16 100 34 100 64 V122 Z" fill={`url(#h${id})`} />
          <path d="M20 122 V64 C20 34 38 16 60 16 C82 16 100 34 100 64 V122 Z" fill={`url(#s${id})`} />
          <circle cx="39" cy="55" r="13" style={{ fill: "var(--mascot-eye)" }} />
          <circle cx="81" cy="55" r="13" style={{ fill: "var(--mascot-eye)" }} />
          <g className="mascot__pupil">
            <circle cx="39" cy="54" r="6.6" fill="#0b0b0d" />
            <circle cx="41.6" cy="51.6" r="2.1" fill="#ffffff" />
          </g>
          <g className="mascot__eye-open">
            <g className="mascot__pupil">
              <circle cx="81" cy="54" r="6.6" fill="#0b0b0d" />
              <circle cx="83.6" cy="51.6" r="2.1" fill="#ffffff" />
            </g>
          </g>
          <path className="mascot__eye-wink" d="M74.5 55.5 L87 51 M74.5 55.5 L87 59" stroke="#0b0b0d" strokeWidth="3.2" strokeLinecap="round" fill="none" />
          <path d="M48 46 L66 40 C71 46 73 56 70 66 L60 82 L50 66 C47 60 46 52 48 46 Z" fill={`url(#b${id})`} />
          <path d="M66 40 C71 46 73 56 70 66 L60 82 L61 54 Z" style={{ fill: "var(--mascot-fold)" }} />
          <path d="M50 66 L60 82 L55 70 Z" style={{ fill: "var(--mascot-shade)" }} />
        </g>
      </g>
    </svg>
  );
}

/**
 * Linky de cuerpo entero con las alas abiertas, para la entrada en vuelo. Mismos colores, ojos y pico que la mascota;
 * el cuerpo ocupa el centro del lienzo (200 x 150) para que al final coincida con el de la burbuja.
 */
function FlyingBird() {
  const id = useId().replace(/:/g, "");
  const wing = (
    <g className="flybird__wing">
      <path d="M64 70 C46 46 20 38 4 44 C14 50 20 56 24 62 C12 62 6 68 4 76 C16 72 28 74 36 80 C28 84 24 90 24 96 C38 88 52 86 64 88 Z" style={{ fill: "var(--mascot-wing)" }} />
      <path d="M64 70 C48 54 30 48 16 50 C28 54 40 62 50 72 Z" style={{ fill: "var(--mascot-crest-2)" }} />
    </g>
  );
  return (
    <svg viewBox="0 0 200 150" width="100%" height="100%" overflow="visible" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`fh${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--mascot-head-1)" }} />
          <stop offset="0.38" style={{ stopColor: "var(--mascot-head-2)" }} />
          <stop offset="1" style={{ stopColor: "var(--mascot-head-3)" }} />
        </linearGradient>
        <linearGradient id={`fb${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: "var(--mascot-beak-1)" }} />
          <stop offset="1" style={{ stopColor: "var(--mascot-beak-2)" }} />
        </linearGradient>
      </defs>
      {wing}
      <g transform="translate(200 0) scale(-1 1)">{wing}</g>
      <g transform="translate(40 0)">
        <path d="M52 126 L60 144 L68 126 Z" style={{ fill: "var(--mascot-shade)" }} />
        <path d="M20 96 V64 C20 34 38 16 60 16 C82 16 100 34 100 64 V96 C100 118 82 130 60 130 C38 130 20 118 20 96 Z" fill={`url(#fh${id})`} />
        <circle cx="39" cy="55" r="13" style={{ fill: "var(--mascot-eye)" }} />
        <circle cx="81" cy="55" r="13" style={{ fill: "var(--mascot-eye)" }} />
        <circle cx="40" cy="55" r="6.6" fill="#0b0b0d" />
        <circle cx="42.6" cy="52.6" r="2.1" fill="#ffffff" />
        <circle cx="82" cy="55" r="6.6" fill="#0b0b0d" />
        <circle cx="84.6" cy="52.6" r="2.1" fill="#ffffff" />
        <path d="M48 46 L66 40 C71 46 73 56 70 66 L60 82 L50 66 C47 60 46 52 48 46 Z" fill={`url(#fb${id})`} />
        <path d="M66 40 C71 46 73 56 70 66 L60 82 L61 54 Z" style={{ fill: "var(--mascot-fold)" }} />
      </g>
    </svg>
  );
}

/**
 * Mascota de la bienvenida: Linky entra volando en grande desde la izquierda, aleteando, se encoge mientras baja,
 * pliega las alas y se posa dentro de su burbuja, que lo espera vacía. Con movimiento reducido aparece ya en su lugar.
 */
export function HelloMascot({ size = 96 }: { size?: number }) {
  const nest = useRef<HTMLSpanElement>(null);
  const bird = useRef<HTMLSpanElement>(null);
  const [flying, setFlying] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useLayoutEffect(() => {
    if (!flying) return;
    const n = nest.current;
    const b = bird.current;
    const scroller = n?.closest(".chat__scroll") ?? n?.parentElement;
    if (!n || !b || !scroller || typeof b.animate !== "function") {
      setFlying(false);
      return;
    }
    const W = b.offsetWidth;
    const H = b.offsetHeight;
    const nr = n.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    const cx = nr.left + nr.width / 2;
    const cy = nr.top + nr.height / 2;
    // Escala final: el cuerpo (80 de 200 unidades) mide lo mismo que el de la burbuja (80 de 120) y los ojos coinciden.
    const end = ((80 / 120) * size) / (0.4 * W);
    const endY = ((55 - 60) / 120) * size - ((55 - 75) / 150) * H * end;
    const startX = sr.left + W * 0.1 - cx;
    const startY = sr.top + H * 0.35 - cy;
    let cleanup: (() => void) | undefined;
    try {
      const dur = 2300;
      const at = (x: number, y: number, deg: number, s: number) => `translate(${x}px, ${y}px) rotate(${deg}deg) scale(${s})`;
      // Vuelo en arco, llegada planeando por encima de la burbuja, frenada, toque con un rebote corto y quieto en su sitio.
      const flight = b.animate(
        [
          { transform: at(startX, startY, -10, 1), opacity: 0, easing: "ease-out" },
          { transform: at(startX * 0.82, startY * 0.9, -9, 0.97), opacity: 1, offset: 0.07, easing: "ease-in-out" },
          { transform: at(startX * 0.35, startY * 0.25 - size * 0.6, 5, 0.45 + end * 0.55), offset: 0.45, easing: "ease-in-out" },
          { transform: at(0, endY - size * 0.5, -6, end * 1.14), offset: 0.7, easing: "cubic-bezier(0.3, 0, 0.6, 1)" },
          { transform: at(0, endY - size * 0.12, 3, end * 1.04), offset: 0.8, easing: "cubic-bezier(0.4, 0, 0.7, 1)" },
          { transform: at(0, endY + size * 0.035, 0, end * 0.985), offset: 0.845, easing: "ease-out" },
          { transform: at(0, endY - size * 0.012, 0, end * 1.005), offset: 0.875, easing: "ease-in-out" },
          { transform: at(0, endY, 0, end * 0.97), opacity: 1, offset: 0.9, easing: "ease-in" },
          { transform: at(0, endY, 0, end * 0.95), opacity: 0, offset: 0.96 },
          { transform: at(0, endY, 0, end * 0.95), opacity: 0 },
        ],
        { duration: dur, fill: "forwards" },
      );
      // Aleteo durante el vuelo, planeo al acercarse, un aletazo para frenar y las alas se pliegan despacio al posarse.
      const flaps: Keyframe[] = [];
      const beats = 8;
      for (let i = 0; i <= beats; i++) flaps.push({ transform: `rotate(${i % 2 ? 26 : -34}deg)`, offset: (i / beats) * 0.6 });
      flaps.push(
        { transform: "rotate(-10deg)", offset: 0.7, easing: "ease-in-out" },
        { transform: "rotate(-40deg)", offset: 0.79, easing: "ease-out" },
        { transform: "rotate(18deg)", offset: 0.85, easing: "ease-in-out" },
        { transform: "rotate(52deg) scaleX(0.35)", offset: 0.95 },
        { transform: "rotate(52deg) scaleX(0.35)" },
      );
      const wings = [...b.querySelectorAll<SVGGElement>(".flybird__wing")].map((w) => w.animate(flaps, { duration: dur, fill: "forwards" }));
      // El pájaro de la burbuja se funde mientras el que vuela termina de posarse, con el mismo rebote corto.
      const resting = n.querySelector<SVGGElement>(".mascot__bird");
      const appear = resting?.animate(
        [
          { opacity: 0, transform: "translateY(0)" },
          { opacity: 0, transform: "translateY(0)", offset: 0.84 },
          { opacity: 0.75, transform: "translateY(1.5px)", offset: 0.9 },
          { opacity: 1, transform: "translateY(0)", offset: 0.95 },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: dur, fill: "backwards" },
      );
      flight.onfinish = () => setFlying(false);
      cleanup = () => {
        flight.cancel();
        wings.forEach((w) => w.cancel());
        appear?.cancel();
      };
    } catch {
      setFlying(false);
      return;
    }
    return cleanup;
  }, [flying, size]);

  return (
    <span className="hello__nest" ref={nest} style={{ width: size, height: size }}>
      <Mascot size={size} />
      {flying && (
        <span className="flybird" ref={bird} aria-hidden="true">
          <FlyingBird />
        </span>
      )}
    </span>
  );
}

/**
 * Estado vacío: la mascota en pequeño, qué pasa y qué hacer. `live` lo anuncia al cambiar (p. ej. una búsqueda sin
 * resultados).
 */
export function EmptyState({ title, text, action, size = 56, compact = false, live = false }: { title: string; text?: ReactNode; action?: ReactNode; size?: number; compact?: boolean; live?: boolean }) {
  return (
    <div className={`empty ${compact ? "empty--compact" : ""}`} role={live ? "status" : undefined}>
      <Mascot size={size} decorative />
      <p className="empty__title">{title}</p>
      {text && <p className="empty__text">{text}</p>}
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}

export function Logotype({ size = 20 }: { size?: number }) {
  return (
    <span className="logotype" style={{ fontSize: size }} aria-label="Linky">
      Linky
    </span>
  );
}

export function Imagotype({ size = 28 }: { size?: number }) {
  return (
    <span className="imagotype">
      <Isotype size={size} />
      <Logotype size={Math.round(size * 0.68)} />
    </span>
  );
}
