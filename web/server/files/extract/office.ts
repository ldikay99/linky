/**
 * Texto de documentos que son ZIP por dentro: Word, Excel y PowerPoint nuevos, OpenDocument y las apps de Apple.
 * Word y Excel usan mammoth y read-excel-file (ya probados); PowerPoint, OpenDocument y Apple se leen aquí.
 */
import { attr, declaresEntities, tokens } from "./xml.ts";
import { listZip, readParts, utf8, zipLimits } from "./zip.ts";
import { MAX_COLS, MAX_ROWS, MAX_SHEETS, MAX_TEXT_CHARS, BRIEF, Rejected, type Derived, type Limits, type Sheet } from "./types.ts";

const clip = (s: string) => (s.length > MAX_TEXT_CHARS ? s.slice(0, MAX_TEXT_CHARS) : s);

/** Antes de leer nada: ni demasiadas partes, ni tamaño declarado absurdo, ni XML con entidades definidas por el archivo. */
function vet(bytes: Uint8Array) {
  const z = listZip(bytes);
  if (!z) throw new Rejected("damaged", "No es un ZIP válido");
  if (z.truncated || z.total > zipLimits.total) throw new Rejected("heavy", "El paquete declara demasiado contenido");
  return z;
}

function noEntities(parts: Map<string, Uint8Array>) {
  for (const [name, data] of parts) if (/\.(xml|rels)$/i.test(name) && declaresEntities(utf8(data.subarray(0, 4096)))) throw new Rejected("damaged", `${name} define entidades XML`);
}

export async function readDocx(bytes: Uint8Array): Promise<Derived> {
  vet(bytes);
  noEntities(readParts(bytes, (n) => n === "word/document.xml"));
  const mammoth = await import("mammoth");
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const notes: string[] = [];
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer }));
  } catch {
    throw new Rejected("damaged", "Word ilegible");
  }
  // Las imágenes embebidas viajan como data URI: si pasan de unos MB se quitan para no cargar la memoria ni la vista.
  if (html.length > 6_000_000) {
    html = html.replace(/<img\b[^>]*>/g, "");
    notes.push("Las imágenes incrustadas del documento no se leyeron.");
  }
  const text = html.replace(/<\/(p|h\d|li|tr|div)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { html, text: clip(text), notes, truncated: text.length > MAX_TEXT_CHARS };
}

export async function readXlsx(bytes: Uint8Array): Promise<Derived> {
  vet(bytes);
  noEntities(readParts(bytes, (n) => /^xl\/(workbook|sharedStrings)\.xml$/.test(n)));
  const { default: readExcelFile } = await import("read-excel-file/node");
  let sheets: Array<{ sheet: string; data: unknown[][] }>;
  try {
    sheets = (await readExcelFile(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))) as Array<{ sheet: string; data: unknown[][] }>;
  } catch {
    throw new Rejected("damaged", "Excel ilegible");
  }
  return { sheets: sheets.slice(0, MAX_SHEETS).map(({ sheet, data }) => ({ name: sheet, rows: data.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map(cell)), truncated: data.length > MAX_ROWS })), notes: sheets.length > MAX_SHEETS ? [`Solo se leyeron las primeras ${MAX_SHEETS} hojas.`] : [] };
}

