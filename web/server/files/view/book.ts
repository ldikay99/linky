/**
 * Un libro de Excel leído fila por fila, sin tener la hoja entera en memoria. Lo usan la vista fiel (view/grid.ts) y las
 * consultas sobre todas las filas (query/): los mismos valores en los dos lados. Las fórmulas no se recalculan: vale el resultado
 * que guardó Excel.
 */
import { Rejected } from "../extract/types.ts";
import { decodeEntities } from "../extract/xml.ts";
import { all, each, flag, kid, numOf, parseXml, type El } from "./dom.ts";
import { BUILTIN } from "./numfmt.ts";
import { Pack } from "./pack.ts";

export type SheetRef = { name: string; path: string; hidden: boolean; chart: boolean };
/** n: número (o fecha), s: texto, b: lógico, e: error. `rich`: el XML de un texto con varios formatos. */
export type Cell = { c: number; s: number; t: "n" | "s" | "b" | "e"; v: number | string | boolean; rich?: string };
export type RowInfo = { r: number; ht?: number; hidden: boolean; s?: number };
export type Range = [r1: number, c1: number, r2: number, c2: number];

/** Hasta este tamaño la hoja se lee de una vez: lo que va al final (combinadas, condiciones) se sabe desde el comienzo. */
export const WHOLE = 12 * 1024 * 1024;
export const MAX_COL = 16_384;
const MAX_STRINGS = 96 * 1024 * 1024;

export const colOf = (ref: string): number => {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32;
    if (c < 65 || c > 90) break;
    n = n * 26 + c - 64;
  }
  return n - 1;
};
export const rangeOf = (ref: string): Range | null => {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/i.exec(ref.trim());
  return m ? [Number(m[2]) - 1, colOf(m[1]), Number(m[4] ?? m[2]) - 1, colOf(m[3] ?? m[1])] : null;
};
export const colName = (i: number): string => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

const attr = (s: string, name: string): string | undefined => {
  const i = s.indexOf(` ${name}="`);
  if (i < 0) return undefined;
  const from = i + name.length + 3;
  return s.slice(from, s.indexOf('"', from));
};
/** «_x000D_» y compañía: caracteres que Excel guarda con su código. */
const unescape_ = (s: string) => (s.includes("_x") ? s.replace(/_x([0-9A-F]{4})_/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))) : s).replace(/\r\n?/g, "\n");
const clean = (s: string) => unescape_(decodeEntities(s));

export class Book {
  readonly pack: Pack;
  readonly path: string;
  readonly sheets: SheetRef[];
  readonly d1904: boolean;
  readonly active: number;
  readonly styles: El | null;
  private readonly formats = new Map<number, string>();
  private readonly xfs: El[];
  private strings: string[] | null = null;
  private readonly rich = new Map<number, string>();
  /** Fórmulas sin resultado guardado: el archivo salió de un programa que no las calculó. */
  pending = 0;

  constructor(bytes: Uint8Array) {
    this.pack = new Pack(bytes);
    this.path = [...this.pack.rels("").values()].find((r) => r.type === "officeDocument")?.target ?? "xl/workbook.xml";
    const wb = this.pack.xml(this.path);
    if (!wb) throw new Rejected("damaged", "Sin libro");
    const rels = this.pack.rels(this.path);
    this.sheets = all(kid(wb, "sheets"), "sheet").flatMap((s) => {
      const r = rels.get(s.a["r:id"] ?? "");
      return r && !r.external && this.pack.has(r.target) ? [{ name: s.a.name ?? "Hoja", path: r.target, hidden: /hidden/i.test(s.a.state ?? ""), chart: r.type === "chartsheet" }] : [];
    });
    if (!this.sheets.length) throw new Rejected("damaged", "Sin hojas");
    this.d1904 = flag(kid(wb, "workbookPr")?.a.date1904, kid(wb, "workbookPr")?.a.date1904 !== undefined) ?? false;
    this.active = numOf(kid(wb, "bookViews", "workbookView")?.a.activeTab) ?? 0;
    const st = this.pack.related(this.path, "styles");
    this.styles = st ? this.pack.xml(st) : null;
    for (const f of all(kid(this.styles, "numFmts"), "numFmt")) this.formats.set(numOf(f.a.numFmtId) ?? -1, f.a.formatCode ?? "General");
    this.xfs = all(kid(this.styles, "cellXfs"), "xf");
  }

  xf(i: number): El | undefined {
    return this.xfs[i];
  }
  format(xf: number): string {
    const id = numOf(this.xfs[xf]?.a.numFmtId) ?? 0;
    return this.formats.get(id) ?? BUILTIN[id] ?? "General";
  }

