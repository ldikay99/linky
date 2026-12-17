/**
 * Excel por hojas con su formato: letras, rellenos, bordes, números escritos como en Excel, tablas con estilo, formato
 * condicional, celdas combinadas, paneles fijos, imágenes y gráficas. Las filas salen por bloques: la primera pantalla se ve
 * mientras se lee lo demás.
 */
import { GRID_BLOCK, type GridCell, type GridEnd, type GridRow, type GridSheet, type VNode } from "../../../shared/fileView.ts";
import { Book, WHOLE, mergesOf, rangeOf, type Cell, type Range, type SheetRef } from "./book.ts";
import { all, each as gather, find, flag, kid, kids, numOf, parseXml, textOf, type El } from "./dom.ts";
import { HERE, emu, graphic, group, picture, shape, type Box, type Draw } from "./draw.ts";
import { formatCell, isDateFormat } from "./numfmt.ts";
import { Out, fontStack, px, safeLink, type Css, type Media } from "./out.ts";
import { Theme, between, tintOf } from "./theme.ts";

/** Los 64 colores que las versiones viejas citan por número. */
const INDEXED =
  "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333".split(" ");
/** Cuántas filas se muestran como máximo por hoja (lo demás se consulta o se descarga). */
const MAX_VIEW_ROWS = 200_000;
const PT = 4 / 3;

/** Ancho de columna de Excel (en caracteres) a píxeles, con Calibri 11. */
const colPx = (w: number) => (w <= 0 ? 0 : Math.floor(((256 * w + Math.floor(128 / 7)) / 256) * 7));

export type GridSink = { block: (sheet: number, block: number, rows: GridRow[]) => void; end: (ends: GridEnd[]) => void };
type Look = { css: Css; code: string; general: boolean; plain: boolean; font: El | null };
type Cond = { ranges: Range[]; test: (v: Cell, r: number, c: number) => { css?: Css; bar?: [number, string] } | null; stop: boolean; order: number };

export function readGrid(bytes: Uint8Array, onMedia: (m: Media) => void, start: (sheets: GridSheet[], active: number, out: Out) => GridSink): void {
  const book = new Book(bytes);
  const out = new Out(onMedia);
  const themePath = book.pack.related(book.path, "theme");
  const theme = new Theme(themePath ? book.pack.xml(themePath) : null);
  const shown = book.sheets;
  const hidden = shown.filter((s) => s.hidden).map((s) => s.name);
  if (hidden.length) out.note(`${hidden.length === 1 ? "Tiene una hoja oculta" : `Tiene ${hidden.length} hojas ocultas`}: ${hidden.slice(0, 6).join(", ")}${hidden.length > 6 ? "…" : ""}.`);
  const looks = new Looks(book, theme, out);

  // Lo que se necesita para dibujar el marco de cada hoja está en su cabeza: se lee sin tocar las filas.
  const heads = shown.map((s) => headOf(book, s, looks));
  const sink = start(heads.map((h) => h.sheet), Math.max(0, Math.min(shown.length - 1, book.active)), out);
  const ends = shown.map((s, i) => sheetRows(book, s, i, heads[i].sheet, looks, theme, out, sink));
  if (book.pending) out.note("Algunas fórmulas no traen su resultado guardado (el archivo salió de un programa que no las calculó): esas celdas se ven vacías hasta abrirlo en Excel.");
  sink.end(ends);
}

