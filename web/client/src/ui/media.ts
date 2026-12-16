import { useEffect, useState } from "react";

/**
 * Pantallas de laptop (ancho o alto reducidos): la interfaz se vuelve más compacta. Debe coincidir con el bloque
 * «Densidad compacta» de `styles/app.css`.
 */
export const COMPACT_QUERY = "(max-width: 100em), (max-height: 53.75em)";

/** ¿Cumple la ventana esta media query? Se actualiza al cambiar el tamaño. */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}
