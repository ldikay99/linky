/**
 * Google por el navegador: cuando Google no puede llegar al servidor de Linky, la página del puente (google/puente, abierta por
 * Linky) hace de mensajera. Linky le pide a su servidor qué falta, se lo pasa a esa página con postMessage y entrega lo que
 * responde. La persona solo conecta una vez; después se actualiza solo mientras tiene Linky abierta.
 *
 * La página puede vivir en dos sitios:
 * - una pestaña, que se abre con un clic: es donde Google deja iniciar sesión y aceptar los permisos;
 * - un marco oculto, que se intenta después y al volver a abrir Linky. Si este navegador no lo permite (sin cookies de terceros,
 *   otra cuenta de Google, sesión vencida), no contesta y queda la pestaña. Nunca se depende de él.
 *
 * Un mensaje solo vale si viene de una página de Apps Script, de la ventana que abrió Linky (o de su marco) y con el código de un
 * solo uso que dio el servidor; desde ahí se le responde a esa ventana y a esa dirección exactas.
 *
 * Google tampoco puede tocar la ventana de Linky. La pestaña se abre sin vínculo hacia ella (`opener` en null: con él, una pestaña
 * puede mandar a quien la abrió a otra dirección), y por eso es Linky quien saluda primero. El marco lleva `sandbox` sin permiso de
 * navegación.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { GOOGLE_PAGE_ORIGIN, type BridgeStatus, type BrowserLap } from "../../../shared/puente";
import { useLive } from "./useLive";

/**
 * `apagado`: no hace falta o no se ha conectado. `abriendo`: espera a Google. `activo`: se actualiza sola. `conPestana`: se
 * actualiza con la pestaña de Google abierta. `falta`: nadie la está actualizando; hace falta un clic.
 */
export type GooglePageState = "apagado" | "abriendo" | "activo" | "conPestana" | "falta";
export type GoogleApi = {
  bridgeStart(): Promise<{ url: string }>;
  bridgeStatus(): Promise<BridgeStatus>;
  bridgeJoin(body: { codigo: string; correo: string; version: number }): Promise<{ cuenta: string }>;
  bridgeLap(body: { correo: string; version: number; entregas: unknown[] }): Promise<BrowserLap>;
};
export type GooglePage = ReturnType<typeof createGooglePage>;

/** Lo justo para que la página del puente funcione; sin `allow-top-navigation` no puede llevar a Linky a otra dirección. */
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";
const GREET_MS = 1_000;
const FRAME_MS = 30_000, TAB_MS = 10 * 60_000, STATUS_MS = 3_000;
/** Una hoja grande puede tardar; Google corta a los 6 minutos. */
const ORDER_MS = 6 * 60_000 + 10_000;
const KEY = "linky.google.pagina";

type Hello = { puente: string; tipo: "hola"; correo: string; version: number };
type Peer = { source: Window; origin: string; code: string; correo: string; version: number; place: "marco" | "pestana" };

const codeOf = (url: string) => new URL(url).searchParams.get("codigo") ?? "";
/** Una ventana y los marcos que tiene dentro. */
const within = (w: Window, depth = 0): Window[] => (depth > 4 ? [] : [w, ...Array.from({ length: w.length }, (_, i) => within(w[i] as Window, depth + 1)).flat()]);
/** Sube por los marcos: la página del script va dos niveles por debajo de lo que abre Linky. */
function inside(source: Window, frame: Window | null | undefined): boolean {
  for (let w = source, i = 0; i < 5; i++, w = w.parent) {
    if (w === frame) return true;
    if (w === w.parent) return false;
  }
  return false;
}