function headOf(book: Book, ref: SheetRef, looks: Looks): { sheet: GridSheet } {
  const base: GridSheet = { name: ref.name, rows: 0, cols: 0, rowH: 20, colW: 64, widths: [], freeze: [0, 0], lines: true, ...(ref.hidden ? { hidden: true } : {}) };
  if (ref.chart) return { sheet: { ...base, lines: false } };
  let text = "";
  book.pack.stream(ref.path, (t) => {
    text += t;
    return !/<(\w+:)?sheetData[\s/>]/.test(text) && text.length < 4_000_000;
  });
  const cut = text.search(/<(\w+:)?sheetData[\s/>]/);
  const head = parseXml(cut < 0 ? text : text.slice(0, cut));
  const dim = rangeOf(kid(head, "dimension")?.a.ref ?? "");
  const view = kid(head, "sheetViews", "sheetView");
  const pane = kid(view, "pane");
  const fmt = kid(head, "sheetFormatPr");
  const colW = fmt?.a.defaultColWidth ? colPx(numOf(fmt.a.defaultColWidth)!) : fmt?.a.baseColWidth ? colPx((numOf(fmt.a.baseColWidth) ?? 8) + 0.71) : 64;
  const frozen = pane && /frozen/i.test(pane.a.state ?? "");
  const tab = looks.color(kid(head, "sheetPr", "tabColor"));
  return {
    sheet: {
      ...base,
      rows: dim ? Math.min(dim[2] + 1, MAX_VIEW_ROWS) : 0,
      cols: dim ? dim[3] + 1 : 0,
      rowH: Math.round((numOf(fmt?.a.defaultRowHeight) ?? 15) * PT),
      colW,
      widths: all(kid(head, "cols"), "col").map((c) => [(numOf(c.a.min) ?? 1) - 1, Math.min(16_383, (numOf(c.a.max) ?? 1) - 1), flag(c.a.hidden, c.a.hidden !== undefined) ? 0 : c.a.width ? colPx(numOf(c.a.width)!) : colW, c.a.style ? looks.index(numOf(c.a.style)!) : -1]),
      freeze: frozen ? [Math.min(50, numOf(pane.a.ySplit) ?? 0), Math.min(30, numOf(pane.a.xSplit) ?? 0)] : [0, 0],
      lines: view?.a.showGridLines !== "0" && view?.a.showGridLines !== "false",
      ...(tab ? { tab } : {}),
    },
  };
}

// ---------------------------------------------------------------- estilos de celda

