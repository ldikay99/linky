/**
 * Detecta el tipo REAL de un archivo por su contenido (nunca por la extensión ni por lo que diga el navegador).
 * - Se aceptan imágenes (de cualquier tipo común), PDF, Word, Excel y PowerPoint nuevos y antiguos, OpenDocument, RTF,
 *   Pages, Numbers y Keynote, texto y código, correos, audio y video.
 * - Los comprimidos y paquetes (zip, rar, 7z, gzip, tar, iso…) se rechazan aunque vengan con otra extensión. Un ZIP se
 *   decide por sus partes: docx, xlsx, pptx, OpenDocument y las apps de Apple son ZIP por dentro y sí se aceptan.
 * - Ejecutables y binarios desconocidos se rechazan.
 * Solo lee cabeceras y el directorio del ZIP (sin descomprimir nada): es barato y no puede tumbar al servidor.
 */
import { tracksOf } from "./tracks.js";
import { archiveKind } from "../../shared/archives.js";
import type { FileKind } from "../../shared/protocol.js";
import { listZip, readParts, utf8, zipLimits, type ZipListing } from "./extract/zip.js";
import { decodeText } from "./extract/text.js";
import type { ImageFamily } from "./extract/types.js";

export type Sniffed = {
  mediaType: string;
  kind: FileKind;
  /** Extensión canónica según el contenido (con ella se lee el archivo y se corrige un nombre engañoso). */
  ext: string;
  /** Imagen que el servidor convierte a JPEG o PNG antes de guardarla. */
  convert?: ImageFamily;
};

/** archive: comprimido o paquete (label dice cuál). heavy: declara más contenido del que se procesa. damaged: ZIP ilegible. */
export type Verdict = { ok: true; file: Sniffed } | { ok: false; why: "empty" | "archive" | "bomb" | "damaged" | "unsupported"; label?: string };

const startsWith = (b: Uint8Array, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));
const has = (b: Uint8Array, s: string | Buffer, enc: BufferEncoding = "latin1") => Buffer.from(b.buffer, b.byteOffset, b.byteLength).includes(typeof s === "string" ? Buffer.from(s, enc) : s);

export function extOf(name: string) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name);
  return m ? m[1].toLowerCase() : "";
}

/** Texto por extensión; el resto es texto plano y conserva su extensión (código incluido). */
const TEXT_TYPE: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  xml: "application/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
  // Una página se guarda como lo que es; nunca se entrega para que el navegador la interprete en Linky: se ve en el marco aislado
  // (pageRoutes.ts) y la dirección del archivo la entrega como texto.
  html: "text/html",
  htm: "text/html",
  log: "text/plain",
};

const OFFICE_ALIASES: Record<string, string[]> = {
  docx: ["docm", "dotx", "dotm"],
  xlsx: ["xlsm", "xltx", "xltm"],
  pptx: ["pptm", "potx", "potm", "ppsx", "ppsm"],
  doc: ["dot"],
  xls: ["xlt"],
  ppt: ["pot", "pps"],
  odt: ["ott"],
  ods: ["ots"],
  odp: ["otp"],
  jpg: ["jpeg", "jpe", "jfif"],
  tiff: ["tif"],
  heic: ["heif", "hif"],
  mp4: ["m4v"],
  m4a: ["m4b", "mp4"], // un mp4 puede ser solo audio
  mpeg: ["mpg"],
};

/** ¿La extensión del nombre es coherente con lo que dice el contenido? */
export function sameFamily(ext: string, real: string): boolean {
  return ext === real || (OFFICE_ALIASES[real] ?? []).includes(ext);
}

const OOXML = {
  docx: { mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "word" as const },
  xlsx: { mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "sheet" as const },
  pptx: { mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "slides" as const },
};
const ODF = {
  "application/vnd.oasis.opendocument.text": { ext: "odt", kind: "doc" as const },
  "application/vnd.oasis.opendocument.spreadsheet": { ext: "ods", kind: "sheet" as const },
  "application/vnd.oasis.opendocument.presentation": { ext: "odp", kind: "slides" as const },
};

/**
 * Una bomba pesa poco y por dentro ocupa muchísimo. Un libro de verdad con datos repetidos se comprime 20 o 50 veces; 200 veces, en
 * partes de varios megas, solo lo logra algo hecho para llenar la memoria.
 */
const swollen = (z: ZipListing) => [...z.entries, { size: z.total, packed: z.entries.reduce((n, e) => n + e.packed, 0) }].some((e) => e.size > zipLimits.grace && e.size > e.packed * zipLimits.ratio);

const ok = (file: Sniffed): Verdict => ({ ok: true, file });

