/**
 * Deja una imagen de la persona lista para ir dentro de un documento, en un hilo aparte (ver files/isolate.ts): derecha según la
 * cámara, de un tamaño razonable y en un formato que Word, Excel, PowerPoint y PDF abren (JPEG o PNG). Con `ink`, además, queda solo
 * el trazo con fondo transparente: así se pone una firma sobre su línea.
 * Corre directo en Node: solo importa paquetes y archivos `.ts`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { inflateSync } from "node:zlib";
import { encodePng } from "../../files/extract/images.ts";

const require = createRequire(import.meta.url);
const MAX_PIXELS = 50_000_000;
/** Más grande que esto no se nota ni impresa a página completa, y el documento pesaría de más. */
const MAX_SIDE = 2000;

type Rgba = { data: Uint8ClampedArray; width: number; height: number };
export type ImageJob = { bytes: Uint8Array; ink?: boolean; /** Pasarla a otro formato, si se pide recortada a una proporción o en círculo. */ to?: ImageTo };
export type ImageTo = { to: "png" | "jpeg" | "webp"; ratio?: number; round?: boolean };
export type ImageResult = { ok: true; bytes: Uint8Array; type: "png" | "jpeg" | "webp"; width: number; height: number } | { ok: false; why: string };

class Bad extends Error {}
const check = (w: number, h: number) => {
  if (!(w > 0 && h > 0)) throw new Bad("la imagen está dañada");
  if (w * h > MAX_PIXELS) throw new Bad("la imagen es demasiado grande");
};

// ---- PNG
function pngSize(b: Uint8Array): [number, number] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint32(16), v.getUint32(20)];
}

function decodePng(b: Uint8Array): Rgba {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const [width, height] = pngSize(b);
  check(width, height);
  const [depth, color, interlace] = [b[24], b[25], b[28]];
  if (interlace) throw new Bad("la imagen es un PNG entrelazado: guárdala otra vez como PNG normal o JPEG");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  if (!channels) throw new Bad("la imagen está dañada");
  const idat: Buffer[] = [];
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  for (let at = 8; at + 12 <= b.length; ) {
    const len = v.getUint32(at);
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
    const data = b.subarray(at + 8, at + 8 + len);
    if (type === "IDAT") idat.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IEND") break;
    at += 12 + len;
  }
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((width * channels * depth) / 8);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height + 1024 });
  const out = new Uint8ClampedArray(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const up = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (filter === 1) row[i] += a;
      else if (filter === 2) row[i] += up;
      else if (filter === 3) row[i] += (a + up) >> 1;
      else if (filter === 4) {
        const p = a + up - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - up), Math.abs(p - c)];
        row[i] += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
    }
    prev = row;
    const sample = (i: number) => (depth === 8 ? row[i] : depth === 16 ? row[i * 2] : (row[(i * depth) >> 3] >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1));
    const gray = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const s = sample(x * channels);
      if (color === 3) {
        out.set([palette?.[s * 3] ?? 0, palette?.[s * 3 + 1] ?? 0, palette?.[s * 3 + 2] ?? 0, trns && s < trns.length ? trns[s] : 255], o);
      } else if (color === 0 || color === 4) {
        const g = s * gray;
        const clear = color === 0 && trns && (depth === 16 ? row[x * 2] === trns[0] && row[x * 2 + 1] === trns[1] : s === trns[1]);
        out.set([g, g, g, color === 4 ? sample(x * 2 + 1) : clear ? 0 : 255], o);
      } else {
        const [g, bl] = [sample(x * channels + 1), sample(x * channels + 2)];
        const clear = color === 2 && trns && depth === 8 && s === trns[1] && g === trns[3] && bl === trns[5];
        out.set([s, g, bl, color === 6 ? sample(x * 4 + 3) : clear ? 0 : 255], o);
      }
    }
  }
  return { data: out, width, height };
}

