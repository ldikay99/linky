/**
 * OpenDocument ajeno (odt, ods, odp): su contenido en la forma en que Linky arma documentos y los cambios que se hacen en su sitio
 * (textos y celdas), sin tocar lo demás. Corre en el hilo aislado (ver worker.ts).
 */
import { colLetter } from "../../../shared/columns.ts";
import { FormulaError, evaluate, parseFormula, type Grid, type Parsed, type Value } from "../formula.ts";
import { fromOdf, toOdf } from "../odf/formulas.ts";
import { decodeEntities } from "../../files/extract/xml.ts";
import { cellRef, quote, short, xmlText, type Change } from "./common.ts";
import type { Content } from "./content.ts";
import { EditError, type Package } from "./package.ts";
import type { Node, XmlEditor } from "./xmlEdit.ts";

const MAIN = "content.xml";
type Any = Record<string, unknown>;

export function vetOdf(pkg: Package) {
  if (pkg.has("META-INF/manifest.xml") && pkg.xml("META-INF/manifest.xml").root.all("manifest:encryption-data").length) throw new EditError("está protegido con contraseña: ábrelo, quítasela y súbelo de nuevo");
  if (!pkg.has(MAIN)) throw new EditError("el archivo está dañado");
}

// ---- lo que dice
/** Cada trozo de texto de un nodo, en orden, con su lugar en el archivo. `into`: a qué etiquetas se entra. */
type Chunk = { from: number; to: number; text: string; at: Node };
const SKIP = new Set(["office:annotation", "text:note", "text:tracked-changes", "draw:frame", "draw:g", "draw:custom-shape", "text:ruby-text"]);
function chunks(e: XmlEditor, n: Node, out: Chunk[] = []): Chunk[] {
  if (n.selfClosed) return out;
  let at = n.inner;
  const text = (to: number) => {
    const raw = e.src.slice(at, to);
    // En el archivo, los espacios seguidos y los saltos de línea valen por uno.
    if (raw && !raw.includes("<")) out.push({ from: at, to, text: decodeEntities(raw).replace(/\s+/g, " "), at: n });
  };
  for (const c of n.children) {
    text(c.start);
    if (c.name === "text:s") out.push({ from: c.start, to: c.end, text: " ".repeat(Math.min(200, Number(c.attr("text:c") ?? 1) || 1)), at: n });
    else if (c.name === "text:tab") out.push({ from: c.start, to: c.end, text: "\t", at: n });
    else if (c.name === "text:line-break") out.push({ from: c.start, to: c.end, text: "\n", at: n });
    else if (!SKIP.has(c.name)) chunks(e, c, out);
    at = c.end;
  }
  text(n.close);
  return out;
}
const textOf = (e: XmlEditor, n: Node) => chunks(e, n).map((c) => c.text).join("");

/** Los estilos con nombre y los automáticos, con lo que Linky entiende de cada uno. */
class Looks {
  private map = new Map<string, { parent?: string; shown: string; b?: boolean; i?: boolean; align?: string; list?: string }>();
  private ordered = new Map<string, boolean>();
  constructor(pkg: Package) {
    for (const part of ["styles.xml", MAIN]) {
      if (!pkg.has(part)) continue;
      const { root } = pkg.xml(part);
      for (const s of root.all("style:style", "office:body")) {
        const t = s.child("style:text-properties");
        const p = s.child("style:paragraph-properties");
        const weight = t?.attr("fo:font-weight");
        const slant = t?.attr("fo:font-style");
        this.map.set(`${s.attr("style:family")}|${s.attr("style:name")}`, { parent: s.attr("style:parent-style-name"), shown: s.attr("style:display-name") ?? s.attr("style:name") ?? "", ...(weight ? { b: weight === "bold" || Number(weight) >= 600 } : {}), ...(slant ? { i: slant !== "normal" } : {}), align: p?.attr("fo:text-align") });
      }
      for (const l of root.all("text:list-style", "office:body")) this.ordered.set(l.attr("style:name") ?? "", l.children[0]?.name === "text:list-level-style-number");
    }
  }
  private up<T>(family: string, name: string | undefined, get: (s: NonNullable<ReturnType<Looks["map"]["get"]>>) => T | undefined): T | undefined {
    for (let n = name, k = 0; n && k < 20; k++) {
      const s = this.map.get(`${family}|${n}`);
      if (!s) return undefined;
      const v = get(s);
      if (v !== undefined) return v;
      n = s.parent;
    }
    return undefined;
  }
  flag = (family: string, name: string | undefined, k: "b" | "i") => this.up(family, name, (s) => s[k]) ?? false;
  align = (name?: string) => this.up("paragraph", name, (s) => s.align);
  /** ¿Este estilo, o uno del que sale, se llama así? */
  is = (name: string | undefined, re: RegExp) => this.up("paragraph", name, (s) => (re.test(s.shown) ? true : undefined)) ?? false;
  isOrdered = (name?: string) => (name ? (this.ordered.get(name) ?? false) : false);
}

