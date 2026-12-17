/**
 * Piezas comunes de los archivos de Office (Word, Excel y PowerPoint son zips de XML): escape de texto, armado del zip, tipos
 * de contenido, relaciones y la copia del contenido que viaja dentro del archivo para la vista previa.
 */
import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zip as zipWorker, zipSync, type Zippable } from "fflate";
import { defaultDecimals, type ChartIR, type DocFormat, type Fmt, type Lang } from "../../shared/documents.js";

/** Texto seguro para XML: escapa lo que el formato reserva y quita los caracteres que XML 1.0 no admite. */
export function esc(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const NS = {
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  c: "http://schemas.openxmlformats.org/drawingml/2006/chart",
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  pic: "http://schemas.openxmlformats.org/drawingml/2006/picture",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
} as const;

export const REL = {
  officeDocument: `${NS.r}/officeDocument`,
  coreProps: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  appProps: `${NS.r}/extended-properties`,
  chart: `${NS.r}/chart`,
  hyperlink: `${NS.r}/hyperlink`,
  header: `${NS.r}/header`,
  image: `${NS.r}/image`,
  package: `${NS.r}/package`,
  customXml: `${NS.r}/customXml`,
  styles: `${NS.r}/styles`,
  numbering: `${NS.r}/numbering`,
  settings: `${NS.r}/settings`,
  footer: `${NS.r}/footer`,
  theme: `${NS.r}/theme`,
  worksheet: `${NS.r}/worksheet`,
  sharedStrings: `${NS.r}/sharedStrings`,
  drawing: `${NS.r}/drawing`,
  slide: `${NS.r}/slide`,
  slideMaster: `${NS.r}/slideMaster`,
  slideLayout: `${NS.r}/slideLayout`,
  presProps: `${NS.r}/presProps`,
  viewProps: `${NS.r}/viewProps`,
  tableStyles: `${NS.r}/tableStyles`,
  customXmlProps: `${NS.r}/customXmlProps`,
} as const;

export const CT = {
  app: "application/vnd.openxmlformats-officedocument.extended-properties+xml",
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  xml: "application/xml",
  core: "application/vnd.openxmlformats-package.core-properties+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  styles: "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
  numbering: "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
  settings: "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml",
  footer: "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml",
  header: "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
  chart: "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
  embeddedXlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  theme: "application/vnd.openxmlformats-officedocument.theme+xml",
  customXmlProps: "application/vnd.openxmlformats-officedocument.customXmlProperties+xml",
  worksheet: "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
  sheetStyles: "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml",
  sharedStrings: "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
  drawing: "application/vnd.openxmlformats-officedocument.drawing+xml",
} as const;

export type Rel = { id: string; type: string; target: string; external?: boolean };

export function relsXml(rels: Rel[]): string {
  return `${XML}<Relationships xmlns="${NS.rel}">${rels.map((r) => `<Relationship Id="${esc(r.id)}" Type="${esc(r.type)}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
}

export function contentTypesXml(defaults: Array<[string, string]>, overrides: Array<[string, string]>): string {
  return `${XML}<Types xmlns="${NS.ct}">${defaults.map(([e, t]) => `<Default Extension="${e}" ContentType="${t}"/>`).join("")}${overrides.map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join("")}</Types>`;
}

/** Propiedades del archivo: el título y la persona como autora. El asistente nunca aparece como autor. */
export function corePropsXml(title: string, author: string, created: Date): string {
  const when = created.toISOString().replace(/\.\d+Z$/, "Z");
  return `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator><cp:lastModifiedBy>${esc(author)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${when}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${when}</dcterms:modified></cp:coreProperties>`;
}

/** Datos del archivo que muestra el explorador: cuántas páginas, láminas u hojas tiene. */
export const appPropsXml = (counts: Record<string, number>) =>
  `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">${Object.entries(counts).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</Properties>`;

export type Files = Record<string, Uint8Array | string>;

/** Zip de un paquete de Office. [Content_Types].xml va primero; todo se comprime (el tipo del archivo se reconoce por su contenido). */
export function zip(files: Files): Buffer {
  const entries: Zippable = {};
  const names = Object.keys(files).sort((a, b) => (a === "[Content_Types].xml" ? -1 : b === "[Content_Types].xml" ? 1 : 0));
  const mtime = new Date();
  for (const n of names) {
    const v = files[n];
    entries[n] = [typeof v === "string" ? strToU8(v) : v, { level: 6, mtime }];
  }
  return Buffer.from(zipSync(entries));
}

/** Le devuelve el turno al servidor entre piezas de un armado largo. */
export const breathe = () => new Promise<void>((r) => setImmediate(r));

/** Por encima de este tamaño el zip se comprime en otro hilo: comprimir un libro grande tarda y no debe frenar al servidor. */
const ASYNC_ZIP_FROM = 384 * 1024;

/** Lo mismo que `zip`, pero un archivo grande se comprime fuera del hilo principal. */
export async function zipAsync(files: Files): Promise<Buffer> {
  const size = Object.values(files).reduce((n, v) => n + v.length, 0);
  if (size < ASYNC_ZIP_FROM) return zip(files);
  const entries: Zippable = {};
  const names = Object.keys(files).sort((a, b) => (a === "[Content_Types].xml" ? -1 : b === "[Content_Types].xml" ? 1 : 0));
  const mtime = new Date();
  for (const n of names) {
    const v = files[n];
    entries[n] = [typeof v === "string" ? strToU8(v) : v, { level: 6, mtime }];
  }
  return new Promise((resolve, reject) => zipWorker(entries, (err, out) => (err ? reject(err) : resolve(Buffer.from(out)))));
}

export function unzip(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes);
}

