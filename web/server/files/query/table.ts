/**
 * Las hojas de un archivo (Excel, CSV, OpenDocument) como tablas para consultarlas completas: dónde está el encabezado, qué clase de
 * dato lleva cada columna, los números escritos en español o en inglés, las fechas, las celdas combinadas y las filas de totales.
 * Lo que se decide aquí se cuenta en los avisos: quien consulta sabe qué se dejó por fuera.
 */
import { readOdf } from "../extract/office.ts";
import { readXls } from "../extract/ole.ts";
import { decodeText, guessSeparator, parseDelimited } from "../extract/text.ts";
import { EVERY, Rejected } from "../extract/types.ts";
import { Book, mergesOf, type Range } from "../view/book.ts";
import { dateParts, isDateFormat } from "../view/numfmt.ts";

export type Value = number | string | boolean | Date | null;
export type ColumnKind = "numero" | "fecha" | "texto" | "si_no" | "vacia";
export type Column = { nombre: string; kind: ColumnKind; /** Celdas con algo que no es de la clase de la columna. */ raras: number; /** Porcentaje en el formato de la celda. */ pct?: boolean };
export type Raw = { name: string; rows: Value[][]; merges: Range[]; /** Los datos venían como texto (CSV): hay que interpretarlos. */ text: boolean; pct: boolean[]; cut: boolean };
export type Table = { name: string; header: number; columns: Column[]; /** Número de fila del archivo de cada fila de datos. */ at: number[]; rows: Value[][]; notes: string[]; cut: boolean };

/** Hasta aquí se carga una hoja; más que esto se dice. */
const MAX_CELLS = 8_000_000;
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- lectura

export function readTables(bytes: Uint8Array, ext: string, name: string): Raw[] {
  const plain = (s: { name: string; rows: string[][]; truncated: boolean }): Raw => ({ name: s.name, rows: s.rows.map((r) => r.map((v) => (v === "" ? null : v))), merges: [], text: true, pct: [], cut: s.truncated });
  if (ext === "csv" || ext === "tsv") {
    const text = decodeText(bytes);
    if (text === null) throw new Rejected("damaged", "no es texto");
    return [plain(parseDelimited(text, guessSeparator(text, ext === "csv" ? "," : "\t"), name.replace(/\.[^.]+$/, ""), EVERY))];
  }
  if (ext === "xls") return (readXls(bytes, EVERY).sheets ?? []).map(plain);
  if (ext === "ods") return (readOdf(bytes, ext, EVERY).sheets ?? []).map(plain);
  if (ext !== "xlsx") throw new Rejected("unsupported", "no es una hoja de cálculo");
  const book = new Book(bytes);
  const kinds = new Map<number, "date" | "pct" | null>();
  const kindOf = (s: number) => {
    let k = kinds.get(s);
    if (k === undefined) {
      const f = book.format(s);
      k = isDateFormat(f) ? "date" : f.includes("%") ? "pct" : null;
      kinds.set(s, k);
    }
    return k;
  };
  let cells = 0;
  return book.sheets.filter((s) => !s.chart).map((s): Raw => {
    const rows: Value[][] = [];
    const pct: boolean[] = [];
    let cut = false;
    const tail = book.rows(s, (info, list) => {
      cells += list.length;
      if (cells > MAX_CELLS) {
        cut = true;
        return false;
      }
      const row: Value[] = [];
      for (const c of list) {
        if (c.v === "" || c.t === "e") continue;
        while (row.length < c.c) row.push(null);
        const k = typeof c.v === "number" ? kindOf(c.s) : null;
        if (k === "pct") pct[c.c] = true;
        row[c.c] = k === "date" ? serialDate(c.v as number, book.d1904) : c.v;
      }
      if (row.length) {
        while (rows.length < info.r) rows.push([]);
        rows[info.r] = row;
      }
    });
    return { name: s.name, rows, merges: mergesOf(tail), text: false, pct, cut };
  });
}

function serialDate(n: number, d1904: boolean): Date {
  const p = dateParts(n, d1904);
  return new Date(Date.UTC(p.y, p.m, p.d) + Math.round(p.ms / 1000) * 1000);
}

// ---------------------------------------------------------------- números y fechas escritos como texto

