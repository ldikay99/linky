/**
 * Comprimidos y paquetes por su contenido (nunca por la extensión): los usan el servidor, que decide, y la interfaz, que
 * avisa antes de subir. Solo firmas de formatos que no son documentos; el ZIP se resuelve aparte porque Word, Excel,
 * PowerPoint, OpenDocument y las apps de Apple son ZIP por dentro (server/files/sniff.ts).
 */

const at = (b: Uint8Array, sig: number[], from = 0) => b.length >= from + sig.length && sig.every((v, i) => b[from + i] === v);
const text = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));

/** Firmas (pocas decenas de bytes) con el nombre del formato. */
const SIGNATURES: Array<[string, number[], number?]> = [
  ["rar", [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]],
  ["7z", [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
  ["gzip", [0x1f, 0x8b, 0x08]],
  ["xz", [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]],
  ["zstd", [0x28, 0xb5, 0x2f, 0xfd]],
  ["lz4", [0x04, 0x22, 0x4d, 0x18]],
  ["lzip", [0x4c, 0x5a, 0x49, 0x50]],
  ["compress (.Z)", [0x1f, 0x9d]],
  ["cab", [0x4d, 0x53, 0x43, 0x46, 0, 0, 0, 0]],
  ["ar/deb", [0x21, 0x3c, 0x61, 0x72, 0x63, 0x68, 0x3e, 0x0a]],
  ["cpio", [0x30, 0x37, 0x30, 0x37, 0x30]],
  ["squashfs", [0x68, 0x73, 0x71, 0x73]],
  ["wim", [0x4d, 0x53, 0x57, 0x49, 0x4d]],
  ["xar/pkg", [0x78, 0x61, 0x72, 0x21]],
  ["arj", [0x60, 0xea]],
  ["stuffit", [0x53, 0x49, 0x54, 0x21]],
];

/** ¿Es un encabezado tar? (la firma "ustar" o, en los antiguos, la suma de control del bloque de 512 bytes) */
function isTar(b: Uint8Array): boolean {
  if (b.length < 512) return false;
  if (text(b, 257, 262) === "ustar") return true;
  // Tar antiguo: nombre ASCII al inicio y suma de control (octal) en 148..155 igual a la suma real del bloque.
  const field = text(b, 148, 156).replace(/\0.*$/, "").trim();
  if (!/^[0-7]{1,8}$/.test(field) || !b[0]) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : b[i];
  return sum === parseInt(field, 8) && /^[\x20-\x7e]+$/.test(text(b, 0, 16).replace(/\0.*$/, ""));
}

/**
 * Nombre del comprimido o paquete si la cabecera lo es; null si no. `head` basta con los primeros 512 bytes (el ISO y
 * el DMG, que llevan su marca más adentro o al final, se reconocen con el archivo completo en el servidor).
 */
export function archiveKind(b: Uint8Array): string | null {
  for (const [name, sig, from] of SIGNATURES) {
    if (!at(b, sig, from)) continue;
    // Una firma que es texto corriente («LZIP», «hsqs», «07070») solo cuenta si lo que sigue ya no parece texto.
    if (sig.every((v) => v >= 0x20 && v < 0x7f) && !b.subarray(sig.length, 64).some((v) => v === 0 || (v < 0x20 && v !== 9 && v !== 10 && v !== 13))) continue;
    return name;
  }
  if (text(b, 0, 3) === "BZh" && /[1-9]/.test(text(b, 3, 4)) && at(b, [0x31, 0x41, 0x59, 0x26, 0x53, 0x59], 4)) return "bzip2";
  if (text(b, 2, 5) === "-lh" || text(b, 2, 5) === "-lz") return "lzh";
  if (isTar(b)) return "tar";
  // ISO 9660 (volumen primario en el sector 16) y UDF.
  if (text(b, 0x8001, 0x8006) === "CD001" || text(b, 0x8801, 0x8806) === "CD001" || text(b, 0x9001, 0x9006) === "CD001") return "iso";
  // Imagen de disco de Apple: el bloque «koly» queda en los últimos 512 bytes.
  if (b.length >= 512 && text(b, b.length - 512, b.length - 508) === "koly") return "dmg";
  return null;
}

/** Extensiones de comprimidos: solo para decidir la prisa en la interfaz; el servidor decide por contenido. */
export const ARCHIVE_EXT = ["rar", "7z", "gz", "tgz", "tar", "bz2", "tbz", "xz", "txz", "zst", "lz", "lz4", "z", "cab", "iso", "dmg", "img", "wim", "cpio", "deb", "rpm", "pkg", "arj", "lzh", "sit"] as const;
