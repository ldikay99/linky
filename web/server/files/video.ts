/**
 * Los videos son solo evidencia: se guardan, se ven en el visor y se adjuntan a una Task. Nunca llegan a un modelo, ni su sonido ni sus
 * cuadros (describe.ts). El navegador los manda ya comprimidos; aquí se comprueba el resultado con los topes de shared/video.ts. Los audios
 * también se miden aquí: su tope de duración y cuánto se manda a transcribir (topes `audio` y `transcripcion`).
 */
import { MSG } from "../../shared/messages.js";
import { VIDEO, clockOf, tooLong } from "../../shared/video.js";
import { expected } from "../errors.js";
import type { VideoFacts } from "./extract/video.js";
import type { JobResult } from "./extract/types.js";
import type { Isolate } from "./isolate.js";

const KNOWN_MAX = 500;

export function createVideos(isolate: Isolate, maxSeconds: () => Promise<number>, maxAudio: () => Promise<number> = async () => Infinity) {
  /** Cuánto dura cada uno, para no abrirlo en cada turno del chat. */
  const known = new Map<string, number>();

  async function facts(bytes: Uint8Array): Promise<VideoFacts | null> {
    const r = await isolate.run<JobResult>({ op: "video", bytes }, { timeoutMs: 20_000 }).catch(() => null);
    return r?.ok && "video" in r ? r.video : null;
  }

  /** Lo que se guarda: el mismo video sin la ubicación ni los demás datos de quien grabó. Lanza si no cumple. */
  async function check(name: string, input: Buffer): Promise<{ bytes: Buffer; seconds: number }> {
    const v = await facts(input);
    if (!v) throw expected(MSG.videoFormat(name), 422);
    const max = await maxSeconds();
    if (tooLong(v.seconds, max)) throw expected(MSG.videoLong(name, v.seconds, max), 422);
    if (Math.max(v.width, v.height) > VIDEO.longSide) throw expected(MSG.videoSide(name), 422);
    if (!v.private.length) return { bytes: input, seconds: v.seconds };
    const bytes = Buffer.from(input);
    for (const [from, to] of v.private) {
      // La caja queda del mismo tamaño pero vacía: el índice del video apunta a posiciones del archivo y no puede correrse.
      bytes.fill(0, from + 8, to);
      bytes.write("free", from + 4, "latin1");
    }
    return { bytes, seconds: v.seconds };
  }

  async function audioSeconds(bytes: Uint8Array): Promise<number | null> {
    const r = await isolate.run<JobResult>({ op: "audio", bytes }, { timeoutMs: 20_000 }).catch(() => null);
    return r?.ok && "seconds" in r ? r.seconds : null;
  }

  /** Un audio entra si se puede medir y no pasa del tope. */
  async function checkAudio(name: string, input: Buffer): Promise<number> {
    const s = await audioSeconds(input);
    if (s === null) throw expected(MSG.audioFormat(name), 422);
    const max = await maxAudio();
    if (tooLong(s, max)) throw expected(MSG.audioLong(name, s, max), 422);
    return s;
  }

  function remember(key: string, seconds: number) {
    if (known.size >= KNOWN_MAX) known.delete(known.keys().next().value!);
    known.set(key, seconds);
  }

  /** Segundos que dura un video o un audio guardado, o null si no se pudo saber. */
  async function seconds(key: string, load: () => Promise<Buffer | null>, audio = false): Promise<number | null> {
    const hit = known.get(key);
    if (hit !== undefined) return hit || null;
    const bytes = await load();
    const s = bytes && (audio ? await audioSeconds(bytes) : ((await facts(bytes))?.seconds ?? null));
    remember(key, s ?? 0);
    return s ?? null;
  }

  return { check, checkAudio, audioSeconds, remember, seconds, forget: (key: string) => void known.delete(key) };
}

/** Lo que se le dice a la persona al guardarlo. */
export const videoNote = (seconds: number) => `${clockOf(seconds)} · solo evidencia`;
