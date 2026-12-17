/** Las imágenes que van dentro de un documento: se leen de los adjuntos de la persona y se preparan en el hilo aislado. */
import { createHash } from "node:crypto";
import { createIsolate, IsolateError } from "../../files/isolate.js";
import { expected } from "../../errors.js";
import type { DocSpec } from "../spec.js";
import type { ImageResult, ImageTo } from "./worker.js";

export type Asset = { bytes: Buffer; type: "png" | "jpeg"; width: number; height: number };
/** Imágenes listas por id de adjunto. Una firma (`ink`) se guarda aparte: lleva el fondo transparente. */
export type Assets = Map<string, Asset>;
/** Lee un adjunto de la persona (null: no es suyo o ya no está). */
export type ReadImage = (id: string) => Promise<{ name: string; mediaType: string; bytes: Buffer } | null>;

const WORKER = new URL("./worker.ts", import.meta.url);
const isolate = createIsolate({ concurrency: 2, timeoutMs: 20_000, memoryMb: 512 });
/** Lo ya preparado: cambiar una coma de un informe con fotos no vuelve a procesarlas. Solo en memoria. */
const cache = new Map<string, Asset>();
const CACHE_BYTES = 32 * 1024 * 1024;

export async function prepareImage(bytes: Buffer, name: string, ink = false): Promise<Asset> {
  const key = `${ink}${createHash("sha256").update(bytes).digest("hex")}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let r: ImageResult;
  try {
    r = await isolate.run<ImageResult>({ bytes, ink }, { entry: WORKER });
  } catch (e) {
    if (!(e instanceof IsolateError)) throw e;
    r = { ok: false, why: e.reason === "crash" ? "la imagen está dañada" : "la imagen es demasiado pesada de procesar" };
  }
  if (!r.ok) throw expected(`«${name}»: ${r.why}.`, 422);
  const asset: Asset = { bytes: Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength), type: r.type as Asset["type"], width: r.width, height: r.height };
  cache.set(key, asset);
  let total = [...cache.values()].reduce((n, a) => n + a.bytes.length, 0);
  for (const [k, a] of cache) {
    if (total <= CACHE_BYTES || k === key) break;
    cache.delete(k);
    total -= a.bytes.length;
  }
  return asset;
}

/** Una imagen en otro formato, entera o recortada. */
export async function convertImage(bytes: Buffer, name: string, to: ImageTo): Promise<{ bytes: Buffer; width: number; height: number }> {
  let r: ImageResult;
  try {
    r = await isolate.run<ImageResult>({ bytes, to }, { entry: WORKER });
  } catch (e) {
    if (!(e instanceof IsolateError)) throw e;
    r = { ok: false, why: e.reason === "crash" ? "la imagen está dañada" : "la imagen es demasiado pesada de procesar" };
  }
  if (!r.ok) throw expected(`«${name}»: ${r.why}.`, 422);
  return { bytes: Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength), width: r.width, height: r.height };
}

/** Los adjuntos que usa un documento: sus imágenes y las firmas. */
export function imageIds(spec: DocSpec): Array<{ id: string; ink: boolean }> {
  const out = new Map<string, { id: string; ink: boolean }>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    for (const [k, v] of Object.entries(x)) {
      if ((k === "archivo" || k === "firma") && typeof v === "string") out.set(`${k}${v}`, { id: v, ink: k === "firma" });
      else walk(v);
    }
  };
  walk([spec.secciones, spec.hojas, spec.diapositivas]);
  return [...out.values()];
}
export const assetKey = (id: string, ink = false) => (ink ? `firma:${id}` : id);

export async function loadAssets(spec: DocSpec, read?: ReadImage): Promise<Assets> {
  const out: Assets = new Map();
  for (const { id, ink } of imageIds(spec)) {
    const f = await read?.(id);
    if (!f) throw expected(`No está el adjunto ${id}: usa el id de una imagen de esta conversación.`, 422);
    if (!f.mediaType.startsWith("image/")) throw expected(`«${f.name}» no es una imagen.`, 422);
    out.set(assetKey(id, ink), await prepareImage(f.bytes, f.name, ink));
  }
  return out;
}