/** Un párrafo con su **negrita**, *cursiva* y enlaces. */
function rich(e: XmlEditor, n: Node, looks: Looks, bold = true): string {
  type Bit = { t: string; b: boolean; i: boolean; l?: string };
  const bits: Bit[] = [];
  for (const c of chunks(e, n)) {
    let [b, i, l]: [boolean, boolean, string | undefined] = [false, false, undefined];
    for (let p: Node | null = c.at; p && p !== n; p = p.parent) {
      if (p.name === "text:span") {
        b ||= looks.flag("text", p.attr("text:style-name"), "b");
        i ||= looks.flag("text", p.attr("text:style-name"), "i");
      } else if (p.name === "text:a") l ??= /^(https?:\/\/|mailto:)[^\s)]+$/.test(p.attr("xlink:href") ?? "") ? p.attr("xlink:href") : undefined;
    }
    if (!bold) b = i = false;
    const last = bits.at(-1);
    if (last && last.b === b && last.i === i && last.l === l) last.t += c.text;
    else bits.push({ t: c.text, b, i, l });
  }
  return bits
    .map(({ t, b, i, l }) => {
      const [, a, body, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(t)!;
      if (!body) return t;
      const mark = b ? "**" : i ? "*" : "";
      return `${a}${l ? `[${body.replace(/[[\]]/g, "")}](${l})` : `${mark}${body}${mark}`}${z}`;
    })
    .join("")
    .trim();
}

/** Las filas de una tabla con sus repetidas, hasta donde hay contenido. */
function rowsOf(t: Node, limit = 6_000): Array<{ node: Node; cells: Node[] }> {
  const out: Array<{ node: Node; cells: Node[] }> = [];
  const visit = (n: Node) => {
    for (const r of n.children) {
      if (["table:table-header-rows", "table:table-rows", "table:table-row-group"].includes(r.name)) visit(r);
      else if (r.name === "table:table-row") {
        const cells: Node[] = [];
        for (const c of r.children) {
          if (c.name !== "table:table-cell" && c.name !== "table:covered-table-cell") continue;
          const empty = !c.children.length && !c.attr("office:value-type");
          const times = Number(c.attr("table:number-columns-repeated") ?? 1) || 1;
          for (let k = 0; k < Math.min(times, empty ? 400 : 1_000) && cells.length < 1_100; k++) cells.push(c);
        }
        const blank = cells.every((c) => !c.children.length && !c.attr("office:value-type"));
        const times = Number(r.attr("table:number-rows-repeated") ?? 1) || 1;
        // El relleno hasta el final de la hoja no es contenido.
        for (let k = 0; k < (blank ? Math.min(times, 200) : times) && out.length < limit; k++) out.push({ node: r, cells });
      }
    }
  };
  visit(t);
  while (out.length && out.at(-1)!.cells.every((c) => !c.children.length && !c.attr("office:value-type"))) out.pop();
  return out;
}

const number = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) && s.length < 16 ? Number(s) : s);
function tableOf(e: XmlEditor, t: Node): Any | null {
  const rows = rowsOf(t, 1_001).map((r) => r.cells.map((c) => c.all("text:p").map((p) => textOf(e, p)).join("\n").trim()));
  const wide = Math.min(20, Math.max(0, ...rows.map((r) => r.length)));
  if (!rows.length || !wide) return null;
  return { tipo: "tabla", columnas: Array.from({ length: wide }, (_, j) => ({ titulo: rows[0][j]?.slice(0, 80) || `Columna ${j + 1}` })), filas: rows.slice(1).map((r) => Array.from({ length: wide }, (_, j) => (r[j] ? number(r[j]) : null))) };
}

