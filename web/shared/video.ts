/**
 * Videos de evidencia: los topes y cómo se comprime cada uno. El navegador de la persona lo comprime antes de subirlo
 * (client/src/features/chat/video/) y el servidor comprueba el resultado con los mismos topes (server/files/video.ts).
 */
export const VIDEO = {
  /** Duración máxima en segundos: la cambia el admin en el panel, entre `min` y `max` (o LINKY_WEB_VIDEO_SECONDS). */
  seconds: { default: 180, min: 30, max: 600 },
  perMessage: 2,
  /** Lado mayor del resultado, y el que recibe el servidor. */
  longSide: 2560,
  /** El original más pesado que se abre. No se sube: se lee por partes en el equipo de la persona. */
  inputGb: 2,
  /** Voz clara en un solo canal. */
  audioBitrate: 48_000,
} as const;

/** El último cuadro o el sonido pueden pasar un poco del corte: menos de esto no cuenta como más largo. */
const SLACK = 0.5;
export const tooLong = (seconds: number, max: number) => seconds > max + SLACK;

export type VideoTraits = {
  width: number;
  height: number;
  fps: number;
  seconds: number;
  /** Grabación de pantalla (colores planos y texto) o cámara. */
  screen: boolean;
};

export type VideoPlan = {
  width: number;
  height: number;
  /** null: los cuadros del original, que ya son pocos. */
  fps: number | null;
  /** Calidad constante (H.264, 0 a 51; más alto pesa menos) o, sin ella, bits por segundo. */
  quantizer: number | null;
  bitrate: number;
  /** Si pasa de este peso, no sirve. */
  maxBytes: number;
};

/**
 * Pantalla: pocos cuadros, y más calidad y puntos por cuadro, que casi no pesan porque cambia poco y así el texto se lee. Cámara: más
 * cuadros y algo menos de calidad. `floor` y `least`: bits por punto y lado mayor con los que todavía se entiende; con menos, es mejor
 * decir que no cabe. Los valores salen de medir los dos casos (docs/ARQUITECTURA.md).
 */
const PROFILE = {
  screen: { side: 2560, least: 1280, fps: 15, quantizer: 28, bitrate: 1_200_000, ceiling: 1_800_000, floor: 0.01 },
  camera: { side: 1920, least: 640, fps: 30, quantizer: 33, bitrate: 1_600_000, ceiling: 2_600_000, floor: 0.015 },
} as const;

const FULL_HD = 1920 * 1080;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Cómo comprimir un video para que se vea bien y quepa en `maxBytes`. Con calidad constante el peso lo decide el contenido, así que no se
 * toca la resolución; con tasa fija se ajustan cuadros y resolución a lo que cabe. null: no cabe sin volverse ilegible.
 */
export function planVideo(v: VideoTraits, maxBytes: number, how: { constant: boolean; tighter?: number }): VideoPlan | null {
  const p = PROFILE[v.screen ? "screen" : "camera"];
  const fit = (side: number) => {
    const k = Math.min(1, side / Math.max(v.width, v.height));
    return { width: even(v.width * k), height: even(v.height * k) };
  };
  let size = fit(p.side);
  let fps: number = p.fps;
  const seconds = Math.max(1, v.seconds);
  const share = ((size.width * size.height) / FULL_HD) ** 0.75;
  // Lo que cabe: el tope repartido en la duración, menos el sonido y lo que ocupa el contenedor.
  const room = ((maxBytes * 8 * 0.9) / seconds - VIDEO.audioBitrate) * (how.tighter ?? 1);
  const bitrate = Math.min(room, Math.max(250_000, p.bitrate * share));
  const plan = (quantizer: number | null, max: number): VideoPlan => ({ ...size, fps: v.fps > 0 && v.fps < fps + 0.5 ? null : fps, quantizer, bitrate: Math.round(Math.max(bitrate, 60_000)), maxBytes: Math.round(Math.min(max, maxBytes * 0.98)) });
  if (how.constant) return plan(p.quantizer, ((p.ceiling * Math.max(share, 0.3) + VIDEO.audioBitrate) * seconds) / 8 + 500_000);
  const starved = () => bitrate / (size.width * size.height * Math.min(fps, v.fps || fps)) < p.floor;
  if (starved() && !v.screen) fps = 24;
  for (const side of [1920, 1600, 1280, 960, 854, 640]) {
    if (!starved() || side < p.least) break;
    if (side < Math.max(size.width, size.height)) size = fit(side);
  }
  return starved() ? null : plan(null, maxBytes);
}

/** 1:05, 12:30 o 1:02:03. */
export function clockOf(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const starts = (b: Uint8Array, ...sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);

/** ¿Puede ser un video? Por su comienzo (basta con 1 KB), no por el nombre: un .ts suele ser código. Si resulta ser solo audio, se sabe al abrirlo. */
export function maybeVideo(b: Uint8Array): boolean {
  const box = ascii(b, 4, 8);
  if (box === "ftyp") return !/^(M4A |M4B |avif|avis|hei[cmsx]|hev[cmsx]|mif1|msf1|heif|crx )/.test(ascii(b, 8, 12));
  if (box === "moov" || (box === "mdat" && b[0] === 0) || (box === "wide" && b[3] === 8)) return true; // QuickTime antiguo
  if (starts(b, 0x1a, 0x45, 0xdf, 0xa3)) return true; // WebM y Matroska
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "AVI ") return true;
  if (ascii(b, 0, 3) === "FLV" || starts(b, 0, 0, 1, 0xba) || starts(b, 0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) return true; // FLV, MPEG, WMV
  if (b.length > 384 && b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47) return true; // MPEG-TS
  return b.length > 580 && b[4] === 0x47 && b[196] === 0x47 && b[388] === 0x47 && b[580] === 0x47; // MPEG-TS de videocámara
}