/** ZIP: documentos por sus partes; cualquier otro ZIP es un comprimido. */
function zip(b: Uint8Array, name: string): Verdict {
  const z = listZip(b);
  if (!z) return { ok: false, why: "damaged" };
  const names = new Set(z.entries.map((e) => e.name));
  const has_ = (p: string) => names.has(p);
  const office = has_("[Content_Types].xml");
  let doc: Sniffed | null = null;
  if (office && has_("word/document.xml")) doc = { ...OOXML.docx, ext: "docx" };
  else if (office && has_("xl/workbook.xml")) doc = { ...OOXML.xlsx, ext: "xlsx" };
  else if (office && has_("ppt/presentation.xml")) doc = { ...OOXML.pptx, ext: "pptx" };
  else if (office && has_("xl/workbook.bin")) doc = { mediaType: "application/vnd.ms-excel.sheet.binary.macroEnabled.12", kind: "sheet", ext: "xlsb" };
  else if (has_("mimetype") && has_("META-INF/manifest.xml")) {
    const mime = utf8(readParts(b, (n) => n === "mimetype", 256).get("mimetype") ?? new Uint8Array()).trim();
    const odf = ODF[mime as keyof typeof ODF];
    if (odf) doc = { mediaType: mime, kind: odf.kind, ext: odf.ext };
  } else if ([...names].some((n) => /\.iwa$/i.test(n)) || (names.has("index.xml") && [...names].some((n) => /^QuickLook\//i.test(n)))) {
    // Pages, Numbers y Keynote (2013 en adelante llevan .iwa; los de 2009, index.xml con vista previa).
    const hint = extOf(name);
    const app = ["pages", "numbers", "key"].includes(hint) ? hint : [...names].some((n) => /CalculationEngine/i.test(n)) ? "numbers" : [...names].some((n) => /\/Slide/i.test(n)) ? "key" : "pages";
    doc = { mediaType: `application/vnd.apple.${app === "key" ? "keynote" : app}`, kind: app === "key" ? "slides" : app === "numbers" ? "sheet" : "doc", ext: app };
  }
  if (!doc) return { ok: false, why: "archive", label: "zip" };
  // Un documento que declara miles de partes o gigabytes descomprimidos es un paquete, o una bomba.
  if (z.truncated || z.entries.length > zipLimits.entries || z.total > zipLimits.total || swollen(z)) return { ok: false, why: "bomb" };
  return ok(doc);
}

/** ISO base media (mp4, mov, heic, avif…): la marca de la caja ftyp dice qué es. */
function isoBase(b: Uint8Array): Verdict | null {
  if (ascii(b, 4, 8) !== "ftyp") return null;
  const brand = ascii(b, 8, 12);
  const compat = ascii(b, 16, Math.min(b.length, Number(new DataView(b.buffer, b.byteOffset).getUint32(0)) || 64));
  if (brand === "avif" || brand === "avis" || /avif|avis/.test(compat) && brand === "mif1") return ok({ mediaType: "image/avif", kind: "image", ext: "avif", convert: "avif" });
  if (["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "heif"].includes(brand)) return ok({ mediaType: "image/heic", kind: "image", ext: "heic", convert: "heic" });
  if (brand === "crx ") return ok({ mediaType: "image/x-canon-cr3", kind: "image", ext: "cr3", convert: "raw" });
  // Audio o video según el formato de cada pista, no la marca ni la etiqueta: un .m4a puede traer imagen y un .mov ser solo sonido.
  const t = tracksOf(b);
  // Sin pistas legibles no se sabe qué trae: como video, que nunca va al transcriptor y cuya revisión lo rechaza si no se puede comprobar.
  if (!t) return ok({ mediaType: "video/mp4", kind: "video", ext: "mp4" });
  if (!t.video && (t.unknown || !t.audio)) return { ok: false, why: "unsupported" };
  const video = t.video;
  const g3 = brand.startsWith("3g");
  if (video && brand === "qt  ") return ok({ mediaType: "video/quicktime", kind: "video", ext: "mov" });
  if (video) return ok({ mediaType: g3 ? "video/3gpp" : "video/mp4", kind: "video", ext: g3 ? "3gp" : "mp4" });
  return ok({ mediaType: g3 ? "audio/3gpp" : "audio/mp4", kind: "audio", ext: g3 ? "3gp" : "m4a" });
}

/** Audio y video por su cabecera. */
function media(b: Uint8Array): Sniffed | null {
  if (ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return { mediaType: "audio/mpeg", kind: "audio", ext: "mp3" };
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { mediaType: "audio/aac", kind: "audio", ext: "aac" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WAVE") return { mediaType: "audio/wav", kind: "audio", ext: "wav" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "AVI ") return { mediaType: "video/x-msvideo", kind: "video", ext: "avi" };
  if (ascii(b, 0, 4) === "OggS") {
    // Cada flujo se anuncia en su primera página: la imagen puede venir después del sonido.
    const t = tracksOf(b);
    if (!t || (!t.video && (t.unknown || !t.audio))) return null;
    return t.video ? { mediaType: "video/ogg", kind: "video", ext: "ogv" } : { mediaType: "audio/ogg", kind: "audio", ext: "ogg" };
  }
  if (ascii(b, 0, 4) === "fLaC") return { mediaType: "audio/flac", kind: "audio", ext: "flac" };
  if (ascii(b, 0, 4) === "FORM" && /AIF[FC]/.test(ascii(b, 8, 12))) return { mediaType: "audio/aiff", kind: "audio", ext: "aiff" };
  if (ascii(b, 0, 5) === "#!AMR") return { mediaType: "audio/amr", kind: "audio", ext: "amr" };
  if (ascii(b, 0, 4) === "MThd") return { mediaType: "audio/midi", kind: "audio", ext: "mid" };
  if (ascii(b, 0, 3) === "FLV") return { mediaType: "video/x-flv", kind: "video", ext: "flv" };
  if (startsWith(b, [0x00, 0x00, 0x01, 0xba])) return { mediaType: "video/mpeg", kind: "video", ext: "mpg" };
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) {
    // WebM o Matroska: de video si alguna pista es de video; si no, de audio (el dictado del navegador es así).
    const mkv = ascii(b, 0, 64).includes("matroska");
    const t = tracksOf(b);
    if (!t || (!t.video && (t.unknown || !t.audio))) return null;
    const video = t.video;
    return video ? (mkv ? { mediaType: "video/x-matroska", kind: "video", ext: "mkv" } : { mediaType: "video/webm", kind: "video", ext: "webm" }) : { mediaType: mkv ? "audio/x-matroska" : "audio/webm", kind: "audio", ext: mkv ? "mka" : "webm" };
  }
  if (startsWith(b, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) {
    const video = has(b.subarray(0, Math.min(b.length, 1 << 20)), Buffer.from([0xc0, 0xef, 0x19, 0xbc, 0x4d, 0x5b, 0xcf, 0x11]));
    return video ? { mediaType: "video/x-ms-wmv", kind: "video", ext: "wmv" } : { mediaType: "audio/x-ms-wma", kind: "audio", ext: "wma" };
  }
  if (b.length > 564 && b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47) return { mediaType: "video/mp2t", kind: "video", ext: "ts" };
  return null;
}

/** Fotos RAW con contenedor propio (los RAW con contenedor TIFF se reconocen como TIFF y se resuelven al convertir). */
function rawContainer(b: Uint8Array): Sniffed | null {
  const raw = (ext: string): Sniffed => ({ mediaType: `image/x-${ext}`, kind: "image", ext, convert: "raw" });
  if (ascii(b, 0, 15) === "FUJIFILMCCD-RAW") return raw("raf");
  if (startsWith(b, [0x00, 0x4d, 0x52, 0x4d])) return raw("mrw");
  if (ascii(b, 0, 4) === "FOVb") return raw("x3f");
  if (ascii(b, 6, 14) === "HEAPCCDR") return raw("crw");
  if (b[0] === 0x49 && b[1] === 0x49 && b[3] === 0x00 && (b[2] === 0x55 || b[2] === 0x52 || b[2] === 0x4f)) return raw(b[2] === 0x55 ? "rw2" : "orf"); // Panasonic y Olympus
  return null;
}

/** Contenedores OLE (Office 97-2003, Outlook): el nombre de sus flujos va en UTF-16 en el directorio. */
function ole(b: Uint8Array, name: string): Verdict {
  const u = (s: string) => has(b, s, "utf16le");
  if (u("WordDocument")) return ok({ mediaType: "application/msword", kind: "word", ext: "doc" });
  if (u("Workbook")) return ok({ mediaType: "application/vnd.ms-excel", kind: "sheet", ext: "xls" });
  if (u("PowerPoint Document")) return ok({ mediaType: "application/vnd.ms-powerpoint", kind: "slides", ext: "ppt" });
  if (u("__substg1.0_") || u("__properties_version1.0")) return ok({ mediaType: "application/vnd.ms-outlook", kind: "email", ext: "msg" });
  if (u("EncryptedPackage")) {
    // Office moderno con contraseña: se acepta para guardarlo, pero no se puede leer.
    const e = extOf(name);
    const real = (["docx", "xlsx", "pptx"] as const).find((x) => sameFamily(e, x)) ?? "docx";
    return ok({ ...OOXML[real], ext: real });
  }
  return { ok: false, why: "unsupported" };
}

/** Encabezados de un correo en las primeras líneas: con tres o más, es un .eml aunque no se llame así. */
const EMAIL_HEAD = /^(received|from|to|subject|date|mime-version|message-id|return-path|delivered-to|content-type):/gim;

export function inspect(b: Uint8Array, name: string): Verdict {
  if (!b.length) return { ok: false, why: "empty" };
  const ext = extOf(name);

  // Comprimidos primero: un zip con extensión .pdf sigue siendo un zip.
  const arch = archiveKind(b);
  if (arch) return { ok: false, why: "archive", label: arch };

  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]) || startsWith(b, [0x50, 0x4b, 0x07, 0x08])) return zip(b, name);
  if (startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return ole(b, name);

  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return ok({ mediaType: "image/png", kind: "image", ext: "png" });
  if (startsWith(b, [0xff, 0xd8, 0xff])) return ok({ mediaType: "image/jpeg", kind: "image", ext: "jpg" });
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return ok({ mediaType: "image/gif", kind: "image", ext: "gif" });
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return ok({ mediaType: "image/webp", kind: "image", ext: "webp" });
  if (ascii(b, 0, 2) === "BM" && b.length > 26 && [12, 40, 52, 56, 108, 124].includes(new DataView(b.buffer, b.byteOffset).getUint32(14, true))) return ok({ mediaType: "image/bmp", kind: "image", ext: "bmp", convert: "bmp" });
  if (startsWith(b, [0x00, 0x00, 0x01, 0x00]) && b.length > 22 && (b[4] > 0 || b[5] > 0)) return ok({ mediaType: "image/x-icon", kind: "image", ext: "ico", convert: "ico" });
  if (startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a])) return ok({ mediaType: "image/tiff", kind: "image", ext: "tiff", convert: "tiff" });
  const rawc = rawContainer(b);
  if (rawc) return ok(rawc);
  const iso = isoBase(b);
  if (iso) return iso;
  if (ascii(b, 0, 5) === "%PDF-") return ok({ mediaType: "application/pdf", kind: "pdf", ext: "pdf" });
  const med = media(b);
  if (med) return ok(med);
  if (ascii(b, 0, 5) === "{\\rtf") return ok({ mediaType: "application/rtf", kind: "doc", ext: "rtf" });

  // Texto: se decide por el contenido; la extensión solo elige el tipo (y lo que el nombre diga de los correos).
  const text = decodeText(b.subarray(0, Math.min(b.length, 64 * 1024)));
  if (text !== null) {
    const head = text.trimStart().slice(0, 2048);
    const lower = head.toLowerCase();
    if (ext === "svg" || lower.startsWith("<svg") || (lower.startsWith("<?xml") && lower.includes("<svg"))) return ok({ mediaType: "image/svg+xml", kind: "image", ext: "svg" });
    if (ext === "eml" || (head.match(EMAIL_HEAD) ?? []).length >= 3) return ok({ mediaType: "message/rfc822", kind: "email", ext: "eml" });
    return ok({ mediaType: TEXT_TYPE[ext] ?? "text/plain", kind: ext === "html" || ext === "htm" ? "html" : "text", ext: ext || "txt" });
  }
  return { ok: false, why: "unsupported" };
}

/** Compatibilidad: el tipo si se acepta; null si no. */
export function sniff(b: Uint8Array, name: string): Sniffed | null {
  const v = inspect(b, name);
  return v.ok ? v.file : null;
}

/** Audio para dictado (solo el endpoint de transcripción lo acepta; nunca se guarda). */
export function sniffAudio(b: Uint8Array): string | null {
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return "audio/webm";
  if (ascii(b, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WAVE") return "audio/wav";
  if (ascii(b, 4, 8) === "ftyp") return "audio/mp4";
  if (ascii(b, 0, 3) === "ID3" || startsWith(b, [0xff, 0xfb])) return "audio/mpeg";
  return null;
}

/** Nombre seguro para mostrar o guardar: sin rutas, sin caracteres de control, longitud acotada. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "archivo";
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").trim().slice(0, 160);
  return clean || "archivo";
}

/**
 * El nombre con la extensión del contenido cuando la del nombre no coincide (un docx que se llama .zip, una foto HEIC
 * que se llama .jpg). Los textos y el código conservan la suya.
 */
export function nameFor(name: string, real: Sniffed, final: string = real.ext): string {
  const ext = extOf(name);
  if (real.kind === "text" && ext) return name;
  if (ext && sameFamily(ext, final)) return name;
  const base = ext ? name.slice(0, -(ext.length + 1)) : name;
  return `${base || "archivo"}.${final}`;
}