/** El separador decimal de unos textos, según cómo están escritos; null si no hay cómo saberlo. */
function decimalOf(values: Iterable<string>): "," | "." | null {
  let [comma, dot] = [0, 0];
  for (const v of values) {
    const s = v.replace(/[^\d.,]/g, "");
    const [c, d] = [s.lastIndexOf(","), s.lastIndexOf(".")];
    if (c >= 0 && d >= 0) c > d ? comma++ : dot++;
    else if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) comma++;
    else if (/^\d{1,3}(,\d{3}){2,}$/.test(s)) dot++;
    else if (/^\d+,(\d{1,2}|\d{4,})$/.test(s)) comma++;
    else if (/^\d+\.(\d{1,2}|\d{4,})$/.test(s)) dot++;
  }
  return comma > dot ? "," : dot > comma ? "." : null;
}

/** Un número escrito con moneda, porcentaje, paréntesis o separadores de miles. null: no es un número (o es un código). */
export function parseNumber(text: string, dec: "," | "."): number | null {
  let s = text.trim();
  if (!s || s.length > 40 || !/\d/.test(s)) return null;
  const negative = /^\(.*\)$/.test(s) || /^-|-$/.test(s);
  const pct = s.endsWith("%");
  s = s.replace(/^\(|\)$/g, "").replace(/[$€£\s ]|\b(COP|USD|EUR|COL)\b/gi, "").replace(/^[-+]|-$|%$/g, "");
  if (/^0\d+$/.test(s) || (/^\d+$/.test(s) && s.length > 15)) return null; // un código, no una cantidad
  const [thousand, decimal] = dec === "," ? ["\\.", ","] : [",", "\\."];
  if (!new RegExp(`^(\\d{1,3}(${thousand}\\d{3})+|\\d+)?(${decimal}\\d+)?(e[+-]?\\d+)?$`, "i").test(s)) return null;
  const n = Number(s.replaceAll(dec === "," ? "." : ",", "").replace(dec, "."));
  return Number.isFinite(n) ? (negative ? -n : n) / (pct ? 100 : 1) : null;
}

const MONTHS: Record<string, number> = { ene: 0, jan: 0, feb: 1, mar: 2, abr: 3, apr: 3, may: 4, jun: 5, jul: 6, ago: 7, aug: 7, sep: 8, set: 8, oct: 9, nov: 10, dic: 11, dec: 11 };
const make = (y: number, m: number, d: number, time?: string): Date | null => {
  const year = y < 100 ? y + (y < 70 ? 2000 : 1900) : y;
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?/i.exec(time ?? "");
  const h = t ? (Number(t[1]) % (t[4] ? 12 : 24)) + (/p/i.test(t[4] ?? "") ? 12 : 0) : 0;
  const x = new Date(Date.UTC(year, m, d, h, t ? Number(t[2]) : 0, t?.[3] ? Number(t[3]) : 0));
  return x.getUTCMonth() === m && x.getUTCDate() === d && year > 1500 && year < 2600 ? x : null;
};
/** Una fecha escrita: 2026-03-05, 5/03/2026, 5-mar-2026, 5 de marzo de 2026. `us`: el mes va primero. */
export function parseDate(text: string, us = false): Date | null {
  const s = text.trim();
  if (s.length < 6 || s.length > 40) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(.*))?$/.exec(s);
  if (m) return make(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[T\s,]+(.*))?$/.exec(s);
  if (m) return us ? make(Number(m[3]), Number(m[1]) - 1, Number(m[2]), m[4]) : make(Number(m[3]), Number(m[2]) - 1, Number(m[1]), m[4]);
  m = /^(\d{1,2})(?:\s+de\s+|[-/\s]+)(\p{L}{3,10})\.?(?:\s+de\s+|\s+del\s+|[-/,\s]+)(\d{4}|\d{2})(?:[\s,]+(.*))?$/iu.exec(s);
  if (m) {
    const month = MONTHS[fold(m[2]).slice(0, 3)];
    return month === undefined ? null : make(Number(m[3]), month, Number(m[1]), m[4]);
  }
  return null;
}

// ---------------------------------------------------------------- de celdas a tabla

const blank = (v: Value | undefined) => v === null || v === undefined || (typeof v === "string" && !v.trim());

