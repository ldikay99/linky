/**
 * Fotos RAW de cámara (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF, PEF…): los datos del sensor no se leen, pero casi todas
 * traen una vista previa JPEG de buen tamaño. Se busca en la estructura TIFF (cuando la hay) y, si no, en el propio
 * archivo; se valida que sea un JPEG completo y se queda la más grande.
 */

export type EmbeddedJpeg = { start: number; end: number; width: number; height: number };

/** Fin de un JPEG que empieza en `start` (recorriendo sus segmentos) y sus dimensiones; null si está dañado. */
export function jpegAt(b: Uint8Array, start: number): EmbeddedJpeg | null {
  if (b[start] !== 0xff || b[start + 1] !== 0xd8 || b[start + 2] !== 0xff) return null;
  let p = start + 2;
  let width = 0;
  let height = 0;
  let scans = 0;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    while (b[p + 1] === 0xff) p++;
    const m = b[p + 1];
    if (m === 0xd9) return width && height && scans ? { start, end: p + 2, width, height } : null;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      p += 2;
      continue;
    }
    const len = (b[p + 2] << 8) | b[p + 3];
    if (len < 2 || p + 2 + len > b.length) return null;
    if ((m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) && !width) {
      height = (b[p + 5] << 8) | b[p + 6];
      width = (b[p + 7] << 8) | b[p + 8];
    }
    p += 2 + len;
    if (m === 0xda) {
      scans++;
      // Datos de la imagen: hasta el siguiente marcador que no sea un reinicio (FF00 es un FF dentro de los datos).
      while (p + 1 < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p++;
    }
  }
  return null;
}

type Reader = { u16: (o: number) => number; u32: (o: number) => number; ok: (o: number, n: number) => boolean };

function tiffReader(b: Uint8Array): Reader | null {
  const le = b[0] === 0x49 && b[1] === 0x49;
  const be = b[0] === 0x4d && b[1] === 0x4d;
  if (!le && !be) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { u16: (o) => v.getUint16(o, le), u32: (o) => v.getUint32(o, le), ok: (o, n) => o >= 0 && o + n <= b.length };
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };

/** Entradas de un IFD: etiqueta → valores (solo enteros). */
function ifd(b: Uint8Array, r: Reader, at: number): { tags: Map<number, number[]>; next: number } | null {
  if (!r.ok(at, 2)) return null;
  const n = r.u16(at);
  if (n > 2000 || !r.ok(at + 2, n * 12 + 4)) return null;
  const tags = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12;
    const tag = r.u16(e);
    const type = r.u16(e + 2);
    const count = r.u32(e + 4);
    const size = (TYPE_SIZE[type] ?? 0) * count;
    if (!size || count > 65_536) continue;
    const dataAt = size <= 4 ? e + 8 : r.u32(e + 8);
    if (!r.ok(dataAt, size)) continue;
    const vals: number[] = [];
    for (let k = 0; k < count; k++) vals.push(type === 3 ? r.u16(dataAt + k * 2) : type === 4 || type === 13 ? r.u32(dataAt + k * 4) : b[dataAt + k]);
    tags.set(tag, vals);
  }
  return { tags, next: r.u32(at + 2 + n * 12) };
}

/** Recorre los IFD (principal, siguientes, SubIFD y EXIF) y devuelve los JPEG que declaran. */
function viaTiff(b: Uint8Array): EmbeddedJpeg[] {
  const r = tiffReader(b);
  if (!r || !r.ok(0, 8)) return [];
  const found: EmbeddedJpeg[] = [];
  const seen = new Set<number>();
  const queue = [r.u32(4)];
  while (queue.length && seen.size < 64) {
    const at = queue.shift()!;
    if (seen.has(at)) continue;
    seen.add(at);
    const d = ifd(b, r, at);
    if (!d) continue;
    if (d.next) queue.push(d.next);
    for (const t of [0x014a, 0x8769]) for (const o of d.tags.get(t) ?? []) queue.push(o);
    const off = d.tags.get(0x0201)?.[0];
    if (off !== undefined) {
      const j = jpegAt(b, off);
      if (j) found.push(j);
    }
    const compression = d.tags.get(0x0103)?.[0];
    const strips = d.tags.get(0x0111);
    if ((compression === 6 || compression === 7) && strips?.length === 1) {
      const j = jpegAt(b, strips[0]);
      if (j) found.push(j);
    }
  }
  return found;
}

/** Busca por marcas FFD8FF en todo el archivo (CR3, RAF, CRW, X3F y los TIFF cuya estructura no ayuda). */
function viaScan(b: Uint8Array): EmbeddedJpeg[] {
  const found: EmbeddedJpeg[] = [];
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const marker = Buffer.from([0xff, 0xd8, 0xff]);
  let from = 0;
  for (let tries = 0; tries < 64; tries++) {
    const i = buf.indexOf(marker, from);
    if (i < 0) break;
    const j = jpegAt(b, i);
    if (j) {
      found.push(j);
      from = j.end;
    } else from = i + 3;
  }
  return found;
}

/** La vista previa JPEG más grande (por píxeles) con al menos 160 px de lado; null si no hay ninguna. */
export function biggestPreview(b: Uint8Array): EmbeddedJpeg | null {
  const all = [...viaTiff(b), ...viaScan(b)].filter((j) => j.width >= 160 && j.height >= 160 && (j.start > 0 || j.end < b.length));
  all.sort((x, y) => y.width * y.height - x.width * x.height || y.end - y.start - (x.end - x.start));
  return all[0] ?? null;
}

/** Pistas de que un TIFF es un RAW y no una imagen normal: DNG, matriz de color de sensor o compresiones propias de cámara. */
export function tiffLooksRaw(b: Uint8Array): boolean {
  const r = tiffReader(b);
  if (!r || !r.ok(0, 8)) return false;
  if (b[8] === 0x43 && b[9] === 0x52) return true; // CR2
  const seen = new Set<number>();
  const queue = [r.u32(4)];
  while (queue.length && seen.size < 16) {
    const at = queue.shift()!;
    if (seen.has(at)) continue;
    seen.add(at);
    const d = ifd(b, r, at);
    if (!d) continue;
    if (d.next) queue.push(d.next);
    for (const o of d.tags.get(0x014a) ?? []) queue.push(o);
    if (d.tags.has(0xc612)) return true; // DNGVersion
    const photometric = d.tags.get(0x0106)?.[0];
    if (photometric === 32803 || photometric === 34892) return true; // CFA, LinearRaw
    const compression = d.tags.get(0x0103)?.[0];
    if (compression !== undefined && [34713, 32767, 65535, 34892, 65000].includes(compression)) return true;
  }
  return false;
}
