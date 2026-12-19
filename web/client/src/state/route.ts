/**
 * Las páginas de la app por su dirección: el chat («/» y «/chat/<id>») y las automatizaciones, cada una con la suya, como
 * n8n: la lista, el editor de una (con su pestaña Corridas), una nueva, una plantilla y «Qué puede cada rol». Atrás y
 * adelante del navegador cambian de página.
 */
import { useEffect, useState } from "react";

export const AUTO = "/automatizaciones";

export type Route =
  | { page: "chat" }
  | { page: "lista"; ver?: string }
  /** Una automatización (`id`) o una nueva (`id: null`, con `plantilla` si sale de una). */
  | { page: "editor"; id: string | null; plantilla?: string; tab: "editor" | "corridas"; corrida?: string }
  | { page: "plantilla"; id: string | null }
  | { page: "roles" };

const ID = /^[\w-]{1,80}$/;

export function parseRoute(pathname: string, search = ""): Route {
  const q = new URLSearchParams(search);
  const parts = pathname.replace(/\/+$/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== AUTO.slice(1)) return { page: "chat" };
  const [, a, b] = parts;
  if (!a) return { page: "lista", ...(q.get("ver") ? { ver: q.get("ver")! } : {}) };
  if (a === "roles") return { page: "roles" };
  if (a === "nueva") return { page: "editor", id: null, tab: "editor", ...(q.get("plantilla") ? { plantilla: q.get("plantilla")! } : {}) };
  if (a === "plantillas") return { page: "plantilla", id: b && b !== "nueva" && ID.test(b) ? b : null };
  if (!ID.test(a)) return { page: "lista" };
  return { page: "editor", id: a, tab: b === "corridas" ? "corridas" : "editor", ...(b === "corridas" && q.get("corrida") ? { corrida: q.get("corrida")! } : {}) };
}

export function routePath(r: Route): string {
  switch (r.page) {
    case "chat":
      return "/";
    case "lista":
      return r.ver ? `${AUTO}?ver=${encodeURIComponent(r.ver)}` : AUTO;
    case "roles":
      return `${AUTO}/roles`;
    case "plantilla":
      return `${AUTO}/plantillas/${r.id ? encodeURIComponent(r.id) : "nueva"}`;
    case "editor":
      if (!r.id) return `${AUTO}/nueva${r.plantilla ? `?plantilla=${encodeURIComponent(r.plantilla)}` : ""}`;
      return `${AUTO}/${encodeURIComponent(r.id)}${r.tab === "corridas" ? `/corridas${r.corrida ? `?corrida=${encodeURIComponent(r.corrida)}` : ""}` : ""}`;
  }
}

/** ¿La dirección es del chat? (las demás páginas no las toca el chat). */
export const isChatPath = (pathname: string) => !pathname.startsWith(AUTO);

const EVENT = "linky:ruta";
/** Va a otra página: suma una entrada al historial (o la reemplaza). Guarda de dónde venía, para «Volver». */
export function navigate(to: string | Route, opts: { replace?: boolean } = {}) {
  const path = typeof to === "string" ? to : routePath(to);
  const here = window.location.pathname + window.location.search;
  if (path === here) return;
  if (opts.replace) window.history.replaceState(window.history.state, "", path);
  else window.history.pushState({ from: here }, "", path);
  window.dispatchEvent(new Event(EVENT));
}
/** ¿Se llegó aquí desde otra página de la app? (entonces «Volver» es el atrás del navegador). */
export const cameFromApp = () => Boolean((window.history.state as { from?: string } | null)?.from);

export function useRoute(): Route {
  const read = () => parseRoute(window.location.pathname, window.location.search);
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("popstate", on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return route;
}
