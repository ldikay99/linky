/**
 * Archivos de prueba para los formatos de documento, generados aquí mismo (ninguno es real ni trae datos de nadie).
 * Las imágenes y el .xls son fixtures pequeños de tests/fixtures/archivos.
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import CFB from "cfb";
import { strToU8, zipSync, type Zippable } from "fflate";

const here = new URL("./fixtures/archivos/", import.meta.url);
export const fixture = (name: string) => readFileSync(new URL(name, here));

const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`);
export const zip = (files: Zippable) => Buffer.from(zipSync(files));

const CT = (overrides: string) => xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${overrides}</Types>`);
const rels = (target: string, type: string) => xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`);

export function docx(paragraphs: string[]) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("");
  return zip({
    "[Content_Types].xml": CT(`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`),
    "_rels/.rels": rels("word/document.xml", "officeDocument"),
    "word/document.xml": xml(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  });
}

export function xlsx(rows: string[][]) {
  const strings = [...new Set(rows.flat())];
  const sheet = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="s"><v>${strings.indexOf(v)}</v></c>`).join("")}</row>`).join("");
  return zip({
    "[Content_Types].xml": CT(`<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>`),
    "_rels/.rels": rels("xl/workbook.xml", "officeDocument"),
    "xl/workbook.xml": xml(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Horas" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
    "xl/sharedStrings.xml": xml(`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`),
    "xl/worksheets/sheet1.xml": xml(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`),
  });
}

export function pptx(slides: string[][], notes?: string) {
  const files: Zippable = {
    "[Content_Types].xml": CT(`<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`),
    "_rels/.rels": rels("ppt/presentation.xml", "officeDocument"),
    "ppt/presentation.xml": xml(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`),
  };
  slides.forEach((lines, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = xml(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${lines.map((l) => `<p:sp><p:txBody><a:p><a:r><a:t>${l}</a:t></a:r></a:p></p:txBody></p:sp>`).join("")}<p:pic/></p:spTree></p:cSld></p:sld>`);
    if (notes && i === 0) files[`ppt/notesSlides/notesSlide1.xml`] = xml(`<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${notes}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
  });
  return zip(files);
}

/** OpenDocument: `mimetype` va primero y sin comprimir, como en los archivos reales. */
export function odf(kind: "text" | "spreadsheet" | "presentation", content: string) {
  const mime = `application/vnd.oasis.opendocument.${kind}`;
  const ns = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"`;
  return zip({
    mimetype: [strToU8(mime), { level: 0 }],
    "META-INF/manifest.xml": xml(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/></manifest:manifest>`),
    "content.xml": xml(`<office:document-content ${ns}><office:body>${content}</office:body></office:document-content>`),
  });
}

/** Pages/Numbers/Keynote modernos: el texto va en .iwa (no se lee) y el paquete trae su vista previa. */
export function iwork(preview: { name: string; bytes: Uint8Array }, extra: Zippable = {}) {
  return zip({ "Index/Document.iwa": new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), "Metadata/Properties.plist": strToU8("<plist/>"), [preview.name]: preview.bytes, ...extra });
}

export const pdfOf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\n% ${text}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);

export const rtf = String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}{\*\generator Prueba;}\f0\fs24 Informe de \b prueba\b0 : ma\'f1ana a las 3 \u8211? con \u241?and\u250?.\par Segunda l\'ednea.\par}`;

export const eml = [
  "From: =?UTF-8?Q?Mar=C3=ADa_P=C3=A9rez?= <maria@ejemplo.test>",
  "To: Persona de Prueba <persona@ejemplo.test>",
  "Subject: =?UTF-8?B?UmV2aXNpw7NuIGRlbCBpbmZvcm1l?=",
  "Date: Tue, 03 Dec 2026 09:30:00 -0500",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="frontera"',
  "",
  "--frontera",
  'Content-Type: text/plain; charset="utf-8"',
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Hola, adjunto la revisi=C3=B3n de hoy.=",
  " Gracias por el apoyo.",
  "",
  "--frontera",
  'Content-Type: application/pdf; name="informe.pdf"',
  'Content-Disposition: attachment; filename="informe.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF-1.4 falso").toString("base64"),
  "--frontera--",
  "",
].join("\r\n");

/** Contenedor OLE a partir de flujos. */
function ole(streams: Record<string, Buffer>) {
  const c = CFB.utils.cfb_new();
  for (const [name, data] of Object.entries(streams)) CFB.utils.cfb_add(c, name, data);
  return Buffer.from(CFB.write(c, { type: "buffer" }) as Uint8Array);
}

/** Word 97-2003 con tabla de piezas: una pieza de 8 bits y otra de 16 bits. */
export function doc(a: string, b: string) {
  const textA = Buffer.from(a, "latin1");
  const textB = Buffer.from(b, "utf16le");
  const word = Buffer.alloc(0x400);
  word.writeUInt16LE(0xa5ec, 0);
  word.writeUInt16LE(0xc1, 2);
  word.writeUInt16LE(0x0200, 0x0a); // usa 1Table
  const at8 = 0x200;
  const at16 = 0x300;
  textA.copy(word, at8);
  textB.copy(word, at16);
  word.writeInt32LE(a.length + b.length, 0x4c);
  const plc = Buffer.alloc(3 * 4 + 2 * 8);
  plc.writeUInt32LE(0, 0);
  plc.writeUInt32LE(a.length, 4);
  plc.writeUInt32LE(a.length + b.length, 8);
  plc.writeUInt32LE(((at8 * 2) | 0x40000000) >>> 0, 12 + 2);
  plc.writeUInt32LE(at16, 12 + 8 + 2);
  const clx = Buffer.concat([Buffer.from([0x02]), Buffer.from(new Uint32Array([plc.length]).buffer), plc]);
  word.writeUInt32LE(0, 0x1a2);
  word.writeUInt32LE(clx.length, 0x1a6);
  return ole({ "/WordDocument": word, "/1Table": clx });
}

/** PowerPoint 97-2003: una diapositiva con un texto de 16 bits y otro de 8 bits. */
export function ppt(wide: string, narrow: string) {
  const atom = (type: number, body: Buffer) => {
    const h = Buffer.alloc(8);
    h.writeUInt16LE(0, 0);
    h.writeUInt16LE(type, 2);
    h.writeUInt32LE(body.length, 4);
    return Buffer.concat([h, body]);
  };
  const inner = Buffer.concat([atom(0x0fa0, Buffer.from(wide, "utf16le")), atom(0x0fa8, Buffer.from(narrow, "latin1"))]);
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0x000f, 0);
  head.writeUInt16LE(0x03ee, 2);
  head.writeUInt32LE(inner.length, 4);
  return ole({ "/PowerPoint Document": Buffer.concat([head, inner]) });
}

/** Correo de Outlook (.msg). */
export function msg(subject: string, body: string, from: string) {
  const u = (s: string) => Buffer.from(s, "utf16le");
  const props = Buffer.alloc(32 + 16);
  props.writeUInt32LE(0x00390040, 32);
  props.writeBigUInt64LE((BigInt(Date.UTC(2026, 11, 3, 14, 30)) + 11_644_473_600_000n) * 10_000n, 40);
  return ole({ "/__substg1.0_0037001F": u(subject), "/__substg1.0_1000001F": u(body), "/__substg1.0_0C1A001F": u(from), "/__properties_version1.0": props });
}

/** Una foto RAW sintética: TIFF (marcada como DNG) cuyo SubIFD apunta a un JPEG de vista previa. */
export function rawWithPreview(jpeg: Buffer) {
  const le = (n: number, size: 2 | 4) => {
    const b = Buffer.alloc(size);
    size === 2 ? b.writeUInt16LE(n) : b.writeUInt32LE(n);
    return b;
  };
  const entry = (tag: number, type: number, count: number, value: number) => Buffer.concat([le(tag, 2), le(type, 2), le(count, 4), le(value, 4)]);
  const ifd = (entries: Buffer[]) => Buffer.concat([le(entries.length, 2), ...entries, le(0, 4)]);
  const sub = 8 + 2 + 2 * 12 + 4; // el SubIFD va justo después del IFD principal
  const main = ifd([entry(0xc612, 1, 4, 0x00000401), entry(0x014a, 4, 1, sub)]);
  const jpegAt = sub + 2 + 2 * 12 + 4;
  const subIfd = ifd([entry(0x0201, 4, 1, jpegAt), entry(0x0202, 4, 1, jpeg.length)]);
  return Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00]), le(8, 4), main, subIfd, jpeg, Buffer.alloc(64, 0xaa)]);
}

