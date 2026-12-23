/**
 * Dictado: voz a texto en el cuadro del mensaje, en vivo (la persona revisa y envía con Enter).
 * - "browser": reconocimiento del navegador en español, continuo y con texto provisional; si el navegador lo corta
 *   (silencio largo, ~1 minuto de uso) se reanuda solo sin perder lo dicho.
 * - "server": graba y corta el audio en las pausas (shared/dictation.ts › Segmenter); cada trozo se transcribe en
 *   cuanto se cierra y el texto se agrega en orden. Si el servidor no responde se sigue grabando y los trozos esperan en
 *   memoria (dictationQueue.ts). Si responde que no puede transcribir (sus proveedores fallan), la misma sesión sigue con
 *   el dictado del navegador y lo pendiente entra en su lugar cuando se pueda.
 *
 * El hook entrega lo dictado desde el último `rebase()` como (final, provisional); el cuadro decide dónde va.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { DICTATION_LANGS, STT_CODE, Segmenter, joinSegments, type DictationFailure } from "../../../../shared/dictation";
import { MSG } from "../../../../shared/messages";
import type { DictationProblem, DictationQueue } from "./dictationQueue";
import { heldFull, newQueue } from "./dictationStore";

type Mode = "server" | "browser";
/** "failed": ya no se graba ni queda nada en camino, pero hay trozos que no se pudieron transcribir. */
export type VoiceState = "idle" | "listening" | "processing" | "failed";

type Result = ArrayLike<{ transcript: string }> & { isFinal: boolean };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<Result> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

/** Sin voz durante este tiempo, el dictado se detiene solo (el micrófono no queda abierto por olvido). */
const IDLE_MS = 60_000;
const AUDIO: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };

function recognitionCtor(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** ¿Se puede dictar aquí? Si no, por qué (para explicarlo en vez de esconder el botón). */
export function voiceSupport(mode: Mode): { ok: true } | { ok: false; reason: string } {
  if (typeof window === "undefined") return { ok: false, reason: MSG.sttUnavailable };
  if (!window.isSecureContext) return { ok: false, reason: MSG.micInsecure };
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, reason: MSG.micUnavailable };
  if (mode === "server" && typeof MediaRecorder === "undefined") return { ok: false, reason: MSG.sttNoRecorder };
  if (mode === "browser" && !recognitionCtor()) return { ok: false, reason: MSG.sttNoBrowser };
  return { ok: true };
}

function micError(e: unknown): string {
  switch ((e as DOMException)?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return MSG.micDenied;
    case "NotFoundError":
    case "OverconstrainedError":
      return MSG.micNotFound;
    case "NotReadableError":
    case "AbortError":
      return MSG.micBusy;
    default:
      return MSG.micUnavailable;
  }
}

function speechError(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed") return MSG.micDenied;
  if (code === "audio-capture") return MSG.micNotFound;
  if (code === "network") return MSG.sttNetwork;
  return MSG.sttUnavailable;
}

type Chunk = {
  rec: MediaRecorder;
  /** Entrega el audio a su lugar en la fila (null: no traía voz). */
  fill: (audio: Blob | null) => void;
  /** Vale la pena transcribirlo; sin decidir, lo cerró el navegador. */
  keep?: boolean;
};

/** Una sesión de dictado. Cada callback comprueba que su sesión siga siendo la actual. */
type Session = {
  live: boolean;
  queue: DictationQueue;
  /** Texto de la fila ya entregado al cuadro. */
  shown: string;
  interim: string;
  activity: number;
  stream?: MediaStream;
  ctx?: AudioContext;
  timers: number[];
  // navegador
  recog?: Recognition;
  base: number;
  committed: number;
  seen: number;
  restarts: number;
  lang: number;
  // servidor
  chunk?: Chunk;
  segmenter?: Segmenter;
  /** Siguió con el dictado del navegador; "failed": tampoco sirvió y no se vuelve a probar. */
  fallback?: "on" | "failed";
  /** Un aviso por sesión, no uno por trozo. */
  told: boolean;
};

