import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { composeDictation } from "../../../../shared/dictation";
import { formatCount } from "../../../../shared/limits";
import { MSG } from "../../../../shared/messages";
import type { Attachment, PermissionMode } from "../../../../shared/protocol";
import { LIMITS } from "../../../../shared/schemas";
import { ARCHIVE_EXT, archiveKind } from "../../../../shared/archives";
import { VIDEO } from "../../../../shared/video";
import { ApiError, api, uploadFile } from "../../api";
import { getFile, seedFile } from "../../fileCache";
import { Tooltip } from "../../ui/floating";
import { Icon, kindIcon } from "../../ui/icons";
import { IconButton, Spinner, formatBytes, useToast } from "../../ui/primitives";
import { SignaturePad } from "../documents/SignaturePad";
import { optimizeImage } from "./optimize";
import { PermissionPicker } from "./PermissionPicker";
import { useVoice } from "./useVoice";
import type { DictationProblem } from "./dictationQueue";
import { openDictations, parkDictation, sessionLost, takeDictation } from "./dictationStore";
import { FileThumb, lookOf } from "./FileThumb";
import { TrimDialog } from "./video/TrimDialog";
import { VideoError, isVideo, prepareVideo, withoutAudio, type VideoProgress } from "./video/video";

type Pending = {
  key: string;
  file: File;
  progress: number;
  status: "preparing" | "uploading" | "done" | "error";
  optimized?: boolean;
  att?: Attachment;
  error?: string;
  /** false: reintentar no cambia nada (formato rechazado); no se ofrece. */
  retryable?: boolean;
  thumb?: string;
  /** Copia que guardó el servidor cuando convirtió la imagen (HEIC, TIFF…): es de la caché, no se libera aquí. */
  convertedUrl?: string;
  ctrl: AbortController;
  /** Un video: se comprime aquí antes de subirlo y se puede seguir usando el chat mientras tanto. */
  video?: {
    progress?: VideoProgress;
    /** El comprimido, con su sonido si lo tiene. */
    full?: File;
    audio?: boolean;
    lostAudio?: boolean;
    mute?: boolean;
    trim?: { start: number; end: number };
    /** Dura más de lo permitido: espera a que la persona lo recorte. */
    long?: { seconds: number; max: number };
  };
};

/** Un video que todavía se está preparando no impide enviar lo demás: se queda en el cuadro para el siguiente mensaje. */
const brewing = (p: Pending) => Boolean(p.video) && (p.status === "preparing" || p.status === "uploading" || Boolean(p.video?.long));

export type ComposerHandle = { addFiles: (files: File[]) => void; setText: (t: string) => void; focus: () => void };

/** Dónde va el dictado: lo que había antes y después del cursor al empezar (o al último cambio de la persona). */
type Anchor = { before: string; after: string; original: string; edited: boolean };

const PROBLEM: Record<Exclude<DictationProblem, "busy">, string> = { server: "El servidor no responde", provider: "La transcripción no responde", session: "Tu sesión venció" };
const parts = (n: number) => `${n} ${n === 1 ? "parte" : "partes"}`;

/** Qué pasa con el dictado, en una línea. */
function dictationStatus(v: Pick<ReturnType<typeof useVoice>, "state" | "pending" | "failed" | "problem">, sendAfter: boolean): string {
  if (v.state === "failed") return `No pude transcribir ${parts(v.failed)} de tu dictado`;
  const why = v.problem && v.problem !== "busy" && v.pending ? (v.problem === "server" && !navigator.onLine ? "Sin internet" : PROBLEM[v.problem]) : null;
  if (v.state === "listening") return why ? `${why}: sigo escuchando · ${parts(v.pending)} en espera` : v.pending > 0 ? "Escuchando · transcribiendo…" : "Escuchando";
  const then = sendAfter ? " · se envía al terminar" : "";
  return (why ? `${why}: ${parts(v.pending)} en espera` : v.pending > 1 ? `Transcribiendo · faltan ${parts(v.pending)}` : "Terminando de transcribir…") + then;
}

