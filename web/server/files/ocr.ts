/**
 * Plan B interno para leer imágenes y hojas escaneadas cuando ningún proveedor de IA conectado tiene visión (o ninguno pudo
 * leerlas ahora): el texto que traen, leído en el servidor con Tesseract (tesseract.js, Apache-2.0) y el modelo de español
 * instalado con Linky (también lee bien el inglés y los números). Nada sale del servidor: el motor y el idioma se leen de
 * node_modules y no se guarda nada en disco. Solo es el texto: no describe fotos, gráficas ni colores.
 *
 * Si la primera lectura sale mal (foto girada o torcida, sombra, letra pequeña, fondo transparente) se endereza y se prepara la
 * imagen (extract/ocrImages.ts) y se intenta de nuevo. Lo que ni así se lee con seguridad no se entrega como texto.
 *
 * Un lector para todo el servidor (es trabajo de CPU): las pasadas se reparten por turnos entre las personas, con tiempo
 * acotado, y se cierra tras un rato sin uso. Lo leído se recuerda en memoria por persona y adjunto.
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Page, Worker } from "tesseract.js";
import { fitsInMemory } from "./extract/imageSize.ts";
import type { OcrLook } from "./extract/ocrImages.ts";
import type { JobResult } from "./extract/types.ts";
import { createIsolate } from "./isolate.js";

const require = createRequire(import.meta.url);
/** Cuánto puede tardar una pasada, cuánto se insiste con una imagen y cuánto espera el lector sin uso antes de cerrarse. */
const PASS_MS = 45_000, IMAGE_MS = 30_000, IDLE_MS = 2 * 60_000;
/** Un fallo (no «sin texto») se recuerda este rato, para no repetirlo en cada mensaje. */
const RETRY_MS = 5 * 60_000;
/** Lo leído de cada imagen se recuerda (por persona y adjunto) hasta este número de entradas. */
const KEEP = 300;

export type OcrRead = { text: string; confidence: number; /** Se leyó con dificultad: puede tener errores. */ doubtful: boolean };
/**
 * El texto leído; "sin_texto": no se halló texto que se pueda leer; "fallo": el lector no terminó; "enorme": declara más
 * píxeles de los que se abren (o no dice cuántos).
 */
export type OcrOutcome = OcrRead | "sin_texto" | "fallo" | "enorme";

let worker: Promise<Worker> | null = null;
let idle: NodeJS.Timeout | undefined;
const done = new Map<string, { value: OcrOutcome; at: number }>();

async function open(): Promise<Worker> {
  const { createWorker, OEM } = await import("tesseract.js");
  // El modelo LSTM entero (el más liviano) del paquete instalado; sin caché ni descargas.
  const langPath = path.join(path.dirname(require.resolve("@tesseract.js-data/spa/package.json")), "4.0.0_best_int");
  return createWorker("spa", OEM.LSTM_ONLY, { langPath, cacheMethod: "none", gzip: true, errorHandler: () => undefined });
}

async function close(): Promise<void> {
  const w = worker;
  worker = null;
  clearTimeout(idle);
  await w?.then((x) => x.terminate()).catch(() => undefined);
}

// ---------------------------------------------------------------- turnos: una pasada de cada persona, en ronda

const waiting = new Map<string, Array<() => Promise<void>>>();
let running = false;

async function pump() {
  if (running) return;
  running = true;
  for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
    const [owner, jobs] = next.value;
    waiting.delete(owner);
    const job = jobs.shift()!;
    if (jobs.length) waiting.set(owner, jobs); // al final de la ronda
    await job();
  }
  running = false;
}

/** Encola un trabajo de esa persona; si se cancela mientras espera, no se hace. */
export function inTurn<T>(owner: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const jobs = waiting.get(owner) ?? [];
    waiting.set(owner, jobs);
    jobs.push(async () => {
      if (signal?.aborted) return reject(new Error("OCR: cancelado"));
      await work().then(resolve, reject);
    });
    void pump();
  });
}

// ---------------------------------------------------------------- una pasada

type Pass = { text: string; confidence: number; /** Letras en palabras seguras. */ good: number; /** Qué parte de todo lo leído son. */ ratio: number };

/** Los renglones con al menos una palabra creíble (lo demás son manchas y dibujos que parecen letras). */
function readPass(data: Page): Pass {
  let good = 0;
  let total = 0;
  const lines: string[] = [];
  for (const block of data.blocks ?? []) {
    for (const p of block.paragraphs) {
      for (const l of p.lines) {
        // Una palabra segura de dos letras o más; o un renglón corto del que no hay ninguna duda (un número suelto de una tabla).
        const clear = l.words.some((w) => w.confidence >= 70 && /[\p{L}\p{N}]{2}/u.test(w.text));
        if (!clear && !l.words.every((w) => w.confidence >= 85 && /[\p{L}\p{N}]/u.test(w.text))) continue;
        lines.push(l.text.trimEnd());
        for (const w of l.words) {
          total += w.text.length;
          if (w.confidence >= 70 && /[\p{L}\p{N}]{2}/u.test(w.text)) good += w.text.length;
        }
      }
      if (lines.length && lines[lines.length - 1]) lines.push("");
    }
  }
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), confidence: Math.round(data.confidence), good, ratio: total ? good / total : 0 };
}

