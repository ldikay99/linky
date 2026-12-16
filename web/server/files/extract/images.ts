/**
 * Imágenes que la IA y Azure no leen tal cual (HEIC/HEIF, AVIF, TIFF, BMP, ICO y RAW de cámara) → JPEG o PNG.
 * Todo con WebAssembly y JavaScript: sin binarios nativos, sin descargas y con el tamaño en píxeles acotado antes de
 * reservar memoria. Salida de hasta MAX_SIDE px por lado; PNG solo si la imagen tiene transparencia real.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import { biggestPreview, tiffLooksRaw } from "./raw.ts";
import { MAX_PIXELS, MAX_SIDE, Rejected, type Converted, type ImageFamily } from "./types.ts";

const require = createRequire(import.meta.url);

type Rgba = { data: Uint8ClampedArray; width: number; height: number };

function checkSize(w: number, h: number) {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) throw new Rejected("damaged", "Dimensiones inválidas");
  if (w * h > MAX_PIXELS) throw new Rejected("heavy", `${w}x${h} px supera ${MAX_PIXELS / 1e6} MP`);
}

/** Ancho y alto declarados en la caja `ispe` de un archivo HEIF/AVIF, antes de decodificar nada. */
function ispe(b: Uint8Array): [number, number] | null {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const i = buf.indexOf("ispe");
  if (i < 0 || i + 16 > buf.length) return null;
  return [buf.readUInt32BE(i + 8), buf.readUInt32BE(i + 12)];
}

async function decodeHeif(b: Uint8Array): Promise<Rgba> {
  const dims = ispe(b);
  if (dims) checkSize(dims[0], dims[1]);
  const lib = require("libheif-js/wasm-bundle") as { HeifDecoder: new () => { decode(b: Uint8Array): Array<{ get_width(): number; get_height(): number; display(t: { data: Uint8ClampedArray; width: number; height: number }, cb: (r: unknown) => void): void }> } };
  let images;
  try {
    images = new lib.HeifDecoder().decode(b);
  } catch {
    throw new Rejected("damaged", "HEIF ilegible");
  }
  const img = images?.[0];
  if (!img) throw new Rejected("damaged", "HEIF sin imágenes");
  const width = img.get_width();
  const height = img.get_height();
  checkSize(width, height);
  const target = { data: new Uint8ClampedArray(width * height * 4), width, height };
  await new Promise<void>((resolve, reject) => img.display(target, (r) => (r ? resolve() : reject(new Rejected("damaged", "No se pudo decodificar el HEIF")))));
  return target;
}