const WAVE = 18;
const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const SHORTCUT = `${MOD}+Shift+Espacio`;

export function Composer({ ref, owner, chatId, visit, busy, onSend, onStop, stt, maxUploadMb, onOpen, placeholder, mode, onMode }: { mode: PermissionMode; onMode: (m: PermissionMode) => void; ref?: Ref<ComposerHandle>; /** De quién es lo dictado. */ owner: string; chatId: string | null; /** Cambia cada vez que se abre un chat: así el id que recibe un chat nuevo no se toma por otro chat. */ visit: number; busy: boolean; onSend: (text: string, atts: Attachment[]) => Promise<boolean>; onStop: () => void; stt: "server" | "browser"; maxUploadMb: number; onOpen: (a: Attachment) => void; placeholder: string }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const bars = useRef<HTMLSpanElement>(null);
  const wave = useRef<HTMLSpanElement>(null);
  const levels = useRef<number[]>(Array<number>(WAVE).fill(0));
  const clock = useRef<HTMLSpanElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);
  const caretAt = useRef<number | null>(null);
  /** Pidió enviar mientras dictaba: sale cuando el texto esté completo. */
  const [sendAfter, setSendAfter] = useState(false);
  /** Tramo provisional del dictado [inicio, fin) dentro del texto: se resalta hasta que se confirma. */
  const [mark, setMark] = useState<[number, number] | null>(null);
  const [signing, setSigning] = useState(false);
  /** El video que se está recortando. */
  const [trimming, setTrimming] = useState<string | null>(null);
  const toast = useToast();

  const voice = useVoice(stt, {
    onText: useCallback((finals: string, interim: string) => {
      const a = anchor.current;
      if (!a) return;
      const c = composeDictation({ before: a.before, after: a.after, finals, interim });
      caretAt.current = c.caret;
      setText(c.value);
      setMark(c.interimEnd > c.interimStart ? [c.interimStart, c.interimEnd] : null);
    }, []),
    onLevel: useCallback((level: number) => {
      // Directo al DOM: el medidor no re-renderiza el compositor en cada cuadro.
      const k = [0.55, 1, 0.75, 0.9, 0.6];
      if (bars.current) Array.from(bars.current.children).forEach((c, i) => ((c as HTMLElement).style.transform = `scaleY(${0.22 + level * k[i] * 1.7})`));
      const l = levels.current;
      l.shift();
      l.push(level);
      if (wave.current) Array.from(wave.current.children).forEach((c, i) => ((c as HTMLElement).style.transform = `scaleY(${0.12 + Math.min(1, l[i] * 1.4) * 0.88})`));
    }, []),
    onError: useCallback((m: string) => toast("error", m), [toast]),
    onInfo: useCallback((m: string) => toast("info", m), [toast]),
  });

  /** La persona escribió o movió el cursor durante el dictado: lo siguiente va ahí y lo ya visto queda fijo. */
  const reanchor = (value: string, caret: number) => {
    const a = anchor.current;
    if (!a) return;
    anchor.current = { before: value.slice(0, caret), after: value.slice(caret), original: a.original, edited: true };
    caretAt.current = caret;
    voice.rebase();
    setMark(null);
  };

  const startVoice = () => {
    if (!voice.supported) return toast("error", voice.unsupportedReason ?? MSG.sttUnavailable);
    const el = area.current;
    const from = el?.selectionStart ?? text.length;
    const to = el?.selectionEnd ?? text.length;
    anchor.current = { before: text.slice(0, from), after: text.slice(to), original: text, edited: false };
    caretAt.current = from;
    el?.focus();
    voice.start();
  };

  /** Cancelar deja el texto como estaba (o como lo dejó la persona si lo editó mientras dictaba). */
  const cancelVoice = () => {
    const a = anchor.current;
    setSendAfter(false);
    // Ya no se graba y solo falta decidir qué hacer con lo que falló: el texto que sí salió se queda.
    if (voice.state === "failed") return voice.keep();
    voice.cancel();
    if (a) setText(a.edited ? a.before + a.after : a.original);
    anchor.current = null;
    setMark(null);
  };

  const toggleVoice = () => (voice.state === "idle" ? startVoice() : voice.state === "listening" ? voice.stop() : undefined);
  const keys = useRef({ toggleVoice, cancelVoice, state: voice.state });
  keys.current = { toggleVoice, cancelVoice, state: voice.state };

  // Atajo para dictar desde cualquier parte y Esc para cancelar mientras se dicta.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "Space") {
        e.preventDefault();
        keys.current.toggleVoice();
      } else if (e.key === "Escape" && keys.current.state !== "idle") {
        e.preventDefault();
        keys.current.cancelVoice();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Cada dictado es del chat donde se dijo: al cambiar de chat, salir de esta página o vencer la sesión, lo que falta espera
  // en memoria con su texto (dictationStore.ts) y vuelve al cuadro al abrir ese chat.
  const latest = useRef({ text, sendAfter });
  latest.current = { text, sendAfter };
  const place = useRef({ chatId, visit });
  const leaveChat = () => {
    const a = anchor.current;
    const queue = voice.detach();
    if (!queue || !a) return;
    toast("info", sessionLost() ? MSG.sttSession : latest.current.sendAfter ? MSG.sttParkedUnsent : MSG.sttParked);
    parkDictation({ owner, chat: place.current.chatId, before: a.before, after: a.after, queue });
    anchor.current = null;
    caretAt.current = null;
    latest.current = { text: "", sendAfter: false };
    setSendAfter(false);
    setMark(null);
    setText("");
  };
  const enterChat = () => {
    const p = takeDictation(place.current.chatId);
    if (!p) return;
    const own = latest.current.text;
    const after = p.after + (own.trim() ? `\n\n${own}` : "");
    anchor.current = { before: p.before, after, original: p.before + after, edited: true };
    if (!voice.attach(p.queue)) anchor.current = null;
  };
  const moves = useRef({ leaveChat, enterChat });
  moves.current = { leaveChat, enterChat };
  useEffect(() => {
    openDictations(owner);
    moves.current.enterChat();
    return () => moves.current.leaveChat();
  }, [owner]);
  useEffect(() => {
    const was = place.current;
    if (was.chatId === chatId) return void (place.current = { chatId, visit });
    if (was.chatId === null && was.visit === visit) return void (place.current = { chatId, visit }); // el chat nuevo recibió su id
    moves.current.leaveChat();
    place.current = { chatId, visit };
    moves.current.enterChat();
  }, [chatId, visit]);

  // Reloj del dictado (directo al DOM): cuenta mientras se escucha.
  const dictating = voice.state !== "idle";
  const listening = voice.state === "listening";
  useEffect(() => {
    if (!listening) return;
    const t0 = Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - t0) / 1000);
      if (clock.current) clock.current.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };
    tick();
    const t = window.setInterval(tick, 500);
    return () => clearInterval(t);
  }, [listening]);

  // Cursor al final de lo dictado y resaltado alineado con el cuadro.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    if (anchor.current && caretAt.current !== null && document.activeElement === el && el.selectionStart === el.selectionEnd) el.setSelectionRange(caretAt.current, caretAt.current);
    const m = mirror.current;
    if (m) {
      m.style.paddingRight = `${6 + el.offsetWidth - el.clientWidth}px`;
      m.scrollTop = el.scrollTop;
    }
  }, [text, mark]);

  // Alto automático del cuadro (hasta 40% de la ventana).
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);

  // `pendingRef` va al día sin esperar a que React pinte: dos videos que se eligen juntos se cuentan bien.
  const patch = (key: string, p: Partial<Pending>) => {
    pendingRef.current = pendingRef.current.map((x) => (x.key === key ? { ...x, ...p } : x));
    setPending((list) => list.map((x) => (x.key === key ? { ...x, ...p } : x)));
  };
  const patchVideo = (key: string, v: Partial<NonNullable<Pending["video"]>>) => patch(key, { video: { ...pendingRef.current.find((x) => x.key === key)?.video, ...v } });

  /** Optimiza (si es imagen grande) y sube; si se detiene o se cae la red, reintenta una vez sola. */
  const upload = useCallback(
    async (key: string, original: File, ctrl: AbortController) => {
      patch(key, { status: "preparing", progress: 0, error: undefined, retryable: undefined });
      // Un comprimido (rar, 7z, gzip, tar…) se reconoce por sus primeros bytes y no llega a subirse. El ZIP lo decide el
      // servidor: Word, Excel y las apps de Apple son ZIP por dentro.
      const arch = archiveKind(new Uint8Array(await original.slice(0, 512).arrayBuffer()));
      if (arch) {
        const ext = /\.([a-z0-9]{1,8})$/i.exec(original.name)?.[1].toLowerCase();
        const message = MSG.fileArchive(original.name, arch, ext && !(ARCHIVE_EXT as readonly string[]).includes(ext) ? ext : undefined);
        patch(key, { status: "error", error: message, retryable: false });
        toast("error", message);
        return;
      }
      let ready: { file: File; optimized: boolean } | null = null;
      if (await isVideo(original).catch(() => false)) {
        const mine = pendingRef.current.find((x) => x.key === key);
        if (!mine || ctrl.signal.aborted) return;
        if (pendingRef.current.filter((x) => x.key !== key && x.status !== "error" && (x.video || x.att?.kind === "video")).length >= VIDEO.perMessage) {
          patch(key, { status: "error", error: MSG.tooManyVideos, retryable: false });
          toast("error", `${original.name}: ${MSG.tooManyVideos}`);
          return;
        }
        patchVideo(key, { long: undefined, progress: { stage: "waiting" } });
        try {
          const { seconds } = await api.videoLimit();
          const v = await prepareVideo(original, { mb: maxUploadMb, seconds }, mine.video?.trim, ctrl.signal, (progress) => patchVideo(key, { progress }));
          if (v) {
            patchVideo(key, { progress: undefined, full: v.file, audio: v.audio, lostAudio: v.lostAudio });
            const mute = pendingRef.current.find((x) => x.key === key)?.video?.mute;
            ready = { file: mute && v.audio ? await withoutAudio(v.file, ctrl.signal) : v.file, optimized: v.compressed };
          } else patch(key, { video: undefined });
        } catch (e) {
          if (ctrl.signal.aborted) return;
          const known = e instanceof VideoError || e instanceof ApiError ? (e as Error).message : MSG.videoFailed(original.name);
          const long = e instanceof VideoError ? e.long : undefined;
          patch(key, { status: "error", error: known, retryable: !(e instanceof VideoError) || e.retryable });
          patchVideo(key, { progress: undefined, long });
          if (!long) toast("error", known);
          return;
        }
      }
      const { file, optimized } = ready ?? (await optimizeImage(original).catch(() => ({ file: original, optimized: false })));
      if (ctrl.signal.aborted) return;
      if (file.size > maxUploadMb * 1024 * 1024) {
        patch(key, { status: "error", error: MSG.fileTooBig(maxUploadMb) });
        return;
      }
      patch(key, { status: "uploading", optimized });
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const att = await uploadFile(file, (r) => patch(key, { progress: r }), ctrl.signal);
          // Si el servidor convirtió la imagen (HEIC, TIFF…), lo guardado ya no es este archivo: se pide ya convertido.
          if (att.note && att.kind === "image") void getFile(att.id).then((e) => patch(key, { convertedUrl: e.url }), () => undefined);
          else seedFile(att.id, file); // el visor abre al instante, sin volver a descargar
          patch(key, { status: "done", att, progress: 1 });
          return;
        } catch (e) {
          if (ctrl.signal.aborted) return;
          const retryable = e instanceof ApiError && e.status === 0;
          if (retryable && attempt === 0) {
            patch(key, { progress: 0 });
            continue;
          }
          patch(key, { status: "error", error: (e as Error).message, retryable: !(e instanceof ApiError) || e.status === 0 || e.status >= 500 });
          // Los mensajes de archivo ya dicen cuál es («nombre»): no se repite.
          toast("error", (e as Error).message.includes(original.name) ? (e as Error).message : `${original.name}: ${(e as Error).message}`);
          return;
        }
      }
    },
    [maxUploadMb, toast],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      let room = LIMITS.attachments - pendingRef.current.filter((p) => p.status !== "error").length;
      const added: Pending[] = [];
      for (const file of files) {
        if (room <= 0) {
          toast("error", MSG.tooManyAttachments);
          break;
        }
        room--;
        const thumb = /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/.test(file.type) ? URL.createObjectURL(file) : undefined;
        added.push({ key: crypto.randomUUID(), file, progress: 0, status: "preparing", thumb, ctrl: new AbortController() });
      }
      if (!added.length) return;
      pendingRef.current = [...pendingRef.current, ...added];
      setPending((p) => [...p, ...added]);
      for (const a of added) void upload(a.key, a.file, a.ctrl);
    },
    [toast, upload],
  );

  const retry = (p: Pending) => {
    const ctrl = new AbortController();
    patch(p.key, { ctrl });
    void upload(p.key, p.file, ctrl);
  };

  /** Con o sin sonido. Mientras se comprime solo se anota; ya listo, se cambia en un instante y se sube de nuevo. */
  const toggleSound = async (p: Pending) => {
    const mute = !p.video?.mute;
    patchVideo(p.key, { mute });
    if (p.status !== "done" || !p.video?.full) return;
    const ctrl = new AbortController();
    patch(p.key, { ctrl, status: "uploading", progress: 0 });
    try {
      const file = mute ? await withoutAudio(p.video.full, ctrl.signal) : p.video.full;
      const att = await uploadFile(file, (r) => patch(p.key, { progress: r }), ctrl.signal);
      seedFile(att.id, file);
      patch(p.key, { status: "done", att, progress: 1 });
    } catch (e) {
      if (ctrl.signal.aborted) return;
      // Sigue valiendo el que ya estaba subido.
      patch(p.key, { status: "done" });
      patchVideo(p.key, { mute: !mute });
      toast("error", e instanceof ApiError ? e.message : MSG.videoFailed(p.file.name));
    }
  };

  // Cerrar la página corta la compresión: el navegador pregunta antes.
  const compressing = pending.some((p) => p.video?.progress);
  useEffect(() => {
    if (!compressing) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [compressing]);
  // Al salir del chat no queda ningún codificador trabajando.
  useEffect(() => () => pendingRef.current.forEach((p) => p.video?.progress && p.ctrl.abort()), []);

  useImperativeHandle(ref, () => ({ addFiles, setText: (t) => setText(t), focus: () => area.current?.focus() }), [addFiles]);

  const removePending = (key: string) =>
    setPending((p) => {
      const x = p.find((i) => i.key === key);
      x?.ctrl.abort();
      if (x?.thumb) URL.revokeObjectURL(x.thumb);
      return p.filter((i) => i.key !== key);
    });

  const working = pending.some((p) => (p.status === "uploading" || p.status === "preparing") && !brewing(p));
  const ready = pending.filter((p) => p.status === "done" && p.att).map((p) => p.att!);
  const tooLong = text.length > LIMITS.messageChars;
  const canSend = !busy && !working && !tooLong && (text.trim().length > 0 || ready.length > 0);
  const showCount = text.length >= 1_000;
  const nearLimit = text.length > LIMITS.messageChars * 0.9;

  const submit = () => {
    if (tooLong) return toast("error", MSG.messageTooLong);
    if (voice.state === "failed") return toast("error", MSG.sttPending);
    // Dictando: se termina de transcribir lo dicho y se envía apenas quede listo.
    if (voice.state !== "idle") {
      setSendAfter(true);
      voice.stop();
      return;
    }
    if (busy && (text.trim() || ready.length)) return toast("info", MSG.busyConversation);
    if (!canSend) return;
    const sent = { text, pending: pending.filter((p) => !brewing(p)) };
    const gone = new Set(sent.pending.map((p) => p.key));
    const later = pending.length > gone.size;
    void onSend(text.trim(), ready).then((ok) => {
      if (ok) return sent.pending.forEach((p) => p.thumb && URL.revokeObjectURL(p.thumb));
      // No se envió (sin cupo, sin conexión): vuelve lo escrito, salvo que la persona ya esté escribiendo otra cosa.
      setText((t) => t || sent.text);
      setPending((p) => (p.some((x) => !brewing(x)) ? p : [...sent.pending, ...p]));
    });
    setText("");
    setPending((p) => p.filter((x) => !gone.has(x.key)));
    if (later) toast("info", MSG.videoPending);
  };

  // Fin del dictado: lo provisional ya quedó como texto; si la persona pidió enviar, se envía ahora.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const dictated = useRef(false);
  useEffect(() => {
    if (dictating) return void (dictated.current = true);
    if (!dictated.current) return;
    dictated.current = false;
    anchor.current = null;
    caretAt.current = null;
    setMark(null);
    if (latest.current.sendAfter) {
      setSendAfter(false);
      submitRef.current();
    }
  }, [dictating]);
  // Falta una parte: un mensaje incompleto no sale solo.
  const incomplete = voice.state === "failed" && sendAfter;
  useEffect(() => {
    if (!incomplete) return;
    setSendAfter(false);
    toast("error", MSG.sttIncomplete);
  }, [incomplete, toast]);

  const status = (p: Pending) => {
    if (p.status === "error") return p.error ?? MSG.internal;
    const at = p.video?.progress;
    if (at?.stage === "waiting") return "En turno para comprimir";
    if (at?.stage === "working") return at.ratio ? `Comprimiendo ${Math.floor(at.ratio * 100)}%${at.left !== null ? ` · falta ${at.left < 50 ? `${Math.max(5, Math.ceil(at.left / 5) * 5)} s` : `${Math.ceil(at.left / 60)} min`}` : ""}` : "Revisando el video…";
    if (p.status === "preparing") return "Preparando…";
    if (p.status === "uploading") return `Subiendo ${Math.round(p.progress * 100)}%`;
    return `${formatBytes(p.att?.size ?? p.file.size)}${p.video ? (p.optimized && p.file.size > (p.att?.size ?? 0) ? ` de ${formatBytes(p.file.size)}` : "") : p.optimized ? " · optimizada" : ""}${p.video?.lostAudio ? " · sin sonido: su formato no se pudo conservar" : ""}${p.att?.note ? ` · ${p.att.note}` : ""}`;
  };

  const ratioOf = (p: Pending) => (p.video?.progress?.stage === "working" ? p.video.progress.ratio : 0);
  /** El dictado espera por algo que no depende de la persona, o le falta una parte. */
  const stuck = voice.state === "failed" || (voice.pending > 0 && voice.problem !== null && voice.problem !== "busy");
  const trimmed = pending.find((p) => p.key === trimming);

  return (
    <div className={`composer ${dictating ? "is-listening" : ""}`}>
      {dictating && (
        <div className={`dictation dictation--${voice.state} ${stuck ? "is-stuck" : ""}`} role="status" aria-live="polite">
          <span className="dictation__dot" aria-hidden="true" />
          <span className="dictation__label">{dictationStatus(voice, sendAfter)}</span>
          <span className="dictation__wave" ref={wave} aria-hidden="true">
            {Array.from({ length: WAVE }, (_, i) => (
              <span key={i} />
            ))}
          </span>
          <span className="dictation__time" ref={clock} aria-hidden="true" />
          <span className="dictation__spacer" />
          {stuck && !listening ? (
            <>
              <button
                type="button"
                className="dictation__btn"
                onClick={() => {
                  setSendAfter(false);
                  voice.keep();
                }}
              >
                Dejar así
              </button>
              <button type="button" className="dictation__btn dictation__btn--primary" onClick={voice.retry}>
                Reintentar
              </button>
            </>
          ) : (
            <>
              <button type="button" className="dictation__btn" onClick={cancelVoice}>
                Cancelar
              </button>
              <button type="button" className="dictation__btn dictation__btn--primary" onClick={() => voice.stop()} disabled={!listening}>
                Listo
              </button>
            </>
          )}
        </div>
      )}
      {pending.length > 0 && (
        <div className="composer__files">
          {pending.map((p) => (
            <div key={p.key} className={`chip chip--${p.status} ${p.video ? "chip--video" : ""}`}>
              <button type="button" className="chip__body" onClick={() => p.att && onOpen(p.att)} disabled={!p.att} title={p.error ?? p.file.name}>
                {p.thumb || p.convertedUrl ? (
                  <img src={p.convertedUrl ?? p.thumb} alt="" className="chip__thumb" decoding="async" />
                ) : p.att && p.status === "done" && lookOf(p.att) !== "icon" && lookOf(p.att) !== "web" ? (
                  <FileThumb att={p.att} size="chip" />
                ) : (
                  <span className="chip__icon">
                    <Icon name={kindIcon(p.att?.kind ?? (p.video ? "video" : "file"))} size={18} />
                  </span>
                )}
                <span className="chip__meta">
                  <span className="chip__name">{p.att?.name ?? p.file.name}</span>
                  <span className="chip__sub">{status(p)}</span>
                </span>
              </button>
              {(p.status === "uploading" || p.status === "preparing") && <span className={`chip__bar ${p.status === "preparing" && !ratioOf(p) ? "is-indeterminate" : ""}`} style={p.status === "uploading" || ratioOf(p) ? { transform: `scaleX(${Math.max(0.02, p.status === "uploading" ? p.progress : ratioOf(p))})` } : undefined} />}
              {p.video?.long && (
                <button type="button" className="chip__retry" onClick={() => setTrimming(p.key)}>
                  Recortar
                </button>
              )}
              {p.video && p.status !== "error" && p.status !== "uploading" && p.video.audio !== false && (
                <button type="button" className="chip__retry" onClick={() => void toggleSound(p)} aria-pressed={Boolean(p.video.mute)}>
                  {p.video.mute ? "Poner sonido" : "Quitar sonido"}
                </button>
              )}
              {p.status === "error" && p.retryable !== false && (
                <button type="button" className="chip__retry" onClick={() => retry(p)}>
                  <Icon name="refresh" size={12} /> {MSG.uploadRetry}
                </button>
              )}
              <button type="button" className="chip__remove" aria-label={`Quitar ${p.file.name}`} onClick={() => removePending(p.key)}>
                <Icon name="x" size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {trimmed?.video?.long && (
        <TrimDialog
          file={trimmed.file}
          seconds={trimmed.video.long.seconds}
          max={trimmed.video.long.max}
          onClose={() => setTrimming(null)}
          onDone={(trim) => {
            setTrimming(null);
            patchVideo(trimmed.key, { trim });
            retry(trimmed);
          }}
        />
      )}
      <div className="composer__row">
        <IconButton icon="paperclip" label="Adjuntar evidencia" onClick={() => fileInput.current?.click()} />
        <IconButton icon="signature" label="Dibujar mi firma" onClick={() => setSigning(true)} />
        <SignaturePad open={signing} onClose={() => setSigning(false)} onDone={(f) => addFiles([f])} />
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <div className="composer__field">
          {mark && (
            // Copia invisible del texto detrás del cuadro: solo pinta el resaltado de lo provisional.
            <div ref={mirror} className="composer__mirror" aria-hidden="true">
              {text.slice(0, mark[0])}
              <mark>{text.slice(mark[0], mark[1])}</mark>
              {text.slice(mark[1])}
              {" "}
            </div>
          )}
          <textarea
            ref={area}
            className="composer__input"
            rows={1}
            value={text}
            placeholder={voice.state === "listening" ? "Habla, te escucho…" : placeholder}
            onChange={(e) => {
              setText(e.target.value);
              // Lo que la persona escribe o borra manda sobre el dictado.
              if (anchor.current) reanchor(e.target.value, e.target.selectionStart);
            }}
            onSelect={(e) => {
              // Si mueve el cursor mientras dicta, lo siguiente se dicta ahí.
              const el = e.currentTarget;
              if (anchor.current && dictating && el.selectionStart === el.selectionEnd && el.selectionStart !== caretAt.current) reanchor(el.value, el.selectionStart);
            }}
            onScroll={(e) => {
              if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length) {
                e.preventDefault();
                addFiles(files);
                return;
              }
              // Texto muy largo (un log, un correo completo): se adjunta como archivo; el modelo lo lee igual.
              const pasted = e.clipboardData.getData("text/plain");
              if (pasted.length > LIMITS.pasteAsFileChars) {
                e.preventDefault();
                const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
                addFiles([new File([pasted], `texto-pegado-${stamp}.txt`, { type: "text/plain" })]);
                toast("info", MSG.pastedAsFile);
              }
            }}
            aria-label="Mensaje"
            aria-invalid={tooLong}
          />
        </div>
        <div className="composer__actions">
          <PermissionPicker mode={mode} onChange={onMode} />
          <Tooltip text={!voice.supported ? (voice.unsupportedReason ?? MSG.sttUnavailable) : voice.state === "listening" ? `Detener dictado (${SHORTCUT})` : dictating ? "Falta terminar el dictado anterior" : `Dictar por voz (${SHORTCUT})`}>
            <button type="button" className={`mic mic--${voice.state} ${voice.supported ? "" : "is-unavailable"}`} onClick={toggleVoice} disabled={dictating && !listening} aria-disabled={!voice.supported} aria-label="Dictar por voz" aria-keyshortcuts={`${MOD === "⌘" ? "Meta" : "Control"}+Shift+Space`} aria-pressed={voice.state === "listening"}>
              {voice.state === "processing" ? (
                <Spinner size={16} />
              ) : voice.state === "listening" ? (
                <span className="mic__bars" ref={bars} aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
              ) : (
                <Icon name="mic" size={18} />
              )}
            </button>
          </Tooltip>
          {busy ? (
            <Tooltip text="Detener respuesta">
              <button type="button" className="send send--stop" onClick={onStop} aria-label="Detener respuesta">
                <Icon name="stop" size={16} />
              </button>
            </Tooltip>
          ) : (
            <button type="button" className="send" onClick={submit} disabled={!canSend} aria-label="Enviar">
              <Icon name="send" size={18} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
      <div className="composer__foot">
        {dictating ? (
          <p className="composer__hint">
            <kbd>Esc</kbd> cancela · <kbd>Enter</kbd> envía al terminar · Di «punto y aparte» o «nueva línea»{stt === "browser" ? " · Lo resaltado aún puede cambiar." : "."}
          </p>
        ) : (
          <p className="composer__hint">
            <kbd>Enter</kbd> envía · <kbd>Shift</kbd> + <kbd>Enter</kbd> nueva línea · <kbd>{MOD}</kbd> + <kbd>Shift</kbd> + <kbd>Espacio</kbd> dicta · {mode === "total" ? "Acceso total: solo pide permiso para borrar." : "Pide permiso para borrar y para lo que tenga riesgo."}
          </p>
        )}
        {showCount && (
          <span className={`composer__count ${nearLimit ? "is-warn" : ""} ${tooLong ? "is-over" : ""}`} aria-live="polite">
            {formatCount(text.length)} / {formatCount(LIMITS.messageChars)}
          </span>
        )}
      </div>
    </div>
  );
}