// ---- audio y video con cabeceras reales mínimas
export function wav(seconds = 1) {
  const data = Buffer.alloc(8000 * seconds * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24);
  h.writeUInt32LE(16000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const box = (type: string, ...body: Buffer[]) => {
  const payload = Buffer.concat(body);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + payload.length, 0);
  h.write(type, 4);
  return Buffer.concat([h, payload]);
};
/** MP4 mínimo: la caja ftyp y un moov con una pista cuyo manejador es `vide` o `soun`. */
export function mp4(track: "vide" | "soun", brand = "isom") {
  const hdlr = box("hdlr", Buffer.alloc(8), Buffer.from(track), Buffer.alloc(12), Buffer.from("manejador\0"));
  return Buffer.concat([box("ftyp", Buffer.from(brand), Buffer.alloc(4), Buffer.from(`${brand}mp42`)), box("moov", box("trak", box("mdia", hdlr))), box("mdat", Buffer.alloc(64, 7))]);
}

export const webm = (codec: string) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]), Buffer.from("webm"), Buffer.alloc(40), Buffer.from(codec), Buffer.alloc(40)]);
export const ogg = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("\x01vorbis"), Buffer.alloc(40)]);
export const mp3 = Buffer.concat([Buffer.from("ID3\x04\x00\x00"), Buffer.alloc(60)]);

// ---- comprimidos
export const gz = (s: string) => gzipSync(Buffer.from(s));
export function tar(name = "nota.txt", content = "hola") {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write("0", 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  const sum = [...h].reduce((n, v) => n + v, 0);
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([h, Buffer.from(content), Buffer.alloc(1024)]);
}
export const rar = Buffer.concat([Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), Buffer.alloc(64)]);
export const sevenZ = Buffer.concat([Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04]), Buffer.alloc(64)]);
export const bz2 = Buffer.concat([Buffer.from("BZh91AY&SY"), Buffer.alloc(64, 3)]);
export const xz = Buffer.concat([Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]), Buffer.alloc(64, 5)]);
export const iso = (() => {
  const b = Buffer.alloc(0x8800);
  b.write("CD001", 0x8001);
  return b;
})();