// ---- GIF (el primer cuadro)
function decodeGif(b: Uint8Array): Rgba {
  const u16 = (i: number) => b[i] | (b[i + 1] << 8);
  const [width, height] = [u16(6), u16(8)];
  check(width, height);
  let at = 13;
  let table: Uint8Array | null = null;
  if (b[10] & 0x80) {
    const n = 3 << ((b[10] & 7) + 1);
    table = b.subarray(at, at + n);
    at += n;
  }
  let transparent = -1;
  const skip = () => {
    while (at < b.length && b[at]) at += b[at] + 1;
    at++;
  };
  while (at < b.length) {
    const tag = b[at++];
    if (tag === 0x21) {
      if (b[at] === 0xf9 && b[at + 2] & 1) transparent = b[at + 5];
      at++;
      skip();
      continue;
    }
    if (tag !== 0x2c) break;
    const [fx, fy, fw, fh, flags] = [u16(at), u16(at + 2), u16(at + 4), u16(at + 6), b[at + 8]];
    at += 9;
    if (flags & 0x80) {
      const n = 3 << ((flags & 7) + 1);
      table = b.subarray(at, at + n);
      at += n;
    }
    if (!table) throw new Bad("la imagen está dañada");
    const min = b[at++];
    const parts: number[] = [];
    while (at < b.length && b[at]) {
      for (let i = 1; i <= b[at]; i++) parts.push(b[at + i]);
      at += b[at] + 1;
    }
    const pixels = lzw(parts, min, fw * fh);
    const out = new Uint8ClampedArray(width * height * 4);
    const order = flags & 0x40 ? [[0, 8], [4, 8], [2, 4], [1, 2]].flatMap(([s, k]) => Array.from({ length: Math.max(0, Math.ceil((fh - s) / k)) }, (_, i) => s + i * k)) : Array.from({ length: fh }, (_, i) => i);
    order.forEach((y, line) => {
      for (let x = 0; x < fw; x++) {
        const c = pixels[line * fw + x] ?? 0;
        if (c === transparent || fx + x >= width || fy + y >= height) continue;
        out.set([table![c * 3], table![c * 3 + 1], table![c * 3 + 2], 255], ((fy + y) * width + fx + x) * 4);
      }
    });
    return { data: out, width, height };
  }
  throw new Bad("la imagen está dañada");
}

function lzw(data: number[], min: number, count: number): Uint8Array {
  const out = new Uint8Array(count);
  const [clear, end] = [1 << min, (1 << min) + 1];
  let dict: number[][] = [];
  let [size, bits, nbits, n] = [min + 1, 0, 0, 0];
  let last: number[] | null = null;
  const reset = () => {
    dict = Array.from({ length: clear }, (_, i) => [i]);
    dict.push([], []);
    size = min + 1;
    last = null;
  };
  reset();
  for (const byte of data) {
    bits |= byte << nbits;
    nbits += 8;
    while (nbits >= size) {
      const code = bits & ((1 << size) - 1);
      bits >>>= size;
      nbits -= size;
      if (code === clear) {
        reset();
        continue;
      }
      if (code === end || n >= count) return out;
      const entry: number[] = dict[code] ?? (last ? [...last, last[0]] : []);
      if (!entry.length) throw new Bad("la imagen está dañada");
      for (const p of entry) if (n < count) out[n++] = p;
      if (last && dict.length < 4096) {
        dict.push([...last, entry[0]]);
        if (dict.length === 1 << size && size < 12) size++;
      }
      last = entry;
    }
  }
  return out;
}

// ---- JPEG y WebP
const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const wasm = (file: string) => WebAssembly.compile(readFileSync(require.resolve(file)));

/** Tamaño y giro que declara un JPEG (Exif), sin decodificarlo. */
function jpegInfo(b: Uint8Array): { width: number; height: number; turn: number } {
  let [width, height, turn] = [0, 0, 1];
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 2; at + 9 < b.length && b[at] === 0xff; ) {
    const m = b[at + 1];
    const len = v.getUint16(at + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      [height, width] = [v.getUint16(at + 5), v.getUint16(at + 7)];
      break;
    }
    if (m === 0xe1 && String.fromCharCode(...b.subarray(at + 4, at + 8)) === "Exif") {
      const t = at + 10;
      const le = b[t] === 0x49;
      const ifd = t + v.getUint32(t + 4, le);
      const n = ifd + 2 <= b.length ? v.getUint16(ifd, le) : 0;
      for (let i = 0; i < n && ifd + 2 + i * 12 + 12 <= b.length; i++) if (v.getUint16(ifd + 2 + i * 12, le) === 0x0112) turn = v.getUint16(ifd + 2 + i * 12 + 8, le);
    }
    at += 2 + len;
  }
  return { width, height, turn };
}