type Lost = Map<string, number>;
const count = (l: Lost, what: string, n = 1) => l.set(what, (l.get(what) ?? 0) + n);
const PLURAL: Record<string, string> = { gráfica: "gráficas", imagen: "imágenes", dibujo: "dibujos", "nota al pie": "notas al pie", comentario: "comentarios", fórmula: "fórmulas" };
const told = (l: Lost) => [...l].map(([what, n]) => (PLURAL[what] ? `${n} ${n === 1 ? what : PLURAL[what]}` : what));

function pictureOf(pkg: Package, frame: Node, images: NonNullable<Content["images"]>): string | null {
  const href = frame.all("draw:image").map((x) => x.attr("xlink:href")).find((x) => x && /\.(png|jpe?g|gif|webp)$/i.test(x))?.replace(/^\.\//, "");
  const bytes = href ? pkg.bytes(href) : undefined;
  if (!href || !bytes || bytes.length > 12 * 1024 * 1024) return null;
  const known = images.findIndex((x) => x.name === href);
  if (known < 0 && images.length >= 30) return null;
  return `@${known >= 0 ? known + 1 : images.push({ name: href, bytes })}`;
}

export function odfContent(pkg: Package, kind: "odt" | "ods" | "odp"): Content {
  vetOdf(pkg);
  return kind === "odt" ? textContent(pkg) : kind === "ods" ? sheetContent(pkg) : deckContent(pkg);
}

function textContent(pkg: Package): Content {
  const e = pkg.xml(MAIN);
  const looks = new Looks(pkg);
  const images: NonNullable<Content["images"]> = [];
  const lost: Lost = new Map();
  const secciones: Array<{ titulo: string; bloques: Any[] }> = [{ titulo: "", bloques: [] }];
  let titulo: string | undefined;
  const now = () => secciones.at(-1)!.bloques;
  const frame = (f: Node) => {
    const id = f.child("draw:object") ? null : pictureOf(pkg, f, images);
    const box = f.child("draw:text-box");
    if (id) now().push({ tipo: "imagen", archivo: id, ...(f.child("svg:desc") ? { alt: e.text(f.child("svg:desc")!).slice(0, 300) } : {}) });
    else if (box) walk(box);
    else count(lost, f.child("draw:object") ? "gráfica" : "imagen");
  };
  const frames = (n: Node) => {
    for (const c of n.children) c.name === "draw:frame" ? frame(c) : (c.name === "text:span" || c.name === "text:a") && c.kids("draw:frame").forEach(frame);
    count0("dibujo", n.kids("draw:g").length + n.kids("draw:custom-shape").length);
    count0("nota al pie", n.all("text:note").length);
    count0("comentario", n.all("office:annotation").length);
  };
  const count0 = (what: string, n: number) => n && count(lost, what, n);
  const walk = (n: Node) => {
    for (const c of n.children) {
      const style = c.attr("text:style-name");
      if (c.name === "text:h") {
        const level = Number(c.attr("text:outline-level") ?? 1);
        const text = textOf(e, c).trim().slice(0, 160);
        if (text) level <= 1 ? secciones.push({ titulo: text, bloques: [] }) : now().push({ tipo: "subtitulo", texto: text });
        frames(c);
      } else if (c.name === "text:p") {
        if (!titulo && secciones.length === 1 && looks.is(style, /^title$/i)) titulo = textOf(e, c).trim().slice(0, 160) || undefined;
        else {
          const text = rich(e, c, looks);
          const align = looks.align(style);
          // Un párrafo larguísimo se parte: cada bloque tiene su tope.
          for (const part of text.match(/[\s\S]{1,7500}(?=\s|$)|[\s\S]{1,7500}/g) ?? []) if (part.trim()) now().push({ tipo: "parrafo", texto: part.trim(), ...(align === "center" ? { alinear: "centro" } : align === "end" || align === "right" ? { alinear: "derecha" } : align === "justify" ? { alinear: "justificado" } : {}) });
        }
        frames(c);
      } else if (c.name === "text:list") {
        const items: string[] = [];
        for (const p of c.all("text:p").concat(c.all("text:h")).sort((a, b) => a.start - b.start)) {
          const t = rich(e, p, looks);
          if (t) items.push(t.slice(0, 2_000));
        }
        for (let i = 0; i < items.length; i += 100) now().push({ tipo: "lista", items: items.slice(i, i + 100), ordenada: looks.isOrdered(style) });
      } else if (c.name === "table:table") {
        const t = tableOf(e, c);
        if (t) now().push(t);
      } else if (c.name === "text:section") walk(c);
      else if (c.name === "draw:frame") frame(c);
      else if (/^text:(table-of-content|.*-index)$/.test(c.name)) lost.set("la tabla de contenido", 1);
      else if (c.name === "text:tracked-changes") lost.set("el historial de cambios", 1);
    }
  };
  walk(e.find("office:text") ?? e.root);
  return { ...(titulo ? { titulo } : {}), secciones: secciones.filter((s) => s.titulo || s.bloques.length), lost: told(lost), images };
}

/** El valor de una celda como lo guarda el archivo, no como se ve. */
function valueOf(e: XmlEditor, c: Node): Value {
  const type = c.attr("office:value-type") ?? c.attr("calcext:value-type");
  if (type === "float" || type === "percentage" || type === "currency") return Number(c.attr("office:value") ?? 0);
  if (type === "date") return (c.attr("office:date-value") ?? "").slice(0, 10);
  if (type === "boolean") return c.attr("office:boolean-value") === "true";
  const text = c.kids("text:p").map((p) => textOf(e, p)).join("\n").trim();
  return text || null;
}

function sheetContent(pkg: Package): Content {
  const e = pkg.xml(MAIN);
  const lost: Lost = new Map();
  const tables = (e.find("office:spreadsheet") ?? e.root).kids("table:table");
  const hojas = tables.slice(0, 12).flatMap((t): Any[] => {
    const figures = t.all("draw:frame").length;
    if (figures) count(lost, "imagen", figures);
    const rows = rowsOf(t, 5_001);
    if (!rows.length) return [];
    const wide = Math.min(50, Math.max(...rows.map((r) => r.cells.findLastIndex((c) => c.children.length || c.attr("office:value-type")) + 1)));
    const filled = (r: { cells: Node[] }) => r.cells.slice(0, wide).filter((c) => valueOf(e, c) !== null).length;
    const name = t.attr("table:name") ?? "Hoja";
    // El encabezado es la primera fila con más de un dato.
    const head = wide > 1 ? Math.max(0, rows.slice(0, 20).findIndex((r) => filled(r) > 1)) : 0;
    if (head) lost.set(`lo que hay encima del encabezado de «${name}»`, 1);
    const body = rows.slice(head + 1);
    const formulas: Any[] = [];
    const filas = body.map((r, i) =>
      Array.from({ length: wide }, (_, j) => {
        const c = r.cells[j];
        const v = c ? valueOf(e, c) : null;
        const raw = c?.attr("table:formula");
        if (raw) {
          const f = head ? null : fromOdf(raw);
          try {
            if (f && formulas.length < 2_000) {
              formulas.push({ celda: `${colLetter(j + 1)}${i + 2}`, formula: parseFormula(f).text });
              return null;
            }
          } catch (x) {
            if (!(x instanceof FormulaError)) throw x;
          }
          count(lost, "fórmula");
        }
        return typeof v === "boolean" ? (v ? "Sí" : "No") : v;
      }),
    );
    const kinds = Array.from({ length: wide }, (_, j) => new Set(body.slice(0, 200).map((r) => r.cells[j]?.attr("office:value-type")).filter(Boolean)));
    const formato = (k: Set<unknown>) => (k.size !== 1 ? null : k.has("percentage") ? "porcentaje" : k.has("currency") ? "moneda" : k.has("date") ? "fecha" : null);
    const columnas = kinds.map((k, j) => ({ titulo: String((rows[head].cells[j] && valueOf(e, rows[head].cells[j])) ?? `Columna ${colLetter(j + 1)}`).slice(0, 80), ...(formato(k) ? { formato: formato(k) } : {}) }));
    const last = formulas.length ? Number(/\d+$/.exec(String(formulas.at(-1)!.celda))![0]) - 2 : -1;
    const sums = last === body.length - 1 && formulas.some((f) => /^SUM\(/.test(String(f.formula)) && String(f.celda).endsWith(String(last + 2)));
    return [{ nombre: name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31), columnas, filas, ...(formulas.length ? { formulas } : {}), ...(sums ? { totales: true } : {}) }];
  });
  if (tables.length > 12) lost.set(`${tables.length - 12} hojas más`, 1);
  return { hojas, lost: told(lost) };
}

function deckContent(pkg: Package): Content {
  const e = pkg.xml(MAIN);
  const looks = new Looks(pkg);
  const images: NonNullable<Content["images"]> = [];
  const lost: Lost = new Map();
  const paras = (n: Node) => n.all("text:p").concat(n.all("text:h")).sort((a, b) => a.start - b.start).map((p) => rich(e, p, looks, false)).filter(Boolean);
  const diapositivas = e.root.all("draw:page").slice(0, 60).flatMap((s, i): Any[] => {
    const frames = s.kids("draw:frame");
    const boxes = [...frames.filter((f) => f.child("draw:text-box")), ...s.kids("draw:custom-shape")];
    const title = boxes.find((f) => f.attr("presentation:class") === "title") ?? boxes[0];
    const puntos = boxes.filter((f) => f !== title).flatMap(paras);
    const titulo = (title ? paras(title).join(" ") : "").slice(0, 120) || s.attr("draw:name")?.slice(0, 120) || `Lámina ${i + 1}`;
    const visuals: Any[] = [];
    for (const f of frames) {
      const t = f.child("table:table");
      if (t) {
        const x = tableOf(e, t);
        if (x) {
          const { tipo: _t, ...tabla } = x;
          visuals.push({ tabla });
        }
      } else if (f.child("draw:object")) count(lost, "gráfica");
      else if (f.child("draw:image")) {
        const id = pictureOf(pkg, f, images);
        id ? visuals.push({ imagen: { archivo: id } }) : count(lost, "imagen");
      }
    }
    if (s.kids("draw:g").length) count(lost, "dibujo", s.kids("draw:g").length);
    const notes = s.child("presentation:notes")?.kids("draw:frame").filter((f) => f.attr("presentation:class") === "notes").flatMap(paras).join("\n").slice(0, 4_000);
    const own = { titulo, ...(notes ? { notas: notes } : {}) };
    if (!i && puntos.length <= 3 && !visuals.length) return [{ diseno: "portada", ...own, ...(puntos.length ? { subtitulo: puntos.join(" · ").slice(0, 200) } : {}) }];
    return [{ ...own, ...(puntos.length ? { puntos: puntos.slice(0, 10).map((t) => t.slice(0, 300)) } : {}), ...visuals[0] }, ...visuals.slice(1).map((v) => ({ titulo, ...v }))];
  });
  return { diapositivas, images, lost: told(lost) };
}

// ---- cambios en su sitio
/** ¿Estos cambios se pueden hacer sin rehacer el documento? */
export const inPlace = (kind: string, changes: Change[]) => changes.length > 0 && changes.every((c) => (c.accion === "reemplazar" && (!c.en || c.en === "doc")) || (kind === "ods" && c.accion === "celdas"));

export function editOdf(pkg: Package, kind: "odt" | "ods" | "odp", changes: Change[]): { done: string[]; pending: number } {
  vetOdf(pkg);
  const done: string[] = [];
  let pending = 0;
  changes.forEach((c, at) => {
    const bad = (why: string): never => {
      throw new EditError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    if (c.accion === "reemplazar") {
      if (!c.buscar) bad("falta «buscar»");
      let n = 0;
      for (const exact of [true, false]) {
        if (n) break;
        for (const part of [MAIN, "styles.xml"]) if (pkg.has(part)) n += replaceIn(pkg.commit(part), c.buscar!, c.reemplazo ?? "", exact, part);
      }
      if (!n) bad(`no aparece ${quote(short(c.buscar!, 60))}`);
      done.push(`${quote(short(c.buscar!, 40))} → ${quote(short(c.reemplazo ?? "", 40))} (${n} ${n === 1 ? "vez" : "veces"})`);
    } else {
      const v = c.valores ?? {};
      const cells = (v.celdas as Record<string, unknown>) ?? v;
      if (!Object.keys(cells).length) bad("«valores» lleva {celda: valor}");
      for (const [raw, value] of Object.entries(cells)) {
        const [, sheet, ref] = /^(?:(.+)!)?([^!]+)$/.exec(raw) ?? [];
        done.push(putCell(pkg, sheet ?? c.en, cellRef(ref ?? "") ?? bad(`«${raw}» no es una celda, por ejemplo B3`), value, bad));
      }
    }
    pkg.commit(MAIN);
  });
  if (kind === "ods") pending = recalc(pkg);
  return { done, pending };
}

/** Un texto que puede venir partido en tramos de formato: lo nuevo queda con el formato de donde empezaba. */
function replaceIn(e: XmlEditor, from: string, to: string, exact: boolean, part: string): number {
  const re = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), exact ? "g" : "gi");
  let n = 0;
  const scope = part === MAIN ? (e.find("office:body") ?? e.root) : (e.find("office:master-styles") ?? e.root);
  for (const p of scope.all("text:p").concat(scope.all("text:h"))) {
    // El texto de un número, una fecha o una fórmula sale de su valor: se cambia con «celdas».
    const cell = p.up("table:table-cell");
    if (cell && (cell.attr("table:formula") || !["string", undefined].includes(cell.attr("office:value-type")))) continue;
    const list = chunks(e, p);
    const full = list.map((c) => c.text).join("");
    const hits = [...full.matchAll(re)].filter((m) => m[0].length);
    if (!hits.length) continue;
    n += hits.length;
    const starts: number[] = [];
    list.reduce((k, c) => (starts.push(k), k + c.text.length), 0);
    const next = list.map((c) => c.text);
    for (const m of hits.reverse()) {
      const [a, b] = [m.index, m.index + m[0].length];
      let placed = false;
      list.forEach((c, i) => {
        const [lo, hi] = [starts[i], starts[i] + c.text.length];
        if (hi <= a || lo >= b) return;
        next[i] = next[i].slice(0, Math.max(a, lo) - lo) + (placed ? "" : to) + next[i].slice(Math.min(b, hi) - lo);
        placed = true;
      });
    }
    list.forEach((c, i) => next[i] !== c.text && e.splice(c.from, c.to, odfText(next[i])));
    if (cell?.attr("office:string-value") !== undefined) e.setAttrs(cell, { "office:string-value": null });
  }
  return n;
}
const odfText = (s: string) => xmlText(s).replace(/ {2,}/g, (m) => ` <text:s text:c="${m.length - 1}"/>`).replace(/\t/g, "<text:tab/>").replace(/\r?\n/g, "<text:line-break/>");

