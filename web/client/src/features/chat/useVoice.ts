/**
 * Dictado: voz a texto en el cuadro del mensaje, en vivo (la persona revisa y envía con Enter).
 * - "browser": reconocimiento del navegador en español, continuo y con texto provisional; si el navegador lo corta
 *   (silencio largo, ~1 minuto de uso) se reanuda solo sin perder lo dicho.
 * - "server": graba y corta el audio en las pausas (shared/dictation.ts › Segmenter); cada trozo se transcribe en
 *   cuanto se cierra, en paralelo, y el texto se agrega en orden. El audio solo vive en memoria. Si el servidor no puede
 *   transcribir (sus proveedores fallan), la misma sesión sigue con el dictado del navegador sin perder lo ya dictado.
 *
 * El hook entrega lo dictado desde el último `rebase()` como (final, provisional); el cuadro decide dónde va.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CONTEXT_CHARS, DICTATION_LANGS, Segmenter, afterServerFailure, joinSegments } from "../../../../shared/dictation";
import { MSG } from "../../../../shared/messages";
import { ApiError, transcribe } from "../../api";

type Mode = "server" | "browser";
export type VoiceState = "idle" | "listening" | "processing";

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

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException("aborted", "AbortError"));
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new DOMException("aborted", "AbortError"))), { once: true });
  });

/** Transcribe un trozo; ante límite por minuto o red caída reintenta un par de veces con espera. */
async function transcribeChunk(audio: Blob, context: string, signal: AbortSignal): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await transcribe(audio, context, signal);
    } catch (e) {
      const retry = e instanceof ApiError && (e.status === 429 || e.status === 0) && attempt < 2;
      if (!retry) throw e;
      await wait(1_500 * (attempt + 1), signal);
    }
  }
}

type Chunk = { rec: MediaRecorder; keep: boolean };