  /** Los textos compartidos, que Excel guarda una sola vez y las celdas citan por número. */
  private shared(): string[] {
    if (this.strings) return this.strings;
    const out: string[] = [];
    this.strings = out;
    const part = this.pack.related(this.path, "sharedStrings");
    if (!part) return out;
    let rest = "";
    let size = 0;
    let p: string | null = null;
    this.pack.stream(part, (text) => {
      rest += text;
      if (p === null) {
        if (/<!ENTITY/i.test(rest.slice(0, 4096))) throw new Rejected("damaged", "define entidades XML");
        const root = /<(\w+:)?sst[\s>]/.exec(rest);
        if (!root) return;
        p = root[1] ?? "";
      }
      const [open, close, empty] = [`<${p}si`, `</${p}si>`, `<${p}si/>`];
      let at = 0;
      for (;;) {
        const s = rest.indexOf(open, at);
        if (s < 0) break;
        if (rest.startsWith(empty, s)) {
          out.push("");
          at = s + empty.length;
          continue;
        }
        const e = rest.indexOf(close, s);
        if (e < 0) {
          at = s;
          break;
        }
        const body = rest.slice(s, e);
        if (body.includes(`<${p}r>`) || body.includes(`<${p}r `)) this.rich.set(out.length, body);
        const t = textIn(body, p);
        size += t.length;
        if (size > MAX_STRINGS) throw new Rejected("heavy", "demasiado texto");
        out.push(t);
        at = e + close.length;
      }
      rest = rest.slice(at);
    });
    return out;
  }

  /**
   * Las filas en orden. `onHead` recibe lo que va antes de las celdas y, si la hoja cabe entera, también lo que va después;
   * `onRow` devuelve false para no seguir. Devuelve lo que va después de las celdas.
   */
  rows(sheet: SheetRef, onRow: (info: RowInfo, cells: Cell[]) => boolean | void, onHead?: (head: El, tail: El | null) => void): El | null {
    const strings = this.shared();
    const whole = this.pack.size(sheet.path) <= WHOLE;
    let p = "";
    let state: "head" | "rows" | "tail" = "head";
    let rest = "";
    let next = 0;
    let go = true;
    const shell = (xml: string) => {
      // Cabeza o cola sueltas: se cierra lo que quedó abierto para leerlas como un árbol.
      const ns = /<[^>]*\bworksheet\b[^>]*>/.exec(rootTag)?.[0] ?? "<worksheet>";
      return parseXml(`${ns}${xml}</${p}worksheet>`);
    };
    let rootTag = "";
    let tail = "";

    const feed = (text: string) => {
      rest += text;
      if (state === "head") {
        const m = /<(\w+:)?sheetData(\s[^>]*)?(\/?)>/.exec(rest);
        if (!m) return;
        if (/<!ENTITY/i.test(rest.slice(0, 4096))) throw new Rejected("damaged", "define entidades XML");
        p = m[1] ?? "";
        const open = /<(?:\w+:)?worksheet\b[^>]*>/.exec(rest);
        rootTag = open?.[0] ?? "";
        const head = rest.slice(open ? open.index + open[0].length : 0, m.index);
        let end: El | null = null;
        if (whole) {
          const close = rest.lastIndexOf(`</${p}sheetData>`);
          tail = m[3] ? rest.slice(m.index + m[0].length) : close < 0 ? "" : rest.slice(close + p.length + 12);
          end = shell(tail.replace(/<\/(\w+:)?worksheet>\s*$/, ""));
        }
        onHead?.(shell(head), end);
        rest = rest.slice(m.index + m[0].length);
        state = m[3] ? "tail" : "rows";
      }
      if (state === "rows") {
        const close = `</${p}row>`;
        let at = 0;
        const done = rest.lastIndexOf(`</${p}sheetData>`);
        while (go) {
          const s = rest.indexOf(`<${p}row`, at);
          if (s < 0 || (done >= 0 && done < s)) {
            if (done >= 0) {
              state = "tail";
              at = done + p.length + 12;
            }
            break;
          }
          const gt = rest.indexOf(">", s);
          if (gt < 0) {
            at = s;
            break;
          }
          const self = rest[gt - 1] === "/";
          const e = self ? gt : rest.indexOf(close, gt);
          if (e < 0) {
            at = s;
            break;
          }
          const a = rest.slice(s, self ? gt - 1 : gt);
          const r = (numOf(attr(a, "r")) ?? next + 1) - 1;
          next = r + 1;
          const ht = numOf(attr(a, "ht"));
          const hide = attr(a, "hidden");
          const sx = attr(a, "customFormat") ? numOf(attr(a, "s")) : undefined;
          if (onRow({ r, ...(ht !== undefined ? { ht } : {}), hidden: hide === "1" || hide === "true", ...(sx !== undefined ? { s: sx } : {}) }, self ? [] : this.cells(rest.slice(gt + 1, e), p, strings)) === false) go = false;
          at = self ? gt + 1 : e + close.length;
        }
        rest = rest.slice(at);
      }
      if (state === "tail" && !whole) {
        tail += rest;
        rest = "";
      }
    };

    if (whole) feed(this.pack.text(sheet.path) ?? "");
    else this.pack.stream(sheet.path, (t) => (feed(t), go));
    return go ? shell(tail.replace(/<\/(\w+:)?worksheet>\s*$/, "")) : null;
  }

