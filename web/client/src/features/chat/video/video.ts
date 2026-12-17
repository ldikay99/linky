/**
 * Videos que se adjuntan: se comprimen en un hilo aparte antes de subirlos, de a uno para no acaparar el equipo. El original no sale
 * del equipo ni se toca: si algo falla o se cancela, sigue donde estaba y se puede reintentar.
 */
import { MSG } from "../../../../../shared/messages";
import { VIDEO, maybeVideo } from "../../../../../shared/video";
import type { Trim, VideoDone, VideoFailure, WorkerAsk, WorkerSays } from "./compress.worker";

/** Sin avanzar en este tiempo, algo se colgó (un codificador del equipo que no responde). */
const STALL_MS = 60_000;

export type VideoProgress = { stage: "waiting" } | { stage: "working"; ratio: number; /** Segundos que faltan, cuando ya se puede calcular. */ left: number | null };
export type ReadyVideo = Omit<VideoDone, "bytes" | "ext"> & { file: File };

/** No se pudo preparar el video; el mensaje dice qué hacer. `retryable`: volver a intentar puede servir. */
export class VideoError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** Dura más de lo permitido: se puede recortar aquí mismo. */
    readonly long?: { seconds: number; max: number },
  ) {
    super(message);
  }
}

export async function isVideo(file: File): Promise<boolean> {
  return !file.type.startsWith("image/") && maybeVideo(new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
}

let last: Promise<unknown> = Promise.resolve();
/** Un video a la vez; los demás esperan su turno. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = last.then(run, run);
  last = mine.catch(() => undefined);
  return mine;
}

const aborted = () => new DOMException("Cancelado", "AbortError");

/** Un hilo por trabajo: cancelar es apagarlo, y con él el codificador y su memoria. */
function work(ask: WorkerAsk, signal: AbortSignal, onRatio?: (r: number) => void): Promise<VideoDone> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const worker = new Worker(new URL("./compress.worker.ts", import.meta.url), { type: "module" });
    let heard = Date.now();
    const end = (fn: () => void) => {
      clearInterval(watch);
      signal.removeEventListener("abort", stop);
      worker.terminate();
      fn();
    };
    const stop = () => end(() => reject(aborted()));
    const watch = setInterval(() => Date.now() - heard > STALL_MS && end(() => reject({ type: "fail", code: "failed" })), 5_000);
    signal.addEventListener("abort", stop);
    worker.onmessage = ({ data }: MessageEvent<WorkerSays>) => {
      heard = Date.now();
      if (data.type === "progress") onRatio?.(data.ratio);
      else if (data.type === "done") end(() => resolve(data));
      else end(() => reject(data));
    };
    worker.onerror = () => end(() => reject({ type: "fail", code: "failed" }));
    worker.postMessage(ask);
  });
}

const named = (file: File, r: VideoDone) => new File([r.bytes], `${file.name.replace(/\.[a-z0-9]{1,8}$/i, "")}.${r.ext}`, { type: `video/${r.ext}`, lastModified: file.lastModified });

function explain(file: File, maxMb: number, maxSeconds: number, code: VideoFailure, seconds = 0): VideoError {
  const { name, size } = file;
  if (code === "long") return new VideoError(MSG.videoLong(name, seconds, maxSeconds), false, { seconds, max: maxSeconds });
  if (code === "unreadable") return new VideoError(MSG.videoDamaged(name), false);
  if (code === "codec") return new VideoError(MSG.videoCodec(name, maxMb), false);
  if (code === "encoder") return new VideoError(MSG.videoBrowser(name, maxMb), false);
  if (code === "big") return new VideoError(size > VIDEO.inputGb * 1024 ** 3 ? MSG.videoHuge(name) : MSG.videoStillBig(name, maxMb), false);
  return new VideoError(MSG.videoFailed(name), true);
}

/** El video listo para subir, o null si el archivo resultó ser solo audio (sigue el camino de los demás). */
export async function prepareVideo(file: File, limit: { mb: number; seconds: number }, trim: Trim | undefined, signal: AbortSignal, onProgress: (p: VideoProgress) => void): Promise<ReadyVideo | null> {
  onProgress({ stage: "waiting" });
  return inTurn(async () => {
    const t0 = Date.now();
    onProgress({ stage: "working", ratio: 0, left: null });
    try {
      const { bytes, ext, ...r } = await work({ op: "prepare", file, maxBytes: limit.mb * 1024 * 1024, maxSeconds: limit.seconds, ...(trim ? { trim } : {}) }, signal, (ratio) => {
        const spent = (Date.now() - t0) / 1000;
        onProgress({ stage: "working", ratio, left: spent > 3 && ratio > 0.02 ? (spent * (1 - ratio)) / ratio : null });
      });
      return { ...r, file: named(file, { bytes, ext, ...r }) };
    } catch (e) {
      const fail = e as { type?: string; code?: VideoFailure; seconds?: number };
      if (fail.type !== "fail") throw e;
      if (fail.code === "none") return null;
      throw explain(file, limit.mb, limit.seconds, fail.code!, fail.seconds);
    }
  });
}

/** El mismo video comprimido, sin sonido: no se vuelve a comprimir, tarda un instante. */
export async function withoutAudio(file: File, signal: AbortSignal): Promise<File> {
  return named(file, await work({ op: "mute", file }, signal));
}
