/**
 * La imagen preparada para el lector de texto (ocr.ts): sobre un fondo que contraste, de un tamaño cómodo, enderezada y en la
 * posición que se pida. Solo se usa cuando la primera lectura no salió bien. Si no se puede dibujar, se queda con la original.
 */
import type { Canvas, Image } from "@napi-rs/canvas";

/** Más píxeles que estos no se vuelven a dibujar. */
const MAX_PIXELS = 40_000_000;
/** Lado largo al preparar: la letra muy pequeña se amplía y una foto enorme se reduce. */
const SMALL = 1200, LARGE = 2400;

export type Prepared = { /** La imagen enderezada y girada estos grados, como JPEG. */ turned(degrees: number): Uint8Array };

async function load(bytes: Uint8Array) {
  const canvas = await import("@napi-rs/canvas");
  const image: Image = await canvas.loadImage(Buffer.from(bytes));
  if (!image.width || !image.height || image.width * image.height > MAX_PIXELS) return null;
  return { create: canvas.createCanvas, image };
}

/** Gris de una copia pequeña, para medir sin recorrer millones de píxeles. */
function grays(create: (w: number, h: number) => Canvas, source: Image | Canvas, side: number, background: string) {
  const k = Math.min(1, side / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * k)), h = Math.max(1, Math.round(source.height * k));
  const g = create(w, h).getContext("2d");
  g.fillStyle = background;
  g.fillRect(0, 0, w, h);
  g.drawImage(source, 0, 0, w, h);
  const { data } = g.getImageData(0, 0, w, h);
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2]) / 10;
  return { gray, w, h };
}

/** ¿El fondo cambia mucho de un lado a otro (una sombra, un degradado)? */
export async function unevenLight(bytes: Uint8Array): Promise<boolean> {
  try {
    const l = await load(bytes);
    if (!l) return false;
    const { gray, w, h } = grays(l.create, l.image, 240, "#fff");
    const levels: number[] = [];
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const tile: number[] = [];
        for (let j = Math.floor((y * h) / 4); j < Math.floor(((y + 1) * h) / 4); j++) for (let i = Math.floor((x * w) / 4); i < Math.floor(((x + 1) * w) / 4); i++) tile.push(gray[j * w + i]);
        if (tile.length) levels.push(tile.sort((a, b) => a - b)[Math.floor(tile.length * 0.8)]);
      }
    }
    return Math.max(...levels) - Math.min(...levels) > 50;
  } catch {
    return false;
  }
}

/** Con fondo transparente, el fondo que deje ver lo dibujado: claro para tinta oscura y oscuro para tinta clara. */
function backgroundFor(create: (w: number, h: number) => Canvas, image: Image): string {
  const k = Math.min(1, 240 / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * k)), h = Math.max(1, Math.round(image.height * k));
  const g = create(w, h).getContext("2d");
  g.drawImage(image, 0, 0, w, h);
  const { data } = g.getImageData(0, 0, w, h);
  let clear = 0, ink = 0, light = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) clear++;
    else (ink++, (light += (data[i] + data[i + 1] + data[i + 2]) / 3));
  }
  return clear > ink / 4 && ink && light / ink > 160 ? "#111" : "#fff";
}

/**
 * Cuánto está torcido el texto (de -45 a 45 grados): el ángulo en que los trazos se juntan mejor en renglones (o en columnas,
 * si la imagen está de lado).
 */
function skew(create: (w: number, h: number) => Canvas, source: Canvas, background: string): number {
  const { gray, w, h } = grays(create, source, 700, background);
  const mean = gray.reduce((n, v) => n + v, 0) / gray.length;
  // Trazo: lo que se aparta del promedio hacia el lado contrario del fondo.
  const dark = mean > 127;
  const points: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (dark ? gray[y * w + x] < mean - 40 : gray[y * w + x] > mean + 40) points.push(x - w / 2, y - h / 2);
  if (points.length < 200 || points.length > w * h) return 0;
  const size = Math.ceil(Math.hypot(w, h)) + 2;
  const rows = new Float64Array(size), cols = new Float64Array(size);
  const sharpness = (degrees: number) => {
    const r = (degrees * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
    rows.fill(0);
    cols.fill(0);
    for (let i = 0; i < points.length; i += 2) {
      rows[(points[i] * sin + points[i + 1] * cos + size / 2) | 0]++;
      cols[(points[i] * cos - points[i + 1] * sin + size / 2) | 0]++;
    }
    const sq = (a: Float64Array) => a.reduce((n, v) => n + v * v, 0);
    return Math.max(sq(rows), sq(cols));
  };
  let best = 0, top = sharpness(0);
  for (let d = -45; d <= 45; d++) {
    const s = sharpness(d);
    if (s > top * 1.02) [best, top] = [d, s];
  }
  return best;
}

export async function prepare(bytes: Uint8Array): Promise<Prepared | null> {
  try {
    const l = await load(bytes);
    if (!l) return null;
    const { create, image } = l;
    const long = Math.max(image.width, image.height);
    const k = long > LARGE ? LARGE / long : long < SMALL ? Math.min(3, SMALL / long) : 1;
    const background = backgroundFor(create, image);
    const flat = create(Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
    const f = flat.getContext("2d");
    f.fillStyle = background;
    f.fillRect(0, 0, flat.width, flat.height);
    f.drawImage(image, 0, 0, flat.width, flat.height);
    const tilt = skew(create, flat, background);
    return {
      turned(degrees) {
        const r = ((degrees + tilt) * Math.PI) / 180;
        const cos = Math.abs(Math.cos(r)), sin = Math.abs(Math.sin(r));
        const out = create(Math.round(flat.width * cos + flat.height * sin), Math.round(flat.width * sin + flat.height * cos));
        const g = out.getContext("2d");
        g.fillStyle = background;
        g.fillRect(0, 0, out.width, out.height);
        g.translate(out.width / 2, out.height / 2);
        g.rotate(r);
        g.drawImage(flat, -flat.width / 2, -flat.height / 2);
        return out.toBuffer("image/jpeg", 92);
      },
    };
  } catch {
    return null;
  }
}
