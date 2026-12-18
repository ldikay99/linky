/** Lo que comparten las vistas del visor: cómo piden el archivo por partes y cómo hablan con la barra. */
import { useEffect, useRef, type RefObject } from "react";
import type { ViewPart } from "../../../../shared/fileView";
import type { Attachment } from "../../../../shared/protocol";
import { api } from "../../api";

/** auto: cabe en el ancho sin pasar de su tamaño real. width: ocupa todo el ancho. */
export type Zoom = number | "auto" | "width";
export type Pages = { at: number; of: number; unit: string; more?: boolean };

/** Lo que una vista sabe hacer; la barra solo muestra eso. */
export type ViewHandle = {
  scroller?: () => HTMLElement | null;
  /** Busca y devuelve cuántas hay. */
  find?: (q: string) => Promise<{ n: number; more?: boolean }> | { n: number; more?: boolean };
  /** Marca y muestra una de las encontradas (-1: quita las marcas). */
  show?: (i: number) => void;
  goTo?: (page: number) => void;
  rotate?: () => void;
};

export type ViewProps = {
  att: Attachment;
  zoom: Zoom;
  /** La vista cuenta a cuánto quedó (1 = tamaño real). */
  onScale: (k: number) => void;
  onZoom: (z: Zoom) => void;
  onPages: (p: Pages | null) => void;
  onNotes: (n: string[]) => void;
  /** Ya se ve algo. */
  onReady: () => void;
  /** No se pudo mostrar: la razón, para la persona. */
  onFail: (reason: string) => void;
  /** Llegó más contenido (para repetir una búsqueda en curso). */
  onMore: () => void;
  handle: RefObject<ViewHandle>;
  /** Miniatura del chat: solo la primera página, lámina, hoja o tramo, sin texto que elegir. */
  preview?: boolean;
};

export const ZOOM_MIN = 0.25, ZOOM_MAX = 5;
export const clampZoom = (k: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, k));
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
export const stepZoom = (k: number, dir: 1 | -1) => (dir > 0 ? STEPS.find((s) => s > k + 0.01) : [...STEPS].reverse().find((s) => s < k - 0.01)) ?? clampZoom(k);

/** La escala de un papel de ese ancho en una ventana de ese otro. */
export const scaleFor = (zoom: Zoom, width: number, room: number) => (typeof zoom === "number" ? zoom : clampZoom(zoom === "auto" ? Math.min(1, room / width) : room / width));

/** Las imágenes de adentro del archivo, una sola vez cada una. */
export function mediaOf(id: string, signal: AbortSignal) {
  const urls = new Map<string, Promise<string>>();
  const made: string[] = [];
  return {
    get: (key: string): Promise<string> => {
      let p = urls.get(key);
      if (!p) {
        p = api.viewMedia(id, key, signal).then((b) => {
          const u = URL.createObjectURL(b);
          if (signal.aborted) URL.revokeObjectURL(u);
          else made.push(u);
          return u;
        });
        urls.set(key, p);
      }
      return p;
    },
    free: () => made.forEach((u) => URL.revokeObjectURL(u)),
  };
}

/** Pide las partes en orden y las va entregando; para en la última, si algo falla o si se cerró el visor. */
export async function eachPart(id: string, signal: AbortSignal, use: (p: ViewPart, i: number) => Promise<boolean | void> | boolean | void): Promise<void> {
  let ahead = api.viewPart<ViewPart>(id, "0", signal);
  for (let i = 0; !signal.aborted; i++) {
    const p = await ahead;
    const more = "more" in p && p.more;
    // La que sigue se pide mientras se dibuja esta.
    if (more) {
      ahead = api.viewPart<ViewPart>(id, String(i + 1), signal);
      ahead.catch(() => undefined);
    }
    if ((await use(p, i)) === false || !more) return;
  }
}

/** Ctrl + rueda y pellizco con dos dedos: acercan el contenido, no toda la página. */
export function useGestures(target: RefObject<HTMLElement | null>, scale: RefObject<number>, onZoom: (z: Zoom) => void) {
  const latest = useRef(onZoom);
  latest.current = onZoom;
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      latest.current(clampZoom(scale.current * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 240)));
    };
    let start: { d: number; k: number } | null = null;
    const far = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const down = (e: TouchEvent) => {
      if (e.touches.length === 2) start = { d: far(e.touches), k: scale.current };
    };
    const move = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return;
      e.preventDefault();
      latest.current(clampZoom((start.k * far(e.touches)) / start.d));
    };
    const up = (e: TouchEvent) => {
      if (e.touches.length < 2) start = null;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", up);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
    };
  }, [target, scale]);
}

/** Cambia la escala sin perder de vista lo que se estaba leyendo. */
export function keepPlace(scroller: HTMLElement, from: number, to: number, apply: () => void) {
  if (from === to) return apply();
  const [x, y] = [scroller.scrollLeft + scroller.clientWidth / 2, scroller.scrollTop + scroller.clientHeight / 2];
  const top = scroller.scrollTop;
  apply();
  const r = to / from;
  scroller.scrollTop = top < 4 ? top : y * r - scroller.clientHeight / 2;
  scroller.scrollLeft = x * r - scroller.clientWidth / 2;
}

/** Avisa cuando cambia el ancho disponible. */
export function onWidth(el: HTMLElement, use: (w: number) => void): () => void {
  let last = -1;
  const o = new ResizeObserver(() => {
    if (el.clientWidth !== last) {
      last = el.clientWidth;
      use(last);
    }
  });
  o.observe(el);
  return () => o.disconnect();
}