class Looks {
  private readonly book: Book;
  private readonly theme: Theme;
  private readonly out: Out;
  private readonly fonts: El[];
  private readonly fills: El[];
  private readonly borders: El[];
  private readonly dxfs: El[];
  private readonly palette: string[];
  private readonly done = new Map<number, Look>();
  private readonly ids = new Map<number, number>();
  readonly base: El | null;
  constructor(book: Book, theme: Theme, out: Out) {
    this.book = book;
    this.theme = theme;
    this.out = out;
    this.fonts = kids(kid(book.styles, "fonts"));
    this.fills = kids(kid(book.styles, "fills"));
    this.borders = kids(kid(book.styles, "borders"));
    this.dxfs = kids(kid(book.styles, "dxfs"));
    const own = all(kid(book.styles, "colors", "indexedColors"), "rgbColor").map((c) => (c.a.rgb ?? "FF000000").slice(-6));
    this.palette = own.length ? own : INDEXED;
    this.base = this.fonts[0] ?? null;
  }
  note(text: string) {
    this.out.note(text);
  }
  color(e: El | null | undefined): string | undefined {
    if (!e) return undefined;
    let hex: string | undefined;
    if (e.a.rgb) hex = e.a.rgb.slice(-6).toUpperCase();
    else if (e.a.theme !== undefined) hex = this.theme.scheme(["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"][Number(e.a.theme)] ?? "dk1");
    else if (e.a.indexed !== undefined) hex = this.palette[Number(e.a.indexed)];
    if (!hex || !/^[0-9A-F]{6}$/i.test(hex)) return undefined;
    return `#${tintOf(hex, numOf(e.a.tint) ?? 0)}`;
  }
  font(f: El | null): Css {
    if (!f) return {};
    const on = (n: string) => Boolean(kid(f, n)) && flag(kid(f, n)!.a.val) !== false;
    const size = numOf(kid(f, "sz")?.a.val);
    const u = kid(f, "u");
    const va = kid(f, "vertAlign")?.a.val;
    const line = [u && u.a.val !== "none" ? (/double/i.test(u.a.val ?? "") ? "underline double" : "underline") : "", on("strike") ? "line-through" : ""].filter(Boolean).join(" ");
    return {
      "font-family": fontStack((kid(f, "name") ?? kid(f, "rFont"))?.a.val),
      "font-size": size ? px(size * PT * (va && va !== "baseline" ? 0.65 : 1)) : undefined,
      "font-weight": on("b") ? 700 : undefined,
      "font-style": on("i") ? "italic" : undefined,
      "text-decoration": line || undefined,
      "vertical-align": va === "superscript" ? "super" : va === "subscript" ? "sub" : undefined,
      color: this.color(kid(f, "color")),
    };
  }
  fill(f: El | null): string | undefined {
    const p = kid(f, "patternFill");
    if (!p) {
      const g = kid(f, "gradientFill");
      const stops = all(g, "stop").map((s) => this.color(kid(s, "color")) ?? "#FFFFFF");
      return stops.length > 1 ? `linear-gradient(${(numOf(g!.a.degree) ?? 0) + 90}deg, ${stops.join(", ")})` : undefined;
    }
    const type = p.a.patternType ?? (kid(p, "bgColor") ? "solid" : "none");
    if (type === "none") return undefined;
    const [fg, bg] = [this.color(kid(p, "fgColor")), this.color(kid(p, "bgColor"))];
    if (type === "solid") return fg ?? bg;
    const ink = { gray125: 0.125, gray0625: 0.0625, lightGray: 0.25, mediumGray: 0.5, darkGray: 0.75 }[type] ?? 0.3;
    return `#${between((bg ?? "#FFFFFF").slice(1), (fg ?? "#000000").slice(1), ink)}`;
  }
  border(b: El | null): Css {
    const side = (n: string) => {
      const e = kid(b, n);
      const s = e?.a.style;
      if (!s || s === "none") return undefined;
      const w = /thick/.test(s) ? 3 : /medium/i.test(s) ? 2 : s === "double" ? 3 : 1;
      return `${w}px ${s === "double" ? "double" : /dash/i.test(s) ? "dashed" : /dot|hair/i.test(s) ? "dotted" : "solid"} ${this.color(kid(e, "color")) ?? "#000000"}`;
    };
    return { "border-top": side("top"), "border-right": side("right") ?? side("end"), "border-bottom": side("bottom"), "border-left": side("left") ?? side("start") };
  }
  look(xf: number): Look {
    const hit = this.done.get(xf);
    if (hit) return hit;
    const x = this.book.xf(xf);
    const font = this.fonts[numOf(x?.a.fontId) ?? 0] ?? null;
    const al = kid(x, "alignment");
    const h = al?.a.horizontal;
    const indent = numOf(al?.a.indent) ?? 0;
    const rot = numOf(al?.a.textRotation) ?? 0;
    const code = this.book.format(xf);
    const fill = this.fill(this.fills[numOf(x?.a.fillId) ?? 0] ?? null);
    const border = this.border(this.borders[numOf(x?.a.borderId) ?? 0] ?? null);
    const css: Css = {
      ...this.font(font),
      background: fill,
      ...border,
      "justify-content": h === "left" || h === "fill" || h === "justify" ? "flex-start" : h === "center" || h === "centerContinuous" || h === "distributed" ? "center" : h === "right" ? "flex-end" : undefined,
      "text-align": h === "center" || h === "centerContinuous" ? "center" : h === "right" ? "right" : h === "justify" ? "justify" : undefined,
      "align-items": al?.a.vertical === "center" ? "center" : al?.a.vertical === "top" || al?.a.vertical === "justify" ? "flex-start" : undefined,
      "white-space": flag(al?.a.wrapText, al?.a.wrapText !== undefined) ? "pre-wrap" : undefined,
      "padding-left": indent && h !== "right" ? px(3 + indent * 9) : undefined,
      "padding-right": indent && h === "right" ? px(3 + indent * 9) : undefined,
      "writing-mode": rot === 255 ? "vertical-rl" : undefined,
      "text-orientation": rot === 255 ? "upright" : undefined,
      "--rot": rot && rot !== 255 ? `${rot > 90 ? rot - 90 : -rot}deg` : undefined,
    };
    const look: Look = { css, code, general: /^general$/i.test(code), plain: !fill && !Object.values(border).some(Boolean), font };
    this.done.set(xf, look);
    return look;
  }
  index(xf: number): number {
    let i = this.ids.get(xf);
    if (i === undefined) {
      i = this.out.style(this.look(xf).css);
      this.ids.set(xf, i);
    }
    return i;
  }
  dxf(i: number): Css {
    const d = this.dxfs[i] ?? null;
    if (!d) return {};
    const clean = (c: Css) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined));
    const p = kid(d, "fill", "patternFill");
    // En un formato condicional el color de relleno va en «bgColor».
    const bg = p ? (this.color(kid(p, "bgColor")) ?? this.color(kid(p, "fgColor"))) : this.fill(kid(d, "fill"));
    return clean({ ...this.font(kid(d, "font")), background: bg, ...this.border(kid(d, "border")) });
  }
}

// ---------------------------------------------------------------- filas