export function createGooglePage(userId: string, api: GoogleApi, events: { state(s: GooglePageState): void; connected(account: string): void; failed(message: string): void }) {
  let state: GooglePageState = "apagado";
  let peer: Peer | null = null;
  /** La que sigue, cuando la de ahora termine lo que tiene entre manos. */
  let pending: Peer | null = null;
  let frame: HTMLIFrameElement | null = null;
  let tab: Window | null = null;
  /** Códigos que dio el servidor y dónde se abrió cada uno. */
  const codes = new Map<string, "marco" | "pestana">();
  const orders = new Map<number, (deliveries: unknown[] | null) => void>();
  let order = 0, round = 0, stopped = false;
  let wake: () => void = () => undefined;

  const set = (s: GooglePageState) => {
    if (s !== state && !stopped) events.state((state = s));
  };
  const settle = () => set(!peer ? "falta" : peer.place === "marco" ? "activo" : "conPestana");
  const say = (p: Peer, m: Record<string, unknown>) => {
    try {
      p.source.postMessage({ ...m, puente: p.code }, p.origin);
    } catch {
      /* la página se cerró */
    }
  };
  const alive = (p: Peer) => {
    try {
      return p.place === "marco" ? frame !== null : !p.source.top!.closed;
    } catch {
      return false;
    }
  };
  const remembered = (): string | null => {
    try {
      const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { de?: string; codigo?: string } | null;
      return s?.de === userId ? (s.codigo ?? null) : null;
    } catch {
      return null;
    }
  };
  const remember = (code: string | null) => {
    try {
      if (code) sessionStorage.setItem(KEY, JSON.stringify({ de: userId, codigo: code }));
      else sessionStorage.removeItem(KEY);
    } catch {
      /* sin almacenamiento: al recargar se conecta otra vez */
    }
  };

  function closeFrame() {
    frame?.remove();
    frame = null;
  }

  /**
   * De dónde viene un mensaje, si es de una página que abrió Linky: su marco, la pestaña que acaba de abrir o, si Linky se recargó y
   * perdió de vista su pestaña, la que trae el código que Linky guardó para ella.
   */
  function placeOf(e: MessageEvent, code: string): "marco" | "pestana" | null {
    const source = e.source as Window | null;
    if (!source || !GOOGLE_PAGE_ORIGIN.test(e.origin)) return null;
    try {
      if (frame && inside(source, frame.contentWindow)) return "marco";
      if (source.top !== window && (source.top === tab || code === remembered())) return "pestana";
    } catch {
      /* ventana que ya no existe */
    }
    return null;
  }

  async function onMessage(e: MessageEvent) {
    const m = e.data as { puente?: unknown; tipo?: unknown } | null;
    if (stopped || !m || typeof m !== "object" || typeof m.puente !== "string") return;
    const place = placeOf(e, m.puente);
    if (!place) return;
    if (m.tipo === "entrega" && peer && e.source === peer.source && e.origin === peer.origin && m.puente === peer.code) {
      const d = m as { n?: unknown; datos?: unknown };
      const done = orders.get(Number(d.n));
      orders.delete(Number(d.n));
      return done?.(readDeliveries(d.datos, peer.correo));
    }
    if (m.tipo !== "hola") return;
    const h = m as Hello;
    const code = h.puente;
    const again = code === remembered() && place === "pestana";
    if (codes.get(code) !== place && !again) return;
    if (peer?.code === code && peer.source === e.source) return;
    const next: Peer = { source: e.source as Window, origin: e.origin, code, correo: String(h.correo).trim().toLowerCase(), version: Number(h.version) || 0, place };
    codes.delete(code);
    if (!again) {
      try {
        const { cuenta } = await api.bridgeJoin({ codigo: code, correo: next.correo, version: next.version });
        if (stopped) return;
        if (place === "pestana") events.connected(cuenta);
      } catch (x) {
        say(next, { tipo: "texto", titulo: "No se pudo conectar", texto: (x as Error).message });
        if (place === "marco") closeFrame();
        else events.failed((x as Error).message);
        return settle();
      }
    }
    if (place === "pestana") {
      remember(code);
      say(next, { tipo: "texto", titulo: "Listo", texto: "Tu Google está conectado. Deja esta pestaña abierta mientras usas Linky." });
      // Con la sesión ya iniciada, el marco oculto suele bastar: entonces la pestaña sobra.
      if (!again) void openFrame();
    }
    if (peer && alive(peer)) {
      // Lo que la otra está leyendo o escribiendo no se corta: el cambio es entre una vuelta y la siguiente.
      pending = next;
      return wake();
    }
    peer = next;
    settle();
    void run(++round);
  }

  /** Cambia a la página que sigue. */
  function swap() {
    const before = peer, next = pending!;
    pending = null;
    peer = next;
    settle();
    if (before?.place !== "pestana" || next.place !== "marco") return;
    say(before, { tipo: "texto", titulo: "Listo", texto: "Tu Google está conectado con Linky. Ya puedes cerrar esta pestaña." });
    remember(null);
    tab = null; // sin vínculo con ella, Linky no la puede cerrar: la página le dice a la persona que ya sobra
  }

  /** Lo que contestó la página. Si ahora tiene otra cuenta de Google, no es de esta persona. */
  function readDeliveries(raw: unknown, correo: string): unknown[] | null {
    try {
      const r = JSON.parse(String(raw)) as { correo?: string; entregas?: unknown[] };
      return String(r.correo).trim().toLowerCase() === correo && Array.isArray(r.entregas) ? r.entregas : null;
    } catch {
      return null;
    }
  }

  const ask = (p: Peer, tareas: BrowserLap["tareas"]) =>
    new Promise<unknown[] | null>((resolve) => {
      const n = ++order;
      const t = window.setTimeout(() => (orders.delete(n), resolve(null)), ORDER_MS);
      orders.set(n, (d) => (window.clearTimeout(t), resolve(d)));
      say(p, { tipo: "orden", n, tareas });
    });
  const rest = (seconds: number) =>
    new Promise<void>((resolve) => {
      const t = window.setTimeout(resolve, seconds * 1_000);
      wake = () => (window.clearTimeout(t), resolve());
    });

  /** Pregunta qué falta, se lo pide a Google, lo entrega y descansa lo que diga el servidor. */
  async function run(mine: number) {
    let entregas: unknown[] = [];
    let failures = 0;
    while (!stopped && mine === round) {
      if (pending) swap();
      const p = peer;
      if (!p || !alive(p)) break;
      let lap: BrowserLap;
      try {
        lap = await api.bridgeLap({ correo: p.correo, version: p.version, entregas });
        failures = 0;
      } catch (x) {
        // Desconectado a propósito o con otra cuenta: no se insiste. Sin red: se espera y se vuelve a entregar lo mismo.
        if ((x as { status?: number }).status === 409 || ++failures > 20) break;
        await rest(Math.min(60, 5 * failures));
        continue;
      }
      entregas = [];
      if (stopped || mine !== round) return;
      if (lap.tareas.length) entregas = (await ask(p, lap.tareas)) ?? [];
      else await rest(lap.espera);
    }
    if (stopped || mine !== round) return;
    if (peer?.place === "marco") closeFrame();
    peer = pending = null;
    set("falta");
  }

  /** Sin clic: funciona si la persona ya tiene su Google abierto y el navegador lo permite. */
  async function openFrame(): Promise<void> {
    closeFrame();
    let url: string;
    try {
      ({ url } = await api.bridgeStart());
    } catch {
      return settle();
    }
    if (stopped) return;
    codes.set(codeOf(url), "marco");
    const f = document.createElement("iframe");
    f.hidden = true;
    f.setAttribute("sandbox", SANDBOX);
    f.title = "Google";
    f.src = url;
    document.body.append(f);
    frame = f;
    window.setTimeout(() => {
      if (stopped || frame !== f || peer?.place === "marco" || pending?.place === "marco") return;
      closeFrame();
      codes.delete(codeOf(url));
      if (!peer) set("falta");
    }, FRAME_MS);
  }

  /** Un saludo vacío a la pestaña hasta que conteste (la persona puede tardar aceptando permisos). No lleva el código ni dato alguno. */
  async function greet(w: Window) {
    while (!stopped && tab === w && !w.closed && peer?.source.top !== w && pending?.source.top !== w) {
      try {
        for (const x of within(w)) x.postMessage({ tipo: "toca" }, "*");
      } catch {
        /* está cambiando de página */
      }
      await new Promise((r) => window.setTimeout(r, GREET_MS));
    }
  }

  /** Con un clic de la persona: abre la pestaña (antes de esperar al servidor, o el navegador la bloquearía). */
  async function openTab(): Promise<void> {
    const opened = window.open("about:blank", "_blank");
    const from = Date.now();
    set("abriendo");
    let url: string;
    try {
      ({ url } = await api.bridgeStart());
    } catch (x) {
      opened?.close();
      set("falta");
      return events.failed((x as Error).message);
    }
    if (!opened) {
      set("falta");
      return events.failed("El navegador bloqueó la pestaña de Google. Permite las ventanas emergentes de Linky y vuelve a intentarlo.");
    }
    // Sin vínculo hacia Linky: ni Google ni el sitio al que esa pestaña vaya después pueden tocar esta ventana.
    opened.opener = null;
    tab = opened;
    codes.set(codeOf(url), "pestana");
    opened.location.href = url;
    void greet(opened);
    // Si Google sí alcanza al servidor, el puente se conecta por su lado y la página no habla con Linky: se ve en el estado.
    while (!stopped && state === "abriendo" && Date.now() - from < TAB_MS) {
      await new Promise((r) => window.setTimeout(r, STATUS_MS));
      if (stopped || state !== "abriendo") return;
      const s = await api.bridgeStatus().catch(() => null);
      if (stopped || state !== "abriendo") return;
      if (s?.modo === "directo" && s.conectado && (s.visto ?? 0) >= from - 5_000) {
        set("apagado");
        return events.connected(s.cuenta ?? "");
      }
      if (opened.closed) return set("falta");
    }
    if (!stopped && state === "abriendo") set("falta");
  }

  return {
    onMessage: (e: MessageEvent) => void onMessage(e),
    openTab,
    /** Al abrir Linky: si la persona ya lo conectó por el navegador, se retoma solo. */
    async resume(): Promise<void> {
      const s = await api.bridgeStatus().catch(() => null);
      if (stopped || peer || !s?.enlazado || s.modo !== "navegador") return;
      set("abriendo");
      await openFrame();
    },
    /** Hay algo que hacer ya (una hoja, un día que falta). */
    hurry: () => wake(),
    /** Se desconectó o se cerró la sesión. */
    stop() {
      if (peer) say(peer, { tipo: "texto", titulo: "Desconectado", texto: "Linky dejó de usar esta página. Ya puedes cerrarla." });
      stopped = true;
      round++;
      remember(null);
      wake();
      closeFrame();
      peer = pending = null;
    },
    /** La página se va, pero la pestaña de Google sigue: al volver se encuentran otra vez. */
    leave() {
      stopped = true;
      round++;
      wake();
      closeFrame();
    },
  };
}