/** `adaptive`: separa letra y fondo por zonas (Sauvola), para sombras y luz dispareja. */
async function recognize(bytes: Uint8Array, adaptive: boolean): Promise<Pass> {
  clearTimeout(idle);
  let timer: NodeJS.Timeout | undefined;
  try {
    worker ??= open();
    const w = await worker;
    // Sin los avisos internos del motor en la consola.
    await w.setParameters({ thresholding_method: adaptive ? "2" : "0", debug_file: "/dev/null" } as never);
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("OCR: tiempo agotado")), PASS_MS)));
    const r = await Promise.race([w.recognize(Buffer.from(bytes), { rotateAuto: true }, { text: true, blocks: true }), late]);
    return readPass(r.data);
  } catch (e) {
    await close(); // un lector colgado, roto o que no arrancó no se reutiliza
    throw e;
  } finally {
    clearTimeout(timer);
    clearTimeout(idle);
    idle = setTimeout(() => void close(), IDLE_MS);
    idle.unref();
  }
}

// ---------------------------------------------------------------- una imagen

/** Dibujar y medir va en un hilo aparte, con tiempo y memoria acotados. */
const drawer = createIsolate({ concurrency: 1, timeoutMs: 20_000, memoryMb: 256 });
async function look(bytes: Uint8Array, prepare: boolean): Promise<OcrLook> {
  const r = await drawer.run<JobResult>({ op: "ocr", bytes, prepare }).catch(() => null);
  return r?.ok && "look" in r ? r.look : { uneven: false, turns: [] };
}

const solid = (p: Pass) => p.good >= 3 && p.ratio >= 0.85 && p.confidence >= 82;
const score = (p: Pass) => p.good * p.ratio;

async function read(bytes: Uint8Array, owner: string, signal?: AbortSignal): Promise<OcrOutcome> {
  const started = Date.now();
  let last = 0;
  const pass = (b: Uint8Array, adaptive = false) =>
    inTurn(owner, async () => {
      const t = Date.now();
      const r = await recognize(b, adaptive);
      last = Date.now() - t;
      return r;
    }, signal);
  /** ¿Queda tiempo para otra pasada como la anterior? */
  const more = () => !signal?.aborted && Date.now() - started + last < IMAGE_MS;

  let best = await pass(bytes);
  const better = (p: Pass) => {
    if (score(p) > score(best)) best = p;
    return solid(best);
  };
  /** Entre dos buenas, la que trae más texto seguro sin ensuciarse, o el mismo con más confianza. */
  const fuller = (p: Pass) => {
    if (!solid(best) ? score(p) > score(best) : p.ratio >= 0.85 && (p.good > best.good || (p.good === best.good && p.confidence > best.confidence))) best = p;
  };

  if (!solid(best)) {
    // Derecha (ya enderezada, ampliada y sobre un fondo que contraste) y, si no, en las otras tres posiciones.
    const { turns, uneven } = await look(bytes, true);
    let turned: Uint8Array | undefined;
    let top = -1;
    for (const image of turns) {
      if (!more()) break;
      const r = await pass(image);
      if (score(r) > top) [top, turned] = [score(r), image];
      if (better(r)) break;
    }
    // Si nada salió bien, o hay sombra, también separando letra y fondo por zonas.
    if (turned && more() && (!solid(best) || uneven)) fuller(await pass(turned, true));
  } else if ((await look(bytes, false)).uneven && more()) {
    // Con sombra, una lectura segura puede estar incompleta: se compara con la separación por zonas.
    fuller(await pass(bytes, true));
  }

  if (best.good < 3 || best.ratio < 0.4 || !best.text) return "sin_texto";
  return { text: best.text, confidence: best.confidence, doubtful: best.ratio < 0.8 || best.confidence < 70 };
}

/** Lo que ya se sabe de una imagen, sin volver a leerla (ni a dibujarla). */
export function ocrKnown(key: string): OcrOutcome | undefined {
  const hit = done.get(key);
  if (hit?.value === "fallo" && Date.now() - hit.at > RETRY_MS) return void done.delete(key);
  return hit?.value;
}

/**
 * El texto de una imagen (PNG, JPEG, GIF, WebP, BMP o TIFF ya convertida). `key` (persona y adjunto) recuerda el resultado y
 * da el turno de esa persona.
 */
export async function ocrImage(bytes: Uint8Array, key?: string, signal?: AbortSignal): Promise<OcrOutcome> {
  const known = key ? ocrKnown(key) : undefined;
  if (known !== undefined) return known;
  // Antes de que nadie la abra (ni el lector ni el dibujo).
  const value = fitsInMemory(bytes) ? await read(bytes, key?.split(":")[0] ?? "", signal).catch((): OcrOutcome => "fallo") : "enorme";
  if (key && !signal?.aborted) {
    if (done.size >= KEEP) done.delete(done.keys().next().value!);
    done.set(key, { value, at: Date.now() });
  }
  return value;
}

/** Al apagar el servidor (y en las pruebas): cierra el lector. */
export const closeOcr = close;