async function decodeJpeg(b: Uint8Array): Promise<Rgba> {
  const mod = await import("@jsquash/jpeg/decode.js");
  await mod.init(await wasm("@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm"));
  const img = await mod.default(ab(b));
  return { data: img.data as Uint8ClampedArray, width: img.width, height: img.height };
}
async function encodeJpeg(img: Rgba): Promise<Uint8Array> {
  const mod = await import("@jsquash/jpeg/encode.js");
  await mod.init(await wasm("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm"));
  return new Uint8Array(await mod.default(img as unknown as ImageData, { quality: 86 }));
}
async function decodeWebp(b: Uint8Array): Promise<Rgba> {
  const mod = await import("@jsquash/webp/decode.js");
  await mod.init(await wasm("@jsquash/webp/codec/dec/webp_dec.wasm"));
  const img = await mod.default(ab(b));
  check(img.width, img.height);
  return { data: img.data as Uint8ClampedArray, width: img.width, height: img.height };
}

// ---- ajustes
/** Endereza según el giro que anotó la cámara (Exif, 1 a 8). */
function upright(img: Rgba, turn: number): Rgba {
  if (turn < 2 || turn > 8) return img;
  const { width: w, height: h, data } = img;
  const swap = turn >= 5;
  const out = new Uint8ClampedArray(data.length);
  const [W, H] = swap ? [h, w] : [w, h];
  const from = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const to = new Uint32Array(out.buffer);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [sx, sy] = turn === 2 ? [w - 1 - x, y] : turn === 3 ? [w - 1 - x, h - 1 - y] : turn === 4 ? [x, h - 1 - y] : turn === 5 ? [y, x] : turn === 6 ? [y, h - 1 - x] : turn === 7 ? [w - 1 - y, h - 1 - x] : [w - 1 - y, x];
      to[y * W + x] = from[sy * w + sx];
    }
  return { data: out, width: W, height: H };
}

/** Reduce promediando cada área, para que no salgan dientes. */
function shrink(img: Rgba, max = MAX_SIDE): Rgba {
  const k = max / Math.max(img.width, img.height);
  if (k >= 1) return img;
  const [w, h] = [Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k))];
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const [y0, y1] = [Math.floor(y / k), Math.max(Math.floor(y / k) + 1, Math.min(img.height, Math.floor((y + 1) / k)))];
    for (let x = 0; x < w; x++) {
      const [x0, x1] = [Math.floor(x / k), Math.max(Math.floor(x / k) + 1, Math.min(img.width, Math.floor((x + 1) / k)))];
      let [r, g, b, a, n] = [0, 0, 0, 0, 0];
      for (let sy = y0; sy < y1; sy++)
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * img.width + sx) * 4;
          const al = img.data[i + 3];
          r += img.data[i] * al;
          g += img.data[i + 1] * al;
          b += img.data[i + 2] * al;
          a += al;
          n++;
        }
      out.set(a ? [r / a, g / a, b / a, a / n] : [0, 0, 0, 0], (y * w + x) * 4);
    }
  }
  return { data: out, width: w, height: h };
}

/** Solo el trazo: el papel (claro o con sombra) queda transparente y lo que sobra alrededor se recorta. */
function ink(img: Rgba): Rgba {
  const { width: w, height: h, data } = img;
  const light = new Float32Array(w * h);
  let transparent = 0;
  for (let i = 0; i < w * h; i++) {
    light[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
    if (data[i * 4 + 3] < 128) transparent++;
  }
  // Ya viene sin fondo (dibujada en la interfaz o recortada antes): solo se ajusta al trazo.
  if (transparent < w * h * 0.2) {
    // El papel de cada zona es su tono más claro: una sombra no cuenta como tinta.
    const cell = Math.max(16, Math.round(Math.max(w, h) / 24));
    const [cw, ch] = [Math.ceil(w / cell), Math.ceil(h / cell)];
    const paper = new Float32Array(cw * ch);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = Math.floor(y / cell) * cw + Math.floor(x / cell);
      paper[c] = Math.max(paper[c], light[y * w + x]);
    }
    const at = (x: number, y: number) => paper[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const [fx, fy] = [x / cell - 0.5, y / cell - 0.5];
      const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
      const [tx, ty] = [fx - ix, fy - iy];
      const p = (at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx) * (1 - ty) + (at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx) * ty;
      const i = y * w + x;
      const dark = (p - light[i]) / Math.max(40, p);
      data[i * 4 + 3] = Math.round(Math.min(1, Math.max(0, (dark - 0.16) / 0.22)) * 255);
    }
  }
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (data[(y * w + x) * 4 + 3] > 60) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  if (x1 < x0) throw new Bad("no se ve ningún trazo en la imagen de la firma");
  const pad = 4;
  [x0, y0, x1, y1] = [Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(w - 1, x1 + pad), Math.min(h - 1, y1 + pad)];
  const [W, H] = [x1 - x0 + 1, y1 - y0 + 1];
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) out.set(data.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x0 + W) * 4), y * W * 4);
  return shrink({ data: out, width: W, height: H }, 900);
}

