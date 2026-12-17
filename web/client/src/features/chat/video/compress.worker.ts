/**
 * Comprime un video en el equipo de la persona, en un hilo aparte para que Linky siga fluida. Lee el original por partes (nunca entero
 * en memoria) y solo el resultado, ya pequeño, queda en memoria. Sale un MP4 con H.264 y AAC, que abre en cualquier equipo, sin los
 * datos que trae el original (ubicación, cámara, fecha).
 */
import { BlobSource, BufferTarget, Conversion, Input, MATROSKA, MP4, MPEG_TS, Mp4OutputFormat, Output, QTFF, Quality, VideoSampleSink, WEBM, WebMOutputFormat, canEncodeVideo, type InputVideoTrack } from "mediabunny";
import { registerAacEncoder } from "@mediabunny/aac-encoder";
import { VIDEO, planVideo, tooLong, type VideoPlan, type VideoTraits } from "../../../../../shared/video";

export type Trim = { start: number; end: number };
export type WorkerAsk = { op: "prepare"; file: Blob; maxBytes: number; maxSeconds: number; trim?: Trim } | { op: "mute"; file: Blob };
/**
 * Por qué no se pudo: `none` no tiene imagen (es audio); `long` dura más de lo permitido; `unreadable` no se pudo abrir; `codec` el
 * navegador no abre ese formato; `encoder` el navegador no comprime; `big` ni comprimido cabe; `failed` falló a mitad.
 */
export type VideoFailure = "none" | "long" | "unreadable" | "codec" | "encoder" | "big" | "failed";
export type VideoDone = { bytes: ArrayBuffer; ext: "mp4" | "webm"; seconds: number; width: number; height: number; audio: boolean; /** El original tenía sonido y no se pudo conservar. */ lostAudio: boolean; compressed: boolean };
export type WorkerSays = { type: "progress"; ratio: number } | ({ type: "done" } & VideoDone) | { type: "fail"; code: VideoFailure; seconds?: number };