function sheetOf(e: XmlEditor, name: string | undefined, bad: (why: string) => never): Node {
  const all = (e.find("office:spreadsheet") ?? e.root).kids("table:table");
  const n = /^h(\d+)$/i.exec(name ?? "");
  const own = (name ?? "").replace(/^'|'$/g, "").toLowerCase();
  return (!name ? all[0] : (all.find((t) => t.attr("table:name")?.toLowerCase() === own) ?? (n ? all[Number(n[1]) - 1] : undefined))) ?? bad(`no hay una hoja «${name}»: tiene ${all.map((t) => `«${t.attr("table:name")}»`).join(", ")}`);
}

/** Deja sola la pieza número `at` (desde 0) de una lista donde una etiqueta puede valer por varias. */
function isolateOne(e: XmlEditor, list: Node[], attr: string, at: number): { node: Node; before: number; times: number } | null {
  let k = 0;
  for (const n of list) {
    const times = Number(n.attr(attr) ?? 1) || 1;
    if (at < k + times) return { node: n, before: at - k, times };
    k += times;
  }
  return null;
}
const repeat = (xml: string, attr: string, n: number) => {
  if (n <= 0) return "";
  const clean = xml.replace(new RegExp(`^(<[^>]*?)\\s${attr}="\\d+"`), "$1");
  return n === 1 ? clean : clean.replace(/^<([\w:-]+)/, `<$1 ${attr}="${n}"`);
};

