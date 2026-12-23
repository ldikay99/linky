/**
 * Cambios en un Excel que subió la persona: celdas, filas, columnas, fórmulas, hojas, formato y figuras. Al insertar o quitar se
 * corren las referencias de todo el libro (fórmulas, nombres, tablas, validaciones, formatos, anclas y gráficas), como hace Excel.
 * Corre en el hilo aislado (ver worker.ts).
 */
import { FormulaError, evaluate, parseFormula, type Grid, type Parsed, type Value } from "../formula.ts";
import { chartParts, describeChart, setChart } from "./charts.ts";
import type { Content } from "./content.ts";
import { EditError, type Package } from "./package.ts";
import { cellRef, colLetter, colNumber, short, xmlText, type Change, type Fragment } from "./common.ts";
import { box, boxes, copyFormula, inside, renameSheet, shiftFormula, shiftRef, shiftSpan, type Box, type Shift } from "./refs.ts";
import { XmlEditor, type Node } from "./xmlEdit.ts";

const WB = "xl/workbook.xml";
const MAX_ROW = 1_048_576;
type Sheet = { ref: string; name: string; part: string; rid: string; state?: string };
type Bad = (why: string) => never;

function sheetsOf(pkg: Package): Sheet[] {
  const rels = new Map(pkg.rels(WB).map((r) => [r.id, r]));
  return pkg
    .commit(WB)
    .root.all("sheet")
    .flatMap((n) => {
      const r = rels.get(n.attr("r:id") ?? "");
      return r && r.type === "worksheet" ? [{ name: n.attr("name") ?? "", part: r.part, rid: r.id, state: n.attr("state") }] : [];
    })
    .map((s, i) => ({ ref: `h${i + 1}`, ...s }));
}

// ---- leer celdas
type Cell = { node: Node; col: number; row: number; style: string | undefined; formula?: string; value: Value };
class Strings {
  private list: string[] | null = null;
  private pkg: Package;
  private added: string[] = [];
  constructor(pkg: Package) {
    this.pkg = pkg;
  }
  private part() {
    return this.pkg.rels(WB).find((r) => r.type === "sharedStrings")?.part;
  }
  get(i: number): string {
    if (!this.list) {
      const p = this.part();
      const e = p ? this.pkg.commit(p) : null;
      this.list = e ? e.root.all("si").map((si) => si.all("t", "rPh").map((t) => e.text(t)).join("")) : [];
    }
    return this.list[i] ?? "";
  }
  reset() {
    this.flush();
    this.list = null;
  }
  /** La celda de un texto: compartido si el libro ya usa textos compartidos; si no, dentro de la celda. */
  cell(text: string): { attrs: string; inner: string } {
    if (!this.part()) return { attrs: ' t="inlineStr"', inner: `<is><t xml:space="preserve">${xmlText(text)}</t></is>` };
    this.get(0);
    let i = this.list!.indexOf(text);
    if (i < 0) {
      i = this.list!.push(text) - 1;
      this.added.push(`<si><t xml:space="preserve">${xmlText(text)}</t></si>`);
    }
    return { attrs: ' t="s"', inner: `<v>${i}</v>` };
  }
  flush() {
    const p = this.part();
    if (!p || !this.added.length) return;
    const e = this.pkg.commit(p);
    const sst = e.find("sst")!;
    e.append(sst, this.added.join(""));
    const n = (k: string) => Number(sst.attr(k) ?? 0);
    if (sst.attr("uniqueCount")) e.setAttrs(sst, { uniqueCount: String(this.list!.length), ...(sst.attr("count") ? { count: String(Math.max(n("count") + this.added.length, this.list!.length)) } : {}) });
    this.pkg.commit(p);
    this.added = [];
  }
}

class Book {
  readonly pkg: Package;
  readonly strings: Strings;
  /** Celdas cambiadas: las fórmulas que dependen de ellas se vuelven a calcular al final. */
  readonly dirty: Array<Box & { sheet: string }> = [];
  private cache = new Map<string, { src: string; rows: Map<number, Map<number, Cell>> }>();
  /** El cambio lo armó Linky, no llegó escrito de fuera. */
  readonly own: boolean;
  constructor(pkg: Package, own = false) {
    this.pkg = pkg;
    this.own = own;
    this.strings = new Strings(pkg);
  }
  sheets() {
    return sheetsOf(this.pkg);
  }
  /** Las celdas con algo de una hoja, por fila y columna. */
  cells(part: string): Map<number, Map<number, Cell>> {
    const e = this.pkg.commit(part);
    const hit = this.cache.get(part);
    if (hit?.src === e.src) return hit.rows;
    const rows = new Map<number, Map<number, Cell>>();
    const shared = new Map<string, { f: string; col: number; row: number }>();
    let r = 0;
    for (const row of e.find("sheetData")?.kids("row") ?? []) {
      r = Number(row.attr("r") ?? r + 1);
      const line = new Map<number, Cell>();
      let c = 0;
      for (const node of row.kids("c")) {
        const at = cellRef(node.attr("r") ?? "");
        c = at?.col ?? c + 1;
        const t = node.attr("t");
        const v = node.child("v");
        const raw = v ? e.text(v) : undefined;
        const f = node.child("f");
        let formula = f ? e.text(f) : undefined;
        if (f?.attr("t") === "shared") {
          const si = f.attr("si") ?? "";
          if (formula) shared.set(si, { f: formula, col: c, row: r });
          else {
            const m = shared.get(si);
            formula = m && copyFormula(m.f, r - m.row, c - m.col);
          }
        }
        const value: Value = t === "s" ? (raw === undefined ? null : this.strings.get(Number(raw))) : t === "inlineStr" ? node.all("t", "rPh").map((x) => e.text(x)).join("") : raw === undefined ? null : t === "b" ? raw === "1" : t === "str" || t === "e" || t === "d" ? raw : Number(raw);
        line.set(c, { node, col: c, row: r, style: node.attr("s"), ...(formula ? { formula } : {}), value });
      }
      rows.set(r, line);
    }
    this.cache.set(part, { src: e.src, rows });
    return rows;
  }
  get(part: string, col: number, row: number) {
    return this.cells(part).get(row)?.get(col);
  }
  /** Última fila y columna con contenido. */
  used(part: string): { rows: number; cols: number } {
    let [rows, cols] = [0, 0];
    for (const [r, line] of this.cells(part)) for (const [c, x] of line) if (x.value !== null || x.formula) (rows = Math.max(rows, r)), (cols = Math.max(cols, c));
    return { rows, cols };
  }
  /** La fila del encabezado: la primera con la mayoría de sus celdas en texto. */
  header(part: string): number {
    const { cols } = this.used(part);
    for (const [r, line] of [...this.cells(part)].sort((a, b) => a[0] - b[0])) {
      const text = [...line.values()].filter((x) => typeof x.value === "string" && x.value).length;
      if (text >= Math.max(1, Math.ceil(cols * 0.6))) return r;
      if (r > 30) break;
    }
    return 1;
  }
}