let wasm: Promise<void> | null = null;
async function decodeAvif(b: Uint8Array): Promise<Rgba> {
  const dims = ispe(b);
  if (dims) checkSize(dims[0], dims[1]);
  const mod = await import("@jsquash/avif/decode.js");
  wasm ??= WebAssembly.compile(readFileSync(require.resolve("@jsquash/avif/codec/dec/avif_dec.wasm"))).then((m) => mod.init(m));
  await wasm;
  try {
    const out = await mod.default(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    if (!out) throw new Rejected("damaged", "AVIF ilegible");
    checkSize(out.width, out.height);
    return { data: out.data as Uint8ClampedArray, width: out.width, height: out.height };
  } catch (e) {
    if (e instanceof Rejected) throw e;
    throw new Rejected("damaged", "AVIF ilegible");
  }
}

function decodeTiff(b: Uint8Array): Rgba {
  const UTIF = require("utif2") as { decode(b: Uint8Array): Array<Record<string, unknown> & { width: number; height: number }>; decodeImage(b: Uint8Array, ifd: unknown): void; toRGBA8(ifd: unknown): Uint8Array };
  let ifds;
  try {
    ifds = UTIF.decode(b);
  } catch {
    throw new Rejected("damaged", "TIFF ilegible");
  }
  const first = ifds?.[0];
  if (!first) throw new Rejected("damaged", "TIFF vacío");
  // El tamaño sale de las etiquetas del IFD (t256 ancho, t257 alto) antes de reservar memoria.
  const w = (first.t256 as number[] | undefined)?.[0] ?? first.width;
  const h = (first.t257 as number[] | undefined)?.[0] ?? first.height;
  checkSize(w, h);
  try {
    UTIF.decodeImage(b, first);
    const rgba = UTIF.toRGBA8(first);
    return { data: new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width: first.width, height: first.height };
  } catch {
    throw new Rejected("unsupported", "Compresión de TIFF no soportada");
  }
}

/** BMP (DIB de 1, 4, 8, 16, 24 y 32 bits sin compresión o con máscaras). `dib`: sin la cabecera de archivo (dentro de un ICO). */
export function decodeBmp(b: Uint8Array, dib = false, icoMask = false): Rgba {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const base = dib ? 0 : 14;
  if (b.length < base + 12) throw new Rejected("damaged", "BMP truncado");
  const hdr = v.getUint32(base, true);
  let width: number;
  let height: number;
  let bpp: number;
  let comp = 0;
  let colors = 0;
  if (hdr === 12) {
    width = v.getUint16(base + 4, true);
    height = v.getUint16(base + 6, true);
    bpp = v.getUint16(base + 10, true);
  } else if (hdr >= 40 && b.length >= base + 40) {
    width = v.getInt32(base + 4, true);
    height = v.getInt32(base + 8, true);
    bpp = v.getUint16(base + 14, true);
    comp = v.getUint32(base + 16, true);
    colors = v.getUint32(base + 32, true);
  } else throw new Rejected("damaged", "Cabecera de BMP inválida");
  const topDown = height < 0;
  let h = Math.abs(height);
  if (icoMask) h = Math.floor(h / 2); // ICO: alto doble (imagen + máscara AND)
  checkSize(width, h);
  if (comp !== 0 && comp !== 3) throw new Rejected("unsupported", "BMP comprimido (RLE)");
  const palSize = bpp <= 8 ? (colors || 1 << bpp) * (hdr === 12 ? 3 : 4) : 0;
  let maskAt = base + hdr;
  const masks = [0xff0000, 0xff00, 0xff, 0];
  if (comp === 3 && hdr === 40 && (bpp === 16 || bpp === 32)) {
    for (let i = 0; i < 3; i++) masks[i] = v.getUint32(maskAt + i * 4, true);
    maskAt += 12;
  } else if (hdr >= 56 && (bpp === 16 || bpp === 32)) for (let i = 0; i < 4; i++) masks[i] = v.getUint32(base + 40 + i * 4, true);
  else if (bpp === 16) {
    masks[0] = 0x7c00;
    masks[1] = 0x03e0;
    masks[2] = 0x001f;
  }
  const palAt = base + hdr + (comp === 3 && hdr === 40 ? 12 : 0);
  const dataAt = dib ? palAt + palSize : v.getUint32(10, true);
  const stride = Math.floor((width * bpp + 31) / 32) * 4;
  if (dataAt + stride * h > b.length + stride) throw new Rejected("damaged", "BMP truncado");
  const out = new Uint8ClampedArray(width * h * 4);
  const shift = (m: number) => {
    let s = 0;
    while (m && !(m & 1)) {
      m >>>= 1;
      s++;
    }
    return [s, m] as const;
  };
  const chan = (val: number, m: number) => {
    if (!m) return 255;
    const [s, max] = shift(m);
    return Math.round((((val & m) >>> s) * 255) / max);
  };
  let anyAlpha = false;
  for (let y = 0; y < h; y++) {
    const row = dataAt + (topDown ? y : h - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let r = 0;
      let g = 0;
      let bl = 0;
      let a = 255;
      if (bpp <= 8) {
        const per = 8 / bpp;
        const byte = b[row + Math.floor(x / per)];
        const idx = (byte >> (8 - bpp - (x % per) * bpp)) & ((1 << bpp) - 1);
        const p = palAt + idx * (hdr === 12 ? 3 : 4);
        bl = b[p];
        g = b[p + 1];
        r = b[p + 2];
      } else if (bpp === 24) {
        bl = b[row + x * 3];
        g = b[row + x * 3 + 1];
        r = b[row + x * 3 + 2];
      } else if (bpp === 32) {
        const px = v.getUint32(row + x * 4, true);
        if (comp === 3 || hdr >= 56) {
          r = chan(px, masks[0]);
          g = chan(px, masks[1]);
          bl = chan(px, masks[2]);
          a = masks[3] ? chan(px, masks[3]) : 255;
        } else {
          bl = px & 0xff;
          g = (px >> 8) & 0xff;
          r = (px >> 16) & 0xff;
          a = (px >>> 24) & 0xff;
        }
        if (a) anyAlpha = true;
      } else if (bpp === 16) {
        const px = v.getUint16(row + x * 2, true);
        r = chan(px, masks[0]);
        g = chan(px, masks[1]);
        bl = chan(px, masks[2]);
      } else throw new Rejected("unsupported", `BMP de ${bpp} bits`);
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = bl;
      out[o + 3] = a;
    }
  }
  // BMP de 32 bits sin canal alfa real (todo cero): es opaco. Con máscara AND de ICO, 1 = transparente.
  if (bpp === 32 && !anyAlpha && !icoMask) for (let i = 3; i < out.length; i += 4) out[i] = 255;
  if (icoMask && (bpp < 32 || !anyAlpha)) {
    const maskStride = Math.floor((width + 31) / 32) * 4;
    const maskAtRows = dataAt + stride * h;
    for (let y = 0; y < h; y++) {
      const row = maskAtRows + (topDown ? y : h - 1 - y) * maskStride;
      for (let x = 0; x < width; x++) {
        const bit = (b[row + (x >> 3)] >> (7 - (x & 7))) & 1;
        out[(y * width + x) * 4 + 3] = bit ? 0 : 255;
      }
    }
  }
  return { data: out, width, height: h };
}

/** ICO: se queda el fotograma más grande; si es PNG se devuelve tal cual. */
function decodeIco(b: Uint8Array): Rgba | { png: Uint8Array } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = v.getUint16(4, true);
  let best: { at: number; len: number; px: number } | null = null;
  for (let i = 0; i < n && i < 64 && 6 + i * 16 + 16 <= b.length; i++) {
    const e = 6 + i * 16;
    const w = b[e] || 256;
    const h = b[e + 1] || 256;
    const len = v.getUint32(e + 8, true);
    const at = v.getUint32(e + 12, true);
    if (at + len > b.length) continue;
    if (!best || w * h > best.px) best = { at, len, px: w * h };
  }
  if (!best) throw new Rejected("damaged", "ICO sin fotogramas");
  const frame = b.subarray(best.at, best.at + best.len);
  if (frame[0] === 0x89 && frame[1] === 0x50) return { png: frame };
  return decodeBmp(frame, true, true);
}