/** Recorte centrado a una proporción y, si va en círculo, sin lo de afuera. */
function crop(img: Rgba, ratio: number, round: boolean): Rgba {
  const own = img.width / img.height;
  const [w, h] = own > ratio ? [Math.max(1, Math.round(img.height * ratio)), img.height] : [img.width, Math.max(1, Math.round(img.width / ratio))];
  const [x0, y0] = [(img.width - w) >> 1, (img.height - h) >> 1];
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) data.set(img.data.subarray(((y + y0) * img.width + x0) * 4, ((y + y0) * img.width + x0 + w) * 4), y * w * 4);
  if (round)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        // El borde se suaviza en un pixel.
        const d = (1 - Math.hypot((x + 0.5 - w / 2) / (w / 2), (y + 0.5 - h / 2) / (h / 2))) * (Math.min(w, h) / 2);
        if (d < 1) data[(y * w + x) * 4 + 3] *= Math.max(0, d);
      }
  return { data, width: w, height: h };
}
/** JPG no tiene transparencia: lo transparente queda blanco. */
function onWhite(img: Rgba): Rgba {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    if (a < 1) for (const k of [0, 1, 2]) d[i + k] = d[i + k] * a + 255 * (1 - a);
    d[i + 3] = 255;
  }
  return img;
}
async function encodeWebp(img: Rgba): Promise<Uint8Array> {
  const mod = await import("@jsquash/webp/encode.js");
  await mod.init(await WebAssembly.compile(readFileSync(require.resolve("@jsquash/webp/codec/enc/webp_enc_simd.wasm"))));
  return new Uint8Array(await mod.default({ data: img.data, width: img.width, height: img.height } as ImageData, { quality: 88 }));
}

async function run(job: ImageJob): Promise<ImageResult> {
  const b = job.bytes;
  const kind = b[0] === 0x89 ? "png" : b[0] === 0xff ? "jpeg" : b[0] === 0x47 ? "gif" : b[8] === 0x57 ? "webp" : null;
  if (!kind) throw new Bad(`ese formato de imagen no se puede ${job.to ? "convertir" : "poner en un documento"}: súbela como PNG o JPEG`);
  if (!job.ink && !job.to && kind === "png") {
    const [width, height] = pngSize(b);
    check(width, height);
    if (Math.max(width, height) <= MAX_SIDE && !b[28]) return { ok: true, bytes: b, type: "png", width, height };
  }
  let turn = 1;
  if (kind === "png" && job.to) check(...pngSize(b));
  if (kind === "jpeg") {
    const info = jpegInfo(b);
    check(info.width, info.height);
    turn = info.turn;
    if (!job.ink && !job.to && turn === 1 && Math.max(info.width, info.height) <= MAX_SIDE) return { ok: true, bytes: b, type: "jpeg", width: info.width, height: info.height };
  }
  const img = kind === "png" ? decodePng(b) : kind === "gif" ? decodeGif(b) : kind === "webp" ? await decodeWebp(b) : upright(await decodeJpeg(b), turn);
  if (job.to) {
    const { to, ratio, round } = job.to;
    const out = ratio ? crop(img, ratio, round ?? false) : img;
    const bytes = to === "png" ? encodePng(out) : to === "webp" ? await encodeWebp(out) : await encodeJpeg(onWhite(out));
    return { ok: true, bytes, type: to, width: out.width, height: out.height };
  }
  const done = job.ink ? ink(shrink(img)) : shrink(img);
  let clear = false;
  for (let i = 3; i < done.data.length && !clear; i += 4) clear = done.data[i] < 250;
  const bytes = clear || kind !== "jpeg" ? encodePng(done) : await encodeJpeg(done);
  return { ok: true, bytes, type: clear || kind !== "jpeg" ? "png" : "jpeg", width: done.width, height: done.height };
}

try {
  const r = await run(workerData as ImageJob);
  parentPort!.postMessage(r);
} catch (e) {
  parentPort!.postMessage({ ok: false, why: e instanceof Bad ? e.message : "la imagen está dañada" } satisfies ImageResult);
}