const post = (m: WorkerSays, transfer: Transferable[] = []) => (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(m, transfer);
class Fail extends Error {
  constructor(
    readonly code: VideoFailure,
    readonly seconds?: number,
  ) {
    super(code);
  }
}

const FORMATS = [MP4, QTFF, WEBM, MATROSKA, MPEG_TS];
const open = (file: Blob) => new Input({ source: new BlobSource(file), formats: FORMATS });

// El AAC del sistema no está en todos los navegadores o no baja de 96 kb/s: se usa siempre el mismo, que sí baja.
registerAacEncoder();

/** Colores planos: en una pantalla unos pocos colores cubren casi todo; en una cámara, casi nada. */
async function looksLikeScreen(track: InputVideoTrack, from: number, seconds: number): Promise<boolean> {
  const [w, h] = [320, 180];
  const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  const shares: number[] = [];
  for await (const sample of new VideoSampleSink(track).samplesAtTimestamps([0.05, 0.3, 0.5, 0.7, 0.9].map((k) => from + seconds * k))) {
    if (!sample) continue;
    sample.draw(ctx, 0, 0, w, h);
    sample.close();
    const px = ctx.getImageData(0, 0, w, h).data;
    const seen = new Map<number, number>();
    for (let i = 0; i < px.length; i += 4) {
      const color = ((px[i] >> 2) << 12) | ((px[i + 1] >> 2) << 6) | (px[i + 2] >> 2);
      seen.set(color, (seen.get(color) ?? 0) + 1);
    }
    const top = [...seen.values()].sort((a, b) => b - a).slice(0, 12);
    shares.push(top.reduce((n, x) => n + x, 0) / (w * h));
  }
  shares.sort((a, b) => a - b);
  return (shares[Math.floor(shares.length / 2)] ?? 0) > 0.4;
}

type Finished = { bytes: ArrayBuffer; audio: boolean; lostAudio: boolean };
const result = (c: Conversion, target: BufferTarget): Finished => ({
  bytes: target.buffer!,
  audio: c.utilizedTracks.some((t) => t.isAudioTrack()),
  lostAudio: c.discardedTracks.some((d) => d.track.isAudioTrack() && d.reason !== "discarded_by_user"),
});

/** El mismo video sin tocar la imagen: fuera los datos del original, el índice al comienzo y, si se pide, sin sonido. */
async function repack(file: Blob, o: { mute?: boolean; webm?: boolean; trim?: Trim } = {}): Promise<Finished> {
  const input = open(file);
  const target = new BufferTarget();
  try {
    const c = await Conversion.init({ input, output: new Output({ format: o.webm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" }), target }), tracks: "primary", tags: {}, showWarnings: false, video: {}, audio: o.mute ? { discard: true } : {}, copy: { shiftTolerance: Infinity, boundaryPolicy: "shrink" }, ...(o.trim ? { trim: o.trim } : {}) });
    if (!c.isValid || !c.utilizedTracks.some((t) => t.isVideoTrack())) throw new Fail("unreadable");
    await c.execute();
    return result(c, target);
  } finally {
    input.dispose();
  }
}

/** Una pasada. null: iba a pasarse del peso del plan y se cortó. */
async function encode(file: Blob, plan: VideoPlan, o: { software: boolean; redraw: boolean; seconds: number; trim?: Trim }, onRatio: (r: number) => void): Promise<Finished | null> {
  const input = open(file);
  // El índice va al final: así se ve cuánto lleva escrito y se corta a tiempo. `repack` lo pasa al comienzo.
  const target = new BufferTarget();
  let written = 0;
  let over = false;
  target.on("write", ({ end }) => void (written = Math.max(written, end)));
  try {
    // Un solo lienzo para achicar y pasar de HDR a color normal (si no, sale lavado donde no lo entienden). La librería también
    // achica, pero en varios pasos: con 4K tarda más del doble.
    const canvas = o.redraw ? new OffscreenCanvas(plan.width, plan.height) : null;
    const ctx = canvas?.getContext("2d", { alpha: false });
    const c = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat({ fastStart: false }), target }),
      tracks: "primary",
      tags: {},
      showWarnings: false,
      ...(o.trim ? { trim: o.trim } : {}),
      video: {
        codec: "avc",
        ...(plan.fps ? { frameRate: plan.fps } : {}),
        // Un video de celular acostado con su giro anotado: todos los reproductores lo enderezan, y no hay que redibujar cada cuadro.
        allowTransformationMetadata: !canvas,
        forceTranscode: true,
        keyFrameInterval: 10,
        hardwareAcceleration: o.software ? "prefer-software" : "no-preference",
        // Constante: con tasa variable, Firefox deja fantasmas en el texto; a Chrome le da lo mismo.
        quality: new Quality(plan.quantizer !== null ? { quantizer: plan.quantizer, bitrate: plan.bitrate } : { bitrate: plan.bitrate, bitrateMode: "constant" }),
        ...(canvas && ctx
          ? {
              processedWidth: plan.width,
              processedHeight: plan.height,
              process: (sample) => {
                sample.draw(ctx, 0, 0, plan.width, plan.height);
                return canvas;
              },
            }
          : {}),
      },
      audio: async (t) => ({ codec: "aac", numberOfChannels: 1, ...((await t.getSampleRate()) > 48_000 ? { sampleRate: 48_000 } : {}), quality: new Quality({ bitrate: VIDEO.audioBitrate }), forceTranscode: true }),
    });
    if (!c.isValid || !c.utilizedTracks.some((t) => t.isVideoTrack())) throw new Fail(c.discardedTracks.some((d) => d.reason === "undecodable_source_codec") ? "codec" : "encoder");
    c.onProgress = (r, at) => {
      onRatio(r);
      // El primer tramo engaña: trae el cuadro completo más pesado.
      if (!over && r < 0.95 && at > Math.min(20, o.seconds * 0.3) && written / Math.max(r, 0.01) > plan.maxBytes * 1.15) {
        over = true;
        void c.cancel();
      }
    };
    await c.execute();
    const done = result(c, target);
    return done.bytes.byteLength > plan.maxBytes ? null : done;
  } catch (e) {
    if (over) return null;
    throw e;
  } finally {
    input.dispose();
  }
}

/** ¿Se puede ver completo? Un archivo con cuadros rotos no se sube como si estuviera bien. */
async function plays(file: Blob): Promise<boolean> {
  const input = open(file);
  try {
    for await (const sample of new VideoSampleSink((await input.getPrimaryVideoTrack())!).samples()) sample.close();
    return true;
  } catch {
    return false;
  } finally {
    input.dispose();
  }
}

/** Ya pesa menos de lo que suele quedar un video comprimido: solo se limpia. */
const LIGHT = { screen: 400_000, camera: 1_000_000 };

async function prepare({ file, maxBytes, maxSeconds, trim }: Extract<WorkerAsk, { op: "prepare" }>): Promise<VideoDone> {
  const input = open(file);
  let track: InputVideoTrack | null;
  let traits: VideoTraits;
  let hdr = false;
  let plain = false;
  let opens = false;
  let webm = false;
  let whole = 0;
  try {
    if (file.size > VIDEO.inputGb * 1024 ** 3) throw new Fail("big");
    if (!(await input.canRead())) throw new Fail("unreadable");
    track = await input.getPrimaryVideoTrack();
    if (!track) throw new Fail((await input.getPrimaryAudioTrack()) ? "none" : "unreadable");
    whole = await input.computeDuration();
    const from = trim?.start ?? Math.max(0, await input.getFirstTimestamp());
    const seconds = Math.min(trim?.end ?? whole, whole) - from;
    if (!(seconds > 0)) throw new Fail("unreadable");
    if (tooLong(seconds, maxSeconds)) throw new Fail("long", seconds);
    const [width, height, stats, codec, full] = [await track.getDisplayWidth(), await track.getDisplayHeight(), await track.computePacketStats(120), await track.getCodec(), await track.getCodecParameterString()];
    hdr = await track.hasHighDynamicRange().catch(() => false);
    opens = typeof VideoDecoder !== "undefined" && typeof OffscreenCanvas !== "undefined" && (await track.canDecode().catch(() => false));
    const audio = await (await input.getPrimaryAudioTrack())?.getCodec();
    webm = codec === "vp8" || codec === "vp9" || codec === "av1";
    // H.264 de 8 bits con AAC: abre en cualquier equipo tal como está.
    plain = codec === "avc" && /^avc1\.(42|4d|58|64)/i.test(full ?? "") && (audio === undefined || audio === "aac") && Math.max(width, height) <= VIDEO.longSide;
    // Cinco cuadros repartidos: si alguno no se puede abrir, el archivo está dañado y no vale la pena empezar.
    const screen = opens && (await looksLikeScreen(track, from, seconds).catch(() => Promise.reject(new Fail("failed"))));
    traits = { width, height, seconds, fps: Number.isFinite(stats.averagePacketRate) ? stats.averagePacketRate : 0, screen };
  } catch (e) {
    throw e instanceof Fail ? e : new Fail("unreadable");
  } finally {
    input.dispose();
  }

  const done = (f: Finished, size: { width: number; height: number }, compressed: boolean): VideoDone => ({ ...f, ext: compressed || !webm ? "mp4" : "webm", seconds: traits.seconds, width: size.width, height: size.height, compressed });
  /** Lo que pesa la parte que se va a usar. */
  const weight = trim ? (file.size * traits.seconds) / Math.max(traits.seconds, whole) : file.size;
  /** Sin comprimir: solo si cabe y el servidor lo recibe. */
  const asIs = async (why: VideoFailure): Promise<VideoDone> => {
    if (weight > maxBytes * (trim ? 1.3 : 1) || Math.max(traits.width, traits.height) > VIDEO.longSide) throw new Fail(why);
    const f = await repack(file, { webm, trim }).catch(() => null);
    if (!f || f.bytes.byteLength > maxBytes) throw new Fail(why);
    return done(f, traits, false);
  };
  const light = plain && !trim && file.size <= maxBytes;
  if (light && (file.size * 8) / traits.seconds <= LIGHT[traits.screen ? "screen" : "camera"]) return asIs("failed");
  if (!opens) return asIs("codec");
  const first = planVideo(traits, maxBytes, { constant: true })!;
  if (typeof VideoEncoder === "undefined" || !(await canEncodeVideo("avc", { width: first.width, height: first.height, quality: new Quality({ bitrate: first.bitrate }) }).catch(() => false))) return asIs("encoder");

  // Primero con calidad constante; si el navegador no la maneja o el video se mueve demasiado, con tasa fija; si aun así no cabe, más
  // apretado y con el codificador del navegador, por si el que falla es el del equipo.
  let best: Finished | null = null;
  let plan: VideoPlan = first;
  let why: VideoFailure = "big";
  const tries = [
    { constant: true, software: false },
    { constant: false, software: false, tighter: 0.9 },
    { constant: false, software: true, tighter: 0.65 },
  ];
  for (const t of tries) {
    const next = planVideo(traits, maxBytes, t);
    if (!next) break;
    plan = next;
    try {
      best = await encode(file, plan, { software: t.software, redraw: hdr || plan.width !== traits.width || plan.height !== traits.height, seconds: traits.seconds, trim }, (ratio) => post({ type: "progress", ratio: ratio * 0.99 }));
      why = "big";
    } catch (e) {
      why = e instanceof Fail ? e.code : "failed";
    }
    if (best) break;
  }
  if (!best && why === "failed" && weight <= maxBytes && !(await plays(file))) throw new Fail("failed");
  if (!best) return asIs(why);
  // Ya venía mejor comprimido de lo que se logra aquí: se queda el suyo.
  if (light && best.bytes.byteLength > file.size * 0.9) return asIs("failed");
  const final = await repack(new Blob([best.bytes]));
  return done({ ...final, lostAudio: best.lostAudio }, plan, true);
}

self.onmessage = async ({ data }: MessageEvent<WorkerAsk>) => {
  try {
    if (data.op === "mute") {
      const f = await repack(data.file, { mute: true });
      return post({ type: "done", ...f, ext: "mp4", seconds: 0, width: 0, height: 0, compressed: true }, [f.bytes]);
    }
    const r = await prepare(data);
    post({ type: "done", ...r }, [r.bytes]);
  } catch (e) {
    post({ type: "fail", code: e instanceof Fail ? e.code : "failed", ...(e instanceof Fail && e.seconds ? { seconds: e.seconds } : {}) });
  }
};
