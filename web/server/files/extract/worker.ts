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
  if (job.op === "view") {
    const { view } = await import("../view/view.ts");
    view(job.bytes, job.ext, (piece) => parentPort!.postMessage({ piece }));
    return { result: { ok: true, done: true }, transfer: [] };
  }
  if (job.op === "audio") {
    const { audioSeconds } = await import("./audio.ts");
    return { result: { ok: true, seconds: await audioSeconds(job.bytes) }, transfer: [] };
  }
  if (job.op === "video") {
    const { readVideo } = await import("./video.ts");
    return { result: { ok: true, video: await readVideo(job.bytes) }, transfer: [] };
  }
  if (job.op === "page") {
    const { decodeText } = await import("./text.ts");
    const { makePage } = await import("../html/page.ts");
    const text = decodeText(job.bytes);
    if (text === null) throw new Rejected("unsupported", "no es texto");
    return { result: { ok: true, page: makePage(text, job.trusted) }, transfer: [] };
  }
  if (job.op === "ocr") {
    const { lookAt } = await import("./ocrImages.ts");
    const look = await lookAt(job.bytes, job.prepare);
    return { result: { ok: true, look }, transfer: look.turns.map((t) => t.buffer as ArrayBuffer) };
  }
  if (job.op === "pdf") {
    const { drawPdf, readPdf } = await import("./pdf.ts");
    if (!job.draw) return { result: { ok: true, pdf: await readPdf(job.bytes) }, transfer: [] };
    const images = await drawPdf(job.bytes, job.draw);
    return { result: { ok: true, images }, transfer: images.map((i) => i.bytes.buffer as ArrayBuffer) };
  }
  if (job.op === "query") {
    const { deserialize, serialize } = await import("node:v8");
    const { readTables } = await import("../query/table.ts");
    const { QueryError, describe, runQuery } = await import("../query/run.ts");
    type Tables = ReturnType<typeof readTables>;
    const load = (f: { bytes: Uint8Array; ext: string; name: string; ready: boolean }): Tables => (f.ready ? (deserialize(f.bytes) as Tables) : readTables(f.bytes, f.ext, f.name));
    // Las tablas vuelven listas para la próxima pregunta: no hay que abrir el archivo otra vez.
    const pack = (t: Tables) => new Uint8Array(serialize(t));
    const raws = load(job);
    const tables = job.ready ? undefined : pack(raws);
    const other = job.other && load(job.other);
    const otherTables = other && !job.other!.ready ? pack(other) : undefined;
    const extra = { ...(tables ? { tables } : {}), ...(otherTables ? { otherTables } : {}) };
    const transfer = [tables, otherTables].flatMap((t) => (t && t.byteLength === t.buffer.byteLength ? [t.buffer as ArrayBuffer] : []));
    if (!job.query) {
      const d = describe(raws, job.budget ?? 12_000);
      return { result: { ok: true, answer: d.text, whole: d.whole, ...extra }, transfer };
    }
    try {
      return { result: { ok: true, answer: JSON.stringify(runQuery(raws, job.query, other ? { raws: other, name: job.other!.name } : undefined)), ...extra }, transfer };
    } catch (e) {
      if (e instanceof QueryError) return { result: { ok: false, failure: "question", detail: e.message }, transfer: [] };
      throw e;
    }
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
