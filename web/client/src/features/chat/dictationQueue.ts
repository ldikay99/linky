/**
 * Lo dictado en una sesión, en orden: cada trozo guarda su lugar desde que se graba y su audio se queda en memoria hasta
 * que el servidor devuelve el texto. Sin DOM: el envío llega de fuera, para poder probarlo con un reloj falso.
 *
 * - Con el servidor bien, hasta PARALLEL trozos a la vez; si algo falla, uno solo a modo de prueba, cada vez más espaciado,
 *   hasta que responda. Un trozo se da por transcrito una sola vez: repetirlo no duplica el texto.
 * - El texto sale en orden: lo de después de un trozo pendiente espera a ese trozo.
 * - Lo que el servidor no acepta no se repite solo: queda como fallido, con su audio, para reintentarlo a mano.
 */
import { CONTEXT_CHARS, STT_CODE, dictationFailure, joinSegments, type DictationFailure } from "../../../../shared/dictation";

/** Trozos en camino a la vez cuando el servidor responde bien. */
export const PARALLEL = 4;
/** Tope de cada intento: un poco más que el del servidor (30 s), que responde antes si está vivo. */
export const ATTEMPT_MS = 40_000;
/** Esperas entre pruebas mientras el servidor no responde; pasados LONG_OUTAGE_MS, la última. */
export const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 60_000] as const;
const LONG_OUTAGE_MS = 5 * 60_000;
/** Veces que un trozo puede fallar mientras otros sí pasan: el problema es de ese trozo, no del servidor. */
export const MAX_STRIKES = 4;
/** Audio en espera en toda la página: a 32 kbps, más de una hora hablando sin parar. */
export const MAX_HELD_BYTES = 16 * 1024 * 1024;

/** Por qué hay trozos esperando. "busy": pasó el límite por minuto. */
export type DictationProblem = "server" | "provider" | "busy" | "session";
type Failure = Error & { status?: number; code?: string; retryAfter?: number };

type Slot = {
  state: "recording" | "waiting" | "sending" | "done" | "failed";
  audio: Blob | null;
  text: string;
  tries: number;
  strikes: number;
  /** Última falla. */
  failedAt: number;
  ctrl?: AbortController;
  /** Texto que ya llega escrito (dictado del navegador), sin audio. */
  live?: boolean;
};

export type QueueListener = {
  /** Cambió el texto, lo que falta o el problema. */
  onChange: () => void;
  onFailure: (kind: DictationFailure, error: Failure) => void;
};
export type QueueDeps = {
  send: (audio: Blob, context: string, signal: AbortSignal) => Promise<string>;
  /** Bytes de audio que esta cola empieza (+) o deja (−) de guardar. */
  onHold?: (delta: number) => void;
};

export class DictationQueue {
  private slots: Slot[] = [];
  private listener: QueueListener | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private down = false;
  private fails = 0;
  private downSince = 0;
  private lastOk = 0;
  private paused = false;
  private closed = false;
  problem: DictationProblem | null = null;

  constructor(private readonly deps: QueueDeps) {}

  listen(l: QueueListener | null) {
    this.listener = l;
  }

  /** Aparta el lugar de un trozo que se está cerrando; se llena cuando el grabador entrega el audio (o nada). */
  reserve(): (audio: Blob | null) => void {
    const slot = this.add("recording");
    return (audio) => {
      if (slot.state !== "recording" || !this.slots.includes(slot)) return;
      if (!audio?.size) this.slots = this.slots.filter((s) => s !== slot);
      else {
        slot.audio = audio;
        slot.state = "waiting";
        this.deps.onHold?.(audio.size);
        this.pump();
      }
      this.changed();
    };
  }

  /** Texto que ya llega escrito: va después de todo lo anterior. */
  append(text: string) {
    const last = this.slots.at(-1);
    const slot = last?.live ? last : this.add("done");
    slot.live = true;
    slot.text = joinSegments(slot.text, text);
    this.changed();
  }

  /** Lo dictado hasta el primer trozo pendiente; lo que falló se salta y, si se recupera, entra en su lugar. */
  text(): string {
    return this.visible().reduce((t, s) => joinSegments(t, s.text), "");
  }

  /** Trozos con audio que el servidor aún no devuelve. */
  get waiting(): number {
    return this.slots.filter((s) => s.state === "waiting" || s.state === "sending").length;
  }
  /** ¿Falta algo por llegar, también lo que el grabador está cerrando? */
  get pending(): boolean {
    return this.slots.some((s) => s.state === "recording" || s.state === "waiting" || s.state === "sending");
  }
  get failed(): number {
    return this.slots.filter((s) => s.state === "failed").length;
  }
  get empty(): boolean {
    return this.slots.length === 0;
  }

  /** La persona editó el texto: lo que ya se ve es suyo; lo que falta sigue su curso. */
  rebase() {
    const seen = new Set(this.visible());
    this.slots = this.slots.filter((s) => !seen.has(s));
  }

  /** Reintenta ya: también lo que falló. */
  retry() {
    for (const s of this.slots) if (s.state === "failed") Object.assign(s, { state: "waiting", tries: 0, strikes: 0, failedAt: 0 });
    this.fails = 0;
    this.resume();
  }

  /** Volvió la red: prueba sin esperar el turno (salvo que el servidor haya pedido esperar). */
  kick() {
    if (this.problem === "busy" || this.paused) return;
    this.clearTimer();
    this.pump();
  }

