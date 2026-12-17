/** Texto plano, CSV/TSV y RTF. */
import { BRIEF, MAX_TEXT_CHARS, type Derived, type Limits, type Sheet } from "./types.ts";

/**
 * Decodifica texto por su contenido: BOM de UTF-8 o UTF-16, UTF-8 válido y, si no, Windows-1252 (los CSV de Excel en
 * español suelen venir así). null si parece binario.
 */
export function decodeText(b: Uint8Array): string | null {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  const sample = b.subarray(0, Math.min(b.length, 64 * 1024));
  let controls = 0;
  for (const v of sample) {
    if (v === 0) return null;
    if (v < 0x20 && v !== 0x09 && v !== 0x0a && v !== 0x0d && v !== 0x0c && v !== 0x1b) controls++;
  }
  if (controls > sample.length * 0.01) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(b);
  } catch {
    return new TextDecoder("windows-1252").decode(b);
  }
}

/** CSV/TSV con comillas (RFC 4180). */
export function parseDelimited(text: string, sep: string, name: string, lim: Limits = BRIEF): Sheet {
  const rows: string[][] = [];
  let row: string[] = [];
  const push = (v: string) => {
    if (row.length < lim.cols) row.push(v);
  };
  const stop = new RegExp(`[${sep === "\t" ? "\\t" : `\\${sep}`}\\r\\n]`, "g");
  let i = 0;
  while (i < text.length && rows.length <= lim.rows) {
    let field = "";
    if (text[i] === '"') {
      // Entre comillas: hasta la que cierra; dos seguidas son una comilla del texto.
      let from = i + 1;
      for (;;) {
        const q = text.indexOf('"', from);
        if (q < 0) {
          field += text.slice(from);
          i = text.length;
          break;
        }
        field += text.slice(from, q);
        if (text[q + 1] !== '"') {
          i = q + 1;
          break;
        }
        field += '"';
        from = q + 2;
      }
    }
    stop.lastIndex = i;
    const m = stop.exec(text);
    const end = m ? m.index : text.length;
    field += text.slice(i, end);
    push(field);
    i = end;
    if (!m) break;
    if (m[0] === sep) {
      i++;
      if (i === text.length) push("");
      continue;
    }
    i += m[0] === "\r" && text[i + 1] === "\n" ? 2 : 1;
    rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return { name, rows: rows.slice(0, lim.rows), truncated: rows.length > lim.rows };
}

/** El separador que más aparece en la primera línea (CSV de Excel en español usa «;»). */
export function guessSeparator(text: string, fallback: string): string {
  const first = text.slice(0, 4096).split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => first.split(c).length - 1;
  const best = [",", ";", "\t", "|"].sort((a, b) => count(b) - count(a))[0];
  return count(best) > 0 ? best : fallback;
}

export function readText(b: Uint8Array): Derived {
  const text = decodeText(b);
  if (text === null) return { notes: ["No se pudo leer el contenido como texto."] };
  return { text: text.slice(0, MAX_TEXT_CHARS), truncated: text.length > MAX_TEXT_CHARS, notes: [] };
}

// ---------------------------------------------------------------- RTF

/** Destinos de RTF que no son texto del documento. */
const SKIP = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "themedata", "datastore", "latentstyles", "listtable", "listoverridetable", "rsidtbl", "generator", "xmlnstbl", "mmathPr", "fldinst", "header", "footer", "headerl", "headerr", "footerl", "footerr", "private", "bkmkstart", "bkmkend", "fcharset"]);
const SYMBOLS: Record<string, string> = { emdash: "—", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", tab: "\t", line: "\n", par: "\n", page: "\n", cell: "\t", row: "\n", enspace: " ", emspace: " ", qmspace: " " };

export function readRtf(b: Uint8Array): Derived {
  const s = new TextDecoder("latin1").decode(b);
  let out = "";
  let pictures = 0;
  const groups: Array<{ skip: boolean; uc: number }> = [{ skip: false, uc: 1 }];
  let codepage = "windows-1252";
  let pendingHex: number[] = [];
  let skipChars = 0;
  const flush = () => {
    if (!pendingHex.length) return;
    try {
      out += new TextDecoder(codepage).decode(Uint8Array.from(pendingHex));
    } catch {
      out += new TextDecoder("windows-1252").decode(Uint8Array.from(pendingHex));
    }
    pendingHex = [];
  };
  const top = () => groups[groups.length - 1];
  for (let i = 0; i < s.length && out.length < MAX_TEXT_CHARS * 2; i++) {
    const ch = s[i];
    // Los bytes \'hh se juntan para decodificarlos juntos (códigos de varios bytes); cualquier otra cosa los cierra.
    if (pendingHex.length && !(ch === "\\" && s[i + 1] === "'")) flush();
    if (ch === "{") {
      groups.push({ ...top() });
    } else if (ch === "}") {
      if (groups.length > 1) groups.pop();
    } else if (ch === "\\") {
      const next = s[i + 1];
      if (next === "'") {
        const hex = s.slice(i + 2, i + 4);
        i += 3;
        if (skipChars > 0) skipChars--;
        else if (!top().skip && /^[0-9a-f]{2}$/i.test(hex)) pendingHex.push(parseInt(hex, 16));
        continue;
      }
      flush();
      if (next === undefined) break;
      if (!/[a-z]/i.test(next)) {
        // Símbolo de control: \\ \{ \} \~ \- \_ \* (destino opcional)
        i++;
        if (next === "*") top().skip = true;
        else if (!top().skip) out += next === "~" ? " " : next === "_" ? "-" : next === "-" ? "" : next === "\n" || next === "\r" ? "\n" : next;
        continue;
      }
      const m = /^([a-z]+)(-?\d+)? ?/i.exec(s.slice(i + 1, i + 40))!;
      i += m[0].length;
      const word = m[1];
      const param = m[2] !== undefined ? Number(m[2]) : undefined;
      if (word === "pict") pictures++;
      if (SKIP.has(word)) top().skip = true;
      else if (word === "ansicpg" && param) codepage = `windows-${param}`;
      else if (word === "uc" && param !== undefined) top().uc = param;
      else if (word === "u" && param !== undefined) {
        if (!top().skip) out += String.fromCharCode(param < 0 ? param + 65536 : param);
        skipChars = top().uc;
      } else if (word === "bin" && param) i += param;
      else if (!top().skip && SYMBOLS[word] !== undefined) out += SYMBOLS[word];
    } else if (ch !== "\n" && ch !== "\r") {
      if (skipChars > 0) skipChars--;
      else if (!top().skip) out += ch;
    }
  }
  flush();
  const text = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: text.slice(0, MAX_TEXT_CHARS), truncated: text.length > MAX_TEXT_CHARS, notes: pictures ? [`${pictures} imagen(es) del documento no se leyeron.`] : [] };
}