export function useVoice(
  mode: Mode,
  handlers: {
    /** Lo dictado desde el último rebase: texto final y provisional (el provisional aún puede cambiar). */
    onText: (finals: string, interim: string) => void;
    /** Nivel 0..1 en cada cuadro (sin estado de React: no re-renderiza). */
    onLevel: (level: number) => void;
    onError: (message: string) => void;
    onInfo: (message: string) => void;
  },
) {
  const [state, setState] = useState<VoiceState>("idle");
  const [pending, setPending] = useState(0);
  const [failed, setFailed] = useState(0);
  const [problem, setProblem] = useState<DictationProblem | null>(null);
  const h = useRef(handlers);
  h.current = handlers;
  const run = useRef<Session | null>(null);
  const support = useMemo(() => voiceSupport(mode), [mode]);

  const emit = (s: Session) => run.current === s && h.current.onText(s.queue.text(), s.interim);

  /** Suelta el micrófono y el medidor. */
  const closeMic = (s: Session) => {
    s.timers.forEach((t) => clearInterval(t));
    s.timers = [];
    s.stream?.getTracks().forEach((t) => t.stop());
    s.stream = undefined;
    void s.ctx?.close().catch(() => undefined);
    s.ctx = undefined;
    if (run.current === s || !run.current) h.current.onLevel(0);
  };

  const finish = useCallback((s: Session) => {
    if (run.current !== s) return;
    run.current = null;
    s.live = false;
    closeMic(s);
    s.queue.close();
    setPending(0);
    setFailed(0);
    setProblem(null);
    setState("idle");
  }, []);

  /** Sin micrófono abierto: termina cuando no queda nada en camino; si algo falló, espera a que la persona decida. */
  const settle = (s: Session) => {
    if (run.current !== s || s.live || s.recog || s.chunk) return;
    if (s.queue.pending) setState("processing");
    else if (s.queue.failed) setState("failed");
    else finish(s);
  };

  /** Cierra el trozo en curso; su audio llega un instante después y ya tiene su lugar en la fila. */
  const closeChunk = (s: Session) => {
    const c = s.chunk;
    if (c?.rec.state !== "recording") return;
    c.keep ??= !!s.segmenter?.hadSpeech;
    if (!c.keep) c.fill(null);
    c.rec.stop();
  };

  /** Medidor (y, en modo servidor, el detector de pausas). Corre con intervalo: sigue aunque la pestaña no se vea. */
  const meter = (s: Session, stream: MediaStream, onFrame?: (rms: number, now: number) => void) => {
    const ac = new AudioContext();
    s.ctx = ac;
    void ac.resume().catch(() => undefined);
    const an = ac.createAnalyser();
    an.fftSize = 1024;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let level = 0;
    s.timers.push(
      window.setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        const rms = Math.sqrt(sum / buf.length);
        level = level * 0.5 + Math.min(1, rms * 6) * 0.5;
        h.current.onLevel(level);
        onFrame?.(rms, performance.now());
      }, 50),
    );
  };

  /** El micrófono o el reconocimiento fallaron: se deja de escuchar, pero lo ya dicho sigue su curso. */
  const fail = useCallback((s: Session, message: string) => {
    if (run.current !== s) return;
    h.current.onError(message);
    s.live = false;
    s.recog?.abort();
    s.recog = undefined;
    closeChunk(s);
    if (!s.chunk) closeMic(s);
    settle(s);
  }, []);

  const stop = useCallback(() => {
    const s = run.current;
    if (!s || !s.live) return;
    s.live = false;
    if (s.recog) {
      // Lo provisional que la persona ya vio se queda; lo que llegue después de detener no se inserta.
      keepInterim(s);
      s.recog.stop();
      s.timers.push(
        window.setTimeout(() => {
          s.recog?.abort();
          s.recog = undefined;
          closeMic(s);
          settle(s);
        }, 1_500),
      );
      return;
    }
    // Servidor: se cierra el último trozo y se espera a que terminen los que van en camino.
    setState("processing");
    closeChunk(s);
    if (!s.chunk) closeMic(s);
    settle(s);
  }, []);

  const keepInterim = (s: Session) => {
    if (!s.interim) return;
    const t = s.interim;
    s.interim = "";
    s.queue.append(t);
  };

  /** Deja de escuchar y entrega lo dictado con lo que falte por transcribir, para que siga sin este cuadro (null: no hay nada). */
  const detach = useCallback((): DictationQueue | null => {
    const s = run.current;
    if (!s) return null;
    s.live = false;
    s.queue.listen(null);
    keepInterim(s);
    run.current = null;
    s.recog?.abort();
    closeChunk(s);
    if (!s.chunk) closeMic(s);
    setPending(0);
    setFailed(0);
    setProblem(null);
    setState("idle");
    if (!s.queue.empty) return s.queue;
    s.queue.close();
    return null;
  }, []);

  const cancel = useCallback(() => {
    const s = run.current;
    if (!s) return;
    s.recog?.abort();
    if (s.chunk) {
      s.chunk.keep = false;
      if (s.chunk.rec.state === "recording") s.chunk.rec.stop();
    }
    finish(s);
  }, [finish]);

  /** Se queda con el texto que hay y suelta lo que falta. */
  const keep = useCallback(() => {
    const s = run.current;
    if (s && !s.live) s.queue.drop();
  }, []);

  const retry = useCallback(() => {
    const s = run.current;
    if (!s) return;
    s.told = false;
    s.queue.retry();
  }, []);

  /** La persona editó el texto: desde aquí solo cuenta lo que se dicte después. */
  const rebase = useCallback(() => {
    const s = run.current;
    if (!s) return;
    s.queue.rebase();
    s.shown = s.interim = "";
    // La frase en curso del navegador también se descarta: la persona ya decidió qué texto queda.
    s.base = s.committed = Math.max(s.seen, s.committed, s.base);
  }, []);

  const newSession = (queue = newQueue()): Session => {
    const s: Session = { live: true, queue, shown: "", interim: "", activity: Date.now(), timers: [], base: 0, committed: 0, seen: 0, restarts: 0, lang: 0, told: false };
    queue.listen({
      onChange: () => {
        if (run.current !== s) return;
        const text = queue.text();
        if (text !== s.shown) {
          s.shown = text;
          emit(s);
        }
        setPending(queue.waiting);
        setFailed(queue.failed);
        setProblem(queue.problem);
        settle(s);
      },
      onFailure: (kind, e) => run.current === s && onFailure(s, kind, e),
    });
    return s;
  };

  /** Lo que el servidor no pudo transcribir ya quedó guardado en la fila: aquí se decide si se sigue escuchando y cómo. */
  const onFailure = (s: Session, kind: DictationFailure, e: Error & { status?: number; code?: string }) => {
    if (kind === "session") return stop();
    if (kind === "wait" && e.code !== STT_CODE.provider) return;
    if (kind !== "reject" && e.status !== 403 && s.live && !s.recog && !s.fallback && recognitionCtor()) return toBrowser(s);
    if (kind === "wait") return;
    if (!s.told) {
      s.told = true;
      h.current.onError(e.message || MSG.sttUnavailable);
    }
    // El servidor no va a transcribir: seguir grabando solo juntaría audio que nadie lee.
    if (kind === "off" && !s.recog) stop();
  };

  const watchIdle = (s: Session) =>
    s.timers.push(
      window.setInterval(() => {
        if (run.current === s && s.live && Date.now() - s.activity > IDLE_MS) {
          h.current.onInfo(MSG.sttIdle);
          stop();
        }
      }, 1_000),
    );

  const startBrowser = (s: Session) => {
    const R = recognitionCtor()!;
    /** Si se llegó aquí porque el servidor no transcribía, se vuelve a grabar: lo dicho espera y no se pierde. */
    const broken = (message: string) => {
      if (run.current !== s || !s.live || !s.fallback) return fail(s, message);
      s.fallback = "failed";
      const r = s.recog;
      s.recog = undefined;
      r?.abort();
      closeMic(s);
      s.interim = "";
      void startServer(s);
    };
    const launch = () => {
      const r = new R();
      r.lang = DICTATION_LANGS[s.lang];
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
      s.base = s.committed = s.seen = 0;
      const startedAt = Date.now();
      let heard = false;
      r.onresult = (e) => {
        if (run.current !== s || !s.live) return;
        heard = true;
        s.activity = Date.now();
        s.seen = e.results.length;
        let interim = "";
        let finals = "";
        for (let i = Math.max(e.resultIndex, s.base); i < e.results.length; i++) {
          const res = e.results[i];
          const t = res[0]?.transcript ?? "";
          if (res.isFinal) {
            if (i >= s.committed) {
              s.committed = i + 1;
              finals = joinSegments(finals, t);
            }
          } else interim += ` ${t}`;
        }
        s.interim = interim.replace(/\s+/g, " ").trim();
        if (finals) s.queue.append(finals);
        emit(s);
      };
      r.onerror = (e) => {
        if (run.current !== s || e.error === "aborted" || e.error === "no-speech") return;
        if (e.error === "language-not-supported" && s.lang < DICTATION_LANGS.length - 1) {
          s.lang++; // se reintenta con la siguiente variante de español al terminar
          return;
        }
        broken(speechError(e.error));
      };
      r.onend = () => {
        if (run.current !== s) return;
        if (s.recog !== r) return;
        keepInterim(s);
        if (!s.live) {
          s.recog = undefined;
          closeMic(s);
          return settle(s);
        }
        // El navegador corta tras un silencio o cerca del minuto: se reanuda. Si corta sin oír nada una y otra vez, se para.
        s.restarts = !heard && Date.now() - startedAt < 1_500 ? s.restarts + 1 : 0;
        if (s.restarts > 4) return broken(MSG.sttUnavailable);
        try {
          launch();
        } catch {
          broken(MSG.sttUnavailable);
        }
      };
      s.recog = r;
      r.start();
    };
    try {
      launch(); // primero el reconocimiento: así no se pierde el inicio de la frase
    } catch (e) {
      return broken(micError(e));
    }
    watchIdle(s);
    // El medidor se abre en paralelo y no retrasa el reconocimiento; sin medidor el dictado sigue igual.
    navigator.mediaDevices
      .getUserMedia(AUDIO)
      .then((stream) => {
        if (run.current !== s || !s.live || !s.recog) return stream.getTracks().forEach((t) => t.stop());
        s.stream = stream;
        meter(s, stream);
      })
      .catch(() => undefined);
  };

  /** El servidor no transcribe: se deja de grabar y la misma sesión sigue con el reconocimiento del navegador. */
  const toBrowser = (s: Session) => {
    s.fallback = "on";
    closeChunk(s); // la frase que iba a la mitad también espera en la fila
    s.chunk = undefined;
    closeMic(s);
    s.activity = Date.now();
    h.current.onInfo(MSG.sttFallback);
    startBrowser(s);
  };

  const startServer = async (s: Session) => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(AUDIO);
    } catch (e) {
      return fail(s, micError(e));
    }
    if (run.current !== s || !s.live) return stream.getTracks().forEach((t) => t.stop());
    s.stream = stream;
    const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));

    const record = () => {
      const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
      rec.onstop = () => {
        const current = s.chunk === chunk;
        if (current) s.chunk = undefined;
        // Nadie pidió cerrarlo: se desconectó el micrófono o se quitó el permiso.
        const lost = chunk.keep === undefined;
        chunk.fill((chunk.keep ?? seg.hadSpeech) ? new Blob(parts, { type: rec.mimeType || mimeType || "audio/webm" }) : null);
        if (lost && run.current === s && s.live && current) {
          s.live = false;
          h.current.onError(MSG.sttMicLost);
        }
        if (current && !s.live) closeMic(s);
        settle(s);
      };
      rec.start();
      const chunk: Chunk = { rec, fill: s.queue.reserve() };
      s.chunk = chunk;
    };

    const seg = new Segmenter();
    s.segmenter = seg;
    try {
      record();
      seg.reset(performance.now());
      meter(s, stream, (rms, now) => {
        if (run.current !== s || !s.live) return;
        const verdict = seg.feed(rms, now);
        if (seg.speaking) s.activity = Date.now();
        if (!verdict || !s.chunk) return;
        // Corte en la pausa: se cierra este trozo y el siguiente empieza ya mismo sobre el mismo micrófono.
        s.chunk.keep = verdict === "cut";
        if (s.chunk.rec.state === "recording") s.chunk.rec.stop();
        if (heldFull()) {
          h.current.onInfo(MSG.sttFull);
          s.chunk = undefined;
          return stop();
        }
        record();
      });
    } catch (e) {
      return fail(s, micError(e));
    }
    watchIdle(s);
  };

  const start = useCallback(() => {
    if (run.current) return;
    if (!support.ok) return h.current.onError(support.reason);
    const s = newSession();
    run.current = s;
    setState("listening");
    if (mode === "browser") startBrowser(s);
    else void startServer(s);
  }, [mode, support]);

  /** Retoma un dictado que quedó pendiente en este chat: ya no se graba, se espera lo que falta. false: ya estaba completo. */
  const attach = useCallback((queue: DictationQueue): boolean => {
    const s = newSession(queue);
    s.live = false;
    run.current = s;
    s.shown = queue.text();
    emit(s);
    setPending(queue.waiting);
    setFailed(queue.failed);
    setProblem(queue.problem);
    settle(s);
    return run.current === s;
  }, []);

  return { state, pending, failed, problem, keep, retry, detach, attach, supported: support.ok, unsupportedReason: support.ok ? null : support.reason, start, stop, cancel, rebase };
}