/** Una sesión de dictado. Cada callback comprueba que su sesión siga siendo la actual. */
type Session = {
  live: boolean;
  finals: string;
  interim: string;
  activity: number;
  abort: AbortController;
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
  chain: Promise<void>;
  pending: number;
  errShown: boolean;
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
  const h = useRef(handlers);
  h.current = handlers;
  const run = useRef<Session | null>(null);
  const support = useMemo(() => voiceSupport(mode), [mode]);

  const emit = (s: Session) => run.current === s && h.current.onText(s.finals, s.interim);

  const finish = useCallback((s: Session) => {
    if (run.current !== s) return;
    run.current = null;
    s.live = false;
    s.timers.forEach((t) => clearInterval(t));
    s.stream?.getTracks().forEach((t) => t.stop());
    void s.ctx?.close().catch(() => undefined);
    h.current.onLevel(0);
    setPending(0);
    setState("idle");
  }, []);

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

  const fail = useCallback(
    (s: Session, message: string) => {
      if (run.current !== s) return;
      h.current.onError(message);
      s.abort.abort();
      s.recog?.abort();
      if (s.chunk?.rec.state === "recording") s.chunk.rec.stop();
      finish(s);
    },
    [finish],
  );

  const stop = useCallback(() => {
    const s = run.current;
    if (!s || !s.live) return;
    s.live = false;
    if (s.recog) {
      // Lo provisional que la persona ya vio se queda; lo que llegue después de detener no se inserta.
      if (s.interim) {
        s.finals = joinSegments(s.finals, s.interim);
        s.interim = "";
        emit(s);
      }
      s.recog.stop();
      s.timers.push(window.setTimeout(() => (s.recog?.abort(), finish(s)), 1_500));
      return;
    }
    // Servidor: se cierra el último trozo y se espera a que terminen los que van en camino.
    setState("processing");
    s.timers.forEach((t) => clearInterval(t));
    h.current.onLevel(0);
    const c = s.chunk;
    if (c && c.rec.state === "recording") {
      c.keep = !!s.segmenter?.hadSpeech;
      c.rec.stop();
    } else settle(s);
  }, [finish]);

  /** Servidor: termina cuando no queda grabación ni transcripción pendiente. */
  const settle = (s: Session) => {
    if (run.current === s && !s.live && !s.chunk && s.pending === 0) finish(s);
  };

  const cancel = useCallback(() => {
    const s = run.current;
    if (!s) return;
    s.finals = s.interim = "";
    s.abort.abort();
    s.recog?.abort();
    if (s.chunk) {
      s.chunk.keep = false;
      if (s.chunk.rec.state === "recording") s.chunk.rec.stop();
    }
    finish(s);
  }, [finish]);

  /** La persona editó el texto: desde aquí solo cuenta lo que se dicte después. */
  const rebase = useCallback(() => {
    const s = run.current;
    if (!s) return;
    s.finals = s.interim = "";
    // La frase en curso del navegador también se descarta: la persona ya decidió qué texto queda.
    s.base = s.committed = Math.max(s.seen, s.committed, s.base);
  }, []);

  useEffect(() => () => cancel(), [cancel]);

  const newSession = (): Session => ({ live: true, finals: "", interim: "", activity: Date.now(), abort: new AbortController(), timers: [], base: 0, committed: 0, seen: 0, restarts: 0, lang: 0, chain: Promise.resolve(), pending: 0, errShown: false });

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
        for (let i = Math.max(e.resultIndex, s.base); i < e.results.length; i++) {
          const res = e.results[i];
          const t = res[0]?.transcript ?? "";
          if (res.isFinal) {
            if (i >= s.committed) {
              s.finals = joinSegments(s.finals, t);
              s.committed = i + 1;
            }
          } else interim += ` ${t}`;
        }
        s.interim = interim.replace(/\s+/g, " ").trim();
        emit(s);
      };
      r.onerror = (e) => {
        if (run.current !== s || e.error === "aborted" || e.error === "no-speech") return;
        if (e.error === "language-not-supported" && s.lang < DICTATION_LANGS.length - 1) {
          s.lang++; // se reintenta con la siguiente variante de español al terminar
          return;
        }
        fail(s, speechError(e.error));
      };
      r.onend = () => {
        if (run.current !== s) return;
        if (s.interim) {
          s.finals = joinSegments(s.finals, s.interim);
          s.interim = "";
          emit(s);
        }
        if (!s.live) return finish(s);
        // El navegador corta tras un silencio o cerca del minuto: se reanuda. Si corta sin oír nada una y otra vez, se para.
        s.restarts = !heard && Date.now() - startedAt < 1_500 ? s.restarts + 1 : 0;
        if (s.restarts > 4) return fail(s, MSG.sttUnavailable);
        try {
          launch();
        } catch {
          fail(s, MSG.sttUnavailable);
        }
      };
      s.recog = r;
      r.start();
    };
    try {
      launch(); // primero el reconocimiento: así no se pierde el inicio de la frase
    } catch (e) {
      return fail(s, micError(e));
    }
    watchIdle(s);
    // El medidor se abre en paralelo y no retrasa el reconocimiento; sin medidor el dictado sigue igual.
    navigator.mediaDevices
      .getUserMedia(AUDIO)
      .then((stream) => {
        if (run.current !== s) return stream.getTracks().forEach((t) => t.stop());
        s.stream = stream;
        meter(s, stream);
      })
      .catch(() => undefined);
  };

  /** El servidor no transcribe: se deja de grabar y la misma sesión sigue con el reconocimiento del navegador. */
  const toBrowser = (s: Session) => {
    if (run.current !== s || s.recog) return;
    s.timers.forEach((t) => clearInterval(t));
    s.timers = [];
    const c = s.chunk;
    s.chunk = undefined;
    s.segmenter = undefined;
    if (c && c.rec.state === "recording") {
      c.keep = false;
      c.rec.stop();
    }
    s.stream?.getTracks().forEach((t) => t.stop());
    s.stream = undefined;
    void s.ctx?.close().catch(() => undefined);
    s.ctx = undefined;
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

    const send = (audio: Blob) => {
      s.pending++;
      setPending(s.pending);
      const job = transcribeChunk(audio, s.finals.slice(-CONTEXT_CHARS), s.abort.signal);
      job.catch(() => undefined); // se atiende en orden abajo
      s.chain = s.chain.then(async () => {
        try {
          const text = await job;
          if (run.current === s && text) {
            s.finals = joinSegments(s.finals, text);
            emit(s);
          }
        } catch (e) {
          if (run.current !== s || s.abort.signal.aborted) return;
          const next = afterServerFailure(e instanceof ApiError ? e.status : null, Boolean(recognitionCtor()));
          if (next === "stop") return fail(s, (e as Error).message || MSG.sttUnavailable);
          if (next === "browser" && s.live && !s.recog) return toBrowser(s);
          if (!s.errShown) {
            s.errShown = true; // un aviso por sesión, no uno por trozo
            h.current.onError((e as Error).message || MSG.sttUnavailable);
          }
        } finally {
          s.pending = Math.max(0, s.pending - 1);
          if (run.current === s) setPending(s.pending);
          settle(s);
        }
      });
    };

    const record = () => {
      const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
      const chunk: Chunk = { rec, keep: false };
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
      rec.onstop = () => {
        if (s.chunk === chunk) s.chunk = undefined;
        if (run.current === s && chunk.keep && parts.length) send(new Blob(parts, { type: rec.mimeType || mimeType || "audio/webm" }));
        settle(s);
      };
      rec.start();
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
        s.chunk.rec.stop();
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

  return { state, pending, supported: support.ok, unsupportedReason: support.ok ? null : support.reason, start, stop, cancel, rebase };
}