function putCell(pkg: Package, sheet: string | undefined, ref: { col: number; row: number }, value: unknown, bad: (why: string) => never): string {
  const [ROWS, COLS] = ["table:number-rows-repeated", "table:number-columns-repeated"];
  const rowsIn = (t: Node) => {
    const out: Node[] = [];
    const visit = (n: Node) => n.children.forEach((r) => (r.name === "table:table-row" ? out.push(r) : /^table:table-(header-rows|rows|row-group)$/.test(r.name) && visit(r)));
    visit(t);
    return out;
  };
  let e = pkg.commit(MAIN);
  let t = sheetOf(e, sheet, bad);
  const name = t.attr("table:name") ?? "";
  const total = rowsIn(t).reduce((n, r) => n + (Number(r.attr(ROWS) ?? 1) || 1), 0);
  if (ref.row > total) {
    if (ref.row > 1_048_576) bad("esa fila no existe");
    e.append(t, repeat("<table:table-row><table:table-cell/></table:table-row>", ROWS, ref.row - total));
    e = pkg.commit(MAIN);
    t = sheetOf(e, sheet, bad);
  }
  const r = isolateOne(e, rowsIn(t), ROWS, ref.row - 1)!;
  if (r.times > 1) {
    const xml = e.outer(r.node);
    e.replace(r.node, repeat(xml, ROWS, r.before) + repeat(xml, ROWS, 1) + repeat(xml, ROWS, r.times - r.before - 1));
    e = pkg.commit(MAIN);
    t = sheetOf(e, sheet, bad);
  }
  const row = isolateOne(e, rowsIn(t), ROWS, ref.row - 1)!.node;
  const cells = row.children.filter((c) => c.name === "table:table-cell" || c.name === "table:covered-table-cell");
  const wide = cells.reduce((n, c) => n + (Number(c.attr(COLS) ?? 1) || 1), 0);
  const hit = isolateOne(e, cells, COLS, ref.col - 1);
  if (hit?.node.name === "table:covered-table-cell") bad(`${colLetter(ref.col)}${ref.row} está dentro de una celda combinada: usa la primera`);
  const before = hit ? (hit.node.attr("table:formula") ? "una fórmula" : String(valueOf(e, hit.node) ?? "nada")) : "nada";
  const style = hit?.node.attr("table:style-name");
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const formula = typeof value === "string" && /^=./.test(value) ? parse(value, bad) : null;
  const show = (s: string) => s.split("\n").map((l) => `<text:p>${odfText(l)}</text:p>`).join("");
  const kind = hit?.node.attr("office:value-type");
  const like = typeof value === "number" && (kind === "percentage" || kind === "currency") ? kind : "float";
  const money = like === "currency" && hit?.node.attr("office:currency") ? ` office:currency="${xmlText(hit.node.attr("office:currency")!)}"` : "";
  const xml =
    `<table:table-cell${style ? ` table:style-name="${xmlText(style)}"` : ""}${spanOf(hit?.node)}` +
    (value === null || value === undefined || value === ""
      ? "/>"
      : `${formula ? ` table:formula="${xmlText(toOdf(formula.text))}" office:value-type="float" office:value="0">` : typeof value === "number" ? ` office:value-type="${like}"${money} office:value="${value}">` : date ? ` office:value-type="date" office:date-value="${value as string}">` : ' office:value-type="string">'}${show(formula ? "0" : typeof value === "number" && like === "percentage" ? `${Math.round(value * 10_000) / 100}%` : String(value))}</table:table-cell>`);
  if (!hit) e.append(row, repeat("<table:table-cell/>", COLS, ref.col - 1 - wide) + xml);
  else {
    const own = e.outer(hit.node);
    e.replace(hit.node, repeat(own, COLS, hit.before) + xml + repeat(own, COLS, hit.times - hit.before - 1));
  }
  pkg.commit(MAIN);
  return `${quote(name)} ${colLetter(ref.col)}${ref.row}: de ${short(before, 40)} a ${short(String(value ?? "nada"), 40)}`;
}
const spanOf = (n?: Node) => ["table:number-columns-spanned", "table:number-rows-spanned"].map((k) => (n?.attr(k) ? ` ${k}="${Number(n.attr(k))}"` : "")).join("");
function parse(src: string, bad: (why: string) => never): Parsed {
  try {
    return parseFormula(src);
  } catch (x) {
    if (x instanceof FormulaError) return bad(x.message);
    throw x;
  }
}

