/**
 * Comprueba un video sin reproducirlo: cuánto dura, de qué tamaño es y si de verdad trae imagen, con el índice del propio archivo y no con
 * lo que dijo el navegador. También dice qué partes traen datos ajenos a la imagen (ubicación, cámara, nombres) para borrarlas.
 */
import { BufferSource, Input, MATROSKA, MP4, MPEG_TS, QTFF, WEBM } from "mediabunny";
import { Rejected } from "./types.ts";

export type VideoFacts = {
  seconds: number;
  width: number;
  height: number;
  /** Tramos [desde, hasta) del archivo que se borran: cajas de un MP4 o MOV con datos de quien grabó. */
  private: Array<[number, number]>;
};

/** Cajas con datos de quien grabó; `trak` y `moov` solo se recorren. */
const PRIVATE = new Set(["udta", "meta", "uuid"]);
const INSIDE = new Set(["moov", "trak"]);

function privateBoxes(b: Uint8Array, from = 0, to = b.length, out: Array<[number, number]> = []): Array<[number, number]> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = from, n = 0; at + 8 <= to && n < 10_000; n++) {
    let size = v.getUint32(at);
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
    let head = 8;
    if (size === 1 && at + 16 <= to) {
      size = Number(v.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    if (PRIVATE.has(type)) out.push([at, at + size]);
    else if (INSIDE.has(type)) privateBoxes(b, at + head, at + size, out);
    at += size;
  }
  return out;
}

export async function readVideo(bytes: Uint8Array): Promise<VideoFacts> {
  const input = new Input({ source: new BufferSource(bytes), formats: [MP4, QTFF, WEBM, MATROSKA, MPEG_TS] });
  try {
    if (!(await input.canRead())) throw new Rejected("unsupported");
    const track = await input.getPrimaryVideoTrack();
    // Sin un formato de imagen que se reconozca, nadie lo podría ver.
    if (!track || !(await track.getCodec())) throw new Rejected("unsupported");
    // La duración, de los cuadros que de verdad están y no de la cabecera, que puede decir cualquier cosa.
    const [seconds, width, height, stats] = [await input.computeDuration(), await track.getDisplayWidth(), await track.getDisplayHeight(), await track.computePacketStats(2)];
    if (!(seconds > 0 && width > 0 && height > 0 && stats.packetCount > 0)) throw new Rejected("damaged");
    return { seconds, width, height, private: String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp" ? privateBoxes(bytes) : [] };
  } finally {
    input.dispose();
  }
}