  private cells(xml: string, p: string, strings: string[]): Cell[] {
    const out: Cell[] = [];
    const [open, close] = [`<${p}c`, `</${p}c>`];
    let at = 0;
    let next = 0;
    for (;;) {
      const s = xml.indexOf(open, at);
      if (s < 0) break;
      const after = xml.charCodeAt(s + open.length);
      if (after !== 32 && after !== 62 && after !== 47) {
        at = s + open.length;
        continue;
      }
      const gt = xml.indexOf(">", s);
      if (gt < 0) break;
      const self = xml[gt - 1] === "/";
      const a = xml.slice(s + open.length, self ? gt - 1 : gt);
      const ref = attr(a, "r");
      const c = ref ? colOf(ref) : next;
      next = c + 1;
      const style = numOf(attr(a, "s")) ?? 0;
      if (self) {
        if (style && c < MAX_COL) out.push({ c, s: style, t: "s", v: "" });
        at = gt + 1;
        continue;
      }
      const e = xml.indexOf(close, gt);
      if (e < 0) break;
      at = e + close.length;
      if (c < 0 || c >= MAX_COL) continue;
      const body = xml.slice(gt + 1, e);
      const type = attr(a, "t") ?? "n";
      const vAt = body.indexOf(`<${p}v`);
      let raw = "";
      if (vAt >= 0) {
        const from = body.indexOf(">", vAt) + 1;
        raw = body[from - 2] === "/" ? "" : body.slice(from, body.indexOf(`</${p}v>`, from));
      }
      if (type === "inlineStr") {
        const t = textIn(body, p);
        out.push({ c, s: style, t: "s", v: t, ...(body.includes(`<${p}r>`) ? { rich: body } : {}) });
      } else if (!raw) {
        if (body.includes(`<${p}f`)) this.pending++;
        if (style) out.push({ c, s: style, t: "s", v: "" });
      } else if (type === "s") {
        const i = Number(raw);
        const rich = this.rich.get(i);
        out.push({ c, s: style, t: "s", v: strings[i] ?? "", ...(rich ? { rich } : {}) });
      } else if (type === "str") out.push({ c, s: style, t: "s", v: clean(raw) });
      else if (type === "b") out.push({ c, s: style, t: "b", v: raw.trim() === "1" });
      else if (type === "e") out.push({ c, s: style, t: "e", v: raw });
      else if (type === "d") {
        // Fecha escrita como texto ISO: se lleva al número de serie de Excel.
        const ms = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(raw) ? raw : `${raw}Z`);
        out.push(Number.isFinite(ms) ? { c, s: style, t: "n", v: ms / 86_400_000 + (this.d1904 ? 24_107 : 25_569) } : { c, s: style, t: "s", v: raw });
      } else {
        const n = Number(raw);
        out.push(Number.isFinite(n) ? { c, s: style, t: "n", v: n } : { c, s: style, t: "s", v: clean(raw) });
      }
    }
    return out;
  }
}

/** El texto de un `<si>` o un `<is>`, sin las guías fonéticas. */
function textIn(body: string, p: string): string {
  let out = "";
  const src = body.includes(`<${p}rPh`) ? body.replace(new RegExp(`<${p}rPh[\\s\\S]*?</${p}rPh>`, "g"), "") : body;
  const [open, close] = [`<${p}t`, `</${p}t>`];
  for (let at = 0; ; ) {
    const s = src.indexOf(open, at);
    if (s < 0) break;
    const gt = src.indexOf(">", s);
    if (gt < 0) break;
    if (src[gt - 1] === "/") {
      at = gt + 1;
      continue;
    }
    const e = src.indexOf(close, gt);
    if (e < 0) break;
    out += src.slice(gt + 1, e);
    at = e + close.length;
  }
  return clean(out);
}

/** Las celdas combinadas de una hoja. */
export const mergesOf = (tail: El | null): Range[] => each(all(kid(tail, "mergeCells"), "mergeCell"), (m) => rangeOf(m.a.ref ?? ""));
