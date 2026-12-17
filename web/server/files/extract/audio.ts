/**
 * Cuánto dura un audio, con los cuadros del archivo y no con lo que diga su cabecera. Lo que la librería no lee (AIFF, AMR, WMA) se
 * calcula con su propia estructura. Sin una duración medible, el audio no entra: no habría cómo aplicarle su tope.
 */
import { ADTS, BufferSource, FLAC, Input, MATROSKA, MP3, MP4, OGG, QTFF, WAVE, WEBM } from "mediabunny";
import { codedSeconds } from "../tracks.ts";
import { Rejected } from "./types.ts";

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** AIFF: cuadros y frecuencia del bloque COMM (la frecuencia, en coma flotante de 80 bits). */
function aiff(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 12, n = 0; at + 8 <= b.length && n < 1_000; n++) {
    const size = v.getUint32(at + 4);
    if (ascii(b, at, at + 4) === "COMM" && at + 26 <= b.length) {
      const frames = v.getUint32(at + 10);
      const exp = (v.getUint16(at + 16) & 0x7fff) - 16383;
      const rate = Number(v.getBigUint64(at + 18)) * 2 ** (exp - 63);
      return rate > 0 ? frames / rate : null;
    }
    at += 8 + size + (size & 1);
  }
  return null;
}

/** AMR: cuadros de 20 ms, cada uno con el largo que dice su primer byte. */
const AMR_NB = [12, 13, 15, 17, 19, 20, 26, 31, 5, 0, 0, 0, 0, 0, 0, 0];
const AMR_WB = [17, 23, 32, 36, 40, 46, 50, 58, 60, 5, 0, 0, 0, 0, 0, 0];
function amr(b: Uint8Array): number | null {
  const wide = ascii(b, 0, 9) === "#!AMR-WB\n";
  const sizes = wide ? AMR_WB : AMR_NB;
  let frames = 0;
  for (let at = wide ? 9 : 6; at < b.length; frames++) at += 1 + sizes[(b[at] >> 3) & 0x0f];
  return frames * 0.02;
}

/** WMA: duración del objeto de propiedades del archivo (en unidades de 100 ns, menos lo que espera antes de sonar). */
const FILE_PROPERTIES = [0xa1, 0xdc, 0xab, 0x8c, 0x47, 0xa9, 0xcf, 0x11, 0x8e, 0xe4, 0x00, 0xc0, 0x0c, 0x20, 0x53, 0x65];
function asf(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const header = Math.min(b.length, Number(v.getBigUint64(16, true)));
  for (let at = 30, n = 0; at + 24 <= header && n < 1_000; n++) {
    const size = Number(v.getBigUint64(at + 16, true));
    if (FILE_PROPERTIES.every((x, i) => b[at + i] === x) && at + 96 <= b.length) return Number(v.getBigUint64(at + 64, true)) / 1e7 - Number(v.getBigUint64(at + 80, true)) / 1000;
    if (size < 24) break;
    at += size;
  }
  return null;
}

export async function audioSeconds(bytes: Uint8Array): Promise<number> {
  let seconds: number | null = null;
  if (ascii(bytes, 0, 4) === "FORM") seconds = aiff(bytes);
  else if (ascii(bytes, 0, 5) === "#!AMR") seconds = amr(bytes);
  else if (bytes[0] === 0x30 && bytes[1] === 0x26 && bytes[2] === 0xb2 && bytes[3] === 0x75) seconds = asf(bytes);
  else {
    const input = new Input({ source: new BufferSource(bytes), formats: [MP4, QTFF, WEBM, MATROSKA, OGG, WAVE, MP3, ADTS, FLAC] });
    try {
      if (!(await input.canRead())) throw new Rejected("unsupported");
      // Si la librería encuentra imagen, no es un audio.
      if (await input.getPrimaryVideoTrack()) throw new Rejected("unsupported");
      if (!(await input.getPrimaryAudioTrack())) throw new Rejected("unsupported");
      seconds = await input.computeDuration();
    } finally {
      input.dispose();
    }
  }
  if (!(seconds !== null && seconds > 0 && Number.isFinite(seconds))) throw new Rejected("unsupported");
  // Lo que dicen los tiempos puede ser menos de lo que suenan los paquetes: vale lo mayor.
  return Math.max(seconds, codedSeconds(bytes) ?? 0);
}