export function cell(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

/** PowerPoint: el texto de cada diapositiva (y sus notas) en orden. Imágenes, gráficos y SmartArt no se leen. */
export function readPptx(bytes: Uint8Array): Derived {
  const z = vet(bytes);
  const num = (n: string) => Number(/(\d+)\.xml$/.exec(n)?.[1] ?? 0);
  const slides = z.entries.map((e) => e.name).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  if (!slides.length) throw new Rejected("damaged", "Sin diapositivas");
  const wanted = new Set([...slides, ...slides.map((s) => `ppt/notesSlides/notesSlide${num(s)}.xml`)]);
  const parts = readParts(bytes, (n) => wanted.has(n));
  noEntities(parts);
  const out: string[] = [];
  let pictures = 0;
  slides.forEach((s, i) => {
    const xml = utf8(parts.get(s) ?? new Uint8Array());
    pictures += (xml.match(/<p:pic[\s/>]/g) ?? []).length + (xml.match(/<c:chart[ >]/g) ?? []).length + (xml.match(/<dgm:relIds/g) ?? []).length;
    const body = drawingText(xml);
    const notes = parts.get(`ppt/notesSlides/notesSlide${num(s)}.xml`);
    const nt = notes ? drawingText(utf8(notes)) : "";
    out.push(`# Diapositiva ${i + 1}\n${body}${nt ? `\nNotas: ${nt}` : ""}`);
  });
  const text = out.join("\n\n");
  return { text: clip(text), truncated: text.length > MAX_TEXT_CHARS, notes: pictures ? [`${pictures} imagen(es) o gráfico(s) de las diapositivas no se leyeron.`] : [] };
}

/** `<a:p>` es un párrafo y `<a:t>` su texto. */
function drawingText(xml: string): string {
  const lines: string[] = [];
  let cur = "";
  let inT = false;
  for (const t of tokens(xml)) {
    if (t.t === "text") {
      if (inT) cur += t.text;
    } else if (t.name === "a:t") inT = t.t === "open";
    else if (t.name === "a:br" && t.t !== "close") cur += "\n";
    else if (t.name === "a:p" && t.t === "close") {
      if (cur.trim()) lines.push(cur.trim());
      cur = "";
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.join("\n");
}

/** OpenDocument (odt, ods, odp): el texto de content.xml. Las hojas salen como tablas. */
export function readOdf(bytes: Uint8Array, ext: string, lim: Limits = BRIEF): Derived {
  vet(bytes);
  const parts = readParts(bytes, (n) => n === "content.xml");
  noEntities(parts);
  const xml = utf8(parts.get("content.xml") ?? new Uint8Array());
  if (!xml) throw new Rejected("damaged", "Sin content.xml");
  if (ext === "ods") return { sheets: odsSheets(xml, lim), notes: [] };
  const lines: string[] = [];
  let cur = "";
  let skip = 0;
  for (const t of tokens(xml)) {
    if (t.t === "text") {
      if (!skip) cur += t.text;
      continue;
    }
    const n = t.name;
    if (n === "text:s") cur += " ".repeat(Math.min(50, Number(attr(t.attrs, "text:c") ?? 1)));
    else if (n === "text:tab") cur += "\t";
    else if (n === "text:line-break") cur += "\n";
    else if (n === "draw:page" && t.t === "open") lines.push(`# ${attr(t.attrs, "draw:name") ?? "Diapositiva"}`);
    else if (n === "office:annotation" || n === "text:note-citation" || n === "text:tracked-changes") skip += t.t === "open" ? 1 : t.t === "close" ? -1 : 0;
    else if ((n === "text:p" || n === "text:h") && t.t === "close" || n === "table:table-row" && t.t === "close") {
      if (cur.trim()) lines.push(cur.trim());
      cur = "";
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  const text = lines.join("\n");
  return { text: clip(text), truncated: text.length > MAX_TEXT_CHARS, notes: /<draw:image\b/.test(xml) ? ["Las imágenes del documento no se leyeron."] : [] };
}

function odsSheets(xml: string, lim: Limits): Sheet[] {
  const sheets: Sheet[] = [];
  let sheet: Sheet | null = null;
  let row: string[] = [];
  let rowRepeat = 1;
  let cellText = "";
  let cellValue: string | undefined;
  let cellRepeat = 1;
  let inCell = false;
  let inP = false;
  for (const t of tokens(xml)) {
    if (t.t === "text") {
      if (inCell && inP) cellText += t.text;
      continue;
    }
    const n = t.name;
    if (n === "table:table" && t.t === "open") {
      sheet = { name: attr(t.attrs, "table:name") ?? `Hoja ${sheets.length + 1}`, rows: [], truncated: false };
      if (sheets.length < MAX_SHEETS) sheets.push(sheet);
    } else if (!sheet) continue;
    else if (n === "table:table-row" && t.t !== "close") {
      row = [];
      rowRepeat = Math.min(50, Number(attr(t.attrs, "table:number-rows-repeated") ?? 1));
      if (t.t === "self") endRow();
    } else if (n === "table:table-row" && t.t === "close") endRow();
    else if ((n === "table:table-cell" || n === "table:covered-table-cell") && t.t !== "close") {
      cellText = "";
      cellRepeat = Math.min(lim.cols, Number(attr(t.attrs, "table:number-columns-repeated") ?? 1));
      cellValue = attr(t.attrs, "office:value") ?? attr(t.attrs, "office:date-value") ?? attr(t.attrs, "office:string-value");
      inCell = true;
      if (t.t === "self") endCell();
    } else if ((n === "table:table-cell" || n === "table:covered-table-cell") && t.t === "close") endCell();
    else if (n === "text:p") {
      if (t.t === "open") {
        inP = true;
        if (cellText) cellText += "\n";
      } else inP = false;
    }
  }
  return sheets.map((s) => ({ ...s, rows: trimEmpty(s.rows) }));

  function endCell() {
    inCell = false;
    const v = cellText || cellValue || "";
    // Una celda repetida sin contenido (relleno hasta el final de la hoja) no se copia.
    if (v || cellRepeat === 1) for (let i = 0; i < cellRepeat && row.length < lim.cols; i++) row.push(v);
    else if (row.length < lim.cols) row.push("");
  }
  function endRow() {
    if (!sheet) return;
    while (row.length && !row[row.length - 1]) row.pop();
    for (let i = 0; i < rowRepeat && sheet.rows.length < lim.rows; i++) sheet.rows.push(row);
    if (sheet.rows.length >= lim.rows) sheet.truncated = true;
  }
}

function trimEmpty(rows: string[][]): string[][] {
  let end = rows.length;
  while (end > 0 && !rows[end - 1].some(Boolean)) end--;
  return rows.slice(0, end);
}

/** Pages, Numbers y Keynote: el texto va en archivos .iwa que no se leen; sí la vista previa que trae el paquete. */
export function readIwork(bytes: Uint8Array, ext: string): Derived {
  const z = vet(bytes);
  const names = z.entries.map((e) => e.name);
  const best = (re: RegExp) => z.entries.filter((e) => re.test(e.name)).sort((a, b) => b.size - a.size)[0]?.name;
  const pdf = best(/^QuickLook\/Preview\.pdf$/i);
  const img = best(/^(QuickLook\/(Preview|Thumbnail)|preview(-web)?)\.(jpe?g|png)$/i);
  const index = names.includes("index.xml") ? "index.xml" : undefined;
  const parts = readParts(bytes, (n) => n === pdf || n === img || n === index, 40 * 1024 * 1024);
  const app = ext === "numbers" ? "Numbers" : ext === "key" ? "Keynote" : "Pages";
  const notes: string[] = [];
  const out: Derived = { notes };
  // Formato anterior (2009): el texto va en index.xml.
  if (index && parts.get(index)) {
    noEntities(parts);
    const text = [...tokens(utf8(parts.get(index)!))].flatMap((t) => (t.t === "text" && t.text.trim() ? [t.text.trim()] : [])).join("\n");
    if (text) {
      out.text = clip(text);
      notes.push(`Texto leído del formato anterior de ${app}; puede incluir etiquetas de estilo.`);
    }
  }
  if (pdf && parts.get(pdf)) out.preview = { mediaType: "application/pdf", bytes: parts.get(pdf)! };
  else if (img && parts.get(img)) out.preview = { mediaType: /\.png$/i.test(img) ? "image/png" : "image/jpeg", bytes: parts.get(img)! };
  if (!out.text) notes.push(out.preview ? `El texto de ${app} está en un formato que no se lee; solo se pudo ver la vista previa del documento.` : `El contenido de ${app} está en un formato que no se lee y el archivo no trae vista previa.`);
  return out;
}