function sheetRows(book: Book, ref: SheetRef, index: number, sheet: GridSheet, looks: Looks, theme: Theme, out: Out, sink: GridSink): GridEnd {
  const end: GridEnd = { rows: 0, cols: 0, heights: [], merges: [], objects: [] };
  const rels = book.pack.rels(ref.path);
  if (ref.chart) {
    const part = [...rels.values()].find((r) => r.type === "drawing")?.target;
    if (part) end.objects = objects(book, part, theme, out, () => 0, () => 0, true);
    sink.block(index, 0, []);
    return end;
  }
  let rows: GridRow[] = [];
  let block = 0;
  const heights = new Map<number, number>();
  let conds: Cond[] = [];
  const links = new Map<string, string>();
  const tables = [...rels.values()].filter((r) => r.type === "table" && !r.external).flatMap((r) => tableLook(book.pack.xml(r.target), theme) ?? []);
  let merges: Range[] = [];
  const flush = (to: number) => {
    while (block < to) {
      const next = rows.findIndex((r) => r[0] >= (block + 1) * GRID_BLOCK);
      const mine = next < 0 ? rows : rows.slice(0, next);
      rows = next < 0 ? [] : rows.slice(next);
      sink.block(index, block, mine);
      block++;
      if (!rows.length) block = to;
    }
  };

  const tail = book.rows(
    ref,
    (info, cells) => {
      if (info.r >= MAX_VIEW_ROWS) {
        end.cut = true;
        return false;
      }
      const b = Math.floor(info.r / GRID_BLOCK);
      if (b > block) flush(b);
      const h = info.hidden ? -1 : info.ht !== undefined ? Math.round(info.ht * PT) : 0;
      if (h && h !== sheet.rowH) heights.set(info.r, h);
      const list: GridCell[] = [];
      for (const c of cells) {
        const g = gridCell(info.r, c);
        if (g) list.push(g);
      }
      if (cells.length) end.cols = Math.max(end.cols, ...list.slice(-1).map((c) => c[0] + 1), end.cols);
      if (list.length) end.rows = info.r + 1;
      if (list.length || (h && h !== sheet.rowH)) rows.push([info.r, h === sheet.rowH ? 0 : h, list]);
      return true;
    },
    (_head, t) => {
      if (!t) return;
      merges = mergesOf(t);
      conds = conditions(book, ref, t, looks);
      for (const h of all(kid(t, "hyperlinks"), "hyperlink")) {
        const href = safeLink(rels.get(h.a["r:id"] ?? "")?.target);
        if (href && h.a.ref) links.set(h.a.ref.split(":")[0], href);
      }
    },
  );
  flush(block + 1);
  if (tail && book.pack.size(ref.path) > WHOLE) {
    merges = mergesOf(tail);
    if (kid(tail, "conditionalFormatting")) out.note(`La hoja «${ref.name}» es muy grande: su formato condicional no se muestra.`);
  }
  end.merges = merges.slice(0, 20_000);
  for (const m of merges) end.cols = Math.max(end.cols, Math.min(m[3] + 1, 500));
  end.heights = [...heights];
  if (end.cut) out.note(`La hoja «${ref.name}» sigue: aquí se ven sus primeras ${MAX_VIEW_ROWS.toLocaleString("es-CO")} filas.`);

  // Dibujos: su tamaño sale de las columnas y las filas que cubren.
  const widthAt = (c: number) => {
    const w = sheet.widths.find(([a, b]) => c >= a && c <= b);
    return w ? w[2] : sheet.colW;
  };
  const heightAt = (r: number) => {
    const h = heights.get(r);
    return h === undefined ? sheet.rowH : Math.max(0, h);
  };
  const part = [...rels.values()].find((r) => r.type === "drawing")?.target;
  if (part) end.objects = objects(book, part, theme, out, widthAt, heightAt, false);
  for (const o of end.objects) {
    end.rows = Math.max(end.rows, o.from[2] + 1);
    end.cols = Math.max(end.cols, o.from[0] + 1);
  }
  return end;

  function gridCell(r: number, c: Cell): GridCell | null {
    const look = looks.look(c.s);
    const t = tables.map((x) => x(r, c.c)).find(Boolean);
    const hits = conds.length ? apply(conds, c, r) : null;
    if (c.v === "" && look.plain && !t && !hits) return null;
    const f = c.t === "e" ? { text: String(c.v) } : formatCell(c.v, look.code, book.d1904);
    let style = looks.index(c.s);
    const extra: NonNullable<GridCell[3]> = {};
    const right = (c.t === "n" && c.v !== "") as boolean;
    const centered = c.t === "b" || c.t === "e";
    const add: Css = {};
    if (t) {
      // El estilo de la tabla va debajo de lo que la celda diga por su cuenta.
      for (const [k, v] of Object.entries(t)) if (look.css[k] === undefined || (k === "color" && looks.base && look.font === looks.base) || (k === "font-weight" && v)) add[k] = v;
    }
    if (hits?.css) Object.assign(add, hits.css);
    if ("color" in f && f.color) add.color = f.color;
    if (!look.css["justify-content"] && (right || centered)) {
      add["justify-content"] = centered ? "center" : "flex-end";
      add["text-align"] = centered ? "center" : "right";
    }
    if (Object.keys(add).length) style = out.style({ ...look.css, ...add });
    if (hits?.bar) extra.bar = hits.bar;
    if (right) extra.n = 1;
    const href = links.size ? links.get(`${letters(c.c)}${r + 1}`) : undefined;
    if (href) extra.h = href;
    if (c.rich) {
      const runs = richRuns(c.rich, looks, out);
      if (runs) extra.r = runs;
    }
    return Object.keys(extra).length ? [c.c, style, f.text, extra] : [c.c, style, f.text];
  }
}