/**
 * Después de cambiar celdas, cada fórmula que Linky entiende guarda su valor nuevo. Las demás pierden el guardado para que el
 * programa las calcule al abrir: un valor viejo engaña. Devuelve cuántas quedan así.
 */
function recalc(pkg: Package): number {
  const e = pkg.commit(MAIN);
  const tables = (e.find("office:spreadsheet") ?? e.root).kids("table:table");
  if (!tables.some((t) => t.all("table:table-cell").some((c) => c.attr("table:formula")))) return 0;
  const sheets = new Map(tables.map((t) => [(t.attr("table:name") ?? "").toLowerCase(), rowsOf(t, 100_000)]));
  const first = [...sheets.keys()][0];
  const cell = (s: string | null, col: number, row: number) => sheets.get((s ?? first).toLowerCase())?.[row - 1]?.cells[col - 1];
  const parsed = new Map<Node, Parsed | null>();
  const formulaOf = (c?: Node): Parsed | null => {
    if (!c?.attr("table:formula")) return null;
    if (!parsed.has(c)) {
      let p: Parsed | null = null;
      try {
        const f = fromOdf(c.attr("table:formula")!);
        p = f ? parseFormula(f) : null;
      } catch (x) {
        if (!(x instanceof FormulaError)) throw x;
      }
      parsed.set(c, p);
    }
    const p = parsed.get(c)!;
    if (!p) throw new FormulaError("usa una función que Linky no calcula");
    return p;
  };
  let pending = 0;
  for (const [name, rows] of sheets) {
    const grid: Grid = {
      value: (s, col, row) => {
        const c = cell(s ?? name, col, row);
        return c ? valueOf(e, c) : null;
      },
      formula: (s, col, row) => formulaOf(cell(s ?? name, col, row)),
      sheetExists: (s) => sheets.has(s.toLowerCase()),
    };
    const seen = new Set<Node>();
    rows.forEach((r, i) =>
      r.cells.forEach((c, j) => {
        if (!c.attr("table:formula") || seen.has(c)) return;
        seen.add(c);
        let v: Value | undefined;
        try {
          v = evaluate(formulaOf(c)!, grid, { sheet: name, col: j + 1, row: i + 1 });
        } catch (x) {
          if (!(x instanceof FormulaError)) throw x;
        }
        const attrs = c.attrs.replace(/\s(?:office:(?:value|string-value|date-value|time-value|boolean-value|value-type)|calcext:value-type)="[^"]*"/g, "");
        const wide = c.attr("office:value-type");
        if (v === undefined || v === null) {
          if (v === undefined) pending++;
          e.replace(c, `<table:table-cell${attrs.replace(/\s*\/?$/, "")}/>`);
        } else if (typeof v === "number") {
          const type = wide === "percentage" || wide === "currency" ? wide : "float";
          // Un número que no cambió conserva cómo se veía.
          if (Number(c.attr("office:value")) === v && c.children.length) return;
          e.replace(c, `<table:table-cell${attrs.replace(/\s*\/?$/, "")} office:value-type="${type}" office:value="${v}"><text:p>${type === "percentage" ? `${Math.round(v * 10_000) / 100}%` : Math.round(v * 1e6) / 1e6}</text:p></table:table-cell>`);
        } else e.replace(c, `<table:table-cell${attrs.replace(/\s*\/?$/, "")} office:value-type="string"><text:p>${odfText(String(v))}</text:p></table:table-cell>`);
      }),
    );
  }
  pkg.commit(MAIN);
  return pending;
}