/** La fila que mejor parece encabezado: textos distintos, sin huecos, con datos debajo. */
function findHeader(rows: Value[][], text: boolean): number {
  let best = { at: 0, score: -1 };
  const top = Math.min(rows.length, 40);
  const full = (r: Value[] | undefined) => (r ?? []).filter((v) => !blank(v)).length;
  for (let i = 0; i < top; i++) {
    const row = rows[i] ?? [];
    const own = row.filter((v) => !blank(v));
    if (!own.length) continue;
    const below = rows.slice(i + 1, i + 12).filter((r) => full(r) > 0);
    const words = own.filter((v) => typeof v === "string" && (!text || (parseNumber(v, ",") === null && parseNumber(v, ".") === null && !parseDate(v)))).length;
    const distinct = new Set(own.map((v) => fold(String(v)))).size;
    const width = below.length ? below.reduce((n, r) => n + full(r), 0) / below.length : 0;
    // Debajo de un encabezado hay filas parecidas de anchas, y en alguna columna hay algo que no es texto.
    const typed = below.some((r) => r.some((v, j) => !blank(v) && !blank(row[j]) && (typeof v !== "string" || (text && (parseNumber(v, ",") !== null || parseDate(v))))));
    const cover = width ? Math.min(1, own.length / width) : 0;
    const score = (words / own.length) * 3 + (distinct / own.length) * 1.5 + cover * 3 + (typed ? 1 : 0) + Math.min(own.length, 8) * 0.1 - i * 0.04 - (own.length === 1 && width > 1 ? 4 : 0);
    if (score > best.score) best = { at: i, score };
  }
  return best.at;
}

export function toTable(raw: Raw, wanted?: number, keepTotals = false): Table {
  const notes: string[] = [];
  const rows = raw.rows;
  const header = wanted !== undefined ? Math.max(0, Math.min(rows.length - 1, wanted - 1)) : findHeader(rows, raw.text);
  let width = 0;
  for (const r of rows) width = Math.max(width, r?.length ?? 0);

  // Una combinada hacia los lados en el encabezado es un grupo («2026» sobre enero, febrero…).
  const groupOf = (col: number): string => {
    const m = raw.merges.find((g) => g[0] < header && g[2] >= header - 1 && g[2] < header && g[3] > g[1] && g[3] - g[1] + 1 < width && col >= g[1] && col <= g[3]);
    const v = m && rows[m[0]]?.[m[1]];
    return m && !blank(v) ? `${String(v).trim()} / ` : "";
  };
  const names: string[] = [];
  const used = new Map<string, number>();
  for (let c = 0; c < width; c++) {
    const cell = raw.merges.find((g) => g[0] <= header && g[2] >= header && c >= g[1] && c <= g[3]);
    const v = rows[header]?.[c] ?? (cell ? rows[cell[0]]?.[cell[1]] : null);
    let n = blank(v) ? "" : groupOf(c) + (v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).replace(/\s+/g, " ").trim();
    if (n) {
      const k = used.get(fold(n)) ?? 0;
      used.set(fold(n), k + 1);
      if (k) n = `${n} (${k + 1})`;
    }
    names.push(n);
  }

  // Los datos: sin filas vacías y con el valor de una combinada hacia abajo en cada fila que cubre.
  const down = raw.merges.filter((g) => g[2] > g[0] && g[0] > header);
  const fill = new Map<number, Array<[number, Value]>>();
  for (const g of down) {
    const v = rows[g[0]]?.[g[1]] ?? null;
    if (blank(v) || typeof v === "number") continue; // una cantidad no se repite: se sumaría varias veces
    for (let r = g[0] + 1; r <= g[2]; r++) fill.set(r, [...(fill.get(r) ?? []), [g[1], v]]);
  }
  const at: number[] = [];
  const data: Value[][] = [];
  for (let r = header + 1; r < rows.length; r++) {
    const own = rows[r];
    if (!own || own.every(blank)) continue;
    const row = own.slice();
    while (row.length < width) row.push(null);
    for (const [c, v] of fill.get(r) ?? []) if (blank(row[c])) row[c] = v;
    data.push(row);
    at.push(r + 1);
  }

  // Columnas que existen: con nombre o con datos.
  const keep = names.map((n, c) => Boolean(n) || data.some((r) => !blank(r[c])));
  const index = keep.flatMap((k, c) => (k ? [c] : []));
  const columns = index.map((c) => column(data, c, names[c] || `Columna ${letters(c)}`, raw, notes));
  let out = index.length === width ? data : data.map((r) => index.map((c) => r[c]));

  const totals = keepTotals ? [] : totalRows(out, columns);
  if (totals.length) {
    const skip = new Set(totals);
    notes.push(`${totals.length === 1 ? `La fila ${at[totals[0]]} es un total` : `Las filas ${totals.map((i) => at[i]).join(", ")} son totales`} de la misma hoja: no ${totals.length === 1 ? "se contó" : "se contaron"} en los cálculos.`);
    out = out.filter((_, i) => !skip.has(i));
    for (const i of [...totals].reverse()) at.splice(i, 1);
  }
  if (raw.cut) notes.push("La hoja es más grande de lo que se puede cargar: no se leyeron sus últimas filas.");
  return { name: raw.name, header: rows.length ? header + 1 : 0, columns, at, rows: out, notes, cut: raw.cut };
}

