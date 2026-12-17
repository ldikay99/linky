/**
 * Qué traen de verdad las pistas de un archivo de audio o video, por el formato de cada una y no por la etiqueta que las nombra: en un MP4
 * la etiqueta (`hdlr`) se cambia sin romper nada, y ffmpeg —el que usan los transcriptores— reproduce igual la imagen si el formato es
 * de video. Solo recorre cabeceras, con topes, así que corre en el hilo principal.
 */

export type Tracks = {
  video: boolean;
  audio: boolean;
  /** Imágenes fijas junto al sonido (la portada o los capítulos de un audiolibro): siguen siendo audio. */
  stills: boolean;
  /** Una pista de sonido o imagen en un formato que no se reconoce: no se puede decir qué es. */
  unknown: boolean;
};

const none = (): Tracks => ({ video: false, audio: false, stills: false, unknown: false });

// ---- MP4, MOV, 3GP y M4A: el formato de cada pista es la primera entrada de su caja stsd.
const VIDEO = new Set(["avc1", "avc2", "avc3", "avc4", "hvc1", "hev1", "hvc2", "hev2", "dvh1", "dvhe", "dva1", "dvav", "vp08", "vp09", "av01", "mp4v", "s263", "h263", "mjp2", "mjpa", "mjpb", "apcn", "apch", "apcs", "apco", "ap4h", "ap4x", "dvc ", "dvcp", "dvpp", "dv5n", "dv5p", "raw ", "rle ", "smc ", "cvid", "SVQ1", "SVQ3", "encv", "vc-1", "drac", "CFHD", "Hap1", "Hap5", "HapY"]);
const STILL = new Set(["jpeg", "png "]);
const AUDIO = new Set(["mp4a", "ac-3", "ec-3", "ac-4", "alac", "fLaC", "Opus", "opus", "samr", "sawb", "sawp", "sevc", "sqcp", "ssmv", ".mp3", "mp3 ", "ulaw", "alaw", "sowt", "twos", "lpcm", "in24", "in32", "fl32", "fl64", "raw ", "ima4", "MAC3", "MAC6", "enca", "dtsc", "dtsh", "dtsl", "dtse", "mha1", "mha2", "mhm1", "mhm2", "agsm", "QDM2", "QDMC", "Qclp", "NONE"]);
/** Pistas que no son sonido ni imagen: texto, tiempos, ubicación y datos de la cámara. */
const DATA = new Set(["text", "sbtl", "subt", "clcp", "tmcd", "hint", "meta", "mebx", "gpmd", "camm", "mett", "metx", "tx3g", "wvtt", "stpp", "c608", "c708", "rtp ", "srtp"]);

type Box = { type: string; from: number; to: number; body: number };

function* boxes(b: Uint8Array, from: number, to: number): Generator<Box> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = from, n = 0; at + 8 <= to && n < 4_096; n++) {
    let size = v.getUint32(at);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) return;
      size = Number(v.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) return;
    yield { type: String.fromCharCode(...b.subarray(at + 4, at + 8)), from: at, to: at + size, body: at + head };
    at += size;
  }
}
const child = (b: Uint8Array, box: Box, type: string) => {
  for (const c of boxes(b, box.body, box.to)) if (c.type === type) return c;
  return null;
};

function iso(b: Uint8Array): Tracks | null {
  const out = none();
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let moov = false;
  for (const top of boxes(b, 0, b.length)) {
    if (top.type !== "moov") continue;
    moov = true;
    for (const trak of boxes(b, top.body, top.to)) {
      if (trak.type !== "trak") continue;
      const mdia = child(b, trak, "mdia");
      const hdlr = mdia && child(b, mdia, "hdlr");
      const handler = hdlr && hdlr.body + 12 <= hdlr.to ? String.fromCharCode(...b.subarray(hdlr.body + 8, hdlr.body + 12)) : "";
      const stbl = mdia && ((m) => m && child(b, m, "stbl"))(child(b, mdia, "minf"));
      const stsd = stbl && child(b, stbl, "stsd");
      // Caja completa (4) y número de entradas (4); la primera entrada lleva su tamaño (4) y su formato (4).
      const format = stsd && stsd.body + 16 <= stsd.to ? String.fromCharCode(...b.subarray(stsd.body + 12, stsd.body + 16)) : "";
      const stsz = stbl && child(b, stbl, "stsz");
      const samples = stsz && stsz.body + 12 <= stsz.to ? v.getUint32(stsz.body + 8) : 0;
      if (VIDEO.has(format) && !(format === "raw " && handler === "soun")) out.video = true;
      else if (STILL.has(format)) {
        // Unas pocas imágenes son una portada o los capítulos; muchas, un video en JPEG.
        if (samples <= 200) out.stills = true;
        else out.video = true;
      } else if (AUDIO.has(format)) out.audio = true;
      else if (handler === "vide") out.video = true;
      else if (!DATA.has(handler) && !DATA.has(format)) out.unknown = true;
    }
  }
  return moov ? out : null;
}