// ---- el contenido viaja dentro del archivo, para la vista previa y para corregirlo después

export const SPEC_PART = "customXml/contenido.xml";
/** Nombre que usaban los documentos anteriores: se siguen leyendo. */
const OLD_PART = "customXml/linky-documento.xml";
const SPEC_NS = "urn:documento:contenido:1";
const MAX_EMBED = 4 * 1024 * 1024;
/** Lo que se lee del contenido de un archivo para comprobar su huella: lo que arma Linky cabe de sobra. */
const MAX_CONTENT = 48 * 1024 * 1024;

/** Parte de contenido de cada formato: si cambia (alguien edita el archivo y lo guarda), la copia embebida deja de valer. */
function contentParts(format: DocFormat, files: Record<string, Uint8Array>): string[] {
  const pick = (re: RegExp) => Object.keys(files).filter((n) => re.test(n)).sort();
  if (format === "docx") return pick(/^word\/document\.xml$/);
  if (format === "xlsx") return pick(/^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/);
  return pick(/^ppt\/slides\/[^/]+\.xml$/);
}

function digestOf(format: DocFormat, files: Record<string, Uint8Array | string>): string {
  const h = createHash("sha256");
  const bytes = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v]));
  for (const n of contentParts(format, bytes)) {
    h.update(n);
    h.update(bytes[n]);
  }
  return h.digest("hex");
}

/**
 * Agrega al paquete la copia del pedido (JSON) con la huella de su contenido. Es una parte «customXml» normal de Office:
 * Word, Excel y PowerPoint la conservan y la ignoran.
 */
export function embedSpec(format: "docx" | "xlsx" | "pptx", files: Files, payload: unknown, host: { relsPath: string; rels: Rel[] }): Files {
  const json = JSON.stringify(payload);
  const body = `${XML}<documento xmlns="${SPEC_NS}" formato="${format}" huella="${digestOf(format, files)}">${esc(json)}</documento>`;
  const propsPath = "customXml/itemProps1.xml";
  const itemId = `{${createHash("sha1").update(json).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5").toUpperCase()}}`;
  return {
    ...files,
    [SPEC_PART]: body,
    [propsPath]: `${XML}<ds:datastoreItem ds:itemID="${itemId}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${SPEC_NS}"/></ds:schemaRefs></ds:datastoreItem>`,
    "customXml/_rels/contenido.xml.rels": relsXml([{ id: "rId1", type: REL.customXmlProps, target: "itemProps1.xml" }]),
    [host.relsPath]: relsXml([...host.rels, { id: "rIdContenido", type: REL.customXml, target: `/${SPEC_PART}` }]),
  };
}

export type Embedded<T> = { format: DocFormat; payload: T };

/** La copia embebida del pedido, solo si el archivo sigue siendo el que armó Linky (misma huella). null: no la hay o ya no vale. */
export function readEmbedded(bytes: Uint8Array, expect: DocFormat): Embedded<unknown> | null {
  let files: Record<string, Uint8Array>;
  let name: string;
  try {
    // Primero solo el índice del zip: un archivo subido por alguien puede declarar partes enormes (bomba de compresión) y
    // no se descomprime nada si la copia no está o si lo que habría que leer pasa de lo razonable.
    const index: Array<{ name: string; originalSize: number }> = [];
    unzipSync(bytes, { filter: (f) => (index.push({ name: f.name, originalSize: f.originalSize }), false) });
    const spec = index.find((f) => f.name === SPEC_PART || f.name === OLD_PART);
    const content = index.filter((f) => contentParts(expect, { [f.name]: new Uint8Array() }).length > 0);
    if (!spec || spec.originalSize > MAX_EMBED || content.reduce((n, f) => n + f.originalSize, 0) > MAX_CONTENT) return null;
    name = spec.name;
    files = unzipSync(bytes, { filter: (f) => f.name === spec.name || content.some((c) => c.name === f.name) });
  } catch {
    return null;
  }
  const part = files[name];
  if (!part || part.length > MAX_EMBED) return null;
  const xml = strFromU8(part);
  const m = /^[\s\S]*?<documento [^>]*formato="(docx|xlsx|pptx)" huella="([0-9a-f]{64})"[^>]*>([\s\S]*)<\/documento>\s*$/.exec(xml);
  if (!m || m[1] !== expect) return null;
  if (digestOf(expect, files) !== m[2]) return null;
  try {
    return { format: expect, payload: JSON.parse(unescapeXml(m[3])) };
  } catch {
    return null;
  }
}

const unescapeXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");

// ---- formatos de número de Office

/** Código de formato de número de Excel (el mismo en todas las lenguas: Excel lo muestra con los separadores de la persona). */
export function numFmtCode(fmt: Fmt, decimals: number, lang: Lang): string {
  const d = decimals > 0 ? `.${"0".repeat(decimals)}` : "";
  switch (fmt) {
    case "entero":
    case "decimal":
      return `#,##0${d}`;
    case "moneda":
      return `"$"#,##0${d}`;
    case "porcentaje":
      return `0${d}%`;
    case "fecha":
      return lang === "es" ? "dd/mm/yyyy" : "mm/dd/yyyy";
    default:
      return "General";
  }
}

export const chartNumFmt = (c: Pick<ChartIR, "formato" | "decimales">, lang: Lang) => numFmtCode(c.formato === "texto" || c.formato === "fecha" ? "decimal" : c.formato, c.formato === "texto" ? defaultDecimals("decimal") : c.decimales, lang);

/** Pulgadas y puntos a EMU (unidad de los dibujos de Office). */
export const emu = (inches: number) => Math.round(inches * 914_400);