const letters = (i: number): string => (i < 26 ? "" : letters(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

/** Un texto con varios formatos dentro de la misma celda. */
function richRuns(xml: string, looks: Looks, out: Out): VNode[] | null {
  const root = parseXml(xml.includes("</") && !/^<(\w+:)?(si|is)\b/.test(xml) ? `<si>${xml}</si>` : /<\/(\w+:)?(si|is)>\s*$/.test(xml) ? xml : `${xml}</si>`);
  const runs = [...kids(root), ...kids(kid(root, "is"))].filter((r) => /(^|:)(r|t)$/.test(r.n));
  if (runs.length < 2 && !runs.some((r) => kid(r, "rPr"))) return null;
  return runs.map((r) => (/(^|:)t$/.test(r.n) ? textOf(r) : out.el("span", looks.font(kid(r, "rPr")), 0, textOf(kid(r, "t")))));
}

// ---------------------------------------------------------------- tablas con estilo

type Paint = (r: number, c: number) => Css | null;
function tableLook(root: El | null, theme: Theme): Paint | null {
  const at = rangeOf(root?.a.ref ?? "");
  const info = kid(root, "tableStyleInfo");
  const m = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(info?.a.name ?? "");
  if (!root || !at || !m) return null;
  const kind = m[1];
  const n = Number(m[2]) - 1;
  const hue = n % 7;
  const tone = hue ? theme.scheme(`accent${hue}`) : theme.scheme("dk1");
  const soft = (t: number) => `#${hue ? tintOf(tone, t) : tintOf("FFFFFF", t > 0.7 ? -0.15 : -0.25)}`;
  const heads = numOf(root.a.headerRowCount) ?? 1;
  const totals = numOf(root.a.totalsRowCount) ?? 0;
  const on = (k: string) => info!.a[k] === "1";
  const fam = Math.floor(n / 7);
  const solid = kind !== "Light" || fam === 1;
  const thin = `1px solid #${tone}`;
  return (r, c) => {
    if (r < at[0] || r > at[2] || c < at[1] || c > at[3]) return null;
    const head = r < at[0] + heads;
    const total = totals > 0 && r > at[2] - totals;
    const css: Css = {};
    if (head) {
      css["font-weight"] = 700;
      if (solid && !(kind === "Medium" && fam === 3)) Object.assign(css, { background: `#${tone}`, color: "#FFFFFF" });
      else if (kind === "Medium") css.background = soft(0.8);
      else css["border-bottom"] = thin;
      if (!solid) css["border-top"] = thin;
      return css;
    }
    if (total) return { "font-weight": 700, "border-top": kind === "Light" ? thin : `3px double #${tone}`, ...(kind === "Light" ? { "border-bottom": thin } : {}) };
    const odd = (r - at[0] - heads) % 2 === 0;
    const band = (on("showRowStripes") && odd) || (on("showColumnStripes") && (c - at[1]) % 2 === 0);
    if (kind === "Light") {
      if (band && fam === 0) css.background = soft(0.8);
      if (fam === 1 && on("showRowStripes")) css["border-top"] = thin;
      if (fam === 2) Object.assign(css, { "border-top": thin, "border-bottom": thin, "border-left": thin, "border-right": thin, ...(band ? { background: soft(0.8) } : {}) });
      if (r === at[2]) css["border-bottom"] = thin;
    } else if (kind === "Medium") {
      const line = `1px solid ${fam === 1 ? "#FFFFFF" : soft(0.4)}`;
      if (fam === 0) Object.assign(css, { ...(band ? { background: soft(0.8) } : {}), "border-bottom": line, ...(c === at[1] ? { "border-left": line } : {}), ...(c === at[3] ? { "border-right": line } : {}) });
      else if (fam === 1) Object.assign(css, { background: soft(band ? 0.6 : 0.8), "border-bottom": line, "border-right": line });
      else if (fam === 2) Object.assign(css, { ...(band ? { background: "#D9D9D9" } : {}), ...(r === at[2] ? { "border-bottom": "2px solid #000000" } : {}) });
      else Object.assign(css, { background: soft(band ? 0.6 : 0.8), "border-bottom": line, "border-right": line });
    } else Object.assign(css, { background: `#${tintOf(tone, band ? -0.25 : 0)}`, color: "#FFFFFF" });
    if ((on("showFirstColumn") && c === at[1]) || (on("showLastColumn") && c === at[3])) css["font-weight"] = 700;
    return css;
  };
}

// ---------------------------------------------------------------- formato condicional

function apply(conds: Cond[], c: Cell, r: number): { css?: Css; bar?: [number, string] } | null {
  let got: { css?: Css; bar?: [number, string] } | null = null;
  for (const k of conds) {
    if (!k.ranges.some((g) => r >= g[0] && r <= g[2] && c.c >= g[1] && c.c <= g[3])) continue;
    const hit = k.test(c, r, c.c);
    if (!hit) continue;
    got ??= {};
    // Manda la regla de mayor prioridad: lo que ya puso otra no se pisa.
    if (hit.css) got.css = { ...hit.css, ...got.css };
    if (hit.bar) got.bar ??= hit.bar;
    if (k.stop) break;
  }
  return got;
}

function conditions(book: Book, ref: SheetRef, tail: El, looks: Looks): Cond[] {
  const raw = all(tail, "conditionalFormatting").flatMap((cf) => all(cf, "cfRule").map((rule) => ({ rule, ranges: gather((cf.a.sqref ?? "").split(/\s+/), rangeOf) })));
  if (!raw.length) return [];
  // Las que comparan con las demás celdas del rango necesitan verlas todas antes.
  const wide = raw.filter(({ rule }) => /^(colorScale|dataBar|top10|aboveAverage|duplicateValues|uniqueValues)$/.test(rule.a.type ?? ""));
  const seen = new Map<El, Array<number | string>>(wide.map((w) => [w.rule, []]));
  if (wide.length)
    book.rows(ref, (info, cells) => {
      for (const c of cells) for (const w of wide) if (c.v !== "" && w.ranges.some((g) => info.r >= g[0] && info.r <= g[2] && c.c >= g[1] && c.c <= g[3])) seen.get(w.rule)!.push(typeof c.v === "boolean" ? Number(c.v) : c.v);
    });
  const out: Cond[] = [];
  let skipped = false;
  for (const { rule, ranges } of raw) {
    const css = rule.a.dxfId !== undefined ? looks.dxf(Number(rule.a.dxfId)) : {};
    const test = condition(rule, css, seen.get(rule) ?? [], looks);
    if (!test) skipped = true;
    else out.push({ ranges, test, stop: rule.a.stopIfTrue === "1", order: numOf(rule.a.priority) ?? 0 });
  }
  if (skipped) looks.note(`En la hoja «${ref.name}» hay reglas de formato condicional con fórmulas o iconos que aquí no se aplican.`);
  return out.sort((a, b) => a.order - b.order);
}

function condition(rule: El, css: Css, values: Array<number | string>, looks: Looks): Cond["test"] | null {
  const hit = { css };
  const f = all(rule, "formula").map(textOf);
  const lit = (s: string | undefined): number | string | null => {
    if (s === undefined) return null;
    const n = numOf(s);
    if (n !== undefined) return n;
    const q = /^"([\s\S]*)"$/.exec(s);
    return q ? q[1].replaceAll('""', '"') : null;
  };
  const nums = values.filter((v): v is number => typeof v === "number");
  const num = (c: Cell) => (c.t === "n" && typeof c.v === "number" ? c.v : null);
  const text = (c: Cell) => String(c.v).toLowerCase();
  switch (rule.a.type) {
    case "cellIs": {
      const [a, b] = [lit(f[0]), lit(f[1])];
      if (a === null) return null;
      const cmp = (c: Cell): number | null => (typeof a === "number" ? (num(c) === null ? null : num(c)! - a) : c.t === "s" && c.v !== "" ? text(c).localeCompare(a.toLowerCase()) : null);
      const op = rule.a.operator;
      return (c) => {
        const d = cmp(c);
        if (d === null) return op === "notEqual" && c.v !== "" ? hit : null;
        const inside = typeof b === "number" && num(c) !== null && num(c)! >= Math.min(a as number, b) && num(c)! <= Math.max(a as number, b);
        const ok = op === "equal" ? d === 0 : op === "notEqual" ? d !== 0 : op === "greaterThan" ? d > 0 : op === "lessThan" ? d < 0 : op === "greaterThanOrEqual" ? d >= 0 : op === "lessThanOrEqual" ? d <= 0 : op === "between" ? inside : op === "notBetween" ? !inside : false;
        return ok ? hit : null;
      };
    }
    case "containsText": case "notContainsText": case "beginsWith": case "endsWith": {
      const t = (rule.a.text ?? "").toLowerCase();
      if (!t) return null;
      return (c) => (({ containsText: text(c).includes(t), notContainsText: !text(c).includes(t), beginsWith: text(c).startsWith(t), endsWith: text(c).endsWith(t) })[rule.a.type as "endsWith"] ? hit : null);
    }
    case "containsBlanks": return (c) => (String(c.v).trim() === "" ? hit : null);
    case "notContainsBlanks": return (c) => (String(c.v).trim() !== "" ? hit : null);
    case "containsErrors": return (c) => (c.t === "e" ? hit : null);
    case "duplicateValues": case "uniqueValues": {
      const count = new Map<string, number>();
      for (const v of values) count.set(String(v).toLowerCase(), (count.get(String(v).toLowerCase()) ?? 0) + 1);
      return (c) => (c.v !== "" && (count.get(text(c)) ?? 0) > 1 === (rule.a.type === "duplicateValues") ? hit : null);
    }
    case "top10": {
      const rank = numOf(rule.a.rank) ?? 10;
      const k = rule.a.percent === "1" ? Math.max(1, Math.floor((nums.length * rank) / 100)) : rank;
      const sorted = [...nums].sort((a, b) => (rule.a.bottom === "1" ? a - b : b - a));
      const edge = sorted[Math.min(k, sorted.length) - 1];
      return (c) => (num(c) !== null && edge !== undefined && (rule.a.bottom === "1" ? num(c)! <= edge : num(c)! >= edge) ? hit : null);
    }
    case "aboveAverage": {
      const mean = nums.reduce((a, b) => a + b, 0) / (nums.length || 1);
      const eq = rule.a.equalAverage === "1";
      return (c) => (num(c) !== null && (rule.a.aboveAverage === "0" ? num(c)! < mean || (eq && num(c) === mean) : num(c)! > mean || (eq && num(c) === mean)) ? hit : null);
    }
    case "colorScale": case "dataBar": {
      if (!nums.length) return () => null;
      const sorted = [...nums].sort((a, b) => a - b);
      const box = kid(rule, rule.a.type);
      const at = all(box, "cfvo").map((v, i, l) => {
        const n = numOf(v.a.val) ?? 0;
        const pick = (p: number) => sorted[Math.round(Math.min(1, Math.max(0, p)) * (sorted.length - 1))];
        return v.a.type === "min" ? sorted[0] : v.a.type === "max" ? sorted[sorted.length - 1] : v.a.type === "percentile" ? pick(n / 100) : v.a.type === "percent" ? sorted[0] + ((sorted[sorted.length - 1] - sorted[0]) * n) / 100 : v.a.type === "num" ? n : i === 0 ? sorted[0] : i === l.length - 1 ? sorted[sorted.length - 1] : pick(0.5);
      });
      const colors = all(box, "color").map((c) => (looks.color(c) ?? "#FFFFFF").slice(1));
      if (rule.a.type === "dataBar") {
        const [lo, hi] = [Math.min(0, at[0] ?? 0), at[1] ?? sorted[sorted.length - 1]];
        return (c) => (num(c) === null ? null : { bar: [Math.round(Math.min(1, Math.max(0, (num(c)! - lo) / (hi - lo || 1))) * 1000) / 10, `#${colors[0] ?? "638EC6"}`] });
      }
      if (colors.length < 2 || at.length !== colors.length) return null;
      return (c) => {
        const v = num(c);
        if (v === null) return null;
        let i = 0;
        while (i < at.length - 2 && v > at[i + 1]) i++;
        return { css: { background: `#${between(colors[i], colors[i + 1], (v - at[i]) / (at[i + 1] - at[i] || 1))}` } };
      };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- dibujos

function objects(book: Book, part: string, theme: Theme, out: Out, widthAt: (c: number) => number, heightAt: (r: number) => number, sheet: boolean): GridEnd["objects"] {
  const root = book.pack.xml(part);
  const d: Draw = { out, pack: book.pack, theme, rels: book.pack.rels(part), chartPt: 10 };
  return kids(root).flatMap((a): GridEnd["objects"] => {
    if (!/Anchor$/.test(a.n)) return [];
    const mark = (n: string): [number, number, number, number] | null => {
      const e = kid(a, n);
      const v = (k: string) => numOf(textOf(kid(e, k))) ?? 0;
      return e ? [v("xdr:col"), emu(v("xdr:colOff")), v("xdr:row"), emu(v("xdr:rowOff"))] : null;
    };
    const from: [number, number, number, number] = mark("xdr:from") ?? [0, emu(kid(a, "xdr:pos")?.a.x), 0, emu(kid(a, "xdr:pos")?.a.y)];
    const to = mark("xdr:to");
    const ext = kid(a, "xdr:ext");
    let [w, h] = [emu(ext?.a.cx), emu(ext?.a.cy)];
    if (sheet) [w, h] = [960, 560];
    else if (to) {
      const span = (i: number, j: number, size: (k: number) => number) => {
        let n = 0;
        for (let k = i; k < j && k < i + 5000; k++) n += size(k);
        return n;
      };
      w = span(from[0], to[0], widthAt) - from[1] + to[1];
      h = span(from[2], to[2], heightAt) - from[3] + to[3];
    }
    if (!(w > 0 && h > 0)) return [];
    const box: Box = { x: 0, y: 0, w, h, rot: 0, flipH: false, flipV: false };
    const each = (e: El, at = HERE, q: Draw = d, b?: Box): VNode | null => {
      const turn = (pr: string) => {
        const x = kid(e, pr, "a:xfrm");
        return b ? { ...b, rot: (numOf(x?.a.rot) ?? 0) / 60_000, flipH: x?.a.flipH === "1", flipV: x?.a.flipV === "1" } : undefined;
      };
      if (e.n === "xdr:sp" || e.n === "xdr:cxnSp") return shape(e, at, q, { box: turn("xdr:spPr"), text: { body: [], levels: [], pt: 11 } });
      if (e.n === "xdr:pic") return picture(e, at, q, turn("xdr:spPr"));
      if (e.n === "xdr:grpSp") return group(e, at, q, (x, p, z) => each(x, p, z), b ? turn("xdr:grpSpPr") : undefined);
      if (e.n === "xdr:graphicFrame") return graphic(kid(e, "a:graphic", "a:graphicData"), b?.w ?? emu(find(e, "a:ext")?.a.cx), b?.h ?? emu(find(e, "a:ext")?.a.cy), q);
      if (e.n === "mc:AlternateContent") {
        const inner = kids(kid(e, "mc:Fallback") ?? kid(e, "mc:Choice"))[0];
        return inner ? each(inner, at, q, b) : null;
      }
      return null;
    };
    const body = kids(a).find((k) => /^(xdr:(sp|cxnSp|pic|grpSp|graphicFrame)|mc:AlternateContent)$/.test(k.n));
    const node = body ? each(body, HERE, d, box) : null;
    return node ? [{ from, size: [w, h], node }] : [];
  });
}

/** ¿Es una fecha según su formato? (lo usan las consultas). */
export const dateXf = (book: Book, xf: number) => isDateFormat(book.format(xf));
