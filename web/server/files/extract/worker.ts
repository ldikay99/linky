/**
 * Punto de entrada del hilo que procesa un archivo. Un archivo pesado o malicioso solo puede agotar este hilo (tiempo y
 * memoria acotados por quien lo lanza, ver isolate.ts), nunca el servidor.
 */
import { parentPort, workerData } from "node:worker_threads";
import { Rejected, type Job, type JobResult } from "./types.ts";

async function run(job: Job): Promise<{ result: JobResult; transfer: ArrayBuffer[] }> {
  if (job.op === "convert") {
    const { convertImage } = await import("./images.ts");
    const converted = await convertImage(job.bytes, job.family);
    return { result: { ok: true, converted }, transfer: converted.bytes.buffer instanceof ArrayBuffer ? [converted.bytes.buffer] : [] };
  }
  const { derive } = await import("./derive.ts");
  const derived = await derive(job.bytes, job.ext, job.name);
  const preview = derived.preview?.bytes.buffer;
  return { result: { ok: true, derived }, transfer: preview instanceof ArrayBuffer && derived.preview!.bytes.byteLength === preview.byteLength ? [preview] : [] };
}

try {
  const { result, transfer } = await run(workerData as Job);
  parentPort!.postMessage(result, transfer);
} catch (e) {
  const failure = e instanceof Rejected ? e.failure : "damaged";
  parentPort!.postMessage({ ok: false, failure, detail: e instanceof Error ? e.message.slice(0, 200) : undefined } satisfies JobResult);
}
