/**
 * Ejecuta el trabajo pesado con archivos de la persona (convertir una foto, leer un documento) en un hilo aparte, con
 * tiempo y memoria acotados. Si el archivo es una bomba de descompresión, está dañado o se cuelga, solo muere ese hilo:
 * el servidor sigue y la persona recibe un mensaje claro. Pocos hilos a la vez para no agotar la memoria del servidor.
 */
import { Worker } from "node:worker_threads";

export type IsolateOptions = {
  /** Hilos a la vez (por defecto 2). */
  concurrency?: number;
  /** Tiempo máximo por trabajo (por defecto 45 s). */
  timeoutMs?: number;
  /** Memoria máxima del hilo en MB (por defecto 768; la de WebAssembly se acota antes, por píxeles). */
  memoryMb?: number;
};

/** timeout: se pasó del tiempo. memory: se quedó sin memoria. crash: el hilo terminó sin responder. */
export class IsolateError extends Error {
  reason: "timeout" | "memory" | "crash";
  constructor(reason: "timeout" | "memory" | "crash") {
    super(`El hilo de proceso terminó por: ${reason}`);
    this.reason = reason;
  }
}

/** El hilo de los lectores: se carga con Node, sin pasar por el transformador de pruebas (ver extract/types.ts). */
export const EXTRACT_WORKER = new URL("./extract/worker.ts", import.meta.url);

export function createIsolate(opts: IsolateOptions = {}) {
  const limit = Math.max(1, opts.concurrency ?? 2);
  let active = 0;
  const waiting: Array<() => void> = [];

  const slot = async () => {
    if (active >= limit) await new Promise<void>((r) => waiting.push(r));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  /** Copia a un ArrayBuffer propio para transferirlo sin duplicar la memoria (el original puede ser parte de un pool). */
  const own = (b: Uint8Array) => {
    const copy = new Uint8Array(b.byteLength);
    copy.set(b);
    return copy;
  };

  async function run<T>(data: Record<string, unknown> & { bytes: Uint8Array }, o: { entry?: URL; timeoutMs?: number; memoryMb?: number; /** Lo que el hilo entrega antes de terminar. */ onPiece?: (piece: unknown) => void } = {}): Promise<T> {
    await slot();
    try {
      const bytes = own(data.bytes);
      return await new Promise<T>((resolve, reject) => {
        const worker = new Worker(o.entry ?? EXTRACT_WORKER, {
          workerData: { ...data, bytes },
          transferList: [bytes.buffer as ArrayBuffer],
          resourceLimits: { maxOldGenerationSizeMb: o.memoryMb ?? opts.memoryMb ?? 768, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
          stdout: true,
          stderr: true,
        });
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void worker.terminate();
          fn();
        };
        const timer = setTimeout(() => done(() => reject(new IsolateError("timeout"))), o.timeoutMs ?? opts.timeoutMs ?? 45_000);
        worker.on("message", (m: T & { piece?: unknown }) => {
          if (m.piece !== undefined) {
            if (!settled) o.onPiece?.(m.piece);
          } else done(() => resolve(m));
        });
        worker.once("error", (e: NodeJS.ErrnoException) => done(() => reject(new IsolateError(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? "memory" : "crash"))));
        worker.once("exit", () => done(() => reject(new IsolateError("crash"))));
      });
    } finally {
      release();
    }
  }

  return { run };
}

export type Isolate = ReturnType<typeof createIsolate>;
