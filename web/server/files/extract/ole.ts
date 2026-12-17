/**
 * Formatos antiguos de Office (Word, Excel y PowerPoint 97-2003) y correos de Outlook (.msg): todos son contenedores
 * OLE. Se lee solo el texto; las imágenes, objetos incrustados y gráficos no.
 */
import CFB from "cfb";
import type { Mail } from "./email.ts";
import { BRIEF, MAX_SHEETS, MAX_TEXT_CHARS, Rejected, type Derived, type Limits, type Sheet } from "./types.ts";

type Entry = { name: string; content: Uint8Array };
const open = (bytes: Uint8Array) => {
  try {
    return CFB.read(bytes, { type: "buffer" });
  } catch {
    throw new Rejected("damaged", "Contenedor OLE ilegible");
  }
};
const stream = (c: ReturnType<typeof open>, name: string): Buffer | null => {
  const e = CFB.find(c, name) as Entry | null;
  return e?.content?.length ? Buffer.from(e.content) : null;
};
const clip = (s: string) => (s.length > MAX_TEXT_CHARS ? s.slice(0, MAX_TEXT_CHARS) : s);
const cp1252 = (b: Uint8Array) => new TextDecoder("windows-1252").decode(b);
const utf16 = (b: Uint8Array) => new TextDecoder("utf-16le").decode(b);

// ---------------------------------------------------------------- Word 97-2003