  /** La sesión venció: nada sale hasta `resume`. */
  pause() {
    this.paused = true;
    this.problem = "session";
    this.clearTimer();
    this.changed();
  }
  resume() {
    this.paused = false;
    if (this.problem === "session") this.problem = null;
    this.clearTimer();
    this.pump();
    this.changed();
  }

  /** Deja solo el texto que hay: suelta el audio sin transcribir. */
  drop() {
    for (const s of this.slots) if (s.state !== "done") this.release(s);
    this.slots = this.slots.filter((s) => s.state === "done");
    this.clearTimer();
    this.problem = null;
    this.changed();
  }

  close() {
    this.closed = true;
    this.listener = null;
    this.clearTimer();
    this.slots.forEach((s) => this.release(s));
    this.slots = [];
  }

  private add(state: Slot["state"]): Slot {
    const slot: Slot = { state, audio: null, text: "", tries: 0, strikes: 0, failedAt: 0 };
    this.slots.push(slot);
    return slot;
  }

  private visible(): Slot[] {
    // Lo que entra ya escrito se ve al instante, aunque falte algo de antes.
    const loose = this.slots.some((s) => s.live);
    const stop = loose ? -1 : this.slots.findIndex((s) => s.state !== "done" && s.state !== "failed");
    return this.slots.slice(0, stop < 0 ? undefined : stop).filter((s) => s.state === "done");
  }

  private changed() {
    this.listener?.onChange();
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private release(slot: Slot) {
    slot.ctrl?.abort();
    slot.ctrl = undefined;
    if (slot.audio) this.deps.onHold?.(-slot.audio.size);
    slot.audio = null;
  }

  private pump() {
    if (this.paused || this.closed || this.timer) return;
    const max = this.down ? 1 : PARALLEL;
    let sending = this.slots.filter((s) => s.state === "sending").length;
    while (sending < max) {
      const waiting = this.slots.filter((s) => s.state === "waiting");
      // A prueba, el menos intentado: así un trozo que el servidor no logra leer no tapa a los demás.
      const next = this.down ? waiting.reduce<Slot | undefined>((a, s) => (a && a.tries <= s.tries ? a : s), undefined) : waiting[0];
      if (!next) return;
      sending++;
      void this.attempt(next);
    }
  }

  private async attempt(slot: Slot) {
    const ctrl = new AbortController();
    slot.ctrl = ctrl;
    slot.state = "sending";
    slot.tries++;
    const before = this.slots.slice(0, this.slots.indexOf(slot)).reduce((t, s) => joinSegments(t, s.text), "");
    let late: ReturnType<typeof setTimeout> | undefined;
    try {
      const text = await Promise.race([
        this.deps.send(slot.audio!, before.slice(-CONTEXT_CHARS), ctrl.signal),
        new Promise<never>((_, reject) => {
          late = setTimeout(() => {
            reject(new Error("timeout"));
            ctrl.abort();
          }, ATTEMPT_MS);
        }),
      ]);
      if (slot.ctrl !== ctrl) return; // se descartó mientras iba en camino
      slot.text = text;
      slot.state = "done";
      this.release(slot);
      this.lastOk = Date.now();
      this.down = false;
      this.fails = 0;
      // Con el límite por minuto se respeta la espera pedida aunque otro trozo haya alcanzado a pasar.
      if (this.problem === "busy" && this.timer) this.down = true;
      else {
        if (!this.paused) this.problem = null;
        this.clearTimer();
      }
    } catch (e) {
      if (slot.ctrl !== ctrl) return;
      slot.ctrl = undefined;
      this.failedAttempt(slot, e as Failure);
    } finally {
      clearTimeout(late);
    }
    this.pump();
    this.changed();
  }

  private failedAttempt(slot: Slot, e: Failure) {
    const kind = dictationFailure(e.status ?? null, e.code);
    slot.state = kind === "reject" ? "failed" : "waiting";
    if (kind === "session") {
      this.paused = true;
      this.problem = "session";
      this.clearTimer();
    } else if (kind === "off") {
      for (const s of this.slots) if (s.state === "waiting") s.state = "failed";
    } else if (kind === "wait") {
      const busy = e.status === 429;
      if (!busy && slot.failedAt && this.lastOk > slot.failedAt && ++slot.strikes >= MAX_STRIKES) slot.state = "failed";
      slot.failedAt = Date.now();
      if (!this.down) this.downSince = Date.now();
      this.down = true;
      if (!this.paused) this.problem = busy ? "busy" : e.code === STT_CODE.provider ? "provider" : "server";
      // Varios trozos que fallan juntos son una sola caída: el primero pone la espera.
      if (!this.timer || (busy && e.retryAfter)) {
        this.clearTimer();
        const step = Date.now() - this.downSince > LONG_OUTAGE_MS ? RETRY_MS.length - 1 : Math.min(this.fails, RETRY_MS.length - 2);
        this.fails++;
        const base = e.retryAfter ? Math.min(90, e.retryAfter) * 1_000 : RETRY_MS[step];
        // Un poco al azar: tras un reinicio no vuelven todas las personas en el mismo instante.
        this.timer = setTimeout(() => {
          this.timer = null;
          this.pump();
          this.changed();
        }, base * (1 + Math.random() * 0.25));
      }
    }
    this.listener?.onFailure(kind, e);
  }
}