/**
 * Una sola ventana de Linky lleva el marco oculto (navigator.locks): con varias abiertas, las demás no repiten el trabajo.
 * `onChange`: cambió el estado del conector.
 */
export function useGooglePage(opts: { on: boolean; userId: string; api: GoogleApi; onConnected: (account: string) => void; onFailed: (message: string) => void; onChange: () => void }) {
  const { on, userId, api } = opts;
  const [state, setState] = useState<GooglePageState>("apagado");
  const [turn, setTurn] = useState(0);
  const latest = useRef(opts);
  latest.current = opts;
  const page = useRef<GooglePage | null>(null);

  useEffect(() => {
    if (!on) return;
    const p = createGooglePage(userId, api, {
      state: (s) => {
        setState(s);
        if (s !== "abriendo") latest.current.onChange();
      },
      connected: (a) => latest.current.onConnected(a),
      failed: (m) => latest.current.onFailed(m),
    });
    page.current = p;
    window.addEventListener("message", p.onMessage);
    const gone = new AbortController();
    let release: () => void = () => undefined;
    const lead = () => {
      // El turno puede llegar cuando este efecto ya se limpió: si se lo quedara, nadie lo soltaría y Google no se retomaría.
      if (gone.signal.aborted) return Promise.resolve();
      void p.resume();
      return new Promise<void>((r) => (release = r));
    };
    if (navigator.locks) void navigator.locks.request("linky-google", { signal: gone.signal }, lead).catch(() => undefined);
    else void lead();
    return () => {
      window.removeEventListener("message", p.onMessage);
      gone.abort();
      release();
      p.leave();
      page.current = null;
      setState("apagado");
    };
  }, [on, userId, api, turn]);
  useLive((e) => {
    if (e.tipo === "cambio" && e.de === "google") page.current?.hurry();
  });

  const open = useCallback(() => void page.current?.openTab(), []);
  /** Tras desconectar: se suelta la página y todo empieza de cero. */
  const reset = useCallback(() => {
    page.current?.stop();
    setTurn((n) => n + 1);
  }, []);
  return useMemo(() => ({ state, open, reset }), [state, open, reset]);
}

export const GooglePageContext = createContext<ReturnType<typeof useGooglePage>>({ state: "apagado", open: () => undefined, reset: () => undefined });
export const useGoogle = () => useContext(GooglePageContext);