// ---------------------------------------------------------------- salida

/** Reduce con promedio de área (buena calidad para capturas de pantalla y fotos) hasta MAX_SIDE por lado. */
function downscale(img: Rgba): Rgba {
  const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  if (k === 1) return img;
  const tw = Math.max(1, Math.round(img.width * k));
  const th = Math.max(1, Math.round(img.height * k));
  const sum = new Float32Array(tw * th * 4);
  const cnt = new Uint32Array(tw * th);
  for (let y = 0; y < img.height; y++) {
    const ty = Math.min(th - 1, Math.floor(y * k));
    for (let x = 0; x < img.width; x++) {
      const t = ty * tw + Math.min(tw - 1, Math.floor(x * k));
      const s = (y * img.width + x) * 4;
      const a = img.data[s + 3];
      // Se pondera por la opacidad para que los bordes transparentes no oscurezcan.
      sum[t * 4] += img.data[s] * a;
      sum[t * 4 + 1] += img.data[s + 1] * a;
      sum[t * 4 + 2] += img.data[s + 2] * a;
      sum[t * 4 + 3] += a;
      cnt[t]++;
    }
  }
  const out = new Uint8ClampedArray(tw * th * 4);
  for (let t = 0; t < tw * th; t++) {
    const a = sum[t * 4 + 3];
    out[t * 4] = a ? sum[t * 4] / a : 0;
    out[t * 4 + 1] = a ? sum[t * 4 + 1] / a : 0;
    out[t * 4 + 2] = a ? sum[t * 4 + 2] / a : 0;
    out[t * 4 + 3] = cnt[t] ? a / cnt[t] : 0;
  }
  return { data: out, width: tw, height: th };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

export function encodePng(img: Rgba): Uint8Array {
  const { width, height, data } = img;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const chunk = (type: string, body: Uint8Array) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "ascii");
    out.set(body, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", new Uint8Array())]);
}

let jpegWasm: Promise<void> | null = null;
async function encodeJpeg(img: Rgba): Promise<Uint8Array> {
  const mod = await import("@jsquash/jpeg/encode.js");
  jpegWasm ??= WebAssembly.compile(readFileSync(require.resolve("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm"))).then((m) => mod.init(m));
  await jpegWasm;
  return new Uint8Array(await mod.default({ data: img.data, width: img.width, height: img.height } as ImageData, { quality: 86 }));
}

async function finish(img: Rgba, note: string): Promise<Converted> {
  const small = downscale(img);
  let alpha = false;
  for (let i = 3; i < small.data.length; i += 4 * 7) if (small.data[i] < 250) alpha = true;
  const resized = small !== img ? ` y reducida a ${small.width}x${small.height}` : "";
  if (alpha) return { bytes: encodePng(small), mediaType: "image/png", ext: "png", width: small.width, height: small.height, note: `${note} a PNG${resized}` };
  return { bytes: await encodeJpeg(small), mediaType: "image/jpeg", ext: "jpg", width: small.width, height: small.height, note: `${note} a JPEG${resized}` };
}

export async function convertImage(b: Uint8Array, family: ImageFamily): Promise<Converted> {
  switch (family) {
    case "heic":
      return finish(await decodeHeif(b), "HEIC convertida");
    case "avif":
      return finish(await decodeAvif(b), "AVIF convertida");
    case "bmp":
      return finish(decodeBmp(b), "BMP convertida");
    case "ico": {
      const r = decodeIco(b);
      if ("png" in r) return { bytes: r.png, mediaType: "image/png", ext: "png", width: 0, height: 0, note: "Icono ICO convertido a PNG" };
      return finish(r, "Icono ICO convertido");
    }
    case "tiff": {
      // Un TIFF de cámara es un RAW: se usa su vista previa. Uno normal se decodifica.
      if (!tiffLooksRaw(b)) {
        try {
          return await finish(decodeTiff(b), "TIFF convertida");
        } catch (e) {
          if (!(e instanceof Rejected) || e.failure === "heavy") throw e;
        }
      }
      return rawPreview(b);
    }
    case "raw":
      return rawPreview(b);
  }
}

function rawPreview(b: Uint8Array): Converted {
  const j = biggestPreview(b);
  if (!j) throw new Rejected("unsupported", "Foto RAW sin vista previa JPEG");
  const bytes = b.slice(j.start, j.end);
  return { bytes, mediaType: "image/jpeg", ext: "jpg", width: j.width, height: j.height, note: `Foto RAW: se guardó su vista previa JPEG de ${j.width}x${j.height}; los datos del sensor no se leen` };
}
