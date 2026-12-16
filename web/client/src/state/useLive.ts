/**
 * Lo que pasa en vivo (GET /api/live). Con varias pestañas abiertas, una sola tiene la conexión y reparte por
 * BroadcastChannel; si se cierra, otra la toma (navigator.locks). Sin esas piezas, cada pestaña abre la suya.
 * Al volver de un corte avisa con `reconectado`: hay que leer de nuevo, porque lo de ese rato no llegó.
 */
import { useEffect, useRef } from "react";
import type { LiveEvent } from "../../../shared/work";
import { api } from "../api";

export type Live = LiveEvent | { tipo: "reconectado" };
type Listener = (e: Live) => void;

const listeners = new Set<Listener>();
const deliver = (e: Live) => {
  for (const l of [...listeners]) l(e);
};

const RETRY_MS = [1_000, 3_000, 10_000, 30_000];

/** Mantiene la conexión abierta y entrega cada evento. Devuelve cómo cerrarla. */
function connect(on: Listener): () => void {
  let source: EventSource | null = null;
  let timer: number | undefined;
  let tries = 0;
  let opened = false;
  let closed = false;
  const open = () => {
    if (closed) return;
    source = new EventSource("/api/live");
    source.onopen = () => {
      tries = 0;
      if (opened) on({ tipo: "reconectado" });
      opened = true;
    };
    source.onmessage = (m) => {
      try {
        on(JSON.parse(m.data as string) as LiveEvent);
      } catch {
        /* un evento que no se entiende no corta la conexión */
      }
    };
    source.onerror = () => {
      // El navegador reintenta solo salvo que el servidor haya respondido con error (p. ej. sesión vencida).
      if (source?.readyState !== EventSource.CLOSED || closed) return;
      source.close();
      opened = true;
      // Esta lectura renueva la sesión si hacía falta (o lleva a iniciar sesión).
      timer = window.setTimeout(() => void api.session().catch(() => undefined).finally(open), RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    };
  };
  open();
  return () => {
    closed = true;
    window.clearTimeout(timer);
    source?.close();
  };
}

/** Abre el canal en vivo mientras la app está en pantalla. Se usa una sola vez. */
export function useLiveConnection() {
  useEffect(() => {
    if (!navigator.locks || typeof BroadcastChannel === "undefined") return connect(deliver);
    const channel = new BroadcastChannel("linky-live");
    channel.onmessage = (m) => deliver(m.data as Live);
    const gone = new AbortController();
    let release: () => void = () => undefined;
    navigator.locks
      .request("linky-live", { signal: gone.signal }, () => {
        const close = connect((e) => {
          deliver(e);
          channel.postMessage(e);
        });
        return new Promise<void>((done) => {
          release = () => {
            close();
            done();
          };
        });
      })
      .catch(() => undefined); // se cerró antes de que le tocara
    return () => {
      gone.abort();
      release();
      channel.close();
    };
  }, []);
}

/** Escucha los eventos en vivo desde cualquier parte de la interfaz. */
export function useLive(on: Listener) {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    const l: Listener = (e) => latest.current(e);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}