export const letters = (i: number): string => (i < 26 ? "" : letters(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

/** La clase de una columna, y sus valores ya interpretados. */
function column(rows: Value[][], c: number, nombre: string, raw: Raw, notes: string[]): Column {
  const texts: string[] = [];
  let [nums, dates, bools, all] = [0, 0, 0, 0];
  for (const r of rows) {
    const v = r[c];
    if (blank(v)) {
      r[c] = null;
      continue;
    }
    all++;
    if (typeof v === "number") nums++;
    else if (v instanceof Date) dates++;
    else if (typeof v === "boolean") bools++;
    else texts.push(v as string);
  }
  if (!all) return { nombre, kind: "vacia", raras: 0 };
  if (bools > all / 2) return { nombre, kind: "si_no", raras: all - bools };
  if (texts.length) {
    const sample = texts.length > 5000 ? texts.filter((_, i) => i % Math.ceil(texts.length / 5000) === 0) : texts;
    const dec = decimalOf(sample) ?? ",";
    const asNum = sample.filter((t) => parseNumber(t, dec) !== null).length / sample.length;
    // dd/mm salvo que los datos digan lo contrario: un «13» en segundo lugar solo puede ser el día.
    const parts = sample.map((t) => /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(t.trim())).filter(Boolean) as RegExpExecArray[];
    const us = parts.some((p) => Number(p[2]) > 12) && !parts.some((p) => Number(p[1]) > 12);
    const asDate = sample.filter((t) => parseDate(t, us) !== null).length / sample.length;
    if (dates > all / 2 || (asDate >= 0.8 && !nums)) {
      let bad = 0;
      for (const r of rows) {
        if (typeof r[c] !== "string") continue;
        const d = parseDate(r[c] as string, us);
        if (d) r[c] = d;
        else bad++;
      }
      if (us) notes.push(`En «${nombre}» las fechas vienen con el mes primero.`);
      return { nombre, kind: "fecha", raras: bad + nums };
    }
    if (nums > all / 2 || (asNum >= 0.8 && !dates)) {
      let bad = 0;
      let pct = false;
      for (const r of rows) {
        if (typeof r[c] !== "string") continue;
        const n = parseNumber(r[c] as string, dec);
        if (n === null) bad++;
        else {
          pct ||= (r[c] as string).trim().endsWith("%");
          r[c] = n;
        }
      }
      if (bad) notes.push(`«${nombre}» tiene ${bad} ${bad === 1 ? "celda que no es un número" : "celdas que no son números"}: no ${bad === 1 ? "entra" : "entran"} en sumas ni promedios.`);
      return { nombre, kind: "numero", raras: bad, ...(pct ? { pct: true } : {}) };
    }
    return { nombre, kind: "texto", raras: all - texts.length };
  }
  if (dates) return { nombre, kind: "fecha", raras: nums };
  return { nombre, kind: "numero", raras: 0, ...(raw.pct[c] ? { pct: true } : {}) };
}

/** Filas finales que suman las de arriba: lo dicen sus números, en cualquier idioma, o su primer texto. */
function totalRows(rows: Value[][], columns: Column[]): number[] {
  const nums = columns.flatMap((c, i) => (c.kind === "numero" ? [i] : []));
  if (rows.length < 3 || !nums.length) return [];
  const out: number[] = [];
  for (let i = rows.length - 1; i >= Math.max(1, rows.length - 4); i--) {
    const row = rows[i];
    const own = nums.filter((c) => typeof row[c] === "number");
    if (!own.length) break;
    const empty = row.filter((v) => v === null).length;
    const named = row.some((v) => typeof v === "string" && /^(gran(d)? )?(sub)?total(es)?\b/.test(fold(v)));
    const matches = own.filter((c) => {
      let sum = 0;
      for (let k = 0; k < i; k++) if (typeof rows[k][c] === "number") sum += rows[k][c] as number;
      return sum !== 0 && Math.abs(sum - (row[c] as number)) <= Math.max(0.011, Math.abs(sum) * 1e-6);
    }).length;
    if ((matches > 0 && matches >= own.length / 2 && (named || empty > 0)) || (named && empty > 0)) out.unshift(i);
    else break;
  }
  return out;
}
