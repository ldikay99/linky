/**
 * Ancho y alto que declara una imagen en su encabezado, sin decodificarla: se mira antes de abrirla, porque pocos bytes
 * pueden declarar millones de píxeles. null: no es PNG, JPEG, GIF ni WebP, o su tamaño no se puede leer.
 */
import { MAX_PIXELS } from "./types.ts";

export type Size = { width: number; height: number };

const tag = (b: Buffer, at: number) => b.toString("latin1", at, at + 4);
const largest = (sizes: Size[]) => sizes.filter((s) => s.width > 0 && s.height > 0).sort((x, y) => y.width * y.height - x.width * x.height)[0] ?? null;

function jpeg(b: Buffer): Size | null {
  for (let at = 2; at + 9 <= b.length && b[at] === 0xff; ) {
    const m = b[at + 1];
    if (m === 0xff) at++;
    else if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) at += 2;
    else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return largest([{ height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) }]);
    else if (m === 0xda || m === 0xd9) break;
    else at += 2 + b.readUInt16BE(at + 2);
  }
  return null;
}

/** La pantalla que declara y cada cuadro: un cuadro puede ser más grande que la pantalla. */
function gif(b: Buffer): Size | null {
  if (b.length < 13) return null;
  const sizes = [{ width: b.readUInt16LE(6), height: b.readUInt16LE(8) }];
  const table = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  /** Salta los subbloques: largo y datos, hasta uno vacío. */
  const skip = (at: number) => {
    while (at < b.length && b[at]) at += b[at] + 1;
    return at + 1;
  };
  for (let at = 13 + table(b[10]); at < b.length && b[at] !== 0x3b; ) {
    if (b[at] === 0x21) at = skip(at + 2);
    else if (b[at] === 0x2c && at + 10 <= b.length) {
      sizes.push({ width: b.readUInt16LE(at + 1) + b.readUInt16LE(at + 5), height: b.readUInt16LE(at + 3) + b.readUInt16LE(at + 7) });
      at = skip(at + 11 + table(b[at + 9]));
    } else return null;
  }
  return largest(sizes);
}

/** El lienzo (VP8X) y cada imagen que trae dentro. */
function webp(b: Buffer): Size | null {
  const sizes: Size[] = [];
  const walk = (from: number, to: number) => {
    for (let at = from; at + 8 <= to; ) {
      const kind = tag(b, at), len = b.readUInt32LE(at + 4), d = at + 8;
      if (kind === "VP8X" && d + 10 <= to) sizes.push({ width: b.readUIntLE(d + 4, 3) + 1, height: b.readUIntLE(d + 7, 3) + 1 });
      else if (kind === "VP8 " && d + 10 <= to) sizes.push({ width: b.readUInt16LE(d + 6) & 0x3fff, height: b.readUInt16LE(d + 8) & 0x3fff });
      else if (kind === "VP8L" && d + 5 <= to) {
        const bits = b.readUInt32LE(d + 1);
        sizes.push({ width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 });
      } else if (kind === "ANMF") walk(d + 16, Math.min(to, d + len));
      at = d + len + (len & 1);
    }
  };
  walk(12, b.length);
  return largest(sizes);
}

export function imageSize(bytes: Uint8Array): Size | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && tag(b, 12) === "IHDR") return largest([{ width: b.readUInt32BE(16), height: b.readUInt32BE(20) }]);
  if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (tag(b, 0) === "GIF8") return gif(b);
  if (b.length >= 16 && tag(b, 0) === "RIFF" && tag(b, 8) === "WEBP") return webp(b);
  return null;
}

/** ¿Se puede abrir sin agotar la memoria? Lo que no dice su tamaño, no. */
export function fitsInMemory(bytes: Uint8Array): boolean {
  const s = imageSize(bytes);
  return s !== null && s.width * s.height <= MAX_PIXELS;
}