export function readDoc(bytes: Uint8Array): Derived {
  const d = docMarks(bytes);
  if (d.locked) return { notes: d.notes };
  const text = d.text.replace(/\u0007/g, "\t").replace(/\t\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  const notes = d.pictures ? [`${d.pictures} imagen(es) u objeto(s) del documento no se leyeron.`] : [];
  if (!text.trim()) notes.push("No se encontró texto en el documento de Word.");
  return { text: clip(text), truncated: text.length > MAX_TEXT_CHARS, notes };
}

/** El texto con la marca (\u0007) que cierra cada celda y cada fila de una tabla. */
export function docMarks(bytes: Uint8Array): { text: string; pictures: number; notes: string[]; locked?: boolean } {
  const c = open(bytes);
  const word = stream(c, "/WordDocument");
  if (!word || word.length < 0x1aa || word.readUInt16LE(0) !== 0xa5ec) throw new Rejected("damaged", "Sin flujo WordDocument");
  const flags = word.readUInt16LE(0x0a);
  if (flags & 0x0100) return { text: "", pictures: 0, locked: true, notes: ["El documento de Word está protegido con contraseña: no se pudo leer."] };
  const ccpText = word.readInt32LE(0x4c);
  const fcClx = word.readUInt32LE(0x1a2);
  const lcbClx = word.readUInt32LE(0x1a6);
  const table = stream(c, flags & 0x0200 ? "/1Table" : "/0Table");
  let raw = "";
  const modern = word.readUInt16LE(2) >= 0xc1; // Word 97 o posterior: texto en piezas
  if (modern && table && lcbClx > 0 && fcClx + lcbClx <= table.length) raw = pieces(word, table.subarray(fcClx, fcClx + lcbClx), ccpText);
  else {
    // Sin tabla de piezas (documentos simples): el texto va seguido entre fcMin y fcMac.
    const fcMin = word.readUInt32LE(0x18);
    const fcMac = Math.min(word.readUInt32LE(0x1c), word.length);
    if (fcMac > fcMin) raw = cp1252(word.subarray(fcMin, Math.min(fcMac, fcMin + (ccpText > 0 ? ccpText : fcMac - fcMin))));
  }
  return { ...cleanWord(raw), notes: [] };
}

/** El texto de Word vive en «piezas» (CLX): cada una apunta a un trozo en 8 o 16 bits. */
function pieces(word: Buffer, clx: Buffer, ccpText: number): string {
  let i = 0;
  while (i < clx.length && clx[i] === 0x01) i += 3 + clx.readUInt16LE(i + 1); // Prc: formatos, no texto
  if (clx[i] !== 0x02) throw new Rejected("damaged", "CLX sin tabla de piezas");
  const lcb = clx.readUInt32LE(i + 1);
  const plc = clx.subarray(i + 5, i + 5 + lcb);
  const n = Math.floor((plc.length - 4) / 12);
  if (n <= 0 || n > 100_000) throw new Rejected("damaged", "Tabla de piezas inválida");
  const out: string[] = [];
  let total = 0;
  for (let k = 0; k < n && total < MAX_TEXT_CHARS * 2; k++) {
    const cpStart = plc.readUInt32LE(k * 4);
    let cpEnd = plc.readUInt32LE((k + 1) * 4);
    if (ccpText > 0) cpEnd = Math.min(cpEnd, ccpText);
    if (cpEnd <= cpStart) continue;
    const fc = plc.readUInt32LE((n + 1) * 4 + k * 8 + 2);
    const compressed = (fc & 0x40000000) !== 0;
    const len = cpEnd - cpStart;
    if (compressed) {
      const at = (fc & 0x3fffffff) >>> 1;
      out.push(cp1252(word.subarray(at, Math.min(word.length, at + len))));
    } else out.push(utf16(word.subarray(fc, Math.min(word.length, fc + len * 2))));
    total += len;
  }
  return out.join("");
}

/** Quita lo que no es texto: campos (la instrucción, no el resultado), marcas de celda y objetos. */
function cleanWord(raw: string): { text: string; pictures: number } {
  let out = "";
  let pictures = 0;
  let codeDepth = 0;
  const stack: boolean[] = []; // true: dentro de la instrucción del campo
  for (const ch of raw) {
    const code = ch.codePointAt(0)!;
    if (code === 0x13) {
      stack.push(true);
      codeDepth++;
    } else if (code === 0x14) {
      if (stack.length && stack[stack.length - 1]) {
        stack[stack.length - 1] = false;
        codeDepth--;
      }
    } else if (code === 0x15) {
      if (stack.pop()) codeDepth--;
    } else if (codeDepth > 0) continue;
    else if (code === 0x0d || code === 0x0b) out += "\n";
    else if (code === 0x07) out += "\u0007";
    else if (code === 0x0c) out += "\n";
    else if (code === 0x01 || code === 0x08) pictures++;
    else if (code === 0x09 || code >= 0x20) out += ch;
  }
  return { text: out, pictures };
}

// ---------------------------------------------------------------- Excel 97-2003 (BIFF8)

/** Lee de una lista de trozos (SST + CONTINUE): al cortar una cadena entre trozos, el nuevo trozo repite el byte de formato. */
class Chunks {
  chunks: Buffer[];
  ci = 0;
  pos = 0;
  constructor(chunks: Buffer[]) {
    this.chunks = chunks;
  }
  get done() {
    while (this.ci < this.chunks.length && this.pos >= this.chunks[this.ci].length) {
      this.ci++;
      this.pos = 0;
    }
    return this.ci >= this.chunks.length;
  }
  u8() {
    if (this.done) throw new Rejected("damaged", "SST truncada");
    return this.chunks[this.ci][this.pos++];
  }
  u16() {
    return this.u8() | (this.u8() << 8);
  }
  u32() {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number) {
    while (n > 0 && !this.done) {
      const take = Math.min(n, this.chunks[this.ci].length - this.pos);
      this.pos += take;
      n -= take;
    }
  }
  /** `count` caracteres; si el trozo se acaba antes, el siguiente empieza con su propio byte de formato. */
  chars(count: number, high: boolean): string {
    let out = "";
    let left = count;
    while (left > 0) {
      if (this.done) throw new Rejected("damaged", "SST truncada");
      const chunk = this.chunks[this.ci];
      const room = chunk.length - this.pos;
      const bytes = high ? 2 : 1;
      const take = Math.min(left, Math.floor(room / bytes));
      if (take > 0) {
        out += high ? utf16(chunk.subarray(this.pos, this.pos + take * 2)) : cp1252(chunk.subarray(this.pos, this.pos + take));
        this.pos += take * bytes;
        left -= take;
      }
      if (left > 0 && this.pos >= chunk.length) {
        this.ci++;
        this.pos = 0;
        if (this.ci >= this.chunks.length) throw new Rejected("damaged", "SST truncada");
        high = (this.chunks[this.ci][this.pos++] & 1) === 1;
      }
    }
    return out;
  }
}

/** Cadena Unicode de BIFF8 (cch de 8 o 16 bits, opciones, texto y datos opcionales de formato). */
function biffString(data: Buffer, at: number, wide: boolean): { s: string; end: number } {
  const cch = wide ? data.readUInt16LE(at) : data[at];
  let p = at + (wide ? 2 : 1);
  const opt = data[p++];
  const high = (opt & 1) === 1;
  const runs = opt & 0x08 ? data.readUInt16LE(p) : 0;
  if (opt & 0x08) p += 2;
  const ext = opt & 0x04 ? data.readUInt32LE(p) : 0;
  if (opt & 0x04) p += 4;
  const len = cch * (high ? 2 : 1);
  const s = high ? utf16(data.subarray(p, p + len)) : cp1252(data.subarray(p, p + len));
  return { s, end: p + len + runs * 4 + ext };
}

function readSst(chunks: Buffer[]): string[] {
  const c = new Chunks(chunks);
  c.u32(); // total
  const unique = c.u32();
  const out: string[] = [];
  for (let i = 0; i < unique && i < 500_000 && !c.done; i++) {
    const cch = c.u16();
    const opt = c.u8();
    const runs = opt & 0x08 ? c.u16() : 0;
    const ext = opt & 0x04 ? c.u32() : 0;
    out.push(c.chars(cch, (opt & 1) === 1));
    c.skip(runs * 4 + ext);
  }
  return out;
}

const DATE_FORMAT = /(^|[^\\"])[ymdhs]|\bam\/pm\b/i;
const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function rkValue(rk: number): number {
  let v: number;
  if (rk & 2) v = rk >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    v = b.readDoubleLE(0);
  }
  return rk & 1 ? v / 100 : v;
}

function excelDate(serial: number, mode1904: boolean): string {
  const ms = Math.round((serial - (mode1904 ? 24107 : 25569)) * 86400 * 1000);
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? String(serial) : d.toISOString().slice(0, serial % 1 ? 16 : 10).replace("T", " ");
}

export function readXls(bytes: Uint8Array, lim: Limits = BRIEF): Derived {
  const c = open(bytes);
  const book = stream(c, "/Workbook") ?? stream(c, "/Book");
  if (!book) throw new Rejected("damaged", "Sin flujo Workbook");
  const names: string[] = [];
  const sheets: Sheet[] = [];
  let sst: string[] = [];
  const xfFormat: number[] = [];
  const formats = new Map<number, string>();
  let mode1904 = false;
  let sheetNo = -1;
  let cur: Sheet | null = null;
  let lastFormula: { r: number; c: number } | null = null;
  let encrypted = false;
  let charts = 0;

  const put = (r: number, col: number, v: string) => {
    if (!cur || r >= lim.rows || col >= lim.cols) {
      if (cur && r >= lim.rows) cur.truncated = true;
      return;
    }
    while (cur.rows.length <= r) cur.rows.push([]);
    const row = cur.rows[r];
    while (row.length <= col) row.push("");
    row[col] = v;
  };
  const num = (xf: number, v: number) => {
    const f = xfFormat[xf];
    const isDate = f !== undefined && (BUILTIN_DATES.has(f) || (formats.has(f) && DATE_FORMAT.test(formats.get(f)!)));
    return isDate ? excelDate(v, mode1904) : Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10);
  };

  // Primero se juntan los registros: CONTINUE continúa el registro anterior.
  type Rec = { type: number; data: Buffer; extra: Buffer[] };
  const recs: Rec[] = [];
  for (let p = 0; p + 4 <= book.length && recs.length < 5_000_000; ) {
    const type = book.readUInt16LE(p);
    const len = book.readUInt16LE(p + 2);
    const data = book.subarray(p + 4, p + 4 + len);
    p += 4 + len;
    if (type === 0x003c && recs.length) recs[recs.length - 1].extra.push(data);
    else recs.push({ type, data, extra: [] });
  }
  for (const { type, data, extra } of recs) {
    switch (type) {
      case 0x002f:
        encrypted = true;
        break;
      case 0x0022:
        mode1904 = data.readUInt16LE(0) === 1;
        break;
      case 0x0085: {
        const kind = data[5];
        if (kind === 0 && names.length < 500) names.push(biffString(data, 6, false).s);
        else if (kind === 2) charts++;
        break;
      }
      case 0x041e:
        formats.set(data.readUInt16LE(0), biffString(data, 2, true).s);
        break;
      case 0x00e0:
        xfFormat.push(data.readUInt16LE(2));
        break;
      case 0x00fc:
        sst = readSst([data, ...extra]);
        break;
      case 0x0809: {
        const kind = data.readUInt16LE(2);
        if (kind === 0x0010) {
          sheetNo++;
          cur = sheetNo < MAX_SHEETS ? { name: names[sheetNo] ?? `Hoja ${sheetNo + 1}`, rows: [], truncated: false } : null;
          if (cur) sheets.push(cur);
        } else cur = null;
        break;
      }
      case 0x00fd:
        put(data.readUInt16LE(0), data.readUInt16LE(2), sst[data.readUInt32LE(6)] ?? "");
        break;
      case 0x0204: {
        const { s } = biffString(data, 6, true);
        put(data.readUInt16LE(0), data.readUInt16LE(2), s);
        break;
      }
      case 0x0203:
        put(data.readUInt16LE(0), data.readUInt16LE(2), num(data.readUInt16LE(4), data.readDoubleLE(6)));
        break;
      case 0x027e:
        put(data.readUInt16LE(0), data.readUInt16LE(2), num(data.readUInt16LE(4), rkValue(data.readUInt32LE(6))));
        break;
      case 0x00bd: {
        const r = data.readUInt16LE(0);
        const first = data.readUInt16LE(2);
        const last = data.readUInt16LE(data.length - 2);
        for (let k = 0; k <= last - first && 4 + k * 6 + 6 <= data.length - 2; k++) put(r, first + k, num(data.readUInt16LE(4 + k * 6), rkValue(data.readUInt32LE(6 + k * 6))));
        break;
      }
      case 0x0205:
        put(data.readUInt16LE(0), data.readUInt16LE(2), data[7] ? "#ERROR" : data[6] ? "VERDADERO" : "FALSO");
        break;
      case 0x0006: {
        const r = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        if (data[12] === 0xff && data[13] === 0xff) {
          // Resultado no numérico: texto (viene en el registro STRING que sigue), lógico o error.
          if (data[6] === 0) lastFormula = { r, c: col };
          else if (data[6] === 1) put(r, col, data[8] ? "VERDADERO" : "FALSO");
          else if (data[6] === 2) put(r, col, "#ERROR");
        } else put(r, col, num(data.readUInt16LE(4), data.readDoubleLE(6)));
        break;
      }
      case 0x0207:
        if (lastFormula) {
          put(lastFormula.r, lastFormula.c, biffString(data, 0, true).s);
          lastFormula = null;
        }
        break;
    }
  }
  if (encrypted) return { notes: ["El libro de Excel está protegido con contraseña: no se pudo leer."] };
  const notes = charts ? [`${charts} hoja(s) de gráficos no se leyeron.`] : [];
  return { sheets: sheets.map((s) => ({ ...s, rows: s.rows.map((r) => r.slice(0, lim.cols)) })), notes };
}

// ---------------------------------------------------------------- PowerPoint 97-2003

export function readPpt(bytes: Uint8Array): Derived {
  const c = open(bytes);
  const doc = stream(c, "/PowerPoint Document");
  if (!doc) throw new Rejected("damaged", "Sin flujo PowerPoint Document");
  const out: string[] = [];
  let slide = 0;
  const walk = (from: number, to: number, depth: number, area: "slide" | "notes" | "skip") => {
    let p = from;
    while (p + 8 <= to && out.length < 100_000) {
      const verInst = doc.readUInt16LE(p);
      const type = doc.readUInt16LE(p + 2);
      const len = doc.readUInt32LE(p + 4);
      const end = Math.min(to, p + 8 + len);
      if ((verInst & 0xf) === 0xf && depth < 12) {
        let next = area;
        if (type === 0x03ee) {
          slide++;
          out.push(`# Diapositiva ${slide}`);
          next = "slide";
        } else if (type === 0x03f0) {
          next = "notes";
          out.push("Notas:");
        } else if (type === 0x03f8) next = "skip"; // patrón de diapositivas: su texto es de ejemplo
        walk(p + 8, end, depth + 1, next);
      } else if (area !== "skip" && (type === 0x0fa0 || type === 0x0fa8)) {
        const body = doc.subarray(p + 8, end);
        const t = (type === 0x0fa0 ? utf16(body) : cp1252(body)).replace(/\r\n|\r|\v/g, "\n").replace(/\u0000/g, "").trim();
        if (t) out.push(t);
      }
      p = end;
    }
  };
  walk(0, doc.length, 0, "slide");
  const text = out.join("\n");
  return { text: clip(text), truncated: text.length > MAX_TEXT_CHARS, notes: text ? ["Las imágenes, tablas y gráficos de las diapositivas no se leyeron."] : ["No se encontró texto en la presentación."] };
}

// ---------------------------------------------------------------- Outlook .msg

const msgString = (c: ReturnType<typeof open>, id: string): string => {
  const w = stream(c, `/__substg1.0_${id}001F`);
  if (w) return utf16(w).replace(/\u0000/g, "");
  const a = stream(c, `/__substg1.0_${id}001E`);
  return a ? cp1252(a).replace(/\u0000/g, "") : "";
};

export function openMsg(bytes: Uint8Array): Mail {
  const c = open(bytes);
  const subject = msgString(c, "0037");
  const from = [msgString(c, "0C1A"), msgString(c, "5D01") || msgString(c, "0C1F")].filter(Boolean).join(" ");
  const to = msgString(c, "0E04");
  const cc = msgString(c, "0E03");
  let body = msgString(c, "1000");
  const html = stream(c, "/__substg1.0_10130102");
  if (!body.trim()) {
    if (html) body = cp1252(html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\n{3,}/g, "\n\n");
  }
  const date = (() => {
    const props = stream(c, "/__properties_version1.0");
    if (!props) return "";
    for (let p = 32; p + 16 <= props.length; p += 16) {
      if (props.readUInt32LE(p) === 0x00390040) {
        const ft = props.readBigUInt64LE(p + 8);
        const ms = Number(ft / 10_000n) - 11_644_473_600_000;
        return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
      }
    }
    return "";
  })();
  const attached = c.FullPaths.filter((p: string) => /__attach_version1\.0_#\d+\/$/.test(p)).map((p: string) => {
    const n = stream(c, `${p.replace(/^Root Entry/, "")}__substg1.0_3707001F`) ?? stream(c, `${p.replace(/^Root Entry/, "")}__substg1.0_3704001F`);
    return n ? utf16(n).replace(/\u0000/g, "") : "(sin nombre)";
  });
  if (!subject && !body.trim()) throw new Rejected("damaged", "Sin asunto ni cuerpo");
  const head = ([["De", from], ["Para", to], ["Cc", cc], ["Fecha", date], ["Asunto", subject]] as Array<[string, string]>).filter(([, v]) => v);
  return { head, text: body.replace(/\r\n?/g, "\n").trim(), ...(html ? { html: cp1252(html) } : {}), files: attached.map((name: string) => ({ name, type: "" })) };
}

export function readMsg(bytes: Uint8Array): Derived {
  const m = openMsg(bytes);
  const text = `${m.head.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${m.text}`;
  return { text: clip(text), truncated: text.length > MAX_TEXT_CHARS, notes: m.files.length ? [`Adjuntos del correo, no leídos: ${m.files.map((f) => f.name).join(", ")}.`] : [] };
}
