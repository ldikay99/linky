/**
 * Plan B interno para leer imágenes y hojas escaneadas cuando ningún proveedor de IA conectado tiene visión (o ninguno pudo
 * leerlas ahora): el texto que traen, leído en el servidor con Tesseract (tesseract.js, Apache-2.0) y el modelo de español
 * instalado con Linky (también lee bien el inglés y los números). Nada sale del servidor: el motor y el idioma se leen de
 * node_modules y no se guarda nada en disco. Solo es el texto: no describe fotos, gráficas ni colores.
 *
 * Un lector a la vez para todo el servidor (es trabajo de CPU), con tiempo acotado; se cierra tras un rato sin uso. Lo leído se
 * recuerda en memoria por persona y adjunto, para no repetirlo en cada mensaje.
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Worker } from "tesseract.js";

const require = createRequire(import.meta.url);
/** Cuánto puede tardar una imagen y cuánto espera el lector sin uso antes de cerrarse. */
const TIMEOUT_MS = 45_000, IDLE_MS = 2 * 60_000;
/** Por debajo de esta confianza media (0 a 100), lo leído es ruido: no se pasa como texto. */
const MIN_CONFIDENCE = 40;
/** Lo leído de cada imagen se recuerda (por persona y adjunto) hasta este número de entradas. */
const KEEP = 300;

export type OcrRead = { text: string; confidence: number };

let worker: Promise<Worker> | null = null;
let idle: NodeJS.Timeout | undefined;
let queue: Promise<unknown> = Promise.resolve();
const done = new Map<string, OcrRead | null>();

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

/** Texto limpio: sin renglones vacíos repetidos ni espacios al final. */
const tidy = (s: string) => s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

async function recognize(bytes: Uint8Array): Promise<OcrRead | null> {
  worker ??= open();
  const w = await worker;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("OCR: tiempo agotado")), TIMEOUT_MS)));
  try {
    const r = await Promise.race([w.recognize(Buffer.from(bytes)), late]);
    const text = tidy(r.data.text ?? "");
    const letters = text.replace(/[^\p{L}\p{N}]/gu, "").length;
    return letters >= 3 && r.data.confidence >= MIN_CONFIDENCE ? { text, confidence: Math.round(r.data.confidence) } : null;
  } catch (e) {
    await close(); // un lector colgado o roto no se reutiliza
    throw e;
  } finally {
    clearTimeout(timer);
    clearTimeout(idle);
    idle = setTimeout(() => void close(), IDLE_MS);
    idle.unref();
  }
}

/**
 * El texto de una imagen (PNG, JPEG, WebP, BMP o TIFF ya convertida). null: no trae texto legible o no se pudo leer. `key`
 * (persona y adjunto) recuerda el resultado.
 */
export function ocrImage(bytes: Uint8Array, key?: string): Promise<OcrRead | null> {
  if (key && done.has(key)) return Promise.resolve(done.get(key)!);
  const run = queue.then(() => recognize(bytes));
  queue = run.catch(() => undefined);
  return run.then(
    (r) => {
      if (key) {
        if (done.size >= KEEP) done.delete(done.keys().next().value!);
        done.set(key, r);
      }
      return r;
    },
    () => null,
  );
}

/** Al apagar el servidor (y en las pruebas): cierra el lector. */
export const closeOcr = close;