// ---- WebM y Matroska: cada TrackEntry dice su CodecID (V_…, A_…, S_…) y su TrackType.
function vint(b: Uint8Array, at: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | null {
  const first = b[at];
  if (first === undefined || first === 0) return null;
  const len = Math.clz32(first) - 23;
  if (at + len > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let ones = value === (0xff >> len);
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[at + i];
    if (b[at + i] !== 0xff) ones = false;
  }
  return { value, len, unknown: !keepMarker && ones };
}
type El = { id: number; body: number; to: number; unknown: boolean };
function* elements(b: Uint8Array, from: number, to: number): Generator<El> {
  for (let at = from, n = 0; at < to && n < 100_000; n++) {
    const id = vint(b, at, true);
    const size = id && vint(b, at + id.len, false);
    if (!id || !size) return;
    const body = at + id.len + size.len;
    const end = size.unknown ? to : Math.min(to, body + size.value);
    yield { id: id.value, body, to: end, unknown: size.unknown };
    if (size.unknown) return;
    at = end;
  }
}
/** Los formatos de sonido de Matroska; otro nombre con A_ adelante no lo abre nadie como sonido. */
const MKV_AUDIO = /^A_(OPUS|VORBIS|AAC|MPEG\/L[123]|FLAC|PCM\/|AC3|EAC3|DTS|TRUEHD|ALAC|MS\/ACM|REAL\/|TTA1|WAVPACK4|QUICKTIME)/;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;

function matroska(b: Uint8Array): Tracks | null {
  const out = none();
  let found = false;
  for (const top of elements(b, 0, b.length)) {
    if (top.id !== SEGMENT) continue;
    for (const el of elements(b, top.body, top.to)) {
      // Las pistas van antes de los cuadros; un cuadro sin tamaño conocido (una grabación en vivo) ya no deja ver más allá.
      if (el.id === CLUSTER && el.unknown) break;
      if (el.id !== TRACKS) continue;
      found = true;
      for (const entry of elements(b, el.body, el.to)) {
        if (entry.id !== 0xae) continue;
        let codec = "";
        let type = 0;
        for (const f of elements(b, entry.body, entry.to)) {
          if (f.id === 0x86) codec = String.fromCharCode(...b.subarray(f.body, f.to)).replace(/\0+$/, "");
          if (f.id === 0x83) type = b[f.to - 1] ?? 0;
        }
        if (codec.startsWith("V_")) out.video = true;
        else if (MKV_AUDIO.test(codec)) out.audio = true;
        else if (codec.startsWith("S_") || codec.startsWith("D_") || codec.startsWith("B_") || type === 0x11 || type === 0x12 || type === 0x20 || type === 0x21) continue;
        else if (type === 1) out.video = true;
        else out.unknown = true;
      }
    }
  }
  return found ? out : null;
}

// ---- OGG: cada flujo empieza con una página marcada (BOS) cuyo primer paquete dice el formato. Todas van antes que los datos.
const OGG: Array<[string, keyof Tracks | null]> = [
  ["\x80theora", "video"],
  ["\x01video\0", "video"],
  ["BBCD\0", "video"],
  ["\x80daala", "video"],
  ["\x01vorbis", "audio"],
  ["OpusHead", "audio"],
  ["\x7fFLAC", "audio"],
  ["Speex   ", "audio"],
  ["\x01audio\0", "audio"],
  ["PCM     ", "audio"],
  ["CELT    ", "audio"],
  ["fishead\0", null],
  ["fisbone\0", null],
  ["\x80kate", null],
  ["\x01text\0", null],
];

function ogg(b: Uint8Array): Tracks | null {
  const out = none();
  let at = 0;
  for (let n = 0; n < 256 && at + 27 <= b.length && String.fromCharCode(...b.subarray(at, at + 4)) === "OggS"; n++) {
    const segments = b[at + 26];
    const body = at + 27 + segments;
    let size = 0;
    for (let i = 0; i < segments; i++) size += b[at + 27 + i];
    if (!(b[at + 5] & 2)) break;
    const head = String.fromCharCode(...b.subarray(body, Math.min(body + 9, b.length)));
    const kind = OGG.find(([sig]) => head.startsWith(sig));
    if (!kind) out.unknown = true;
    else if (kind[1]) out[kind[1]] = true;
    at = body + size;
  }
  return at ? out : null;
}

/** null: no es un contenedor que se sepa recorrer. */
export function tracksOf(b: Uint8Array): Tracks | null {
  const box = String.fromCharCode(...b.subarray(4, 8));
  if (box === "ftyp" || box === "moov" || box === "mdat" || box === "wide" || box === "free" || box === "skip") return iso(b);
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return matroska(b);
  if (String.fromCharCode(...b.subarray(0, 4)) === "OggS") return ogg(b);
  return null;
}

// ---- Cuánto dura un trozo de dictado, sin decodificarlo: los cuatro formatos en que graban los navegadores. null: no se pudo saber.

/** WebM: el tiempo del último cuadro (el del grupo más el propio) en la escala del segmento. */
function webmSeconds(b: Uint8Array): number | null {
  let scale = 1_000_000;
  let last = -1;
  const blocks = (from: number, to: number, base: number) => {
    for (const el of elements(b, from, to)) {
      if (el.id === 0xa3 || el.id === 0xa1) {
        const track = vint(b, el.body, false);
        if (!track || el.body + track.len + 2 > b.length) continue;
        const rel = new DataView(b.buffer, b.byteOffset).getInt16(el.body + track.len);
        last = Math.max(last, base + rel);
      } else if (el.id === 0xa0) blocks(el.body, el.to, base);
    }
  };
  for (const top of elements(b, 0, b.length)) {
    if (top.id !== SEGMENT) continue;
    for (let at = top.body, n = 0; at < top.to && n < 100_000; n++) {
      const id = vint(b, at, true);
      const size = id && vint(b, at + id.len, false);
      if (!id || !size) break;
      const body = at + id.len + size.len;
      if (id.value === 0x1549a966) for (const f of elements(b, body, Math.min(top.to, body + size.value))) if (f.id === 0x2ad7b1) scale = Number(readUint(b, f.body, f.to));
      if (id.value === CLUSTER) {
        // Un grupo sin tamaño (lo que graba el navegador) llega hasta el siguiente grupo.
        let end = size.unknown ? top.to : Math.min(top.to, body + size.value);
        if (size.unknown) for (let i = body; i + 4 <= top.to; i++) if (b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75) { end = i; break; }
        let base = 0;
        for (const f of elements(b, body, end)) if (f.id === 0xe7) base = Number(readUint(b, f.body, f.to));
        blocks(body, end, base);
        at = end;
      } else at = size.unknown ? top.to : body + size.value;
    }
  }
  // El último cuadro dura algo más; con cuadros de 20 a 60 ms, se suma lo de uno.
  return last >= 0 ? (last * scale) / 1e9 + 0.06 : null;
}
const readUint = (b: Uint8Array, from: number, to: number) => {
  let v = 0n;
  for (let i = from; i < to && i < from + 8; i++) v = (v << 8n) | BigInt(b[i]);
  return v;
};

/** OGG: la posición de la última página, en muestras (Opus siempre a 48 kHz; Vorbis, a la suya). */
function oggSeconds(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const head = String.fromCharCode(...b.subarray(28, 36));
  const rate = head.startsWith("OpusHead") ? 48_000 : head.startsWith("\x01vorbis") ? v.getUint32(28 + 12, true) : 0;
  const skip = head.startsWith("OpusHead") ? v.getUint16(28 + 10, true) : 0;
  if (!rate) return null;
  for (let i = b.length - 27; i >= 0 && i > b.length - 70_000; i--) {
    if (b[i] === 0x4f && b[i + 1] === 0x67 && b[i + 2] === 0x67 && b[i + 3] === 0x53) {
      const granule = Number(v.getBigInt64(i + 6, true));
      return granule > 0 ? (granule - skip) / rate : null;
    }
  }
  return null;
}

/** MP4: la suma de lo que dura cada muestra (stts) de cada pista, no lo que dice la cabecera. */
function mp4Seconds(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let longest: number | null = null;
  for (const top of boxes(b, 0, b.length)) {
    if (top.type !== "moov") continue;
    for (const trak of boxes(b, top.body, top.to)) {
      if (trak.type !== "trak") continue;
      const mdia = child(b, trak, "mdia");
      const mdhd = mdia && child(b, mdia, "mdhd");
      const stbl = mdia && ((m) => m && child(b, m, "stbl"))(child(b, mdia, "minf"));
      const stts = stbl && child(b, stbl, "stts");
      if (!mdhd || !stts || mdhd.body + 24 > mdhd.to) continue;
      const timescale = v.getUint32(mdhd.body + (b[mdhd.body] === 1 ? 20 : 12));
      const entries = Math.min(v.getUint32(stts.body + 4), Math.floor((stts.to - stts.body - 8) / 8));
      let units = 0;
      for (let i = 0; i < entries; i++) units += v.getUint32(stts.body + 8 + i * 8) * v.getUint32(stts.body + 12 + i * 8);
      if (timescale) longest = Math.max(longest ?? 0, units / timescale);
    }
  }
  return longest;
}

/** WAV: el tamaño de los datos sobre los bytes por segundo. */
function wavSeconds(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let rate = 0;
  for (let at = 12, n = 0; at + 8 <= b.length && n < 1_000; n++) {
    const id = String.fromCharCode(...b.subarray(at, at + 4));
    const size = v.getUint32(at + 4, true);
    if (id === "fmt " && at + 20 <= b.length) rate = v.getUint32(at + 16, true);
    if (id === "data") return rate ? Math.min(size, b.length - at - 8) / rate : null;
    at += 8 + size + (size & 1);
  }
  return null;
}

/** Lo que dura un trozo de dictado: lo mayor entre lo que dicen sus tiempos y lo que suenan sus paquetes. */
export function quickSeconds(b: Uint8Array): number | null {
  const timed = timedSeconds(b);
  const coded = codedSeconds(b);
  return timed === null ? coded : Math.max(timed, coded ?? 0);
}

function timedSeconds(b: Uint8Array): number | null {
  try {
    const box = String.fromCharCode(...b.subarray(4, 8));
    // Un MP4 por fragmentos no lleva los tiempos en el índice: ahí no se sabe (lo mide el hilo aislado).
    if (box === "ftyp") return mp4Seconds(b) || null;
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return webmSeconds(b);
    if (String.fromCharCode(...b.subarray(0, 4)) === "OggS") return oggSeconds(b);
    if (String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WAVE") return wavSeconds(b);
  } catch {
    return null;
  }
  return null;
}

// ---- Lo que suena de verdad: cuántas muestras produce cada paquete, sin creerle a las marcas de tiempo, que también se pueden cambiar.
// Un transcriptor decodifica todos los paquetes, así que eso es lo que dura para él.

/** Opus: el primer byte de cada paquete (TOC) dice cuánto dura cada cuadro y cuántos cuadros trae. */
const OPUS_MS = [10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20];
function opusPacket(b: Uint8Array, at: number, len: number): number {
  if (len < 1) return 0;
  const toc = b[at];
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (len > 1 ? b[at + 1] & 0x3f : 0) : 2;
  return (OPUS_MS[toc >> 3] * frames) / 1000;
}

/** OGG: suma los paquetes de cada flujo de sonido (Opus por su TOC; el resto, por la posición de la última página). */
function oggCoded(b: Uint8Array): number | null {
  const head = String.fromCharCode(...b.subarray(28, 36));
  if (!head.startsWith("OpusHead")) return null;
  const serial = new DataView(b.buffer, b.byteOffset).getUint32(14, true);
  let seconds = 0;
  let packet = 0;
  let headers = 2;
  for (let at = 0, n = 0; at + 27 <= b.length && n < 500_000; n++) {
    if (!(b[at] === 0x4f && b[at + 1] === 0x67 && b[at + 2] === 0x67 && b[at + 3] === 0x53)) break;
    const segs = b[at + 26];
    let body = at + 27 + segs;
    const mine = new DataView(b.buffer, b.byteOffset).getUint32(at + 14, true) === serial;
    for (let i = 0; i < segs; i++) {
      const lace = b[at + 27 + i];
      if (mine && packet === 0 && headers === 0) packet = body;
      body += lace;
      if (lace < 255 && mine) {
        if (headers > 0) headers--;
        else if (packet) seconds += opusPacket(b, packet, body - packet);
        packet = 0;
      }
    }
    at = body;
  }
  return seconds;
}

/** WebM y Matroska: los bloques de la pista de sonido; Opus por su TOC, AAC a 1.024 muestras por paquete. */
function webmCoded(b: Uint8Array): number | null {
  let codec = "";
  let track = 0;
  let rate = 0;
  let seconds = 0;
  const block = (body: number, to: number) => {
    const t = vint(b, body, false);
    if (!t || t.value !== track) return;
    const flags = b[body + t.len + 2];
    const data = body + t.len + 3;
    // Con encaje (lacing) van varios paquetes: el siguiente byte dice cuántos menos uno.
    const count = flags & 0x06 ? b[data] + 1 : 1;
    if (codec === "A_OPUS") seconds += opusPacket(b, flags & 0x06 ? data + 1 : data, to - data) * count;
    else if (codec.startsWith("A_AAC") && rate) seconds += (1024 * count) / rate;
  };
  const walk = (from: number, to: number) => {
    for (const el of elements(b, from, to)) {
      if (el.id === TRACKS && !track) {
        for (const entry of elements(b, el.body, el.to)) {
          if (entry.id !== 0xae) continue;
          let id = 0;
          let c = "";
          let r = 0;
          for (const f of elements(b, entry.body, entry.to)) {
            if (f.id === 0xd7) id = Number(readUint(b, f.body, f.to));
            if (f.id === 0x86) c = String.fromCharCode(...b.subarray(f.body, f.to)).replace(/\0+$/, "");
            if (f.id === 0xe1) for (const a of elements(b, f.body, f.to)) if (a.id === 0xb5) r = f.to - f.body >= 0 && a.to - a.body === 8 ? new DataView(b.buffer, b.byteOffset).getFloat64(a.body) : new DataView(b.buffer, b.byteOffset).getFloat32(a.body);
          }
          if (c.startsWith("A_") && !track) [track, codec, rate] = [id, c, r];
        }
      } else if (el.id === 0xa3) block(el.body, el.to);
      else if (el.id === 0xa0) for (const g of elements(b, el.body, el.to)) if (g.id === 0xa1) block(g.body, g.to);
    }
  };
  for (const top of elements(b, 0, b.length)) {
    if (top.id !== SEGMENT) continue;
    for (let at = top.body, n = 0; at < top.to && n < 200_000; n++) {
      const id = vint(b, at, true);
      const size = id && vint(b, at + id.len, false);
      if (!id || !size) break;
      const body = at + id.len + size.len;
      let end = size.unknown ? top.to : Math.min(top.to, body + size.value);
      if (id.value === CLUSTER && size.unknown) for (let i = body; i + 4 <= top.to; i++) if (b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75) { end = i; break; }
      if (id.value === CLUSTER || id.value === TRACKS) walk(id.value === TRACKS ? at : body, end);
      at = end;
    }
  }
  return codec === "A_OPUS" || (codec.startsWith("A_AAC") && rate) ? seconds : null;
}

/** MP4: AAC suena 1.024 muestras por paquete, sea cual sea el tiempo que diga el índice. */
function mp4Coded(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let seconds: number | null = null;
  for (const top of boxes(b, 0, b.length)) {
    if (top.type !== "moov") continue;
    for (const trak of boxes(b, top.body, top.to)) {
      if (trak.type !== "trak") continue;
      const mdia = child(b, trak, "mdia");
      const stbl = mdia && ((m) => m && child(b, m, "stbl"))(child(b, mdia, "minf"));
      const stsd = stbl && child(b, stbl, "stsd");
      const stsz = stbl && child(b, stbl, "stsz");
      if (!stsd || !stsz || stsd.body + 48 > stsd.to || stsz.body + 12 > stsz.to) continue;
      if (String.fromCharCode(...b.subarray(stsd.body + 12, stsd.body + 16)) !== "mp4a") continue;
      // Entrada de sonido: la frecuencia va en 16.16 a 32 bytes de su comienzo.
      const rate = v.getUint32(stsd.body + 8 + 32) / 65536;
      if (rate > 0) seconds = Math.max(seconds ?? 0, (v.getUint32(stsz.body + 8) * 1024) / rate);
    }
  }
  return seconds;
}

/** ADTS (AAC suelto): cuadro por cuadro, con su largo y su frecuencia en la cabecera de cada uno. */
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
function adtsCoded(b: Uint8Array, from = 0): number | null {
  let seconds = 0;
  let frames = 0;
  for (let at = from; at + 7 <= b.length && frames < 2_000_000; frames++) {
    if (b[at] !== 0xff || (b[at + 1] & 0xf6) !== 0xf0) break;
    const rate = AAC_RATES[(b[at + 2] >> 2) & 0x0f];
    const len = ((b[at + 3] & 0x03) << 11) | (b[at + 4] << 3) | (b[at + 5] >> 5);
    if (!rate || len < 7) break;
    seconds += (1024 * ((b[at + 6] & 0x03) + 1)) / rate;
    at += len;
  }
  return frames ? seconds : null;
}

/** MP3: cuadro por cuadro (1.152 muestras en MPEG-1 capa III; 576 en MPEG-2 y 2.5), después de su etiqueta ID3. */
const MP3_KBPS = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as Record<number, number[]>;
function mp3Coded(b: Uint8Array): number | null {
  let at = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) at = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f)) + (b[5] & 0x10 ? 10 : 0);
  let seconds = 0;
  let frames = 0;
  for (let skipped = 0; at + 4 <= b.length && frames < 2_000_000; ) {
    if (!(b[at] === 0xff && (b[at + 1] & 0xe0) === 0xe0)) {
      // Unos pocos bytes de relleno entre la etiqueta y el primer cuadro.
      if (frames || ++skipped > 4096) break;
      at++;
      continue;
    }
    const version = (b[at + 1] >> 3) & 3;
    const layer = (b[at + 1] >> 1) & 3;
    const kbps = MP3_KBPS[version === 3 ? 1 : 2][b[at + 2] >> 4];
    const rate = MP3_RATES[version]?.[(b[at + 2] >> 2) & 3];
    if (layer !== 1 || !kbps || !rate) break;
    const samples = version === 3 ? 1152 : 576;
    seconds += samples / rate;
    at += Math.floor((samples / 8) * kbps * 1000 / rate) + ((b[at + 2] >> 1) & 1);
    frames++;
  }
  return frames ? seconds : null;
}

/**
 * Lo que suena según sus paquetes, en los formatos con sonido comprimido más comunes. null: no se pudo contar (otro formato, o
 * Vorbis, que necesita decodificar para saberlo); ahí queda la medida por tiempos.
 */
export function codedSeconds(b: Uint8Array): number | null {
  try {
    const box = String.fromCharCode(...b.subarray(4, 8));
    if (box === "ftyp" || box === "moov") return mp4Coded(b);
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return webmCoded(b);
    if (String.fromCharCode(...b.subarray(0, 4)) === "OggS") return oggCoded(b);
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return adtsCoded(b);
    if ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return mp3Coded(b);
  } catch {
    return null;
  }
  return null;
}