// ---- estilos
/** Copia un estilo de celda con algo cambiado (letra, relleno, formato del número) sin tocar los que ya hay. */
class StyleBook {
  private pkg: Package;
  private made = new Map<string, string>();
  private own: string | undefined;
  constructor(pkg: Package) {
    this.pkg = pkg;
    this.own = pkg.rels(WB).find((r) => r.type === "styles")?.part;
  }
  private part() {
    return this.own;
  }
  private e(): XmlEditor {
    const p = this.part();
    if (!p) throw new EditError("el libro no tiene estilos");
    return this.pkg.commit(p);
  }
  isDate(style: string | undefined): boolean {
    if (!this.part()) return false;
    const e = this.e();
    const xf = e.find("cellXfs")?.kids("xf")[Number(style ?? 0)];
    const id = Number(xf?.attr("numFmtId") ?? 0);
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return true;
    const code = e.root.all("numFmt").find((n) => Number(n.attr("numFmtId")) === id)?.attr("formatCode");
    return Boolean(code && /[dy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")));
  }
  /** La clase de número que muestra un estilo: porcentaje, moneda o fecha. */
  kind(style: string | undefined): "fecha" | "porcentaje" | "moneda" | null {
    const key = style ?? "0";
    if (!this.kinds.has(key)) this.kinds.set(key, this.kindOf(style));
    return this.kinds.get(key)!;
  }
  private kinds = new Map<string, "fecha" | "porcentaje" | "moneda" | null>();
  private kindOf(style: string | undefined): "fecha" | "porcentaje" | "moneda" | null {
    if (!this.part()) return null;
    if (this.isDate(style)) return "fecha";
    const e = this.e();
    const id = Number(e.find("cellXfs")?.kids("xf")[Number(style ?? 0)]?.attr("numFmtId") ?? 0);
    if (id === 9 || id === 10) return "porcentaje";
    if ((id >= 5 && id <= 8) || id === 42 || id === 44) return "moneda";
    const code = e.root.all("numFmt").find((n) => Number(n.attr("numFmtId")) === id)?.attr("formatCode") ?? "";
    return /%/.test(code) ? "porcentaje" : /[$€£]/.test(code) ? "moneda" : null;
  }
  private looks = new Map<string, string>();
  private themeColors: string[] | null = null;
  /** Un color del libro como RRGGBB: escrito, del tema (con su tinte) o de la lista vieja de Excel. */
  private color(n: Node | undefined): string {
    if (!n) return "";
    const rgb = n.attr("rgb");
    if (rgb) return rgb.slice(-6).toUpperCase();
    const indexed = Number(n.attr("indexed") ?? NaN);
    if (Number.isInteger(indexed)) return INDEXED[indexed >= 8 ? indexed - 8 : indexed] ?? "";
    const theme = Number(n.attr("theme") ?? NaN);
    if (!Number.isInteger(theme)) return "";
    if (!this.themeColors) {
      const p = this.pkg.rels(WB).find((r) => r.type === "theme")?.part;
      const e = p ? this.pkg.commit(p) : null;
      const of = (k: string) => {
        const c = e?.root.all(`a:${k}`)[0]?.children[0];
        return (c?.attr("lastClr") ?? c?.attr("val") ?? "").toUpperCase();
      };
      this.themeColors = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map(of);
    }
    const base = this.themeColors[theme] ?? "";
    const tint = Number(n.attr("tint") ?? 0);
    if (!/^[0-9A-F]{6}$/.test(base) || !tint) return base;
    return [0, 2, 4].map((i) => parseInt(base.slice(i, i + 2), 16)).map((x) => Math.round(tint < 0 ? x * (1 + tint) : x + (255 - x) * tint).toString(16).padStart(2, "0")).join("").toUpperCase();
  }
  private fillOf(fill: Node | undefined, dxf = false): string {
    const p = fill?.child("patternFill");
    if (!p || (!dxf && p.attr("patternType") !== "solid") || p.attr("patternType") === "none") return "";
    return dxf ? this.color(p.child("bgColor")) || this.color(p.child("fgColor")) : this.color(p.child("fgColor"));
  }
  /** Cómo se ve una celda con ese estilo: el color de fondo (RRGGBB) y «*» si va en negrita. Vacío: sin fondo ni negrita. */
  look(style: string | undefined): string {
    if (!this.part()) return "";
    const key = style ?? "0";
    const hit = this.looks.get(key);
    if (hit !== undefined) return hit;
    const e = this.e();
    const xf = e.find("cellXfs")?.kids("xf")[Number(key)];
    const fill = this.fillOf(e.find("fills")?.children[Number(xf?.attr("fillId") ?? 0)]);
    const b = e.find("fonts")?.children[Number(xf?.attr("fontId") ?? 0)]?.child("b");
    const out = `${fill === "FFFFFF" ? "" : fill}${b && b.attr("val") !== "0" ? "*" : ""}`;
    this.looks.set(key, out);
    return out;
  }
  /** El fondo que pone un formato condicional. */
  dxf(id: number): string {
    return this.part() ? this.fillOf(this.e().find("dxfs")?.children[id]?.child("fill"), true) : "";
  }
  private push(list: "fonts" | "fills", xml: string): number {
    const e = this.e();
    const box = e.find(list)!;
    const n = box.children.length;
    e.append(box, xml);
    e.setAttrs(box, { count: String(n + 1) });
    this.pkg.commit(this.part()!);
    return n;
  }
  with(style: string | undefined, o: { font?: Record<string, string | null>; fill?: string | null; code?: string; align?: string; wrap?: boolean }): string {
    const key = JSON.stringify([style ?? "0", o]);
    const hit = this.made.get(key);
    if (hit) return hit;
    let e = this.e();
    const xf = e.find("cellXfs")!.kids("xf")[Number(style ?? 0)];
    const attrs: Record<string, string> = {};
    if (o.font) {
      const own = e.find("fonts")!.children[Number(xf?.attr("fontId") ?? 0)];
      const have = own ? own.children.map((c) => ({ name: c.name, xml: e.outer(c) })) : [];
      for (const [k, v] of Object.entries(o.font)) {
        const i = have.findIndex((h) => h.name === k);
        if (i >= 0) have.splice(i, 1);
        if (v) have.push({ name: k, xml: v });
      }
      const order = ["b", "i", "strike", "condense", "extend", "outline", "shadow", "u", "vertAlign", "sz", "color", "name", "family", "charset", "scheme"];
      have.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
      Object.assign(attrs, { fontId: String(this.push("fonts", `<font>${have.map((h) => h.xml).join("")}</font>`)), applyFont: "1" });
    }
    if (o.fill !== undefined) Object.assign(attrs, { fillId: String(o.fill ? this.push("fills", `<fill><patternFill patternType="solid"><fgColor rgb="FF${o.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0), applyFill: "1" });
    if (o.code) Object.assign(attrs, { numFmtId: String(this.format(o.code)), applyNumberFormat: "1" });
    if (o.align || o.wrap) attrs.applyAlignment = "1";
    e = this.e();
    const box = e.find("cellXfs")!;
    const now = box.kids("xf")[Number(style ?? 0)];
    const n = box.kids("xf").length;
    const scratch = new XmlEditor(now ? e.outer(now) : '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>');
    const root = scratch.root.children[0];
    const old = root.child("alignment");
    let inner = scratch.inner(root);
    if (o.align || o.wrap) {
      const a = new XmlEditor(old ? scratch.outer(old) : "<alignment/>");
      a.setAttrs(a.root.children[0], { ...(o.align ? { horizontal: o.align } : {}), ...(o.wrap ? { wrapText: "1" } : {}) });
      inner = a.save() + (old ? inner.replace(scratch.outer(old), "") : inner);
    }
    const tag = new XmlEditor(`<xf${root.attrs}/>`);
    tag.setAttrs(tag.root.children[0], attrs);
    const open = tag.save();
    e.append(box, inner ? `${open.replace(/\/>$/, ">")}${inner}</xf>` : open);
    e.setAttrs(box, { count: String(n + 1) });
    this.pkg.commit(this.part()!);
    this.made.set(key, String(n));
    return String(n);
  }
  private format(code: string): number {
    const BUILT: Record<string, number> = { General: 0, "0": 1, "0.00": 2, "#,##0": 3, "#,##0.00": 4, "0%": 9, "0.00%": 10, "@": 49 };
    if (code in BUILT) return BUILT[code];
    const e = this.e();
    const all = e.root.all("numFmt");
    const same = all.find((n) => n.attr("formatCode") === code);
    if (same) return Number(same.attr("numFmtId"));
    const id = Math.max(163, ...all.map((n) => Number(n.attr("numFmtId") ?? 0))) + 1;
    const xml = `<numFmt numFmtId="${id}" formatCode="${xmlText(code)}"/>`;
    const box = e.find("numFmts");
    if (box) (e.append(box, xml), e.setAttrs(box, { count: String(box.children.length + 1) }));
    else e.prepend(e.find("styleSheet")!, `<numFmts count="1">${xml}</numFmts>`);
    this.pkg.commit(this.part()!);
    return id;
  }
}

const INDEXED = ["000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080"];

/** El día de una fecha ISO como lo guarda Excel. */
function serial(iso: string): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso.trim());
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(t);
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) && Number(m[1]) >= 1900 ? t / 86_400_000 + 25_569 : null;
}

const show = (v: Value) => (v === null || v === "" ? "nada" : typeof v === "number" ? String(Number(v.toPrecision(12))) : typeof v === "boolean" ? (v ? "verdadero" : "falso") : short(v, 40));

/** `own`: el cambio lo armó Linky con lo que leyó del mismo libro (el puente): solo ahí valen las fórmulas copiadas y el formato exacto. */
export function editExcel(pkg: Package, changes: Change[], fragments: Array<Fragment | null>, own = false): { done: string[]; pending: number } {
  const book = new Book(pkg, own);
  const styles = new StyleBook(pkg);
  const done: string[] = [];
  const first = book.sheets();

  const find = (raw: string | undefined, bad: Bad): { sheet: Sheet; range?: string; figure?: string } => {
    const now = book.sheets();
    const text = (raw ?? "").trim();
    const m = /^(?:'([^']+)'|([^!]+?))!\s*(.+)$/.exec(text);
    const key = (m ? (m[1] ?? m[2]) : text).trim();
    const fig = /^(h\d+)\.([gi]\d+)$/i.exec(key);
    const ref = fig ? fig[1] : key;
    // «h2» sigue siendo la misma hoja aunque se haya agregado o movido otra.
    const old = /^h\d+$/i.test(ref) ? first.find((s) => s.ref === ref.toLowerCase()) : undefined;
    const sheet = now.find((s) => s.name.toLowerCase() === ref.toLowerCase()) ?? now.find((s) => old && s.rid === old.rid) ?? now.find((s) => s.ref === ref.toLowerCase());
    if (sheet) return { sheet, ...(m ? { range: m[3] } : {}), ...(fig ? { figure: fig[2].toLowerCase() } : {}) };
    const visible = now.find((s) => !s.state) ?? now[0];
    if (!text || text.toLowerCase() === "doc") return { sheet: visible };
    if (/^\$?[A-Za-z]{1,3}\$?\d+(:\$?[A-Za-z]{1,3}\$?\d+)?$|^[A-Za-z]{1,3}:[A-Za-z]{1,3}$|^\d+:\d+$/.test(text)) return { sheet: visible, range: text };
    return bad(`no existe «${raw}». Este libro tiene: ${now.map((s) => `${s.ref} «${s.name}»`).join(", ")}`);
  };

  changes.forEach((c, at) => {
    const bad: Bad = (why) => {
      throw new EditError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    const v = c.valores ?? {};
    const t = find(c.accion === "agregar" && !c.en ? c.a : c.en, bad);
    const { sheet } = t;
    switch (c.accion) {
      case "celdas": {
        const values = Object.entries((v.celdas as Record<string, unknown>) ?? v);
        if (!values.length) bad('falta «valores» con cada celda y su valor, por ejemplo {"B3": 25}');
        const cells = values.map(([raw, value]) => ({ ...(cellRef(raw) ?? bad(`«${raw}» no es una celda, por ejemplo B3`)), value }));
        for (const { value, ...ref } of cells) {
          const old = book.get(sheet.part, ref.col, ref.row);
          const before = old?.formula ? `=${old.formula}` : show(old?.value ?? null);
          const copied = own && value && typeof value === "object" ? (value as { copiada?: string }).copiada : undefined;
          if (value && typeof value === "object" && copied === undefined) bad("cada celda lleva un número, un texto, una fecha o una fórmula");
          const after = copied ?? (typeof value === "string" && value.startsWith("=") ? value : show((value ?? null) as Value));
          done.push(`${sheet.name}, ${colLetter(ref.col)}${ref.row}: ${before === after ? "sigue igual" : `de ${short(before, 40)} a ${short(after, 40)}`}`);
        }
        setCells(book, styles, sheet, cells, bad, v.heredar !== false);
        break;
      }
      case "reemplazar": {
        if (!c.buscar) bad("falta «buscar»");
        const n = replaceText(book, styles, c.en ? [sheet] : book.sheets(), c.buscar!, c.reemplazo ?? "", bad);
        if (!n) bad(`no aparece «${short(c.buscar!, 60)}»`);
        done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${n} ${n === 1 ? "celda" : "celdas"})`);
        break;
      }
      case "agregar":
        done.push(add(book, styles, sheet, c, fragments[at], bad));
        break;
      case "quitar":
        done.push(...remove(book, sheet, t.figure, v, bad));
        break;
      case "copiar":
        done.push(copySheet(book, sheet, v, bad));
        break;
      case "mover": {
        const to = find(c.a, bad).sheet;
        if (to.rid === sheet.rid) bad("ya está ahí");
        moveSheet(pkg, sheet, to, c.antes ?? false);
        done.push(`Hoja «${sheet.name}»: se movió ${c.antes ? "antes" : "después"} de «${to.name}»`);
        break;
      }
      case "ordenar":
        done.push(sort(book, sheet, v, bad));
        break;
      case "poner":
        done.push(...put(book, styles, sheet, t, v, fragments[at], bad));
        break;
      case "vestir":
        done.push(dress(book, styles, sheet, v, bad));
        break;
      default:
        bad("esa acción no sirve en un Excel");
    }
  });
  book.strings.flush();
  const pending = recalc(book);
  finish(pkg);
  return { done, pending };
}

// ---- celdas
function cellXml(book: Book, styles: StyleBook, col: number, row: number, value: unknown, style: string | undefined, bad: Bad): string {
  const open = (s: string | undefined, more = "") => `<c r="${colLetter(col)}${row}"${s ? ` s="${s}"` : ""}${more}`;
  if (value === null || value === undefined || value === "") return style ? `${open(style)}/>` : "";
  if (typeof value === "number" && Number.isFinite(value)) return `${open(style)}><v>${value}</v></c>`;
  if (typeof value === "boolean") return `${open(style, ' t="b"')}><v>${value ? 1 : 0}</v></c>`;
  // Una fórmula que ya estaba en el libro, copiada a otra fila: se escribe igual aunque use funciones que Linky no calcula.
  if (book.own && typeof value === "object" && typeof (value as { copiada?: unknown }).copiada === "string") return `${open(style)}><f>${xmlText((value as { copiada: string }).copiada.replace(/^=/, ""))}</f></c>`;
  if (typeof value !== "string") return bad("cada celda lleva un número, un texto, una fecha o una fórmula");
  if (value.startsWith("=")) {
    try {
      parseFormula(value); // solo funciones, celdas y cuentas permitidas; se escribe como la pidieron, con sus `$` y sin paréntesis de más
      const text = value.trim().replace(/^=/, "").split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((x, i) => (i % 2 ? x : x.replace(/[A-Za-z_][\w.]*(?=\()/g, (n) => n.toUpperCase()))).join("");
      return `${open(style)}><f>${xmlText(text)}</f></c>`;
    } catch (e) {
      if (e instanceof FormulaError) return bad(`la fórmula ${short(value, 60)}: ${e.message}`);
      throw e;
    }
  }
  const day = serial(value);
  if (day !== null) return `${open(styles.isDate(style) ? style : styles.with(style, { code: "dd/mm/yyyy" }))}><v>${day}</v></c>`;
  const s = book.strings.cell(value);
  return `${open(style, s.attrs)}>${s.inner}</c>`;
}

/**
 * El formato de unas celdas, sin tocar lo que dicen: el de otra celda (`de`) y, encima, fondo, negrita o color de letra. Todo se toma
 * de como estaba la hoja antes de empezar, para que una celda ya vestida no contagie a otra.
 */
type Dress = { de?: string; fondo?: string | null; negrita?: boolean; letra?: string };
const styleOf = (styles: StyleBook, base: string | undefined, d: Dress): string | undefined => {
  const o: Parameters<StyleBook["with"]>[1] = {};
  const font: Record<string, string | null> = {};
  if (d.negrita !== undefined) font.b = d.negrita ? "<b/>" : null;
  if (d.letra) font.color = `<color rgb="FF${d.letra}"/>`;
  if (Object.keys(font).length) o.font = font;
  if (d.fondo !== undefined) o.fill = d.fondo;
  return Object.keys(o).length ? styles.with(base, o) : base;
};
function dress(book: Book, styles: StyleBook, sheet: Sheet, v: Record<string, unknown>, bad: Bad): string {
  if (!book.own) bad("esa acción no sirve en un Excel, usa «formato»");
  const cells = Object.entries((v.celdas ?? {}) as Record<string, Dress>);
  const at = (raw: string) => cellRef(raw) ?? bad(`«${raw}» no es una celda, por ejemplo B3`);
  const want = cells.map(([raw, d]) => {
    const to = at(raw);
    const from = d.de ? at(d.de) : to;
    return { to, style: styleOf(styles, book.get(sheet.part, from.col, from.row)?.style, d) };
  });
  const missing: typeof want = [];
  const e = book.pkg.commit(sheet.part);
  const rows = book.cells(sheet.part);
  for (const w of want) {
    const x = rows.get(w.to.row)?.get(w.to.col);
    if (x) e.setAttrs(x.node, { s: w.style ?? null });
    else if (w.style) missing.push(w);
  }
  book.pkg.commit(sheet.part);
  newCells(book.pkg, sheet, missing.map((w) => ({ ...w.to, xml: `<c r="${colLetter(w.to.col)}${w.to.row}" s="${w.style!}"/>` })));
  return `${sheet.name}: formato de ${cells.length} ${cells.length === 1 ? "celda" : "celdas"}`;
}

/** Escribe una celda en su lugar de la fila, con el formato que tenía (o el de la de arriba si estaba vacía). */
function setCell(book: Book, styles: StyleBook, sheet: Sheet, col: number, row: number, value: unknown, bad: Bad) {
  setCells(book, styles, sheet, [{ col, row, value }], bad);
}

/** Varias celdas de una vez: el libro se vuelve a leer una sola vez, no una por celda. */
function setCells(book: Book, styles: StyleBook, sheet: Sheet, list: Array<{ col: number; row: number; value: unknown }>, bad: Bad, inherit = true) {
  const kind = (x: { col: number; row: number }) => book.get(sheet.part, x.col, x.row)?.node.child("f")?.attr("t");
  for (const x of list) if (kind(x) === "array") bad(`${colLetter(x.col)}${x.row} es parte de una fórmula de matriz: cámbiala en Excel`);
  if (list.some((x) => kind(x) === "shared")) plainFormulas(book, sheet);
  const rows = book.cells(sheet.part);
  const header = inherit ? book.header(sheet.part) : 0;
  // Una celda sin formato toma el de la de arriba solo si las dos filas se ven igual: debajo de un encabezado gris no queda gris.
  const alike = (row: number) => {
    const a = rows.get(row), b = rows.get(row - 1);
    if (!a || !b) return true;
    const both = [...a.values()].filter((x) => x.value !== null && b.get(x.col)?.value != null);
    return !both.length || both.some((x) => styles.look(x.style) === styles.look(b.get(x.col)!.style));
  };
  const same = new Map<number, boolean>();
  const given = new Map<string, string | undefined>();
  const last = new Map(list.map((x) => [`${x.row}:${x.col}`, x]));
  const made: Array<{ col: number; row: number; xml: string; node?: Node }> = [];
  for (const { col, row, value } of [...last.values()].sort((a, b) => a.row - b.row || a.col - b.col)) {
    const cell = rows.get(row)?.get(col);
    let style = cell?.style;
    if (!cell && inherit && row - 1 !== header) {
      if (!same.has(row)) same.set(row, alike(row));
      const near = rows.get(row - 1)?.get(col);
      if (same.get(row)) style = given.has(`${row - 1}:${col}`) ? given.get(`${row - 1}:${col}`) : near && near.value !== null ? near.style : undefined;
    }
    if (value !== null && value !== undefined && value !== "") given.set(`${row}:${col}`, style);
    made.push({ col, row, xml: cellXml(book, styles, col, row, value, style, bad), node: cell?.node });
    book.dirty.push({ sheet: sheet.name, c0: col, c1: col, r0: row, r1: row });
  }
  const e = book.pkg.commit(sheet.part);
  for (const m of made) if (m.node) m.xml ? e.replace(m.node, m.xml) : e.remove(m.node);
  book.pkg.commit(sheet.part);
  newCells(book.pkg, sheet, made.filter((m) => !m.node && m.xml), bad);
}

/** Celdas que no existían, cada una en su lugar de la fila, y las filas que falten. */
function newCells(pkg: Package, sheet: Sheet, list: Array<{ col: number; row: number; xml: string }>, bad?: Bad) {
  if (!list.length) return;
  const e = pkg.commit(sheet.part);
  const data = e.find("sheetData") ?? bad?.("la hoja no tiene celdas");
  if (!data) return;
  const lines = new Map(data.kids("row").map((r) => [Number(r.attr("r")), r]));
  const byRow = new Map<number, typeof list>();
  for (const x of [...list].sort((a, b) => a.row - b.row || a.col - b.col)) byRow.set(x.row, [...(byRow.get(x.row) ?? []), x]);
  // Lo que va en el mismo hueco se escribe junto, en orden.
  const before = new Map<Node, string>(), tail = new Map<Node, string>();
  const put = (m: Map<Node, string>, n: Node, xml: string) => m.set(n, (m.get(n) ?? "") + xml);
  for (const [row, cells] of byRow) {
    const line = lines.get(row);
    if (!line) {
      const next = data.kids("row").find((r) => Number(r.attr("r")) > row);
      const made = `<row r="${row}">${cells.map((x) => x.xml).join("")}</row>`;
      if (next) put(before, next, made);
      else put(tail, data, made);
      continue;
    }
    const kids = line.kids("c").map((n) => ({ n, col: cellRef(n.attr("r") ?? "")?.col ?? 0 }));
    for (const x of cells) {
      const next = kids.find((k) => k.col > x.col)?.n;
      if (next) put(before, next, x.xml);
      else put(tail, line, x.xml);
    }
    if (line.attr("spans")) e.setAttrs(line, { spans: null });
  }
  for (const [n, xml] of before) e.before(n, xml);
  for (const [n, xml] of tail) e.append(n, xml);
  pkg.commit(sheet.part);
}

/** Las fórmulas compartidas escritas en cada celda: hace falta antes de mover celdas de sitio. */
function plainFormulas(book: Book, sheet: Sheet) {
  const cells = book.cells(sheet.part);
  const e = book.pkg.commit(sheet.part);
  for (const line of cells.values())
    for (const x of line.values()) {
      const f = x.node.child("f");
      if (f?.attr("t") === "shared" && x.formula) e.replace(f, `<f>${xmlText(x.formula)}</f>`);
    }
  book.pkg.commit(sheet.part);
}

function replaceText(book: Book, styles: StyleBook, sheets: Sheet[], from: string, to: string, bad: Bad): number {
  const re = (flags: string) => new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  for (const flags of ["g", "gi"]) {
    let n = 0;
    for (const s of sheets)
      for (const [row, line] of [...book.cells(s.part)])
        for (const [col, x] of [...line])
          if (!x.formula && x.value !== null && typeof x.value !== "boolean" && re(flags.replace("g", "")).test(String(x.value))) {
            const next = String(x.value).replace(re(flags), () => to);
            setCell(book, styles, s, col, row, typeof x.value === "number" && next.trim() && Number.isFinite(Number(next)) ? Number(next) : next, bad);
            n++;
            if (n > 5_000) bad("aparece en más de 5.000 celdas");
          }
    if (n) return n;
  }
  return 0;
}

// ---- correr todo el libro
const attrRefs = (value: string, s: Shift, grow: boolean) =>
  value
    .split(/\s+/)
    .flatMap((r) => shiftRef(r, s, grow) ?? [])
    .join(" ");

/** Abre o cierra espacio en una hoja y corre todo lo que apunta a ella. */
function shift(book: Book, sheet: Sheet, axis: "row" | "col", at: number, n: number, bad: Bad, crecer?: number) {
  const { pkg } = book;
  const s: Shift = { sheet: sheet.name, axis, at, n, ...(crecer ? { crecer } : {}) };
  const sheets = book.sheets();
  for (const other of sheets) if ([...book.cells(other.part).values()].some((l) => [...l.values()].some((x) => x.node.child("f")?.attr("t") === "shared"))) plainFormulas(book, other);
  if (axis === "row" && n > 0 && book.used(sheet.part).rows + n > MAX_ROW) bad("la hoja no tiene más filas");

  for (const other of sheets) {
    const own = other.rid === sheet.rid;
    const e = pkg.commit(other.part);
    for (const f of e.root.all("f")) {
      const old = e.text(f);
      const next = old && shiftFormula(old, other.name, s);
      const ref = own ? f.attr("ref") : undefined;
      if (ref) e.setAttrs(f, { ref: shiftRef(ref, s) ?? ref });
      if (next !== old) e.setInner(f, xmlText(next));
    }
    for (const tag of ["formula", "formula1", "formula2", "xm:f"]) for (const f of e.root.all(tag)) {
      const old = e.text(f);
      const next = shiftFormula(old, other.name, s);
      if (next !== old) e.setInner(f, xmlText(next));
    }
    if (own) {
      moveCells(e, s);
      const attr = (tag: string, name: string, grow: boolean) => {
        for (const x of e.root.all(tag)) {
          const old = x.attr(name);
          if (!old) continue;
          const next = attrRefs(old, s, grow);
          if (next) e.setAttrs(x, { [name]: next });
          else e.remove(x);
        }
      };
      attr("mergeCell", "ref", false);
      attr("conditionalFormatting", "sqref", true);
      attr("dataValidation", "sqref", true);
      attr("hyperlink", "ref", false);
      attr("autoFilter", "ref", true);
      attr("dimension", "ref", true);
      attr("ignoredError", "sqref", true);
      for (const x of e.root.all("xm:sqref")) e.setInner(x, attrRefs(e.text(x), s, true));
      const merges = e.find("mergeCells");
      if (merges && !merges.kids("mergeCell").some((m) => attrRefs(m.attr("ref") ?? "", s, false))) e.remove(merges);
      if (axis === "col") moveColumns(e, s);
      for (const b of e.root.all(axis === "row" ? "rowBreaks" : "colBreaks").flatMap((x) => x.kids("brk"))) {
        const r = shiftSpan(Number(b.attr("id")), Number(b.attr("id")), s);
        if (r) e.setAttrs(b, { id: String(r[0]) });
        else e.remove(b);
      }
    }
    pkg.commit(other.part);
    if (own) for (const r of pkg.rels(other.part)) {
      if (r.type === "drawing") moveAnchors(pkg.commit(r.part), s);
      else if (r.type === "table") moveTable(pkg.commit(r.part), s, book, sheet, bad);
      else if (r.type === "comments") for (const x of pkg.commit(r.part).root.all("comment")) {
        const next = shiftRef(x.attr("ref") ?? "", s);
        if (next) pkg.xml(r.part).setAttrs(x, { ref: next });
        else pkg.xml(r.part).remove(x);
      }
      else if (r.type === "vmlDrawing") moveNotes(pkg.commit(r.part), s);
      if (!r.external) pkg.commit(r.part);
    }
  }
  const wb = pkg.commit(WB);
  for (const d of wb.root.all("definedName")) {
    const own = sheets[Number(d.attr("localSheetId") ?? -1)]?.name ?? "";
    const old = wb.text(d);
    const next = shiftFormula(old, own, s);
    if (next !== old) wb.setInner(d, xmlText(next));
  }
  pkg.commit(WB);
  for (const part of pkg.names().filter((x) => /^xl\/(charts\/chart|pivotCache\/pivotCacheDefinition)[^/]*\.xml$/.test(x))) {
    const e = pkg.commit(part);
    for (const f of e.root.all("c:f")) {
      const old = e.text(f);
      const next = shiftFormula(old, "", s);
      if (next !== old) e.setInner(f, xmlText(next));
    }
    for (const w of e.root.all("worksheetSource")) if (w.attr("ref") && w.attr("sheet")?.toLowerCase() === sheet.name.toLowerCase()) e.setAttrs(w, { ref: shiftRef(w.attr("ref")!, s, true) ?? w.attr("ref")! });
    pkg.commit(part);
  }
  for (const d of book.dirty) if (d.sheet === sheet.name) {
    const [lo, hi] = axis === "row" ? (["r0", "r1"] as const) : (["c0", "c1"] as const);
    if (d[lo] === null) continue;
    const r = shiftSpan(d[lo]!, d[hi]!, s);
    if (r) [d[lo], d[hi]] = r;
  }
  book.dirty.push(axis === "row" ? { sheet: sheet.name, c0: null, c1: null, r0: at, r1: at + Math.max(0, n - 1) } : { sheet: sheet.name, r0: null, r1: null, c0: at, c1: at + Math.max(0, n - 1) });
}

function moveCells(e: XmlEditor, s: Shift) {
  let r = 0;
  for (const row of e.find("sheetData")?.kids("row") ?? []) {
    r = Number(row.attr("r") ?? r + 1);
    const to = s.axis === "row" ? shiftSpan(r, r, s)?.[0] : r;
    if (to === undefined) {
      e.remove(row);
      continue;
    }
    if (s.axis === "row" && to !== r) e.setAttrs(row, { r: String(to) });
    if (s.axis === "col" && row.attr("spans")) e.setAttrs(row, { spans: null });
    for (const c of row.kids("c")) {
      const ref = c.attr("r");
      if (!ref) continue;
      const next = shiftRef(ref, s);
      if (next === null) e.remove(c);
      else if (next !== ref) e.setAttrs(c, { r: next });
    }
  }
}

/** Los anchos de columna: cada tramo se corre y lo insertado toma el de la columna de al lado. */
function moveColumns(e: XmlEditor, s: Shift) {
  const cols = e.find("cols");
  if (!cols) return;
  for (const c of cols.kids("col")) {
    const r = shiftSpan(Number(c.attr("min")), Number(c.attr("max")), s);
    if (!r) e.remove(c);
    else {
      const grown = s.n > 0 && Number(c.attr("max")) === s.at - 1 ? r[1] + s.n : r[1];
      e.setAttrs(c, { min: String(r[0]), max: String(grown) });
    }
  }
}

function moveAnchors(e: XmlEditor, s: Shift) {
  const tag = s.axis === "row" ? "xdr:row" : "xdr:col";
  for (const end of [...e.root.all("xdr:from"), ...e.root.all("xdr:to")]) {
    const n = end.child(tag);
    if (!n) continue;
    const v = Number(e.text(n)) + 1;
    const r = shiftSpan(v, v, s);
    e.setInner(n, String((r ? r[0] : s.at) - 1));
  }
}

function moveNotes(e: XmlEditor, s: Shift) {
  for (const n of e.root.all(s.axis === "row" ? "x:Row" : "x:Column")) {
    const v = Number(e.text(n)) + 1;
    const r = shiftSpan(v, v, s);
    if (r) e.setInner(n, String(r[0] - 1));
  }
}

function moveTable(e: XmlEditor, s: Shift, book: Book, sheet: Sheet, bad: Bad) {
  const t = e.find("table")!;
  const ref = t.attr("ref") ?? "";
  const b = box(ref);
  const next = shiftRef(ref, s, true);
  if (!next) bad("ahí está toda una tabla de Excel: quita la hoja o la tabla desde Excel");
  e.setAttrs(t, { ref: next! });
  for (const a of t.all("autoFilter")) e.setAttrs(a, { ref: shiftRef(a.attr("ref") ?? "", s, true) ?? a.attr("ref")! });
  if (s.axis !== "col" || b.c0 === null) return;
  const list = t.child("tableColumns")!;
  const cols = list.kids("tableColumn");
  const n = box(next!);
  const want = n.c1! - n.c0! + 1;
  if (want < cols.length) {
    const from = Math.max(0, s.at - b.c0);
    for (const c of cols.slice(from, from + cols.length - want)) e.remove(c);
  } else if (want > cols.length) {
    const id = Math.max(...cols.map((c) => Number(c.attr("id"))));
    const xml = Array.from({ length: want - cols.length }, (_, i) => `<tableColumn id="${id + i + 1}" name="Columna ${id + i + 1}"/>`).join("");
    const at = cols[s.at - b.c0];
    if (at) e.before(at, xml);
    else e.append(list, xml);
  }
  e.setAttrs(list, { count: String(want) });
}

/** El encabezado de una tabla de Excel y su celda dicen lo mismo, o Excel da el archivo por dañado. */
function nameTables(book: Book, sheet: Sheet) {
  for (const r of book.pkg.rels(sheet.part).filter((x) => x.type === "table")) {
    const e = book.pkg.commit(r.part);
    const t = e.find("table")!;
    if (t.attr("headerRowCount") === "0") continue;
    const b = box(t.attr("ref") ?? "A1");
    t.child("tableColumns")!.kids("tableColumn").forEach((c, i) => {
      const v = book.get(sheet.part, b.c0! + i, b.r0!)?.value;
      if (typeof v === "string" && v && v !== c.attr("name")) e.setAttrs(c, { name: v });
    });
    book.pkg.commit(r.part);
  }
}

// ---- agregar y quitar
/** Si la última fila son totales, lo nuevo va antes: la suma lo incluye. */
function totalRow(book: Book, part: string): number | null {
  const { rows } = book.used(part);
  const line = book.cells(part).get(rows);
  if (!line || rows < 3) return null;
  const word = [...line.values()].some((x) => typeof x.value === "string" && /^\s*(sub)?total(es)?\b/i.test(x.value));
  const sums = [...line.values()].some((x) => x.formula && boxes(x.formula, "").some((b) => b.c0 === x.col && b.c1 === x.col && b.r1 === rows - 1 && b.r0 !== b.r1));
  return word || sums ? rows : null;
}

/** Una columna por su letra o por su título en el encabezado. */
function column(book: Book, sheet: Sheet, raw: unknown, bad: Bad): number {
  const text = String(raw ?? "").trim();
  const head = book.cells(sheet.part).get(book.header(sheet.part));
  for (const x of head?.values() ?? []) if (String(x.value ?? "").trim().toLowerCase() === text.toLowerCase() && text) return x.col;
  if (/^[A-Za-z]{1,3}$/.test(text)) return colNumber(text);
  return bad(`no hay una columna «${text}»: usa su letra o su título`);
}

function add(book: Book, styles: StyleBook, sheet: Sheet, c: Change, f: Fragment | null, bad: Bad): string {
  const v = c.valores ?? {};
  if (f) {
    if (f.helper) addSheet(book, styles, sheet, { accion: "agregar", valores: { nombre: f.helper.name, columnas: f.helper.columns, filas: f.helper.rows } }, bad);
    return addFigure(book, sheet, v, f, bad);
  }
  if (typeof v.nombre === "string") return addSheet(book, styles, sheet, c, bad);
  if (Array.isArray(v.filas)) {
    const list = v.filas as unknown[];
    const used = book.used(sheet.part);
    const total = totalRow(book, sheet.part);
    const at = typeof v.lugar === "number" ? Math.max(1, Math.trunc(v.lugar)) : (total ?? used.rows + 1);
    const head = book.header(sheet.part);
    const firstCol = Math.min(...(book.cells(sheet.part).get(head)?.keys() ?? [1]));
    shift(book, sheet, "row", at, list.length, bad, typeof v.crecer === "number" ? v.crecer : undefined);
    // Lo nuevo copia el formato y las fórmulas de la fila de datos de al lado, o de la que se diga («como», una por fila o una para
    // todas, numerada como antes de insertar).
    // `detalle`, por fila: las fórmulas que lleva (y solo esas) y las celdas de las que toma el formato en vez del de su fila modelo.
    const detail = (book.own && Array.isArray(v.detalle) ? v.detalle : []) as Array<{ formulas?: Record<string, unknown>; estilos?: Record<string, Dress> } | undefined>;
    const likes = (Array.isArray(v.como) ? v.como : [v.como]).map((x) => (typeof x === "number" && Number.isInteger(x) && x >= 1 ? (x >= at ? x + list.length : x) : 0));
    const near = at - 1 > head ? at - 1 : at + list.length <= used.rows + list.length ? at + list.length : 0;
    const rowsXml = book.pkg.commit(sheet.part).find("sheetData")!.kids("row");
    const modelOf = (i: number) => {
      const model = likes[Math.min(i, likes.length - 1)] || near;
      const line = rowsXml.find((r) => Number(r.attr("r")) === model);
      return { model, cells: new Map(book.cells(sheet.part).get(model) ?? []), attrs: line ? line.attrs.replace(/\s(r|spans|hidden|collapsed)\s*=\s*"[^"]*"/g, "") : "" };
    };
    const xml = list
      .map((r, i) => {
        const row = at + i;
        const { model, cells, attrs } = modelOf(i);
        const values = new Map<number, unknown>();
        if (Array.isArray(r)) r.forEach((x, j) => values.set(firstCol + j, x));
        else if (r && typeof r === "object") for (const [k, x] of Object.entries(r)) values.set(column(book, sheet, k, bad), x);
        else bad("cada fila es una lista de valores en el orden de las columnas, o {columna: valor}");
        const { formulas, estilos } = detail[i] ?? {};
        const wide = Math.max(...values.keys(), ...cells.keys(), ...Object.keys(estilos ?? {}).map(Number), 0);
        let out = "";
        for (let col = 1; col <= wide; col++) {
          const m = cells.get(col);
          const own = estilos?.[col];
          const from = own?.de ? cellRef(own.de) : undefined;
          const base = from ? book.get(sheet.part, from.col, from.row >= at ? from.row + list.length : from.row)?.style : m?.style;
          const style = own ? styleOf(styles, base, own) : m?.style;
          if (formulas) {
            out += cellXml(book, styles, col, row, formulas[col] ?? values.get(col) ?? null, style, bad);
            continue;
          }
          const x = values.get(col);
          if ((x === undefined || x === null) && m?.formula) out += `<c r="${colLetter(col)}${row}"${m.style ? ` s="${m.style}"` : ""}><f>${xmlText(copyFormula(m.formula, row - model, 0))}</f></c>`;
          else out += cellXml(book, styles, col, row, x ?? null, style, bad);
        }
        return `<row r="${row}"${attrs}>${out}</row>`;
      })
      .join("");
    insertRows(book.pkg.commit(sheet.part), at, xml);
    book.pkg.commit(sheet.part);
    return `${sheet.name}: ${list.length === 1 ? `se agregó la fila ${at}${Array.isArray(list[0]) ? ` (${short((list[0] as unknown[]).map((x) => show((x ?? null) as Value)).join(" · "), 60)})` : ""}` : `se agregaron ${list.length} filas desde la ${at}`}`;
  }
  if (v.columna) {
    const title = typeof v.columna === "object" ? String((v.columna as { titulo?: unknown }).titulo ?? "") : String(v.columna);
    const head = book.header(sheet.part);
    const used = book.used(sheet.part);
    const at = v.lugar === undefined ? used.cols + 1 : typeof v.lugar === "number" ? v.lugar : column(book, sheet, v.lugar, bad);
    const total = totalRow(book, sheet.part);
    if (at <= used.cols) shift(book, sheet, "col", at, 1, bad);
    else growTables(book, sheet, at);
    const beside = at > 1 ? at - 1 : at + 1;
    const last = used.rows;
    const data = Array.isArray(v.datos) ? v.datos : [];
    const formula = typeof v.formula === "string" ? v.formula : null;
    const look = new Map([...book.cells(sheet.part)].map(([r, line]) => [r, line.get(beside)?.style]));
    const writes: Array<[number, unknown]> = [[head, title]];
    let k = 0;
    for (let r = head + 1; r <= last; r++) {
      if (r === total) {
        const sum = [...(book.cells(sheet.part).get(r)?.values() ?? [])].find((x) => x.formula && /^(SUM|SUBTOTAL)\(/i.test(x.formula));
        if (sum && (formula || data.some((x) => typeof x === "number"))) writes.push([r, `=SUM(${colLetter(at)}${head + 1}:${colLetter(at)}${r - 1})`]);
        continue;
      }
      // La fórmula se escribe para la primera fila de datos y se copia hacia abajo.
      if (formula) {
        const base = /^=/.test(formula) ? formula.slice(1) : formula;
        const row = Math.min(...boxes(base, "").flatMap((b) => (b.r0 !== null && b.r0 > head ? [b.r0] : [])), Infinity);
        writes.push([r, `=${copyFormula(base, Number.isFinite(row) ? r - row : 0, 0)}`]);
      } else writes.push([r, data[k++] ?? null]);
    }
    for (const [r, x] of writes) {
      setCell(book, styles, sheet, at, r, x, bad);
      const style = look.get(r);
      const cell = book.get(sheet.part, at, r);
      if (style && cell && !cell.style) book.pkg.xml(sheet.part).setAttrs(cell.node, { s: style });
      book.pkg.commit(sheet.part);
    }
    nameTables(book, sheet);
    return `${sheet.name}: se agregó la columna ${colLetter(at)} «${short(title, 40)}»`;
  }
  return bad('di qué se agrega: {"filas": [[…]]}, {"columna": {"titulo"}, "datos" o "formula"}, una hoja {"nombre", "columnas", "filas"}, una gráfica, un diagrama o una imagen');
}

function insertRows(e: XmlEditor, at: number, xml: string) {
  const data = e.find("sheetData")!;
  const next = data.kids("row").find((r) => Number(r.attr("r")) >= at);
  if (next) e.before(next, xml);
  else e.append(data, xml);
}

/** Una columna pegada a una tabla de Excel entra en la tabla, como al escribirla en Excel. */
function growTables(book: Book, sheet: Sheet, col: number) {
  for (const r of book.pkg.rels(sheet.part).filter((x) => x.type === "table")) {
    const e = book.pkg.commit(r.part);
    const t = e.find("table")!;
    const b = box(t.attr("ref") ?? "A1");
    if (b.c1 !== col - 1) continue;
    const ref = `${colLetter(b.c0!)}${b.r0}:${colLetter(col)}${b.r1}`;
    const list = t.child("tableColumns")!;
    const id = Math.max(...list.kids("tableColumn").map((c) => Number(c.attr("id")))) + 1;
    e.setAttrs(t, { ref });
    for (const a of t.all("autoFilter")) {
      const f = box(a.attr("ref")!);
      e.setAttrs(a, { ref: `${colLetter(f.c0!)}${f.r0}:${colLetter(col)}${f.r1}` });
    }
    e.append(list, `<tableColumn id="${id}" name="Columna ${id}"/>`);
    e.setAttrs(list, { count: String(list.kids("tableColumn").length + 1) });
    book.pkg.commit(r.part);
  }
}

const SHEET_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
function addSheet(book: Book, styles: StyleBook, near: Sheet, c: Change, bad: Bad): string {
  const { pkg } = book;
  const v = c.valores ?? {};
  const name = String(v.nombre).trim();
  if (!name || name.length > 31 || /[\\/?*[\]:]/.test(name)) bad("el nombre de una hoja lleva hasta 31 letras, sin \\ / ? * [ ] :");
  if (book.sheets().some((s) => s.name.toLowerCase() === name.toLowerCase())) bad(`ya hay una hoja «${name}»`);
  const part = pkg.fresh("xl/worksheets/sheet", "xml");
  const heads = Array.isArray(v.columnas) ? v.columnas.map((x) => (typeof x === "string" ? x : String((x as { titulo?: unknown })?.titulo ?? ""))) : [];
  const rows = [...(heads.length ? [heads] : []), ...(Array.isArray(v.filas) ? (v.filas as unknown[][]) : [])];
  // El encabezado de la hoja nueva se ve como el de las demás.
  const model = book.sheets()[0];
  const head = book.cells(model.part).get(book.header(model.part));
  const style = [...(head?.values() ?? [])].find((x) => x.style)?.style ?? (heads.length ? styles.with("0", { font: { b: "<b/>" } }) : undefined);
  const wide = Math.max(1, ...rows.map((r) => r.length));
  const widths = Array.from({ length: wide }, (_, j) => Math.min(60, Math.max(10, ...rows.slice(0, 500).map((r) => String(r[j] ?? "").length + 3))));
  const data = rows.map((r, i) => `<row r="${i + 1}">${r.map((x, j) => cellXml(book, styles, j + 1, i + 1, x ?? null, heads.length && !i ? style : undefined, bad)).join("")}</row>`).join("");
  pkg.write(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet ${SHEET_NS}><sheetViews><sheetView workbookViewId="0">${heads.length ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${widths.map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${data}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`);
  pkg.addType(part, "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml");
  const rid = pkg.addRel(WB, "worksheet", part.slice("xl/".length));
  const e = pkg.commit(WB);
  const all = e.root.all("sheet");
  const id = Math.max(0, ...all.map((s) => Number(s.attr("sheetId")))) + 1;
  const xml = `<sheet name="${xmlText(name)}" sheetId="${id}" r:id="${rid}"/>`;
  if (c.en || c.a) {
    const node = all.find((s) => s.attr("r:id") === near.rid)!;
    const index = all.indexOf(node) + (c.antes ? 0 : 1);
    if (c.antes) e.before(node, xml);
    else e.after(node, xml);
    renumber(e, (i) => (i >= index ? i + 1 : i));
  } else e.append(e.find("sheets")!, xml);
  pkg.commit(WB);
  book.dirty.push({ sheet: name, c0: null, c1: null, r0: null, r1: null });
  return `Hoja «${name}»: se agregó`;
}

/**
 * Una hoja nueva igual a otra (celdas, fórmulas, formato, combinadas, anchos, formato condicional y validaciones), al final.
 * Lo que vive en otras partes del archivo (tablas, dibujos, notas, controles) no se copia.
 */
function copySheet(book: Book, model: Sheet, v: Record<string, unknown>, bad: Bad): string {
  const { pkg } = book;
  const name = String(v.nombre ?? "").trim();
  if (!name || name.length > 31 || /[\\/?*[\]:]/.test(name)) bad("el nombre de una hoja lleva hasta 31 letras, sin \\ / ? * [ ] :");
  if (book.sheets().some((s) => s.name.toLowerCase() === name.toLowerCase())) bad(`ya hay una hoja «${name}»`);
  const xml = pkg
    .commit(model.part)
    .save()
    .replace(/<tableParts\b[^>]*\/>|<tableParts\b[\s\S]*?<\/tableParts>/g, "")
    .replace(/<(drawing|legacyDrawing|legacyDrawingHF|picture)\b[^>]*\/>/g, "")
    .replace(/<(oleObjects|controls)\b[\s\S]*?<\/\1>/g, "")
    .replace(/<hyperlink\b[^>]*\br:id="[^"]*"[^>]*\/>/g, "")
    .replace(/<hyperlinks>\s*<\/hyperlinks>/g, "")
    .replace(/\stabSelected="(1|true)"/g, "");
  const part = pkg.fresh("xl/worksheets/sheet", "xml");
  pkg.write(part, xml);
  pkg.addType(part, "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml");
  const rid = pkg.addRel(WB, "worksheet", part.slice("xl/".length));
  const e = pkg.commit(WB);
  const all = e.root.all("sheet");
  const id = Math.max(0, ...all.map((s) => Number(s.attr("sheetId")))) + 1;
  // Al final, como la copia de Google Sheets.
  e.append(e.find("sheets")!, `<sheet name="${xmlText(name)}" sheetId="${id}" r:id="${rid}"/>`);
  pkg.commit(WB);
  book.dirty.push({ sheet: name, c0: null, c1: null, r0: null, r1: null });
  return `Hoja «${name}»: copia de «${model.name}»`;
}

/** Los nombres propios de una hoja y la pestaña abierta se guardan por posición: si cambia el orden, cambian con él. */
function renumber(e: XmlEditor, to: (i: number) => number | null) {
  for (const d of e.root.all("definedName")) {
    const i = d.attr("localSheetId");
    if (i === undefined) continue;
    const n = to(Number(i));
    if (n === null) e.remove(d);
    else if (n !== Number(i)) e.setAttrs(d, { localSheetId: String(n) });
  }
  for (const w of e.root.all("workbookView")) {
    const a = w.attr("activeTab");
    if (a) e.setAttrs(w, { activeTab: String(to(Number(a)) ?? 0), ...(w.attr("firstSheet") ? { firstSheet: "0" } : {}) });
  }
}

function moveSheet(pkg: Package, s: Sheet, to: Sheet, before: boolean) {
  const e = pkg.commit(WB);
  const all = e.root.all("sheet");
  const [a, b] = [all.findIndex((n) => n.attr("r:id") === s.rid), all.findIndex((n) => n.attr("r:id") === to.rid)];
  const order = all.map((_, i) => i).filter((i) => i !== a);
  order.splice(order.indexOf(b) + (before ? 0 : 1), 0, a);
  const xml = order.map((i) => e.outer(all[i])).join("");
  e.setInner(e.find("sheets")!, xml);
  renumber(e, (i) => order.indexOf(i));
  pkg.commit(WB);
}

/** Lo que se quita y otra fórmula nombra quedaría en #REF!: se dice cuál, para cambiarla antes. */
function guardRefs(book: Book, sheet: Sheet, axis: "row" | "col", gone: number[], bad: Bad) {
  const set = new Set(gone);
  const hits: string[] = [];
  for (const other of book.sheets())
    for (const line of book.cells(other.part).values())
      for (const x of line.values()) {
        if (!x.formula || (other.rid === sheet.rid && set.has(axis === "row" ? x.row : x.col))) continue;
        const lost = boxes(x.formula, other.name).some((b) => {
          const [lo, hi] = axis === "row" ? [b.r0, b.r1] : [b.c0, b.c1];
          if (b.sheet.toLowerCase() !== sheet.name.toLowerCase() || lo === null || hi! - lo > gone.length) return false;
          for (let i = lo; i <= hi!; i++) if (!set.has(i)) return false;
          return true;
        });
        if (lost) hits.push(`${other.rid === sheet.rid ? "" : `«${other.name}» `}${colLetter(x.col)}${x.row} (=${short(x.formula, 40)})`);
      }
  if (hits.length) bad(`${hits.length === 1 ? "una fórmula usa" : `${hits.length} fórmulas usan`} justo eso y quedarían en error: ${hits.slice(0, 4).join(", ")}${hits.length > 4 ? "…" : ""}. Cámbialas antes, en la misma llamada, o dile a la persona qué se dañaría`);
}

function remove(book: Book, sheet: Sheet, figure: string | undefined, v: Record<string, unknown>, bad: Bad): string[] {
  const { pkg } = book;
  if (figure) {
    const f = figures(pkg, sheet).find((x) => x.ref === figure) ?? bad(`no existe ${sheet.ref}.${figure}`);
    pkg.xml(f.drawing).remove(f.anchor);
    pkg.commit(f.drawing);
    return [`${f.name}: se quitó`];
  }
  const out: string[] = [];
  if (Array.isArray(v.filas) && v.filas.length) {
    const rows = [...new Set(v.filas.map(Number))].sort((a, b) => b - a);
    if (rows.some((r) => !Number.isInteger(r) || r < 1)) bad("«filas» son los números de fila de la hoja");
    guardRefs(book, sheet, "row", rows, bad);
    for (const r of rows) shift(book, sheet, "row", r, -1, bad);
    out.push(`${sheet.name}: ${rows.length === 1 ? `se quitó la fila ${rows[0]}` : `se quitaron las filas ${rows.reverse().join(", ")}`}`);
  }
  if (Array.isArray(v.columnas) && v.columnas.length) {
    const cols = [...new Set(v.columnas.map((x) => column(book, sheet, x, bad)))].sort((a, b) => b - a);
    const names = cols.map((x) => String(book.get(sheet.part, x, book.header(sheet.part))?.value ?? colLetter(x)));
    guardRefs(book, sheet, "col", cols, bad);
    for (const x of cols) shift(book, sheet, "col", x, -1, bad);
    out.push(`${sheet.name}: ${cols.length === 1 ? `se quitó la columna «${short(names[0], 40)}»` : `se quitaron las columnas ${names.reverse().map((x) => `«${short(x, 30)}»`).join(", ")}`}`);
  }
  if (out.length) return out;
  const all = book.sheets();
  if (all.length < 2) bad("es la única hoja del libro");
  // Lo que apuntaba a la hoja queda en #REF!, igual que en Excel: se avisa en vez de dejarlo en silencio.
  let broken = 0;
  for (const other of all) {
    if (other.rid === sheet.rid) continue;
    for (const line of book.cells(other.part).values()) for (const x of line.values()) if (x.formula && boxes(x.formula, other.name).some((b) => b.sheet.toLowerCase() === sheet.name.toLowerCase())) broken++;
  }
  if (broken) bad(`${broken} ${broken === 1 ? "fórmula usa" : "fórmulas usan"} la hoja «${sheet.name}» y se dañarían: cámbialas primero`);
  const e = pkg.commit(WB);
  const nodes = e.root.all("sheet");
  const i = nodes.findIndex((n) => n.attr("r:id") === sheet.rid);
  e.remove(nodes[i]);
  renumber(e, (k) => (k === i ? null : k > i ? k - 1 : k));
  pkg.commit(WB);
  for (const r of pkg.rels(sheet.part)) if (!r.external) (pkg.drop(r.part), pkg.dropType(r.part));
  pkg.drop(sheet.part);
  pkg.dropType(sheet.part);
  const rels = sheet.part.replace(/([^/]+)$/, "_rels/$1.rels");
  if (pkg.has(rels)) pkg.drop(rels);
  pkg.dropRel(WB, sheet.rid);
  return [`Hoja «${sheet.name}»: se quitó`];
}

// ---- formato, anchos, nombres
const ALIGN: Record<string, string> = { izquierda: "left", centro: "center", derecha: "right", justificado: "justify" };

function put(book: Book, styles: StyleBook, sheet: Sheet, t: { range?: string; figure?: string }, v: Record<string, unknown>, f: Fragment | null, bad: Bad): string[] {
  const { pkg } = book;
  if (t.figure) {
    const g = figures(pkg, sheet).find((x) => x.ref === t.figure) ?? bad(`no existe ${sheet.ref}.${t.figure}`);
    return putFigure(pkg, g, v, f, bad);
  }
  const out: string[] = [];
  if (typeof v.nombre === "string" && !t.range) {
    const to = v.nombre.trim();
    if (!to || to.length > 31 || /[\\/?*[\]:]/.test(to)) bad("el nombre de una hoja lleva hasta 31 letras, sin \\ / ? * [ ] :");
    if (book.sheets().some((s) => s.rid !== sheet.rid && s.name.toLowerCase() === to.toLowerCase())) bad(`ya hay una hoja «${to}»`);
    for (const s of book.sheets()) {
      const e = pkg.commit(s.part);
      for (const tag of ["f", "formula", "formula1", "formula2", "xm:f"]) for (const n of e.root.all(tag)) {
        const next = renameSheet(e.text(n), sheet.name, to);
        if (next !== e.text(n)) e.setInner(n, xmlText(next));
      }
      pkg.commit(s.part);
    }
    for (const part of pkg.names().filter((x) => /^xl\/charts\/chart[^/]*\.xml$/.test(x))) {
      const e = pkg.commit(part);
      for (const n of e.root.all("c:f")) e.setInner(n, xmlText(renameSheet(e.text(n), sheet.name, to)));
      pkg.commit(part);
    }
    const e = pkg.commit(WB);
    for (const d of e.root.all("definedName")) e.setInner(d, xmlText(renameSheet(e.text(d), sheet.name, to)));
    e.setAttrs(e.root.all("sheet").find((n) => n.attr("r:id") === sheet.rid)!, { name: to });
    pkg.commit(WB);
    out.push(`Hoja «${sheet.name}»: ahora se llama «${to}»`);
  }
  const look: Parameters<StyleBook["with"]>[1] = {};
  const font: Record<string, string | null> = {};
  if ("negrita" in v) font.b = v.negrita ? "<b/>" : null;
  if ("cursiva" in v) font.i = v.cursiva ? "<i/>" : null;
  if ("subrayado" in v) font.u = v.subrayado ? "<u/>" : null;
  if (v.color) font.color = `<color rgb="FF${v.color}"/>`;
  if (typeof v.tamano === "number") font.sz = `<sz val="${v.tamano}"/>`;
  if (v.letra) Object.assign(font, { name: `<name val="${xmlText(String(v.letra))}"/>`, scheme: null });
  if (Object.keys(font).length) look.font = font;
  if ("fondo" in v) look.fill = v.fondo ? String(v.fondo) : null;
  if (v.codigo) look.code = String(v.codigo);
  if (v.alinear) look.align = ALIGN[String(v.alinear)] ?? bad("alinear es izquierda, centro, derecha o justificado");
  if (Object.keys(look).length) {
    const b = t.range ? box(t.range.replace(/\$/g, "").toUpperCase()) : bad("di qué celdas con «en», por ejemplo «h1!B2:B10», «h1!B:B» o «h1!1:1»");
    const used = book.used(sheet.part);
    const [r0, r1] = [b.r0 ?? 1, Math.min(b.r1 ?? used.rows, Math.max(used.rows, b.r0 ?? 0))];
    const [c0, c1] = [b.c0 ?? 1, Math.min(b.c1 ?? used.cols, Math.max(used.cols, b.c0 ?? 0))];
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > 50_000) bad("son demasiadas celdas de una vez");
    for (let r = r0; r <= r1; r++) {
      const missing: Array<[number, string]> = [];
      const rows = book.cells(sheet.part);
      const styled: Array<[Node, string]> = [];
      for (let col = c0; col <= c1; col++) {
        const x = rows.get(r)?.get(col);
        if (x) styled.push([x.node, styles.with(x.style, look)]);
        else if (b.r1 !== null && b.c1 !== null) missing.push([col, styles.with(undefined, look)]);
      }
      const e = pkg.xml(sheet.part);
      for (const [n, s] of styled) e.setAttrs(n, { s });
      pkg.commit(sheet.part);
      for (const [col, s] of missing) blankCell(pkg, sheet, col, r, s);
    }
    const said = [v.negrita && "negrita", v.negrita === false && "sin negrita", v.cursiva && "cursiva", v.subrayado && "subrayado", v.color && `letra ${v.colorDicho ?? v.color}`, v.fondo && `fondo ${v.fondoDicho ?? v.fondo}`, v.fondo === null && "sin fondo", v.tamano && `tamaño ${v.tamano}`, v.letra, v.formato && `formato ${v.formato}`, v.alinear && `a la ${v.alinear}`].filter(Boolean);
    out.push(`${sheet.name}, ${t.range}: ${said.join(", ")}`);
  }
  if (typeof v.ancho === "number") {
    const b = t.range ? box(t.range.replace(/\$/g, "").toUpperCase()) : bad("di qué columnas con «en», por ejemplo «h1!B:B»");
    if (b.c0 === null) bad("el ancho es de columnas: «h1!B:B»");
    setWidth(pkg.commit(sheet.part), b.c0!, b.c1!, v.ancho);
    pkg.commit(sheet.part);
    out.push(`${sheet.name}, ${t.range}: ancho ${v.ancho}`);
  }
  if (typeof v.congelar === "number" || v.congelar === true || v.congelar === false) {
    const n = v.congelar === true ? book.header(sheet.part) : Number(v.congelar);
    const e = pkg.commit(sheet.part);
    const view = e.find("sheetView") ?? bad("la hoja no guarda su vista");
    for (const p of [...view.kids("pane"), ...view.kids("selection")]) e.remove(p);
    if (n > 0) e.prepend(view, `<pane ySplit="${n}" topLeftCell="A${n + 1}" activePane="bottomLeft" state="frozen"/>`);
    pkg.commit(sheet.part);
    out.push(`${sheet.name}: ${n > 0 ? `${n === 1 ? "la primera fila queda fija" : `${n} filas quedan fijas`}` : "ya no hay filas fijas"}`);
  }
  if (typeof v.filtro === "boolean") {
    const e = pkg.commit(sheet.part);
    const old = e.find("autoFilter");
    const { rows, cols } = book.used(sheet.part);
    const ref = `A${book.header(sheet.part)}:${colLetter(cols)}${(totalRow(book, sheet.part) ?? rows + 1) - 1}`;
    if (old) e.remove(old);
    if (v.filtro) e.after(afterData(e), `<autoFilter ref="${ref}"/>`);
    pkg.commit(sheet.part);
    out.push(`${sheet.name}: ${v.filtro ? "con filtros" : "sin filtros"}`);
  }
  return out.length ? out : bad("en una hoja se cambia nombre, congelar o filtro; en unas celdas, negrita, cursiva, color, fondo, tamano, letra, formato, alinear o ancho");
}

/** La última de las etiquetas que van antes del filtro: el orden dentro de la hoja es fijo. */
const afterData = (e: XmlEditor) => {
  const root = e.find("worksheet")!;
  return ["protectedRanges", "sheetProtection", "sheetCalcPr", "sheetData"].map((n) => root.child(n)).find(Boolean)!;
};

function blankCell(pkg: Package, sheet: Sheet, col: number, row: number, style: string) {
  const e = pkg.commit(sheet.part);
  const data = e.find("sheetData")!;
  const xml = `<c r="${colLetter(col)}${row}" s="${style}"/>`;
  const line = data.kids("row").find((r) => Number(r.attr("r")) === row);
  if (!line) insertRows(e, row, `<row r="${row}">${xml}</row>`);
  else {
    const next = line.kids("c").find((x) => (cellRef(x.attr("r") ?? "")?.col ?? 0) > col);
    if (next) e.before(next, xml);
    else e.append(line, xml);
  }
  pkg.commit(sheet.part);
}

function setWidth(e: XmlEditor, from: number, to: number, width: number) {
  const cols = e.find("cols");
  const xml = `<col min="${from}" max="${to}" width="${width}" customWidth="1"/>`;
  if (!cols) {
    e.before(e.find("sheetData")!, `<cols>${xml}</cols>`);
    return;
  }
  // Un tramo puede cubrir más columnas: se parte y solo cambia lo pedido.
  const list = cols.kids("col").flatMap((c) => {
    const [a, b] = [Number(c.attr("min")), Number(c.attr("max"))];
    const piece = (min: number, max: number) => {
      const p = new XmlEditor(e.outer(c));
      p.setAttrs(p.root.children[0], { min: String(min), max: String(max) });
      return { min, xml: p.save() };
    };
    return [...(a < from ? [piece(a, Math.min(b, from - 1))] : []), ...(b > to ? [piece(Math.max(a, to + 1), b)] : [])];
  });
  e.setInner(cols, [...list, { min: from, xml }].sort((a, b) => a.min - b.min).map((x) => x.xml).join(""));
}

/** Ordena las filas de datos por una columna, cada una con su formato; una fila de totales se queda al final. */
function sort(book: Book, sheet: Sheet, v: Record<string, unknown>, bad: Bad): string {
  plainFormulas(book, sheet);
  const head = book.header(sheet.part);
  const col = column(book, sheet, v.por ?? v.columna, bad);
  const last = (totalRow(book, sheet.part) ?? book.used(sheet.part).rows + 1) - 1;
  const rows = book.cells(sheet.part);
  const e = book.pkg.commit(sheet.part);
  for (const m of e.root.all("mergeCell")) {
    const b = box(m.attr("ref") ?? "A1");
    if (b.r1! > head && b.r0! <= last) bad("hay celdas combinadas entre los datos: sepáralas antes de ordenar");
  }
  const down = /^(mayor|desc)/i.test(String(v.orden ?? "")) || v.descendente === true;
  const list = Array.from({ length: last - head }, (_, i) => head + 1 + i);
  for (const r of list) for (const x of rows.get(r)?.values() ?? []) if (x.formula && boxes(x.formula, sheet.name).some((b) => b.sheet === sheet.name && (b.r0 !== r || b.r1 !== r) && b.r0! > head && b.r1! <= last)) bad(`${colLetter(x.col)}${r} usa otras filas en su fórmula: ordenarlas la dañaría`);
  const key = (r: number) => rows.get(r)?.get(col)?.value ?? null;
  const sorted = [...list].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    if (x === null || y === null) return x === y ? a - b : x === null ? 1 : -1;
    const n = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "es", { numeric: true, sensitivity: "base" });
    return n ? (down ? -n : n) : a - b;
  });
  const nodes = new Map(e.find("sheetData")!.kids("row").map((r) => [Number(r.attr("r")), r]));
  const xml = sorted.map((from, i) => {
    const to = list[i];
    const n = nodes.get(from);
    if (!n) return "";
    const p = new XmlEditor(e.outer(n));
    const row = p.root.children[0];
    p.setAttrs(row, { r: String(to) });
    for (const c of row.kids("c")) {
      p.setAttrs(c, { r: (c.attr("r") ?? "").replace(/\d+$/, String(to)) });
      const f = c.child("f");
      if (f) p.setInner(f, xmlText(copyFormula(p.text(f), to - from, 0)));
    }
    return p.save();
  });
  const present = list.map((r) => nodes.get(r)).filter((n): n is Node => Boolean(n));
  if (!present.length) bad("no hay filas que ordenar");
  e.replace(present[0], xml.join(""));
  for (const n of present.slice(1)) e.remove(n);
  book.pkg.commit(sheet.part);
  book.dirty.push({ sheet: sheet.name, c0: null, c1: null, r0: head + 1, r1: last });
  return `${sheet.name}: ${list.length} filas ordenadas por «${String(rows.get(head)?.get(col)?.value ?? colLetter(col))}», de ${down ? "mayor a menor" : "menor a mayor"}`;
}

// ---- figuras
type Figure = { ref: string; name: string; drawing: string; anchor: Node; chart?: string; picture?: Node };
function figures(pkg: Package, sheet: Sheet): Figure[] {
  const out: Figure[] = [];
  let [g, i] = [0, 0];
  for (const d of pkg.rels(sheet.part).filter((r) => r.type === "drawing")) {
    const rels = new Map(pkg.rels(d.part).map((r) => [r.id, r]));
    const e = pkg.commit(d.part);
    for (const a of e.root.all("xdr:wsDr")[0]?.children ?? []) {
      const chart = a.all("c:chart")[0];
      const pic = a.all("xdr:pic")[0] ?? a.all("pic:pic")[0];
      const label = a.all("xdr:cNvPr")[0];
      if (chart) {
        const part = rels.get(chart.attr("r:id") ?? "")?.part;
        out.push({ ref: `g${++g}`, name: `Gráfica ${g} de «${sheet.name}»`, drawing: d.part, anchor: a, chart: part });
      } else if (pic || label) out.push({ ref: `i${++i}`, name: `${pic ? "Imagen" : "Dibujo"} ${i} de «${sheet.name}»`, drawing: d.part, anchor: a, ...(pic ? { picture: pic } : {}) });
    }
  }
  return out;
}

function putFigure(pkg: Package, g: Figure, v: Record<string, unknown>, f: Fragment | null, bad: Bad): string[] {
  const out: string[] = [];
  if (g.chart) out.push(...setChart(pkg, g.chart, v, f, g.name, bad));
  const e = pkg.commit(g.drawing);
  const anchor = e.root.all("xdr:wsDr")[0].children.find((n) => n.start === g.anchor.start);
  if (!anchor) return out.length ? out : bad("no se pudo cambiar esa figura");
  if (f?.image && g.picture) {
    const part = pkg.fresh("xl/media/image", f.image.type);
    pkg.write(part, f.image.bytes);
    pkg.addType(f.image.type, `image/${f.image.type}`);
    const id = pkg.addRel(g.drawing, "image", `../media/${part.split("/").pop()}`);
    const again = pkg.commit(g.drawing);
    const node = again.root.all("xdr:wsDr")[0].children.find((n) => n.start === g.anchor.start)!;
    again.setAttrs(node.all("a:blip")[0], { "r:embed": id });
    pkg.commit(g.drawing);
    out.push(`${g.name}: se cambió por «${f.image.name}»`);
  }
  if (typeof v.celda === "string" || typeof v.ancho === "number" || typeof v.alto === "number") {
    const ed = pkg.commit(g.drawing);
    const node = ed.root.all("xdr:wsDr")[0].children.find((n) => n.start === g.anchor.start)!;
    const at = typeof v.celda === "string" ? (cellRef(v.celda) ?? bad(`«${v.celda}» no es una celda`)) : null;
    const from = node.child("xdr:from");
    const to = node.child("xdr:to");
    const num = (n: Node | undefined, tag: string) => Number(ed.text(n?.child(tag) ?? n!) || 0);
    const size = (o: { w: number; h: number }) => ({ w: typeof v.ancho === "number" ? Math.round(v.ancho * 360_000) : o.w, h: typeof v.alto === "number" ? Math.round(v.alto * 360_000) : o.h });
    const ext = node.child("xdr:ext");
    // Sin el tamaño escrito se aproxima por las celdas que ocupa (ancho y alto normales).
    const old = ext ? { w: Number(ext.attr("cx")), h: Number(ext.attr("cy")) } : from && to ? { w: Math.max(1, num(to, "xdr:col") - num(from, "xdr:col")) * 609_600, h: Math.max(1, num(to, "xdr:row") - num(from, "xdr:row")) * 190_500 } : bad("esa figura no está anclada a una celda");
    const s = size(old);
    const col = at ? at.col - 1 : num(from, "xdr:col");
    const row = at ? at.row - 1 : num(from, "xdr:row");
    const inner = node.children.filter((n) => !["xdr:from", "xdr:to", "xdr:ext", "xdr:pos"].includes(n.name)).map((n) => ed.outer(n)).join("");
    ed.replace(node, `<xdr:oneCellAnchor><xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${s.w}" cy="${s.h}"/>${inner}</xdr:oneCellAnchor>`);
    pkg.commit(g.drawing);
    out.push(`${g.name}: ${[at && `en ${String(v.celda).toUpperCase()}`, typeof v.ancho === "number" && `ancho ${v.ancho} cm`, typeof v.alto === "number" && `alto ${v.alto} cm`].filter(Boolean).join(", ")}`);
  }
  return out.length ? out : bad("en esa figura se cambia celda, ancho o alto; en una imagen, también archivo; en una gráfica, titulo, grafica, colores, etiquetas o leyenda");
}

const DRAWING = "application/vnd.openxmlformats-officedocument.drawing+xml";
/** Una gráfica, imagen o diagrama nuevo, anclado a una celda. */
function addFigure(book: Book, sheet: Sheet, v: Record<string, unknown>, f: Fragment, bad: Bad): string {
  const { pkg } = book;
  let drawing = pkg.rels(sheet.part).find((r) => r.type === "drawing")?.part;
  if (!drawing) {
    drawing = pkg.fresh("xl/drawings/drawing", "xml");
    pkg.write(drawing, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"></xdr:wsDr>');
    pkg.addType(drawing, DRAWING);
    const id = pkg.addRel(sheet.part, "drawing", `../drawings/${drawing.split("/").pop()}`);
    const e = pkg.commit(sheet.part);
    const root = e.find("worksheet")!;
    if (root.attr("xmlns:r") === undefined) e.setAttrs(root, { "xmlns:r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships" });
    const next = ["legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst"].map((n) => root.child(n)).find(Boolean);
    if (next) e.before(next, `<drawing r:id="${id}"/>`);
    else e.append(root, `<drawing r:id="${id}"/>`);
    pkg.commit(sheet.part);
  }
  const at = typeof v.celda === "string" ? (cellRef(v.celda) ?? bad(`«${v.celda}» no es una celda, por ejemplo H2`)) : { col: book.used(sheet.part).cols + 2, row: 2 };
  // Sin lugar dicho va al lado de los datos y debajo de lo que ya haya ahí.
  if (typeof v.celda !== "string") {
    const e = pkg.commit(drawing);
    for (const a of e.root.all("xdr:wsDr")[0].children) {
      const end = a.child("xdr:to") ?? a.child("xdr:from");
      if (!end) continue;
      const tall = a.child("xdr:ext") ? Math.ceil(Number(a.child("xdr:ext")!.attr("cy")) / 190_500) : 0;
      at.row = Math.max(at.row, Number(e.text(end.child("xdr:row")!)) + tall + 3);
    }
  }
  const ids = new Map<string, string>();
  for (const p of f.parts) {
    const dot = p.name.lastIndexOf(".");
    const name = pkg.fresh(p.name.slice(0, dot).replace(/\d+$/, ""), p.name.slice(dot + 1));
    ids.set(p.name, name);
    pkg.write(name, p.bytes);
    if (p.override) pkg.addType(name, p.type);
    else pkg.addType(p.name.slice(dot + 1), p.type);
  }
  for (const r of f.rels) ids.set(r.id, pkg.addRel(drawing, r.type, `../${ids.get(r.target)!.slice("xl/".length)}`));
  const e = pkg.commit(drawing);
  let top = Math.max(1, ...[...e.src.matchAll(/<xdr:cNvPr id="(\d+)"/g)].map((m) => Number(m[1])));
  const xml = f.body
    .replace(/__COL__/g, String(at.col - 1))
    .replace(/__ROW__/g, String(at.row - 1))
    .replace(/r:(id|embed)="([^"]+)"/g, (m, k: string, id: string) => (ids.has(id) ? `r:${k}="${ids.get(id)}"` : m))
    .replace(/<(xdr|pic):cNvPr id="\d+"/g, (_, p: string) => `<${p}:cNvPr id="${++top}"`);
  e.append(e.root.all("xdr:wsDr")[0], xml);
  pkg.commit(drawing);
  return `${f.said} en «${sheet.name}» (${colLetter(at.col)}${at.row})`;
}

// ---- recalcular
/** Vuelve a calcular lo que depende de lo cambiado. Devuelve cuántas fórmulas quedan para que las calcule Excel al abrir. */
function recalc(book: Book): number {
  if (!book.dirty.length) return 0;
  const sheets = book.sheets();
  const byName = new Map(sheets.map((s) => [s.name.toLowerCase(), s]));
  type F = { sheet: Sheet; cell: Cell; uses: Array<Box & { sheet: string }> };
  const all: F[] = sheets.flatMap((s) => [...book.cells(s.part).values()].flatMap((l) => [...l.values()].filter((x) => x.formula).map((cell) => ({ sheet: s, cell, uses: boxes(cell.formula!, s.name) }))));
  const hit = new Set<F>();
  const overlap = (a: Box, b: Box) => (a.c0 === null || b.c0 === null || (a.c0 <= b.c1! && b.c0 <= a.c1!)) && (a.r0 === null || b.r0 === null || (a.r0 <= b.r1! && b.r0 <= a.r1!));
  const index = new Map<string, F[]>();
  for (const f of all) for (const name of new Set(f.uses.map((u) => u.sheet.toLowerCase()))) index.set(name, [...(index.get(name) ?? []), f]);
  let wave: Array<Box & { sheet: string }> = [...book.dirty];
  const self = (f: F): Box & { sheet: string } => ({ sheet: f.sheet.name, c0: f.cell.col, c1: f.cell.col, r0: f.cell.row, r1: f.cell.row });
  for (const f of all) if (f.cell.value === null || book.dirty.some((d) => d.sheet.toLowerCase() === f.sheet.name.toLowerCase() && inside(d, f.cell.col, f.cell.row))) hit.add(f);
  wave.push(...[...hit].map(self));
  // Nombres, tablas y OFFSET no dicen qué celdas usan: si algo cambió, se calculan al abrir.
  while (wave.length) {
    const next: typeof wave = [];
    for (const d of wave.length > 2_000 ? [{ sheet: "*", c0: null, c1: null, r0: null, r1: null }] : wave)
      for (const f of d.sheet === "*" ? all : (index.get(d.sheet.toLowerCase()) ?? [])) if (!hit.has(f) && (d.sheet === "*" || f.uses.some((u) => u.sheet.toLowerCase() === d.sheet.toLowerCase() && overlap(u, d)))) (hit.add(f), next.push(self(f)));
    wave = next;
  }
  const parsed = new Map<string, Parsed | null>();
  const unknown = new Set<string>();
  const key = (part: string, col: number, row: number) => `${part}\u0000${col},${row}`;
  for (const f of hit) {
    const k = key(f.sheet.part, f.cell.col, f.cell.row);
    try {
      parsed.set(k, parseFormula(f.cell.formula!));
    } catch {
      unknown.add(k);
    }
  }
  const at = (name: string | null) => byName.get((name ?? "").toLowerCase());
  const grid: Grid = {
    sheetExists: (n) => byName.has(n.toLowerCase()),
    formula: (n, c, r) => parsed.get(key(at(n)?.part ?? "", c, r)) ?? null,
    value: (n, c, r) => {
      const s = at(n);
      if (!s) return null;
      if (unknown.has(key(s.part, c, r))) throw new FormulaError("depende de una función que calcula Excel");
      return book.get(s.part, c, r)?.value ?? null;
    },
  };
  const memo = new Map<string, Value>();
  const writes = new Map<string, Array<[Node, Value | undefined]>>();
  let pending = 0;
  for (const f of hit) {
    let value: Value | undefined;
    const p = parsed.get(key(f.sheet.part, f.cell.col, f.cell.row));
    try {
      if (p) value = evaluate(p, grid, { sheet: f.sheet.name, col: f.cell.col, row: f.cell.row }, memo);
    } catch (e) {
      if (!(e instanceof FormulaError)) throw e;
    }
    if (value === undefined) pending++;
    writes.set(f.sheet.part, [...(writes.get(f.sheet.part) ?? []), [f.cell.node, value]]);
  }
  for (const [part, list] of writes) {
    const e = book.pkg.xml(part);
    for (const [node, value] of list) {
      const f = node.child("f")!;
      const v = node.child("v");
      const t = typeof value === "string" ? "str" : typeof value === "boolean" ? "b" : null;
      const text = value === undefined || value === null ? "" : `<v>${xmlText(typeof value === "boolean" ? (value ? "1" : "0") : String(value))}</v>`;
      if (node.attr("t") !== (t ?? undefined)) e.setAttrs(node, { t });
      if (v) {
        if (text) e.replace(v, text);
        else e.remove(v);
      } else if (text) e.after(f, text);
    }
    book.pkg.commit(part);
  }
  refreshCharts(book);
  return pending;
}

/** Los valores guardados en las gráficas: así se ven al día también donde no se recalcula. */
function refreshCharts(book: Book) {
  const byName = new Map(book.sheets().map((s) => [s.name.toLowerCase(), s]));
  for (const part of book.pkg.names().filter((x) => /^xl\/charts\/chart[^/]*\.xml$/.test(x))) {
    const e = book.pkg.commit(part);
    for (const f of e.root.all("c:f")) {
      const [b, ...more] = boxes(e.text(f), "");
      const sheet = b && !more.length ? byName.get(b.sheet.toLowerCase()) : undefined;
      const cache = f.parent?.children.find((n) => n.name === "c:numCache" || n.name === "c:strCache");
      if (!sheet || !cache || b.c0 === null || b.r0 === null || !book.dirty.some((d) => d.sheet.toLowerCase() === sheet.name.toLowerCase())) continue;
      const values: Value[] = [];
      for (let r = b.r0; r <= b.r1!; r++) for (let c = b.c0; c <= b.c1!; c++) values.push(book.get(sheet.part, c, r)?.value ?? null);
      if (values.length > 5_000) continue;
      const code = cache.child("c:formatCode");
      const num = cache.name === "c:numCache";
      const pts = values.map((v, i) => (v === null || (num && typeof v !== "number") ? "" : `<c:pt idx="${i}"><c:v>${xmlText(String(v))}</c:v></c:pt>`)).join("");
      e.setInner(cache, `${code ? e.outer(code) : ""}<c:ptCount val="${values.length}"/>${pts}`);
    }
    book.pkg.commit(part);
  }
}

/** El orden de cálculo guardado ya no vale: Excel lo rehace al abrir. */
function finish(pkg: Package) {
  const chain = pkg.rels(WB).find((r) => r.type === "calcChain");
  if (chain) {
    pkg.drop(chain.part);
    pkg.dropType(chain.part);
    pkg.dropRel(WB, chain.id);
  }
  const e = pkg.commit(WB);
  const calc = e.find("calcPr");
  if (calc) e.setAttrs(calc, { fullCalcOnLoad: "1" });
  else {
    const root = e.find("workbook")!;
    const before = ["definedNames", "externalReferences", "functionGroups", "sheets"].map((n) => root.child(n)).find(Boolean)!;
    e.after(before, '<calcPr fullCalcOnLoad="1"/>');
  }
  pkg.commit(WB);
}

/** Los valores de una hoja desde la columna A, para armar una gráfica con ellos. */
export function sheetData(pkg: Package, wanted?: string) {
  const book = new Book(pkg);
  const all = book.sheets();
  const key = (wanted ?? "").replace(/!.*$/, "").replace(/^'|'$/g, "").trim().toLowerCase();
  const s = all.find((x) => x.name.toLowerCase() === key || x.ref === key) ?? all.find((x) => !x.state) ?? all[0];
  const { rows, cols } = book.used(s.part);
  const head = book.header(s.part);
  const total = totalRow(book, s.part);
  const cells = book.cells(s.part);
  const read = (r: number) => Array.from({ length: cols }, (_, j) => cells.get(r)?.get(j + 1)?.value ?? null);
  return { name: s.name, names: all.map((x) => x.name), header: head, total, columns: read(head).map((v) => (v === null ? "" : String(v))), rows: Array.from({ length: Math.min(5_000, Math.max(0, rows - head)) }, (_, i) => read(head + 1 + i)) };
}

// ---- esquema
/** El libro en pocas líneas: sus hojas con las columnas y las primeras filas, y sus figuras. */
export function outlineExcel(pkg: Package, o: { full?: boolean; only?: string } = {}): string[] {
  const book = new Book(pkg);
  const out: string[] = [];
  for (const s of book.sheets()) {
    if (o.only && o.only.toLowerCase() !== s.ref && o.only.toLowerCase() !== s.name.toLowerCase()) continue;
    const { rows, cols } = book.used(s.part);
    const head = book.header(s.part);
    const line = book.cells(s.part).get(head);
    const names = [...(line?.values() ?? [])].filter((x) => x.value !== null).map((x) => `${colLetter(x.col)} ${short(String(x.value), 30)}`);
    out.push(`${s.ref} hoja «${s.name}»${s.state ? " (oculta)" : ""}, ${rows} filas, ${cols} columnas; encabezado en la fila ${head}: ${short(names.join(", "), 400)}`);
    const limit = o.full ? 200 : 3;
    let n = 0;
    for (const [r, l] of [...book.cells(s.part)].sort((a, b) => a[0] - b[0])) {
      if (r <= head || n >= limit) continue;
      const cells = [...l.values()].filter((x) => x.value !== null || x.formula).map((x) => `${colLetter(x.col)}${r}=${x.formula ? `(=${short(x.formula, 60)}) ` : ""}${show(x.value)}`);
      if (cells.length) (out.push(`  ${cells.join(" | ")}`), n++);
    }
    const total = totalRow(book, s.part);
    if (total && rows > head + limit) out.push(`  … fila ${total}, totales: ${[...book.cells(s.part).get(total)!.values()].filter((x) => x.formula).slice(0, 8).map((x) => `${colLetter(x.col)}${total}=${short(x.formula!, 40)}`).join(" | ")}`);
    for (const f of figures(pkg, s)) {
      const e = pkg.commit(f.drawing);
      const from = f.anchor.child("xdr:from");
      const place = from ? ` en ${colLetter(Number(e.text(from.child("xdr:col")!)) + 1)}${Number(e.text(from.child("xdr:row")!)) + 1}` : "";
      out.push(`${s.ref}.${f.ref} ${f.chart ? describeChart(pkg, f.chart) : f.picture ? "imagen" : "dibujo"}${place}`);
    }
  }
  return out;
}

/** Las gráficas del libro con sus datos, para rehacer una con otro tipo. */
export const excelCharts = (pkg: Package) =>
  sheetsOf(pkg).flatMap((s) => figures(pkg, s).filter((f) => f.chart).map((f) => ({ ref: `${s.ref}.${f.ref}`, ...chartParts(pkg, f.chart!) })));


/** Las hojas con sus columnas, sus valores y las fórmulas que Linky entiende, para rehacer el libro en otro formato. */
export function sheetGrid(pkg: Package): Content {
  const book = new Book(pkg);
  const styles = new StyleBook(pkg);
  const lost: string[] = [];
  const day = (n: number) => new Date(Math.round((n - 25_569) * 86_400_000)).toISOString().slice(0, 10);
  let figs = 0;
  const hojas = book.sheets().flatMap((s) => {
    if (s.state) {
      lost.push(`la hoja oculta «${s.name}»`);
      return [];
    }
    const { rows, cols } = book.used(s.part);
    figs += figures(pkg, s).length;
    if (!rows || !cols) return [];
    const head = book.header(s.part);
    if (head > 1) lost.push(`lo que hay encima del encabezado de «${s.name}»`);
    const total = totalRow(book, s.part);
    const cells = book.cells(s.part);
    const used = Array.from({ length: cols }, (_, j) => j + 1).filter((c) => [...cells.values()].some((l) => l.get(c) && (l.get(c)!.value !== null || l.get(c)!.formula)));
    const columnas = used.map((c) => {
      const body = Array.from({ length: Math.min(50, rows - head) }, (_, i) => cells.get(head + 1 + i)?.get(c)).filter((x) => x && x.value !== null);
      const kind = styles.kind(body[0]?.style);
      const numeric = body.length && body.every((x) => typeof x!.value === "number");
      return { titulo: String(cells.get(head)?.get(c)?.value ?? `Columna ${colLetter(c)}`).slice(0, 80), ...(numeric && kind ? { formato: kind } : {}) };
    });
    const filas = Array.from({ length: rows - head }, (_, i) => head + 1 + i)
      .filter((r) => cells.get(r)?.size)
      .map((r) => used.map((c, j) => {
        const v = cells.get(r)?.get(c)?.value ?? null;
        return columnas[j].formato === "fecha" && typeof v === "number" ? day(v) : typeof v === "boolean" ? (v ? "Sí" : "No") : v;
      }));
    return [{ nombre: s.name, columnas, filas, ...(total ? { totales: true } : {}) }];
  });
  if (figs) lost.push(`${figs} ${figs === 1 ? "gráfica o imagen" : "gráficas o imágenes"}`);
  return { hojas, lost };
}

// ---- libro completo (Excel de Drive)
export type BookValue = string | number | boolean | { fecha: string };
/** `v`: valor (la fecha como AAAA-MM-DD); `t`: lo que se ve, si es otra cosa; `f`: la fórmula, con «=». */
export type BookCell = { v: BookValue; t?: string; f?: string };
export type BookSheet = { gid: number; name: string; hidden: boolean; rows: number; cols: number; cells: Record<string, BookCell>; merges: string[]; /** Cómo se ve cada celda con fondo o negrita, tenga algo o no («B7B7B7*»). */ looks?: Record<string, string>; /** Los colores que pone el formato condicional a un valor exacto. */ leyenda?: Array<{ valor: string; fondo: string; rango: string }> };

const pad2 = (n: number) => String(n).padStart(2, "0");
/** Un número de serie de Excel como fecha, con hora solo si la tiene. */
function dateOf(n: number): { fecha: string; texto: string } {
  const d = new Date(Math.round((n - 25_569) * 86_400) * 1000);
  const day = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const time = d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds() ? `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}` : "";
  return { fecha: day + time, texto: `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}${time ? ` ${time.slice(1, 6)}` : ""}` };
}

/**
 * Cada hoja con lo que tiene cada celda (valor, lo que se ve y la fórmula) y sus celdas combinadas: para leer un Excel guardado en
 * Drive como se lee una hoja de Google y para comparar dos versiones celda por celda. `maxCells`: tope de celdas con algo.
 */
export function bookGrid(pkg: Package, maxCells = 400_000): BookSheet[] {
  const book = new Book(pkg);
  const styles = new StyleBook(pkg);
  const ids = new Map(pkg.commit(WB).root.all("sheet").map((n) => [n.attr("r:id") ?? "", Number(n.attr("sheetId") ?? 0)]));
  let total = 0;
  return book.sheets().map((s) => {
    const cells: Record<string, BookCell> = {};
    const looks: Record<string, string> = {};
    let rows = 0, cols = 0;
    for (const [r, line] of book.cells(s.part))
      for (const [c, x] of line) {
        const look = styles.look(x.style);
        if (look) looks[`${r}:${c}`] = look;
        if (x.value === null && !x.formula) continue;
        if (++total > maxCells) throw new EditError("el libro tiene demasiadas celdas para leerlo completo");
        rows = Math.max(rows, r);
        cols = Math.max(cols, c);
        const f = x.formula ? `=${x.formula}` : undefined;
        const v = x.value ?? "";
        const kind = typeof v === "number" ? styles.kind(x.style) : null;
        let cell: BookCell;
        if (typeof v === "number" && kind === "fecha") {
          const d = dateOf(v);
          cell = { v: { fecha: d.fecha }, t: d.texto };
        } else if (typeof v === "number") {
          const shown = kind === "porcentaje" ? `${String(Number((v * 100).toPrecision(12))).replace(".", ",")} %` : String(Number(v.toPrecision(15))).replace(".", ",");
          cell = { v, ...(shown !== String(v) ? { t: shown } : {}) };
        } else if (typeof v === "boolean") cell = { v, t: v ? "VERDADERO" : "FALSO" };
        else cell = { v };
        cells[`${r}:${c}`] = f ? { ...cell, f } : cell;
      }
    const e = pkg.commit(s.part);
    const leyenda = e.root.all("conditionalFormatting").flatMap((z) =>
      z.kids("cfRule").flatMap((rule) => {
        const f = rule.child("formula");
        const valor = rule.attr("type") === "cellIs" && rule.attr("operator") === "equal" && f ? e.text(f).trim().replace(/^"([\s\S]*)"$/, "$1") : "";
        const fondo = valor && rule.attr("dxfId") ? styles.dxf(Number(rule.attr("dxfId"))) : "";
        return fondo && valor.length <= 40 && !/[(!]/.test(valor) ? (z.attr("sqref") ?? "").split(/\s+/).filter(Boolean).map((rango) => ({ valor, fondo, rango })) : [];
      }),
    );
    const merges = e.root.all("mergeCell").flatMap((n) => (n.attr("ref") ? [n.attr("ref")!] : []));
    return { gid: ids.get(s.rid) ?? 0, name: s.name, hidden: Boolean(s.state && s.state !== "visible"), rows, cols, cells, merges, looks, ...(leyenda.length ? { leyenda } : {}) };
  });
}
